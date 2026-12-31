// ─── shared/fundamentals.ts ──────────────────────────────────────────────────
// Typed, source-attributed fundamentals snapshot shared by the market API,
// long-term prompts, and UI cards.
//
// Pure: no network, no DOM, no side effects. Every field is explicit — a value
// the provider did not supply is `null` and its key is listed in `missing`, so
// the model and the UI can say "missing" instead of guessing.

export type FundamentalsSource = 'yahoo-finance2';

export type FundamentalsStatus = 'ok' | 'partial' | 'unavailable';

export interface FundamentalsProfile {
  name: string | null;
  sector: string | null;
  industry: string | null;
  country: string | null;
  employees: number | null;
  summary: string | null;
}

export interface FundamentalsValuation {
  marketCap: number | null;
  trailingPE: number | null;
  forwardPE: number | null;
  priceToBook: number | null;
  pegRatio: number | null;
  enterpriseValue: number | null;
  priceToSales: number | null;
  evToEbitda: number | null;
}

export interface FundamentalsProfitability {
  grossMargin: number | null;
  operatingMargin: number | null;
  profitMargin: number | null;
  ebitdaMargin: number | null;
  returnOnEquity: number | null;
  returnOnAssets: number | null;
}

export interface FundamentalsGrowth {
  revenueGrowth: number | null;
  earningsGrowth: number | null;
  earningsQuarterlyGrowth: number | null;
}

export interface FundamentalsBalanceSheet {
  totalCash: number | null;
  totalDebt: number | null;
  debtToEquity: number | null;
  currentRatio: number | null;
  quickRatio: number | null;
  freeCashflow: number | null;
  operatingCashflow: number | null;
}

export interface FundamentalsEarnings {
  nextEarningsDate: string | null;
  earningsDateEstimate: boolean | null;
  trailingEps: number | null;
  forwardEps: number | null;
  dividendYield: number | null;
  beta: number | null;
}

export interface FundamentalsAnalyst {
  targetMean: number | null;
  targetHigh: number | null;
  targetLow: number | null;
  targetMedian: number | null;
  recommendationMean: number | null;
  recommendationKey: string | null;
  numberOfAnalysts: number | null;
}

export interface FundamentalsSnapshot {
  ticker: string;
  asOf: string;
  source: FundamentalsSource;
  status: FundamentalsStatus;
  quoteType: string | null;
  currency: string | null;
  profile: FundamentalsProfile;
  valuation: FundamentalsValuation;
  profitability: FundamentalsProfitability;
  growth: FundamentalsGrowth;
  balanceSheet: FundamentalsBalanceSheet;
  earnings: FundamentalsEarnings;
  analyst: FundamentalsAnalyst;
  /** Field keys that the provider did not supply. Never invent these. */
  missing: string[];
  /** Human-readable context, e.g. why an instrument has no fundamentals. */
  notes: string[];
  /** Provider failure message when the fetch itself failed. Not cached. */
  providerError: string | null;
}

export type FundamentalsSections = Pick<
  FundamentalsSnapshot,
  'valuation' | 'profitability' | 'growth' | 'balanceSheet' | 'earnings' | 'analyst'
>;

const VALUATION_KEYS: ReadonlyArray<keyof FundamentalsValuation> = [
  'marketCap',
  'trailingPE',
  'forwardPE',
  'priceToBook',
  'pegRatio',
  'enterpriseValue',
  'priceToSales',
  'evToEbitda',
];

const PROFITABILITY_KEYS: ReadonlyArray<keyof FundamentalsProfitability> = [
  'grossMargin',
  'operatingMargin',
  'profitMargin',
  'ebitdaMargin',
  'returnOnEquity',
  'returnOnAssets',
];

const GROWTH_KEYS: ReadonlyArray<keyof FundamentalsGrowth> = [
  'revenueGrowth',
  'earningsGrowth',
  'earningsQuarterlyGrowth',
];

