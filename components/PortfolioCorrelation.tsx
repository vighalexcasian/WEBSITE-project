'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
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

type PortfolioRiskSnapshot = {
  date: string;
  marketCost: number;
  totalPL: number;
  uninvestedCash: number;
};

type PortfolioDeposit = {
  date: string;
  value: number;
};

type BenchmarkObservation = {
  date: string;
  value: number;
};

type RealizedRiskMetrics = {
  weeklyVolatility: number | null;
  beta: number | null;
  sampleCount: number;
  betaSampleCount: number;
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

const calculateExpectedAnnualReturn = (
  metrics: PortfolioMetrics,
  overrides: Record<string, number>,
) => metrics.assets.length > 0
  ? metrics.assets.reduce(
    (total, asset) => total + asset.weight * (
      overrides[asset.ticker] ?? asset.expectedAnnualReturn
    ),
    0,
  )
  : metrics.expectedAnnualReturn;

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

const INITIAL_PORTFOLIO_VALUE = 1000;
const PORTFOLIO_VALUE_SIMULATION_COUNT = 10_000;
const PORTFOLIO_VALUE_SIMULATION_BINS = 32;

type PortfolioValueRiskBin = {
  index: string;
  count: number;
  lowerValue: number;
  upperValue: number;
};

type PortfolioValueRiskSimulation = {
  percentileValue: number;
  conditionalValue: number;
  negativeReturnCount: number;
  negativeReturnProbability: number;
  averageExpectedLoss: number | null;
  conditionalEventProbability: number;
  percentileBinIndex: number;
  bins: PortfolioValueRiskBin[];
};

const formatUsd = (value: number, fractionDigits = 0) =>
  new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  }).format(value);

const formatPortfolioChangePercent = (portfolioValue: number) => {
  const change = (portfolioValue - INITIAL_PORTFOLIO_VALUE) / INITIAL_PORTFOLIO_VALUE;
  const sign = change > 0 ? '+' : change < 0 ? '−' : '';
  return `${sign}${formatPercent(Math.abs(change))}`;
};

const formatPortfolioChange = (portfolioValue: number) => {
  const change = (portfolioValue - INITIAL_PORTFOLIO_VALUE) / INITIAL_PORTFOLIO_VALUE;
  const label = change < 0 ? 'loss' : change > 0 ? 'gain' : 'change';
  return `${formatPortfolioChangePercent(portfolioValue)} ${label}`;
};

const applyLossProbability = (
  eventProbability: number,
  outcomeValue: number,
  negativeReturnProbability: number,
) => outcomeValue < INITIAL_PORTFOLIO_VALUE
  ? eventProbability * negativeReturnProbability
  : eventProbability;

function PortfolioValueRiskCursor({
  x,
  y,
  width,
  height,
  className,
}: {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  className?: string;
}) {
  if (x === undefined || y === undefined || height === undefined) return null;
  const cursorX = x + (width ?? 0) / 2;
  return (
    <line
      x1={cursorX}
      y1={y}
      x2={cursorX}
      y2={y + height}
      stroke="#f8fafc"
      strokeWidth={1.5}
      pointerEvents="none"
      className={className}
    />
  );
}

