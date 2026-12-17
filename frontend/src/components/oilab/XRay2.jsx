import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, CartesianGrid, Cell,
  ReferenceLine, LineChart, Line, ComposedChart, Area,
} from 'recharts';
import {
  TrendingUp, TrendingDown, Zap, ArrowUpRight, ArrowDownRight, Target, Shield,
  Activity, Layers, ChevronRight, Sparkles, Search, PlayCircle, PauseCircle,
  SkipBack, SkipForward, RefreshCw, AlertTriangle, Fingerprint, Compass, CircleDot, Radio,
} from 'lucide-react';
import { api } from '../../api';
import { fmtInt, fmtNum, fmtPct, fmtQty, isNum, Section, Tip, Empty } from './ui';
import KalKaSetup, { AajKaSetup } from './KalKaSetup';

/**
 * OI X-Ray 2.0 — presentation-grade read of the SAME live snapshot the original X-Ray
 * uses, styled like the Cipher AI "Kal Ka Setup" screenshots.
 *
 * Reads only from the ``snap`` object (and from a few isolated add-on endpoints for
 * Pattern Scanner, Footprint and Replay). Writes nothing anywhere. Never touches the
 * original X-Ray, the bias tape, the score engine or any other OI Lab tool.
 *
 * Panels:
 *   · Quantflux Verdict   next-session tag (BULLISH / BEARISH / NEUTRAL) + confidence,
 *                         expected ceiling/floor with reasons, triggers, biggest OI
 *                         changes formatted Cipher-style
 *   · Live Zones          Total OI, PCR, Peak OI, top CE / PE zones from the computed
 *                         accumulation zones (not naive top-N)
 *   · OI Distribution     CE / PE bars across strikes using nested row fields
 *   · Strike Details      LTPs, OIs, IVs, PCR, buildup for the selected strike
 *   · Conditional Paths   Upar / Niche ka raasta
 *   · Biggest Changes     Put Writing / Call Writing / Call Short Covering, in L / %
 *   · Patterns / Footprint / Replay — optional sub-panels
 */

/* ── helpers ──────────────────────────────────────────────────────────── */

const toCrore = (n) => {
  if (!isNum(n)) return '—';
  const a = Math.abs(Number(n));
  const sign = Number(n) < 0 ? '−' : '';
  if (a >= 1e7) return `${sign}${(a / 1e7).toFixed(2)} Cr`;
  if (a >= 1e5) return `${sign}${(a / 1e5).toFixed(2)} L`;
  return `${sign}${a.toLocaleString('en-IN')}`;
};
// Compact axis label — short, no decimals, never wraps onto two lines.
const toCroreShort = (n) => {
  if (!isNum(n)) return '';
  const a = Math.abs(Number(n));
  if (a === 0) return '0';
  if (a >= 1e7) return `${(a / 1e7).toFixed(1)}Cr`;
  if (a >= 1e5) return `${Math.round(a / 1e5)}L`;
  if (a >= 1e3) return `${Math.round(a / 1e3)}K`;
  return `${Math.round(a)}`;
};

// read nested: snap.rows[i].ce / .pe each carry { oi, oi_chg, oi_since_open, ltp, iv, delta, theta, volume, buildup }
const rowOI = (r, side) => {
  const sub = r?.[side];
  if (!sub) return null;
  return isNum(sub.oi) ? Number(sub.oi) : null;
};
const rowOIChg = (r, side) => {
  const sub = r?.[side];
  if (!sub) return null;
  const v = sub.oi_chg ?? sub.oi_since_open;
  return isNum(v) ? Number(v) : null;
};
const rowLTP = (r, side) => {
  const v = r?.[side]?.ltp;
  return isNum(v) ? Number(v) : null;
};
const rowIV = (r, side) => {
  const v = r?.[side]?.iv;
  return isNum(v) ? Number(v) : null;
};
const rowBuildup = (r, side) => r?.[side]?.buildup || null;

/* ── Quantflux Verdict — the Cipher "Kal Ka Setup" ─────────────────── */

