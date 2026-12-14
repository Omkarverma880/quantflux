import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ResponsiveContainer, AreaChart, Area, XAxis, YAxis, Tooltip, CartesianGrid,
  ReferenceLine, BarChart, Bar, Cell,
} from 'recharts';
import {
  Activity, Loader2, Play, RefreshCw, AlertTriangle, TrendingUp, TrendingDown,
  Clock, Target, Shield, BarChart3, FileText,
} from 'lucide-react';
import { api } from '../../api';

/**
 * Anchored VWAP (Yesterday 1PM) — index strategy page.
 *
 * Reads only stored spot OHLCV via the backend. Pure backtest: no orders placed.
 */

const INDICES = ['NIFTY', 'SENSEX', 'BANKNIFTY'];
const DIRECTIONS = [
  ['both', 'Both sides'],
  ['long', 'Long only'],
  ['short', 'Short only'],
];

const fmtNum = (v, d = 2) => (v == null || !Number.isFinite(Number(v)) ? '—'
  : Number(v).toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d }));
const fmtInt = (v) => (v == null || !Number.isFinite(Number(v)) ? '—'
  : Math.round(Number(v)).toLocaleString('en-IN'));
const fmtPct = (v, d = 1) => (v == null ? '—' : `${Number(v).toFixed(d)}%`);
const tone = (v) => (v == null ? 'text-gray-400' : v > 0 ? 'text-emerald-400' : v < 0 ? 'text-red-400' : 'text-gray-300');

const hhmmFromMin = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const minFromHHMM = (s) => {
  const [h, m] = String(s || '').split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
};
const today = () => new Date().toISOString().slice(0, 10);
const daysAgo = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);

