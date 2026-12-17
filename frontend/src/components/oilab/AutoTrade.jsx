import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ResponsiveContainer, LineChart, Line, XAxis, YAxis, Tooltip, CartesianGrid, ReferenceLine,
} from 'recharts';
import {
  Loader2, RefreshCw, AlertTriangle, ShieldCheck, ShieldAlert, Play, Pause, Radio,
  History as HistoryIcon, FlaskConical, ChevronDown, ChevronRight, XCircle, Minus, Plus, Pencil, Info,
  Download,
} from 'lucide-react';
import { api } from '../../api';
import { usePalette, fmtNum, fmtInt, fmtRupee, isNum, tone, Section, Stat, Empty } from './ui';

/**
 * Auto Trade — buys an option when the bias tape's score is decisive.
 *
 * Every index (NIFTY, SENSEX, BANKNIFTY) has its own settings: its own call / put score, strike,
 * lots, target (a multiple of the premium, premium + points, or premium + percent), optional
 * stop loss and expiry. Each index trades only on its own score, from 10:00, one call and one put
 * per day. The exits rest at Zerodha as a GTT — a single target, or an OCO target + stop when
 * the stop is on. Anything still open on expiry day is squared off at the square-off time.
 *
 * Paper by default, and set PER INDEX. Live only when switched on here, and it stays live until
 * switched back. Positions are held across days, so everything here is read from the database.
 */

const IDX = ['NIFTY', 'SENSEX', 'BANKNIFTY'];
// How far in the money each index may be bought. 0 is ATM. Mirrors config.ITM_POINTS.
const ITM_POINTS = { NIFTY: [0, 50, 100, 150, 200], SENSEX: [0, 100, 200, 300], BANKNIFTY: [0, 100, 200, 300] };
// Shown as a guide only — the order always uses the lot size in Zerodha's instrument master.
const LOT = { NIFTY: 65, SENSEX: 20, BANKNIFTY: 30 };
const LATEST_SQUAREOFF = 15 * 60 + 29;
const strikeLabel = (p) => (Number(p) ? `ITM ${p}` : 'ATM');
const modeOf = (cfg, idx) => cfg?.indices?.[idx]?.mode || 'paper';
const HHMM = (m) => (isNum(m) ? `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}` : '—');
const toMin = (s) => { const [h, m] = String(s || '').split(':').map(Number); return h * 60 + (m || 0); };
const today = () => new Date().toISOString().slice(0, 10);
const daysAgo = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
const realNum = (v) => v !== '' && v !== null && v !== undefined && Number.isFinite(Number(v));

// Exit rules. Ranges mirror config._clean_target / _clean_stop.
const TARGET_KIND = {
  multiple: { label: '× premium', step: 0.25, min: 1.05, max: 10, def: 2 },
  points: { label: 'premium + points', step: 1, min: 0.5, max: 5000, def: 20 },
  percent: { label: 'premium + %', step: 5, min: 1, max: 1000, def: 50 },
};
const STOP_KIND = {
  percent: { label: 'premium − %', step: 5, min: 1, max: 95, def: 30 },
  points: { label: 'premium − points', step: 1, min: 0.5, max: 5000, def: 20 },
  multiple: { label: '× premium', step: 0.05, min: 0.05, max: 0.95, def: 0.7 },
};
const tgtOf = (fill, t) => {
  const v = Number(t?.value);
  if (!realNum(v)) return null;
  return t.kind === 'points' ? fill + v : t.kind === 'percent' ? fill * (1 + v / 100) : fill * v;
};
const stopOf = (fill, s) => {
  const v = Number(s?.value);
  if (!s?.enabled || !realNum(v)) return null;
  return Math.max(0.05, s.kind === 'points' ? fill - v : s.kind === 'multiple' ? fill * v : fill * (1 - v / 100));
};

const STATE_CLS = {
  OPEN: 'bg-sky-500/15 text-sky-300', PENDING_ENTRY: 'bg-amber-500/15 text-amber-300',
  EXIT_PENDING: 'bg-amber-500/15 text-amber-300', CLOSED: 'bg-surface-3 text-gray-300',
  FAILED: 'bg-red-500/15 text-red-300',
};
const REASON_CLS = {
  TARGET: 'text-emerald-400', STOP: 'text-red-400', EXPIRY: 'text-amber-400', MANUAL: 'text-sky-300',
  EXTERNAL: 'text-red-300', EXPIRED: 'text-red-400', STILL_OPEN: 'text-gray-400',
};

function Badge({ children, cls }) {
  return <span className={`px-1.5 py-px rounded text-[10.5px] font-semibold whitespace-nowrap ${cls}`}>{children}</span>;
}

function SideBadge({ side }) {
  return <Badge cls={side === 'CE' ? 'bg-emerald-500/15 text-emerald-400' : 'bg-red-500/15 text-red-400'}>{side}</Badge>;
}

/** A number you can type into freely, with − / + buttons (and ↑ / ↓ keys) to step it. */
function NumberField({ value, onChange, step = 1, min, max, disabled = false, width = 'w-16', title }) {
  const dec = (String(step).split('.')[1] || '').length;
  const clamp = (x) => {
    let v = x;
    if (isNum(min)) v = Math.max(min, v);
    if (isNum(max)) v = Math.min(max, v);
    return Number(v.toFixed(dec));
  };
  const bump = (dir) => {
    if (disabled) return;
    const cur = Number(value);
    const base = realNum(value) ? cur : (isNum(min) ? min : 0);
    onChange(clamp(base + dir * step));
  };
  const bad = !disabled && (!realNum(value)
    || (isNum(min) && Number(value) < min) || (isNum(max) && Number(value) > max));
  const btn = 'px-1.5 flex items-center text-gray-400 hover:text-white hover:bg-surface-3 disabled:opacity-40';
  return (
    <div title={title || (isNum(min) && isNum(max) ? `${min} to ${max}` : undefined)}
      className={`inline-flex items-stretch rounded-md border bg-surface-2 overflow-hidden ${bad
        ? 'border-red-500/70' : 'border-surface-3'} ${disabled ? 'opacity-50' : ''}`}>
      <button type="button" tabIndex={-1} disabled={disabled} onClick={() => bump(-1)} className={btn} aria-label="decrease">
        <Minus className="w-3 h-3" />
      </button>
      <input type="text" inputMode="decimal" disabled={disabled} value={value ?? ''}
        onChange={(e) => onChange(e.target.value.replace(/[^0-9.-]/g, ''))}
        onKeyDown={(e) => {
          if (e.key === 'ArrowUp') { e.preventDefault(); bump(1); }
          if (e.key === 'ArrowDown') { e.preventDefault(); bump(-1); }
        }}
        className={`bg-transparent text-center mono text-[12px] py-1 outline-none ${width}`} />
      <button type="button" tabIndex={-1} disabled={disabled} onClick={() => bump(1)} className={btn} aria-label="increase">
        <Plus className="w-3 h-3" />
      </button>
    </div>
  );
}

