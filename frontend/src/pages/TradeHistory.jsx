import React, { useMemo, useState, useEffect } from 'react';
import { api } from '../api';
import {
  History,
  Calendar,
  RefreshCw,
  ArrowUpCircle,
  ArrowDownCircle,
  TrendingUp,
  TrendingDown,
  IndianRupee,
  Filter,
  X,
  ChevronDown,
  ChevronRight,
  ChevronsDown,
  ChevronsRight,
  BarChart3,
  Download,
} from 'lucide-react';

const DEFAULT_STATUS_FILTER = 'COMPLETE';
const DEFAULT_SIDE_FILTER = 'ALL';
const STATUS_FILTERS = ['ALL', 'COMPLETE', 'REJECTED', 'CANCELLED', 'OPEN'];
const SIDE_FILTERS = ['ALL', 'BUY', 'SELL'];

const matchesStatus = (order, filter) => {
  if (filter === 'ALL') return true;
  // OPEN covers every still-working state (OPEN, TRIGGER PENDING, etc.)
  if (filter === 'OPEN') return !['COMPLETE', 'REJECTED', 'CANCELLED', 'EXPIRED'].includes(order.status);
  return order.status === filter;
};

/* Derive strategy label from the order tag.
 *
 * Strategy modules tag orders as S{N}ENTRY / S{N}SL / S{N}TGT / S{N}SLIP /
 * S{N}EXIT etc. The manual-trading and exit-all paths use MANUAL / EXITALL.
 * Anything else is treated as Manual (legacy or external orders). */
const getStrategyLabel = (tag) => {
  if (!tag) return 'Manual';
  const t = String(tag).toUpperCase();
  // Match S<digits>... at the start of the tag — covers S1..S10+ entry/SL/TGT/
  // SLIP/EXIT/MAN. Must be \d+ (not \d) so "S10ENTRY" → 10, not 1.
  const m = t.match(/^S(\d+)/);
  if (m) return `Strategy ${m[1]}`;
  if (t.startsWith('EXITALL')) return 'Exit All';
  // OI Lab → Auto Trade: OIB = its buy, OIX = its own sell, OIG = a sell its GTT fired
  if (/^OI[BXG]\d/.test(t)) return 'OI Auto Trade';
  // OI Lab → Scalper: SCALP{id} = entry, SCALPX{id} = exit
  if (/^SCALPX?\d/.test(t)) return 'Scalper';
  // OI Lab → Gap + Score + ORB: GSO-* = entry, GSX-* = exit
  if (/^GS[OX]-/.test(t)) return 'Gap+Score+ORB';
  if (t.startsWith('MANUAL')) return 'Manual';
  return 'Manual';
};

const strategyBadge = (label) => {
  switch (label) {
    case 'Strategy 1': return 'bg-purple-600/20 text-purple-400 border border-purple-500/30';
    case 'Strategy 2': return 'bg-amber-600/20 text-amber-400 border border-amber-500/30';
    case 'Strategy 3': return 'bg-cyan-600/20 text-cyan-400 border border-cyan-500/30';
    case 'Strategy 4': return 'bg-rose-600/20 text-rose-400 border border-rose-500/30';
    case 'Strategy 5': return 'bg-emerald-600/20 text-emerald-400 border border-emerald-500/30';
    case 'Strategy 6': return 'bg-blue-600/20 text-blue-400 border border-blue-500/30';
    case 'Strategy 7': return 'bg-indigo-600/20 text-indigo-400 border border-indigo-500/30';
    case 'Strategy 8': return 'bg-pink-600/20 text-pink-400 border border-pink-500/30';
    case 'Strategy 9': return 'bg-teal-600/20 text-teal-400 border border-teal-500/30';
    case 'Strategy 10': return 'bg-orange-600/20 text-orange-400 border border-orange-500/30';
    case 'Strategy 11': return 'bg-violet-600/20 text-violet-400 border border-violet-500/30';
    case 'Exit All':   return 'bg-red-600/20 text-red-400 border border-red-500/30';
    case 'OI Auto Trade': return 'bg-sky-600/20 text-sky-300 border border-sky-500/30';
    case 'Scalper':    return 'bg-fuchsia-600/20 text-fuchsia-300 border border-fuchsia-500/30';
    case 'Gap+Score+ORB': return 'bg-lime-600/20 text-lime-300 border border-lime-500/30';
    default:           return 'bg-gray-600/20 text-gray-400 border border-gray-500/30';
  }
};

