import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity, AlertTriangle, CheckCircle2, ChevronRight, Clock, Download, Flag,
  Gauge, Loader2, Play, Power, RefreshCw, Settings as SettingsIcon, ShieldAlert,
  Target, TrendingDown, TrendingUp, XCircle, Zap,
} from 'lucide-react';
import { api } from '../../api';
import { useToast } from '../../ToastContext';

/**
 * Gap + Score + 5-min ORB — spot-signal strategy with EOD exit.
 *
 * Top-level OI Lab tab (same pattern as Auto Trade and Scalper). Three
 * independent instances (NIFTY / SENSEX / BANKNIFTY) with per-index
 * paper/live mode, product (option/future), lots. Reads the closed 09:19
 * OI-bias score for direction and waits for the index spot to break the
 * 09:15–09:19 opening range. One trade per index per day. No SL, no
 * target, no trailing. EOD square-off at 15:15.
 *
 * Nothing else in OI Lab, X-Ray 2.0, Auto Trade, Scalper, Kal Ka Setup
 * or Aaj Ka Setup is modified by this component.
 */

const INDICES = ['NIFTY', 'SENSEX', 'BANKNIFTY'];
const POLL_MS = 15000;

const STATE_COLOR = {
  WAIT_FOR_SESSION:    'bg-surface-3 text-gray-400',
  BUILD_OPENING_RANGE: 'bg-brand-500/15 text-brand-300',
  CLASSIFY:            'bg-brand-500/15 text-brand-300',
  WAIT_FOR_BREAKOUT:   'bg-amber-500/15 text-amber-300',
  ENTRY_PENDING:       'bg-amber-500/15 text-amber-300',
  POSITION_OPEN:       'bg-emerald-500/15 text-emerald-300',
  SQUARE_OFF_PENDING:  'bg-amber-500/15 text-amber-300',
  CLOSED:              'bg-surface-3 text-gray-300',
  NO_BREAKOUT:         'bg-surface-3 text-gray-400',
  SKIP_FLAT_GAP:       'bg-surface-3 text-gray-400',
  SKIP_NEUTRAL_SCORE:  'bg-surface-3 text-gray-400',
  INVALID_DATA:        'bg-red-500/15 text-red-300',
  INVALID_OPENING_RANGE:'bg-red-500/15 text-red-300',
  INVALID_SCORE:       'bg-red-500/15 text-red-300',
  ENTRY_FAILED:        'bg-red-500/15 text-red-300',
  EXIT_EXCEPTION:      'bg-red-500/15 text-red-300',
};
const hhmm = (m) => m == null ? '—' : `${String(Math.floor(m/60)).padStart(2,'0')}:${String(m%60).padStart(2,'0')}`;
const fmt = (v, d=2) => (v == null || Number.isNaN(Number(v))) ? '—' : Number(v).toFixed(d);
const fmtInt = (v) => (v == null || Number.isNaN(Number(v))) ? '—' : String(Math.round(Number(v)));
const fmtInr = (v) => {
  if (v == null || Number.isNaN(Number(v))) return '—';
  const n = Number(v);
  const sign = n < 0 ? '-' : '';
  const abs = Math.abs(n);
  return `${sign}₹${abs.toFixed(0)}`;
};

