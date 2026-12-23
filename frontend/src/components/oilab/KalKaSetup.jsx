import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ResponsiveContainer, LineChart, Line, XAxis, YAxis, Tooltip, CartesianGrid,
  BarChart, Bar, ReferenceLine, ReferenceArea, LabelList,
} from 'recharts';
import {
  Activity, Calendar, ChevronLeft, ChevronRight, Compass, Download, Eye, Flame, Gauge,
  Globe, Hash, Layers, LineChart as LineIcon, ListChecks, Loader2, Play,
  Radio, RefreshCw, ShieldAlert, Sparkles, Target, Trophy, TrendingDown,
  TrendingUp, Zap,
} from 'lucide-react';
import { api } from '../../api';
import { useToast } from '../../ToastContext';
import { fmtNum, fmtInt, fmtSignedPct, fmtRupee, isNum, tone, Section, Tip } from './ui';

/**
 * Kal Ka Trading Setup — pre-market report rendered inside X-Ray 2.0.
 *
 * Reads only from /api/index-strategy/oi-lab/xray2/kal-ka-setup/*.
 * Writes nothing to any existing module. 13 numbered section cards.
 */
const INDICES = [
  { k: 'NIFTY',  label: 'NIFTY 50' },
  { k: 'SENSEX', label: 'SENSEX'   },
];

/**
 * Aaj Ka Setup — TODAY's live trading dashboard.
 *
 * Mirror of Kal Ka Setup's header/toggle, but the body is just the live
 * Aaj Ka Call component which itself renders:
 *   • dual CE/PE side cards (greeks, confidence sparklines, payoff curve)
 *   • position sizer
 *   • trend quality + NIFTY vs BN divergence + session CVD sparkline
 *   • intraday levels + OI pulse 4-quadrant
 *   • today's paper-tracked calls ledger
 *   • sticky strip + unread badge + keyboard shortcuts + notifications
 *
 * Kal Ka Setup = plan for TOMORROW. Aaj Ka Setup = act on TODAY. Clean split.
 */
