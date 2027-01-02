import { describe, expect, it } from 'vitest';
import {
  OPEN_UPDATE_PROMPT_EVENT,
  appendNotificationInbox,
  buildChatErrorNotifications,
  buildMarketCalendarNotifications,
  buildMoverNotifications,
  buildSetupNotifications,
  buildUpdateNotifications,
  countUnread,
  filterNotifications,
  formatNotificationAge,
  inboxToDrafts,
  mergeNotifications,
  moverThresholdForSymbol,
  pruneNotificationInbox,
  readNotificationInbox,
  readNotificationState,
  writeNotificationState,
  type NotificationDraft,
  type NotificationStorage,
} from '../src/shared/notifications.js';
import type { CalendarServiceResult } from '../src/shared/market-calendar.js';

function createStorage(initial: Record<string, string> = {}): NotificationStorage & { values: Record<string, string> } {
  const values = { ...initial };
  return {
    values,
    getItem: (key) => (key in values ? values[key] : null),
    setItem: (key, value) => {
      values[key] = value;
    },
  };
}

describe('notifications domain builders', () => {
  it('applies asset-class thresholds, suppresses closed markets, and ranks movers by magnitude', () => {
    expect(moverThresholdForSymbol('EURUSD=X')).toBe(1);
    expect(moverThresholdForSymbol('NVDA')).toBe(3);
    expect(moverThresholdForSymbol('BTC-USD')).toBe(5);

    const now = Date.UTC(2027, 0, 4, 15, 0, 0);
    const items = buildMoverNotifications(
      ['AAPL', 'NVDA', 'BTC-USD', 'ETH-USD', 'EURUSD=X', 'TSLA'],
      {
        AAPL: { changePercent: 1.4, marketState: 'REGULAR' },
        NVDA: { changePercent: -4.25, marketState: 'REGULAR' },
        'BTC-USD': { changePercent: 6.1, marketState: 'REGULAR' },
        'ETH-USD': { changePercent: 3.5, marketState: 'REGULAR' }, // below 5% crypto threshold
        'EURUSD=X': { changePercent: -1.4, marketState: 'REGULAR' }, // above 1% FX threshold
        TSLA: { changePercent: 9.0, marketState: 'CLOSED' }, // closed market must not re-fire
      },
      now,
    );

    expect(items.map((item) => item.metric)).toEqual(['+6.10%', '-4.25%', '-1.40%']);
    expect(items[0].detail).toContain('±5%');
    expect(items[1].detail).toContain('±3%');
    expect(items[2].title).toContain('EUR/USD');
    expect(items[2].detail).toContain('±1%');
    expect(items[0].action).toEqual({ kind: 'route', href: '/ticker/BTC-USD' });

    // Stable timestamp does not churn as seconds pass within the same day.
    const later = buildMoverNotifications(['NVDA'], { NVDA: { changePercent: -4.25, marketState: 'REGULAR' } }, now + 60_000);
    expect(later[0].timestamp).toBe(items[1].timestamp);
  });

  it('uses exchange timezones for bells and holidays, skips weekend holidays, and scopes by watchlist', () => {
    // 2027-01-05 01:00 UTC = Tuesday 08:00 WIB (IDX = Tue) AND Monday 20:00 ET (US = Mon).
    const crossTzMoment = Date.UTC(2027, 0, 5, 1, 0, 0);
    const calendar: CalendarServiceResult = {
      generatedAt: crossTzMoment,
      idx: {
        market: 'idx',
        fetchedAt: crossTzMoment,
        source: 'ok',
        holidays: [{ date: '2027-01-05', name: 'IDX Tuesday Holiday' }],
      },
      us: {
        market: 'us',
        fetchedAt: crossTzMoment,
        source: 'ok',
        holidays: [
          { date: '2027-01-04', name: 'US Monday Holiday' },
          { date: '2027-01-05', name: 'US Tuesday Holiday' },
        ],
      },
    };

    const crossItems = buildMarketCalendarNotifications(calendar, crossTzMoment);
    expect(crossItems.some((item) => item.title === 'IDX closed today' && item.detail === 'IDX Tuesday Holiday')).toBe(true);
    expect(crossItems.some((item) => item.title === 'US closed today' && item.detail === 'US Monday Holiday')).toBe(true);
    expect(crossItems.some((item) => item.detail === 'US Tuesday Holiday')).toBe(false);

    // Watchlist with only US stocks skips IDX alerts.
    const usOnly = buildMarketCalendarNotifications(calendar, crossTzMoment, ['NVDA', 'AAPL']);
    expect(usOnly.every((item) => !item.title.startsWith('IDX'))).toBe(true);

    // Weekend holiday (Saturday 2027-01-02) must NOT emit "closed today".
    const saturday = Date.UTC(2027, 0, 2, 10, 0, 0);
    const weekendCal: CalendarServiceResult = {
      generatedAt: saturday,
      idx: { market: 'idx', fetchedAt: saturday, source: 'ok', holidays: [{ date: '2027-01-02', name: 'Weekend Holiday' }] },
      us: { market: 'us', fetchedAt: saturday, source: 'ok', holidays: [] },
    };
    expect(buildMarketCalendarNotifications(weekendCal, saturday)).toEqual([]);

    // Opening bell (15m before IDX open at 09:00 WIB = 02:00 UTC on Monday 2027-01-04).
    const preIdxOpen = Date.UTC(2027, 0, 4, 1, 45, 0);
    const openItems = buildMarketCalendarNotifications(null, preIdxOpen);
    expect(openItems.some((item) => item.id === 'market:bell:idx:open:2027-01-04')).toBe(true);

    // Closing bell (10m before US close at 16:00 ET = 21:00 UTC in Jan EST).
    const preUsClose = Date.UTC(2027, 0, 4, 20, 50, 0);
    const closeItems = buildMarketCalendarNotifications(null, preUsClose);
    expect(closeItems.some((item) => item.id === 'market:bell:us:close:2027-01-04')).toBe(true);
  });

  it('surfaces only recent (<=48h) background error/interrupted chat sessions', () => {
    const now = Date.UTC(2027, 0, 5, 12, 0, 0);
    const items = buildChatErrorNotifications(
      [
        { id: 'c1', title: 'NVDA thesis', updatedAt: now - 1000, status: 'done' },
        { id: 'c2', title: 'BBCA deep dive', updatedAt: now - 60_000, status: 'interrupted' },
        { id: 'c3', title: 'Macro outlook', updatedAt: now - 120_000, status: 'error' },
        { id: 'c4', title: 'Foreground failed', updatedAt: now - 30_000, status: 'error' },
        { id: 'c5', title: 'Ancient failure', updatedAt: now - 72 * 60 * 60 * 1000, status: 'error' },
        { id: 'c6', title: 'Live query', updatedAt: now, status: 'streaming' },
      ],
      now,
      'c4',
    );

    expect(items.map((item) => item.sessionId)).toEqual(['c2', 'c3']);
    expect(items[0].severity).toBe('warning');
    expect(items[1].severity).toBe('negative');
    expect(items[1].action).toEqual({ kind: 'route', href: '/chat/c3' });
  });

  it('builds desktop update and provider setup notifications without timestamp churn', () => {
    expect(
      buildUpdateNotifications(
        { phase: 'available', version: '3.0.0', percent: null, message: null, snoozedVersion: null },
        false,
      ),
    ).toEqual([]);

    const available = buildUpdateNotifications(
      { phase: 'available', version: '3.0.0', percent: null, message: null, snoozedVersion: '2.9.9' },
      true,
    );
    expect(available).toHaveLength(1);
    expect(available[0].timestamp).toBe(0);
    expect(formatNotificationAge(available[0].timestamp)).toBe('');
    expect(available[0].action).toEqual({ kind: 'event', name: OPEN_UPDATE_PROMPT_EVENT });

    // Snoozed exact version stays quiet.
    expect(
      buildUpdateNotifications(
        { phase: 'available', version: '3.0.0', percent: null, message: null, snoozedVersion: '3.0.0' },
        true,
      ),
    ).toEqual([]);

    const setupMissingKey = buildSetupNotifications({ configured: false, issue: 'no-credential' });
    expect(setupMissingKey).toHaveLength(1);
    expect(setupMissingKey[0].timestamp).toBe(0);
    expect(buildSetupNotifications({ configured: true, issue: null })).toEqual([]);
  });
});

