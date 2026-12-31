import { NextRequest } from 'next/server';
import { jsonResponse, errorResponse } from '@/app/lib/api-helpers';
import { FundamentalsService } from '@/services/market/fundamentals.service';
import { resolveSymbol } from '@/shared/market-constants';

export async function GET(request: NextRequest) {
  try {
    const ticker = request.nextUrl.searchParams.get('ticker');
    if (!ticker || !ticker.trim()) return errorResponse('Missing ?ticker query parameter', 400);

    // Normalise first (e.g. `BBCA` -> `BBCA.JK`, `EURUSD` -> `EURUSD=X`).
    // Unknown-but-well-formed symbols fall through to the provider, which
    // returns an explicit unavailable snapshot rather than a fabricated one.
    const symbol = resolveSymbol(ticker) ?? ticker.trim().toUpperCase();

    const service = new FundamentalsService();
    const snapshot = await service.getFundamentals(symbol);
    return jsonResponse(snapshot);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Unknown error';
    return errorResponse(msg);
  }
}
