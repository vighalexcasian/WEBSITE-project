import logging
import os
import re
from datetime import date, timedelta
from pathlib import Path
from typing import Literal, Optional

import numpy as np
import pandas as pd
import yfinance as yf
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from google import genai
from google.genai.errors import ClientError
from pydantic import BaseModel, Field

load_dotenv(Path(__file__).with_name(".env"))

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)
DEFAULT_RISK_FREE_RATE = 0.04

raw_origins = os.getenv(
    "ALLOWED_ORIGINS",
    "https://investment-tracker-iu9p.onrender.com,http://localhost:3000,http://127.0.0.1:3000",
)
allowed_origins = [
    origin.strip() for origin in raw_origins.split(",") if origin.strip()
]

app = FastAPI()
app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class Holding(BaseModel):
    ticker: str
    company: str = ""
    quantity: Optional[float] = None
    side: Literal["LONG", "SHORT"] = "LONG"
    averageCost: Optional[float] = None
    marketPrice: Optional[float] = None
    marketValue: Optional[float] = None
    unrealizedPL: Optional[float] = None
    currency: str = "USD"


class AnalysisRequest(BaseModel):
    holdings: list[Holding] = Field(default_factory=list)


class CorrelationAsset(BaseModel):
    ticker: str
    marketValueUsd: Optional[float] = None
    side: Literal["LONG", "SHORT"] = "LONG"


class CorrelationRequest(BaseModel):
    assets: list[CorrelationAsset]


def _close_prices(
    symbols: list[str],
    start: Optional[date] = None,
    end: Optional[date] = None,
) -> pd.DataFrame:
    try:
        download_options = {
            "tickers": symbols,
            "auto_adjust": True,
            "progress": False,
            "threads": True,
        }
        if start is not None and end is not None:
            download_options["start"] = start.isoformat()
            download_options["end"] = (end + timedelta(days=1)).isoformat()
        else:
            download_options["period"] = "1y"

        history = yf.download(**download_options)
    except Exception as error:
        logger.exception("Historical market data request failed.")
        raise HTTPException(
            status_code=502, detail="Unable to retrieve historical market prices."
        ) from error

    if history.empty:
        raise HTTPException(
            status_code=502, detail="No historical market prices were returned."
        )

    if isinstance(history.columns, pd.MultiIndex):
        if "Close" in history.columns.get_level_values(0):
            close = history["Close"]
        elif "Close" in history.columns.get_level_values(1):
            close = history.xs("Close", axis=1, level=1)
        else:
            raise HTTPException(
                status_code=502, detail="Market data did not include closing prices."
            )
    elif "Close" in history.columns:
        close = history["Close"]
    else:
        raise HTTPException(
            status_code=502, detail="Market data did not include closing prices."
        )

    if isinstance(close, pd.Series):
        close = close.to_frame(name=symbols[0])

    close.columns = [str(column) for column in close.columns]
    return close.apply(pd.to_numeric, errors="coerce").dropna(axis=1, how="all")


def _correlation_strength(correlation: float) -> str:
    absolute_correlation = abs(correlation)
    if absolute_correlation >= 0.7:
        return "Very Strong"
    if absolute_correlation >= 0.4:
        return "Moderate"
    if absolute_correlation >= 0.2:
        return "Weak"
    return "Very Weak"


def _weekly_returns(series: pd.Series, start: date, end: date) -> pd.Series:
    weekly_closes = series.resample("W-FRI").last()
    returns = weekly_closes.pct_change(fill_method=None)
    returns = returns.loc[
        (returns.index.date >= start) & (returns.index.date <= end)
    ].dropna()
    return returns[np.isfinite(returns)]


