import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, CartesianGrid, Cell,
  ReferenceLine, LabelList, LineChart, Line, ComposedChart, Area,
} from 'recharts';
import {
  TrendingUp, TrendingDown, Zap, ArrowUpRight, ArrowDownRight, Target, Shield,
  Activity, Layers, ChevronRight, Sparkles, Search, BarChart3, PlayCircle, PauseCircle,
  SkipBack, SkipForward, RefreshCw, AlertTriangle, Fingerprint,
} from 'lucide-react';
import { api } from '../../api';
import { fmtInt, fmtNum, fmtPct, fmtQty, isNum, Section, Tip, Empty } from './ui';

/**
 * OI X-Ray 2.0 — an upgraded, presentation-grade read of the SAME live snapshot the
 * original XRay tab uses. Nothing in the backend, the original XRay, the bias tape or
 * any other OI Lab tool is touched by this file — it only re-arranges what ``snap``
 * already carries.
 *
 * Panels:
 *   · Live Zones         Total OI, PCR, Peak OI (CE+PE), Top-3 resistance/support stacks
 *   · Strike Details     one-strike dissection: LTPs, OIs, IVs, PCR, moneyness
 *   · OI Distribution    CE / PE bars across strikes, top walls highlighted
 *   · Conditional Paths  upside (Upar ka raasta) and downside (Niche ka raasta)
 *                        scenarios derived from live walls + a trigger margin
 *   · Cipher Verdict     plain-words read with a confidence pill
 */

/* ── helpers ──────────────────────────────────────────────────────────── */

const toCrore = (n) => {
  if (!isNum(n)) return '—';
  const a = Math.abs(Number(n));
  if (a >= 1e7) return `${(a / 1e7).toFixed(2)} Cr`;
  if (a >= 1e5) return `${(a / 1e5).toFixed(2)} L`;
  return a.toLocaleString('en-IN');
};

const topN = (rows, key, n = 3) => [...(rows || [])]
  .filter((r) => isNum(r?.[key]) && Number(r[key]) > 0)
  .sort((a, b) => Number(b[key]) - Number(a[key]))
  .slice(0, n);

/* ── Live Zones ────────────────────────────────────────────────────── */

function LiveZones({ snap, onStrike }) {
  const T = snap?.analysis?.totals || {};
  const rows = snap?.rows || [];
  const resistances = topN(rows, 'ce_oi', 3);
  const supports = topN(rows, 'pe_oi', 3);
  const peakRow = [...rows].sort((a, b) =>
    ((b.ce_oi || 0) + (b.pe_oi || 0)) - ((a.ce_oi || 0) + (a.pe_oi || 0)))[0];
  const totalOi = (T.ce_oi || 0) + (T.pe_oi || 0);
  return (
    <div className="card !p-4 space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 text-[13px] font-semibold text-gray-100">
          <Activity className="w-4 h-4 text-brand-300" />Live Zones
          <Tip text="Top-3 resistance = strikes with the most CALL open interest above spot. Top-3 support = strikes with the most PUT open interest below spot." />
        </div>
        <span className="text-[11px] text-gray-500 mono">{snap?.fetched_at || ''}</span>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Stat2 label="Total OI" value={toCrore(totalOi)} sub={`PCR: ${isNum(T.pcr_oi) ? Number(T.pcr_oi).toFixed(2) : '—'}`} />
        <Stat2 label="Peak OI (CE+PE)" value={peakRow ? `${fmtInt(peakRow.strike)}` : '—'}
          sub={peakRow ? `${toCrore((peakRow.ce_oi || 0) + (peakRow.pe_oi || 0))}` : ''} />
      </div>
      <div>
        <div className="text-[10.5px] uppercase tracking-wider text-red-300/90 font-semibold mb-1.5 flex items-center gap-1">
          <TrendingDown className="w-3 h-3" />Resistance (Top 3 CE OI)
        </div>
        <ol className="space-y-1">
          {resistances.length ? resistances.map((r, i) => (
            <li key={r.strike}>
              <button onClick={() => onStrike?.(r.strike)}
                className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md border transition hover:bg-red-500/10 ${
                  i === 0 ? 'border-red-500/60 bg-red-500/10' : 'border-surface-3 bg-surface-2/60'
                }`}>
                <span className="flex items-center gap-2">
                  <span className="text-[11px] text-gray-500 w-4">{i + 1}.</span>
                  <span className="mono text-[13px] text-gray-100 font-semibold">{fmtInt(r.strike)}</span>
                  {i === 0 && <span className="text-[9px] uppercase tracking-wider bg-red-500/20 text-red-300 px-1.5 py-0.5 rounded">#1 Wall</span>}
                </span>
                <span className="mono text-[12px] text-red-300 font-semibold">{toCrore(r.ce_oi)}</span>
              </button>
            </li>
          )) : <li className="text-[11.5px] text-gray-500 py-2">no CE wall data</li>}
        </ol>
      </div>
      <div>
        <div className="text-[10.5px] uppercase tracking-wider text-emerald-300/90 font-semibold mb-1.5 flex items-center gap-1">
          <TrendingUp className="w-3 h-3" />Support (Top 3 PE OI)
        </div>
        <ol className="space-y-1">
          {supports.length ? supports.map((r, i) => (
            <li key={r.strike}>
              <button onClick={() => onStrike?.(r.strike)}
                className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md border transition hover:bg-emerald-500/10 ${
                  i === 0 ? 'border-emerald-500/60 bg-emerald-500/10' : 'border-surface-3 bg-surface-2/60'
                }`}>
                <span className="flex items-center gap-2">
                  <span className="text-[11px] text-gray-500 w-4">{i + 1}.</span>
                  <span className="mono text-[13px] text-gray-100 font-semibold">{fmtInt(r.strike)}</span>
                  {i === 0 && <span className="text-[9px] uppercase tracking-wider bg-emerald-500/20 text-emerald-300 px-1.5 py-0.5 rounded">#1 Floor</span>}
                </span>
                <span className="mono text-[12px] text-emerald-300 font-semibold">{toCrore(r.pe_oi)}</span>
              </button>
            </li>
          )) : <li className="text-[11.5px] text-gray-500 py-2">no PE wall data</li>}
        </ol>
      </div>
    </div>
  );
}

