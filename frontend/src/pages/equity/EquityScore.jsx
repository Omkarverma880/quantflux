import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity, RefreshCw, Loader2, Plus, Trash2, Power, PlayCircle, PauseCircle,
  Info, TrendingUp, TrendingDown, Minus, AlertTriangle, Eye, EyeOff,
  HelpCircle, ChevronDown, ChevronUp, BookOpen,
} from 'lucide-react';
import { api } from '../../api';

/**
 * Equity X-Ray — per-stock bias score inspired by the OI Lab bias() method,
 * applied to equities. Fully isolated module; nothing else in the app is touched.
 */

const COMPONENT_LABELS = {
  delivery_surge: 'Delivery surge',
  institutional_footprint: 'Institutional footprint',
  rvol: 'Relative volume',
  trend_stack: 'Trend stack (EMA20/50)',
  alpha_vs_nifty: 'Alpha vs NIFTY',
  range_position: 'Range position',
  orderbook_imbalance: 'Order-book imbalance',
};

const labelClass = (label) => {
  switch (label) {
    case 'Strong Bullish': return 'bg-emerald-600/25 text-emerald-200 border-emerald-500/50';
    case 'Bullish':        return 'bg-emerald-600/15 text-emerald-300 border-emerald-500/30';
    case 'Neutral':        return 'bg-gray-600/20 text-gray-300 border-gray-500/30';
    case 'Bearish':        return 'bg-red-600/15 text-red-300 border-red-500/30';
    case 'Strong Bearish': return 'bg-red-600/25 text-red-200 border-red-500/50';
    default:               return 'bg-amber-600/15 text-amber-300 border-amber-500/30';
  }
};

const scoreColour = (s) => {
  if (s == null) return 'text-gray-500';
  if (s >=  35) return 'text-emerald-300';
  if (s >=  12) return 'text-emerald-400';
  if (s >  -12) return 'text-gray-300';
  if (s >  -35) return 'text-red-400';
  return 'text-red-300';
};