def _calculate_portfolio_metrics(
    assets: list[CorrelationAsset],
    tickers: list[str],
    weekly_returns: dict[str, pd.Series],
    pair_covariances: dict[tuple[str, str], Optional[float]],
    benchmark_returns: Optional[pd.Series],
    benchmark_ticker: Optional[str],
) -> dict:
    notes: list[str] = []
    usable_tickers = [
        ticker for ticker in tickers
        if ticker in weekly_returns and len(weekly_returns[ticker]) >= 2
    ]
    excluded_tickers = [ticker for ticker in tickers if ticker not in usable_tickers]
    if excluded_tickers:
        notes.append(
            f"Excluded from portfolio metrics because weekly history is insufficient: {', '.join(excluded_tickers)}."
        )

    metrics = {
        "expectedAnnualReturn": None,
        "realizedAnnualReturn": None,
        "expectedWeeklyVolatility": None,
        "expectedAnnualVolatility": None,
        "expectedSharpeRatio": None,
        "expectedBeta": None,
        "riskFreeRate": DEFAULT_RISK_FREE_RATE,
        "benchmark": benchmark_ticker,
        "sampleCount": 0,
        "weightingMethod": "unavailable",
        "assets": [],
        "notes": notes,
    }
    if not usable_tickers:
        notes.append("Portfolio metrics are unavailable without at least two weekly returns for an asset.")
        return metrics

    asset_by_ticker = {asset.ticker: asset for asset in assets}
    market_values = {
        ticker: asset_by_ticker[ticker].marketValueUsd
        for ticker in usable_tickers
    }
    has_market_values = all(
        value is not None and np.isfinite(value)
        for value in market_values.values()
    )
    gross_market_value = (
        sum(abs(value) for value in market_values.values() if value is not None)
        if has_market_values
        else 0.0
    )
    if has_market_values and gross_market_value > 0:
        weights = {
            ticker: (
                -1.0 if asset_by_ticker[ticker].side == "SHORT" else 1.0
            ) * abs(market_values[ticker]) / gross_market_value
            for ticker in usable_tickers
        }
        metrics["weightingMethod"] = "market_value_gross"
    else:
        sign = lambda ticker: -1.0 if asset_by_ticker[ticker].side == "SHORT" else 1.0
        weights = {ticker: sign(ticker) / len(usable_tickers) for ticker in usable_tickers}
        metrics["weightingMethod"] = "equal_gross"
        notes.append(
            "Market value weights were unavailable or zero; equal gross weights were used for priced assets."
        )
    notes.append(
        "Weights are normalized by gross exposure (sum of absolute weights = 1); SHORT positions use negative weights."
    )
    if any(asset_by_ticker[ticker].side == "SHORT" for ticker in usable_tickers):
        notes.append(
            "Short-position gross notional uses the app's recorded short-entry market value."
        )

    asset_results = []
    expected_annual_returns: dict[str, float] = {}
    asset_betas: dict[str, Optional[float]] = {}
    for ticker in usable_tickers:
        returns = weekly_returns[ticker]
        weekly_mean_return = float(returns.mean())
        expected_annual_return = weekly_mean_return * 52
        weekly_variance = float(returns.var(ddof=1))
        weekly_volatility = (
            float(np.sqrt(weekly_variance))
            if np.isfinite(weekly_variance) and weekly_variance >= 0
            else None
        )
        beta: Optional[float] = None
        beta_sample_count = 0
        if benchmark_returns is not None:
            aligned_to_benchmark = pd.concat(
                [
                    returns.rename(ticker),
                    benchmark_returns.rename("benchmark"),
                ],
                axis=1,
                join="inner",
            ).dropna()
            beta_sample_count = len(aligned_to_benchmark)
            if beta_sample_count >= 2:
                benchmark_variance = float(aligned_to_benchmark["benchmark"].var(ddof=1))
                if np.isfinite(benchmark_variance) and benchmark_variance > 0:
                    beta = float(
                        aligned_to_benchmark[ticker].cov(aligned_to_benchmark["benchmark"])
                        / benchmark_variance
                    )

        expected_annual_returns[ticker] = expected_annual_return
        asset_betas[ticker] = beta
        asset_results.append({
            "ticker": ticker,
            "side": asset_by_ticker[ticker].side,
            "weight": weights[ticker],
            "weeklyMeanReturn": weekly_mean_return,
            "expectedAnnualReturn": expected_annual_return,
            "weeklyVolatility": weekly_volatility,
            "beta": beta,
            "sampleCount": len(returns),
            "betaSampleCount": beta_sample_count,
        })

    expected_return = sum(
        weights[ticker] * expected_annual_returns[ticker]
        for ticker in usable_tickers
    )
    if np.isfinite(expected_return):
        metrics["expectedAnnualReturn"] = float(expected_return)

    covariance = 0.0
    covariance_available = True
    for index, ticker_a in enumerate(usable_tickers):
        weight_a = weights[ticker_a]
        if weight_a == 0:
            continue
        variance_a = float(weekly_returns[ticker_a].var(ddof=1))
        if not np.isfinite(variance_a) or variance_a < 0:
            covariance_available = False
            break
        covariance += weight_a * weight_a * variance_a
        for ticker_b in usable_tickers[index + 1:]:
            weight_b = weights[ticker_b]
            if weight_b == 0:
                continue
            key = tuple(sorted((ticker_a, ticker_b)))
            pair_covariance = pair_covariances.get(key)
            if pair_covariance is None:
                covariance_available = False
                break
            covariance += 2 * weight_a * weight_b * pair_covariance
        if not covariance_available:
            break

    if covariance_available and np.isfinite(covariance):
        if covariance < -1e-12:
            notes.append(
                "Portfolio volatility is unavailable because pairwise missing weeks produced an invalid covariance estimate."
            )
        else:
            weekly_volatility = float(np.sqrt(max(covariance, 0.0)))
            annual_volatility = weekly_volatility * float(np.sqrt(52))
            metrics["expectedWeeklyVolatility"] = weekly_volatility
            metrics["expectedAnnualVolatility"] = annual_volatility
            if annual_volatility > 0 and metrics["expectedAnnualReturn"] is not None:
                metrics["expectedSharpeRatio"] = (
                    metrics["expectedAnnualReturn"] - metrics["riskFreeRate"]
                ) / annual_volatility
            elif annual_volatility == 0:
                notes.append(
                    "Sharpe ratio is unavailable because portfolio volatility is zero."
                )
    else:
        notes.append(
            "Portfolio volatility is unavailable because one or more weighted asset pairs lack enough overlapping weekly data."
        )

    weighted_assets = [ticker for ticker in usable_tickers if weights[ticker] != 0]
    if benchmark_returns is None:
        notes.append("Portfolio beta is unavailable because neither ^GSPC nor SPY has usable benchmark history.")
    elif any(asset_betas[ticker] is None for ticker in weighted_assets):
        notes.append("Portfolio beta is unavailable because one or more weighted asset betas could not be estimated.")
    else:
        metrics["expectedBeta"] = sum(
            weights[ticker] * asset_betas[ticker]
            for ticker in weighted_assets
        )

    if weighted_assets:
        aligned_portfolio_returns = pd.concat(
            [
                weekly_returns[ticker].rename(ticker)
                for ticker in weighted_assets
            ],
            axis=1,
            join="inner",
        ).dropna()
        metrics["sampleCount"] = len(aligned_portfolio_returns)
        if len(aligned_portfolio_returns) >= 2:
            weekly_portfolio_returns = aligned_portfolio_returns.mul(
                pd.Series({ticker: weights[ticker] for ticker in weighted_assets}),
                axis="columns",
            ).sum(axis=1)
            if (weekly_portfolio_returns < -1).any():
                notes.append(
                    "Realized annualized return is unavailable because a weighted weekly loss was below -100%."
                )
            elif (weekly_portfolio_returns == -1).any():
                metrics["realizedAnnualReturn"] = -1.0
            else:
                log_growth = float(np.log1p(weekly_portfolio_returns).sum())
                realized_return = float(
                    np.expm1(log_growth * 52 / len(weekly_portfolio_returns))
                )
                if np.isfinite(realized_return):
                    metrics["realizedAnnualReturn"] = realized_return
                else:
                    notes.append("Realized annualized return is not finite for this portfolio window.")
        else:
            notes.append(
                "Realized portfolio return requires at least two overlapping weekly observations across weighted assets."
            )
    else:
        notes.append("Portfolio return metrics are unavailable because all eligible weights are zero.")

    metrics["assets"] = asset_results
    if benchmark_ticker == "SPY":
        notes.append("^GSPC history was unavailable; SPY was used as the beta benchmark.")
    return metrics


