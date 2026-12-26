import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity, RefreshCw, Loader2, Plus, Trash2, Power, PlayCircle, PauseCircle,
  Info, TrendingUp, TrendingDown, Minus, AlertTriangle, Eye, EyeOff,
  HelpCircle, ChevronDown, ChevronUp, BookOpen, Database, Search,
  Lock, Unlock, Download, KeyRound,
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
  const [xrayModal, setXrayModal] = useState(null);         // row whose X-Ray modal is open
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
  const fastPollRef = useRef(null);         // short-lived aggressive poll after Add
  const [pinPrompt, setPinPrompt] = useState(null);     // {mode:'lock'|'unlock', onSubmit}
  const [activeTab, setActiveTab] = useState('board'); // 'board' | 'tape' | 'auto'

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

  // Fire a short-lived aggressive poll after a symbol is added, so the user
  // doesn't have to click Refresh Now to see the first score. Polls every 2s
  // for up to 30s, stops when that symbol's score comes back.
  const startFastPoll = useCallback((sym) => {
    if (fastPollRef.current) clearInterval(fastPollRef.current);
    const started = Date.now();
    fastPollRef.current = setInterval(async () => {
      try {
        const r = await api.eqxLatest();
        if (r.status === 'ok') {
          setRows(r.rows || []);
          setMarketOpen(!!r.market_open);
          setTradingDate(r.trading_date || '');
          const row = (r.rows || []).find((x) => x.symbol === sym);
          const done = row && (row.score != null || (row.components && row.components.length));
          if (done || Date.now() - started > 30000) {
            clearInterval(fastPollRef.current);
            fastPollRef.current = null;
          }
        }
      } catch { /* quiet */ }
    }, 2000);
  }, []);

  useEffect(() => () => {
    if (fastPollRef.current) clearInterval(fastPollRef.current);
  }, []);

  const addSymbol = async (overrideSymbol) => {
    const sym = ((overrideSymbol ?? symInput) || '').trim().toUpperCase();
    if (!sym) { fail('Enter a symbol'); return; }
    setAdding(true);
    try {
      await api.eqxWatchAdd({ symbol: sym, exchange: exchInput || 'NSE',
                              display_name: nameInput || null });
      setSymInput(''); setNameInput('');
      // Backend triggered a tick on add. Immediately refresh, then start a fast
      // poll in case the first tick lands a second or two later.
      await Promise.all([loadLatest(), refreshWatchlist()]);
      startFastPoll(sym);
      flash(`${sym} added · scoring…`);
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
    } catch (e) {
      const d = e?.response?.data?.detail || e.message;
      fail(d);
    }
  };

  const locked = !!cfg?.watchlist_locked;

  const promptLock = () => {
    setPinPrompt({
      mode: 'lock',
      title: cfg?.has_lock_pin ? 'Re-lock watchlist' : 'Set a PIN and lock the watchlist',
      hint: cfg?.has_lock_pin
        ? 'Enter your existing PIN to lock. Changing the PIN requires an unlock first.'
        : 'Pick a PIN (3–8 digits). You will need it to unlock the watchlist for edits.',
      onSubmit: async (pin) => {
        const r = await api.eqxWatchLock(pin);
        if (r.status === 'ok') {
          setCfg((c) => ({ ...(c || {}), ...(r.config || {}) }));
          flash('Watchlist locked');
          setPinPrompt(null);
        }
      },
    });
  };

  const promptUnlock = () => {
    setPinPrompt({
      mode: 'unlock',
      title: 'Unlock watchlist',
      hint: 'Enter your PIN to unlock. The lock re-enables with one click afterwards.',
      onSubmit: async (pin) => {
        const r = await api.eqxWatchUnlock(pin);
        if (r.status === 'ok') {
          setCfg((c) => ({ ...(c || {}), ...(r.config || {}) }));
          flash('Watchlist unlocked');
          setPinPrompt(null);
        }
      },
    });
  };

  const sortedRows = useMemo(() => {
    // Paused (eye-off) symbols stay VISIBLE on the board but their displayed
    // data is blanked to "Unavailable" — the user wants the card to remain so
    // they can see the symbol slot, without it looking like real data is live.
    // The backend keeps scoring and writing to the bias tape regardless.
    const copy = rows.map((r) => (r.enabled === false
      ? { ...r, score: null, label: 'Unavailable', last_price: null,
          day_change_pct: null, components: [] }
      : r));
    copy.sort((a, b) => {
      const av = a.score == null ? -999 : a.score;
      const bv = b.score == null ? -999 : b.score;
      return bv - av;
    });
    return copy;
  }, [rows]);

  const tally = useMemo(() => {
    const t = { bull: 0, neutral: 0, bear: 0, unavail: 0, paused: 0 };
    for (const r of rows) {
      if (r.enabled === false) { t.paused += 1; continue; }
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
      {xrayModal && (
        <StockXRayModal
          row={rows.find((r) => r.symbol === xrayModal) || null}
          onClose={() => setXrayModal(null)}
        />
      )}
      {pinPrompt && (
        <PinPrompt
          title={pinPrompt.title}
          hint={pinPrompt.hint}
          onCancel={() => setPinPrompt(null)}
          onSubmit={pinPrompt.onSubmit}
        />
      )}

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

      {/* ── tab bar ──────────────────────────────── */}
      <div className="border-b border-surface-3 flex items-center gap-1 overflow-x-auto">
        {[
          ['board', 'Score Board', Activity],
          ['tape',  'Bias Tape',   Database],
          ['auto',  'Auto Trade',  PlayCircle],
        ].map(([k, l, Ic]) => (
          <button
            key={k}
            onClick={() => setActiveTab(k)}
            className={`px-4 py-2 text-sm font-semibold flex items-center gap-2 border-b-2 transition-colors whitespace-nowrap ${
              activeTab === k
                ? 'border-brand-400 text-brand-300'
                : 'border-transparent text-gray-500 hover:text-gray-300'}`}
          >
            <Ic className="w-4 h-4" /> {l}
          </button>
        ))}
      </div>

      {activeTab === 'tape' && <BiasTapeTab rows={rows} tradingDate={tradingDate} />}
      {activeTab === 'auto' && <AutoTradeTab rows={rows} />}

      {activeTab === 'board' && <>
      {/* ── summary stat strip ─────────────────────── */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        <StatTile
          label="Engine"
          value={cfg?.running ? 'Running' : 'Paused'}
          hint={cfg?.running
            ? `every ${marketOpen ? (cfg?.cadence_s || 60) + 's' : Math.round((cfg?.after_close_cadence_s || 900) / 60) + 'm'}`
            : 'Resume below'}
          tone={cfg?.running ? 'ok' : 'off'}
          onClick={toggleRunning}
          clickHint={cfg?.running ? 'Pause' : 'Resume'}
          icon={cfg?.running ? <PlayCircle className="w-4 h-4" /> : <PauseCircle className="w-4 h-4" />}
        />
        <StatTile label="Bullish"  value={tally.bull}    tone="bull" icon={<TrendingUp className="w-4 h-4" />} />
        <StatTile label="Neutral"  value={tally.neutral} tone="neutral" icon={<Minus className="w-4 h-4" />} />
        <StatTile label="Bearish"  value={tally.bear}    tone="bear" icon={<TrendingDown className="w-4 h-4" />} />
        <StatTile label="Awaiting data" value={tally.unavail}
                  tone={tally.unavail ? 'warn' : 'off'} hint={tally.unavail ? 'New symbols need ~5 min' : 'all scored'}
                  icon={<Loader2 className="w-4 h-4" />} />
      </div>

      {/* ── market-closed context banner (when relevant) ─────────── */}
      {!marketOpen && (
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 px-4 py-2.5 flex items-start gap-3">
          <Info className="w-4 h-4 text-amber-400 mt-0.5 shrink-0" />
          <div className="text-xs text-amber-200 leading-relaxed">
            Market is closed. Scores shown use each symbol's <strong>most recent available data</strong> — last-close
            prices, 20-day history, and whatever delivery data NSE has published. New ticks run every 15 minutes
            after close so evening delivery updates flow in automatically. Order-book imbalance is the only
            component that drops out outside market hours (the score reweights over the other six).
          </div>
        </div>
      )}

      {/* ── main workspace: watchlist on the left, score cards on the right ─── */}
      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,300px)_minmax(0,1fr)] gap-4">

        {/* LEFT — watchlist panel. Sticky and height-capped so it never runs
            longer than the viewport, and the symbol list scrolls internally
            if the user ever grows the watchlist beyond what fits. */}
        <div className="card p-3 lg:sticky lg:top-4 h-max min-w-0 overflow-hidden
                        lg:max-h-[calc(100vh-2rem)] flex flex-col">
          <div className="flex items-center gap-2 mb-3 min-w-0">
            <h3 className="font-semibold text-gray-100 flex items-center gap-1.5 text-sm min-w-0 flex-1">
              <Eye className="w-4 h-4 text-brand-400 shrink-0" />
              <span className="truncate">Watchlist</span>
              {locked && (
                <span className="text-[9px] px-1.5 py-0.5 rounded border bg-amber-500/15 border-amber-500/40 text-amber-300 flex items-center gap-0.5 shrink-0">
                  <Lock className="w-2.5 h-2.5" /> LOCKED
                </span>
              )}
            </h3>
            <span className="text-[11px] text-gray-500 shrink-0 tabular-nums">{watchlist.length}</span>
            <button
              onClick={locked ? promptUnlock : promptLock}
              className={`p-1 rounded border transition-colors shrink-0 ${
                locked
                  ? 'bg-amber-500/10 border-amber-500/40 text-amber-300 hover:bg-amber-500/20'
                  : 'bg-surface-2 border-surface-3 text-gray-400 hover:text-brand-400 hover:border-brand-500/40'
              }`}
              title={locked ? 'Unlock (PIN required)' : 'Lock the watchlist with a PIN'}
            >
              {locked ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
            </button>
          </div>

          {locked ? (
            <div className="border border-amber-500/30 bg-amber-500/5 rounded-md px-3 py-2.5 mb-3 text-[11px] text-amber-200 leading-relaxed">
              Watchlist is locked — editing is disabled. Click the lock icon above and enter your PIN to make changes.
            </div>
          ) : (
            <div className="space-y-2 mb-3">
              <SymbolAutocomplete
                value={symInput}
                onChange={setSymInput}
                exchange={exchInput}
                onPick={(pick) => {
                  setSymInput(pick.tradingsymbol);
                  if (pick.name && !nameInput) setNameInput(pick.name);
                }}
                onEnter={() => addSymbol()}
              />
              <div className="flex gap-2">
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
                  placeholder="Note (optional)"
                  className="input-field !py-1.5 text-sm flex-1"
                  onKeyDown={(e) => { if (e.key === 'Enter') addSymbol(); }}
                />
              </div>
              <button
                onClick={() => addSymbol()}
                disabled={adding || !symInput}
                className="btn-primary !py-1.5 !px-3 text-sm flex items-center justify-center gap-1.5 w-full"
              >
                {adding ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
                Add to watchlist
              </button>
            </div>
          )}

          {watchlist.length === 0 ? (
            <div className="text-[11px] text-gray-500 italic border border-dashed border-surface-3 rounded p-3 text-center">
              Empty watchlist. Start with 5–15 names you actively track.
            </div>
          ) : (
            <div className="space-y-1 overflow-y-auto pr-0.5 flex-1 min-h-0">
              {watchlist.map((w) => (
                <div key={w.id}
                     className={`flex items-center gap-1.5 text-xs px-2 py-1 rounded border min-w-0 ${
                       w.enabled
                         ? 'bg-surface-2 border-surface-3 text-gray-200'
                         : 'bg-surface-1/50 border-surface-3 text-gray-500'
                     }`}>
                  <div className="min-w-0 flex-1 overflow-hidden">
                    <div className={`font-mono font-semibold text-[11.5px] truncate ${w.enabled ? '' : 'line-through'}`}
                         title={w.display_name ? `${w.symbol} · ${w.display_name}` : w.symbol}>
                      {w.symbol}
                    </div>
                    {w.display_name && (
                      <div className="text-[9.5px] text-gray-500 truncate leading-tight">{w.display_name}</div>
                    )}
                  </div>
                  <div className="flex items-center gap-0.5 shrink-0">
                    {locked ? (
                      <Lock className="w-3 h-3 text-amber-500/60" />
                    ) : (
                      <>
                        <button
                          title={w.enabled ? 'Pause this symbol' : 'Resume this symbol'}
                          onClick={() => toggleWatchlistEntry(w.id, w.enabled)}
                          className="p-0.5 text-gray-500 hover:text-brand-400"
                        >
                          {w.enabled ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                        </button>
                        <button
                          title="Remove"
                          onClick={() => removeByWatchlistId(w.id, w.symbol)}
                          className="p-0.5 text-gray-500 hover:text-red-400"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="mt-3 pt-3 border-t border-surface-3/60 flex items-center justify-between text-[11px] text-gray-500">
            <span>Cadence (live hrs)</span>
            <select
              value={cfg?.cadence_s || 60}
              onChange={(e) => changeCadence(e.target.value)}
              className="input-field !py-0.5 !px-1.5 text-[11px]"
            >
              <option value="60">1 min</option>
              <option value="120">2 min</option>
              <option value="300">5 min</option>
              <option value="600">10 min</option>
            </select>
          </div>

          {/* Score scale — compact, inline, no extra header noise */}
          <div className="mt-3 pt-3 border-t border-surface-3/60">
            <div className="flex rounded overflow-hidden text-[8.5px] font-bold text-white mb-1">
              <div style={{ width: '18%' }} className="py-0.5 text-center bg-red-900/80"     title="Strong Bearish  ≤ −35">S−</div>
              <div style={{ width: '22%' }} className="py-0.5 text-center bg-amber-900/70"   title="Bearish  −35 … −12">Bear</div>
              <div style={{ width: '20%' }} className="py-0.5 text-center bg-gray-700"       title="Neutral  ±12">·</div>
              <div style={{ width: '22%' }} className="py-0.5 text-center bg-emerald-800/70" title="Bullish  +12 … +35">Bull</div>
              <div style={{ width: '18%' }} className="py-0.5 text-center bg-emerald-900/90" title="Strong Bullish  ≥ +35">S+</div>
            </div>
            <div className="flex justify-between text-[9px] text-gray-500 font-mono px-0.5">
              <span>-100</span><span>-35</span><span>-12</span><span>+12</span><span>+35</span><span>+100</span>
            </div>
          </div>
        </div>

        {/* RIGHT — score cards */}
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="font-semibold text-gray-100 flex items-center gap-2">
              <Activity className="w-4 h-4 text-brand-400" /> Score board
              {tradingDate && (
                <span className="text-[11px] text-gray-500 font-mono">· {tradingDate}</span>
              )}
            </h3>
            <span className="text-[11px] text-gray-500">sorted bullish → bearish</span>
          </div>

          <BreadthStrip rows={sortedRows} />


          {busy ? (
            <div className="card p-8 flex items-center justify-center text-gray-500">
              <Loader2 className="w-5 h-5 animate-spin mr-2" /> Loading…
            </div>
          ) : sortedRows.length === 0 ? (
            <div className="card p-8 text-center">
              <Activity className="w-12 h-12 text-gray-600 mx-auto mb-3" />
              <p className="text-sm text-gray-400 mb-1">No symbols yet</p>
              <p className="text-[11px] text-gray-500">
                Add a stock on the left — its score lands within seconds.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3 items-start">
              {sortedRows.map((r) => (
                <ScoreCard
                  key={`${r.exchange}:${r.symbol}`}
                  row={r}
                  onOpenXRay={() => setXrayModal(r.symbol)}
                />
              ))}
            </div>
          )}

          {/* legend / footnote */}
          <div className="text-[11px] text-gray-600 flex items-start gap-2 pt-1">
            <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <p>
              Score runs −100 → +100 using the same method as the OI Lab bias. Thresholds: ≥ +35 Strong Bullish,
              ≥ +12 Bullish, ±12 Neutral, ≤ −12 Bearish, ≤ −35 Strong Bearish. Click <em>Why?</em> on any card to
              see which of the seven components pushed the number. Open the <em>Manual</em> (top right) for the
              full guide.
            </p>
          </div>
        </div>
      </div>
      </>}
    </div>
  );
}

/* ─────────────────────────── building blocks ─────────────────────────── */

function StatTile({ label, value, hint, tone = 'off', icon, onClick, clickHint }) {
  const tones = {
    ok:      'border-emerald-500/40 bg-emerald-500/5   text-emerald-300',
    bull:    'border-emerald-500/40 bg-emerald-500/5   text-emerald-400',
    bear:    'border-red-500/40     bg-red-500/5       text-red-400',
    neutral: 'border-surface-3      bg-surface-2/50    text-gray-300',
    warn:    'border-amber-500/40   bg-amber-500/5     text-amber-300',
    off:     'border-surface-3      bg-surface-2/40    text-gray-400',
  };
  const Wrap = onClick ? 'button' : 'div';
  return (
    <Wrap
      {...(onClick ? { onClick, type: 'button' } : {})}
      className={`${tones[tone]} border rounded-lg px-3 py-2.5 text-left transition-colors ${onClick ? 'hover:bg-surface-2 cursor-pointer' : ''}`}
      title={clickHint}
    >
      <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider opacity-70">
        {icon}<span>{label}</span>
      </div>
      <div className="mt-1 font-bold text-lg font-mono leading-tight">{value}</div>
      {hint && <div className="text-[10.5px] opacity-70 mt-0.5">{hint}</div>}
    </Wrap>
  );
}

function ScoreCard({ row, onOpenXRay }) {
  const s = row.score;
  const label = row.label;
  const paused = row.enabled === false;
  const delta = row.score_delta_10m;        // Δ last 10 min (velocity)
  const divergent = (                        // price vs score disagree sharply
    s != null && row.day_change_pct != null && (
      (s >= 12  && row.day_change_pct < -0.5) ||
      (s <= -12 && row.day_change_pct >  0.5)
    )
  );
  // Big colour gradient background per label — paused symbols get a muted look
  // regardless of score, so the "paused" state is instantly readable.
  const bgGrad = (() => {
    if (paused)    return 'from-gray-500/5  to-surface-1 border-surface-3/60';
    if (s == null) return 'from-amber-500/10 to-surface-1 border-amber-500/30';
    if (s >=  35)  return 'from-emerald-500/20 to-surface-1 border-emerald-500/40';
    if (s >=  12)  return 'from-emerald-500/10 to-surface-1 border-emerald-500/30';
    if (s >  -12)  return 'from-gray-500/10 to-surface-1 border-surface-3';
    if (s >  -35)  return 'from-red-500/10 to-surface-1 border-red-500/30';
    return 'from-red-500/20 to-surface-1 border-red-500/40';
  })();
  const scoreTxt = s == null ? '—' : (s > 0 ? `+${s}` : s.toString());
  const changeTone = row.day_change_pct == null ? 'text-gray-500'
    : row.day_change_pct > 0 ? 'text-emerald-400'
    : row.day_change_pct < 0 ? 'text-red-400' : 'text-gray-300';
  const skippedReasons = (row.components || []).filter((c) => c.skipped);
  const presentCount = (row.components || []).length - skippedReasons.length;
  return (
    <div className={`bg-gradient-to-br ${bgGrad} border rounded-lg overflow-hidden transition-shadow hover:shadow-lg ${paused ? 'opacity-60' : ''}`}>
      <div className="p-3.5">
        <div className="flex items-start justify-between gap-2 mb-2">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="font-mono font-bold text-gray-100 text-base truncate">{row.symbol}</span>
              <span className="text-[10px] text-gray-500 font-mono">{row.exchange}</span>
              {paused && (
                <span className="text-[9.5px] px-1.5 py-px rounded border bg-gray-500/15 border-gray-500/40 text-gray-300 flex items-center gap-1"
                      title="This symbol is paused — it's hidden from the main view but data is still being collected in the background.">
                  <EyeOff className="w-2.5 h-2.5" /> PAUSED
                </span>
              )}
              {delta != null && Math.abs(delta) >= 1 && (
                <span className={`text-[9.5px] font-mono px-1.5 py-px rounded border flex items-center gap-0.5 ${
                  delta > 0
                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                    : 'bg-red-500/10 border-red-500/30 text-red-300'}`}
                      title={`Score moved ${delta > 0 ? '+' : ''}${delta} points in the last 10 minutes`}>
                  {delta > 0 ? '↑' : '↓'}Δ{delta > 0 ? '+' : ''}{delta}
                </span>
              )}
              {divergent && (
                <span className="text-[9.5px] px-1.5 py-px rounded border bg-amber-500/15 border-amber-500/50 text-amber-200 flex items-center gap-0.5 font-semibold"
                      title={`Divergence: score ${s > 0 ? 'bullish' : 'bearish'} but price ${row.day_change_pct > 0 ? 'up' : 'down'} ${pctFmt(row.day_change_pct)}. The X-Ray's signature setup — positioning disagreeing with price.`}>
                  ⚡ DIV
                </span>
              )}
            </div>
            {row.display_name && <div className="text-[11px] text-gray-500 truncate">{row.display_name}</div>}
          </div>
          <span className={`text-[10.5px] px-2 py-0.5 rounded border shrink-0 ${labelClass(label)}`}>
            {label || 'Unavailable'}
          </span>
        </div>

        <div className="flex items-center justify-between gap-3 mb-1">
          <ScoreGauge score={s} />
          <div className="text-right">
            <div className="font-mono text-sm text-gray-200">{priceFmt(row.last_price)}</div>
            <div className={`font-mono text-xs ${changeTone}`}>{pctFmt(row.day_change_pct)}</div>
          </div>
        </div>

        {/* Mini component mini-bars */}
        {row.components && row.components.length > 0 && (
          <MiniBars components={row.components} />
        )}

        {/* State line */}
        <div className="flex items-center justify-between text-[10.5px] text-gray-500 mt-2.5">
          <span>
            {s == null
              ? (skippedReasons.length
                  ? `No data yet (${skippedReasons.length} components pending)`
                  : 'Awaiting first tick')
              : `${presentCount}/${(row.components || []).length} signals present`}
          </span>
          <button
            onClick={onOpenXRay}
            className="text-brand-400 hover:text-brand-300 font-medium"
          >
            Why?
          </button>
        </div>
      </div>
    </div>
  );
}

function ScoreGauge({ score }) {
  // Semi-circular dial, 160×90 viewport, -100..+100 maps to 180°..0°.
  const W = 170, H = 96, R = 70, CX = W / 2, CY = H - 8;
  const clamped = score == null ? 0 : Math.max(-100, Math.min(100, score));
  // 180° at s=-100, 0° at s=+100 (sweep left→right as score rises)
  const angle = (180 - ((clamped + 100) / 200) * 180) * (Math.PI / 180);
  const nx = CX + R * Math.cos(angle);
  const ny = CY - R * Math.sin(angle);
  // Band arcs (each 36° wide — 5 bands × 36° = 180°)
  const bandPath = (startDeg, endDeg) => {
    const a1 = (180 - startDeg) * (Math.PI / 180);
    const a2 = (180 - endDeg) * (Math.PI / 180);
    const x1 = CX + R * Math.cos(a1), y1 = CY - R * Math.sin(a1);
    const x2 = CX + R * Math.cos(a2), y2 = CY - R * Math.sin(a2);
    const large = Math.abs(endDeg - startDeg) > 180 ? 1 : 0;
    return `M ${x1} ${y1} A ${R} ${R} 0 ${large} 1 ${x2} ${y2}`;
  };
  const bands = [
    [0,    36,  '#7f1d1d'],   // strong bear
    [36,   77,  '#b45309'],   // bear       (−100..−12 maps to 0..88°; break at ±35→36°)
    [77,   103, '#4b5563'],   // neutral
    [103,  144, '#047857'],   // bull
    [144,  180, '#064e3b'],   // strong bull
  ];
  const txtColour = score == null ? '#94a3b8'
    : score >=  35 ? '#6ee7b7'
    : score >=  12 ? '#34d399'
    : score >  -12 ? '#e5e7eb'
    : score >  -35 ? '#f87171'
    : '#fca5a5';
  return (
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} className="shrink-0">
      {bands.map(([s0, s1, fill], i) => (
        <path key={i} d={bandPath(s0, s1)} stroke={fill} strokeWidth="11"
              fill="none" strokeLinecap="butt" opacity="0.85" />
      ))}
      {/* Needle */}
      <line x1={CX} y1={CY} x2={nx} y2={ny}
            stroke={txtColour} strokeWidth="2.5" strokeLinecap="round" />
      <circle cx={CX} cy={CY} r="4" fill={txtColour} />
      {/* Big score text */}
      <text x={CX} y={CY - 24} textAnchor="middle"
            fill={txtColour} style={{ fontFamily: 'ui-monospace, monospace',
                                       fontWeight: 900, fontSize: '22px' }}>
        {score == null ? '—' : (score > 0 ? `+${score}` : score.toString())}
      </text>
      {/* Scale ticks */}
      <text x="12"  y={CY} fill="#64748b" style={{ fontSize: '9px' }}>-100</text>
      <text x={W - 20} y={CY} fill="#64748b" style={{ fontSize: '9px' }}>+100</text>
    </svg>
  );
}

function SymbolAutocomplete({ value, onChange, exchange = 'NSE', onPick, onEnter }) {
  const [sugs, setSugs] = useState([]);
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(-1);
  const [loading, setLoading] = useState(false);
  const debounceRef = useRef(null);
  const boxRef = useRef(null);

  // Debounced search
  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    const q = (value || '').trim();
    if (q.length < 1) { setSugs([]); setOpen(false); return; }
    debounceRef.current = setTimeout(async () => {
      setLoading(true);
      try {
        const r = await api.eqxSearch(q, exchange, 12);
        if (r.status === 'ok') {
          setSugs(r.matches || []);
          setOpen(true);
          setHighlight(-1);
        }
      } catch { /* quiet */ }
      finally { setLoading(false); }
    }, 180);
    return () => debounceRef.current && clearTimeout(debounceRef.current);
  }, [value, exchange]);

  // Close on outside click
  useEffect(() => {
    const onDoc = (e) => {
      if (boxRef.current && !boxRef.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);

  const pick = (s) => {
    onChange(s.tradingsymbol);
    onPick && onPick(s);
    setOpen(false);
  };

  const onKeyDown = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setHighlight((h) => Math.min(sugs.length - 1, h + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHighlight((h) => Math.max(-1, h - 1)); }
    else if (e.key === 'Enter') {
      if (open && highlight >= 0 && sugs[highlight]) { e.preventDefault(); pick(sugs[highlight]); }
      else { onEnter && onEnter(); }
    } else if (e.key === 'Escape') { setOpen(false); }
  };

  return (
    <div ref={boxRef} className="relative">
      <div className="relative">
        <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-500 pointer-events-none" />
        <input
          value={value}
          onChange={(e) => onChange(e.target.value.toUpperCase())}
          onKeyDown={onKeyDown}
          onFocus={() => { if (sugs.length) setOpen(true); }}
          placeholder="Symbol or company — e.g. RELIANCE or Infosys"
          className="input-field !pl-8 !py-1.5 text-sm w-full"
          autoComplete="off"
          spellCheck={false}
        />
        {loading && <Loader2 className="absolute right-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 animate-spin text-gray-500" />}
      </div>
      {open && sugs.length > 0 && (
        <div className="absolute z-20 mt-1 w-full max-h-64 overflow-y-auto bg-surface-1 border border-surface-3 rounded-md shadow-xl">
          {sugs.map((s, i) => (
            <button
              key={`${s.exchange}:${s.tradingsymbol}:${s.token}`}
              type="button"
              onClick={() => pick(s)}
              onMouseEnter={() => setHighlight(i)}
              className={`w-full text-left px-3 py-1.5 text-xs flex items-center gap-2 ${
                i === highlight ? 'bg-brand-500/15 text-brand-200'
                                : 'hover:bg-surface-2 text-gray-200'}`}
            >
              <span className="font-mono font-semibold text-white">{s.tradingsymbol}</span>
              {s.name && <span className="text-gray-500 truncate flex-1">{s.name}</span>}
              <span className="text-[9.5px] text-gray-600">{s.exchange}</span>
            </button>
          ))}
        </div>
      )}
      {open && sugs.length === 0 && !loading && (value || '').length >= 1 && (
        <div className="absolute z-20 mt-1 w-full bg-surface-1 border border-surface-3 rounded-md px-3 py-2 text-[11px] text-gray-500">
          No matches. Broker may not be connected, or try a longer prefix.
        </div>
      )}
    </div>
  );
}

const TAPE_TIMEFRAMES = [[1, '1 min'], [5, '5 min'], [15, '15 min'], [30, '30 min'], [60, '1 hour']];
const todayIso = () => new Date().toISOString().slice(0, 10);
const daysAgoIso = (n) => {
  const d = new Date(); d.setDate(d.getDate() - n);
  return d.toISOString().slice(0, 10);
};

function TapeDrawer({ open, onClose, rows }) {
  const [stats, setStats] = useState(null);
  const [selectedSym, setSelectedSym] = useState('');
  const [tf, setTf] = useState(1);
  const [dateFrom, setDateFrom] = useState(todayIso());
  const [dateTo, setDateTo] = useState(todayIso());
  const [series, setSeries] = useState(null);
  const [availableDates, setAvailableDates] = useState([]);
  const [loading, setLoading] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [view, setView] = useState('chart');  // 'chart' | 'table'
  const [pickOpen, setPickOpen] = useState(false);
  const [pickedSyms, setPickedSyms] = useState(() => new Set());

  const refreshStats = useCallback(async () => {
    try {
      const r = await api.eqxTapeStats();
      if (r.status === 'ok') setStats(r);
    } catch { /* quiet */ }
  }, []);

  // When opened: load stats + pick a sensible default symbol
  useEffect(() => {
    if (!open) return;
    refreshStats();
    if (!selectedSym && rows.length) setSelectedSym(rows[0].symbol);
  }, [open, rows, refreshStats, selectedSym]);

  // Symbol changes → fetch available dates for that symbol
  useEffect(() => {
    if (!open || !selectedSym) return undefined;
    api.eqxTapeDates(selectedSym).then((r) => {
      if (r.status === 'ok') setAvailableDates(r.dates || []);
    }).catch(() => setAvailableDates([]));
  }, [open, selectedSym]);

  // Load the series whenever symbol / range / tf changes
  useEffect(() => {
    if (!open || !selectedSym) { setSeries(null); return undefined; }
    setLoading(true);
    api.eqxTapeSeries({
      symbol: selectedSym, timeframe_min: tf,
      date_from: dateFrom, date_to: dateTo,
    }).then((r) => { if (r.status === 'ok') setSeries(r); })
      .catch(() => setSeries(null))
      .finally(() => setLoading(false));
    return undefined;
  }, [open, selectedSym, tf, dateFrom, dateTo]);

  // Keyboard / body scroll lock
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { window.removeEventListener('keydown', onKey); document.body.style.overflow = prev; };
  }, [open, onClose]);

  const applyRange = (preset) => {
    if (preset === 'today')    { setDateFrom(todayIso());    setDateTo(todayIso()); }
    if (preset === '7d')       { setDateFrom(daysAgoIso(7));  setDateTo(todayIso()); }
    if (preset === '30d')      { setDateFrom(daysAgoIso(30)); setDateTo(todayIso()); }
    if (preset === 'all' && availableDates.length) {
      setDateFrom(availableDates[availableDates.length - 1]);
      setDateTo(availableDates[0]);
    }
  };

  const downloadCsv = () => {
    const url = api.eqxTapeExportUrl({
      symbol: selectedSym, date_from: dateFrom, date_to: dateTo,
    });
    window.open(url, '_blank');
  };

  const downloadAllCsv = () => {
    const url = api.eqxTapeExportUrl({
      date_from: dateFrom, date_to: dateTo,
    });
    window.open(url, '_blank');
  };

  const downloadPickedCsv = () => {
    const list = Array.from(pickedSyms);
    if (list.length === 0) return;
    const url = api.eqxTapeExportUrl({
      symbols: list.join(','),
      date_from: dateFrom, date_to: dateTo,
    });
    window.open(url, '_blank');
    setPickOpen(false);
  };

  const togglePick = (sym) => setPickedSyms((p) => {
    const next = new Set(p);
    if (next.has(sym)) next.delete(sym); else next.add(sym);
    return next;
  });

  const pickAll = () => setPickedSyms(new Set(rows.map((r) => r.symbol)));
  const pickNone = () => setPickedSyms(new Set());

  const doClear = async (opts = {}) => {
    setClearing(true);
    try {
      const r = await api.eqxTapeClear({ confirm: true, ...opts });
      if (r.status === 'ok') {
        await refreshStats();
        setSeries(null);
        setConfirmClear(false);
      }
    } catch { /* quiet */ }
    finally { setClearing(false); }
  };

  const bars = series?.bars || [];

  return (
    <div
      className={`fixed inset-0 z-50 transition-opacity duration-200 ${
        open ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'}`}
      aria-hidden={!open}
    >
      <div onClick={onClose} className="absolute inset-0 bg-black/60 backdrop-blur-sm" />
      <aside
        className={`absolute right-0 top-0 h-full w-full sm:w-[820px] max-w-[98vw]
                    bg-surface-1 border-l border-surface-3 shadow-[0_0_40px_rgba(0,0,0,0.6)]
                    flex flex-col transform transition-transform duration-250 ease-out
                    ${open ? 'translate-x-0' : 'translate-x-full'}`}
        role="dialog" aria-modal="true" aria-label="Bias tape"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3 border-b border-surface-3 bg-gradient-to-r from-brand-500/10 to-transparent">
          <div className="flex items-center gap-2">
            <Database className="w-5 h-5 text-brand-400" />
            <h3 className="font-semibold text-gray-100">Equity X-Ray — bias tape</h3>
            {stats && (
              <span className="text-[10.5px] text-gray-500 font-mono">
                {stats.ticks} ticks · {stats.symbols} symbols
                {stats.earliest && stats.latest && ` · ${stats.earliest} → ${stats.latest}`}
              </span>
            )}
          </div>
          <button onClick={onClose}
                  className="p-1.5 rounded hover:bg-surface-3 text-gray-400 hover:text-white transition-colors"
                  title="Close (Esc)" aria-label="Close tape">
            <svg xmlns="http://www.w3.org/2000/svg" className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* Controls row */}
        <div className="px-5 py-3 border-b border-surface-3 bg-surface-2/40 space-y-2">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <div>
              <label className="text-[10px] text-gray-500 uppercase tracking-wider">Symbol</label>
              <select value={selectedSym}
                      onChange={(e) => setSelectedSym(e.target.value)}
                      className="input-field !py-1 text-xs w-full mt-0.5">
                {rows.length === 0 && <option value="">(watchlist is empty)</option>}
                {rows.map((r) => (
                  <option key={r.symbol} value={r.symbol}>
                    {r.symbol}{r.display_name ? ` · ${r.display_name}` : ''}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="text-[10px] text-gray-500 uppercase tracking-wider">From</label>
              <input type="date" value={dateFrom} max={dateTo}
                     onChange={(e) => setDateFrom(e.target.value)}
                     className="input-field !py-1 text-xs w-full mt-0.5" />
            </div>
            <div>
              <label className="text-[10px] text-gray-500 uppercase tracking-wider">To</label>
              <input type="date" value={dateTo} min={dateFrom}
                     onChange={(e) => setDateTo(e.target.value)}
                     className="input-field !py-1 text-xs w-full mt-0.5" />
            </div>
            <div>
              <label className="text-[10px] text-gray-500 uppercase tracking-wider">Timeframe</label>
              <select value={tf}
                      onChange={(e) => setTf(Number(e.target.value))}
                      className="input-field !py-1 text-xs w-full mt-0.5">
                {TAPE_TIMEFRAMES.map(([m, l]) => <option key={m} value={m}>{l}</option>)}
              </select>
            </div>
          </div>
          <div className="flex items-center flex-wrap gap-2">
            <span className="text-[10px] text-gray-500 uppercase tracking-wider">Quick</span>
            <button onClick={() => applyRange('today')} className="text-[10.5px] px-2 py-0.5 rounded border bg-surface-2 hover:bg-surface-3 border-surface-3 text-gray-300">Today</button>
            <button onClick={() => applyRange('7d')}    className="text-[10.5px] px-2 py-0.5 rounded border bg-surface-2 hover:bg-surface-3 border-surface-3 text-gray-300">7 days</button>
            <button onClick={() => applyRange('30d')}   className="text-[10.5px] px-2 py-0.5 rounded border bg-surface-2 hover:bg-surface-3 border-surface-3 text-gray-300">30 days</button>
            <button onClick={() => applyRange('all')}   className="text-[10.5px] px-2 py-0.5 rounded border bg-surface-2 hover:bg-surface-3 border-surface-3 text-gray-300">All stored</button>
            <div className="h-4 w-px bg-surface-3 mx-1" />
            <button onClick={() => setView('chart')}
                    className={`text-[10.5px] px-2 py-0.5 rounded border ${view === 'chart' ? 'bg-brand-500/15 border-brand-500/40 text-brand-200' : 'bg-surface-2 hover:bg-surface-3 border-surface-3 text-gray-300'}`}>
              Chart
            </button>
            <button onClick={() => setView('table')}
                    className={`text-[10.5px] px-2 py-0.5 rounded border ${view === 'table' ? 'bg-brand-500/15 border-brand-500/40 text-brand-200' : 'bg-surface-2 hover:bg-surface-3 border-surface-3 text-gray-300'}`}>
              Table
            </button>
            <div className="h-4 w-px bg-surface-3 mx-1" />
            <button onClick={downloadCsv} disabled={!selectedSym || bars.length === 0}
                    title="Download CSV for the currently viewed symbol"
                    className="text-[10.5px] px-2 py-0.5 rounded border bg-brand-500/10 hover:bg-brand-500/20 border-brand-500/40 text-brand-200 flex items-center gap-1 disabled:opacity-40 disabled:cursor-not-allowed">
              <Download className="w-3 h-3" /> CSV · {selectedSym || '—'}
            </button>
            <div className="relative">
              <button onClick={() => setPickOpen((v) => !v)}
                      title="Pick specific symbols to download together"
                      className={`text-[10.5px] px-2 py-0.5 rounded border flex items-center gap-1 ${
                        pickedSyms.size > 0
                          ? 'bg-brand-500/15 border-brand-500/40 text-brand-200'
                          : 'bg-surface-2 hover:bg-surface-3 border-surface-3 text-gray-300'}`}>
                <Download className="w-3 h-3" />
                CSV · pick{pickedSyms.size ? ` (${pickedSyms.size})` : '…'}
                <ChevronDown className="w-3 h-3" />
              </button>
              {pickOpen && (
                <div className="absolute right-0 top-full mt-1 z-20 w-64 bg-surface-1 border border-surface-3 rounded-md shadow-xl p-2">
                  <div className="flex items-center justify-between px-1 pb-1.5 mb-1 border-b border-surface-3">
                    <span className="text-[10px] text-gray-500 uppercase tracking-wider">Pick symbols</span>
                    <div className="flex items-center gap-2 text-[10.5px]">
                      <button onClick={pickAll} className="text-brand-300 hover:text-brand-200">All</button>
                      <button onClick={pickNone} className="text-gray-500 hover:text-gray-300">Clear</button>
                    </div>
                  </div>
                  <div className="max-h-56 overflow-y-auto space-y-0.5 pr-1">
                    {rows.length === 0 ? (
                      <p className="text-[11px] text-gray-500 italic px-1 py-2">(watchlist is empty)</p>
                    ) : rows.map((r) => (
                      <label key={r.symbol}
                             className="flex items-center gap-2 text-[11.5px] px-2 py-1 rounded hover:bg-surface-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={pickedSyms.has(r.symbol)}
                          onChange={() => togglePick(r.symbol)}
                          className="accent-brand-500"
                        />
                        <span className="font-mono font-semibold text-gray-100">{r.symbol}</span>
                        {r.display_name && <span className="text-gray-500 truncate flex-1">· {r.display_name}</span>}
                      </label>
                    ))}
                  </div>
                  <div className="flex items-center justify-between pt-2 mt-2 border-t border-surface-3">
                    <span className="text-[10.5px] text-gray-500">
                      {pickedSyms.size || 0} selected
                    </span>
                    <div className="flex gap-1">
                      <button onClick={() => setPickOpen(false)}
                              className="btn-secondary !py-1 !px-2 text-[10.5px]">Cancel</button>
                      <button onClick={downloadPickedCsv}
                              disabled={pickedSyms.size === 0}
                              className="btn-primary !py-1 !px-2 text-[10.5px] flex items-center gap-1 disabled:opacity-40 disabled:cursor-not-allowed">
                        <Download className="w-3 h-3" /> Download
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
            <button onClick={downloadAllCsv}
                    title="Download everything in the current date range for every symbol"
                    className="text-[10.5px] px-2 py-0.5 rounded border bg-surface-2 hover:bg-surface-3 border-surface-3 text-gray-300 flex items-center gap-1">
              <Download className="w-3 h-3" /> CSV · all
            </button>
          </div>
          <div className="text-[10.5px] text-gray-500">
            {loading ? 'Loading…' : `${bars.length} ${bars.length === 1 ? 'row' : 'rows'} in range · timeframe ${tf}m`}
            {availableDates.length > 0 && ` · symbol has data on ${availableDates.length} session${availableDates.length === 1 ? '' : 's'}`}
          </div>
        </div>

        {/* Main view */}
        <div className="flex-1 overflow-y-auto px-5 py-4">
          {loading ? (
            <div className="h-48 flex items-center justify-center text-gray-500">
              <Loader2 className="w-5 h-5 animate-spin mr-2" /> Loading…
            </div>
          ) : bars.length === 0 ? (
            <div className="h-48 flex items-center justify-center text-sm text-gray-500 italic border border-dashed border-surface-3 rounded">
              No tape rows in this range. Try widening the dates or picking another symbol.
            </div>
          ) : view === 'chart' ? (
            <TapeChart rows={bars} />
          ) : (
            <TapeTable rows={bars} />
          )}
        </div>

        {/* Maintenance footer */}
        <div className="px-5 py-3 border-t border-surface-3 bg-surface-2/40">
          <div className="text-[10px] text-gray-500 uppercase tracking-wider mb-1.5">Maintenance</div>
          {!confirmClear ? (
            <div className="flex items-center gap-2 flex-wrap">
              <button onClick={() => setConfirmClear(true)}
                      className="btn-secondary !py-1 !px-2.5 text-xs flex items-center gap-1.5">
                <Trash2 className="w-3 h-3" /> Clear entire tape…
              </button>
              {selectedSym && (
                <button onClick={() => doClear({ symbol: selectedSym })}
                        disabled={clearing}
                        className="text-[10.5px] text-gray-400 hover:text-red-400 underline">
                  or clear only {selectedSym}'s tape
                </button>
              )}
              <div className="flex-1" />
              <span className="text-[10px] text-gray-600">Press <kbd className="px-1.5 py-0.5 rounded bg-surface-2 border border-surface-3 text-gray-300 font-mono">Esc</kbd> to close</span>
            </div>
          ) : (
            <div className="rounded-md border border-red-500/40 bg-red-500/5 p-2.5">
              <p className="text-xs text-red-200 mb-2">
                Delete <strong>all {stats?.ticks ?? '…'}</strong> stored ticks? This cannot be undone.
              </p>
              <div className="flex gap-2">
                <button onClick={() => doClear()} disabled={clearing}
                        className="btn-primary !bg-red-600 hover:!bg-red-700 !py-1 !px-2.5 text-xs flex items-center gap-1.5">
                  {clearing ? <Loader2 className="w-3 h-3 animate-spin" /> : <Trash2 className="w-3 h-3" />}
                  Yes, delete everything
                </button>
                <button onClick={() => setConfirmClear(false)} disabled={clearing}
                        className="btn-secondary !py-1 !px-2.5 text-xs">Cancel</button>
              </div>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}

const COMP_ORDER = [
  ['delivery_surge',          'Dlvry'],
  ['institutional_footprint', 'Inst'],
  ['rvol',                    'RVol'],
  ['trend_stack',             'Trend'],
  ['alpha_vs_nifty',          'α'],
  ['range_position',          'Range'],
  ['orderbook_imbalance',     'Book'],
];

function compCell(components, name) {
  const c = (components || []).find((x) => x.name === name);
  if (!c || c.skipped || c.value == null) {
    return <span className="text-gray-600">—</span>;
  }
  const v = c.value;
  const tone = v > 0 ? 'text-emerald-400' : v < 0 ? 'text-red-400' : 'text-gray-400';
  return <span className={`${tone}`}>{v > 0 ? '+' : ''}{v.toFixed(2)}</span>;
}

function presentCount(components) {
  if (!components || !components.length) return '—';
  const present = components.filter((c) => !c.skipped).length;
  return `${present}/${components.length}`;
}

function TapeTable({ rows }) {
  return (
    <div className="overflow-auto border border-surface-3 rounded-md">
      <table className="w-full text-xs min-w-[920px]">
        <thead className="text-[9.5px] text-gray-500 uppercase tracking-wider bg-surface-2 sticky top-0 z-10">
          <tr>
            <th className="text-left  px-2 py-1.5 whitespace-nowrap">Date</th>
            <th className="text-left  px-2 py-1.5 whitespace-nowrap">Time</th>
            <th className="text-right px-2 py-1.5">Score</th>
            <th className="text-left  px-2 py-1.5">Label</th>
            <th className="text-right px-2 py-1.5 whitespace-nowrap">Price</th>
            <th className="text-right px-2 py-1.5 whitespace-nowrap">Day %</th>
            <th className="text-center px-2 py-1.5 whitespace-nowrap" title="Signals that contributed to this score, out of 7">
              Sig
            </th>
            {COMP_ORDER.map(([k, l]) => (
              <th key={k} className="text-right px-1.5 py-1.5 whitespace-nowrap"
                  title={COMPONENT_LABELS[k] || k}>{l}</th>
            ))}
          </tr>
        </thead>
        <tbody className="font-mono">
          {rows.map((r, i) => (
            <tr key={`${r.trading_date}:${r.minute}:${i}`}
                className="border-t border-surface-3/60 hover:bg-surface-2/40">
              <td className="px-2 py-1 text-gray-300 whitespace-nowrap">{r.trading_date}</td>
              <td className="px-2 py-1 text-gray-300 whitespace-nowrap">{r.time}</td>
              <td className={`px-2 py-1 text-right font-semibold ${scoreColour(r.score)}`}>
                {r.score == null ? '—' : (r.score > 0 ? `+${r.score}` : r.score)}
              </td>
              <td className="px-2 py-1">
                <span className={`text-[10px] px-1.5 py-px rounded border ${labelClass(r.label)}`}>{r.label || '—'}</span>
              </td>
              <td className="px-2 py-1 text-right text-gray-300 whitespace-nowrap">{priceFmt(r.last_price)}</td>
              <td className={`px-2 py-1 text-right whitespace-nowrap ${
                r.day_change_pct == null ? 'text-gray-500'
                : r.day_change_pct > 0 ? 'text-emerald-400'
                : r.day_change_pct < 0 ? 'text-red-400' : 'text-gray-300'}`}>
                {pctFmt(r.day_change_pct)}
              </td>
              <td className="px-2 py-1 text-center text-gray-400">{presentCount(r.components)}</td>
              {COMP_ORDER.map(([k]) => (
                <td key={k} className="px-1.5 py-1 text-right">{compCell(r.components, k)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function PinPrompt({ title, hint, onCancel, onSubmit }) {
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onCancel(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);
  const submit = async () => {
    if (!pin) { setErr('Enter your PIN'); return; }
    setBusy(true); setErr('');
    try {
      await onSubmit(pin);
    } catch (e) {
      setErr(e?.response?.data?.detail || e.message || 'PIN rejected');
    } finally { setBusy(false); }
  };
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center">
      <div onClick={onCancel} className="absolute inset-0 bg-black/60 backdrop-blur-sm" />
      <div className="relative bg-surface-1 border border-surface-3 rounded-lg p-5 w-[360px] max-w-[94vw] shadow-[0_0_40px_rgba(0,0,0,0.6)]">
        <div className="flex items-center gap-2 mb-3">
          <KeyRound className="w-5 h-5 text-brand-400" />
          <h4 className="font-semibold text-gray-100">{title}</h4>
        </div>
        {hint && <p className="text-xs text-gray-400 leading-relaxed mb-3">{hint}</p>}
        <input
          type="password"
          value={pin}
          onChange={(e) => setPin(e.target.value.replace(/[^0-9a-zA-Z]/g, '').slice(0, 8))}
          onKeyDown={(e) => { if (e.key === 'Enter') submit(); }}
          autoFocus
          placeholder="PIN"
          className="input-field !py-1.5 text-sm w-full text-center tracking-widest font-mono"
        />
        {err && <div className="text-red-300 text-xs mt-2">{err}</div>}
        <div className="flex items-center justify-end gap-2 mt-4">
          <button onClick={onCancel} disabled={busy} className="btn-secondary !py-1 !px-3 text-xs">Cancel</button>
          <button onClick={submit} disabled={busy || !pin} className="btn-primary !py-1 !px-3 text-xs flex items-center gap-1.5">
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <KeyRound className="w-3.5 h-3.5" />}
            Confirm
          </button>
        </div>
      </div>
    </div>
  );
}

function TapeChart({ rows }) {
  // Inline SVG sparkline — score (y) vs minute of day (x). No library, no deps.
  const W = 580, H = 150, PAD = { l: 30, r: 10, t: 10, b: 20 };
  const minutes = rows.map((r) => r.minute).filter((v) => v != null);
  const scores = rows.map((r) => r.score).filter((v) => v != null);
  if (minutes.length === 0 || scores.length === 0) return null;
  const minM = Math.min(...minutes), maxM = Math.max(...minutes);
  const spanM = Math.max(1, maxM - minM);
  const xAt = (m) => PAD.l + ((m - minM) / spanM) * (W - PAD.l - PAD.r);
  const yAt = (s) => {
    // -100..+100 → H-PAD.b..PAD.t
    const t = (100 - s) / 200;
    return PAD.t + t * (H - PAD.t - PAD.b);
  };
  const path = rows
    .filter((r) => r.score != null && r.minute != null)
    .map((r, i) => `${i === 0 ? 'M' : 'L'} ${xAt(r.minute).toFixed(1)} ${yAt(r.score).toFixed(1)}`)
    .join(' ');
  const last = rows[rows.length - 1] || {};
  return (
    <svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`} className="bg-surface-2/50 rounded border border-surface-3">
      {/* Threshold bands */}
      <rect x={PAD.l} y={yAt(100)} width={W - PAD.l - PAD.r} height={yAt(35) - yAt(100)} fill="#064e3b" opacity="0.25" />
      <rect x={PAD.l} y={yAt(35)}  width={W - PAD.l - PAD.r} height={yAt(12) - yAt(35)}  fill="#047857" opacity="0.18" />
      <rect x={PAD.l} y={yAt(12)}  width={W - PAD.l - PAD.r} height={yAt(-12) - yAt(12)} fill="#374151" opacity="0.18" />
      <rect x={PAD.l} y={yAt(-12)} width={W - PAD.l - PAD.r} height={yAt(-35) - yAt(-12)} fill="#b45309" opacity="0.18" />
      <rect x={PAD.l} y={yAt(-35)} width={W - PAD.l - PAD.r} height={yAt(-100) - yAt(-35)} fill="#7f1d1d" opacity="0.25" />
      {/* Zero line */}
      <line x1={PAD.l} y1={yAt(0)} x2={W - PAD.r} y2={yAt(0)} stroke="#64748b" strokeDasharray="3 3" strokeWidth="0.6" />
      {/* Y-axis labels */}
      {[100, 35, 0, -35, -100].map((s) => (
        <text key={s} x={PAD.l - 4} y={yAt(s) + 3} textAnchor="end" fill="#64748b"
              style={{ fontSize: '9px', fontFamily: 'monospace' }}>{s > 0 ? `+${s}` : s}</text>
      ))}
      {/* Line */}
      <path d={path} stroke="#60a5fa" strokeWidth="1.6" fill="none" />
      {/* Last point */}
      {last.score != null && last.minute != null && (
        <>
          <circle cx={xAt(last.minute)} cy={yAt(last.score)} r="3" fill="#60a5fa" />
          <text x={xAt(last.minute)} y={yAt(last.score) - 7} textAnchor="middle"
                fill="#60a5fa" style={{ fontSize: '10px', fontFamily: 'monospace', fontWeight: 700 }}>
            {last.score > 0 ? `+${last.score}` : last.score}
          </text>
        </>
      )}
    </svg>
  );
}

/* ─────────────────────── BIAS TAPE TAB (OI-Lab-style) ─────────────── */

function BiasTapeTab({ rows, tradingDate }) {
  const [sym, setSym] = useState(() => (rows[0]?.symbol || ''));
  const [dateFrom, setDateFrom] = useState(() => tradingDate || todayIso());
  const [dateTo, setDateTo] = useState(() => tradingDate || todayIso());
  const [tf, setTf] = useState(5);
  const [stats, setStats] = useState(null);
  const [series, setSeries] = useState(null);
  const [tapeStats, setTapeStats] = useState(null);
  const [loading, setLoading] = useState(false);
  const [availableDates, setAvailableDates] = useState([]);
  const [downloading, setDownloading] = useState('');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  // multi-symbol picker (for the "CSV · picked" action)
  const [pickOpen, setPickOpen] = useState(false);
  const [pickedSyms, setPickedSyms] = useState(() => new Set());
  // tape maintenance
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);

  const flash = (m) => { setMsg(m); setTimeout(()=>setMsg(''), 2500); };
  const fail  = (m) => { setErr(m); setTimeout(()=>setErr(''), 5000); };

  useEffect(() => { if (!sym && rows[0]) setSym(rows[0].symbol); }, [rows, sym]);

  const refreshStats = useCallback(() => {
    api.eqxTapeStats().then((r) => r.status === 'ok' && setTapeStats(r)).catch(() => {});
  }, []);
  useEffect(() => { refreshStats(); }, [refreshStats]);

  useEffect(() => {
    if (!sym) return undefined;
    api.eqxTapeDates(sym).then((r) => {
      if (r.status === 'ok') {
        setAvailableDates(r.dates || []);
        if (r.dates?.length && !r.dates.includes(dateTo)) {
          setDateFrom(r.dates[0]); setDateTo(r.dates[0]);
        }
      }
    }).catch(() => {});
    return undefined;
  }, [sym]);  // eslint-disable-line

  const reloadSeries = useCallback((silent = false) => {
    if (!sym || !dateFrom || !dateTo) { setStats(null); setSeries(null); return; }
    if (!silent) setLoading(true);
    Promise.all([
      api.eqxTapeSessionStats(sym, dateTo),
      api.eqxTapeSeries({ symbol: sym, date_from: dateFrom, date_to: dateTo, timeframe_min: tf }),
    ]).then(([s, se]) => {
      if (s.status === 'ok') setStats(s);
      if (se.status === 'ok') setSeries(se);
    }).catch(() => {}).finally(() => { if (!silent) setLoading(false); });
  }, [sym, dateFrom, dateTo, tf]);

  useEffect(() => { reloadSeries(false); }, [reloadSeries]);

  // Live polling — only when viewing today's session, so we don't hammer the
  // server for a static past-day read. Mirrors the OI Lab bias-tape pattern
  // ("while the market is recording, keep the latest session moving").
  useEffect(() => {
    const today = todayIso();
    if (!sym || dateTo !== today) return undefined;
    const t = setInterval(() => reloadSeries(true), 60000);
    return () => clearInterval(t);
  }, [sym, dateTo, reloadSeries]);

  const bars = series?.bars || [];
  const st = stats?.stats;

  const dl = async (which) => {
    setDownloading(which);
    try {
      if (which === 'single') {
        if (!sym) { fail('Pick a symbol first'); return; }
        await api.eqxTapeDownloadCsv(
          { symbol: sym, date_from: dateFrom, date_to: dateTo },
          `equity_xray_${sym}_${dateFrom}_to_${dateTo}.csv`);
      } else if (which === 'picked') {
        const list = Array.from(pickedSyms);
        if (list.length === 0) { fail('Pick at least one symbol'); return; }
        await api.eqxTapeDownloadCsv(
          { symbols: list.join(','), date_from: dateFrom, date_to: dateTo },
          `equity_xray_${list.length}syms_${dateFrom}_to_${dateTo}.csv`);
        setPickOpen(false);
      } else if (which === 'all') {
        await api.eqxTapeDownloadCsv(
          { date_from: dateFrom, date_to: dateTo },
          `equity_xray_all_${dateFrom}_to_${dateTo}.csv`);
      }
      flash('Downloaded');
    } catch (e) {
      fail(`Download failed: ${e.message || e}`);
    } finally {
      setDownloading('');
    }
  };

  const togglePick = (s) => setPickedSyms((p) => {
    const next = new Set(p);
    if (next.has(s)) next.delete(s); else next.add(s);
    return next;
  });
  const pickAll = () => setPickedSyms(new Set(rows.map((r) => r.symbol)));
  const pickNone = () => setPickedSyms(new Set());

  const applyRange = (preset) => {
    if (preset === 'today')  { setDateFrom(todayIso());    setDateTo(todayIso()); }
    if (preset === '7d')     { setDateFrom(daysAgoIso(7));  setDateTo(todayIso()); }
    if (preset === '30d')    { setDateFrom(daysAgoIso(30)); setDateTo(todayIso()); }
    if (preset === 'all' && availableDates.length) {
      setDateFrom(availableDates[availableDates.length - 1]);
      setDateTo(availableDates[0]);
    }
  };

  const doClear = async (opts = {}) => {
    setClearing(true);
    try {
      const r = await api.eqxTapeClear({ confirm: true, ...opts });
      if (r.status === 'ok') {
        refreshStats();
        setSeries(null); setStats(null);
        setConfirmClear(false);
        flash(`Cleared ${r.deleted || 0} ticks`);
      }
    } catch (e) { fail(e.message); }
    finally { setClearing(false); }
  };

  return (
    <div className="space-y-4">
      {err && <div className="text-red-300 text-sm bg-red-500/10 border border-red-500/30 px-3 py-2 rounded">{err}</div>}
      {msg && <div className="text-emerald-300 text-sm bg-emerald-500/10 border border-emerald-500/30 px-3 py-2 rounded">{msg}</div>}

      {/* Controls */}
      <div className="card p-4">
        <div className="flex items-center justify-between mb-2">
          <div className="flex items-center gap-2">
            <Database className="w-4 h-4 text-brand-400" />
            <span className="font-semibold text-gray-100 text-sm">Bias Tape · export history</span>
          </div>
          {tapeStats && (
            <span className="text-[10.5px] text-gray-500 font-mono">
              {(tapeStats.ticks || 0).toLocaleString()} ticks · {tapeStats.symbols || 0} symbols
              {tapeStats.earliest && tapeStats.latest && ` · ${tapeStats.earliest} → ${tapeStats.latest}`}
            </span>
          )}
        </div>

        <div className="grid grid-cols-2 md:grid-cols-5 gap-2 mt-2">
          <div>
            <label className="text-[10px] text-gray-500 uppercase tracking-wider">Symbol</label>
            <select value={sym} onChange={(e) => setSym(e.target.value)}
                    className="input-field !py-1.5 text-sm w-full mt-0.5">
              {rows.length === 0 && <option value="">(watchlist is empty)</option>}
              {rows.map((r) => (
                <option key={r.symbol} value={r.symbol}>
                  {r.symbol}{r.display_name ? ` · ${r.display_name}` : ''}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="text-[10px] text-gray-500 uppercase tracking-wider">From</label>
            <input type="date" value={dateFrom} max={dateTo}
                   onChange={(e) => setDateFrom(e.target.value)}
                   className="input-field !py-1.5 text-sm w-full mt-0.5" />
          </div>
          <div>
            <label className="text-[10px] text-gray-500 uppercase tracking-wider">To</label>
            <input type="date" value={dateTo} min={dateFrom}
                   onChange={(e) => setDateTo(e.target.value)}
                   className="input-field !py-1.5 text-sm w-full mt-0.5" />
          </div>
          <div>
            <label className="text-[10px] text-gray-500 uppercase tracking-wider">Timeframe</label>
            <div className="flex gap-1 mt-0.5">
              {[1, 5, 15, 30, 60].map((t) => (
                <button key={t} onClick={() => setTf(t)}
                        className={`flex-1 text-[11px] py-1.5 rounded border ${
                          tf === t
                            ? 'bg-brand-500/15 border-brand-500/40 text-brand-200'
                            : 'bg-surface-2 border-surface-3 text-gray-300 hover:bg-surface-3'}`}>
                  {t}m
                </button>
              ))}
            </div>
          </div>
          <div>
            <label className="text-[10px] text-gray-500 uppercase tracking-wider">Quick range</label>
            <div className="flex flex-wrap gap-1 mt-0.5">
              {[['today','Today'],['7d','7d'],['30d','30d'],['all','All']].map(([k,l]) => (
                <button key={k} onClick={() => applyRange(k)}
                        className="text-[10.5px] px-2 py-1 rounded border bg-surface-2 hover:bg-surface-3 border-surface-3 text-gray-300">
                  {l}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Download row */}
        <div className="flex flex-wrap items-center gap-2 mt-3 pt-3 border-t border-surface-3/60">
          <span className="text-[10px] text-gray-500 uppercase tracking-wider mr-1">Download CSV</span>
          <button onClick={() => dl('single')} disabled={!sym || downloading !== ''}
                  title="Current symbol in the selected date range"
                  className="text-[11.5px] px-2.5 py-1 rounded border bg-brand-500/10 hover:bg-brand-500/20 border-brand-500/40 text-brand-200 flex items-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed">
            {downloading === 'single' ? <Loader2 className="w-3 h-3 animate-spin"/> : <Download className="w-3 h-3" />}
            {sym || '—'}
          </button>
          <div className="relative">
            <button onClick={() => setPickOpen((v) => !v)} disabled={downloading !== ''}
                    title="Pick multiple symbols"
                    className={`text-[11.5px] px-2.5 py-1 rounded border flex items-center gap-1.5 ${
                      pickedSyms.size > 0
                        ? 'bg-brand-500/15 border-brand-500/40 text-brand-200'
                        : 'bg-surface-2 hover:bg-surface-3 border-surface-3 text-gray-300'}`}>
              <Download className="w-3 h-3" />
              Pick{pickedSyms.size ? ` (${pickedSyms.size})` : '…'}
              <ChevronDown className="w-3 h-3" />
            </button>
            {pickOpen && (
              <div className="absolute left-0 top-full mt-1 z-20 w-72 bg-surface-1 border border-surface-3 rounded-md shadow-xl p-2">
                <div className="flex items-center justify-between px-1 pb-1.5 mb-1 border-b border-surface-3">
                  <span className="text-[10px] text-gray-500 uppercase tracking-wider">Pick symbols</span>
                  <div className="flex items-center gap-2 text-[10.5px]">
                    <button onClick={pickAll} className="text-brand-300 hover:text-brand-200">All</button>
                    <button onClick={pickNone} className="text-gray-500 hover:text-gray-300">Clear</button>
                  </div>
                </div>
                <div className="max-h-56 overflow-y-auto space-y-0.5 pr-1">
                  {rows.length === 0 ? (
                    <p className="text-[11px] text-gray-500 italic px-1 py-2">(watchlist is empty)</p>
                  ) : rows.map((r) => (
                    <label key={r.symbol}
                           className="flex items-center gap-2 text-[11.5px] px-2 py-1 rounded hover:bg-surface-2 cursor-pointer">
                      <input type="checkbox" checked={pickedSyms.has(r.symbol)}
                             onChange={() => togglePick(r.symbol)} className="accent-brand-500" />
                      <span className="font-mono font-semibold text-gray-100">{r.symbol}</span>
                      {r.display_name && <span className="text-gray-500 truncate flex-1">· {r.display_name}</span>}
                    </label>
                  ))}
                </div>
                <div className="flex items-center justify-between pt-2 mt-2 border-t border-surface-3">
                  <span className="text-[10.5px] text-gray-500">{pickedSyms.size} selected</span>
                  <div className="flex gap-1">
                    <button onClick={() => setPickOpen(false)}
                            className="btn-secondary !py-1 !px-2 text-[10.5px]">Cancel</button>
                    <button onClick={() => dl('picked')} disabled={pickedSyms.size === 0 || downloading !== ''}
                            className="btn-primary !py-1 !px-2 text-[10.5px] flex items-center gap-1 disabled:opacity-40 disabled:cursor-not-allowed">
                      {downloading === 'picked' ? <Loader2 className="w-3 h-3 animate-spin"/> : <Download className="w-3 h-3" />}
                      Download
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
          <button onClick={() => dl('all')} disabled={downloading !== ''}
                  title="Every symbol in your tape across the selected date range"
                  className="text-[11.5px] px-2.5 py-1 rounded border bg-surface-2 hover:bg-surface-3 border-surface-3 text-gray-300 flex items-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed">
            {downloading === 'all' ? <Loader2 className="w-3 h-3 animate-spin"/> : <Download className="w-3 h-3" />}
            All symbols
          </button>
          <div className="flex-1" />
          <span className="text-[10px] text-gray-600">raw per-minute score ticks with every component value</span>
        </div>
      </div>

      {/* Stat cards */}
      <div className="grid grid-cols-2 md:grid-cols-7 gap-2">
        <BtStat label="Score now" value={st?.score_now} fmt="score" sub={st?.score_now_time} />
        <BtStat label="Opened at" value={st?.opened_at} fmt="score" sub={st?.opened_at_time} />
        <BtStat label="High"      value={st?.high}      fmt="score" sub={st?.high_time} />
        <BtStat label="Low"       value={st?.low}       fmt="score" sub={st?.low_time} />
        <BtStat label="Average"   value={st?.average}   fmt="score" />
        <BtStat label="Sign flips" value={st?.flips}    fmt="int"
                sub={st?.flips === 0 ? 'no crossings' : 'crossed zero'} />
        <BtStat label="Price move" value={st?.price_move_pct} fmt="pct" />
      </div>
      <div className="text-[11px] text-gray-500">
        {stats?.bars ? `${bars.length} bars at ${tf}m, from ${stats.bars} recorded minutes` : ''}
        <span className="ml-2">The score is read from the Equity X-Ray tape, not recomputed here.</span>
      </div>

      {/* Chart */}
      <div className="card p-3">
        <div className="text-[11px] text-gray-400 mb-1">Score against price · <span className="font-mono text-gray-200">{sym}</span></div>
        {loading ? (
          <div className="h-56 flex items-center justify-center text-gray-500">
            <Loader2 className="w-5 h-5 animate-spin mr-2" /> Loading…
          </div>
        ) : bars.length === 0 ? (
          <div className="h-56 flex items-center justify-center text-sm text-gray-500 italic border border-dashed border-surface-3 rounded">
            No tape for this symbol on this date.
          </div>
        ) : (
          <TapeDualChart rows={bars} />
        )}
      </div>

      {/* Raw table */}
      <div className="card p-3">
        <div className="text-[11px] text-gray-400 mb-2">Every bar · {bars.length} rows</div>
        {bars.length > 0 && <TapeTable rows={bars} />}
      </div>

      {/* Maintenance */}
      <div className="card p-3">
        <div className="text-[10px] text-gray-500 uppercase tracking-wider mb-2">Maintenance</div>
        {!confirmClear ? (
          <div className="flex items-center gap-2 flex-wrap">
            <button onClick={() => setConfirmClear(true)}
                    className="btn-secondary !py-1 !px-2.5 text-xs flex items-center gap-1.5">
              <Trash2 className="w-3 h-3" /> Clear entire tape…
            </button>
            {sym && (
              <button onClick={() => doClear({ symbol: sym })} disabled={clearing}
                      className="text-[10.5px] text-gray-400 hover:text-red-400 underline">
                or clear only {sym}'s tape
              </button>
            )}
            <div className="flex-1" />
            <span className="text-[10px] text-gray-600">
              History is kept until you manually clear it — even if you remove a symbol from the watchlist.
            </span>
          </div>
        ) : (
          <div className="rounded-md border border-red-500/40 bg-red-500/5 p-2.5">
            <p className="text-xs text-red-200 mb-2">
              Delete <strong>all {(tapeStats?.ticks ?? '…').toLocaleString?.() || tapeStats?.ticks}</strong> stored ticks? This cannot be undone.
            </p>
            <div className="flex gap-2">
              <button onClick={() => doClear()} disabled={clearing}
                      className="btn-primary !bg-red-600 hover:!bg-red-700 !py-1 !px-2.5 text-xs flex items-center gap-1.5">
                {clearing ? <Loader2 className="w-3 h-3 animate-spin" /> : <Trash2 className="w-3 h-3" />}
                Yes, delete everything
              </button>
              <button onClick={() => setConfirmClear(false)} disabled={clearing}
                      className="btn-secondary !py-1 !px-2.5 text-xs">Cancel</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function BtStat({ label, value, fmt, sub }) {
  const display = value == null ? '—'
    : fmt === 'score' ? (value > 0 ? `+${value}` : value)
    : fmt === 'pct'   ? `${value > 0 ? '+' : ''}${value}%`
    : fmt === 'int'   ? value
    : value;
  const tone = value == null ? 'text-gray-500'
    : fmt === 'score' && value >=  12 ? 'text-emerald-300'
    : fmt === 'score' && value <= -12 ? 'text-red-300'
    : fmt === 'pct' && value > 0 ? 'text-emerald-300'
    : fmt === 'pct' && value < 0 ? 'text-red-300'
    : 'text-gray-200';
  return (
    <div className="bg-surface-1 border border-surface-3 rounded-lg px-3 py-2">
      <div className="text-[10px] text-gray-500 uppercase tracking-wider">{label}</div>
      <div className={`font-mono text-lg font-bold ${tone}`}>{display}</div>
      {sub && <div className="text-[10px] text-gray-500 font-mono">{sub}</div>}
    </div>
  );
}

function TapeDualChart({ rows }) {
  // Dual-axis chart: score (left, -100..+100) + price (right). Pure SVG.
  const W = 940, H = 280, PAD = { l: 40, r: 44, t: 10, b: 24 };
  const pts = rows.filter((r) => r.minute != null && r.score != null);
  if (pts.length === 0) return null;
  const minM = Math.min(...pts.map(p => p.minute));
  const maxM = Math.max(...pts.map(p => p.minute));
  const spanM = Math.max(1, maxM - minM);
  const prices = pts.map(p => p.last_price).filter(p => p != null);
  const priceMin = prices.length ? Math.min(...prices) * 0.998 : 0;
  const priceMax = prices.length ? Math.max(...prices) * 1.002 : 1;
  const priceSpan = Math.max(0.0001, priceMax - priceMin);
  const xAt = (m) => PAD.l + ((m - minM) / spanM) * (W - PAD.l - PAD.r);
  const yAtScore = (s) => PAD.t + ((100 - s) / 200) * (H - PAD.t - PAD.b);
  const yAtPrice = (p) => PAD.t + ((priceMax - p) / priceSpan) * (H - PAD.t - PAD.b);
  const scorePath = pts.map((r, i) => `${i ? 'L' : 'M'} ${xAt(r.minute).toFixed(1)} ${yAtScore(r.score).toFixed(1)}`).join(' ');
  const pricePath = pts.filter(p => p.last_price != null)
    .map((r, i) => `${i ? 'L' : 'M'} ${xAt(r.minute).toFixed(1)} ${yAtPrice(r.last_price).toFixed(1)}`).join(' ');
  return (
    <svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`} className="bg-surface-2/50 rounded border border-surface-3">
      {/* zero line + threshold tints */}
      <rect x={PAD.l} y={yAtScore(100)} width={W-PAD.l-PAD.r} height={yAtScore(35)-yAtScore(100)} fill="#064e3b" opacity="0.2"/>
      <rect x={PAD.l} y={yAtScore(-35)} width={W-PAD.l-PAD.r} height={yAtScore(-100)-yAtScore(-35)} fill="#7f1d1d" opacity="0.2"/>
      <line x1={PAD.l} y1={yAtScore(0)} x2={W-PAD.r} y2={yAtScore(0)} stroke="#64748b" strokeDasharray="3 3" strokeWidth="0.6"/>
      {/* Y-axis (left — score) */}
      {[100, 50, 0, -50, -100].map(s => (
        <text key={s} x={PAD.l-6} y={yAtScore(s)+3} textAnchor="end" fill="#64748b"
              style={{fontSize:'9px',fontFamily:'monospace'}}>{s>0?`+${s}`:s}</text>
      ))}
      {/* Y-axis (right — price) */}
      {[priceMax, (priceMax+priceMin)/2, priceMin].map((p, i) => (
        <text key={i} x={W-PAD.r+4} y={yAtPrice(p)+3} textAnchor="start" fill="#64748b"
              style={{fontSize:'9px',fontFamily:'monospace'}}>{p.toFixed(0)}</text>
      ))}
      {/* X-axis ticks (times, up to ~8 labels) */}
      {Array.from({length: 8}).map((_, i) => {
        const m = Math.round(minM + (spanM * i) / 7);
        return (
          <text key={i} x={xAt(m)} y={H-6} textAnchor="middle" fill="#64748b"
                style={{fontSize:'9px',fontFamily:'monospace'}}>
            {`${Math.floor(m/60).toString().padStart(2,'0')}:${(m%60).toString().padStart(2,'0')}`}
          </text>
        );
      })}
      {/* Price line (green) */}
      <path d={pricePath} stroke="#34d399" strokeWidth="1.3" fill="none" opacity="0.8"/>
      {/* Score line (blue) */}
      <path d={scorePath} stroke="#60a5fa" strokeWidth="1.8" fill="none"/>
      {/* Legend */}
      <g transform={`translate(${W/2-80},${H-4})`}>
        <circle cx="0" cy="-4" r="3" fill="#60a5fa"/>
        <text x="7" y="-1" fill="#60a5fa" style={{fontSize:'10px'}}>Bias score</text>
        <circle cx="90" cy="-4" r="3" fill="#34d399"/>
        <text x="97" y="-1" fill="#34d399" style={{fontSize:'10px'}}>Price</text>
      </g>
    </svg>
  );
}


/* ─────────────────────── AUTO TRADE TAB ───────────────────────────── */

function AutoTradeTab({ rows }) {
  const [cfg, setCfg] = useState(null);
  const [prefs, setPrefs] = useState([]);
  const [desk, setDesk] = useState(null);
  const [ledger, setLedger] = useState(null);
  const [busy, setBusy] = useState(false);
  const [sub, setSub] = useState('desk'); // 'desk' | 'ledger' | 'config'
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  const flash = (m) => { setMsg(m); setTimeout(()=>setMsg(''), 2200); };
  const fail  = (m) => { setErr(m); setTimeout(()=>setErr(''), 4500); };

  const loadAll = useCallback(async () => {
    try {
      const [c, p, d, l] = await Promise.all([
        api.eatConfigGet(), api.eatPrefs(), api.eatDesk(), api.eatLedger(),
      ]);
      if (c.status === 'ok') setCfg(c.config);
      if (p.status === 'ok') setPrefs(p.rows || []);
      if (d.status === 'ok') setDesk(d);
      if (l.status === 'ok') setLedger(l);
    } catch (e) { fail(e.message); }
  }, []);
  useEffect(() => { loadAll(); const t = setInterval(loadAll, 20000); return () => clearInterval(t); }, [loadAll]);

  const saveCfg = async (patch) => {
    try {
      const r = await api.eatConfigSave(patch);
      if (r.status === 'ok') { setCfg(r.config); flash('Saved'); }
    } catch (e) { fail(e.message); }
  };

  const togglePref = async (sym, kind, next) => {
    try {
      const r = await api.eatPrefsSet({ symbol: sym, [`${kind}_enabled`]: next });
      if (r.status === 'ok') {
        setPrefs((p) => p.map((row) => row.symbol === sym ? { ...row, [`${kind}_enabled`]: next } : row));
      }
    } catch (e) { fail(e.message); }
  };

  const doSquareoff = async (id) => {
    if (!confirm('Square off this position now?')) return;
    try {
      const r = await api.eatSquareoff(id);
      if (r.status === 'ok') { flash('Squared off'); await loadAll(); }
    } catch (e) { fail(e.message); }
  };

  const tickNow = async () => {
    setBusy(true);
    try { await api.eatTickNow(); await loadAll(); flash('Ticked'); }
    catch (e) { fail(e.message); } finally { setBusy(false); }
  };

  return (
    <div className="space-y-4">
      {err && <div className="text-red-300 text-sm bg-red-500/10 border border-red-500/30 px-3 py-2 rounded">{err}</div>}
      {msg && <div className="text-emerald-300 text-sm bg-emerald-500/10 border border-emerald-500/30 px-3 py-2 rounded">{msg}</div>}

      {/* Mode strip */}
      {cfg && (
        <div className="card p-3 flex flex-wrap items-center gap-3">
          <button onClick={() => saveCfg({ running: !cfg.running })}
                  className={`flex items-center gap-2 px-3 py-1.5 rounded-md text-sm font-semibold border ${
                    cfg.running ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40 hover:bg-emerald-500/25'
                                : 'bg-gray-700 text-gray-300 border-surface-3 hover:bg-surface-3'}`}>
            {cfg.running ? <PauseCircle className="w-4 h-4" /> : <PlayCircle className="w-4 h-4" />}
            {cfg.running ? 'Engine running' : 'Engine paused'}
          </button>
          <div className="text-[11px] text-gray-500">
            ₹{Number(cfg.capital_per_trade).toLocaleString('en-IN')} per trade · {cfg.product || 'MIS'} · target +{cfg.target_pct}% · stop −{cfg.stop_pct}%
            · entry ≥ {cfg.entry_score} · exit &lt; {cfg.exit_score} · EOD {`${Math.floor(cfg.squareoff_min/60).toString().padStart(2,'0')}:${(cfg.squareoff_min%60).toString().padStart(2,'0')}`}
          </div>
          <div className="flex-1" />
          <button onClick={tickNow} disabled={busy}
                  className="btn-secondary !py-1 !px-3 text-xs flex items-center gap-1.5">
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin"/> : <RefreshCw className="w-3.5 h-3.5"/>} Tick now
          </button>
        </div>
      )}

      {/* Sub-tabs */}
      <div className="flex gap-1 border-b border-surface-3">
        {[['desk','Trade desk'],['ledger','Trade ledger'],['config','Config & per-stock toggles']].map(([k,l]) => (
          <button key={k} onClick={() => setSub(k)}
                  className={`px-3 py-1.5 text-xs font-semibold border-b-2 ${
                    sub === k ? 'border-brand-400 text-brand-300' : 'border-transparent text-gray-500 hover:text-gray-300'}`}>
            {l}
          </button>
        ))}
      </div>

      {sub === 'desk' && <AutoDesk desk={desk} onSquareoff={doSquareoff} />}
      {sub === 'ledger' && <AutoLedger ledger={ledger} />}
      {sub === 'config' && cfg && (
        <AutoConfig cfg={cfg} prefs={prefs} rows={rows} onSaveCfg={saveCfg} onTogglePref={togglePref} />
      )}
    </div>
  );
}

function AutoDesk({ desk, onSquareoff }) {
  if (!desk) return <div className="text-gray-500 text-sm italic">Loading…</div>;
  const pos = desk.positions || [];
  if (pos.length === 0) {
    return <div className="card p-8 text-center text-sm text-gray-500 italic">
      No open positions. The engine will open one when a stock's score crosses the entry threshold.
    </div>;
  }
  return (
    <div className="card p-3 overflow-x-auto">
      <table className="w-full text-xs font-mono min-w-[900px]">
        <thead className="text-[10px] text-gray-500 uppercase tracking-wider border-b border-surface-3">
          <tr>
            <th className="text-left px-2 py-1.5">Symbol</th>
            <th className="text-left px-2 py-1.5">Mode</th>
            <th className="text-right px-2 py-1.5">Signal score</th>
            <th className="text-right px-2 py-1.5">Entry</th>
            <th className="text-right px-2 py-1.5">Qty</th>
            <th className="text-right px-2 py-1.5">Target / Stop</th>
            <th className="text-right px-2 py-1.5">LTP</th>
            <th className="text-right px-2 py-1.5">Unrealised</th>
            <th className="text-center px-2 py-1.5"></th>
          </tr>
        </thead>
        <tbody>
          {pos.map((p) => (
            <tr key={p.id} className="border-b border-surface-3/60 hover:bg-surface-2/40">
              <td className="px-2 py-1.5 text-gray-100 font-semibold">{p.symbol}</td>
              <td className="px-2 py-1.5">
                <span className={`text-[9.5px] px-1.5 py-px rounded border ${
                  p.mode === 'live' ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                                    : 'bg-brand-500/10 text-brand-300 border-brand-500/30'}`}>
                  {p.mode.toUpperCase()}
                </span>
              </td>
              <td className="px-2 py-1.5 text-right text-emerald-400">+{p.signal_score}</td>
              <td className="px-2 py-1.5 text-right text-gray-200">₹{p.entry_price?.toFixed(2)}</td>
              <td className="px-2 py-1.5 text-right text-gray-300">{p.entry_qty}</td>
              <td className="px-2 py-1.5 text-right text-gray-400 text-[10.5px]">
                <span className="text-emerald-400">₹{p.target_price?.toFixed(2)}</span>
                {' / '}
                <span className="text-red-400">₹{p.stop_price?.toFixed(2)}</span>
              </td>
              <td className="px-2 py-1.5 text-right text-gray-200">
                {p.ltp != null ? `₹${p.ltp.toFixed(2)}` : '—'}
              </td>
              <td className={`px-2 py-1.5 text-right font-semibold ${
                (p.unrealised_gross ?? 0) > 0 ? 'text-emerald-400'
                : (p.unrealised_gross ?? 0) < 0 ? 'text-red-400' : 'text-gray-400'}`}>
                {p.unrealised_gross != null ? `₹${p.unrealised_gross.toFixed(0)} (${(p.unrealised_pct ?? 0) > 0 ? '+' : ''}${p.unrealised_pct?.toFixed(2)}%)` : '—'}
              </td>
              <td className="px-2 py-1.5 text-center">
                <button onClick={() => onSquareoff(p.id)}
                        className="text-[10.5px] text-red-300 hover:text-red-200 underline">
                  square off
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function AutoLedger({ ledger }) {
  if (!ledger) return <div className="text-gray-500 text-sm italic">Loading…</div>;
  const s = ledger.summary || {};
  const rows = ledger.rows || [];
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 md:grid-cols-5 gap-2">
        <BtStat label="Trades" value={s.count} fmt="int" />
        <BtStat label="Wins" value={s.wins} fmt="int" />
        <BtStat label="Losses" value={s.losses} fmt="int" />
        <BtStat label="Net ₹" value={s.net_pnl} fmt="int" />
        <BtStat label="Paper / Live" value={`${s.paper_count || 0} / ${s.live_count || 0}`} fmt="raw" />
      </div>
      <div className="card p-3 overflow-x-auto">
        {rows.length === 0 ? (
          <div className="text-center py-6 text-sm text-gray-500 italic">No closed trades yet.</div>
        ) : (
        <table className="w-full text-xs font-mono min-w-[1000px]">
          <thead className="text-[10px] text-gray-500 uppercase tracking-wider border-b border-surface-3">
            <tr>
              <th className="text-left  px-2 py-1.5">Date</th>
              <th className="text-left  px-2 py-1.5">Symbol</th>
              <th className="text-left  px-2 py-1.5">Mode</th>
              <th className="text-right px-2 py-1.5">Signal</th>
              <th className="text-right px-2 py-1.5">Entry</th>
              <th className="text-right px-2 py-1.5">Exit</th>
              <th className="text-right px-2 py-1.5">Qty</th>
              <th className="text-left  px-2 py-1.5">Reason</th>
              <th className="text-right px-2 py-1.5">Gross</th>
              <th className="text-right px-2 py-1.5">Charges</th>
              <th className="text-right px-2 py-1.5">Net</th>
              <th className="text-right px-2 py-1.5">%</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-b border-surface-3/60 hover:bg-surface-2/40">
                <td className="px-2 py-1 text-gray-300">{r.signal_date}</td>
                <td className="px-2 py-1 text-gray-100 font-semibold">{r.symbol}</td>
                <td className="px-2 py-1">
                  <span className={`text-[9.5px] px-1 py-px rounded border ${
                    r.mode === 'live' ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                                      : 'bg-brand-500/10 text-brand-300 border-brand-500/30'}`}>
                    {r.mode.toUpperCase()}
                  </span>
                </td>
                <td className="px-2 py-1 text-right text-emerald-400">+{r.signal_score}</td>
                <td className="px-2 py-1 text-right text-gray-200">₹{r.entry_price?.toFixed(2)}</td>
                <td className="px-2 py-1 text-right text-gray-200">₹{r.exit_price?.toFixed(2)}</td>
                <td className="px-2 py-1 text-right text-gray-400">{r.entry_qty}</td>
                <td className="px-2 py-1 text-gray-400 text-[10.5px]">{r.exit_reason}</td>
                <td className={`px-2 py-1 text-right ${(r.pnl_gross ?? 0) >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                  ₹{r.pnl_gross?.toFixed(0)}
                </td>
                <td className="px-2 py-1 text-right text-gray-500">₹{r.pnl_charges?.toFixed(0)}</td>
                <td className={`px-2 py-1 text-right font-semibold ${(r.pnl_net ?? 0) >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                  ₹{r.pnl_net?.toFixed(0)}
                </td>
                <td className={`px-2 py-1 text-right ${(r.pnl_pct ?? 0) >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                  {(r.pnl_pct ?? 0) >= 0 ? '+' : ''}{r.pnl_pct?.toFixed(2)}%
                </td>
              </tr>
            ))}
          </tbody>
        </table>)}
      </div>
    </div>
  );
}

function AutoConfig({ cfg, prefs, rows, onSaveCfg, onTogglePref }) {
  const [draft, setDraft] = useState(cfg);
  useEffect(() => { setDraft(cfg); }, [cfg]);
  const [justSaved, setJustSaved] = useState(null);     // field key that just saved
  const savedTimer = useRef(null);
  const flashSaved = (k) => {
    if (savedTimer.current) clearTimeout(savedTimer.current);
    setJustSaved(k);
    savedTimer.current = setTimeout(() => setJustSaved(null), 1400);
  };
  const saveField = (k, value) => { onSaveCfg({ [k]: value }); flashSaved(k); };
  useEffect(() => () => savedTimer.current && clearTimeout(savedTimer.current), []);

  const num = (k) => (
    <div className="relative">
      <input type="number" value={draft[k] ?? ''}
             onChange={(e) => setDraft((d) => ({...d, [k]: e.target.value === '' ? null : Number(e.target.value)}))}
             onBlur={() => saveField(k, draft[k])}
             className={`input-field !py-1 text-xs w-full font-mono ${
               justSaved === k ? '!border-emerald-500/60 ring-1 ring-emerald-500/20' : ''}`} />
      {justSaved === k && (
        <span className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[9.5px] text-emerald-400 font-semibold pointer-events-none">
          ✓ saved
        </span>
      )}
    </div>
  );
  const timeMM = (k) => {
    const v = draft[k] || 0;
    const hh = Math.floor(v/60).toString().padStart(2,'0');
    const mm = (v%60).toString().padStart(2,'0');
    return (
      <div className="relative">
        <input type="time" value={`${hh}:${mm}`}
               onChange={(e) => {
                 const [H,M] = e.target.value.split(':').map(Number);
                 const n = H*60 + M;
                 setDraft((d) => ({...d, [k]: n}));
                 saveField(k, n);
               }}
               className={`input-field !py-1 text-xs w-full font-mono ${
                 justSaved === k ? '!border-emerald-500/60 ring-1 ring-emerald-500/20' : ''}`} />
        {justSaved === k && (
          <span className="absolute right-6 top-1/2 -translate-y-1/2 text-[9.5px] text-emerald-400 font-semibold pointer-events-none">
            ✓ saved
          </span>
        )}
      </div>
    );
  };
  return (
    <div className="grid lg:grid-cols-[360px_1fr] gap-4">
      {/* Config */}
      <div className="card p-4 space-y-3">
        <div className="flex items-center gap-2">
          <div className="text-sm font-semibold text-gray-100">Engine configuration</div>
          <span className="text-[9.5px] px-1.5 py-0.5 rounded border bg-emerald-500/10 border-emerald-500/40 text-emerald-300 font-semibold flex items-center gap-0.5"
                title="Every change is persisted automatically — no Save button needed.">
            ⚡ AUTO-SAVE
          </span>
        </div>
        <div className="grid grid-cols-2 gap-2 text-xs text-gray-300">
          <label className="col-span-2">Capital per trade (₹)<div className="mt-1">{num('capital_per_trade')}</div></label>
          <label className="col-span-2">
            Order product type
            <div className="mt-1 relative">
              <select
                value={draft.product || 'MIS'}
                onChange={(e) => {
                  const v = e.target.value;
                  setDraft((d) => ({ ...d, product: v }));
                  saveField('product', v);
                }}
                className={`input-field !py-1 text-xs w-full font-mono ${
                  justSaved === 'product' ? '!border-emerald-500/60 ring-1 ring-emerald-500/20' : ''}`}
              >
                <option value="MIS">MIS · intraday (auto squared off by broker)</option>
                <option value="CNC">CNC · delivery (can hold overnight)</option>
              </select>
              {justSaved === 'product' && (
                <span className="absolute right-7 top-1/2 -translate-y-1/2 text-[9.5px] text-emerald-400 font-semibold pointer-events-none">
                  ✓ saved
                </span>
              )}
            </div>
            <div className="text-[10px] text-gray-500 mt-0.5 leading-snug">
              {draft.product === 'CNC'
                ? 'CNC: positions settle T+1 and can be held overnight. EOD square-off will still exit at the configured time unless you disable it.'
                : 'MIS: intraday-only. Zerodha auto-closes any un-squared-off MIS by ~15:20 at market.'}
            </div>
          </label>
          <label>Target %<div className="mt-1">{num('target_pct')}</div></label>
          <label>Stop %<div className="mt-1">{num('stop_pct')}</div></label>
          <label>Entry score ≥<div className="mt-1">{num('entry_score')}</div></label>
          <label>Exit score &lt;<div className="mt-1">{num('exit_score')}</div></label>
          <label>Max signal age (min)<div className="mt-1">{num('max_signal_age_min')}</div></label>
          <label>Charges / trade (₹)<div className="mt-1">{num('charges_per_trade')}</div></label>
          <label>Entry from<div className="mt-1">{timeMM('entry_from_min')}</div></label>
          <label>Entry cutoff<div className="mt-1">{timeMM('entry_cutoff_min')}</div></label>
          <label>EOD square-off<div className="mt-1">{timeMM('squareoff_min')}</div></label>
          <label>Max open total<div className="mt-1">{num('max_open_total')}</div></label>
        </div>
        <p className="text-[10.5px] text-gray-500 leading-snug">
          <span className="text-emerald-400">●</span>{' '}
          <strong className="text-gray-300">No save button needed</strong> — number fields persist when you click out,
          dropdowns and time pickers save instantly. Each save flashes a green <span className="text-emerald-400">✓ saved</span> on the field and a toast at the top.
          Changes apply to the next tick.
        </p>
      </div>

      {/* Per-stock toggles */}
      <div className="card p-4">
        <div className="flex items-center justify-between mb-3">
          <div>
            <div className="text-sm font-semibold text-gray-100">Per-stock trading</div>
            <div className="text-[11px] text-gray-500">Both OFF by default. Opt in explicitly per stock.</div>
          </div>
          <div className="text-[10.5px] text-gray-500">{prefs.filter(p=>p.paper_enabled).length} paper · {prefs.filter(p=>p.live_enabled).length} live</div>
        </div>
        {prefs.length === 0 ? (
          <div className="text-xs text-gray-500 italic text-center py-6">Watchlist is empty.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs min-w-[520px]">
              <thead className="text-[10px] text-gray-500 uppercase tracking-wider border-b border-surface-3">
                <tr>
                  <th className="text-left px-2 py-1.5">Symbol</th>
                  <th className="text-center px-2 py-1.5">Paper</th>
                  <th className="text-center px-2 py-1.5">Live</th>
                  <th className="text-left px-2 py-1.5"></th>
                </tr>
              </thead>
              <tbody>
                {prefs.map((p) => (
                  <tr key={p.symbol} className="border-b border-surface-3/60 hover:bg-surface-2/40">
                    <td className="px-2 py-1.5">
                      <div className="font-mono font-semibold text-gray-100">{p.symbol}</div>
                      {p.display_name && <div className="text-[10px] text-gray-500">{p.display_name}</div>}
                    </td>
                    <td className="text-center px-2 py-1.5">
                      <button onClick={() => onTogglePref(p.symbol, 'paper', !p.paper_enabled)}
                              className={`text-[10.5px] px-2 py-0.5 rounded border ${
                                p.paper_enabled
                                  ? 'bg-brand-500/15 text-brand-300 border-brand-500/40'
                                  : 'bg-surface-2 text-gray-500 border-surface-3 hover:bg-surface-3'}`}>
                        {p.paper_enabled ? 'ON' : 'OFF'}
                      </button>
                    </td>
                    <td className="text-center px-2 py-1.5">
                      <button onClick={() => onTogglePref(p.symbol, 'live', !p.live_enabled)}
                              className={`text-[10.5px] px-2 py-0.5 rounded border ${
                                p.live_enabled
                                  ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                                  : 'bg-surface-2 text-gray-500 border-surface-3 hover:bg-surface-3'}`}>
                        {p.live_enabled ? 'ON' : 'OFF'}
                      </button>
                    </td>
                    <td className="text-[10px] text-gray-500 px-2 py-1.5">
                      {!p.paper_enabled && !p.live_enabled && 'no trading'}
                      {p.paper_enabled && !p.live_enabled && 'paper trades only'}
                      {p.live_enabled && 'LIVE orders enabled'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

function StockXRayModal({ row, onClose }) {
  const [history, setHistory] = useState(null);
  const [sessionStats, setSessionStats] = useState(null);
  const [details, setDetails] = useState(null);

  // Load today's session history + session stats + live stock details
  useEffect(() => {
    if (!row) return undefined;
    let alive = true;
    const today = todayIso();
    Promise.all([
      api.eqxHistory(row.symbol, today),
      api.eqxTapeSessionStats(row.symbol, today),
      api.eqxStockDetails(row.symbol, row.exchange || 'NSE'),
    ]).then(([h, s, d]) => {
      if (!alive) return;
      if (h?.status === 'ok') setHistory(h);
      if (s?.status === 'ok') setSessionStats(s);
      if (d?.status === 'ok') setDetails(d);
    }).catch(() => {});
    return () => { alive = false; };
  }, [row?.symbol, row?.exchange]);

  // Esc to close + body-scroll lock
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { window.removeEventListener('keydown', onKey); document.body.style.overflow = prev; };
  }, [onClose]);

  if (!row) return null;

  const s = row.score;
  const paused = row.enabled === false;
  const delta = row.score_delta_10m;
  const divergent = (s != null && row.day_change_pct != null && (
    (s >= 12 && row.day_change_pct < -0.5) ||
    (s <= -12 && row.day_change_pct > 0.5)
  ));
  const st = sessionStats?.stats;
  const bars = history?.rows || [];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      {/* backdrop */}
      <div onClick={onClose}
           className="absolute inset-0 bg-black/70 backdrop-blur-sm" />
      {/* dialog */}
      <div className="relative w-full max-w-5xl max-h-[92vh] overflow-hidden flex flex-col
                      bg-surface-1 border border-surface-3 rounded-xl shadow-[0_0_60px_rgba(0,0,0,0.7)]"
           role="dialog" aria-modal="true">
        {/* header */}
        <div className="px-5 py-3 border-b border-surface-3 bg-gradient-to-r from-brand-500/10 to-transparent flex items-center gap-3">
          <Activity className="w-5 h-5 text-brand-400 shrink-0" />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="font-bold text-gray-100 text-lg font-mono">{row.symbol}</h3>
              <span className="text-[11px] text-gray-500 font-mono">{row.exchange}</span>
              {row.display_name && <span className="text-xs text-gray-400 truncate">· {row.display_name}</span>}
              {paused && (
                <span className="text-[10px] px-1.5 py-px rounded border bg-gray-500/15 border-gray-500/40 text-gray-300 flex items-center gap-1">
                  <EyeOff className="w-2.5 h-2.5" /> PAUSED
                </span>
              )}
              {delta != null && Math.abs(delta) >= 1 && (
                <span className={`text-[10px] font-mono px-1.5 py-px rounded border ${
                  delta > 0 ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                            : 'bg-red-500/10 border-red-500/30 text-red-300'}`}>
                  {delta > 0 ? '↑' : '↓'}Δ{delta > 0 ? '+' : ''}{delta} last 10m
                </span>
              )}
              {divergent && (
                <DivergenceTooltip row={row} s={s}>
                  <span className="text-[10px] px-1.5 py-px rounded border bg-amber-500/15 border-amber-500/50 text-amber-200 flex items-center gap-1 font-semibold cursor-help">
                    ⚡ DIVERGENCE
                  </span>
                </DivergenceTooltip>
              )}
            </div>
          </div>
          <button onClick={onClose}
                  className="p-1.5 rounded hover:bg-surface-3 text-gray-400 hover:text-white shrink-0"
                  title="Close (Esc)" aria-label="Close X-Ray">
            <svg xmlns="http://www.w3.org/2000/svg" className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* body */}
        <div className="flex-1 overflow-y-auto">
          {/* hero row — big gauge + two rows of stats on the right */}
          <div className="px-5 py-4 border-b border-surface-3 bg-gradient-to-br from-surface-2/50 to-transparent">
            <div className="grid grid-cols-1 md:grid-cols-[auto_1fr] gap-5 items-stretch">
              <div className="flex items-center justify-center md:items-start md:justify-start">
                <ScoreGauge score={s} />
              </div>
              <div className="flex flex-col gap-2.5">
                {/* top row — snapshot */}
                <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5">
                  <HeroStat label="Signal" value={row.label || 'Unavailable'} tone="label" labelName={row.label} />
                  <HeroStat label="Last price" value={priceFmt(row.last_price)} />
                  <HeroStat label="Day" value={pctFmt(row.day_change_pct)}
                            tone={row.day_change_pct > 0 ? 'bull' : row.day_change_pct < 0 ? 'bear' : 'neutral'} />
                  <HeroStat label="Signals" sub="7 total"
                            value={`${(row.components || []).filter((c) => !c.skipped).length}/${(row.components || []).length}`} />
                </div>
                {/* bottom row — prev-day context + VWAPs */}
                <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5">
                  <PrevOhlcTile prev={details?.prev_day} />
                  <HeroStat small label="Today VWAP"
                            value={details?.today?.vwap != null ? priceFmt(details.today.vwap) : '—'}
                            tone={details?.today?.vwap != null && details?.today?.last_price != null
                                   ? (details.today.last_price > details.today.vwap ? 'bull' : 'bear') : 'neutral'}
                            sub={details?.today?.vwap != null && details?.today?.last_price != null
                                  ? (details.today.last_price > details.today.vwap ? 'LTP above VWAP' : 'LTP below VWAP')
                                  : null} />
                  <HeroStat small label="Prev VWAP"
                            value={details?.prev_day?.vwap != null ? priceFmt(details.prev_day.vwap) : '—'}
                            sub="(H+L+C)/3 proxy" />
                  <HeroStat small label="Prev close"
                            value={details?.prev_day?.close != null ? priceFmt(details.prev_day.close) : '—'}
                            sub={details?.prev_day?.date || null} />
                </div>
              </div>
            </div>
          </div>

          {/* session summary (if available) */}
          {st && (
            <div className="px-5 py-3 border-b border-surface-3">
              <div className="text-[10px] text-gray-500 uppercase tracking-wider mb-2">Today's session</div>
              <div className="grid grid-cols-3 md:grid-cols-6 gap-2">
                <HeroStat small label="Opened" value={formatScore(st.opened_at)} tone="score" scoreVal={st.opened_at} sub={st.opened_at_time}/>
                <HeroStat small label="High"   value={formatScore(st.high)}      tone="score" scoreVal={st.high}      sub={st.high_time}/>
                <HeroStat small label="Low"    value={formatScore(st.low)}       tone="score" scoreVal={st.low}       sub={st.low_time}/>
                <HeroStat small label="Average" value={formatScore(st.average)}  tone="score" scoreVal={st.average}/>
                <HeroStat small label="Flips"   value={st.flips == null ? '—' : st.flips}
                          sub={st.flips === 0 ? 'no crossings' : 'crossed zero'}/>
                <HeroStat small label="Price move"
                          value={st.price_move_pct == null ? '—' : `${st.price_move_pct > 0 ? '+' : ''}${st.price_move_pct}%`}
                          tone={st.price_move_pct > 0 ? 'bull' : st.price_move_pct < 0 ? 'bear' : 'neutral'}/>
              </div>
            </div>
          )}

          {/* mini chart — score over today */}
          {bars.length > 1 && (
            <div className="px-5 py-3 border-b border-surface-3">
              <div className="text-[10px] text-gray-500 uppercase tracking-wider mb-2">Score through today</div>
              <TapeChart rows={bars} />
            </div>
          )}

          {/* full component breakdown — ComponentBreakdown carries its own header */}
          <div className="px-5 py-4">
            <ComponentBreakdown components={row.components || []} />
          </div>
        </div>

        {/* footer */}
        <div className="px-5 py-2.5 border-t border-surface-3 flex items-center justify-between text-[11px] text-gray-500">
          <span>Press <kbd className="px-1.5 py-0.5 rounded bg-surface-2 border border-surface-3 text-gray-300 font-mono">Esc</kbd> to close</span>
          <button onClick={onClose} className="btn-secondary !py-1 !px-3 text-xs">Done</button>
        </div>
      </div>
    </div>
  );
}

function DivergenceTooltip({ row, s, children }) {
  const [open, setOpen] = useState(false);
  const closeTimer = useRef(null);

  const schedClose = () => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => setOpen(false), 180);
  };
  const cancelClose = () => {
    if (closeTimer.current) { clearTimeout(closeTimer.current); closeTimer.current = null; }
  };
  const showNow = () => { cancelClose(); setOpen(true); };

  useEffect(() => () => cancelClose(), []);

  const bullish = s > 0;
  const priceDown = row.day_change_pct < 0;
  const dir = bullish && priceDown ? 'bullish positioning under a red tape'
             : !bullish && !priceDown ? 'bearish positioning under a green tape'
             : 'score / price disagreement';

  return (
    <span className="relative inline-block"
          onMouseEnter={showNow} onMouseLeave={schedClose}
          onFocus={showNow} onBlur={schedClose}
          tabIndex={0}>
      {children}
      {open && (
        <span
          onMouseEnter={cancelClose} onMouseLeave={schedClose}
          className="absolute left-0 top-full mt-2 z-50 w-[360px] max-w-[88vw]
                     bg-surface-1 border border-amber-500/50 rounded-lg shadow-2xl
                     text-left select-text cursor-text
                     animate-in fade-in zoom-in-95 duration-150"
          role="tooltip"
        >
          {/* Arrow */}
          <span className="absolute -top-[6px] left-5 w-3 h-3 rotate-45
                            bg-surface-1 border-l border-t border-amber-500/50" />
          {/* Body */}
          <span className="block p-3.5">
            <span className="flex items-center gap-2 mb-2">
              <span className="text-sm font-bold text-amber-200">⚡ Divergence setup</span>
              <span className="text-[10px] text-amber-400/70 uppercase tracking-wider">why this is flagged</span>
            </span>
            <span className="block text-[11.5px] text-gray-300 leading-relaxed space-y-2">
              <span className="block">
                <strong className="text-gray-100">What it is:</strong>{' '}
                Score reads <span className={`font-mono font-semibold ${bullish ? 'text-emerald-300' : 'text-red-300'}`}>
                {bullish ? `+${s}` : s} ({bullish ? 'bullish' : 'bearish'})
                </span> while today's price is{' '}
                <span className={`font-mono font-semibold ${row.day_change_pct > 0 ? 'text-emerald-300' : 'text-red-300'}`}>
                {row.day_change_pct > 0 ? '+' : ''}{row.day_change_pct?.toFixed(2)}%
                </span>. {dir.charAt(0).toUpperCase() + dir.slice(1)}.
              </span>
              <span className="block">
                <strong className="text-gray-100">What it means:</strong>{' '}
                Positioning (delivery, institutional footprint, order-book pressure)
                {' '}is leaning one way while price action is going the other. Either someone
                is quietly accumulating / distributing under cover of the opposite tape, or
                the score is lagging the move already in progress.
              </span>
              <span className="block">
                <strong className="text-gray-100">How to use it:</strong>{' '}
                Not a buy / sell signal by itself. Pull up the chart, check news,
                look at which components are holding the score where it is. Classic
                divergence often precedes a reversal when the current tape exhausts.
              </span>
              <span className="block text-[10.5px] text-amber-300/80 italic pt-1 border-t border-surface-3">
                Trigger: score {bullish ? '≥ +12' : '≤ −12'} AND |day %| &gt; 0.5% in the opposite direction.
              </span>
            </span>
          </span>
        </span>
      )}
    </span>
  );
}

function PrevOhlcTile({ prev }) {
  const has = prev && (prev.open != null || prev.high != null || prev.low != null || prev.close != null);
  const cell = (v) => v != null ? Number(v).toFixed(2) : '—';
  return (
    <div className="bg-surface-1 border border-surface-3 rounded-lg px-3 py-1.5">
      <div className="text-[9.5px] text-gray-500 uppercase tracking-wider">Prev day OHLC</div>
      {has ? (
        <div className="grid grid-cols-2 gap-x-2 gap-y-0 font-mono text-[11px] mt-0.5">
          <span className="text-gray-500">O</span><span className="text-gray-200 text-right">{cell(prev.open)}</span>
          <span className="text-gray-500">H</span><span className="text-emerald-400 text-right">{cell(prev.high)}</span>
          <span className="text-gray-500">L</span><span className="text-red-400 text-right">{cell(prev.low)}</span>
          <span className="text-gray-500">C</span><span className="text-gray-200 text-right">{cell(prev.close)}</span>
        </div>
      ) : (
        <div className="text-sm font-mono text-gray-500 mt-0.5">—</div>
      )}
      {prev?.date && <div className="text-[9.5px] text-gray-500 font-mono mt-0.5">{prev.date}</div>}
    </div>
  );
}

function HeroStat({ label, value, tone, labelName, scoreVal, sub, small }) {
  let txt = 'text-gray-200';
  if (tone === 'bull') txt = 'text-emerald-400';
  else if (tone === 'bear') txt = 'text-red-400';
  else if (tone === 'neutral') txt = 'text-gray-300';
  else if (tone === 'score' && scoreVal != null) {
    txt = scoreVal >= 12 ? 'text-emerald-400' : scoreVal <= -12 ? 'text-red-400' : 'text-gray-300';
  }
  return (
    <div className={`bg-surface-1 border border-surface-3 rounded-lg px-3 ${small ? 'py-1.5' : 'py-2'}`}>
      <div className="text-[9.5px] text-gray-500 uppercase tracking-wider">{label}</div>
      {tone === 'label' ? (
        <span className={`inline-block mt-0.5 text-[11px] px-2 py-0.5 rounded border ${labelClass(labelName)}`}>
          {value}
        </span>
      ) : (
        <div className={`${small ? 'text-sm' : 'text-lg'} font-mono font-bold leading-tight ${txt}`}>{value}</div>
      )}
      {sub && <div className="text-[9.5px] text-gray-500 font-mono mt-0.5">{sub}</div>}
    </div>
  );
}

function formatScore(v) {
  if (v == null) return '—';
  return v > 0 ? `+${v}` : v.toString();
}

function BreadthStrip({ rows }) {
  const scored = (rows || []).filter((r) => r.score != null);
  if (scored.length === 0) return null;
  let bull = 0, bear = 0, neutral = 0;
  let strongest = null, weakest = null;
  for (const r of scored) {
    if (r.score >=  12) bull++;
    else if (r.score <= -12) bear++;
    else neutral++;
    if (!strongest || r.score > strongest.score) strongest = r;
    if (!weakest   || r.score < weakest.score)   weakest   = r;
  }
  const breadth = Math.round(((bull - bear) / scored.length) * 100);
  const tone = breadth >= 40 ? 'text-emerald-300'
             : breadth >= 15 ? 'text-emerald-400'
             : breadth > -15 ? 'text-gray-300'
             : breadth > -40 ? 'text-red-400' : 'text-red-300';
  // Breadth trend: average Δ-10m across scored rows
  const deltas = scored.map((r) => r.score_delta_10m).filter((d) => d != null);
  const avgDelta = deltas.length ? deltas.reduce((a, b) => a + b, 0) / deltas.length : null;
  const trend = avgDelta == null ? null : avgDelta > 1 ? 'up' : avgDelta < -1 ? 'down' : 'flat';
  return (
    <div className="card p-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px]">
      <span className="font-mono text-emerald-400"><b>{bull}</b>/{scored.length} ↑ bullish</span>
      <span className="font-mono text-gray-400">· <b>{neutral}</b> → neutral</span>
      <span className="font-mono text-red-400">· <b>{bear}</b> ↓ bearish</span>
      <span className="text-gray-600">·</span>
      <span className={`font-mono ${tone}`}>breadth <b>{breadth > 0 ? '+' : ''}{breadth}%</b></span>
      {trend && (
        <span className={`text-[10.5px] font-mono px-1.5 py-px rounded border flex items-center gap-0.5 ${
          trend === 'up' ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
            : trend === 'down' ? 'bg-red-500/10 border-red-500/30 text-red-300'
            : 'bg-surface-2 border-surface-3 text-gray-400'}`}
              title={`Average score Δ across all scored symbols: ${avgDelta.toFixed(1)}`}>
          {trend === 'up' ? '↗ rising' : trend === 'down' ? '↘ falling' : '→ flat'}
        </span>
      )}
      <span className="text-gray-600 ml-auto">·</span>
      {strongest && (
        <span className="text-[11px]">
          Strongest <span className="font-mono text-emerald-400 font-semibold">
            {strongest.symbol} {strongest.score > 0 ? '+' : ''}{strongest.score}
          </span>
        </span>
      )}
      {weakest && weakest.symbol !== strongest?.symbol && (
        <span className="text-[11px]">
          · Weakest <span className="font-mono text-red-400 font-semibold">
            {weakest.symbol} {weakest.score > 0 ? '+' : ''}{weakest.score}
          </span>
        </span>
      )}
    </div>
  );
}

function MiniBars({ components }) {
  // Seven thin bars, one per component. Positive = right, negative = left,
  // grey if skipped. Together they form a visual "fingerprint" of what's driving the score.
  return (
    <div className="flex items-center gap-0.5 h-3 mt-1">
      {components.map((c) => {
        const v = c.value;
        const bg = v == null ? 'bg-surface-3/50'
          : v > 0 ? 'bg-emerald-500/70'
          : v < 0 ? 'bg-red-500/70' : 'bg-gray-500/40';
        const title = `${COMPONENT_LABELS[c.name] || c.name}: ${
          v == null ? (c.reason || 'skipped') : (v > 0 ? '+' : '') + v.toFixed(2)
        } (weight ${c.weight.toFixed(2)})`;
        return (
          <div
            key={c.name}
            className={`flex-1 ${bg} rounded-sm`}
            title={title}
            style={{ height: v == null ? '100%' : `${Math.max(20, Math.abs(v) * 100)}%` }}
          />
        );
      })}
    </div>
  );
}

// Defined at module scope so React does NOT recreate the component on every
// HelpDrawer render — prior inner-function definition was causing the whole
// section tree to remount, which reset the scroll position of the drawer body
// every time the user expanded another section.
function HelpSection({ open, onToggle, title, children }) {
  return (
    <div className="border border-surface-3 rounded-md overflow-hidden">
      <button onClick={onToggle}
              className={`w-full flex items-center justify-between px-3 py-2 text-sm font-semibold transition-colors ${
                open ? 'bg-brand-500/15 text-brand-200 border-b border-surface-3'
                     : 'bg-surface-2 hover:bg-surface-3 text-gray-200'}`}>
        <span>{title}</span>
        {open ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
      </button>
      {open && <div className="px-4 py-3 text-xs text-gray-300 leading-relaxed">{children}</div>}
    </div>
  );
}

function HelpDrawer({ open, onClose }) {
  const [expanded, setExpanded] = useState({
    what: true, read: false, components: false, how: false, notes: false, limits: false,
  });
  const toggle = (k) => setExpanded((o) => ({ ...o, [k]: !o[k] }));
  const S = (k, title, children) => (
    <HelpSection key={k} open={!!expanded[k]} onToggle={() => toggle(k)} title={title}>
      {children}
    </HelpSection>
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
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-2" style={{ overscrollBehavior: 'contain' }}>
          {S('what', 'What this scorer is (and what it is NOT)', (
            <>
              <p className="mb-2"><strong>What it is:</strong> a single number per stock, from −100 to +100, that summarises seven independent signals of buying / selling pressure. The method is the same as the OI Lab's bias score — bounded, signed, weighted, averaged over whatever data is available.</p>
              <p className="mb-2"><strong>What it is NOT:</strong> a buy / sell signal. Treat it as a <em>weather report</em>. A +40 says "the setup is strongly bullish right now across delivery, volume, trend, alpha, range and the book" — not "the stock will close up tomorrow."</p>
              <p className="mb-0"><strong>Isolation:</strong> this module reads broker quotes and institutional data that the app already fetches, and writes only its own tables. Nothing in OI Lab, Scalper, Auto Trade, Gap+Score+ORB or any other strategy is affected.</p>
            </>
          ))}
          {S('read', 'How to read the score & label', (
            <>
              <div className="grid grid-cols-5 gap-1 mb-2 text-center text-[10px] font-bold text-white">
                <div className="py-1.5 rounded bg-red-800/70">Strong<br/>Bearish<br/>≤ −35</div>
                <div className="py-1.5 rounded bg-amber-800/70">Bearish<br/>−35 … −12</div>
                <div className="py-1.5 rounded bg-gray-700">Neutral<br/>−12 … +12</div>
                <div className="py-1.5 rounded bg-emerald-800/70">Bullish<br/>+12 … +35</div>
                <div className="py-1.5 rounded bg-emerald-900/80">Strong<br/>Bullish<br/>≥ +35</div>
              </div>
              <p>Thresholds match the OI Lab bias score, so one mental model covers both scorers. A score only exists when at least one component had data; if everything was missing, you'll see "Unavailable" instead of a number — never a false zero.</p>
            </>
          ))}
          {S('components', 'The seven components', (
            <>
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
            </>
          ))}
          {S('how', 'How to use it in a trade decision', (
            <ol className="list-decimal ml-4 space-y-1.5">
              <li><strong>Rank:</strong> sort your watchlist by score. The top 3 names are where pressure is most aligned bullish right now; investigate those first with your own chart + levels.</li>
              <li><strong>Filter:</strong> only take your usual bullish setups on names with score ≥ +12; only shorts on ≤ −12. The score becomes a regime filter.</li>
              <li><strong>Spot divergence:</strong> a score climbing all day on a name that hasn't moved yet is unusual. Falling score on a stock still going up is a warning.</li>
              <li><strong>Click "Why?"</strong> on any row to see the component breakdown. The bar chart shows which signal is pushing the number which way.</li>
            </ol>
          ))}
          {S('notes', 'When scores appear (market hours, weekends, holidays)', (
            <ul className="list-disc ml-4 space-y-1.5">
              <li><strong>Market hours (9:15–15:30 IST, Mon–Fri):</strong> the engine ticks every 60 s (or your chosen cadence). Scores update live.</li>
              <li><strong>After close, same day:</strong> the engine ticks every 15 min so delivery data (NSE publishes bhavcopy in the evening) and last-known prices flow into a fresh EOD score.</li>
              <li><strong>Weekends / market holidays:</strong> no fresh data; the board shows the most recent score for each symbol, stamped <span className="font-mono text-amber-300">as of &lt;date&gt;</span> so freshness is always clear.</li>
              <li><strong>Order-book imbalance</strong> is the only live-hours-only component. Outside market hours it is skipped and the score reweights over the remaining six.</li>
            </ul>
          ))}
          {S('limits', 'Limits & honest caveats', (
            <ul className="list-disc ml-4 space-y-1.5">
              <li><strong>Needs 20 trading days of history</strong> per symbol before the EMA / rvol / beta components produce a value. Fresh additions may show "no data" on several components for the first week.</li>
              <li><strong>Delivery data lags:</strong> NSE publishes the bhavcopy after close, so delivery-based figures firm up only in the evening.</li>
              <li><strong>Institutional lists are quarterly</strong> in cadence — this component is a slow bias, not a fast signal.</li>
              <li><strong>The score is not predictive on its own.</strong> Pair with your own setup, levels, and risk management. Never size a trade purely from the number.</li>
            </ul>
          ))}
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