function Toggle({ on, onChange, labels = ['On', 'Off'], disabled = false }) {
  return (
    <button type="button" disabled={disabled} onClick={() => onChange(!on)}
      className={`px-2.5 py-1 rounded-md text-[11.5px] font-semibold border ${on
        ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
        : 'border-surface-3 bg-surface-2 text-gray-400'}`}>
      {on ? labels[0] : labels[1]}
    </button>
  );
}

/* ── what every setting means — shown behind the ⓘ next to it ─────────────────────── */
const INFO = {
  enabled: {
    what: 'Whether this index is allowed to open new trades at all.',
    why: 'Lets you run only the indices you want without touching their other settings.',
    use: 'Switch Off to stop new entries on this index. Its settings are kept for later.',
    change: 'Off: no new positions for this index. Positions already open are still managed — target, stop, expiry square-off all keep working. For BANKNIFTY, Off also stops the desk recording its score.',
  },
  lots: {
    what: 'How many lots each trade buys.',
    why: 'Sets your position size, and so your profit and loss per point.',
    use: 'Type a number or use − / +. The grey "qty" beside it is lots × today\'s lot size (NIFTY 65, SENSEX 20, BANKNIFTY 30).',
    change: 'Applies to the NEXT trade. Open positions keep the quantity they were bought with. The real quantity always comes from Zerodha\'s lot size at order time.',
  },
  strike: {
    what: 'Which strike is bought: ATM (nearest to spot) or in-the-money by N points.',
    why: 'ITM options cost more but move more closely with the index and decay slower; ATM is cheaper with more leverage.',
    use: 'ITM 100 on NIFTY: a call buys 100 below ATM, a put buys 100 above ATM.',
    change: 'Applies to the next trade only. A deeper ITM strike means a higher premium per lot, so more capital per trade.',
  },
  call: {
    what: 'The score at which a CALL is bought. The score is this index\'s Bias Tape reading, from −100 (bearish) to +100 (bullish).',
    why: 'This is the trigger. It decides how strong the bullish reading must be before the desk buys.',
    use: 'A call is bought when the latest minute\'s score is EQUAL TO or ABOVE this number. 32 means 32.0 buys; 31.9 does not. One call per index per day.',
    change: 'Higher (e.g. 45): fewer, more selective trades. Lower (e.g. 25): more trades, on weaker readings. Takes effect from the next check; a call already taken today is not repeated.',
  },
  put: {
    what: 'The score at which a PUT is bought. Always a negative number.',
    why: 'The bearish trigger — how strongly negative the reading must be before the desk buys a put.',
    use: 'A put is bought when the latest minute\'s score is EQUAL TO or BELOW this number. −32 means −32.0 buys; −31.9 does not. One put per index per day.',
    change: 'More negative (e.g. −45): fewer, more selective puts. Closer to zero (e.g. −25): more puts on weaker readings.',
  },
  target: {
    what: 'Where the position is sold for a profit, measured from YOUR actual fill price.',
    why: 'This becomes the GTT order resting at Zerodha, so the exit happens even if the app is closed.',
    use: '× premium: 2 = double, 3 = triple. Premium + points: fill 100, +30 → sells at 130. Premium + %: fill 100, +50% → sells at 150.',
    change: 'Applies to NEW positions only — each position freezes its rule when it opens. To move the target of a position already open, use "Edit exits" on that position.',
  },
  stop: {
    what: 'An optional stop loss, measured from your fill price.',
    why: 'Caps the loss on a trade. With it on, target and stop rest at Zerodha as ONE OCO GTT — whichever is hit first cancels the other, so the position is never sold twice.',
    use: 'Premium − %: fill 100, 30% → stop at 70. Premium − points: fill 100, 20 → stop at 80. × premium: 0.7 → stop at 70. The stop leg is a limit order up to 5% under its trigger so it fills in a fast fall.',
    change: 'New positions only; use "Edit exits" for open ones. Note from the year backtest (NIFTY, ±32, 1.5×): a 30% stop was hit on 68% of trades and turned the result more negative — test a stop before using it live.',
  },
  example: {
    what: 'A worked example of the target and stop above, for an option bought at ₹100.',
    why: 'A quick check that the numbers you typed mean what you think.',
    use: 'Read only — it updates as you type.',
    change: 'Nothing; it just reflects the target and stop settings.',
  },
  expiry: {
    what: 'Which expiry is bought: the nearest weekly, or the monthly.',
    why: 'Positions are held until target, stop or expiry. Weekly is cheaper but decays fast; monthly gives the trade more time.',
    use: 'Weekly = the nearest listed expiry. Monthly = the last expiry of the current month.',
    change: 'Next trade only. Anything still open is squared off on ITS expiry day at the square-off time.',
  },
  confirm: {
    what: 'Optional Scalper-style confirmation: require N consecutive one-minute bias-tape readings that all meet the threshold before an entry fires.',
    why: 'A single stray reading at the threshold can fire the desk. Requiring two (or more) consecutive closes filters out brief spikes and waits for the score to persist.',
    use: 'Off (default): the desk enters on the first qualifying minute, as before. On with N=2: it waits until the LAST 2 tape rows for today both meet the call/put threshold, then enters. Set N higher for a stricter filter.',
    change: 'Applies to new entries only. Already-open positions are not affected. Nothing else in the desk changes — same thresholds, same exits, same one-call-and-one-put-per-day rule.',
  },
  entry_from: {
    what: 'The earliest time a new trade may be opened.',
    why: 'Skips the noisy opening minutes when the score is still settling.',
    use: 'Default 10:00. No entries before this time; open positions are still managed.',
    change: 'Earlier: more chances to trade, more opening noise. Later: fewer trades. Must be before "Entries until".',
  },
  entry_until: {
    what: 'The latest time a new trade may be opened.',
    why: 'Stops fresh entries late in the day.',
    use: 'Default 15:15. After this, signals are ignored until the next day.',
    change: 'Only affects new entries. Exits, targets, stops and square-off keep running regardless.',
  },
  squareoff: {
    what: 'On a position\'s EXPIRY DAY, the time it is sold if the target or stop has not been hit.',
    why: 'An option bought and held to expiry must be closed before the market shuts, or it expires (often worthless).',
    use: 'Default 15:25. The GTT is cancelled first, then the position is sold. Only applies on the expiry day itself — on other days positions are held overnight.',
    change: 'Latest allowed is 15:29: F&O trading ends at 15:30 and the desk stops checking at 15:30, so anything later would never reach the exchange.',
  },
  attempts: {
    what: 'How many times the desk may try to buy the same side (call or put) of an index in one day.',
    why: 'If an order is rejected (funds, freeze, broker error) or not filled in time, it can retry — but never loop forever.',
    use: 'Default 2: one try plus one retry, at least a minute apart, and only while the score still qualifies.',
    change: 'Higher: more retries after failures. It NEVER means more than one successful call and one put per index per day.',
  },
  score_age: {
    what: 'How old the latest Bias Tape score may be and still be traded on.',
    why: 'If the tape stops recording (broker disconnected, app restarted), the last score would sit there. Without this check the desk could buy at 1 PM on a 10 AM reading.',
    use: 'Default 3 minutes. The tape writes once a minute, so this tolerates a couple of missed minutes. The signal card shows the score\'s age.',
    change: 'Lower (1–2): stricter, may skip a signal after one hiccup. Higher (5+): risks acting on a stale view. Keep it at 3 unless you see real signals being skipped.',
  },
  fill_timeout: {
    what: 'LIVE only: how long a buy or sell order may sit unfilled at Zerodha before the rest is cancelled.',
    why: 'Stops an order filling much later at a price that no longer matches the signal, and stops an exit getting stuck while the premium falls.',
    use: 'Default 90 s. Entry: partly filled → keeps what was bought and protects it with a GTT; nothing filled → marked failed (may retry within "Entry attempts"). Exit: cancelled and re-sent at the new price.',
    change: 'Lower (30–45 s): would rather miss than fill late. Higher (120 s+): only for illiquid strikes. Has no effect in paper mode, which fills instantly.',
  },
  score_source: {
    what: 'BACKTEST only: where the historical score comes from.',
    why: 'The Bias Tape has only recorded since it was switched on; older days need the score rebuilt from stored option data.',
    use: '"Tape, else rebuilt": the recorded score where it exists, rebuilt elsewhere. "Recorded tape only": exactly what the desk saw live, but fewer days. "Rebuilt only": the most days, computed by the OI Lab\'s own scoring without the order-book part (depth was never stored).',
    change: 'Changes which days are tested and how closely they match live. Does not affect the live desk.',
  },
  slippage: {
    what: 'BACKTEST only: points added to every buy and taken off every sell.',
    why: 'Real fills are worse than the candle price — the spread and a moving market cost something on every trade.',
    use: 'Default 0.5 pts. Raise it for illiquid strikes or to stress-test the result.',
    change: 'Higher slippage = lower backtest profit. A rule that only works at 0 slippage will not work live.',
  },
};

