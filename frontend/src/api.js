import { useRef, useEffect, useCallback } from 'react';

const BASE = '/api';
export const API_BASE = BASE;   // for downloads that bypass the JSON helper

function getAuthHeaders() {
  const token = localStorage.getItem('app_token');
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function request(path, options = {}) {
  const res = await fetch(`${BASE}${path}`, {
    headers: { 'Content-Type': 'application/json', ...getAuthHeaders(), ...options.headers },
    ...options,
  });
  if (res.status === 401) {
    // token expired or invalid — clear and reload to login
    localStorage.removeItem('app_token');
    localStorage.removeItem('app_user');
    window.location.reload();
    throw new Error('Session expired');
  }
  if (!res.ok) {
    // Try JSON first; if that fails, fall back to plain text (Railway proxy
    // sometimes returns an HTML/text 500 page that res.json() can't parse).
    let err = null;
    try {
      err = await res.json();
    } catch {
      try {
        const txt = await res.text();
        err = { error: txt && txt.length < 500 ? txt : null };
      } catch {
        err = {};
      }
    }
    // FastAPI/Pydantic returns `detail` as a list of {loc, msg, type}.
    // Flatten it to a readable string instead of "[object Object]".
    let msg = err?.error || err?.message;
    if (!msg && err?.detail) {
      if (Array.isArray(err.detail)) {
        msg = err.detail
          .map((d) => `${(d.loc || []).slice(-1)[0] || 'field'}: ${d.msg || d.type || 'invalid'}`)
          .join('; ');
      } else if (typeof err.detail === 'string') {
        msg = err.detail;
      } else {
        msg = JSON.stringify(err.detail);
      }
    }
    // Never throw a bare "Error" — always include the status code so the
    // user (and us) can tell HTTP 500 from HTTP 404 from a CORS reject.
    const finalMsg = msg || res.statusText || `HTTP ${res.status}`;
    throw new Error(finalMsg);
  }
  return res.json();
}

async function requestBlob(path) {
  const res = await fetch(`${BASE}${path}`, { headers: { ...getAuthHeaders() } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const type = res.headers.get('content-type') || '';
  if (type.includes('application/json')) {
    const j = await res.json();
    throw new Error(j?.message || 'Download failed');
  }
  return res.blob();
}

async function requestUpload(path, formData) {
  // Multipart upload — do NOT set Content-Type; the browser adds the
  // multipart boundary automatically.
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { ...getAuthHeaders() },
    body: formData,
  });
  if (res.status === 401) {
    localStorage.removeItem('app_token');
    localStorage.removeItem('app_user');
    window.location.reload();
    throw new Error('Session expired');
  }
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const err = await res.json();
      msg = err?.error || err?.message || err?.detail || msg;
    } catch {}
    throw new Error(msg);
  }
  return res.json();
}

