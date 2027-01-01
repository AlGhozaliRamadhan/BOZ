'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import styles from '../ticker/[ticker]/TickerPage.module.css';
import db from '../page.module.css';
import {
  DEFAULT_WIRE_LIMIT,
  WIRE_DESK_LABEL,
  WIRE_DISPLAY_LIMIT,
  availableWireDesks,
  filterWireByDesk,
  formatWireAge,
  normalizeWireHeadlines,
  type WireDesk,
  type WireHeadline,
} from '@/shared/market-wire';

const WIRE_REFRESH_MS = 5 * 60 * 1000;
const CLOCK_TICK_MS = 60 * 1000;

export function LiveMarketWire() {
  const router = useRouter();
  const [headlines, setHeadlines] = useState<WireHeadline[]>([]);
  const [desk, setDesk] = useState<WireDesk>('all');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [failed, setFailed] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const mountedRef = useRef(true);

  const loadHeadlines = useCallback(async (mode: 'initial' | 'manual' | 'background') => {
    if (mode === 'initial') setLoading(true);
    if (mode === 'manual') setRefreshing(true);
    try {
      const res = await fetch('/api/market/news');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const payload = (await res.json()) as { headlines?: unknown };
      if (!mountedRef.current) return;
      const normalized = normalizeWireHeadlines(payload?.headlines, DEFAULT_WIRE_LIMIT);
      setHeadlines(normalized);
      setFailed(false);
      setNowMs(Date.now());
    } catch {
      if (mountedRef.current) setFailed(true);
    } finally {
      if (mountedRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void loadHeadlines('initial');

    const refreshId = setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadHeadlines('background');
      }
    }, WIRE_REFRESH_MS);

    const tickId = setInterval(() => {
      if (document.visibilityState === 'visible') {
        setNowMs(Date.now());
      }
    }, CLOCK_TICK_MS);

    return () => {
      mountedRef.current = false;
      clearInterval(refreshId);
      clearInterval(tickId);
    };
  }, [loadHeadlines]);

  const desks = useMemo(() => availableWireDesks(headlines), [headlines]);
  const activeDesk: WireDesk = desks.includes(desk) ? desk : 'all';
  const visible = useMemo(
    () => filterWireByDesk(headlines, activeDesk, WIRE_DISPLAY_LIMIT),
    [headlines, activeDesk],
  );

  return (
    <section
      aria-label="Live market wire"
      className={db['wire-panel']}
    >
      <div className={db['panel-head']}>
        <h2 className={db['panel-title']}>LIVE MARKET WIRE</h2>
        <button
          type="button"
          className={db['panel-link']}
          onClick={() => router.push('/news-intel')}
        >
          News Intel →
        </button>
      </div>

      {/* Sleek segmented desk bar (only populated beats, zero 0-count clutter)
          aligned to the exact 26px height of the Watchlist folder bar. */}
      <div className={db['wire-bar']} aria-label="Filter market headlines by desk">
        <div className={db['wire-segments']} role="tablist" aria-label="Market desks">
          {desks.map((id) => {
            const active = activeDesk === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={active}
                className={`${db['wire-seg']}${active ? ` ${db['is-active']}` : ''}`}
                onClick={() => setDesk(id)}
              >
                {WIRE_DESK_LABEL[id]}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          className={`${db['manage-icon']}${refreshing ? ` ${db['is-spinning']}` : ''}`}
          title="Refresh headlines"
          aria-label="Refresh headlines"
          disabled={refreshing}
          onClick={() => void loadHeadlines('manual')}
        >
          <i className="fa-solid fa-rotate-right" aria-hidden="true" />
        </button>
      </div>

      {loading && headlines.length === 0 ? (
        <div className={db['wire-list']} aria-busy="true" aria-label="Loading market headlines">
          {Array.from({ length: WIRE_DISPLAY_LIMIT }, (_, index) => (
            <div key={`wire-skel-${index}`} className={db['wire-skel-row']}>
              <span className={styles['skel']} style={{ width: '84%', height: '11px' }} />
              <span className={styles['skel']} style={{ width: '38%', height: '9px' }} />
            </div>
          ))}
        </div>
      ) : visible.length > 0 ? (
        <div className={db['wire-list']}>
          {visible.map((item, index) => {
            const age = formatWireAge(item.timestamp, nowMs);
            const toneClass =
              item.sentiment === 'bullish'
                ? db['is-bull']
                : item.sentiment === 'bearish'
                  ? db['is-bear']
                  : db['is-neutral'];
            const content = (
              <>
                <span className={`${db['wire-dot']} ${toneClass}`} aria-hidden="true" />
                <div className={db['wire-body']}>
                  <span className={db['wire-headline']}>{item.title}</span>
                  <div className={db['wire-meta']}>
                    {activeDesk === 'all' && item.desk && (
                      <span className={db['wire-desk']}>{WIRE_DESK_LABEL[item.desk]}</span>
                    )}
                    <span className={db['wire-source']}>{item.source}</span>
                    {item.impact === 'high' && (
                      <span className={db['wire-impact']}>HIGH</span>
                    )}
                    {age && <span className={db['wire-age']}>{age}</span>}
                  </div>
                </div>
                <i
                  className={item.url ? 'fa-solid fa-arrow-up-right-from-square' : 'fa-solid fa-chevron-right'}
                  aria-hidden="true"
                />
              </>
            );

            if (item.url) {
              return (
                <a
                  key={`${item.url}-${index}`}
                  href={item.url}
                  target="_blank"
                  rel="noreferrer"
                  className={db['wire-row']}
                  title={`${item.source} — ${item.title}`}
                >
                  {content}
                </a>
              );
            }

            return (
              <button
                key={`${item.title}-${index}`}
                type="button"
                className={db['wire-row']}
                onClick={() => router.push('/news-intel')}
                title={`${item.source} — ${item.title}`}
              >
                {content}
              </button>
            );
          })}
        </div>
      ) : (
        <div className={db['wire-empty']}>
          <p className={db['wire-empty-text']}>
            {failed
              ? 'Market headlines are unreachable right now.'
              : 'No fresh headlines landed yet.'}
          </p>
          <button
            type="button"
            className={db['wire-retry']}
            onClick={() => void loadHeadlines('initial')}
          >
            RETRY
          </button>
        </div>
      )}
    </section>
  );
}
