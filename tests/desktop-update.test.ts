import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  IDLE_UPDATE_STATUS,
  describeInvokeError,
  normalizeUpdateStatus,
} from '../src/app/components/ui/use-host-update';

// The webview no longer drives its own `check()`: the desktop host owns the
// update flow and publishes status. These tests pin the boundary — the UI
// renders what the host reports and nothing more.

// Every file that speaks for the app's update voice; the shared hook holds
// the action fallbacks and the prompt modal holds the prompt copy.
const UPDATE_UI_SOURCES = [
  'src/app/components/ui/use-host-update.ts',
  'src/app/components/ui/UpdatePromptModal.tsx',
];

describe('update copy style', () => {
  it('uses no em dashes or en dashes', () => {
    // BOZ's own style rule, enforced on the chat answers, has to hold for the
    // app's own voice too: commas and periods, never a stacked dash.
    for (const path of UPDATE_UI_SOURCES) {
      const source = readFileSync(path, 'utf8');
      // Strip comments so prose about the rule is not mistaken for the copy.
      const copy = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      for (const dash of ['—', '–']) {
        expect(copy, `${path} copy contains a ${dash}`).not.toContain(dash);
      }
    }
  });

  it('keeps the boot stage copy dash-free too', () => {
    const host = readFileSync('src-tauri/src/lib.rs', 'utf8');
    const stages = host.match(/stage: "[^"]*"/g) ?? [];
    expect(stages.length).toBeGreaterThan(0);
    for (const stage of stages) {
      expect(stage, `boot stage contains a dash: ${stage}`).not.toMatch(/[—–]/);
    }
  });
});

describe('normalizeUpdateStatus', () => {
  it('passes a well-formed host payload through', () => {
    expect(
      normalizeUpdateStatus({
        phase: 'downloading',
        version: '2.9.0',
        currentVersion: '2.9.0',
        percent: 42,
        message: null,
        snoozedVersion: null,
        openRequested: false,
      }),
    ).toEqual({
      phase: 'downloading',
      version: '2.9.0',
      currentVersion: '2.9.0',
      percent: 42,
      message: null,
      snoozedVersion: null,
      openRequested: false,
    });
  });

  it('passes an open request through so the host can surface the prompt', () => {
    // The tray "Check for updates" path sets this while the window is hidden;
    // dropping it here would lose that request.
    expect(
      normalizeUpdateStatus({
        phase: 'available',
        version: '2.9.0',
        percent: null,
        message: null,
        snoozedVersion: null,
        openRequested: true,
      }).openRequested,
    ).toBe(true);
  });

  it('defaults an absent or malformed open request to false', () => {
    // Only a literal true may open the prompt UI; anything the host did not
    // clearly ask for must stay quiet.
    for (const raw of [
      { phase: 'available' },
      { phase: 'available', openRequested: false },
      { phase: 'available', openRequested: 'yes' },
      { phase: 'available', openRequested: 1 },
    ]) {
      expect(normalizeUpdateStatus(raw).openRequested, JSON.stringify(raw)).toBe(false);
    }
  });

  it('falls back to idle for a missing or malformed payload', () => {
    for (const raw of [null, undefined, 'nope', 42, {}, { phase: 'sideways' }]) {
      expect(normalizeUpdateStatus(raw), String(raw)).toEqual(IDLE_UPDATE_STATUS);
    }
  });

  it('rejects an unknown phase rather than rendering it', () => {
    // An unrecognised phase must never look like "an update is ready".
    expect(normalizeUpdateStatus({ phase: 'installing-ish' }).phase).toBe('idle');
    expect(normalizeUpdateStatus({ phase: 'AVAILABLE' }).phase).toBe('idle');
  });

  it('clamps and rounds a percentage from the host', () => {
    expect(normalizeUpdateStatus({ phase: 'downloading', percent: 101 }).percent).toBe(100);
    expect(normalizeUpdateStatus({ phase: 'downloading', percent: -5 }).percent).toBe(0);
    expect(normalizeUpdateStatus({ phase: 'downloading', percent: 42.6 }).percent).toBe(43);
  });

  it('keeps an unknown download size as no percentage, never a fake one', () => {
    // The host reports null when the total size is unavailable. Inventing a
    // number there is the same class of bug as inventing a price level.
    expect(normalizeUpdateStatus({ phase: 'downloading', percent: null }).percent).toBeNull();
    expect(normalizeUpdateStatus({ phase: 'downloading' }).percent).toBeNull();
  });

  it('normalizes empty strings to null so the UI cannot render a blank version', () => {
    const status = normalizeUpdateStatus({
      phase: 'available',
      version: '',
      message: '',
      snoozedVersion: '',
    });
    expect(status.version).toBeNull();
    expect(status.message).toBeNull();
    expect(status.snoozedVersion).toBeNull();
  });

  it('keeps a snoozed version so the UI can explain why it is staying quiet', () => {
    expect(normalizeUpdateStatus({ phase: 'idle', snoozedVersion: '2.9.0' }).snoozedVersion)
      .toBe('2.9.0');
  });
});

describe('stale update offers', () => {
  const offer = {
    phase: 'available',
    version: '2.9.2',
    currentVersion: '2.9.2',
    percent: null,
    message: null,
    snoozedVersion: null,
    openRequested: true,
  };

  it('drops an offer for the build that is already running', () => {
    // After an installer replaces the app, a page that has not reloaded can
    // still hold the old offer. Asking to install the running version is the
    // stale prompt users reported after updating.
    const status = normalizeUpdateStatus(offer);
    expect(status.phase).toBe('idle');
    expect(status.version).toBeNull();
    expect(status.currentVersion).toBe('2.9.2');
  });

  it('keeps an offer for a genuinely newer build', () => {
    expect(normalizeUpdateStatus({ ...offer, version: '2.9.3' }).phase).toBe('available');
  });

  it('keeps the offer when the host does not report its version', () => {
    // Older hosts do not send currentVersion; the UI must not guess.
    expect(normalizeUpdateStatus({ ...offer, currentVersion: undefined }).phase)
      .toBe('available');
  });

  it('compares versions across a leading v and surrounding space', () => {
    expect(normalizeUpdateStatus({ ...offer, currentVersion: ' v2.9.2 ' }).phase).toBe('idle');
  });
});

describe('describeInvokeError', () => {
  it('surfaces a Rust command error, which Tauri rejects as a string', () => {
    // `Result<_, String>` rejections are plain strings. The old
    // `instanceof Error` check discarded them and showed the generic copy.
    expect(describeInvokeError('An update is already in progress.', 'fallback'))
      .toBe('An update is already in progress.');
  });

  it('surfaces an Error message', () => {
    expect(describeInvokeError(new Error('Signature verification failed'), 'fallback'))
      .toBe('Signature verification failed');
  });

  it('surfaces a message-bearing rejection object', () => {
    expect(describeInvokeError({ message: 'Command snooze_update not found' }, 'fallback'))
      .toBe('Command snooze_update not found');
  });

  it('falls back when the rejection carries no usable message', () => {
    for (const error of [null, undefined, 42, '', '   ', new Error(''), {}, { message: 7 }]) {
      expect(describeInvokeError(error, 'fallback'), String(error)).toBe('fallback');
    }
  });
});