/**
 * ⓘ — hover or click to read what a setting does. The card is placed against the window, not
 * its row, so a scrolling table can never clip it; near the bottom of the screen it opens upward.
 */
const TIP_W = 320;
function InfoTip({ k, align = 'left' }) {
  const [at, setAt] = useState(null);
  const ref = useRef(null);
  const info = INFO[k];
  useEffect(() => {
    if (!at) return undefined;
    const close = () => setAt(null);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => { window.removeEventListener('scroll', close, true); window.removeEventListener('resize', close); };
  }, [at]);
  if (!info) return null;
  const show = () => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    const want = align === 'right' ? r.right - TIP_W : r.left;
    const left = Math.max(8, Math.min(want, window.innerWidth - TIP_W - 8));
    const below = window.innerHeight - r.bottom > 320;
    setAt(below ? { left, top: r.bottom + 6 } : { left, bottom: window.innerHeight - r.top + 6 });
  };
  return (
    <span ref={ref} className="inline-flex align-middle ml-1" onMouseEnter={show} onMouseLeave={() => setAt(null)}>
      <button type="button" tabIndex={0} aria-label="what is this"
        onClick={(e) => { e.preventDefault(); if (at) setAt(null); else show(); }}
        onBlur={() => setAt(null)} className="text-gray-500 hover:text-brand-300">
        <Info className="w-3.5 h-3.5" />
      </button>
      {at && (
        <span style={{ position: 'fixed', width: TIP_W, ...at }} className={`z-50 rounded-lg border border-surface-3 bg-surface-1 px-3 py-2.5 shadow-xl text-left normal-case tracking-normal font-normal whitespace-normal space-y-1.5`}>
          {[['What it is', info.what], ['Why it matters', info.why], ['How to use it', info.use], ['If you change it', info.change]].map(([h, v]) => (
            <span key={h} className="block text-[11.5px] leading-snug text-gray-300">
              <span className="block text-[10px] uppercase tracking-wider text-brand-300 font-semibold">{h}</span>{v}
            </span>
          ))}
        </span>
      )}
    </span>
  );
}

function Field({ label, hint, info, align, children }) {
  return (
    <label className="block">
      <div className="text-[10px] uppercase tracking-wider text-gray-500 mb-0.5 flex items-center">{label}{info && <InfoTip k={info} align={align} />}</div>
      {children}
      {hint && <div className="text-[10.5px] text-gray-500 mt-0.5">{hint}</div>}
    </label>
  );
}

const SEL = 'input-field !py-1 !px-2 text-[12px]';

/* ── per-index settings: one form shape shared by the desk and the backtest ─────────── */
function idxForm(i = {}) {
  return {
    enabled: i.enabled !== false,
    lots: i.lots ?? 1,
    itm_points: i.itm_points ?? 0,
    call_threshold: i.call_threshold ?? 32,
    put_threshold: i.put_threshold ?? -32,
    target: { kind: i.target?.kind || 'multiple', value: i.target?.value ?? 2 },
    stop: { enabled: !!i.stop?.enabled, kind: i.stop?.kind || 'percent', value: i.stop?.value ?? 30 },
    expiry_kind: i.expiry_kind || 'weekly',
    // Scalper-style confirmation — opt-in. Default OFF so the desk behaves as before.
    confirm: { enabled: !!i.confirm?.enabled, candles: i.confirm?.candles ?? 2 },
  };
}
function idxPayload(i) {
  return {
    enabled: !!i.enabled,
    lots: Number(i.lots),
    itm_points: Number(i.itm_points),
    call_threshold: Number(i.call_threshold),
    put_threshold: Number(i.put_threshold),
    target: { kind: i.target.kind, value: Number(i.target.value) },
    stop: { enabled: !!i.stop.enabled, kind: i.stop.kind, value: Number(i.stop.value) },
    expiry_kind: i.expiry_kind,
    confirm: { enabled: !!i.confirm?.enabled, candles: Number(i.confirm?.candles || 2) },
  };
}