function QuantfluxVerdict({ snap }) {
  const A = snap?.analysis || {};
  const Z = A.zones || {};
  const bias = A.bias || {};
  const score = Number(bias.score || 0);
  const resZones = Z.resistance || [];
  const supZones = Z.support || [];
  const topRes = resZones[0];
  const nextRes = resZones[1];
  const topSup = supZones[0];
  const nextSup = supZones[1];
  const spot = snap?.spot;
  const walls = snap?.model?.walls || {};
  const probs = snap?.model?.prediction?.probabilities || {};

  // Compose the verdict headline using bias + wall odds if tested.
  const ceHeld = probs.ce_held?.p;
  const peHeld = probs.pe_held?.p;
  const insidep = probs.inside?.p;
  // confidence: start from the absolute bias (0-100), lift when tested odds back it
  let conf = Math.min(99, Math.max(15, Math.round(50 + Math.abs(score) * 0.6)));
  if (isNum(peHeld) && peHeld > 0.6 && score > 0) conf = Math.min(99, conf + 10);
  if (isNum(ceHeld) && ceHeld > 0.6 && score < 0) conf = Math.min(99, conf + 10);

  const isBull = score >= 10;
  const isBear = score <= -10;
  const tagText = isBull ? 'BULLISH SETUP' : isBear ? 'BEARISH SETUP' : 'NEUTRAL · RANGE SETUP';
  const tagCls = isBull
    ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-300'
    : isBear
      ? 'border-red-500/60 bg-red-500/15 text-red-300'
      : 'border-amber-500/60 bg-amber-500/15 text-amber-300';

  const triggerUp = topRes ? Math.round((topRes.anchor + 1) / 10) * 10 : null;
  const triggerDown = topSup ? Math.round((topSup.anchor - 1) / 10) * 10 : null;

  // One-line narrative seeded by whichever side holds the heavier wall.
  const ceSize = topRes ? (topRes.strength || 0) : 0;
  const peSize = topSup ? (topSup.strength || 0) : 0;
  const leaderLine = (() => {
    if (!topRes && !topSup) return 'Walls have not formed yet — wait for them to print.';
    if (peSize > ceSize + 15) return `The put floor at ${fmtInt(topSup.anchor)} is HEAVIER than the call ceiling at ${topRes ? fmtInt(topRes.anchor) : '—'}. The seller of PUTs is defending — lean bullish while that floor holds.`;
    if (ceSize > peSize + 15) return `The call ceiling at ${fmtInt(topRes.anchor)} is HEAVIER than the put floor at ${topSup ? fmtInt(topSup.anchor) : '—'}. The seller of CALLs is defending — lean bearish while that ceiling holds.`;
    return `The walls are evenly matched — ${topRes ? fmtInt(topRes.anchor) : '—'} vs ${topSup ? fmtInt(topSup.anchor) : '—'}. Expect a range until one side gives.`;
  })();

  const narrative = (A.narrative && A.narrative.length ? A.narrative : []).slice(0, 4);

  return (
    <div className="card !p-4 space-y-3 border-brand-500/30">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2">
          <Sparkles className="w-4 h-4 text-brand-300" />
          <span className="text-[13px] font-bold tracking-wider text-gray-100">QUANTFLUX KA VERDICT</span>
          <span className="text-[11px] text-gray-500">· next-session read</span>
        </div>
        <div className="flex items-center gap-2">
          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[10.5px] uppercase tracking-wider font-semibold ${tagCls}`}>
            <Zap className="w-3 h-3" />{tagText}
          </span>
          <span className={`px-2 py-0.5 rounded border text-[12px] font-bold mono ${
            conf >= 80 ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-300'
              : conf >= 60 ? 'border-amber-500/60 bg-amber-500/15 text-amber-300'
              : 'border-surface-3 bg-surface-2 text-gray-400'}`}>
            {conf}% CONF
          </span>
        </div>
      </div>

      <div className="text-[13px] text-gray-200 leading-snug">{leaderLine}</div>

      <div className="grid gap-3 md:grid-cols-2">
        {/* CEILING */}
        <div className="rounded-lg border border-red-500/30 bg-red-500/5 px-3 py-3 space-y-2">
          <div className="flex items-center gap-2">
            <TrendingDown className="w-4 h-4 text-red-300" />
            <span className="text-[11px] uppercase tracking-wider text-red-300 font-semibold">Expected Ceiling (Resistance)</span>
          </div>
          {topRes ? (
            <>
              <div className="flex items-baseline justify-between">
                <span className="mono text-[22px] font-bold text-red-300">{fmtInt(topRes.anchor)}</span>
                <span className="text-[11.5px] text-gray-400">{fmtInt(topRes.distance_pts)} pts {topRes.anchor >= spot ? 'above' : 'below'} spot</span>
              </div>
              {isNum(ceHeld) && (
                <div className="text-[11.5px] text-gray-300">
                  Tested odds it holds to the close: <span className="font-bold text-white mono">{fmtPct(ceHeld)}</span>
                </div>
              )}
              <div className="text-[11.5px] text-gray-400 leading-snug">
                <b className="text-gray-200">Why:</b> {topRes.reasons?.[0] || topRes.label}
                {topRes.reasons && topRes.reasons[1] ? ` · ${topRes.reasons[1]}` : ''}
              </div>
              {nextRes && (
                <div className="text-[11px] text-gray-500 pt-1 border-t border-red-500/20">
                  Next wall above: <span className="mono text-gray-300">{fmtInt(nextRes.anchor)}</span>
                </div>
              )}
            </>
          ) : <div className="text-[12px] text-gray-500">No call-writer wall above spot right now.</div>}
        </div>

        {/* FLOOR */}
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 px-3 py-3 space-y-2">
          <div className="flex items-center gap-2">
            <TrendingUp className="w-4 h-4 text-emerald-300" />
            <span className="text-[11px] uppercase tracking-wider text-emerald-300 font-semibold">Expected Floor (Support)</span>
          </div>
          {topSup ? (
            <>
              <div className="flex items-baseline justify-between">
                <span className="mono text-[22px] font-bold text-emerald-300">{fmtInt(topSup.anchor)}</span>
                <span className="text-[11.5px] text-gray-400">{fmtInt(topSup.distance_pts)} pts {topSup.anchor >= spot ? 'above' : 'below'} spot</span>
              </div>
              {isNum(peHeld) && (
                <div className="text-[11.5px] text-gray-300">
                  Tested odds it holds to the close: <span className="font-bold text-white mono">{fmtPct(peHeld)}</span>
                </div>
              )}
              <div className="text-[11.5px] text-gray-400 leading-snug">
                <b className="text-gray-200">Why:</b> {topSup.reasons?.[0] || topSup.label}
                {topSup.reasons && topSup.reasons[1] ? ` · ${topSup.reasons[1]}` : ''}
              </div>
              {nextSup && (
                <div className="text-[11px] text-gray-500 pt-1 border-t border-emerald-500/20">
                  Next floor below: <span className="mono text-gray-300">{fmtInt(nextSup.anchor)}</span>
                </div>
              )}
            </>
          ) : <div className="text-[12px] text-gray-500">No put-writer floor below spot right now.</div>}
        </div>
      </div>

      {/* TRIGGERS */}
      {(triggerUp || triggerDown) && (
        <div className="rounded-lg bg-surface-2 border border-surface-3 px-3 py-2 text-[12px] text-gray-300 flex items-center gap-3 flex-wrap">
          <Compass className="w-4 h-4 text-brand-300 shrink-0" />
          <span className="text-gray-400">Next-session trigger:</span>
          {triggerUp && (
            <span className="flex items-center gap-1">
              <ArrowUpRight className="w-3.5 h-3.5 text-emerald-400" />
              15-min close <b className="mono text-gray-100">above {fmtInt(triggerUp)}</b>
              <span className="text-gray-500">→ breaks the {fmtInt(topRes.anchor)} wall, open to {nextRes ? fmtInt(nextRes.anchor) : 'next supply'}</span>
            </span>
          )}
          {triggerDown && (
            <span className="flex items-center gap-1">
              <ArrowDownRight className="w-3.5 h-3.5 text-red-400" />
              15-min close <b className="mono text-gray-100">below {fmtInt(triggerDown)}</b>
              <span className="text-gray-500">→ breaks the {fmtInt(topSup.anchor)} floor, open to {nextSup ? fmtInt(nextSup.anchor) : 'next demand'}</span>
            </span>
          )}
          {isNum(insidep) && (
            <span className="ml-auto text-[11.5px] text-gray-400">Range-day odds: <b className="mono text-gray-100">{fmtPct(insidep)}</b></span>
          )}
        </div>
      )}

      {/* NARRATIVE */}
      {narrative.length > 0 && (
        <ul className="space-y-1">
          {narrative.map((t, i) => (
            <li key={i} className="flex gap-2 text-[12.5px] leading-snug text-gray-300">
              <ChevronRight className="w-3.5 h-3.5 text-brand-400 mt-0.5 shrink-0" />
              <span>{t}</span>
            </li>
          ))}
        </ul>
      )}

      <div className="text-[10.5px] text-gray-500 italic border-t border-surface-3/60 pt-2">
        Educational market analysis. Not investment advice. Based on live option chain positioning.
      </div>
    </div>
  );
}

/* ── Live Zones ────────────────────────────────────────────────────── */

function LiveZones({ snap, onStrike }) {
  const T = snap?.analysis?.totals || {};
  const rows = snap?.rows || [];
  const Z = snap?.analysis?.zones || {};
  // Prefer the backend's computed zones (they account for freshness + strength).
  const resZones = (Z.resistance || []).slice(0, 3);
  const supZones = (Z.support || []).slice(0, 3);
  // Fallback: top-N by raw OI if zones are empty for any reason.
  const topBy = (side) => [...rows]
    .map((r) => ({ strike: Number(r.strike), oi: rowOI(r, side) || 0 }))
    .filter((r) => r.oi > 0)
    .sort((a, b) => b.oi - a.oi).slice(0, 3);
  const resFallback = resZones.length === 0 ? topBy('ce') : [];
  const supFallback = supZones.length === 0 ? topBy('pe') : [];
  const peakRow = [...rows]
    .map((r) => ({ strike: r.strike, total: (rowOI(r, 'ce') || 0) + (rowOI(r, 'pe') || 0) }))
    .sort((a, b) => b.total - a.total)[0];
  const totalOi = (rows.reduce((s, r) => s + (rowOI(r, 'ce') || 0) + (rowOI(r, 'pe') || 0), 0))
    || (T.ce_oi || 0) + (T.pe_oi || 0);
  return (
    <div className="card !p-4 space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 text-[13px] font-semibold text-gray-100">
          <Activity className="w-4 h-4 text-brand-300" />Live Zones
          <Tip text="Top resistance/support = the computed accumulation zones from the OI Lab analyser (size + fresh writing + share, adjusted for covers). Falls back to top-N by raw OI if the analyser hasn't printed a zone." />
        </div>
        <span className="text-[11px] text-gray-500 mono">{snap?.fetched_at || ''}</span>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Stat2 label="Total OI" value={toCrore(totalOi)} sub={`PCR: ${isNum(T.pcr_oi) ? Number(T.pcr_oi).toFixed(2) : '—'}`} />
        <Stat2 label="Peak OI (CE+PE)" value={peakRow && peakRow.total > 0 ? fmtInt(peakRow.strike) : '—'}
          sub={peakRow && peakRow.total > 0 ? toCrore(peakRow.total) : ''} />
      </div>

      <div>
        <div className="text-[10.5px] uppercase tracking-wider text-red-300/90 font-semibold mb-1.5 flex items-center gap-1">
          <TrendingDown className="w-3 h-3" />Resistance (Call writers)
        </div>
        <ol className="space-y-1">
          {resZones.length ? resZones.map((z, i) => (
            <li key={z.anchor}>
              <button onClick={() => onStrike?.(z.anchor)}
                className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md border transition hover:bg-red-500/10 ${
                  i === 0 ? 'border-red-500/60 bg-red-500/10' : 'border-surface-3 bg-surface-2/60'}`}>
                <span className="flex items-center gap-2">
                  <span className="text-[11px] text-gray-500 w-4">{i + 1}.</span>
                  <span className="mono text-[13px] text-gray-100 font-semibold">{fmtInt(z.anchor)}</span>
                  {i === 0 && <span className="text-[9px] uppercase tracking-wider bg-red-500/20 text-red-300 px-1.5 py-0.5 rounded">#1 Ceiling</span>}
                </span>
                <span className="text-[10.5px] text-gray-400">{fmtInt(z.distance_pts)} pts · str {Math.round(z.strength)}</span>
              </button>
            </li>
          )) : resFallback.length ? resFallback.map((r, i) => (
            <li key={r.strike}>
              <button onClick={() => onStrike?.(r.strike)}
                className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md border transition hover:bg-red-500/10 ${
                  i === 0 ? 'border-red-500/60 bg-red-500/10' : 'border-surface-3 bg-surface-2/60'}`}>
                <span className="flex items-center gap-2">
                  <span className="text-[11px] text-gray-500 w-4">{i + 1}.</span>
                  <span className="mono text-[13px] text-gray-100 font-semibold">{fmtInt(r.strike)}</span>
                </span>
                <span className="mono text-[12px] text-red-300 font-semibold">{toCrore(r.oi)}</span>
              </button>
            </li>
          )) : <li className="text-[11.5px] text-gray-500 py-2">No call-writer wall above spot yet.</li>}
        </ol>
      </div>

      <div>
        <div className="text-[10.5px] uppercase tracking-wider text-emerald-300/90 font-semibold mb-1.5 flex items-center gap-1">
          <TrendingUp className="w-3 h-3" />Support (Put writers)
        </div>
        <ol className="space-y-1">
          {supZones.length ? supZones.map((z, i) => (
            <li key={z.anchor}>
              <button onClick={() => onStrike?.(z.anchor)}
                className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md border transition hover:bg-emerald-500/10 ${
                  i === 0 ? 'border-emerald-500/60 bg-emerald-500/10' : 'border-surface-3 bg-surface-2/60'}`}>
                <span className="flex items-center gap-2">
                  <span className="text-[11px] text-gray-500 w-4">{i + 1}.</span>
                  <span className="mono text-[13px] text-gray-100 font-semibold">{fmtInt(z.anchor)}</span>
                  {i === 0 && <span className="text-[9px] uppercase tracking-wider bg-emerald-500/20 text-emerald-300 px-1.5 py-0.5 rounded">#1 Floor</span>}
                </span>
                <span className="text-[10.5px] text-gray-400">{fmtInt(z.distance_pts)} pts · str {Math.round(z.strength)}</span>
              </button>
            </li>
          )) : supFallback.length ? supFallback.map((r, i) => (
            <li key={r.strike}>
              <button onClick={() => onStrike?.(r.strike)}
                className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md border transition hover:bg-emerald-500/10 ${
                  i === 0 ? 'border-emerald-500/60 bg-emerald-500/10' : 'border-surface-3 bg-surface-2/60'}`}>
                <span className="flex items-center gap-2">
                  <span className="text-[11px] text-gray-500 w-4">{i + 1}.</span>
                  <span className="mono text-[13px] text-gray-100 font-semibold">{fmtInt(r.strike)}</span>
                </span>
                <span className="mono text-[12px] text-emerald-300 font-semibold">{toCrore(r.oi)}</span>
              </button>
            </li>
          )) : <li className="text-[11.5px] text-gray-500 py-2">No put-writer floor below spot yet.</li>}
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
  const ceOi = row ? rowOI(row, 'ce') : null;
  const peOi = row ? rowOI(row, 'pe') : null;
  const ceChg = row ? rowOIChg(row, 'ce') : null;
  const peChg = row ? rowOIChg(row, 'pe') : null;
  const pcr = (isNum(ceOi) && ceOi > 0 && isNum(peOi)) ? peOi / ceOi : null;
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
          <KV k="Call LTP" v={isNum(rowLTP(row, 'ce')) ? `₹${fmtNum(rowLTP(row, 'ce'), 2)}` : '—'} vCls="text-orange-300" />
          <KV k="Put LTP" v={isNum(rowLTP(row, 'pe')) ? `₹${fmtNum(rowLTP(row, 'pe'), 2)}` : '—'} vCls="text-emerald-300" />
          <KV k="Call OI" v={toCrore(ceOi)} vCls="text-orange-300" />
          <KV k="Put OI" v={toCrore(peOi)} vCls="text-emerald-300" />
          <KV k="CE IV" v={isNum(rowIV(row, 'ce')) ? fmtNum(rowIV(row, 'ce'), 1) : '—'} />
          <KV k="PE IV" v={isNum(rowIV(row, 'pe')) ? fmtNum(rowIV(row, 'pe'), 1) : '—'} />
          <KV k="PCR (OI)" v={isNum(pcr) ? fmtNum(pcr, 2) : '—'}
            vCls={isNum(pcr) ? (pcr >= 1 ? 'text-emerald-300' : 'text-orange-300') : ''} />
          <KV k="ΔOI today" v={(
            <span>
              <span className="text-orange-300 mono">CE {isNum(ceChg) ? `${ceChg >= 0 ? '+' : ''}${fmtNum(ceChg / 1e5, 2)}L` : '—'}</span>
              <span className="text-gray-500"> · </span>
              <span className="text-emerald-300 mono">PE {isNum(peChg) ? `${peChg >= 0 ? '+' : ''}${fmtNum(peChg / 1e5, 2)}L` : '—'}</span>
            </span>
          )} />
          {(rowBuildup(row, 'ce') || rowBuildup(row, 'pe')) && (
            <KV k="Buildup" v={(
              <span className="text-[11px]">
                <span className="text-orange-300">CE: {rowBuildup(row, 'ce') || '—'}</span>
                <span className="text-gray-500"> · </span>
                <span className="text-emerald-300">PE: {rowBuildup(row, 'pe') || '—'}</span>
              </span>
            )} />
          )}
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

/** Custom tooltip for the OI Distribution bar chart. Forces high-contrast,
 * large-font text — Recharts' default per-line color is the bar's fill, which
 * blends into the background. Here every pixel of text is explicitly coloured
 * and sized so the numbers are impossible to miss, in every theme. */
function OITooltip({ active, payload, label }) {
  if (!active || !payload || !payload.length) return null;
  // The two series come in as 'ce' (positive) and 'pe_neg' (negative). Convert back.
  const row = payload[0]?.payload || {};
  const ce = Number(row.ce || 0);
  const pe = Number(row.pe || 0);
  const total = ce + pe;
  const pcr = ce > 0 ? pe / ce : null;
  return (
    <div
      style={{
        background: 'var(--chart-tooltip, #0b1220)',
        border: '2px solid var(--chart-grid, #334155)',
        borderRadius: 10,
        padding: '10px 14px',
        minWidth: 180,
        boxShadow: '0 10px 30px rgba(0,0,0,0.5)',
        color: 'var(--chart-tooltip-text, #f1f5f9)',
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
        fontSize: 13,
      }}
    >
      <div style={{ fontSize: 14, fontWeight: 800, marginBottom: 6,
                    color: 'var(--chart-tooltip-text, #f1f5f9)', letterSpacing: 0.3 }}>
        Strike {fmtInt(label)}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', rowGap: 4, columnGap: 14 }}>
        <span style={{ color: '#ffb088', fontWeight: 700 }}>● CE OI</span>
        <span style={{ color: '#ffe3d1', fontWeight: 800 }}>{toCrore(ce)}</span>
        <span style={{ color: '#7ee6b7', fontWeight: 700 }}>● PE OI</span>
        <span style={{ color: '#d1fbe5', fontWeight: 800 }}>{toCrore(pe)}</span>
        <span style={{ color: 'rgba(241,245,249,0.6)' }}>Total</span>
        <span style={{ color: 'var(--chart-tooltip-text, #f1f5f9)', fontWeight: 700 }}>{toCrore(total)}</span>
        <span style={{ color: 'rgba(241,245,249,0.6)' }}>PCR</span>
        <span style={{ color: pcr == null ? 'rgba(241,245,249,0.6)' : (pcr >= 1 ? '#7ee6b7' : '#ffb088'),
                       fontWeight: 700 }}>
          {pcr == null ? '—' : fmtNum(pcr, 2)}
        </span>
      </div>
    </div>
  );
}

function OIDistribution({ snap, onStrike }) {
  const rows = snap?.rows || [];
  const spot = snap?.spot;
  const Z = snap?.analysis?.zones || {};
  const topCeStrike = Z.resistance?.[0]?.anchor;
  const topPeStrike = Z.support?.[0]?.anchor;
  const data = useMemo(() => [...rows].sort((a, b) => a.strike - b.strike).map((r) => {
    const ce = rowOI(r, 'ce') || 0;
    const pe = rowOI(r, 'pe') || 0;
    return {
      strike: Number(r.strike),
      ce, pe,
      pe_neg: -pe,
      isTopCe: topCeStrike && Number(r.strike) === Number(topCeStrike),
      isTopPe: topPeStrike && Number(r.strike) === Number(topPeStrike),
    };
  }), [rows, topCeStrike, topPeStrike]);
  if (!data.length) {
    return (
      <div className="card !p-4 space-y-2">
        <div className="text-[13px] font-semibold text-gray-100 flex items-center gap-2">
          <Target className="w-4 h-4 text-brand-300" />OI Distribution
        </div>
        <Empty>No strike data in the snapshot yet.</Empty>
      </div>
    );
  }
  // Pick 4 top strikes each side for the readable backup list beneath the chart.
  const topCes = [...data].sort((a, b) => b.ce - a.ce).slice(0, 4);
  const topPes = [...data].sort((a, b) => b.pe - a.pe).slice(0, 4);
  const spotStrike = isNum(spot) ? Math.round(spot / 50) * 50 : null;
  return (
    <div className="card !p-4 space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 text-[13px] font-semibold text-gray-100">
          <Target className="w-4 h-4 text-brand-300" />OI Distribution
          <Tip text="Bars: CE OI (orange, above zero) and PE OI (emerald, below zero) per strike. The top table shows exact numbers for the top 4 strikes each side so you never have to squint at the chart." />
        </div>
        <div className="flex items-center gap-3 text-[11px] text-gray-400">
          <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-orange-500" />CE OI</span>
          <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-emerald-500" />PE OI</span>
        </div>
      </div>
      <div style={{ width: '100%', height: 300 }}>
        <ResponsiveContainer>
          <BarChart data={data} margin={{ top: 28, right: 14, left: 8, bottom: 8 }}
            onClick={(e) => { if (e?.activeLabel != null) onStrike?.(Number(e.activeLabel)); }}>
            <CartesianGrid stroke="var(--chart-grid, #232f43)" strokeDasharray="3 3" />
            <XAxis dataKey="strike" tick={{ fontSize: 11, fill: 'var(--chart-axis, #9ca3af)', fontWeight: 600 }}
              tickMargin={6} />
            <YAxis tick={{ fontSize: 11, fill: 'var(--chart-axis, #9ca3af)', fontWeight: 600 }}
              width={44}
              tickFormatter={(v) => toCroreShort(v)} />
            <Tooltip content={<OITooltip />} cursor={{ fill: 'rgba(148,163,184,0.10)' }} />
            <ReferenceLine y={0} stroke="var(--chart-axis, #6b7280)" />
            {isNum(spotStrike) && (
              <ReferenceLine x={spotStrike} stroke="#3987e5" strokeDasharray="4 3"
                label={{ value: `SPOT ${fmtInt(spot)}`, position: 'insideTopRight',
                         fill: '#3987e5', fontSize: 11, fontWeight: 700, dy: -4 }} />
            )}
            <Bar dataKey="ce" radius={[2, 2, 0, 0]}>
              {data.map((d, i) => <Cell key={i} fill={d.isTopCe ? '#ff6b35' : '#d95926'} opacity={d.isTopCe ? 1 : 0.8} />)}
            </Bar>
            <Bar dataKey="pe_neg" radius={[0, 0, 2, 2]}>
              {data.map((d, i) => <Cell key={i} fill={d.isTopPe ? '#2dd4a0' : '#199e70'} opacity={d.isTopPe ? 1 : 0.8} />)}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
      {/* Readable backup — exact numbers for top 4 strikes each side */}
      <div className="grid grid-cols-2 gap-3 pt-2 border-t border-surface-3/60">
        <div>
          <div className="text-[10.5px] uppercase tracking-wider text-red-300/90 font-semibold mb-1 flex items-center gap-1">
            <TrendingDown className="w-3 h-3" />Top CE OI
          </div>
          <table className="w-full text-[12px]">
            <tbody>
              {topCes.map((r) => (
                <tr key={r.strike} className="border-t border-surface-3/40 first:border-t-0">
                  <td className="py-1 mono text-gray-200">{fmtInt(r.strike)}</td>
                  <td className="py-1 mono text-right text-orange-300 font-semibold">{toCrore(r.ce)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div>
          <div className="text-[10.5px] uppercase tracking-wider text-emerald-300/90 font-semibold mb-1 flex items-center gap-1">
            <TrendingUp className="w-3 h-3" />Top PE OI
          </div>
          <table className="w-full text-[12px]">
            <tbody>
              {topPes.map((r) => (
                <tr key={r.strike} className="border-t border-surface-3/40 first:border-t-0">
                  <td className="py-1 mono text-gray-200">{fmtInt(r.strike)}</td>
                  <td className="py-1 mono text-right text-emerald-300 font-semibold">{toCrore(r.pe)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

/* ── Conditional Scenarios ────────────────────────────────────────── */

function ConditionalScenarios({ snap, triggerMargin = 60 }) {
  const Z = snap?.analysis?.zones || {};
  const spot = snap?.spot;
  const resZones = Z.resistance || [];
  const supZones = Z.support || [];
  const wallCE = resZones[0];
  const nextCE = resZones[1];
  const wallPE = supZones[0];
  const nextPE = supZones[1];
  if (!isNum(spot) || !wallCE || !wallPE) {
    return <div className="card !p-4 text-[12px] text-gray-500">Scenarios appear once the OI Lab analyser prints both a resistance and a support zone.</div>;
  }
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <ScenarioCard
        kind="up"
        title="Upar ka raasta"
        subtitle={`Trigger: 15-min close above ${fmtInt(wallCE.anchor)}`}
        levels={[
          { label: 'Agli call', value: nextCE?.anchor, tag: nextCE ? `str ${Math.round(nextCE.strength)}` : '—', color: 'text-gray-300' },
          { label: `Call deewar`, value: wallCE.anchor, tag: `str ${Math.round(wallCE.strength)}`, color: 'text-red-300', hero: true },
          { label: 'Trigger', value: Math.round((spot + triggerMargin / 2) / 10) * 10, tag: `+${Math.round(triggerMargin / 2)} pts`, color: 'text-amber-300' },
          { label: 'Spot', value: spot, tag: 'now', color: 'text-sky-300' },
          { label: 'Put floor', value: wallPE.anchor, tag: `str ${Math.round(wallPE.strength)}`, color: 'text-emerald-300' },
        ]}
        verdict={`A 15-minute close above ${fmtInt(wallCE.anchor)} cracks the main call wall. Next supply sits at ${nextCE ? fmtInt(nextCE.anchor) : 'unmapped — open skies'}.`}
      />
      <ScenarioCard
        kind="down"
        title="Niche ka raasta"
        subtitle={`Trigger: 15-min close below ${fmtInt(wallPE.anchor)}`}
        levels={[
          { label: 'Call ceiling', value: wallCE.anchor, tag: `str ${Math.round(wallCE.strength)}`, color: 'text-red-300' },
          { label: 'Spot', value: spot, tag: 'now', color: 'text-sky-300' },
          { label: 'Trigger', value: Math.round((spot - triggerMargin / 2) / 10) * 10, tag: `−${Math.round(triggerMargin / 2)} pts`, color: 'text-amber-300' },
          { label: `Put floor`, value: wallPE.anchor, tag: `str ${Math.round(wallPE.strength)}`, color: 'text-emerald-300', hero: true },
          { label: 'Agla put', value: nextPE?.anchor, tag: nextPE ? `str ${Math.round(nextPE.strength)}` : '—', color: 'text-gray-300' },
        ]}
        verdict={`A 15-minute close below ${fmtInt(wallPE.anchor)} breaks the put floor. Next demand sits at ${nextPE ? fmtInt(nextPE.anchor) : 'unmapped — open air'}.`}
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
        <span className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md border text-[11.5px] font-semibold uppercase tracking-wider ${chipCls}`}>
          <Icon className="w-3.5 h-3.5" />{title}
        </span>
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

/* ═══════════════════════════════════════════════════════════════════════
 *  TIER-1 INTRADAY PANELS — decision layer, not diagnosis
 *  Expected Move · Max Pain Gravity · Bias Momentum · Smart Playbook ·
 *  IV Percentile · Wall-Distance Radar · Pin Risk Radar (0-1 DTE only)
 * ═══════════════════════════════════════════════════════════════════════ */

/* ── Expected Move Band — session range from ATM straddle ────────── */
function ExpectedMoveBand({ snap }) {
  const spot = snap?.spot;
  const straddle = snap?.straddle;
  const dte = snap?.dte;
  if (!isNum(spot) || !isNum(straddle) || straddle <= 0) {
    return (
      <div className="card !p-4 space-y-2">
        <div className="flex items-center gap-2 text-[13px] font-semibold text-gray-100">
          <Compass className="w-4 h-4 text-brand-300" />Expected Move
        </div>
        <Empty>Straddle not available in this snapshot.</Empty>
      </div>
    );
  }
  // One-sigma move to expiry ≈ ATM straddle. 2-sigma ≈ 2x straddle.
  const sig1 = straddle;
  const sig2 = straddle * 2;
  const lo1 = spot - sig1, hi1 = spot + sig1;
  const lo2 = spot - sig2, hi2 = spot + sig2;
  const rangePct = (sig1 / spot) * 100;
  return (
    <div className="card !p-4 space-y-2.5">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 text-[13px] font-semibold text-gray-100">
          <Compass className="w-4 h-4 text-brand-300" />Expected Move
          <Tip text="Price corridor the ATM straddle is pricing in. ±1σ ≈ 68% probability of close inside the band; ±2σ ≈ 95%. Horizon: time to expiry." />
        </div>
        <span className="text-[10.5px] text-gray-500 font-semibold tracking-wider uppercase">
          {isNum(dte) ? (dte === 0 ? 'expiry today' : `${dte}d to expiry`) : ''}
        </span>
      </div>
      {/* dual band diagram */}
      <div className="relative h-14 rounded-lg bg-surface-2/60 border border-surface-3 overflow-hidden">
        {/* 2σ band (outer) */}
        <div className="absolute inset-y-0 bg-brand-500/8" style={{ left: '0%', right: '0%' }} />
        {/* 1σ band (inner) — centered quarter */}
        <div className="absolute inset-y-0 bg-brand-500/18" style={{ left: '25%', right: '25%' }} />
        {/* center tick (spot) */}
        <div className="absolute inset-y-1 left-1/2 -translate-x-1/2 w-[2px] rounded bg-brand-300 shadow-[0_0_10px_rgba(96,165,250,0.6)]" />
        <div className="absolute top-1 left-1/2 -translate-x-1/2 text-[9.5px] text-brand-300 font-bold tracking-wider uppercase">SPOT</div>
        <div className="absolute bottom-1 left-1/2 -translate-x-1/2 mono text-[11px] font-bold text-white">{fmtNum(spot, 2)}</div>
        {/* labels */}
        <span className="absolute top-1 left-2 text-[9.5px] text-gray-500 font-semibold">−2σ</span>
        <span className="absolute top-1 right-2 text-[9.5px] text-gray-500 font-semibold">+2σ</span>
      </div>
      <div className="grid grid-cols-2 gap-2 text-[11.5px]">
        <div className="rounded border border-emerald-500/20 bg-emerald-500/5 px-2.5 py-1.5">
          <div className="text-[9.5px] uppercase tracking-wider text-emerald-300 font-semibold">68% band · ±1σ</div>
          <div className="mono text-gray-100 font-bold">{fmtNum(lo1, 2)} – {fmtNum(hi1, 2)}</div>
          <div className="text-[10.5px] text-gray-400">± {fmtNum(sig1, 2)} pts · {fmtNum(rangePct, 2)}%</div>
        </div>
        <div className="rounded border border-amber-500/20 bg-amber-500/5 px-2.5 py-1.5">
          <div className="text-[9.5px] uppercase tracking-wider text-amber-300 font-semibold">95% band · ±2σ</div>
          <div className="mono text-gray-100 font-bold">{fmtNum(lo2, 2)} – {fmtNum(hi2, 2)}</div>
          <div className="text-[10.5px] text-gray-400">± {fmtNum(sig2, 2)} pts · {fmtNum(rangePct * 2, 2)}%</div>
        </div>
      </div>
    </div>
  );
}

/* ── Max Pain Gravity ────────────────────────────────────────────── */
function MaxPainGravity({ snap }) {
  const spot = snap?.spot;
  const mp = snap?.analysis?.max_pain;
  const straddle = snap?.straddle;
  if (!isNum(spot) || !isNum(mp)) {
    return (
      <div className="card !p-4 space-y-2">
        <div className="flex items-center gap-2 text-[13px] font-semibold text-gray-100">
          <Target className="w-4 h-4 text-brand-300" />Max Pain Gravity
        </div>
        <Empty>Max pain not in snapshot.</Empty>
      </div>
    );
  }
  const diff = mp - spot;
  const absDiff = Math.abs(diff);
  const pullUp = diff > 0;
  const sigmaOf = isNum(straddle) && straddle > 0 ? absDiff / straddle : null;
  // Meter: spot fixed at center, max pain slides left (bearish pull) / right (bullish).
  const halfWidth = isNum(straddle) ? straddle * 2 : Math.max(absDiff * 1.5, 200);
  const pos = Math.max(-1, Math.min(1, diff / halfWidth));
  const mpLeft = 50 + pos * 50;
  const strength = (
    absDiff < 20 ? 'MINIMAL' :
    sigmaOf == null ? 'ACTIVE' :
    sigmaOf < 0.25 ? 'LIGHT' :
    sigmaOf < 0.75 ? 'MODERATE' : 'STRONG');
  const strengthCls = strength === 'STRONG' ? 'bg-amber-500/20 text-amber-300'
    : strength === 'MODERATE' ? 'bg-sky-500/20 text-sky-300'
    : 'bg-surface-3 text-gray-400';
  return (
    <div className="card !p-4 space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 text-[13px] font-semibold text-gray-100">
          <Target className="w-4 h-4 text-brand-300" />Max Pain Gravity
          <Tip text="Max pain is where option WRITERS make maximum profit at expiry; price tends to drift toward it, especially into expiry day. Spot is fixed at the centre of the meter; the amber dot slides to show where max pain sits relative to spot." />
        </div>
        <span className={`text-[10px] uppercase tracking-wider font-bold px-1.5 py-0.5 rounded ${strengthCls}`}>
          {strength}
        </span>
      </div>

      {/* Two clear chips — labels never collide because they're in their own cells */}
      <div className="grid grid-cols-2 gap-2">
        <div className="rounded-lg border border-brand-500/30 bg-brand-500/5 px-2.5 py-1.5">
          <div className="text-[9.5px] uppercase tracking-wider text-brand-300 font-semibold">Spot</div>
          <div className="mono text-[15px] font-bold text-white tabular-nums">{fmtNum(spot, 2)}</div>
        </div>
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 px-2.5 py-1.5">
          <div className="text-[9.5px] uppercase tracking-wider text-amber-300 font-semibold">Max Pain</div>
          <div className="mono text-[15px] font-bold text-white tabular-nums">{fmtInt(mp)}</div>
        </div>
      </div>

      {/* Meter — purely visual, no text labels inside to collide */}
      <div className="relative h-6 rounded-full bg-gradient-to-r from-red-500/15 via-surface-3 to-emerald-500/15
                      border border-surface-3 overflow-visible">
        {/* bear/bull hint labels on the extremes */}
        <span className="absolute -top-4 left-0 text-[9px] uppercase tracking-wider text-red-400/70 font-semibold">bear</span>
        <span className="absolute -top-4 right-0 text-[9px] uppercase tracking-wider text-emerald-400/70 font-semibold">bull</span>

        {/* SPOT marker (always center) */}
        <div className="absolute inset-y-0 left-1/2 -translate-x-1/2 flex items-center">
          <div className="w-[3px] h-full rounded bg-brand-300 shadow-[0_0_10px_rgba(96,165,250,0.6)]" />
        </div>

        {/* MAX PAIN dot — slides to represent its offset from spot */}
        <div className="absolute top-1/2 -translate-y-1/2 transition-all"
             style={{ left: `${mpLeft}%`, transform: 'translate(-50%, -50%)' }}>
          <div className="w-3.5 h-3.5 rounded-full bg-amber-400 shadow-[0_0_12px_rgba(251,191,36,0.75)] ring-2 ring-amber-300/40" />
        </div>
      </div>

      {/* Pull summary — big and readable */}
      <div className="flex items-center justify-between gap-2 pt-1">
        <div className="flex items-center gap-1.5 text-[13px]">
          <span className="text-[10.5px] uppercase tracking-wider text-gray-500 font-semibold">Pull</span>
          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[12px] font-bold mono
            ${pullUp ? 'bg-emerald-500/15 text-emerald-300' : 'bg-red-500/15 text-red-300'}`}>
            {pullUp ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />}
            {fmtNum(absDiff, 2)} pts
          </span>
          {sigmaOf != null && (
            <span className="text-[10.5px] text-gray-500 mono">({fmtNum(sigmaOf, 2)}σ)</span>
          )}
        </div>
      </div>
      <div className="text-[11px] text-gray-400 border-t border-surface-3/60 pt-2">
        {pullUp
          ? `Writers defend a higher close — drift bias is UPWARD toward ${fmtInt(mp)}.`
          : `Writers defend a lower close — drift bias is DOWNWARD toward ${fmtInt(mp)}.`}
      </div>
    </div>
  );
}

/* ── Bias Momentum Panel ─────────────────────────────────────────── */
function BiasMomentum({ indexKey }) {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    setBusy(true);
    try {
      const r = await api.xray2BiasMomentum({ index: indexKey });
      if (r?.status === 'ok') setData(r);
    } finally { setBusy(false); }
  }, [indexKey]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const t = setInterval(load, 20000);
    return () => clearInterval(t);
  }, [load]);
  const stateCls = {
    'ACCELERATING BULLISH': 'bg-emerald-500/20 text-emerald-300',
    'ACCELERATING BEARISH': 'bg-red-500/20 text-red-300',
    'RECOVERING': 'bg-sky-500/20 text-sky-300',
    'REVERSING DOWN': 'bg-amber-500/20 text-amber-300',
    'PLATEAUING': 'bg-surface-3 text-gray-300',
    'DRIFTING': 'bg-surface-3 text-gray-400',
    'FLAT': 'bg-surface-3 text-gray-400',
  };
  if (!data?.available) {
    return (
      <div className="card !p-4 space-y-2">
        <div className="flex items-center gap-2 text-[13px] font-semibold text-gray-100">
          <Activity className="w-4 h-4 text-brand-300" />Bias Momentum
        </div>
        <Empty>{busy ? 'Loading…' : (data?.message || 'No bias tape data for today yet.')}</Empty>
      </div>
    );
  }
  const spark = data.sparkline || [];
  return (
    <div className="card !p-4 space-y-2.5">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2 text-[13px] font-semibold text-gray-100">
          <Activity className="w-4 h-4 text-brand-300" />Bias Momentum
          <Tip text="Rate of change of the bias score. A static score of +40 that's accelerating is a very different signal from a +40 that's decaying — momentum catches the turn earlier." />
        </div>
        <span className={`text-[10px] uppercase tracking-wider font-bold px-1.5 py-0.5 rounded ${stateCls[data.state] || 'bg-surface-3 text-gray-400'}`}>
          {data.state}
        </span>
      </div>
      <div className="grid grid-cols-4 gap-1.5 text-[11.5px]">
        {[
          { lbl: 'Now', v: data.current, bold: true },
          { lbl: '5m ago', v: data.score_5m_ago },
          { lbl: '15m ago', v: data.score_15m_ago },
          { lbl: '30m ago', v: data.score_30m_ago },
        ].map((c) => (
          <div key={c.lbl} className="rounded border border-surface-3 bg-surface-2/60 px-2 py-1.5">
            <div className="text-[9.5px] uppercase tracking-wider text-gray-500">{c.lbl}</div>
            <div className={`mono font-bold ${c.bold ? 'text-white text-[14px]' : 'text-gray-300'}`}>
              {isNum(c.v) ? fmtNum(c.v, 1) : '—'}
            </div>
          </div>
        ))}
      </div>
      <div className="flex items-center justify-between text-[11.5px]">
        <span className="text-gray-400">
          Δ / 5-min: <span className={`mono font-bold ${(data.velocity_5m || 0) > 0 ? 'text-emerald-300' : (data.velocity_5m || 0) < 0 ? 'text-red-300' : 'text-gray-300'}`}>
            {isNum(data.velocity_5m) ? `${data.velocity_5m > 0 ? '+' : ''}${fmtNum(data.velocity_5m, 1)}` : '—'}
          </span>
        </span>
        <span className="text-gray-400">
          Δ / 15-min: <span className={`mono font-bold ${(data.velocity_15m || 0) > 0 ? 'text-emerald-300' : (data.velocity_15m || 0) < 0 ? 'text-red-300' : 'text-gray-300'}`}>
            {isNum(data.velocity_15m) ? `${data.velocity_15m > 0 ? '+' : ''}${fmtNum(data.velocity_15m, 1)}` : '—'}
          </span>
        </span>
      </div>
      {spark.length > 1 && (
        <div style={{ width: '100%', height: 48 }}>
          <ResponsiveContainer>
            <LineChart data={spark}>
              <ReferenceLine y={0} stroke="#64748b" strokeDasharray="2 2" />
              <Line type="monotone" dataKey="s" stroke="#60a5fa" strokeWidth={1.8} dot={false} isAnimationActive={false} />
              <YAxis hide domain={[-100, 100]} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}

/* ── Smart Playbook — Trade This Verdict ─────────────────────────── */
function SmartPlaybook({ snap }) {
  const A = snap?.analysis || {};
  const bias = A.bias || {};
  const score = Number(bias.score || 0);
  const Z = A.zones || {};
  const spot = snap?.spot;
  const straddle = snap?.straddle;
  const topRes = Z.resistance?.[0];
  const topSup = Z.support?.[0];
  if (!isNum(spot) || !topRes || !topSup) {
    return <div className="card !p-4 text-[12px] text-gray-500">Playbook ideas appear once zones are detected.</div>;
  }
  // Round helpers
  const r50 = (x) => Math.round(x / 50) * 50;
  const r100 = (x) => Math.round(x / 100) * 100;
  const bull = score >= 10;
  const bear = score <= -10;
  // Directional idea — buy ATM option in the bias direction
  const dir = bull ? 'LONG CE' : bear ? 'LONG PE' : 'NO DIRECTIONAL';
  const dirColor = bull ? 'emerald' : bear ? 'red' : 'surface';
  const atmStrike = r50(spot);
  const trigger = bull ? spot + 30 : spot - 30;
  const stop = bull ? Math.round(spot - 60) : Math.round(spot + 60);
  const target = bull ? topRes.anchor : topSup.anchor;
  const rr = isNum(target) && stop
    ? Math.abs((target - spot) / (spot - stop)).toFixed(2)
    : '—';

  const walls = (topRes.anchor - topSup.anchor);
  const rangeOk = isNum(straddle) && walls >= straddle * 1.3;

  return (
    <div className="card !p-4 space-y-3">
      <div className="flex items-center gap-2 text-[13px] font-semibold text-gray-100">
        <Sparkles className="w-4 h-4 text-brand-300" />Smart Playbook
        <span className="text-[10.5px] text-gray-500">— trade this verdict</span>
        <Tip text="Computed from the current verdict + walls + spot. For education only — size and risk are your own call." />
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        {/* Directional */}
        <div className={`rounded-lg border p-3 space-y-2 ${
          bull ? 'border-emerald-500/40 bg-emerald-500/5'
          : bear ? 'border-red-500/40 bg-red-500/5'
          : 'border-surface-3 bg-surface-2/40'}`}>
          <div className="flex items-center justify-between">
            <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10.5px] font-bold uppercase tracking-wider
              ${bull ? 'bg-emerald-500/20 text-emerald-300'
                : bear ? 'bg-red-500/20 text-red-300'
                : 'bg-surface-3 text-gray-300'}`}>
              {bull ? <ArrowUpRight className="w-3 h-3" /> : bear ? <ArrowDownRight className="w-3 h-3" /> : <Compass className="w-3 h-3" />}
              Directional
            </span>
            {bull || bear ? (
              <span className="text-[10.5px] text-gray-500">R:R ≈ <b className="text-white mono">{rr}</b></span>
            ) : null}
          </div>
          {bull || bear ? (
            <>
              <div className="text-[14px] font-bold text-white">{dir} {fmtInt(atmStrike)}</div>
              <ul className="space-y-1 text-[12px] text-gray-300">
                <li className="flex justify-between gap-2">
                  <span className="text-gray-400">Entry trigger</span>
                  <span className="mono font-bold text-white">15-m close {bull ? 'above' : 'below'} {fmtInt(r50(trigger))}</span>
                </li>
                <li className="flex justify-between gap-2">
                  <span className="text-gray-400">Stop (spot)</span>
                  <span className="mono font-bold text-red-300">{fmtInt(r50(stop))}</span>
                </li>
                <li className="flex justify-between gap-2">
                  <span className="text-gray-400">Target (wall)</span>
                  <span className="mono font-bold text-emerald-300">{fmtInt(target)}</span>
                </li>
                <li className="flex justify-between gap-2 text-[11px] text-gray-500 pt-1 border-t border-white/5">
                  <span>Why</span>
                  <span className="text-right">{bull ? 'Put floor defended · call wall above = target' : 'Call ceiling defended · put floor below = target'}</span>
                </li>
              </ul>
            </>
          ) : (
            <div className="text-[12px] text-gray-400">Bias is neutral — no directional edge. Consider the Range idea instead.</div>
          )}
        </div>

        {/* Range */}
        <div className={`rounded-lg border p-3 space-y-2 ${
          rangeOk ? 'border-sky-500/40 bg-sky-500/5' : 'border-surface-3 bg-surface-2/40'}`}>
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10.5px] font-bold uppercase tracking-wider bg-sky-500/20 text-sky-300">
              <Activity className="w-3 h-3" />Range
            </span>
            <span className="text-[10.5px] text-gray-500">walls {fmtInt(walls)} pts apart</span>
          </div>
          {rangeOk ? (
            <>
              <div className="text-[14px] font-bold text-white">SHORT STRANGLE</div>
              <ul className="space-y-1 text-[12px] text-gray-300">
                <li className="flex justify-between gap-2">
                  <span className="text-gray-400">Sell PE</span>
                  <span className="mono font-bold text-emerald-300">{fmtInt(topSup.anchor)}</span>
                </li>
                <li className="flex justify-between gap-2">
                  <span className="text-gray-400">Sell CE</span>
                  <span className="mono font-bold text-red-300">{fmtInt(topRes.anchor)}</span>
                </li>
                <li className="flex justify-between gap-2">
                  <span className="text-gray-400">Exit trigger</span>
                  <span className="mono text-white">either wall breaks on 15-m close</span>
                </li>
                <li className="flex justify-between gap-2 text-[11px] text-gray-500 pt-1 border-t border-white/5">
                  <span>Why</span>
                  <span className="text-right">Walls {fmtInt(walls)} pts apart ≥ 1.3× straddle — meaningful cushion</span>
                </li>
              </ul>
            </>
          ) : (
            <div className="text-[12px] text-gray-400">
              Walls too tight ({fmtInt(walls)} pts) vs expected move ({isNum(straddle) ? fmtInt(straddle * 2) : '—'} ±2σ). Range trade not favoured — a breakout is likely.
            </div>
          )}
        </div>
      </div>
      <div className="text-[10.5px] text-gray-500 italic border-t border-surface-3/60 pt-2">
        Educational market analysis · not investment advice · size and stops are your responsibility.
      </div>
    </div>
  );
}

