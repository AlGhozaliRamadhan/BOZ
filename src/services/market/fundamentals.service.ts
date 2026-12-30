// ─── services/market/fundamentals.service.ts ─────────────────────────────────
// Source-attributed company fundamentals via the existing yahoo-finance2
// client. Every field is normalized to an explicit number/string or `null`;
// fields the provider did not supply are listed in `missing` so prompts and
// the UI can name them as missing instead of inventing them.
//
// TTL is session-aware and single-flight (AsyncTtlCache): fundamentals move
// quarterly, so a cached snapshot can live much longer while the exchange is
// closed. Provider failures are returned as an unavailable snapshot but are
// never cached, so the next request retries.

import { yahooFinance } from './yahoo.service.js';
import { AsyncTtlCache } from '../../utils/async-cache.js';
import { sessionSnapshot } from '../../shared/market-calendar.js';
import { parseFxSymbol } from '../../shared/fx.js';
import {
  buildUnavailableFundamentals,
  collectMissingFundamentals,
  TOTAL_TRACKED_FUNDAMENTAL_FIELDS,
  type FundamentalsSnapshot,
} from '../../shared/fundamentals.js';

const MINUTE_MS = 60_000;

const SUMMARY_MODULES = [
  'assetProfile',
  'summaryDetail',
  'defaultKeyStatistics',
  'financialData',
  'earnings',
  'calendarEvents',
  'price',
  'quoteType',
] as const;

const fundamentalsCache = new AsyncTtlCache<string, FundamentalsSnapshot>({
  ttlMs: 30 * MINUTE_MS,
  maxEntries: 200,
});

/** Test hook: drop cached snapshots so each suite starts from a clean slate. */
export function clearFundamentalsCache(): void {
  fundamentalsCache.clear();
}

function fundamentalsTtlMs(): number {
  const session = sessionSnapshot('us', Date.now(), undefined).state;
  const trading = session === 'open' || session === 'pre';
  return (trading ? 30 : 360) * MINUTE_MS;
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function isoDate(value: unknown): string | null {
  if (value == null) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10);
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    // Yahoo sometimes hands back epoch seconds instead of a Date.
    const ms = value > 1e12 ? value : value * 1000;
    const date = new Date(ms);
    return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
  }
  if (typeof value === 'object' && value !== null && 'raw' in (value as Record<string, unknown>)) {
    return isoDate((value as Record<string, unknown>).raw);
  }
  return null;
}

function firstDate(value: unknown): string | null {
  const list = Array.isArray(value) ? value : [value];
  for (const entry of list) {
    const date = isoDate(entry);
    if (date) return date;
  }
  return null;
}

function truncate(value: string | null, max = 500): string | null {
  if (!value) return null;
  return value.length > max ? `${value.slice(0, max - 1).trimEnd()}…` : value;
}

function isCryptoSymbol(symbol: string): boolean {
  return /^[A-Z0-9]{2,10}-USD$/.test(symbol);
}

