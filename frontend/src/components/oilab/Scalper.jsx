import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ResponsiveContainer, LineChart, Line, XAxis, YAxis, Tooltip, CartesianGrid,
  BarChart, Bar, PieChart, Pie, Cell, Legend, ReferenceLine, AreaChart, Area,
} from 'recharts';
import {
  Activity, AlertTriangle, BarChart3, Clock, Download, FileText, FlaskConical,
  History as HistoryIcon, Info, Minus, Pause, Play, Plus, Radio, RefreshCw,
  Settings as SettingsIcon, Trash2, XCircle, Zap,
} from 'lucide-react';
import { api } from '../../api';
import { fmtNum, fmtInt, isNum, tone, Section, Stat, Empty, Tip } from './ui';

/**
 * Scalper — intraday score-based paper engine inside the OI Lab.
 *
 * Reads the OI Lab bias tape (which already generates scores) — does NOT compute a
 * score here, does NOT touch the OI Lab's own logic. Everything it writes goes into
 * the ``scalper_trade`` table; nothing else is affected.
 *
 * Views:
 *   Desk       — live signal + today's open positions + per-index status
 *   Settings   — three-column per-index table (NIFTY / BANKNIFTY / SENSEX)
 *   Ledger     — exact-order trade audit, CSV/TXT export
 *   Analytics  — summary cards, equity, drawdown, daily P&L, win/loss mix
 *   Backtest   — chronological replay over recorded tape
 *   Rejected   — audit of skipped signals, with reasons
 *
 * Paper only. There is no broker path in this module by design.
 */

const IDX = ['NIFTY', 'BANKNIFTY', 'SENSEX'];
const IDX_COLORS = { NIFTY: '#3987e5', BANKNIFTY: '#d95926', SENSEX: '#9b59b6' };
// Same ITM table the Auto Trade desk uses — kept in sync with the backend validator.
const ITM_POINTS = { NIFTY: [0, 50, 100, 150, 200], BANKNIFTY: [0, 100, 200, 300], SENSEX: [0, 100, 200, 300] };
const strikeLabel = (p) => (Number(p) ? `ITM ${p}` : 'ATM');
const REVERSAL_MODES = [
  ['exit_only', 'Exit only — wait for a fresh signal'],
  ['exit_and_reverse', 'Exit and reverse — re-enter the other side only on a fresh, confirmed opposite signal'],
];
const HOLD_UNITS = [
  ['minutes', 'Minutes'],
  ['hours', 'Hours'],
  ['days', 'Days'],
  ['expiry', 'Until expiry'],
];

const STATE_CLS = {
  WAITING: 'bg-surface-3 text-gray-400',
  'BULLISH SETUP': 'bg-emerald-500/15 text-emerald-300',
  'BEARISH SETUP': 'bg-red-500/15 text-red-300',
  'LONG ACTIVE': 'bg-sky-500/15 text-sky-300',
  'SHORT ACTIVE': 'bg-amber-500/15 text-amber-300',
  'EXIT SIGNAL': 'bg-orange-500/20 text-orange-300',
};

