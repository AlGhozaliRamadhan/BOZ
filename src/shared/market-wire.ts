import { classifyHeadline, type HeadlineSentiment } from './news-sentiment';

export interface RawWireHeadline {
  title?: unknown;
  source?: unknown;
  timestamp?: unknown;
  url?: unknown;
  impact?: unknown;
  category?: unknown;
}

export type WireDesk = 'all' | 'stocks' | 'macro' | 'crypto' | 'idx' | 'fx';
export type WireItemDesk = Exclude<WireDesk, 'all'>;

export interface WireHeadline {
  title: string;
  source: string;
  timestamp: string;
  url: string | null;
  impact: 'high' | 'medium' | 'low' | null;
  category: string | null;
  desk: WireItemDesk | null;
  sentiment: HeadlineSentiment;
}

export const DEFAULT_WIRE_LIMIT = 36;
export const WIRE_DISPLAY_LIMIT = 5;

const DESK_ORDER: readonly WireItemDesk[] = ['stocks', 'macro', 'crypto', 'idx', 'fx'];

export const WIRE_DESK_LABEL: Record<WireDesk, string> = {
  all: 'All',
  stocks: 'Stocks',
  macro: 'Macro',
  crypto: 'Crypto',
  idx: 'IDX',
  fx: 'FX & Cmdty',
};

/** Map raw news service categories onto clean terminal desks. */
export function resolveWireDesk(category: unknown): WireItemDesk | null {
  if (typeof category !== 'string') return null;
  const key = category.trim().toLowerCase();
  if (!key) return null;
  if (key === 'stocks' || key === 'equities' || key === 'equity') return 'stocks';
  if (key === 'economy' || key === 'macro' || key === 'rates') return 'macro';
  if (key === 'cryptocurrency' || key === 'crypto') return 'crypto';
  if (key === 'indonesia' || key === 'idx') return 'idx';
  if (key === 'forex' || key === 'fx' || key === 'commodities' || key === 'oil') return 'fx';
  return null;
}

/** Only allow http/https links from untrusted external news feeds. */
export function isSafeExternalUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function normalizeImpact(raw: unknown): WireHeadline['impact'] {
  if (typeof raw !== 'string') return null;
  const lowered = raw.trim().toLowerCase();
  if (lowered === 'high' || lowered === 'medium' || lowered === 'low') return lowered;
  return null;
}

/** Validate, deduplicate, and classify raw /api/market/news items for the wire. */
export function normalizeWireHeadlines(
  raw: unknown,
  limit = DEFAULT_WIRE_LIMIT,
): WireHeadline[] {
  if (!Array.isArray(raw) || limit <= 0) return [];
  const seen = new Set<string>();
  const out: WireHeadline[] = [];

  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as RawWireHeadline;
    const title = typeof item.title === 'string' ? item.title.trim() : '';
    if (!title) continue;

    const source = typeof item.source === 'string' ? item.source.trim() : '';
    const timestamp = typeof item.timestamp === 'string' ? item.timestamp.trim() : '';
    const url = isSafeExternalUrl(item.url) ? item.url.trim() : null;
    const dedupeKey = url ?? `${title.toLowerCase()}|${source.toLowerCase()}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const category =
      typeof item.category === 'string' && item.category.trim() ? item.category.trim() : null;

    out.push({
      title,
      source: source || 'MARKET',
      timestamp,
      url,
      impact: normalizeImpact(item.impact),
      category,
      desk: resolveWireDesk(category),
      sentiment: classifyHeadline(title),
    });

    if (out.length >= limit) break;
  }

  return out;
}

/** Return 'all' plus only the desks that actually have headlines — never 0-count tabs. */
export function availableWireDesks(items: readonly WireHeadline[]): WireDesk[] {
  const present = new Set<WireItemDesk>();
  for (const item of items) {
    if (item.desk) present.add(item.desk);
  }
  return ['all', ...DESK_ORDER.filter((desk) => present.has(desk))];
}

/** Filter normalized wire headlines by desk and cap visible rows. */
export function filterWireByDesk(
  items: readonly WireHeadline[],
  desk: WireDesk,
  limit = WIRE_DISPLAY_LIMIT,
): WireHeadline[] {
  if (limit <= 0) return [];
  const matched = desk === 'all' ? items : items.filter((item) => item.desk === desk);
  return matched.slice(0, limit);
}

/** Compact relative age ("now", "12m", "3h", "2d") for wire rows. */
export function formatWireAge(timestamp: string, nowMs = Date.now()): string {
  const epoch = Date.parse(timestamp);
  if (Number.isNaN(epoch)) return '';
  const diffSec = Math.max(0, Math.floor((nowMs - epoch) / 1000));
  if (diffSec < 60) return 'now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d`;
  return new Date(epoch).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}
