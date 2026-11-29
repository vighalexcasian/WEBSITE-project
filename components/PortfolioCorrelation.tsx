'use client';

import { useEffect, useMemo, useState } from 'react';
import { getSupabaseClient } from '@/lib/supabase';

type CorrelationPair = {
  tickerA: string;
  tickerB: string;
  correlation: number | null;
  strength: string;
  direction: string | null;
  sampleCount: number;
  status: string;
  note: string | null;
};

type CorrelationData = {
  windowStart: string;
  windowEnd: string;
  frequency: string;
  pairs: CorrelationPair[];
  notes: string[];
  portfolioMetrics: PortfolioMetrics;
};

type PortfolioAssetMetric = {
  ticker: string;
  side: 'LONG' | 'SHORT';
  weight: number;
  weeklyMeanReturn: number;
  expectedAnnualReturn: number;
  weeklyVolatility: number | null;
  beta: number | null;
};

type PortfolioMetrics = {
  expectedAnnualReturn: number | null;
  expectedWeeklyVolatility: number | null;
  expectedAnnualVolatility: number | null;
  expectedSharpeRatio: number | null;
  expectedBeta: number | null;
  riskFreeRate: number;
  benchmark: string | null;
  weightingMethod: 'market_value_gross' | 'equal_gross' | 'unavailable';
  assets: PortfolioAssetMetric[];
  notes: string[];
};

export type CorrelationHolding = {
  ticker: string;
  marketValueUsd: number | null;
  side: 'LONG' | 'SHORT';
};

type ComponentState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'success'; data: CorrelationData }
  | { status: 'idle' };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isFiniteNumberOrNull = (value: unknown): value is number | null =>
  value === null || (typeof value === 'number' && Number.isFinite(value));

const parseCorrelationData = (value: unknown): CorrelationData | null => {
  if (
    !isRecord(value) ||
    typeof value.windowStart !== 'string' ||
    typeof value.windowEnd !== 'string' ||
    value.frequency !== 'weekly' ||
    !Array.isArray(value.pairs) ||
    !Array.isArray(value.notes) ||
    !value.notes.every((note) => typeof note === 'string')
  ) return null;

  const pairs: CorrelationPair[] = [];
  for (const pair of value.pairs) {
    if (
      !isRecord(pair) ||
      typeof pair.tickerA !== 'string' ||
      typeof pair.tickerB !== 'string' ||
      (pair.correlation !== null &&
        (typeof pair.correlation !== 'number' || !Number.isFinite(pair.correlation))) ||
      typeof pair.strength !== 'string' ||
      (pair.direction !== null && typeof pair.direction !== 'string') ||
      typeof pair.sampleCount !== 'number' ||
      !Number.isInteger(pair.sampleCount) ||
      typeof pair.status !== 'string' ||
      (pair.note !== null && typeof pair.note !== 'string')
    ) return null;

    pairs.push({
      tickerA: pair.tickerA,
      tickerB: pair.tickerB,
      correlation: pair.correlation,
      strength: pair.strength,
      direction: pair.direction,
      sampleCount: pair.sampleCount,
      status: pair.status,
      note: pair.note,
    });
  }

  if (!isRecord(value.portfolioMetrics)) return null;
  const rawMetrics = value.portfolioMetrics;
  const expectedAnnualReturn = rawMetrics.expectedAnnualReturn;
  const expectedWeeklyVolatility = rawMetrics.expectedWeeklyVolatility;
  const expectedAnnualVolatility = rawMetrics.expectedAnnualVolatility;
  const expectedSharpeRatio = rawMetrics.expectedSharpeRatio;
  const expectedBeta = rawMetrics.expectedBeta;
  if (
    !isFiniteNumberOrNull(expectedAnnualReturn) ||
    !isFiniteNumberOrNull(expectedWeeklyVolatility) ||
    !isFiniteNumberOrNull(expectedAnnualVolatility) ||
    !isFiniteNumberOrNull(expectedSharpeRatio) ||
    !isFiniteNumberOrNull(expectedBeta) ||
    typeof rawMetrics.riskFreeRate !== 'number' ||
    !Number.isFinite(rawMetrics.riskFreeRate) ||
    (rawMetrics.benchmark !== null && typeof rawMetrics.benchmark !== 'string') ||
    (rawMetrics.weightingMethod !== 'market_value_gross' &&
      rawMetrics.weightingMethod !== 'equal_gross' &&
      rawMetrics.weightingMethod !== 'unavailable') ||
    !Array.isArray(rawMetrics.assets) ||
    !Array.isArray(rawMetrics.notes) ||
    !rawMetrics.notes.every((note) => typeof note === 'string')
  ) return null;

  const assetMetrics: PortfolioAssetMetric[] = [];
  for (const asset of rawMetrics.assets) {
    if (
      !isRecord(asset) ||
      typeof asset.ticker !== 'string' ||
      (asset.side !== 'LONG' && asset.side !== 'SHORT') ||
      typeof asset.weight !== 'number' ||
      !Number.isFinite(asset.weight) ||
      typeof asset.weeklyMeanReturn !== 'number' ||
      !Number.isFinite(asset.weeklyMeanReturn) ||
      typeof asset.expectedAnnualReturn !== 'number' ||
      !Number.isFinite(asset.expectedAnnualReturn) ||
      !isFiniteNumberOrNull(asset.weeklyVolatility) ||
      !isFiniteNumberOrNull(asset.beta)
    ) return null;

    assetMetrics.push({
      ticker: asset.ticker,
      side: asset.side,
      weight: asset.weight,
      weeklyMeanReturn: asset.weeklyMeanReturn,
      expectedAnnualReturn: asset.expectedAnnualReturn,
      weeklyVolatility: asset.weeklyVolatility,
      beta: asset.beta,
    });
  }

  const portfolioMetrics: PortfolioMetrics = {
    expectedAnnualReturn,
    expectedWeeklyVolatility,
    expectedAnnualVolatility,
    expectedSharpeRatio,
    expectedBeta,
    riskFreeRate: rawMetrics.riskFreeRate,
    benchmark: rawMetrics.benchmark,
    weightingMethod: rawMetrics.weightingMethod,
    assets: assetMetrics,
    notes: rawMetrics.notes,
  };

  return {
    windowStart: value.windowStart,
    windowEnd: value.windowEnd,
    frequency: value.frequency,
    pairs,
    notes: value.notes,
    portfolioMetrics,
  };
};