export default function GapScoreORB() {
  const toast = useToast();
  const [desk, setDesk] = useState(null);
  const [trades, setTrades] = useState([]);
  const [sessions, setSessions] = useState([]);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [configOpen, setConfigOpen] = useState(false);
  const [draftCfg, setDraftCfg] = useState(null);
  const [auto, setAuto] = useState(true);

  const load = useCallback(async () => {
    try {
      setBusy(true); setErr('');
      const [d, t, s] = await Promise.all([
        api.gsoDesk(),
        api.gsoTrades({ days: 30 }),
        api.gsoSessions({ days: 30 }),
      ]);
      if (d?.status === 'error') { setErr(d.message); return; }
      setDesk(d?.payload || null);
      setTrades(t?.rows || []);
      setSessions(s?.rows || []);
    } catch (e) {
      setErr(String(e?.message || e));
    } finally { setBusy(false); }
  }, []);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (!auto) return undefined;
    const id = setInterval(load, POLL_MS);
    return () => clearInterval(id);
  }, [auto, load]);

  const cfg = desk?.config;
  const gates = desk?.gates;
  const today = desk?.today || { sessions: [], trades: [] };

  const saveConfig = async (upd) => {
    try {
      const r = await api.gsoConfigSave(upd);
      if (r?.status === 'error') { toast.error(r.message || 'save failed'); return; }
      toast.success('config saved');
      setConfigOpen(false);
      setDraftCfg(null);
      await load();
    } catch (e) { toast.error(String(e?.message || e)); }
  };

  const toggleKill = async () => {
    const on = !cfg?.kill_switch;
    const reason = on ? (window.prompt('Reason for the kill switch?', 'manual') || 'manual') : '';
    const r = await api.gsoKill({ on, reason });
    if (r?.status === 'error') toast.error(r.message || 'failed');
    else { toast.success(on ? 'KILL ON' : 'kill cleared'); await load(); }
  };

  const squareoff = async (tradeId) => {
    if (!window.confirm('Square off this OPEN trade now?')) return;
    const r = await api.gsoSquareoff(tradeId);
    if (!r?.ok && r?.status === 'error') toast.error(r.message || 'failed');
    else { toast.success('square-off fired'); await load(); }
  };

  const resetSession = async (idx) => {
    const r = await api.gsoResetSession(idx);
    if (r?.status === 'error' || r?.ok === false) {
      toast.error(r?.message || r?.why || 'reset failed');
    } else {
      toast.success(`${idx} session reset — retrying…`);
      await load();
    }
  };

  const downloadCSV = () => {
    if (!trades.length) return;
    const cols = ['trading_date','index','direction','mode','product','tradingsymbol','strike','expiry',
                  'score_close','gap_regime','orh','orl',
                  'lots','qty','breakout_minute','breakout_spot','entry_fill_price','entry_spot','entry_at',
                  'exit_fill_price','exit_spot','exit_at','exit_reason','gross_spot_points',
                  'gross_leg_pts','gross_pnl_inr','net_pnl_inr','result','state'];
    const esc = (v) => {
      if (v == null) return '';
      const s = String(v);
      return /[,"\n]/.test(s) ? `"${s.replace(/"/g,'""')}"` : s;
    };
    const lines = [cols.join(',')];
    for (const r of trades) lines.push(cols.map(c => esc(r[c])).join(','));
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `gap-score-orb-trades-${new Date().toISOString().slice(0,10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (!desk && !err) {
    return (
      <div className="card !p-6 text-center text-gray-500 text-[12px] flex items-center justify-center gap-2">
        <Loader2 className="w-4 h-4 animate-spin" /> Loading Gap + Score + ORB desk…
      </div>
    );
  }
  if (err) {
    return (
      <div className="card !p-3 text-[12px] text-red-400">
        <AlertTriangle className="w-4 h-4 inline mr-1" /> {err}
        <button onClick={load} className="btn-secondary !py-1 !px-2 ml-3 text-[11px]">retry</button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <HeaderBar
        cfg={cfg} gates={gates} desk={desk}
        busy={busy} auto={auto} setAuto={setAuto}
        onReload={load}
        onToggleKill={toggleKill}
        onOpenConfig={() => { setDraftCfg(JSON.parse(JSON.stringify(cfg))); setConfigOpen(true); }}
      />

      <StrategyBlurb />

      <TodayGrid today={today} onSquareoff={squareoff} onResetSession={resetSession} />

      <HistoryTable trades={trades} onDownload={downloadCSV} />

      <SessionsTable sessions={sessions} />

      <BacktestPanel />

      <ClosingNote />

      {configOpen && draftCfg && (
        <ConfigModal
          cfg={draftCfg}
          setCfg={setDraftCfg}
          onSave={() => saveConfig(draftCfg)}
          onCancel={() => { setConfigOpen(false); setDraftCfg(null); }}
        />
      )}
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────── */
/*                                Header                                    */
/* ─────────────────────────────────────────────────────────────────────── */

function HeaderBar({ cfg, gates, desk, busy, auto, setAuto, onReload, onToggleKill, onOpenConfig }) {
  const running = !!cfg?.running;
  const kill = !!cfg?.kill_switch;
  const livePossible = gates?.trading_enabled && !gates?.app_paper_trade && !gates?.risk_fence_blocked && !kill;
  const anyLive = cfg && Object.values(cfg.indices || {}).some((v) => v?.mode === 'live' && v?.enabled);
  return (
    <div className="card !p-3 flex flex-wrap items-center gap-2 justify-between">
      <div className="flex items-center gap-2 flex-wrap">
        <Zap className="w-4 h-4 text-amber-300" />
        <div className="text-[13px] font-black text-white">
          Gap + Score + 5-min ORB
          <span className="ml-2 text-[11px] text-gray-500 font-normal">
            NIFTY · SENSEX · BANKNIFTY · one trade per index per day · no SL / no target / EOD 15:15
          </span>
        </div>
        <Pill cls={running ? 'bg-emerald-500/20 text-emerald-200' : 'bg-surface-3 text-gray-400'}>
          desk {running ? 'ON' : 'OFF'}
        </Pill>
        {kill && <Pill cls="bg-red-500/20 text-red-200 animate-pulse">KILL · {cfg.kill_reason || 'on'}</Pill>}
        {anyLive && !kill && (
          livePossible
            ? <Pill cls="bg-emerald-500/20 text-emerald-200">live-ready</Pill>
            : <Pill cls="bg-amber-500/20 text-amber-300" title={JSON.stringify(gates)}>live-blocked by app gate</Pill>
        )}
      </div>
      <div className="flex items-center gap-2 flex-wrap">
        <label className="text-[10px] text-gray-400 flex items-center gap-1 cursor-pointer select-none">
          <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} className="accent-brand-500 w-3 h-3" />
          auto-refresh
        </label>
        <button onClick={onReload} disabled={busy} className="btn-secondary !py-1 !px-2.5 text-[11px]">
          <RefreshCw className={`w-3 h-3 inline mr-1 ${busy ? 'animate-spin' : ''}`} />now
        </button>
        <button onClick={onOpenConfig} className="btn-secondary !py-1 !px-2.5 text-[11px]">
          <SettingsIcon className="w-3 h-3 inline mr-1" />config
        </button>
        <button onClick={onToggleKill}
          className={`btn-secondary !py-1 !px-2.5 text-[11px] ${kill ? '!bg-red-500/80 !text-white !border-red-500' : ''}`}>
          <Power className="w-3 h-3 inline mr-1" />{kill ? 'clear kill' : 'KILL SWITCH'}
        </button>
      </div>
    </div>
  );
}

function StrategyBlurb() {
  return (
    <div className="card !p-3 text-[11.5px] text-gray-400 leading-snug border border-surface-3">
      <div className="flex items-start gap-2">
        <Flag className="w-4 h-4 text-brand-300 mt-0.5 shrink-0" />
        <div className="space-y-1">
          <div className="text-white font-bold text-[12px]">How this strategy fires</div>
          <ol className="list-decimal list-inside text-[11px] text-gray-400 space-y-0.5">
            <li>Collect <b>5 one-minute candles</b> 09:15–09:19 for each index spot → compute <b>ORH</b> = max high, <b>ORL</b> = min low.</li>
            <li>Read the closed <b>09:19 OI-bias score</b>. Score &gt; 0 → <b className="text-emerald-300">LONG</b> (CE / long future). Score &lt; 0 → <b className="text-red-300">SHORT</b> (PE / short future). Score = 0 → skip.</li>
            <li>Between <b>09:20 and 14:50</b>, wait for the spot to break the OR strictly (spot &gt; ORH for LONG, spot &lt; ORL for SHORT).</li>
            <li>On break → one order fires (paper or live per index config). <b>No SL, no target, no trailing stop</b>.</li>
            <li>At <b>15:15</b> the position is squared off automatically. Nothing re-enters today.</li>
            <li>Gap direction is <b>recorded</b> for analytics; it does <b>not</b> override the score-selected direction.</li>
          </ol>
          <div className="text-[10.5px] text-amber-400/80 pt-1">
            ⚠ No strategy-level stop. Use the <b>kill switch</b> (top-right) to halt all live entries for all three indices immediately. App-level risk fence still applies independently.
          </div>
        </div>
      </div>
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────── */
/*                            Today — 3 index cards                        */
/* ─────────────────────────────────────────────────────────────────────── */

function TodayGrid({ today, onSquareoff, onResetSession }) {
  const sessByIx = useMemo(() => {
    const m = {};
    for (const s of (today?.sessions || [])) m[s.index] = s;
    return m;
  }, [today]);
  const tradesByIx = useMemo(() => {
    const m = {};
    for (const t of (today?.trades || [])) m[t.index] = t;
    return m;
  }, [today]);
  return (
    <div className="grid gap-3 md:grid-cols-3">
      {INDICES.map((ix) => (
        <IndexCard key={ix} index={ix} session={sessByIx[ix]} trade={tradesByIx[ix]}
                   onSquareoff={onSquareoff} onResetSession={onResetSession} />
      ))}
    </div>
  );
}

function IndexCard({ index, session, trade, onSquareoff, onResetSession }) {
  const state = session?.state || 'WAIT_FOR_SESSION';
  const stateCls = STATE_COLOR[state] || STATE_COLOR.WAIT_FOR_SESSION;
  const dir = session?.direction || trade?.direction;
  const dirCls = dir === 'CE' ? 'text-emerald-300'
               : dir === 'PE' ? 'text-red-300' : 'text-gray-400';
  const DirIcon = dir === 'CE' ? TrendingUp : dir === 'PE' ? TrendingDown : Gauge;
  const broke = state === 'POSITION_OPEN' || state === 'SQUARE_OFF_PENDING' || state === 'CLOSED';

  return (
    <div className="card !p-3 space-y-2">
      <div className="flex items-center gap-2 flex-wrap">
        <DirIcon className={`w-4 h-4 ${dirCls}`} />
        <span className="text-[12px] font-black text-white">{index}</span>
        <Pill cls={stateCls}>{state.replace(/_/g, ' ')}</Pill>
        {session?.outcome && session?.outcome !== state && <Pill cls="bg-surface-3 text-gray-400">{session.outcome}</Pill>}
        {trade?.mode && <Pill cls={trade.mode === 'live' ? 'bg-red-500/20 text-red-200' : 'bg-brand-500/15 text-brand-300'}>{trade.mode.toUpperCase()}</Pill>}
      </div>

      <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]">
        <Field label="Prev close" value={fmt(session?.prev_close)} mono />
        <Field label="Today open" value={fmt(session?.today_open)} mono />
        <Field label="Gap"
               value={session?.gap_points != null
                 ? <span className={`mono ${session.gap_points > 0 ? 'text-emerald-300' : session.gap_points < 0 ? 'text-red-300' : 'text-gray-400'}`}>
                     {session.gap_points > 0 ? '+' : ''}{fmt(session.gap_points)} · {session.gap_regime}
                   </span>
                 : '—'} />
        <Field label="Score (09:19)"
               value={session?.score_close != null
                 ? <span className={`mono ${session.score_close > 0 ? 'text-emerald-300' : session.score_close < 0 ? 'text-red-300' : 'text-gray-400'}`}>
                     {session.score_close > 0 ? '+' : ''}{fmt(session.score_close, 1)} · {session.score_regime || '—'}
                   </span>
                 : '—'} />
        <Field label="ORH" value={<span className="mono text-emerald-300">{fmt(session?.orh)}</span>} />
        <Field label="ORL" value={<span className="mono text-red-300">{fmt(session?.orl)}</span>} />
        {session?.breakout_spot != null && (
          <Field label={`Break (${hhmm(session.breakout_minute)})`}
                 value={<span className="mono text-amber-300">{fmt(session.breakout_spot)}</span>} />
        )}
      </div>

      {trade && (
        <div className="mt-2 rounded-md border border-surface-3 bg-surface-1/50 p-2 space-y-1">
          <div className="flex items-center gap-1.5 text-[11px]">
            <Target className="w-3 h-3 text-amber-300" />
            <span className="mono font-bold text-white">{trade.tradingsymbol}</span>
            {trade.product === 'option' && trade.strike != null && (
              <span className="text-gray-500">({trade.strike} {trade.direction})</span>
            )}
            <Pill cls="ml-auto bg-surface-3 text-gray-300">{trade.lots} lot · {trade.qty} qty</Pill>
          </div>
          <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 text-[10.5px]">
            <Field label="Entry" value={<span className="mono">{fmt(trade.entry_fill_price)}{' '}<span className="text-gray-500">@ spot {fmt(trade.entry_spot)}</span></span>} />
            <Field label="Exit" value={trade.exit_fill_price != null
              ? <span className="mono">{fmt(trade.exit_fill_price)}{' '}<span className="text-gray-500">@ spot {fmt(trade.exit_spot)}</span></span>
              : <span className="text-gray-500 italic">holds till 15:15</span>} />
            <Field label="Spot pts" value={<span className={`mono ${(trade.gross_spot_points || 0) > 0 ? 'text-emerald-300' : (trade.gross_spot_points || 0) < 0 ? 'text-red-300' : ''}`}>
              {trade.gross_spot_points != null ? ((trade.gross_spot_points > 0 ? '+' : '') + fmt(trade.gross_spot_points)) : '—'}
            </span>} />
            <Field label="Net ₹"
                   value={<span className={`mono font-bold ${(trade.net_pnl_inr || 0) > 0 ? 'text-emerald-300' : (trade.net_pnl_inr || 0) < 0 ? 'text-red-300' : ''}`}>
                     {trade.net_pnl_inr != null ? fmtInr(trade.net_pnl_inr) : '—'}
                   </span>} />
          </div>
          {trade.state === 'OPEN' && (
            <button onClick={() => onSquareoff(trade.id)}
                    className="btn-secondary !py-0.5 !px-2 text-[10px] mt-1 !bg-amber-500/15 !text-amber-200 !border-amber-500/40">
              square-off now
            </button>
          )}
          {trade.state === 'SQUARE_OFF_PENDING' && (
            <button onClick={() => onSquareoff(trade.id)}
                    className="btn-secondary !py-0.5 !px-2 text-[10px] mt-1 !bg-red-500/15 !text-red-200 !border-red-500/40"
                    title="The first sell never confirmed. Click to retry at the broker, or force-close at the last known price if nothing is held.">
              force-close · stuck exit
            </button>
          )}
        </div>
      )}

      {!trade && session?.note && (
        <div className="text-[10px] text-gray-500 italic" title={session.note}>↳ {session.note}</div>
      )}

      {broke && !trade && (
        <div className="text-[10px] text-amber-300 italic">trade row pending — next tick will catch up</div>
      )}

      {/* Retry button for stuck INVALID sessions — one click resets state
          back to WAIT_FOR_SESSION and re-runs the data-source chain */}
      {!trade && /^INVALID_/.test(state) && onResetSession && (
        <button onClick={() => onResetSession(index)}
                className="btn-secondary !py-0.5 !px-2 text-[10px] !bg-amber-500/15 !text-amber-200 !border-amber-500/40 mt-1">
          <RefreshCw className="w-3 h-3 inline mr-1" />retry · re-fetch bars
        </button>
      )}
    </div>
  );
}

function Field({ label, value, mono }) {
  return (
    <div className="flex items-center justify-between gap-1">
      <span className="text-[9.5px] uppercase tracking-wider text-gray-500">{label}</span>
      <span className={mono ? 'mono text-gray-200' : 'text-gray-200'}>{value}</span>
    </div>
  );
}

function Pill({ children, cls = 'bg-surface-3 text-gray-300', title }) {
  return <span title={title} className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider ${cls}`}>{children}</span>;
}

/* ─────────────────────────────────────────────────────────────────────── */
/*                             Trade history                                */
/* ─────────────────────────────────────────────────────────────────────── */

function HistoryTable({ trades, onDownload }) {
  const sorted = [...trades].sort((a, b) => {
    if (a.trading_date !== b.trading_date) return a.trading_date < b.trading_date ? 1 : -1;
    return (b.id || 0) - (a.id || 0);
  });
  const totals = useMemo(() => {
    let wins = 0, losses = 0, net = 0, spot = 0;
    for (const t of trades) {
      if (t.result === 'WIN') wins++;
      else if (t.result === 'LOSS') losses++;
      net += Number(t.net_pnl_inr || 0);
      spot += Number(t.gross_spot_points || 0);
    }
    return { wins, losses, net, spot, total: trades.length };
  }, [trades]);

  return (
    <div className="card !p-3">
      <div className="flex items-center gap-2 mb-2 flex-wrap">
        <Activity className="w-3.5 h-3.5 text-brand-300" />
        <span className="text-[12px] font-bold text-white">Trade ledger — last 30 days</span>
        <Pill cls="bg-surface-3 text-gray-300">{totals.total} trades</Pill>
        <Pill cls="bg-emerald-500/15 text-emerald-300">{totals.wins} WIN</Pill>
        <Pill cls="bg-red-500/15 text-red-300">{totals.losses} LOSS</Pill>
        <span className={`ml-1 mono text-[11px] font-bold ${totals.net > 0 ? 'text-emerald-300' : totals.net < 0 ? 'text-red-300' : 'text-gray-400'}`}>
          Net {fmtInr(totals.net)} · spot {totals.spot >= 0 ? '+' : ''}{fmt(totals.spot)} pts
        </span>
        <button onClick={onDownload} disabled={!trades.length}
                className="btn-secondary !py-0.5 !px-2 text-[10px] ml-auto">
          <Download className="w-3 h-3 inline mr-1" />CSV
        </button>
      </div>
      {sorted.length === 0 ? (
        <div className="text-[11px] text-gray-500 italic">No trades yet. Sessions that skipped or had no breakout are in the audit table below.</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-[11px]">
            <thead className="text-[9.5px] uppercase tracking-wider text-gray-500">
              <tr className="border-b border-surface-3">
                <th className="text-left px-1.5 py-1">Date</th>
                <th className="text-left px-1.5 py-1">Idx</th>
                <th className="text-left px-1.5 py-1">Mode</th>
                <th className="text-left px-1.5 py-1">Sym</th>
                <th className="text-right px-1.5 py-1" title="09:19 OI-bias score at entry decision">Score@09:19</th>
                <th className="text-right px-1.5 py-1">Qty</th>
                <th className="text-right px-1.5 py-1">Entry</th>
                <th className="text-right px-1.5 py-1">Exit</th>
                <th className="text-right px-1.5 py-1">Spot pts</th>
                <th className="text-right px-1.5 py-1">Net ₹</th>
                <th className="text-left px-1.5 py-1">Result</th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((t) => (
                <tr key={t.id} className="border-b border-surface-3/50">
                  <td className="mono text-gray-400 px-1.5 py-1">{t.trading_date}</td>
                  <td className="mono text-gray-300 px-1.5 py-1">{t.index}</td>
                  <td className="px-1.5 py-1">
                    <Pill cls={t.mode === 'live' ? 'bg-red-500/15 text-red-300' : 'bg-brand-500/15 text-brand-300'}>{t.mode}</Pill>
                  </td>
                  <td className="mono text-gray-100 px-1.5 py-1">
                    <span className={t.direction === 'CE' ? 'text-emerald-300' : 'text-red-300'}>{t.direction}</span>
                    {' '}{t.tradingsymbol}
                  </td>
                  <td className={`mono text-right px-1.5 py-1 ${(t.score_close || 0) > 0 ? 'text-emerald-300' : (t.score_close || 0) < 0 ? 'text-red-300' : 'text-gray-400'}`}
                      title="Bias tape score at 09:19 — the signal that chose this direction">
                    {t.score_close != null ? ((t.score_close > 0 ? '+' : '') + fmt(t.score_close, 1)) : '—'}
                  </td>
                  <td className="mono text-right text-gray-300 px-1.5 py-1">{fmtInt(t.qty)}</td>
                  <td className="mono text-right text-gray-200 px-1.5 py-1">{fmt(t.entry_fill_price)}</td>
                  <td className="mono text-right text-gray-200 px-1.5 py-1">{fmt(t.exit_fill_price)}</td>
                  <td className={`mono text-right px-1.5 py-1 ${(t.gross_spot_points || 0) > 0 ? 'text-emerald-300' : (t.gross_spot_points || 0) < 0 ? 'text-red-300' : 'text-gray-400'}`}>
                    {t.gross_spot_points != null ? (t.gross_spot_points > 0 ? '+' : '') + fmt(t.gross_spot_points) : '—'}
                  </td>
                  <td className={`mono text-right px-1.5 py-1 font-bold ${(t.net_pnl_inr || 0) > 0 ? 'text-emerald-300' : (t.net_pnl_inr || 0) < 0 ? 'text-red-300' : 'text-gray-400'}`}>
                    {t.net_pnl_inr != null ? fmtInr(t.net_pnl_inr) : '—'}
                  </td>
                  <td className="px-1.5 py-1">
                    <Pill cls={
                      t.result === 'WIN'  ? 'bg-emerald-500/15 text-emerald-300' :
                      t.result === 'LOSS' ? 'bg-red-500/15 text-red-300' :
                      t.state === 'OPEN'  ? 'bg-brand-500/15 text-brand-300' :
                      'bg-surface-3 text-gray-400'
                    }>
                      {t.result || t.state}
                    </Pill>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────── */
/*                        Sessions audit (includes skips)                   */
/* ─────────────────────────────────────────────────────────────────────── */

function SessionsTable({ sessions }) {
  const [showAll, setShowAll] = useState(false);
  const rows = showAll ? sessions : sessions.slice(0, 30);
  return (
    <div className="card !p-3">
      <div className="flex items-center gap-2 mb-2">
        <ChevronRight className="w-3.5 h-3.5 text-gray-400" />
        <span className="text-[12px] font-bold text-white">Session audit — every day the engine saw</span>
        <Pill cls="bg-surface-3 text-gray-300">{sessions.length} sessions</Pill>
        {sessions.length > 30 && (
          <button onClick={() => setShowAll((v) => !v)}
            className="ml-auto btn-secondary !py-0.5 !px-2 text-[10px]">
            {showAll ? 'collapse' : `show all ${sessions.length}`}
          </button>
        )}
      </div>
      {rows.length === 0 ? (
        <div className="text-[11px] text-gray-500 italic">No sessions yet.</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-[11px]">
            <thead className="text-[9.5px] uppercase tracking-wider text-gray-500">
              <tr className="border-b border-surface-3">
                <th className="text-left px-1.5 py-1">Date</th>
                <th className="text-left px-1.5 py-1">Idx</th>
                <th className="text-left px-1.5 py-1">Outcome</th>
                <th className="text-right px-1.5 py-1">Gap</th>
                <th className="text-right px-1.5 py-1">Score</th>
                <th className="text-right px-1.5 py-1">ORH</th>
                <th className="text-right px-1.5 py-1">ORL</th>
                <th className="text-left px-1.5 py-1">Dir</th>
                <th className="text-right px-1.5 py-1">Break @</th>
                <th className="text-left px-1.5 py-1">Note</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-b border-surface-3/50">
                  <td className="mono text-gray-400 px-1.5 py-1">{r.trading_date}</td>
                  <td className="mono text-gray-300 px-1.5 py-1">{r.index}</td>
                  <td className="px-1.5 py-1">
                    <Pill cls={STATE_COLOR[r.outcome || r.state] || STATE_COLOR.WAIT_FOR_SESSION}>
                      {(r.outcome || r.state || '').replace(/_/g, ' ')}
                    </Pill>
                  </td>
                  <td className={`mono text-right px-1.5 py-1 ${(r.gap_points || 0) > 0 ? 'text-emerald-300' : (r.gap_points || 0) < 0 ? 'text-red-300' : 'text-gray-400'}`}>
                    {r.gap_points != null ? ((r.gap_points > 0 ? '+' : '') + fmt(r.gap_points)) : '—'}
                  </td>
                  <td className={`mono text-right px-1.5 py-1 ${(r.score_close || 0) > 0 ? 'text-emerald-300' : (r.score_close || 0) < 0 ? 'text-red-300' : 'text-gray-400'}`}>
                    {r.score_close != null ? ((r.score_close > 0 ? '+' : '') + fmt(r.score_close, 1)) : '—'}
                  </td>
                  <td className="mono text-right text-emerald-300/80 px-1.5 py-1">{fmt(r.orh)}</td>
                  <td className="mono text-right text-red-300/80 px-1.5 py-1">{fmt(r.orl)}</td>
                  <td className={`px-1.5 py-1 mono ${r.direction === 'CE' ? 'text-emerald-300' : r.direction === 'PE' ? 'text-red-300' : 'text-gray-500'}`}>
                    {r.direction || '—'}
                  </td>
                  <td className="mono text-right text-amber-300/80 px-1.5 py-1">
                    {r.breakout_spot != null ? `${hhmm(r.breakout_minute)} ${fmt(r.breakout_spot)}` : '—'}
                  </td>
                  <td className="text-[10.5px] text-gray-500 px-1.5 py-1 max-w-[220px] truncate" title={r.note || ''}>
                    {r.note || ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────── */
/*                            Config modal                                  */
/* ─────────────────────────────────────────────────────────────────────── */

function ConfigModal({ cfg, setCfg, onSave, onCancel }) {
  const setRoot = (k, v) => setCfg((c) => ({ ...c, [k]: v }));
  const setIx = (ix, k, v) => setCfg((c) => ({
    ...c, indices: { ...c.indices, [ix]: { ...c.indices[ix], [k]: v } },
  }));
  const setIxRisk = (ix, which, patch) => setCfg((c) => ({
    ...c,
    indices: { ...c.indices, [ix]: {
      ...c.indices[ix],
      [which]: { ...(c.indices[ix]?.[which] || {}), ...patch },
    }},
  }));
  return (
    <div className="fixed inset-0 z-40 bg-black/60 flex items-start justify-center p-6 overflow-y-auto">
      <div className="w-full max-w-5xl card !p-4 space-y-4">
        <div className="flex items-center gap-2">
          <SettingsIcon className="w-4 h-4 text-brand-300" />
          <div className="text-[13px] font-black text-white">Gap + Score + ORB · configuration</div>
          <div className="text-[10px] text-gray-500 ml-2">
            Each index is independent. "live" places broker orders only if the app's trading gates are open and the kill switch is off.
            SL / TGT are OFF by default per spec — enable per index if you want them.
          </div>
          <button onClick={onCancel} className="ml-auto btn-secondary !py-1 !px-2 text-[11px]">×</button>
        </div>

        <div className="flex items-center gap-4 flex-wrap">
          <label className="flex items-center gap-2 text-[11px] text-gray-300 cursor-pointer">
            <input type="checkbox" checked={!!cfg.running} onChange={(e) => setRoot('running', e.target.checked)}
                   className="accent-brand-500 w-3 h-3" />
            Desk running
          </label>
          <label className="flex items-center gap-2 text-[11px] text-gray-300 cursor-pointer" title="If today's 09:15–09:19 bars aren't in market_store yet, pull them from Zerodha instead of marking INVALID_OPENING_RANGE.">
            <input type="checkbox" checked={cfg.allow_live_bar_fallback !== false}
                   onChange={(e) => setRoot('allow_live_bar_fallback', e.target.checked)}
                   className="accent-brand-500 w-3 h-3" />
            Allow broker fallback for live bars
          </label>
        </div>

        <div className="grid gap-3 md:grid-cols-3">
          {INDICES.map((ix) => {
            const v = cfg.indices[ix] || {};
            const itms = ix === 'NIFTY' ? [0, 50, 100, 150, 200]
                       : [0, 100, 200, 300];
            const sl = v.stop_loss || { enabled: false, unit: 'premium_pct', value: 30 };
            const tg = v.target    || { enabled: false, unit: 'premium_pct', value: 50 };
            return (
              <div key={ix} className="rounded border border-surface-3 bg-surface-2/40 p-2.5 space-y-1.5">
                <div className="flex items-center gap-2">
                  <span className="text-[12px] font-bold text-white">{ix}</span>
                  <label className="text-[10px] text-gray-400 flex items-center gap-1 ml-auto cursor-pointer">
                    <input type="checkbox" checked={!!v.enabled} onChange={(e) => setIx(ix, 'enabled', e.target.checked)}
                           className="accent-brand-500 w-3 h-3" />
                    enabled
                  </label>
                </div>

                <SubHead>MODE</SubHead>
                <Row label="Execution">
                  <select value={v.mode || 'paper'} onChange={(e) => setIx(ix, 'mode', e.target.value)}
                          className="bg-surface-1 border border-surface-3 rounded text-[11px] px-1.5 py-0.5 text-gray-200">
                    <option value="paper">paper</option>
                    <option value="live">live</option>
                  </select>
                </Row>
                <Row label="Product">
                  <select value={v.product || 'option'} onChange={(e) => setIx(ix, 'product', e.target.value)}
                          className="bg-surface-1 border border-surface-3 rounded text-[11px] px-1.5 py-0.5 text-gray-200">
                    <option value="option">option (CE/PE)</option>
                    <option value="future">future (long/short)</option>
                  </select>
                </Row>
                <Row label="Lots">
                  <input type="number" min={1} max={50} value={v.lots || 1}
                         onChange={(e) => setIx(ix, 'lots', Number(e.target.value))}
                         className="bg-surface-1 border border-surface-3 rounded text-[11px] px-1.5 py-0.5 w-16 mono text-right text-gray-200" />
                </Row>
                {v.product === 'option' && (
                  <>
                    <Row label="Strike">
                      <select value={v.itm_points || 0} onChange={(e) => setIx(ix, 'itm_points', Number(e.target.value))}
                              className="bg-surface-1 border border-surface-3 rounded text-[11px] px-1.5 py-0.5 text-gray-200">
                        {itms.map((n) => <option key={n} value={n}>{n === 0 ? 'ATM' : `ITM ${n}`}</option>)}
                      </select>
                    </Row>
                    <Row label="Expiry">
                      <select value={v.expiry_kind || 'weekly'} onChange={(e) => setIx(ix, 'expiry_kind', e.target.value)}
                              className="bg-surface-1 border border-surface-3 rounded text-[11px] px-1.5 py-0.5 text-gray-200">
                        <option value="weekly">weekly</option>
                        <option value="monthly">monthly</option>
                      </select>
                    </Row>
                  </>
                )}

                <SubHead>DIRECTION</SubHead>
                <Row label="Long (score > 0)">
                  <Toggle on={v.long_enabled !== false}
                          onChange={(on) => setIx(ix, 'long_enabled', on)} />
                </Row>
                <Row label="Short (score < 0)">
                  <Toggle on={v.short_enabled !== false}
                          onChange={(on) => setIx(ix, 'short_enabled', on)} />
                </Row>
                <Row label="Flat gap">
                  <select value={v.flat_gap_policy || 'skip'} onChange={(e) => setIx(ix, 'flat_gap_policy', e.target.value)}
                          className="bg-surface-1 border border-surface-3 rounded text-[11px] px-1.5 py-0.5 text-gray-200">
                    <option value="skip">skip (per spec)</option>
                    <option value="trade">trade anyway</option>
                  </select>
                </Row>

                <SubHead>EXIT (premium — not index pts)</SubHead>
                <Row label="Stop loss">
                  <div className="flex items-center gap-1">
                    <Toggle on={!!sl.enabled} onChange={(on) => setIxRisk(ix, 'stop_loss', { enabled: on })} />
                    <input type="number" min={0} step={0.5} value={sl.value || 30}
                           onChange={(e) => setIxRisk(ix, 'stop_loss', { value: Number(e.target.value) })}
                           disabled={!sl.enabled}
                           className="bg-surface-1 border border-surface-3 rounded text-[11px] px-1 py-0.5 w-14 mono text-right text-gray-200 disabled:opacity-40" />
                    <select value={sl.unit || 'premium_pct'}
                            onChange={(e) => setIxRisk(ix, 'stop_loss', { unit: e.target.value })}
                            disabled={!sl.enabled}
                            className="bg-surface-1 border border-surface-3 rounded text-[10px] px-1 py-0.5 text-gray-200 disabled:opacity-40">
                      <option value="premium_pct">%</option>
                      <option value="premium_pts">pts</option>
                    </select>
                  </div>
                </Row>
                <Row label="Target">
                  <div className="flex items-center gap-1">
                    <Toggle on={!!tg.enabled} onChange={(on) => setIxRisk(ix, 'target', { enabled: on })} />
                    <input type="number" min={0} step={0.5} value={tg.value || 50}
                           onChange={(e) => setIxRisk(ix, 'target', { value: Number(e.target.value) })}
                           disabled={!tg.enabled}
                           className="bg-surface-1 border border-surface-3 rounded text-[11px] px-1 py-0.5 w-14 mono text-right text-gray-200 disabled:opacity-40" />
                    <select value={tg.unit || 'premium_pct'}
                            onChange={(e) => setIxRisk(ix, 'target', { unit: e.target.value })}
                            disabled={!tg.enabled}
                            className="bg-surface-1 border border-surface-3 rounded text-[10px] px-1 py-0.5 text-gray-200 disabled:opacity-40">
                      <option value="premium_pct">%</option>
                      <option value="premium_pts">pts</option>
                    </select>
                  </div>
                </Row>
                <Row label="Max hold (min)" hint="0 = no max hold — exit only at 15:15 / SL / TGT">
                  <input type="number" min={0} max={360} value={v.max_hold_min || 0}
                         onChange={(e) => setIx(ix, 'max_hold_min', Number(e.target.value))}
                         className="bg-surface-1 border border-surface-3 rounded text-[11px] px-1.5 py-0.5 w-16 mono text-right text-gray-200" />
                </Row>

                <SubHead>COSTS (₹ per unit)</SubHead>
                <Row label="Brokerage">
                  <input type="number" min={0} step={0.5} value={v.cost_per_unit_inr ?? 1.5}
                         onChange={(e) => setIx(ix, 'cost_per_unit_inr', Number(e.target.value))}
                         className="bg-surface-1 border border-surface-3 rounded text-[11px] px-1.5 py-0.5 w-16 mono text-right text-gray-200" />
                </Row>
                <Row label="Slippage">
                  <input type="number" min={0} step={0.5} value={v.slippage_inr ?? 0.5}
                         onChange={(e) => setIx(ix, 'slippage_inr', Number(e.target.value))}
                         className="bg-surface-1 border border-surface-3 rounded text-[11px] px-1.5 py-0.5 w-16 mono text-right text-gray-200" />
                </Row>
              </div>
            );
          })}
        </div>

        <div className="rounded border border-surface-3 bg-surface-2/40 p-2.5 space-y-2">
          <SubHead>TIMING (shared across indices)</SubHead>
          <div className="grid gap-2 sm:grid-cols-3 text-[11px] text-gray-300">
            <Row label="Entry starts" hint="first minute a breakout order may fire (spec: 09:20)">
              <TimeField mm={cfg.entry_start_min || 560}
                         onChange={(mm) => setRoot('entry_start_min', mm)} />
            </Row>
            <Row label="No new entries after" hint="latest minute a new entry is allowed (spec: 14:50)">
              <TimeField mm={cfg.entry_cutoff_min || 890}
                         onChange={(mm) => setRoot('entry_cutoff_min', mm)} />
            </Row>
            <Row label="Mandatory square-off" hint="open positions are closed (spec: 15:15)">
              <TimeField mm={cfg.squareoff_min || 915}
                         onChange={(mm) => setRoot('squareoff_min', mm)} />
            </Row>
          </div>
          <div className="text-[9.5px] text-gray-500">
            OR window (09:15–09:19) and score read (09:19) are fixed by spec v1.0.
          </div>
        </div>

        <div className="flex items-center gap-2 pt-2 border-t border-surface-3">
          <button onClick={onCancel} className="btn-secondary !py-1 !px-3 text-[11px]">cancel</button>
          <button onClick={onSave} className="btn-primary !py-1 !px-3 text-[11px] ml-auto">
            <CheckCircle2 className="w-3 h-3 inline mr-1" />save
          </button>
        </div>
      </div>
    </div>
  );
}

function SubHead({ children }) {
  return (
    <div className="text-[9.5px] uppercase tracking-[0.18em] text-brand-300/70 font-bold pt-1 border-t border-surface-3/50">
      {children}
    </div>
  );
}

function Toggle({ on, onChange }) {
  return (
    <button type="button" onClick={() => onChange(!on)}
            className={`px-1.5 py-0.5 rounded border text-[9.5px] font-bold uppercase tracking-wider ${on
              ? 'bg-emerald-500/20 text-emerald-200 border-emerald-500/40'
              : 'bg-surface-3 text-gray-500 border-surface-3'}`}>
      {on ? 'ON' : 'OFF'}
    </button>
  );
}

function TimeField({ mm, onChange }) {
  const v = typeof mm === 'number' ? mm : 0;
  const h = String(Math.floor(v / 60)).padStart(2, '0');
  const m = String(v % 60).padStart(2, '0');
  return (
    <input type="time" value={`${h}:${m}`}
           onChange={(e) => {
             const [hh, mm2] = e.target.value.split(':').map(Number);
             if (Number.isFinite(hh) && Number.isFinite(mm2)) {
               onChange(hh * 60 + mm2);
             }
           }}
           className="bg-surface-1 border border-surface-3 rounded text-[11px] px-1.5 py-0.5 mono text-gray-200" />
  );
}

function Row({ label, hint, children }) {
  return (
    <label className="flex items-center justify-between gap-2 text-[11px] text-gray-300">
      <span className="text-[10px] uppercase tracking-wider text-gray-500" title={hint || ''}>{label}</span>
      {children}
    </label>
  );
}

/* ─────────────────────────────────────────────────────────────────────── */
/*                                Backtest                                  */
/* ─────────────────────────────────────────────────────────────────────── */

function BacktestPanel() {
  const toast = useToast();
  const [start, setStart] = useState(() => {
    const d = new Date(); d.setMonth(d.getMonth() - 3);
    return d.toISOString().slice(0, 10);
  });
  const [end, setEnd] = useState(() => new Date().toISOString().slice(0, 10));
  const [selectedIndices, setSelectedIndices] = useState(['NIFTY', 'SENSEX']);
  const [product, setProduct] = useState('option');
  const [itmPoints, setItmPoints] = useState(0);
  const [lots, setLots] = useState(1);
  const [flatPolicy, setFlatPolicy] = useState('skip');
  const [costPerUnit, setCostPerUnit] = useState(1.5);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState(null);

  const run = useCallback(async () => {
    setRunning(true); setResult(null);
    try {
      const per_index = {};
      for (const ix of selectedIndices) {
        per_index[ix] = { product, itm_points: itmPoints, lots, flat_gap_policy: flatPolicy };
      }
      const r = await api.gsoBacktest({
        start, end,
        indices: selectedIndices,
        per_index,
        cost_per_unit_inr: costPerUnit,
      });
      if (r?.status === 'error') { toast.error(r.message || 'backtest failed'); return; }
      setResult(r?.result || null);
      toast.success(`Backtest done · ${r?.result?.summary?.trades || 0} trades`);
    } catch (e) {
      toast.error(String(e?.message || e));
    } finally { setRunning(false); }
  }, [start, end, selectedIndices, product, itmPoints, lots, flatPolicy, costPerUnit, toast]);

  const toggleIndex = (ix) => {
    setSelectedIndices((prev) => prev.includes(ix)
      ? prev.filter((x) => x !== ix)
      : [...prev, ix]);
  };

  const downloadCSV = () => {
    if (!result?.trades?.length) return;
    const cols = ['trading_date','index','direction','product','lots','qty','tradingsymbol','strike','expiry',
                  'orh','orl','gap_regime','score_close','breakout_minute','breakout_spot',
                  'entry_minute','entry_spot','exit_minute','exit_spot',
                  'entry_leg_price','exit_leg_price',
                  'gross_spot_points','gross_leg_pts','gross_pnl_inr','charges_inr','net_pnl_inr','result','leg_source'];
    const esc = (v) => {
      if (v == null) return '';
      const s = String(v);
      return /[,"\n]/.test(s) ? `"${s.replace(/"/g,'""')}"` : s;
    };
    const lines = [cols.join(',')];
    for (const r of result.trades) lines.push(cols.map(c => esc(r[c])).join(','));
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `gso-backtest-${start}-to-${end}.csv`; a.click();
    URL.revokeObjectURL(url);
  };

  const s = result?.summary;

  return (
    <div className="card !p-3 space-y-3">
      <div className="flex items-center gap-2 flex-wrap">
        <Play className="w-3.5 h-3.5 text-brand-300" />
        <span className="text-[12px] font-bold text-white">Backtest — replay the engine over history</span>
        <span className="text-[10px] text-gray-500">
          uses market_store spot bars (and options for premium P&L); no look-ahead
        </span>
      </div>

      {/* controls */}
      <div className="grid gap-2 md:grid-cols-4 text-[11px]">
        <label className="flex flex-col gap-0.5">
          <span className="text-[9.5px] uppercase tracking-wider text-gray-500">Start date</span>
          <input type="date" value={start} onChange={(e) => setStart(e.target.value)}
                 className="bg-surface-1 border border-surface-3 rounded px-2 py-1 mono text-gray-200" />
        </label>
        <label className="flex flex-col gap-0.5">
          <span className="text-[9.5px] uppercase tracking-wider text-gray-500">End date</span>
          <input type="date" value={end} onChange={(e) => setEnd(e.target.value)}
                 className="bg-surface-1 border border-surface-3 rounded px-2 py-1 mono text-gray-200" />
        </label>
        <div className="flex flex-col gap-0.5">
          <span className="text-[9.5px] uppercase tracking-wider text-gray-500">Indices</span>
          <div className="flex gap-1 flex-wrap">
            {INDICES.map((ix) => (
              <button key={ix} onClick={() => toggleIndex(ix)}
                      className={`px-2 py-1 rounded border text-[10.5px] ${selectedIndices.includes(ix)
                        ? 'bg-brand-500/20 text-brand-200 border-brand-500/60'
                        : 'bg-surface-1 text-gray-500 border-surface-3'}`}>
                {ix}
              </button>
            ))}
          </div>
        </div>
        <label className="flex flex-col gap-0.5">
          <span className="text-[9.5px] uppercase tracking-wider text-gray-500">Product</span>
          <select value={product} onChange={(e) => setProduct(e.target.value)}
                  className="bg-surface-1 border border-surface-3 rounded px-2 py-1 text-gray-200">
            <option value="option">Option (CE/PE)</option>
            <option value="future">Future (spot proxy)</option>
          </select>
        </label>
      </div>

      <div className="grid gap-2 md:grid-cols-4 text-[11px]">
        {product === 'option' && (
          <label className="flex flex-col gap-0.5">
            <span className="text-[9.5px] uppercase tracking-wider text-gray-500">ITM pts (from ATM)</span>
            <input type="number" min={0} max={300} step={50} value={itmPoints}
                   onChange={(e) => setItmPoints(Number(e.target.value))}
                   className="bg-surface-1 border border-surface-3 rounded px-2 py-1 mono text-gray-200" />
          </label>
        )}
        <label className="flex flex-col gap-0.5">
          <span className="text-[9.5px] uppercase tracking-wider text-gray-500">Lots</span>
          <input type="number" min={1} max={50} value={lots}
                 onChange={(e) => setLots(Number(e.target.value))}
                 className="bg-surface-1 border border-surface-3 rounded px-2 py-1 mono text-gray-200" />
        </label>
        <label className="flex flex-col gap-0.5">
          <span className="text-[9.5px] uppercase tracking-wider text-gray-500">Flat gap</span>
          <select value={flatPolicy} onChange={(e) => setFlatPolicy(e.target.value)}
                  className="bg-surface-1 border border-surface-3 rounded px-2 py-1 text-gray-200">
            <option value="skip">skip (per spec)</option>
            <option value="trade">trade anyway</option>
          </select>
        </label>
        <label className="flex flex-col gap-0.5">
          <span className="text-[9.5px] uppercase tracking-wider text-gray-500">Cost per unit (₹)</span>
          <input type="number" min={0} step={0.5} value={costPerUnit}
                 onChange={(e) => setCostPerUnit(Number(e.target.value))}
                 className="bg-surface-1 border border-surface-3 rounded px-2 py-1 mono text-gray-200" />
        </label>
      </div>

      <div className="flex items-center gap-2">
        <button onClick={run} disabled={running || !selectedIndices.length}
                className="btn-primary !py-1.5 !px-4 text-[11.5px]">
          {running ? <><Loader2 className="w-3.5 h-3.5 inline mr-1 animate-spin" />Running…</>
                   : <><Play className="w-3.5 h-3.5 inline mr-1" />Run backtest</>}
        </button>
        {result && (
          <button onClick={downloadCSV} className="btn-secondary !py-1.5 !px-3 text-[11px]">
            <Download className="w-3 h-3 inline mr-1" />CSV
          </button>
        )}
      </div>

      {/* results */}
      {s && (
        <>
          <div className="grid gap-2 md:grid-cols-6 pt-2 border-t border-surface-3">
            <KPI label="Trades" value={s.trades} />
            <KPI label="Wins" value={s.wins} tone="emerald" />
            <KPI label="Losses" value={s.losses} tone="red" />
            <KPI label="Win rate" value={`${s.win_rate_pct}%`}
                 tone={s.win_rate_pct >= 60 ? 'emerald' : s.win_rate_pct <= 40 ? 'red' : 'amber'} />
            <KPI label="Net ₹"
                 value={fmtInr(s.net_pnl_inr)}
                 tone={s.net_pnl_inr > 0 ? 'emerald' : s.net_pnl_inr < 0 ? 'red' : 'gray'} />
            <KPI label="Profit factor"
                 value={s.profit_factor == null ? '—' : (isFinite(s.profit_factor) ? s.profit_factor : '∞')} />
          </div>

          <div className="grid gap-2 md:grid-cols-4 text-[10.5px]">
            <KPI label="Spot pts" value={`${s.gross_spot_points >= 0 ? '+' : ''}${fmt(s.gross_spot_points, 1)}`}
                 tone={s.gross_spot_points > 0 ? 'emerald' : s.gross_spot_points < 0 ? 'red' : 'gray'} />
            <KPI label="Gross ₹" value={fmtInr(s.gross_pnl_inr)} />
            <KPI label="Charges ₹" value={fmtInr(s.charges_inr)} tone="gray" />
            <KPI label="Sessions" value={s.sessions} />
          </div>

          {/* per-index */}
          {s.per_index && Object.keys(s.per_index).length > 0 && (
            <div className="rounded border border-surface-3 bg-surface-2/30 p-2">
              <div className="text-[10px] uppercase tracking-wider text-gray-500 mb-1">Per index</div>
              <div className="grid gap-1 text-[11px]">
                {Object.entries(s.per_index).map(([ix, r]) => (
                  <div key={ix} className="flex items-center gap-3">
                    <span className="mono font-bold text-gray-200 w-20">{ix}</span>
                    <span className="text-gray-400">{r.trades} trades</span>
                    <span className="text-emerald-300">{r.wins} W</span>
                    <span className="text-red-300">{r.losses} L</span>
                    <span className="text-gray-400">{r.win_rate_pct}%</span>
                    <span className={`mono ml-auto ${r.spot_pts > 0 ? 'text-emerald-300' : r.spot_pts < 0 ? 'text-red-300' : 'text-gray-400'}`}>
                      {r.spot_pts >= 0 ? '+' : ''}{r.spot_pts} pts
                    </span>
                    <span className={`mono w-24 text-right font-bold ${r.net_inr > 0 ? 'text-emerald-300' : r.net_inr < 0 ? 'text-red-300' : 'text-gray-400'}`}>
                      {fmtInr(r.net_inr)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* outcome breakdown */}
          {s.sessions_by_outcome && (
            <div className="flex flex-wrap gap-1">
              {Object.entries(s.sessions_by_outcome).sort().map(([k, v]) => (
                <Pill key={k} cls={STATE_COLOR[k] || 'bg-surface-3 text-gray-400'}>
                  {k.replace(/_/g, ' ')} · {v}
                </Pill>
              ))}
            </div>
          )}

          {/* session audit — every day with its outcome + why */}
          {result.sessions?.length > 0 && (
            <details className="mt-2">
              <summary className="cursor-pointer text-[10.5px] text-gray-400 hover:text-gray-200">
                Session audit ({result.sessions.length} rows — includes skips/invalids with their reason)
              </summary>
              <div className="overflow-x-auto max-h-80 overflow-y-auto mt-1">
                <table className="w-full text-[10.5px]">
                  <thead className="text-[9.5px] uppercase tracking-wider text-gray-500 sticky top-0 bg-surface-1">
                    <tr className="border-b border-surface-3">
                      <th className="text-left px-1.5 py-1">Date</th>
                      <th className="text-left px-1.5 py-1">Idx</th>
                      <th className="text-left px-1.5 py-1">Outcome</th>
                      <th className="text-right px-1.5 py-1">PrevCl</th>
                      <th className="text-right px-1.5 py-1">Open</th>
                      <th className="text-right px-1.5 py-1">Gap</th>
                      <th className="text-right px-1.5 py-1">Score</th>
                      <th className="text-right px-1.5 py-1">ORH</th>
                      <th className="text-right px-1.5 py-1">ORL</th>
                      <th className="text-left px-1.5 py-1">Note</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.sessions.map((r, i) => (
                      <tr key={i} className="border-b border-surface-3/50">
                        <td className="mono text-gray-400 px-1.5 py-0.5">{r.trading_date}</td>
                        <td className="mono text-gray-300 px-1.5 py-0.5">{r.index}</td>
                        <td className="px-1.5 py-0.5">
                          <Pill cls={STATE_COLOR[r.outcome || r.state] || 'bg-surface-3 text-gray-400'}>
                            {(r.outcome || r.state || '').replace(/_/g, ' ')}
                          </Pill>
                        </td>
                        <td className="mono text-right text-gray-500 px-1.5 py-0.5">{fmt(r.prev_close, 1)}</td>
                        <td className="mono text-right text-gray-500 px-1.5 py-0.5">{fmt(r.today_open, 1)}</td>
                        <td className={`mono text-right px-1.5 py-0.5 ${(r.gap_points || 0) > 0 ? 'text-emerald-300/80' : (r.gap_points || 0) < 0 ? 'text-red-300/80' : 'text-gray-500'}`}>
                          {r.gap_points != null ? ((r.gap_points > 0 ? '+' : '') + fmt(r.gap_points, 1)) : '—'}
                        </td>
                        <td className={`mono text-right px-1.5 py-0.5 ${(r.score_close || 0) > 0 ? 'text-emerald-300/80' : (r.score_close || 0) < 0 ? 'text-red-300/80' : 'text-gray-500'}`}>
                          {r.score_close != null ? ((r.score_close > 0 ? '+' : '') + fmt(r.score_close, 1)) : '—'}
                        </td>
                        <td className="mono text-right text-emerald-300/70 px-1.5 py-0.5">{fmt(r.orh, 1)}</td>
                        <td className="mono text-right text-red-300/70 px-1.5 py-0.5">{fmt(r.orl, 1)}</td>
                        <td className="text-[10px] text-gray-500 px-1.5 py-0.5 max-w-[260px] truncate" title={r.note || ''}>
                          {r.note || ''}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          )}

          {/* trade rows */}
          {result.trades?.length > 0 && (
            <div className="overflow-x-auto max-h-96 overflow-y-auto">
              <table className="w-full text-[10.5px]">
                <thead className="text-[9.5px] uppercase tracking-wider text-gray-500 sticky top-0 bg-surface-1">
                  <tr className="border-b border-surface-3">
                    <th className="text-left px-1.5 py-1">Date</th>
                    <th className="text-left px-1.5 py-1">Idx</th>
                    <th className="text-left px-1.5 py-1">Dir</th>
                    <th className="text-right px-1.5 py-1" title="Bias tape score at 09:19 — the direction-deciding value">Score@09:19</th>
                    <th className="text-left px-1.5 py-1">Sym</th>
                    <th className="text-right px-1.5 py-1">Break @</th>
                    <th className="text-right px-1.5 py-1">Entry/Exit (leg)</th>
                    <th className="text-right px-1.5 py-1">Spot pts</th>
                    <th className="text-right px-1.5 py-1">Net ₹</th>
                    <th className="text-left px-1.5 py-1">Result</th>
                  </tr>
                </thead>
                <tbody>
                  {result.trades.map((t, i) => (
                    <tr key={i} className="border-b border-surface-3/50">
                      <td className="mono text-gray-400 px-1.5 py-0.5">{t.trading_date}</td>
                      <td className="mono text-gray-300 px-1.5 py-0.5">{t.index}</td>
                      <td className={`mono px-1.5 py-0.5 ${t.direction === 'CE' ? 'text-emerald-300' : 'text-red-300'}`}>{t.direction}</td>
                      <td className={`mono text-right px-1.5 py-0.5 ${(t.score_close || 0) > 0 ? 'text-emerald-300' : (t.score_close || 0) < 0 ? 'text-red-300' : 'text-gray-500'}`}>
                        {t.score_close != null ? ((t.score_close > 0 ? '+' : '') + fmt(t.score_close, 1)) : '—'}
                      </td>
                      <td className="mono text-gray-300 px-1.5 py-0.5 truncate max-w-[180px]" title={t.tradingsymbol || ''}>
                        {t.tradingsymbol || `${t.index}-FUT`}
                      </td>
                      <td className="mono text-right text-amber-300/80 px-1.5 py-0.5">
                        {hhmm(t.breakout_minute)} {fmt(t.breakout_spot, 1)}
                      </td>
                      <td className="mono text-right text-gray-300 px-1.5 py-0.5">
                        {t.entry_leg_price != null ? `${fmt(t.entry_leg_price, 2)} → ${fmt(t.exit_leg_price, 2)}` : '—'}
                      </td>
                      <td className={`mono text-right px-1.5 py-0.5 ${(t.gross_spot_points || 0) > 0 ? 'text-emerald-300' : (t.gross_spot_points || 0) < 0 ? 'text-red-300' : 'text-gray-500'}`}>
                        {t.gross_spot_points != null ? ((t.gross_spot_points > 0 ? '+' : '') + fmt(t.gross_spot_points, 1)) : '—'}
                      </td>
                      <td className={`mono text-right px-1.5 py-0.5 font-bold ${(t.net_pnl_inr || 0) > 0 ? 'text-emerald-300' : (t.net_pnl_inr || 0) < 0 ? 'text-red-300' : 'text-gray-500'}`}>
                        {t.net_pnl_inr != null ? fmtInr(t.net_pnl_inr) : '—'}
                      </td>
                      <td className="px-1.5 py-0.5">
                        <Pill cls={t.result === 'WIN' ? 'bg-emerald-500/15 text-emerald-300'
                               : t.result === 'LOSS' ? 'bg-red-500/15 text-red-300'
                               : 'bg-surface-3 text-gray-400'}>
                          {t.result}
                        </Pill>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="text-[10px] text-gray-500 leading-snug">
            Backtest limitations: no bid-ask spread, no latency, no RMS rejections. Spot points are the audit column; the
            actual P&L is the option leg (or spot-proxy for futures). "leg_source = market_store" means the option's premium
            came from parquet history; "unavailable" means no option row for that day — the spot result still shows.
          </div>
        </>
      )}
    </div>
  );
}

function KPI({ label, value, tone }) {
  const cls = tone === 'emerald' ? 'text-emerald-300'
            : tone === 'red' ? 'text-red-300'
            : tone === 'amber' ? 'text-amber-300'
            : tone === 'gray' ? 'text-gray-400'
            : 'text-white';
  return (
    <div className="rounded border border-surface-3 bg-surface-2/40 px-2.5 py-2">
      <div className="text-[9.5px] uppercase tracking-wider text-gray-500">{label}</div>
      <div className={`text-[14px] font-black mono ${cls}`}>{value}</div>
    </div>
  );
}

function ClosingNote() {
  return (
    <div className="card !p-3 text-[10.5px] text-gray-500 leading-snug border border-amber-500/20 bg-amber-500/[0.03]">
      <div className="flex items-start gap-2">
        <ShieldAlert className="w-3.5 h-3.5 text-amber-400/70 mt-0.5 shrink-0" />
        <div>
          Strategy v1.0 per the developer specification: one spot-signal trade per index per day,
          no strategy SL/target/trailing, EOD square-off at 15:15. Live orders use the same safety
          model as Auto Trade: PENDING_ENTRY committed before the broker call, idempotent by tag,
          hold-gated exit. Account-level risk fence and this desk's kill switch are independent
          operational safeguards and must be managed by the user.
          Spot points are an audit column — the actual P&L is the option/future leg in rupees.
          Backtest results in the spec are not a forecast.
        </div>
      </div>
    </div>
  );
}
