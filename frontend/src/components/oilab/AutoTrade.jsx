import React, { useCallback, useEffect, useState } from 'react';
import {
  ResponsiveContainer, LineChart, Line, XAxis, YAxis, Tooltip, CartesianGrid, ReferenceLine,
} from 'recharts';
import {
  Loader2, RefreshCw, AlertTriangle, ShieldCheck, ShieldAlert, Play, Pause, Radio,
  History as HistoryIcon, FlaskConical, ChevronDown, ChevronRight, XCircle,
} from 'lucide-react';
import { api } from '../../api';
import { usePalette, fmtNum, fmtInt, fmtRupee, isNum, tone, Section, Stat, Empty } from './ui';

/**
 * Auto Trade — buys the ATM option when the bias tape's score is decisive.
 *
 * Score >= +40 buys the ATM call, <= -40 the ATM put, from 10:00, one of each per index per
 * day. A GTT sells at a multiple of the fill; anything not filled by expiry is squared off at
 * 15:15 on expiry day. Positions are held across days, so everything shown here is read back
 * from the database, never from memory.
 *
 * Paper by default, and set PER INDEX: NIFTY can be live while SENSEX is paper, or the reverse.
 * Each index trades only on its own score. Live only when switched on here, and it stays live
 * until switched back.
 */

const IDX = ['NIFTY', 'SENSEX'];
// How far in the money each index may be bought. 0 is ATM. Mirrors config.ITM_POINTS.
const ITM_POINTS = { NIFTY: [0, 50, 100, 150, 200], SENSEX: [0, 100, 200, 300] };
const strikeLabel = (p) => (Number(p) ? `ITM ${p}` : 'ATM');
const modeOf = (cfg, idx) => cfg?.indices?.[idx]?.mode || 'paper';
const HHMM = (m) => (isNum(m) ? `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}` : '—');
const toMin = (s) => { const [h, m] = String(s || '').split(':').map(Number); return h * 60 + (m || 0); };
const today = () => new Date().toISOString().slice(0, 10);
const daysAgo = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);

const STATE_CLS = {
  OPEN: 'bg-sky-500/15 text-sky-300', PENDING_ENTRY: 'bg-amber-500/15 text-amber-300',
  EXIT_PENDING: 'bg-amber-500/15 text-amber-300', CLOSED: 'bg-surface-3 text-gray-300',
  FAILED: 'bg-red-500/15 text-red-300',
};
const REASON_CLS = {
  TARGET: 'text-emerald-400', EXPIRY: 'text-amber-400', MANUAL: 'text-sky-300',
  EXTERNAL: 'text-red-300', EXPIRED: 'text-red-400', STILL_OPEN: 'text-gray-400',
};

function Badge({ children, cls }) {
  return <span className={`px-1.5 py-px rounded text-[10.5px] font-semibold whitespace-nowrap ${cls}`}>{children}</span>;
}

function SideBadge({ side }) {
  return <Badge cls={side === 'CE' ? 'bg-emerald-500/15 text-emerald-400' : 'bg-red-500/15 text-red-400'}>{side}</Badge>;
}

export default function AutoTrade({ active = false }) {
  const [view, setView] = useState('desk');
  const [d, setD] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await api.oiAutoDesk();
      if (r?.status === 'error') setErr(r.message); else { setErr(''); setD(r); }
    } catch (e) { setErr(String(e.message || e)); }
  }, []);

  useEffect(() => { if (active) load(); }, [active, load]);
  useEffect(() => {
    if (!active || view !== 'desk') return undefined;
    const t = setInterval(load, 10000);
    return () => clearInterval(t);
  }, [active, view, load]);

  const save = async (updates) => {
    setBusy(true);
    try {
      const r = await api.oiAutoConfig(updates);
      if (r?.status === 'error') setErr(r.message); else await load();
    } catch (e) { setErr(String(e.message || e)); } finally { setBusy(false); }
  };

  // Mode is per index. Going live asks first and names the index, so the other one is never
  // switched by accident.
  const switchMode = async (idx, mode) => {
    if (mode === 'live') {
      const pts = d?.config?.indices?.[idx]?.itm_points || 0;
      const ok = window.confirm(
        `Switch ${idx} to LIVE?\n\n`
        + `From the next ${idx} signal it will place REAL orders on Zerodha: buy the `
        + `${strikeLabel(pts)} option, place a GTT at the target, hold overnight, and square off `
        + 'on expiry day.\n\n'
        + `Only ${idx} changes - the other index keeps its own mode. ${idx} stays live until you `
        + 'switch it back. Its positions already open in paper stay paper.',
      );
      if (!ok) return;
    }
    await save({ indices: { [idx]: { mode } } });
  };

  const cfg = d?.config;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex gap-1 rounded-lg border border-surface-3 p-0.5">
          {[['desk', 'Desk', Radio], ['history', 'History', HistoryIcon], ['backtest', 'Backtest', FlaskConical]].map(([id, lbl, Icon]) => (
            <button key={id} onClick={() => setView(id)}
              className={`px-3 py-1.5 rounded-md text-[12.5px] flex items-center gap-1.5 ${view === id
                ? 'bg-brand-500/20 text-brand-300' : 'text-gray-400 hover:text-white'}`}>
              <Icon className="w-3.5 h-3.5" />{lbl}
            </button>
          ))}
        </div>
        {cfg && (
          <div className="flex items-center gap-2">
            {IDX.map((idx) => {
              const lv = modeOf(cfg, idx) === 'live';
              return (
                <Badge key={idx} cls={`!text-[11.5px] !px-2 !py-1 ${lv ? 'bg-red-500/20 text-red-300' : 'bg-surface-3 text-gray-200'}`}>
                  {idx} {lv ? '● LIVE' : 'PAPER'}
                </Badge>
              );
            })}
            <button disabled={busy} onClick={() => save({ running: !cfg.running })}
              className="btn-secondary !py-1.5 !px-3 text-[12px] flex items-center gap-1.5">
              {cfg.running ? <><Pause className="w-3.5 h-3.5" />Pause entries</> : <><Play className="w-3.5 h-3.5" />Resume entries</>}
            </button>
            <button onClick={load} className="btn-secondary !py-1.5 !px-2"><RefreshCw className="w-3.5 h-3.5" /></button>
          </div>
        )}
      </div>

      {err && <div className="text-[12px] text-red-400 flex items-start gap-1.5"><AlertTriangle className="w-3.5 h-3.5 mt-0.5" />{err}</div>}

      {view === 'desk' && (!d ? <Empty>Loading the desk…</Empty>
        : <Desk d={d} save={save} busy={busy} reload={load} switchMode={switchMode} />)}
      {view === 'history' && <HistoryView active={active} />}
      {view === 'backtest' && <BacktestView cfg={cfg} />}
    </div>
  );
}

