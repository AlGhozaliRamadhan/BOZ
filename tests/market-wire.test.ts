import { describe, expect, it } from 'vitest';
import {
  availableWireDesks,
  filterWireByDesk,
  formatWireAge,
  isSafeExternalUrl,
  normalizeWireHeadlines,
  resolveWireDesk,
} from '../src/shared/market-wire.js';

describe('market-wire helpers', () => {
  it('validates external URLs strictly to http and https', () => {
    expect(isSafeExternalUrl('https://reuters.com/markets/story')).toBe(true);
    expect(isSafeExternalUrl('http://example.com/news')).toBe(true);
    expect(isSafeExternalUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeExternalUrl('data:text/html,<script>alert(1)</script>')).toBe(false);
    expect(isSafeExternalUrl('file:///C:/Windows/System32')).toBe(false);
    expect(isSafeExternalUrl('')).toBe(false);
    expect(isSafeExternalUrl(null)).toBe(false);
  });

  it('maps raw news categories onto terminal desks cleanly', () => {
    expect(resolveWireDesk('stocks')).toBe('stocks');
    expect(resolveWireDesk('economy')).toBe('macro');
    expect(resolveWireDesk('cryptocurrency')).toBe('crypto');
    expect(resolveWireDesk('indonesia')).toBe('idx');
    expect(resolveWireDesk('forex')).toBe('fx');
    expect(resolveWireDesk('oil')).toBe('fx');
    expect(resolveWireDesk('unknown')).toBeNull();
  });

  it('normalizes, deduplicates, classifies sentiment, and strips unsafe links', () => {
    const raw = [
      {
        title: 'Nvidia beats expectations as data center sales surge',
        source: 'Reuters',
        timestamp: '2027-01-01T15:30:00Z',
        url: 'https://reuters.com/nvda',
        impact: 'HIGH',
        category: 'stocks',
      },
      {
        // Duplicate URL should be dropped
        title: 'Nvidia beats expectations duplicate',
        source: 'Reuters',
        timestamp: '2027-01-01T15:29:00Z',
        url: 'https://reuters.com/nvda',
        impact: 'high',
      },
      {
        title: 'Chipmaker plunges after cutting full-year guidance',
        source: 'Bloomberg',
        timestamp: '2027-01-01T15:10:00Z',
        url: 'javascript:alert(1)',
        impact: 'medium',
        category: 'indonesia',
      },
      {
        title: 'Fed releases meeting minutes',
        source: '',
        timestamp: '2027-01-01T14:00:00Z',
        url: null,
        impact: 'unknown',
        category: 'economy',
      },
      {
        title: '   ', // blank title skipped
        source: 'CNBC',
        timestamp: '2027-01-01T13:00:00Z',
      },
    ];

    const result = normalizeWireHeadlines(raw, 6);
    expect(result).toHaveLength(3);
    expect(result[0]).toEqual({
      title: 'Nvidia beats expectations as data center sales surge',
      source: 'Reuters',
      timestamp: '2027-01-01T15:30:00Z',
      url: 'https://reuters.com/nvda',
      impact: 'high',
      category: 'stocks',
      desk: 'stocks',
      sentiment: 'bullish',
    });
    expect(result[1]).toEqual({
      title: 'Chipmaker plunges after cutting full-year guidance',
      source: 'Bloomberg',
      timestamp: '2027-01-01T15:10:00Z',
      url: null,
      impact: 'medium',
      category: 'indonesia',
      desk: 'idx',
      sentiment: 'bearish',
    });
    expect(result[2]).toEqual({
      title: 'Fed releases meeting minutes',
      source: 'MARKET',
      timestamp: '2027-01-01T14:00:00Z',
      url: null,
      impact: null,
      category: 'economy',
      desk: 'macro',
      sentiment: 'neutral',
    });
  });

  it('respects the requested headline limit and degrades cleanly on malformed input', () => {
    expect(normalizeWireHeadlines(null)).toEqual([]);
    expect(normalizeWireHeadlines('bad')).toEqual([]);
    expect(
      normalizeWireHeadlines(
        [
          { title: 'One', source: 'A', timestamp: '2027-01-01T00:00:00Z' },
          { title: 'Two', source: 'B', timestamp: '2027-01-01T00:00:00Z' },
          { title: 'Three', source: 'C', timestamp: '2027-01-01T00:00:00Z' },
        ],
        2,
      ).map((h) => h.title),
    ).toEqual(['One', 'Two']);
  });

  it('exposes only populated desks in stable order and filters cleanly', () => {
    const items = normalizeWireHeadlines([
      { title: 'Bitcoin climbs past resistance', source: 'CoinDesk', timestamp: '2027-01-01T15:00:00Z', category: 'cryptocurrency' },
      { title: 'Nvidia rallies on AI demand', source: 'Reuters', timestamp: '2027-01-01T14:30:00Z', category: 'stocks' },
      { title: 'Bank Indonesia holds rates steady', source: 'Kontan', timestamp: '2027-01-01T14:00:00Z', category: 'indonesia' },
    ]);

    // Macro and FX have 0 items so they never appear as empty tabs
    expect(availableWireDesks(items)).toEqual(['all', 'stocks', 'crypto', 'idx']);
    expect(filterWireByDesk(items, 'all', 2)).toHaveLength(2);
    expect(filterWireByDesk(items, 'crypto').map((i) => i.source)).toEqual(['CoinDesk']);
    expect(filterWireByDesk(items, 'idx').map((i) => i.source)).toEqual(['Kontan']);
  });

  it('formats compact relative timestamps cleanly', () => {
    const now = Date.parse('2027-01-01T16:00:00Z');
    expect(formatWireAge('2027-01-01T15:59:30Z', now)).toBe('now');
    expect(formatWireAge('2027-01-01T15:48:00Z', now)).toBe('12m');
    expect(formatWireAge('2027-01-01T13:00:00Z', now)).toBe('3h');
    expect(formatWireAge('2026-12-29T16:00:00Z', now)).toBe('3d');
    expect(formatWireAge('2026-11-15T16:00:00Z', now)).toBe('Nov 15');
    expect(formatWireAge('not-a-date', now)).toBe('');
  });
});