/* ── IV Percentile Gauge ─────────────────────────────────────────── */
function IVPercentile({ indexKey }) {
  const [data, setData] = useState(null);
  const load = useCallback(async () => {
    try {
      const r = await api.xray2IvPercentile({ index: indexKey, days: 30 });
      if (r?.status === 'ok') setData(r);
    } catch { /* ignore */ }
  }, [indexKey]);
  useEffect(() => { load(); }, [load]);
  if (!data?.available) {
    return (
      <div className="card !p-4 space-y-2">
        <div className="flex items-center gap-2 text-[13px] font-semibold text-gray-100">
          <Fingerprint className="w-4 h-4 text-brand-300" />IV Percentile
        </div>
        <Empty>{data?.message || 'Need more IV history (10+ samples).'}</Empty>
      </div>
    );
  }
  const { current, min, max, mean, percentile, verdict, samples, days } = data;
  const pos = max > min ? ((current - min) / (max - min)) * 100 : 50;
  const verdictCls = verdict === 'EXPENSIVE' ? 'bg-amber-500/20 text-amber-300'
    : verdict === 'CHEAP' ? 'bg-sky-500/20 text-sky-300'
    : 'bg-surface-3 text-gray-300';
  const advice = verdict === 'EXPENSIVE' ? 'Premium is rich — favour SELLING options (credit spreads, strangles)'
    : verdict === 'CHEAP' ? 'Premium is lean — favour BUYING options (long calls/puts, debit spreads)'
    : 'Premium is in the normal range — no strong edge to buyer vs seller';
  return (
    <div className="card !p-4 space-y-2.5">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 text-[13px] font-semibold text-gray-100">
          <Fingerprint className="w-4 h-4 text-brand-300" />IV Percentile
          <Tip text="Where today's ATM IV sits in its recorded range. High percentile = options rich = favour selling. Low = cheap = favour buying." />
        </div>
        <span className={`text-[10px] uppercase tracking-wider font-bold px-1.5 py-0.5 rounded ${verdictCls}`}>
          {verdict}
        </span>
      </div>
      <div className="flex items-baseline justify-between">
        <div className="mono text-[22px] font-black text-white">{fmtNum(current, 2)}%</div>
        <div className="text-[11px] text-gray-400">
          Percentile <span className="mono font-bold text-white">{fmtNum(percentile, 1)}%</span>
        </div>
      </div>
      {/* bar */}
      <div className="relative h-5 rounded-full bg-gradient-to-r from-sky-500/20 via-surface-3 to-amber-500/20 border border-surface-3 overflow-hidden">
        <div className="absolute top-0 bottom-0 w-[3px] bg-white shadow-[0_0_8px_rgba(255,255,255,0.7)] transition-all"
             style={{ left: `calc(${Math.max(0, Math.min(100, pos))}% - 1.5px)` }} />
      </div>
      <div className="flex items-center justify-between text-[10.5px] text-gray-400 mono">
        <span>min {fmtNum(min, 2)}%</span>
        <span>mean {fmtNum(mean, 2)}%</span>
        <span>max {fmtNum(max, 2)}%</span>
      </div>
      <div className="text-[11.5px] text-gray-300 border-t border-surface-3/60 pt-2">{advice}</div>
      <div className="text-[10px] text-gray-500">{samples} samples over {days} days</div>
    </div>
  );
}

