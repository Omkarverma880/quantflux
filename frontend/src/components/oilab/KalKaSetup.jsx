import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ResponsiveContainer, LineChart, Line, XAxis, YAxis, Tooltip, CartesianGrid,
  BarChart, Bar, ReferenceLine, ReferenceArea,
} from 'recharts';
import {
  Calendar, ChevronLeft, ChevronRight, Compass, Download, Eye, Flame, Gauge,
  Globe, Hash, Layers, LineChart as LineIcon, ListChecks, Loader2, Play,
  RefreshCw, ShieldAlert, Sparkles, Target, Trophy, TrendingDown, TrendingUp,
  Zap,
} from 'lucide-react';
import { api } from '../../api';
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
/*                            Card specifications                           */
/* ─────────────────────────────────────────────────────────────────────── */

function buildCards(s, ctx) {
  return [
    { n: '00', title: 'Cover', render: () => <CoverCard data={s.cover} index={ctx.index} snap={ctx.snap} /> },
    { n: '01', title: 'Report card — yesterday vs today', render: () => <ReportCard data={s.report_card} /> },
    { n: '02', title: `${ctx.index} day story`, render: () => <DayStoryCard data={s.day_story} /> },
    { n: '03', title: 'Global vs India', render: () => <GlobalsCard data={s.globals} /> },
    { n: '04', title: 'Technicals + fundamentals', render: () => <TechnicalsCard data={s.technicals} /> },
    { n: '05', title: 'Smart money / liquidity', render: () => <SmartMoneyCard data={s.smart_money} /> },
    { n: '06', title: 'NIFTY option chain', render: () => <ChainCard data={s.chain} /> },
    { n: '07', title: 'SENSEX option chain', render: () => <SensexChainCard /> },
    { n: '08', title: 'Historical pattern stats — what happened next', render: () => <HistoricalCard data={s.historical} /> },
    { n: '09', title: 'Risk radar — event timeline', render: () => <RiskRadarCard data={s.risk_radar} /> },
    { n: '10', title: `${ctx.index} levels to watch`, render: () => <LevelsCard data={s.levels} /> },
    { n: '11', title: 'SENSEX levels to watch + straddle range', render: () => <SensexLevelsCard /> },
    { n: '12', title: 'Rules for expiry day', render: () => <ExpiryRulesCard data={s.expiry_rules} /> },
    { n: '13', title: 'Poll — your call for tomorrow', render: () => <PollCard data={s.poll_default} index={ctx.index} tradingDate={ctx.snap?.trading_date} /> },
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
          <div className="text-[11.5px] text-gray-400 mb-2">
            <span className="mono text-emerald-300 font-bold">{data.hit_count}</span> of {data.total} levels hit · {data.score_pct}%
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
  return (
    <Section
      title={<span className="flex items-center gap-2"><SectionNo n="03" /><Globe className="w-3.5 h-3.5 text-brand-300" />Global vs India</span>}
      tip="Manual source: DATA_DIR/kal_ka_setup/globals.json with [{name, close, change_pct}]. API source planned for Phase 2.">
      {!ok ? <Empty why={data?.why} /> : (
        <div className="space-y-1.5">
          {(data.rows || []).map((r, i) => {
            const pct = Number(r.change_pct || 0);
            const neg = pct < 0;
            return (
              <div key={i} className="flex items-center gap-2 text-[11.5px]">
                <span className="w-24 text-gray-400">{r.name}</span>
                <div className="flex-1 bg-surface-3 rounded h-2 relative overflow-hidden">
                  <div className={`absolute top-0 ${neg ? 'right-1/2' : 'left-1/2'} h-full`}
                    style={{ width: `${Math.min(50, Math.abs(pct) * 10)}%`, background: neg ? '#ef4444' : '#10b981' }} />
                  <div className="absolute left-1/2 top-0 bottom-0 w-px bg-surface-1" />
                </div>
                <span className={`mono text-[11px] font-bold w-14 text-right ${neg ? 'text-red-300' : 'text-emerald-300'}`}>
                  {fmtSignedPct(pct / 100, 2)}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </Section>
  );
}

/* ── 04 — Technicals ────────────────────────────────────────────────── */
function TechnicalsCard({ data }) {
  const ok = data?.ok;
  const extras = data?.extras || {};
  const fii = data?.fii_dii || {};
  return (
    <Section
      title={<span className="flex items-center gap-2"><SectionNo n="04" /><Gauge className="w-3.5 h-3.5 text-brand-300" />Technicals + fundamentals</span>}>
      {!ok ? <Empty why={data?.why} /> : (
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4 text-[11.5px]">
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
          <Tile label="NIFTY P/E" value={extras.pe_nifty ? <span className="mono">{extras.pe_nifty}</span> : <span className="text-gray-500 italic">not set</span>} />
          <Tile label="USD / INR" value={extras.usd_inr ? <span className="mono">{extras.usd_inr}</span> : <span className="text-gray-500 italic">not set</span>}
                sub={extras.brent ? `Brent ${extras.brent}` : null} />
          <Tile label="RBI Repo" value={extras.repo ? <span className="mono">{extras.repo}</span> : <span className="text-gray-500 italic">not set</span>} />
          <Tile label="FII / DII ₹Cr" value={fii.ok === false ? <span className="text-gray-500 italic">not wired</span>
              : <span className="mono">{fii.fii_net != null ? `${fii.fii_net}/${fii.dii_net}` : '—'}</span>} />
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

/* ── 06 — Option chain (NIFTY) ──────────────────────────────────────── */
function ChainCard({ data }) {
  const ok = data?.ok;
  const rows = (data?.rows || []).map((r) => ({ ...r, ce_oi: -Number(r.ce_oi || 0) }));
  return (
    <Section
      title={<span className="flex items-center gap-2"><SectionNo n="06" /><Layers className="w-3.5 h-3.5 text-brand-300" />{data?.index || 'NIFTY'} option chain</span>}
      tip="Call OI (orange, red zone = resistance); Put OI (green, support). Uses the broker chain through the same resolver as Auto Trade.">
      {!ok ? <Empty why={data?.why} /> : (
        <>
          <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-6 text-[11.5px] mb-2">
            <Tile label="Spot" value={<span className="mono">{fmtNum(data.spot, 2)}</span>} sub={`ATM ${fmtInt(data.atm)}`} />
            <Tile label="PCR" value={<span className="mono">{fmtNum(data.pcr, 2)}</span>} />
            <Tile label="Expiry" value={<span className="mono">{data.expiry}</span>} />
            <Tile label="ATM straddle" value={<span className="mono">±{fmtNum(data.straddle, 2)}</span>}
                  sub={isNum(data.expected_low) ? `${fmtNum(data.expected_low, 2)}–${fmtNum(data.expected_high, 2)}` : null} />
            <Tile label="Biggest CE add" value={data.biggest_ce_add?.strike ? <span className="mono">{data.biggest_ce_add.strike}</span> : '—'}
                  sub={data.biggest_ce_add?.chg != null ? `Δ ${fmtInt(data.biggest_ce_add.chg)}` : null} />
            <Tile label="Biggest PE OI" value={data.biggest_pe_oi?.strike ? <span className="mono">{data.biggest_pe_oi.strike}</span> : '—'}
                  sub={data.biggest_pe_oi?.oi != null ? `OI ${fmtInt(data.biggest_pe_oi.oi)}` : null} />
          </div>
          <div className="h-56">
            <ResponsiveContainer>
              <BarChart data={rows}>
                <CartesianGrid stroke="#232f43" strokeDasharray="2 3" />
                <XAxis dataKey="strike" fontSize={9} stroke="#6b7280" />
                <YAxis fontSize={9} stroke="#6b7280" />
                <Tooltip contentStyle={{ background: '#0d1118', border: '1px solid #232f43', fontSize: 11 }} />
                <ReferenceLine x={data.atm} stroke="#60a5fa" strokeDasharray="3 3" label={{ value: 'ATM', fontSize: 9, fill: '#60a5fa' }} />
                <Bar dataKey="ce_oi" fill="#d95926" name="CE OI (resistance above)" />
                <Bar dataKey="pe_oi" fill="#199e70" name="PE OI (support below)" />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </>
      )}
    </Section>
  );
}

/* ── 07 — SENSEX chain placeholder when index=NIFTY ─────────────────── */
function SensexChainCard() {
  return (
    <Section title={<span className="flex items-center gap-2"><SectionNo n="07" /><Layers className="w-3.5 h-3.5 text-brand-300" />SENSEX option chain</span>}>
      <Empty why="Switch index to SENSEX in the header to render this card from live chain." />
    </Section>
  );
}

/* ── 08 — Historical ─────────────────────────────────────────────────── */
function HistoricalCard({ data }) {
  const out = data?.outcomes;
  return (
    <Section
      title={<span className="flex items-center gap-2"><SectionNo n="08" /><Hash className="w-3.5 h-3.5 text-brand-300" />What happened next</span>}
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
  return (
    <Section
      title={<span className="flex items-center gap-2"><SectionNo n="09" /><ShieldAlert className="w-3.5 h-3.5 text-amber-300" />Risk radar</span>}
      tip="Editable JSON at DATA_DIR/kal_ka_setup/economic_calendar.json. POST /calendar from the API or UI to refresh.">
      {items.length === 0 ? <Empty why="No events in the next 48h. Add some via the calendar JSON." /> : (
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
      title={<span className="flex items-center gap-2"><SectionNo n="10" /><Target className="w-3.5 h-3.5 text-brand-300" />Levels to watch</span>}>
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

function SensexLevelsCard() {
  return (
    <Section title={<span className="flex items-center gap-2"><SectionNo n="11" /><Target className="w-3.5 h-3.5 text-brand-300" />SENSEX levels</span>}>
      <Empty why="Switch index to SENSEX in the header to render this card." />
    </Section>
  );
}

/* ── 12 — Expiry rules ───────────────────────────────────────────────── */
function ExpiryRulesCard({ data }) {
  const rules = data?.rules || [];
  return (
    <Section
      title={<span className="flex items-center gap-2"><SectionNo n="12" /><ListChecks className="w-3.5 h-3.5 text-brand-300" />Rules for expiry day</span>}
      tip="Editable at DATA_DIR/kal_ka_setup/expiry_rules.json (array of strings).">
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
      title={<span className="flex items-center gap-2"><SectionNo n="13" /><Zap className="w-3.5 h-3.5 text-brand-300" />Poll</span>}>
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
