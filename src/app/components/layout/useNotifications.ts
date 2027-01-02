'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { useHostUpdate } from '../ui/use-host-update';
import { useSetupState } from '../../chat/_hooks/useSetupState';
import {
  CHAT_UPDATED_EVENT,
  getSessionStatus,
  loadListedSessions,
  readSession,
} from '../../chat/_lib/chat-sessions';
import { isStreamActive } from '../../chat/_lib/chat-stream-manager';
import type { CalendarServiceResult } from '@/shared/market-calendar';
import {
  CHAT_STREAM_FINISHED_EVENT,
  NOTIFICATIONS_CLEARED_EVENT,
  appendNotificationInbox,
  buildChatErrorNotifications,
  buildMarketCalendarNotifications,
  buildMoverNotifications,
  buildSetupNotifications,
  buildUpdateNotifications,
  countUnread,
  inboxToDrafts,
  mergeNotifications,
  pruneNotificationInbox,
  readNotificationInbox,
  readNotificationState,
  writeNotificationState,
  type AppNotification,
  type NotificationInboxEntry,
  type NotificationQuoteLike,
  type NotificationReadState,
  type NotificationSessionLike,
} from '@/shared/notifications';

const FAVORITES_KEY = 'boz_favorites';
const FAVORITES_EVENT = 'boz_favorites_changed';
const CALENDAR_CACHE_KEY = 'boz_strip_calendar_cache';
const CALENDAR_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const QUOTES_REFRESH_MS = 60_000;
const CLOCK_TICK_MS = 30_000;

function readStoredFavorites(): string[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(FAVORITES_KEY) || '[]');
    return Array.isArray(parsed) ? parsed.filter((t): t is string => typeof t === 'string') : [];
  } catch {
    return [];
  }
}

function readCachedCalendar(): CalendarServiceResult | null {
  try {
    const raw = window.localStorage.getItem(CALENDAR_CACHE_KEY);
    if (!raw) return null;
    const cached = JSON.parse(raw) as CalendarServiceResult;
    if (cached?.idx?.holidays && Date.now() - (cached.generatedAt ?? 0) < CALENDAR_MAX_AGE_MS) {
      return cached;
    }
  } catch {
    // Ignore corrupt calendar cache.
  }
  return null;
}