/**
 * Rows are settings, columns are indices — so NIFTY, SENSEX and BANKNIFTY can be read across
 * and never get mixed up. `rows` picks which rows to show; `head` renders each column header.
 */
function IndexTable({ f, setIdx, rows, head, dim = () => false }) {
  // a plain function, not a component, so inputs keep focus while typing
  const row = (key, label, hint, render) => (
    <tr key={key} className="border-b border-surface-3/50 align-middle">
      <td className="px-2 py-2 text-[11.5px] text-gray-400 whitespace-nowrap">
        <span className="inline-flex items-center">{label}<InfoTip k={key} /></span>
        {hint && <div className="text-[10px] text-gray-600">{hint}</div>}
      </td>
      {IDX.map((k) => <td key={k} className={`px-2 py-2 ${dim(k) ? 'opacity-40' : ''}`}>{render(k, f[k])}</td>)}
    </tr>
  );
  const all = {
    enabled: row("enabled", "Trade this index", null, (k, i) => (
      <Toggle on={i.enabled} onChange={(v) => setIdx(k, { enabled: v })} labels={['Trading', 'Off']} />)),
    lots: row("lots", "Lots", null, (k, i) => (
      <div className="flex items-center gap-2">
        <NumberField value={i.lots} min={1} max={50} step={1} width="w-10" onChange={(v) => setIdx(k, { lots: v })} />
        <span className="text-[10.5px] text-gray-500 mono">{realNum(i.lots) ? `${Number(i.lots) * LOT[k]} qty` : ''}</span>
      </div>)),
    strike: row("strike", "Strike", "ITM: below ATM for a call, above for a put", (k, i) => (
      <select className={SEL} value={i.itm_points} onChange={(e) => setIdx(k, { itm_points: Number(e.target.value) })}>
        {ITM_POINTS[k].map((p) => <option key={p} value={p}>{strikeLabel(p)}</option>)}
      </select>)),
    call: row("call", "Buy call at score ≥", null, (k, i) => (
      <NumberField value={i.call_threshold} min={1} max={100} step={1} onChange={(v) => setIdx(k, { call_threshold: v })} />)),
    put: row("put", "Buy put at score ≤", null, (k, i) => (
      <NumberField value={i.put_threshold} min={-100} max={-1} step={1} onChange={(v) => setIdx(k, { put_threshold: v })} />)),
    target: row("target", "Target", null, (k, i) => {
      const spec = TARGET_KIND[i.target.kind];
      return (
        <div className="flex flex-wrap items-center gap-1.5">
          <select className={SEL} value={i.target.kind}
            onChange={(e) => setIdx(k, { target: { kind: e.target.value, value: TARGET_KIND[e.target.value].def } })}>
            <option value="multiple">× premium (2× double, 3× triple)</option>
            <option value="points">Premium + points</option>
            <option value="percent">Premium + %</option>
          </select>
          <NumberField value={i.target.value} min={spec.min} max={spec.max} step={spec.step}
            onChange={(v) => setIdx(k, { target: { ...i.target, value: v } })} />
        </div>
      );
    }),
    stop: row("stop", "Stop loss", "Rests at Zerodha with the target as one OCO GTT", (k, i) => {
      const spec = STOP_KIND[i.stop.kind];
      return (
        <div className="flex flex-wrap items-center gap-1.5">
          <Toggle on={i.stop.enabled} onChange={(v) => setIdx(k, { stop: { ...i.stop, enabled: v } })} />
          <select className={SEL} disabled={!i.stop.enabled} value={i.stop.kind}
            onChange={(e) => setIdx(k, { stop: { ...i.stop, kind: e.target.value, value: STOP_KIND[e.target.value].def } })}>
            <option value="percent">Premium − %</option>
            <option value="points">Premium − points</option>
            <option value="multiple">× premium</option>
          </select>
          <NumberField value={i.stop.value} disabled={!i.stop.enabled} min={spec.min} max={spec.max} step={spec.step}
            onChange={(v) => setIdx(k, { stop: { ...i.stop, value: v } })} />
        </div>
      );
    }),
    example: row("example", "Example", "if bought at ₹100", (k, i) => {
      const t = tgtOf(100, i.target);
      const s = stopOf(100, i.stop);
      return (
        <span className="mono text-[11.5px]">
          <span className="text-emerald-400">target {t == null ? '—' : fmtNum(t, 2)}</span>
          <span className="text-gray-500"> · </span>
          <span className={s == null ? 'text-gray-500' : 'text-red-400'}>{s == null ? 'no stop' : `stop ${fmtNum(s, 2)}`}</span>
        </span>
      );
    }),
    expiry: row("expiry", "Expiry", null, (k, i) => (
      <select className={SEL} value={i.expiry_kind} onChange={(e) => setIdx(k, { expiry_kind: e.target.value })}>
        <option value="weekly">Weekly</option><option value="monthly">Monthly</option>
      </select>)),
    confirm: row("confirm", "Confirmation", "Scalper-style: N consecutive candles", (k, i) => {
      const on = !!i.confirm?.enabled;
      return (
        <div className="flex items-center gap-1.5">
          <Toggle on={on} onChange={(v) => setIdx(k, { confirm: { ...i.confirm, enabled: v } })}
            labels={['On', 'Off']} />
          <NumberField value={i.confirm?.candles ?? 2} min={1} max={5} step={1} width="w-10"
            disabled={!on}
            onChange={(v) => setIdx(k, { confirm: { ...i.confirm, candles: v } })} />
          <span className="text-[10.5px] text-gray-500">candle{Number(i.confirm?.candles) === 1 ? '' : 's'}</span>
        </div>
      );
    }),
  };
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[12px]">
        <thead>
          <tr className="border-b border-surface-3">
            <th className="px-2 py-1.5 text-left text-[10px] uppercase tracking-wider text-gray-500 w-44">Setting</th>
            {IDX.map((k) => <th key={k} className="px-2 py-1.5 text-left">{head(k)}</th>)}
          </tr>
        </thead>
        <tbody>{rows.map((r) => all[r])}</tbody>
      </table>
    </div>
  );
}

