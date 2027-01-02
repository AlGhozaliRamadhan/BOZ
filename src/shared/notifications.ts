// ─── shared/notifications.ts ─────────────────────────────────────────────────
// Pure notification model, deterministic builders, and localStorage state
// helpers for the unified BOZ Notification Center. No `use client`, no DOM —
// safe to import from client components and Vitest unit tests.

import { fxDisplaySymbol, parseFxSymbol } from './fx';
import {
  MARKET_TIME_ZONES,
  formatCountdown,
  holidaysAsMap,
  sessionSnapshot,
  weekdayIndex,
  zonedParts,
  type CalendarMarket,
  type CalendarServiceResult,
} from './market-calendar';
import type { ChatGenerationStatus } from './chat-generation-status';

export type NotificationCategory = 'market' | 'chat' | 'system';
export type NotificationFilter = 'all' | NotificationCategory;
export type NotificationSeverity = 'info' | 'positive' | 'negative' | 'warning';

export type NotificationAction =
  | { kind: 'route'; href: string }
  | { kind: 'event'; name: string; detail?: Record<string, unknown> };

export interface NotificationDraft {
  id: string;
  category: NotificationCategory;
  severity: NotificationSeverity;
  icon: string;
  title: string;
  detail?: string;
  metric?: string;
  /** Stable epoch ms (0 when a persistent state notice has no meaningful age). */
  timestamp: number;
  /** Optional priority tier (higher sorts first among same read status). */
  priority?: number;
  action: NotificationAction;
  dismissible: boolean;
  /** Optional session id so opening that chat auto-marks it read. */
  sessionId?: string;
}

export interface AppNotification extends NotificationDraft {
  read: boolean;
}

export interface NotificationReadState {
  readIds: string[];
  dismissedIds: string[];
}

export interface NotificationInboxEntry {
  id: string;
  category: NotificationCategory;
  severity: NotificationSeverity;
  icon: string;
  title: string;
  detail?: string;
  metric?: string;
  timestamp: number;
  action: NotificationAction;
  sessionId?: string;
}

export interface NotificationStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface NotificationQuoteLike {
  change?: number;
  changePercent?: number;
  marketState?: string | null;
}

export interface NotificationSessionLike {
  id: string;
  title: string;
  updatedAt: number;
  status: ChatGenerationStatus;
}

export interface NotificationUpdateStatusLike {
  phase: 'idle' | 'available' | 'downloading' | 'installing' | 'error';
  version: string | null;
  percent: number | null;
  message: string | null;
  snoozedVersion: string | null;
}

export interface NotificationSetupLike {
  configured: boolean;
  issue: 'no-credential' | 'no-model' | null;
}

export const NOTIFICATION_STATE_KEY = 'boz_notifications_state_v1';
export const NOTIFICATION_INBOX_KEY = 'boz_notifications_inbox_v1';
export const CHAT_STREAM_FINISHED_EVENT = 'boz_chat_stream_finished';
export const OPEN_UPDATE_PROMPT_EVENT = 'boz_open_update_prompt';
export const NOTIFICATIONS_CLEARED_EVENT = 'boz_notifications_cleared';
export const CLOSE_NOTIFICATIONS_EVENT = 'boz_close_notifications';

const MAX_STATE_IDS = 200;
const MAX_INBOX_ITEMS = 20;
const INBOX_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const CHAT_ERROR_MAX_AGE_MS = 48 * 60 * 60 * 1000;
const OPENING_BELL_WINDOW_MIN = 30;
const CLOSING_BELL_WINDOW_MIN = 15;

const MARKET_NAMES: Record<CalendarMarket, string> = {
  idx: 'IDX',
  us: 'US',
};

const EMPTY_READ_STATE: NotificationReadState = {
  readIds: [],
  dismissedIds: [],
};

// ─── Storage helpers ─────────────────────────────────────────────────────────

