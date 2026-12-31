'use client';

import { useState, useEffect } from 'react';
import { ThoughtAccordion } from '@/app/components/ui/ThoughtAccordion';
import { buildStocktwitsPulse } from '@/shared/crowd-pulse';
import { parseFxSymbol } from '@/shared/fx';
import {
  formatFundamentalFraction,
  formatFundamentalMoney,
  formatFundamentalPercentValue,
  formatFundamentalPrice,
  formatFundamentalRatio,
  formatFundamentalsAsOf,
  type FundamentalsSnapshot,
} from '@/shared/fundamentals';
import SkeletonLoader from '@/app/components/ui/SkeletonLoader';
import ExternalAiBriefButton from '@/app/components/ui/ExternalAiBriefButton';
import styles from '../../components/ui/TradeLevels.module.css';

/* eslint-disable @typescript-eslint/no-explicit-any */

export default function LongtermAnalysisPage() {
  const [ticker, setTicker] = useState('NVDA');
  const [result, setResult] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [loadingStep, setLoadingStep] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const loadingMessages = [
    "Downloading 2 years of historical price data...",
    "Scanning broad market macroeconomic trends...",
    "Analyzing long-term moving averages (SMA 50, SMA 200)...",
    "Processing crowd sentiment signals...",
    "Synthesizing investment thesis with AI...",
    "Finalizing long-term price targets and outlook..."
  ];

  useEffect(() => {
    let interval: NodeJS.Timeout;
    if (loading) {
      interval = setInterval(() => {
        setLoadingStep((prev) => Math.min(prev + 1, loadingMessages.length - 1));
      }, 3000); // slightly longer for long-term page to feel heavier
    }
    return () => clearInterval(interval);
  }, [loading]);

  const handleAnalyze = async () => {
    if (!ticker.trim()) return;
    setLoading(true);
    setLoadingStep(0);
    setError(null);
    setResult(null);

    try {
      const res = await fetch('/api/analyze/longterm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticker: ticker.trim().toUpperCase() }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => null);
        throw new Error(errData?.error || 'Analysis failed. Please try again.');
      }

      const data = await res.json();
      setResult(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'An error occurred');
    } finally {
      setLoading(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') handleAnalyze();
  };

  const verdict = result?.verdict;
  const isBull = verdict?.prediction === 'UP';
  const isOk = verdict?.status === 'ok';
  const md = result?.marketData;
  const macro = result?.macro;
  const sent = result?.sentiment;
  const cp = result?.chartPatterns;
  const tl = result?.tradeLevels;
  const fundamentals = result?.fundamentals as FundamentalsSnapshot | null | undefined;

  const fmt = (v: number | null | undefined, d = 2) =>
    v != null ? v.toFixed(d) : '—';
  const fMoney = (v: number | null | undefined) =>
    formatFundamentalMoney(v, fundamentals?.currency) ?? '—';
  const fPrice = (v: number | null | undefined) =>
    formatFundamentalPrice(v, fundamentals?.currency) ?? '—';
  const fRatio = (v: number | null | undefined) =>
    formatFundamentalRatio(v) ?? '—';
  const fPct = (v: number | null | undefined) =>
    formatFundamentalFraction(v) ?? '—';
  const fDebtEquity = (v: number | null | undefined) =>
    formatFundamentalPercentValue(v) ?? '—';
  // A pair is a rate: own precision, no dollar sign, and no volume rows.
  const fx = parseFxSymbol(result?.ticker ?? ticker);
  const unit = fx ? '' : '$';
  const px = (v: number | null | undefined, d = fx?.precision ?? 2) =>
    v != null ? v.toFixed(d) : '—';

  return (
    <div className="animate-fadeIn">
      {/* Header with Integrated Search */}
      <div className="page-header" style={{ marginBottom: 'var(--space-6)' }}>
        <div className="flex-row items-center justify-between">
          <div>
            <h1 className="page-title">Long-term Analysis</h1>
            <p className="page-subtitle">3–12 month investment horizon</p>
          </div>
          <div style={{ width: '320px' }}>
            <div className="input-group">
              <input
                type="text"
                className="input"
                placeholder="Enter ticker (e.g. NVDA, AAPL)"
                value={ticker}
                onChange={(e) => setTicker(e.target.value.toUpperCase())}
                onKeyDown={handleKeyDown}
              />
              <button
                className="btn btn-primary"
                onClick={handleAnalyze}
                disabled={loading || !ticker.trim()}
              >
                {loading ? (
                  <span className="spinner spinner-sm"></span>
                ) : (
                  'Analyze'
                )}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Loading state: a document skeleton crawling into place while the
          rotating step message keeps the wait honest. No spinner. */}
      {loading && (
        <div className="loading-overlay" role="status">
          <div aria-hidden="true" style={{ width: 'min(100%, 560px)' }}>
            <SkeletonLoader type="title" width="55%" />
            <SkeletonLoader type="text" count={3} />
            <div style={{ marginBottom: 'var(--space-3)' }}>
              <SkeletonLoader type="card" />
            </div>
            <SkeletonLoader type="text" count={2} />
          </div>
          <p style={{ fontSize: 'var(--text-lg)', fontWeight: 600, color: 'var(--text-primary)', marginBottom: 'var(--space-2)' }}>
            Analyzing {ticker} for long-term outlook…
          </p>
          <p className="page-subtitle animate-fadeIn" key={loadingStep} style={{ height: '24px' }}>
            {loadingMessages[loadingStep]}
          </p>
        </div>
      )}

      {error && (
        <div className="glass-card">
          <div className="empty-state">
            <div className="empty-state-icon">
              <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="var(--danger)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="10" /><line x1="15" y1="9" x2="9" y2="15" /><line x1="9" y1="9" x2="15" y2="15" />
              </svg>
            </div>
            <h3 className="empty-state-title">Analysis Failed</h3>
            <p className="empty-state-text">{error}</p>
            <button className="btn btn-primary" onClick={handleAnalyze}>Retry</button>
          </div>
        </div>
      )}

      {result && !loading && (
        <div className="flex-col gap-6 animate-slideUp">
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <ExternalAiBriefButton
              ticker={result.ticker || ticker}
              source="BOZ long-term ticker analysis"
              data={result}
              dataTimestamp={result.timestamp}
            />
          </div>

          {/* Executive Summary */}
          <div className="glass-card">
            <div className="card-header" style={{ marginBottom: 'var(--space-4)' }}>
              <span className="card-title">Executive Summary</span>
              <span className={`badge ${isOk ? (isBull ? 'badge-bull' : 'badge-bear') : 'badge-neutral'}`}>
                {isOk ? (isBull ? 'Bullish Outlook' : 'Bearish Outlook') : 'Uncertain / Hold'}
              </span>
            </div>
            
            <div className="grid-3 gap-4" style={{ marginBottom: tl ? 'var(--space-6)' : '0' }}>
              <div style={{ padding: 'var(--space-4)', background: 'var(--bg-secondary)', borderRadius: 'var(--radius-md)', border: '1px solid var(--border-glass)' }}>
                <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>AI Conviction Score</span>
                <div style={{ fontSize: 'var(--text-3xl)', fontWeight: 700, color: 'var(--text-primary)', marginTop: 'var(--space-1)' }}>
                  {verdict?.confidence ?? '--'}%
                </div>
              </div>

              <div style={{ gridColumn: 'span 2', padding: 'var(--space-4)', background: 'var(--bg-secondary)', borderRadius: 'var(--radius-md)', border: '1px solid var(--border-glass)' }}>
                <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Recommended Action</span>
                <div style={{ fontSize: 'var(--text-lg)', fontWeight: 500, color: 'var(--text-primary)', marginTop: 'var(--space-1)' }}>
                  {isOk ? (verdict.strategy || 'Maintain current position and monitor macro trends.') : (
                    <>
                      {verdict?.reason || 'Analysis returned an uncertain result due to conflicting signals.'}
                      {verdict?.strategy ? (
                        <span style={{ display: 'block', marginTop: 'var(--space-2)', fontSize: 'var(--text-sm)', color: 'var(--text-muted)' }}>
                          Potential trigger: {verdict.strategy}
                        </span>
                      ) : null}
                    </>
                  )}
                </div>
              </div>
            </div>

            {tl && (
               <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 'var(--space-4)', borderTop: '1px solid var(--border-glass)', paddingTop: 'var(--space-4)' }}>
                  <div style={{ display: 'flex', flexDirection: 'column' }}>
                    <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 'var(--space-1)' }}>
                      Entry Target{(tl.isPotential || !isOk) ? ' (potential)' : ''}
                    </span>
                    <div style={{ fontSize: 'var(--text-lg)', fontWeight: 600, color: 'var(--text-primary)' }}>{tl.entryRange}</div>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column' }}>
                    <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 'var(--space-1)' }}>
                      Price Target{(tl.isPotential || !isOk) ? ' (potential)' : ''}
                    </span>
                    <div style={{ fontSize: 'var(--text-lg)', fontWeight: 600, color: 'var(--bull)' }}>{tl.targetRange}</div>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column' }}>
                    <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 'var(--space-1)' }}>
                      Stop Loss{(tl.isPotential || !isOk) ? ' (potential)' : ''}
                    </span>
                    <div style={{ fontSize: 'var(--text-lg)', fontWeight: 600, color: 'var(--bear)' }}>{tl.stopLoss}</div>
                  </div>
                  {(tl.isPotential || !isOk) && (
                    <div style={{ gridColumn: 'span 3', fontSize: 'var(--text-xs)', color: 'var(--text-muted)' }}>
                      Wait envelope — where price could go if the trigger prints. Not an active trigger.
                    </div>
                  )}
                </div>
             )}
          </div>

          {/* 52-Week Context */}
          {md?.fiftyTwoWeekHigh && (
            <div className="glass-card compact">
              <div className="card-header"><span className="card-title">52-Week Context</span></div>
              <div className="grid-4 gap-4">
                <div><span className="card-title">52W High</span><br /><span className={styles['trade-level-value']}>{unit}{px(md.fiftyTwoWeekHigh)}</span></div>
                <div><span className="card-title">From High</span><br /><span className={`${styles['trade-level-value']} stop`}>{fmt(md.from52wHigh, 1)}%</span></div>
                <div><span className="card-title">52W Low</span><br /><span className={styles['trade-level-value']}>{unit}{px(md.fiftyTwoWeekLow)}</span></div>
                <div><span className="card-title">From Low</span><br /><span className={`${styles['trade-level-value']} target`}>+{fmt(md.from52wLow, 1)}%</span></div>
              </div>
            </div>
          )}

          {/* Fundamentals (observed vs missing) */}
          <div className="glass-card">
            <div className="card-header" style={{ marginBottom: 'var(--space-4)' }}>
              <span className="card-title">Fundamentals</span>
              <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-muted)' }}>
                {fundamentals?.source ?? 'unavailable'} · {fundamentals?.status ?? 'unavailable'} · as of {formatFundamentalsAsOf(fundamentals?.asOf)}
              </span>
            </div>
            {fundamentals && fundamentals.status !== 'unavailable' ? (
              <>
                {(fundamentals.profile.name || fundamentals.profile.sector || fundamentals.profile.industry || fundamentals.profile.summary) && (
                  <div style={{ marginBottom: 'var(--space-4)', fontSize: 'var(--text-sm)', color: 'var(--text-secondary)' }}>
                    {fundamentals.profile.name && <strong>{fundamentals.profile.name}</strong>}
                    {[fundamentals.profile.sector, fundamentals.profile.industry, fundamentals.profile.country].filter(Boolean).length > 0 && (
                      <span>
                        {fundamentals.profile.name ? ' — ' : ''}
                        {[fundamentals.profile.sector, fundamentals.profile.industry, fundamentals.profile.country].filter(Boolean).join(' · ')}
                      </span>
                    )}
                    {fundamentals.profile.employees != null && (
                      <span> · {fundamentals.profile.employees.toLocaleString()} employees</span>
                    )}
                    {fundamentals.profile.summary && (
                      <p style={{ marginTop: 'var(--space-2)', color: 'var(--text-muted)', lineHeight: 1.5 }}>{fundamentals.profile.summary}</p>
                    )}
                  </div>
                )}
                <div className="grid-2 gap-4">
                  <table className="data-table">
                    <thead><tr><th>Valuation</th><th>Value</th></tr></thead>
                    <tbody>
                      <tr><td>Market Cap</td><td>{fMoney(fundamentals.valuation.marketCap)}</td></tr>
                      <tr><td>Trailing P/E</td><td>{fRatio(fundamentals.valuation.trailingPE)}</td></tr>
                      <tr><td>Forward P/E</td><td>{fRatio(fundamentals.valuation.forwardPE)}</td></tr>
                      <tr><td>Price / Book</td><td>{fRatio(fundamentals.valuation.priceToBook)}</td></tr>
                      <tr><td>PEG Ratio</td><td>{fRatio(fundamentals.valuation.pegRatio)}</td></tr>
                      <tr><td>Enterprise Value</td><td>{fMoney(fundamentals.valuation.enterpriseValue)}</td></tr>
                      <tr><td>Price / Sales</td><td>{fRatio(fundamentals.valuation.priceToSales)}</td></tr>
                      <tr><td>EV / EBITDA</td><td>{fRatio(fundamentals.valuation.evToEbitda)}</td></tr>
                    </tbody>
                  </table>
                  <table className="data-table">
                    <thead><tr><th>Profitability</th><th>Value</th></tr></thead>
                    <tbody>
                      <tr><td>Gross Margin</td><td>{fPct(fundamentals.profitability.grossMargin)}</td></tr>
                      <tr><td>Operating Margin</td><td>{fPct(fundamentals.profitability.operatingMargin)}</td></tr>
                      <tr><td>Profit Margin</td><td>{fPct(fundamentals.profitability.profitMargin)}</td></tr>
                      <tr><td>EBITDA Margin</td><td>{fPct(fundamentals.profitability.ebitdaMargin)}</td></tr>
                      <tr><td>Return on Equity</td><td>{fPct(fundamentals.profitability.returnOnEquity)}</td></tr>
                      <tr><td>Return on Assets</td><td>{fPct(fundamentals.profitability.returnOnAssets)}</td></tr>
                    </tbody>
                  </table>
                </div>
                <div className="grid-2 gap-4" style={{ marginTop: 'var(--space-4)' }}>
                  <table className="data-table">
                    <thead><tr><th>Growth &amp; Cash Flow</th><th>Value</th></tr></thead>
                    <tbody>
                      <tr><td>Revenue Growth</td><td>{fPct(fundamentals.growth.revenueGrowth)}</td></tr>
                      <tr><td>Earnings Growth</td><td>{fPct(fundamentals.growth.earningsGrowth)}</td></tr>
                      <tr><td>Quarterly Earnings Growth</td><td>{fPct(fundamentals.growth.earningsQuarterlyGrowth)}</td></tr>
                      <tr><td>Operating Cash Flow</td><td>{fMoney(fundamentals.balanceSheet.operatingCashflow)}</td></tr>
                      <tr><td>Free Cash Flow</td><td>{fMoney(fundamentals.balanceSheet.freeCashflow)}</td></tr>
                    </tbody>
                  </table>
                  <table className="data-table">
                    <thead><tr><th>Balance Sheet</th><th>Value</th></tr></thead>
                    <tbody>
                      <tr><td>Total Cash</td><td>{fMoney(fundamentals.balanceSheet.totalCash)}</td></tr>
                      <tr><td>Total Debt</td><td>{fMoney(fundamentals.balanceSheet.totalDebt)}</td></tr>
                      <tr><td>Debt / Equity</td><td>{fDebtEquity(fundamentals.balanceSheet.debtToEquity)}</td></tr>
                      <tr><td>Current Ratio</td><td>{fRatio(fundamentals.balanceSheet.currentRatio)}</td></tr>
                      <tr><td>Quick Ratio</td><td>{fRatio(fundamentals.balanceSheet.quickRatio)}</td></tr>
                    </tbody>
                  </table>
                </div>
                <div className="grid-2 gap-4" style={{ marginTop: 'var(--space-4)' }}>
                  <table className="data-table">
                    <thead><tr><th>Earnings &amp; Market</th><th>Value</th></tr></thead>
                    <tbody>
                      <tr><td>Next Earnings Date</td><td>{fundamentals.earnings.nextEarningsDate ?? '—'}{fundamentals.earnings.earningsDateEstimate ? ' (estimate)' : ''}</td></tr>
                      <tr><td>Trailing EPS</td><td>{fPrice(fundamentals.earnings.trailingEps)}</td></tr>
                      <tr><td>Forward EPS</td><td>{fPrice(fundamentals.earnings.forwardEps)}</td></tr>
                      <tr><td>Dividend Yield</td><td>{fPct(fundamentals.earnings.dividendYield)}</td></tr>
                      <tr><td>Beta</td><td>{fRatio(fundamentals.earnings.beta)}</td></tr>
                    </tbody>
                  </table>
                  <table className="data-table">
                    <thead><tr><th>Analyst Targets</th><th>Value</th></tr></thead>
                    <tbody>
                      <tr><td>Mean Target</td><td>{fPrice(fundamentals.analyst.targetMean)}</td></tr>
                      <tr><td>Median Target</td><td>{fPrice(fundamentals.analyst.targetMedian)}</td></tr>
                      <tr><td>High / Low Target</td><td>{fPrice(fundamentals.analyst.targetHigh)} / {fPrice(fundamentals.analyst.targetLow)}</td></tr>
                      <tr><td>Recommendation</td><td>{fundamentals.analyst.recommendationKey ?? '—'}{fundamentals.analyst.recommendationMean != null ? ` (${fundamentals.analyst.recommendationMean.toFixed(2)})` : ''}</td></tr>
                      <tr><td>Analyst Coverage</td><td>{fundamentals.analyst.numberOfAnalysts != null ? `${fundamentals.analyst.numberOfAnalysts} analysts` : '—'}</td></tr>
                    </tbody>
                  </table>
                </div>
                {fundamentals.missing.length > 0 && (
                  <div style={{ marginTop: 'var(--space-4)', fontSize: 'var(--text-xs)', color: 'var(--text-muted)' }}>
                    Missing from source (not estimated): {fundamentals.missing.join(', ')}
                  </div>
                )}
              </>
            ) : (
              <div className="empty-state" style={{ padding: 'var(--space-4)' }}>
                <p className="empty-state-text">
                  {fundamentals?.notes?.length
                    ? fundamentals.notes.join(' ')
                    : 'Fundamentals unavailable for this instrument. Missing fields are not estimated.'}
                </p>
                {fundamentals?.providerError && (
                  <p className="empty-state-text">Provider error: {fundamentals.providerError}</p>
                )}
              </div>
            )}
          </div>

          <div className="grid-2 gap-4">
            <div className="glass-card">
              <div className="card-header"><span className="card-title">Technical Indicators</span></div>
              <table className="data-table">
                <thead><tr><th>Indicator</th><th>Value</th></tr></thead>
                <tbody>
                  <tr><td>RSI (14)</td><td className={md?.rsi > 70 ? 'table-cell-negative' : md?.rsi < 30 ? 'table-cell-positive' : ''}>{fmt(md?.rsi, 1)}</td></tr>
                  <tr><td>MACD</td><td className={(md?.macd ?? 0) >= 0 ? 'table-cell-positive' : 'table-cell-negative'}>{fmt(md?.macd, 4)}</td></tr>
                  <tr><td>SMA 20</td><td>{unit}{px(md?.sma_20)}</td></tr>
                  <tr><td>SMA 50</td><td>{unit}{px(md?.sma_50)}</td></tr>
                  <tr><td>SMA 200</td><td>{unit}{px(md?.sma_200)}</td></tr>
                  <tr><td>ATR</td><td>{px(md?.atr, fx ? fx.precision : 4)} ({fmt(md?.atr_percent)}%)</td></tr>
                  <tr><td>BB Width</td><td>{fmt(md?.bb_width, 4)}</td></tr>
                  {fx ? (
                    <tr><td>Pip Size</td><td>{fx.pipSize}</td></tr>
                  ) : (
                    <>
                      <tr><td>Volume Ratio</td><td>{fmt(md?.volume_ratio)}x</td></tr>
                      <tr><td>OBV Trend</td><td>{md?.obv_trend ? 'Bullish' : 'Bearish'}</td></tr>
                    </>
                  )}
                </tbody>
              </table>
            </div>

            <div className="glass-card">
              <div className="card-header"><span className="card-title">Macro Context</span></div>
              <table className="data-table">
                <thead><tr><th>Metric</th><th>Value</th></tr></thead>
                <tbody>
                  <tr><td>Market Regime</td><td><span className={`badge ${macro?.market_regime?.toLowerCase().includes('bull') ? 'badge-bull' : macro?.market_regime?.toLowerCase().includes('bear') ? 'badge-bear' : 'badge-neutral'}`}>{macro?.market_regime ?? '—'}</span></td></tr>
                  <tr><td>Risk Sentiment</td><td><span className={`badge ${macro?.risk_sentiment === 'RISK_ON' ? 'badge-bull' : macro?.risk_sentiment === 'RISK_OFF' ? 'badge-bear' : 'badge-neutral'}`}>{macro?.risk_sentiment ?? '—'}</span></td></tr>
                  <tr><td>SPY Correlation</td><td>{macro?.sp500_correlation ?? '—'}</td></tr>
                  <tr><td>NASDAQ Correlation</td><td>{macro?.nasdaq_correlation ?? '—'}</td></tr>
                  <tr><td>VIX Level</td><td className={(macro?.vix_level ?? 0) > 25 ? 'table-cell-negative' : 'table-cell-positive'}>{fmt(macro?.vix_level)}</td></tr>
                  <tr><td>10Y Yield</td><td>{fmt(macro?.tnx_yield)}%</td></tr>
                </tbody>
              </table>
            </div>
          </div>

          <div className="grid-2 gap-4">
            <div className="glass-card">
              <div className="card-header"><span className="card-title">Chart Patterns</span></div>
              {cp?.patterns?.length > 0 ? (
                <div className="flex-col gap-2">
                  {cp.patterns.map((p: string, i: number) => (
                    <div key={i} className="flex-row justify-between items-center" style={{ padding: 'var(--space-2) 0', borderBottom: '1px solid var(--border-glass)' }}>
                      <span>{p}</span>
                      <span className={`badge ${cp.pattern_confidence?.[i] === 'HIGH' ? 'badge-high' : cp.pattern_confidence?.[i] === 'MEDIUM' ? 'badge-medium' : 'badge-low'}`}>{cp.pattern_confidence?.[i] ?? '—'}</span>
                    </div>
                  ))}
                  {cp.candle_patterns?.summary_text && (
                    <div style={{ padding: 'var(--space-3) 0', marginTop: 'var(--space-2)' }}>
                      <span className="card-title">Candle Signal: </span>
                      <span className={`badge ${cp.candle_patterns.overall_bias === 'BULL' ? 'badge-bull' : cp.candle_patterns.overall_bias === 'BEAR' ? 'badge-bear' : 'badge-neutral'}`}>{cp.candle_patterns.overall_bias}</span>
                    </div>
                  )}
                </div>
              ) : (
                <div className="empty-state"><p className="empty-state-text">No patterns detected</p></div>
              )}
            </div>

            <div className="glass-card">
              <div className="card-header"><span className="card-title">Sentiment</span></div>
              <table className="data-table">
                <thead><tr><th>Signal</th><th>Value</th></tr></thead>
                <tbody>
                  <tr><td>Fear &amp; Greed</td><td><span className={`badge ${(sent?.fear_greed?.value ?? 50) > 60 ? 'badge-bull' : (sent?.fear_greed?.value ?? 50) < 40 ? 'badge-bear' : 'badge-neutral'}`}>{sent?.fear_greed?.value ?? '—'} ({sent?.fear_greed?.label ?? '—'})</span></td></tr>
                  <tr><td>StockTwits</td><td>{(() => {
                    const pulse = buildStocktwitsPulse(sent?.stocktwits_data ? {
                      bullish: sent.stocktwits_data.bullish ?? null,
                      bearish: sent.stocktwits_data.bearish ?? null,
                      total_with_sentiment: sent.stocktwits_data.total_with_sentiment ?? null,
                      total_messages: sent.stocktwits_data.total_messages ?? null,
                      bull_ratio: sent.stocktwits_data.bull_ratio,
                    } : null);
                    const badge = pulse.bullRatio == null || pulse.labelled < 8
                      ? 'badge-neutral'
                      : pulse.bullRatio > 60 ? 'badge-bull' : pulse.bullRatio < 40 ? 'badge-bear' : 'badge-neutral';
                    const label = pulse.bullRatio == null || pulse.labelled <= 0
                      ? 'no audited read'
                      : `${pulse.bullRatio.toFixed(0)}% bullish of ${pulse.labelled} labelled (${pulse.confidence})`;
                    return <span className={`badge ${badge}`}>{label}</span>;
                  })()}</td></tr>
                  <tr><td>Overall</td><td>{sent?.summary?.overall_signals?.map((s: string, i: number) => (
                    <span key={i} className={`badge ${s.includes('BULL') ? 'badge-bull' : s.includes('BEAR') || s.includes('FEAR') ? 'badge-bear' : s.includes('GREED') ? 'badge-warning' : 'badge-neutral'}`} style={{ marginRight: '4px' }}>{s}</span>
                  )) ?? '—'}</td></tr>
                </tbody>
              </table>
            </div>
          </div>

          {/* AI Fundamental Reasoning & Thought Process Accordion. */}
          {(verdict?.reasoning || verdict?.thought || verdict?.thoughts || (verdict?.reasons && verdict.reasons.length > 0)) && (
            <div style={{ marginTop: 'var(--space-4)' }}>
              <ThoughtAccordion
                reasoning={verdict.reasoning}
                thoughts={verdict.thoughts || verdict.reasons || verdict.thought}
                title="Long-Term AI Fundamental Thesis & Thought Process"
                defaultOpen={false}
                accent={isBull ? 'bull' : 'bear'}
              />
            </div>
          )}
        </div>
      )}

      {!result && !loading && !error && (
        <div className="glass-card">
          <div className="empty-state">
            <div className="empty-state-icon">
              <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <line x1="18" y1="20" x2="18" y2="10" /><line x1="12" y1="20" x2="12" y2="4" /><line x1="6" y1="20" x2="6" y2="14" />
              </svg>
            </div>
            <h3 className="empty-state-title">Ready to Analyze</h3>
            <p className="empty-state-text">Enter a ticker symbol and click Analyze to run a long-term investment prediction with AI-powered technical, macro, and sentiment analysis.</p>
          </div>
        </div>
      )}
    </div>
  );
}
