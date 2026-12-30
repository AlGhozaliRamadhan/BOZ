import { NextRequest } from 'next/server';
import { jsonResponse, errorResponse, parseBody, requestBodyErrorResponse } from '@/app/lib/api-helpers';
import { config } from '@/config/config';
import { YahooService, yahooFinance } from '@/services/market/yahoo.service';
import { IndicatorsService } from '@/services/market/indicators.service';
import { MacroService } from '@/services/market/macro.service';
import { SentimentService } from '@/services/market/sentiment.service';
import { ChartAnalyzer } from '@/analyzers/chart.analyzer';
import { resolveSymbol } from '@/shared/market-constants';
import { parseFxSymbol } from '@/shared/fx';
import { sanitizeFxCandles } from '@/services/market/fx.service';
import { FundamentalsService } from '@/services/market/fundamentals.service';

const findSuggestions = async (t: string) => {
  try {
    const res = await yahooFinance.search(t, {}, { validateResult: false }) as any;
    return (res?.quotes || [])
      .filter((q: any) => q.symbol && (q.quoteType === 'EQUITY' || q.quoteType === 'ETF' || q.quoteType === 'CRYPTOCURRENCY' || q.quoteType === 'INDEX' || q.quoteType === 'CURRENCY'))
      .slice(0, 4)
      .map((q: any) => ({
        symbol: q.symbol,
        name: q.shortname || q.longname || q.symbol,
        exchange: q.exchDisp || q.exchange,
      }));
  } catch {
    return [];
  }
};

// Step 1 of the chat longterm flow: gather market data + 52w context + macro + sentiment +
// chart patterns WITHOUT running AI. The /verdict route runs the AI on top.
export async function POST(request: NextRequest) {
  try {
    const { ticker } = await parseBody<{ ticker: string }>(request);
    if (!ticker) return errorResponse('Ticker is required', 400);

    const symbol = resolveSymbol(ticker);
    if (!symbol) {
      const suggestions = await findSuggestions(ticker);
      return jsonResponse({
        error: 'ticker_not_found',
        ticker,
        suggestions,
        message: suggestions.length > 0
          ? `Could not find exact ticker "${ticker}". Did you mean one of the suggested symbols?`
          : `Unknown ticker "${ticker}". Please verify the symbol.`,
      }, 404);
    }

    const yahoo = new YahooService();
    const indicators = new IndicatorsService();
    const pair = parseFxSymbol(symbol);

    // Fetch 2 years of daily candles for long-term analysis
    const date = new Date();
    date.setFullYear(date.getFullYear() - 2);
    let candles = await yahoo.getHistoricalData(symbol, date, '1d', false, { adjustPrices: !pair });
    if (pair) candles = sanitizeFxCandles(candles, '1d');
    if (!candles.length) {
      const suggestions = await findSuggestions(ticker);
      return jsonResponse({
        error: 'ticker_not_found',
        ticker,
        suggestions,
        message: suggestions.length > 0
          ? `No candle data available for "${ticker}". Did you mean one of the suggested symbols?`
          : `No market data available for "${ticker}".`,
      }, 404);
    }
    candles = indicators.calculateAll(candles);
    if (pair) {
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
      lastCandleFull: last,
    };

    return jsonResponse({
      ticker: symbol,
      timestamp: new Date().toISOString(),
      marketData,
      macro,
      sentiment,
      chartPatterns,
      fundamentals,
    });
  } catch (err: unknown) {
    const bodyError = requestBodyErrorResponse(err);
    if (bodyError) return bodyError;
    const msg = err instanceof Error ? err.message : 'Unknown error';
    return errorResponse(msg);
  }
}
