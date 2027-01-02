'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useNotifications } from './useNotifications';
import {
  CLOSE_NOTIFICATIONS_EVENT,
  countUnread,
  filterNotifications,
  formatNotificationAge,
  type AppNotification,
  type NotificationCategory,
  type NotificationFilter,
} from '@/shared/notifications';

const FILTER_TABS: Array<{ value: NotificationFilter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'market', label: 'Market' },
  { value: 'chat', label: 'Chat' },
  { value: 'system', label: 'System' },
];

export function NotificationCenter() {
  const router = useRouter();
  const {
    notifications,
    unreadCount,
    hasFavorites,
    nowMs,
    markRead,
    markAllRead,
    dismiss,
    clearDismissible,
  } = useNotifications();

  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<NotificationFilter>('all');
  const hostRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const closeExternal = () => setOpen(false);
    window.addEventListener(CLOSE_NOTIFICATIONS_EVENT, closeExternal);
    return () => window.removeEventListener(CLOSE_NOTIFICATIONS_EVENT, closeExternal);
  }, []);

  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const onPointerDown = (event: MouseEvent) => {
      if (hostRef.current && !hostRef.current.contains(event.target as Node)) close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        close();
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const visible = useMemo(
    () => filterNotifications(notifications, filter),
    [notifications, filter],
  );

  const visibleUnreadIds = useMemo(
    () => visible.filter((item) => !item.read).map((item) => item.id),
    [visible],
  );

  const visibleDismissibleIds = useMemo(
    () => visible.filter((item) => item.dismissible).map((item) => item.id),
    [visible],
  );

  const runAction = (item: AppNotification) => {
    markRead(item.id);
    setOpen(false);
    if (item.action.kind === 'route') {
      router.push(item.action.href);
    } else if (item.action.kind === 'event') {
      window.dispatchEvent(new CustomEvent(item.action.name, { detail: item.action.detail }));
    }
  };

  const handleTabKeyDown = (event: React.KeyboardEvent, index: number) => {
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      setFilter(FILTER_TABS[(index + 1) % FILTER_TABS.length].value);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      setFilter(FILTER_TABS[(index - 1 + FILTER_TABS.length) % FILTER_TABS.length].value);
    }
  };

  const bellLabel = unreadCount > 0
    ? `Notifications — ${unreadCount} unread`
    : 'Notifications';

  const emptyMessage = (() => {
    if (filter === 'market') {
      return hasFavorites
        ? 'No active watchlist movers or exchange bells right now.'
        : 'Star tickers to track watchlist movers and market bells.';
    }
    if (filter === 'chat') {
      return 'Background chat replies and interrupted threads show up here.';
    }
    if (filter === 'system') {
      return 'Provider setup and desktop update notices are all clear.';
    }
    return "You're all caught up.";
  })();

  return (
    <div ref={hostRef} className="app-menu-alerts">
      <button
        ref={triggerRef}
        type="button"
        className={`app-menu-icon-button app-menu-alerts-button${open ? ' is-open' : ''}${unreadCount > 0 ? ' has-alerts' : ''}`}
        aria-label={bellLabel}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={bellLabel}
        onClick={() => setOpen((value) => !value)}
      >
        <i className={unreadCount > 0 || open ? 'fa-solid fa-bell' : 'fa-regular fa-bell'} aria-hidden="true"></i>
        {!open && unreadCount > 0 && (
          <span className="app-menu-alerts-badge" aria-hidden="true">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Notifications"
          className="app-menu-dropdown app-menu-alerts-panel"
        >
          <div className="app-menu-alerts-top">
            <div className="app-menu-alerts-header">
              <span>NOTIFICATIONS</span>
              {unreadCount > 0 && (
                <span className="app-menu-alerts-pill">{unreadCount}</span>
              )}
            </div>
            <div className="app-menu-alerts-controls">
              {visibleUnreadIds.length > 0 && (
                <button
                  type="button"
                  className="app-menu-alerts-text-btn"
                  onClick={() => markAllRead(visibleUnreadIds)}
                >
                  Mark read
                </button>
              )}
              {visibleDismissibleIds.length > 0 && (
                <button
                  type="button"
                  className="app-menu-alerts-text-btn"
                  onClick={() => clearDismissible(visibleDismissibleIds)}
                >
                  Clear
                </button>
              )}
            </div>
          </div>

          <div className="app-menu-alerts-tabs" role="tablist" aria-label="Notification categories">
            {FILTER_TABS.map((tab, index) => {
              const active = filter === tab.value;
              const tabUnread = tab.value === 'all'
                ? unreadCount
                : countUnread(notifications, tab.value as NotificationCategory);
              return (
                <button
                  key={tab.value}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  className={`app-menu-alerts-tab${active ? ' is-active' : ''}`}
                  onClick={() => setFilter(tab.value)}
                  onKeyDown={(event) => handleTabKeyDown(event, index)}
                >
                  <span>{tab.label}</span>
                  {tabUnread > 0 && !active && (
                    <span className="app-menu-alerts-tab-dot" aria-hidden="true" />
                  )}
                </button>
              );
            })}
          </div>

          {visible.length > 0 ? (
            <div className="app-menu-alerts-list">
              {visible.map((item) => {
                const meta = item.metric ?? formatNotificationAge(item.timestamp, nowMs);
                const fullTooltip = item.detail ? `${item.title} — ${item.detail}` : item.title;
                return (
                  <div
                    key={item.id}
                    className={`app-menu-alerts-item${item.read ? ' is-read' : ' is-unread'}${item.dismissible ? ' is-dismissible' : ''}`}
                  >
                    <button
                      type="button"
                      className="app-menu-alerts-row"
                      title={fullTooltip}
                      onClick={() => runAction(item)}
                    >
                      <span
                        className={`app-menu-alerts-unread-dot${item.read ? ' is-hidden' : ''}`}
                        aria-hidden="true"
                      />
                      <span className={`app-menu-alerts-icon is-${item.severity}`} aria-hidden="true">
                        <i className={item.icon} />
                      </span>
                      <span className="app-menu-alerts-body">
                        <span className="app-menu-alerts-title">{item.title}</span>
                        {item.detail && (
                          <span className="app-menu-alerts-detail">{item.detail}</span>
                        )}
                      </span>
                      {meta && (
                        <span className={`app-menu-alerts-meta is-${item.severity}`}>
                          {meta}
                        </span>
                      )}
                    </button>
                    {item.dismissible && (
                      <button
                        type="button"
                        className="app-menu-alerts-dismiss"
                        aria-label={`Dismiss ${item.title}`}
                        title="Dismiss"
                        onClick={(event) => {
                          event.stopPropagation();
                          dismiss(item.id);
                        }}
                      >
                        <i className="fa-solid fa-xmark" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="app-menu-alerts-empty">{emptyMessage}</div>
          )}
        </div>
      )}
    </div>
  );
}
