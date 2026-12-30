import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockState = vi.hoisted(() => ({ quoteSummary: vi.fn() }));

vi.mock('yahoo-finance2', () => {
  class YahooFinanceMock {
    quoteSummary = mockState.quoteSummary;
    quote = vi.fn();
    chart = vi.fn();
    search = vi.fn();
    constructor(_options?: unknown) {}
  }
  return { default: YahooFinanceMock };
});

vi.mock('../src/utils/logger.js', () => {
  const passthrough = (value: string) => value;
  return {
    clr: {
      white: passthrough, cyan: passthrough, dim: passthrough,
      green: passthrough, yellow: passthrough, red: passthrough, ghost: passthrough,
    },
    log: {
      data: vi.fn(), ok: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(),
    },
  };
});

import {
  FundamentalsService,
  clearFundamentalsCache,
  normalizeFundamentalsSnapshot,
} from '../src/services/market/fundamentals.service.js';
import {
  buildUnavailableFundamentals,
  formatFundamentalFraction,
  formatFundamentalMoney,
  formatFundamentalsForPrompt,
} from '../src/shared/fundamentals.js';
import { buildLongtermPrompt, buildLongtermVerdictPrompt } from '../src/shared/longterm-prompt.js';

function fullQuoteSummary() {
  return {
    assetProfile: {
      name: 'NVIDIA Corporation',
      sector: 'Technology',
      industry: 'Semiconductors',
      country: 'United States',
      fullTimeEmployees: 29600,
      longBusinessSummary: 'NVIDIA designs accelerated computing platforms.',
    },
    summaryDetail: {
      marketCap: 3_200_000_000_000,
      trailingPE: 52.3,
      forwardPE: 31.2,
      priceToSalesTrailing12Months: 28.4,
      dividendYield: 0.0003,
      beta: 1.72,
      currency: 'USD',
    },
    defaultKeyStatistics: {
      priceToBook: 45.1,
      pegRatio: 1.25,
      enterpriseValue: 3_150_000_000_000,
      enterpriseToEbitda: 40.2,
      trailingEps: 4.12,
      forwardEps: 6.85,
      earningsQuarterlyGrowth: 0.82,
    },
    financialData: {
      grossMargins: 0.741,
      operatingMargins: 0.612,
      profitMargins: 0.553,
      ebitdaMargins: 0.653,
      returnOnEquity: 1.18,
      returnOnAssets: 0.64,
      revenueGrowth: 0.94,
      earningsGrowth: 1.09,
      totalCash: 43_000_000_000,
      totalDebt: 8_500_000_000,
      debtToEquity: 12.4,
      currentRatio: 4.1,
      quickRatio: 3.6,
      freeCashflow: 62_000_000_000,
      operatingCashflow: 70_000_000_000,
      targetMeanPrice: 210.5,
      targetHighPrice: 250,
      targetLowPrice: 150,
      targetMedianPrice: 205,
      recommendationMean: 1.4,
      recommendationKey: 'buy',
      numberOfAnalystOpinions: 58,
      financialCurrency: 'USD',
    },
    earnings: {
      earningsChart: {
        earningsDate: [new Date('2027-02-20T00:00:00Z')],
        isEarningsDateEstimate: true,
      },
    },
    calendarEvents: {
      earnings: {
        earningsDate: [new Date('2027-02-20T00:00:00Z')],
        isEarningsDateEstimate: true,
      },
    },
    price: {
      longName: 'NVIDIA Corporation',
      currency: 'USD',
      marketCap: 3_200_000_000_000,
      quoteType: 'EQUITY',
    },
    quoteType: { quoteType: 'EQUITY' },
  };
}