const BALANCE_SHEET_KEYS: ReadonlyArray<keyof FundamentalsBalanceSheet> = [
  'totalCash',
  'totalDebt',
  'debtToEquity',
  'currentRatio',
  'quickRatio',
  'freeCashflow',
  'operatingCashflow',
];

const EARNINGS_KEYS: ReadonlyArray<keyof FundamentalsEarnings> = [
  'nextEarningsDate',
  'trailingEps',
  'forwardEps',
  'dividendYield',
  'beta',
];

const ANALYST_KEYS: ReadonlyArray<keyof FundamentalsAnalyst> = [
  'targetMean',
  'targetHigh',
  'targetLow',
  'targetMedian',
  'recommendationMean',
  'recommendationKey',
  'numberOfAnalysts',
];

export const TOTAL_TRACKED_FUNDAMENTAL_FIELDS =
  VALUATION_KEYS.length +
  PROFITABILITY_KEYS.length +
  GROWTH_KEYS.length +
  BALANCE_SHEET_KEYS.length +
  EARNINGS_KEYS.length +
  ANALYST_KEYS.length;

/** Field keys the provider did not supply, in stable display order. */
export function collectMissingFundamentals(sections: FundamentalsSections): string[] {
  const missing: string[] = [];
  for (const key of VALUATION_KEYS) {
    if (sections.valuation[key] == null) missing.push(key);
  }
  for (const key of PROFITABILITY_KEYS) {
    if (sections.profitability[key] == null) missing.push(key);
  }
  for (const key of GROWTH_KEYS) {
    if (sections.growth[key] == null) missing.push(key);
  }
  for (const key of BALANCE_SHEET_KEYS) {
    if (sections.balanceSheet[key] == null) missing.push(key);
  }
  for (const key of EARNINGS_KEYS) {
    if (sections.earnings[key] == null) missing.push(key);
  }
  for (const key of ANALYST_KEYS) {
    if (sections.analyst[key] == null) missing.push(key);
  }
  return missing;
}

export function emptyFundamentalsProfile(): FundamentalsProfile {
  return { name: null, sector: null, industry: null, country: null, employees: null, summary: null };
}

export function emptyFundamentalsSections(): FundamentalsSections {
  return {
    valuation: {
      marketCap: null,
      trailingPE: null,
      forwardPE: null,
      priceToBook: null,
      pegRatio: null,
      enterpriseValue: null,
      priceToSales: null,
      evToEbitda: null,
    },
    profitability: {
      grossMargin: null,
      operatingMargin: null,
      profitMargin: null,
      ebitdaMargin: null,
      returnOnEquity: null,
      returnOnAssets: null,
    },
    growth: {
      revenueGrowth: null,
      earningsGrowth: null,
      earningsQuarterlyGrowth: null,
    },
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
  };
}

/** Build the unavailable snapshot used for non-equities and provider outages. */
export function buildUnavailableFundamentals(
  ticker: string,
  options: {
    asOf?: string;
    notes?: string[];
    providerError?: string | null;
    quoteType?: string | null;
    currency?: string | null;
  } = {},
): FundamentalsSnapshot {
  const sections = emptyFundamentalsSections();
  return {
    ticker,
    asOf: options.asOf ?? new Date().toISOString(),
    source: 'yahoo-finance2',
    status: 'unavailable',
    quoteType: options.quoteType ?? null,
    currency: options.currency ?? null,
    profile: emptyFundamentalsProfile(),
    ...sections,
    missing: collectMissingFundamentals(sections),
    notes: options.notes ?? [],
    providerError: options.providerError ?? null,
  };
}

// ─── Formatting (shared by prompt and UI) ────────────────────────────────────
// Formatters return `null` for missing values so each caller can choose its own
// fallback (`N/A` in prompts, `—` in the UI) without ever fabricating a number.

function isFiniteNumber(value: number | null | undefined): value is number {
  return value != null && Number.isFinite(value);
}