/* ── Strike Details ───────────────────────────────────────────────── */

function StrikeDetails({ snap, selected, onSelect }) {
  const rows = snap?.rows || [];
  const atm = snap?.atm;
  const spot = snap?.spot;
  const strike = selected ?? atm;
  const row = rows.find((r) => Number(r.strike) === Number(strike)) || rows[0];
  const moneyness = useMemo(() => {
    if (!row || !isNum(spot)) return '—';
    if (Math.abs(row.strike - spot) < 25) return 'ATM';
    return row.strike > spot ? `OTM +${fmtInt(row.strike - spot)}` : `ITM −${fmtInt(spot - row.strike)}`;
  }, [row, spot]);
  const pcr = useMemo(() => {
    if (!row || !isNum(row.ce_oi) || !isNum(row.pe_oi) || row.ce_oi <= 0) return null;
    return row.pe_oi / row.ce_oi;
  }, [row]);
  return (
    <div className="card !p-4 space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 text-[13px] font-semibold text-gray-100">
          <Layers className="w-4 h-4 text-brand-300" />Strike Details — {row ? fmtInt(row.strike) : '—'}
        </div>
        <select className="input-field !py-1 !px-2 text-[12px]"
          value={strike ?? ''} onChange={(e) => onSelect?.(Number(e.target.value))}>
          {rows.map((r) => <option key={r.strike} value={r.strike}>{fmtInt(r.strike)}{r.strike === atm ? ' · ATM' : ''}</option>)}
        </select>
      </div>
      {!row ? <div className="text-[12px] text-gray-500 py-3 text-center">No strike data</div> : (
        <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-[12px]">
          <KV k="Strike" v={fmtInt(row.strike)} />
          <KV k="Moneyness" v={moneyness} vCls="text-brand-300" />
          <KV k="Call LTP" v={isNum(row.call_ltp) ? `₹${fmtNum(row.call_ltp, 2)}` : '—'} vCls="text-orange-300" />
          <KV k="Put LTP" v={isNum(row.put_ltp) ? `₹${fmtNum(row.put_ltp, 2)}` : '—'} vCls="text-emerald-300" />
          <KV k="Call OI" v={toCrore(row.ce_oi)} vCls="text-orange-300" />
          <KV k="Put OI" v={toCrore(row.pe_oi)} vCls="text-emerald-300" />
          <KV k="CE IV" v={isNum(row.call_iv) ? `${fmtNum(row.call_iv, 1)}` : '—'} />
          <KV k="PE IV" v={isNum(row.put_iv) ? `${fmtNum(row.put_iv, 1)}` : '—'} />
          <KV k="PCR (OI)" v={isNum(pcr) ? fmtNum(pcr, 2) : '—'}
            vCls={isNum(pcr) ? (pcr >= 1 ? 'text-emerald-300' : 'text-orange-300') : ''} />
          <KV k="ΔOI today" v={(
            <span>
              <span className="text-orange-300 mono">CE {isNum(row.ce_oi_chg) ? fmtNum(row.ce_oi_chg / 1e5, 2) : '—'}L</span>
              <span className="text-gray-500"> · </span>
              <span className="text-emerald-300 mono">PE {isNum(row.pe_oi_chg) ? fmtNum(row.pe_oi_chg / 1e5, 2) : '—'}L</span>
            </span>
          )} />
        </div>
      )}
    </div>
  );
}

function KV({ k, v, vCls = 'text-gray-100' }) {
  return (
    <>
      <div className="text-gray-500">{k}:</div>
      <div className={`mono font-semibold text-right ${vCls}`}>{v}</div>
    </>
  );
}

function Stat2({ label, value, sub }) {
  return (
    <div className="bg-surface-2 border border-surface-3 rounded-lg px-3 py-2">
      <div className="text-[10px] uppercase tracking-wider text-gray-500">{label}</div>
      <div className="mono text-[15px] font-semibold text-gray-100">{value}</div>
      {sub && <div className="text-[10.5px] text-gray-500">{sub}</div>}
    </div>
  );
}

/* ── OI Distribution ──────────────────────────────────────────────── */