const toHHMM = (m) => {
  if (!isNum(m)) return '—';
  const n = Math.round(Number(m));
  return `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;
};
const fromHHMM = (s) => {
  const [h, m] = String(s || '').split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
};
const today = () => new Date().toISOString().slice(0, 10);
const daysAgo = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
const realNum = (v) => v !== '' && v !== null && v !== undefined && Number.isFinite(Number(v));

function Badge({ children, cls = 'bg-surface-3 text-gray-300' }) {
  return <span className={`px-1.5 py-px rounded text-[10.5px] font-semibold whitespace-nowrap ${cls}`}>{children}</span>;
}

function SideBadge({ side }) {
  return <Badge cls={side === 'CE' ? 'bg-emerald-500/15 text-emerald-400' : 'bg-red-500/15 text-red-400'}>{side === 'CE' ? 'LONG' : 'SHORT'}</Badge>;
}

function NumField({ value, onChange, step = 1, min, max, disabled = false, width = 'w-16' }) {
  const dec = (String(step).split('.')[1] || '').length;
  const clamp = (x) => {
    let v = x;
    if (isNum(min)) v = Math.max(min, v);
    if (isNum(max)) v = Math.min(max, v);
    return Number(Number(v).toFixed(dec));
  };
  const bump = (dir) => {
    if (disabled) return;
    const base = realNum(value) ? Number(value) : (isNum(min) ? min : 0);
    onChange(clamp(base + dir * step));
  };
  const bad = !disabled && (!realNum(value)
    || (isNum(min) && Number(value) < min) || (isNum(max) && Number(value) > max));
  const btn = 'px-1.5 flex items-center text-gray-400 hover:text-white hover:bg-surface-3 disabled:opacity-40';
  return (
    <div className={`inline-flex items-stretch rounded-md border bg-surface-2 overflow-hidden ${bad
      ? 'border-red-500/70' : 'border-surface-3'} ${disabled ? 'opacity-50' : ''}`}>
      <button type="button" tabIndex={-1} disabled={disabled} onClick={() => bump(-1)} className={btn}>
        <Minus className="w-3 h-3" />
      </button>
      <input type="text" inputMode="decimal" disabled={disabled} value={value ?? ''}
        onChange={(e) => onChange(e.target.value.replace(/[^0-9.-]/g, ''))}
        onKeyDown={(e) => {
          if (e.key === 'ArrowUp') { e.preventDefault(); bump(1); }
          if (e.key === 'ArrowDown') { e.preventDefault(); bump(-1); }
        }}
        className={`bg-transparent text-center mono text-[12px] py-1 outline-none ${width}`} />
      <button type="button" tabIndex={-1} disabled={disabled} onClick={() => bump(1)} className={btn}>
        <Plus className="w-3 h-3" />
      </button>
    </div>
  );
}

/** Distinct On/Off pill — green bordered + glowing dot when ON, red bordered + hollow
 * dot when OFF. The two states must never look like the same resting button. */
/**
 * Premium-first SL/TGT field: {enabled, unit, value}.
 * Units: premium_pct (% of entry premium) | premium_pts (₹/unit) | index_pts (legacy).
 * Legacy configs loaded with only `points` come back as {unit: 'index_pts', value: points}.
 */
function RiskField({ v, setter }) {
  const d = v || { enabled: false, unit: 'premium_pct', value: 30 };
  const unit = d.unit || (d.points != null && d.value == null ? 'index_pts' : 'premium_pct');
  const val = d.value != null ? d.value : d.points;
  return (
    <div className="flex items-center gap-1">
      <Toggle on={!!d.enabled} onChange={(x) => setter({ enabled: x })} />
      <NumField value={val} min={0} max={10000} step={unit === 'premium_pct' ? 1 : 5} width="w-14"
        disabled={!d.enabled}
        onChange={(x) => setter({ value: x, points: x })} />
      <select value={unit}
        onChange={(e) => setter({ unit: e.target.value })}
        disabled={!d.enabled}
        className="bg-surface-1 border border-surface-3 rounded text-[10px] px-1 py-0.5 text-gray-200 disabled:opacity-40">
        <option value="premium_pct">% prem</option>
        <option value="premium_pts">prem pts</option>
        <option value="index_pts">index pts (legacy)</option>
      </select>
    </div>
  );
}

function Toggle({ on, onChange, disabled = false, labels = ['On', 'Off'] }) {
  const base = 'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-semibold border-2 transition';
  const cls = on
    ? 'border-emerald-500 bg-emerald-500/20 text-emerald-200 shadow-[0_0_0_1px_rgba(16,185,129,0.25)]'
    : 'border-red-500/70 bg-red-500/10 text-red-300';
  return (
    <button type="button" disabled={disabled} onClick={() => onChange(!on)}
      aria-pressed={!!on} title={on ? labels[0] : labels[1]}
      className={`${base} ${cls} ${disabled ? 'opacity-50 cursor-not-allowed' : 'hover:brightness-110'}`}>
      <span className={on
        ? 'w-2 h-2 rounded-full bg-emerald-400 shadow-[0_0_6px_rgba(16,185,129,0.9)]'
        : 'w-2 h-2 rounded-full border border-red-400 bg-transparent'} />
      {on ? labels[0] : labels[1]}
    </button>
  );
}

const SEL = 'input-field !py-1 !px-2 text-[12px]';

/* ─────────────────────────────────────────────────────────────────────── */

export default function Scalper({ active = false }) {
  const [view, setView] = useState('desk');
  const [desk, setDesk] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await api.scalperDesk();
      if (r?.status === 'error') setErr(r.message);
      else { setErr(''); setDesk(r); }
    } catch (e) { setErr(String(e.message || e)); }
  }, []);

  useEffect(() => { if (active) load(); }, [active, load]);
  useEffect(() => {
    if (!active || view !== 'desk') return undefined;
    const t = setInterval(() => { if (!document.hidden) load(); }, 10000);
    return () => clearInterval(t);
  }, [active, view, load]);

  // Switch one index between paper and live. Live asks first, and the dialog is explicit
  // that live broker orders are NOT wired in this version — the engine keeps executing
  // Live now places real broker orders when the three app gates are clear.
  // Switching to live always asks first and names the index, so another one is never
  // changed by accident.
  const switchMode = async (idx, mode) => {
    if (mode === 'live') {
      const ok = window.confirm(
        `Switch ${idx} to LIVE?\n\n`
        + `From the next confirmed ${idx} signal, the Scalper will place a REAL `
        + 'MARKET BUY on your broker for the ATM/ITM option (1 lot) and a MARKET SELL '
        + 'on exit (score reversal / SL / TGT / max hold / EOD).\n\n'
        + 'LIVE is sent only when:\n'
        + '  • TRADING_ENABLED is on\n'
        + '  • the app is NOT in global paper mode\n'
        + '  • the risk fence is clear\n'
        + 'If any gate fails, the trade falls back to paper automatically and the reason '
        + 'is written to the trade audit — nothing is silently placed.\n\n'
        + `Only ${idx} changes — other indices keep their own mode. ${idx} stays LIVE `
        + 'until you switch it back.',
      );
      if (!ok) return;
    }
    setBusy(true);
    try {
      const r = await api.scalperSaveConfig({ indices: { [idx]: { mode } } });
      if (r?.status === 'error') setErr(r.message); else await load();
    } catch (e) { setErr(String(e.message || e)); } finally { setBusy(false); }
  };

  // Global on/off for new entries. Open positions keep being managed either way.
  const toggleRunning = async () => {
    setBusy(true);
    try {
      const r = await api.scalperSaveConfig({ running: !desk?.running });
      if (r?.status === 'error') setErr(r.message); else await load();
    } catch (e) { setErr(String(e.message || e)); } finally { setBusy(false); }
  };

  return (
    <div className="space-y-4">
      {/* Top banner — paper/live note + data source */}
      <div className="rounded-lg border border-brand-500/30 bg-brand-500/5 px-3 py-2 text-[12px] text-gray-300 flex items-start gap-2">
        <Zap className="w-4 h-4 text-brand-300 mt-0.5 shrink-0" />
        <div>
          <b className="text-brand-300">Scalper · Paper by default</b> — consumes scores recorded by the OI Lab bias tape.
          An index set to LIVE places a real MARKET BUY for the ATM/ITM option via your broker on the next confirmed signal
          (same three app gates as Auto Trade). This tool does not alter the OI Lab's score generation.
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {[
          ['desk', 'Desk', Radio],
          ['ledger', 'Trade Ledger', HistoryIcon],
          ['analytics', 'Analytics', BarChart3],
          ['backtest', 'Backtest', FlaskConical],
          ['rejected', 'Rejected Signals', AlertTriangle],
          ['settings', 'Settings', SettingsIcon],
        ].map(([id, lbl, Icon]) => (
          <button key={id} onClick={() => setView(id)}
            className={`px-3 py-1.5 rounded-md text-[12.5px] flex items-center gap-1.5 border ${view === id
              ? 'border-brand-500/60 bg-brand-500/15 text-brand-300'
              : 'border-surface-3 text-gray-400 hover:text-white'}`}>
            <Icon className="w-3.5 h-3.5" />{lbl}
          </button>
        ))}
        <div className="ml-auto flex items-center gap-2">
          {desk && (
            <>
              {IDX.map((i) => {
                const m = (desk.modes || {})[i] || 'paper';
                return <Badge key={i} cls={m === 'live' ? 'bg-red-500/20 text-red-300' : 'bg-surface-3 text-gray-300'}>{i} {m === 'live' ? '● LIVE' : 'PAPER'}</Badge>;
              })}
              <button onClick={toggleRunning} disabled={busy}
                className="btn-secondary !py-1.5 !px-3 text-[12px] flex items-center gap-1.5">
                {desk.running
                  ? <><Pause className="w-3.5 h-3.5" />Pause entries</>
                  : <><Play className="w-3.5 h-3.5" />Resume entries</>}
              </button>
            </>
          )}
          <button onClick={load} className="btn-secondary !py-1.5 !px-2" title="Refresh"><RefreshCw className="w-3.5 h-3.5" /></button>
        </div>
      </div>

      {err && <div className="text-[12px] text-red-400 flex items-start gap-1.5"><AlertTriangle className="w-3.5 h-3.5 mt-0.5" />{err}</div>}

      {view === 'desk' && (desk ? <Desk d={desk} reload={load} switchMode={switchMode} toggleRunning={toggleRunning} busy={busy} /> : <Empty>Loading the Scalper desk…</Empty>)}
      {view === 'ledger' && <LedgerView />}
      {view === 'analytics' && <AnalyticsView />}
      {view === 'backtest' && <BacktestView />}
      {view === 'rejected' && <RejectedView />}
      {view === 'settings' && <SettingsView onSaved={load} switchMode={switchMode} modes={desk?.modes || {}} />}
    </div>
  );
}

/* ── DESK ──────────────────────────────────────────────────────────── */

function Desk({ d, reload, switchMode, toggleRunning, busy }) {
  const cfg = d.config || {};
  const scores = d.scores || {};
  const signals = d.signals || {};
  const opens = d.open_positions || [];
  const today = d.today || {};
  const liveIdx = IDX.filter((i) => (d.modes || {})[i] === 'live');
  return (
    <div className="space-y-4">
      {liveIdx.length > 0 && (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-[12.5px] text-red-200 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
          <div>
            <b>{liveIdx.join(' and ')} {liveIdx.length > 1 ? 'are' : 'is'} armed for LIVE</b> — on the next confirmed
            signal the Scalper will place a MARKET BUY for the ATM/ITM option via your broker. All three app gates
            (TRADING_ENABLED, not in global paper mode, risk fence clear) must pass at the moment of entry; if any
            fails the trade falls back to paper and the reason is logged in the trade audit.
          </div>
        </div>
      )}
      <Section title="Today"
        right={(
          <div className="flex items-center gap-2">
            <Badge cls={d.running ? 'bg-emerald-500/15 text-emerald-300' : 'bg-surface-3 text-gray-300'}>
              {d.running ? 'Entries ON' : 'Entries OFF'}
            </Badge>
            <span className="text-[11px] text-gray-500 mono">{d.now}</span>
          </div>
        )}>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <Stat label="Entries today" value={fmtInt(today.entries)} />
          <Stat label="Closed today" value={fmtInt(today.closed)} />
          <Stat label="Realised (pts)" value={fmtNum(today.realised_points)} valueClass={tone(today.realised_points)} />
          <Stat label="Unrealised (pts)" value={fmtNum(today.unrealised_points)} valueClass={tone(today.unrealised_points)} />
        </div>
      </Section>

      <div className="grid gap-3 lg:grid-cols-3">
        {IDX.map((idx) => (
          <SignalCard key={idx} idx={idx} cfg={cfg} score={scores[idx]} signal={signals[idx]}
            mode={(d.modes || {})[idx] || 'paper'}
            onMode={(m) => switchMode?.(idx, m)} busy={busy} />
        ))}
      </div>

      <OpenPositions rows={opens} reload={reload} />
    </div>
  );
}

function SignalCard({ idx, cfg, score, signal, mode, onMode, busy }) {
  const icfg = (cfg.indices || {})[idx] || {};
  const state = signal?.state || 'WAITING';
  const sc = score?.ok ? score.score : null;
  const callAt = icfg.entry_score_long;
  const putAt = icfg.entry_score_short;
  const scoreCls = !isNum(sc) ? 'text-gray-400'
    : sc >= Number(callAt || 999) ? 'text-emerald-400'
    : sc <= Number(putAt || -999) ? 'text-red-400'
    : 'text-gray-100';
  const live = mode === 'live';
  return (
    <div className={`card !p-3 border-l-4`} style={{ borderLeftColor: IDX_COLORS[idx] }}>
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="text-[13px] font-semibold text-gray-100">{idx}</div>
          {icfg.enabled === false && <Badge>off</Badge>}
        </div>
        <div className="flex items-center gap-1.5">
          <Badge cls="bg-surface-3 text-gray-200">{strikeLabel(icfg.itm_points)}</Badge>
          <Badge cls={live ? 'bg-red-500/20 text-red-300' : 'bg-surface-3 text-gray-200'}>{live ? '● LIVE' : 'PAPER'}</Badge>
          <Badge cls={STATE_CLS[state] || 'bg-surface-3 text-gray-300'}>{state}</Badge>
        </div>
      </div>
      <div className="mt-2 grid grid-cols-3 gap-2">
        <Stat label="Score" value={isNum(sc) ? fmtNum(sc, 1) : '—'} valueClass={scoreCls}
          sub={score?.ok ? `${score.time} · ${score.age_min}m` : (score?.why || 'no tape')} />
        <Stat label="Index" value={isNum(score?.spot) ? fmtNum(score.spot, 2) : '—'}
          sub={`entry ≥ ${fmtNum(callAt, 0)} / ≤ ${fmtNum(putAt, 0)}`} />
        <Stat label="Exits at" value={`${fmtNum(icfg.exit_score_long, 0)} / ${fmtNum(icfg.exit_score_short, 0)}`}
          sub={describeExits(icfg)} />
      </div>
      {signal?.detail && <div className="text-[11.5px] text-gray-500 mt-2">{signal.detail}</div>}
      <div className="mt-2 pt-2 border-t border-surface-3/60 flex items-center justify-between gap-2">
        <div className="text-[11px] text-gray-500">
          {live ? 'Live preference saved (broker path not wired — runs as paper).'
                : 'Paper mode — simulation only.'}
        </div>
        <button type="button" disabled={busy} onClick={() => onMode?.(live ? 'paper' : 'live')}
          className={`!py-1 !px-2.5 text-[11.5px] ${live ? 'btn-secondary' : 'btn-primary'}`}>
          {live ? 'Switch to paper' : 'Go live'}
        </button>
      </div>
    </div>
  );
}

function describeExits(icfg) {
  const bits = [];
  const h = icfg.max_hold || {};
  if (h.unit === 'expiry') bits.push('hold to expiry');
  else if (h.unit) bits.push(`${h.value}${h.unit[0]}`);
  const _ru = (r) => {
    const u = r?.unit || (r?.points != null && r?.value == null ? 'index_pts' : 'premium_pct');
    const n = r?.value != null ? r.value : r?.points;
    if (u === 'premium_pct') return `${n}%`;
    if (u === 'premium_pts') return `₹${n}`;
    return `${n} idx`;
  };
  if (icfg.stop_loss?.enabled) bits.push(`SL ${_ru(icfg.stop_loss)}`);
  if (icfg.target?.enabled)    bits.push(`TGT ${_ru(icfg.target)}`);
  return bits.join(' · ');
}

function OpenPositions({ rows, reload }) {
  if (!rows.length) {
    return (
      <Section title="Open paper positions"
        tip="Simulated positions managed by the engine. Index price moves are the execution reference.">
        <Empty>No open paper positions right now.</Empty>
      </Section>
    );
  }
  const cols = ['Index', 'Dir', 'Signal', 'Entry', 'Index at entry', 'Live P&L (pts)', 'Max fav', 'Max adv', 'Trade'];
  return (
    <Section title={`Open paper positions (${rows.length})`}>
      <div className="overflow-x-auto">
        <table className="w-full text-[12px]">
          <thead className="text-[10px] uppercase tracking-wider text-gray-500">
            <tr className="border-b border-surface-3">
              {cols.map((h, i) => <th key={i} className={`px-2 py-1.5 ${i >= 4 && i <= 7 ? 'text-right' : 'text-left'}`}>{h}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => (
              <tr key={p.id} className="border-b border-surface-3/50">
                <td className="px-2 py-1.5"><Badge cls="bg-surface-3 text-gray-200">{p.index}</Badge></td>
                <td className="px-2 py-1.5"><SideBadge side={p.direction} /></td>
                <td className="px-2 py-1.5 mono text-[11px] text-gray-400">
                  {p.signal_time} · sc {fmtNum(p.signal_score, 1)}
                </td>
                <td className="px-2 py-1.5 mono text-[11px] text-gray-300">{p.entry_time}</td>
                <td className="px-2 py-1.5 text-right mono">{fmtNum(p.entry_spot, 2)}</td>
                <td className={`px-2 py-1.5 text-right mono font-semibold ${tone(p.live_pnl_points)}`}>{fmtNum(p.live_pnl_points, 2)}</td>
                <td className="px-2 py-1.5 text-right mono text-emerald-400">{fmtNum(p.max_fav, 2)}</td>
                <td className="px-2 py-1.5 text-right mono text-red-400">{fmtNum(p.max_adv, 2)}</td>
                <td className="px-2 py-1.5 text-gray-500 mono text-[11px]">#{p.id}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Section>
  );
}

/* ── LEDGER ─────────────────────────────────────────────────────────── */

function useLedger(initial = {}) {
  const [filters, setFilters] = useState({ source: 'paper', index: '', day_from: '', day_to: '', ...initial });
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const load = useCallback(async () => {
    setBusy(true); setErr('');
    try {
      const payload = Object.fromEntries(Object.entries(filters).filter(([, v]) => v !== '' && v !== null && v !== undefined));
      const r = await api.scalperLedger(payload);
      if (r?.status === 'error') setErr(r.message); else setData(r);
    } catch (e) { setErr(String(e.message || e)); } finally { setBusy(false); }
  }, [filters]);

  useEffect(() => { load(); }, [load]);
  return { filters, setFilters, data, busy, err, load };
}

function LedgerView() {
  const { filters, setFilters, data, busy, err, load } = useLedger();
  const [dlBusy, setDlBusy] = useState('');

  const download = async (kind) => {
    setDlBusy(kind);
    try {
      const payload = Object.fromEntries(Object.entries(filters).filter(([, v]) => v !== '' && v !== null && v !== undefined));
      const blob = await api.scalperLedgerDownload(kind, { ...payload, limit: 10000 });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `scalper_ledger.${kind}`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      alert(`Download failed: ${e.message || e}`);
    } finally { setDlBusy(''); }
  };

  return (
    <div className="space-y-3">
      <Section title="Filters">
        <div className="flex flex-wrap items-end gap-2">
          <label className="block"><div className="text-[10px] uppercase tracking-wider text-gray-500 mb-0.5">Source</div>
            <select className={SEL} value={filters.source} onChange={(e) => setFilters({ ...filters, source: e.target.value })}>
              <option value="paper">Paper trades</option>
              <option value="backtest">Backtest runs</option>
            </select>
          </label>
          <label className="block"><div className="text-[10px] uppercase tracking-wider text-gray-500 mb-0.5">Index</div>
            <select className={SEL} value={filters.index} onChange={(e) => setFilters({ ...filters, index: e.target.value })}>
              <option value="">All</option>
              {IDX.map((i) => <option key={i} value={i}>{i}</option>)}
            </select>
          </label>
          <label className="block"><div className="text-[10px] uppercase tracking-wider text-gray-500 mb-0.5">From</div>
            <input type="date" className={SEL} value={filters.day_from} onChange={(e) => setFilters({ ...filters, day_from: e.target.value })} />
          </label>
          <label className="block"><div className="text-[10px] uppercase tracking-wider text-gray-500 mb-0.5">To</div>
            <input type="date" className={SEL} value={filters.day_to} onChange={(e) => setFilters({ ...filters, day_to: e.target.value })} />
          </label>
          <button onClick={load} className="btn-secondary !py-1.5 !px-3 text-[12px]" disabled={busy}>
            <RefreshCw className={`w-3.5 h-3.5 inline mr-1 ${busy ? 'animate-spin' : ''}`} />Reload
          </button>
          <div className="ml-auto flex gap-2">
            <button onClick={() => download('csv')} disabled={!!dlBusy} className="btn-secondary !py-1.5 !px-3 text-[12px]">
              <Download className="w-3.5 h-3.5 inline mr-1" />CSV
            </button>
            <button onClick={() => download('txt')} disabled={!!dlBusy} className="btn-secondary !py-1.5 !px-3 text-[12px]">
              <FileText className="w-3.5 h-3.5 inline mr-1" />TXT
            </button>
          </div>
        </div>
      </Section>
      {err && <div className="text-[12px] text-red-400">{err}</div>}
      <LedgerTable data={data} />
    </div>
  );
}

function LedgerTable({ data }) {
  const [showIdx, setShowIdx] = useState(false);
  if (!data) return <Empty>Loading…</Empty>;
  if (!data.rows?.length) return <Empty>No trades for the chosen filters.</Empty>;

  const idxCols = new Set(data.index_columns || []);
  const optCols = new Set(data.option_columns || []);
  const columns = (data.columns || []).filter((c) => showIdx || !idxCols.has(c));

  const rupee = (v) => {
    if (!isNum(v)) return v || '—';
    const n = Number(v);
    const sign = n >= 0 ? '+' : '−';
    return `${sign}₹${Math.abs(Math.round(n)).toLocaleString('en-IN')}`;
  };

  return (
    <Section
      title={`Trades (${data.count}) — option P&L`}
      tip="Strike / Buy@ / Sell@ / OptPts / ₹ PnL — the actual option bought, its entry and exit premium, points, and rupee P&L. Index columns are audit-only and hidden by default — toggle them on if you want to see what the underlying did.">
      <div className="flex items-center justify-between mb-2">
        <div className="text-[11px] text-gray-500 max-w-[80%]">
          Buy@ / Sell@ are the option's premium per unit. OptPts = Sell − Buy − costs. ₹ PnL = OptPts × Qty.
          Rows where the premium could not be sourced (backtest without option data) show — in those cells.
          <br />
          <span className="text-emerald-300/80">
            SL/TGT now default to <b>option premium</b> units (% or ₹) — exits fire off the actual premium
            you'd see in the ledger, not an index-spot proxy. Legacy configs that had only "points" load as
            <b> index pts (legacy)</b> and keep behaving exactly as before; change the unit in the Settings
            tab to switch to the new premium mode.
          </span>
        </div>
        <button
          type="button"
          onClick={() => setShowIdx((v) => !v)}
          className="btn-secondary !py-1 !px-2.5 text-[11px]"
          title="Toggle the index-point audit columns (EntSpot, ExtSpot, IdxPts, IdxMaxFav, IdxMaxAdv)"
        >
          {showIdx ? 'Hide index audit' : 'Show index audit'}
        </button>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-[12px]">
          <thead className="text-[10px] uppercase tracking-wider text-gray-500">
            <tr className="border-b border-surface-3">
              <th className="px-2 py-1.5 text-left">#</th>
              <th className="px-2 py-1.5 text-left">Index</th>
              <th className="px-2 py-1.5 text-left">Mode</th>
              {columns.map((c) => (
                <th
                  key={c}
                  className={`px-2 py-1.5 text-left ${optCols.has(c) ? 'text-sky-300/80' : ''}`}
                >{c}</th>
              ))}
              <th className="px-2 py-1.5 text-left">Reason</th>
            </tr>
          </thead>
          <tbody>
            {data.rows.map((r, i) => (
              <tr key={r._id} className={`border-b border-surface-3/50 ${r._ambiguous ? 'bg-amber-500/5' : ''}`}>
                <td className="px-2 py-1 mono text-gray-500">{data.rows.length - i}</td>
                <td className="px-2 py-1"><Badge>{r._index}</Badge></td>
                <td className="px-2 py-1">
                  <Badge cls={r._mode === 'live' ? 'bg-rose-500/15 text-rose-300' : 'bg-surface-3 text-gray-400'}>
                    {(r._mode || 'paper').toUpperCase()}
                  </Badge>
                </td>
                {columns.map((c) => {
                  const v = r[c];
                  let cell;
                  if (c === 'Dir') cell = <SideBadge side={v} />;
                  else if (c === 'Result') cell = (
                    <Badge cls={v === 'WIN' ? 'bg-emerald-500/15 text-emerald-300'
                      : v === 'LOSS' ? 'bg-red-500/15 text-red-300'
                      : 'bg-surface-3 text-gray-300'}>{v || '—'}</Badge>
                  );
                  else if (c === '₹ PnL') cell = <span className={`mono font-bold ${tone(v)}`}>{rupee(v)}</span>;
                  else if (c === 'OptPts' || c === 'IdxPts') cell = <span className={`mono ${tone(v)}`}>{isNum(v) ? fmtNum(v, 2) : (v || '—')}</span>;
                  else if (c === 'Strike') cell = (
                    <span className="mono text-gray-100 font-semibold" title={r._option_symbol || ''}>{v || '—'}</span>
                  );
                  else if (c === 'Buy@' || c === 'Sell@') cell = (
                    <span className="mono text-gray-200">{isNum(v) ? fmtNum(v, 2) : '—'}</span>
                  );
                  else cell = <span className="mono text-gray-200">{v === '' || v == null ? '—' : v}</span>;
                  return <td key={c} className={`px-2 py-1 ${optCols.has(c) ? 'bg-sky-500/[0.03]' : ''}`}>{cell}</td>;
                })}
                <td className="px-2 py-1 text-[10.5px] text-gray-500">
                  {r._exit_reason || (r._state === 'OPEN' ? 'open' : '')}
                  {r._ambiguous ? ' · ambiguous (SL/TGT same candle)' : ''}
                  {r._option_source && r._option_source !== 'broker_order' && r._option_source !== 'broker_quote' && r._option_source !== 'store'
                    ? ' · premium unavailable'
                    : ''}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Section>
  );
}

/* ── ANALYTICS ───────────────────────────────────────────────────────── */

function AnalyticsView() {
  const [source, setSource] = useState('paper');
  const [index, setIndex] = useState('');
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const load = useCallback(async () => {
    setBusy(true); setErr('');
    try {
      const p = { source };
      if (index) p.index = index;
      const r = await api.scalperAnalytics(p);
      if (r?.status === 'error') setErr(r.message); else setData(r);
    } catch (e) { setErr(String(e.message || e)); } finally { setBusy(false); }
  }, [source, index]);

  useEffect(() => { load(); }, [load]);

  const s = data?.summary || {};

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <select className={SEL} value={source} onChange={(e) => setSource(e.target.value)}>
          <option value="paper">Paper</option>
          <option value="backtest">Backtests</option>
        </select>
        <select className={SEL} value={index} onChange={(e) => setIndex(e.target.value)}>
          <option value="">All indices</option>
          {IDX.map((i) => <option key={i} value={i}>{i}</option>)}
        </select>
        <button onClick={load} className="btn-secondary !py-1.5 !px-3 text-[12px]">
          <RefreshCw className={`w-3.5 h-3.5 inline mr-1 ${busy ? 'animate-spin' : ''}`} />Reload
        </button>
      </div>
      {err && <div className="text-[12px] text-red-400">{err}</div>}
      {!data || !data.count ? (
        <Empty>No closed trades yet for the chosen filters.</Empty>
      ) : (
        <>
          <Section title="Headline">
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2">
              <Stat label="Trades" value={fmtInt(s.trades)} />
              <Stat label="Win rate" value={`${fmtNum(s.win_rate, 1)}%`} valueClass={tone(s.win_rate - 50)} />
              <Stat label="Net (pts)" value={fmtNum(s.net_points, 2)} valueClass={tone(s.net_points)} />
              <Stat label="Gross (pts)" value={fmtNum(s.gross_points, 2)} />
              <Stat label="Wins" value={fmtInt(s.wins)} valueClass="text-emerald-300" />
              <Stat label="Losses" value={fmtInt(s.losses)} valueClass="text-red-300" />
              <Stat label="Profit factor" value={isNum(s.profit_factor) ? fmtNum(s.profit_factor, 2) : '—'} />
              <Stat label="Avg win" value={fmtNum(s.avg_win, 2)} valueClass="text-emerald-300" />
              <Stat label="Avg loss" value={fmtNum(s.avg_loss, 2)} valueClass="text-red-300" />
              <Stat label="Best" value={fmtNum(s.best_trade, 2)} />
              <Stat label="Worst" value={fmtNum(s.worst_trade, 2)} />
              <Stat label="Max drawdown" value={fmtNum(s.max_drawdown, 2)} valueClass="text-red-300" />
              <Stat label="Avg hold (min)" value={fmtNum(s.avg_holding_min, 1)} />
              <Stat label="Longest win streak" value={fmtInt(s.longest_win_streak)} />
              <Stat label="Longest loss streak" value={fmtInt(s.longest_loss_streak)} />
            </div>
          </Section>
          <div className="grid gap-3 lg:grid-cols-2">
            <Section title="Equity curve (cumulative net points)">
              <div style={{ width: '100%', height: 260 }}>
                <ResponsiveContainer>
                  <AreaChart data={data.equity} margin={{ top: 5, right: 10, left: 0, bottom: 0 }}>
                    <CartesianGrid stroke="#232f43" strokeDasharray="3 3" />
                    <XAxis dataKey="i" tick={{ fontSize: 10, fill: '#6b7280' }} />
                    <YAxis tick={{ fontSize: 10, fill: '#6b7280' }} />
                    <Tooltip contentStyle={{ background: '#0b1220', border: '1px solid #232f43', fontSize: 12 }}
                      formatter={(v) => fmtNum(v, 2)} labelFormatter={(l) => `trade #${l}`} />
                    <ReferenceLine y={0} stroke="#6b7280" />
                    <Area type="monotone" dataKey="cum" stroke="#3987e5" fill="#3987e5" fillOpacity={0.2} />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </Section>
            <Section title="Drawdown">
              <div style={{ width: '100%', height: 260 }}>
                <ResponsiveContainer>
                  <AreaChart data={data.drawdown} margin={{ top: 5, right: 10, left: 0, bottom: 0 }}>
                    <CartesianGrid stroke="#232f43" strokeDasharray="3 3" />
                    <XAxis dataKey="i" tick={{ fontSize: 10, fill: '#6b7280' }} />
                    <YAxis tick={{ fontSize: 10, fill: '#6b7280' }} />
                    <Tooltip contentStyle={{ background: '#0b1220', border: '1px solid #232f43', fontSize: 12 }}
                      formatter={(v) => fmtNum(v, 2)} />
                    <Area type="monotone" dataKey="dd" stroke="#d95926" fill="#d95926" fillOpacity={0.25} />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </Section>
            <Section title="Daily P&L (net points)">
              <div style={{ width: '100%', height: 240 }}>
                <ResponsiveContainer>
                  <BarChart data={data.daily} margin={{ top: 5, right: 10, left: 0, bottom: 0 }}>
                    <CartesianGrid stroke="#232f43" strokeDasharray="3 3" />
                    <XAxis dataKey="date" tick={{ fontSize: 9, fill: '#6b7280' }} />
                    <YAxis tick={{ fontSize: 10, fill: '#6b7280' }} />
                    <Tooltip contentStyle={{ background: '#0b1220', border: '1px solid #232f43', fontSize: 12 }}
                      formatter={(v) => fmtNum(v, 2)} />
                    <ReferenceLine y={0} stroke="#6b7280" />
                    <Bar dataKey="net">
                      {data.daily.map((e, i) => <Cell key={i} fill={e.net >= 0 ? '#199e70' : '#d95926'} />)}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </Section>
            <Section title="Win / Loss / Breakeven">
              <div style={{ width: '100%', height: 240 }}>
                <ResponsiveContainer>
                  <PieChart>
                    <Pie data={Object.entries(data.mix || {}).map(([name, value]) => ({ name, value }))}
                      dataKey="value" nameKey="name" outerRadius={80} label>
                      {['#199e70', '#d95926', '#6b7280'].map((c, i) => <Cell key={i} fill={c} />)}
                    </Pie>
                    <Tooltip contentStyle={{ background: '#0b1220', border: '1px solid #232f43', fontSize: 12 }} />
                    <Legend />
                  </PieChart>
                </ResponsiveContainer>
              </div>
            </Section>
          </div>
          <Section title="By index / by direction">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <BreakdownTable title="By index" data={data.by_index} />
              <BreakdownTable title="By direction" data={data.by_dir} />
            </div>
          </Section>
        </>
      )}
    </div>
  );
}