/*
 * Compute day P&L correctly — per symbol, FIFO-matched.
 *
 * Why this matters:
 *   Naive `sellValue − buyValue` is wrong whenever total BUY qty != SELL qty.
 *   Any unmatched BUY quantity is an OPEN position, not realized loss. Including
 *   its full acquisition cost in P&L makes losses look huge (and hides true P&L
 *   when duplicate entries or MTM-still-open legs are present).
 *
 * Algorithm:
 *   1. Group COMPLETE orders by symbol.
 *   2. Within each symbol, walk chronologically and FIFO-match opposing legs.
 *      For options we can have either side opening (BUY to open, or SELL to open).
 *      FIFO across both sides gives the correct realized P&L either way.
 *   3. Realized P&L = sum over matched fills of (sell_px − buy_px) × qty.
 *   4. Unmatched remaining qty = open position (reported separately, excluded).
 */
const computeDaySummary = (orders) => {
  const filled = orders.filter((o) => o.status === 'COMPLETE');

  let totalBuyValue = 0, totalSellValue = 0, totalBuyQty = 0, totalSellQty = 0;
  let realizedPnl = 0;
  let openQty = 0;  // absolute remaining unmatched qty across all symbols

  // Group by symbol
  const bySymbol = {};
  filled.forEach((o) => {
    const sym = o.tradingsymbol || 'UNKNOWN';
    if (!bySymbol[sym]) bySymbol[sym] = [];
    bySymbol[sym].push(o);

    const price = Number(o.average_price) || Number(o.price) || 0;
    const qty = Number(o.quantity) || 0;
    const value = price * qty;
    if (o.transaction_type === 'BUY') {
      totalBuyValue += value;
      totalBuyQty += qty;
    } else {
      totalSellValue += value;
      totalSellQty += qty;
    }
  });

  // FIFO-match within each symbol
  Object.values(bySymbol).forEach((arr) => {
    // Chronological order (trade history already sorted; re-sort defensively)
    const sorted = [...arr].sort((a, b) => String(a.time || '').localeCompare(String(b.time || '')));

    // Two FIFO queues: entries still waiting to be closed.
    // Each queue item: { qty, price }
    const buyQueue = [];
    const sellQueue = [];

    sorted.forEach((o) => {
      let qty = Number(o.quantity) || 0;
      const price = Number(o.average_price) || Number(o.price) || 0;
      if (qty <= 0) return;

      if (o.transaction_type === 'BUY') {
        // Close any open SELLs first (short covering)
        while (qty > 0 && sellQueue.length > 0) {
          const head = sellQueue[0];
          const matched = Math.min(qty, head.qty);
          realizedPnl += (head.price - price) * matched;  // sold high, bought to cover
          head.qty -= matched;
          qty -= matched;
          if (head.qty === 0) sellQueue.shift();
        }
        if (qty > 0) buyQueue.push({ qty, price });
      } else {
        // SELL — close any open BUYs first (long exits)
        while (qty > 0 && buyQueue.length > 0) {
          const head = buyQueue[0];
          const matched = Math.min(qty, head.qty);
          realizedPnl += (price - head.price) * matched;
          head.qty -= matched;
          qty -= matched;
          if (head.qty === 0) buyQueue.shift();
        }
        if (qty > 0) sellQueue.push({ qty, price });
      }
    });

    // Whatever remains in either queue is an open position today
    openQty += buyQueue.reduce((s, x) => s + x.qty, 0);
    openQty += sellQueue.reduce((s, x) => s + x.qty, 0);
  });

  const totalTraded = totalBuyValue + totalSellValue;
  return {
    totalBuyValue,
    totalSellValue,
    totalBuyQty,
    totalSellQty,
    pnl: realizedPnl,
    openQty,
    totalTraded,
    filledCount: filled.length,
  };
};