export const api = {
  // App Auth
  appLogin: (username, password) =>
    request('/auth/app-login', { method: 'POST', body: JSON.stringify({ username, password }) }),
  register: (username, email, password, full_name) =>
    request('/auth/register', { method: 'POST', body: JSON.stringify({ username, email, password, full_name }) }),
  forgotPassword: (username, email) =>
    request('/auth/forgot-password', { method: 'POST', body: JSON.stringify({ username, email }) }),
  resetPassword: (token, new_password) =>
    request('/auth/reset-password', { method: 'POST', body: JSON.stringify({ token, new_password }) }),
  changePassword: (current_password, new_password) =>
    request('/auth/change-password', { method: 'POST', body: JSON.stringify({ current_password, new_password }) }),
  getMe: () => request('/auth/me'),
  onboard: (kite_api_key, kite_api_secret) =>
    request('/auth/onboard', { method: 'POST', body: JSON.stringify({ kite_api_key, kite_api_secret }) }),

  // Zerodha Auth
  getLoginUrl: () => request('/auth/login'),
  getAuthStatus: () => request('/auth/status'),
  logout: () => request('/auth/logout', { method: 'POST' }),

  // Dashboard
  getSummary: () => request('/dashboard/summary'),
  getLtp: (instruments) => request(`/dashboard/ltp?instruments=${instruments}`),

  // Trading
  getEngineStatus: () => request('/trading/engine/status'),
  startEngine: () => request('/trading/engine/start', { method: 'POST' }),
  stopEngine: () => request('/trading/engine/stop', { method: 'POST' }),
  getPositions: () => request('/trading/positions'),
  getHoldings: () => request('/trading/holdings'),
  getOrders: () => request('/trading/orders'),
  getMargins: () => request('/trading/margins'),
  placeOrder: (order) => request('/trading/order', { method: 'POST', body: JSON.stringify(order) }),
  cancelOrder: (orderId) => request(`/trading/order/cancel/${orderId}`, { method: 'POST' }),
  modifyOrder: (data) => request('/trading/order/modify', { method: 'PUT', body: JSON.stringify(data) }),
  exitAllPositions: () => request('/trading/exit_all', { method: 'POST' }),

  // Risk Fence (P&L lock + Day-loss control + manual auto-squareoff)
  getRiskConfig:    () => request('/risk/config'),
  updatePnlFence:   (data) => request('/risk/pnl_fence',    { method: 'PUT', body: JSON.stringify(data) }),
  updateLossControl:(data) => request('/risk/loss_control', { method: 'PUT', body: JSON.stringify(data) }),
  resetRiskFence:   (section) => request('/risk/reset', { method: 'POST', body: JSON.stringify({ section: section || null }) }),
  squareoffNow:     () => request('/risk/squareoff_now', { method: 'POST' }),

  // Madhav chatbot
  madhavAsk: (question) => request('/madhav/ask', { method: 'POST', body: JSON.stringify({ question }) }),
  madhavReload: () => request('/madhav/reload', { method: 'POST' }),
  madhavTopics: () => request('/madhav/topics'),

  // Strategies
  getStrategies: () => request('/strategies/'),
  getStrategy: (name) => request(`/strategies/${name}`),
  updateStrategyConfig: (name, config) =>
    request(`/strategies/${name}/config`, { method: 'PUT', body: JSON.stringify(config) }),
  activateStrategy: (name) => request(`/strategies/${name}/activate`, { method: 'POST' }),
  deactivateStrategy: (name) => request(`/strategies/${name}/deactivate`, { method: 'POST' }),

  // Strategy 1 — Cumulative Volume
  getCumulativeVolumeData: () => request('/strategy1/data'),
  getCumulativeVolumeConfig: () => request('/strategy1/config'),
  updateCumulativeVolumeConfig: (config) =>
    request('/strategy1/config', { method: 'PUT', body: JSON.stringify(config) }),

  // Strategy 1 — Gann CV Trading
  getStrategy1TradeStatus: () => request('/strategy1-trade/status'),
  strategy1TradeStart: (config) =>
    request('/strategy1-trade/start', { method: 'POST', body: JSON.stringify(config) }),
  strategy1TradeStop: () => request('/strategy1-trade/stop', { method: 'POST' }),
  strategy1TradeCheck: () => request('/strategy1-trade/check', { method: 'POST' }),
  strategy1TradeUpdateConfig: (config) =>
    request('/strategy1-trade/config', { method: 'PUT', body: JSON.stringify(config) }),
  strategy1TradeBacktest: (config) =>
    request('/strategy1-trade/backtest', { method: 'POST', body: JSON.stringify(config) }),
  strategy1TradeBacktestLatest: () =>
    request('/strategy1-trade/backtest/latest'),
  strategy1TradeHistory: () =>
    request('/strategy1-trade/history'),

  // Strategy 2 — Option Selling (Gann CV)
  getStrategy2TradeStatus: () => request('/strategy2-trade/status'),
  strategy2TradeStart: (config) =>
    request('/strategy2-trade/start', { method: 'POST', body: JSON.stringify(config) }),
  strategy2TradeStop: () => request('/strategy2-trade/stop', { method: 'POST' }),
  strategy2TradeCheck: () => request('/strategy2-trade/check', { method: 'POST' }),
  strategy2TradeUpdateConfig: (config) =>
    request('/strategy2-trade/config', { method: 'PUT', body: JSON.stringify(config) }),
  strategy2TradeHistory: () =>
    request('/strategy2-trade/history'),

  // Strategy 3 — CV + VWAP + EMA200 + ADX
  getStrategy3TradeStatus: () => request('/strategy3-trade/status'),
  strategy3TradeStart: (config) =>
    request('/strategy3-trade/start', { method: 'POST', body: JSON.stringify(config) }),
  strategy3TradeStop: () => request('/strategy3-trade/stop', { method: 'POST' }),
  strategy3TradeCheck: () => request('/strategy3-trade/check', { method: 'POST' }),
  strategy3TradeUpdateConfig: (config) =>
    request('/strategy3-trade/config', { method: 'PUT', body: JSON.stringify(config) }),
  strategy3TradeHistory: () =>
    request('/strategy3-trade/history'),

  // Strategy 4 — Previous-Day First-Hour High/Low Retest
  getStrategy4TradeStatus: () => request('/strategy4-trade/status'),
  getStrategy4Levels: () => request('/strategy4-trade/levels'),
  getStrategy4Intraday: () => request('/strategy4-trade/intraday'),
  strategy4TradeStart: (config) =>
    request('/strategy4-trade/start', { method: 'POST', body: JSON.stringify(config) }),
  strategy4TradeStop: () => request('/strategy4-trade/stop', { method: 'POST' }),
  strategy4TradeCheck: () => request('/strategy4-trade/check', { method: 'POST' }),
  strategy4TradeUpdateConfig: (config) =>
    request('/strategy4-trade/config', { method: 'PUT', body: JSON.stringify(config) }),
  strategy4TradeHistory: () =>
    request('/strategy4-trade/history'),
  strategy4TradeBacktest: (date) =>
    request('/strategy4-trade/backtest', {
      method: 'POST',
      body: JSON.stringify(date ? { date } : {}),
    }),
  strategy4TradeBacktestMulti: (days) =>
    request('/strategy4-trade/backtest-multi', {
      method: 'POST',
      body: JSON.stringify({ days: days || 30 }),
    }),

  // Strategy 5 — Dynamic Gann Level Range Retest
  getStrategy5TradeStatus: () => request('/strategy5-trade/status'),
  getStrategy5Levels: () => request('/strategy5-trade/levels'),
  getStrategy5Intraday: () => request('/strategy5-trade/intraday'),
  strategy5TradeStart: (config) =>
    request('/strategy5-trade/start', { method: 'POST', body: JSON.stringify(config) }),
  strategy5TradeStop: () => request('/strategy5-trade/stop', { method: 'POST' }),
  strategy5TradeCheck: () => request('/strategy5-trade/check', { method: 'POST' }),
  strategy5TradeUpdateConfig: (config) =>
    request('/strategy5-trade/config', { method: 'PUT', body: JSON.stringify(config) }),
  strategy5TradeHistory: () =>
    request('/strategy5-trade/history'),
  strategy5TradeBacktest: (date) =>
    request('/strategy5-trade/backtest', {
      method: 'POST',
      body: JSON.stringify(date ? { date } : {}),
    }),
  strategy5TradeBacktestMulti: (days) =>
    request('/strategy5-trade/backtest-multi', {
      method: 'POST',
      body: JSON.stringify({ days: days || 30 }),
    }),

  // Strategy 6 — Manual CALL / PUT Line Touch Entry
  getStrategy6TradeStatus: () => request('/strategy6-trade/status'),
  getStrategy6Intraday: () => request('/strategy6-trade/intraday'),
  strategy6TradeStart: (config) =>
    request('/strategy6-trade/start', { method: 'POST', body: JSON.stringify(config) }),
  strategy6TradeStop: () => request('/strategy6-trade/stop', { method: 'POST' }),
  strategy6TradeCheck: () => request('/strategy6-trade/check', { method: 'POST' }),
  strategy6TradeUpdateConfig: (config) =>
    request('/strategy6-trade/config', { method: 'PUT', body: JSON.stringify(config) }),
  strategy6UpdateLines: (lines) =>
    request('/strategy6-trade/lines', { method: 'POST', body: JSON.stringify(lines) }),
  strategy6TradeHistory: () =>
    request('/strategy6-trade/history'),

  // Strategy 7 — CE/PE Strike Line Touch Entry
  getStrategy7TradeStatus: () => request('/strategy7-trade/status'),
  getStrategy7Strikes: () => request('/strategy7-trade/strikes'),
  strategy7SetStrikes: (payload) =>
    request('/strategy7-trade/set-strikes', { method: 'POST', body: JSON.stringify(payload) }),
  getStrategy7Intraday: (side = 'CE') =>
    request(`/strategy7-trade/intraday?side=${encodeURIComponent(side)}`),
  strategy7TradeStart: (config) =>
    request('/strategy7-trade/start', { method: 'POST', body: JSON.stringify(config) }),
  strategy7TradeStop: () => request('/strategy7-trade/stop', { method: 'POST' }),
  strategy7TradeCheck: () => request('/strategy7-trade/check', { method: 'POST' }),
  strategy7TradeUpdateConfig: (config) =>
    request('/strategy7-trade/config', { method: 'PUT', body: JSON.stringify(config) }),
  strategy7UpdateLines: (lines) =>
    request('/strategy7-trade/lines', { method: 'POST', body: JSON.stringify(lines) }),
  strategy7TradeHistory: () =>
    request('/strategy7-trade/history'),
  strategy7Backtest: (payload) =>
    request('/strategy7-trade/backtest', { method: 'POST', body: JSON.stringify(payload) }),

  // Strategy 8 — CE/PE Reverse Line Touch Entry
  getStrategy8TradeStatus: () => request('/strategy8-trade/status'),
  getStrategy8Strikes: () => request('/strategy8-trade/strikes'),
  strategy8SetStrikes: (payload) =>
    request('/strategy8-trade/set-strikes', { method: 'POST', body: JSON.stringify(payload) }),
  strategy8SetReverseStrikes: (payload) =>
    request('/strategy8-trade/set-reverse-strikes', { method: 'POST', body: JSON.stringify(payload) }),
  strategy8SetReverseMode: (mode) =>
    request('/strategy8-trade/reverse-mode', { method: 'POST', body: JSON.stringify({ mode }) }),
  getStrategy8Intraday: (side = 'CE') =>
    request(`/strategy8-trade/intraday?side=${encodeURIComponent(side)}`),
  strategy8TradeStart: (config) =>
    request('/strategy8-trade/start', { method: 'POST', body: JSON.stringify(config) }),
  strategy8TradeStop: () => request('/strategy8-trade/stop', { method: 'POST' }),
  strategy8TradeCheck: () => request('/strategy8-trade/check', { method: 'POST' }),
  strategy8TradeUpdateConfig: (config) =>
    request('/strategy8-trade/config', { method: 'PUT', body: JSON.stringify(config) }),
  strategy8UpdateLines: (lines) =>
    request('/strategy8-trade/lines', { method: 'POST', body: JSON.stringify(lines) }),
  strategy8TradeHistory: () =>
    request('/strategy8-trade/history'),
  strategy8Backtest: (payload) =>
    request('/strategy8-trade/backtest', { method: 'POST', body: JSON.stringify(payload) }),

  // Strategy 9 — Line Of Control (3-line per side, direct entry)
  getStrategy9TradeStatus: () => request('/strategy9-trade/status'),
  getStrategy9Strikes: () => request('/strategy9-trade/strikes'),
  strategy9SetStrikes: (payload) =>
    request('/strategy9-trade/set-strikes', { method: 'POST', body: JSON.stringify(payload) }),
  getStrategy9Intraday: (side = 'CE') =>
    request(`/strategy9-trade/intraday?side=${encodeURIComponent(side)}`),
  strategy9TradeStart: (config) =>
    request('/strategy9-trade/start', { method: 'POST', body: JSON.stringify(config) }),
  strategy9TradeStop: () => request('/strategy9-trade/stop', { method: 'POST' }),
  strategy9TradeCheck: () => request('/strategy9-trade/check', { method: 'POST' }),
  strategy9TradeUpdateConfig: (config) =>
    request('/strategy9-trade/config', { method: 'PUT', body: JSON.stringify(config) }),
  strategy9UpdateLines: (lines) =>
    request('/strategy9-trade/lines', { method: 'POST', body: JSON.stringify(lines) }),
  strategy9TradeHistory: () =>
    request('/strategy9-trade/history'),
  strategy9Backtest: (payload) =>
    request('/strategy9-trade/backtest', { method: 'POST', body: JSON.stringify(payload) }),

  // Strategy 10 — Equity Intraday Breakout (+ manual equity desk)
  getStrategy10Status: () => request('/strategy10-trade/status'),
  getStrategy10Stocks: () => request('/strategy10-trade/stocks'),
  strategy10Start: (config) =>
    request('/strategy10-trade/start', { method: 'POST', body: JSON.stringify(config) }),
  strategy10Stop: () => request('/strategy10-trade/stop', { method: 'POST' }),
  strategy10Check: () => request('/strategy10-trade/check', { method: 'POST' }),
  strategy10UpdateConfig: (config) =>
    request('/strategy10-trade/config', { method: 'PUT', body: JSON.stringify(config) }),
  strategy10History: () => request('/strategy10-trade/history'),
  strategy10RefreshStocks: () =>
    request('/strategy10-trade/refresh-stocks', { method: 'POST' }),
  strategy10UploadStocks: (formData) =>
    requestUpload('/strategy10-trade/upload-stocks', formData),
  strategy10DownloadStocks: () => request('/strategy10-trade/download-stocks'),
  strategy10ManualOrder: (order) =>
    request('/strategy10-trade/manual/order', { method: 'POST', body: JSON.stringify(order) }),
  strategy10ManualModify: (payload) =>
    request('/strategy10-trade/manual/modify', { method: 'POST', body: JSON.stringify(payload) }),
  strategy10ManualExit: (symbol) =>
    request('/strategy10-trade/manual/exit', { method: 'POST', body: JSON.stringify({ symbol }) }),
  strategy10Backtest: (date) =>
    request('/strategy10-trade/backtest', { method: 'POST', body: JSON.stringify(date ? { date } : {}) }),
  strategy10BacktestMulti: (days) =>
    request('/strategy10-trade/backtest-multi', { method: 'POST', body: JSON.stringify({ days: days || 5 }) }),

  // Strategy 11 — VWAP vs Previous-Day VWAP (positional options)
  getStrategy11Status: () => request('/strategy11-trade/status'),
  strategy11Start: (config) =>
    request('/strategy11-trade/start', { method: 'POST', body: JSON.stringify(config) }),
  strategy11Stop: () => request('/strategy11-trade/stop', { method: 'POST' }),
  strategy11UpdateConfig: (config) =>
    request('/strategy11-trade/config', { method: 'PUT', body: JSON.stringify(config) }),
  strategy11History: () => request('/strategy11-trade/history'),
  strategy11SimulateEntry: () => request('/strategy11-trade/simulate-entry', { method: 'POST' }),
  strategy11Reset: () => request('/strategy11-trade/reset', { method: 'POST' }),
  strategy11DocUnlock: (password) =>
    request('/strategy11-trade/doc-unlock', { method: 'POST', body: JSON.stringify({ password }) }),

  // Strategy 12 — 200 EMA Pull-Back (intraday NIFTY options)
  getStrategy12Status: () => request('/strategy12-trade/status'),
  strategy12IndexSeries: () => request('/strategy12-trade/index-series'),
  strategy12Start: (config) =>
    request('/strategy12-trade/start', { method: 'POST', body: JSON.stringify(config) }),
  strategy12Stop: () => request('/strategy12-trade/stop', { method: 'POST' }),
  strategy12UpdateConfig: (config) =>
    request('/strategy12-trade/config', { method: 'PUT', body: JSON.stringify(config) }),
  strategy12History: () => request('/strategy12-trade/history'),
  strategy12Backtest: (payload) =>
    request('/strategy12-trade/backtest', { method: 'POST', body: JSON.stringify(payload) }),
  strategy12RiskReset: () => request('/strategy12-trade/risk/reset', { method: 'POST' }),

  // Research (read-only backtest modules)
  researchVwapPvwapRun: (days, variants, date, cfg) =>
    request('/research/vwap-pvwap/run', { method: 'POST', body: JSON.stringify({
      days: days || 30, variants: variants || null, date: date || null,
      lots: cfg?.lots ?? null, target_mode: cfg?.target_mode ?? null,
      target_points: cfg?.target_points ?? null, target_percent: cfg?.target_percent ?? null,
      manage_second_leg: cfg?.manage_second_leg ?? null,
      leg2_exit_mode: cfg?.leg2_exit_mode ?? null, leg2_exit_value: cfg?.leg2_exit_value ?? null,
    }) }),
  researchVwapPvwapSignals: (date) =>
    request('/research/vwap-pvwap/signals', { method: 'POST', body: JSON.stringify(date ? { date } : {}) }),
  researchVwapPvwapExport: (start, end) =>
    request('/research/vwap-pvwap/export', { method: 'POST', body: JSON.stringify({ start: start || null, end: end || null }) }),
  researchOptionChainExpiries: () => request('/research/option-chain/expiries'),
  researchOptionChainSnapshot: (cfg) =>
    request('/research/option-chain/snapshot', { method: 'POST', body: JSON.stringify(cfg || {}) }),
  researchOptionChainDownload: (token, symbol, date) =>
    request('/research/option-chain/download', { method: 'POST', body: JSON.stringify({ token, symbol, date: date || null }) }),
  // HL + VWAP Research Lab
  researchHlVwapMeta: (index) => request(`/research/hl-vwap/meta?index=${encodeURIComponent(index || 'NIFTY')}`),
  researchHlVwapRun: (params) =>
    request('/research/hl-vwap/run', { method: 'POST', body: JSON.stringify(params || {}) }),
  researchHlVwapChart: (day) =>
    request('/research/hl-vwap/chart', { method: 'POST', body: JSON.stringify({ day }) }),
  researchHlVwapUpload: (formData) => requestUpload('/research/hl-vwap/upload', formData),
  // Sentiment Analyzer
  researchSentiment: (force) =>
    request('/research/sentiment/snapshot', { method: 'POST', body: JSON.stringify({ force: !!force }) }),
  researchSentimentConfig: () => request('/research/sentiment/config'),
  researchSentimentConfigSave: (partial) =>
    request('/research/sentiment/config', { method: 'POST', body: JSON.stringify(partial || {}) }),
  // NIFTY Sentiment Analyzer (constituents + sectors)
  researchNiftySentiment: (topN) =>
    request('/research/nifty-sentiment/snapshot', { method: 'POST', body: JSON.stringify(topN ? { top_n: topN } : {}) }),
  researchNiftySentimentAnalytics: (topN) =>
    request('/research/nifty-sentiment/analytics', { method: 'POST', body: JSON.stringify(topN ? { top_n: topN } : {}) }),
  researchNiftySentimentConfig: () => request('/research/nifty-sentiment/config'),
  researchNiftySentimentConfigSave: (partial) =>
    request('/research/nifty-sentiment/config', { method: 'POST', body: JSON.stringify(partial || {}) }),
  // Market Pulse (dashboard confirmations: cum-vol, DMA, VWAP/PVWAP, psychological, Gann)
  researchMarketPulse: () => request('/research/market-pulse/snapshot', { method: 'POST', body: '{}' }),
  researchNewsSentiment: () => request('/research/news-sentiment/snapshot', { method: 'POST', body: '{}' }),
  // NIFTY Signal Generator (PCR + VWAP signals per candle — research only)
  researchSignalGenerator: (overrides) =>
    request('/research/nifty-signal-generator/snapshot', { method: 'POST', body: JSON.stringify(overrides || {}) }),
  researchSignalGeneratorConfig: () => request('/research/nifty-signal-generator/config'),
  researchSignalGeneratorConfigSave: (partial) =>
    request('/research/nifty-signal-generator/config', { method: 'POST', body: JSON.stringify(partial || {}) }),
  // Prev-Month VWAP Straddle Research (options, read-only)
  researchPMVwapStraddleConfig: () => request('/research/pmvwap-straddle/config'),
  researchPMVwapStraddleConfigSave: (partial) =>
    request('/research/pmvwap-straddle/config', { method: 'POST', body: JSON.stringify(partial || {}) }),
  researchPMVwapStraddleUniverse: () => request('/research/pmvwap-straddle/universe'),
  researchPMVwapStraddleBacktest: (body) =>
    request('/research/pmvwap-straddle/backtest', { method: 'POST', body: JSON.stringify(body || {}) }),
  researchPMVwapStraddleRuns: () => request('/research/pmvwap-straddle/runs'),
  researchPMVwapStraddleLog: (runId, date) =>
    request(`/research/pmvwap-straddle/log?${runId ? `run_id=${encodeURIComponent(runId)}` : ''}${date ? `&date=${encodeURIComponent(date)}` : ''}`),
  researchPMVwapStraddleScan: (body) =>
    request('/research/pmvwap-straddle/scan', { method: 'POST', body: JSON.stringify(body || {}) }),
  researchPMVwapStraddleReport: (runId, date) =>
    request('/research/pmvwap-straddle/report', { method: 'POST', body: JSON.stringify({ run_id: runId || null, date: date || null }) }),
  researchPMVwapStraddleCompare: (runA, runB) =>
    request('/research/pmvwap-straddle/compare', { method: 'POST', body: JSON.stringify({ run_a: runA, run_b: runB }) }),
  // Prev-Month VWAP Equity Holding Research (cash, read-only)
  researchPMVwapEquityConfig: () => request('/research/pmvwap-equity/config'),
  researchPMVwapEquityConfigSave: (partial) =>
    request('/research/pmvwap-equity/config', { method: 'POST', body: JSON.stringify(partial || {}) }),
  researchPMVwapEquityUniverse: () => request('/research/pmvwap-equity/universe'),
  researchPMVwapEquityBacktest: (body) =>
    request('/research/pmvwap-equity/backtest', { method: 'POST', body: JSON.stringify(body || {}) }),
  researchPMVwapEquityRuns: () => request('/research/pmvwap-equity/runs'),
  researchPMVwapEquityLog: (runId, date) =>
    request(`/research/pmvwap-equity/log?${runId ? `run_id=${encodeURIComponent(runId)}` : ''}${date ? `&date=${encodeURIComponent(date)}` : ''}`),
  researchPMVwapEquityScan: (body) =>
    request('/research/pmvwap-equity/scan', { method: 'POST', body: JSON.stringify(body || {}) }),
  researchPMVwapEquityReport: (runId, date) =>
    request('/research/pmvwap-equity/report', { method: 'POST', body: JSON.stringify({ run_id: runId || null, date: date || null }) }),
  researchPMVwapEquityCompare: (runA, runB) =>
    request('/research/pmvwap-equity/compare', { method: 'POST', body: JSON.stringify({ run_a: runA, run_b: runB }) }),
  // Full NSE+BSE equity search (single-stock type-ahead)
  researchSymbolSearch: (q, exchange) =>
    request(`/research/symbol-search?q=${encodeURIComponent(q || '')}${exchange ? `&exchange=${encodeURIComponent(exchange)}` : ''}`),
  // Option Premium Entry Intelligence Engine (OPEI)
  researchOPEISnapshot: (overrides) => request('/research/opei/snapshot', { method: 'POST', body: JSON.stringify(overrides || {}) }),
  researchOPEIConfig: () => request('/research/opei/config'),
  researchOPEIConfigSave: (partial) => request('/research/opei/config', { method: 'POST', body: JSON.stringify(partial || {}) }),
  researchOPEITelegramTest: (bot_token, chat_id) => request('/research/opei/telegram-test', { method: 'POST', body: JSON.stringify({ bot_token, chat_id }) }),
  researchOPEILog: (date) => request(`/research/opei/log${date ? `?date=${encodeURIComponent(date)}` : ''}`),
  researchOPEIPositions: (date) => request(`/research/opei/positions${date ? `?date=${encodeURIComponent(date)}` : ''}`),
  // Research-10 — Quantum Market Intelligence Engine (QMIE)
  researchQMIEScan: (overrides, symbols) => request('/research/qmie/scan', { method: 'POST', body: JSON.stringify({ overrides: overrides || {}, symbols: symbols || null }) }),
  researchQMIEConfig: () => request('/research/qmie/config'),
  researchQMIEConfigSave: (partial) => request('/research/qmie/config', { method: 'POST', body: JSON.stringify(partial || {}) }),
  researchQMIEUniverse: () => request('/research/qmie/universe'),
  researchQMIEBacktest: (overrides, symbols) => request('/research/qmie/backtest', { method: 'POST', body: JSON.stringify({ overrides: overrides || {}, symbols: symbols || null }) }),
  researchQMIESnapshots: () => request('/research/qmie/snapshots'),
  researchQMIESnapshot: (id) => request(`/research/qmie/snapshot/${encodeURIComponent(id)}`),

  // Research → Data Downloader
  ddConfig: () => request('/research/data-downloader/config'),
  ddConfigSave: (p) => request('/research/data-downloader/config', { method: 'POST', body: JSON.stringify(p || {}) }),
  ddSearch: (q, type, exchange) => request(`/research/data-downloader/search?q=${encodeURIComponent(q || '')}${type ? `&type=${encodeURIComponent(type)}` : ''}${exchange ? `&exchange=${encodeURIComponent(exchange)}` : ''}`),
  ddExpiries: (name, kind) => request(`/research/data-downloader/expiries?name=${encodeURIComponent(name)}${kind ? `&kind=${encodeURIComponent(kind)}` : ''}`),
  ddStrikes: (name, expiry, ot) => request(`/research/data-downloader/strikes?name=${encodeURIComponent(name)}&expiry=${encodeURIComponent(expiry)}${ot ? `&option_type=${encodeURIComponent(ot)}` : ''}`),
  ddDownload: (spec) => request('/research/data-downloader/download', { method: 'POST', body: JSON.stringify(spec) }),
  ddJob: (id) => request(`/research/data-downloader/jobs/${id}`),
  ddResume: (id) => request(`/research/data-downloader/jobs/${id}/resume`, { method: 'POST' }),
  ddCancel: (id) => request(`/research/data-downloader/jobs/${id}/cancel`, { method: 'POST' }),
  ddDatasets: () => request('/research/data-downloader/datasets'),
  ddDataset: (id) => request(`/research/data-downloader/datasets/${id}`),
  ddDatasetDelete: (id) => request(`/research/data-downloader/datasets/${id}`, { method: 'DELETE' }),
  ddDownloadFile: async (id, fmt, filename) => {
    const res = await fetch(`${BASE}/research/data-downloader/datasets/${id}/file?fmt=${fmt || 'native'}`, { headers: { ...getAuthHeaders() } });
    if (!res.ok) throw new Error(`Download failed (HTTP ${res.status})`);
    const blob = await res.blob();
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
    a.download = filename || `dataset_${id}.${fmt === 'csv' ? 'csv' : 'dat'}`; a.click();
    URL.revokeObjectURL(a.href);
  },
  // Research Watchlists (shared by Straddle #7 & Equity #8)
  researchWatchlists: () => request('/research/watchlists'),
  researchWatchlistGet: (id) => request(`/research/watchlists/${id}`),
  researchWatchlistCreate: (name, symbols) =>
    request('/research/watchlists', { method: 'POST', body: JSON.stringify({ name, symbols: symbols || null }) }),
  researchWatchlistUpdate: (id, body) =>
    request(`/research/watchlists/${id}`, { method: 'PUT', body: JSON.stringify(body || {}) }),
  researchWatchlistModify: (id, add, remove) =>
    request(`/research/watchlists/${id}/symbols`, { method: 'POST', body: JSON.stringify({ add: add || null, remove: remove || null }) }),
  researchWatchlistDelete: (id) => request(`/research/watchlists/${id}`, { method: 'DELETE' }),
  researchWatchlistUpload: (formData) => requestUpload('/research/watchlists/upload', formData),

  // Demand-Supply Equity Scanner (Research #12)
  dsScan: (body) => request('/research/demand-supply/scan', { method: 'POST', body: JSON.stringify(body || {}) }),
  dsDetail: (symbol, overrides) => request('/research/demand-supply/detail', { method: 'POST', body: JSON.stringify({ symbol, overrides: overrides || null }) }),
  dsConfig: () => request('/research/demand-supply/config'),
  dsConfigSave: (config) => request('/research/demand-supply/config', { method: 'POST', body: JSON.stringify(config || {}) }),
  dsUniverse: () => request('/research/demand-supply/universe'),

  // Research #13 — QMRE (Momentum & Replay Engine, paper only)
  qmreScan: (body, signal) => request('/research/qmre/scan', { method: 'POST', body: JSON.stringify(body || {}), signal }),
  qmreSingle: (body, signal) => request('/research/qmre/single', { method: 'POST', body: JSON.stringify(body), signal }),
  qmreBacktest: (body, signal) => request('/research/qmre/backtest', { method: 'POST', body: JSON.stringify(body || {}), signal }),
  qmreBacktests: () => request('/research/qmre/backtests'),
  qmreConfig: () => request('/research/qmre/config'),
  qmreConfigSave: (config) => request('/research/qmre/config', { method: 'POST', body: JSON.stringify(config || {}) }),
  qmreSaveProfile: (name, config) => request('/research/qmre/profile', { method: 'POST', body: JSON.stringify({ name, config }) }),
  qmreUniverse: () => request('/research/qmre/universe'),
  qmrePositions: (date) => request(`/research/qmre/positions${date ? `?date=${encodeURIComponent(date)}` : ''}`),
  qmrePortfolio: () => request('/research/qmre/portfolio'),
  qmrePaperOpen: (body) => request('/research/qmre/paper/open', { method: 'POST', body: JSON.stringify(body) }),
  qmrePaperClose: (id) => request(`/research/qmre/paper/close/${id}`, { method: 'POST' }),

  // Research #14 — Market Intelligence Hub
  mihDashboard: (body, signal) => request('/research/mih/dashboard', { method: 'POST', body: JSON.stringify(body || {}), signal }),
  mihScanner: (key, body, signal) => request(`/research/mih/scanner/${key}`, { method: 'POST', body: JSON.stringify(body || {}), signal }),
  mihStock: (symbol, body) => request(`/research/mih/stock/${encodeURIComponent(symbol)}`, { method: 'POST', body: JSON.stringify(body || {}) }),
  mihNews: (limit) => request(`/research/mih/news${limit ? `?limit=${limit}` : ''}`),
  mihScanners: () => request('/research/mih/scanners'),
  mihConfig: () => request('/research/mih/config'),
  mihConfigSave: (cfg) => request('/research/mih/config', { method: 'POST', body: JSON.stringify(cfg || {}) }),

  // VWAP Options Engine (NIFTY index options)
  voChart: (body, signal) => request('/index-strategy/vwap-options/chart', { method: 'POST', body: JSON.stringify(body || {}), signal }),
  voLadder: (body) => request('/index-strategy/vwap-options/ladder', { method: 'POST', body: JSON.stringify(body || {}) }),
  voBacktest: (body, signal) => request('/index-strategy/vwap-options/backtest', { method: 'POST', body: JSON.stringify(body || {}), signal }),
  voBacktests: () => request('/index-strategy/vwap-options/backtests'),
  voConfig: () => request('/index-strategy/vwap-options/config'),
  voConfigSave: (cfg) => request('/index-strategy/vwap-options/config', { method: 'POST', body: JSON.stringify(cfg || {}) }),
  voStatus: () => request('/index-strategy/vwap-options/status'),
  voStart: (config) => request('/index-strategy/vwap-options/start', { method: 'POST', body: JSON.stringify({ config: config || {} }) }),
  voStop: () => request('/index-strategy/vwap-options/stop', { method: 'POST' }),
  voPositions: (date) => request(`/index-strategy/vwap-options/positions${date ? `?date=${encodeURIComponent(date)}` : ''}`),

  // Portfolio Analytics (independent module — holdings/watchlist/research)
  getPortfolioHoldings: () => request('/portfolio/holdings'),
  getPortfolioWatchlists: () => request('/portfolio/watchlists'),
  createWatchlist: (name) =>
    request('/portfolio/watchlists', { method: 'POST', body: JSON.stringify({ name }) }),
  deleteWatchlist: (id) =>
    request(`/portfolio/watchlists/${id}`, { method: 'DELETE' }),
  addWatchlistItem: (id, item) =>
    request(`/portfolio/watchlists/${id}/items`, { method: 'POST', body: JSON.stringify(item) }),
  deleteWatchlistItem: (itemId) =>
    request(`/portfolio/watchlists/items/${itemId}`, { method: 'DELETE' }),
  getResearchEntries: () => request('/portfolio/research'),
  createResearchEntry: (body) =>
    request('/portfolio/research', { method: 'POST', body: JSON.stringify(body) }),
  updateResearchEntry: (id, body) =>
    request(`/portfolio/research/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  deleteResearchEntry: (id) =>
    request(`/portfolio/research/${id}`, { method: 'DELETE' }),
  getHoldingExitLevels: () => request('/portfolio/holdings/exit-levels'),
  upsertHoldingExitLevel: (body) =>
    request('/portfolio/holdings/exit-levels', { method: 'PUT', body: JSON.stringify(body) }),
  deleteHoldingExitLevel: (symbol, exchange = 'NSE') =>
    request(`/portfolio/holdings/exit-levels/${encodeURIComponent(symbol)}?exchange=${encodeURIComponent(exchange)}`, { method: 'DELETE' }),
  getPortfolioQuote: (symbol, exchange = 'NSE') =>
    request(`/portfolio/quote?symbol=${encodeURIComponent(symbol)}&exchange=${encodeURIComponent(exchange)}`),
  getAnalyticsWorld: () => request('/portfolio/analytics-world'),
  getHoldingsInsights: () => request('/portfolio/holdings/insights'),
  getSectorOverrides: () => request('/portfolio/sectors'),
  upsertSectorOverride: (tradingsymbol, sector) =>
    request('/portfolio/sectors', { method: 'PUT', body: JSON.stringify({ tradingsymbol, sector }) }),
  deleteSectorOverride: (symbol) =>
    request(`/portfolio/sectors/${encodeURIComponent(symbol)}`, { method: 'DELETE' }),

  // Equity Strategies — Prev-Month VWAP Holding (live port of Research #8)
  eqHoldStatus: () => request('/equity-strategy/pmvwap-holding/status'),
  eqHoldStart: (config) => request('/equity-strategy/pmvwap-holding/start', { method: 'POST', body: JSON.stringify({ config: config || {} }) }),
  eqHoldStop: () => request('/equity-strategy/pmvwap-holding/stop', { method: 'POST' }),
  eqHoldUpdateConfig: (config) => request('/equity-strategy/pmvwap-holding/config', { method: 'PUT', body: JSON.stringify({ config: config || {} }) }),
  eqHoldCheck: () => request('/equity-strategy/pmvwap-holding/check', { method: 'POST' }),
  eqHoldReset: () => request('/equity-strategy/pmvwap-holding/reset', { method: 'POST' }),

  // Equity Strategy 2 — 4th Candle
  fcBacktest: (body) => request('/equity-strategy/fourth-candle/backtest', { method: 'POST', body: JSON.stringify(body || {}) }),
  fcSimulate: (body) => request('/equity-strategy/fourth-candle/simulate', { method: 'POST', body: JSON.stringify(body) }),
  fcConfig: () => request('/equity-strategy/fourth-candle/config'),
  fcConfigSave: (partial) => request('/equity-strategy/fourth-candle/config', { method: 'POST', body: JSON.stringify(partial || {}) }),
  fcStatus: () => request('/equity-strategy/fourth-candle/status'),
  fcStart: (config) => request('/equity-strategy/fourth-candle/start', { method: 'POST', body: JSON.stringify({ config: config || {} }) }),
  fcStop: () => request('/equity-strategy/fourth-candle/stop', { method: 'POST' }),
  fcUpdateConfig: (config) => request('/equity-strategy/fourth-candle/config', { method: 'PUT', body: JSON.stringify({ config: config || {} }) }),
  fcPositions: (date) => request(`/equity-strategy/fourth-candle/positions${date ? `?date=${encodeURIComponent(date)}` : ''}`),

  // Equity Strategy 3 — 4th Candle (Cash Equity)
  fceBacktest: (body) => request('/equity-strategy/fourth-candle-cash/backtest', { method: 'POST', body: JSON.stringify(body || {}) }),
  fceSimulate: (body) => request('/equity-strategy/fourth-candle-cash/simulate', { method: 'POST', body: JSON.stringify(body) }),
  fceConfig: () => request('/equity-strategy/fourth-candle-cash/config'),
  fceConfigSave: (partial) => request('/equity-strategy/fourth-candle-cash/config', { method: 'POST', body: JSON.stringify(partial || {}) }),
  fceStatus: () => request('/equity-strategy/fourth-candle-cash/status'),
  fceStart: (config) => request('/equity-strategy/fourth-candle-cash/start', { method: 'POST', body: JSON.stringify({ config: config || {} }) }),
  fceStop: () => request('/equity-strategy/fourth-candle-cash/stop', { method: 'POST' }),
  fceUpdateConfig: (config) => request('/equity-strategy/fourth-candle-cash/config', { method: 'PUT', body: JSON.stringify({ config: config || {} }) }),
  fcePositions: (date) => request(`/equity-strategy/fourth-candle-cash/positions${date ? `?date=${encodeURIComponent(date)}` : ''}`),

  // Equity Strategy 4 — Hammer at 3/6-Month Low (Breakout)
  hbBacktest: (body) => request('/equity-strategy/hammer-breakout/backtest', { method: 'POST', body: JSON.stringify(body || {}) }),
  hbSimulate: (body) => request('/equity-strategy/hammer-breakout/simulate', { method: 'POST', body: JSON.stringify(body) }),
  hbScan: (body) => request('/equity-strategy/hammer-breakout/scan', { method: 'POST', body: JSON.stringify(body || {}) }),
  hbTodayRefresh: (body) => request('/equity-strategy/hammer-breakout/today/refresh', { method: 'POST', body: JSON.stringify(body || {}) }),
  hbTodayAutoAlert: (body) => request('/equity-strategy/hammer-breakout/today/auto-alert', { method: 'POST', body: JSON.stringify(body || {}) }),
  hbTodayTelegram: (body) => request('/equity-strategy/hammer-breakout/today/telegram', { method: 'POST', body: JSON.stringify(body || {}) }),
  hbConfig: () => request('/equity-strategy/hammer-breakout/config'),
  hbConfigSave: (partial) => request('/equity-strategy/hammer-breakout/config', { method: 'POST', body: JSON.stringify(partial || {}) }),
  hbStatus: () => request('/equity-strategy/hammer-breakout/status'),
  hbStart: (config) => request('/equity-strategy/hammer-breakout/start', { method: 'POST', body: JSON.stringify({ config: config || {} }) }),
  hbStop: () => request('/equity-strategy/hammer-breakout/stop', { method: 'POST' }),
  hbUpdateConfig: (config) => request('/equity-strategy/hammer-breakout/config', { method: 'PUT', body: JSON.stringify({ config: config || {} }) }),
  hbPositions: (date) => request(`/equity-strategy/hammer-breakout/positions${date ? `?date=${encodeURIComponent(date)}` : ''}`),

  // Equity Strategy Workspace — consolidated multi-strategy screener (read-only)
  // Flux Strategy Test Lab — backtest, validate, replay, paper trade

  oiAutoDesk: () => request('/index-strategy/oi-lab/autotrade/desk'),
  oiAutoConfig: (updates) => request('/index-strategy/oi-lab/autotrade/config', { method: 'POST', body: JSON.stringify({ updates: updates || {} }) }),
  oiAutoPositions: (day) => request(`/index-strategy/oi-lab/autotrade/positions${day ? `?day=${encodeURIComponent(day)}` : ''}`),
  oiAutoSquareoff: (id) => request(`/index-strategy/oi-lab/autotrade/positions/${id}/squareoff`, { method: 'POST' }),
  oiAutoUpdateExits: (id, body) => request(`/index-strategy/oi-lab/autotrade/positions/${id}/exits`, { method: 'POST', body: JSON.stringify(body || {}) }),
  oiAutoBacktest: (config) => request('/index-strategy/oi-lab/autotrade/backtest', { method: 'POST', body: JSON.stringify({ config: config || {} }) }),
  oiAutoBacktestJob: (id) => request(`/index-strategy/oi-lab/autotrade/backtest/${id}`),
  oiBiasMeta: () => request('/index-strategy/oi-lab/bias-tape/meta'),
  oiBiasSessions: (index) => request(`/index-strategy/oi-lab/bias-tape/sessions?index=${encodeURIComponent(index || 'NIFTY')}`),
  oiBiasSeries: (index, day, timeframe) => request(`/index-strategy/oi-lab/bias-tape/series?index=${encodeURIComponent(index || 'NIFTY')}`
    + `${day ? `&day=${encodeURIComponent(day)}` : ''}&timeframe=${Number(timeframe) || 1}`),
  oiBiasRecord: (index) => request(`/index-strategy/oi-lab/bias-tape/record?index=${encodeURIComponent(index || 'NIFTY')}`, { method: 'POST' }),
  oiBiasExport: (body) => request('/index-strategy/oi-lab/bias-tape/export', {
    method: 'POST', body: JSON.stringify(body || {}),
  }),

  // ── Scalper (OI Lab → Scalper): score-based intraday paper/backtest engine.
  // Fully isolated — reads the OI Lab bias tape, writes to its own scalper_trade table.
  scalperDesk: () => request('/index-strategy/oi-lab/scalper/desk'),
  scalperConfig: () => request('/index-strategy/oi-lab/scalper/config'),
  scalperSaveConfig: (updates) => request('/index-strategy/oi-lab/scalper/config', { method: 'POST', body: JSON.stringify({ updates: updates || {} }) }),
  scalperResetConfig: () => request('/index-strategy/oi-lab/scalper/config/reset', { method: 'POST' }),
  scalperLedger: (p = {}) => request(`/index-strategy/oi-lab/scalper/ledger?${new URLSearchParams(p || {})}`),
  scalperAnalytics: (p = {}) => request(`/index-strategy/oi-lab/scalper/analytics?${new URLSearchParams(p || {})}`),
  scalperRejected: (p = {}) => request(`/index-strategy/oi-lab/scalper/rejected?${new URLSearchParams(p || {})}`),
  scalperClear: (body) => request('/index-strategy/oi-lab/scalper/clear', { method: 'POST', body: JSON.stringify(body || {}) }),
  scalperBacktest: (body) => request('/index-strategy/oi-lab/scalper/backtest', { method: 'POST', body: JSON.stringify(body || {}) }),
  scalperBacktestJob: (id) => request(`/index-strategy/oi-lab/scalper/backtest/${id}`),
  // ── OI X-Ray 2.0 add-ons: pattern scanner, approximated footprint, replay.
  // Reads only from market_store + OIBiasTick, writes nothing. Fully isolated.
  xray2Patterns: (p = {}) => request(`/index-strategy/oi-lab/xray2/patterns?${new URLSearchParams(p || {})}`),
  xray2Footprint: (p = {}) => request(`/index-strategy/oi-lab/xray2/footprint?${new URLSearchParams(p || {})}`),
  xray2Replay: (p = {}) => request(`/index-strategy/oi-lab/xray2/replay?${new URLSearchParams(p || {})}`),
  xray2ReplaySessions: (p = {}) => request(`/index-strategy/oi-lab/xray2/replay/sessions?${new URLSearchParams(p || {})}`),
  xray2BiasMomentum: (p = {}) => request(`/index-strategy/oi-lab/xray2/bias-momentum?${new URLSearchParams(p || {})}`),
  xray2IvPercentile: (p = {}) => request(`/index-strategy/oi-lab/xray2/iv-percentile?${new URLSearchParams(p || {})}`),

  // Kal Ka Trading Setup — pre-market report inside X-Ray 2.0.
  // Isolated endpoints; nothing else is affected.
  kalSnapshot: (p = {}) => request(`/index-strategy/oi-lab/xray2/kal-ka-setup/snapshot?${new URLSearchParams(p || {})}`),
  kalRebuild: (body) => request('/index-strategy/oi-lab/xray2/kal-ka-setup/snapshot/rebuild', { method: 'POST', body: JSON.stringify(body || {}) }),
  kalLevelsGet: (p = {}) => request(`/index-strategy/oi-lab/xray2/kal-ka-setup/levels?${new URLSearchParams(p || {})}`),
  kalLevelsPublish: (body) => request('/index-strategy/oi-lab/xray2/kal-ka-setup/levels', { method: 'POST', body: JSON.stringify(body || {}) }),
  kalCalendarGet: () => request('/index-strategy/oi-lab/xray2/kal-ka-setup/calendar'),
  kalCalendarSet: (body) => request('/index-strategy/oi-lab/xray2/kal-ka-setup/calendar', { method: 'POST', body: JSON.stringify(body || {}) }),
  kalPollGet: (p = {}) => request(`/index-strategy/oi-lab/xray2/kal-ka-setup/poll?${new URLSearchParams(p || {})}`),
  kalPollSet: (body) => request('/index-strategy/oi-lab/xray2/kal-ka-setup/poll', { method: 'POST', body: JSON.stringify(body || {}) }),
  kalPollVote: (body) => request('/index-strategy/oi-lab/xray2/kal-ka-setup/poll/vote', { method: 'POST', body: JSON.stringify(body || {}) }),
  kalPatternScan: (body) => request('/index-strategy/oi-lab/xray2/kal-ka-setup/pattern-scan', { method: 'POST', body: JSON.stringify(body || {}) }),
  kalAajSetup: (p = {}) => request(`/index-strategy/oi-lab/xray2/kal-ka-setup/aaj?${new URLSearchParams(p || {})}`),
  kalAajSpot: (p = {}) => request(`/index-strategy/oi-lab/xray2/kal-ka-setup/aaj/spot?${new URLSearchParams(p || {})}`),
  kalAajLog: (p = {}) => request(`/index-strategy/oi-lab/xray2/kal-ka-setup/aaj/log?${new URLSearchParams(p || {})}`),
  kalAajMarkEod: (body) => request('/index-strategy/oi-lab/xray2/kal-ka-setup/aaj/log/mark-eod', { method: 'POST', body: JSON.stringify(body || {}) }),

  // Gap + Score + 5-min ORB — spot-signal strategy with EOD exit.
  // Paper + live, per-index (NIFTY / SENSEX / BANKNIFTY), reads score from
  // the OI bias tape and places orders with the same safety model as Auto Trade.
  gsoDesk: () => request('/index-strategy/gap-score-orb/desk'),
  gsoConfigGet: () => request('/index-strategy/gap-score-orb/config'),
  gsoConfigSave: (updates) => request('/index-strategy/gap-score-orb/config', {
    method: 'POST', body: JSON.stringify({ updates: updates || {} }),
  }),
  gsoKill: (body) => request('/index-strategy/gap-score-orb/kill', {
    method: 'POST', body: JSON.stringify(body || {}),
  }),
  gsoTick: () => request('/index-strategy/gap-score-orb/tick', { method: 'POST' }),
  gsoSessions: (p = {}) => request(`/index-strategy/gap-score-orb/sessions?${new URLSearchParams(p || {})}`),
  gsoTrades: (p = {}) => request(`/index-strategy/gap-score-orb/trades?${new URLSearchParams(p || {})}`),
  gsoSquareoff: (tradeId) => request(`/index-strategy/gap-score-orb/trade/${tradeId}/squareoff`, { method: 'POST' }),
  gsoResetSession: (index) => request(`/index-strategy/gap-score-orb/session/${encodeURIComponent(index)}/reset`, { method: 'POST' }),
  gsoBacktest: (body) => request('/index-strategy/gap-score-orb/backtest', {
    method: 'POST', body: JSON.stringify(body || {}),
  }),
  gsoBacktestJob: (jobId) => request(`/index-strategy/gap-score-orb/backtest/${jobId}`),

  // Anchored VWAP (Yesterday 1PM) — index strategy with full backtest.
  anchoredVwapMeta: () => request('/index-strategy/anchored-vwap/meta'),
  anchoredVwapBacktest: (body) => request('/index-strategy/anchored-vwap/backtest', {
    method: 'POST', body: JSON.stringify(body || {}),
  }),
  anchoredVwapConfig: () => request('/index-strategy/anchored-vwap/config'),
  anchoredVwapSaveConfig: (updates) => request('/index-strategy/anchored-vwap/config', {
    method: 'POST', body: JSON.stringify({ updates: updates || {} }),
  }),

  scalperLedgerDownload: async (kind, p = {}) => {
    // kind: 'csv' | 'txt'. Fetched with the JWT so a downloadable Blob is returned.
    const res = await fetch(`${BASE}/index-strategy/oi-lab/scalper/ledger.${kind}?${new URLSearchParams(p || {})}`,
      { headers: { ...getAuthHeaders() } });
    if (!res.ok) throw new Error(`Download failed (${res.status})`);
    return res.blob();
  },

  crMeta: () => request('/index-strategy/calendar-ratio/meta'),
  crLive: (body) => request('/index-strategy/calendar-ratio/live', { method: 'POST', body: JSON.stringify(body || {}) }),
  crDiagnose: (body) => request('/index-strategy/calendar-ratio/diagnose', { method: 'POST', body: JSON.stringify(body || {}) }),
  crBacktest: (body) => request('/index-strategy/calendar-ratio/backtest', { method: 'POST', body: JSON.stringify(body || {}) }),

  flMeta: (u = 'NIFTY') => request(`/index-strategy/flux-lab/meta?underlying=${u}`),
  flDataCheck: (body) => request('/index-strategy/flux-lab/data-check', { method: 'POST', body: JSON.stringify(body) }),
  flBacktest: (body) => request('/index-strategy/flux-lab/backtest', { method: 'POST', body: JSON.stringify(body) }),
  flResearch: (mode, body) => request(`/index-strategy/flux-lab/research/${mode}`, { method: 'POST', body: JSON.stringify(body) }),
  flJob: (id) => request(`/index-strategy/flux-lab/job/${id}`),
  flRuns: (limit = 50) => request(`/index-strategy/flux-lab/runs?limit=${limit}`),
  flRun: (id) => request(`/index-strategy/flux-lab/runs/${id}`),
  flRunTrades: (id, limit = 2000) => request(`/index-strategy/flux-lab/runs/${id}/trades?limit=${limit}`),
  flDeleteRun: (id) => request(`/index-strategy/flux-lab/runs/${id}`, { method: 'DELETE' }),
  flReplay: (body) => request('/index-strategy/flux-lab/replay', { method: 'POST', body: JSON.stringify(body) }),
  flMePaper: () => request('/index-strategy/flux-lab/paper'),
  flPaperConfig: (body) => request('/index-strategy/flux-lab/paper/config', { method: 'POST', body: JSON.stringify(body) }),
  flPaperCheck: () => request('/index-strategy/flux-lab/paper/check', { method: 'POST' }),
  flPaperSignals: (limit = 100) => request(`/index-strategy/flux-lab/paper/signals?limit=${limit}`),
  flCompare: (runId) => request(`/index-strategy/flux-lab/paper/compare/${runId}`),

  // My Equity Workspace — personal research desk
  instMeta: () => request('/equity-strategy/institutional-flow/meta'),
  instSnapshot: (p) => request(`/equity-strategy/institutional-flow/snapshot?${new URLSearchParams(p || {})}`),
  instAggregate: (force = 0) => request(`/equity-strategy/institutional-flow/aggregate?force=${force}`),
  instFlowTable: (days = 10) => request(`/equity-strategy/institutional-flow/flow-table?days=${days}`),
  instStockActivity: (institution = 'FII', d) => request(`/equity-strategy/institutional-flow/stock-activity?institution=${institution}${d ? `&trading_date=${d}` : ''}`),
  instImport: (body) => request('/equity-strategy/institutional-flow/stock-activity/import', { method: 'POST', body: JSON.stringify(body) }),
  instHistory: (days = 10) => request(`/equity-strategy/institutional-flow/history?days=${days}`),
  instYesterday: (universe = 'NIFTY50') => request(`/equity-strategy/institutional-flow/yesterday?universe=${encodeURIComponent(universe)}`),
  instYesterdayTracker: (limit = 15) => request(`/equity-strategy/institutional-flow/yesterday?limit=${limit}`),
  instFiiStocks: (refresh = 0) => request(`/equity-strategy/institutional-flow/fii-stocks?refresh=${refresh}`),
  instDiiStocks: () => request('/equity-strategy/institutional-flow/dii-stocks'),
  instDerivatives: (days = 15) => request(`/equity-strategy/institutional-flow/derivatives?days=${days}`),
  instLiveMovers: (p) => request(`/equity-strategy/institutional-flow/live-movers?${new URLSearchParams(p || {})}`),
  instDeliveryScreen: (p) => request(`/equity-strategy/institutional-flow/delivery-screen?${new URLSearchParams(p || {})}`),
  instBackfill: () => request('/equity-strategy/institutional-flow/backfill', { method: 'POST' }),
  instCaptureFii: () => request('/equity-strategy/institutional-flow/fii-stocks/capture', { method: 'POST' }),
  instSync: () => request('/equity-strategy/institutional-flow/sync', { method: 'POST' }),

  meMeta: () => request('/equity-strategy/my-workspace/meta'),
  meSearch: (q, limit = 15) => request(`/equity-strategy/my-workspace/search?${new URLSearchParams({ q, limit })}`),
  meStocks: (p) => request(`/equity-strategy/my-workspace/stocks?${new URLSearchParams(p || {})}`),
  meAdd: (body) => request('/equity-strategy/my-workspace/stocks', { method: 'POST', body: JSON.stringify(body) }),
  meUpdate: (id, body) => request(`/equity-strategy/my-workspace/stocks/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  meRemove: (id) => request(`/equity-strategy/my-workspace/stocks/${id}`, { method: 'DELETE' }),
  meXray: (id, p) => request(`/equity-strategy/my-workspace/xray/${id}?${new URLSearchParams(p || {})}`),
  meNews: (id, force = 0) => request(`/equity-strategy/my-workspace/news/${id}?force=${force}`),
  meRebuild: (id) => request(`/equity-strategy/my-workspace/cache/${id}/rebuild`, { method: 'POST' }),
  meFundamentals: (id) => request(`/equity-strategy/my-workspace/fundamentals/${id}/refresh`, { method: 'POST' }),
  meAlertsConfig: () => request('/equity-strategy/my-workspace/alerts/config'),
  meAlertsSave: (body) => request('/equity-strategy/my-workspace/alerts/config', { method: 'POST', body: JSON.stringify(body || {}) }),
  meAlertsTest: () => request('/equity-strategy/my-workspace/alerts/test', { method: 'POST' }),
  meImport: (body) => request('/equity-strategy/my-workspace/import', { method: 'POST', body: JSON.stringify(body) }),
  meImportFile: (file, dry = 1) => { const fd = new FormData(); fd.append('file', file); return requestUpload(`/equity-strategy/my-workspace/import/file?dry_run=${dry ? 1 : 0}`, fd); },
  meLevelSide: (id, body) => request(`/equity-strategy/my-workspace/stocks/${id}/level-side`, { method: 'POST', body: JSON.stringify(body) }),
  meBook: (id, body) => request(`/equity-strategy/my-workspace/stocks/${id}/book`, { method: 'POST', body: JSON.stringify(body) }),
  meUnbook: (id, level, index = -1) => request(`/equity-strategy/my-workspace/stocks/${id}/book?level=${level}&index=${index}`, { method: 'DELETE' }),
  meFno: (symbol, spot) => request(`/equity-strategy/my-workspace/fno?symbol=${encodeURIComponent(symbol)}&spot=${spot || 0}`),
  // Equity order from the workspace — the same desk (and risk fence) as Manual Trading
  equityOrder: (body) => request('/manual/order', { method: 'POST', body: JSON.stringify(body) }),

  huMeta: () => request('/equity-strategy/hunter/meta'),
  huBoard: (p) => request(`/equity-strategy/hunter/board?${new URLSearchParams(p || {})}`),
  huMarket: (p) => request(`/equity-strategy/hunter/market?${new URLSearchParams(p || {})}`),
  huStock: (symbol) => request(`/equity-strategy/hunter/stock/${encodeURIComponent(symbol)}`),
  huChart: (symbol, bars = 140, timeframe = 'day') => request(`/equity-strategy/hunter/chart/${encodeURIComponent(symbol)}?bars=${bars}&timeframe=${timeframe}`),
  huScan: (body) => request('/equity-strategy/hunter/scan', { method: 'POST', body: JSON.stringify(body || {}) }),
  huJob: (id) => request(`/equity-strategy/hunter/job/${id}`),
  huEvidence: () => request('/equity-strategy/hunter/evidence'),
  huBuildEvidence: (years = 5) => request(`/equity-strategy/hunter/evidence?years=${years}`, { method: 'POST' }),
  huConfig: (partial) => request('/equity-strategy/hunter/config', { method: 'POST', body: JSON.stringify(partial || {}) }),

  // Wyckoff Method desk — equity · index options · equity F&O (read-only)
  wyMeta: () => request('/wyckoff/meta'),
  wyEquity: (body) => request('/wyckoff/equity', { method: 'POST', body: JSON.stringify(body || {}) }),
  wyOptions: (body) => request('/wyckoff/options', { method: 'POST', body: JSON.stringify(body || {}) }),
  wyFno: (body) => request('/wyckoff/fno', { method: 'POST', body: JSON.stringify(body || {}) }),
  wyScan: (body) => request('/wyckoff/scan', { method: 'POST', body: JSON.stringify(body || {}) }),
  wyConfigSave: (partial) => request('/wyckoff/config', { method: 'POST', body: JSON.stringify(partial || {}) }),

  // Chart Simulation — single-instrument charting desk

  // ── Index Straddle Engine ──
  isMeta: () => request('/index-strategy/straddle/meta'),
  isBacktest: (config, write = true) => request('/index-strategy/straddle/backtest', { method: 'POST', body: JSON.stringify({ config: config || {}, write }) }),
  isLast: () => request('/index-strategy/straddle/last'),
  isUpload: (file) => { const fd = new FormData(); fd.append('file', file); return requestUpload('/index-strategy/straddle/upload', fd); },
  isFile: (name) => requestBlob(`/index-strategy/straddle/file/${encodeURIComponent(name)}`),
  isPreview: (config) => request('/index-strategy/straddle/preview', { method: 'POST', body: JSON.stringify({ config: config || {} }) }),
  isStatus: () => request('/index-strategy/straddle/status'),
  isStart: (config) => request('/index-strategy/straddle/start', { method: 'POST', body: JSON.stringify({ config: config || {} }) }),
  isStop: () => request('/index-strategy/straddle/stop', { method: 'POST' }),
  isCheck: () => request('/index-strategy/straddle/check', { method: 'POST' }),
  isSquareOff: () => request('/index-strategy/straddle/squareoff', { method: 'POST' }),
  isPositions: (date) => request(`/index-strategy/straddle/positions${date ? `?date=${encodeURIComponent(date)}` : ''}`),
  isConfigSave: (partial) => request('/index-strategy/straddle/config', { method: 'POST', body: JSON.stringify(partial || {}) }),

  // ── Market Store (historical spot + option candles) ──
  msSummary: () => request('/market-store/summary'),
  msPartitions: () => request('/market-store/partitions'),
  msIngests: () => request('/market-store/ingests'),
  msUpload: (files, underlying = 'NIFTY') => { const fd = new FormData(); [...files].forEach((f) => fd.append('files', f)); return requestUpload(`/market-store/upload?underlying=${encodeURIComponent(underlying)}`, fd); },
  msRebuild: () => request('/market-store/rebuild-catalog', { method: 'POST' }),

  // ── Options Lab (backtests on real option prices) ──
  olMeta: () => request('/index-strategy/options-lab/meta'),
  olBacktest: (payload) => request('/index-strategy/options-lab/backtest', { method: 'POST', body: JSON.stringify(payload || {}) }),

  // ── OI Lab (live OI X-ray, entry zones, 3-year OI study) ──
  oiLabMeta: () => request('/index-strategy/oi-lab/meta'),
  oiLabSnapshot: (payload) => request('/index-strategy/oi-lab/snapshot', { method: 'POST', body: JSON.stringify(payload || {}) }),
  oiLabOverview: () => request('/index-strategy/oi-lab/overview'),
  oiLabContractSeries: (token) => request(`/index-strategy/oi-lab/contract-series?token=${encodeURIComponent(token)}`),
  oiLabHistory: (underlying = 'NIFTY') => request(`/index-strategy/oi-lab/history?underlying=${encodeURIComponent(underlying)}`),
  oiLabHistoryRebuild: (underlying = 'NIFTY') => request(`/index-strategy/oi-lab/history/rebuild?underlying=${encodeURIComponent(underlying)}`, { method: 'POST' }),
  oiLabDesk: (index) => request(`/index-strategy/oi-lab/desk?index=${encodeURIComponent(index)}`),
  oiLabSignalBacktest: (index) => request(`/index-strategy/oi-lab/signal-backtest?index=${encodeURIComponent(index)}`),
  oiLabSignalBacktestRun: (index) => request(`/index-strategy/oi-lab/signal-backtest/run?index=${encodeURIComponent(index)}`, { method: 'POST' }),
  oiLabPaperConfig: () => request('/index-strategy/oi-lab/paper/config'),
  oiLabPaperConfigSave: (config) => request('/index-strategy/oi-lab/paper/config', { method: 'POST', body: JSON.stringify({ config }) }),
  oiLabPaperPositions: (days = 30) => request(`/index-strategy/oi-lab/paper/positions?days=${days}`),
  oiLabPaperOpen: (signal_id, mode, lots) => request('/index-strategy/oi-lab/paper/open', { method: 'POST', body: JSON.stringify({ signal_id, mode, lots }) }),
  oiLabPaperClose: (id) => request(`/index-strategy/oi-lab/paper/${id}/close`, { method: 'POST' }),

  // ── Data Ingestion Lab (upload / check / explore Market Store history) ──
  diStage: (files) => { const fd = new FormData(); [...files].forEach((f) => fd.append('files', f)); return requestUpload('/data-ingestion/stage', fd); },
  diStages: () => request('/data-ingestion/stages'),
  diPreview: (id) => request(`/data-ingestion/stage/${id}`),
  diDropStage: (id) => request(`/data-ingestion/stage/${id}`, { method: 'DELETE' }),
  diValidate: (body) => request('/data-ingestion/validate', { method: 'POST', body: JSON.stringify(body) }),
  diCommit: (body) => request('/data-ingestion/commit', { method: 'POST', body: JSON.stringify(body) }),
  diJob: (id) => request(`/data-ingestion/job/${id}`),
  diCoverage: () => request('/data-ingestion/coverage'),
  diDeletePartition: (body) => request('/data-ingestion/partition/delete', { method: 'POST', body: JSON.stringify(body) }),
  diExploreSpot: (p) => request(`/data-ingestion/explore/spot?${new URLSearchParams(p)}`),
  diExploreContracts: (p) => request(`/data-ingestion/explore/contracts?${new URLSearchParams(p)}`),
  diExploreOption: (p) => request(`/data-ingestion/explore/option?${new URLSearchParams(p)}`),
  diExploreChain: (p) => request(`/data-ingestion/explore/chain?${new URLSearchParams(p)}`),
  diPullPlan: (p) => request(`/data-ingestion/pull/plan?${new URLSearchParams(p)}`),
  diPull: (body) => request('/data-ingestion/pull', { method: 'POST', body: JSON.stringify(body) }),
  diPullLast: () => request('/data-ingestion/pull/last'),
  diDownloader: () => request('/data-ingestion/downloader'),
  diDownloaderStage: (id) => request(`/data-ingestion/downloader/${id}/stage`, { method: 'POST' }),

  // Universal Telegram notifications (shared across the app)
  getTelegramSettings: (bot) => request(`/settings/telegram${bot ? `?bot=${bot}` : ''}`),
  saveTelegramSettings: (cfg, bot) => request(`/settings/telegram${bot ? `?bot=${bot}` : ''}`, { method: 'POST', body: JSON.stringify(cfg || {}) }),
  testTelegramSettings: (cfg, bot) => request(`/settings/telegram/test${bot ? `?bot=${bot}` : ''}`, { method: 'POST', body: JSON.stringify(cfg || {}) }),
  getStrategyTelegram: () => request('/settings/strategy-telegram'),
  saveStrategyTelegram: (partial) => request('/settings/strategy-telegram', { method: 'POST', body: JSON.stringify(partial || {}) }),

  // Equity X-Ray — per-stock bias scorer. Isolated module, new endpoints only.
  eqxMeta: () => request('/equity-score/meta'),
  eqxWatchlist: () => request('/equity-score/watchlist'),
  eqxWatchAdd: (body) => request('/equity-score/watchlist', { method: 'POST', body: JSON.stringify(body || {}) }),
  eqxWatchDelete: (id) => request(`/equity-score/watchlist/${id}`, { method: 'DELETE' }),
  eqxWatchToggle: (id, enabled) => request(`/equity-score/watchlist/${id}/toggle`, { method: 'POST', body: JSON.stringify({ enabled }) }),
  eqxConfigGet: () => request('/equity-score/config'),
  eqxConfigSave: (body) => request('/equity-score/config', { method: 'POST', body: JSON.stringify(body || {}) }),
  eqxLatest: () => request('/equity-score/latest'),
  eqxHistory: (symbol, day) => request(`/equity-score/history/${encodeURIComponent(symbol)}${day ? `?day=${encodeURIComponent(day)}` : ''}`),
  eqxTickNow: () => request('/equity-score/tick', { method: 'POST' }),
  eqxSearch: (q, exch = 'NSE', limit = 15) => request(`/equity-score/search?q=${encodeURIComponent(q)}&exchange=${encodeURIComponent(exch)}&limit=${limit}`),
  eqxTapeStats: () => request('/equity-score/tape/stats'),
  eqxTapeDates: (symbol) => request(`/equity-score/tape/dates${symbol ? `?symbol=${encodeURIComponent(symbol)}` : ''}`),
  eqxTapeClear: (body) => request('/equity-score/tape/clear', { method: 'POST', body: JSON.stringify(body || { confirm: true }) }),
  eqxTapeSeries: (params) => request(`/equity-score/tape/series?${new URLSearchParams(params || {})}`),
  eqxTapeExportUrl: (params) => `${BASE}/equity-score/tape/export.csv?${new URLSearchParams(params || {})}`,
  // Authenticated CSV download — fetches the blob with the bearer token, then
  // triggers a browser save. window.open() can't send headers, hence this helper.
  eqxTapeDownloadCsv: async (params, filename) => {
    const url = `/equity-score/tape/export.csv?${new URLSearchParams(params || {})}`;
    const blob = await requestBlob(url);
    const href = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = href;
    a.download = filename || `equity_xray_tape.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(href), 1500);
  },
  eqxWatchLock: (pin) => request('/equity-score/watchlist/lock', { method: 'POST', body: JSON.stringify({ pin }) }),
  eqxWatchUnlock: (pin) => request('/equity-score/watchlist/unlock', { method: 'POST', body: JSON.stringify({ pin }) }),
  eqxWatchChangePin: (oldPin, newPin) => request('/equity-score/watchlist/change-pin', { method: 'POST', body: JSON.stringify({ old_pin: oldPin, new_pin: newPin }) }),
  eqxTapeSessionStats: (symbol, day) => request(`/equity-score/tape/session-stats?symbol=${encodeURIComponent(symbol)}${day ? `&day=${encodeURIComponent(day)}` : ''}`),
  eqxStockDetails: (symbol, exchange = 'NSE') => request(`/equity-score/stock-details?symbol=${encodeURIComponent(symbol)}&exchange=${encodeURIComponent(exchange)}`),

  // Equity Auto Trade — paper/live cash intraday, driven by X-Ray scores
  eatConfigGet: () => request('/equity-autotrade/config'),
  eatConfigSave: (body) => request('/equity-autotrade/config', { method: 'POST', body: JSON.stringify(body || {}) }),
  eatPrefs: () => request('/equity-autotrade/prefs'),
  eatPrefsSet: (body) => request('/equity-autotrade/prefs', { method: 'POST', body: JSON.stringify(body || {}) }),
  eatDesk: () => request('/equity-autotrade/desk'),
  eatLedger: (params) => request(`/equity-autotrade/ledger${params ? `?${new URLSearchParams(params)}` : ''}`),
  eatEvents: (id) => request(`/equity-autotrade/events/${id}`),
  eatSquareoff: (id) => request(`/equity-autotrade/positions/${id}/squareoff`, { method: 'POST' }),
  eatTickNow: () => request('/equity-autotrade/tick', { method: 'POST' }),

  // Settings
  getSettings: () => request('/settings/'),
  updateSettings: (data) =>
    request('/settings/', { method: 'PUT', body: JSON.stringify(data) }),

  // Risk / re-entry control (Strategy 6/7/8/9)
  getRiskStatus: (strategyNum) => request(`/strategy${strategyNum}-trade/risk`),
  updateRiskConfig: (strategyNum, cfg) =>
    request(`/strategy${strategyNum}-trade/risk/config`, { method: 'POST', body: JSON.stringify(cfg) }),
  resumeRisk: (strategyNum) =>
    request(`/strategy${strategyNum}-trade/risk/resume`, { method: 'POST' }),
  pauseRisk: (strategyNum) =>
    request(`/strategy${strategyNum}-trade/risk/pause`, { method: 'POST' }),
  resetRiskCounters: (strategyNum) =>
    request(`/strategy${strategyNum}-trade/risk/reset`, { method: 'POST' }),
};

export function useWebSocket(onMessage) {
  const wsRef = useRef(null);
  const cbRef = useRef(onMessage);
  cbRef.current = onMessage;

  const reconnect = useCallback(() => {
    if (wsRef.current && wsRef.current.readyState <= 1) return; // already open/connecting
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
    wsRef.current = ws;

    ws.onmessage = (e) => {
      try {
        const msg = JSON.parse(e.data);
        cbRef.current(msg);
      } catch {}
    };

    ws.onclose = () => {
      setTimeout(reconnect, 3000);
    };
  }, []);

  useEffect(() => {
    reconnect();
    return () => {
      if (wsRef.current) wsRef.current.close();
    };
  }, [reconnect]);

  return wsRef;
}