const pairKey = (tickerA: string, tickerB: string) =>
  [tickerA, tickerB].sort().join('\u0000');

const correlationColor = (value: number | null) => {
  if (value === null) return 'unavailable';
  if (value < 0) return 'negative';
  if (value >= 0 && value < 0.2) return 'low';
  if (value >= 0.2 && value < 0.5) return 'moderate';
  if (value >= 0.5 && value < 0.7) return 'elevated';
  if (value >= 0.7 && value <= 1) return 'high';
  return 'above-range';
};

const formatPercent = (value: number | null, digits = 2) =>
  value === null ? '—' : `${(value * 100).toFixed(digits)}%`;

const formatRatio = (value: number | null) =>
  value === null ? '—' : value.toFixed(2);

const completedMonthsSince = (date: string | null) => {
  if (!date) return null;
  const [year, month, day] = date.split('-').map(Number);
  const start = new Date(Date.UTC(year, month - 1, day));
  if (
    !Number.isFinite(start.getTime()) ||
    start.getUTCFullYear() !== year ||
    start.getUTCMonth() !== month - 1 ||
    start.getUTCDate() !== day
  ) return null;

  const now = new Date();
  let months = (now.getUTCFullYear() - year) * 12 + now.getUTCMonth() - (month - 1);
  if (now.getUTCDate() < day) months -= 1;
  return Math.max(months, 0);
};

