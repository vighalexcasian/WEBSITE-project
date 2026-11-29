import { createClient } from '@supabase/supabase-js';
import { NextResponse } from 'next/server';

const resolveBackendUrl = (configuredUrl) => {
  let url;
  try {
    url = new URL(configuredUrl.trim());
  } catch {
    throw new Error('RISK_ANALYSIS_API_URL must be an absolute HTTP(S) URL.');
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('RISK_ANALYSIS_API_URL must use HTTP or HTTPS.');
  }
  if (
    process.env.NODE_ENV === 'production' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname.toLowerCase())
  ) {
    throw new Error('RISK_ANALYSIS_API_URL cannot use a loopback address in production.');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error('RISK_ANALYSIS_API_URL must not contain credentials, a query, or a fragment.');
  }

  const pathname = url.pathname.replace(/\/+$/, '');
  if (/\/api\/(?:analyze|correlations)$/i.test(pathname)) {
    url.pathname = pathname.replace(/\/(?:analyze|correlations)$/i, '/correlations');
  } else if (/\/api$/i.test(pathname)) {
    url.pathname = `${pathname}/correlations`;
  } else {
    url.pathname = `${pathname}/api/correlations`;
  }
  return url.toString();
};

const readAssets = (value) => {
  if (!Array.isArray(value) || value.length > 100) {
    throw new Error('Provide at most 100 active portfolio assets.');
  }

  if (value.length < 1) {
    throw new Error('Provide at least one active portfolio asset.');
  }

  const seenTickers = new Set();
  return value.map((asset) => {
    if (
      typeof asset !== 'object' ||
      asset === null ||
      typeof asset.ticker !== 'string' ||
      !/^[A-Za-z0-9.^=_-]{1,20}$/.test(asset.ticker.trim()) ||
      (asset.side !== 'LONG' && asset.side !== 'SHORT') ||
      (asset.marketValueUsd !== null &&
        (typeof asset.marketValueUsd !== 'number' ||
          !Number.isFinite(asset.marketValueUsd) ||
          asset.marketValueUsd < 0))
    ) {
      throw new Error('An active asset has invalid ticker, side, or USD market-value data.');
    }
    const ticker = asset.ticker.trim().toUpperCase();
    if (seenTickers.has(ticker)) {
      throw new Error(`Provide one consolidated active holding per ticker (${ticker}).`);
    }
    seenTickers.add(ticker);
    return {
      ticker,
      side: asset.side,
      marketValueUsd: asset.marketValueUsd,
    };
  });
};

export async function POST(request) {
  try {
    const accessToken = request.headers.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
    if (!accessToken) {
      return NextResponse.json({ error: 'Sign in to calculate portfolio correlations.' }, { status: 401 });
    }

    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!supabaseUrl || !supabaseAnonKey) {
      throw new Error('Supabase authentication is not configured on the server.');
    }
    const supabase = createClient(supabaseUrl, supabaseAnonKey);
    const { data: { user }, error: authError } = await supabase.auth.getUser(accessToken);
    if (authError || !user) {
      return NextResponse.json(
        { error: 'Your session is invalid or expired. Please sign in again.' },
        { status: 401 },
      );
    }

    const body = await request.json();
    const assets = readAssets(body?.assets);
    const configuredUrl = process.env.RISK_ANALYSIS_API_URL?.trim();
    if (!configuredUrl && process.env.NODE_ENV === 'production') {
      return NextResponse.json(
        { error: 'RISK_ANALYSIS_API_URL is not set. Configure it with the deployed FastAPI service URL.' },
        { status: 500 },
      );
    }
    const backendUrl = resolveBackendUrl(configuredUrl || 'http://127.0.0.1:8000');

    let backendResponse;
    try {
      backendResponse = await fetch(backendUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ assets }),
        cache: 'no-store',
        signal: AbortSignal.timeout(90000),
      });
    } catch (error) {
      console.error('Portfolio-correlation backend request failed:', {
        url: backendUrl,
        message: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }

    const responseText = await backendResponse.text();
    let data;
    try {
      data = JSON.parse(responseText);
    } catch {
      console.error('Portfolio-correlation backend returned non-JSON:', {
        url: backendUrl,
        status: backendResponse.status,
        contentType: backendResponse.headers.get('content-type'),
      });
      return NextResponse.json(
        { error: `The correlation service returned HTTP ${backendResponse.status} with a non-JSON response.` },
        { status: 502 },
      );
    }

    if (!backendResponse.ok) {
      const detail = typeof data?.detail === 'string' ? data.detail : '';
      const pathHint = backendResponse.status === 404
        ? ' Verify the FastAPI service exposes POST /api/correlations and RISK_ANALYSIS_API_URL points to that service.'
        : '';
      return NextResponse.json(
        { error: `${detail || `The correlation service returned HTTP ${backendResponse.status}.`}${pathHint}` },
        { status: 502 },
      );
    }
    if (!data || typeof data !== 'object' || !Array.isArray(data.pairs)) {
      return NextResponse.json(
        { error: 'The correlation service returned an invalid response.' },
        { status: 502 },
      );
    }
    return NextResponse.json(data);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unable to calculate portfolio correlations.';
    const isConfigurationError = message.includes('RISK_ANALYSIS_API_URL');
    const isConnectionError = error instanceof TypeError && message.toLowerCase().includes('fetch');
    const status = isConfigurationError
      ? 500
      : isConnectionError
        ? 503
        : error instanceof SyntaxError || /ticker|asset|holdings|market value/i.test(message)
          ? 400
          : /timeout|timed out|aborted/i.test(message)
            ? 504
            : 502;
    return NextResponse.json({
      error: isConnectionError
        ? 'The FastAPI risk service is not reachable. Start it locally or check the deployed service URL.'
        : message,
    }, { status });
  }
}