function OIDistribution({ snap, onStrike }) {
  const rows = snap?.rows || [];
  const spot = snap?.spot;
  const topCe = topN(rows, 'ce_oi', 1)[0];
  const topPe = topN(rows, 'pe_oi', 1)[0];
  const data = useMemo(() => [...rows].sort((a, b) => a.strike - b.strike).map((r) => ({
    strike: Number(r.strike),
    ce: Number(r.ce_oi || 0),
    pe: Number(r.pe_oi || 0),
    isTopCe: topCe && Number(r.strike) === Number(topCe.strike),
    isTopPe: topPe && Number(r.strike) === Number(topPe.strike),
  })), [rows, topCe, topPe]);
  return (
    <div className="card !p-4 space-y-2">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 text-[13px] font-semibold text-gray-100">
          <Target className="w-4 h-4 text-brand-300" />OI Distribution
          <Tip text="Bars show CE OI (orange, upper) and PE OI (emerald, lower) per strike. The #1 wall and #1 floor glow." />
        </div>
        <div className="flex items-center gap-2 text-[10.5px] text-gray-500">
          <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-sm bg-orange-500" />CE OI</span>
          <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-sm bg-emerald-500" />PE OI</span>
        </div>
      </div>
      <div style={{ width: '100%', height: 260 }}>
        <ResponsiveContainer>
          <BarChart data={data} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}
            onClick={(e) => { if (e?.activeLabel != null) onStrike?.(Number(e.activeLabel)); }}>
            <CartesianGrid stroke="#232f43" strokeDasharray="3 3" />
            <XAxis dataKey="strike" tick={{ fontSize: 9, fill: '#6b7280' }} />
            <YAxis tick={{ fontSize: 9, fill: '#6b7280' }} tickFormatter={toCrore} />
            <Tooltip contentStyle={{ background: '#0b1220', border: '1px solid #232f43', fontSize: 12 }}
              formatter={(v, n) => [toCrore(v), n === 'ce' ? 'CE OI' : 'PE OI']}
              labelFormatter={(l) => `Strike ${fmtInt(l)}`} />
            {isNum(spot) && <ReferenceLine x={Math.round(spot / 50) * 50} stroke="#3987e5" strokeDasharray="3 3"
              label={{ value: `SPOT ${fmtInt(spot)}`, position: 'top', fill: '#3987e5', fontSize: 10 }} />}
            <Bar dataKey="ce" stackId="x">
              {data.map((d, i) => <Cell key={i} fill={d.isTopCe ? '#ff6b35' : '#d95926'} opacity={d.isTopCe ? 1 : 0.7} />)}
            </Bar>
            <Bar dataKey="pe" stackId="x">
              {data.map((d, i) => <Cell key={i} fill={d.isTopPe ? '#2dd4a0' : '#199e70'} opacity={d.isTopPe ? 1 : 0.7} />)}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

/* ── Conditional Scenarios ────────────────────────────────────────── */

function ConditionalScenarios({ snap, triggerMargin = 60 }) {
  const rows = snap?.rows || [];
  const spot = snap?.spot;
  const resistances = topN(rows, 'ce_oi', 3);
  const supports = topN(rows, 'pe_oi', 3);
  const wallCE = resistances[0];
  const nextCE = resistances[1];
  const wallPE = supports[0];
  const nextPE = supports[1];
  if (!isNum(spot) || !wallCE || !wallPE) {
    return <div className="card !p-4 text-[12px] text-gray-500">Scenarios appear once walls are detected.</div>;
  }
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <ScenarioCard
        kind="up"
        title="Upar ka raasta"
        subtitle={`Trigger: Spot 15-min close above ${fmtInt(wallCE.strike)}`}
        levels={[
          { label: 'Agli call', value: nextCE?.strike, tag: nextCE ? toCrore(nextCE.ce_oi) : '—', color: 'text-gray-300' },
          { label: `${toCrore(wallCE.ce_oi)} Call deewar`, value: wallCE.strike, tag: '#1 Wall', color: 'text-red-300', hero: true },
          { label: 'Trigger', value: Math.round((spot + triggerMargin / 2) / 10) * 10, tag: `+${Math.round(triggerMargin / 2)} pts`, color: 'text-amber-300' },
          { label: 'Spot', value: spot, tag: 'now', color: 'text-sky-300' },
          { label: 'Put floor', value: wallPE.strike, tag: toCrore(wallPE.pe_oi), color: 'text-emerald-300' },
        ]}
        verdict={`A 15-minute close above ${fmtInt(wallCE.strike)} means the ${toCrore(wallCE.ce_oi)} call wall has cracked. Next supply sits at ${nextCE ? fmtInt(nextCE.strike) : '—'}.`}
      />
      <ScenarioCard
        kind="down"
        title="Niche ka raasta"
        subtitle={`Trigger: Spot 15-min close below ${fmtInt(wallPE.strike)}`}
        levels={[
          { label: 'Call ceiling', value: wallCE.strike, tag: toCrore(wallCE.ce_oi), color: 'text-red-300' },
          { label: 'Spot', value: spot, tag: 'now', color: 'text-sky-300' },
          { label: 'Trigger', value: Math.round((spot - triggerMargin / 2) / 10) * 10, tag: `−${Math.round(triggerMargin / 2)} pts`, color: 'text-amber-300' },
          { label: `${toCrore(wallPE.pe_oi)} Put floor`, value: wallPE.strike, tag: '#1 Floor', color: 'text-emerald-300', hero: true },
          { label: 'Agla put', value: nextPE?.strike, tag: nextPE ? toCrore(nextPE.pe_oi) : '—', color: 'text-gray-300' },
        ]}
        verdict={`A 15-minute close below ${fmtInt(wallPE.strike)} means the ${toCrore(wallPE.pe_oi)} put floor has given way. Next demand sits at ${nextPE ? fmtInt(nextPE.strike) : '—'}.`}
      />
    </div>
  );
}

function ScenarioCard({ kind, title, subtitle, levels, verdict }) {
  const Icon = kind === 'up' ? ArrowUpRight : ArrowDownRight;
  const chipCls = kind === 'up'
    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
    : 'border-red-500/40 bg-red-500/10 text-red-300';
  return (
    <div className="card !p-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md border text-[11.5px] font-semibold uppercase tracking-wider ${chipCls}`}>
            <Icon className="w-3.5 h-3.5" />{title}
          </span>
        </div>
      </div>
      <div className="text-[12px] text-gray-400">{subtitle}</div>
      <div className="relative py-2">
        <div className="absolute left-1/2 -translate-x-px top-0 bottom-0 w-px bg-surface-3/70" />
        <ol className="space-y-1.5">
          {levels.map((l, i) => (
            <li key={i} className={`relative flex items-center justify-between pl-4 pr-2 py-1.5 rounded-md ${l.hero ? 'bg-surface-3/60 ring-1 ring-inset ring-amber-500/20' : ''}`}>
              <span className="flex items-center gap-2">
                <span className={`w-2 h-2 rounded-full ${l.hero ? 'bg-amber-400' : 'bg-gray-500'}`} />
                <span className="text-[11.5px] text-gray-400">{l.label}</span>
              </span>
              <span className="flex items-center gap-2">
                <span className={`text-[10.5px] uppercase tracking-wider ${l.color}`}>{l.tag}</span>
                <span className="mono text-[12.5px] font-semibold text-gray-100">{isNum(l.value) ? fmtInt(l.value) : '—'}</span>
              </span>
            </li>
          ))}
        </ol>
      </div>
      <div className="text-[12px] text-gray-300 leading-relaxed border-t border-surface-3/60 pt-2">{verdict}</div>
    </div>
  );
}