function PortfolioAnalytics({
  metrics,
  windowStart,
  windowEnd,
  portfolioReturnPercent = null,
  portfolioInceptionDate = null,
  annualReturnOverrides,
  annualReturnDrafts,
  onAnnualReturnChange,
  onAnnualReturnBlur,
}: {
  metrics: PortfolioMetrics;
  windowStart: string;
  windowEnd: string;
  portfolioReturnPercent: number | null;
  portfolioInceptionDate: string | null;
  annualReturnOverrides: Record<string, number>;
  annualReturnDrafts: Record<string, string>;
  onAnnualReturnChange: (ticker: string, value: string) => void;
  onAnnualReturnBlur: (ticker: string) => void;
}) {
  const weightingLabel = metrics.weightingMethod === 'market_value_gross'
    ? 'USD market-value weights'
    : metrics.weightingMethod === 'equal_gross'
      ? 'Equal gross weights (market values unavailable)'
      : 'Weights unavailable';
  const expectedAnnualReturn = metrics.assets.length > 0
    ? metrics.assets.reduce(
      (total, asset) => total + asset.weight * (
        annualReturnOverrides[asset.ticker] ?? asset.expectedAnnualReturn
      ),
      0,
    )
    : metrics.expectedAnnualReturn;
  const expectedSharpeRatio = expectedAnnualReturn !== null &&
      metrics.expectedAnnualVolatility !== null &&
      metrics.expectedAnnualVolatility > 0
    ? (expectedAnnualReturn - metrics.riskFreeRate) / metrics.expectedAnnualVolatility
    : null;
  const monthsSinceInception = completedMonthsSince(portfolioInceptionDate);
  const portfolioReturnValue = typeof portfolioReturnPercent === 'number' &&
      Number.isFinite(portfolioReturnPercent)
    ? `${portfolioReturnPercent.toFixed(2)}%`
    : '—';
  const inceptionDuration = monthsSinceInception === null
    ? 'Portfolio inception date unavailable'
    : `${monthsSinceInception} completed months since ${portfolioInceptionDate}`;
  const cards = [
    {
      label: 'Expected annual return',
      value: formatPercent(expectedAnnualReturn),
      detail: 'Weighted asset returns; editable below',
    },
    {
      label: 'Total portfolio return',
      value: portfolioReturnValue,
      detail: portfolioReturnValue === '—'
        ? `${inceptionDuration} · total return unavailable from current account data`
        : inceptionDuration,
    },
    {
      label: 'Expected weekly volatility',
      value: formatPercent(metrics.expectedWeeklyVolatility),
      detail: '√(wᵀΣweeklyw)',
    },
    {
      label: 'Annualized volatility',
      value: formatPercent(metrics.expectedAnnualVolatility),
      detail: 'Weekly volatility × √52',
    },
    {
      label: 'Expected Sharpe ratio',
      value: formatRatio(expectedSharpeRatio),
      detail: `Risk-free rate ${(metrics.riskFreeRate * 100).toFixed(2)}%`,
    },
    {
      label: 'Expected portfolio beta',
      value: formatRatio(metrics.expectedBeta),
      detail: `Weighted to ${metrics.benchmark ?? 'unavailable benchmark'}`,
    },
  ];

  return (
    <div className="portfolio-analytics">
      <div className="portfolio-analytics-heading">
        <div>
          <span className="risk-kicker">PORTFOLIO SUMMARY · {windowStart} TO {windowEnd}</span>
          <h3>Two-year portfolio analytics</h3>
          <p>
            {weightingLabel}; absolute weights sum to 100%. Short positions contribute with negative weights.
            {` Benchmark: ${metrics.benchmark ?? 'unavailable'} · Risk-free rate: ${(metrics.riskFreeRate * 100).toFixed(2)}%.`}
          </p>
        </div>
      </div>

      <div className="portfolio-analytics-grid">
        {cards.map((card) => (
          <div className="portfolio-analytics-metric" key={card.label}>
            <span>{card.label}</span>
            <strong>{card.value}</strong>
            <small>{card.detail}</small>
          </div>
        ))}
      </div>

      {metrics.assets.length > 0 && (
        <div className="portfolio-analytics-assets">
          <h4>Asset weights and inputs</h4>
          <p className="portfolio-analytics-edit-hint">
            Annual returns are calculated by default. Edit a percentage to update expected portfolio return and Sharpe.
          </p>
          <div className="portfolio-analytics-assets-scroll">
            <table>
              <thead>
                <tr>
                  <th scope="col">Asset</th>
                  <th scope="col">Side</th>
                  <th scope="col">Signed weight</th>
                  <th scope="col">Expected annual return (%)</th>
                  <th scope="col">Asset beta</th>
                </tr>
              </thead>
              <tbody>
                {metrics.assets.map((asset) => (
                  <tr key={asset.ticker}>
                    <th scope="row">{asset.ticker}</th>
                    <td>{asset.side}</td>
                    <td className={asset.weight < 0 ? 'negative-weight' : ''}>
                      {formatPercent(asset.weight, 1)}
                    </td>
                    <td className="editable-annual-return">
                      <input
                        aria-label={`Expected annual return for ${asset.ticker} (%)`}
                        title="Calculated by default; edit to override this asset's annual return."
                        type="number"
                        step="0.01"
                        value={annualReturnDrafts[asset.ticker] ?? (
                          (annualReturnOverrides[asset.ticker] ?? asset.expectedAnnualReturn) * 100
                        ).toFixed(2)}
                        onChange={(event) => onAnnualReturnChange(asset.ticker, event.target.value)}
                        onBlur={() => onAnnualReturnBlur(asset.ticker)}
                      />
                    </td>
                    <td>{formatRatio(asset.beta)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <p className="portfolio-analytics-formulas">
        Expected return: E(Rp) = Σ wi × Ri (Ri defaults to mean weekly return × 52 and is editable above).
        Total portfolio return uses current total P/L divided by recorded deposits; duration starts at the earliest transaction or deposit (or the first active snapshot if neither exists).
        Covij = ρijσiσj; annual volatility = √(wᵀΣw) × √52. Sharpe = (E(Rp) − risk-free rate) / annual volatility.
        Portfolio beta = Σ wiβi.
      </p>
      {metrics.notes.map((note) => (
        <p className="portfolio-correlation-note" key={note}>{note}</p>
      ))}
    </div>
  );
}

export function PortfolioCorrelation({
  holdings,
  portfolioReturnPercent,
  portfolioInceptionDate,
}: {
  holdings: CorrelationHolding[];
  portfolioReturnPercent: number | null;
  portfolioInceptionDate: string | null;
}) {
  const [retryCount, setRetryCount] = useState(0);
  const [state, setState] = useState<ComponentState>({ status: 'idle' });
  const [annualReturnOverrides, setAnnualReturnOverrides] = useState<Record<string, number>>({});
  const [annualReturnDrafts, setAnnualReturnDrafts] = useState<Record<string, string>>({});
  const activeAssets = useMemo(
    () => {
      const byTicker = new Map<string, CorrelationHolding>();
      for (const holding of holdings) {
        const ticker = holding.ticker.trim().toUpperCase();
        if (ticker && !byTicker.has(ticker)) byTicker.set(ticker, { ...holding, ticker });
      }
      return [...byTicker.values()];
    },
    [holdings],
  );
  const tickers = activeAssets.map((holding) => holding.ticker);
  const tickerCount = tickers.length;
  const tickersKey = tickers.join('\n');
  const handleAnnualReturnChange = (ticker: string, value: string) => {
    setAnnualReturnDrafts((drafts) => ({ ...drafts, [ticker]: value }));
    if (value.trim() === '') return;
    const annualReturnPercent = Number(value);
    if (Number.isFinite(annualReturnPercent)) {
      setAnnualReturnOverrides((overrides) => ({
        ...overrides,
        [ticker]: annualReturnPercent / 100,
      }));
    }
  };
  const handleAnnualReturnBlur = (ticker: string) => {
    setAnnualReturnDrafts((drafts) => {
      const nextDrafts = { ...drafts };
      delete nextDrafts[ticker];
      return nextDrafts;
    });
  };
  const pairByTickers = new Map(
    (state.status === 'success' ? state.data.pairs : [])
      .map((pair) => [pairKey(pair.tickerA, pair.tickerB), pair] as const),
  );

  useEffect(() => {
    if (tickerCount < 1) {
      setState({ status: 'idle' });
      return;
    }

    const controller = new AbortController();
    let active = true;
    setState({ status: 'loading' });

    const calculate = async () => {
      try {
        const { data: { session }, error: sessionError } =
          await getSupabaseClient().auth.getSession();
        if (sessionError) throw new Error(`Could not verify your session: ${sessionError.message}`);
        if (!session?.access_token) throw new Error('Your session has expired. Please sign in again.');

        const response = await fetch('/api/portfolio-correlations', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${session.access_token}`,
          },
          body: JSON.stringify({ assets: activeAssets }),
          cache: 'no-store',
          signal: controller.signal,
        });
        const responseText = await response.text();
        let payload: unknown;
        try {
          payload = JSON.parse(responseText);
        } catch {
          throw new Error(
            `Correlation request returned HTTP ${response.status} with a non-JSON response.`,
          );
        }

        if (!response.ok) {
          const message = isRecord(payload) && typeof payload.error === 'string'
            ? payload.error
            : `Correlation request failed (${response.status}).`;
          throw new Error(message);
        }
        const data = parseCorrelationData(payload);
        if (!data) throw new Error('The correlation service returned an unsupported response format.');
        if (active) setState({ status: 'success', data });
      } catch (error) {
        if (active) {
          setState({
            status: 'error',
            message: error instanceof Error ? error.message : 'Unable to calculate correlations.',
          });
        }
      }
    };

    void calculate();
    return () => {
      active = false;
      controller.abort();
    };
  }, [activeAssets, retryCount, tickerCount, tickersKey]);

  return (
    <section className="panel portfolio-correlation" aria-labelledby="portfolio-correlation-title">
      <div className="portfolio-correlation-heading">
        <div>
          <span className="risk-kicker">MARKET RELATIONSHIPS</span>
          <h2 className="panel-title" id="portfolio-correlation-title">Portfolio Correlation Strength</h2>
          <p className="panel-subtitle">
            Pairwise Pearson correlation of weekly returns over the trailing two years.
          </p>
        </div>
        {state.status === 'success' && (
          <span className="portfolio-correlation-window">
            {state.data.windowStart} – {state.data.windowEnd}
          </span>
        )}
      </div>

      {tickerCount === 0 ? (
        <p className="portfolio-correlation-message">
          Add an active holding to calculate portfolio analytics.
        </p>
      ) : state.status === 'loading' ? (
        <div className="portfolio-correlation-loading" role="status">
          <span className="portfolio-correlation-spinner" />
          <span>Fetching and aligning weekly price history for {tickerCount} assets…</span>
        </div>
      ) : state.status === 'error' ? (
        <div className="portfolio-correlation-error" role="alert">
          <p>{state.message}</p>
          <button className="button-secondary" type="button" onClick={() => setRetryCount((count) => count + 1)}>
            Try again
          </button>
        </div>
      ) : state.status === 'success' ? (
        <>
          <PortfolioAnalytics
            metrics={state.data.portfolioMetrics}
            windowStart={state.data.windowStart}
            windowEnd={state.data.windowEnd}
            portfolioReturnPercent={portfolioReturnPercent}
            portfolioInceptionDate={portfolioInceptionDate}
            annualReturnOverrides={annualReturnOverrides}
            annualReturnDrafts={annualReturnDrafts}
            onAnnualReturnChange={handleAnnualReturnChange}
            onAnnualReturnBlur={handleAnnualReturnBlur}
          />
          {tickerCount < 2 ? (
            <p className="portfolio-correlation-message">
              At least two active holdings are required for the Strength correlation matrix.
            </p>
          ) : (
            <>
              <div className="portfolio-correlation-matrix-heading">
                <h3>Strength correlation</h3>
                <p>
                  Weekly returns from {state.data.windowStart} through {state.data.windowEnd}.
                  Values use only overlapping weeks.
                </p>
              </div>
              <div className="portfolio-correlation-matrix-scroll">
                <table className="portfolio-correlation-matrix">
                  <thead>
                    <tr>
                      <th className="portfolio-correlation-corner" scope="col" aria-label="Asset" />
                      {tickers.map((ticker) => (
                        <th scope="col" key={ticker}>{ticker}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {tickers.map((rowTicker, rowIndex) => (
                      <tr key={rowTicker}>
                        <th className="portfolio-correlation-row-heading" scope="row">{rowTicker}</th>
                        {tickers.map((columnTicker, columnIndex) => {
                          if (rowIndex <= columnIndex) {
                            return (
                              <td
                                aria-hidden="true"
                                className={`portfolio-correlation-empty ${rowIndex === columnIndex ? 'diagonal' : 'upper'}`}
                                key={columnTicker}
                              />
                            );
                          }

                          const pair = pairByTickers.get(pairKey(rowTicker, columnTicker));
                          const correlation = pair?.correlation ?? null;
                          const title = pair
                            ? `${pair.sampleCount} overlapping weekly returns${pair.note ? ` · ${pair.note}` : ''}`
                            : 'No overlapping weekly return data available.';
                          return (
                            <td
                              className={`portfolio-correlation-value ${correlationColor(correlation)}`}
                              key={columnTicker}
                              title={title}
                              aria-label={`${rowTicker} and ${columnTicker}: ${correlation === null ? 'not available' : correlation.toFixed(9)}; ${title}`}
                            >
                              {correlation === null ? '—' : correlation.toFixed(9)}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <ul className="portfolio-correlation-legend" aria-label="Correlation color legend">
                <li><i className="negative" />r &lt; 0</li>
                <li><i className="low" />0 ≤ r &lt; 0.2</li>
                <li><i className="moderate" />0.2 ≤ r &lt; 0.5</li>
                <li><i className="elevated" />0.5 ≤ r &lt; 0.7</li>
                <li><i className="high" />0.7 ≤ r ≤ 1</li>
                <li><i className="above-range" />r &gt; 1</li>
                <li><i className="unavailable" />Unavailable</li>
              </ul>
              <p className="portfolio-correlation-footnote">
                Correlation uses the trailing two-year weekly return window. Blank cells are the diagonal and upper triangle;
                — means there is not enough overlapping history or a return series has zero variance.
              </p>
            </>
          )}
          {state.data.notes.map((note) => (
            <p className="portfolio-correlation-note" key={note}>{note}</p>
          ))}
        </>
      ) : null}
    </section>
  );
}