export function formatFundamentalMoney(
  value: number | null | undefined,
  currency?: string | null,
): string | null {
  if (!isFiniteNumber(value)) return null;
  const sign = value < 0 ? '-' : '';
  const abs = Math.abs(value);
  let scaled = abs;
  let suffix = '';
  if (abs >= 1e12) {
    scaled = abs / 1e12;
    suffix = 'T';
  } else if (abs >= 1e9) {
    scaled = abs / 1e9;
    suffix = 'B';
  } else if (abs >= 1e6) {
    scaled = abs / 1e6;
    suffix = 'M';
  } else if (abs >= 1e3) {
    scaled = abs / 1e3;
    suffix = 'K';
  }
  const number = `${sign}${scaled.toFixed(2)}${suffix}`;
  if (currency === 'USD') return `$${number}`;
  if (currency) return `${number} ${currency}`;
  return number;
}

export function formatFundamentalPrice(
  value: number | null | undefined,
  currency?: string | null,
  decimals = 2,
): string | null {
  if (!isFiniteNumber(value)) return null;
  const number = value.toFixed(decimals);
  if (currency === 'USD') return `$${number}`;
  if (currency) return `${number} ${currency}`;
  return number;
}

export function formatFundamentalRatio(
  value: number | null | undefined,
  decimals = 2,
): string | null {
  if (!isFiniteNumber(value)) return null;
  return value.toFixed(decimals);
}

/** Yahoo reports margins and growth as decimal fractions (0.42 = 42%). */
export function formatFundamentalFraction(
  value: number | null | undefined,
  decimals = 1,
): string | null {
  if (!isFiniteNumber(value)) return null;
  return `${(value * 100).toFixed(decimals)}%`;
}

/** Yahoo reports debt/equity already as a percentage (150.5 = 150.5%). */
export function formatFundamentalPercentValue(
  value: number | null | undefined,
  decimals = 1,
): string | null {
  if (!isFiniteNumber(value)) return null;
  return `${value.toFixed(decimals)}%`;
}

/** A readable timestamp for "as of" labels. */
export function formatFundamentalsAsOf(asOf: string | null | undefined): string {
  if (!asOf) return '—';
  const date = new Date(asOf);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
}

// ─── Prompt block ────────────────────────────────────────────────────────────

const MISSING_INSTRUCTION =
  'Do not invent company fundamentals (valuation multiples, margins, growth, debt, cash flow, earnings dates, or analyst targets). ' +
  'Any field listed as missing must be named as missing/unavailable, never estimated, inferred, or filled from memory.';

/**
 * Render the observed-vs-missing fundamentals block injected into long-term
 * prompts. Always returns an explicit block, even when no snapshot exists.
 */