function sanitizeIdList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string' || !item.trim() || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out.slice(-MAX_STATE_IDS);
}

export function readNotificationState(storage: NotificationStorage): NotificationReadState {
  try {
    const raw = storage.getItem(NOTIFICATION_STATE_KEY);
    if (!raw) return { readIds: [], dismissedIds: [] };
    const parsed = JSON.parse(raw) as Partial<NotificationReadState>;
    if (!parsed || typeof parsed !== 'object') return { readIds: [], dismissedIds: [] };
    return {
      readIds: sanitizeIdList(parsed.readIds),
      dismissedIds: sanitizeIdList(parsed.dismissedIds),
    };
  } catch {
    return { ...EMPTY_READ_STATE, readIds: [], dismissedIds: [] };
  }
}

export function writeNotificationState(
  storage: NotificationStorage,
  state: NotificationReadState,
): void {
  try {
    const bounded: NotificationReadState = {
      readIds: sanitizeIdList(state.readIds),
      dismissedIds: sanitizeIdList(state.dismissedIds),
    };
    storage.setItem(NOTIFICATION_STATE_KEY, JSON.stringify(bounded));
  } catch {
    // Best-effort persistence only.
  }
}

function isValidAction(raw: unknown): raw is NotificationAction {
  if (!raw || typeof raw !== 'object') return false;
  const candidate = raw as Record<string, unknown>;
  if (candidate.kind === 'route') return typeof candidate.href === 'string' && candidate.href.startsWith('/');
  if (candidate.kind === 'event') return typeof candidate.name === 'string' && candidate.name.length > 0;
  return false;
}

function sanitizeInboxEntry(raw: unknown): NotificationInboxEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Partial<NotificationInboxEntry>;
  if (typeof item.id !== 'string' || !item.id.trim()) return null;
  if (item.category !== 'market' && item.category !== 'chat' && item.category !== 'system') return null;
  if (
    item.severity !== 'info' &&
    item.severity !== 'positive' &&
    item.severity !== 'negative' &&
    item.severity !== 'warning'
  ) {
    return null;
  }
  if (typeof item.icon !== 'string' || !item.icon.trim()) return null;
  if (typeof item.title !== 'string' || !item.title.trim()) return null;
  if (typeof item.timestamp !== 'number' || !Number.isFinite(item.timestamp)) return null;
  if (!isValidAction(item.action)) return null;

  return {
    id: item.id,
    category: item.category,
    severity: item.severity,
    icon: item.icon,
    title: item.title,
    ...(typeof item.detail === 'string' && item.detail ? { detail: item.detail } : {}),
    ...(typeof item.metric === 'string' && item.metric ? { metric: item.metric } : {}),
    timestamp: item.timestamp,
    action: item.action,
    ...(typeof item.sessionId === 'string' && item.sessionId ? { sessionId: item.sessionId } : {}),
  };
}