def _generate_summary(
    metrics: dict, holdings: list[Holding], analyzed_tickers: list[str]
) -> str:
    api_key = os.getenv("GEMINI_API_KEY")
    if not api_key:
        raise HTTPException(
            status_code=503,
            detail="Gemini is not configured. Set GEMINI_API_KEY in ai-engine/.env and restart the API.",
        )

    if holdings:
        position_summary = [
            {
                "ticker": holding.ticker.upper(),
                "company": holding.company,
                "side": holding.side,
                "quantity": holding.quantity,
                "market_value": holding.marketValue,
                "currency": holding.currency,
                "unrealized_pl": holding.unrealizedPL,
            }
            for holding in holdings
        ]
        context = (
            f"Current positions: {position_summary}\n"
            f"Analyzed Tickers: {analyzed_tickers}\n"
            f"Calculated daily portfolio risk metrics: {metrics}"
        )
        instructions = (
            "You are an institutional portfolio analyst. Your primary objective is to search for "
            "the most relevant news and developments over the PAST MONTH for each analyzed position (ticker/company).\n\n"
            "Generate a structured Markdown report adhering to the following structure:\n"
            "1. ## Executive Portfolio Summary\n"
            "   A quick overview synthesizing current position exposures with the quantitative risk metrics provided.\n\n"
            "2. ## Monthly Asset News & Event Overview\n"
            "   For each position (ticker/company), perform a search for news from the past month. Provide a brief overview of key catalyst events, earnings reports, corporate developments, or macro events affecting the asset, and summarize what happened over the past month.\n\n"
            "3. ## Quantitative Risk Profile & Considerations\n"
            "   Discuss Sharpe Ratio, Value at Risk, and Beta metrics in plain language, explaining their operational implications based on the recent news events."
        )
    else:
        context = "The account currently has no active positions. No market risk metrics can be calculated."
        instructions = (
            "Write a short Markdown executive summary stating that there are no active positions "
            "to analyze, so risk metrics and asset news summaries are unavailable. Explain that "
            "risk analysis and news tracking can be generated after an active holding is added."
        )

    try:
        # Initialize Gemini Client with Google Search Grounding enabled using the correct stable model
        client = genai.Client(api_key=api_key)
        response = client.models.generate_content(
            model="gemini-3.8-flash",
            contents=f"{context}\n\n{instructions}",
            config={
                "tools": [{"google_search": {}}]  # Enables live news search grounding
            },
        )
    except ClientError as e:
        logger.exception("Gemini API ClientError encountered.")
        if e.code == 429:
            raise HTTPException(
                status_code=429,
                detail="Gemini API quota exceeded (429 Resource Exhausted). Please check your plan limits or wait a minute before trying again.",
            )
        else:
            raise HTTPException(
                status_code=e.code or 502,
                detail=f"Gemini API Error: {e.message}",
            )
    except Exception as error:
        logger.exception("Gemini risk report generation failed.")
        raise HTTPException(
            status_code=502, detail="Gemini could not generate the risk report."
        ) from error

    summary = response.text
    if not isinstance(summary, str) or not summary.strip():
        raise HTTPException(
            status_code=502, detail="Gemini returned an empty risk report."
        )
    return summary.strip()


