import { NextRequest } from 'next/server';
import { jsonResponse, errorResponse, parseBody, requestBodyErrorResponse } from '@/app/lib/api-helpers';
import { config } from '@/config/config';
import { YahooService } from '@/services/market/yahoo.service';
import { IndicatorsService } from '@/services/market/indicators.service';
import { MacroService } from '@/services/market/macro.service';
import { SentimentService } from '@/services/market/sentiment.service';
import { ChartAnalyzer } from '@/analyzers/chart.analyzer';
import { AIService } from '@/services/ai/ai.service';
import { buildPotentialLevels } from '@/shared/trade-levels';
import { resolveSymbol } from '@/shared/market-constants';
import { parseFxSymbol } from '@/shared/fx';
import { sanitizeFxCandles } from '@/services/market/fx.service';
import { FundamentalsService } from '@/services/market/fundamentals.service';
import { buildLongtermPrompt } from '@/shared/longterm-prompt';

export async function POST(request: NextRequest) {
  try {
    const { ticker } = await parseBody<{ ticker: string }>(request);
    if (!ticker) return errorResponse('Ticker is required', 400);

    const symbol = resolveSymbol(ticker);
    if (!symbol) {
      return errorResponse(`Unknown ticker: ${ticker}`, 400);
    }

    const yahoo = new YahooService();
    const indicators = new IndicatorsService();
    const pair = parseFxSymbol(symbol);

    // Fetch 2 years of daily candles for long-term analysis
    const date = new Date();
    date.setFullYear(date.getFullYear() - 2);
    const rawCandles = await yahoo.getHistoricalData(symbol, date, '1d', false, { adjustPrices: !pair });
    const sourcedCandles = pair ? sanitizeFxCandles(rawCandles, '1d') : rawCandles;
    if (!sourcedCandles.length) return errorResponse('No market data available', 404);
    const candles = indicators.calculateAll(sourcedCandles);
    if (pair) {
      // FX has no tape. Clearing both fields keeps the prompt and the dashboard
      // from presenting a fabricated volume/OBV observation.
      const lastCandle = candles.at(-1);
      if (lastCandle) {
        lastCandle.Volume_Ratio = undefined;
        lastCandle.OBV_Trend = undefined;
      }
    }

    // Parallel fetches
    const macroService = new MacroService();
    const sentimentService = new SentimentService();
    const chartAnalyzer = new ChartAnalyzer();
    const fundamentalsService = new FundamentalsService();

    const [macro, sentiment, chartPatterns, fundamentals] = await Promise.all([
      macroService.getMacroContext(symbol),
      sentimentService.fetchCrowdSentiment(symbol),
      Promise.resolve(chartAnalyzer.analyzeChartPatterns(candles)),
      fundamentalsService.getFundamentals(symbol).catch(() => null),
    ]);

    // Build long-term market data from last candle
    const last = candles[candles.length - 1];
    const high52w = Math.max(...candles.slice(-252).map(c => c.high));
    const low52w = Math.min(...candles.slice(-252).map(c => c.low));
    const from52wHigh = high52w > 0 ? ((last.close - high52w) / high52w) * 100 : 0;
    const from52wLow = low52w > 0 ? ((last.close - low52w) / low52w) * 100 : 0;

    const marketData = {
      current_price: last.close,
      rsi: last.RSI ?? null,
      macd: last.MACD ?? null,
      macd_signal: last.MACD_Signal ?? null,
      sma_20: last.SMA_20 ?? null,
      sma_50: last.SMA_50 ?? null,
      sma_200: last.SMA_200 ?? null,
      atr: last.ATR ?? null,
      atr_percent: last.ATR_Percent ?? null,
      bb_width: last.BB_Width ?? null,
      volume_ratio: last.Volume_Ratio ?? null,
      obv_trend: last.OBV_Trend ?? null,
      pair: pair?.pair ?? null,
      pip_size: pair?.pipSize ?? null,
      precision: pair?.precision ?? null,
      fiftyTwoWeekHigh: high52w,
      fiftyTwoWeekLow: low52w,
      from52wHigh,
      from52wLow,
    };

    // Run AI analysis with long-term prompt
    const aiService = new AIService();
    const prompt = buildLongtermPrompt(symbol, last, pair, macro, sentiment, chartPatterns, {
      high52w, low52w, from52wHigh, from52wLow,
    }, fundamentals);
    const verdict = await aiService.analyze(prompt);

    // Legacy levels (fixed-percentage math). Canonical math is risk_calc
    // in shared/risk-math.ts. Always emit a potential envelope — even on
    // WATCH / uncertain / error — so the UI still shows where price could
    // go instead of hiding money values. WATCH envelopes are flagged
    // isPotential so the UI can label them "wait, not a trigger".
    const verdictLean = verdict as { prediction?: 'UP' | 'DOWN' | 'UNKNOWN'; confidence?: number };
    const tradeLevels = buildPotentialLevels(
      last.close ?? null,
      verdict.status === 'ok' ? verdict.prediction : (verdictLean.prediction ?? 'UNKNOWN'),
      verdict.status === 'ok' ? verdict.confidence : (verdictLean.confidence ?? 50),
      '',
    );
    if (verdict.status !== 'ok') {
      tradeLevels.isPotential = true;
    }

    return jsonResponse({
      ticker: symbol,
      timestamp: new Date().toISOString(),
      horizon: '3-12 months',
      verdict,
      marketData,
      macro,
      sentiment,
      chartPatterns,
      fundamentals,
      tradeLevels,
    });
  } catch (err: unknown) {
    const bodyError = requestBodyErrorResponse(err);
    if (bodyError) return bodyError;
    const msg = err instanceof Error ? err.message : 'Unknown error';
    return errorResponse(msg);
  }
}