const simulatePortfolioValueRisk = (
  expectedAnnualReturn: number | null,
  expectedAnnualVolatility: number | null,
): PortfolioValueRiskSimulation | null => {
  if (
    expectedAnnualReturn === null ||
    expectedAnnualVolatility === null ||
    !Number.isFinite(expectedAnnualReturn) ||
    !Number.isFinite(expectedAnnualVolatility) ||
    expectedAnnualVolatility < 0
  ) return null;

  let randomState = (
    Math.round(Math.abs(expectedAnnualReturn) * 1_000_000) ^
    Math.round(expectedAnnualVolatility * 1_000_000) ^
    0x6d2b79f5
  ) >>> 0;
  const random = () => {
    randomState = (1664525 * randomState + 1013904223) % 4_294_967_296;
    return randomState / 4_294_967_296;
  };
  const outcomes: number[] = [];
  while (outcomes.length < PORTFOLIO_VALUE_SIMULATION_COUNT) {
    const firstUniform = Math.max(random(), Number.EPSILON);
    const secondUniform = random();
    const radius = Math.sqrt(-2 * Math.log(firstUniform));
    const firstZ = radius * Math.cos(2 * Math.PI * secondUniform);
    const secondZ = radius * Math.sin(2 * Math.PI * secondUniform);
    outcomes.push(
      INITIAL_PORTFOLIO_VALUE * (1 + expectedAnnualReturn + expectedAnnualVolatility * firstZ),
    );
    if (outcomes.length < PORTFOLIO_VALUE_SIMULATION_COUNT) {
      outcomes.push(
        INITIAL_PORTFOLIO_VALUE * (1 + expectedAnnualReturn + expectedAnnualVolatility * secondZ),
      );
    }
  }
  if (!outcomes.every(Number.isFinite)) return null;

  outcomes.sort((a, b) => a - b);
  const percentileRank = 0.05 * (outcomes.length - 1);
  const lowerIndex = Math.floor(percentileRank);
  const upperIndex = Math.ceil(percentileRank);
  const percentileValue = outcomes[lowerIndex] +
    (outcomes[upperIndex] - outcomes[lowerIndex]) * (percentileRank - lowerIndex);
  const tailCount = Math.ceil(outcomes.length * 0.05);
  const conditionalValue = outcomes.slice(0, tailCount).reduce((sum, value) => sum + value, 0) /
    tailCount;
  const negativeOutcomes = outcomes.filter(
    (outcome) => outcome < INITIAL_PORTFOLIO_VALUE,
  );
  const negativeReturnCount = negativeOutcomes.length;
  const negativeReturnProbability = negativeReturnCount / outcomes.length;
  const averageExpectedLoss = negativeReturnCount === 0
    ? null
    : negativeOutcomes.reduce(
      (sum, outcome) => sum + (outcome - INITIAL_PORTFOLIO_VALUE) / INITIAL_PORTFOLIO_VALUE,
      0,
    ) / negativeReturnCount;
  const minimum = outcomes[0];
  const maximum = outcomes[outcomes.length - 1];

  if (minimum === maximum) {
    return {
      percentileValue,
      conditionalValue,
      negativeReturnCount,
      negativeReturnProbability,
      averageExpectedLoss,
      conditionalEventProbability: applyLossProbability(
        tailCount / outcomes.length,
        conditionalValue,
        negativeReturnProbability,
      ),
      percentileBinIndex: 0,
      bins: [{
        index: '0',
        count: outcomes.length,
        lowerValue: minimum,
        upperValue: maximum,
      }],
    };
  }

  const binWidth = (maximum - minimum) / PORTFOLIO_VALUE_SIMULATION_BINS;
  const counts = Array.from({ length: PORTFOLIO_VALUE_SIMULATION_BINS }, () => 0);
  for (const outcome of outcomes) {
    const binIndex = Math.min(
      PORTFOLIO_VALUE_SIMULATION_BINS - 1,
      Math.floor((outcome - minimum) / binWidth),
    );
    counts[binIndex] += 1;
  }
  const bins = counts.map((count, index) => ({
    index: String(index),
    count,
    lowerValue: minimum + index * binWidth,
    upperValue: index === PORTFOLIO_VALUE_SIMULATION_BINS - 1
      ? maximum
      : minimum + (index + 1) * binWidth,
  }));
  const percentileBinIndex = Math.min(
    PORTFOLIO_VALUE_SIMULATION_BINS - 1,
    Math.floor((percentileValue - minimum) / binWidth),
  );

  return {
    percentileValue,
    conditionalValue,
    negativeReturnCount,
    negativeReturnProbability,
    averageExpectedLoss,
    conditionalEventProbability: applyLossProbability(
      tailCount / outcomes.length,
      conditionalValue,
      negativeReturnProbability,
    ),
    percentileBinIndex,
    bins,
  };
};