/* ── Wall-Distance Radar ─────────────────────────────────────────── */
function WallDistanceRadar({ snap }) {
  const spot = snap?.spot;
  const straddle = snap?.straddle;
  const Z = snap?.analysis?.zones || {};
  const topRes = Z.resistance?.[0];
  const topSup = Z.support?.[0];
  if (!isNum(spot) || !topRes || !topSup) {
    return (
      <div className="card !p-4 space-y-2">
        <div className="flex items-center gap-2 text-[13px] font-semibold text-gray-100">
          <Shield className="w-4 h-4 text-brand-300" />Wall-Distance Radar
        </div>
        <Empty>Walls needed.</Empty>
      </div>
    );
  }
  const upDist = topRes.anchor - spot;
  const dnDist = spot - topSup.anchor;
  const upPct = (upDist / spot) * 100;
  const dnPct = (dnDist / spot) * 100;
  const upSig = isNum(straddle) && straddle > 0 ? upDist / straddle : null;
  const dnSig = isNum(straddle) && straddle > 0 ? dnDist / straddle : null;
  const tag = (sig) =>
    sig == null ? { lbl: '—', cls: 'bg-surface-3 text-gray-400' } :
    sig < 0.3 ? { lbl: 'NEAR', cls: 'bg-amber-500/20 text-amber-300' } :
    sig < 0.75 ? { lbl: 'IN RANGE', cls: 'bg-sky-500/20 text-sky-300' } :
    { lbl: 'FAR', cls: 'bg-emerald-500/20 text-emerald-300' };
  const upT = tag(upSig); const dnT = tag(dnSig);
  return (
    <div className="card !p-4 space-y-2.5">
      <div className="flex items-center gap-2 text-[13px] font-semibold text-gray-100">
        <Shield className="w-4 h-4 text-brand-300" />Wall-Distance Radar
        <Tip text="How close spot is to each wall — in pts, % of spot and σ of straddle. 'NEAR' (<0.3σ) means one normal candle can test it; 'FAR' (>0.75σ) means ample cushion." />
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div className="rounded-lg border border-red-500/30 bg-red-500/5 px-3 py-2 space-y-1">
          <div className="flex items-center justify-between">
            <span className="text-[10px] uppercase tracking-wider text-red-300 font-semibold">Call Wall</span>
            <span className={`text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded ${upT.cls}`}>{upT.lbl}</span>
          </div>
          <div className="mono text-[16px] font-black text-white">{fmtInt(topRes.anchor)}</div>
          <div className="text-[11px] text-gray-400 mono">
            +{fmtNum(upDist, 2)} pts · +{fmtNum(upPct, 2)}%
            {upSig != null && <span className="text-gray-500"> · {fmtNum(upSig, 2)}σ</span>}
          </div>
        </div>
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 px-3 py-2 space-y-1">
          <div className="flex items-center justify-between">
            <span className="text-[10px] uppercase tracking-wider text-emerald-300 font-semibold">Put Floor</span>
            <span className={`text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded ${dnT.cls}`}>{dnT.lbl}</span>
          </div>
          <div className="mono text-[16px] font-black text-white">{fmtInt(topSup.anchor)}</div>
          <div className="text-[11px] text-gray-400 mono">
            −{fmtNum(dnDist, 2)} pts · −{fmtNum(dnPct, 2)}%
            {dnSig != null && <span className="text-gray-500"> · {fmtNum(dnSig, 2)}σ</span>}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ── Pin Risk Radar (0-1 DTE only) ───────────────────────────────── */
function PinRiskRadar({ snap }) {
  const dte = snap?.dte;
  if (!isNum(dte) || dte > 1) return null;      // only on expiry / 1 DTE
  const spot = snap?.spot;
  const mp = snap?.analysis?.max_pain;
  const magnet = snap?.analysis?.gamma?.magnet;
  const anchor = isNum(magnet) ? magnet : mp;
  if (!isNum(spot) || !isNum(anchor)) return null;
  const dist = Math.abs(anchor - spot);
  // pin probability model (simple): closer = higher, 0 pts ≈ 85%, 50 pts ≈ 55%, 150+ ≈ 20%
  const pin = Math.max(10, Math.min(90, Math.round(85 - (dist / 2))));
  const label = dte === 0 ? 'EXPIRY TODAY' : `${dte}D TO EXPIRY`;
  return (
    <div className="card !p-4 space-y-2.5 border-amber-500/30">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 text-[13px] font-semibold text-gray-100">
          <CircleDot className="w-4 h-4 text-amber-300" />Pin Risk Radar
          <Tip text="Near expiry, price tends to 'pin' near the max-pain / gamma-magnet strike. High pin odds → long options decay fast, short options collect theta." />
        </div>
        <span className="text-[10px] uppercase tracking-wider font-bold px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300">
          {label}
        </span>
      </div>
      <div className="grid grid-cols-3 gap-2 text-[11.5px]">
        <div className="rounded border border-surface-3 bg-surface-2/60 px-2.5 py-1.5">
          <div className="text-[9.5px] uppercase tracking-wider text-gray-500">Magnet</div>
          <div className="mono text-[14px] font-bold text-amber-300">{fmtInt(anchor)}</div>
        </div>
        <div className="rounded border border-surface-3 bg-surface-2/60 px-2.5 py-1.5">
          <div className="text-[9.5px] uppercase tracking-wider text-gray-500">Distance</div>
          <div className="mono text-[14px] font-bold text-white">{fmtNum(dist, 2)} pts</div>
        </div>
        <div className="rounded border border-surface-3 bg-surface-2/60 px-2.5 py-1.5">
          <div className="text-[9.5px] uppercase tracking-wider text-gray-500">Pin odds</div>
          <div className={`mono text-[14px] font-bold ${pin >= 60 ? 'text-amber-300' : pin >= 40 ? 'text-sky-300' : 'text-gray-300'}`}>{pin}%</div>
        </div>
      </div>
      <div className="text-[11px] text-gray-400 border-t border-surface-3/60 pt-2">
        {pin >= 60 ? 'Strong pin: long options decay fast, favour theta collection near the magnet.'
          : pin >= 40 ? 'Moderate pin — watch for intraday drift toward the magnet.'
          : 'Weak pin — enough distance for a directional move before close.'}
      </div>
    </div>
  );
}

/* ── Pattern Scanner (unchanged — talks to its own endpoint) ──────── */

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
          </div>
        </div>
      )}
      {data?.available && recent.length > 0 && (
        <div>
          <div className="text-[10.5px] uppercase tracking-wider text-gray-500 mb-1 mt-2">
            Latest hits ({recent.length}){data.interval_min ? ` · ${data.interval_min}m bars` : ''}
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
    </div>
  );
}