/* ── desk ─────────────────────────────────────────────────────────────────── */
function Desk({ d, save, busy, reload, switchMode }) {
  const cfg = d.config;
  const g = d.gates || {};
  const liveIdx = IDX.filter((i) => modeOf(cfg, i) === 'live');
  return (
    <div className="space-y-4">
      {liveIdx.length > 0 && !g.live_possible && (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-[12.5px] text-red-300 flex items-start gap-2">
          <ShieldAlert className="w-4 h-4 mt-0.5 shrink-0" />
          <div><b>{liveIdx.join(' and ')} {liveIdx.length > 1 ? 'are' : 'is'} set to live, but no real order can be placed:</b>{' '}
            {g.live_blocked_by}. New {liveIdx.join('/')} signals are refused, not downgraded to paper.
            {liveIdx.length < IDX.length && ' The paper index keeps trading.'}</div>
        </div>
      )}
      {(d.attention || []).length > 0 && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[12.5px] text-amber-200 space-y-1">
          <div className="font-semibold flex items-center gap-1.5"><AlertTriangle className="w-4 h-4" />Needs attention</div>
          {d.attention.map((p) => (
            <div key={p.id}>#{p.id} {p.index} {p.side} {p.symbol}: {p.attention}</div>
          ))}
        </div>
      )}

      <div className="grid gap-4 xl:grid-cols-2">
        {IDX.map((idx) => <Signals key={idx} idx={idx} d={d} busy={busy} switchMode={switchMode} />)}
      </div>

      <OpenPositions rows={d.open || []} reload={reload} />

      <Section title="Today" right={<span className="text-[11px] text-gray-500 mono">{d.now}</span>}>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <Stat label="Entries today" value={fmtInt(d.today?.entries)} />
          <Stat label="Realised today" value={fmtRupee(d.today?.realised)} valueClass={tone(d.today?.realised)} />
          <Stat label="Open P&L" value={fmtRupee(d.today?.unrealised)} valueClass={tone(d.today?.unrealised)} />
          <Stat label="Last check" value={d.last_tick?.at || '—'}
            sub={d.last_tick?.error ? `error: ${d.last_tick.error}` : (cfg.running ? 'entries on' : 'entries paused')} />
        </div>
      </Section>

      <Gates g={g} cfg={cfg} />
      <Settings cfg={cfg} save={save} busy={busy} />
    </div>
  );
}

function Signals({ idx, d, busy, switchMode }) {
  const cfg = d.config;
  const sc = d.scores?.[idx] || {};
  const sides = d.sides?.[idx] || {};
  const icfg = cfg.indices?.[idx] || {};
  const live = icfg.mode === 'live';
  const v = sc.score;
  const scoreCls = !isNum(v) ? 'text-gray-400' : v >= cfg.call_threshold ? 'text-emerald-400'
    : v <= cfg.put_threshold ? 'text-red-400' : 'text-gray-100';
  return (
    <Section title={`${idx} — signal`}
      tip={`${idx} trades only on the ${idx} score — the other index's score never opens a ${idx} position.`}
      right={(
        <div className="flex items-center gap-1.5">
          {!icfg.enabled && <Badge cls="bg-surface-3 text-gray-400">switched off</Badge>}
          <Badge cls="bg-surface-3 text-gray-300">{strikeLabel(icfg.itm_points)} · {icfg.lots || 1} lot</Badge>
          <Badge cls={live ? 'bg-red-500/20 text-red-300' : 'bg-surface-3 text-gray-200'}>{live ? '● LIVE' : 'PAPER'}</Badge>
          <button disabled={busy} onClick={() => switchMode(idx, live ? 'paper' : 'live')}
            className={`!py-1 !px-2.5 text-[11.5px] ${live ? 'btn-secondary' : 'btn-primary'}`}>
            {live ? 'Switch to paper' : 'Go live'}
          </button>
        </div>
      )}>
      <div className="grid grid-cols-3 gap-2">
        <Stat label="Score" value={isNum(v) ? fmtNum(v, 1) : '—'} valueClass={scoreCls}
          sub={sc.ok ? `${sc.time} · ${sc.age_min}m ago` : (sc.why || 'no reading')} />
        {['CE', 'PE'].map((side) => {
          const s = sides[side] || {};
          const st = s.state === 'done' ? 'text-gray-300' : s.state === 'failed' ? 'text-red-300' : 'text-gray-500';
          return (
            <Stat key={side}
              label={side === 'CE' ? `Call · at ≥ ${fmtNum(cfg.call_threshold, 0)}` : `Put · at ≤ ${fmtNum(cfg.put_threshold, 0)}`}
              value={s.state === 'done' ? 'Taken' : s.state === 'failed' ? 'Failed' : 'Waiting'}
              valueClass={st} sub={s.detail} />
          );
        })}
      </div>
    </Section>
  );
}