/** Turn a raw quoteSummary payload into the typed, null-explicit snapshot. */
export function normalizeFundamentalsSnapshot(
  ticker: string,
  raw: any,
  asOf: string = new Date().toISOString(),
): FundamentalsSnapshot {
  const profileRaw = raw?.assetProfile ?? {};
  const summaryDetail = raw?.summaryDetail ?? {};
  const keyStats = raw?.defaultKeyStatistics ?? {};
  const financial = raw?.financialData ?? {};
  const earningsChart = raw?.earnings?.earningsChart ?? {};
  const calendarEarnings = raw?.calendarEvents?.earnings ?? {};
  const price = raw?.price ?? {};
  const quoteTypeRaw = raw?.quoteType ?? {};

  const earningsDates = calendarEarnings.earningsDate ?? earningsChart.earningsDate;
  const nextEarningsDate = firstDate(earningsDates);
  const earningsDateEstimate =
    typeof calendarEarnings.isEarningsDateEstimate === 'boolean'
      ? calendarEarnings.isEarningsDateEstimate
      : typeof earningsChart.isEarningsDateEstimate === 'boolean'
        ? earningsChart.isEarningsDateEstimate
        : null;

  const currency = str(price.currency) ?? str(summaryDetail.currency) ?? str(financial.financialCurrency);
  const quoteType =
    str(quoteTypeRaw.quoteType) ??
    str(typeof raw?.quoteType === 'string' ? raw.quoteType : null) ??
    str(price.quoteType);

  const profile = {
    name: str(profileRaw.name) ?? str(price.longName) ?? str(price.shortName),
    sector: str(profileRaw.sector) ?? str(profileRaw.sectorDisp),
    industry: str(profileRaw.industry) ?? str(profileRaw.industryDisp),
    country: str(profileRaw.country),
    employees: num(profileRaw.fullTimeEmployees),
    summary: truncate(str(profileRaw.longBusinessSummary)),
  };

  const valuation = {
    marketCap: num(price.marketCap) ?? num(summaryDetail.marketCap),
    trailingPE: num(summaryDetail.trailingPE),
    forwardPE: num(summaryDetail.forwardPE) ?? num(keyStats.forwardPE),
    priceToBook: num(keyStats.priceToBook),
    pegRatio: num(keyStats.pegRatio),
    enterpriseValue: num(keyStats.enterpriseValue),
    priceToSales: num(summaryDetail.priceToSalesTrailing12Months),
    evToEbitda: num(keyStats.enterpriseToEbitda),
  };

  const profitability = {
    grossMargin: num(financial.grossMargins),
    operatingMargin: num(financial.operatingMargins),
    profitMargin: num(financial.profitMargins) ?? num(keyStats.profitMargins),
    ebitdaMargin: num(financial.ebitdaMargins),
    returnOnEquity: num(financial.returnOnEquity),
    returnOnAssets: num(financial.returnOnAssets),
  };

  const growth = {
    revenueGrowth: num(financial.revenueGrowth),
    earningsGrowth: num(financial.earningsGrowth),
    earningsQuarterlyGrowth: num(keyStats.earningsQuarterlyGrowth),
  };

  const balanceSheet = {
    totalCash: num(financial.totalCash),
    totalDebt: num(financial.totalDebt),
    debtToEquity: num(financial.debtToEquity),
    currentRatio: num(financial.currentRatio),
    quickRatio: num(financial.quickRatio),
    freeCashflow: num(financial.freeCashflow),
    operatingCashflow: num(financial.operatingCashflow),
  };

  const earnings = {
    nextEarningsDate,
    earningsDateEstimate,
    trailingEps: num(keyStats.trailingEps),
    forwardEps: num(keyStats.forwardEps),
    dividendYield: num(summaryDetail.dividendYield) ?? num(summaryDetail.trailingAnnualDividendYield),
    beta: num(summaryDetail.beta) ?? num(keyStats.beta),
  };

  const analyst = {
    targetMean: num(financial.targetMeanPrice),
    targetHigh: num(financial.targetHighPrice),
    targetLow: num(financial.targetLowPrice),
    targetMedian: num(financial.targetMedianPrice),
    recommendationMean: num(financial.recommendationMean),
    recommendationKey: str(financial.recommendationKey),
    numberOfAnalysts: num(financial.numberOfAnalystOpinions),
  };

  const sections = { valuation, profitability, growth, balanceSheet, earnings, analyst };
  const missing = collectMissingFundamentals(sections);
  const status =
    missing.length >= TOTAL_TRACKED_FUNDAMENTAL_FIELDS
      ? 'unavailable'
      : missing.length === 0
        ? 'ok'
        : 'partial';

  const notes: string[] = [];
  if (status === 'unavailable') {
    notes.push('The provider returned no usable fundamental metrics for this instrument.');
  }

  return {
    ticker,
    asOf,
    source: 'yahoo-finance2',
    status,
    quoteType,
    currency,
    profile,
    ...sections,
    missing,
    notes,
    providerError: null,
  };
}

export class FundamentalsService {
  async getFundamentals(symbol: string): Promise<FundamentalsSnapshot> {
    const ticker = symbol.trim().toUpperCase();
    if (!ticker) {
      return buildUnavailableFundamentals(ticker, {
        notes: ['No ticker was provided.'],
      });
    }

    const fx = parseFxSymbol(ticker);
    if (fx) {
      return buildUnavailableFundamentals(ticker, {
        quoteType: 'CURRENCY',
        notes: [`FX pair ${fx.pair} is a rate and does not report company fundamentals.`],
      });
    }

    if (ticker.startsWith('^')) {
      return buildUnavailableFundamentals(ticker, {
        quoteType: 'INDEX',
        notes: ['Index levels do not report company fundamentals.'],
      });
    }

    if (isCryptoSymbol(ticker)) {
      return buildUnavailableFundamentals(ticker, {
        quoteType: 'CRYPTOCURRENCY',
        notes: ['Crypto assets do not report company fundamentals.'],
      });
    }

    return fundamentalsCache.get(ticker, () => this.fetchFundamentals(ticker), {
      ttlMs: fundamentalsTtlMs(),
      // Provider outages must retry on the next call; genuine snapshots cache.
      shouldCache: (value) => value.providerError == null,
    });
  }

  private async fetchFundamentals(ticker: string): Promise<FundamentalsSnapshot> {
    const asOf = new Date().toISOString();
    try {
      const result = await yahooFinance.quoteSummary(
        ticker,
        { modules: SUMMARY_MODULES as unknown as any[] },
        { validateResult: false },
      );
      return normalizeFundamentalsSnapshot(ticker, result, asOf);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown provider error';
      return buildUnavailableFundamentals(ticker, {
        asOf,
        notes: ['The fundamentals provider request failed.'],
        providerError: message,
      });
    }
  }
}

export const fundamentalsService = new FundamentalsService();