/* ── Footprint ────────────────────────────────────────────────────── */

/** Custom tooltip for the Footprint chart — Recharts' default pulls each
 *  series' stroke colour for its text, which on a dark theme reads as unreadable
 *  blue on near-black. We force high-contrast colours and larger text so the
 *  delta and CVD values are legible in every theme. */
function FootprintTooltip({ active, payload, label, proxy }) {
  if (!active || !payload || !payload.length) return null;
  const row = payload[0]?.payload || {};
  const d = Number(row.delta || 0);
  const c = Number(row.cvd || 0);
  const close = Number(row.close || 0);
  const unit = proxy === 'range' ? 'pts' : '';
  return (
    <div style={{
      background: 'var(--chart-tooltip, #0b1220)',
      border: '2px solid var(--chart-grid, #334155)',
      borderRadius: 10, padding: '10px 14px', minWidth: 170,
      boxShadow: '0 10px 30px rgba(0,0,0,0.5)',
      color: 'var(--chart-tooltip-text, #f1f5f9)',
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 13,
    }}>
      <div style={{ fontSize: 14, fontWeight: 800, marginBottom: 6, letterSpacing: 0.3 }}>
        {label}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', rowGap: 4, columnGap: 14 }}>
        <span style={{ color: d >= 0 ? '#7ee6b7' : '#ff8a8a', fontWeight: 700 }}>● Delta</span>
        <span style={{ color: d >= 0 ? '#d1fbe5' : '#ffd4d4', fontWeight: 800 }}>
          {d >= 0 ? '+' : ''}{d.toFixed(2)} {unit}
        </span>
        <span style={{ color: '#93c5fd', fontWeight: 700 }}>● CVD</span>
        <span style={{ color: '#dbeafe', fontWeight: 800 }}>
          {c >= 0 ? '+' : ''}{c.toFixed(2)} {unit}
        </span>
        {close > 0 && (<>
          <span style={{ color: 'rgba(241,245,249,0.6)' }}>Close</span>
          <span style={{ fontWeight: 700 }}>{close.toFixed(2)}</span>
        </>)}
      </div>
    </div>
  );
}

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
          {data?.source === 'live' && (
            <span className="px-1.5 py-0.5 rounded text-[9.5px] font-semibold uppercase tracking-wider bg-emerald-500/15 text-emerald-300 flex items-center gap-1">
              <span className="w-1 h-1 rounded-full bg-emerald-400 animate-pulse" />LIVE
            </span>
          )}
          {data?.source === 'store' && (
            <span className="px-1.5 py-0.5 rounded text-[9.5px] font-semibold uppercase tracking-wider bg-surface-3 text-gray-400">STORE</span>
          )}
          {data?.proxy === 'range' && (
            <span className="px-1.5 py-0.5 rounded text-[9.5px] font-semibold uppercase tracking-wider bg-sky-500/15 text-sky-300"
                  title="This index spot carries no volume. Activity is weighted by bar range (high − low) instead of volume. Direction is still meaningful; magnitudes are 'range points', not contracts.">
              RANGE PROXY
            </span>
          )}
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
          <div style={{ width: '100%', height: 260 }}>
            <ResponsiveContainer>
              <ComposedChart data={chartData} margin={{ top: 14, right: 18, left: 8, bottom: 8 }}>
                <CartesianGrid stroke="var(--chart-grid, #232f43)" strokeDasharray="3 3" />
                <XAxis dataKey="time" tick={{ fontSize: 11, fill: 'var(--chart-axis, #cbd5e1)', fontWeight: 600 }}
                       tickMargin={6} minTickGap={32} />
                <YAxis yAxisId="d" tick={{ fontSize: 11, fill: '#d4d4d8', fontWeight: 600 }}
                       width={48}
                       label={{ value: 'Δ', angle: -90, position: 'insideLeft', offset: 8,
                                fill: '#d4d4d8', fontSize: 11, fontWeight: 700 }} />
                <YAxis yAxisId="c" orientation="right"
                       tick={{ fontSize: 11, fill: '#60a5fa', fontWeight: 600 }}
                       width={54}
                       label={{ value: 'CVD', angle: 90, position: 'insideRight', offset: 8,
                                fill: '#60a5fa', fontSize: 11, fontWeight: 700 }} />
                <Tooltip content={<FootprintTooltip proxy={data?.proxy} />}
                         cursor={{ fill: 'rgba(148,163,184,0.10)' }} />
                <ReferenceLine y={0} yAxisId="d" stroke="var(--chart-axis, #94a3b8)" strokeWidth={1} />
                <Bar yAxisId="d" dataKey="delta" radius={[2, 2, 0, 0]}>
                  {chartData.map((d, i) => <Cell key={i} fill={d.delta >= 0 ? '#10b981' : '#ef4444'} />)}
                </Bar>
                <Line yAxisId="c" type="monotone" dataKey="cvd" stroke="#60a5fa" dot={false} strokeWidth={2.2} />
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
  const [sessionsLoaded, setSessionsLoaded] = useState(false);
  const [day, setDay] = useState('');
  const [data, setData] = useState(null);
  const [cursor, setCursor] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(4);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const timer = useRef(null);

  const loadSessions = useCallback(() => {
    setSessionsLoaded(false);
    api.xray2ReplaySessions({ index: indexKey }).then((r) => {
      if (r?.status === 'ok') {
        setSessions(r.sessions || []);
        if (!day && r.sessions?.length) setDay(r.sessions[0].date);
      } else if (r?.message) {
        setErr(r.message);
      }
    }).catch((e) => setErr(String(e?.message || e)))
      .finally(() => setSessionsLoaded(true));
  }, [indexKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { loadSessions(); }, [loadSessions]);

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

  const noSessions = sessionsLoaded && sessions.length === 0;
  return (
    <div className="card !p-4 space-y-3">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2 text-[13px] font-semibold text-gray-100">
          <PlayCircle className="w-4 h-4 text-brand-300" />Replay
          <span className="text-[10.5px] text-gray-500">— {indexKey} recorded tape</span>
        </div>
        <div className="flex items-center gap-2">
          <select className="input-field !py-1 !px-2 text-[12px]" value={day} onChange={(e) => setDay(e.target.value)}
                  disabled={sessions.length === 0}>
            {sessions.length === 0 && <option value="">
              {sessionsLoaded ? '— no recorded sessions —' : 'loading…'}
            </option>}
            {sessions.map((s) => <option key={s.date} value={s.date}>{s.date} · {s.minutes} min</option>)}
          </select>
          <button onClick={loadSessions} className="btn-secondary !py-1.5 !px-2" title="Refresh session list">
            <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>
      {err && <div className="text-[12px] text-red-400 flex items-start gap-1.5"><AlertTriangle className="w-3.5 h-3.5 mt-0.5" />{err}</div>}
      {noSessions ? (
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 px-4 py-6 text-center space-y-2">
          <AlertTriangle className="w-5 h-5 text-amber-400 mx-auto" />
          <div className="text-[13px] font-semibold text-amber-200">No recorded sessions for {indexKey} yet</div>
          <div className="text-[11.5px] text-gray-400 max-w-md mx-auto leading-relaxed">
            The replay plays back the OI Lab's own recorded bias tape, which fills <b>only while the market is open and Zerodha is connected</b>.
            Once a trading session records, it will appear here on the next load.
          </div>
          <div className="text-[10.5px] text-gray-500 pt-1">
            Try another index (NIFTY / BANKNIFTY / SENSEX) via the top strip — tapes record per-index.
          </div>
        </div>
      ) : !data?.available ? (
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
          <ReplaySessionSummary up_to={up_to} cur={cur} fullFrames={frames} />
          <ReplayChart up_to={up_to} />
          <ReplayInsights up_to={up_to} />
          <div className="text-[10.5px] text-gray-500 italic border-t border-surface-3/60 pt-2 leading-relaxed">
            <b>What this chart shows:</b> purple area = the OI Lab bias score through the day (left axis, −100 … +100).
            Blue line = the index spot price at each minute (right axis, auto-scaled to the session's actual range so
            the intraday move is visible). Dashed amber lines mark ±40 bias thresholds (strong bullish / bearish).
            Dashed sky lines mark the session's open / running high / running low.
            <br /><br />{data.note}
          </div>
        </>
      )}
    </div>
  );
}

