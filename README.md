# Northstar Portfolio — starter project

A Next.js + TypeScript portfolio tracker with Supabase email/password authentication and user-scoped transaction storage.

## Requirements
- Node.js 20.9+ (recommended)
- npm

## Run locally
```bash
npm install
npm run dev
```
Then open http://localhost:3000.

## Configure Supabase
1. Create a Supabase project and set `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` in `.env.local` using the project URL and public anon key. Never put a service-role key in the browser or a `NEXT_PUBLIC_` variable.
2. Apply the SQL files in `supabase/migrations/` in order in the Supabase SQL editor (or with the Supabase CLI). They create the transactions, cash settings, and deposits tables with owner-only row-level security policies.
3. Configure the Supabase Auth email-confirmation settings to match your desired sign-up flow.

The app loads and writes transactions, cash settings, and deposits using the authenticated user's ID. Row-level security is the database enforcement boundary; the client-side sign-in screen is not a substitute for these policies.

Set `FINNHUB_API_KEY` in `.env.local` for server-side quote and benchmark requests. Do not expose this key with a `NEXT_PUBLIC_` prefix. Finnhub supplies live stock quotes and benchmark candles (SPY is used as an S&P 500 proxy); Yahoo Finance supplies company sector, industry, and profile metadata.

## AI risk report
The Risk analytics page sends the signed-in user's current holdings to the Next.js `/api/risk-analysis` proxy. Start the FastAPI/Gemini service from the project root in a second terminal:

```powershell
.\.venv\Scripts\python.exe -m uvicorn main:app --app-dir ai-engine --host 127.0.0.1 --port 8000
```

Set `GEMINI_API_KEY` in `ai-engine/.env`. For a deployed Next.js service on Render, set its `RISK_ANALYSIS_API_URL` environment variable to the FastAPI **base URL**, for example `https://investment-tracker-iu9p.onrender.com` (without a trailing path), then redeploy/restart the Next.js service. This variable is required in production; loopback URLs such as `127.0.0.1` are rejected because they point back to the Next.js container, not the separate FastAPI service. The proxy also accepts a URL ending in `/api` or the full `/api/analyze` endpoint, normalizes trailing slashes, and always sends a POST to exactly one `/api/analyze` path. Locally it defaults to `http://127.0.0.1:8000`. The proxy sends a sanitized holdings array. An empty portfolio can still generate an AI account-status summary, but risk metrics are unavailable until there are active positions.

The proxy preserves FastAPI JSON error details and logs the upstream URL, HTTP status, and response content type when the backend fails. A 404 usually means the Next.js Render service has a stale or incorrect `RISK_ANALYSIS_API_URL`; confirm the FastAPI service exposes `/api/analyze` in its `/openapi.json`.

The analysis service returns JSON containing `executive_summary` (Markdown text) and a `metrics` object with Sharpe ratio, historical 95% daily Value at Risk, beta relative to the S&P 500, and annualized volatility. These metrics use approximately one year of daily Yahoo Finance prices and gross market-value weights. Keep the Gemini API key in the FastAPI service environment, never in the browser or a `NEXT_PUBLIC_` variable.

The Risk analytics page also requests pairwise correlations and portfolio metrics through the authenticated Next.js `/api/portfolio-correlations` proxy, which forwards active tickers, USD-converted market values, and position sides to FastAPI `POST /api/correlations`. That endpoint uses adjusted prices across the trailing two calendar years, takes the last available close in each Friday-ending week, and calculates Pearson correlation from weekly returns aligned on shared weeks. Each pair includes its overlapping return count; short or missing history is noted, and zero-variance pairs are returned as unavailable instead of as `NaN`.