@app.get("/")
def root():
    return {"status": "ok", "service": "investment-tracker-api"}


@app.get("/health")
def health():
    return {"status": "ok"}


@app.post("/api/analyze")
def analyze_portfolio(payload: AnalysisRequest):
    if len(payload.holdings) > 100:
        raise HTTPException(
            status_code=400, detail="Analyze at most 100 holdings at a time."
        )

    for holding in payload.holdings:
        ticker = holding.ticker.strip()
        if not ticker or not re.fullmatch(r"[A-Za-z0-9.^=_-]{1,20}", ticker):
            raise HTTPException(
                status_code=400, detail="A holding contains an invalid ticker."
            )
        holding.ticker = ticker.upper()

    metrics = {
        "sharpeRatio": None,
        "valueAtRisk": None,
        "beta": None,
        "annualizedVolatility": None,
    }
    analyzed_tickers: list[str] = []

    if payload.holdings:
        tickers = list(dict.fromkeys(holding.ticker for holding in payload.holdings))
        closes = _close_prices([*tickers, "^GSPC"])
        available_tickers = [
            ticker for ticker in tickers if ticker in closes.columns
        ]
        if not available_tickers:
            raise HTTPException(
                status_code=400,
                detail="No price history was found for the portfolio tickers.",
            )
        if "^GSPC" not in closes.columns:
            raise HTTPException(
                status_code=502, detail="S&P 500 benchmark history is unavailable."
            )

        returns = closes[available_tickers].pct_change(fill_method=None)
        usable_tickers = [
            ticker
            for ticker in available_tickers
            if returns[ticker].count() >= 30
        ]
        if not usable_tickers:
            raise HTTPException(
                status_code=400,
                detail="At least 30 daily price observations are required for risk analysis.",
            )

        holdings_by_ticker = {
            holding.ticker: holding for holding in payload.holdings
        }
        notionals = {}
        for ticker in usable_tickers:
            holding = holdings_by_ticker[ticker]
            if holding.marketValue is not None and np.isfinite(
                holding.marketValue
            ):
                notional = abs(holding.marketValue)
            elif (
                holding.quantity is not None and holding.marketPrice is not None
            ):
                notional = abs(holding.quantity * holding.marketPrice)
            else:
                notional = 1.0
            notionals[ticker] = notional * (
                -1 if holding.side == "SHORT" else 1
            )

        gross_notional = sum(abs(value) for value in notionals.values())
        if gross_notional <= 0:
            raise HTTPException(
                status_code=400,
                detail="Portfolio position values must be greater than zero.",
            )
        weights = pd.Series(
            {ticker: value / gross_notional for ticker, value in notionals.items()},
            dtype=float,
        )

        aligned = (
            returns[usable_tickers]
            .join(
                closes["^GSPC"].pct_change(fill_method=None).rename("benchmark"),
                how="inner",
            )
            .dropna()
        )
        if len(aligned) < 30:
            raise HTTPException(
                status_code=400,
                detail="At least 30 aligned portfolio and S&P 500 observations are required.",
            )

        portfolio_returns = (
            aligned[usable_tickers].mul(weights, axis="columns").sum(axis=1)
        )
        annualized_return = float(portfolio_returns.mean() * 252)
        annualized_volatility = float(portfolio_returns.std(ddof=1) * np.sqrt(252))
        benchmark_returns = aligned["benchmark"]
        benchmark_variance = float(benchmark_returns.var(ddof=1))
        beta = (
            float(portfolio_returns.cov(benchmark_returns) / benchmark_variance)
            if benchmark_variance > 0
            else None
        )
        sharpe_ratio = (
            (annualized_return - 0.03) / annualized_volatility
            if annualized_volatility > 0
            else None
        )
        value_at_risk = float(np.percentile(portfolio_returns, 5) * 100)

        metrics = {
            "sharpeRatio": round(sharpe_ratio, 2) if sharpe_ratio is not None else None,
            "valueAtRisk": round(value_at_risk, 2),
            "beta": round(beta, 2) if beta is not None else None,
            "annualizedVolatility": round(annualized_volatility * 100, 2),
        }
        analyzed_tickers = usable_tickers

    summary = _generate_summary(metrics, payload.holdings, analyzed_tickers)
    return {
        "success": True,
        "model": "Gemini 3.8 Flash (with Search)",
        "metrics": metrics,
        "executive_summary": summary,
        "report": summary,
    }


