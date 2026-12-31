import { NextRequest } from 'next/server';
import { jsonResponse, errorResponse, parseBody, requestBodyErrorResponse } from '@/app/lib/api-helpers';
import { AIService } from '@/services/ai/ai.service';
import { buildPotentialLevels } from '@/shared/trade-levels';
import { parseFxSymbol } from '@/shared/fx';
import { resolveSymbol } from '@/shared/market-constants';
import { FundamentalsService } from '@/services/market/fundamentals.service';
import { type FundamentalsSnapshot } from '@/shared/fundamentals';
import { buildLongtermVerdictPrompt } from '@/shared/longterm-prompt';

export async function POST(request: NextRequest) {
  try {
    const { ticker, marketData, macro, sentiment, chartPatterns, fundamentals: providedFundamentals } = await parseBody<{
      ticker: string,
      marketData: any,
      macro: any,
      sentiment: any,
      chartPatterns: any,
      fundamentals?: FundamentalsSnapshot | null,
    }>(request);
    
    if (!ticker) return errorResponse('Ticker is required', 400);
    if (!marketData || !marketData.lastCandleFull) return errorResponse('Market data missing', 400);

    // Prefer the snapshot gathered by /longterm/data, but fetch it directly for
    // callers that only send the market payload so the verdict is still grounded.
    let fundamentals: FundamentalsSnapshot | null = providedFundamentals ?? null;
    if (!fundamentals) {
      const symbol = resolveSymbol(ticker) ?? ticker.trim().toUpperCase();
      fundamentals = await new FundamentalsService().getFundamentals(symbol).catch(() => null);
    }

    const context52w = {
      high52w: marketData.fiftyTwoWeekHigh,
      low52w: marketData.fiftyTwoWeekLow,
      from52wHigh: marketData.from52wHigh,
      from52wLow: marketData.from52wLow
    };

    const aiService = new AIService();
    const pair = parseFxSymbol(ticker) ?? parseFxSymbol(String(marketData.pair ?? ''));
    const prompt = buildLongtermVerdictPrompt(ticker, marketData.lastCandleFull, pair, macro, sentiment, chartPatterns, context52w, fundamentals);
    const verdict = await aiService.analyze(prompt);

    // Legacy levels (fixed-percentage math). Canonical math is risk_calc
    // in shared/risk-math.ts. Always emit a potential envelope — even on
    // WATCH / uncertain / error — so callers still show where price could go.
    const verdictLean = verdict as { prediction?: 'UP' | 'DOWN' | 'UNKNOWN'; confidence?: number };
    const tradeLevels = buildPotentialLevels(
      marketData.lastCandleFull.close ?? null,
      verdict.status === 'ok' ? verdict.prediction : (verdictLean.prediction ?? 'UNKNOWN'),
      verdict.status === 'ok' ? verdict.confidence : (verdictLean.confidence ?? 50),
      '',
    );
    if (verdict.status !== 'ok') {
      tradeLevels.isPotential = true;
    }

    return jsonResponse({
      verdict,
      tradeLevels,
      fundamentals,
    });
  } catch (err: unknown) {
    const bodyError = requestBodyErrorResponse(err);
    if (bodyError) return bodyError;
    const msg = err instanceof Error ? err.message : 'Unknown error';
    return errorResponse(msg);
  }
}
