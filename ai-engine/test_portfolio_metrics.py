import unittest

import numpy as np
import pandas as pd

from main import CorrelationAsset, _calculate_portfolio_metrics


class PortfolioMetricsTests(unittest.TestCase):
    def setUp(self):
        self.dates = pd.date_range("2024-01-05", periods=4, freq="W-FRI")
        self.returns_a = pd.Series([0.01, 0.02, -0.01, 0.03], index=self.dates)
        self.returns_b = pd.Series([0.02, -0.01, 0.04, 0.01], index=self.dates)
        self.benchmark = pd.Series([0.01, 0.00, -0.02, 0.03], index=self.dates)
        aligned = pd.concat(
            [self.returns_a.rename("AAA"), self.returns_b.rename("BBB")],
            axis=1,
        )
        self.pair_covariance = {
            ("AAA", "BBB"): float(aligned["AAA"].cov(aligned["BBB"]))
        }

    def test_market_weights_return_volatility_sharpe_and_beta(self):
        assets = [
            CorrelationAsset(ticker="AAA", marketValueUsd=300, side="LONG"),
            CorrelationAsset(ticker="BBB", marketValueUsd=100, side="LONG"),
        ]
        metrics = _calculate_portfolio_metrics(
            assets,
            ["AAA", "BBB"],
            {"AAA": self.returns_a, "BBB": self.returns_b},
            self.pair_covariance,
            self.benchmark,
            "^GSPC",
        )

        weights = np.array([0.75, 0.25])
        expected_annual_return = (
            weights[0] * self.returns_a.mean() + weights[1] * self.returns_b.mean()
        ) * 52
        weekly_variance = float(
            weights @ np.cov(
                np.vstack([self.returns_a.to_numpy(), self.returns_b.to_numpy()]),
                ddof=1,
            ) @ weights
        )
        annual_volatility = np.sqrt(weekly_variance) * np.sqrt(52)
        portfolio_weekly_returns = (
            self.returns_a * weights[0] + self.returns_b * weights[1]
        )
        realized_annual_return = np.expm1(
            np.log1p(portfolio_weekly_returns).sum() * 52 / len(portfolio_weekly_returns)
        )
        beta_a = self.returns_a.cov(self.benchmark) / self.benchmark.var(ddof=1)
        beta_b = self.returns_b.cov(self.benchmark) / self.benchmark.var(ddof=1)

        self.assertAlmostEqual(metrics["expectedAnnualReturn"], expected_annual_return)
        self.assertAlmostEqual(metrics["realizedAnnualReturn"], realized_annual_return)
        self.assertAlmostEqual(metrics["expectedWeeklyVolatility"], np.sqrt(weekly_variance))
        self.assertAlmostEqual(metrics["expectedAnnualVolatility"], annual_volatility)
        self.assertAlmostEqual(
            metrics["expectedSharpeRatio"],
            (expected_annual_return - 0.04) / annual_volatility,
        )
        self.assertEqual(metrics["riskFreeRate"], 0.04)
        self.assertAlmostEqual(metrics["expectedBeta"], 0.75 * beta_a + 0.25 * beta_b)
        self.assertEqual(metrics["weightingMethod"], "market_value_gross")

    def test_missing_values_use_equal_gross_signed_weights_and_missing_covariance_is_unavailable(self):
        assets = [
            CorrelationAsset(ticker="AAA", marketValueUsd=None, side="LONG"),
            CorrelationAsset(ticker="BBB", marketValueUsd=None, side="SHORT"),
        ]
        metrics = _calculate_portfolio_metrics(
            assets,
            ["AAA", "BBB"],
            {"AAA": self.returns_a, "BBB": self.returns_b},
            {("AAA", "BBB"): None},
            self.benchmark,
            "^GSPC",
        )

        self.assertEqual(metrics["weightingMethod"], "equal_gross")
        self.assertEqual([asset["weight"] for asset in metrics["assets"]], [0.5, -0.5])
        self.assertIsNone(metrics["expectedWeeklyVolatility"])
        self.assertIsNone(metrics["expectedAnnualVolatility"])
        self.assertIsNone(metrics["expectedSharpeRatio"])
        self.assertIsNotNone(metrics["realizedAnnualReturn"])


if __name__ == "__main__":
    unittest.main()