describe('notifications state, inbox pruning, live titles, and merging', () => {
  it('deduplicates, keeps non-dismissible items, and sorts unread then priority then newest', () => {
    const drafts: NotificationDraft[] = [
      {
        id: 'n1',
        category: 'market',
        severity: 'positive',
        icon: 'fa-solid fa-bolt',
        title: 'Market unread',
        timestamp: 5000,
        priority: 1,
        action: { kind: 'route', href: '/' },
        dismissible: true,
      },
      {
        id: 'n2',
        category: 'chat',
        severity: 'info',
        icon: 'fa-regular fa-comment-dots',
        title: 'Newer read',
        timestamp: 8000,
        priority: 2,
        action: { kind: 'route', href: '/chat/1' },
        dismissible: true,
      },
      {
        id: 'n3',
        category: 'market',
        severity: 'negative',
        icon: 'fa-solid fa-bolt',
        title: 'Dismissed item',
        timestamp: 9000,
        priority: 1,
        action: { kind: 'route', href: '/' },
        dismissible: true,
      },
      {
        id: 'sys1',
        category: 'system',
        severity: 'warning',
        icon: 'fa-solid fa-key',
        title: 'Persistent setup alert',
        timestamp: 0,
        priority: 3,
        action: { kind: 'event', name: 'boz_open_settings' },
        dismissible: false,
      },
    ];

    const merged = mergeNotifications(drafts, {
      readIds: ['n2'],
      dismissedIds: ['n3', 'sys1'],
    });

    expect(merged.map((item) => item.id)).toEqual(['sys1', 'n1', 'n2']);
    expect(countUnread(merged)).toBe(2);
    expect(countUnread(merged, 'market')).toBe(1);
    expect(countUnread(merged, 'chat')).toBe(0);
    expect(filterNotifications(merged, 'system').map((item) => item.id)).toEqual(['sys1']);
  });

  it('round-trips read state, prunes expired/deleted inbox entries, and resolves live chat titles', () => {
    const storage = createStorage();
    writeNotificationState(storage, { readIds: ['a', 'a', 'b'], dismissedIds: ['c'] });
    expect(readNotificationState(storage)).toEqual({ readIds: ['a', 'b'], dismissedIds: ['c'] });

    const now = Date.UTC(2027, 0, 5, 12, 0, 0);
    appendNotificationInbox(
      storage,
      {
        id: 'old',
        category: 'chat',
        severity: 'positive',
        icon: 'fa-regular fa-comment-dots',
        title: 'Chat reply ready',
        detail: 'Old thread',
        timestamp: now - 30 * 60 * 60 * 1000,
        action: { kind: 'route', href: '/chat/old' },
        sessionId: 'old',
      },
      now,
    );
    appendNotificationInbox(
      storage,
      {
        id: 'deleted',
        category: 'chat',
        severity: 'positive',
        icon: 'fa-regular fa-comment-dots',
        title: 'Chat reply ready',
        detail: 'Deleted thread',
        timestamp: now - 10 * 60 * 1000,
        action: { kind: 'route', href: '/chat/deleted' },
        sessionId: 'deleted',
      },
      now,
    );
    appendNotificationInbox(
      storage,
      {
        id: 'fresh',
        category: 'chat',
        severity: 'positive',
        icon: 'fa-regular fa-comment-dots',
        title: 'Chat reply ready',
        detail: 'Untitled chat',
        timestamp: now - 5 * 60 * 1000,
        action: { kind: 'route', href: '/chat/fresh' },
        sessionId: 'fresh',
      },
      now,
    );

    const pruned = pruneNotificationInbox(storage, new Set(['fresh']), now);
    expect(pruned.map((entry) => entry.id)).toEqual(['fresh']);
    expect(readNotificationInbox(storage, now).map((entry) => entry.id)).toEqual(['fresh']);

    const drafts = inboxToDrafts(pruned, [
      { id: 'fresh', title: 'AAPL Valuation Breakdown', updatedAt: now, status: 'done' },
    ]);
    expect(drafts[0].detail).toBe('AAPL Valuation Breakdown');
  });
});
