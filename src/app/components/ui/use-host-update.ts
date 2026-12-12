'use client';

import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useCallback, useEffect, useState } from 'react';

/**
 * Phase reported by the desktop host.
 *
 * The host owns the update flow, not the webview. It is the single source of
 * truth: it publishes status, the UI renders it.
 */
export type HostUpdatePhase =
  | 'idle'
  | 'available'
  | 'downloading'
  | 'installing'
  | 'error';

export interface HostUpdateStatus {
  phase: HostUpdatePhase;
  version: string | null;
  /**
   * Version the running desktop binary reports. The webview also has a
   * build-time constant, and the two disagree when an installer replaces the
   * app under a page that has not reloaded yet, so the prompt prefers this.
   */
  currentVersion: string | null;
  percent: number | null;
  message: string | null;
  snoozedVersion: string | null;
  /**
   * Host asks the webview to surface the update prompt now. Set when a check
   * runs from the tray while the window may be hidden, so the request still
   * lands once the webview has booted. The consumer clears it through
   * `clear_update_open_request` after it has opened the prompt.
   */
  openRequested: boolean;
}

const UPDATE_EVENT = 'boz://update-status';

export const IDLE_UPDATE_STATUS: HostUpdateStatus = {
  phase: 'idle',
  version: null,
  currentVersion: null,
  percent: null,
  message: null,
  snoozedVersion: null,
  openRequested: false,
};

function sameVersion(left: string, right: string): boolean {
  const normalize = (value: string) => value.trim().replace(/^v/i, '');
  return normalize(left) === normalize(right);
}

/** Drops anything the host has not reported so a stale payload can't render. */
export function normalizeUpdateStatus(raw: unknown): HostUpdateStatus {
  if (!raw || typeof raw !== 'object') return IDLE_UPDATE_STATUS;
  const candidate = raw as Partial<HostUpdateStatus>;
  const phases: HostUpdatePhase[] = ['idle', 'available', 'downloading', 'installing', 'error'];
  const phase = phases.includes(candidate.phase as HostUpdatePhase)
    ? (candidate.phase as HostUpdatePhase)
    : 'idle';
  const percent = typeof candidate.percent === 'number' && Number.isFinite(candidate.percent)
    ? Math.max(0, Math.min(100, Math.round(candidate.percent)))
    : null;
  const status: HostUpdateStatus = {
    phase,
    version: typeof candidate.version === 'string' && candidate.version ? candidate.version : null,
    currentVersion:
      typeof candidate.currentVersion === 'string' && candidate.currentVersion
        ? candidate.currentVersion
        : null,
    percent,
    message: typeof candidate.message === 'string' && candidate.message ? candidate.message : null,
    snoozedVersion:
      typeof candidate.snoozedVersion === 'string' && candidate.snoozedVersion
        ? candidate.snoozedVersion
        : null,
    // The host hand-builds this JSON: only a literal true counts as a request.
    openRequested: candidate.openRequested === true,
  };

  // An offer for the build that is already running is stale. It can only come
  // from a status that outlived a successful install or from a web bundle that
  // reloaded under the new binary, and rendering it asks the user to install
  // what they are running. Downgrade it to idle and keep the version it knows.
  if (
    status.phase === 'available' &&
    status.version &&
    status.currentVersion &&
    sameVersion(status.version, status.currentVersion)
  ) {
    return { ...IDLE_UPDATE_STATUS, currentVersion: status.currentVersion };
  }

  return status;
}

/**
 * Claims the once-per-browser-session startup prompt slot, and reports whether
 * THIS call was the one that claimed it.
 *
 * Read and write happen as one move so two racing consumers cannot both open.
 * It throws when the storage is unusable; callers treat that as "already
 * prompted", so a broken webview storage never produces the startup prompt on
 * its own (only an explicit event may).
 */
export function claimStartupPrompt(
  storage: Pick<Storage, 'getItem' | 'setItem'>,
  key: string,
): boolean {
  if (storage.getItem(key) === 'true') return false;
  storage.setItem(key, 'true');
  return true;
}

/**
 * Turns a Tauri invocation rejection into a display-ready message.
 *
 * `invoke` rejects with the command's error value, and a Rust
 * `Result<_, String>` arrives as a plain string, not an `Error`. Checking only
 * `instanceof Error` replaced the host's real message with a generic fallback,
 * which is exactly what makes a failed update impossible to diagnose from the
 * prompt. Accept the string form first, then an `Error`, then a message-bearing
 * object, and only fall back when there is nothing useful to show.
 */
export function describeInvokeError(error: unknown, fallback: string): string {
  if (typeof error === 'string') {
    const message = error.trim();
    return message || fallback;
  }
  if (error instanceof Error) {
    return error.message.trim() || fallback;
  }
  if (error && typeof error === 'object') {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string' && message.trim()) return message.trim();
  }
  return fallback;
}

/**
 * The webview's single window into the desktop host's update state.
 *
 * Sidebar and the About control both render from the same host status. Before
 * this hook each subscribed on its own, so the two listeners could drift one
 * refactor at a time; now both consume this. `install` and `snooze` never
 * reject: they resolve with a display-ready error message, or null when the
 * host accepted the call.
 */
export function useHostUpdate(): {
  status: HostUpdateStatus;
  install: () => Promise<string | null>;
  snooze: (version: string) => Promise<string | null>;
  isDesktop: boolean;
} {
  const [isDesktop, setIsDesktop] = useState(false);
  const [status, setStatus] = useState<HostUpdateStatus>(IDLE_UPDATE_STATUS);

  useEffect(() => {
    const desktop = isTauri();
    setIsDesktop(desktop);
    if (!desktop) return undefined;

    let cancelled = false;
    // Read the current state first: the host can finish a check while the app
    // is still booting, and that offer must survive the UI mounting late.
    void invoke<unknown>('update_status')
      .then((raw) => { if (!cancelled) setStatus(normalizeUpdateStatus(raw)); })
      .catch(() => undefined);

    const unlisten = listen<unknown>(UPDATE_EVENT, (event) => {
      if (!cancelled) setStatus(normalizeUpdateStatus(event.payload));
    }).then((off) => () => { cancelled = true; off(); }).catch(() => () => { cancelled = true; });

    return () => { cancelled = true; void unlisten.then((off) => off()); };
  }, []);

  const install = useCallback(async (): Promise<string | null> => {
    try {
      await invoke('install_available_update');
      return null;
    } catch (error) {
      return describeInvokeError(error, 'The update could not start.');
    }
  }, []);

  const snooze = useCallback(async (version: string): Promise<string | null> => {
    try {
      await invoke('snooze_update', { version });
      return null;
    } catch (error) {
      return describeInvokeError(error, 'Could not save your choice.');
    }
  }, []);

  return { status, install, snooze, isDesktop };
}