/* ── Cipher-style Verdict ─────────────────────────────────────────── */

function CipherVerdict({ snap }) {
  const A = snap?.analysis || {};
  const bias = A.bias || {};
  const score = Number(bias.score || 0);
  const confidence = Math.min(99, Math.max(10, Math.round(50 + Math.abs(score) * 0.8)));
  const isBull = score >= 10;
  const isBear = score <= -10;
  const tagCls = isBull
    ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-300'
    : isBear
      ? 'border-red-500/60 bg-red-500/15 text-red-300'
      : 'border-surface-3 bg-surface-2 text-gray-300';
  const headline = isBull
    ? 'SUPPORT POSITIONING IS BUILDING'
    : isBear
      ? 'RESISTANCE POSITIONING IS BUILDING'
      : 'POSITIONING IS BALANCED';
  const bullets = (A.narrative && A.narrative.length) ? A.narrative : [];
  return (
    <div className="card !p-4 space-y-3">
      <div className="flex flex-wrap items-center gap-2 justify-between">
        <div className="flex items-center gap-2">
          <Sparkles className="w-4 h-4 text-brand-300" />
          <span className="text-[13px] font-semibold text-gray-100">Cipher-style Verdict</span>
          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[10.5px] uppercase tracking-wider font-semibold ${tagCls}`}>
            <Zap className="w-3 h-3" />{headline}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-[10.5px] uppercase tracking-wider text-gray-500">Activity confidence</span>
          <span className={`px-2 py-0.5 rounded border text-[12px] font-bold mono ${
            confidence >= 80 ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-300'
              : confidence >= 60 ? 'border-amber-500/60 bg-amber-500/15 text-amber-300'
              : 'border-surface-3 bg-surface-2 text-gray-400'}`}>
            {confidence}%
          </span>
        </div>
      </div>
      {bullets.length > 0 && (
        <ul className="space-y-1.5">
          {bullets.slice(0, 5).map((t, i) => (
            <li key={i} className="flex gap-2 text-[12.5px] leading-snug text-gray-300">
              <ChevronRight className="w-3.5 h-3.5 text-brand-400 mt-0.5 shrink-0" />
              <span>{t}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="text-[10.5px] text-gray-500 italic border-t border-surface-3/60 pt-2">
        Educational market analysis. Not investment advice.
      </div>
    </div>
  );
}

/* ── BIGGEST CHANGES (today's deltas) ─────────────────────────────── */

function BiggestChanges({ snap }) {
  const rows = snap?.rows || [];
  const topPut = [...rows].filter((r) => isNum(r.pe_oi_chg) && r.pe_oi_chg > 0)
    .sort((a, b) => b.pe_oi_chg - a.pe_oi_chg).slice(0, 3);
  const topCall = [...rows].filter((r) => isNum(r.ce_oi_chg) && r.ce_oi_chg !== 0)
    .sort((a, b) => Math.abs(b.ce_oi_chg) - Math.abs(a.ce_oi_chg)).slice(0, 3);
  if (!topPut.length && !topCall.length) return null;
  return (
    <div className="card !p-4 space-y-3">
      <div className="text-[13px] font-semibold text-gray-100 flex items-center gap-2">
        <Activity className="w-4 h-4 text-brand-300" />Biggest Changes
        <Tip text="Strikes with the largest OI change since yesterday's close. Puts added at/below the money = fresh support. Calls cut at/above the money = short covering." />
      </div>
      {topPut.length > 0 && (
        <div>
          <div className="text-[10.5px] uppercase tracking-wider text-emerald-300/90 font-semibold mb-1">Puts (fresh OI)</div>
          <ChangeList rows={topPut} field="pe_oi_chg" sign="+" color="text-emerald-300" />
        </div>
      )}
      {topCall.length > 0 && (
        <div>
          <div className="text-[10.5px] uppercase tracking-wider text-red-300/90 font-semibold mb-1">Calls (OI move)</div>
          <ChangeList rows={topCall} field="ce_oi_chg" sign="±" color="text-red-300" />
        </div>
      )}
    </div>
  );
}

function ChangeList({ rows, field, sign, color }) {
  return (
    <ol className="space-y-1">
      {rows.map((r) => {
        const v = Number(r[field] || 0);
        const label = sign === '+' ? 'Put Writing' : (v > 0 ? 'Call Writing' : 'Call Short Covering');
        return (
          <li key={r.strike} className="flex items-center justify-between px-2.5 py-1.5 rounded-md border border-surface-3 bg-surface-2/60 text-[12px]">
            <span className="mono text-gray-100">{fmtInt(r.strike)} {field === 'pe_oi_chg' ? 'PE' : 'CE'}</span>
            <span className={`mono font-semibold ${color}`}>{v >= 0 ? '+' : ''}{fmtNum(v / 1e5, 2)}L</span>
            <span className="text-[10.5px] text-gray-500">{label}</span>
          </li>
        );
      })}
    </ol>
  );
}

/* ── Pattern Scanner ──────────────────────────────────────────────── */

function PatternScanner({ indexKey }) {
  const [interval, setInterval_] = useState(15);
  const [days, setDays] = useState(20);
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [selected, setSelected] = useState(new Set());

  const load = useCallback(async () => {
    setBusy(true); setErr('');
    try {
      const r = await api.xray2Patterns({ index: indexKey, days, interval });
      if (r?.status === 'error') setErr(r.message); else setData(r);
    } catch (e) { setErr(String(e.message || e)); } finally { setBusy(false); }
  }, [indexKey, days, interval]);
  useEffect(() => { load(); }, [load]);

  const togglePat = (p) => setSelected((cur) => {
    const next = new Set(cur); if (next.has(p)) next.delete(p); else next.add(p); return next;
  });

  const counts = data?.counts || {};
  const labels = data?.labels || {};
  const tones = data?.tones || {};
  const candleKeys = Object.keys(labels).filter((k) => tones[k] !== undefined && !['double_top','double_bottom','rectangle'].includes(k));
  const chartKeys = ['double_top','double_bottom','rectangle'];
  const recent = (data?.recent || []).filter((c) =>
    selected.size === 0 || c.patterns.some((p) => selected.has(p)));

  const toneCls = (t) => t === 'bullish' ? 'text-emerald-300' : t === 'bearish' ? 'text-red-300' : 'text-amber-300';
  const dotCls = (t) => t === 'bullish' ? 'bg-emerald-400' : t === 'bearish' ? 'bg-red-400' : 'bg-amber-400';

  return (
    <div className="card !p-4 space-y-3">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2 text-[13px] font-semibold text-gray-100">
          <Search className="w-4 h-4 text-brand-300" />Pattern Scanner
          <Tip text="Candlestick + light-touch chart-pattern scan on stored index OHLC. Change the interval to scan 1m, 5m, 15m or daily bars." />
        </div>
        <div className="flex items-center gap-2">
          <select className="input-field !py-1 !px-2 text-[12px]" value={interval} onChange={(e) => setInterval_(Number(e.target.value))}>
            {[1, 5, 15, 30, 60, 240].map((v) => <option key={v} value={v}>{v} min</option>)}
          </select>
          <select className="input-field !py-1 !px-2 text-[12px]" value={days} onChange={(e) => setDays(Number(e.target.value))}>
            {[5, 10, 20, 40, 60, 120].map((v) => <option key={v} value={v}>last {v} days</option>)}
          </select>
          <button onClick={load} disabled={busy} className="btn-secondary !py-1.5 !px-2">
            <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>
      {err && <div className="text-[12px] text-red-400 flex items-start gap-1.5"><AlertTriangle className="w-3.5 h-3.5 mt-0.5" />{err}</div>}
      {!data?.available ? (
        <Empty>{data?.message || (busy ? 'Scanning…' : 'No OHLC data for this range.')}</Empty>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          <div>
            <div className="text-[10.5px] uppercase tracking-wider text-gray-500 mb-1">Candlestick Patterns</div>
            <div className="border border-surface-3 rounded-lg divide-y divide-surface-3/60">
              {candleKeys.map((k) => (
                <button key={k} onClick={() => togglePat(k)}
                  className={`w-full flex items-center justify-between px-2.5 py-1.5 text-[12px] hover:bg-surface-3/40 ${selected.has(k) ? 'bg-brand-500/10' : ''}`}>
                  <span className="flex items-center gap-2">
                    {selected.has(k) ? <span className="text-emerald-400">✓</span> : <span className="w-3" />}
                    <span className={`w-2 h-2 rounded-full ${dotCls(tones[k])}`} />
                    <span className={toneCls(tones[k])}>{labels[k]}</span>
                  </span>
                  <span className="mono text-gray-400">{counts[k] || 0}</span>
                </button>
              ))}
            </div>
          </div>
          <div>
            <div className="text-[10.5px] uppercase tracking-wider text-gray-500 mb-1">Chart Patterns</div>
            <div className="border border-surface-3 rounded-lg divide-y divide-surface-3/60">
              {chartKeys.map((k) => (
                <button key={k} onClick={() => togglePat(k)}
                  className={`w-full flex items-center justify-between px-2.5 py-1.5 text-[12px] hover:bg-surface-3/40 ${selected.has(k) ? 'bg-brand-500/10' : ''}`}>
                  <span className="flex items-center gap-2">
                    {selected.has(k) ? <span className="text-emerald-400">✓</span> : <span className="w-3" />}
                    <span className={`w-2 h-2 rounded-full ${dotCls(tones[k])}`} />
                    <span className={toneCls(tones[k])}>{labels[k]}</span>
                  </span>
                  <span className="mono text-gray-400">{counts[k] || 0}</span>
                </button>
              ))}
            </div>
            <div className="text-[10.5px] text-gray-500 mt-2">
              Click a pattern to filter the "latest hits" list below. Click again to clear it.
            </div>
          </div>
        </div>
      )}
      {data?.available && recent.length > 0 && (
        <div>
          <div className="text-[10.5px] uppercase tracking-wider text-gray-500 mb-1 mt-2">
            Latest hits ({recent.length})
            {data.interval_min ? ` · ${data.interval_min}m bars` : ''}
          </div>
          <div className="overflow-x-auto border border-surface-3 rounded-lg">
            <table className="w-full text-[12px]">
              <thead className="text-[10px] uppercase tracking-wider text-gray-500">
                <tr className="border-b border-surface-3">
                  <th className="px-2 py-1.5 text-left">Time</th>
                  <th className="px-2 py-1.5 text-right">O</th>
                  <th className="px-2 py-1.5 text-right">H</th>
                  <th className="px-2 py-1.5 text-right">L</th>
                  <th className="px-2 py-1.5 text-right">C</th>
                  <th className="px-2 py-1.5 text-left">Patterns</th>
                </tr>
              </thead>
              <tbody>
                {recent.map((c, i) => (
                  <tr key={i} className="border-b border-surface-3/50">
                    <td className="px-2 py-1 mono text-gray-300">{c.ts.replace('T', ' ').slice(0, 16)}</td>
                    <td className="px-2 py-1 text-right mono">{fmtNum(c.o, 2)}</td>
                    <td className="px-2 py-1 text-right mono">{fmtNum(c.h, 2)}</td>
                    <td className="px-2 py-1 text-right mono">{fmtNum(c.l, 2)}</td>
                    <td className="px-2 py-1 text-right mono">{fmtNum(c.c, 2)}</td>
                    <td className="px-2 py-1">
                      <span className="flex flex-wrap gap-1">
                        {c.patterns.map((p) => (
                          <span key={p} className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                            tones[p] === 'bullish' ? 'bg-emerald-500/15 text-emerald-300'
                              : tones[p] === 'bearish' ? 'bg-red-500/15 text-red-300'
                              : 'bg-amber-500/15 text-amber-300'}`}>{labels[p] || p}</span>
                        ))}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {data?.available && (data.chart_patterns || []).length > 0 && (
        <div className="text-[11.5px] text-gray-400 border-t border-surface-3/60 pt-2">
          <div className="text-[10.5px] uppercase tracking-wider text-gray-500 mb-1">Chart pattern hits</div>
          <ul className="space-y-1">
            {data.chart_patterns.map((cp, i) => (
              <li key={i} className="flex items-center gap-2">
                <span className={`w-1.5 h-1.5 rounded-full ${dotCls(tones[cp.pattern])}`} />
                <span className={toneCls(tones[cp.pattern]) + ' font-semibold'}>{labels[cp.pattern]}</span>
                <span className="text-gray-500">{cp.from?.replace('T', ' ').slice(0, 16)} → {cp.to?.replace('T', ' ').slice(0, 16)}</span>
                {isNum(cp.level) && <span className="mono text-gray-300">@ {fmtNum(cp.level, 2)}</span>}
                {isNum(cp.level_hi) && <span className="mono text-gray-300">range {fmtNum(cp.level_lo, 2)}–{fmtNum(cp.level_hi, 2)}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/* ── Footprint (approximated) ─────────────────────────────────────── */

function Footprint({ indexKey }) {
  const [day, setDay] = useState(() => new Date().toISOString().slice(0, 10));
  const [interval, setInterval_] = useState(15);
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const load = useCallback(async () => {
    setBusy(true); setErr('');
    try {
      const r = await api.xray2Footprint({ index: indexKey, date: day, interval });
      if (r?.status === 'error') setErr(r.message); else setData(r);
    } catch (e) { setErr(String(e.message || e)); } finally { setBusy(false); }
  }, [indexKey, day, interval]);
  useEffect(() => { load(); }, [load]);

  const bars = data?.bars || [];
  const chartData = useMemo(() => bars.map((b) => ({
    time: (b.ts || '').slice(11, 16), delta: b.delta, cvd: b.cvd, close: b.c,
  })), [bars]);
  const highlights = bars.filter((b) => b.stack || b.trapped).slice(-20).reverse();
  const T = data?.totals || {};

  return (
    <div className="card !p-4 space-y-3">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2 text-[13px] font-semibold text-gray-100">
          <Fingerprint className="w-4 h-4 text-brand-300" />Footprint
          <span className="px-1.5 py-0.5 rounded text-[9.5px] font-semibold uppercase tracking-wider bg-amber-500/15 text-amber-300">approx</span>
          <Tip text="Per-bar buy / sell volume is split by where the close sat inside the bar's range. This is a proxy — true tick-level order flow is not stored, so treat the numbers as directional, not exact." />
        </div>
        <div className="flex items-center gap-2">
          <input type="date" className="input-field !py-1 !px-2 text-[12px]" value={day} onChange={(e) => setDay(e.target.value)} />
          <select className="input-field !py-1 !px-2 text-[12px]" value={interval} onChange={(e) => setInterval_(Number(e.target.value))}>
            {[1, 5, 15, 30, 60].map((v) => <option key={v} value={v}>{v} min</option>)}
          </select>
          <button onClick={load} disabled={busy} className="btn-secondary !py-1.5 !px-2">
            <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>
      {err && <div className="text-[12px] text-red-400 flex items-start gap-1.5"><AlertTriangle className="w-3.5 h-3.5 mt-0.5" />{err}</div>}
      {!data?.available ? (
        <Empty>{data?.message || (busy ? 'Loading…' : 'Pick a date with stored OHLCV.')}</Empty>
      ) : (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
            <Stat2 label="Bars" value={fmtInt(bars.length)} />
            <Stat2 label="Volume" value={fmtQty(T.volume)} />
            <Stat2 label="Buy vol" value={fmtQty(T.buy_vol)} />
            <Stat2 label="Sell vol" value={fmtQty(T.sell_vol)} />
            <Stat2 label="Net Δ" value={fmtNum(T.net_delta, 0)}
              sub={isNum(data.buy_imbalance_pct) ? `buy imbalance ${fmtNum(data.buy_imbalance_pct, 1)}%` : ''} />
          </div>
          <div style={{ width: '100%', height: 220 }}>
            <ResponsiveContainer>
              <ComposedChart data={chartData} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
                <CartesianGrid stroke="#232f43" strokeDasharray="3 3" />
                <XAxis dataKey="time" tick={{ fontSize: 9, fill: '#6b7280' }} />
                <YAxis yAxisId="d" tick={{ fontSize: 9, fill: '#6b7280' }} />
                <YAxis yAxisId="c" orientation="right" tick={{ fontSize: 9, fill: '#3987e5' }} />
                <Tooltip contentStyle={{ background: '#0b1220', border: '1px solid #232f43', fontSize: 12 }} />
                <ReferenceLine y={0} yAxisId="d" stroke="#6b7280" />
                <Bar yAxisId="d" dataKey="delta">
                  {chartData.map((d, i) => <Cell key={i} fill={d.delta >= 0 ? '#199e70' : '#d95926'} />)}
                </Bar>
                <Line yAxisId="c" type="monotone" dataKey="cvd" stroke="#3987e5" dot={false} strokeWidth={2} />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
          {highlights.length > 0 && (
            <div>
              <div className="text-[10.5px] uppercase tracking-wider text-gray-500 mb-1">Flow highlights</div>
              <ul className="space-y-1 text-[12px]">
                {highlights.map((b, i) => (
                  <li key={i} className="flex items-center justify-between px-2.5 py-1.5 rounded-md border border-surface-3 bg-surface-2/60">
                    <span className="flex items-center gap-2">
                      <span className="mono text-gray-300">{(b.ts || '').slice(11, 16)}</span>
                      {b.stack && <span className="px-1.5 py-0.5 rounded text-[10px] bg-sky-500/15 text-sky-300">{b.stack.replace('_', ' ')}</span>}
                      {b.trapped && <span className="px-1.5 py-0.5 rounded text-[10px] bg-amber-500/15 text-amber-300">{b.trapped.replace('_', ' ')}</span>}
                    </span>
                    <span className="flex items-center gap-3">
                      <span className="mono text-gray-400">C {fmtNum(b.c, 2)}</span>
                      <span className={`mono font-semibold ${b.delta >= 0 ? 'text-emerald-300' : 'text-red-300'}`}>
                        Δ {b.delta >= 0 ? '+' : ''}{fmtNum(b.delta, 0)}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="text-[10.5px] text-gray-500 italic border-t border-surface-3/60 pt-2">{data.note}</div>
        </>
      )}
    </div>
  );
}

/* ── Replay ───────────────────────────────────────────────────────── */

function Replay({ indexKey }) {
  const [sessions, setSessions] = useState([]);
  const [day, setDay] = useState('');
  const [data, setData] = useState(null);
  const [cursor, setCursor] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(4); // bars/sec
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const timer = useRef(null);

  useEffect(() => {
    api.xray2ReplaySessions({ index: indexKey }).then((r) => {
      if (r?.status === 'ok') {
        setSessions(r.sessions || []);
        if (!day && r.sessions?.length) setDay(r.sessions[0].date);
      }
    }).catch(() => {});
  }, [indexKey]);     // eslint-disable-line react-hooks/exhaustive-deps

  const load = useCallback(async () => {
    if (!day) return;
    setBusy(true); setErr('');
    try {
      const r = await api.xray2Replay({ index: indexKey, date: day });
      if (r?.status === 'error') setErr(r.message); else { setData(r); setCursor(0); setPlaying(false); }
    } catch (e) { setErr(String(e.message || e)); } finally { setBusy(false); }
  }, [indexKey, day]);
  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (!playing || !data?.frames?.length) { if (timer.current) { clearInterval(timer.current); timer.current = null; } return undefined; }
    timer.current = window.setInterval(() => {
      setCursor((c) => {
        const next = c + 1;
        if (next >= data.frames.length) { setPlaying(false); return c; }
        return next;
      });
    }, Math.max(60, 1000 / Math.max(1, speed)));
    return () => { if (timer.current) clearInterval(timer.current); timer.current = null; };
  }, [playing, data, speed]);

  const frames = data?.frames || [];
  const up_to = frames.slice(0, Math.max(1, cursor + 1));
  const cur = up_to[up_to.length - 1];

  return (
    <div className="card !p-4 space-y-3">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2 text-[13px] font-semibold text-gray-100">
          <PlayCircle className="w-4 h-4 text-brand-300" />Replay
          <Tip text="Minute-by-minute playback of the OI Lab's recorded bias tape (score + spot). Scrub with the slider or press play." />
        </div>
        <div className="flex items-center gap-2">
          <select className="input-field !py-1 !px-2 text-[12px]" value={day} onChange={(e) => setDay(e.target.value)}>
            {sessions.length === 0 && <option value="">— pick a date —</option>}
            {sessions.map((s) => <option key={s.date} value={s.date}>{s.date} · {s.minutes} min</option>)}
          </select>
          <button onClick={load} disabled={busy || !day} className="btn-secondary !py-1.5 !px-2">
            <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>
      {err && <div className="text-[12px] text-red-400 flex items-start gap-1.5"><AlertTriangle className="w-3.5 h-3.5 mt-0.5" />{err}</div>}
      {!data?.available ? (
        <Empty>{data?.message || (busy ? 'Loading tape…' : 'Pick a recorded session above.')}</Empty>
      ) : (
        <>
          <div className="flex items-center gap-2 flex-wrap">
            <button onClick={() => setCursor(0)} className="btn-secondary !py-1 !px-2"><SkipBack className="w-3.5 h-3.5" /></button>
            <button onClick={() => setPlaying((p) => !p)} className="btn-primary !py-1 !px-2.5 text-[12px] flex items-center gap-1">
              {playing ? <><PauseCircle className="w-3.5 h-3.5" />Pause</> : <><PlayCircle className="w-3.5 h-3.5" />Play</>}
            </button>
            <button onClick={() => setCursor((c) => Math.min(frames.length - 1, c + 1))} className="btn-secondary !py-1 !px-2"><SkipForward className="w-3.5 h-3.5" /></button>
            <input type="range" min={0} max={Math.max(0, frames.length - 1)} value={cursor}
              onChange={(e) => { setPlaying(false); setCursor(Number(e.target.value)); }}
              className="flex-1 min-w-[160px]" />
            <select className="input-field !py-1 !px-2 text-[12px]" value={speed} onChange={(e) => setSpeed(Number(e.target.value))}>
              {[1, 2, 4, 8, 16].map((s) => <option key={s} value={s}>{s}×</option>)}
            </select>
            <span className="text-[11.5px] text-gray-500 mono">{cursor + 1} / {frames.length}</span>
          </div>
          {cur && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <Stat2 label="Time" value={cur.time} />
              <Stat2 label="Score" value={isNum(cur.score) ? fmtNum(cur.score, 1) : '—'}
                sub={cur.label || ''} />
              <Stat2 label="Spot" value={isNum(cur.spot) ? fmtNum(cur.spot, 2) : '—'}
                sub={data.open ? `open ${fmtNum(data.open, 2)}` : ''} />
              <Stat2 label="PCR / Pain" value={`${isNum(cur.pcr_oi) ? fmtNum(cur.pcr_oi, 2) : '—'} · ${isNum(cur.max_pain) ? fmtInt(cur.max_pain) : '—'}`} />
            </div>
          )}
          <div style={{ width: '100%', height: 220 }}>
            <ResponsiveContainer>
              <ComposedChart data={up_to.map((f) => ({
                time: f.time, score: f.score, spot: f.spot,
              }))} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
                <CartesianGrid stroke="#232f43" strokeDasharray="3 3" />
                <XAxis dataKey="time" tick={{ fontSize: 9, fill: '#6b7280' }} />
                <YAxis yAxisId="s" tick={{ fontSize: 9, fill: '#9b59b6' }} domain={[-100, 100]} />
                <YAxis yAxisId="p" orientation="right" tick={{ fontSize: 9, fill: '#3987e5' }} />
                <Tooltip contentStyle={{ background: '#0b1220', border: '1px solid #232f43', fontSize: 12 }} />
                <ReferenceLine y={0} yAxisId="s" stroke="#6b7280" />
                <Area yAxisId="s" type="monotone" dataKey="score" stroke="#9b59b6" fill="#9b59b6" fillOpacity={0.15} />
                <Line yAxisId="p" type="monotone" dataKey="spot" stroke="#3987e5" dot={false} strokeWidth={2} />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
          <div className="text-[10.5px] text-gray-500 italic border-t border-surface-3/60 pt-2">{data.note}</div>
        </>
      )}
    </div>
  );
}

/* ── Main Export ──────────────────────────────────────────────────── */

export default function XRay2({ snap }) {
  const [strike, setStrike] = useState(null);
  const [plus, setPlus] = useState(''); // 'patterns' | 'footprint' | 'replay' | ''
  if (!snap) return null;
  const spot = snap.spot;
  const indexKey = snap.index || snap.label || 'NIFTY';
  const Btn = ({ id, lbl, Icon }) => (
    <button onClick={() => setPlus((p) => p === id ? '' : id)}
      className={`px-3 py-1.5 rounded-md text-[12.5px] flex items-center gap-1.5 border transition ${
        plus === id ? 'border-brand-500/60 bg-brand-500/15 text-brand-300'
          : 'border-surface-3 text-gray-400 hover:text-white'}`}>
      <Icon className="w-3.5 h-3.5" />{lbl}
    </button>
  );
  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-brand-500/30 bg-brand-500/5 px-3 py-2 text-[12px] text-gray-300 flex items-start gap-2">
        <Sparkles className="w-4 h-4 text-brand-300 mt-0.5 shrink-0" />
        <div>
          <b className="text-brand-300">OI X-Ray 2.0</b> — presentation-grade read of the SAME live snapshot the original X-Ray uses.
          Nothing in the backend, the bias tape or the original X-Ray is touched by this view.
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-[12px] text-gray-500">
          {snap.label || snap.index} · Spot <span className="mono text-gray-200 font-semibold">{fmtNum(spot, 2)}</span>
          {isNum(snap.spot_change) && (
            <span className={`ml-2 mono ${snap.spot_change >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
              {snap.spot_change >= 0 ? '+' : ''}{fmtNum(snap.spot_change, 2)}
              {isNum(snap.spot_change_pct) && ` (${snap.spot_change_pct >= 0 ? '+' : ''}${fmtNum(snap.spot_change_pct, 2)}%)`}
            </span>
          )}
          · ATM <span className="mono text-gray-200">{fmtInt(snap.atm)}</span>
          · Expiry <span className="mono text-gray-200">{snap.expiry}</span>
        </div>
        <div className="flex items-center gap-1.5">
          <Btn id="patterns" lbl="Patterns" Icon={Search} />
          <Btn id="footprint" lbl="Footprint" Icon={Fingerprint} />
          <Btn id="replay" lbl="Replay" Icon={PlayCircle} />
        </div>
      </div>

      <CipherVerdict snap={snap} />

      <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_minmax(0,1fr)]">
        <LiveZones snap={snap} onStrike={setStrike} />
        <OIDistribution snap={snap} onStrike={setStrike} />
        <StrikeDetails snap={snap} selected={strike} onSelect={setStrike} />
      </div>

      <ConditionalScenarios snap={snap} />

      <BiggestChanges snap={snap} />

      {plus === 'patterns' && <PatternScanner indexKey={indexKey} />}
      {plus === 'footprint' && <Footprint indexKey={indexKey} />}
      {plus === 'replay' && <Replay indexKey={indexKey} />}
    </div>
  );
}