export function formatFundamentalsForPrompt(
  snapshot: FundamentalsSnapshot | null | undefined,
): string {
  if (!snapshot) {
    return `Fundamentals: UNAVAILABLE — no fundamentals snapshot was provided. ${MISSING_INSTRUCTION}`;
  }

  const reasonParts: string[] = [];
  if (snapshot.notes.length > 0) reasonParts.push(snapshot.notes.join(' '));
  if (snapshot.providerError) reasonParts.push(`Provider error: ${snapshot.providerError}`);
  const reason = reasonParts.length > 0 ? ` (${reasonParts.join(' ')})` : '';

  if (snapshot.status === 'unavailable') {
    return `Fundamentals: UNAVAILABLE (source: ${snapshot.source}, as of ${snapshot.asOf})${reason}. ${MISSING_INSTRUCTION}`;
  }

  const c = snapshot.currency;
  const n = (value: string | null) => value ?? 'N/A';
  const { profile, valuation, profitability, growth, balanceSheet, earnings, analyst } = snapshot;

  const profileLine = [
    profile.name ? `Name: ${profile.name}` : null,
    profile.sector ? `Sector: ${profile.sector}` : null,
    profile.industry ? `Industry: ${profile.industry}` : null,
    profile.country ? `Country: ${profile.country}` : null,
    profile.employees != null ? `Employees: ${profile.employees}` : null,
  ].filter(Boolean).join(' | ') || 'not reported';

  const missingLine = snapshot.missing.length > 0
    ? snapshot.missing.join(', ')
    : 'none';

  return [
    `Observed Fundamentals (source: ${snapshot.source}, as of ${snapshot.asOf}, status: ${snapshot.status}):`,
    `- Company Profile: ${profileLine}`,
    profile.summary ? `- Business Summary: ${profile.summary}` : null,
    `- Valuation: Market Cap ${n(formatFundamentalMoney(valuation.marketCap, c))} | Trailing P/E ${n(formatFundamentalRatio(valuation.trailingPE))} | Forward P/E ${n(formatFundamentalRatio(valuation.forwardPE))} | P/B ${n(formatFundamentalRatio(valuation.priceToBook))} | PEG ${n(formatFundamentalRatio(valuation.pegRatio))} | Enterprise Value ${n(formatFundamentalMoney(valuation.enterpriseValue, c))} | P/S ${n(formatFundamentalRatio(valuation.priceToSales))} | EV/EBITDA ${n(formatFundamentalRatio(valuation.evToEbitda))}`,
    `- Profitability: Gross Margin ${n(formatFundamentalFraction(profitability.grossMargin))} | Operating Margin ${n(formatFundamentalFraction(profitability.operatingMargin))} | Profit Margin ${n(formatFundamentalFraction(profitability.profitMargin))} | EBITDA Margin ${n(formatFundamentalFraction(profitability.ebitdaMargin))} | ROE ${n(formatFundamentalFraction(profitability.returnOnEquity))} | ROA ${n(formatFundamentalFraction(profitability.returnOnAssets))}`,
    `- Growth: Revenue Growth ${n(formatFundamentalFraction(growth.revenueGrowth))} | Earnings Growth ${n(formatFundamentalFraction(growth.earningsGrowth))} | Quarterly Earnings Growth ${n(formatFundamentalFraction(growth.earningsQuarterlyGrowth))}`,
    `- Balance Sheet & Cash Flow: Cash ${n(formatFundamentalMoney(balanceSheet.totalCash, c))} | Total Debt ${n(formatFundamentalMoney(balanceSheet.totalDebt, c))} | Debt/Equity ${n(formatFundamentalPercentValue(balanceSheet.debtToEquity))} | Current Ratio ${n(formatFundamentalRatio(balanceSheet.currentRatio))} | Quick Ratio ${n(formatFundamentalRatio(balanceSheet.quickRatio))} | Operating Cash Flow ${n(formatFundamentalMoney(balanceSheet.operatingCashflow, c))} | Free Cash Flow ${n(formatFundamentalMoney(balanceSheet.freeCashflow, c))}`,
    `- Earnings & Market: Next Earnings Date ${n(earnings.nextEarningsDate)}${earnings.earningsDateEstimate === true ? ' (estimate)' : ''} | Trailing EPS ${n(formatFundamentalPrice(earnings.trailingEps, c))} | Forward EPS ${n(formatFundamentalPrice(earnings.forwardEps, c))} | Dividend Yield ${n(formatFundamentalFraction(earnings.dividendYield))} | Beta ${n(formatFundamentalRatio(earnings.beta))}`,
    `- Analyst: Mean Target ${n(formatFundamentalPrice(analyst.targetMean, c))} | Median Target ${n(formatFundamentalPrice(analyst.targetMedian, c))} | High Target ${n(formatFundamentalPrice(analyst.targetHigh, c))} | Low Target ${n(formatFundamentalPrice(analyst.targetLow, c))} | Recommendation ${analyst.recommendationKey ?? 'N/A'} (${n(formatFundamentalRatio(analyst.recommendationMean))}) | Analysts ${analyst.numberOfAnalysts ?? 'N/A'}`,
    `Missing fundamentals (do not invent values): ${missingLine}`,
    `Fundamentals rule: ${MISSING_INSTRUCTION}`,
  ].filter(Boolean).join('\n');
}