function OpenPositions({ rows, reload }) {
  const [open, setOpen] = useState({});
  const [busyId, setBusyId] = useState(null);
  const [msg, setMsg] = useState('');

  const squareOff = async (p) => {
    const ok = window.confirm(
      `Square off ${p.symbol} (${p.mode.toUpperCase()})?\n\n`
      + `This cancels its target GTT and sells ${p.qty} at market. Only this position is touched.`,
    );
    if (!ok) return;
    setBusyId(p.id); setMsg('');
    try {
      const r = await api.oiAutoSquareoff(p.id);
      setMsg(r?.status === 'error' ? r.message : r.message);
      await reload();
    } catch (e) { setMsg(String(e.message || e)); } finally { setBusyId(null); }
  };

  return (
    <Section title={`Open positions (${rows.length})`}
      tip="Held across days until the GTT target fills or the contract expires. Read from the database, so a restart never loses one.">
      {msg && <div className="text-[12px] text-sky-300 mb-2">{msg}</div>}
      {rows.length === 0 ? <Empty>Nothing open.</Empty> : (
        <div className="overflow-x-auto">
          <table className="w-full text-[12px]">
            <thead className="text-[10px] uppercase tracking-wider text-gray-500">
              <tr className="border-b border-surface-3">
                {['', 'Position', 'Contract', 'Qty', 'Bought', 'Holding since', 'LTP', 'P&L', 'Target', 'GTT', 'Order', ''].map((h, i) => (
                  <th key={i} className={`px-2 py-1.5 ${i >= 3 && i <= 8 ? 'text-right' : 'text-left'}`}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => (
                <React.Fragment key={p.id}>
                  <tr className={`border-b border-surface-3/50 ${p.needs_attention ? 'bg-amber-500/5' : ''}`}>
                    <td className="px-1">
                      <button onClick={() => setOpen({ ...open, [p.id]: !open[p.id] })} className="text-gray-500 hover:text-white">
                        {open[p.id] ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                      </button>
                    </td>
                    <td className="px-2 py-1.5 whitespace-nowrap space-x-1">
                      <SideBadge side={p.side} />
                      <span className="text-gray-300">{p.index}</span>
                      <Badge cls={p.mode === 'live' ? 'bg-red-500/15 text-red-300' : 'bg-surface-3 text-gray-400'}>{p.mode}</Badge>
                      <Badge cls={STATE_CLS[p.state] || ''}>{p.state.replace('_', ' ').toLowerCase()}</Badge>
                    </td>
                    <td className="px-2 py-1.5 mono text-[11px] text-gray-300 whitespace-nowrap">
                      {p.symbol}<div className="text-gray-500">exp {p.expiry} · {p.dte}d</div>
                    </td>
                    <td className="px-2 py-1.5 text-right mono">{fmtInt(p.qty)}</td>
                    <td className="px-2 py-1.5 text-right mono">{fmtNum(p.entry_price)}</td>
                    <td className="px-2 py-1.5 text-right mono text-gray-400 whitespace-nowrap">
                      {p.entry_time || '—'}<div className="text-gray-500">{isNum(p.held_days) ? `${p.held_days}d held` : ''}</div>
                    </td>
                    <td className="px-2 py-1.5 text-right mono">{fmtNum(p.ltp)}</td>
                    <td className={`px-2 py-1.5 text-right mono font-semibold ${tone(p.unrealised_pnl)}`}>{fmtRupee(p.unrealised_pnl)}</td>
                    <td className="px-2 py-1.5 text-right mono">
                      {fmtNum(p.target_price)}
                      <div className="text-gray-500">{isNum(p.to_target_pct) ? `+${fmtNum(p.to_target_pct, 1)}% away` : ''}</div>
                    </td>
                    <td className="px-2 py-1.5 mono text-[11px] text-gray-400 whitespace-nowrap">
                      {p.gtt_id || '—'}<div className="text-gray-500">{p.gtt_status || ''}</div>
                    </td>
                    <td className="px-2 py-1.5 mono text-[11px] text-gray-400">{p.entry_order_id || p.entry_tag || '—'}</td>
                    <td className="px-2 py-1.5">
                      {p.state === 'OPEN' && (
                        <button disabled={busyId === p.id} onClick={() => squareOff(p)}
                          className="btn-secondary !py-1 !px-2 text-[11.5px] flex items-center gap-1 whitespace-nowrap">
                          {busyId === p.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <XCircle className="w-3 h-3" />}
                          Square off
                        </button>
                      )}
                    </td>
                  </tr>
                  {open[p.id] && (
                    <tr className="border-b border-surface-3/50"><td colSpan={12} className="px-3 py-2"><Trail p={p} /></td></tr>
                  )}
                </React.Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}

function Trail({ p }) {
  return (
    <div className="space-y-2">
      <div className="text-[11.5px] text-gray-400">
        Signal {p.signal_date} {p.signal_time} at score <b className="text-gray-200">{fmtNum(p.signal_score, 1)}</b>
        {' '}· spot {fmtNum(p.signal_spot)} · {p.lots} lot × {p.lot_size} · tag <span className="mono">{p.entry_tag}</span>
        {' '}· attempt {p.entry_attempts}
        {p.attention && <div className="text-amber-300 mt-1">{p.attention}</div>}
      </div>
      <div className="max-h-48 overflow-auto rounded border border-surface-3 bg-surface-2/40 p-2 space-y-0.5">
        {(p.events || []).map((e, i) => (
          <div key={i} className="text-[11px] mono text-gray-400">
            <span className="text-gray-500">{e.at}</span> <span className="text-gray-200">{e.what}</span>
            {' '}{Object.entries(e).filter(([k]) => !['at', 'what'].includes(k)).map(([k, v]) => `${k}=${v}`).join(' ')}
          </div>
        ))}
      </div>
    </div>
  );
}

function Gates({ g, cfg }) {
  const modes = IDX.map((i) => `${i} ${modeOf(cfg, i)}`).join(' · ');
  const items = [
    ['Index modes', IDX.some((i) => modeOf(cfg, i) === 'live'), modes],
    ['App trading', g.trading_enabled && !g.app_paper_trade,
      g.app_paper_trade ? 'app in paper mode' : g.trading_enabled ? 'enabled' : 'TRADING_ENABLED off'],
    ['Risk fence', !g.risk_fence_blocked, g.risk_fence_blocked ? (g.risk_fence_reason || 'blocked') : 'clear'],
  ];
  return (
    <Section title="Order gates" tip="A real order needs the index set to live, AND the app out of paper mode, AND the risk fence clear. If any says no, that index's order is refused — never silently placed as paper.">
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
        {items.map(([label, ok, detail]) => (
          <div key={label} className={`rounded-lg border px-2.5 py-2 text-[12px] flex items-center gap-2 ${ok
            ? 'border-emerald-500/30 bg-emerald-500/5' : 'border-surface-3 bg-surface-2/40'}`}>
            {ok ? <ShieldCheck className="w-4 h-4 text-emerald-400" /> : <ShieldAlert className="w-4 h-4 text-gray-500" />}
            <div><div className="text-[10px] uppercase tracking-wider text-gray-500">{label}</div>
              <div className={ok ? 'text-emerald-300' : 'text-gray-300'}>{detail}</div></div>
          </div>
        ))}
      </div>
    </Section>
  );
}

function Settings({ cfg, save, busy }) {
  const [f, setF] = useState(null);
  useEffect(() => {
    setF({
      ...cfg,
      entry_from_s: HHMM(cfg.entry_from), entry_until_s: HHMM(cfg.entry_until), squareoff_s: HHMM(cfg.squareoff),
    });
  }, [cfg]);
  if (!f) return null;
  const inp = 'input-field !py-1 !px-2 text-[12px] w-full';
  const apply = () => save({
    call_threshold: Number(f.call_threshold), put_threshold: Number(f.put_threshold),
    target_multiple: Number(f.target_multiple), expiry_kind: f.expiry_kind,
    entry_from: toMin(f.entry_from_s), entry_until: toMin(f.entry_until_s), squareoff: toMin(f.squareoff_s),
    // mode is switched from the index card, never from this form, so saving settings can
    // never flip an index between paper and live by accident
    indices: Object.fromEntries(IDX.map((k) => [k, {
      enabled: !!f.indices[k]?.enabled,
      lots: Number(f.indices[k]?.lots || 1),
      itm_points: Number(f.indices[k]?.itm_points || 0),
    }])),
  });
  const setIdx = (k, patch) => setF({ ...f, indices: { ...f.indices, [k]: { ...f.indices[k], ...patch } } });
  const L = ({ label, children }) => (
    <label className="block"><div className="text-[10px] uppercase tracking-wider text-gray-500 mb-0.5">{label}</div>{children}</label>
  );
  return (
    <Section title="Settings" right={
      <button disabled={busy} onClick={apply} className="btn-primary !py-1.5 !px-3 text-[12px]">Save</button>
    }>
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3">
        {IDX.map((k) => (
          <React.Fragment key={k}>
            <L label={`${k}`}>
              <select className={inp} value={f.indices[k]?.enabled ? 'on' : 'off'} onChange={(e) => setIdx(k, { enabled: e.target.value === 'on' })}>
                <option value="on">Trade</option><option value="off">Off</option>
              </select>
            </L>
            <L label={`${k} lots`}>
              <input type="number" min={1} max={50} className={inp} value={f.indices[k]?.lots || 1}
                onChange={(e) => setIdx(k, { lots: e.target.value })} />
            </L>
            <L label={`${k} strike`}>
              <select className={inp} value={f.indices[k]?.itm_points || 0}
                onChange={(e) => setIdx(k, { itm_points: e.target.value })}>
                {ITM_POINTS[k].map((p) => <option key={p} value={p}>{strikeLabel(p)}</option>)}
              </select>
            </L>
          </React.Fragment>
        ))}
        <L label="Call at score ≥"><input type="number" className={inp} value={f.call_threshold} onChange={(e) => setF({ ...f, call_threshold: e.target.value })} /></L>
        <L label="Put at score ≤"><input type="number" className={inp} value={f.put_threshold} onChange={(e) => setF({ ...f, put_threshold: e.target.value })} /></L>
        <L label="Target × premium">
          <select className={inp} value={f.target_multiple} onChange={(e) => setF({ ...f, target_multiple: e.target.value })}>
            {[1.5, 2, 2.5, 3, 4, 5].map((x) => <option key={x} value={x}>{x}× {x === 2 ? '(double)' : x === 3 ? '(triple)' : ''}</option>)}
          </select>
        </L>
        <L label="Expiry">
          <select className={inp} value={f.expiry_kind} onChange={(e) => setF({ ...f, expiry_kind: e.target.value })}>
            <option value="weekly">Weekly</option><option value="monthly">Monthly</option>
          </select>
        </L>
        <L label="Entries from"><input type="time" className={inp} value={f.entry_from_s} onChange={(e) => setF({ ...f, entry_from_s: e.target.value })} /></L>
        <L label="Entries until"><input type="time" className={inp} value={f.entry_until_s} onChange={(e) => setF({ ...f, entry_until_s: e.target.value })} /></L>
        <L label="Expiry square-off"><input type="time" className={inp} value={f.squareoff_s} onChange={(e) => setF({ ...f, squareoff_s: e.target.value })} /></L>
      </div>
      <div className="text-[11px] text-gray-500 mt-2.5">
        Quantity = lots × the lot size in Zerodha's instrument master at order time (NIFTY 65 and SENSEX 20 today) — never a stored constant.
        ITM is measured from the ATM strike: below it for a call, above it for a put.
        No stop loss: a position closes at the GTT target, on expiry day at the square-off time, or when you square it off.
      </div>
    </Section>
  );
}

/* ── history ──────────────────────────────────────────────────────────────── */
function HistoryView({ active }) {
  const [day, setDay] = useState('');
  const [h, setH] = useState(null);
  const [open, setOpen] = useState({});
  const load = useCallback(async () => {
    try { setH(await api.oiAutoPositions(day || undefined)); } catch { /* shown as empty */ }
  }, [day]);
  useEffect(() => { if (active) load(); }, [active, load]);
  const s = h?.summary || {};
  return (
    <div className="space-y-4">
      <Section title="Every position" right={
        <div className="flex items-center gap-2">
          <select className="input-field !py-1 !px-2 text-[12px]" value={day} onChange={(e) => setDay(e.target.value)}>
            <option value="">all dates</option>
            {(h?.dates || []).map((x) => <option key={x} value={x}>{x}</option>)}
          </select>
          <button onClick={load} className="btn-secondary !py-1 !px-2"><RefreshCw className="w-3.5 h-3.5" /></button>
        </div>
      }>
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 mb-3">
          <Stat label="Positions" value={fmtInt(s.positions)} />
          <Stat label="Closed" value={fmtInt(s.closed)} />
          <Stat label="Realised" value={fmtRupee(s.realised)} valueClass={tone(s.realised)} />
          <Stat label="Win rate" value={isNum(s.win_rate) ? `${fmtNum(s.win_rate, 1)}%` : '—'} />
          <Stat label="Exits" value={Object.entries(s.by_reason || {}).map(([k, v]) => `${k} ${v}`).join(' · ') || '—'} />
        </div>
        {!(h?.rows || []).length ? <Empty>No positions yet.</Empty> : (
          <div className="overflow-x-auto max-h-[32rem]">
            <table className="w-full text-[11.5px]">
              <thead className="text-[10px] uppercase tracking-wider text-gray-500 sticky top-0 bg-surface-1">
                <tr className="border-b border-surface-3">
                  {['', 'Date', 'Signal', 'Contract', 'Mode', 'State', 'Bought', 'Sold', 'Held', 'Why out', 'P&L'].map((x, i) => (
                    <th key={i} className={`px-2 py-1.5 ${[6, 7, 8, 10].includes(i) ? 'text-right' : 'text-left'}`}>{x}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {h.rows.map((p) => (
                  <React.Fragment key={p.id}>
                    <tr className="border-b border-surface-3/40">
                      <td className="px-1"><button onClick={() => setOpen({ ...open, [p.id]: !open[p.id] })} className="text-gray-500">
                        {open[p.id] ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}</button></td>
                      <td className="px-2 py-1 mono text-gray-400">{p.signal_date}</td>
                      <td className="px-2 py-1 whitespace-nowrap"><SideBadge side={p.side} /> <span className="text-gray-400">{p.index} {p.signal_time} @ {fmtNum(p.signal_score, 1)}</span></td>
                      <td className="px-2 py-1 mono text-gray-400">{p.symbol || '—'}</td>
                      <td className="px-2 py-1 text-gray-400">{p.mode}</td>
                      <td className="px-2 py-1"><Badge cls={STATE_CLS[p.state] || ''}>{p.state.replace('_', ' ').toLowerCase()}</Badge></td>
                      <td className="px-2 py-1 text-right mono">{fmtNum(p.entry_price)}<div className="text-gray-500">{p.entry_time}</div></td>
                      <td className="px-2 py-1 text-right mono">{fmtNum(p.exit_price)}<div className="text-gray-500">{p.exit_time}</div></td>
                      <td className="px-2 py-1 text-right mono text-gray-400">{isNum(p.held_days) ? `${p.held_days}d` : '—'}</td>
                      <td className={`px-2 py-1 ${REASON_CLS[p.exit_reason] || 'text-gray-400'}`}>{p.exit_reason || '—'}</td>
                      <td className={`px-2 py-1 text-right mono font-semibold ${tone(p.realised_pnl ?? p.unrealised_pnl)}`}>
                        {fmtRupee(p.realised_pnl ?? p.unrealised_pnl)}
                      </td>
                    </tr>
                    {open[p.id] && <tr><td colSpan={11} className="px-3 py-2"><Trail p={p} /></td></tr>}
                  </React.Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
    </div>
  );
}

/* ── backtest ─────────────────────────────────────────────────────────────── */
const VERDICT_CLS = {
  ok: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
  weak: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
  thin: 'border-sky-500/40 bg-sky-500/10 text-sky-300',
  bad: 'border-red-500/40 bg-red-500/10 text-red-300',
  none: 'border-surface-3 bg-surface-2/40 text-gray-300',
};

function BacktestView({ cfg }) {
  const [f, setF] = useState({
    start: daysAgo(365), end: today(), indices: ['NIFTY'], score_source: 'auto',
    call_threshold: cfg?.call_threshold ?? 40, put_threshold: cfg?.put_threshold ?? -40,
    target_multiple: cfg?.target_multiple ?? 2, expiry_kind: cfg?.expiry_kind ?? 'weekly',
    slippage_pts: 0.5, lots: { NIFTY: 1, SENSEX: 1 },
    itm_points: { NIFTY: cfg?.indices?.NIFTY?.itm_points || 0, SENSEX: cfg?.indices?.SENSEX?.itm_points || 0 },
  });
  const [job, setJob] = useState(null);
  const [res, setRes] = useState(null);
  const [err, setErr] = useState('');

  useEffect(() => {
    if (!job || job.status !== 'running') return undefined;
    const t = setInterval(async () => {
      try {
        const r = await api.oiAutoBacktestJob(job.id);
        const j = r?.job;
        if (!j) return;
        setJob(j);
        if (j.status === 'done') setRes(j.result);
        if (j.status === 'error') setErr(j.message);
      } catch (e) { setErr(String(e.message || e)); }
    }, 2000);
    return () => clearInterval(t);
  }, [job]);

  const run = async () => {
    setErr(''); setRes(null);
    try {
      const r = await api.oiAutoBacktest({
        ...f, call_threshold: Number(f.call_threshold), put_threshold: Number(f.put_threshold),
        target_multiple: Number(f.target_multiple), slippage_pts: Number(f.slippage_pts),
        itm_points: { NIFTY: Number(f.itm_points.NIFTY), SENSEX: Number(f.itm_points.SENSEX) },
      });
      if (r?.status === 'error') { setErr(r.message); return; }
      setJob({ id: r.job_id, status: 'running', progress: 'starting' });
    } catch (e) { setErr(String(e.message || e)); }
  };

  const inp = 'input-field !py-1 !px-2 text-[12px] w-full';
  const running = job?.status === 'running';
  const toggleIdx = (k) => setF({ ...f, indices: f.indices.includes(k) ? f.indices.filter((x) => x !== k) : [...f.indices, k] });

  return (
    <div className="space-y-4">
      <Section title="Backtest the rule" right={
        <button disabled={running || !f.indices.length} onClick={run} className="btn-primary !py-1.5 !px-3 text-[12px] flex items-center gap-1.5">
          {running ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FlaskConical className="w-3.5 h-3.5" />}
          {running ? 'Running…' : 'Run'}
        </button>
      }>
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3">
          <label className="block"><div className="text-[10px] uppercase tracking-wider text-gray-500 mb-0.5">From</div>
            <input type="date" className={inp} value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} /></label>
          <label className="block"><div className="text-[10px] uppercase tracking-wider text-gray-500 mb-0.5">To</div>
            <input type="date" className={inp} value={f.end} onChange={(e) => setF({ ...f, end: e.target.value })} /></label>
          <div><div className="text-[10px] uppercase tracking-wider text-gray-500 mb-0.5">Indices</div>
            <div className="flex gap-1">{IDX.map((k) => (
              <button key={k} onClick={() => toggleIdx(k)} className={`px-2 py-1 rounded text-[11.5px] border ${f.indices.includes(k)
                ? 'border-brand-500/50 bg-brand-500/15 text-brand-300' : 'border-surface-3 text-gray-500'}`}>{k}</button>
            ))}</div></div>
          <label className="block"><div className="text-[10px] uppercase tracking-wider text-gray-500 mb-0.5">Score from</div>
            <select className={inp} value={f.score_source} onChange={(e) => setF({ ...f, score_source: e.target.value })}>
              <option value="auto">Tape, else rebuilt</option><option value="tape">Recorded tape only</option>
              <option value="rebuilt">Rebuilt only</option>
            </select></label>
          <label className="block"><div className="text-[10px] uppercase tracking-wider text-gray-500 mb-0.5">Call ≥</div>
            <input type="number" className={inp} value={f.call_threshold} onChange={(e) => setF({ ...f, call_threshold: e.target.value })} /></label>
          <label className="block"><div className="text-[10px] uppercase tracking-wider text-gray-500 mb-0.5">Put ≤</div>
            <input type="number" className={inp} value={f.put_threshold} onChange={(e) => setF({ ...f, put_threshold: e.target.value })} /></label>
          <label className="block"><div className="text-[10px] uppercase tracking-wider text-gray-500 mb-0.5">Target ×</div>
            <select className={inp} value={f.target_multiple} onChange={(e) => setF({ ...f, target_multiple: e.target.value })}>
              {[1.5, 2, 2.5, 3, 4, 5].map((x) => <option key={x} value={x}>{x}×</option>)}</select></label>
          <label className="block"><div className="text-[10px] uppercase tracking-wider text-gray-500 mb-0.5">Expiry</div>
            <select className={inp} value={f.expiry_kind} onChange={(e) => setF({ ...f, expiry_kind: e.target.value })}>
              <option value="weekly">Weekly</option><option value="monthly">Monthly</option></select></label>
          {IDX.map((k) => (
            <label key={k} className="block"><div className="text-[10px] uppercase tracking-wider text-gray-500 mb-0.5">{k} strike</div>
              <select className={inp} value={f.itm_points[k]}
                onChange={(e) => setF({ ...f, itm_points: { ...f.itm_points, [k]: e.target.value } })}>
                {ITM_POINTS[k].map((p) => <option key={p} value={p}>{strikeLabel(p)}</option>)}
              </select></label>
          ))}
        </div>
        {running && <div className="text-[12px] text-gray-400 mt-3 flex items-center gap-2"><Loader2 className="w-3.5 h-3.5 animate-spin" />{job.progress} · {job.elapsed_s ?? 0}s</div>}
        {err && <div className="text-[12px] text-red-400 mt-2">{err}</div>}
        <div className="text-[11px] text-gray-500 mt-2.5">
          "Rebuilt" recomputes the score from stored option minutes with the OI Lab's own scoring code, minus the
          order-book component (depth was never stored). "Tape" uses exactly what the bias tape recorded live.
        </div>
      </Section>
      {res && <Results r={res} />}
    </div>
  );
}

function Results({ r }) {
  const pal = usePalette();
  const o = r.overall || {};
  const v = r.verdict || {};
  const x = r.exits || {};
  return (
    <div className="space-y-4">
      <div className={`rounded-lg border px-3.5 py-3 ${VERDICT_CLS[v.tone] || VERDICT_CLS.none}`}>
        <div className="text-[13.5px] font-semibold">{v.headline}</div>
        <div className="text-[12px] opacity-90 mt-1">{v.detail}</div>
      </div>
      <Section title="What happened" right={<span className="text-[11px] text-gray-500 mono">{r.span?.start} → {r.span?.end}</span>}>
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2">
          <Stat label="Net" value={fmtRupee(o.net)} valueClass={tone(o.net)} sub={`${o.trades} trades`} />
          <Stat label="Win rate" value={isNum(o.win_rate) ? `${fmtNum(o.win_rate, 1)}%` : '—'} />
          <Stat label="Profit factor" value={fmtNum(o.profit_factor, 2)} />
          <Stat label="Max drawdown" value={fmtRupee(-(o.max_drawdown || 0))} valueClass="text-red-400" />
          <Stat label="Target hit" value={isNum(x.target_rate_pct) ? `${fmtNum(x.target_rate_pct, 1)}%` : '—'}
            sub={isNum(x.avg_days_to_target) ? `avg ${fmtNum(x.avg_days_to_target, 1)}d` : ''} />
          <Stat label="Expiry exits" value={fmtInt(x.expiries)} sub={isNum(x.avg_expiry_recovery_pct) ? `kept ${fmtNum(x.avg_expiry_recovery_pct, 0)}% of premium` : ''} />
          <Stat label="Peak capital" value={fmtRupee(r.capital?.peak_premium_deployed)} sub={isNum(r.capital?.return_on_peak_pct) ? `${fmtNum(r.capital.return_on_peak_pct, 1)}% on it` : ''} />
          <Stat label="t-statistic" value={isNum(o.t_stat) ? fmtNum(o.t_stat, 2) : '—'}
            valueClass={!isNum(o.t_stat) ? 'text-gray-400' : o.t_stat >= 2 ? 'text-emerald-400' : 'text-amber-400'} sub="2 is the usual bar" />
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-2">
          {['CE', 'PE'].map((k) => {
            const s = r.by_side?.[k] || {};
            return <Stat key={k} label={k === 'CE' ? 'Calls' : 'Puts'} value={fmtRupee(s.net)} valueClass={tone(s.net)} sub={`${s.trades || 0} · ${isNum(s.win_rate) ? fmtNum(s.win_rate, 0) : '—'}% won`} />;
          })}
          <Stat label="First half" value={fmtRupee(r.first_half?.net)} valueClass={tone(r.first_half?.net)} />
          <Stat label="Second half" value={fmtRupee(r.second_half?.net)} valueClass={tone(r.second_half?.net)} />
        </div>
      </Section>

      {(r.equity || []).length > 1 && (
        <Section title="Equity, by exit date">
          <div className="h-56"><ResponsiveContainer>
            <LineChart data={r.equity} margin={{ top: 6, right: 12, left: 0, bottom: 0 }}>
              <CartesianGrid stroke={pal.grid} vertical={false} />
              <XAxis dataKey="date" stroke={pal.axis} fontSize={10.5} tickLine={false} axisLine={false} minTickGap={40} />
              <YAxis stroke={pal.axis} fontSize={10.5} tickLine={false} axisLine={false} width={64} tickFormatter={fmtInt} />
              <Tooltip contentStyle={{ background: 'rgb(var(--surface-1))', border: '1px solid rgb(var(--surface-3))', borderRadius: 8, fontSize: 11.5 }}
                formatter={(val) => [fmtRupee(val), 'Equity']} />
              <ReferenceLine y={0} stroke={pal.axis} strokeDasharray="4 4" />
              <Line type="monotone" dataKey="equity" stroke={pal.spot} strokeWidth={2} dot={false} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer></div>
        </Section>
      )}

      {r.fidelity && (
        <Section title="How well the rebuilt score matches the recorded tape"
          tip="On every day both exist: rebuilt minutes against what the tape recorded live.">
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
            <Stat label="Days compared" value={fmtInt(r.fidelity.days)} />
            <Stat label="Correlation" value={fmtNum(r.fidelity.median_r, 2)} sub="median per day" />
            <Stat label="Avg gap" value={fmtNum(r.fidelity.median_mae, 1)} sub="score points" />
            <Stat label="Call agreement" value={`${fmtNum(r.fidelity.call_agreement_pct, 0)}%`} />
            <Stat label="Put agreement" value={`${fmtNum(r.fidelity.put_agreement_pct, 0)}%`} />
          </div>
          <div className="text-[11px] text-gray-500 mt-2">{r.fidelity.note}</div>
        </Section>
      )}

      {(r.skipped_reasons || []).length > 0 && (
        <Section title={`Days or signals skipped (${r.skipped})`}>
          {r.skipped_reasons.map(([w, n], i) => (
            <div key={i} className="text-[12px] text-gray-400"><span className="mono text-gray-500 inline-block w-10 text-right mr-2">{n}×</span>{w}</div>
          ))}
        </Section>
      )}

      <Section title="The trades" right={r.still_open ? <span className="text-[11px] text-gray-500">{r.still_open} still open when the data ends (excluded)</span> : null}>
        <div className="overflow-x-auto max-h-[30rem]">
          <table className="w-full text-[11.5px]">
            <thead className="text-[10px] uppercase tracking-wider text-gray-500 sticky top-0 bg-surface-1">
              <tr className="border-b border-surface-3">
                {['Signal', 'Score', 'Contract', 'Bought', 'Target', 'Exit', 'Held', 'Peak ×', 'Why', 'Net'].map((h, i) => (
                  <th key={i} className={`px-2 py-1.5 ${[1, 3, 4, 5, 6, 7, 9].includes(i) ? 'text-right' : 'text-left'}`}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {[...(r.trades || [])].reverse().map((t, i) => (
                <tr key={i} className="border-b border-surface-3/40">
                  <td className="px-2 py-1 whitespace-nowrap"><SideBadge side={t.side} /> <span className="text-gray-400 mono">{t.signal_date} {t.signal_time}</span>
                    <span className="text-gray-600 ml-1">{t.score_source}</span></td>
                  <td className="px-2 py-1 text-right mono">{fmtNum(t.score, 1)}</td>
                  <td className="px-2 py-1 mono text-gray-400">{t.contract}<span className="text-gray-600 ml-1">{t.strike_choice}</span></td>
                  <td className="px-2 py-1 text-right mono">{fmtNum(t.entry)}</td>
                  <td className="px-2 py-1 text-right mono text-gray-500">{fmtNum(t.target)}</td>
                  <td className="px-2 py-1 text-right mono">{fmtNum(t.exit)}<div className="text-gray-500">{t.exit_at}</div></td>
                  <td className="px-2 py-1 text-right mono text-gray-400">{t.held_days}d</td>
                  <td className="px-2 py-1 text-right mono text-gray-400">{fmtNum(t.peak_multiple, 2)}</td>
                  <td className={`px-2 py-1 ${REASON_CLS[t.exit_reason] || ''}`}>{t.exit_reason}</td>
                  <td className={`px-2 py-1 text-right mono font-semibold ${tone(t.pnl_rs)}`}>{t.open_at_end ? '—' : fmtRupee(t.pnl_rs)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="text-[11px] text-gray-500 mt-2 space-y-0.5">{(r.notes || []).map((n, i) => <div key={i}>{n}</div>)}</div>
      </Section>
    </div>
  );
}