export function readNotificationInbox(
  storage: NotificationStorage,
  nowMs = Date.now(),
): NotificationInboxEntry[] {
  try {
    const raw = storage.getItem(NOTIFICATION_INBOX_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const cutoff = nowMs - INBOX_MAX_AGE_MS;
    const seen = new Set<string>();
    const entries: NotificationInboxEntry[] = [];
    for (const candidate of parsed) {
      const clean = sanitizeInboxEntry(candidate);
      if (!clean || clean.timestamp < cutoff || seen.has(clean.id)) continue;
      seen.add(clean.id);
      entries.push(clean);
    }
    return entries
      .sort((a, b) => b.timestamp - a.timestamp)
      .slice(0, MAX_INBOX_ITEMS);
  } catch {
    return [];
  }
}

export function appendNotificationInbox(
  storage: NotificationStorage,
  entry: NotificationInboxEntry,
  nowMs = Date.now(),
): NotificationInboxEntry[] {
  const existing = readNotificationInbox(storage, nowMs).filter((item) => item.id !== entry.id);
  const next = [entry, ...existing]
    .sort((a, b) => b.timestamp - a.timestamp)
    .slice(0, MAX_INBOX_ITEMS);
  try {
    storage.setItem(NOTIFICATION_INBOX_KEY, JSON.stringify(next));
  } catch {
    // Best-effort persistence only.
  }
  return next;
}

/** Removes chat inbox entries whose sessions were deleted. */
export function pruneNotificationInbox(
  storage: NotificationStorage,
  validSessionIds: ReadonlySet<string>,
  nowMs = Date.now(),
): NotificationInboxEntry[] {
  const existing = readNotificationInbox(storage, nowMs);
  const next = existing.filter((entry) => !entry.sessionId || validSessionIds.has(entry.sessionId));
  if (next.length !== existing.length) {
    try {
      storage.setItem(NOTIFICATION_INBOX_KEY, JSON.stringify(next));
    } catch {
      // Best-effort persistence only.
    }
  }
  return next;
}

/** Converts inbox entries to drafts, resolving live session titles and dropping deleted threads. */
export function inboxToDrafts(
  entries: readonly NotificationInboxEntry[],
  sessions?: readonly NotificationSessionLike[],
): NotificationDraft[] {
  const sessionMap = sessions ? new Map(sessions.map((s) => [s.id, s])) : null;
  const out: NotificationDraft[] = [];

  for (const entry of entries) {
    if (entry.sessionId && sessionMap) {
      const live = sessionMap.get(entry.sessionId);
      if (!live) continue; // Session was deleted.
      out.push({
        ...entry,
        detail: live.title.trim() || entry.detail,
        priority: 2,
        dismissible: true,
      });
      continue;
    }
    out.push({
      ...entry,
      priority: 2,
      dismissible: true,
    });
  }

  return out;
}

// ─── Asset-class & market helpers ────────────────────────────────────────────

function isCryptoTicker(symbol: string): boolean {
  return /-(USD|USDT|EUR|GBP|BTC|ETH)$/i.test(symbol);
}

function isIdxTicker(symbol: string): boolean {
  return /\.JK$/i.test(symbol) || symbol === '^JKSE';
}

/** Asset-class-aware move threshold: FX ±1%, equities ±3%, crypto ±5%. */
export function moverThresholdForSymbol(symbol: string, overridePct?: number): number {
  if (typeof overridePct === 'number' && Number.isFinite(overridePct) && overridePct > 0) {
    return overridePct;
  }
  if (parseFxSymbol(symbol)) return 1;
  if (isCryptoTicker(symbol)) return 5;
  return 3;
}

/** Exchange date key used to key mover IDs so Friday moves don't split across local midnight. */
function moverDateKeyForSymbol(symbol: string, nowMs: number): string {
  if (isIdxTicker(symbol)) return zonedParts(MARKET_TIME_ZONES.idx, nowMs).dateKey;
  if (isCryptoTicker(symbol) || parseFxSymbol(symbol)) return zonedParts('UTC', nowMs).dateKey;
  return zonedParts(MARKET_TIME_ZONES.us, nowMs).dateKey;
}

function isClosedMarketState(state: string | null | undefined): boolean {
  if (typeof state !== 'string') return false;
  const upper = state.trim().toUpperCase();
  return upper === 'CLOSED' || upper === 'POSTPOST';
}

/** Infers which exchange calendars matter for the user's watchlist (falls back to both). */
function relevantCalendarMarkets(favorites?: readonly string[]): CalendarMarket[] {
  if (!favorites || favorites.length === 0) return ['idx', 'us'];
  let hasIdx = false;
  let hasUs = false;
  for (const raw of favorites) {
    const symbol = raw.trim().toUpperCase();
    if (!symbol || isCryptoTicker(symbol) || parseFxSymbol(symbol)) continue;
    if (isIdxTicker(symbol)) hasIdx = true;
    else hasUs = true;
  }
  if (hasIdx && !hasUs) return ['idx'];
  if (hasUs && !hasIdx) return ['us'];
  return ['idx', 'us'];
}

function utcDayEpoch(dateKey: string): number {
  const parsed = Date.parse(`${dateKey}T00:00:00Z`);
  return Number.isFinite(parsed) ? parsed : 0;
}

// ─── Domain builders ─────────────────────────────────────────────────────────

/** Watchlist movers meeting their asset-class threshold while the market is active. */
export function buildMoverNotifications(
  favorites: readonly string[],
  quotes: Record<string, NotificationQuoteLike>,
  nowMs = Date.now(),
  thresholdOverridePct?: number,
): NotificationDraft[] {
  const qualifying: Array<{ ticker: string; change: number; threshold: number }> = [];
  const seen = new Set<string>();

  for (const raw of favorites) {
    const ticker = raw.trim().toUpperCase();
    if (!ticker || seen.has(ticker)) continue;
    seen.add(ticker);
    const quote = quotes[ticker];
    if (!quote || isClosedMarketState(quote.marketState)) continue;
    const change = quote.changePercent;
    if (typeof change !== 'number' || !Number.isFinite(change)) continue;
    const threshold = moverThresholdForSymbol(ticker, thresholdOverridePct);
    if (Math.abs(change) < threshold) continue;
    qualifying.push({ ticker, change, threshold });
  }

  qualifying.sort((a, b) => Math.abs(b.change) - Math.abs(a.change));

  return qualifying.map(({ ticker, change, threshold }) => {
    const up = change >= 0;
    const dateKey = moverDateKeyForSymbol(ticker, nowMs);
    const stableTs = utcDayEpoch(dateKey) + Math.min(86_399_000, Math.round(Math.abs(change) * 100));
    return {
      id: `mover:${ticker}:${dateKey}`,
      category: 'market',
      severity: up ? 'positive' : 'negative',
      icon: up ? 'fa-solid fa-arrow-trend-up' : 'fa-solid fa-arrow-trend-down',
      title: `${fxDisplaySymbol(ticker)} ${up ? 'surged' : 'dropped'} today`,
      detail: `Watchlist mover (±${threshold}% threshold)`,
      metric: `${up ? '+' : ''}${change.toFixed(2)}%`,
      timestamp: stableTs,
      priority: 1,
      action: { kind: 'route', href: `/ticker/${encodeURIComponent(ticker)}` },
      dismissible: true,
    };
  });
}

/** Exchange opening/closing bell warnings and weekday exchange holidays (in exchange TZ). */
export function buildMarketCalendarNotifications(
  calendarData: CalendarServiceResult | null,
  nowMs = Date.now(),
  favorites?: readonly string[],
): NotificationDraft[] {
  const out: NotificationDraft[] = [];
  const markets = relevantCalendarMarkets(favorites);

  for (const market of markets) {
    const label = MARKET_NAMES[market];
    const tz = MARKET_TIME_ZONES[market];
    const marketDateKey = zonedParts(tz, nowMs).dateKey;
    const holidays = calendarData?.[market]?.holidays;
    const snap = sessionSnapshot(market, nowMs, holidays);

    if (snap.state === 'pre' && snap.minutesToBoundary > 0 && snap.minutesToBoundary <= OPENING_BELL_WINDOW_MIN) {
      out.push({
        id: `market:bell:${market}:open:${marketDateKey}`,
        category: 'market',
        severity: 'info',
        icon: 'fa-regular fa-clock',
        title: `${label} market opening soon`,
        detail: `Session opens in ${formatCountdown(snap.minutesToBoundary)}`,
        metric: `in ${formatCountdown(snap.minutesToBoundary)}`,
        timestamp: snap.boundaryEpoch - OPENING_BELL_WINDOW_MIN * 60_000,
        priority: 2,
        action: { kind: 'route', href: '/' },
        dismissible: true,
      });
    } else if (snap.state === 'open' && snap.minutesToBoundary > 0 && snap.minutesToBoundary <= CLOSING_BELL_WINDOW_MIN) {
      out.push({
        id: `market:bell:${market}:close:${marketDateKey}`,
        category: 'market',
        severity: 'warning',
        icon: 'fa-regular fa-clock',
        title: `${label} market closing soon`,
        detail: `Final ${formatCountdown(snap.minutesToBoundary)} before close`,
        metric: `${formatCountdown(snap.minutesToBoundary)} left`,
        timestamp: snap.boundaryEpoch - CLOSING_BELL_WINDOW_MIN * 60_000,
        priority: 2,
        action: { kind: 'route', href: '/' },
        dismissible: true,
      });
    }

    // Only emit holiday closure notices on actual weekdays in the exchange's own calendar.
    if (holidays?.length && weekdayIndex(marketDateKey) < 5) {
      const todayHoliday = holidaysAsMap(holidays).get(marketDateKey);
      if (todayHoliday) {
        out.push({
          id: `market:holiday:${market}:${marketDateKey}`,
          category: 'market',
          severity: 'info',
          icon: 'fa-regular fa-calendar-xmark',
          title: `${label} closed today`,
          detail: todayHoliday,
          metric: 'Holiday',
          timestamp: utcDayEpoch(marketDateKey),
          priority: 1,
          action: { kind: 'route', href: '/' },
          dismissible: true,
        });
      }
    }
  }

  return out;
}

/** Recent chat threads (last 48h) that stopped with an error or interruption. */
export function buildChatErrorNotifications(
  sessions: readonly NotificationSessionLike[],
  nowMs = Date.now(),
  activeSessionId?: string | null,
): NotificationDraft[] {
  const cutoff = nowMs - CHAT_ERROR_MAX_AGE_MS;
  const out: NotificationDraft[] = [];

  for (const session of sessions) {
    if (session.status !== 'error' && session.status !== 'interrupted') continue;
    if (activeSessionId && session.id === activeSessionId) continue;
    if (!Number.isFinite(session.updatedAt) || session.updatedAt < cutoff) continue;

    const isError = session.status === 'error';
    const title = session.title.trim() || 'Untitled chat';
    out.push({
      id: `chat:${session.status}:${session.id}:${session.updatedAt}`,
      category: 'chat',
      severity: isError ? 'negative' : 'warning',
      icon: 'fa-solid fa-triangle-exclamation',
      title: isError ? 'Chat response failed' : 'Chat interrupted',
      detail: title,
      metric: isError ? 'Retry' : 'Resume',
      timestamp: session.updatedAt,
      priority: 2,
      action: { kind: 'route', href: `/chat/${encodeURIComponent(session.id)}` },
      dismissible: true,
      sessionId: session.id,
    });
  }
  return out;
}

/** Desktop host update availability, live install progress, or update error. */
export function buildUpdateNotifications(
  status: NotificationUpdateStatusLike,
  isDesktop: boolean,
): NotificationDraft[] {
  if (!isDesktop) return [];

  if (status.phase === 'available' && status.version && status.snoozedVersion !== status.version) {
    return [{
      id: `update:available:${status.version}`,
      category: 'system',
      severity: 'info',
      icon: 'fa-solid fa-arrow-up-from-bracket',
      title: `BOZ v${status.version} available`,
      detail: 'Ready to install desktop update',
      metric: `v${status.version}`,
      timestamp: 0,
      priority: 1,
      action: { kind: 'event', name: OPEN_UPDATE_PROMPT_EVENT },
      dismissible: false,
    }];
  }

  if (status.phase === 'downloading' || status.phase === 'installing') {
    const pct = typeof status.percent === 'number' ? `${status.percent}%` : undefined;
    return [{
      id: `update:progress:${status.version ?? 'active'}`,
      category: 'system',
      severity: 'info',
      icon: 'fa-solid fa-arrow-rotate-right',
      title: status.phase === 'downloading' ? 'Downloading BOZ update' : 'Installing BOZ update',
      detail: status.version ? `Version v${status.version}` : 'Desktop updater in progress',
      metric: pct,
      timestamp: 0,
      priority: 3,
      action: { kind: 'event', name: OPEN_UPDATE_PROMPT_EVENT },
      dismissible: false,
    }];
  }

  if (status.phase === 'error') {
    return [{
      id: `update:error:${status.message ?? 'failed'}`,
      category: 'system',
      severity: 'warning',
      icon: 'fa-solid fa-triangle-exclamation',
      title: 'Update check failed',
      detail: status.message || 'Open updater to view details',
      metric: 'Retry',
      timestamp: 0,
      priority: 2,
      action: { kind: 'event', name: OPEN_UPDATE_PROMPT_EVENT },
      dismissible: true,
    }];
  }

  return [];
}

/** Active AI provider setup health: clears automatically once configured. */
export function buildSetupNotifications(
  setup: NotificationSetupLike | null,
): NotificationDraft[] {
  if (!setup || setup.configured) return [];

  if (setup.issue === 'no-credential') {
    return [{
      id: 'setup:no-credential',
      category: 'system',
      severity: 'warning',
      icon: 'fa-solid fa-key',
      title: 'AI provider needs a credential',
      detail: 'Add an API key in Providers to enable chat',
      metric: 'Setup',
      timestamp: 0,
      priority: 3,
      action: { kind: 'event', name: 'boz_open_settings', detail: { tab: 'providers' } },
      dismissible: false,
    }];
  }

  if (setup.issue === 'no-model') {
    return [{
      id: 'setup:no-model',
      category: 'system',
      severity: 'warning',
      icon: 'fa-solid fa-sliders',
      title: 'No AI model selected',
      detail: 'Pick an active model in Providers',
      metric: 'Setup',
      timestamp: 0,
      priority: 3,
      action: { kind: 'event', name: 'boz_open_settings', detail: { tab: 'providers' } },
      dismissible: false,
    }];
  }

  return [];
}

// ─── Aggregation & selectors ─────────────────────────────────────────────────

/** Deduplicates drafts, drops dismissed dismissible items, applies read state,
 *  and orders unread items ahead of read items (priority then newest first). */
export function mergeNotifications(
  drafts: readonly NotificationDraft[],
  state: NotificationReadState,
): AppNotification[] {
  const readSet = new Set(state.readIds);
  const dismissedSet = new Set(state.dismissedIds);
  const seen = new Set<string>();
  const merged: AppNotification[] = [];

  for (const draft of drafts) {
    if (!draft.id || seen.has(draft.id)) continue;
    if (draft.dismissible && dismissedSet.has(draft.id)) continue;
    seen.add(draft.id);
    merged.push({
      ...draft,
      read: readSet.has(draft.id),
    });
  }

  return merged.sort((a, b) => {
    if (a.read !== b.read) return a.read ? 1 : -1;
    const prioDiff = (b.priority ?? 0) - (a.priority ?? 0);
    if (prioDiff !== 0) return prioDiff;
    return b.timestamp - a.timestamp;
  });
}

export function filterNotifications(
  items: readonly AppNotification[],
  filter: NotificationFilter,
): AppNotification[] {
  if (filter === 'all') return [...items];
  return items.filter((item) => item.category === filter);
}

export function countUnread(
  items: readonly AppNotification[],
  category?: NotificationCategory,
): number {
  let count = 0;
  for (const item of items) {
    if (item.read) continue;
    if (category && item.category !== category) continue;
    count += 1;
  }
  return count;
}

export function formatNotificationAge(timestamp: number, nowMs = Date.now()): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return '';
  const diffSec = Math.max(0, Math.floor((nowMs - timestamp) / 1000));
  if (diffSec < 60) return 'now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  return `${Math.floor(diffHr / 24)}d`;
}