@app.post("/api/correlations")
def analyze_correlations(payload: CorrelationRequest):
    if len(payload.assets) > 100:
        raise HTTPException(
            status_code=400, detail="Calculate correlations for at most 100 assets at a time."
        )
    if not payload.assets:
        raise HTTPException(
            status_code=400, detail="At least one active portfolio asset is required."
        )

    tickers = []
    seen_tickers = set()
    for asset in payload.assets:
        ticker = asset.ticker.strip().upper()
        if not re.fullmatch(r"[A-Z0-9.^=_-]{1,20}", ticker):
            raise HTTPException(
                status_code=400, detail=f"Invalid ticker for correlation analysis: {ticker!r}."
            )
        if ticker in seen_tickers:
            raise HTTPException(
                status_code=400, detail=f"Provide one consolidated active holding per ticker ({ticker})."
            )
        if asset.marketValueUsd is not None and (
            not np.isfinite(asset.marketValueUsd) or asset.marketValueUsd < 0
        ):
            raise HTTPException(
                status_code=400, detail=f"Invalid USD market value for {ticker}."
            )
        asset.ticker = ticker
        seen_tickers.add(ticker)
        tickers.append(ticker)

    today = date.today()
    try:
        start = today.replace(year=today.year - 2)
    except ValueError:
        start = today.replace(year=today.year - 2, day=28)
    symbols = list(dict.fromkeys([*tickers, "^GSPC", "SPY"]))
    closes = _close_prices(symbols, start=start - timedelta(days=7), end=today)

    weekly_returns: dict[str, pd.Series] = {}
    notes: list[str] = []
    for ticker in tickers:
        if ticker not in closes.columns:
            notes.append(f"No historical prices were returned for {ticker}.")
            continue
        returns = _weekly_returns(closes[ticker], start, today)
        if returns.empty:
            notes.append(
                f"No usable weekly returns were available for {ticker} in the selected window."
            )
        weekly_returns[ticker] = returns

    benchmark_returns: Optional[pd.Series] = None
    benchmark_ticker: Optional[str] = None
    for candidate in ("^GSPC", "SPY"):
        if candidate not in closes.columns:
            continue
        candidate_returns = _weekly_returns(closes[candidate], start, today)
        if len(candidate_returns) >= 2 and candidate_returns.nunique() >= 2:
            benchmark_returns = candidate_returns
            benchmark_ticker = candidate
            break
    if benchmark_returns is None:
        notes.append("Neither ^GSPC nor SPY returned usable weekly benchmark data.")

    pairs = []
    pair_covariances: dict[tuple[str, str], Optional[float]] = {}
    for index, ticker_a in enumerate(tickers):
        for ticker_b in tickers[index + 1:]:
            covariance_key = tuple(sorted((ticker_a, ticker_b)))
            series_a = weekly_returns.get(ticker_a)
            series_b = weekly_returns.get(ticker_b)
            if series_a is None or series_b is None:
                pair_covariances[covariance_key] = None
                pairs.append({
                    "tickerA": ticker_a,
                    "tickerB": ticker_b,
                    "correlation": None,
                    "strength": "Unavailable",
                    "direction": None,
                    "sampleCount": 0,
                    "status": "missing_data",
                    "note": "Historical weekly return data is unavailable for one or both assets.",
                })
                continue

            aligned_returns = pd.concat(
                [series_a.rename(ticker_a), series_b.rename(ticker_b)],
                axis=1,
                join="inner",
            ).dropna()
            sample_count = len(aligned_returns)
            if sample_count < 2:
                pair_covariances[covariance_key] = None
                pairs.append({
                    "tickerA": ticker_a,
                    "tickerB": ticker_b,
                    "correlation": None,
                    "strength": "Unavailable",
                    "direction": None,
                    "sampleCount": sample_count,
                    "status": "insufficient_data",
                    "note": "Fewer than two overlapping weekly returns are available.",
                })
                continue

            if (
                aligned_returns[ticker_a].nunique() < 2
                or aligned_returns[ticker_b].nunique() < 2
            ):
                pair_covariances[covariance_key] = 0.0
                pairs.append({
                    "tickerA": ticker_a,
                    "tickerB": ticker_b,
                    "correlation": None,
                    "strength": "Unavailable",
                    "direction": None,
                    "sampleCount": sample_count,
                    "status": "zero_variance",
                    "note": "Correlation is undefined because one asset's weekly returns have zero variance.",
                })
                continue

            correlation = float(aligned_returns[ticker_a].corr(aligned_returns[ticker_b]))
            if not np.isfinite(correlation):
                pair_covariances[covariance_key] = None
                pairs.append({
                    "tickerA": ticker_a,
                    "tickerB": ticker_b,
                    "correlation": None,
                    "strength": "Unavailable",
                    "direction": None,
                    "sampleCount": sample_count,
                    "status": "zero_variance",
                    "note": "Correlation could not be calculated from the aligned weekly returns.",
                })
                continue

            correlation = max(-1.0, min(1.0, correlation))
            weekly_std_a = float(aligned_returns[ticker_a].std(ddof=1))
            weekly_std_b = float(aligned_returns[ticker_b].std(ddof=1))
            pair_covariances[covariance_key] = (
                correlation * weekly_std_a * weekly_std_b
                if np.isfinite(weekly_std_a) and np.isfinite(weekly_std_b)
                else None
            )
            pairs.append({
                "tickerA": ticker_a,
                "tickerB": ticker_b,
                "correlation": round(correlation, 9),
                "strength": _correlation_strength(correlation),
                "direction": (
                    "Positive" if correlation > 0
                    else "Negative / Inverse" if correlation < 0
                    else "Neutral"
                ),
                "sampleCount": sample_count,
                "status": "available",
                "note": (
                    f"Limited history or missing weeks: {sample_count} overlapping weekly returns; a full two-year window is about 100 weekly observations."
                    if sample_count < 100
                    else None
                ),
            })

    pairs.sort(
        key=lambda pair: (
            pair["correlation"] is None,
            -abs(pair["correlation"]) if pair["correlation"] is not None else 0,
            pair["tickerA"],
            pair["tickerB"],
        )
    )
    portfolio_metrics = _calculate_portfolio_metrics(
        payload.assets,
        tickers,
        weekly_returns,
        pair_covariances,
        benchmark_returns,
        benchmark_ticker,
    )
    return {
        "windowStart": start.isoformat(),
        "windowEnd": today.isoformat(),
        "frequency": "weekly",
        "pairs": pairs,
        "notes": notes,
        "portfolioMetrics": portfolio_metrics,
    }