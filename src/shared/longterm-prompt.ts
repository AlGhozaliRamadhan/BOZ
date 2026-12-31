// ─── shared/longterm-prompt.ts ───────────────────────────────────────────────
// Prompt builders for the two long-term analysis routes. Kept outside the
// Next.js route files (which may only export HTTP handlers) so they can be
// unit-tested directly. Both embed the observed-vs-missing fundamentals block.

import type { FxPair } from './fx.js';
import { formatCrowdSignalEvidence } from './evidence-attribution.js';
import { buildStocktwitsPulse } from './crowd-pulse.js';
import { formatFundamentalsForPrompt, type FundamentalsSnapshot } from './fundamentals.js';

export interface Longterm52wContext {
  high52w: number;
  low52w: number;
  from52wHigh: number;
  from52wLow: number;
}

function formatStocktwitsPulseShort(stocktwits: any): string {
  if (!stocktwits) return 'N/A';
  const pulse = buildStocktwitsPulse({
    bullish: stocktwits.bullish ?? null,
    bearish: stocktwits.bearish ?? null,
    total_with_sentiment: stocktwits.total_with_sentiment ?? null,
    total_messages: stocktwits.total_messages ?? null,
    bull_ratio: stocktwits.bull_ratio,
  });
  if (pulse.bullRatio == null || pulse.labelled <= 0) return 'no audited read';
  return `${pulse.bullRatio.toFixed(0)}% bullish of ${pulse.labelled} labelled (confidence ${pulse.confidence})`;
}

function formatStocktwitsPulseShortVerdict(stocktwits: any): string {
  if (!stocktwits) return 'N/A';
  const pulse = buildStocktwitsPulse({
    bullish: stocktwits.bullish ?? null,
    bearish: stocktwits.bearish ?? null,
    total_with_sentiment: stocktwits.total_with_sentiment ?? null,
    total_messages: stocktwits.total_messages ?? null,
    bull_ratio: stocktwits.bull_ratio,
  });
  if (pulse.bullRatio == null || pulse.labelled <= 0) return 'no audited read';
  return `${pulse.bullRatio.toFixed(0)}% Bullish of ${pulse.labelled} labelled (confidence ${pulse.confidence})`;
}

/** Prompt for POST /api/analyze/longterm (direct analysis). */
export function buildLongtermPrompt(
  ticker: string,
  last: any,
  pair: FxPair | null,
  macro: any,
  sentiment: any,
  chartPatterns: any,
  context52w: Longterm52wContext,
  fundamentals: FundamentalsSnapshot | null = null,
): string {
  const fmt = (v: number | null | undefined, decimals = 2) =>
    v != null ? v.toFixed(decimals) : 'N/A';
  // A pair is a rate: own precision, no dollar sign, and no volume story.
  const px = (v: number | null | undefined, decimals = pair ? pair.precision : 2) =>
    v != null ? v.toFixed(decimals) : 'N/A';
  const unit = pair ? '' : '$';
  const flowLine = pair
    ? 'Institutional Flow & Volatility: OBV Trend: not applicable | Volume Ratio: not reported for FX'
    : `Institutional Flow & Volatility: OBV Trend: ${last.OBV_Trend ? 'Accumulation' : 'Distribution'} | Volume Ratio: ${fmt(last.Volume_Ratio)}x`;

  return `Analyze ${ticker}${pair ? ` (${pair.pair})` : ''} for long-term positioning (3-12 month investment horizon).

Current Price: ${unit}${px(last.close)}
RSI(14): ${fmt(last.RSI, 1)}
MACD: ${fmt(last.MACD, 4)} / Signal: ${fmt(last.MACD_Signal, 4)}
SMA20: ${unit}${px(last.SMA_20)} | SMA50: ${unit}${px(last.SMA_50)} | SMA200: ${unit}${px(last.SMA_200)}
ATR: ${unit}${px(last.ATR)} (${fmt(last.ATR_Percent)}%)
BB Width: ${fmt(last.BB_Width)}
${flowLine}

52-Week Context:
- 52w High: ${unit}${px(context52w.high52w)} (${fmt(context52w.from52wHigh, 1)}% away)
- 52w Low: ${unit}${px(context52w.low52w)} (+${fmt(context52w.from52wLow, 1)}% above)

Macro Context:
- Market Regime: ${macro.market_regime}
- Risk Sentiment: ${macro.risk_sentiment}
- SPY Correlation: ${macro.sp500_correlation}
- VIX: ${macro.vix_level ?? 'N/A'}
- 10Y Treasury Yield: ${macro.tnx_yield != null ? macro.tnx_yield.toFixed(2) + '%' : 'N/A'}

Sentiment:
- Fear & Greed: ${sentiment.fear_greed?.value ?? 'N/A'} (${sentiment.fear_greed?.label ?? 'N/A'})
- StockTwits Bull Ratio: ${formatStocktwitsPulseShort(sentiment.stocktwits_data)}
- Crowd evidence: ${formatCrowdSignalEvidence(sentiment) || 'No source-attributed crowd signal was available.'}

Chart Patterns (Daily): ${chartPatterns.patterns.join(', ')}
Candle Pattern: ${chartPatterns.candle_patterns.summary_text}
Fibonacci Position: ${chartPatterns.fibonacci_position}
Support: ${unit}${px(chartPatterns.nearest_support)}
Resistance: ${unit}${px(chartPatterns.nearest_resistance)}

${formatFundamentalsForPrompt(fundamentals)}

Focus on: ${pair
    ? `rate differentials, central-bank path, carry and the macro cycle for ${pair.pair}; a pair is a rate quoted to ${pair.precision} decimals with a pip of ${pair.pipSize} ${pair.quote}. State risk in pips, not dollars.`
    : 'secular trends, institutional accumulation/distribution, macro cycle positioning, and multi-month risk/reward setups. Ground every valuation, margin, growth, balance-sheet, cash-flow, earnings-date, and analyst-target claim in the observed fundamentals above; name missing fields as missing instead of inventing them.'} Do not invent price targets: state missing inputs as missing, and if there is no clean setup say so with what you would need to see.${pair ? `

Never imply execution — BOZ is research only.` : ''}`;
}