describe('FundamentalsService normalization', () => {
  beforeEach(() => {
    clearFundamentalsCache();
    mockState.quoteSummary.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('normalizes a full quoteSummary payload with source and timestamp', async () => {
    mockState.quoteSummary.mockResolvedValueOnce(fullQuoteSummary());
    const service = new FundamentalsService();

    const snapshot = await service.getFundamentals('nvda');

    expect(mockState.quoteSummary).toHaveBeenCalledTimes(1);
    expect(mockState.quoteSummary.mock.calls[0][0]).toBe('NVDA');
    expect(snapshot.ticker).toBe('NVDA');
    expect(snapshot.source).toBe('yahoo-finance2');
    expect(new Date(snapshot.asOf).toISOString()).toBe(snapshot.asOf);
    expect(snapshot.status).toBe('ok');
    expect(snapshot.quoteType).toBe('EQUITY');
    expect(snapshot.currency).toBe('USD');

    expect(snapshot.profile).toMatchObject({
      name: 'NVIDIA Corporation',
      sector: 'Technology',
      industry: 'Semiconductors',
      country: 'United States',
      employees: 29600,
    });
    expect(snapshot.valuation).toEqual({
      marketCap: 3_200_000_000_000,
      trailingPE: 52.3,
      forwardPE: 31.2,
      priceToBook: 45.1,
      pegRatio: 1.25,
      enterpriseValue: 3_150_000_000_000,
      priceToSales: 28.4,
      evToEbitda: 40.2,
    });
    expect(snapshot.profitability.grossMargin).toBe(0.741);
    expect(snapshot.profitability.returnOnEquity).toBe(1.18);
    expect(snapshot.growth.revenueGrowth).toBe(0.94);
    expect(snapshot.balanceSheet.debtToEquity).toBe(12.4);
    expect(snapshot.balanceSheet.freeCashflow).toBe(62_000_000_000);
    expect(snapshot.earnings.nextEarningsDate).toBe('2027-02-20');
    expect(snapshot.earnings.earningsDateEstimate).toBe(true);
    expect(snapshot.earnings.trailingEps).toBe(4.12);
    expect(snapshot.analyst.targetMean).toBe(210.5);
    expect(snapshot.analyst.recommendationKey).toBe('buy');
    expect(snapshot.analyst.numberOfAnalysts).toBe(58);
    expect(snapshot.missing).toEqual([]);
    expect(snapshot.providerError).toBeNull();
  });

  it('keeps missing fields as explicit nulls and lists them', async () => {
    mockState.quoteSummary.mockResolvedValueOnce({
      assetProfile: { name: 'Thin Co', sector: 'Industrials' },
      summaryDetail: { marketCap: 1_000_000_000, trailingPE: 12.5, currency: 'USD' },
      price: { longName: 'Thin Co', currency: 'USD', quoteType: 'EQUITY' },
    });
    const service = new FundamentalsService();

    const snapshot = await service.getFundamentals('THIN');

    expect(snapshot.status).toBe('partial');
    expect(snapshot.valuation.marketCap).toBe(1_000_000_000);
    expect(snapshot.valuation.trailingPE).toBe(12.5);
    expect(snapshot.valuation.forwardPE).toBeNull();
    expect(snapshot.profitability.grossMargin).toBeNull();
    expect(snapshot.growth.revenueGrowth).toBeNull();
    expect(snapshot.balanceSheet.freeCashflow).toBeNull();
    expect(snapshot.earnings.nextEarningsDate).toBeNull();
    expect(snapshot.analyst.targetMean).toBeNull();
    expect(snapshot.missing).toEqual(expect.arrayContaining([
      'forwardPE', 'grossMargin', 'revenueGrowth', 'freeCashflow', 'nextEarningsDate', 'targetMean',
    ]));
    expect(snapshot.missing).not.toContain('marketCap');
    expect(snapshot.missing).not.toContain('trailingPE');
  });

  it('degrades cleanly for FX, crypto and indices without calling the provider', async () => {
    const service = new FundamentalsService();

    const fx = await service.getFundamentals('EURUSD=X');
    const crypto = await service.getFundamentals('BTC-USD');
    const index = await service.getFundamentals('^GSPC');

    expect(mockState.quoteSummary).not.toHaveBeenCalled();
    for (const snapshot of [fx, crypto, index]) {
      expect(snapshot.status).toBe('unavailable');
      expect(snapshot.providerError).toBeNull();
      expect(snapshot.notes.length).toBeGreaterThan(0);
      expect(snapshot.valuation.marketCap).toBeNull();
      expect(snapshot.profitability.grossMargin).toBeNull();
      expect(snapshot.balanceSheet.freeCashflow).toBeNull();
      expect(snapshot.analyst.targetMean).toBeNull();
      expect(snapshot.missing.length).toBeGreaterThan(0);
    }
    expect(fx.quoteType).toBe('CURRENCY');
    expect(crypto.quoteType).toBe('CRYPTOCURRENCY');
  });

  it('returns an unavailable snapshot on provider error and does not cache it', async () => {
    mockState.quoteSummary
      .mockRejectedValueOnce(new Error('provider exploded'))
      .mockResolvedValueOnce(fullQuoteSummary());
    const service = new FundamentalsService();

    const first = await service.getFundamentals('NVDA');
    expect(first.status).toBe('unavailable');
    expect(first.providerError).toBe('provider exploded');
    expect(first.valuation.trailingPE).toBeNull();

    const second = await service.getFundamentals('NVDA');
    expect(mockState.quoteSummary).toHaveBeenCalledTimes(2);
    expect(second.status).toBe('ok');
    expect(second.providerError).toBeNull();
  });

  it('reuses a cached snapshot within the TTL and refetches after clear', async () => {
    mockState.quoteSummary.mockResolvedValue(fullQuoteSummary());
    const service = new FundamentalsService();

    const first = await service.getFundamentals('NVDA');
    const second = await service.getFundamentals('NVDA');
    expect(mockState.quoteSummary).toHaveBeenCalledTimes(1);
    expect(second).toBe(first);

    clearFundamentalsCache();
    await service.getFundamentals('NVDA');
    expect(mockState.quoteSummary).toHaveBeenCalledTimes(2);
  });

  it('normalizes an empty payload into an unavailable snapshot with all fields null', () => {
    const snapshot = normalizeFundamentalsSnapshot('EMPTY', {}, '2026-12-30T00:00:00.000Z');
    expect(snapshot.status).toBe('unavailable');
    expect(snapshot.asOf).toBe('2026-12-30T00:00:00.000Z');
    expect(snapshot.valuation.marketCap).toBeNull();
    expect(snapshot.missing.length).toBeGreaterThan(20);
  });
});

describe('fundamentals prompt and formatting', () => {
  const snapshot = normalizeFundamentalsSnapshot('NVDA', fullQuoteSummary(), '2026-12-30T12:00:00.000Z');

  it('formats an observed-vs-missing prompt block', () => {
    const block = formatFundamentalsForPrompt(snapshot);
    expect(block).toContain('Observed Fundamentals');
    expect(block).toContain('source: yahoo-finance2');
    expect(block).toContain('as of 2026-12-30T12:00:00.000Z');
    expect(block).toContain('Trailing P/E 52.30');
    expect(block).toContain('Gross Margin 74.1%');
    expect(block).toContain('Free Cash Flow $62.00B');
    expect(block).toContain('Next Earnings Date 2027-02-20 (estimate)');
    expect(block).toContain('Mean Target $210.50');
    expect(block).toContain('Missing fundamentals (do not invent values): none');
    expect(block).toContain('never estimated');
  });

  it('lists missing fields and refuses to invent them', () => {
    const partial = normalizeFundamentalsSnapshot('THIN', {
      summaryDetail: { marketCap: 1_000_000_000, currency: 'USD' },
    }, '2026-12-30T12:00:00.000Z');
    const block = formatFundamentalsForPrompt(partial);
    expect(block).toContain('Missing fundamentals (do not invent values):');
    expect(block).toContain('forwardPE');
    expect(block).toContain('freeCashflow');
    expect(block).toContain('never estimated');
    expect(block).not.toContain('undefined');
  });

  it('states unavailable fundamentals explicitly', () => {
    const unavailable = normalizeFundamentalsSnapshot('EURUSD=X', {}, '2026-12-30T12:00:00.000Z');
    const block = formatFundamentalsForPrompt(unavailable);
    expect(block).toContain('Fundamentals: UNAVAILABLE');
    expect(block).toContain('never estimated');

    const missing = formatFundamentalsForPrompt(null);
    expect(missing).toContain('Fundamentals: UNAVAILABLE');
    expect(missing).toContain('never estimated');
  });

  it('formats money and fractions without fabricating missing values', () => {
    expect(formatFundamentalMoney(3_200_000_000_000, 'USD')).toBe('$3.20T');
    expect(formatFundamentalMoney(1_500_000, 'IDR')).toBe('1.50M IDR');
    expect(formatFundamentalMoney(null, 'USD')).toBeNull();
    expect(formatFundamentalFraction(0.741)).toBe('74.1%');
    expect(formatFundamentalFraction(null)).toBeNull();
  });
});

describe('long-term prompt fundamentals contract', () => {
  const last = {
    close: 100,
    RSI: 55,
    MACD: 0.5,
    MACD_Signal: 0.4,
    SMA_20: 98,
    SMA_50: 95,
    SMA_200: 90,
    ATR: 2,
    ATR_Percent: 2,
    BB_Width: 5,
    Volume_Ratio: 1.2,
    OBV_Trend: true,
  };
  const macro = {
    market_regime: 'RISK_ON',
    risk_sentiment: 'RISK_ON',
    sp500_correlation: 'POSITIVE',
    vix_level: 15,
    tnx_yield: 4.2,
  };
  const sentiment = {
    fear_greed: { value: 60, label: 'Greed' },
    stocktwits_data: null,
  };
  const chartPatterns = {
    patterns: ['Ascending triangle'],
    candle_patterns: { summary_text: 'Bullish engulfing' },
    fibonacci_position: 'MID',
    nearest_support: 90,
    nearest_resistance: 110,
  };
  const context52w = { high52w: 120, low52w: 70, from52wHigh: -16.7, from52wLow: 42.9 };
  const observed = normalizeFundamentalsSnapshot('NVDA', fullQuoteSummary(), '2026-12-30T12:00:00.000Z');
  const unavailable = buildUnavailableFundamentals('EURUSD=X', {
    quoteType: 'CURRENCY',
    notes: ['FX pair EUR/USD is a rate and does not report company fundamentals.'],
  });

  it('injects observed fundamentals into both long-term prompts', () => {
    const direct = buildLongtermPrompt('NVDA', last, null, macro, sentiment, chartPatterns, context52w, observed);
    const verdict = buildLongtermVerdictPrompt('NVDA', last, null, macro, sentiment, chartPatterns, context52w, observed);

    for (const prompt of [direct, verdict]) {
      expect(prompt).toContain('Observed Fundamentals');
      expect(prompt).toContain('source: yahoo-finance2');
      expect(prompt).toContain('Trailing P/E 52.30');
      expect(prompt).toContain('Gross Margin 74.1%');
      expect(prompt).toContain('Missing fundamentals (do not invent values): none');
      expect(prompt).toContain('never estimated');
      expect(prompt).toMatch(/name (it|missing fields) as missing|missing\/unavailable/i);
    }
  });

  it('refuses to invent absent fundamentals and names them missing', () => {
    const partial = normalizeFundamentalsSnapshot('THIN', {
      summaryDetail: { marketCap: 1_000_000_000, currency: 'USD' },
    }, '2026-12-30T12:00:00.000Z');
    const prompt = buildLongtermPrompt('THIN', last, null, macro, sentiment, chartPatterns, context52w, partial);

    expect(prompt).toContain('Missing fundamentals (do not invent values):');
    expect(prompt).toContain('forwardPE');
    expect(prompt).toContain('freeCashflow');
    expect(prompt).toContain('never estimated');
  });

  it('states unavailable fundamentals (FX) explicitly without inventing values', () => {
    const direct = buildLongtermPrompt('EURUSD=X', last, null, macro, sentiment, chartPatterns, context52w, unavailable);
    const missing = buildLongtermVerdictPrompt('NVDA', last, null, macro, sentiment, chartPatterns, context52w, null);

    expect(direct).toContain('Fundamentals: UNAVAILABLE');
    expect(direct).toContain('does not report company fundamentals');
    expect(direct).toContain('never estimated');
    expect(missing).toContain('Fundamentals: UNAVAILABLE');
    expect(missing).toContain('never estimated');
  });
});