export function AajKaSetup({ indexKey = 'NIFTY' }) {
  const [index, setIndex] = useState(INDICES.some((i) => i.k === indexKey) ? indexKey : 'NIFTY');

  // Shortcut: 1/2 to swap indices, consistent with Kal Ka Setup
  useEffect(() => {
    const handler = (e) => {
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target?.tagName)) return;
      if (e.key === '1') setIndex('NIFTY');
      if (e.key === '2') setIndex('SENSEX');
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  return (
    <div className="space-y-4">
      <div className="card !p-3 flex flex-wrap items-center gap-2 justify-between">
        <div className="flex items-center gap-2">
          <Radio className="w-4 h-4 text-emerald-300" />
          <div className="text-[13px] font-bold text-white">
            Aaj ka trading setup
            <span className="ml-2 text-[11px] text-gray-500 font-normal">
              live · act on today's session
            </span>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex rounded-full bg-surface-2 border border-surface-3 p-0.5">
            {INDICES.map((i) => (
              <button key={i.k}
                onClick={() => setIndex(i.k)}
                className={`px-3 py-1 text-[11px] font-semibold rounded-full transition ${index === i.k ? 'bg-brand-500 text-white' : 'text-gray-400 hover:text-white'}`}>
                {i.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <TickerStrip />

      <AajKaCall index={index} />

      <ClosingDisclaimer />
    </div>
  );
}

export default function KalKaSetup({ indexKey = 'NIFTY' }) {
  const [index, setIndex] = useState(INDICES.some((i) => i.k === indexKey) ? indexKey : 'NIFTY');
  const [snap, setSnap] = useState(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [storyMode, setStoryMode] = useState(false);
  const [card, setCard] = useState(0);

  const load = useCallback(async () => {
    setLoading(true); setErr('');
    try {
      const r = await api.kalSnapshot({ index });
      if (r?.status === 'error') setErr(r.message || 'failed');
      else setSnap(r.payload || null);
    } catch (e) { setErr(String(e.message || e)); }
    finally { setLoading(false); }
  }, [index]);

  const rebuild = useCallback(async () => {
    setLoading(true); setErr('');
    try {
      const r = await api.kalRebuild({ index });
      if (r?.status === 'error') setErr(r.message || 'failed');
      else setSnap(r.payload || null);
    } catch (e) { setErr(String(e.message || e)); }
    finally { setLoading(false); }
  }, [index]);

  useEffect(() => { load(); /* eslint-disable-next-line */ }, [index]);

  const sections = snap?.sections || {};
  const cards = useMemo(() => buildCards(sections, { index, snap }), [sections, index, snap]);

  useEffect(() => { if (card >= cards.length) setCard(0); }, [cards.length, card]);

  // Global shortcuts for index switch + story mode
  useEffect(() => {
    const handler = (e) => {
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target?.tagName)) return;
      if (e.key === '1') { setIndex('NIFTY'); }
      if (e.key === '2') { setIndex('SENSEX'); }
      if (e.key === 's' || e.key === 'S') { setStoryMode((v) => !v); }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="card !p-3 flex flex-wrap items-center gap-2 justify-between">
        <div className="flex items-center gap-2">
          <Compass className="w-4 h-4 text-brand-300" />
          <div className="text-[13px] font-bold text-white">
            Kal ka trading setup
            {snap?.trading_date && <span className="ml-2 text-[11px] text-gray-500 font-normal">
              for <span className="mono text-gray-200">{snap.trading_date}</span>
              {snap.computed_for && <> · computed from <span className="mono text-gray-200">{snap.computed_for}</span></>}
            </span>}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex rounded-full bg-surface-2 border border-surface-3 p-0.5">
            {INDICES.map((i) => (
              <button key={i.k}
                onClick={() => setIndex(i.k)}
                className={`px-3 py-1 text-[11px] font-semibold rounded-full transition ${index === i.k ? 'bg-brand-500 text-white' : 'text-gray-400 hover:text-white'}`}>
                {i.label}
              </button>
            ))}
          </div>
          <button onClick={() => setStoryMode((v) => !v)}
            className={`btn-secondary !py-1 !px-2.5 text-[11px] ${storyMode ? 'bg-brand-500/15 text-brand-300 border-brand-500/40' : ''}`}>
            <Play className="w-3 h-3 inline mr-1" />{storyMode ? 'Exit story' : 'Story mode'}
          </button>
          <button onClick={rebuild} disabled={loading} className="btn-secondary !py-1 !px-2.5 text-[11px]">
            <RefreshCw className={`w-3 h-3 inline mr-1 ${loading ? 'animate-spin' : ''}`} />Rebuild
          </button>
        </div>
      </div>

      <TickerStrip />

      {/* Kal Ka Setup = plan for TOMORROW's session.
          The live/today-focused Aaj Ka Call + intraday panels now live in the
          separate "Aaj Ka Setup" tab next to this one. */}

      {err && <div className="card !p-3 text-[12px] text-red-400">{err}</div>}
      {loading && !snap && <div className="card !p-4 text-[12px] text-gray-500 flex items-center gap-2">
        <Loader2 className="w-4 h-4 animate-spin" /> Building the setup…
      </div>}

      {snap && (storyMode ? (
        <StoryDeck cards={cards} card={card} setCard={setCard} />
      ) : (
        <div className="grid gap-4">
          {cards.map((c, i) => <div key={i}>{c.render()}</div>)}
        </div>
      ))}

      <ClosingDisclaimer />
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────── */
/*                              Ticker strip                                */
/* ─────────────────────────────────────────────────────────────────────── */

function TickerStrip() {
  // Static sample ribbon; wire a real feed later. Kept as context, not data.
  const items = [
    ['SENSEX', '−0.31%'], ['NIFTY', '−0.21%'], ['BANK NIFTY', '−0.68%'],
    ['INDIA VIX', '+2.14%'], ['NIFTY IT', '−0.94%'], ['PSU BANK', '−1.22%'],
    ['FMCG', '+0.11%'], ['DOW', '−0.35%'], ['S&P 500', '−0.42%'],
    ['BRENT', '−0.61%'], ['USD / INR', '+0.11%'], ['RBI REPO', '6.50%'],
  ];
  return (
    <div className="card !p-0 overflow-hidden">
      <div className="flex items-center gap-4 whitespace-nowrap px-3 py-2 text-[11px] overflow-x-auto">
        {items.map(([k, v]) => {
          const neg = v.startsWith('−') || v.startsWith('-');
          const pos = v.startsWith('+');
          return (
            <span key={k} className="inline-flex items-center gap-1.5">
              <span className="text-gray-500 font-semibold">{k}</span>
              <span className={`mono font-bold ${neg ? 'text-red-300' : pos ? 'text-emerald-300' : 'text-gray-200'}`}>{v}</span>
              <span className="text-white/10">·</span>
            </span>
          );
        })}
        <span className="ml-auto text-[10px] text-gray-500">Sample ribbon · wire feed to replace</span>
      </div>
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────── */
/*                       Aaj Ka Call — LIVE recommender                     */
/* ─────────────────────────────────────────────────────────────────────── */

// Prefs keyed in localStorage so they survive page reload.
const PREF = {
  auto:    'qf.aaj.auto',
  int:     'qf.aaj.interval',
  sound:   'qf.aaj.sound',
  toast:   'qf.aaj.toast',
  notify:  'qf.aaj.notify',
  density: 'qf.aaj.density',    // 'comfortable' | 'dense'
};
const readPref = (k, d) => {
  try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); }
  catch { return d; }
};
const writePref = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };

/**
 * Short "ding" via the Web Audio API — no audio file, no external asset.
 * Called only when the recommendation actually flips, never on every tick.
 */
function ping(type = 'flip') {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const now = ctx.currentTime;
    const freqs = type === 'win'  ? [660, 880, 1100]
                : type === 'loss' ? [440, 330]
                : /* flip */         [520, 780];
    freqs.forEach((f, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'sine'; o.frequency.value = f;
      o.connect(g); g.connect(ctx.destination);
      const t0 = now + i * 0.11;
      g.gain.setValueAtTime(0, t0);
      g.gain.linearRampToValueAtTime(0.14, t0 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.18);
      o.start(t0); o.stop(t0 + 0.2);
    });
    setTimeout(() => ctx.close().catch(() => {}), 800);
  } catch {}
}

/**
 * Sparkline — tiny inline SVG, 60×20 default. Points are plain numbers.
 * Used for confidence history per side and session CVD.
 */
function Sparkline({ values, w = 80, h = 22, stroke = '#60a5fa', fill }) {
  if (!values || values.length < 2) return <svg width={w} height={h} />;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = Math.max(1, max - min);
  const step = w / (values.length - 1);
  const pts = values.map((v, i) => [i * step, h - ((v - min) / span) * h]);
  const d = pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const last = pts[pts.length - 1];
  return (
    <svg width={w} height={h} className="overflow-visible">
      {fill && <path d={`${d} L${w},${h} L0,${h} Z`} fill={fill} opacity="0.3" />}
      <path d={d} fill="none" stroke={stroke} strokeWidth="1.3" />
      <circle cx={last[0]} cy={last[1]} r="1.8" fill={stroke} />
    </svg>
  );
}

/** Download today's paper calls as a CSV file. Pure client-side. */
function exportCSV(rows, index) {
  if (!rows?.length) return;
  const cols = ['opened_at', 'direction', 'strike', 'moneyness', 'entry_premium',
                'sl_premium', 'tgt_premium', 'last_premium',
                'peak_premium', 'trough_premium', 'net_premium_pts',
                'result', 'rr', 'bias', 'score'];
  const esc = (v) => {
    if (v == null) return '';
    const s = String(v);
    return /[,"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [cols.join(',')];
  for (const r of rows) lines.push(cols.map((c) => esc(r[c])).join(','));
  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `aaj-ka-call-${index}-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

function AajKaCall({ index }) {
  const toast = useToast();
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [auto, setAuto] = useState(() => readPref(PREF.auto, true));
  const [interval, setIntervalSecs] = useState(() => readPref(PREF.int, 25));
  const [soundOn, setSoundOn] = useState(() => readPref(PREF.sound, true));
  const [toastOn, setToastOn] = useState(() => readPref(PREF.toast, true));
  const [notifyOn, setNotifyOn] = useState(() => readPref(PREF.notify, false));
  const [density, setDensity] = useState(() => readPref(PREF.density, 'comfortable'));
  const [lastAt, setLastAt] = useState(null);
  const [log, setLog] = useState({ rows: [], totals: null });
  const [, setNowTick] = useState(0);
  const prevCallRef = useRef(null);
  const firstLoadRef = useRef(true);
  const confHistRef = useRef({ CE: [], PE: [] });   // last ~60 confidence values per side
  const [confRevision, setConfRevision] = useState(0);
  const [unread, setUnread] = useState(false);
  const [livePulse, setLivePulse] = useState(null); // {spot, change, change_pct, at}
  const cardRef = useRef(null);
  // Observe a zero-height sentinel ABOVE the sticky-strip insertion point, not
  // the main card itself. Observing the card creates a feedback loop: when the
  // sticky strip renders it pushes the card down past the rootMargin, the IO
  // fires again, the strip vanishes, the card shifts back up, and the whole
  // cycle rapidly flickers while scrolling. The sentinel's position is stable
  // regardless of whether the strip is rendered, so the IO stays stable too.
  const sentinelRef = useRef(null);
  const [showStickyStrip, setShowStickyStrip] = useState(false);

  useEffect(() => writePref(PREF.auto, auto), [auto]);
  useEffect(() => writePref(PREF.int, interval), [interval]);
  useEffect(() => writePref(PREF.sound, soundOn), [soundOn]);
  useEffect(() => writePref(PREF.toast, toastOn), [toastOn]);
  useEffect(() => writePref(PREF.notify, notifyOn), [notifyOn]);
  useEffect(() => writePref(PREF.density, density), [density]);

  // Request browser notification permission once when the user turns notify on.
  useEffect(() => {
    if (!notifyOn || typeof Notification === 'undefined') return;
    if (Notification.permission === 'default') Notification.requestPermission().catch(() => {});
  }, [notifyOn]);

  const pushNotify = useCallback((title, body) => {
    try {
      if (!notifyOn || typeof Notification === 'undefined') return;
      if (Notification.permission !== 'granted') return;
      const n = new Notification(title, { body, silent: true, tag: 'aaj-ka-call' });
      setTimeout(() => n.close(), 8000);
    } catch {}
  }, [notifyOn]);

  // Light live-spot ticker — polled every 2s, independent of the 25s heavy call
  useEffect(() => {
    let alive = true;
    const pull = async () => {
      try {
        const r = await api.kalAajSpot({ index });
        if (alive && r?.status !== 'error' && r?.payload) setLivePulse(r.payload);
      } catch {}
    };
    pull();
    const id = setInterval(pull, 2000);
    return () => { alive = false; clearInterval(id); };
  }, [index]);

  // IntersectionObserver for the sticky strip — observes the sentinel above
  // the strip insertion point so the strip's own rendering can never shift the
  // observed element and re-trigger the IO (which would thrash the layout).
  useEffect(() => {
    if (!sentinelRef.current || typeof IntersectionObserver === 'undefined') return undefined;
    const io = new IntersectionObserver(
      ([entry]) => setShowStickyStrip(!entry.isIntersecting),
      { rootMargin: '0px 0px 0px 0px' },
    );
    io.observe(sentinelRef.current);
    return () => io.disconnect();
  }, []);

  // Keyboard shortcuts
  useEffect(() => {
    const handler = (e) => {
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target?.tagName)) return;
      if (e.key === 'r' || e.key === 'R') { e.preventDefault(); load(); }
      if (e.key === 'a' || e.key === 'A') { e.preventDefault(); setAuto((v) => !v); }
      if (e.key === 'd' || e.key === 'D') { e.preventDefault(); setDensity((d) => d === 'dense' ? 'comfortable' : 'dense'); }
      if (e.key === 'Escape' && unread) { e.preventDefault(); setUnread(false); }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unread]);

  const loadLog = useCallback(async () => {
    try {
      const r = await api.kalAajLog({ index });
      if (r?.status !== 'error') setLog({ rows: r?.rows || [], totals: r?.totals || null });
    } catch {}
  }, [index]);

  const load = useCallback(async () => {
    setBusy(true); setErr('');
    try {
      const r = await api.kalAajSetup({ index });
      if (r?.status === 'error') { setErr(r.message || 'failed'); return; }
      const payload = r.payload || null;
      setData(payload); setLastAt(Date.now());

      // Change detection — sound + toast on flip, not on every poll
      const rec = payload?.recommendation || {};
      const tracker = payload?.tracker || {};
      const sig = {
        verdict: rec.verdict || 'WAIT',
        direction: rec.direction || null,
        strike: rec.strike || null,
      };
      const prev = prevCallRef.current;
      const isFirst = firstLoadRef.current;
      firstLoadRef.current = false;

      if (!isFirst && prev) {
        const flipped = tracker.flipped
          || prev.verdict !== sig.verdict
          || prev.direction !== sig.direction
          || prev.strike !== sig.strike;
        if (flipped) {
          if (soundOn) ping('flip');
          const msg = sig.verdict === 'TRADE'
            ? `Aaj Ka Call — ${index} ${sig.strike} ${sig.direction} @ ₹${rec.premium ?? '—'}`
            : `Aaj Ka Call — WAIT: ${rec.reason || 'no edge'}`;
          if (toastOn) {
            if (sig.verdict === 'TRADE') toast.success(msg, 7000);
            else toast.warning(msg, 7000);
          }
          pushNotify(`Aaj Ka Call · ${index}`, msg);
          setUnread(true);
          try { cardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch {}
        }
        // Closed events from the server-side paper tracker
        if (tracker.closed === 'WIN') {
          if (soundOn) ping('win');
          if (toastOn) toast.success(`Previous ${index} call HIT TARGET`);
          pushNotify(`Aaj Ka Call · ${index}`, `Previous call HIT TARGET`);
        } else if (tracker.closed === 'LOSS') {
          if (soundOn) ping('loss');
          if (toastOn) toast.error(`Previous ${index} call hit stop loss`);
          pushNotify(`Aaj Ka Call · ${index}`, `Previous call hit stop loss`);
        }
      }
      prevCallRef.current = sig;

      // Confidence history per side — 60 pts ≈ 25 minutes at 25s cadence
      const sides = payload?.recommendation?.sides || {};
      const history = confHistRef.current;
      ['CE', 'PE'].forEach((k) => {
        const c = sides[k]?.confidence;
        if (typeof c === 'number') {
          history[k] = [...(history[k] || []), c].slice(-60);
        }
      });
      setConfRevision((v) => v + 1);

      // Refresh log for the Today's Calls panel every time the call might have changed
      if (tracker.new || tracker.closed || tracker.flipped) await loadLog();
    } catch (e) { setErr(String(e.message || e)); }
    finally { setBusy(false); }
  }, [index, soundOn, toastOn, toast, loadLog]);

  useEffect(() => { firstLoadRef.current = true; prevCallRef.current = null;
                     load(); loadLog(); /* eslint-disable-next-line */ }, [index]);
  useEffect(() => {
    if (!auto) return undefined;
    const id = setInterval(load, Math.max(10, interval) * 1000);
    return () => clearInterval(id);
  }, [auto, interval, load]);
  useEffect(() => {
    const id = setInterval(() => setNowTick((t) => t + 1), 1000);
    return () => clearInterval(id);
  }, []);

  const ageSec = lastAt ? Math.max(0, Math.round((Date.now() - lastAt) / 1000)) : null;
  const rec = data?.recommendation || null;
  const verdict = rec?.verdict || '—';
  const isTrade = verdict === 'TRADE';
  const dir = rec?.direction;
  const toneCls = isTrade
    ? (dir === 'CE' ? 'from-emerald-500/15 to-emerald-500/5 border-emerald-500/40'
                    : 'from-red-500/15 to-red-500/5 border-red-500/40')
    : 'from-amber-500/10 to-amber-500/5 border-amber-500/30';

  const isDense = density === 'dense';
  const confHist = confHistRef.current; // referenced; confRevision forces re-render

  return (
    <div className={`space-y-3 ${isDense ? 'text-[11px]' : ''}`}>
      {/* Sentinel — its position never shifts when the sticky strip renders
          below it, so the IO stays stable (no layout-thrash flicker). */}
      <div ref={sentinelRef} aria-hidden="true" style={{ height: 1, margin: 0, padding: 0 }} />

      {/* STICKY STRIP — appears when the sentinel scrolls out of view */}
      {showStickyStrip && rec && (
        <StickyAajStrip index={index} rec={rec} live={livePulse} onDismiss={() => {
          setUnread(false);
          cardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }} unread={unread} />
      )}

      <div ref={cardRef} className={`rounded-xl border bg-gradient-to-br ${toneCls} ${isDense ? 'p-2' : 'p-3'} ${unread ? 'ring-2 ring-brand-400/60' : ''}`}>
        {/* header row */}
        <div className="flex items-center gap-2 mb-2 flex-wrap">
          <Radio className={`w-4 h-4 ${isTrade ? (dir === 'CE' ? 'text-emerald-300' : 'text-red-300') : 'text-amber-300'}`} />
          <span className="text-[12px] font-black uppercase tracking-[0.15em] text-white">Aaj Ka Call</span>
          {unread && (
            <button onClick={() => setUnread(false)} className="ml-1" title="Click to dismiss (Esc)">
              <span className="relative inline-block w-2.5 h-2.5">
                <span className="absolute inset-0 rounded-full bg-brand-400 animate-ping opacity-75" />
                <span className="absolute inset-0 rounded-full bg-brand-400" />
              </span>
            </button>
          )}
          <Pill cls={isTrade ? (dir === 'CE' ? 'bg-emerald-500/20 text-emerald-300' : 'bg-red-500/20 text-red-300')
                             : 'bg-amber-500/20 text-amber-300'}>
            {verdict}{isTrade && dir ? ` · ${dir}` : ''}
          </Pill>

          {/* Live spot pulse */}
          {livePulse?.ok && (
            <div className="flex items-center gap-1.5 ml-1 px-2 py-0.5 rounded-full border border-surface-3 bg-surface-1/80">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
              <span className="mono text-[11px] font-bold text-white tabular-nums">{fmtNum(livePulse.spot, 2)}</span>
              {isNum(livePulse.change) && (
                <span className={`mono text-[10px] font-bold ${livePulse.change >= 0 ? 'text-emerald-300' : 'text-red-300'}`}>
                  {livePulse.change >= 0 ? '+' : ''}{fmtNum(livePulse.change, 2)} ({fmtSignedPct((livePulse.change_pct || 0) / 100, 2)})
                </span>
              )}
              <span className="text-[9px] text-gray-500 mono">{livePulse.at}</span>
            </div>
          )}

          <span className="text-[10px] text-gray-400 ml-1">
            {auto ? `every ${interval}s` : 'paused'}
          </span>
          <div className="ml-auto flex items-center gap-2 flex-wrap">
            <span className="text-[10px] text-gray-500 mono">
              {ageSec != null ? `${ageSec}s ago` : '—'}
            </span>
            <label className="text-[10px] text-gray-400 flex items-center gap-1 cursor-pointer select-none" title="Tone on flip">
              <input type="checkbox" checked={soundOn} onChange={(e) => setSoundOn(e.target.checked)} className="accent-brand-500 w-3 h-3" />
              sound
            </label>
            <label className="text-[10px] text-gray-400 flex items-center gap-1 cursor-pointer select-none" title="Toast on flip">
              <input type="checkbox" checked={toastOn} onChange={(e) => setToastOn(e.target.checked)} className="accent-brand-500 w-3 h-3" />
              toast
            </label>
            <label className="text-[10px] text-gray-400 flex items-center gap-1 cursor-pointer select-none" title="Browser notification (works in background)">
              <input type="checkbox" checked={notifyOn} onChange={(e) => setNotifyOn(e.target.checked)} className="accent-brand-500 w-3 h-3" />
              notify
            </label>
            <label className="text-[10px] text-gray-400 flex items-center gap-1 cursor-pointer select-none" title="Auto-refresh (A)">
              <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} className="accent-brand-500 w-3 h-3" />
              auto
            </label>
            <select value={interval} onChange={(e) => setIntervalSecs(Number(e.target.value))}
              className="bg-surface-2 border border-surface-3 rounded text-[10px] px-1 py-0.5 text-gray-300">
              <option value={10}>10s</option><option value={15}>15s</option>
              <option value={25}>25s</option><option value={45}>45s</option><option value={90}>90s</option>
            </select>
            <button onClick={() => setDensity((d) => d === 'dense' ? 'comfortable' : 'dense')}
              className="btn-secondary !py-0.5 !px-2 text-[10px]"
              title="Density (D)">
              {density === 'dense' ? 'dense' : 'roomy'}
            </button>
            <button onClick={load} disabled={busy} className="btn-secondary !py-0.5 !px-2 text-[10px]" title="Refresh (R)">
              <RefreshCw className={`w-3 h-3 inline mr-1 ${busy ? 'animate-spin' : ''}`} />now
            </button>
          </div>
        </div>

        {err && <div className="text-[11.5px] text-red-400 mb-2">{err}</div>}

        {!rec ? (
          <div className="text-[11.5px] text-gray-500 italic">Building…</div>
        ) : (
          <DualSidePanel rec={rec} index={index} confHist={confHist} />
        )}
      </div>

      {/* ── SECTION: Market microstructure — strike posture + levels ── */}
      <SectionBanner
        icon={<Zap className="w-3.5 h-3.5 text-amber-300" />}
        title="Market Microstructure"
        subtitle="which strike is bullish · bearish · writers vs holders · key intraday levels"
      />
      <div className="grid gap-3 md:grid-cols-2">
        <OIPulseCard data={data?.oi_pulse} />
        <IntradayLevelsCard data={data?.intraday_levels} spot={rec?.spot} />
      </div>

      {/* ── SECTION: Trend regime — is it even tradeable right now ── */}
      <SectionBanner
        icon={<Activity className="w-3.5 h-3.5 text-brand-300" />}
        title="Trend Regime"
        subtitle="trending vs chop · NIFTY vs BN alignment · session buyer/seller dominance"
      />
      <div className="grid gap-3 md:grid-cols-3">
        <TrendQualityCard data={data?.trend_quality} />
        <DivergenceCard data={data?.divergence} />
        <CVDCard data={data?.cvd_series} />
      </div>

      {/* ── SECTION: Sizing + paper tracker ── */}
      <SectionBanner
        icon={<Target className="w-3.5 h-3.5 text-emerald-300" />}
        title="Sizing & Paper Tracker"
        subtitle="risk-based lot sizing · today's paper-tracked calls"
      />
      <PositionSizer rec={rec} index={index} />
      <TodaysCalls index={index} data={log} reload={loadLog} />

      {/* Keyboard hint strip */}
      <div className="text-[10px] text-gray-600 flex items-center gap-3 flex-wrap">
        <span>kbd:</span>
        <Kbd>R</Kbd><span>refresh</span>
        <Kbd>A</Kbd><span>auto</span>
        <Kbd>D</Kbd><span>density</span>
        <Kbd>Esc</Kbd><span>dismiss unread</span>
      </div>
    </div>
  );
}

function Kbd({ children }) {
  return <kbd className="px-1 py-0.5 rounded border border-surface-3 bg-surface-2 text-gray-400 text-[9.5px] mono">{children}</kbd>;
}

/**
 * Format a server timestamp in IST (Asia/Kolkata, UTC+5:30).
 *
 * The server writes naive-UTC timestamps via ``datetime.utcnow()`` — a
 * value like "2026-12-19T05:31:00" with NO timezone suffix. ECMAScript
 * parses a naked local-looking ISO string as the BROWSER's local time,
 * which is wrong twice over: wrong instant on anything but UTC browsers,
 * and wrong display on anything but IST browsers. So:
 *   1. If the string carries a Z or ±HH:MM, trust it.
 *   2. Otherwise append 'Z' — the server's convention — so we anchor it
 *      to the right instant in time.
 *   3. Always format with ``timeZone: 'Asia/Kolkata'`` so the shown
 *      clock matches the exchange clock, whatever the browser's locale.
 */
function fmtIST(raw) {
  if (!raw) return '—';
  try {
    let s = String(raw);
    const hasTz = /[zZ]|[+-]\d\d:?\d\d$/.test(s);
    const d = new Date(hasTz ? s : s + 'Z');
    if (Number.isNaN(d.getTime())) return String(raw);
    return d.toLocaleTimeString('en-IN', {
      hour: '2-digit', minute: '2-digit',
      hour12: false, timeZone: 'Asia/Kolkata',
    });
  } catch {
    return String(raw);
  }
}

/**
 * SectionBanner — thin horizontal strip that labels the next block.
 * Added so Aaj Ka Setup's major sections (Microstructure, Trend Regime, Sizing)
 * are impossible to miss when scanning the page.
 */
function SectionBanner({ icon, title, subtitle }) {
  return (
    <div className="flex items-center gap-2 pt-2 pb-1 border-b border-surface-3">
      {icon}
      <span className="text-[11px] font-black uppercase tracking-[0.18em] text-white">{title}</span>
      {subtitle && <span className="text-[10px] text-gray-500 font-normal normal-case tracking-normal">· {subtitle}</span>}
    </div>
  );
}

/* ── Sticky Aaj Ka Call strip ───────────────────────────────────────── */

function StickyAajStrip({ index, rec, live, onDismiss, unread }) {
  const primary = rec?.sides?.[rec?.primary_side];
  return (
    <div className="sticky top-0 z-30 -mx-2 px-2 py-1 bg-surface-1/95 backdrop-blur border-b border-surface-3 flex items-center gap-2 text-[11px] flex-wrap">
      <Radio className={`w-3.5 h-3.5 ${primary?.direction === 'CE' ? 'text-emerald-300' : primary?.direction === 'PE' ? 'text-red-300' : 'text-amber-300'}`} />
      <span className="font-bold text-white">{index}</span>
      {primary ? (
        <>
          <Pill cls={primary.direction === 'CE' ? 'bg-emerald-500/20 text-emerald-300' : 'bg-red-500/20 text-red-300'}>
            {primary.strike} {primary.direction}
          </Pill>
          {primary.premium != null && <span className="mono text-white font-bold">@ ₹{primary.premium}</span>}
          <Pill cls="bg-brand-500/15 text-brand-300">{primary.status} {primary.confidence}%</Pill>
          {primary.greeks?.theta_burn_inr_per_hour != null && (
            <span className={`mono ${primary.greeks.theta_burn_inr_per_hour >= 300 ? 'text-red-300' : primary.greeks.theta_burn_inr_per_hour >= 100 ? 'text-amber-300' : 'text-gray-400'}`}>
              θ −₹{primary.greeks.theta_burn_inr_per_hour}/hr
            </span>
          )}
        </>
      ) : (
        <Pill cls="bg-amber-500/15 text-amber-300">WAIT · {rec?.reason || 'no edge'}</Pill>
      )}
      {live?.ok && (
        <span className="mono text-[11px] text-gray-300 ml-1">{fmtNum(live.spot, 2)}
          <span className={`ml-1 text-[10px] ${(live.change || 0) >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
            {(live.change || 0) >= 0 ? '+' : ''}{fmtNum(live.change, 2)}
          </span>
        </span>
      )}
      <button onClick={onDismiss}
        className="ml-auto btn-secondary !py-0.5 !px-2 text-[10px]"
        title="Jump to the Aaj Ka Call card">
        {unread ? 'new · view' : 'view'}
      </button>
    </div>
  );
}

/* ── Trend-Quality card ─────────────────────────────────────────────── */

function TrendQualityCard({ data }) {
  const ok = data?.ok;
  const verdict = data?.verdict;
  const score = data?.score;
  const cls = verdict === 'trending' ? 'from-emerald-500/15 to-emerald-500/5 border-emerald-500/40 text-emerald-300'
             : verdict === 'chop' ? 'from-red-500/15 to-red-500/5 border-red-500/40 text-red-300'
             : 'from-amber-500/10 to-amber-500/5 border-amber-500/30 text-amber-300';
  return (
    <div className={`rounded-lg border bg-gradient-to-br ${ok ? cls : 'from-surface-2 to-surface-1 border-surface-3'} p-3`}>
      <div className="text-[10px] uppercase tracking-wider text-gray-500 font-bold flex items-center gap-1.5">
        <Activity className="w-3 h-3" />Trend Quality
      </div>
      {!ok ? <div className="text-[11px] text-gray-500 italic mt-1">{data?.why || 'not available'}</div> : (
        <>
          <div className="flex items-baseline gap-2 mt-1">
            <div className="text-2xl font-black mono text-white tabular-nums">{score}</div>
            <div className="text-[12px] font-bold uppercase tracking-wider">{verdict}</div>
          </div>
          <div className="mt-1 h-1.5 rounded bg-surface-3 overflow-hidden">
            <div className={`h-full ${verdict === 'trending' ? 'bg-emerald-500' : verdict === 'chop' ? 'bg-red-500' : 'bg-amber-500'}`}
              style={{ width: `${score}%` }} />
          </div>
          <div className="mt-1.5 flex flex-wrap gap-1">
            {(data.factors || []).map((f, i) => <Pill key={i}>{f}</Pill>)}
          </div>
        </>
      )}
    </div>
  );
}

/* ── Divergence card ─────────────────────────────────────────────────── */

function DivergenceCard({ data }) {
  const ok = data?.ok;
  const verdict = data?.verdict;
  const cls = verdict === 'ALIGNED' ? 'border-emerald-500/40'
             : verdict === 'DIVERGING' ? 'border-red-500/40'
             : 'border-surface-3';
  return (
    <div className={`rounded-lg border bg-surface-2/40 p-3 ${cls}`}>
      <div className="text-[10px] uppercase tracking-wider text-gray-500 font-bold flex items-center gap-1.5">
        <Compass className="w-3 h-3" />NIFTY vs BANK NIFTY
      </div>
      {!ok ? <div className="text-[11px] text-gray-500 italic mt-1">{data?.why || 'not available'}</div> : (
        <>
          <div className="grid grid-cols-2 gap-2 mt-1 text-[11.5px]">
            <div>
              <div className="text-[10px] text-gray-500">NIFTY</div>
              <div className={`mono font-bold ${(data.nifty_pct || 0) >= 0 ? 'text-emerald-300' : 'text-red-300'}`}>
                {(data.nifty_pct || 0) >= 0 ? '+' : ''}{data.nifty_pct}%
              </div>
              <div className="text-[9.5px] text-gray-500 mono">{fmtNum(data.nifty_close, 2)}</div>
            </div>
            <div>
              <div className="text-[10px] text-gray-500">BANK NIFTY</div>
              <div className={`mono font-bold ${(data.banknifty_pct || 0) >= 0 ? 'text-emerald-300' : 'text-red-300'}`}>
                {(data.banknifty_pct || 0) >= 0 ? '+' : ''}{data.banknifty_pct}%
              </div>
              <div className="text-[9.5px] text-gray-500 mono">{fmtNum(data.banknifty_close, 2)}</div>
            </div>
          </div>
          <div className="mt-2 flex items-center gap-2">
            <Pill cls={verdict === 'ALIGNED' ? 'bg-emerald-500/15 text-emerald-300'
                     : verdict === 'DIVERGING' ? 'bg-red-500/15 text-red-300'
                     : verdict === 'BN_LEADING' ? 'bg-brand-500/15 text-brand-300'
                     : verdict === 'BN_LAGGING' ? 'bg-amber-500/15 text-amber-300'
                     : 'bg-surface-3 text-gray-300'}>
              {verdict}
            </Pill>
            {data.leader && <span className="text-[10px] text-gray-400">leader: {data.leader}</span>}
            <span className="text-[10px] text-gray-500 ml-auto mono">Δ {data.diff}%</span>
          </div>
        </>
      )}
    </div>
  );
}

/* ── Session CVD sparkline ──────────────────────────────────────────── */

function CVDCard({ data }) {
  const pts = (data || []).map((r) => r.cvd);
  const last = pts.length ? pts[pts.length - 1] : null;
  const up = (last || 0) >= 0;
  return (
    <div className="rounded-lg border border-surface-3 bg-surface-2/40 p-3">
      <div className="text-[10px] uppercase tracking-wider text-gray-500 font-bold flex items-center gap-1.5">
        <Activity className="w-3 h-3" />Session CVD
      </div>
      {pts.length < 2 ? <div className="text-[11px] text-gray-500 italic mt-1">no intraday bars yet</div> : (
        <>
          <div className="flex items-baseline gap-2 mt-1">
            <div className={`mono text-xl font-black ${up ? 'text-emerald-300' : 'text-red-300'}`}>
              {up ? '+' : ''}{fmtNum(last, 2)}
            </div>
            <div className="text-[10px] text-gray-500">cumulative volume delta</div>
          </div>
          <div className="mt-1">
            <Sparkline values={pts} w={220} h={34} stroke={up ? '#10b981' : '#ef4444'}
              fill={up ? '#10b981' : '#ef4444'} />
          </div>
          <div className="text-[9.5px] text-gray-500 mt-1">Positive = buyer-dominant session · Negative = seller-dominant</div>
        </>
      )}
    </div>
  );
}

/* ── Position sizer — localStorage-only ─────────────────────────────── */

function PositionSizer({ rec, index }) {
  const [capital, setCapital] = useState(() => {
    try { return Number(localStorage.getItem('qf.sizer.capital')) || 100000; } catch { return 100000; }
  });
  const [riskPct, setRiskPct] = useState(() => {
    try { return Number(localStorage.getItem('qf.sizer.risk_pct')) || 1; } catch { return 1; }
  });
  useEffect(() => { try { localStorage.setItem('qf.sizer.capital', String(capital)); } catch {} }, [capital]);
  useEffect(() => { try { localStorage.setItem('qf.sizer.risk_pct', String(riskPct)); } catch {} }, [riskPct]);

  // Resolve SL per unit from the primary side, if any
  const primary = rec?.sides?.[rec?.primary_side];
  const slOpt = primary?.sl_opt_pts;
  const lotSize = primary?.greeks?.lot_size;
  const maxLossInr = Math.max(1, (Number(capital) || 0) * (Number(riskPct) || 0) / 100);
  let maxUnits = null, maxLots = null, lossAtMax = null;
  if (slOpt && lotSize) {
    maxUnits = Math.floor(maxLossInr / slOpt);
    maxLots = Math.floor(maxUnits / lotSize);
    lossAtMax = Math.round((maxLots || 0) * lotSize * slOpt);
  }

  return (
    <div className="rounded-lg border border-surface-3 bg-surface-2/40 px-3 py-2 flex flex-wrap items-center gap-3 text-[11.5px]">
      <span className="flex items-center gap-1.5 text-[11px] font-bold text-white uppercase tracking-wider">
        <Target className="w-3.5 h-3.5 text-brand-300" />
        Position Sizer
      </span>
      <label className="flex items-center gap-1.5">
        <span className="text-[10px] text-gray-500 uppercase">capital ₹</span>
        <input type="number" min={1000} step={10000} value={capital}
          onChange={(e) => setCapital(Number(e.target.value))}
          className="bg-surface-1 border border-surface-3 rounded px-2 py-0.5 w-28 mono text-right text-gray-200 text-[11px]" />
      </label>
      <label className="flex items-center gap-1.5">
        <span className="text-[10px] text-gray-500 uppercase">risk %</span>
        <input type="number" min={0.1} max={10} step={0.1} value={riskPct}
          onChange={(e) => setRiskPct(Number(e.target.value))}
          className="bg-surface-1 border border-surface-3 rounded px-2 py-0.5 w-16 mono text-right text-gray-200 text-[11px]" />
      </label>
      <span className="text-[10px] text-gray-500">
        max loss {fmtRupee(maxLossInr)}
      </span>
      <div className="ml-auto">
        {maxLots != null && maxLots > 0 && slOpt ? (
          <div className="flex items-center gap-2">
            <Pill cls="bg-emerald-500/15 text-emerald-300">
              Max {maxLots} lot{maxLots > 1 ? 's' : ''} ({maxLots * lotSize} qty)
            </Pill>
            <span className="text-[10px] text-gray-500">risk if SL hits: {fmtRupee(lossAtMax)}</span>
          </div>
        ) : rec?.verdict !== 'TRADE' ? (
          <span className="text-[10px] text-gray-500 italic">no armed call — nothing to size</span>
        ) : (
          <span className="text-[10px] text-gray-500 italic">no lot size / SL data</span>
        )}
      </div>
    </div>
  );
}

/* ── Intraday Levels — VWAP / ORB / PDH-PDL-PDC ─────────────────────── */

function IntradayLevelsCard({ data, spot }) {
  if (!data || data.ok === false) {
    return (
      <div className="card !p-3">
        <div className="text-[12px] font-bold text-white mb-1 flex items-center gap-1.5">
          <Compass className="w-3.5 h-3.5 text-brand-300" />Intraday Levels
        </div>
        <div className="text-[11px] text-gray-500 italic">
          {data?.vwap?.why || data?.why || 'intraday bars not available yet today'}
        </div>
      </div>
    );
  }
  const v = data.vwap || {};
  const o = data.orb || {};
  const p = data.prev_day || {};
  const Row = ({ label, level, cls = 'text-gray-200' }) => {
    if (!isNum(level)) return null;
    const dist = isNum(spot) ? spot - level : null;
    return (
      <div className="flex items-center justify-between gap-2 py-0.5 border-b border-surface-3/50 last:border-0">
        <span className="text-[10.5px] text-gray-500 uppercase tracking-wider w-20">{label}</span>
        <span className={`mono text-[11.5px] font-semibold ${cls}`}>{fmtNum(level, 2)}</span>
        {dist != null && (
          <span className={`mono text-[10px] w-16 text-right ${dist >= 0 ? 'text-emerald-400/70' : 'text-red-400/70'}`}>
            {dist >= 0 ? '+' : ''}{dist.toFixed(1)}
          </span>
        )}
      </div>
    );
  };
  return (
    <div className="card !p-3">
      <div className="text-[12px] font-bold text-white mb-2 flex items-center gap-1.5">
        <Compass className="w-3.5 h-3.5 text-brand-300" />Intraday Levels
        {v.proxy && <Pill cls="bg-amber-500/15 text-amber-300">RANGE PROXY</Pill>}
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <div>
          <div className="text-[9.5px] uppercase tracking-wider text-brand-300/70 mb-1">VWAP</div>
          <Row label="VWAP"   level={v.vwap}   cls="text-brand-300" />
          <Row label="+1σ"    level={v.upper}  cls="text-emerald-300/80" />
          <Row label="−1σ"    level={v.lower}  cls="text-red-300/80" />
          <Row label="+2σ"    level={v.upper2} cls="text-emerald-300/60" />
          <Row label="−2σ"    level={v.lower2} cls="text-red-300/60" />
        </div>
        <div>
          <div className="text-[9.5px] uppercase tracking-wider text-amber-300/70 mb-1">
            ORB ({o.minutes}m)
            {o.broken && <Pill cls={`ml-1 ${o.broken === 'up' ? 'bg-emerald-500/15 text-emerald-300' : o.broken === 'down' ? 'bg-red-500/15 text-red-300' : 'bg-amber-500/15 text-amber-300'}`}>broke {o.broken}</Pill>}
          </div>
          <Row label="ORB Hi" level={o.high} cls="text-emerald-300" />
          <Row label="ORB Lo" level={o.low}  cls="text-red-300" />
          <div className="text-[9.5px] uppercase tracking-wider text-gray-400 mt-2 mb-1">
            Prev Day {p.date ? `· ${p.date}` : ''}
          </div>
          <Row label="PDH"    level={p.pdh} cls="text-emerald-300" />
          <Row label="PDL"    level={p.pdl} cls="text-red-300" />
          <Row label="PDC"    level={p.pdc} cls="text-gray-200" />
          <Row label="PDV"    level={p.pdv} cls="text-brand-300/80" />
        </div>
      </div>
      <div className="text-[9.5px] text-gray-500 mt-2">
        Distance column shows spot − level. Positive = spot above; negative = spot below.
      </div>
    </div>
  );
}

/* ── OI Pulse — 4-quadrant interpretation ───────────────────────────── */

const ACTION_CLS = {
  SHORT_COVER:  { bg: 'bg-emerald-500/15 text-emerald-300', hint: 'bullish' },
  FRESH_SHORT:  { bg: 'bg-red-500/15 text-red-300',         hint: 'bearish' },
  LONG_BUILDUP: { bg: 'bg-brand-500/15 text-brand-300',     hint: 'mild bull' },
  LONG_UNWIND:  { bg: 'bg-amber-500/15 text-amber-300',     hint: 'mild bear' },
};

function OIPulseCard({ data }) {
  if (!data || data.ok === false) {
    return (
      <div className="card !p-3">
        <div className="text-[12px] font-bold text-white mb-1 flex items-center gap-1.5">
          <Zap className="w-3.5 h-3.5 text-brand-300" />OI Pulse
        </div>
        <div className="text-[11px] text-gray-500 italic">{data?.why || 'chain unavailable'}</div>
      </div>
    );
  }
  const ce = data.ce_actions || [];
  const pe = data.pe_actions || [];
  const posture = data.posture || {};
  const postureCls = /BULLISH/.test(posture.verdict) ? 'bg-emerald-500/15 text-emerald-300'
                   : /BEARISH/.test(posture.verdict) ? 'bg-red-500/15 text-red-300'
                   : /RANGE/.test(posture.verdict) ? 'bg-amber-500/15 text-amber-300'
                   : /VOLATILE/.test(posture.verdict) ? 'bg-brand-500/15 text-brand-300'
                   : 'bg-surface-3 text-gray-300';
  const fmtOI = (v) => {
    const n = Math.abs(Number(v) || 0);
    if (n >= 1e7) return `${(n / 1e7).toFixed(1)}Cr`;
    if (n >= 1e5) return `${(n / 1e5).toFixed(1)}L`;
    if (n >= 1e3) return `${(n / 1e3).toFixed(0)}K`;
    return String(Math.round(n));
  };
  const Row = ({ r }) => {
    const act = ACTION_CLS[r.action] || {};
    const sign = r.oi_chg >= 0 ? '+' : '−';
    return (
      <div className="flex items-center gap-2 py-0.5 text-[11px]" title={r.meaning}>
        <span className="mono text-gray-200 w-14">{r.strike}</span>
        <Pill cls={act.bg}>{r.action.replace('_', ' ')}</Pill>
        <span className={`mono text-[10.5px] w-16 text-right ${r.oi_chg >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
          {sign}{fmtOI(r.oi_chg)}
        </span>
        <span className="text-[10px] text-gray-500 ml-auto truncate">{act.hint}</span>
      </div>
    );
  };
  return (
    <div className="card !p-3">
      <div className="flex items-center gap-2 mb-2 flex-wrap">
        <Zap className="w-3.5 h-3.5 text-brand-300" />
        <span className="text-[12px] font-bold text-white">OI Pulse — writer posture</span>
        <Pill cls={postureCls}>{posture.verdict}</Pill>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <div className="text-[9.5px] uppercase tracking-wider text-red-300/70 mb-1">CE strikes</div>
          {ce.length === 0 ? <div className="text-[11px] text-gray-500 italic">no CE OI change</div>
            : ce.map((r, i) => <Row key={`ce-${i}`} r={r} />)}
        </div>
        <div>
          <div className="text-[9.5px] uppercase tracking-wider text-emerald-300/70 mb-1">PE strikes</div>
          {pe.length === 0 ? <div className="text-[11px] text-gray-500 italic">no PE OI change</div>
            : pe.map((r, i) => <Row key={`pe-${i}`} r={r} />)}
        </div>
      </div>
      <div className="text-[9.5px] text-gray-500 mt-2 leading-snug">
        FRESH SHORT = new writers (bearish for that strike). SHORT COVER = writers buying back (bullish).
        LONG BUILDUP / UNWIND = holders adding / exiting. Hover a row for the full read.
      </div>
    </div>
  );
}

/* ── Dual-side panel — CE + PE always visible ───────────────────────── */

function DualSidePanel({ rec, index, confHist = { CE: [], PE: [] } }) {
  const sides = rec?.sides || null;
  const primary = rec?.primary_side || null;

  // Legacy fallback: if backend returned a single-side payload (pre-upgrade),
  // render it with the old TradePanel/WaitPanel code.
  if (!sides) {
    return rec?.verdict === 'TRADE' ? <TradePanel rec={rec} /> : <WaitPanel rec={rec} />;
  }

  return (
    <div>
      {/* Header strip: bias + session state */}
      <div className="flex flex-wrap items-center gap-2 mb-2 text-[11px]">
        <span className="text-gray-500 uppercase tracking-wider text-[9.5px]">Bias:</span>
        <Pill cls={rec.bias === 'bullish' ? 'bg-emerald-500/15 text-emerald-300' : rec.bias === 'bearish' ? 'bg-red-500/15 text-red-300' : 'bg-surface-3 text-gray-300'}>
          {String(rec.bias || 'neutral').toUpperCase()} · {rec.score > 0 ? '+' : ''}{rec.score || 0}
        </Pill>
        {rec.expected_low != null && rec.expected_high != null && (
          <Pill cls="bg-brand-500/10 text-brand-300">
            range {rec.expected_low}–{rec.expected_high}
          </Pill>
        )}
        {(rec.factors || []).slice(0, 4).map((f, i) => <Pill key={i}>{f}</Pill>)}
        <span className="ml-auto text-[10px] text-gray-500">
          {primary
            ? <>Acting on <span className={`font-bold ${primary === 'CE' ? 'text-emerald-300' : 'text-red-300'}`}>{primary}</span></>
            : rec.reason || 'No side armed'}
        </span>
      </div>

      {/* Two side cards */}
      <div className="grid gap-3 md:grid-cols-2">
        <SideCard side={sides.CE} index={index} primary={primary === 'CE'}
                  confHistory={confHist.CE || []} spot={rec.spot} expHigh={rec.expected_high} expLow={rec.expected_low} />
        <SideCard side={sides.PE} index={index} primary={primary === 'PE'}
                  confHistory={confHist.PE || []} spot={rec.spot} expHigh={rec.expected_high} expLow={rec.expected_low} />
      </div>

      <div className="mt-2 text-[10px] text-gray-500 leading-snug">
        Both sides evaluated independently every tick. The side with the highest ARMED confidence is tracked as today's
        paper position; when sentiment flips the other side automatically takes over. No broker order is placed.
      </div>
    </div>
  );
}

function SideCard({ side, index, primary, confHistory = [], spot, expHigh, expLow }) {
  if (!side) return null;
  const isCE = side.direction === 'CE';
  const status = side.status || 'INVALID';
  const statusCls = {
    ARMED:   'bg-emerald-500/20 text-emerald-200',
    WATCH:   'bg-brand-500/20 text-brand-300',
    WEAK:    'bg-red-500/15 text-red-300',
    INVALID: 'bg-surface-3 text-gray-400',
  }[status];
  const borderCls = primary
    ? (isCE ? 'border-emerald-500/60 shadow-[0_0_24px_rgba(16,185,129,0.15)]'
            : 'border-red-500/60 shadow-[0_0_24px_rgba(239,68,68,0.15)]')
    : 'border-surface-3';
  const bgCls = primary
    ? (isCE ? 'bg-emerald-500/[0.04]' : 'bg-red-500/[0.04]')
    : 'bg-surface-2/40';
  const dirColor = isCE ? 'text-emerald-300' : 'text-red-300';

  return (
    <div className={`rounded-lg border ${borderCls} ${bgCls} p-2.5`}>
      {/* Side header */}
      <div className="flex items-center gap-2 flex-wrap">
        {isCE ? <TrendingUp className="w-4 h-4 text-emerald-300" />
              : <TrendingDown className="w-4 h-4 text-red-300" />}
        <span className={`text-[12px] font-black ${dirColor}`}>{side.direction}</span>
        <Pill cls={statusCls}>{status}</Pill>
        {primary && <Pill cls="bg-amber-500/20 text-amber-200">PRIMARY</Pill>}
        <span className="ml-auto text-[10px] text-gray-500">
          δ≈{side.delta_est}
        </span>
      </div>

      {/* Confidence meter + history sparkline */}
      <div className="mt-1.5 mb-2">
        <div className="flex items-center justify-between text-[9.5px] uppercase tracking-wider text-gray-500">
          <span>confidence</span>
          <span className="mono text-gray-300 font-bold">{side.confidence}%</span>
        </div>
        <div className="mt-0.5 h-1.5 rounded bg-surface-3 overflow-hidden">
          <div className={`h-full ${status === 'ARMED' ? 'bg-emerald-500' : status === 'WATCH' ? 'bg-brand-500' : status === 'WEAK' ? 'bg-red-500' : 'bg-gray-500'}`}
               style={{ width: `${Math.max(2, side.confidence)}%` }} />
        </div>
        {confHistory.length >= 2 && (
          <div className="mt-1 flex items-center gap-2">
            <Sparkline values={confHistory}
              stroke={status === 'ARMED' ? '#10b981' : status === 'WATCH' ? '#60a5fa' : status === 'WEAK' ? '#ef4444' : '#6b7280'}
              fill={status === 'ARMED' ? '#10b981' : status === 'WATCH' ? '#60a5fa' : '#ef4444'}
              w={120} h={18} />
            <span className="text-[9.5px] text-gray-500">
              {confHistory.length} pts
              {confHistory.length >= 2 && (() => {
                const d = confHistory[confHistory.length - 1] - confHistory[0];
                return <span className={`ml-1 mono ${d >= 0 ? 'text-emerald-400/70' : 'text-red-400/70'}`}>({d >= 0 ? '+' : ''}{d})</span>;
              })()}
            </span>
          </div>
        )}
      </div>

      {/* Headline buy line */}
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="text-[13px] font-bold text-gray-100">
          <span className="mono">{index}</span> <span className={`mono ${dirColor}`}>{side.strike} {side.direction}</span>
        </span>
        {side.premium != null && (
          <span className="mono text-[12px] text-white font-bold">@ ₹{side.premium}</span>
        )}
        <span className="text-[10px] text-gray-500">
          ({side.moneyness}{side.dte != null && ` · ${side.dte}d`})
        </span>
      </div>

      {/* Entry / SL / TGT / R:R — compact grid */}
      <div className="mt-2 grid grid-cols-2 gap-1.5 text-[11px]">
        <MiniTile label="ENTRY" value={<span className="text-gray-200">{side.entry_trigger}</span>}
                  sub={side.trigger_broken ? <span className="text-emerald-300">broken ✓</span>
                       : side.distance_pts != null ? `${side.distance_pts} pts from here` : null} />
        <MiniTile label="R:R" value={side.rr != null ? <span className="mono text-white font-bold">1:{side.rr}</span> : '—'}
                  tone={side.rr != null ? (side.rr >= 1.5 ? 'emerald' : side.rr >= 1 ? 'amber' : 'red') : 'gray'} />
        <MiniTile label="STOP"
                  value={<span className="mono">
                    {side.sl_premium != null ? `₹${side.sl_premium}` : '—'}
                    {side.sl_opt_pts != null && <span className="text-gray-500"> · −{side.sl_opt_pts}</span>}
                  </span>}
                  sub={side.sl_index != null ? `idx ${side.sl_index}` : null} />
        <MiniTile label="TARGET"
                  value={<span className="mono">
                    {side.tgt_premium != null ? `₹${side.tgt_premium}` : '—'}
                    {side.tgt_opt_pts != null && <span className="text-gray-500"> · +{side.tgt_opt_pts}</span>}
                  </span>}
                  sub={side.tgt_index != null ? `idx ${side.tgt_index}` : null} />
      </div>

      {/* Greeks row — delta / gamma / theta burn / vega */}
      {side.greeks?.ok && (
        <div className="mt-2 grid grid-cols-4 gap-1.5 text-[11px]">
          <MiniTile label="δ DELTA" value={<span className="mono text-gray-100">{side.greeks.delta}</span>}
                    sub="per ₹1 spot" />
          <MiniTile label="γ GAMMA" value={<span className="mono text-gray-100">{side.greeks.gamma}</span>}
                    sub="δ change rate" />
          <MiniTile label="θ THETA / HR"
                    value={<span className={`mono font-bold ${side.greeks.theta_burn_inr_per_hour >= 300 ? 'text-red-300' : side.greeks.theta_burn_inr_per_hour >= 100 ? 'text-amber-300' : 'text-emerald-300'}`}>
                      {side.greeks.theta_burn_inr_per_hour != null
                        ? `−₹${side.greeks.theta_burn_inr_per_hour}`
                        : `${side.greeks.theta_per_hour}`}
                    </span>}
                    sub={side.greeks.theta_burn_inr_per_hour != null
                         ? `per lot · IV ${(side.greeks.iv * 100).toFixed(1)}%`
                         : `${(side.greeks.iv * 100).toFixed(1)}% IV`}
                    tone={side.greeks.theta_burn_inr_per_hour >= 300 ? 'red' : side.greeks.theta_burn_inr_per_hour >= 100 ? 'amber' : 'gray'} />
          <MiniTile label="ν VEGA" value={<span className="mono text-gray-100">{side.greeks.vega}</span>}
                    sub="per 1% IV" />
        </div>
      )}

      {/* Payoff curve on the primary side */}
      {primary && side.greeks?.ok && side.premium != null && spot != null && (
        <PayoffCurve side={side} spot={spot} expHigh={expHigh} expLow={expLow} />
      )}

      {/* Reasons + Blockers */}
      {(side.reasons?.length > 0 || side.blockers?.length > 0) && (
        <div className="mt-2 space-y-1">
          {side.reasons?.length > 0 && (
            <div className="flex items-start gap-1.5 flex-wrap">
              <span className="text-[9.5px] uppercase tracking-wider text-emerald-400/70 mt-0.5">pro:</span>
              {side.reasons.map((r, i) => <Pill key={i} cls="bg-emerald-500/10 text-emerald-300/90">{r}</Pill>)}
            </div>
          )}
          {side.blockers?.length > 0 && (
            <div className="flex items-start gap-1.5 flex-wrap">
              <span className="text-[9.5px] uppercase tracking-wider text-red-400/70 mt-0.5">con:</span>
              {side.blockers.map((r, i) => <Pill key={i} cls="bg-red-500/10 text-red-300/90">{r}</Pill>)}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * PayoffCurve — tiny SVG curve of premium as spot moves.
 * Second-order approximation: P(s') = P + δ·(s'-s) + ½γ·(s'-s)²
 * Marks: entry (dashed), SL premium (red), TGT premium (green), trigger (dashed).
 */
function PayoffCurve({ side, spot, expHigh, expLow }) {
  const greeks = side.greeks || {};
  const delta = Number(greeks.delta || 0);
  const gamma = Number(greeks.gamma || 0);
  const entryPx = Number(side.premium || 0);
  // Span: ±1.1× expected move when available, else ±0.8% of spot
  const emHi = isNum(expHigh) ? Number(expHigh) : spot * 1.008;
  const emLo = isNum(expLow) ? Number(expLow) : spot * 0.992;
  const halfRange = Math.max(emHi - spot, spot - emLo) * 1.1;
  const sLo = spot - halfRange;
  const sHi = spot + halfRange;

  const N = 41;
  const pts = Array.from({ length: N }, (_, i) => {
    const s = sLo + ((sHi - sLo) * i) / (N - 1);
    const dS = s - spot;
    const p = Math.max(0, entryPx + delta * dS + 0.5 * gamma * dS * dS);
    return [s, p];
  });

  const w = 300, h = 90, padL = 28, padR = 8, padT = 6, padB = 16;
  const chartW = w - padL - padR;
  const chartH = h - padT - padB;
  const xs = pts.map(([s]) => s);
  const ys = pts.map(([, p]) => p);
  const sMin = Math.min(...xs), sMax = Math.max(...xs);
  const pMin = Math.min(...ys), pMax = Math.max(...ys);
  const span = Math.max(1, pMax - pMin);
  const xSc = (s) => padL + ((s - sMin) / (sMax - sMin)) * chartW;
  const ySc = (p) => padT + (1 - (p - pMin) / span) * chartH;
  const d = pts.map(([s, p], i) => `${i === 0 ? 'M' : 'L'}${xSc(s).toFixed(1)},${ySc(p).toFixed(1)}`).join(' ');
  const areaD = `${d} L${xSc(sMax).toFixed(1)},${h - padB} L${xSc(sMin).toFixed(1)},${h - padB} Z`;

  const isCE = side.direction === 'CE';
  const color = isCE ? '#10b981' : '#ef4444';
  const slPx = Number(side.sl_premium || 0);
  const tgtPx = Number(side.tgt_premium || 0);
  const trigger = Number(side.trigger_level || 0);

  return (
    <div className="mt-2 rounded border border-surface-3 bg-surface-1/50 p-2">
      <div className="flex items-center justify-between text-[9.5px] uppercase tracking-wider text-gray-500 mb-0.5">
        <span>payoff curve · spot vs premium</span>
        <span className="mono text-gray-400">entry ₹{entryPx} · δ{delta} γ{greeks.gamma}</span>
      </div>
      <svg width="100%" height={h} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none">
        <path d={areaD} fill={color} opacity="0.1" />
        <path d={d} fill="none" stroke={color} strokeWidth="1.5" />
        {/* current spot line */}
        <line x1={xSc(spot)} x2={xSc(spot)} y1={padT} y2={h - padB}
              stroke="#60a5fa" strokeDasharray="3 3" strokeWidth="1" />
        <text x={xSc(spot) + 3} y={padT + 8} fontSize="8.5" fill="#60a5fa">spot {spot.toFixed(0)}</text>
        {/* entry premium line */}
        <line x1={padL} x2={w - padR} y1={ySc(entryPx)} y2={ySc(entryPx)}
              stroke="#6b7280" strokeDasharray="2 2" strokeWidth="0.8" />
        <text x={padL - 4} y={ySc(entryPx) + 3} fontSize="8" fill="#9ca3af" textAnchor="end">₹{entryPx}</text>
        {/* SL line */}
        {slPx > 0 && (
          <>
            <line x1={padL} x2={w - padR} y1={ySc(slPx)} y2={ySc(slPx)}
                  stroke="#ef4444" strokeDasharray="4 2" strokeWidth="0.8" opacity="0.8" />
            <text x={w - padR} y={ySc(slPx) - 2} fontSize="8" fill="#f87171" textAnchor="end">SL ₹{slPx}</text>
          </>
        )}
        {/* TGT line */}
        {tgtPx > 0 && (
          <>
            <line x1={padL} x2={w - padR} y1={ySc(tgtPx)} y2={ySc(tgtPx)}
                  stroke="#10b981" strokeDasharray="4 2" strokeWidth="0.8" opacity="0.8" />
            <text x={w - padR} y={ySc(tgtPx) - 2} fontSize="8" fill="#6ee7b7" textAnchor="end">TGT ₹{tgtPx}</text>
          </>
        )}
        {/* trigger level */}
        {trigger > 0 && trigger >= sMin && trigger <= sMax && (
          <line x1={xSc(trigger)} x2={xSc(trigger)} y1={padT} y2={h - padB}
                stroke="#f59e0b" strokeDasharray="2 3" strokeWidth="0.8" opacity="0.7" />
        )}
        {/* x-axis labels */}
        <text x={padL} y={h - 2} fontSize="8" fill="#6b7280">{sMin.toFixed(0)}</text>
        <text x={w - padR} y={h - 2} fontSize="8" fill="#6b7280" textAnchor="end">{sMax.toFixed(0)}</text>
      </svg>
      <div className="text-[9px] text-gray-500 mt-1">
        Payoff is a 2nd-order approximation using δ + γ. Actual broker premium will differ by vega/theta drift.
      </div>
    </div>
  );
}

function MiniTile({ label, value, sub, tone: t }) {
  const bg = {
    emerald: 'border-emerald-500/30 bg-emerald-500/[0.03]',
    red:     'border-red-500/30 bg-red-500/[0.03]',
    amber:   'border-amber-500/30 bg-amber-500/[0.03]',
    gray:    'border-surface-3 bg-surface-1/50',
  }[t || 'gray'];
  return (
    <div className={`rounded border px-2 py-1 ${bg}`}>
      <div className="text-[9px] uppercase tracking-[0.18em] text-gray-500 font-bold">{label}</div>
      <div className="text-[11px] mt-0.5">{value}</div>
      {sub && <div className="text-[9.5px] text-gray-500 mt-0.5">{sub}</div>}
    </div>
  );
}

/* ── Today's Calls — paper-tracked table ─────────────────────────────── */

function TodaysCalls({ index, data, reload }) {
  const [busy, setBusy] = useState(false);
  const rows = data?.rows || [];
  const totals = data?.totals || null;

  const markEod = async () => {
    if (!window.confirm(`Close any still-open ${index} paper calls as EOD?`)) return;
    setBusy(true);
    try { await api.kalAajMarkEod({ index }); await reload(); }
    finally { setBusy(false); }
  };

  return (
    <div className="card !p-3">
      <div className="flex items-center gap-2 mb-2 flex-wrap">
        <Trophy className="w-3.5 h-3.5 text-amber-300" />
        <span className="text-[12px] font-bold text-white">Today's Calls — paper-tracked</span>
        {totals && (
          <>
            <Pill cls="bg-surface-3 text-gray-300">{totals.count} total</Pill>
            <Pill cls="bg-emerald-500/15 text-emerald-300">{totals.wins} WIN</Pill>
            <Pill cls="bg-red-500/15 text-red-300">{totals.losses} LOSS</Pill>
            {totals.flipped > 0 && <Pill cls="bg-amber-500/15 text-amber-300">{totals.flipped} flipped</Pill>}
            {totals.open > 0 && <Pill cls="bg-brand-500/15 text-brand-300">{totals.open} open</Pill>}
            <span className={`ml-1 mono text-[11px] font-bold ${tone(totals.net_premium_pts)}`}>
              Net {(totals.net_premium_pts || 0) >= 0 ? '+' : ''}{fmtNum(totals.net_premium_pts, 2)} opt pts
            </span>
          </>
        )}
        <div className="ml-auto flex items-center gap-2">
          <button onClick={reload} disabled={busy} className="btn-secondary !py-0.5 !px-2 text-[10px]">
            <RefreshCw className={`w-3 h-3 inline mr-1 ${busy ? 'animate-spin' : ''}`} />reload
          </button>
          <button onClick={() => exportCSV(rows, index)} disabled={rows.length === 0}
                  className="btn-secondary !py-0.5 !px-2 text-[10px]" title="Download today's paper calls as CSV">
            <Download className="w-3 h-3 inline mr-1" />CSV
          </button>
          <button onClick={markEod} disabled={busy || !totals?.open} className="btn-secondary !py-0.5 !px-2 text-[10px]"
                  title="Close any still-open paper call as EOD">
            mark EOD
          </button>
        </div>
      </div>

      {rows.length === 0 ? (
        <div className="text-[11.5px] text-gray-500 italic">
          No paper calls logged today yet. The first TRADE call of the day will appear here automatically.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-[11.5px]">
            <thead className="text-[9.5px] uppercase tracking-wider text-gray-500">
              <tr className="border-b border-surface-3">
                <th className="text-left px-1.5 py-1">Open</th>
                <th className="text-left px-1.5 py-1">Call</th>
                <th className="text-right px-1.5 py-1">Buy@</th>
                <th className="text-right px-1.5 py-1">SL</th>
                <th className="text-right px-1.5 py-1">TGT</th>
                <th className="text-right px-1.5 py-1">Last</th>
                <th className="text-right px-1.5 py-1">Peak / Trough</th>
                <th className="text-right px-1.5 py-1">Net pts</th>
                <th className="text-left px-1.5 py-1">Result</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-b border-surface-3/50">
                  <td className="mono text-gray-400 px-1.5 py-1" title={r.opened_at || ''}>
                    {r.opened_at ? fmtIST(r.opened_at) : '—'}
                  </td>
                  <td className="px-1.5 py-1">
                    <span className={`mono font-bold ${r.direction === 'CE' ? 'text-emerald-300' : 'text-red-300'}`}>
                      {r.strike} {r.direction}
                    </span>
                    <span className="text-[10px] text-gray-500 ml-1">{r.moneyness}</span>
                  </td>
                  <td className="mono text-right text-gray-200 px-1.5 py-1">{isNum(r.entry_premium) ? fmtNum(r.entry_premium, 2) : '—'}</td>
                  <td className="mono text-right text-red-300/80 px-1.5 py-1">{isNum(r.sl_premium) ? fmtNum(r.sl_premium, 2) : '—'}</td>
                  <td className="mono text-right text-emerald-300/80 px-1.5 py-1">{isNum(r.tgt_premium) ? fmtNum(r.tgt_premium, 2) : '—'}</td>
                  <td className="mono text-right text-gray-100 px-1.5 py-1">{isNum(r.last_premium) ? fmtNum(r.last_premium, 2) : '—'}</td>
                  <td className="mono text-right text-[10px] text-gray-500 px-1.5 py-1">
                    {isNum(r.peak_premium) ? fmtNum(r.peak_premium, 2) : '—'} / {isNum(r.trough_premium) ? fmtNum(r.trough_premium, 2) : '—'}
                  </td>
                  <td className={`mono text-right px-1.5 py-1 ${tone(r.net_premium_pts)}`}>
                    {isNum(r.net_premium_pts) ? ((r.net_premium_pts >= 0 ? '+' : '') + fmtNum(r.net_premium_pts, 2)) : '—'}
                  </td>
                  <td className="px-1.5 py-1">
                    <Pill cls={
                      r.result === 'WIN' ? 'bg-emerald-500/15 text-emerald-300' :
                      r.result === 'LOSS' ? 'bg-red-500/15 text-red-300' :
                      r.result === 'FLIPPED' ? 'bg-amber-500/15 text-amber-300' :
                      r.result === 'EOD' ? 'bg-surface-3 text-gray-300' :
                      'bg-brand-500/15 text-brand-300'}>
                      {r.result}
                    </Pill>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="text-[10px] text-gray-500 mt-2 leading-snug">
        Paper-tracked only — no broker orders are placed from X-Ray 2.0. Net points are per unit of premium
        (not rupees); multiply by your lot size to estimate rupee impact.
      </div>
    </div>
  );
}

function WaitPanel({ rec }) {
  return (
    <div className="flex items-start gap-2 text-[12px]">
      <ShieldAlert className="w-4 h-4 text-amber-300 mt-0.5 shrink-0" />
      <div>
        <div className="text-amber-200 font-semibold">No trade — {rec.reason}</div>
        {rec.factors?.length > 0 && (
          <div className="mt-1 flex flex-wrap gap-1">
            {rec.factors.map((f, i) => <Pill key={i}>{f}</Pill>)}
          </div>
        )}
        {rec.blackout && (
          <div className="mt-1 text-[11px] text-amber-400">
            Event: {rec.blackout.label} · {rec.blackout.region} · in {rec.blackout.in_minutes} min
          </div>
        )}
        {rec.session && rec.session.state !== 'live' && (
          <div className="mt-1 text-[11px] text-gray-500">
            Session: {rec.session.state}
          </div>
        )}
      </div>
    </div>
  );
}

function TradePanel({ rec }) {
  const dirColor = rec.direction === 'CE' ? 'text-emerald-300' : 'text-red-300';
  return (
    <div>
      {/* Big headline */}
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <div className="text-[18px] font-black text-white">
          BUY <span className="mono">{rec.index}</span>{' '}
          <span className={`mono ${dirColor}`}>{rec.strike} {rec.direction}</span>
        </div>
        {rec.premium != null && (
          <div className="mono text-[14px] text-gray-200 font-bold">
            @ ₹<span className="text-white">{rec.premium}</span>
          </div>
        )}
        <div className="text-[11px] text-gray-400 ml-1">
          ({rec.moneyness}{rec.dte != null && ` · ${rec.dte}d`})
        </div>
      </div>

      {/* Entry / SL / TGT / R:R grid */}
      <div className="mt-2 grid gap-2 grid-cols-2 lg:grid-cols-4 text-[11.5px]">
        <TrCard label="ENTRY" value={rec.entry_trigger}
                sub={rec.distance_pts != null ? `${rec.distance_pts} pts from here` : null} />
        <TrCard label="STOP LOSS"
                value={<span className="mono">
                  {rec.sl_premium != null ? `₹${rec.sl_premium}` : '—'}
                  {rec.sl_opt_pts != null && <span className="text-gray-500"> · −{rec.sl_opt_pts} opt pts</span>}
                </span>}
                sub={rec.sl_index != null ? `idx @ ${rec.sl_index} (−${rec.sl_index_pts} pts)` : null} />
        <TrCard label="TARGET"
                value={<span className="mono">
                  {rec.tgt_premium != null ? `₹${rec.tgt_premium}` : '—'}
                  {rec.tgt_opt_pts != null && <span className="text-gray-500"> · +{rec.tgt_opt_pts} opt pts</span>}
                </span>}
                sub={rec.tgt_index != null ? `idx @ ${rec.tgt_index} (+${rec.tgt_index_pts} pts)` : null} />
        <TrCard label="R:R"
                value={rec.rr != null ? <span className="mono text-white font-bold">1 : {rec.rr}</span> : '—'}
                sub={rec.rr != null ? (rec.rr >= 1.5 ? 'good' : rec.rr >= 1 ? 'fair' : 'thin') : null}
                tone={rec.rr != null ? (rec.rr >= 1.5 ? 'emerald' : rec.rr >= 1 ? 'amber' : 'red') : 'gray'} />
      </div>

      {/* Why chips */}
      {rec.factors?.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1">
          <span className="text-[10px] text-gray-500 uppercase tracking-wider">why:</span>
          {rec.factors.map((f, i) => <Pill key={i}>{f}</Pill>)}
          {rec.expected_low != null && rec.expected_high != null && (
            <Pill cls="bg-brand-500/15 text-brand-300">range {rec.expected_low}–{rec.expected_high}</Pill>
          )}
          {rec.delta_est != null && (
            <Pill cls="bg-surface-3 text-gray-400">δ≈{rec.delta_est}</Pill>
          )}
        </div>
      )}

      <div className="mt-2 text-[10px] text-gray-500 leading-snug">
        Suggested only. Confirm the entry trigger with a 15-min close. Option SL/TGT use delta estimates;
        the broker tracks greeks precisely. Not a buy/sell recommendation.
      </div>
    </div>
  );
}

function TrCard({ label, value, sub, tone: t = 'gray' }) {
  const toneBorder = {
    emerald: 'border-emerald-500/40 bg-emerald-500/5',
    red:     'border-red-500/40 bg-red-500/5',
    amber:   'border-amber-500/40 bg-amber-500/5',
    gray:    'border-surface-3 bg-surface-2/40',
  }[t];
  return (
    <div className={`rounded border px-2 py-1.5 ${toneBorder}`}>
      <div className="text-[9px] uppercase tracking-[0.18em] text-gray-500 font-bold">{label}</div>
      <div className="text-[12px] text-gray-100 mt-0.5">{value}</div>
      {sub && <div className="text-[10px] text-gray-500 mt-0.5">{sub}</div>}
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────── */
/*                            Card specifications                           */
/* ─────────────────────────────────────────────────────────────────────── */

function buildCards(s, ctx) {
  // Cards are numbered in display order. Sections 07 and 11 of the original
  // spec (SENSEX duplicates of 06 and 10) are gone — the index toggle at the
  // top already switches the entire view, so sections 06 and 10 show the
  // correct index without a second placeholder card.
  return [
    { n: '00', title: 'Cover', render: () => <CoverCard data={s.cover} index={ctx.index} snap={ctx.snap} /> },
    { n: '01', title: 'Report card — yesterday vs today', render: () => <ReportCard data={s.report_card} /> },
    { n: '02', title: `${ctx.index} day story`, render: () => <DayStoryCard data={s.day_story} /> },
    { n: '03', title: 'Global vs India', render: () => <GlobalsCard data={s.globals} /> },
    { n: '04', title: 'Technicals + fundamentals', render: () => <TechnicalsCard data={s.technicals} /> },
    { n: '05', title: 'Smart money / liquidity', render: () => <SmartMoneyCard data={s.smart_money} /> },
    { n: '06', title: `${ctx.index} option chain`, render: () => <ChainCard data={s.chain} index={ctx.index} /> },
    { n: '07', title: 'Historical pattern stats — what happened next', render: () => <HistoricalCard data={s.historical} /> },
    { n: '08', title: 'Risk radar — event timeline', render: () => <RiskRadarCard data={s.risk_radar} /> },
    { n: '09', title: `${ctx.index} levels to watch`, render: () => <LevelsCard data={s.levels} /> },
    { n: '10', title: 'Rules for expiry day', render: () => <ExpiryRulesCard data={s.expiry_rules} /> },
    { n: '11', title: 'Poll — your call for tomorrow', render: () => <PollCard data={s.poll_default} index={ctx.index} tradingDate={ctx.snap?.trading_date} /> },
  ];
}

/* ─────────────────────────────────────────────────────────────────────── */
/*                               Story deck                                 */
/* ─────────────────────────────────────────────────────────────────────── */

function StoryDeck({ cards, card, setCard }) {
  const cur = cards[card] || cards[0];
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="text-[11px] text-gray-500">
          Card <span className="mono text-gray-200">{card + 1}</span> / {cards.length} · <span className="text-brand-300">{cur.title}</span>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={() => setCard(Math.max(0, card - 1))}
            disabled={card === 0}
            className="btn-secondary !py-1 !px-2 text-[11px] disabled:opacity-40">
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>
          <button onClick={() => setCard(Math.min(cards.length - 1, card + 1))}
            disabled={card === cards.length - 1}
            className="btn-secondary !py-1 !px-2 text-[11px] disabled:opacity-40">
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
      {cur.render()}
      <div className="flex items-center justify-center gap-1">
        {cards.map((_, i) => (
          <button key={i} onClick={() => setCard(i)}
            className={`w-1.5 h-1.5 rounded-full ${i === card ? 'bg-brand-400' : 'bg-surface-3'}`} />
        ))}
      </div>
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────── */
/*                              Individual cards                            */
/* ─────────────────────────────────────────────────────────────────────── */

function SectionNo({ n }) {
  return <span className="mono text-[9.5px] px-1.5 py-0.5 rounded bg-brand-500/15 text-brand-300 font-bold">{n}</span>;
}

function Empty({ why, prefix = '' }) {
  return (
    <div className="text-[11.5px] text-gray-500 italic">
      {prefix}{why || 'data not available'}
    </div>
  );
}

function Pill({ children, cls = 'bg-surface-3 text-gray-300' }) {
  return <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${cls}`}>{children}</span>;
}

/* ── 00 — Cover ─────────────────────────────────────────────────────── */
function CoverCard({ data, index, snap }) {
  const ok = data?.ok;
  return (
    <Section
      title={<span className="flex items-center gap-2"><SectionNo n="00" />Cover</span>}>
      {!ok ? <Empty why={data?.why} /> : (
        <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
          <div>
            <div className="text-[11px] text-gray-500">Plan for</div>
            <div className="mono text-lg font-black text-white">{snap?.trading_date}</div>
            <div className="text-[11px] text-gray-500 mt-2">{index} · close {data.session_date}</div>
            <div className="flex items-baseline gap-3 mt-0.5">
              <div className="mono text-2xl font-black text-white tabular-nums">{fmtNum(data.close, 2)}</div>
              <div className={`mono text-sm font-bold ${(data.change || 0) >= 0 ? 'text-emerald-300' : 'text-red-300'}`}>
                {(data.change || 0) >= 0 ? '+' : ''}{fmtNum(data.change, 2)} ({fmtSignedPct(data.change_pct / 100, 2)})
              </div>
            </div>
          </div>
          <div className="flex flex-col items-end gap-1">
            {data.expiry_tag && <Pill cls="bg-amber-500/15 text-amber-300">{data.expiry_tag}</Pill>}
            <div className="text-[11px] text-gray-500 mono">H {fmtNum(data.high, 2)}</div>
            <div className="text-[11px] text-gray-500 mono">L {fmtNum(data.low, 2)}</div>
          </div>
        </div>
      )}
    </Section>
  );
}

/* ── 01 — Report card ──────────────────────────────────────────────── */
function ReportCard({ data }) {
  const ok = data?.ok;
  const items = data?.items || [];
  const bars = data?.bars || [];
  return (
    <Section
      title={<span className="flex items-center gap-2"><SectionNo n="01" /><Trophy className="w-3.5 h-3.5 text-amber-300" />Report card</span>}
      tip="Levels published for today's session (via Section 13 / Levels tab) scored against today's 5-min bars.">
      {!ok ? <Empty why={data?.why} /> : !data.present ? (
        <Empty prefix="" why="No levels were published for this session. Use the Levels publish UI to add some." />
      ) : (
        <>
          <div className="text-[11.5px] text-gray-400 mb-2 flex items-center gap-2 flex-wrap">
            <span><span className="mono text-emerald-300 font-bold">{data.hit_count}</span> of {data.total} levels hit · {data.score_pct}%</span>
            {data.auto_generated && (
              <Pill cls="bg-brand-500/15 text-brand-300">auto · PDH/PDL/PDC · 20-DMA · 10d swings</Pill>
            )}
          </div>
          <div className="space-y-1.5">
            {items.map((it) => (
              <div key={it.id} className="flex items-center gap-2 text-[11.5px]">
                <Pill cls={it.held ? 'bg-emerald-500/15 text-emerald-300' : 'bg-red-500/15 text-red-300'}>
                  {it.held ? 'HELD' : `HIT ${it.hit_time}`}
                </Pill>
                <span className="text-gray-300">{it.label}</span>
                <span className="mono text-gray-500 ml-auto">{it.direction} {fmtNum(it.level, 2)}</span>
              </div>
            ))}
          </div>
          {bars.length > 0 && (
            <div className="mt-3 h-44">
              <ResponsiveContainer>
                <LineChart data={bars}>
                  <CartesianGrid stroke="#232f43" strokeDasharray="2 3" />
                  <XAxis dataKey="minute" tickFormatter={toHHMM} fontSize={9} stroke="#6b7280" />
                  <YAxis domain={['auto', 'auto']} fontSize={9} stroke="#6b7280" />
                  <Tooltip contentStyle={{ background: '#0d1118', border: '1px solid #232f43', fontSize: 11 }} />
                  <Line type="monotone" dataKey="close" stroke="#60a5fa" dot={false} strokeWidth={1.5} />
                  {items.map((it, i) => (
                    <ReferenceLine key={i} y={it.level} stroke={it.held ? '#10b981' : '#ef4444'}
                      strokeDasharray="4 3" label={{ value: `${fmtNum(it.level, 0)}`, fontSize: 9, fill: '#9ca3af' }} />
                  ))}
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}
        </>
      )}
    </Section>
  );
}

const toHHMM = (m) => { const n = Math.round(Number(m) || 0); return `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`; };

/* ── 02 — Day story ─────────────────────────────────────────────────── */
function DayStoryCard({ data }) {
  const ok = data?.ok;
  return (
    <Section
      title={<span className="flex items-center gap-2"><SectionNo n="02" /><LineIcon className="w-3.5 h-3.5 text-brand-300" />Day story</span>}>
      {!ok ? <Empty why={data?.why} /> : (
        <div className="grid gap-2 sm:grid-cols-2 text-[11.5px]">
          <Fact label="Open vs prev close"
                value={<>
                  <Pill cls={data.gap_kind === 'gap-up' ? 'bg-emerald-500/15 text-emerald-300' : data.gap_kind === 'gap-down' ? 'bg-red-500/15 text-red-300' : 'bg-surface-3 text-gray-300'}>
                    {data.gap_kind}
                  </Pill>
                  <span className="mono ml-2">{(data.gap_pts || 0) >= 0 ? '+' : ''}{fmtNum(data.gap_pts, 2)} ({fmtSignedPct(data.gap_pct / 100, 2)})</span>
                </>} />
          <Fact label="2-day box"
                value={<span className="mono">{fmtNum(data.box_low, 2)} – {fmtNum(data.box_high, 2)}</span>} />
          <Fact label="Broke down?"
                value={<Pill cls={data.broke_down ? 'bg-red-500/15 text-red-300' : 'bg-surface-3 text-gray-300'}>{data.broke_down ? 'YES' : 'no'}</Pill>} />
          <Fact label="Close near"
                value={<span>{data.close_near_low ? 'low' : data.close_near_high ? 'high' : 'mid'}</span>} />
          <Fact label="Retest & reject?"
                value={data.retest
                  ? <span>{data.retest.rejected ? '✓ rejected' : 'touched'} at {data.retest.time} @ <span className="mono">{fmtNum(data.retest.level, 2)}</span></span>
                  : <span className="text-gray-500">—</span>} />
        </div>
      )}
    </Section>
  );
}

function Fact({ label, value }) {
  return (
    <div className="flex items-center justify-between gap-2 rounded border border-surface-3 bg-surface-2/40 px-2 py-1.5">
      <span className="text-gray-500 uppercase tracking-wider text-[9.5px]">{label}</span>
      <span>{value}</span>
    </div>
  );
}

/* ── 03 — Globals ────────────────────────────────────────────────────── */
function GlobalsCard({ data }) {
  const ok = data?.ok;
  const source = data?.source;
  return (
    <Section
      title={<span className="flex items-center gap-2"><SectionNo n="03" /><Globe className="w-3.5 h-3.5 text-brand-300" />Global vs India</span>}
      tip="Live from Yahoo Finance (cached 5 min). No manual upload needed — fetched automatically each rebuild.">
      {!ok ? <Empty why={data?.why} /> : (
        <>
          <div className="text-[10px] text-gray-500 mb-1.5">
            Source: <span className="mono text-gray-300">{source || 'manual'}</span>
            {data.fetched != null && ` · ${data.fetched}/${data.total} fetched`}
          </div>
          <div className="space-y-1">
            {(data.rows || []).filter((r) => r.ok !== false).map((r, i) => {
              const pct = Number(r.change_pct || 0);
              const neg = pct < 0;
              return (
                <div key={i} className="flex items-center gap-2 text-[11.5px]">
                  <span className="w-24 text-gray-300 font-semibold truncate" title={r.symbol || ''}>{r.name}</span>
                  <span className="mono text-gray-400 w-24 text-right tabular-nums">
                    {isNum(r.close) ? fmtNum(r.close, 2) : '—'}
                  </span>
                  <div className="flex-1 bg-surface-3 rounded h-2 relative overflow-hidden">
                    <div className={`absolute top-0 ${neg ? 'right-1/2' : 'left-1/2'} h-full`}
                      style={{ width: `${Math.min(50, Math.abs(pct) * 10)}%`, background: neg ? '#ef4444' : '#10b981' }} />
                    <div className="absolute left-1/2 top-0 bottom-0 w-px bg-surface-1" />
                  </div>
                  <span className={`mono text-[11px] font-bold w-16 text-right ${neg ? 'text-red-300' : 'text-emerald-300'}`}>
                    {fmtSignedPct(pct / 100, 2)}
                  </span>
                </div>
              );
            })}
            {(data.rows || []).filter((r) => r.ok === false).map((r, i) => (
              <div key={`na-${i}`} className="flex items-center gap-2 text-[11px] text-gray-600 italic">
                <span className="w-24 truncate">{r.name}</span>
                <span className="text-gray-600">—</span>
                <span className="ml-auto text-[10px]">feed unavailable</span>
              </div>
            ))}
          </div>
        </>
      )}
    </Section>
  );
}

/* ── 04 — Technicals ────────────────────────────────────────────────── */
function TechnicalsCard({ data }) {
  const ok = data?.ok;
  const extras = data?.extras || {};
  const fii = data?.fii_dii || {};
  // Which fundamentals tiles have real values — render only those, else one
  // compact "add via extras.json" tile instead of four greyed-out ones.
  const funds = [];
  if (extras.pe_nifty) funds.push(['NIFTY P/E', extras.pe_nifty, extras._sources?.pe_nifty]);
  if (extras.india_vix) funds.push(['India VIX', extras.india_vix, extras._sources?.india_vix]);
  if (extras.usd_inr) funds.push(['USD / INR', extras.usd_inr, extras._sources?.usd_inr]);
  if (extras.brent) funds.push(['Brent', extras.brent, extras._sources?.brent]);
  if (extras.repo) funds.push(['RBI Repo', extras.repo, extras._sources?.repo]);
  const hasFii = fii && fii.ok !== false && fii.fii_net != null;

  return (
    <Section
      title={<span className="flex items-center gap-2"><SectionNo n="04" /><Gauge className="w-3.5 h-3.5 text-brand-300" />Technicals + fundamentals</span>}>
      {!ok ? <Empty why={data?.why} /> : (
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4 text-[11.5px]">
          {/* Core technicals — always rendered */}
          <Tile label="Candle" value={<>
            <Pill cls={data.candle_kind === 'red' ? 'bg-red-500/15 text-red-300' : 'bg-emerald-500/15 text-emerald-300'}>{data.candle_kind}</Pill>
            <span className="ml-1 text-gray-500">close {data.body_tag}</span>
          </>} />
          <Tile label="vs 20-DMA" value={<span className={`mono ${tone(data.close_vs_20dma)}`}>{isNum(data.close_vs_20dma) ? `${data.close_vs_20dma > 0 ? '+' : ''}${fmtNum(data.close_vs_20dma, 0)}` : '—'}</span>}
                sub={isNum(data.sma20) ? `20-DMA ${fmtNum(data.sma20, 0)}` : null} />
          <Tile label="RSI(14)" value={<span className={`mono ${data.rsi14 < 40 ? 'text-red-300' : data.rsi14 > 60 ? 'text-emerald-300' : 'text-gray-200'}`}>{fmtNum(data.rsi14, 1)}</span>}
                sub={data.macd_state} />
          <Tile label="MACD" value={<span className={`mono ${tone(data.macd)}`}>{fmtNum(data.macd, 2)}</span>}
                sub={`sig ${fmtNum(data.macd_signal, 2)}`} />

          {/* Fundamentals — live Yahoo + NSE feeds. Source shown as sub-text. */}
          {funds.map(([label, val, src]) => (
            <Tile key={label} label={label}
                  value={<span className="mono">{val}</span>}
                  sub={src ? <span className="text-emerald-400/60">● live · {src}</span> : null} />
          ))}

          {/* FII / DII tile only when actually wired */}
          {hasFii && (
            <Tile label="FII / DII ₹Cr" value={<span className="mono">{fii.fii_net}/{fii.dii_net}</span>} />
          )}

          {/* Only show the fallback tile when even the live feed is down */}
          {funds.length === 0 && !hasFii && (
            <Tile label="Fundamentals"
                  value={<span className="text-[11px] text-gray-500 italic">feeds down</span>}
                  sub="Live Yahoo + NSE feeds unreachable. Will retry on next rebuild." />
          )}
        </div>
      )}
    </Section>
  );
}

function Tile({ label, value, sub }) {
  return (
    <div className="rounded border border-surface-3 bg-surface-2/40 px-2.5 py-2">
      <div className="text-[9.5px] uppercase tracking-wider text-gray-500">{label}</div>
      <div className="mt-0.5">{value}</div>
      {sub && <div className="text-[10px] text-gray-500 mt-0.5">{sub}</div>}
    </div>
  );
}

/* ── 05 — Smart money ────────────────────────────────────────────────── */
function SmartMoneyCard({ data }) {
  const ok = data?.ok;
  return (
    <Section
      title={<span className="flex items-center gap-2"><SectionNo n="05" /><Flame className="w-3.5 h-3.5 text-brand-300" />Smart money / liquidity</span>}>
      {!ok ? <Empty why={data?.why} /> : (
        <div className="grid gap-2 sm:grid-cols-2 text-[11.5px]">
          <Fact label={`${data.box_n}-day box`}
                value={<span className="mono">{fmtNum(data.box_low, 2)} – {fmtNum(data.box_high, 2)}</span>} />
          <Fact label="Box broken"
                value={<>
                  <Pill cls={data.box_broken_down ? 'bg-red-500/15 text-red-300' : 'bg-surface-3 text-gray-300'}>{data.box_broken_down ? 'down' : '—'}</Pill>
                  <Pill cls={data.box_broken_up ? 'bg-emerald-500/15 text-emerald-300 ml-1' : 'bg-surface-3 text-gray-300 ml-1'}>{data.box_broken_up ? 'up' : '—'}</Pill>
                </>} />
          <Fact label="Swept swing low?"
                value={<>
                  <Pill cls={data.swept_swing_low ? 'bg-amber-500/15 text-amber-300' : 'bg-surface-3 text-gray-300'}>{data.swept_swing_low ? 'YES' : 'no'}</Pill>
                  <span className="mono ml-2 text-gray-500">@ {fmtNum(data.swing_low, 2)}</span>
                </>} />
          <Fact label="Session CVD"
                value={<span className={`mono font-bold ${tone(data.cvd)}`}>{(data.cvd || 0) >= 0 ? '+' : ''}{fmtNum(data.cvd, 2)}</span>} />
        </div>
      )}
    </Section>
  );
}

/* ── 06 — Option chain (current index) ──────────────────────────────── */

// Compact OI formatter: 1,20,00,000 → "1.2Cr", 6,80,000 → "6.8L"
const fmtOI = (v) => {
  const n = Math.abs(Number(v) || 0);
  if (!n) return '';
  if (n >= 1e7) return `${(n / 1e7).toFixed(n >= 1e8 ? 0 : 1)}Cr`;
  if (n >= 1e5) return `${(n / 1e5).toFixed(n >= 1e6 ? 0 : 1)}L`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(0)}K`;
  return String(Math.round(n));
};

function ChainCard({ data, index }) {
  const ok = data?.ok;
  // ce_oi plotted below zero so both sides fan out from the x-axis
  const rows = (data?.rows || []).map((r) => ({
    ...r,
    ce_oi_neg: -Math.abs(Number(r.ce_oi || 0)),
    ce_oi_abs: Math.abs(Number(r.ce_oi || 0)),
    pe_oi: Math.abs(Number(r.pe_oi || 0)),
  }));
  // Only label bars that are big enough to be interesting, so the chart
  // isn't cluttered with every 1K strike reading.
  const maxOI = rows.reduce((m, r) => Math.max(m, r.ce_oi_abs || 0, r.pe_oi || 0), 0);
  const labelThreshold = maxOI * 0.15;
  const label = (v) => (Math.abs(Number(v) || 0) >= labelThreshold ? fmtOI(v) : '');

  return (
    <Section
      title={<span className="flex items-center gap-2"><SectionNo n="06" /><Layers className="w-3.5 h-3.5 text-brand-300" />{(data?.index || index)} option chain</span>}
      tip="Call OI (orange, resistance above) and Put OI (green, support below) per strike. Values on top of each bar; only bars ≥ 15% of the biggest get a label to keep the chart readable.">
      {!ok ? <Empty why={data?.why} /> : (
        <>
          <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-6 text-[11.5px] mb-2">
            <Tile label="Spot" value={<span className="mono">{fmtNum(data.spot, 2)}</span>} sub={`ATM ${fmtInt(data.atm)}`} />
            <Tile label="PCR" value={<span className="mono">{fmtNum(data.pcr, 2)}</span>} />
            <Tile label="Expiry" value={<span className="mono">{data.expiry}</span>} />
            <Tile label="ATM straddle" value={<span className="mono">±{fmtNum(data.straddle, 2)}</span>}
                  sub={isNum(data.expected_low) ? `${fmtNum(data.expected_low, 2)}–${fmtNum(data.expected_high, 2)}` : null} />
            <Tile label="Biggest CE add" value={data.biggest_ce_add?.strike ? <span className="mono">{data.biggest_ce_add.strike}</span> : '—'}
                  sub={data.biggest_ce_add?.chg != null ? `Δ ${fmtOI(data.biggest_ce_add.chg)}` : null} />
            <Tile label="Biggest PE OI" value={data.biggest_pe_oi?.strike ? <span className="mono">{data.biggest_pe_oi.strike}</span> : '—'}
                  sub={data.biggest_pe_oi?.oi != null ? `OI ${fmtOI(data.biggest_pe_oi.oi)}` : null} />
          </div>
          <div className="h-64">
            <ResponsiveContainer>
              <BarChart data={rows} margin={{ top: 18, right: 10, left: 0, bottom: 4 }}>
                <CartesianGrid stroke="#232f43" strokeDasharray="2 3" />
                <XAxis dataKey="strike" fontSize={10} stroke="#6b7280" />
                <YAxis fontSize={10} stroke="#6b7280" tickFormatter={fmtOI} />
                <Tooltip
                  contentStyle={{ background: '#0d1118', border: '1px solid #232f43', fontSize: 11 }}
                  formatter={(v, name) => [fmtOI(v), name === 'ce_oi_neg' ? 'CE OI' : 'PE OI']}
                />
                <ReferenceLine x={data.atm} stroke="#60a5fa" strokeDasharray="3 3"
                  label={{ value: 'ATM', fontSize: 10, fill: '#60a5fa', position: 'top' }} />
                <Bar dataKey="ce_oi_neg" fill="#d95926" name="CE OI (resistance above)" radius={[2, 2, 0, 0]}>
                  <LabelList dataKey="ce_oi_abs" position="bottom" fontSize={9.5} fill="#ff9770"
                    formatter={label} />
                </Bar>
                <Bar dataKey="pe_oi" fill="#199e70" name="PE OI (support below)" radius={[2, 2, 0, 0]}>
                  <LabelList dataKey="pe_oi" position="top" fontSize={9.5} fill="#7ee6b7"
                    formatter={label} />
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </>
      )}
    </Section>
  );
}

/* ── 07 — Historical ─────────────────────────────────────────────────── */
function HistoricalCard({ data }) {
  const out = data?.outcomes;
  return (
    <Section
      title={<span className="flex items-center gap-2"><SectionNo n="07" /><Hash className="w-3.5 h-3.5 text-brand-300" />What happened next</span>}
      tip="Scans the last 5 years of daily history for days that matched today's condition (default: broke 2-day box down + closed near low + red). Past performance is not predictive.">
      {!data || !out ? <Empty why={data?.note || 'no matches'} /> : (
        <>
          <div className="text-[11px] text-gray-500 mb-2">
            Matched <span className="mono text-gray-200 font-bold">{data.matches}</span> of {data.scanned} days
          </div>
          <div className="grid gap-2 sm:grid-cols-4 text-[11.5px]">
            <Tile label="Broke today's low" value={<span className="mono text-red-300 font-bold">{out.next_broke_low_pct}%</span>} />
            <Tile label="Broke today's high" value={<span className="mono text-emerald-300 font-bold">{out.next_broke_high_pct}%</span>} />
            <Tile label="Higher close" value={<span className="mono text-gray-200 font-bold">{out.next_higher_close_pct}%</span>} />
            <Tile label="Median move" value={<span className={`mono font-bold ${tone(out.median_next_pct)}`}>{(out.median_next_pct || 0) >= 0 ? '+' : ''}{out.median_next_pct}%</span>} />
          </div>
          {data.samples?.length > 0 && (
            <div className="mt-3 overflow-x-auto">
              <div className="grid grid-cols-12 sm:grid-cols-20 gap-1 max-w-full">
                {data.samples.map((m, i) => (
                  <div key={i} title={`${m.date} → ${m.next_date}: ${m.next_pct > 0 ? '+' : ''}${m.next_pct}%`}
                       className={`w-3 h-3 rounded-sm ${m.next_pct > 0 ? 'bg-emerald-500/70' : m.next_pct < 0 ? 'bg-red-500/70' : 'bg-surface-3'}`} />
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </Section>
  );
}

/* ── 09 — Risk radar ─────────────────────────────────────────────────── */
function RiskRadarCard({ data }) {
  const items = data?.items || [];
  const counts = data?.counts || {};
  const totalInWindow = counts.total || items.length;
  const noise = Math.max(0, totalInWindow - items.length);
  return (
    <Section
      title={<span className="flex items-center gap-2"><SectionNo n="08" /><ShieldAlert className="w-3.5 h-3.5 text-amber-300" />Risk radar</span>}
      tip="IN/US/EU/GB/JP · high + med impact only (plus critical low-impact prints like CPI / FOMC / BOJ). Backend-filtered — low-impact Canadian housing prints and NZ confidence surveys never arrive here.">
      <div className="flex items-center gap-2 mb-2 flex-wrap text-[10.5px] text-gray-400">
        <Pill cls="bg-red-500/15 text-red-300">{counts.high || 0} high</Pill>
        <Pill cls="bg-amber-500/15 text-amber-300">{counts.med || 0} med</Pill>
        <span className="text-gray-500">showing {items.length} of {totalInWindow} · next 48h</span>
        {noise > 0 && (
          <Pill cls="bg-surface-3 text-gray-500">{noise} noise filtered</Pill>
        )}
      </div>
      {items.length === 0 ? (
        <Empty why="No high/med events for Indian markets in the next 48h. All clear." />
      ) : (
        <div className="space-y-1.5">
          {items.map((e, i) => (
            <div key={e.id || i} className="flex items-center gap-2 text-[11.5px]">
              <span className="mono text-[10px] text-gray-500 w-14">+{e.in_hours}h</span>
              <Pill cls={e.impact === 'high' ? 'bg-red-500/15 text-red-300' : e.impact === 'med' ? 'bg-amber-500/15 text-amber-300' : 'bg-surface-3 text-gray-300'}>{e.impact}</Pill>
              <Pill cls="bg-surface-3 text-gray-300">{e.region}</Pill>
              <span className="text-gray-200">{e.label}</span>
              {e.note && <span className="text-gray-500 ml-auto">{e.note}</span>}
            </div>
          ))}
        </div>
      )}
    </Section>
  );
}

/* ── 10 — Levels to watch ────────────────────────────────────────────── */
function LevelsCard({ data }) {
  const ok = data?.ok;
  return (
    <Section
      title={<span className="flex items-center gap-2"><SectionNo n="09" /><Target className="w-3.5 h-3.5 text-brand-300" />Levels to watch</span>}>
      {!ok ? <Empty why={data?.why} /> : (
        <>
          <div className="mb-3 flex items-center gap-2">
            <Pill cls={data.bias === 'bullish' ? 'bg-emerald-500/15 text-emerald-300' : data.bias === 'bearish' ? 'bg-red-500/15 text-red-300' : 'bg-surface-3 text-gray-300'}>
              {String(data.bias).toUpperCase()}
            </Pill>
            <span className="text-[11px] text-gray-500">score {data.score > 0 ? '+' : ''}{data.score}</span>
            <div className="ml-auto flex flex-wrap gap-1">
              {(data.factors || []).map((f, i) => <Pill key={i}>{f}</Pill>)}
            </div>
          </div>
          <div className="space-y-1">
            {(data.ladder || []).map((lv, i) => (
              <div key={i} className={`flex items-center gap-2 text-[11.5px] px-2 py-1 rounded ${lv.kind === 'mark' ? 'bg-brand-500/10 border border-brand-500/30' : ''}`}>
                <span className="w-32 text-gray-400">{lv.label}</span>
                <span className="mono text-gray-100 font-semibold">{fmtNum(lv.level, 2)}</span>
                <span className="ml-auto text-[10px] text-gray-500 uppercase tracking-wider">{lv.kind}</span>
              </div>
            ))}
          </div>
          {data.implied && (
            <div className="mt-3 rounded border border-brand-500/30 bg-brand-500/5 px-2.5 py-2 text-[11.5px] text-gray-300">
              Option-implied 1-day range: <span className="mono text-brand-300 font-bold">{fmtNum(data.implied.low, 2)}</span>
              {' '}–{' '}
              <span className="mono text-brand-300 font-bold">{fmtNum(data.implied.high, 2)}</span>
              {' '}(±{fmtNum(data.implied.straddle, 2)} straddle)
            </div>
          )}
          <div className="mt-2 text-[11px] text-gray-500 space-y-0.5">
            {(data.arrows || []).map((a, i) => <div key={i}>↳ {a}</div>)}
          </div>
        </>
      )}
    </Section>
  );
}

/* ── 10 — Expiry rules ───────────────────────────────────────────────── */
function ExpiryRulesCard({ data }) {
  const rules = data?.rules || [];
  return (
    <Section
      title={<span className="flex items-center gap-2"><SectionNo n="10" /><ListChecks className="w-3.5 h-3.5 text-brand-300" />Rules for expiry day</span>}
      tip="Ships with sensible defaults covering gap/breakout/theta rules — optionally override at DATA_DIR/kal_ka_setup/expiry_rules.json.">
      <ol className="list-decimal list-inside space-y-1 text-[11.5px] text-gray-300">
        {rules.map((r, i) => <li key={i}>{r}</li>)}
      </ol>
    </Section>
  );
}

/* ── 13 — Poll ───────────────────────────────────────────────────────── */
function PollCard({ data, index, tradingDate }) {
  const [poll, setPoll] = useState(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    if (!tradingDate) return;
    try {
      const r = await api.kalPollGet({ index, date: tradingDate });
      setPoll(r?.poll || null);
    } catch {}
  }, [index, tradingDate]);
  useEffect(() => { load(); }, [load]);

  const publish = async () => {
    if (!data?.ok || !tradingDate) return;
    setSaving(true);
    try {
      await api.kalPollSet({ index, date: tradingDate,
        question: data.question, option_a: data.option_a, option_b: data.option_b });
      await load();
    } finally { setSaving(false); }
  };

  const vote = async (choice) => {
    if (!tradingDate) return;
    setSaving(true);
    try { await api.kalPollVote({ index, date: tradingDate, choice }); await load(); }
    finally { setSaving(false); }
  };

  const total = (poll?.votes_a || 0) + (poll?.votes_b || 0);
  return (
    <Section
      title={<span className="flex items-center gap-2"><SectionNo n="11" /><Zap className="w-3.5 h-3.5 text-brand-300" />Poll</span>}>
      {!poll ? (
        !data?.ok ? <Empty why={data?.why} /> : (
          <div className="space-y-2 text-[11.5px]">
            <div className="text-gray-300">{data.question}</div>
            <div className="flex items-center gap-2">
              <Pill cls="bg-emerald-500/15 text-emerald-300">A · {data.option_a}</Pill>
              <Pill cls="bg-red-500/15 text-red-300">B · {data.option_b}</Pill>
            </div>
            <button onClick={publish} disabled={saving} className="btn-secondary !py-1 !px-2.5 text-[11px]">
              {saving ? 'Publishing…' : 'Publish poll'}
            </button>
          </div>
        )
      ) : (
        <div className="space-y-2 text-[11.5px]">
          <div className="text-gray-200 font-semibold">{poll.question}</div>
          <PollBar label={`A · ${poll.option_a}`} votes={poll.votes_a} total={total} mine={poll.my_vote === 'A'} onVote={() => vote('A')} tone="emerald" />
          <PollBar label={`B · ${poll.option_b}`} votes={poll.votes_b} total={total} mine={poll.my_vote === 'B'} onVote={() => vote('B')} tone="red" />
          <div className="text-[10px] text-gray-500">Total votes: {total}{poll.my_vote && ` · your vote: ${poll.my_vote}`}</div>
        </div>
      )}
    </Section>
  );
}

function PollBar({ label, votes, total, mine, onVote, tone: t }) {
  const pct = total ? Math.round((votes / total) * 100) : 0;
  const bg = t === 'emerald' ? 'bg-emerald-500' : 'bg-red-500';
  return (
    <button onClick={onVote}
      className={`w-full text-left rounded border overflow-hidden ${mine ? 'border-brand-500/60' : 'border-surface-3'} hover:border-brand-500/40`}>
      <div className="relative px-2.5 py-1.5 bg-surface-2">
        <div className={`absolute inset-y-0 left-0 ${bg} opacity-20`} style={{ width: `${pct}%` }} />
        <div className="relative flex items-center justify-between gap-2">
          <span className="text-gray-200">{label}</span>
          <span className="mono text-[11px] font-bold text-gray-300">{pct}% · {votes}</span>
        </div>
      </div>
    </button>
  );
}

/* ── Closing disclaimer ─────────────────────────────────────────────── */
function ClosingDisclaimer() {
  return (
    <div className="card !p-3 text-[10.5px] text-gray-500 leading-snug border-amber-500/20 bg-amber-500/[0.03]">
      <div className="flex items-start gap-2">
        <ShieldAlert className="w-3.5 h-3.5 text-amber-400/70 mt-0.5 shrink-0" />
        <div>
          Educational market analysis · Not investment advice. QuantFlux is not SEBI-registered.
          No tips, no buy/sell recommendations. F&O trading carries risk of loss.
          Data sources: your Zerodha chain + the local market_store parquet history.
          Snapshot built at the time shown in the header.
        </div>
      </div>
    </div>
  );
}