const pctFmt = (v) => (v == null ? '—' : `${v > 0 ? '+' : ''}${Number(v).toFixed(2)}%`);
const priceFmt = (v) => (v == null ? '—' : `₹${Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

export default function EquityScore() {
  const [meta, setMeta] = useState(null);
  const [cfg, setCfg] = useState(null);
  const [rows, setRows] = useState([]);
  const [marketOpen, setMarketOpen] = useState(false);
  const [tradingDate, setTradingDate] = useState('');
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [expanded, setExpanded] = useState(null);           // symbol whose breakdown is open
  const [adding, setAdding] = useState(false);
  const [symInput, setSymInput] = useState('');
  const [exchInput, setExchInput] = useState('NSE');
  const [nameInput, setNameInput] = useState('');
  // Help drawer — always starts closed. Opens via the "Manual" button in the header.
  // Esc closes it, backdrop click closes it.
  const [helpOpen, setHelpOpen] = useState(false);
  useEffect(() => {
    if (!helpOpen) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setHelpOpen(false); };
    window.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [helpOpen]);
  const pollRef = useRef(null);

  const flash = (m) => { setMsg(m); setTimeout(() => setMsg(''), 2200); };
  const fail = (m) => { setErr(m); setTimeout(() => setErr(''), 4500); };

  const loadLatest = useCallback(async () => {
    try {
      const r = await api.eqxLatest();
      if (r.status === 'ok') {
        setRows(r.rows || []);
        setMarketOpen(!!r.market_open);
        setTradingDate(r.trading_date || '');
      }
    } catch (e) {
      // network blips are quiet
    }
  }, []);

  const loadAll = useCallback(async () => {
    setBusy(true);
    try {
      const [m, l] = await Promise.all([api.eqxMeta(), api.eqxLatest()]);
      if (m.status === 'ok') {
        setMeta(m);
        setCfg(m.config);
      }
      if (l.status === 'ok') {
        setRows(l.rows || []);
        setMarketOpen(!!l.market_open);
        setTradingDate(l.trading_date || '');
      }
    } catch (e) {
      fail(e.message || 'Failed to load');
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => { loadAll(); }, [loadAll]);

  // Live-poll every 30s so the board breathes between forced refreshes
  useEffect(() => {
    if (pollRef.current) clearInterval(pollRef.current);
    pollRef.current = setInterval(loadLatest, 30000);
    return () => { if (pollRef.current) clearInterval(pollRef.current); };
  }, [loadLatest]);

  const tickNow = async () => {
    setRefreshing(true);
    try {
      await api.eqxTickNow();
      await loadLatest();
      flash('Refreshed');
    } catch (e) {
      fail(e.message || 'Refresh failed');
    } finally {
      setRefreshing(false);
    }
  };

  const toggleRunning = async () => {
    if (!cfg) return;
    try {
      const r = await api.eqxConfigSave({ running: !cfg.running });
      if (r.status === 'ok') {
        setCfg(r.config);
        flash(r.config.running ? 'Engine started' : 'Engine paused');
      }
    } catch (e) { fail(e.message); }
  };

  const changeCadence = async (newVal) => {
    if (!cfg) return;
    try {
      const r = await api.eqxConfigSave({ cadence_s: Number(newVal) });
      if (r.status === 'ok') setCfg(r.config);
    } catch (e) { fail(e.message); }
  };

  const addSymbol = async () => {
    const sym = (symInput || '').trim().toUpperCase();
    if (!sym) { fail('Enter a symbol'); return; }
    setAdding(true);
    try {
      await api.eqxWatchAdd({ symbol: sym, exchange: exchInput || 'NSE',
                              display_name: nameInput || null });
      setSymInput(''); setNameInput('');
      flash(`${sym} added`);
      await loadLatest();
    } catch (e) {
      fail(e?.response?.data?.detail || e.message || 'Add failed');
    } finally {
      setAdding(false);
    }
  };

  const removeSymbol = async (row) => {
    if (!row.id && row.id !== 0) {
      // placeholder row (no tick yet) — look it up by symbol via watchlist
      try {
        const wl = await api.eqxWatchlist();
        const match = (wl.rows || []).find((w) => w.symbol === row.symbol
                                                 && w.exchange === (row.exchange || 'NSE'));
        if (match) {
          await api.eqxWatchDelete(match.id);
          flash(`${row.symbol} removed`);
          await loadLatest();
        }
      } catch (e) { fail(e.message); }
      return;
    }
  };

  const [watchlist, setWatchlist] = useState([]);
  const refreshWatchlist = useCallback(async () => {
    try {
      const r = await api.eqxWatchlist();
      if (r.status === 'ok') setWatchlist(r.rows || []);
    } catch (e) { /* quiet */ }
  }, []);
  useEffect(() => { refreshWatchlist(); }, [refreshWatchlist, rows.length]);

  const removeByWatchlistId = async (id, sym) => {
    try {
      await api.eqxWatchDelete(id);
      flash(`${sym} removed`);
      await Promise.all([loadLatest(), refreshWatchlist()]);
    } catch (e) { fail(e.message); }
  };

  const toggleWatchlistEntry = async (id, enabled) => {
    try {
      await api.eqxWatchToggle(id, !enabled);
      await Promise.all([loadLatest(), refreshWatchlist()]);
    } catch (e) { fail(e.message); }
  };

  const sortedRows = useMemo(() => {
    const copy = rows.slice();
    copy.sort((a, b) => {
      // bullish → bearish, nulls last
      const av = a.score == null ? -999 : a.score;
      const bv = b.score == null ? -999 : b.score;
      return bv - av;
    });
    return copy;
  }, [rows]);

  const tally = useMemo(() => {
    const t = { bull: 0, neutral: 0, bear: 0, unavail: 0 };
    for (const r of rows) {
      if (r.score == null) t.unavail += 1;
      else if (r.score >=  12) t.bull += 1;
      else if (r.score <= -12) t.bear += 1;
      else t.neutral += 1;
    }
    return t;
  }, [rows]);

  return (
    <div className="p-6 max-w-[1400px] mx-auto space-y-4">
      {/* ── header ──────────────────────────────────── */}
      <div className="flex items-start gap-3 pb-3 border-b border-surface-3">
        <Activity className="w-7 h-7 text-brand-400 mt-1" />
        <div className="flex-1">
          <h1 className="text-2xl font-bold text-gray-100">Equity X-Ray</h1>
          <p className="text-sm text-gray-400">
            Per-stock bias score · same method as the OI Lab bias(), applied to equities. Reads price,
            volume, delivery and institutional-flow data the app already fetches. Watchlist is yours.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className={`text-[11px] px-2 py-1 rounded-full border ${marketOpen
            ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
            : 'bg-red-500/15 text-red-300 border-red-500/40'}`}>
            {marketOpen ? '● Market Open' : '● Market Closed'}
          </span>
          <button
            onClick={() => setHelpOpen(true)}
            className="btn-secondary !py-1.5 !px-3 text-xs flex items-center gap-1.5"
            title="Open the manual"
          >
            <HelpCircle className="w-3.5 h-3.5" />
            Manual
          </button>
          <button
            onClick={tickNow}
            disabled={refreshing || busy}
            className="btn-secondary !py-1.5 !px-3 text-xs flex items-center gap-1.5"
          >
            {refreshing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
            Refresh now
          </button>
        </div>
      </div>

      {/* ── manual drawer (right-side, opens on demand only) ─ */}
      <HelpDrawer open={helpOpen} onClose={() => setHelpOpen(false)} />

      {err && (
        <div className="flex items-center gap-2 text-red-300 text-sm bg-red-500/10 border border-red-500/30 px-3 py-2 rounded">
          <AlertTriangle className="w-4 h-4" /> {err}
        </div>
      )}
      {msg && (
        <div className="text-emerald-300 text-sm bg-emerald-500/10 border border-emerald-500/30 px-3 py-2 rounded">
          {msg}
        </div>
      )}

      {/* ── control bar ─────────────────────────────── */}
      {cfg && (
        <div className="card p-4 flex flex-wrap items-center gap-4">
          <button
            onClick={toggleRunning}
            className={`flex items-center gap-2 px-3 py-1.5 rounded-md text-sm font-semibold border ${
              cfg.running
                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40 hover:bg-emerald-500/25'
                : 'bg-gray-700 text-gray-300 border-surface-3 hover:bg-surface-3'}`}
          >
            {cfg.running ? <PauseCircle className="w-4 h-4" /> : <PlayCircle className="w-4 h-4" />}
            {cfg.running ? 'Engine running' : 'Engine paused'}
          </button>

          <div className="flex items-center gap-2">
            <span className="text-xs text-gray-500">Cadence</span>
            <select
              value={cfg.cadence_s}
              onChange={(e) => changeCadence(e.target.value)}
              className="input-field !py-1 !px-2 text-sm"
            >
              <option value="60">1 minute</option>
              <option value="120">2 minutes</option>
              <option value="300">5 minutes</option>
              <option value="600">10 minutes</option>
            </select>
          </div>

          <div className="flex items-center gap-4 ml-auto text-xs">
            <span className="text-emerald-400">● Bullish: {tally.bull}</span>
            <span className="text-gray-400">● Neutral: {tally.neutral}</span>
            <span className="text-red-400">● Bearish: {tally.bear}</span>
            {tally.unavail > 0 && (
              <span className="text-amber-400">● No data: {tally.unavail}</span>
            )}
          </div>
        </div>
      )}

      {/* ── watchlist editor ────────────────────────── */}
      <div className="card p-4">
        <div className="flex items-center justify-between mb-3">
          <h3 className="font-semibold text-gray-200">Watchlist</h3>
          <span className="text-[11px] text-gray-500">{watchlist.length} symbol(s)</span>
        </div>
        <div className="flex flex-wrap gap-2 mb-3">
          <input
            value={symInput}
            onChange={(e) => setSymInput(e.target.value.toUpperCase())}
            placeholder="Symbol (e.g. RELIANCE)"
            className="input-field !py-1.5 text-sm w-48"
            onKeyDown={(e) => { if (e.key === 'Enter') addSymbol(); }}
          />
          <select
            value={exchInput}
            onChange={(e) => setExchInput(e.target.value)}
            className="input-field !py-1.5 text-sm w-24"
          >
            <option value="NSE">NSE</option>
            <option value="BSE">BSE</option>
          </select>
          <input
            value={nameInput}
            onChange={(e) => setNameInput(e.target.value)}
            placeholder="Friendly name (optional)"
            className="input-field !py-1.5 text-sm flex-1 min-w-[180px]"
            onKeyDown={(e) => { if (e.key === 'Enter') addSymbol(); }}
          />
          <button
            onClick={addSymbol}
            disabled={adding || !symInput}
            className="btn-primary !py-1.5 !px-3 text-sm flex items-center gap-1.5"
          >
            {adding ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
            Add
          </button>
        </div>
        {watchlist.length === 0 ? (
          <p className="text-xs text-gray-500 italic">No symbols yet. Add up to ~15 for a focused desk, or more for a screener.</p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {watchlist.map((w) => (
              <span key={w.id}
                    className={`inline-flex items-center gap-1.5 text-xs px-2 py-1 rounded border ${
                      w.enabled
                        ? 'bg-surface-2 border-surface-3 text-gray-200'
                        : 'bg-surface-1 border-surface-3 text-gray-500 line-through'
                    }`}>
                <span className="font-mono">{w.symbol}</span>
                {w.display_name && <span className="text-gray-500">· {w.display_name}</span>}
                <button
                  title={w.enabled ? 'Disable' : 'Enable'}
                  onClick={() => toggleWatchlistEntry(w.id, w.enabled)}
                  className="hover:text-brand-400"
                >
                  {w.enabled ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                </button>
                <button
                  title="Remove"
                  onClick={() => removeByWatchlistId(w.id, w.symbol)}
                  className="hover:text-red-400"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </span>
            ))}
          </div>
        )}
      </div>

      {/* ── score board ────────────────────────────── */}
      <div className="card p-4">
        <div className="flex items-center justify-between mb-3">
          <h3 className="font-semibold text-gray-200">
            Score board
            {tradingDate && <span className="text-xs text-gray-500 ml-2 font-mono">· {tradingDate}</span>}
          </h3>
          <span className="text-[11px] text-gray-500">Sorted bullish → bearish</span>
        </div>
        {busy ? (
          <div className="flex items-center justify-center py-8 text-gray-500">
            <Loader2 className="w-5 h-5 animate-spin mr-2" /> Loading…
          </div>
        ) : sortedRows.length === 0 ? (
          <p className="text-sm text-gray-500 italic py-6 text-center">
            Add a symbol above to see its score. The engine ticks every {cfg?.cadence_s ?? 60}s during market hours.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-[11px] text-gray-500 uppercase tracking-wider border-b border-surface-3">
                <tr>
                  <th className="text-left py-2 px-2">Symbol</th>
                  <th className="text-left py-2 px-2">Signal</th>
                  <th className="text-right py-2 px-2">Score</th>
                  <th className="text-right py-2 px-2">Last price</th>
                  <th className="text-right py-2 px-2">Day %</th>
                  <th className="text-right py-2 px-2">Minute</th>
                  <th className="text-center py-2 px-2">Trend</th>
                  <th className="text-center py-2 px-2"></th>
                </tr>
              </thead>
              <tbody>
                {sortedRows.map((r) => {
                  const isOpen = expanded === r.symbol;
                  return (
                    <React.Fragment key={`${r.exchange}:${r.symbol}`}>
                      <tr className="border-b border-surface-3/50 hover:bg-surface-2/40">
                        <td className="py-2 px-2">
                          <div className="flex items-center gap-2">
                            <span className="font-mono font-semibold text-gray-100">{r.symbol}</span>
                            {r.stale && r.trading_date && (
                              <span className="text-[9.5px] px-1.5 py-px rounded border bg-amber-500/10 border-amber-500/40 text-amber-300"
                                    title={`Last available score was from ${r.trading_date}. New scores will arrive on the next trading day.`}>
                                as of {r.trading_date}
                              </span>
                            )}
                          </div>
                          {r.display_name && <div className="text-[11px] text-gray-500">{r.display_name}</div>}
                        </td>
                        <td className="py-2 px-2">
                          <span className={`text-[11px] px-2 py-0.5 rounded border ${labelClass(r.label)}`}>
                            {r.label || 'Unavailable'}
                          </span>
                        </td>
                        <td className={`py-2 px-2 text-right font-mono font-bold text-lg ${scoreColour(r.score)}`}>
                          {r.score == null ? '—' : (r.score > 0 ? `+${r.score}` : r.score)}
                        </td>
                        <td className="py-2 px-2 text-right font-mono text-gray-200">{priceFmt(r.last_price)}</td>
                        <td className={`py-2 px-2 text-right font-mono ${
                          r.day_change_pct == null ? 'text-gray-500'
                            : r.day_change_pct > 0 ? 'text-emerald-400'
                            : r.day_change_pct < 0 ? 'text-red-400' : 'text-gray-300'
                        }`}>
                          {pctFmt(r.day_change_pct)}
                        </td>
                        <td className="py-2 px-2 text-right text-xs text-gray-500 font-mono">
                          {r.minute == null ? '—'
                            : `${Math.floor(r.minute / 60).toString().padStart(2, '0')}:${(r.minute % 60).toString().padStart(2, '0')}`}
                        </td>
                        <td className="py-2 px-2 text-center">
                          {r.day_change_pct == null ? <Minus className="w-4 h-4 text-gray-500 inline" />
                            : r.day_change_pct > 0 ? <TrendingUp className="w-4 h-4 text-emerald-400 inline" />
                            : r.day_change_pct < 0 ? <TrendingDown className="w-4 h-4 text-red-400 inline" />
                            : <Minus className="w-4 h-4 text-gray-500 inline" />}
                        </td>
                        <td className="py-2 px-2 text-center">
                          <button
                            onClick={() => setExpanded(isOpen ? null : r.symbol)}
                            className="text-xs text-brand-400 hover:text-brand-300"
                          >
                            {isOpen ? 'Hide' : 'Why?'}
                          </button>
                        </td>
                      </tr>
                      {isOpen && (
                        <tr className="bg-surface-1/60">
                          <td colSpan={8} className="px-4 py-3">
                            <ComponentBreakdown components={r.components} />
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* ── footnote ───────────────────────────────── */}
      <div className="text-[11px] text-gray-600 flex items-start gap-2">
        <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" />
        <p>
          The score ranges from −100 to +100. ≥ +35 Strong Bullish, ≥ +12 Bullish, ±12 Neutral, ≤ −12 Bearish,
          ≤ −35 Strong Bearish. It measures <em>positioning pressure right now</em> (delivery, rvol, trend, alpha,
          range, order book, institutional footprint), not a direction forecast. Use it as a ranking or filter,
          paired with your own levels and setup — never as a standalone buy/sell signal.
        </p>
      </div>
    </div>
  );
}

function HelpDrawer({ open, onClose }) {
  const [expanded, setExpanded] = useState({
    what: true, read: false, components: false, how: false, notes: false, limits: false,
  });
  const toggle = (k) => setExpanded((o) => ({ ...o, [k]: !o[k] }));
  const Section = ({ k, title, children }) => (
    <div className="border border-surface-3 rounded-md overflow-hidden">
      <button onClick={() => toggle(k)}
              className="w-full flex items-center justify-between px-3 py-2 bg-surface-2 hover:bg-surface-3 text-sm font-semibold text-gray-200 transition-colors">
        <span>{title}</span>
        {expanded[k] ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
      </button>
      {expanded[k] && <div className="px-4 py-3 text-xs text-gray-300 leading-relaxed">{children}</div>}
    </div>
  );
  const COMPS = [
    { k: 'delivery_surge', w: 0.20, title: 'Delivery surge',
      body: "Today's delivery % compared to the stock's own 20-day median. Delivery is the share of volume that settled rather than squared off intraday, so a surge above the stock's norm = real conviction. The only daily per-stock figure NSE publishes that speaks to intent. Shared with the FII_DII Activity Watcher's delivery cache — no extra fetch." },
    { k: 'institutional_footprint', w: 0.20, title: 'Institutional footprint',
      body: '+1 if the stock is on an FII / MF "raised holding" list, −1 if on a "cut holding" list, else dropped. These lists are published on a quarterly cadence — this is a slow-moving bias term that the fast components rotate around.' },
    { k: 'rvol', w: 0.15, title: 'Relative volume (rvol)',
      body: "Today's volume divided by the 20-day average, signed by today's price change direction. Heavy volume on an up day = buyers in control; heavy volume on a down day = sellers in control." },
    { k: 'trend_stack', w: 0.15, title: 'Trend stack (EMA 20 / 50)',
      body: '+1 when close > EMA20 > EMA50 (a clean bull stack), −1 when close < EMA20 < EMA50 (clean bear), 0 when mixed. The simplest possible trend read, computed from the daily cache so it costs nothing per minute.' },
    { k: 'alpha_vs_nifty', w: 0.10, title: 'Alpha vs NIFTY',
      body: "Today's return minus (beta × NIFTY return). Positive alpha on a flat/down market day = relative strength, which often precedes follow-through. Beta is estimated from a 60-day daily regression." },
    { k: 'range_position', w: 0.10, title: 'Range position',
      body: "Where the price sits in today's high–low range. −1 at the low, +1 at the high, 0 at the midpoint. A stock closing at the top of its daily range is bullish; stuck at the bottom is bearish." },
    { k: 'orderbook_imbalance', w: 0.10, title: 'Order-book imbalance',
      body: '(bid − ask) ÷ (bid + ask) over the first 5 depth levels. Who is leaning harder on the book right now. This is the only live-hours-only component — it drops out and reweights after close.' },
  ];
  // Fixed overlay. Backdrop click + Escape (wired in parent) close it.
  return (
    <div
      className={`fixed inset-0 z-50 transition-opacity duration-200 ${
        open ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'}`}
      aria-hidden={!open}
    >
      {/* Backdrop */}
      <div
        onClick={onClose}
        className="absolute inset-0 bg-black/60 backdrop-blur-sm"
      />
      {/* Drawer */}
      <aside
        className={`absolute right-0 top-0 h-full w-full sm:w-[520px] max-w-[94vw]
                    bg-surface-1 border-l border-surface-3 shadow-[0_0_40px_rgba(0,0,0,0.6)]
                    flex flex-col transform transition-transform duration-250 ease-out
                    ${open ? 'translate-x-0' : 'translate-x-full'}`}
        role="dialog"
        aria-modal="true"
        aria-label="Equity X-Ray manual"
      >
        {/* Drawer header */}
        <div className="flex items-center justify-between px-5 py-3 border-b border-surface-3 bg-gradient-to-r from-brand-500/10 to-transparent">
          <div className="flex items-center gap-2">
            <BookOpen className="w-5 h-5 text-brand-400" />
            <h3 className="font-semibold text-gray-100">Equity X-Ray — manual</h3>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded hover:bg-surface-3 text-gray-400 hover:text-white transition-colors"
            title="Close (Esc)"
            aria-label="Close manual"
          >
            <svg xmlns="http://www.w3.org/2000/svg" className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
        {/* Scrollable body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-2">
          <Section k="what" title="What this scorer is (and what it is NOT)">
            <p className="mb-2"><strong>What it is:</strong> a single number per stock, from −100 to +100, that summarises seven independent signals of buying / selling pressure. The method is the same as the OI Lab's bias score — bounded, signed, weighted, averaged over whatever data is available.</p>
            <p className="mb-2"><strong>What it is NOT:</strong> a buy / sell signal. Treat it as a <em>weather report</em>. A +40 says "the setup is strongly bullish right now across delivery, volume, trend, alpha, range and the book" — not "the stock will close up tomorrow."</p>
            <p className="mb-0"><strong>Isolation:</strong> this module reads broker quotes and institutional data that the app already fetches, and writes only its own tables. Nothing in OI Lab, Scalper, Auto Trade, Gap+Score+ORB or any other strategy is affected.</p>
          </Section>
          <Section k="read" title="How to read the score & label">
            <div className="grid grid-cols-5 gap-1 mb-2 text-center text-[10px] font-bold text-white">
              <div className="py-1.5 rounded bg-red-800/70">Strong<br/>Bearish<br/>≤ −35</div>
              <div className="py-1.5 rounded bg-amber-800/70">Bearish<br/>−35 … −12</div>
              <div className="py-1.5 rounded bg-gray-700">Neutral<br/>−12 … +12</div>
              <div className="py-1.5 rounded bg-emerald-800/70">Bullish<br/>+12 … +35</div>
              <div className="py-1.5 rounded bg-emerald-900/80">Strong<br/>Bullish<br/>≥ +35</div>
            </div>
            <p>Thresholds match the OI Lab bias score, so one mental model covers both scorers. A score only exists when at least one component had data; if everything was missing, you'll see "Unavailable" instead of a number — never a false zero.</p>
          </Section>
          <Section k="components" title="The seven components">
            <div className="space-y-1.5">
              {COMPS.map((c) => (
                <details key={c.k} className="bg-surface-2 border border-surface-3 rounded px-3 py-2">
                  <summary className="cursor-pointer flex items-center justify-between text-gray-200">
                    <span><strong>{c.title}</strong></span>
                    <span className="text-[10px] text-gray-500">weight {c.w.toFixed(2)}</span>
                  </summary>
                  <p className="mt-2 text-gray-400 text-[12px]">{c.body}</p>
                </details>
              ))}
            </div>
            <p className="mt-3 text-[11px] text-gray-500">
              Components whose inputs are missing (no 20-day history yet, delivery not fetched, market closed → no book)
              <em> skip cleanly</em>. The score is then averaged over the present weights only — never zero-filled.
            </p>
          </Section>
          <Section k="how" title="How to use it in a trade decision">
            <ol className="list-decimal ml-4 space-y-1.5">
              <li><strong>Rank:</strong> sort your watchlist by score. The top 3 names are where pressure is most aligned bullish right now; investigate those first with your own chart + levels.</li>
              <li><strong>Filter:</strong> only take your usual bullish setups on names with score ≥ +12; only shorts on ≤ −12. The score becomes a regime filter.</li>
              <li><strong>Spot divergence:</strong> a score climbing all day on a name that hasn't moved yet is unusual. Falling score on a stock still going up is a warning.</li>
              <li><strong>Click "Why?"</strong> on any row to see the component breakdown. The bar chart shows which signal is pushing the number which way.</li>
            </ol>
          </Section>
          <Section k="notes" title="When scores appear (market hours, weekends, holidays)">
            <ul className="list-disc ml-4 space-y-1.5">
              <li><strong>Market hours (9:15–15:30 IST, Mon–Fri):</strong> the engine ticks every 60 s (or your chosen cadence). Scores update live.</li>
              <li><strong>After close, same day:</strong> the engine ticks every 15 min so delivery data (NSE publishes bhavcopy in the evening) and last-known prices flow into a fresh EOD score.</li>
              <li><strong>Weekends / market holidays:</strong> no fresh data; the board shows the most recent score for each symbol, stamped <span className="font-mono text-amber-300">as of &lt;date&gt;</span> so freshness is always clear.</li>
              <li><strong>Order-book imbalance</strong> is the only live-hours-only component. Outside market hours it is skipped and the score reweights over the remaining six.</li>
            </ul>
          </Section>
          <Section k="limits" title="Limits & honest caveats">
            <ul className="list-disc ml-4 space-y-1.5">
              <li><strong>Needs 20 trading days of history</strong> per symbol before the EMA / rvol / beta components produce a value. Fresh additions may show "no data" on several components for the first week.</li>
              <li><strong>Delivery data lags:</strong> NSE publishes the bhavcopy after close, so delivery-based figures firm up only in the evening.</li>
              <li><strong>Institutional lists are quarterly</strong> in cadence — this component is a slow bias, not a fast signal.</li>
              <li><strong>The score is not predictive on its own.</strong> Pair with your own setup, levels, and risk management. Never size a trade purely from the number.</li>
            </ul>
          </Section>
        </div>
        {/* Drawer footer */}
        <div className="px-5 py-3 border-t border-surface-3 flex items-center justify-between text-[11px] text-gray-500">
          <span>Press <kbd className="px-1.5 py-0.5 rounded bg-surface-2 border border-surface-3 text-gray-300 font-mono">Esc</kbd> to close</span>
          <button onClick={onClose} className="btn-secondary !py-1 !px-3 text-xs">Done</button>
        </div>
      </aside>
    </div>
  );
}