// "32" and 32 are the same setting; only a real difference marks the form as changed.
const norm = (o) => JSON.stringify(o, (k, v) => (typeof v === 'string' && v !== '' && !v.includes(':') && !Number.isNaN(Number(v)) ? Number(v) : v));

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
      if (r?.status === 'error') { setErr(r.message); return false; }
      await load();
      return true;
    } catch (e) { setErr(String(e.message || e)); return false; } finally { setBusy(false); }
  };

  // Mode is per index. Going live asks first and names the index, so another one is never
  // switched by accident.
  const switchMode = async (idx, mode) => {
    if (mode === 'live') {
      const pts = d?.config?.indices?.[idx]?.itm_points || 0;
      const exits = d?.thresholds?.[idx]?.exits || 'its target';
      const ok = window.confirm(
        `Switch ${idx} to LIVE?\n\n`
        + `From the next ${idx} signal it will place REAL orders on Zerodha: buy the `
        + `${strikeLabel(pts)} option, place a GTT for the exits (${exits}), hold overnight, and `
        + 'square off on expiry day.\n\n'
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
          <div className="flex flex-wrap items-center gap-2">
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

      <div className="grid gap-4 lg:grid-cols-2 2xl:grid-cols-3">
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
  const callAt = icfg.call_threshold ?? 32;
  const putAt = icfg.put_threshold ?? -32;
  const live = icfg.mode === 'live';
  const v = sc.score;
  const scoreCls = !isNum(v) ? 'text-gray-400' : v >= callAt ? 'text-emerald-400'
    : v <= putAt ? 'text-red-400' : 'text-gray-100';
  return (
    <Section title={`${idx} — signal`}
      tip={`${idx} trades only on the ${idx} score, at its own thresholds — another index's score never opens a ${idx} position.`}
      right={(
        <div className="flex items-center gap-1.5">
          {icfg.enabled === false && <Badge cls="bg-surface-3 text-gray-400">switched off</Badge>}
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
              label={side === 'CE' ? `Call · at ≥ ${fmtNum(callAt, 0)}` : `Put · at ≤ ${fmtNum(putAt, 0)}`}
              value={s.state === 'done' ? 'Taken' : s.state === 'failed' ? 'Failed' : 'Waiting'}
              valueClass={st} sub={s.detail} />
          );
        })}
      </div>
      {d.thresholds?.[idx]?.exits && <div className="text-[11px] text-gray-500 mt-2">Exits: {d.thresholds[idx].exits}</div>}
    </Section>
  );
}