function PortfolioValueRisk({
  expectedAnnualReturn,
  expectedAnnualVolatility,
  status,
}: {
  expectedAnnualReturn: number | null;
  expectedAnnualVolatility: number | null;
  status: ComponentState['status'];
}) {
  const simulation = useMemo(
    () => simulatePortfolioValueRisk(expectedAnnualReturn, expectedAnnualVolatility),
    [expectedAnnualReturn, expectedAnnualVolatility],
  );

  if (status !== 'success') {
    const message = status === 'loading'
      ? 'Loading expected return and volatility for the simulation.'
      : status === 'error'
        ? 'Portfolio value risk is unavailable until portfolio analytics load.'
        : 'Add active holdings to calculate portfolio value risk.';
    return <p className="portfolio-value-risk-message">{message}</p>;
  }

  if (!simulation) {
    return (
      <p className="portfolio-value-risk-message">
        Expected annual return and volatility are required to simulate portfolio value risk.
      </p>
    );
  }

  return (
    <div className="portfolio-value-risk-content">
      <div className="portfolio-value-risk-summaries">
        <div className="portfolio-analytics-metric portfolio-value-risk-summary">
          <span>VaR</span>
          <strong>{formatPortfolioChange(simulation.percentileValue)}</strong>
        </div>
        <div className="portfolio-analytics-metric portfolio-value-risk-summary">
          <span title="Average ending value among the lowest 5% of simulated outcomes.">C-VaR</span>
          <strong>{formatPortfolioChange(simulation.conditionalValue)}</strong>
          <small>
            Estimated event probability: {formatPercent(simulation.conditionalEventProbability)}
          </small>
        </div>
        <div className="portfolio-analytics-metric portfolio-value-risk-summary">
          <span>Average Expected Loss</span>
          <strong>{formatPercent(simulation.averageExpectedLoss)}</strong>
        </div>
        <div className="portfolio-analytics-metric portfolio-value-risk-summary">
          <span>Probability of a Negative return</span>
          <strong>{formatPercent(simulation.negativeReturnProbability)}</strong>
          <small>
            {simulation.negativeReturnCount.toLocaleString('en-US')} of 10,000 outcomes below $1,000
          </small>
        </div>
      </div>
      <div className="portfolio-value-risk-chart">
        <div className="portfolio-value-risk-chart-heading">
          <span>10,000 simulated one-year ending portfolio values</span>
          <span>
            <i aria-hidden="true" />
            5th percentile: {formatUsd(simulation.percentileValue, 2)}
          </span>
        </div>
        <div className="portfolio-value-risk-chart-canvas" role="img" aria-label="Histogram of 10,000 simulated ending portfolio values in US dollars.">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={simulation.bins} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
              <CartesianGrid stroke="#252a35" strokeDasharray="3 5" vertical={false} />
              <XAxis
                dataKey="index"
                interval={3}
                tick={{ fill: '#788397', fontSize: 10 }}
                tickFormatter={(value: string) =>
                  formatUsd(simulation.bins[Number(value)]?.lowerValue ?? 0)
                }
                axisLine={false}
                tickLine={false}
              />
              <YAxis
                allowDecimals={false}
                tick={{ fill: '#788397', fontSize: 10 }}
                tickFormatter={(value) => Number(value).toLocaleString('en-US')}
                axisLine={false}
                tickLine={false}
                width={48}
              />
              <Tooltip
                cursor={<PortfolioValueRiskCursor />}
                contentStyle={{
                  background: '#171b25',
                  border: '1px solid #303746',
                  borderRadius: 9,
                  fontSize: 12,
                  color: '#fff',
                }}
                labelFormatter={(value) => {
                  const bin = simulation.bins[Number(value)];
                  return bin
                    ? `${formatUsd(bin.lowerValue, 2)} – ${formatUsd(bin.upperValue, 2)} · ${formatPortfolioChangePercent(bin.lowerValue)}–${formatPortfolioChangePercent(bin.upperValue)} change from $1,000`
                    : 'Portfolio value';
                }}
                formatter={(value) => [Number(value).toLocaleString('en-US'), 'Outcomes']}
              />
              <ReferenceLine
                x={String(simulation.percentileBinIndex)}
                stroke="#ff7e86"
                strokeDasharray="4 4"
              />
              <Bar dataKey="count" name="Outcomes" maxBarSize={28} radius={[3, 3, 0, 0]}>
                {simulation.bins.map((bin, index) => (
                  <Cell
                    key={bin.index}
                    fill={index <= simulation.percentileBinIndex ? '#f79678' : '#8da9ff'}
                  />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>
    </div>
  );
}

const calculateMarginalRiskContributions = (
  assets: PortfolioAssetMetric[],
  correlations: CorrelationPair[],
  expectedAnnualVolatility: number | null,
) => {
  const correlationByPair = new Map(
    correlations.map((pair) => [pairKey(pair.tickerA, pair.tickerB), pair.correlation] as const),
  );

  return new Map(assets.map((asset) => {
    if (
      expectedAnnualVolatility === null ||
      expectedAnnualVolatility <= 0 ||
      asset.weeklyVolatility === null
    ) return [asset.ticker, null] as const;

    let weightedAnnualCovariance = 0;
    for (const otherAsset of assets) {
      if (otherAsset.weeklyVolatility === null) return [asset.ticker, null] as const;
      const correlation = asset.ticker === otherAsset.ticker
        ? 1
        : correlationByPair.get(pairKey(asset.ticker, otherAsset.ticker));
      if (correlation === undefined || correlation === null) {
        return [asset.ticker, null] as const;
      }

      weightedAnnualCovariance +=
        correlation *
        asset.weeklyVolatility *
        otherAsset.weeklyVolatility *
        52 *
        otherAsset.weight;
    }

    return [asset.ticker, weightedAnnualCovariance / expectedAnnualVolatility] as const;
  }));
};

const calculateRealizedRisk = (
  history: PortfolioRiskSnapshot[],
  deposits: PortfolioDeposit[],
  benchmarkHistory: BenchmarkObservation[],
  inceptionDate: string | null,
): RealizedRiskMetrics => {
  const today = new Date().toISOString().slice(0, 10);
  const snapshots = history
    .filter((point) =>
      point.date <= today &&
      (!inceptionDate || point.date >= inceptionDate) &&
      [point.marketCost, point.totalPL, point.uninvestedCash].every(Number.isFinite)
    )
    .sort((a, b) => a.date.localeCompare(b.date));
  const weeklySnapshots = new Map<string, PortfolioRiskSnapshot>();
  for (const snapshot of snapshots) {
    const snapshotDate = new Date(`${snapshot.date}T00:00:00.000Z`);
    if (!Number.isFinite(snapshotDate.getTime())) continue;
    const mondayOffset = (snapshotDate.getUTCDay() + 6) % 7;
    snapshotDate.setUTCDate(snapshotDate.getUTCDate() - mondayOffset);
    const weekStart = snapshotDate.toISOString().slice(0, 10);
    weeklySnapshots.set(weekStart, snapshot);
  }
  const weeklyPoints = [...weeklySnapshots.entries()]
    .sort(([dateA], [dateB]) => dateA.localeCompare(dateB));
  const benchmark = benchmarkHistory
    .filter((point) => point.date <= today && Number.isFinite(point.value) && point.value > 0)
    .sort((a, b) => a.date.localeCompare(b.date));

  const closeAtOrBefore = (date: string) => {
    let low = 0;
    let high = benchmark.length - 1;
    let result: number | null = null;
    while (low <= high) {
      const middle = Math.floor((low + high) / 2);
      if (benchmark[middle].date <= date) {
        result = benchmark[middle].value;
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }
    return result;
  };
  const investedCapitalAt = (date: string, snapshot: PortfolioRiskSnapshot) => {
    const depositedCapital = deposits.reduce(
      (total, deposit) => deposit.date <= date && deposit.date <= today
        ? total + deposit.value
        : total,
      0,
    );
    return depositedCapital > 0
      ? depositedCapital
      : snapshot.marketCost + snapshot.uninvestedCash;
  };

  const portfolioReturns: number[] = [];
  const alignedPortfolioReturns: number[] = [];
  const alignedBenchmarkReturns: number[] = [];
  for (let index = 1; index < weeklyPoints.length; index += 1) {
    const [previousWeek, previous] = weeklyPoints[index - 1];
    const [currentWeek, current] = weeklyPoints[index];
    const previousWeekTime = new Date(`${previousWeek}T00:00:00.000Z`).getTime();
    const currentWeekTime = new Date(`${currentWeek}T00:00:00.000Z`).getTime();
    if (currentWeekTime - previousWeekTime !== 7 * 86_400_000) continue;
    const capital = investedCapitalAt(previous.date, previous);
    if (!Number.isFinite(capital) || capital <= 0) continue;

    const portfolioReturn = (current.totalPL - previous.totalPL) / capital;
    if (!Number.isFinite(portfolioReturn)) continue;
    portfolioReturns.push(portfolioReturn);

    const previousBenchmark = closeAtOrBefore(previous.date);
    const currentBenchmark = closeAtOrBefore(current.date);
    if (previousBenchmark === null || currentBenchmark === null) continue;
    const benchmarkReturn = currentBenchmark / previousBenchmark - 1;
    if (!Number.isFinite(benchmarkReturn)) continue;
    alignedPortfolioReturns.push(portfolioReturn);
    alignedBenchmarkReturns.push(benchmarkReturn);
  }

  const sampleVariance = (values: number[]) => {
    if (values.length < 2) return null;
    const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
    const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) /
      (values.length - 1);
    return Number.isFinite(variance) && variance >= 0 ? variance : null;
  };
  const weeklyVariance = sampleVariance(portfolioReturns);
  const weeklyVolatility = weeklyVariance === null ? null : Math.sqrt(weeklyVariance);

  let beta: number | null = null;
  if (alignedPortfolioReturns.length >= 2) {
    const portfolioMean = alignedPortfolioReturns.reduce((sum, value) => sum + value, 0) /
      alignedPortfolioReturns.length;
    const benchmarkMean = alignedBenchmarkReturns.reduce((sum, value) => sum + value, 0) /
      alignedBenchmarkReturns.length;
    const covariance = alignedPortfolioReturns.reduce(
      (sum, value, index) =>
        sum + (value - portfolioMean) * (alignedBenchmarkReturns[index] - benchmarkMean),
      0,
    );
    const benchmarkVariance = alignedBenchmarkReturns.reduce(
      (sum, value) => sum + (value - benchmarkMean) ** 2,
      0,
    );
    if (benchmarkVariance > 0) {
      const estimatedBeta = covariance / benchmarkVariance;
      if (Number.isFinite(estimatedBeta)) beta = estimatedBeta;
    }
  }

  return {
    weeklyVolatility: weeklyVolatility !== null && Number.isFinite(weeklyVolatility)
      ? weeklyVolatility
      : null,
    beta,
    sampleCount: portfolioReturns.length,
    betaSampleCount: alignedPortfolioReturns.length,
  };
};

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
  correlations,
  windowStart,
  windowEnd,
  portfolioReturnPercent = null,
  portfolioInceptionDate = null,
  realizedRisk,
  annualReturnOverrides,
  annualReturnDrafts,
  onAnnualReturnChange,
  onAnnualReturnBlur,
  onResetExpectedReturns,
}: {
  metrics: PortfolioMetrics;
  correlations: CorrelationPair[];
  windowStart: string;
  windowEnd: string;
  portfolioReturnPercent: number | null;
  portfolioInceptionDate: string | null;
  realizedRisk: RealizedRiskMetrics;
  annualReturnOverrides: Record<string, number>;
  annualReturnDrafts: Record<string, string>;
  onAnnualReturnChange: (ticker: string, value: string) => void;
  onAnnualReturnBlur: (ticker: string) => void;
  onResetExpectedReturns: () => void;
}) {
  const weightingLabel = metrics.weightingMethod === 'market_value_gross'
    ? 'USD market-value weights'
    : metrics.weightingMethod === 'equal_gross'
      ? 'Equal gross weights (market values unavailable)'
      : 'Weights unavailable';
  const expectedAnnualReturn = calculateExpectedAnnualReturn(metrics, annualReturnOverrides);
  const expectedSharpeRatio = expectedAnnualReturn !== null &&
      metrics.expectedAnnualVolatility !== null &&
      metrics.expectedAnnualVolatility > 0
    ? (expectedAnnualReturn - metrics.riskFreeRate) / metrics.expectedAnnualVolatility
    : null;
  const expectedGeometricReturn = expectedAnnualReturn !== null &&
      metrics.expectedAnnualVolatility !== null
    ? expectedAnnualReturn - (metrics.expectedAnnualVolatility ** 2) / 2
    : null;
  const marginalRiskContributions = calculateMarginalRiskContributions(
    metrics.assets,
    correlations,
    metrics.expectedAnnualVolatility,
  );
  const monthsSinceInception = completedMonthsSince(portfolioInceptionDate);
  const portfolioReturnValue = typeof portfolioReturnPercent === 'number' &&
      Number.isFinite(portfolioReturnPercent)
    ? `${portfolioReturnPercent.toFixed(2)}%`
    : '—';
  const inceptionDuration = monthsSinceInception === null
    ? 'Portfolio inception date unavailable'
    : `${monthsSinceInception} completed months since ${portfolioInceptionDate}`;
  const elapsedDays = portfolioInceptionDate
    ? Math.max(
      0,
      (Date.now() - new Date(`${portfolioInceptionDate}T00:00:00.000Z`).getTime()) /
        86_400_000,
    )
    : 0;
  const cumulativeReturn = portfolioReturnPercent === null
    ? null
    : portfolioReturnPercent / 100;
  const annualizedRealizedReturn = cumulativeReturn !== null &&
      cumulativeReturn > -1 &&
      elapsedDays > 0
    ? (1 + cumulativeReturn) ** (365.25 / elapsedDays) - 1
    : null;
  const realizedSharpe = annualizedRealizedReturn !== null &&
      realizedRisk.weeklyVolatility !== null &&
      realizedRisk.weeklyVolatility > 0
    ? (annualizedRealizedReturn - metrics.riskFreeRate) /
      (realizedRisk.weeklyVolatility * Math.sqrt(52))
    : null;
  const realizedVolatilityDetail = realizedRisk.sampleCount >= 2
    ? `${realizedRisk.sampleCount} weekly returns · ${inceptionDuration}`
    : `Insufficient saved history · ${inceptionDuration}`;
  const realizedAnnualizedVolatility = realizedRisk.weeklyVolatility === null
    ? null
    : realizedRisk.weeklyVolatility * Math.sqrt(52);
  const expectedCards = [
    {
      label: 'Expected annualized volatility',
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
  const realizedCards = [
    {
      label: 'Realized return',
      value: portfolioReturnValue,
      detail: portfolioReturnValue === '—'
        ? `${inceptionDuration} · total return unavailable from current account data`
        : inceptionDuration,
    },
    {
      label: 'Realized annualized volatility',
      value: formatPercent(realizedAnnualizedVolatility),
      detail: `${realizedVolatilityDetail} · weekly volatility × √52`,
    },
    {
      label: 'Realized Sharpe',
      value: formatRatio(realizedSharpe),
      detail: `Annualized inception return less ${(metrics.riskFreeRate * 100).toFixed(2)}% risk-free rate`,
    },
    {
      label: 'Realized Beta',
      value: formatRatio(realizedRisk.beta),
      detail: `${realizedRisk.betaSampleCount} aligned intervals vs S&P 500`,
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
        {[
          { title: 'Expected', cards: expectedCards },
          { title: 'Realized', cards: realizedCards },
        ].map((column) => (
          <div className="portfolio-analytics-column" key={column.title}>
            <h4>{column.title}</h4>
            <div className="portfolio-analytics-column-cards">
              {column.title === 'Expected' && (
                <div className="portfolio-analytics-metric portfolio-analytics-return-pair">
                  <div className="portfolio-analytics-return-item">
                    <span>Expected annual return</span>
                    <strong>{formatPercent(expectedAnnualReturn)}</strong>
                    <small>Weighted asset returns; editable below</small>
                  </div>
                  <div className="portfolio-analytics-return-item">
                    <span>Expected geometric return</span>
                    <strong>{formatPercent(expectedGeometricReturn)}</strong>
                    <small>Expected return − (annualized volatility² ÷ 2)</small>
                  </div>
                </div>
              )}
              {column.cards.map((card) => (
                <div className="portfolio-analytics-metric" key={card.label}>
                  <span>{card.label}</span>
                  <strong>{card.value}</strong>
                  <small>{card.detail}</small>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>

      {metrics.assets.length > 0 && (
        <div className="portfolio-analytics-assets">
          <div className="portfolio-analytics-assets-heading">
            <h4>Asset weights and inputs</h4>
            <button
              className="button-secondary portfolio-analytics-reset-button"
              type="button"
              onClick={onResetExpectedReturns}
            >
              Reset expected return
            </button>
          </div>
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
                  <th
                    scope="col"
                    title="Annualized sum of each asset's covariance with this asset, weighted by portfolio weights, divided by annualized expected portfolio volatility."
                  >
                    Marginal Risk Contribution
                  </th>
                  <th
                    scope="col"
                    title="Marginal risk contribution multiplied by the asset's signed portfolio weight."
                  >
                    Component Risk Contribution
                  </th>
                </tr>
              </thead>
              <tbody>
                {metrics.assets.map((asset) => {
                  const marginalRiskContribution =
                    marginalRiskContributions.get(asset.ticker) ?? null;
                  return (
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
                      <td
                        title="Σ annualized Cov(asset, j) × weight_j ÷ annualized expected portfolio volatility"
                      >
                        {formatPercent(marginalRiskContribution)}
                      </td>
                      <td title="Marginal risk contribution × signed asset weight">
                        {formatPercent(
                          marginalRiskContribution === null
                            ? null
                            : marginalRiskContribution * asset.weight,
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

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
  portfolioHistory,
  deposits,
  benchmarkHistory,
}: {
  holdings: CorrelationHolding[];
  portfolioReturnPercent: number | null;
  portfolioInceptionDate: string | null;
  portfolioHistory: PortfolioRiskSnapshot[];
  deposits: PortfolioDeposit[];
  benchmarkHistory: BenchmarkObservation[];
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
  const realizedRisk = useMemo(
    () => calculateRealizedRisk(portfolioHistory, deposits, benchmarkHistory, portfolioInceptionDate),
    [benchmarkHistory, deposits, portfolioHistory, portfolioInceptionDate],
  );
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
  const handleResetExpectedReturns = () => {
    setAnnualReturnOverrides({});
    setAnnualReturnDrafts({});
  };
  const pairByTickers = new Map(
    (state.status === 'success' ? state.data.pairs : [])
      .map((pair) => [pairKey(pair.tickerA, pair.tickerB), pair] as const),
  );
  const valueRiskMetrics = state.status === 'success' ? state.data.portfolioMetrics : null;
  const valueRiskExpectedReturn = valueRiskMetrics
    ? calculateExpectedAnnualReturn(valueRiskMetrics, annualReturnOverrides)
    : null;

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
            correlations={state.data.pairs}
            windowStart={state.data.windowStart}
            windowEnd={state.data.windowEnd}
            portfolioReturnPercent={portfolioReturnPercent}
            portfolioInceptionDate={portfolioInceptionDate}
            realizedRisk={realizedRisk}
            annualReturnOverrides={annualReturnOverrides}
            annualReturnDrafts={annualReturnDrafts}
            onAnnualReturnChange={handleAnnualReturnChange}
            onAnnualReturnBlur={handleAnnualReturnBlur}
            onResetExpectedReturns={handleResetExpectedReturns}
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
      <div className="portfolio-value-risk">
        <h3>Portfolio Value Risk</h3>
        <PortfolioValueRisk
          expectedAnnualReturn={valueRiskExpectedReturn}
          expectedAnnualVolatility={valueRiskMetrics?.expectedAnnualVolatility ?? null}
          status={state.status}
        />
      </div>
    </section>
  );
}