function ComponentBreakdown({ components }) {
  if (!components || components.length === 0) {
    return <div className="text-xs text-gray-500 italic">No breakdown available yet.</div>;
  }
  return (
    <div className="space-y-1.5">
      <div className="text-[11px] text-gray-500 uppercase tracking-wider mb-2">Component breakdown</div>
      {components.map((c) => {
        const isSkipped = c.skipped;
        const v = c.value;
        const barWidth = v == null ? 0 : Math.abs(v) * 50;   // 50% is the max half-bar
        const barColour = v == null ? 'bg-gray-600'
          : v > 0 ? 'bg-emerald-500/60' : 'bg-red-500/60';
        const barAlign = v != null && v < 0 ? 'right' : 'left';
        return (
          <div key={c.name} className={`flex items-center gap-3 text-xs ${isSkipped ? 'opacity-40' : ''}`}>
            <div className="w-56 text-gray-300">{COMPONENT_LABELS[c.name] || c.name}</div>
            <div className="flex-1 flex items-center">
              <div className="w-1/2 h-1.5 bg-surface-3/40 relative overflow-hidden" style={{ display: 'flex', justifyContent: 'flex-end' }}>
                {v != null && v < 0 && (
                  <div className={barColour} style={{ width: `${barWidth}%`, height: '100%' }} />
                )}
              </div>
              <div className="w-px h-3 bg-gray-500 mx-0.5"></div>
              <div className="w-1/2 h-1.5 bg-surface-3/40 relative overflow-hidden">
                {v != null && v > 0 && (
                  <div className={barColour} style={{ width: `${barWidth}%`, height: '100%' }} />
                )}
              </div>
            </div>
            <div className="w-20 text-right font-mono">
              {v == null
                ? <span className="text-amber-400 text-[11px]">{c.reason || 'skipped'}</span>
                : <span className={v > 0 ? 'text-emerald-400' : v < 0 ? 'text-red-400' : 'text-gray-400'}>
                    {v > 0 ? '+' : ''}{v.toFixed(2)}
                  </span>}
            </div>
            <div className="w-12 text-right text-[10px] text-gray-500">w {c.weight.toFixed(2)}</div>
          </div>
        );
      })}
    </div>
  );
}