function OpenPositions({ rows, reload }) {
  const [open, setOpen] = useState({});
  const [edit, setEdit] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const [msg, setMsg] = useState('');

  const squareOff = async (p) => {
    const ok = window.confirm(
      `Square off ${p.symbol} (${p.mode.toUpperCase()})?\n\n`
      + `This cancels its exit GTT and sells ${p.qty} at market. Only this position is touched.`,
    );
    if (!ok) return;
    setBusyId(p.id); setMsg('');
    try {
      const r = await api.oiAutoSquareoff(p.id);
      setMsg(r?.message || '');
      await reload();
    } catch (e) { setMsg(String(e.message || e)); } finally { setBusyId(null); }
  };

  const cols = ['', 'Position', 'Contract', 'Qty', 'Bought', 'Holding since', 'LTP', 'P&L', 'Target', 'Stop', 'GTT', 'Order', ''];
  return (
    <Section title={`Open positions (${rows.length})`}
      tip="Held across days until the target or stop GTT fills or the contract expires. Read from the database, so a restart never loses one.">
      {msg && <div className="text-[12px] text-sky-300 mb-2">{msg}</div>}
      {rows.length === 0 ? <Empty>Nothing open.</Empty> : (
        <div className="overflow-x-auto">
          <table className="w-full text-[12px]">
            <thead className="text-[10px] uppercase tracking-wider text-gray-500">
              <tr className="border-b border-surface-3">
                {cols.map((h, i) => (
                  <th key={i} className={`px-2 py-1.5 ${i >= 3 && i <= 9 ? 'text-right' : 'text-left'}`}>{h}</th>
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
                      <span className="text-emerald-400">{fmtNum(p.target_price)}</span>
                      <div className="text-gray-500">{isNum(p.to_target_pct) ? `+${fmtNum(p.to_target_pct, 1)}% away` : ''}</div>
                    </td>
                    <td className="px-2 py-1.5 text-right mono">
                      {isNum(p.stop_price) ? <span className="text-red-400">{fmtNum(p.stop_price)}</span> : <span className="text-gray-500">none</span>}
                      <div className="text-gray-500">{isNum(p.to_stop_pct) ? `−${fmtNum(p.to_stop_pct, 1)}% away` : ''}</div>
                    </td>
                    <td className="px-2 py-1.5 mono text-[11px] text-gray-400 whitespace-nowrap">
                      {p.gtt_id || '—'}<div className="text-gray-500">{p.gtt_status || ''}</div>
                    </td>
                    <td className="px-2 py-1.5 mono text-[11px] text-gray-400">{p.entry_order_id || p.entry_tag || '—'}</td>
                    <td className="px-2 py-1.5">
                      {p.state === 'OPEN' && (
                        <div className="flex gap-1">
                          <button onClick={() => setEdit(edit === p.id ? null : p.id)}
                            className="btn-secondary !py-1 !px-2 text-[11.5px] flex items-center gap-1 whitespace-nowrap">
                            <Pencil className="w-3 h-3" />Edit exits
                          </button>
                          <button disabled={busyId === p.id} onClick={() => squareOff(p)}
                            className="btn-secondary !py-1 !px-2 text-[11.5px] flex items-center gap-1 whitespace-nowrap">
                            {busyId === p.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <XCircle className="w-3 h-3" />}
                            Square off
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                  {edit === p.id && p.state === 'OPEN' && (
                    <tr className="border-b border-surface-3/50"><td colSpan={cols.length} className="px-3 py-2">
                      <ExitEditor p={p} reload={reload} onClose={() => setEdit(null)} onMsg={setMsg} />
                    </td></tr>
                  )}
                  {open[p.id] && (
                    <tr className="border-b border-surface-3/50"><td colSpan={cols.length} className="px-3 py-2"><Trail p={p} /></td></tr>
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

/** Move one open position's target and/or stop. Live: the old GTT is cancelled first. */
function ExitEditor({ p, reload, onClose, onMsg }) {
  const [t, setT] = useState(p.target_price ?? '');
  const [s, setS] = useState(p.stop_price ?? (isNum(p.entry_price) ? Number((p.entry_price * 0.7).toFixed(1)) : ''));
  const [withStop, setWithStop] = useState(isNum(p.stop_price));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const fill = Number(p.entry_price);
  const quick = (m) => setT(Number((fill * m).toFixed(2)));

  const submit = async () => {
    setErr('');
    if (!realNum(t)) { setErr('Enter a target price.'); return; }
    if (withStop && !realNum(s)) { setErr('Enter a stop price, or switch the stop off.'); return; }
    const body = withStop ? { target_price: Number(t), stop_price: Number(s) } : { target_price: Number(t), clear_stop: true };
    if (p.mode === 'live') {
      const ok = window.confirm(
        `Change the exits of ${p.symbol} (LIVE)?\n\n`
        + `Target ${Number(t)}${withStop ? `, stop ${Number(s)}` : ', no stop'}.\n\n`
        + 'The current GTT is cancelled and confirmed gone, then a new one is placed. If the old one '
        + 'has already fired, nothing is changed.',
      );
      if (!ok) return;
    }
    setBusy(true);
    try {
      const r = await api.oiAutoUpdateExits(p.id, body);
      if (r?.status === 'error') { setErr(r.message); return; }
      onMsg?.(`#${p.id} ${r.message || 'exits changed'}`);
      await reload();
      onClose();
    } catch (e) { setErr(String(e.message || e)); } finally { setBusy(false); }
  };

  return (
    <div className="flex flex-wrap items-end gap-3 text-[12px]">
      <Field label="Target price" hint={isNum(fill) && realNum(t) ? `${fmtNum(Number(t) / fill, 2)}× the fill ${fmtNum(fill)}` : ''}>
        <div className="flex items-center gap-1.5">
          <NumberField value={t} step={1} min={0.05} width="w-20" onChange={setT} />
          {isNum(fill) && [1.5, 2, 3].map((m) => (
            <button key={m} type="button" onClick={() => quick(m)} className="px-1.5 py-0.5 rounded border border-surface-3 text-[11px] text-gray-400 hover:text-white">{m}×</button>
          ))}
        </div>
      </Field>
      <Field label="Stop loss" hint={withStop && isNum(fill) && realNum(s) ? `${fmtNum((1 - Number(s) / fill) * 100, 1)}% under the fill` : 'no stop'}>
        <div className="flex items-center gap-1.5">
          <Toggle on={withStop} onChange={setWithStop} />
          <NumberField value={s} step={1} min={0.05} width="w-20" disabled={!withStop} onChange={setS} />
        </div>
      </Field>
      <div className="text-[11px] text-gray-500 pb-1">LTP {fmtNum(p.ltp)} · the target must be above it, the stop below it</div>
      <div className="flex gap-1.5 pb-0.5 ml-auto">
        <button disabled={busy} onClick={submit} className="btn-primary !py-1 !px-3 text-[12px] flex items-center gap-1">
          {busy && <Loader2 className="w-3 h-3 animate-spin" />}Save exits
        </button>
        <button onClick={onClose} className="btn-secondary !py-1 !px-3 text-[12px]">Cancel</button>
      </div>
      {err && <div className="w-full text-[12px] text-red-400">{err}</div>}
    </div>
  );
}

function Trail({ p }) {
  return (
    <div className="space-y-2">
      <div className="text-[11.5px] text-gray-400">
        Signal {p.signal_date} {p.signal_time} at score <b className="text-gray-200">{fmtNum(p.signal_score, 1)}</b>
        {' '}· spot {fmtNum(p.signal_spot)} · {p.lots} lot × {p.lot_size} · tag <span className="mono">{p.entry_tag}</span>
        {' '}· attempt {p.entry_attempts}
        {p.exit_rule && <> · {p.exit_rule}</>}
        {p.attention && <div className="text-amber-300 mt-1">{p.attention}</div>}
      </div>
      <div className="max-h-48 overflow-auto rounded border border-surface-3 bg-surface-2/40 p-2 space-y-0.5">
        {(p.events || []).map((e, i) => (
          <div key={i} className="text-[11px] mono text-gray-400">
            <span className="text-gray-500">{e.at}</span> <span className="text-gray-200">{e.what}</span>
            {' '}{Object.entries(e).filter(([k]) => !['at', 'what'].includes(k)).map(([k, v]) => `${k}=${typeof v === 'object' && v !== null ? JSON.stringify(v) : v}`).join(' ')}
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

function formFromCfg(cfg) {
  return {
    indices: Object.fromEntries(IDX.map((k) => [k, idxForm(cfg.indices?.[k])])),
    entry_from_s: HHMM(cfg.entry_from),
    entry_until_s: HHMM(cfg.entry_until),
    squareoff_s: HHMM(cfg.squareoff),
    max_entry_attempts: cfg.max_entry_attempts ?? 2,
    score_max_age_min: cfg.score_max_age_min ?? 3,
    fill_timeout_s: cfg.fill_timeout_s ?? 90,
  };
}

function Settings({ cfg, save, busy }) {
  const fresh = formFromCfg(cfg);
  const freshKey = norm(fresh);
  const [f, setF] = useState(fresh);
  const baseRef = useRef(freshKey);
  const [note, setNote] = useState('');

  // The desk reloads every 10 s. The form follows the saved settings only while it holds no
  // unsaved edits — so typing is never wiped by a reload.
  useEffect(() => {
    setF((cur) => {
      const c = norm(cur);
      return (c === baseRef.current || c === freshKey) ? JSON.parse(freshKey) : cur;
    });
    baseRef.current = freshKey;
  }, [freshKey]);

  const dirty = norm(f) !== freshKey;
  const setIdx = (k, patch) => setF((cur) => ({ ...cur, indices: { ...cur.indices, [k]: { ...cur.indices[k], ...patch } } }));
  const set = (patch) => setF((cur) => ({ ...cur, ...patch }));

  const apply = async () => {
    setNote('');
    const sq = toMin(f.squareoff_s);
    if (sq > LATEST_SQUAREOFF) {
      setNote('The latest square-off is 15:29 — F&O trading ends at 15:30, so a later order would not reach the exchange.');
      return;
    }
    const ok = await save({
      // mode is switched from each index's card, never from this form, so saving settings can
      // never flip an index between paper and live by accident
      indices: Object.fromEntries(IDX.map((k) => [k, idxPayload(f.indices[k])])),
      entry_from: toMin(f.entry_from_s), entry_until: toMin(f.entry_until_s), squareoff: sq,
      max_entry_attempts: Number(f.max_entry_attempts),
      score_max_age_min: Number(f.score_max_age_min),
      fill_timeout_s: Number(f.fill_timeout_s),
    });
    if (ok) setNote('Saved.');
  };

  const head = (k) => {
    const lv = modeOf(cfg, k) === 'live';
    return (
      <div className="flex items-center gap-1.5">
        <span className="text-[12.5px] font-semibold text-gray-100">{k}</span>
        <Badge cls={lv ? 'bg-red-500/20 text-red-300' : 'bg-surface-3 text-gray-400'}>{lv ? '● LIVE' : 'PAPER'}</Badge>
      </div>
    );
  };

  return (
    <Section title="Settings"
      tip="Each index has its own column. Paper / live is switched from each index's card above, not here."
      right={(
        <div className="flex items-center gap-2">
          {dirty && <span className="text-[11px] text-amber-300">unsaved changes</span>}
          {!dirty && note && <span className="text-[11px] text-emerald-400">{note}</span>}
          {dirty && <button disabled={busy} onClick={() => { setF(JSON.parse(freshKey)); setNote(''); }}
            className="btn-secondary !py-1.5 !px-3 text-[12px]">Discard</button>}
          <button disabled={busy || !dirty} onClick={apply} className="btn-primary !py-1.5 !px-3 text-[12px]">Save</button>
        </div>
      )}>
      <IndexTable f={f.indices} setIdx={setIdx} head={head}
        dim={(k) => !f.indices[k].enabled}
        rows={['enabled', 'lots', 'strike', 'call', 'put', 'target', 'stop', 'example', 'expiry', 'confirm']} />

      <div className="mt-4 pt-3 border-t border-surface-3">
        <div className="text-[10.5px] uppercase tracking-wider text-gray-500 mb-2">Common to all indices</div>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          <Field label="Entries from" info="entry_from">
            <input type="time" className={`${SEL} w-full`} value={f.entry_from_s} onChange={(e) => set({ entry_from_s: e.target.value })} />
          </Field>
          <Field label="Entries until" info="entry_until">
            <input type="time" className={`${SEL} w-full`} value={f.entry_until_s} onChange={(e) => set({ entry_until_s: e.target.value })} />
          </Field>
          <Field label="Expiry-day square-off" hint="latest 15:29" info="squareoff">
            <input type="time" max="15:29" className={`${SEL} w-full`} value={f.squareoff_s} onChange={(e) => set({ squareoff_s: e.target.value })} />
          </Field>
          <Field label="Entry attempts" hint="per side per day" info="attempts" align="right">
            <NumberField value={f.max_entry_attempts} min={1} max={5} step={1} width="w-10" onChange={(v) => set({ max_entry_attempts: v })} />
          </Field>
          <Field label="Score max age" hint="minutes" info="score_age" align="right">
            <NumberField value={f.score_max_age_min} min={1} max={15} step={1} width="w-10" onChange={(v) => set({ score_max_age_min: v })} />
          </Field>
          <Field label="Fill timeout" hint="seconds" info="fill_timeout" align="right">
            <NumberField value={f.fill_timeout_s} min={20} max={600} step={10} width="w-12" onChange={(v) => set({ fill_timeout_s: v })} />
          </Field>
        </div>
      </div>
      {note && dirty && <div className="text-[12px] text-red-400 mt-2">{note}</div>}
      <div className="text-[11px] text-gray-500 mt-3 space-y-0.5">
        <div>Quantity = lots × the lot size in Zerodha&apos;s instrument master at order time (NIFTY 65, SENSEX 20, BANKNIFTY 30 today) — the qty shown is a guide.</div>
        <div>Target and stop are measured from the actual fill. With the stop on, both rest at Zerodha as one OCO GTT — whichever triggers first cancels the other. GTT legs are limit orders: the stop leg sells up to 5% under its trigger so it fills in a fast fall.</div>
        <div>Square-off: F&amp;O trading closes at 15:30 and the desk stops checking at 15:30, so 15:29 is the latest that can still reach the exchange; the default is 15:25.</div>
      </div>
    </Section>
  );
}

/* ── history ──────────────────────────────────────────────────────────────── */
function _autoTradeCsvEscape(v) {
  if (v == null) return '';
  const s = String(v);
  return /[,"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function _downloadAutoTradeCSV(rows, dayFilter) {
  if (!rows?.length) return;
  const cols = [
    ['signal_date', 'Signal Date'], ['signal_time', 'Signal Time'],
    ['index', 'Index'], ['side', 'Side'],
    ['signal_score', 'Score'], ['symbol', 'Contract'],
    ['mode', 'Mode'], ['state', 'State'],
    ['entry_time', 'Entry Time'], ['entry_price', 'Entry Price'],
    ['exit_time', 'Exit Time'], ['exit_price', 'Exit Price'],
    ['qty', 'Qty'], ['held_days', 'Held Days'],
    ['exit_reason', 'Exit Reason'],
    ['realised_pnl', 'Realised P&L'], ['unrealised_pnl', 'Unrealised P&L'],
  ];
  const lines = [cols.map(([, h]) => _autoTradeCsvEscape(h)).join(',')];
  for (const r of rows) {
    lines.push(cols.map(([k]) => _autoTradeCsvEscape(r[k])).join(','));
  }
  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `auto-trade-positions-${dayFilter || 'all'}-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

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
          <button onClick={load} className="btn-secondary !py-1 !px-2" title="Reload"><RefreshCw className="w-3.5 h-3.5" /></button>
          <button onClick={() => _downloadAutoTradeCSV(h?.rows || [], day)}
                  disabled={!(h?.rows || []).length}
                  className="btn-secondary !py-1 !px-2 text-[12px] flex items-center gap-1"
                  title="Download all visible positions as CSV">
            <Download className="w-3.5 h-3.5" />CSV
          </button>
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
  // starts from the desk's current settings, per index; changing them here never touches the desk
  const [f, setF] = useState(() => ({
    start: daysAgo(365), end: today(), indices: ['NIFTY'], score_source: 'auto', slippage_pts: 0.5,
    per: Object.fromEntries(IDX.map((k) => [k, idxForm(cfg?.indices?.[k])])),
    entry_from_s: HHMM(cfg?.entry_from ?? 600), entry_until_s: HHMM(cfg?.entry_until ?? 915),
    squareoff_s: HHMM(cfg?.squareoff ?? 925),
  }));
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
        start: f.start, end: f.end, indices: f.indices, score_source: f.score_source,
        slippage_pts: Number(f.slippage_pts),
        entry_from: toMin(f.entry_from_s), entry_until: toMin(f.entry_until_s), squareoff: toMin(f.squareoff_s),
        per_index: Object.fromEntries(f.indices.map((k) => {
          const { enabled, ...rest } = idxPayload(f.per[k]);
          return [k, rest];
        })),
      });
      if (r?.status === 'error') { setErr(r.message); return; }
      setJob({ id: r.job_id, status: 'running', progress: 'starting' });
    } catch (e) { setErr(String(e.message || e)); }
  };

  const running = job?.status === 'running';
  const toggleIdx = (k) => setF((c) => ({ ...c, indices: c.indices.includes(k) ? c.indices.filter((x) => x !== k) : [...c.indices, k] }));
  const setIdx = (k, patch) => setF((c) => ({ ...c, per: { ...c.per, [k]: { ...c.per[k], ...patch } } }));
  const head = (k) => (
    <button type="button" onClick={() => toggleIdx(k)} className={`px-2 py-1 rounded text-[11.5px] font-semibold border ${f.indices.includes(k)
      ? 'border-brand-500/50 bg-brand-500/15 text-brand-300' : 'border-surface-3 text-gray-500'}`}>
      {f.indices.includes(k) ? '✓ ' : ''}{k}
    </button>
  );

  return (
    <div className="space-y-4">
      <Section title="Backtest the rule" right={
        <button disabled={running || !f.indices.length} onClick={run} className="btn-primary !py-1.5 !px-3 text-[12px] flex items-center gap-1.5">
          {running ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FlaskConical className="w-3.5 h-3.5" />}
          {running ? 'Running…' : 'Run'}
        </button>
      }>
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3 mb-3">
          <Field label="From"><input type="date" className={`${SEL} w-full`} value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} /></Field>
          <Field label="To"><input type="date" className={`${SEL} w-full`} value={f.end} onChange={(e) => setF({ ...f, end: e.target.value })} /></Field>
          <Field label="Score from" info="score_source">
            <select className={`${SEL} w-full`} value={f.score_source} onChange={(e) => setF({ ...f, score_source: e.target.value })}>
              <option value="auto">Tape, else rebuilt</option><option value="tape">Recorded tape only</option>
              <option value="rebuilt">Rebuilt only</option>
            </select>
          </Field>
          <Field label="Entries from"><input type="time" className={`${SEL} w-full`} value={f.entry_from_s} onChange={(e) => setF({ ...f, entry_from_s: e.target.value })} /></Field>
          <Field label="Entries until"><input type="time" className={`${SEL} w-full`} value={f.entry_until_s} onChange={(e) => setF({ ...f, entry_until_s: e.target.value })} /></Field>
          <Field label="Square-off"><input type="time" max="15:29" className={`${SEL} w-full`} value={f.squareoff_s} onChange={(e) => setF({ ...f, squareoff_s: e.target.value })} /></Field>
          <Field label="Slippage (pts)" info="slippage" align="right">
            <NumberField value={f.slippage_pts} min={0} max={20} step={0.25} width="w-12" onChange={(v) => setF((c) => ({ ...c, slippage_pts: v }))} />
          </Field>
        </div>
        <div className="text-[10.5px] text-gray-500 mb-1">Click an index name to include it. Each index is tested with its own column.</div>
        <IndexTable f={f.per} setIdx={setIdx} head={head} dim={(k) => !f.indices.includes(k)}
          rows={['lots', 'strike', 'call', 'put', 'target', 'stop', 'example', 'expiry', 'confirm']} />
        {running && <div className="text-[12px] text-gray-400 mt-3 flex items-center gap-2"><Loader2 className="w-3.5 h-3.5 animate-spin" />{job.progress} · {job.elapsed_s ?? 0}s</div>}
        {err && <div className="text-[12px] text-red-400 mt-2">{err}</div>}
        <div className="text-[11px] text-gray-500 mt-2.5">
          &quot;Rebuilt&quot; recomputes the score from stored option minutes with the OI Lab&apos;s own scoring code, minus the
          order-book component (depth was never stored). &quot;Tape&quot; uses exactly what the bias tape recorded live.
          Inside one minute the stop is tested before the target, so a candle that touches both counts as a stop.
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
      {r.settings && (
        <div className="text-[11.5px] text-gray-400 space-y-0.5">
          {Object.entries(r.settings).map(([k, s]) => (
            <div key={k}><b className="text-gray-200">{k}</b> · call ≥ {fmtNum(s.call, 0)} · put ≤ {fmtNum(s.put, 0)} · {s.strike} · {s.expiry} · {s.exits}</div>
          ))}
        </div>
      )}
      <Section title="What happened" right={<span className="text-[11px] text-gray-500 mono">{r.span?.start} → {r.span?.end}</span>}>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-9 gap-2">
          <Stat label="Net" value={fmtRupee(o.net)} valueClass={tone(o.net)} sub={`${o.trades} trades`} />
          <Stat label="Win rate" value={isNum(o.win_rate) ? `${fmtNum(o.win_rate, 1)}%` : '—'} />
          <Stat label="Profit factor" value={fmtNum(o.profit_factor, 2)} />
          <Stat label="Max drawdown" value={fmtRupee(-(o.max_drawdown || 0))} valueClass="text-red-400" />
          <Stat label="Target hit" value={isNum(x.target_rate_pct) ? `${fmtNum(x.target_rate_pct, 1)}%` : '—'}
            sub={isNum(x.avg_days_to_target) ? `avg ${fmtNum(x.avg_days_to_target, 1)}d` : ''} />
          <Stat label="Stops" value={fmtInt(x.stops ?? 0)}
            sub={isNum(x.stop_rate_pct) && x.stops ? `${fmtNum(x.stop_rate_pct, 1)}% · avg ${fmtRupee(x.avg_stop_pnl)}` : 'no stop hit'} />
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
        {Object.keys(r.by_index || {}).length > 1 && (
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 mt-2">
            {Object.entries(r.by_index).map(([k, s]) => (
              <Stat key={k} label={k} value={fmtRupee(s.net)} valueClass={tone(s.net)} sub={`${s.trades || 0} · ${isNum(s.win_rate) ? fmtNum(s.win_rate, 0) : '—'}% won`} />
            ))}
          </div>
        )}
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
                {['Signal', 'Score', 'Contract', 'Bought', 'Target', 'Stop', 'Exit', 'Held', 'Peak ×', 'Why', 'Net'].map((h, i) => (
                  <th key={i} className={`px-2 py-1.5 ${[1, 3, 4, 5, 6, 7, 8, 10].includes(i) ? 'text-right' : 'text-left'}`}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {[...(r.trades || [])].reverse().map((t, i) => (
                <tr key={i} className="border-b border-surface-3/40">
                  <td className="px-2 py-1 whitespace-nowrap"><SideBadge side={t.side} /> <span className="text-gray-400 mono">{t.index} {t.signal_date} {t.signal_time}</span>
                    <span className="text-gray-600 ml-1">{t.score_source}</span></td>
                  <td className="px-2 py-1 text-right mono">{fmtNum(t.score, 1)}</td>
                  <td className="px-2 py-1 mono text-gray-400">{t.contract}<span className="text-gray-600 ml-1">{t.strike_choice}</span></td>
                  <td className="px-2 py-1 text-right mono">{fmtNum(t.entry)}</td>
                  <td className="px-2 py-1 text-right mono text-gray-500">{fmtNum(t.target)}</td>
                  <td className="px-2 py-1 text-right mono text-gray-500">{isNum(t.stop) ? fmtNum(t.stop) : '—'}</td>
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