/** Prompt for POST /api/analyze/longterm/verdict (chat data + verdict flow). */
export function buildLongtermVerdictPrompt(
  ticker: string,
  last: any,
  pair: FxPair | null,
  macro: any,
  sentiment: any,
  chartPatterns: any,
  context52w: Longterm52wContext,
  fundamentals: FundamentalsSnapshot | null = null,
): string {
  const fmt = (v: number | null | undefined, decimals = 2) =>
    v != null ? v.toFixed(decimals) : 'N/A';
  // A pair is a rate: own precision, no dollar sign, and no volume story.
  const px = (v: number | null | undefined, decimals = pair ? pair.precision : 2) =>
    v != null ? v.toFixed(decimals) : 'N/A';
  const unit = pair ? '' : '$';
  const flowLine = pair
    ? '- Institutional Flow & Volatility: OBV Trend: not applicable | Volume Ratio: not reported for FX | ATR: ' + fmt(last.ATR_Percent) + '%'
    : `- Institutional Flow & Volatility: RSI: ${fmt(last.RSI, 1)} | OBV Trend: ${last.OBV_Trend ? 'Accumulation' : 'Distribution'} | Volume Ratio: ${fmt(last.Volume_Ratio)}x | ATR: ${fmt(last.ATR_Percent)}%`;

  return `Conduct a comprehensive institutional multi-month investment analysis and strategic outlook for ${ticker}${pair ? ` (${pair.pair})` : ''} (3-12 month horizon).

Asset & Valuation Profile:
- Current Price: ${unit}${px(last.close)}
- 52-Week Range: High ${unit}${px(context52w.high52w)} (${fmt(context52w.from52wHigh, 1)}% from ATH) | Low ${unit}${px(context52w.low52w)} (+${fmt(context52w.from52wLow, 1)}% off lows)
- Multi-Timeframe Alignment: SMA20: ${unit}${px(last.SMA_20)} | SMA50: ${unit}${px(last.SMA_50)} | SMA200: ${unit}${px(last.SMA_200)}
${flowLine}

Macro Regime & Monetary Backdrop:
- Global Macro Regime: ${macro.market_regime} | Risk Sentiment: ${macro.risk_sentiment}
- 10-Year Treasury Yield: ${macro.tnx_yield != null ? macro.tnx_yield.toFixed(2) + '%' : 'N/A'} | SPY Beta/Corr: ${macro.sp500_correlation} | VIX: ${macro.vix_level ?? 'N/A'}
- Crowd Sentiment: Fear & Greed: ${sentiment.fear_greed?.value ?? 'N/A'} (${sentiment.fear_greed?.label ?? 'N/A'}) | StockTwits: ${formatStocktwitsPulseShortVerdict(sentiment.stocktwits_data)}
- Crowd evidence: ${formatCrowdSignalEvidence(sentiment) || 'No source-attributed crowd signal was available.'}

Multi-Month Chart Structure:
- Daily/Weekly Patterns: ${chartPatterns.patterns?.join(', ') || 'None'}
- Fibonacci Position: ${chartPatterns.fibonacci_position || 'N/A'}
- Primary Floor: ${unit}${px(chartPatterns.nearest_support)} | Overhead Resistance: ${unit}${px(chartPatterns.nearest_resistance)}

${formatFundamentalsForPrompt(fundamentals)}${pair ? `

FX note: ${pair.pair} is a rate quoted to ${pair.precision} decimals; one pip is ${pair.pipSize} ${pair.quote}. A long-horizon pair view is a macro view — rate differentials, central-bank path and carry. Read risk in pips, not dollars, and never imply execution — BOZ is research only.` : ''}

REQUIRED OUTPUT:
1. "thesis": In-depth institutional investment thesis detailing the company's business model vision, secular growth catalysts, economic moat, competitive positioning, valuation multiple potential, and 3-12 month roadmap. Ground every valuation, margin, growth, balance-sheet, cash-flow, earnings-date, and analyst-target claim in the observed fundamentals block; if a field is listed as missing or the block is unavailable, name it as missing instead of inventing a number.
2. "strategy": Concrete positioning strategy (accumulation conditions, multi-tranche DCA, portfolio sizing, invalidation level). Do not invent band/price numbers here — levels come only from deterministic tool output; state missing inputs as missing.
3. "reasons": 3-4 strategic catalyst pillars (e.g. secular industry adoption, earnings margin expansion, institutional accumulation) — do NOT write generic indicator statements.`;
}