function _historyCsvEscape(v) {
  if (v == null) return '';
  const s = String(v);
  return /[,"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Flatten history days + orders into a long CSV. Respects the current filters. */
function _downloadTradeHistoryCSV(history, filterOrders) {
  if (!history?.length) return;
  const cols = [
    ['date', 'Date'],
    ['order_timestamp', 'Time'],
    ['tradingsymbol', 'Symbol'],
    ['strategy', 'Strategy'],
    ['transaction_type', 'Side'],
    ['quantity', 'Qty'],
    ['average_price', 'Avg Price'],
    ['price', 'Price'],
    ['order_type', 'Order Type'],
    ['product', 'Product'],
    ['exchange', 'Exchange'],
    ['status', 'Status'],
    ['status_message', 'Status Message'],
    ['order_id', 'Order ID'],
    ['tag', 'Tag'],
  ];
  const lines = [cols.map(([, h]) => _historyCsvEscape(h)).join(',')];
  for (const d of history) {
    const filtered = filterOrders ? filterOrders(d.orders || []) : (d.orders || []);
    for (const o of filtered) {
      const row = cols.map(([k]) => {
        if (k === 'date') return _historyCsvEscape(d.date);
        if (k === 'strategy') return _historyCsvEscape(o.strategy || (o.tag ? String(o.tag).split(':')[0] : ''));
        return _historyCsvEscape(o[k]);
      }).join(',');
      lines.push(row);
    }
  }
  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `trade-history-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

export default function TradeHistory() {
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState(DEFAULT_STATUS_FILTER);
  const [sideFilter, setSideFilter] = useState(DEFAULT_SIDE_FILTER);
  // Collapsed day-rows — keyed by date. Days are OPEN by default when their
  // trade count is small (≤ 5 filled orders) OR they're today; otherwise they
  // collapse so a 50-day history doesn't flood the viewport.
  const [collapsed, setCollapsed] = useState({});
  const toggleDay = (d) => setCollapsed((c) => ({ ...c, [d]: !c[d] }));

  const filterOrders = (orders) => orders.filter(
    (o) => matchesStatus(o, statusFilter) && (sideFilter === 'ALL' || o.transaction_type === sideFilter),
  );
  const filtersActive = statusFilter !== 'ALL' || sideFilter !== 'ALL';
  const clearFilters = () => { setStatusFilter('ALL'); setSideFilter('ALL'); };

  const fetchHistory = () => {
    setLoading(true);
    api.strategy1TradeHistory()
      .then((data) => setHistory(Array.isArray(data) ? data : []))
      .catch(() => setHistory([]))
      .finally(() => setLoading(false));
  };

  useEffect(() => { fetchHistory(); }, []);

  const today = new Date().toISOString().slice(0, 10);

  const statusBadge = (status) => {
    switch (status) {
      case 'COMPLETE': return 'bg-green-600/20 text-green-400 border border-green-500/30';
      case 'CANCELLED': return 'bg-gray-600/20 text-gray-400 border border-gray-500/30';
      case 'EXPIRED': return 'bg-zinc-700/30 text-zinc-400 border border-zinc-600/40';
      case 'REJECTED': return 'bg-red-600/20 text-red-400 border border-red-500/30';
      case 'OPEN': case 'TRIGGER PENDING': return 'bg-yellow-600/20 text-yellow-400 border border-yellow-500/30';
      default: return 'bg-gray-600/20 text-gray-400 border border-gray-500/30';
    }
  };

  // Count total orders across all days
  const totalOrders = history.reduce((s, d) => s + (d.orders?.length || 0), 0);
  const visibleOrders = history.reduce((s, d) => s + filterOrders(d.orders || []).length, 0);

  // ── Analytics across the whole history ─────────────────────────────
  const analytics = useMemo(() => {
    let days = 0, filled = 0, buyVal = 0, sellVal = 0, winDays = 0, lossDays = 0;
    let bestDay = null, worstDay = null, totalPnl = 0;
    const perDay = [];
    for (const d of history) {
      const s = computeDaySummary(d.orders || []);
      if (s.filledCount === 0) continue;
      days += 1;
      filled += s.filledCount;
      buyVal += s.totalBuyValue;
      sellVal += s.totalSellValue;
      totalPnl += s.pnl;
      if (s.pnl > 0) winDays += 1;
      else if (s.pnl < 0) lossDays += 1;
      perDay.push({ date: d.date, pnl: s.pnl });
      if (!bestDay || s.pnl > bestDay.pnl) bestDay = { date: d.date, pnl: s.pnl };
      if (!worstDay || s.pnl < worstDay.pnl) worstDay = { date: d.date, pnl: s.pnl };
    }
    const winRate = days > 0 ? (winDays / days) * 100 : null;
    // Advanced analytics
    const avgDayPnl = days > 0 ? totalPnl / days : null;
    const wins = perDay.filter((d) => d.pnl > 0).map((d) => d.pnl);
    const losses = perDay.filter((d) => d.pnl < 0).map((d) => d.pnl);
    const avgWin = wins.length ? wins.reduce((s, v) => s + v, 0) / wins.length : null;
    const avgLoss = losses.length ? losses.reduce((s, v) => s + v, 0) / losses.length : null;
    // Expectancy = avg win $ × win_rate − avg loss $ × loss_rate (classic trader metric)
    const expectancy = (avgWin != null && avgLoss != null && days > 0)
      ? (avgWin * (winDays / days)) + (avgLoss * (lossDays / days))
      : avgDayPnl;
    const profitFactor = (losses.length && avgLoss !== 0)
      ? Math.abs(wins.reduce((s, v) => s + v, 0) / losses.reduce((s, v) => s + v, 0))
      : null;
    // Streak: perDay is newest-first (since history is newest-first)
    let currentStreakLen = 0, currentStreakSign = 0;
    for (const d of perDay) {
      const sign = d.pnl > 0 ? 1 : d.pnl < 0 ? -1 : 0;
      if (sign === 0) break;
      if (currentStreakLen === 0) { currentStreakSign = sign; currentStreakLen = 1; continue; }
      if (sign === currentStreakSign) currentStreakLen += 1; else break;
    }
    // Longest winning / losing streaks in the full history
    let longestWin = 0, longestLoss = 0, runW = 0, runL = 0;
    for (const d of [...perDay].reverse()) {
      if (d.pnl > 0) { runW += 1; runL = 0; longestWin = Math.max(longestWin, runW); }
      else if (d.pnl < 0) { runL += 1; runW = 0; longestLoss = Math.max(longestLoss, runL); }
      else { runW = 0; runL = 0; }
    }
    return { days, filled, buyVal, sellVal, totalPnl, winDays, lossDays, bestDay, worstDay,
             winRate, perDay, avgDayPnl, avgWin, avgLoss, expectancy, profitFactor,
             currentStreakLen, currentStreakSign, longestWin, longestLoss };
  }, [history]);

  // Default: ALL days collapsed. User expands the ones they want to see.
  // (Keeps the viewport compact on a 28-day history with 600+ orders.)
  useEffect(() => {
    if (!history.length) return;
    setCollapsed((cur) => {
      const next = { ...cur };
      history.forEach((d) => {
        if (next[d.date] === undefined) next[d.date] = true;   // start collapsed
      });
      return next;
    });
  }, [history]);     // eslint-disable-line react-hooks/exhaustive-deps

  // Bulk expand / collapse helpers for the toolbar.
  const expandAll = () => setCollapsed((cur) => {
    const next = { ...cur };
    history.forEach((d) => { next[d.date] = false; });
    return next;
  });
  const collapseAll = () => setCollapsed((cur) => {
    const next = { ...cur };
    history.forEach((d) => { next[d.date] = true; });
    return next;
  });
  const expandRecent = (n) => setCollapsed((cur) => {
    const next = { ...cur };
    history.forEach((d, idx) => { next[d.date] = idx >= n; });
    return next;
  });
  const expandedCount = history.filter((d) => !collapsed[d.date]).length;

  const chipClass = (active) => `px-2.5 py-1 rounded-md text-xs font-medium border transition-colors ${
    active
      ? 'bg-brand-500/20 text-brand-400 border-brand-500/40'
      : 'bg-surface-2 text-gray-400 border-surface-3 hover:text-gray-200'
  }`;
  const chipLabel = (value) => (value === 'ALL' ? 'All' : value.charAt(0) + value.slice(1).toLowerCase());

  return (
    <div className="p-3 sm:p-6 space-y-4 sm:space-y-6 max-w-[1400px] mx-auto">
      {/* Header */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-white">Trade History</h1>
          <p className="text-xs sm:text-sm text-gray-500 mt-0.5">
            Past orders across all trading days
            {totalOrders > 0 && <span className="ml-1">— {totalOrders} total orders across {history.length} day{history.length > 1 ? 's' : ''}</span>}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => _downloadTradeHistoryCSV(history, filterOrders)}
            disabled={visibleOrders === 0}
            className="btn-secondary flex items-center gap-2 text-sm disabled:opacity-50 disabled:cursor-not-allowed"
            title={filtersActive
              ? `Download the ${visibleOrders} filtered order${visibleOrders === 1 ? '' : 's'} as CSV`
              : `Download all ${totalOrders} orders as CSV`}
          >
            <Download className="w-4 h-4" />
            CSV
            {filtersActive && visibleOrders !== totalOrders && <span className="text-[10px] text-gray-500">({visibleOrders})</span>}
          </button>
          <button onClick={fetchHistory} className="btn-secondary flex items-center gap-2 text-sm">
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* Analytics summary — one glance view of all history */}
      {!loading && analytics.days > 0 && (
        <div className="card">
          <div className="flex items-center gap-2 mb-3">
            <BarChart3 className="w-4 h-4 text-brand-400" />
            <h3 className="text-sm font-semibold text-white">Analytics across {analytics.days} trading day{analytics.days === 1 ? '' : 's'}</h3>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            <div className="bg-surface-2 rounded-lg px-3 py-2">
              <p className="text-[10.5px] text-gray-500 uppercase tracking-wide">Net P&L</p>
              <div className={`mono text-lg font-bold ${analytics.totalPnl >= 0 ? 'text-green-400' : 'text-red-400'}`}>
                {analytics.totalPnl >= 0 ? '+' : ''}₹{analytics.totalPnl.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </div>
              <p className="text-[10px] text-gray-600">realised</p>
            </div>
            <div className="bg-surface-2 rounded-lg px-3 py-2">
              <p className="text-[10.5px] text-gray-500 uppercase tracking-wide">Win Rate</p>
              <div className="mono text-lg font-bold text-white">
                {analytics.winRate == null ? '—' : `${analytics.winRate.toFixed(0)}%`}
              </div>
              <p className="text-[10px] text-gray-600">
                <span className="text-green-400">{analytics.winDays}W</span> · <span className="text-red-400">{analytics.lossDays}L</span>
              </p>
            </div>
            <div className="bg-surface-2 rounded-lg px-3 py-2">
              <p className="text-[10.5px] text-gray-500 uppercase tracking-wide">Fills</p>
              <div className="mono text-lg font-bold text-white">{analytics.filled.toLocaleString('en-IN')}</div>
              <p className="text-[10px] text-gray-600">completed orders</p>
            </div>
            <div className="bg-surface-2 rounded-lg px-3 py-2">
              <p className="text-[10.5px] text-gray-500 uppercase tracking-wide">Traded</p>
              <div className="mono text-sm font-bold text-white">
                ₹{(analytics.buyVal + analytics.sellVal).toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
              </div>
              <p className="text-[10px] text-gray-600">buy + sell value</p>
            </div>
            <div className="bg-surface-2 rounded-lg px-3 py-2">
              <p className="text-[10.5px] text-gray-500 uppercase tracking-wide">Best Day</p>
              <div className="mono text-sm font-bold text-green-400">
                {analytics.bestDay ? `+₹${analytics.bestDay.pnl.toLocaleString('en-IN', { maximumFractionDigits: 0 })}` : '—'}
              </div>
              <p className="text-[10px] text-gray-600">{analytics.bestDay?.date || ''}</p>
            </div>
            <div className="bg-surface-2 rounded-lg px-3 py-2">
              <p className="text-[10.5px] text-gray-500 uppercase tracking-wide">Worst Day</p>
              <div className="mono text-sm font-bold text-red-400">
                {analytics.worstDay ? `₹${analytics.worstDay.pnl.toLocaleString('en-IN', { maximumFractionDigits: 0 })}` : '—'}
              </div>
              <p className="text-[10px] text-gray-600">{analytics.worstDay?.date || ''}</p>
            </div>
          </div>
          {/* Second row — advanced metrics */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 mt-3">
            <div className="bg-surface-2 rounded-lg px-3 py-2">
              <p className="text-[10.5px] text-gray-500 uppercase tracking-wide">Avg / Day</p>
              <div className={`mono text-sm font-bold ${(analytics.avgDayPnl || 0) >= 0 ? 'text-green-400' : 'text-red-400'}`}>
                {analytics.avgDayPnl == null ? '—' : `${analytics.avgDayPnl >= 0 ? '+' : ''}₹${analytics.avgDayPnl.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`}
              </div>
              <p className="text-[10px] text-gray-600">mean daily P&L</p>
            </div>
            <div className="bg-surface-2 rounded-lg px-3 py-2">
              <p className="text-[10.5px] text-gray-500 uppercase tracking-wide">Avg Win</p>
              <div className="mono text-sm font-bold text-green-400">
                {analytics.avgWin == null ? '—' : `+₹${analytics.avgWin.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`}
              </div>
              <p className="text-[10px] text-gray-600">{analytics.winDays} winning day{analytics.winDays === 1 ? '' : 's'}</p>
            </div>
            <div className="bg-surface-2 rounded-lg px-3 py-2">
              <p className="text-[10.5px] text-gray-500 uppercase tracking-wide">Avg Loss</p>
              <div className="mono text-sm font-bold text-red-400">
                {analytics.avgLoss == null ? '—' : `₹${analytics.avgLoss.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`}
              </div>
              <p className="text-[10px] text-gray-600">{analytics.lossDays} losing day{analytics.lossDays === 1 ? '' : 's'}</p>
            </div>
            <div className="bg-surface-2 rounded-lg px-3 py-2">
              <p className="text-[10.5px] text-gray-500 uppercase tracking-wide">Expectancy</p>
              <div className={`mono text-sm font-bold ${(analytics.expectancy || 0) >= 0 ? 'text-green-400' : 'text-red-400'}`}>
                {analytics.expectancy == null ? '—' : `${analytics.expectancy >= 0 ? '+' : ''}₹${analytics.expectancy.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`}
              </div>
              <p className="text-[10px] text-gray-600">/ day, risk-weighted</p>
            </div>
            <div className="bg-surface-2 rounded-lg px-3 py-2">
              <p className="text-[10.5px] text-gray-500 uppercase tracking-wide">Profit Factor</p>
              <div className={`mono text-sm font-bold ${(analytics.profitFactor || 0) >= 1 ? 'text-green-400' : 'text-red-400'}`}>
                {analytics.profitFactor == null ? '—' : analytics.profitFactor.toFixed(2)}
              </div>
              <p className="text-[10px] text-gray-600">gross wins ÷ gross losses</p>
            </div>
            <div className="bg-surface-2 rounded-lg px-3 py-2">
              <p className="text-[10.5px] text-gray-500 uppercase tracking-wide">Streak</p>
              <div className={`mono text-sm font-bold ${
                analytics.currentStreakSign > 0 ? 'text-green-400'
                  : analytics.currentStreakSign < 0 ? 'text-red-400' : 'text-gray-400'}`}>
                {analytics.currentStreakLen === 0 ? '—'
                  : `${analytics.currentStreakLen}${analytics.currentStreakSign > 0 ? 'W' : 'L'}`}
              </div>
              <p className="text-[10px] text-gray-600">
                best {analytics.longestWin}W · worst {analytics.longestLoss}L
              </p>
            </div>
          </div>
          {/* Compact per-day P&L strip — pure CSS, no chart library needed */}
          {analytics.perDay.length > 1 && (
            <div className="mt-3 pt-3 border-t border-surface-3">
              <p className="text-[10.5px] text-gray-500 uppercase tracking-wide mb-2">Per-day P&L (newest first)</p>
              <div className="flex items-end gap-0.5 h-10">
                {analytics.perDay.map((d) => {
                  const mag = Math.max(Math.abs(analytics.bestDay?.pnl || 0), Math.abs(analytics.worstDay?.pnl || 0), 1);
                  const h = Math.max(2, Math.min(100, (Math.abs(d.pnl) / mag) * 100));
                  return (
                    <div key={d.date} title={`${d.date}: ${d.pnl >= 0 ? '+' : ''}₹${d.pnl.toFixed(2)}`}
                      className={`flex-1 min-w-[4px] rounded-sm ${d.pnl >= 0 ? 'bg-green-500/60 hover:bg-green-400' : 'bg-red-500/60 hover:bg-red-400'}`}
                      style={{ height: `${h}%` }} />
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Day expand / collapse toolbar */}
      {!loading && history.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-gray-500 uppercase tracking-wider font-semibold">Days</span>
          <span className="text-gray-400">
            {expandedCount} of {history.length} expanded
          </span>
          <div className="flex items-center gap-1 ml-1">
            <button onClick={expandAll}
              className="px-2 py-1 rounded-md border border-surface-3 text-gray-300 hover:text-white hover:border-brand-500/50 flex items-center gap-1">
              <ChevronsDown className="w-3.5 h-3.5" />Expand all
            </button>
            <button onClick={collapseAll}
              className="px-2 py-1 rounded-md border border-surface-3 text-gray-300 hover:text-white hover:border-brand-500/50 flex items-center gap-1">
              <ChevronsRight className="w-3.5 h-3.5" />Collapse all
            </button>
          </div>
          <div className="flex items-center gap-1 ml-1 border-l border-surface-3 pl-2">
            <span className="text-gray-500">Expand recent</span>
            {[5, 10, 15, 30].map((n) => (
              <button key={n} onClick={() => expandRecent(n)}
                className="px-1.5 py-1 rounded-md border border-surface-3 text-gray-400 hover:text-white hover:border-brand-500/50">
                {n}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Filters */}
      <div className="card flex flex-wrap items-center gap-x-6 gap-y-3 py-3">
        <div className="flex items-center gap-2 text-xs text-gray-500 uppercase tracking-wide">
          <Filter className="w-3.5 h-3.5" /> Filters
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-gray-500 mr-1">Status</span>
          {STATUS_FILTERS.map((s) => (
            <button key={s} onClick={() => setStatusFilter(s)} className={chipClass(statusFilter === s)}>
              {chipLabel(s)}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-gray-500 mr-1">Side</span>
          {SIDE_FILTERS.map((s) => (
            <button key={s} onClick={() => setSideFilter(s)} className={chipClass(sideFilter === s)}>
              {chipLabel(s)}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-3 ml-auto">
          {totalOrders > 0 && (
            <span className="text-xs text-gray-500">Showing {visibleOrders} of {totalOrders}</span>
          )}
          {filtersActive && (
            <button onClick={clearFilters} className="btn-ghost flex items-center gap-1 text-xs px-2 py-1">
              <X className="w-3.5 h-3.5" /> Clear filters
            </button>
          )}
        </div>
      </div>

      {/* Days */}
      {loading ? (
        <div className="card text-center py-12 text-gray-500">Loading…</div>
      ) : history.length === 0 ? (
        <div className="card text-center py-12">
          <History className="w-10 h-10 text-gray-600 mx-auto mb-3" />
          <p className="text-gray-400 font-medium">No trade history yet</p>
          <p className="text-xs text-gray-600 mt-1">Orders will be stored here at end of each trading day</p>
        </div>
      ) : visibleOrders === 0 ? (
        <div className="card text-center py-12">
          <Filter className="w-10 h-10 text-gray-600 mx-auto mb-3" />
          <p className="text-gray-400 font-medium">No orders match the selected filters</p>
          <button onClick={clearFilters} className="text-xs text-brand-400 hover:underline mt-2">Clear filters</button>
        </div>
      ) : (
        history.map((day) => {
          const isToday = day.date === today;
          const orders = day.orders || [];
          const completedOrders = orders.filter((o) => o.status === 'COMPLETE');
          // Summary always reflects the full day (P&L only uses COMPLETE fills anyway)
          const summary = computeDaySummary(orders);
          const visible = filterOrders(orders);
          if (visible.length === 0) return null;

          const isCollapsed = !!collapsed[day.date];
          // Collapsed day = a thin row (no card padding). Expanded = full card.
          const dayClass = isCollapsed
            ? `rounded-lg border border-surface-3 bg-surface-1 hover:border-brand-500/30 transition-colors ${isToday ? 'border-brand-500/40' : ''}`
            : `card space-y-3 ${isToday ? 'border border-brand-500/30' : ''}`;
          return (
            <div key={day.date} className={dayClass}>
              {/* Date header — click anywhere on it to collapse/expand */}
              <button type="button" onClick={() => toggleDay(day.date)}
                className={`w-full flex items-center justify-between gap-3 text-left group
                            ${isCollapsed ? 'px-3 py-2' : ''}`}>
                <div className="flex items-center gap-2 flex-wrap">
                  {isCollapsed ? <ChevronRight className="w-3.5 h-3.5 text-gray-500 group-hover:text-brand-400" />
                    : <ChevronDown className="w-4 h-4 text-gray-500 group-hover:text-brand-400" />}
                  <Calendar className={`w-3.5 h-3.5 ${isToday ? 'text-brand-400' : 'text-gray-500'}`} />
                  <h3 className={`font-semibold text-white ${isCollapsed ? 'text-[13px]' : ''}`}>
                    {isToday ? 'Today' : day.date}
                    {isToday && <span className="ml-2 text-xs text-gray-500">({day.date})</span>}
                  </h3>
                  <span className="text-[11px] text-gray-500 ml-1">
                    {orders.length} order{orders.length !== 1 ? 's' : ''}
                    {completedOrders.length !== orders.length && ` · ${completedOrders.length} filled`}
                  </span>
                </div>
                {/* Compact day summary visible even when collapsed */}
                {summary.filledCount > 0 && (
                  <div className="flex items-center gap-3 text-xs">
                    <span className={`inline-flex items-center gap-1 mono font-bold ${summary.pnl >= 0 ? 'text-green-400' : 'text-red-400'}`}>
                      {summary.pnl >= 0 ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />}
                      {summary.pnl >= 0 ? '+' : ''}₹{summary.pnl.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </span>
                    <span className="text-gray-500">· {summary.filledCount} filled</span>
                  </div>
                )}
              </button>

              {/* Day P&L Summary — hidden when collapsed */}
              {!isCollapsed && summary.filledCount > 0 && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div className="bg-surface-2 rounded-lg px-4 py-2.5">
                    <p className="text-[11px] text-gray-500 uppercase tracking-wide mb-0.5">Buy Value</p>
                    <div className="flex items-center gap-1">
                      <ArrowUpCircle className="w-3.5 h-3.5 text-blue-400" />
                      <span className="text-sm font-semibold text-blue-400 mono">₹{summary.totalBuyValue.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                    </div>
                    <p className="text-[10px] text-gray-600 mt-0.5">{summary.totalBuyQty} qty bought</p>
                  </div>
                  <div className="bg-surface-2 rounded-lg px-4 py-2.5">
                    <p className="text-[11px] text-gray-500 uppercase tracking-wide mb-0.5">Sell Value</p>
                    <div className="flex items-center gap-1">
                      <ArrowDownCircle className="w-3.5 h-3.5 text-orange-400" />
                      <span className="text-sm font-semibold text-orange-400 mono">₹{summary.totalSellValue.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                    </div>
                    <p className="text-[10px] text-gray-600 mt-0.5">{summary.totalSellQty} qty sold</p>
                  </div>
                  <div className="bg-surface-2 rounded-lg px-4 py-2.5">
                    <p className="text-[11px] text-gray-500 uppercase tracking-wide mb-0.5">Day P&L</p>
                    <div className="flex items-center gap-1">
                      {summary.pnl >= 0
                        ? <TrendingUp className="w-3.5 h-3.5 text-green-400" />
                        : <TrendingDown className="w-3.5 h-3.5 text-red-400" />}
                      <span className={`text-sm font-semibold mono ${summary.pnl >= 0 ? 'text-green-400' : 'text-red-400'}`}>
                        {summary.pnl >= 0 ? '+' : ''}₹{summary.pnl.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </span>
                    </div>
                    <p className="text-[10px] text-gray-600 mt-0.5">
                      Realized · {summary.filledCount} filled
                      {summary.openQty > 0 && (
                        <span className="text-yellow-500/80"> · {summary.openQty} open</span>
                      )}
                    </p>
                  </div>
                  <div className="bg-surface-2 rounded-lg px-4 py-2.5">
                    <p className="text-[11px] text-gray-500 uppercase tracking-wide mb-0.5">Total Traded</p>
                    <div className="flex items-center gap-1">
                      <IndianRupee className="w-3.5 h-3.5 text-gray-400" />
                      <span className="text-sm font-semibold text-white mono">₹{summary.totalTraded.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                    </div>
                    <p className="text-[10px] text-gray-600 mt-0.5">Invested value</p>
                  </div>
                </div>
              )}

              {/* Orders table — collapsed with the day */}
              {!isCollapsed && (
              <div className="overflow-x-auto">
                <table className="w-full">
                  <thead>
                    <tr className="border-b border-surface-3">
                      <th className="text-left text-xs text-gray-500 font-medium uppercase tracking-wide px-5 py-3">Time</th>
                      <th className="text-left text-xs text-gray-500 font-medium uppercase tracking-wide px-5 py-3">Symbol</th>
                      <th className="text-center text-xs text-gray-500 font-medium uppercase tracking-wide px-5 py-3">Strategy</th>
                      <th className="text-center text-xs text-gray-500 font-medium uppercase tracking-wide px-5 py-3">Side</th>
                      <th className="text-right text-xs text-gray-500 font-medium uppercase tracking-wide px-5 py-3">Qty</th>
                      <th className="text-right text-xs text-gray-500 font-medium uppercase tracking-wide px-5 py-3">Price</th>
                      <th className="text-center text-xs text-gray-500 font-medium uppercase tracking-wide px-5 py-3">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visible.map((o, i) => {
                      const time = o.time ? String(o.time) : '—';
                      const isBuy = o.transaction_type === 'BUY';
                      const displayPrice = o.average_price || o.price || 0;
                      const strat = getStrategyLabel(o.tag);

                      return (
                        <tr key={i} className="border-b border-surface-3/50 hover:bg-surface-2 transition-colors">
                          <td className="px-5 py-3 text-sm text-gray-400 mono">{time}</td>
                          <td className="px-5 py-3">
                            <span className="font-medium text-white">{o.tradingsymbol}</span>
                          </td>
                          <td className="px-5 py-3 text-center">
                            <span className={`px-2 py-0.5 rounded text-xs font-medium ${strategyBadge(strat)}`}>
                              {strat}
                            </span>
                          </td>
                          <td className="px-5 py-3 text-center">
                            <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium ${
                              isBuy ? 'bg-blue-600/20 text-blue-400' : 'bg-orange-600/20 text-orange-400'
                            }`}>
                              {isBuy
                                ? <ArrowUpCircle className="w-3 h-3" />
                                : <ArrowDownCircle className="w-3 h-3" />
                              }
                              {o.transaction_type}
                            </span>
                          </td>
                          <td className="px-5 py-3 text-right mono text-gray-300">{o.quantity}</td>
                          <td className="px-5 py-3 text-right mono text-white">₹{displayPrice?.toFixed(2)}</td>
                          <td className="px-5 py-3 text-center">
                            <span className={`px-2.5 py-0.5 rounded text-xs font-semibold ${statusBadge(o.status)}`}>
                              {o.status}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              )}
            </div>
          );
        })
      )}
    </div>
  );
}
