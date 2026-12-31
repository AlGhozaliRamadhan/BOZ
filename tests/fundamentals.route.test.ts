import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import type { FundamentalsSnapshot } from '../src/shared/fundamentals.js';
import { buildUnavailableFundamentals } from '../src/shared/fundamentals.js';

const hoisted = vi.hoisted(() => ({ getFundamentals: vi.fn() }));

vi.mock('@/services/market/fundamentals.service', () => ({
  FundamentalsService: class {
    getFundamentals = hoisted.getFundamentals;
  },
  fundamentalsService: { getFundamentals: hoisted.getFundamentals },
}));

const { GET } = await import('../src/app/api/market/fundamentals/route.js');

function snapshotFor(ticker: string): FundamentalsSnapshot {
  return {
    ticker,
    asOf: '2026-12-30T12:00:00.000Z',
    source: 'yahoo-finance2',
    status: 'partial',
    quoteType: 'EQUITY',
    currency: 'USD',
    profile: { name: 'Test Corp', sector: 'Technology', industry: 'Software', country: 'US', employees: 100, summary: null },
    valuation: {
      marketCap: 1_000_000_000,
      trailingPE: 20,
      forwardPE: null,
      priceToBook: null,
      pegRatio: null,
      enterpriseValue: null,
      priceToSales: null,
      evToEbitda: null,
    },
    profitability: {
      grossMargin: 0.5,
      operatingMargin: null,
      profitMargin: null,
      ebitdaMargin: null,
      returnOnEquity: null,
      returnOnAssets: null,
    },
    growth: { revenueGrowth: null, earningsGrowth: null, earningsQuarterlyGrowth: null },
    balanceSheet: {
      totalCash: null,
      totalDebt: null,
      debtToEquity: null,
      currentRatio: null,
      quickRatio: null,
      freeCashflow: null,
      operatingCashflow: null,
    },
    earnings: {
      nextEarningsDate: null,
      earningsDateEstimate: null,
      trailingEps: null,
      forwardEps: null,
      dividendYield: null,
      beta: null,
    },
    analyst: {
      targetMean: null,
      targetHigh: null,
      targetLow: null,
      targetMedian: null,
      recommendationMean: null,
      recommendationKey: null,
      numberOfAnalysts: null,
    },
    missing: ['forwardPE', 'freeCashflow'],
    notes: [],
    providerError: null,
  };
}

describe('GET /api/market/fundamentals', () => {
  beforeEach(() => {
    hoisted.getFundamentals.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns 400 when ticker is missing', async () => {
    const res = await GET(new NextRequest('http://localhost/api/market/fundamentals'));
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toBe('Missing ?ticker query parameter');
    expect(hoisted.getFundamentals).not.toHaveBeenCalled();
  });

  it('resolves the symbol and returns the typed snapshot with source and asOf', async () => {
    hoisted.getFundamentals.mockResolvedValueOnce(snapshotFor('NVDA'));
    const res = await GET(new NextRequest('http://localhost/api/market/fundamentals?ticker=nvda'));

    expect(res.status).toBe(200);
    expect(hoisted.getFundamentals).toHaveBeenCalledWith('NVDA');
    const json = await res.json();
    expect(json.source).toBe('yahoo-finance2');
    expect(json.asOf).toBe('2026-12-30T12:00:00.000Z');
    expect(json.valuation.marketCap).toBe(1_000_000_000);
    expect(json.valuation.forwardPE).toBeNull();
    expect(json.missing).toContain('forwardPE');
  });

  it('normalizes mapped symbols (IDX and FX) before calling the service', async () => {
    hoisted.getFundamentals.mockImplementation(async (symbol: string) => snapshotFor(symbol));

    const idx = await GET(new NextRequest('http://localhost/api/market/fundamentals?ticker=BBCA'));
    expect(idx.status).toBe(200);
    expect(hoisted.getFundamentals).toHaveBeenLastCalledWith('BBCA.JK');

    const fx = await GET(new NextRequest('http://localhost/api/market/fundamentals?ticker=eurusd'));
    expect(fx.status).toBe(200);
    expect(hoisted.getFundamentals).toHaveBeenLastCalledWith('EURUSD=X');
  });

  it('returns an explicit unavailable payload for instruments without fundamentals', async () => {
    hoisted.getFundamentals.mockResolvedValueOnce(buildUnavailableFundamentals('BTC-USD', {
      quoteType: 'CRYPTOCURRENCY',
      notes: ['Crypto assets do not report company fundamentals.'],
    }));
    const res = await GET(new NextRequest('http://localhost/api/market/fundamentals?ticker=BTC-USD'));

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.status).toBe('unavailable');
    expect(json.valuation.marketCap).toBeNull();
    expect(json.notes[0]).toContain('Crypto assets');
    expect(json.missing.length).toBeGreaterThan(0);
  });

  it('returns 500 with the error message when the service throws', async () => {
    hoisted.getFundamentals.mockRejectedValueOnce(new Error('boom'));
    const res = await GET(new NextRequest('http://localhost/api/market/fundamentals?ticker=NVDA'));
    expect(res.status).toBe(500);
    const json = await res.json();
    expect(json.error).toBe('boom');
  });
});