/* Session summary — four stat cells for the "up to cursor" window */
function ReplaySessionSummary({ up_to, cur, fullFrames }) {
  const spots = up_to.map((f) => f.spot).filter(isNum);
  const scores = up_to.map((f) => f.score).filter(isNum);
  if (!spots.length || !scores.length || !cur) return null;
  const sessionOpen = spots[0];
  const sessionHigh = Math.max(...spots);
  const sessionLow = Math.min(...spots);
  const sessionClose = cur.spot ?? spots[spots.length - 1];
  const chg = sessionClose - sessionOpen;
  const pct = (chg / sessionOpen) * 100;
  const up = chg >= 0;
  const highBar = up_to.find((f) => f.spot === sessionHigh);
  const lowBar = up_to.find((f) => f.spot === sessionLow);
  return (
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
      <div className="rounded border border-surface-3 bg-surface-2/60 px-2.5 py-1.5">
        <div className="text-[9.5px] uppercase tracking-wider text-gray-500 font-semibold">Time · Score</div>
        <div className="mono text-[14px] font-bold text-white">{cur.time}</div>
        <div className="mono text-[12px] font-bold text-brand-300">
          Score <span className="text-white">{isNum(cur.score) ? fmtNum(cur.score, 1) : '—'}</span>
          {cur.label && <span className="text-[10px] text-gray-500 ml-1">· {cur.label}</span>}
        </div>
      </div>
      <div className="rounded border border-brand-500/30 bg-brand-500/5 px-2.5 py-1.5">
        <div className="text-[9.5px] uppercase tracking-wider text-brand-300 font-semibold">Spot</div>
        <div className="mono text-[15px] font-bold text-white tabular-nums">{isNum(sessionClose) ? fmtNum(sessionClose, 2) : '—'}</div>
        <div className={`text-[11px] mono font-bold ${up ? 'text-emerald-300' : 'text-red-300'}`}>
          {up ? '+' : ''}{fmtNum(chg, 2)} ({up ? '+' : ''}{fmtNum(pct, 2)}%)
        </div>
      </div>
      <div className="rounded border border-emerald-500/25 bg-emerald-500/5 px-2.5 py-1.5">
        <div className="text-[9.5px] uppercase tracking-wider text-emerald-300 font-semibold">Session H / L (so far)</div>
        <div className="mono text-[12.5px] font-bold text-emerald-300">
          H {fmtNum(sessionHigh, 2)} <span className="text-[10px] text-gray-500 font-normal">· {highBar?.time || ''}</span>
        </div>
        <div className="mono text-[12.5px] font-bold text-red-300">
          L {fmtNum(sessionLow, 2)} <span className="text-[10px] text-gray-500 font-normal">· {lowBar?.time || ''}</span>
        </div>
      </div>
      <div className="rounded border border-amber-500/25 bg-amber-500/5 px-2.5 py-1.5">
        <div className="text-[9.5px] uppercase tracking-wider text-amber-300 font-semibold">PCR · Max Pain · IV</div>
        <div className="mono text-[12.5px] font-bold text-white">
          PCR {isNum(cur.pcr_oi) ? fmtNum(cur.pcr_oi, 2) : '—'} · Pain {isNum(cur.max_pain) ? fmtInt(cur.max_pain) : '—'}
        </div>
        <div className="mono text-[11px] text-gray-300">
          ATM IV {isNum(cur.atm_iv) ? `${fmtNum(cur.atm_iv, 1)}%` : '—'}
          {isNum(cur.straddle) ? ` · Straddle ${fmtNum(cur.straddle, 0)}` : ''}
        </div>
      </div>
    </div>
  );
}