function BreakdownTable({ title, data }) {
  const rows = Object.entries(data || {});
  if (!rows.length) return null;
  return (
    <div className="border border-surface-3 rounded-lg">
      <div className="text-[11px] uppercase tracking-wider text-gray-500 px-3 py-2 border-b border-surface-3">{title}</div>
      <table className="w-full text-[12px]">
        <thead className="text-[10px] uppercase tracking-wider text-gray-500">
          <tr><th className="px-2 py-1.5 text-left">Group</th><th className="px-2 py-1.5 text-right">Trades</th>
            <th className="px-2 py-1.5 text-right">Win rate</th><th className="px-2 py-1.5 text-right">Net</th><th className="px-2 py-1.5 text-right">Avg</th></tr>
        </thead>
        <tbody>
          {rows.map(([k, v]) => (
            <tr key={k} className="border-t border-surface-3/50">
              <td className="px-2 py-1">{k}</td>
              <td className="px-2 py-1 text-right mono">{v.trades}</td>
              <td className="px-2 py-1 text-right mono">{fmtNum(v.win_rate, 1)}%</td>
              <td className={`px-2 py-1 text-right mono ${tone(v.net)}`}>{fmtNum(v.net, 2)}</td>
              <td className={`px-2 py-1 text-right mono ${tone(v.avg)}`}>{fmtNum(v.avg, 2)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ── BACKTEST ───────────────────────────────────────────────────────── */

function BacktestView() {
  const [start, setStart] = useState(daysAgo(30));
  const [end, setEnd] = useState(today());
  const [indices, setIndices] = useState(['NIFTY']);
  const [job, setJob] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const timer = useRef(null);

  const toggle = (i) => setIndices((cur) => cur.includes(i) ? cur.filter((x) => x !== i) : [...cur, i]);

  const run = async () => {
    setErr(''); setJob(null); setBusy(true);
    try {
      const r = await api.scalperBacktest({ start, end, indices });
      if (r?.status === 'error') { setErr(r.message); return; }
      pollJob(r.job_id);
    } catch (e) { setErr(String(e.message || e)); } finally { setBusy(false); }
  };

  const pollJob = (id) => {
    const poll = async () => {
      try {
        const r = await api.scalperBacktestJob(id);
        if (r?.job) {
          setJob(r.job);
          if (r.job.status !== 'running') { if (timer.current) clearInterval(timer.current); timer.current = null; }
        }
      } catch (_) { /* keep polling */ }
    };
    poll();
    timer.current = setInterval(poll, 1500);
  };
  useEffect(() => () => { if (timer.current) clearInterval(timer.current); }, []);

  return (
    <div className="space-y-3">
      <Section title="Run a chronological backtest"
        tip="Uses the SAME rules as the live paper engine. No look-ahead: the entry fills on the open of the minute AFTER the confirmation closes.">
        <div className="flex flex-wrap items-end gap-3">
          <label className="block"><div className="text-[10px] uppercase tracking-wider text-gray-500 mb-0.5">From</div>
            <input type="date" className={SEL} value={start} onChange={(e) => setStart(e.target.value)} />
          </label>
          <label className="block"><div className="text-[10px] uppercase tracking-wider text-gray-500 mb-0.5">To</div>
            <input type="date" className={SEL} value={end} onChange={(e) => setEnd(e.target.value)} />
          </label>
          <div className="flex items-center gap-1.5">
            {IDX.map((i) => (
              <button key={i} type="button" onClick={() => toggle(i)}
                className={`px-2.5 py-1 rounded border text-[11.5px] font-semibold ${indices.includes(i)
                  ? 'border-brand-500/60 bg-brand-500/15 text-brand-300'
                  : 'border-surface-3 text-gray-400'}`}>{i}</button>
            ))}
          </div>
          <button onClick={run} disabled={busy || !indices.length} className="btn-primary !py-1.5 !px-3 text-[12.5px] flex items-center gap-1.5">
            <FlaskConical className="w-3.5 h-3.5" />Run backtest
          </button>
        </div>
        <div className="text-[11.5px] text-gray-500 mt-2">
          Uses settings currently saved per index. Change them in the <b>Settings</b> tab, then rerun.
          The engine reads the recorded OI Lab bias tape — days with no tape are skipped (not simulated).
        </div>
      </Section>
      {err && <div className="text-[12px] text-red-400">{err}</div>}
      {job && (
        <Section title={`Backtest job ${job.id}`}
          right={<span className="text-[11px] text-gray-500 mono">{job.status} · {job.elapsed_s || 0}s</span>}>
          <div className="text-[12px] text-gray-400 mb-2">{job.progress || ''}{job.message && <span className="text-red-400"> · {job.message}</span>}</div>
          {job.result && <BacktestResult res={job.result} />}
        </Section>
      )}
    </div>
  );
}

function BacktestResult({ res }) {
  const s = res.analytics?.summary || {};
  const equity = res.analytics?.equity || [];
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2">
        <Stat label="Trades" value={fmtInt(s.trades)} />
        <Stat label="Win rate" value={`${fmtNum(s.win_rate, 1)}%`} />
        <Stat label="Net (pts)" value={fmtNum(s.net_points, 2)} valueClass={tone(s.net_points)} />
        <Stat label="Profit factor" value={isNum(s.profit_factor) ? fmtNum(s.profit_factor, 2) : '—'} />
        <Stat label="Max drawdown" value={fmtNum(s.max_drawdown, 2)} valueClass="text-red-300" />
        <Stat label="Avg hold (min)" value={fmtNum(s.avg_holding_min, 1)} />
      </div>
      {equity.length > 0 && (
        <div style={{ width: '100%', height: 220 }}>
          <ResponsiveContainer>
            <AreaChart data={equity}>
              <CartesianGrid stroke="#232f43" strokeDasharray="3 3" />
              <XAxis dataKey="i" tick={{ fontSize: 10, fill: '#6b7280' }} />
              <YAxis tick={{ fontSize: 10, fill: '#6b7280' }} />
              <Tooltip contentStyle={{ background: '#0b1220', border: '1px solid #232f43', fontSize: 12 }} />
              <ReferenceLine y={0} stroke="#6b7280" />
              <Area type="monotone" dataKey="cum" stroke="#3987e5" fill="#3987e5" fillOpacity={0.2} />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}
      <LedgerTable data={res.ledger} />
      {res.rejected?.length > 0 && (
        <Section title={`Rejected signals during this run (${res.rejected.length})`}>
          <RejectedTable rows={res.rejected} />
        </Section>
      )}
    </div>
  );
}

/* ── REJECTED SIGNALS ──────────────────────────────────────────────── */

function RejectedView() {
  const [source, setSource] = useState('paper');
  const [rows, setRows] = useState([]);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    try {
      const r = await api.scalperRejected({ source });
      if (r?.status === 'ok') setRows(r.rows || []);
    } finally { setBusy(false); }
  }, [source]);

  useEffect(() => { load(); }, [load]);

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <select className={SEL} value={source} onChange={(e) => setSource(e.target.value)}>
          <option value="paper">Paper</option>
          <option value="backtest">Backtest</option>
        </select>
        <button onClick={load} className="btn-secondary !py-1.5 !px-3 text-[12px]"><RefreshCw className={`w-3.5 h-3.5 inline mr-1 ${busy ? 'animate-spin' : ''}`} />Reload</button>
      </div>
      {rows.length ? <RejectedTable rows={rows} /> : <Empty>No rejected signals yet.</Empty>}
    </div>
  );
}

function RejectedTable({ rows }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[12px]">
        <thead className="text-[10px] uppercase tracking-wider text-gray-500">
          <tr className="border-b border-surface-3">
            <th className="px-2 py-1.5 text-left">Date</th><th className="px-2 py-1.5 text-left">Time</th>
            <th className="px-2 py-1.5 text-left">Index</th><th className="px-2 py-1.5 text-left">Dir</th>
            <th className="px-2 py-1.5 text-right">Score</th><th className="px-2 py-1.5 text-left">Reason</th>
            <th className="px-2 py-1.5 text-left">Detail</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="border-b border-surface-3/50">
              <td className="px-2 py-1 mono">{r.date}</td>
              <td className="px-2 py-1 mono">{r.time}</td>
              <td className="px-2 py-1"><Badge>{r.index}</Badge></td>
              <td className="px-2 py-1"><Badge>{r.direction || '—'}</Badge></td>
              <td className="px-2 py-1 text-right mono">{fmtNum(r.score, 1)}</td>
              <td className="px-2 py-1 text-amber-300">{r.reason}</td>
              <td className="px-2 py-1 text-gray-400 text-[11px]">{r.detail}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ── SETTINGS ───────────────────────────────────────────────────────── */

function SettingsView({ onSaved, switchMode, modes = {} }) {
  const [cfg, setCfg] = useState(null);
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [note, setNote] = useState('');

  const load = useCallback(async () => {
    try {
      const r = await api.scalperConfig();
      if (r?.status === 'ok') { setCfg(r.config); setForm(formOf(r.config)); setErr(''); }
      else if (r?.status === 'error') setErr(r.message);
    } catch (e) { setErr(String(e.message || e)); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const save = async () => {
    setBusy(true); setErr(''); setNote('');
    try {
      const payload = { indices: {} };
      IDX.forEach((idx) => { payload.indices[idx] = payloadOf(form.indices[idx]); });
      payload.score_max_age_min = Number(form.score_max_age_min);
      const r = await api.scalperSaveConfig(payload);
      if (r?.status === 'error') { setErr(r.message); }
      else { setCfg(r.config); setForm(formOf(r.config)); setNote('Saved.'); onSaved?.(); }
    } catch (e) { setErr(String(e.message || e)); } finally { setBusy(false); }
  };

  const reset = async () => {
    if (!window.confirm('Reset every Scalper setting to defaults?')) return;
    setBusy(true); setErr(''); setNote('');
    try {
      const r = await api.scalperResetConfig();
      if (r?.status === 'ok') { setCfg(r.config); setForm(formOf(r.config)); setNote('Reset.'); onSaved?.(); }
      else setErr(r.message || 'reset failed');
    } catch (e) { setErr(String(e.message || e)); } finally { setBusy(false); }
  };

  const clearPaper = async () => {
    if (!window.confirm('Delete ALL paper trades and rejected-signal audit for this user? This cannot be undone.')) return;
    const r = await api.scalperClear({ confirm: true, source: 'paper' });
    if (r?.status === 'ok') { setNote(`Deleted ${r.deleted} paper trades.`); onSaved?.(); }
    else setErr(r?.message || 'clear failed');
  };

  if (!form) return <Empty>Loading settings…</Empty>;

  const setIdx = (k, patch) => setForm((cur) => ({ ...cur, indices: { ...cur.indices, [k]: { ...cur.indices[k], ...patch } } }));
  const setIdxNested = (k, field, patch) => setForm((cur) => ({ ...cur, indices: { ...cur.indices, [k]: { ...cur.indices[k], [field]: { ...(cur.indices[k][field] || {}), ...patch } } } }));

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="text-[11.5px] text-gray-500">
          Each index is independent — change NIFTY without touching BANKNIFTY or SENSEX. All three fit on one screen so nothing is scrolled past.
        </div>
        <div className="flex items-center gap-2">
          <button onClick={save} disabled={busy} className="btn-primary !py-1.5 !px-3 text-[12.5px]">Save</button>
          <button onClick={reset} disabled={busy} className="btn-secondary !py-1.5 !px-3 text-[12.5px]">Reset</button>
          <button onClick={clearPaper} disabled={busy} className="btn-secondary !py-1.5 !px-3 text-[12.5px] flex items-center gap-1.5">
            <Trash2 className="w-3.5 h-3.5" />Clear
          </button>
          {note && <span className="text-[12px] text-emerald-300">{note}</span>}
          {err && <span className="text-[12px] text-red-400">{err}</span>}
        </div>
      </div>

      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {IDX.map((k) => (
          <IndexSettingsCard key={k} idx={k} v={form.indices[k]}
            mode={modes[k] || form.indices[k].mode || 'paper'}
            onMode={(m) => switchMode?.(k, m)}
            setIdx={(patch) => setIdx(k, patch)}
            setIdxNested={(field, patch) => setIdxNested(k, field, patch)} />
        ))}
      </div>

      <Section title="Shared">
        <div className="flex flex-wrap items-end gap-3">
          <label className="block"><div className="text-[10px] uppercase tracking-wider text-gray-500 mb-0.5">Score max age (min)</div>
            <NumField value={form.score_max_age_min} min={1} max={30} step={1} width="w-14"
              onChange={(x) => setForm({ ...form, score_max_age_min: x })} />
          </label>
          <div className="text-[11px] text-gray-500 flex-1 min-w-[200px]">
            The tape writes once per minute; this is the staleness tolerance. Older than this and the Scalper holds off new entries on that index.
          </div>
        </div>
      </Section>
    </div>
  );
}

/** Compact per-index settings card — fits one of three side-by-side on xl screens,
 * two on md, one stacked on narrow screens. Groups settings so nothing is scrolled past.
 *
 * ``mode`` is NOT part of the form state here — it is read from the saved config
 * (``mode`` prop) and changed by immediate save through ``onMode(newMode)``, so the
 * Settings "Save" button never carries mode and a stale form cannot silently flip an
 * index back to paper. Default is paper for a new user; once Live is picked it is
 * persisted until the user clicks Switch to paper. Same stickiness as Auto Trade. */
function IndexSettingsCard({ idx, v, mode = 'paper', onMode, setIdx, setIdxNested }) {
  const live = mode === 'live';
  const Row = ({ label, children, hint }) => (
    <div className="flex items-center justify-between gap-2 py-1.5 border-t border-surface-3/50">
      <div className="text-[11px] text-gray-400 flex-1 min-w-0">
        <div className="truncate">{label}</div>
        {hint && <div className="text-[10px] text-gray-600">{hint}</div>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
  const Group = ({ title, children }) => (
    <div className="pt-2">
      <div className="text-[10px] uppercase tracking-wider text-brand-300/80 font-semibold">{title}</div>
      {children}
    </div>
  );
  return (
    <div className="card !p-3 border-l-4" style={{ borderLeftColor: IDX_COLORS[idx] }}>
      <div className="flex items-center justify-between mb-1.5">
        <div className="flex items-center gap-2">
          <div className="text-[13px] font-semibold text-gray-100">{idx}</div>
          <Badge cls={live ? 'bg-red-500/20 text-red-300' : 'bg-surface-3 text-gray-200'}>
            {live ? '● LIVE' : 'PAPER'}
          </Badge>
        </div>
        <Toggle on={v.enabled} onChange={(x) => setIdx({ enabled: x })} labels={['Trading', 'Off']} />
      </div>

      <Group title="Mode">
        <Row label="Execution" hint="Defaults to PAPER. Switching to Live saves immediately and stays until you change it back — the Settings Save button never touches mode.">
          <div className="flex items-center gap-1">
            <button type="button" onClick={() => !live ? null : onMode?.('paper')}
              className={`px-2.5 py-1 rounded-md text-[11.5px] font-semibold border transition ${!live
                ? 'border-brand-500/60 bg-brand-500/15 text-brand-300 cursor-default'
                : 'border-surface-3 bg-surface-2 text-gray-400 hover:text-white'}`}>Paper</button>
            <button type="button" onClick={() => live ? null : onMode?.('live')}
              className={`px-2.5 py-1 rounded-md text-[11.5px] font-semibold border transition ${live
                ? 'border-red-500/60 bg-red-500/15 text-red-300 cursor-default'
                : 'border-surface-3 bg-surface-2 text-gray-400 hover:text-white'}`}>Live</button>
          </div>
        </Row>
      </Group>

      <Group title="Direction">
        <Row label="Long">
          <Toggle on={v.allow_long} onChange={(x) => setIdx({ allow_long: x })} labels={['On', 'Off']} />
        </Row>
        <Row label="Short">
          <Toggle on={v.allow_short} onChange={(x) => setIdx({ allow_short: x })} labels={['On', 'Off']} />
        </Row>
      </Group>

      <Group title="Entry">
        <Row label="Strike" hint="0 = ATM · deeper ITM → delta closer to 1 (index points track the premium one-for-one)">
          <select className={`${SEL} !px-1 w-20`} value={v.itm_points ?? 0}
            onChange={(e) => setIdx({ itm_points: Number(e.target.value) })}>
            {(ITM_POINTS[idx] || [0]).map((p) => (
              <option key={p} value={p}>{strikeLabel(p)}</option>
            ))}
          </select>
        </Row>
        <Row label="LONG at score ≥">
          <NumField value={v.entry_score_long} min={1} max={100} step={1} width="w-12"
            onChange={(x) => setIdx({ entry_score_long: x })} />
        </Row>
        <Row label="SHORT at score ≤">
          <NumField value={v.entry_score_short} min={-100} max={-1} step={1} width="w-12"
            onChange={(x) => setIdx({ entry_score_short: x })} />
        </Row>
        <Row label="Confirmation candles" hint="closed one-minute candles">
          <NumField value={v.confirm_candles} min={1} max={5} step={1} width="w-10"
            onChange={(x) => setIdx({ confirm_candles: x })} />
        </Row>
      </Group>

      <Group title="Exit">
        <Row label="Exit LONG when score ≤">
          <NumField value={v.exit_score_long} min={-100} max={100} step={1} width="w-12"
            onChange={(x) => setIdx({ exit_score_long: x })} />
        </Row>
        <Row label="Exit SHORT when score ≥">
          <NumField value={v.exit_score_short} min={-100} max={100} step={1} width="w-12"
            onChange={(x) => setIdx({ exit_score_short: x })} />
        </Row>
        <Row label="Stop loss"
             hint="Default unit is PREMIUM % (of entry premium). Switch to premium pts (₹/unit) for a fixed rupee stop, or to index pts for the legacy index-spot behaviour.">
          <RiskField v={v.stop_loss} setter={(patch) => setIdxNested('stop_loss', patch)} />
        </Row>
        <Row label="Target"
             hint="Default unit is PREMIUM % (of entry premium). Same options as the stop loss.">
          <RiskField v={v.target} setter={(patch) => setIdxNested('target', patch)} />
        </Row>
        <Row label="Max hold">
          <div className="flex items-center gap-1">
            <select className={`${SEL} !px-1 w-[82px]`} value={v.max_hold?.unit || 'minutes'}
              onChange={(e) => setIdxNested('max_hold', { unit: e.target.value, value: e.target.value === 'expiry' ? 0 : (v.max_hold?.value || 20) })}>
              {HOLD_UNITS.map(([u, l]) => <option key={u} value={u}>{l}</option>)}
            </select>
            {v.max_hold?.unit !== 'expiry' && (
              <NumField value={v.max_hold?.value} min={1} max={375} step={1} width="w-12"
                onChange={(x) => setIdxNested('max_hold', { value: x })} />
            )}
          </div>
        </Row>
      </Group>

      <Group title="Limits & costs">
        <Row label="Max trades / day">
          <NumField value={v.max_trades_per_day} min={1} max={20} step={1} width="w-10"
            onChange={(x) => setIdx({ max_trades_per_day: x })} />
        </Row>
        <Row label="Max open positions">
          <NumField value={v.max_open_positions} min={1} max={5} step={1} width="w-10"
            onChange={(x) => setIdx({ max_open_positions: x })} />
        </Row>
        <Row label="Brokerage / costs (pts)">
          <NumField value={v.cost_points} min={0} max={1000} step={0.25} width="w-14"
            onChange={(x) => setIdx({ cost_points: x })} />
        </Row>
        <Row label="Slippage (pts)">
          <NumField value={v.slippage_points} min={0} max={1000} step={0.25} width="w-14"
            onChange={(x) => setIdx({ slippage_points: x })} />
        </Row>
      </Group>

      <Group title="Timing">
        <Row label="Entry starts">
          <input type="time" className={`${SEL} w-24`} value={toHHMM(v.entry_from)}
            onChange={(e) => setIdx({ entry_from: fromHHMM(e.target.value) })} />
        </Row>
        <Row label="No new entries after">
          <input type="time" className={`${SEL} w-24`} value={toHHMM(v.entry_cutoff)}
            onChange={(e) => setIdx({ entry_cutoff: fromHHMM(e.target.value) })} />
        </Row>
        <Row label="Mandatory square-off">
          <input type="time" className={`${SEL} w-24`} value={toHHMM(v.squareoff)}
            onChange={(e) => setIdx({ squareoff: fromHHMM(e.target.value) })} />
        </Row>
      </Group>

      <Group title="Reversal">
        <Row label="On score-exit">
          <select className={`${SEL} !px-1 w-[112px]`} value={v.reversal_mode}
            onChange={(e) => setIdx({ reversal_mode: e.target.value })}>
            <option value="exit_only">Exit only</option>
            <option value="exit_and_reverse">Exit &amp; reverse</option>
          </select>
        </Row>
      </Group>
    </div>
  );
}

function formOf(cfg) {
  const out = { indices: {}, score_max_age_min: cfg.score_max_age_min ?? 3 };
  IDX.forEach((k) => {
    const i = (cfg.indices || {})[k] || {};
    out.indices[k] = { ...i };
  });
  return out;
}

// Send the risk block with its CURRENT unit. Dropping ``unit`` here would make
// the backend's legacy-migration branch kick in and silently rewrite the saved
// unit back to ``index_pts``. ``points`` is kept mirrored for older readers.
function _riskPayload(r) {
  const o = r || {};
  const unit = o.unit || (o.points != null && o.value == null ? 'index_pts' : 'premium_pct');
  const val = Number(o.value != null ? o.value : (o.points || 0));
  return { enabled: !!o.enabled, unit, value: val, points: val };
}

function payloadOf(i) {
  // ``mode`` is deliberately omitted here — it is changed only through each index's
  // Paper/Live button (immediate save), matching the AutoTrade pattern so that saving
  // the Settings form can NEVER flip an index between paper and live by accident.
  return {
    enabled: !!i.enabled,
    itm_points: Number(i.itm_points ?? 0),
    allow_long: !!i.allow_long,
    allow_short: !!i.allow_short,
    entry_score_long: Number(i.entry_score_long),
    entry_score_short: Number(i.entry_score_short),
    exit_score_long: Number(i.exit_score_long),
    exit_score_short: Number(i.exit_score_short),
    confirm_candles: Number(i.confirm_candles),
    stop_loss: _riskPayload(i.stop_loss),
    target: _riskPayload(i.target),
    max_hold: { unit: i.max_hold?.unit || 'minutes', value: Number(i.max_hold?.value || 0) },
    max_trades_per_day: Number(i.max_trades_per_day),
    max_open_positions: Number(i.max_open_positions),
    cost_points: Number(i.cost_points),
    slippage_points: Number(i.slippage_points),
    entry_from: Number(i.entry_from),
    entry_cutoff: Number(i.entry_cutoff),
    squareoff: Number(i.squareoff),
    reversal_mode: i.reversal_mode,
  };
}