function activeChatSessionIdFromPath(pathname: string | null): string | null {
  if (!pathname?.startsWith('/chat/')) return null;
  const raw = pathname.slice('/chat/'.length);
  if (!raw || raw === 'all') return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export interface UseNotificationsResult {
  notifications: AppNotification[];
  unreadCount: number;
  hasFavorites: boolean;
  nowMs: number;
  markRead: (id: string) => void;
  markAllRead: (ids?: readonly string[]) => void;
  dismiss: (id: string) => void;
  clearDismissible: (ids?: readonly string[]) => void;
}

export function useNotifications(): UseNotificationsResult {
  const pathname = usePathname();
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;
  const activeSessionId = useMemo(() => activeChatSessionIdFromPath(pathname), [pathname]);

  const { status: updateStatus, isDesktop } = useHostUpdate();
  const { setup } = useSetupState();

  const [nowMs, setNowMs] = useState(() => Date.now());
  const [favorites, setFavorites] = useState<string[]>([]);
  const [favoriteQuotes, setFavoriteQuotes] = useState<Record<string, NotificationQuoteLike>>({});
  const [calendarData, setCalendarData] = useState<CalendarServiceResult | null>(null);
  const [sessions, setSessions] = useState<NotificationSessionLike[]>([]);
  const [inbox, setInbox] = useState<NotificationInboxEntry[]>([]);
  const [readState, setReadState] = useState<NotificationReadState>({ readIds: [], dismissedIds: [] });

  // Hydrate persisted notification state & inbox, and reset on "Clear local data".
  useEffect(() => {
    const hydrate = () => {
      try {
        setReadState(readNotificationState(window.localStorage));
        setInbox(readNotificationInbox(window.localStorage));
      } catch {
        setReadState({ readIds: [], dismissedIds: [] });
        setInbox([]);
      }
    };
    hydrate();
    window.addEventListener(NOTIFICATIONS_CLEARED_EVENT, hydrate);
    return () => window.removeEventListener(NOTIFICATIONS_CLEARED_EVENT, hydrate);
  }, []);

  // Local 30s clock + immediate catch-up when returning from tray/background.
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === 'visible') setNowMs(Date.now());
    };
    const timer = setInterval(tick, CLOCK_TICK_MS);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, []);

  // Watchlist favorites.
  useEffect(() => {
    const sync = () => setFavorites(readStoredFavorites());
    sync();
    window.addEventListener(FAVORITES_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(FAVORITES_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  // Batched quotes for watchlist movers (with marketState + visibility catch-up).
  useEffect(() => {
    if (favorites.length === 0) {
      setFavoriteQuotes({});
      return;
    }
    let cancelled = false;
    const loadQuotes = () => {
      if (document.visibilityState !== 'visible') return;
      const tickers = favorites.slice(0, 40).join(',');
      fetch(`/api/market/quotes?tickers=${encodeURIComponent(tickers)}`)
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (cancelled || !Array.isArray(data?.quotes)) return;
          const next: Record<string, NotificationQuoteLike> = {};
          for (const row of data.quotes) {
            if (row && typeof row.symbol === 'string') {
              next[row.symbol.toUpperCase()] = {
                change: typeof row.change === 'number' ? row.change : undefined,
                changePercent: typeof row.changePercent === 'number' ? row.changePercent : undefined,
                marketState: typeof row.marketState === 'string' ? row.marketState : null,
              };
            }
          }
          setFavoriteQuotes(next);
        })
        .catch(() => {});
    };
    loadQuotes();
    const id = setInterval(loadQuotes, QUOTES_REFRESH_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') loadQuotes();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [favorites]);

  // Exchange calendar: reuse cached payload first; fetch once if missing.
  useEffect(() => {
    let cancelled = false;
    const cached = readCachedCalendar();
    if (cached) {
      setCalendarData(cached);
      return;
    }
    fetch('/api/market/calendar')
      .then((res) => (res.ok ? res.json() : null))
      .then((payload: CalendarServiceResult | null) => {
        if (cancelled || !payload?.idx) return;
        setCalendarData(payload);
        try {
          window.localStorage.setItem(CALENDAR_CACHE_KEY, JSON.stringify(payload));
        } catch {
          // Cache write optional.
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // Chat sessions (error / interrupted detection) + background stream completions.
  useEffect(() => {
    const syncSessions = () => {
      try {
        const listed = loadListedSessions(window.localStorage, isStreamActive, false);
        const mapped: NotificationSessionLike[] = listed.map((s) => ({
          id: s.id,
          title: s.title,
          updatedAt: s.updatedAt,
          status: getSessionStatus(s),
        }));
        setSessions(mapped);
        const validIds = new Set(mapped.map((s) => s.id));
        setInbox(pruneNotificationInbox(window.localStorage, validIds));
      } catch {
        setSessions([]);
      }
    };

    const handleStreamFinished = (event: Event) => {
      const detail = (event as CustomEvent<{
        sessionId?: unknown;
        status?: unknown;
        completedAt?: unknown;
      }>).detail;
      if (!detail || typeof detail.sessionId !== 'string') return;
      if (detail.status !== 'done') return;

      const sessionId = detail.sessionId;
      const currentPath = pathnameRef.current;
      // Suppress when the user is actively viewing this thread (or the bare /chat
      // route during a fast first turn before router.replace settles).
      if (currentPath === '/chat' || activeChatSessionIdFromPath(currentPath) === sessionId) {
        return;
      }

      const completedAt =
        typeof detail.completedAt === 'number' && Number.isFinite(detail.completedAt)
          ? detail.completedAt
          : Date.now();
      const session = readSession(window.localStorage, sessionId);
      const title = session?.title?.trim() || 'Untitled chat';

      const entry: NotificationInboxEntry = {
        id: `chat:done:${sessionId}:${completedAt}`,
        category: 'chat',
        severity: 'positive',
        icon: 'fa-regular fa-comment-dots',
        title: 'Chat reply ready',
        detail: title,
        timestamp: completedAt,
        action: { kind: 'route', href: `/chat/${encodeURIComponent(sessionId)}` },
        sessionId,
      };

      const next = appendNotificationInbox(window.localStorage, entry, completedAt);
      setInbox(next);
    };

    syncSessions();
    window.addEventListener(CHAT_UPDATED_EVENT, syncSessions);
    window.addEventListener(CHAT_STREAM_FINISHED_EVENT, handleStreamFinished);
    return () => {
      window.removeEventListener(CHAT_UPDATED_EVENT, syncSessions);
      window.removeEventListener(CHAT_STREAM_FINISHED_EVENT, handleStreamFinished);
    };
  }, []);

  const persistState = useCallback((updater: (current: NotificationReadState) => NotificationReadState) => {
    setReadState((current) => {
      const next = updater(current);
      try {
        writeNotificationState(window.localStorage, next);
      } catch {
        // Best-effort persistence only.
      }
      return next;
    });
  }, []);

  const notifications = useMemo(() => {
    const drafts = [
      ...buildSetupNotifications(setup),
      ...buildUpdateNotifications(updateStatus, isDesktop),
      ...inboxToDrafts(inbox, sessions),
      ...buildChatErrorNotifications(sessions, nowMs, activeSessionId),
      ...buildMoverNotifications(favorites, favoriteQuotes, nowMs),
      ...buildMarketCalendarNotifications(calendarData, nowMs, favorites),
    ];
    return mergeNotifications(drafts, readState);
  }, [
    setup,
    updateStatus,
    isDesktop,
    inbox,
    sessions,
    activeSessionId,
    favorites,
    favoriteQuotes,
    calendarData,
    readState,
    nowMs,
  ]);

  // Auto-mark chat notifications read when the user opens that conversation.
  useEffect(() => {
    if (!activeSessionId) return;
    const toRead = notifications
      .filter((item) => !item.read && item.sessionId === activeSessionId)
      .map((item) => item.id);
    if (toRead.length === 0) return;
    persistState((current) => ({
      ...current,
      readIds: [...current.readIds, ...toRead],
    }));
  }, [activeSessionId, notifications, persistState]);

  const markRead = useCallback((id: string) => {
    persistState((current) => (
      current.readIds.includes(id)
        ? current
        : { ...current, readIds: [...current.readIds, id] }
    ));
  }, [persistState]);

  const markAllRead = useCallback((ids?: readonly string[]) => {
    const targetSet = ids ? new Set(ids) : null;
    const unreadIds = notifications
      .filter((item) => !item.read && (!targetSet || targetSet.has(item.id)))
      .map((item) => item.id);
    if (unreadIds.length === 0) return;
    persistState((current) => ({
      ...current,
      readIds: [...current.readIds, ...unreadIds],
    }));
  }, [notifications, persistState]);

  const dismiss = useCallback((id: string) => {
    persistState((current) => ({
      readIds: current.readIds.includes(id) ? current.readIds : [...current.readIds, id],
      dismissedIds: current.dismissedIds.includes(id) ? current.dismissedIds : [...current.dismissedIds, id],
    }));
  }, [persistState]);

  const clearDismissible = useCallback((ids?: readonly string[]) => {
    const targetSet = ids ? new Set(ids) : null;
    const clearIds = notifications
      .filter((item) => item.dismissible && (!targetSet || targetSet.has(item.id)))
      .map((item) => item.id);
    if (clearIds.length === 0) return;
    persistState((current) => ({
      readIds: [...current.readIds, ...clearIds],
      dismissedIds: [...current.dismissedIds, ...clearIds],
    }));
  }, [notifications, persistState]);

  const unreadCount = useMemo(() => countUnread(notifications), [notifications]);

  return {
    notifications,
    unreadCount,
    hasFavorites: favorites.length > 0,
    nowMs,
    markRead,
    markAllRead,
    dismiss,
    clearDismissible,
  };
}