/* Chart — proper spot auto-scale + threshold / session-H-L reference lines */
function ReplayChart({ up_to }) {
  const spots = up_to.map((f) => f.spot).filter(isNum);
  const sessionOpen = spots[0];
  const sessionHigh = Math.max(...spots);
  const sessionLow = Math.min(...spots);
  const pad = Math.max((sessionHigh - sessionLow) * 0.08, 3);
  const spotDomain = spots.length ? [sessionLow - pad, sessionHigh + pad] : [0, 1];
  const data = up_to.map((f) => ({ time: f.time, score: f.score, spot: f.spot }));
  return (
    <div style={{ width: '100%', height: 260 }}>
      <ResponsiveContainer>
        <ComposedChart data={data} margin={{ top: 14, right: 24, left: 0, bottom: 0 }}>
          <CartesianGrid stroke="var(--chart-grid, #232f43)" strokeDasharray="3 3" />
          <XAxis dataKey="time" tick={{ fontSize: 10, fill: 'var(--chart-axis, #9ca3af)' }} minTickGap={24} />
          <YAxis yAxisId="s" tick={{ fontSize: 10, fill: '#a78bfa', fontWeight: 600 }}
                 domain={[-100, 100]}
                 label={{ value: 'SCORE', angle: -90, position: 'insideLeft',
                          offset: 10, fill: '#a78bfa', fontSize: 10, fontWeight: 700 }} />
          <YAxis yAxisId="p" orientation="right"
                 tick={{ fontSize: 10, fill: '#60a5fa', fontWeight: 600 }}
                 domain={spotDomain}
                 tickFormatter={(v) => fmtInt(v)}
                 label={{ value: 'SPOT', angle: 90, position: 'insideRight',
                          offset: 10, fill: '#60a5fa', fontSize: 10, fontWeight: 700 }} />
          <Tooltip content={<ReplayTooltip />} />
          {/* Threshold references — score */}
          <ReferenceLine y={0} yAxisId="s" stroke="rgba(148,163,184,0.5)" />
          <ReferenceLine y={40} yAxisId="s" stroke="#f59e0b" strokeDasharray="4 3"
                         label={{ value: '+40 strong bullish', position: 'insideTopLeft',
                                  fill: '#f59e0b', fontSize: 9, dy: 2 }} />
          <ReferenceLine y={-40} yAxisId="s" stroke="#f59e0b" strokeDasharray="4 3"
                         label={{ value: '−40 strong bearish', position: 'insideBottomLeft',
                                  fill: '#f59e0b', fontSize: 9, dy: -2 }} />
          {/* Session open / H / L on the spot axis */}
          {isNum(sessionOpen) && (
            <ReferenceLine y={sessionOpen} yAxisId="p" stroke="#60a5fa" strokeDasharray="2 3" opacity={0.55}
                           label={{ value: `OPEN ${fmtNum(sessionOpen, 0)}`, position: 'insideTopRight',
                                    fill: '#60a5fa', fontSize: 9 }} />
          )}
          {isNum(sessionHigh) && (
            <ReferenceLine y={sessionHigh} yAxisId="p" stroke="#10b981" strokeDasharray="2 3" opacity={0.55}
                           label={{ value: `H ${fmtNum(sessionHigh, 0)}`, position: 'insideTopRight',
                                    fill: '#10b981', fontSize: 9 }} />
          )}
          {isNum(sessionLow) && (
            <ReferenceLine y={sessionLow} yAxisId="p" stroke="#ef4444" strokeDasharray="2 3" opacity={0.55}
                           label={{ value: `L ${fmtNum(sessionLow, 0)}`, position: 'insideBottomRight',
                                    fill: '#ef4444', fontSize: 9 }} />
          )}
          <Area yAxisId="s" type="monotone" dataKey="score"
                stroke="#a78bfa" fill="#a78bfa" fillOpacity={0.18} strokeWidth={1.8}
                isAnimationActive={false} />
          <Line yAxisId="p" type="monotone" dataKey="spot" stroke="#60a5fa"
                dot={false} strokeWidth={2.2} isAnimationActive={false} />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}

function ReplayTooltip({ active, payload, label }) {
  if (!active || !payload || !payload.length) return null;
  const row = payload[0]?.payload || {};
  return (
    <div style={{ background: 'var(--chart-tooltip, #0b1220)', border: '2px solid var(--chart-grid, #334155)',
                  borderRadius: 10, padding: '10px 12px', minWidth: 170,
                  boxShadow: '0 10px 30px rgba(0,0,0,0.5)',
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12.5,
                  color: 'var(--chart-tooltip-text, #f1f5f9)' }}>
      <div style={{ fontWeight: 800, letterSpacing: 0.5, marginBottom: 6 }}>{label}</div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', rowGap: 3, columnGap: 14 }}>
        <span style={{ color: '#c4b5fd', fontWeight: 700 }}>● Score</span>
        <span style={{ color: '#ede9fe', fontWeight: 800 }}>{isNum(row.score) ? fmtNum(row.score, 1) : '—'}</span>
        <span style={{ color: '#93c5fd', fontWeight: 700 }}>● Spot</span>
        <span style={{ color: '#dbeafe', fontWeight: 800 }}>{isNum(row.spot) ? fmtNum(row.spot, 2) : '—'}</span>
      </div>
    </div>
  );
}

/* Replay insights — extremes + crossings + correlation for the window so far */
function ReplayInsights({ up_to }) {
  const n = up_to.length;
  if (n < 5) return null;
  const scores = up_to.map((f) => f.score).filter(isNum);
  const spots = up_to.map((f) => f.spot).filter(isNum);
  if (scores.length < 3 || spots.length < 3) return null;
  const scoreMax = Math.max(...scores);
  const scoreMin = Math.min(...scores);
  const scoreMaxAt = up_to.find((f) => f.score === scoreMax)?.time;
  const scoreMinAt = up_to.find((f) => f.score === scoreMin)?.time;

  // Threshold crossings: count minute-boundaries where score crossed +40 up or −40 down
  let bullCross = 0, bearCross = 0, flips = 0;
  for (let i = 1; i < up_to.length; i++) {
    const a = up_to[i - 1].score, b = up_to[i].score;
    if (!isNum(a) || !isNum(b)) continue;
    if (a < 40 && b >= 40) bullCross += 1;
    if (a > -40 && b <= -40) bearCross += 1;
    if ((a > 0 && b <= 0) || (a < 0 && b >= 0)) flips += 1;
  }

  // Correlation of per-minute CHANGES (more honest than levels for drifting series)
  const pairs = [];
  for (let i = 1; i < up_to.length; i++) {
    const ds = (up_to[i].score ?? NaN) - (up_to[i - 1].score ?? NaN);
    const dp = (up_to[i].spot  ?? NaN) - (up_to[i - 1].spot  ?? NaN);
    if (Number.isFinite(ds) && Number.isFinite(dp)) pairs.push([ds, dp]);
  }
  let corr = null;
  if (pairs.length >= 5) {
    const mx = pairs.reduce((s, p) => s + p[0], 0) / pairs.length;
    const my = pairs.reduce((s, p) => s + p[1], 0) / pairs.length;
    let sxy = 0, sxx = 0, syy = 0;
    for (const [x, y] of pairs) { sxy += (x - mx) * (y - my); sxx += (x - mx) ** 2; syy += (y - my) ** 2; }
    if (sxx > 0 && syy > 0) corr = sxy / Math.sqrt(sxx * syy);
  }

  return (
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
      <div className="rounded border border-surface-3 bg-surface-2/40 px-2.5 py-1.5">
        <div className="text-[9.5px] uppercase tracking-wider text-gray-500 font-semibold">Score Max</div>
        <div className="mono text-[13px] font-bold text-emerald-300">+{fmtNum(scoreMax, 1)}</div>
        <div className="text-[10px] text-gray-500">at {scoreMaxAt}</div>
      </div>
      <div className="rounded border border-surface-3 bg-surface-2/40 px-2.5 py-1.5">
        <div className="text-[9.5px] uppercase tracking-wider text-gray-500 font-semibold">Score Min</div>
        <div className="mono text-[13px] font-bold text-red-300">{fmtNum(scoreMin, 1)}</div>
        <div className="text-[10px] text-gray-500">at {scoreMinAt}</div>
      </div>
      <div className="rounded border border-surface-3 bg-surface-2/40 px-2.5 py-1.5">
        <div className="text-[9.5px] uppercase tracking-wider text-gray-500 font-semibold">Threshold crosses</div>
        <div className="mono text-[11.5px] font-bold">
          <span className="text-emerald-300">↑+40 × {bullCross}</span>
          <span className="text-gray-500"> · </span>
          <span className="text-red-300">↓−40 × {bearCross}</span>
        </div>
        <div className="text-[10px] text-gray-500">sign flips · {flips}</div>
      </div>
      <div className="rounded border border-surface-3 bg-surface-2/40 px-2.5 py-1.5">
        <div className="text-[9.5px] uppercase tracking-wider text-gray-500 font-semibold">Score ↔ Spot</div>
        <div className="mono text-[13px] font-bold text-white">
          r = {corr == null ? '—' : fmtNum(corr, 2)}
        </div>
        <div className="text-[10px] text-gray-500">
          {corr == null ? 'not enough data' :
            Math.abs(corr) >= 0.5 ? (corr > 0 ? 'moved WITH spot' : 'moved AGAINST spot') :
            Math.abs(corr) >= 0.25 ? (corr > 0 ? 'weakly with spot' : 'weakly against') :
            'uncorrelated this session'}
        </div>
      </div>
    </div>
  );
}

/* ── Main Export ──────────────────────────────────────────────────── */

export default function XRay2({ snap }) {
  const [strike, setStrike] = useState(null);
  const [plus, setPlus] = useState('');
  const plusRef = useRef(null);
  // When a user toggles Patterns / Footprint / Replay on, scroll the newly
  // opened panel into view. Otherwise it appears at the bottom of the (long)
  // page and users think "nothing happened".
  useEffect(() => {
    if (!plus) return;
    const t = setTimeout(() => {
      if (plusRef.current) {
        plusRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }, 50);
    return () => clearTimeout(t);
  }, [plus]);

  if (!snap) return null;
  const spot = snap.spot;
  const indexKey = snap.index || snap.label || 'NIFTY';
  const Btn = ({ id, lbl, Icon }) => {
    const active = plus === id;
    return (
      <button onClick={() => setPlus((p) => p === id ? '' : id)}
        aria-pressed={active}
        title={active ? `Close ${lbl}` : `Open ${lbl}`}
        className={`px-3 py-1.5 rounded-md text-[12.5px] flex items-center gap-1.5 border-2 transition ${
          active
            ? 'border-brand-400 bg-brand-500/25 text-white shadow-[0_0_16px_rgba(59,130,246,0.35)]'
            : 'border-surface-3 text-gray-400 hover:text-white hover:border-brand-500/40'}`}>
        <Icon className={`w-3.5 h-3.5 ${active ? 'text-brand-300' : ''}`} />{lbl}
        {active && <span className="w-1.5 h-1.5 rounded-full bg-brand-300 animate-pulse" />}
      </button>
    );
  };
  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-brand-500/30 bg-brand-500/5 px-3 py-2 text-[12px] text-gray-300 flex items-start gap-2">
        <Sparkles className="w-4 h-4 text-brand-300 mt-0.5 shrink-0" />
        <div>
          <b className="text-brand-300">OI X-Ray 2.0</b> — next-session read of the same live chain the original X-Ray uses.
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
          <Btn id="kal-ka" lbl="Kal Ka Setup" Icon={Compass} />
          <Btn id="aaj-ka" lbl="Aaj Ka Setup" Icon={Radio} />
        </div>
      </div>

      <QuantfluxVerdict snap={snap} />

      {/* Tier-1 decision strip: Expected Move + Max Pain Pull + Bias Momentum */}
      <div className="grid gap-3 lg:grid-cols-3">
        <ExpectedMoveBand snap={snap} />
        <MaxPainGravity snap={snap} />
        <BiasMomentum indexKey={indexKey} />
      </div>

      <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_minmax(0,1fr)]">
        <LiveZones snap={snap} onStrike={setStrike} />
        <OIDistribution snap={snap} onStrike={setStrike} />
        <StrikeDetails snap={snap} selected={strike} onSelect={setStrike} />
      </div>

      <ConditionalScenarios snap={snap} />

      <SmartPlaybook snap={snap} />

      {/* Tier-2 context strip: IV Percentile + Wall Distance + Pin Risk (expiry only) */}
      <div className="grid gap-3 lg:grid-cols-3">
        <IVPercentile indexKey={indexKey} />
        <WallDistanceRadar snap={snap} />
        <PinRiskRadar snap={snap} />
      </div>

      {plus && (
        <div ref={plusRef} className="scroll-mt-4">
          {plus === 'patterns' && <PatternScanner indexKey={indexKey} />}
          {plus === 'footprint' && <Footprint indexKey={indexKey} />}
          {plus === 'replay' && <Replay indexKey={indexKey} />}
          {plus === 'kal-ka' && <KalKaSetup indexKey={indexKey} />}
          {plus === 'aaj-ka' && <AajKaSetup indexKey={indexKey} />}
        </div>
      )}
    </div>
  );
}