export default function AnchoredVwap() {
  const [meta, setMeta] = useState(null);
  const [tab, setTab] = useState('setup');     // setup | results | settings
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [result, setResult] = useState(null);
  const [liveCfg, setLiveCfg] = useState(null);     // stored config (paper/live per index)
  const [modeBusy, setModeBusy] = useState(false);

  // config
  const [cfg, setCfg] = useState({
    start: daysAgo(60),
    end: today(),
    index: 'NIFTY',
    anchor_hour: 13,
    anchor_minute: 0,
    entry_threshold_bps: 5,
    direction: 'both',
    stop_pts: 40,
    target_pts: 80,
    max_hold_mins: 90,
    entry_from: 9 * 60 + 20,
    entry_cutoff: 15 * 60,
    squareoff: 15 * 60 + 20,
    max_trades_per_day: 2,
    cost_pts: 1,
    slippage_pts: 0.5,
  });
  const set = (patch) => setCfg((c) => ({ ...c, ...patch }));

  useEffect(() => {
    api.anchoredVwapMeta().then((r) => {
      if (r?.status === 'ok') setMeta(r);
    }).catch(() => {});
    api.anchoredVwapConfig().then((r) => {
      if (r?.status === 'ok') setLiveCfg(r.config);
    }).catch(() => {});
  }, []);

  // Paper/Live switch — matches the Scalper pattern: paper default, STICKY,
  // confirm before going live. Nothing else in the page or engine ever flips
  // the mode by itself.
  const switchMode = async (idx, mode) => {
    if (mode === 'live') {
      const ok = window.confirm(
        `Switch ${idx} Anchored VWAP to LIVE?\n\n`
        + `From the next qualifying signal, this strategy will intend to place REAL `
        + 'broker orders on your Zerodha account for the configured instrument & lots.\n\n'
        + 'LIVE still requires:\n'
        + '  • TRADING_ENABLED is on\n'
        + '  • the app is NOT in global paper mode\n'
        + '  • the risk fence is clear\n'
        + 'If any gate fails, the signal falls back to paper and the reason is logged.\n\n'
        + `Only ${idx} changes — other indices keep their own mode. ${idx} stays LIVE until you switch it back.`,
      );
      if (!ok) return;
    }
    setModeBusy(true);
    try {
      const r = await api.anchoredVwapSaveConfig({ indices: { [idx]: { mode } } });
      if (r?.status === 'error') setErr(r.message);
      else setLiveCfg(r.config);
    } catch (e) { setErr(String(e?.message || e)); }
    finally { setModeBusy(false); }
  };

  const run = useCallback(async () => {
    setBusy(true); setErr(''); setResult(null);
    try {
      const r = await api.anchoredVwapBacktest(cfg);
      if (r?.status === 'error') setErr(r.message);
      else { setResult(r); setTab('results'); }
    } catch (e) { setErr(String(e?.message || e)); }
    finally { setBusy(false); }
  }, [cfg]);

  const coverage = meta?.coverage?.[cfg.index];

  return (
    <div className="p-4 sm:p-6 space-y-4 max-w-[1400px] mx-auto">
      {/* Header */}
      <div>
        <h1 className="text-xl sm:text-2xl font-bold text-white flex items-center gap-2">
          <Activity className="w-5 h-5 text-brand-400" />Anchored VWAP · Yesterday 1PM
        </h1>
        <p className="text-xs sm:text-sm text-gray-500 mt-0.5">
          Anchor VWAP from yesterday's 1pm candle (configurable). Long on a close above the AVWAP + threshold,
          short on a close below − threshold. Reads stored NIFTY / SENSEX / BANKNIFTY 1-min OHLC and simulates
          with explicit SL / TGT / max-hold / EOD rules. Backtest only — no orders are placed.
        </p>
      </div>

      {/* Mode strip — paper/live per index, always visible, matches Scalper's look */}
      {liveCfg && (
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-[10.5px] uppercase tracking-[0.18em] text-gray-500 font-semibold">Mode</span>
          {['NIFTY', 'SENSEX', 'BANKNIFTY'].map((idx) => {
            const m = (liveCfg.indices?.[idx]?.mode) || 'paper';
            const isLive = m === 'live';
            return (
              <span key={idx}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-bold tracking-wide ${
                  isLive ? 'border-red-500/50 bg-red-500/15 text-red-300' : 'border-surface-3 bg-surface-2 text-gray-300'}`}>
                <span className={`w-1.5 h-1.5 rounded-full ${isLive ? 'bg-red-400 animate-pulse shadow-[0_0_8px_rgba(248,113,113,0.8)]' : 'bg-gray-500'}`} />
                {idx} · {isLive ? 'LIVE' : 'PAPER'}
              </span>
            );
          })}
          <button onClick={() => setTab('settings')}
            className="ml-1 text-[11px] text-brand-300 hover:text-white underline-offset-2 hover:underline">
            change
          </button>
        </div>
      )}

      {/* Tabs */}
      <div className="flex items-center gap-2 border-b border-surface-3">
        {[['setup', 'Setup', Target], ['results', 'Results', BarChart3],
          ['settings', 'Settings', Shield]].map(([id, lbl, Icon]) => (
          <button key={id} onClick={() => setTab(id)}
            disabled={id === 'results' && !result}
            className={`flex items-center gap-1.5 px-3 py-2 text-sm font-semibold border-b-2 -mb-px transition
              ${tab === id ? 'border-brand-500 text-brand-400'
                : 'border-transparent text-gray-400 hover:text-gray-200 disabled:opacity-40'}`}>
            <Icon className="w-4 h-4" />{lbl}
          </button>
        ))}
      </div>

      {err && (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-[12.5px] text-red-200 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
          <div>{err}</div>
        </div>
      )}

      {tab === 'setup' && (
        <SetupPanel cfg={cfg} set={set} busy={busy} run={run} coverage={coverage} />
      )}

      {tab === 'results' && result && (
        <ResultsPanel result={result} />
      )}

      {tab === 'settings' && (
        <SettingsPanel cfg={liveCfg} switchMode={switchMode} busy={modeBusy} />
      )}
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────── */
/*                        Settings (mode)                           */
/* ─────────────────────────────────────────────────────────────── */

function SettingsPanel({ cfg, switchMode, busy }) {
  if (!cfg) {
    return <div className="card text-center py-8 text-gray-500">Loading settings…</div>;
  }
  const idx_list = ['NIFTY', 'SENSEX', 'BANKNIFTY'];
  return (
    <div className="space-y-4">
      <div className="card">
        <div className="flex items-center gap-2 mb-1">
          <Shield className="w-4 h-4 text-brand-400" />
          <h3 className="text-sm font-semibold text-white">Paper / Live mode — per index</h3>
        </div>
        <p className="text-[12px] text-gray-500 mb-3 leading-relaxed">
          Each index defaults to <b className="text-gray-300">PAPER</b> and stays paper
          until you flip it to LIVE. Mode is sticky — once set, it survives restarts,
          reloads and backtest runs. Even when live is set, broker orders fire only if
          the global TRADING_ENABLED is on, the app is not in paper mode and the risk
          fence is clear; otherwise the signal falls back to paper automatically.
        </p>
        <div className="grid gap-3 md:grid-cols-3">
          {idx_list.map((idx) => {
            const m = cfg.indices?.[idx]?.mode || 'paper';
            const isLive = m === 'live';
            return (
              <div key={idx}
                className={`rounded-lg border p-3 ${isLive ? 'border-red-500/50 bg-red-500/5' : 'border-surface-3 bg-surface-2'}`}>
                <div className="flex items-center justify-between mb-2">
                  <span className="text-[13px] font-bold text-white">{idx}</span>
                  <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10.5px] font-bold tracking-wider
                    ${isLive ? 'bg-red-500/20 text-red-300' : 'bg-surface-3 text-gray-300'}`}>
                    <span className={`w-1.5 h-1.5 rounded-full ${isLive ? 'bg-red-400 animate-pulse' : 'bg-gray-500'}`} />
                    {isLive ? 'LIVE' : 'PAPER'}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button onClick={() => switchMode(idx, 'paper')} disabled={busy || !isLive}
                    className={`flex-1 px-2 py-1.5 rounded-md text-[11.5px] font-semibold border transition ${
                      !isLive ? 'border-brand-500 bg-brand-500/15 text-brand-300'
                        : 'border-surface-3 text-gray-400 hover:text-white'}`}>
                    Paper
                  </button>
                  <button onClick={() => switchMode(idx, 'live')} disabled={busy || isLive}
                    className={`flex-1 px-2 py-1.5 rounded-md text-[11.5px] font-semibold border transition ${
                      isLive ? 'border-red-500 bg-red-500/20 text-red-200'
                        : 'border-surface-3 text-gray-400 hover:text-white hover:border-red-500/40'}`}>
                    Go Live
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>
      <div className="text-[11px] text-gray-500 leading-relaxed">
        These settings apply only to the Anchored VWAP strategy. Other strategies
        (Scalper, Auto Trade, etc.) have their own paper/live settings and stay independent.
      </div>
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────── */
/*                            Setup                                 */
/* ─────────────────────────────────────────────────────────────── */

function SetupPanel({ cfg, set, busy, run, coverage }) {
  return (
    <div className="space-y-4">
      {/* Range + side */}
      <Section title="Range and setup">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-3">
          <Field label="From">
            <input type="date" className={INP} value={cfg.start} onChange={(e) => set({ start: e.target.value })} />
          </Field>
          <Field label="To">
            <input type="date" className={INP} value={cfg.end} onChange={(e) => set({ end: e.target.value })} />
          </Field>
          <Field label="Index">
            <select className={INP} value={cfg.index} onChange={(e) => set({ index: e.target.value })}>
              {INDICES.map((k) => <option key={k} value={k}>{k}</option>)}
            </select>
          </Field>
          <Field label="Which side">
            <select className={INP} value={cfg.direction} onChange={(e) => set({ direction: e.target.value })}>
              {DIRECTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </Field>
        </div>
        {coverage && (
          <div className="text-[11.5px] text-gray-500">
            Stored data for {cfg.index}: {coverage.from || '—'} → {coverage.to || '—'}
          </div>
        )}
        <button onClick={run} disabled={busy}
          className="mt-3 inline-flex items-center gap-2 px-4 py-2 rounded-md font-semibold text-white
                     bg-gradient-to-r from-brand-600 to-brand-500 shadow-[0_6px_16px_-4px_rgba(37,99,235,0.6)]
                     hover:brightness-110 disabled:opacity-50">
          {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
          Run backtest
        </button>
      </Section>

      {/* AVWAP anchor + entry */}
      <div className="grid gap-4 md:grid-cols-2">
        <Section title="AVWAP anchor" tip="The candle on YESTERDAY the AVWAP starts accumulating from. The line then continues through today.">
          <div className="grid grid-cols-2 gap-3">
            <Field label="Anchor hour (IST)">
              <select className={INP} value={cfg.anchor_hour}
                onChange={(e) => set({ anchor_hour: Number(e.target.value) })}>
                {Array.from({ length: 7 }, (_, i) => 9 + i).map((h) => (
                  <option key={h} value={h}>{String(h).padStart(2, '0')}:XX</option>
                ))}
              </select>
            </Field>
            <Field label="Anchor minute">
              <select className={INP} value={cfg.anchor_minute}
                onChange={(e) => set({ anchor_minute: Number(e.target.value) })}>
                {[0, 15, 30, 45].map((m) => (
                  <option key={m} value={m}>{String(m).padStart(2, '0')}</option>
                ))}
              </select>
            </Field>
          </div>
          <p className="text-[11px] text-gray-500 mt-2">
            Default 13:00 — a "post-lunch" anchor many desks use to re-mark the book and watch overnight
            continuation / fade.
          </p>
        </Section>

        <Section title="Entry trigger" tip="How far past AVWAP the close must be before we enter. 10000 bps = 100% so a value of 5 ≈ 0.05% break.">
          <div className="grid grid-cols-2 gap-3">
            <Field label="Threshold (bps)">
              <input type="number" min="0" max="500" step="1" className={INP}
                value={cfg.entry_threshold_bps}
                onChange={(e) => set({ entry_threshold_bps: Number(e.target.value) })} />
            </Field>
            <Field label="Max trades / day">
              <input type="number" min="1" max="10" step="1" className={INP}
                value={cfg.max_trades_per_day}
                onChange={(e) => set({ max_trades_per_day: Number(e.target.value) })} />
            </Field>
          </div>
          <p className="text-[11px] text-gray-500 mt-2">
            5 bps ≈ 0.05% break. Raise it for stricter breakouts (fewer, cleaner trades);
            lower it for more sensitive entries.
          </p>
        </Section>
      </div>

      {/* Exit rules */}
      <Section title="Exit rules">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <Field label="Stop (pts)" icon={<Shield className="w-3.5 h-3.5" />}>
            <input type="number" min="1" step="1" className={INP}
              value={cfg.stop_pts} onChange={(e) => set({ stop_pts: Number(e.target.value) })} />
          </Field>
          <Field label="Target (pts)" icon={<Target className="w-3.5 h-3.5" />}>
            <input type="number" min="1" step="1" className={INP}
              value={cfg.target_pts} onChange={(e) => set({ target_pts: Number(e.target.value) })} />
          </Field>
          <Field label="Max hold (min)" icon={<Clock className="w-3.5 h-3.5" />}>
            <input type="number" min="1" max="375" step="1" className={INP}
              value={cfg.max_hold_mins} onChange={(e) => set({ max_hold_mins: Number(e.target.value) })} />
          </Field>
          <Field label="Cost + Slippage (pts)">
            <div className="flex gap-1">
              <input type="number" min="0" step="0.25" className={INP + ' w-full'}
                value={cfg.cost_pts} title="brokerage proxy"
                onChange={(e) => set({ cost_pts: Number(e.target.value) })} />
              <input type="number" min="0" step="0.25" className={INP + ' w-full'}
                value={cfg.slippage_pts} title="slippage"
                onChange={(e) => set({ slippage_pts: Number(e.target.value) })} />
            </div>
          </Field>
        </div>
      </Section>

      {/* Timing */}
      <Section title="Timing (IST)">
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
          <Field label="Entry starts">
            <input type="time" className={INP} value={hhmmFromMin(cfg.entry_from)}
              onChange={(e) => set({ entry_from: minFromHHMM(e.target.value) })} />
          </Field>
          <Field label="No new entries after">
            <input type="time" className={INP} value={hhmmFromMin(cfg.entry_cutoff)}
              onChange={(e) => set({ entry_cutoff: minFromHHMM(e.target.value) })} />
          </Field>
          <Field label="Mandatory square-off">
            <input type="time" className={INP} value={hhmmFromMin(cfg.squareoff)}
              onChange={(e) => set({ squareoff: minFromHHMM(e.target.value) })} />
          </Field>
        </div>
      </Section>
    </div>
  );
}

const INP = 'input-field !py-1.5 !px-2 text-[13px] w-full';

function Field({ label, icon, children }) {
  return (
    <label className="block">
      <div className="text-[10px] uppercase tracking-[0.18em] text-gray-500 mb-1 font-semibold flex items-center gap-1">
        {icon}{label}
      </div>
      {children}
    </label>
  );
}

function Section({ title, tip, children }) {
  return (
    <div className="card !p-4 space-y-2">
      <div className="flex items-center gap-2">
        <h3 className="text-[13px] font-semibold text-gray-100">{title}</h3>
        {tip && <span className="text-[11px] text-gray-500" title={tip}>ⓘ</span>}
      </div>
      {children}
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────── */
/*                           Results                                */
/* ─────────────────────────────────────────────────────────────── */

function ResultsPanel({ result }) {
  const s = result.summary || {};
  const equity = result.equity || [];
  const perDay = result.per_day || [];
  const trades = result.trades || [];
  const cfg = result.config || {};

  if (!s.trades) {
    return (
      <div className="card text-center py-10">
        <AlertTriangle className="w-8 h-8 text-amber-400 mx-auto mb-2" />
        <div className="text-gray-200 font-semibold">No trades fired in this window</div>
        <div className="text-[12px] text-gray-500 mt-1">
          Try widening the date range, loosening the threshold, or switching index.
        </div>
      </div>
    );
  }

  const csv = useMemo(() => {
    const header = ['date', 'side', 'entry_time', 'entry', 'anchor_time', 'anchor_close',
                    'avwap_at_entry', 'exit_time', 'exit', 'reason', 'held_mins',
                    'gross_pts', 'costs_pts', 'net_pts', 'result'];
    const rows = [header.join(',')];
    for (const t of trades) {
      rows.push(header.map((h) => t[h] == null ? '' : String(t[h])).join(','));
    }
    return rows.join('\n');
  }, [trades]);

  const download = () => {
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `avwap_${cfg.index}_${cfg.start}_${cfg.end}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      {/* Headline */}
      <div className="card">
        <div className="flex items-center justify-between mb-3 flex-wrap gap-2">
          <div className="flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-brand-400" />
            <h3 className="text-sm font-semibold text-white">
              Results · {cfg.index} · {cfg.start} → {cfg.end} · anchor {String(cfg.anchor_hour).padStart(2, '0')}:{String(cfg.anchor_minute).padStart(2, '0')}
            </h3>
          </div>
          <button onClick={download} className="btn-secondary !py-1.5 !px-3 text-[12px] flex items-center gap-1">
            <FileText className="w-3.5 h-3.5" />CSV
          </button>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          <Kpi label="Trades" value={fmtInt(s.trades)} sub={`${s.sessions_with_trades} of ${s.sessions_simulated} sessions`} />
          <Kpi label="Net (pts)" value={fmtNum(s.net_pts)} valueCls={tone(s.net_pts)} sub="sum of net points" />
          <Kpi label="Win rate" value={fmtPct(s.win_rate)}
            sub={<><span className="text-emerald-400">{s.wins}W</span> · <span className="text-red-400">{s.losses}L</span></>} />
          <Kpi label="Avg / trade" value={fmtNum(s.avg_pts)} valueCls={tone(s.avg_pts)} sub="mean net pts" />
          <Kpi label="Profit factor" value={s.profit_factor == null ? '—' : s.profit_factor.toFixed(2)}
            valueCls={(s.profit_factor || 0) >= 1 ? 'text-emerald-400' : 'text-red-400'}
            sub="gross W ÷ gross L" />
          <Kpi label="Max DD (pts)" value={fmtNum(s.max_drawdown)} valueCls="text-red-400"
            sub={`best ${fmtNum(s.best)} · worst ${fmtNum(s.worst)}`} />
        </div>
      </div>

      {/* Equity + per-day */}
      <div className="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
        <div className="card">
          <h3 className="text-sm font-semibold text-white mb-2">Equity curve (cumulative net points)</h3>
          <div style={{ width: '100%', height: 260 }}>
            <ResponsiveContainer>
              <AreaChart data={equity} margin={{ top: 10, right: 12, left: 0, bottom: 0 }}>
                <CartesianGrid stroke="#232f43" strokeDasharray="3 3" />
                <XAxis dataKey="i" tick={{ fontSize: 10, fill: '#9ca3af' }} />
                <YAxis tick={{ fontSize: 10, fill: '#9ca3af' }} />
                <Tooltip contentStyle={{ background: '#0b1220', border: '1px solid #232f43', fontSize: 12 }}
                  labelFormatter={(l) => `trade #${l}`} />
                <ReferenceLine y={0} stroke="#6b7280" />
                <Area type="monotone" dataKey="cum" stroke="#60a5fa" fill="#60a5fa" fillOpacity={0.2} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>
        <div className="card">
          <h3 className="text-sm font-semibold text-white mb-2">Per-day net P&L (pts)</h3>
          <div style={{ width: '100%', height: 260 }}>
            <ResponsiveContainer>
              <BarChart data={perDay} margin={{ top: 10, right: 12, left: 0, bottom: 0 }}>
                <CartesianGrid stroke="#232f43" strokeDasharray="3 3" />
                <XAxis dataKey="date" tick={{ fontSize: 9, fill: '#9ca3af' }} />
                <YAxis tick={{ fontSize: 10, fill: '#9ca3af' }} />
                <Tooltip contentStyle={{ background: '#0b1220', border: '1px solid #232f43', fontSize: 12 }} />
                <ReferenceLine y={0} stroke="#6b7280" />
                <Bar dataKey="net_pts">
                  {perDay.map((d, i) => <Cell key={i} fill={(d.net_pts || 0) >= 0 ? '#10b981' : '#ef4444'} />)}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Trade ledger */}
      <div className="card !p-0 overflow-hidden">
        <div className="px-4 py-2.5 border-b border-surface-3 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-white">Trades ({trades.length})</h3>
          <span className="text-[11px] text-gray-500">newest first</span>
        </div>
        <div className="overflow-x-auto max-h-[480px]">
          <table className="w-full text-[12px]">
            <thead className="sticky top-0 bg-surface-3/80 backdrop-blur-sm z-10">
              <tr className="text-[10px] uppercase tracking-wider text-gray-300 border-b border-surface-4">
                <th className="px-2 py-1.5 text-left">Date</th>
                <th className="px-2 py-1.5 text-left">Anchor</th>
                <th className="px-2 py-1.5 text-left">Side</th>
                <th className="px-2 py-1.5 text-left">Entry</th>
                <th className="px-2 py-1.5 text-right">@ AVWAP</th>
                <th className="px-2 py-1.5 text-left">Exit</th>
                <th className="px-2 py-1.5 text-left">Reason</th>
                <th className="px-2 py-1.5 text-right">Held</th>
                <th className="px-2 py-1.5 text-right">Net pts</th>
                <th className="px-2 py-1.5 text-center">R</th>
              </tr>
            </thead>
            <tbody>
              {[...trades].reverse().map((t, i) => (
                <tr key={i} className="border-b border-surface-3/60 hover:bg-surface-2/40">
                  <td className="px-2 py-1 mono text-gray-300">{t.date}</td>
                  <td className="px-2 py-1 mono text-gray-500">{t.anchor_time} · {fmtNum(t.anchor_close)}</td>
                  <td className="px-2 py-1">
                    <span className={`px-1.5 py-0.5 rounded text-[10.5px] font-bold ${
                      t.side === 'LONG' ? 'bg-emerald-500/20 text-emerald-300' : 'bg-red-500/20 text-red-300'}`}>
                      {t.side === 'LONG' ? <TrendingUp className="w-2.5 h-2.5 inline mr-0.5" /> : <TrendingDown className="w-2.5 h-2.5 inline mr-0.5" />}
                      {t.side}
                    </span>
                  </td>
                  <td className="px-2 py-1 mono">
                    <div>{t.entry_time}</div>
                    <div className="text-gray-500 text-[11px]">{fmtNum(t.entry)}</div>
                  </td>
                  <td className="px-2 py-1 mono text-right text-gray-400">{fmtNum(t.avwap_at_entry)}</td>
                  <td className="px-2 py-1 mono">
                    <div>{t.exit_time || '—'}</div>
                    <div className="text-gray-500 text-[11px]">{fmtNum(t.exit)}</div>
                  </td>
                  <td className="px-2 py-1">
                    <span className={`text-[10.5px] font-bold uppercase tracking-wider ${
                      t.reason === 'TARGET' ? 'text-emerald-400'
                      : t.reason === 'STOP' ? 'text-red-400'
                      : t.reason === 'EOD' ? 'text-amber-400'
                      : 'text-sky-400'}`}>{t.reason}</span>
                  </td>
                  <td className="px-2 py-1 text-right mono text-gray-400">{t.held_mins ?? '—'}m</td>
                  <td className={`px-2 py-1 text-right mono font-bold ${tone(t.net_pts)}`}>
                    {t.net_pts == null ? '—' : `${t.net_pts >= 0 ? '+' : ''}${fmtNum(t.net_pts)}`}
                  </td>
                  <td className="px-2 py-1 text-center">
                    <span className={`text-[10px] font-bold ${
                      t.result === 'WIN' ? 'text-emerald-400'
                      : t.result === 'LOSS' ? 'text-red-400' : 'text-gray-400'}`}>
                      {t.result === 'WIN' ? 'W' : t.result === 'LOSS' ? 'L' : '—'}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="text-[11px] text-gray-500">
        Fills simulated on the index candle. SL / TGT fire on intra-bar high / low. Costs = brokerage + slippage proxy, applied once per trade.
        Backtest only — no orders are placed.
      </div>
    </div>
  );
}

function Kpi({ label, value, sub, valueCls = 'text-white' }) {
  return (
    <div className="bg-surface-2 rounded-lg px-3 py-2 border border-surface-3">
      <div className="text-[10px] uppercase tracking-wider text-gray-500 font-semibold">{label}</div>
      <div className={`mono text-lg font-bold ${valueCls}`}>{value}</div>
      {sub != null && <div className="text-[10.5px] text-gray-500 mt-0.5">{sub}</div>}
    </div>
  );
}