Portfolio weights are signed market values divided by total gross exposure, so the sum of absolute weights is 1 and short positions contribute negatively; short notional uses the app's recorded short-entry value. If any eligible USD market value is unavailable (or total value is zero), equal gross weights are used and displayed as the fallback. Expected annual return defaults to the weighted mean weekly return times 52; the per-asset annual return inputs can be overridden in the UI, which updates expected return and Sharpe. Expected geometric return is estimated as `expected annual return - (expected annualized volatility^2 / 2)`. The dashboard's total portfolio return is current account P/L divided by recorded deposits (and is not annualized); its duration is counted in completed calendar months from the earliest transaction or deposit, falling back to the first active portfolio-history snapshot. Expected covariance uses pairwise-aligned weekly asset returns and `Cov(i,j) = correlation(i,j) × std(i) × std(j)`; expected annualized volatility is weekly portfolio volatility times `sqrt(52)`. Expected Sharpe uses a 4% risk-free rate: `(expected annual return - 0.04) / expected annualized volatility`. Realized weekly portfolio returns use consecutive weekly portfolio-history snapshots and changes in P/L divided by prior invested capital; weeks without snapshots are skipped. Realized weekly volatility is the sample standard deviation of that weekly return series (`sqrt(sample variance)`), and the displayed annualized realized volatility is weekly volatility times `sqrt(52)`. Realized beta is `Cov(portfolio weekly returns, S&P 500 weekly returns) / Var(S&P 500 weekly returns)` over matching weeks. Realized Sharpe uses the annualized total portfolio return since inception, less the 4% risk-free rate, divided by annualized realized volatility. Betas for expected metrics use weekly asset returns against `^GSPC`, with `SPY` as a fallback benchmark. Metrics are unavailable when there are too few observations, missing benchmark history, or zero benchmark variance. Assets without usable history are excluded from weighted expected metrics and weights are renormalized across priced assets.

### Deploy the FastAPI service on Render

Create a separate **Python** Web Service from this repository with:

- **Root Directory:** `ai-engine`
- **Build Command:** `pip install -r requirements.txt`
- **Start Command:** `uvicorn main:app --host 0.0.0.0 --port $PORT`

Set these environment variables on the Python service:

- `GEMINI_API_KEY`: your Google AI Studio API key.
- `ALLOWED_ORIGINS`: `https://investment-tracker-iu9p.onrender.com,http://localhost:3000,http://127.0.0.1:3000`

Render supplies `PORT`; do not hardcode it. The FastAPI instance is `main:app`; it exposes `POST /api/analyze` and `POST /api/correlations` (health check: `GET /health`). On the separate **Next.js** Render service, set `RISK_ANALYSIS_API_URL` to the FastAPI service's own public base URL, such as `https://<your-fastapi-service>.onrender.com`, then redeploy the frontend. Do not set it to the frontend URL. CORS is configured for browser-originated calls; the Next.js server-to-server proxy itself does not depend on browser CORS.

## What works in this starter
- Portfolio overview dashboard
- Holdings derived from a transaction ledger
- Add BUY and SELL transactions
- Average-cost basis and realized/unrealized P/L calculations
- Editable sample prices
- Allocation chart and holdings filters

## Important prototype limitations
- Transactions, cash balances, and deposits are stored in Supabase and isolated by authenticated user. Quote cache and per-user performance snapshots remain in browser local storage.
- Sample data is fictional and prices are not live.
- Different currencies are not yet converted into a base currency; totals currently sum displayed numeric values and should only be interpreted with single-currency sample data.
- Performance chart is illustrative and is not computed from transactions.
- Dividends, splits, taxes, withdrawals, and brokerage imports are not implemented.

## Recommended next steps
1. Choose a base currency (EUR is a sensible default if you report your portfolio in euros).
2. Implement currency conversion and daily portfolio valuations.
3. Add dividend/corporate-action handling and import/export (CSV).

## Calculation notes
The portfolio engine uses a moving average-cost method to calculate realized P/L. Sell orders close existing long positions first, then open or increase short positions if they exceed the remaining long quantity. Buy orders close existing shorts first, then open or increase long positions. For short exposure opened by a SELL, the entered CFD cost is used as the short cost basis; when the SELL partly closes a long position first, the CFD cost is allocated proportionally to the shares that open the short. Older SELL transactions without a CFD cost retain their proceeds-based basis. This is a portfolio-monitoring convention, not tax advice; applicable tax cost-basis rules may differ.
