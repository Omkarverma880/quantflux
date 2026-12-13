"""
Anchored VWAP backtest.

For each session we compute:
    AVWAP[t] = sum(price * volume) / sum(volume) for every candle AT or AFTER the
               anchor candle (default: yesterday 13:00 IST), running cumulatively.

Trading rules (all configurable):
    LONG  on the first bar whose close is >= AVWAP * (1 + threshold/10000)
    SHORT on the first bar whose close is <= AVWAP * (1 - threshold/10000)
    Exit on: SL (pts) / TGT (pts) / max_hold_mins / session EOD

Price source is stored INDEX OHLCV from market_store (kind='spot'). Volume is
the index candle's reported volume (NIFTY spot has true volume; some indices
may have zero volume, in which case AVWAP falls back to typical price only).

Pure-read module. No DB tables, no background loop, no broker path.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta
from typing import Optional

import pandas as pd

from core.logger import get_logger
from research.market_store import store as MS

logger = get_logger("research.anchored_vwap")

SESSION_OPEN = 9 * 60 + 15
SESSION_CLOSE = 15 * 60 + 30


@dataclass
class Config:
    start: str
    end: str
    index: str = "NIFTY"
    anchor_hour: int = 13
    anchor_minute: int = 0
    # entry threshold in basis points (10000 = 100%). 5 bps default ≈ 0.05% break
    entry_threshold_bps: float = 5.0
    direction: str = "both"          # long | short | both
    stop_pts: float = 40.0
    target_pts: float = 80.0
    max_hold_mins: int = 90
    entry_from: int = 9 * 60 + 20    # don't trade the first 5 minutes
    entry_cutoff: int = 15 * 60       # last entry at 15:00
    squareoff: int = 15 * 60 + 20     # force EOD exit at 15:20
    max_trades_per_day: int = 2
    cost_pts: float = 1.0             # brokerage + slippage proxy, in index points
    slippage_pts: float = 0.5


def _load_spot(index: str, start: str, end: str) -> pd.DataFrame:
    df = MS.read("spot", index, start, end,
                 ["timestamp", "open", "high", "low", "close", "volume"])
    if df.empty:
        return df
    df["ts"] = pd.to_datetime(df["timestamp"])
    df["date"] = df["ts"].dt.date
    df["minute"] = df["ts"].dt.hour * 60 + df["ts"].dt.minute
    return df.sort_values("ts").reset_index(drop=True)


def _avwap(sub: pd.DataFrame, from_minute: int) -> pd.Series:
    """Return the per-bar AVWAP series over ``sub`` (one trading day) starting
    the accumulation at ``from_minute``. Rows before the anchor get NaN.
    """
    tp = (sub["high"] + sub["low"] + sub["close"]) / 3.0
    vol = sub["volume"].astype(float).fillna(0.0)
    # If every volume is zero (some indices), fall back to a simple cumulative
    # mean of typical price so the line is still defined.
    if vol.sum() == 0:
        mask = sub["minute"] >= from_minute
        tp_sel = tp.where(mask)
        cum_count = mask.cumsum()
        cum_tp = tp_sel.cumsum()
        return (cum_tp / cum_count).where(mask)
    mask = sub["minute"] >= from_minute
    pv = (tp * vol).where(mask, 0.0)
    v = vol.where(mask, 0.0)
    cum_pv = pv.cumsum()
    cum_v = v.cumsum().replace(0, pd.NA)
    return (cum_pv / cum_v).astype(float).where(mask)


def _anchor_price(df: pd.DataFrame, day: date, hour: int, minute: int) -> Optional[dict]:
    """Returns the anchor candle for the anchor DAY (which is 'yesterday' from
    the caller's perspective)."""
    sub = df[df["date"] == day]
    if sub.empty:
        return None
    m_target = hour * 60 + minute
    cand = sub[sub["minute"] >= m_target].head(1)
    if cand.empty:
        cand = sub.tail(1)      # if we never reached the anchor minute, use last bar of that day
    r = cand.iloc[0]
    return {"time": r["ts"].strftime("%H:%M"), "close": float(r["close"]),
            "high": float(r["high"]), "low": float(r["low"])}


def _simulate_day(df_day: pd.DataFrame, avwap: pd.Series, cfg: Config) -> list[dict]:
    """Walk the trading day; open trades, manage exits. Returns closed trades."""
    trades: list[dict] = []
    open_trade: Optional[dict] = None
    taken_today = 0
    close_series = df_day["close"].tolist()
    high_series = df_day["high"].tolist()
    low_series = df_day["low"].tolist()
    minutes = df_day["minute"].tolist()
    times = df_day["ts"].tolist()
    avw = avwap.tolist()

    def _open(side: str, i: int) -> dict:
        entry = float(close_series[i])
        # entry fill = next bar's open approximated via this bar's close + slippage
        if side == "LONG":
            entry_px = entry + cfg.slippage_pts
        else:
            entry_px = entry - cfg.slippage_pts
        return {"side": side, "entry_i": i, "entry_time": times[i],
                "entry_minute": minutes[i], "entry": round(entry_px, 2),
                "avwap_at_entry": round(float(avw[i] or 0), 2)}

    def _close(tr: dict, i: int, reason: str, price: float) -> dict:
        if tr["side"] == "LONG":
            gross = price - tr["entry"]
        else:
            gross = tr["entry"] - price
        costs = cfg.cost_pts + cfg.slippage_pts
        net = gross - costs
        return {**tr, "exit_i": i, "exit_time": times[i], "exit_minute": minutes[i],
                "exit": round(price, 2), "reason": reason,
                "gross_pts": round(gross, 2), "costs_pts": round(costs, 2),
                "net_pts": round(net, 2),
                "held_mins": max(0, int(minutes[i] - tr["entry_minute"])),
                "result": "WIN" if net > 0 else ("LOSS" if net < 0 else "BREAKEVEN")}

    for i in range(len(df_day)):
        m = int(minutes[i])
        close_px = float(close_series[i])

        # ── manage any open trade first
        if open_trade is not None:
            # mandatory EOD
            if m >= cfg.squareoff:
                trades.append(_close(open_trade, i, "EOD", close_px))
                open_trade = None
                continue
            # SL / TGT touched intra-bar
            if open_trade["side"] == "LONG":
                if float(low_series[i]) <= open_trade["entry"] - cfg.stop_pts:
                    trades.append(_close(open_trade, i, "STOP",
                                         open_trade["entry"] - cfg.stop_pts))
                    open_trade = None; continue
                if float(high_series[i]) >= open_trade["entry"] + cfg.target_pts:
                    trades.append(_close(open_trade, i, "TARGET",
                                         open_trade["entry"] + cfg.target_pts))
                    open_trade = None; continue
            else:  # SHORT
                if float(high_series[i]) >= open_trade["entry"] + cfg.stop_pts:
                    trades.append(_close(open_trade, i, "STOP",
                                         open_trade["entry"] + cfg.stop_pts))
                    open_trade = None; continue
                if float(low_series[i]) <= open_trade["entry"] - cfg.target_pts:
                    trades.append(_close(open_trade, i, "TARGET",
                                         open_trade["entry"] - cfg.target_pts))
                    open_trade = None; continue
            # max hold
            if m - open_trade["entry_minute"] >= cfg.max_hold_mins:
                trades.append(_close(open_trade, i, "MAX_HOLD", close_px))
                open_trade = None; continue

        if open_trade is not None:
            continue
        if taken_today >= cfg.max_trades_per_day:
            continue
        if not (cfg.entry_from <= m <= cfg.entry_cutoff):
            continue

        v = avw[i]
        if v is None or (isinstance(v, float) and v != v):     # NaN
            continue

        # entry: close vs AVWAP by threshold
        thr = float(v) * (cfg.entry_threshold_bps / 10000.0)
        if cfg.direction in ("both", "long") and close_px >= float(v) + thr:
            open_trade = _open("LONG", i)
            taken_today += 1
            continue
        if cfg.direction in ("both", "short") and close_px <= float(v) - thr:
            open_trade = _open("SHORT", i)
            taken_today += 1
            continue

    # session ran out while a trade was open — mark as still-open (shouldn't happen with squareoff)
    if open_trade is not None:
        trades.append({**open_trade, "exit_i": None, "exit_time": None,
                       "exit": None, "reason": "STILL_OPEN", "gross_pts": None,
                       "costs_pts": None, "net_pts": None, "result": None,
                       "held_mins": None, "exit_minute": None})
    return trades


def _trading_days(df: pd.DataFrame, start: date, end: date) -> list[date]:
    days = sorted({d for d in df["date"].unique() if start <= d <= end})
    return days


def run(cfg: Config) -> dict:
    """Run the anchored-VWAP backtest over [start, end]. Returns summary + ledger."""
    try:
        start_d = date.fromisoformat(cfg.start)
        end_d = date.fromisoformat(cfg.end)
    except Exception:
        return {"status": "error", "message": "invalid date range"}
    if start_d > end_d:
        return {"status": "error", "message": "start date is after end date"}
    if cfg.direction not in ("long", "short", "both"):
        return {"status": "error", "message": "direction must be long, short or both"}
    # pad one day to pick up yesterday 1pm for the start date too
    pad_start = (start_d - timedelta(days=5)).isoformat()
    df = _load_spot(cfg.index.upper(), pad_start, cfg.end)
    if df.empty:
        return {"status": "error",
                "message": f"no stored spot OHLC for {cfg.index.upper()} in that range"}

    sessions = _trading_days(df, start_d, end_d)
    if not sessions:
        return {"status": "error", "message": "no trading sessions in the window"}

    all_trades: list[dict] = []
    per_day: list[dict] = []
    for d in sessions:
        yest_idx = sessions.index(d) - 1
        # 'yesterday' per the AVWAP anchor is the previous session with data
        # (fall back to the nearest earlier date present in df when sessions
        # doesn't carry yesterday)
        yest = sessions[yest_idx] if yest_idx >= 0 else None
        if yest is None:
            # first day — look across all dates in df for the day before d
            prior = [x for x in df["date"].unique() if x < d]
            if not prior:
                continue
            yest = max(prior)
        # anchor info
        anc = _anchor_price(df, yest, cfg.anchor_hour, cfg.anchor_minute)
        if anc is None:
            continue
        # build today's df joined with anchor-day for AVWAP continuation
        anc_sub = df[(df["date"] == yest) & (df["minute"] >= cfg.anchor_hour * 60 + cfg.anchor_minute)]
        today_sub = df[df["date"] == d]
        if today_sub.empty:
            continue
        joined = pd.concat([anc_sub, today_sub], ignore_index=True).reset_index(drop=True)
        avwap_all = _avwap(joined, cfg.anchor_hour * 60 + cfg.anchor_minute if len(anc_sub) else 0)
        # restrict to today's bars for simulation
        today_mask = joined["date"] == d
        today_df = joined[today_mask].reset_index(drop=True)
        today_avwap = avwap_all[today_mask].reset_index(drop=True)
        trades = _simulate_day(today_df, today_avwap, cfg)
        for t in trades:
            t["date"] = d.isoformat()
            t["anchor_time"] = anc["time"]
            t["anchor_close"] = anc["close"]
            # serialize times
            if isinstance(t.get("entry_time"), pd.Timestamp):
                t["entry_time"] = t["entry_time"].strftime("%H:%M:%S")
            if isinstance(t.get("exit_time"), pd.Timestamp):
                t["exit_time"] = t["exit_time"].strftime("%H:%M:%S")
            for k in ("entry_i", "exit_i"):
                t.pop(k, None)
        day_net = sum(t.get("net_pts") or 0 for t in trades)
        per_day.append({"date": d.isoformat(), "trades": len(trades),
                        "net_pts": round(day_net, 2),
                        "anchor_time": anc["time"],
                        "anchor_close": anc["close"]})
        all_trades.extend(trades)

    if not all_trades:
        return {"status": "ok", "summary": {"trades": 0}, "trades": [], "per_day": per_day,
                "config": _cfg_dict(cfg)}

    nets = [t.get("net_pts") or 0 for t in all_trades]
    wins = [n for n in nets if n > 0]
    losses = [n for n in nets if n < 0]
    cum = 0.0
    equity = []
    peak = 0.0
    dd = 0.0
    for t in all_trades:
        cum += (t.get("net_pts") or 0)
        peak = max(peak, cum)
        dd = min(dd, cum - peak)
        equity.append({"i": len(equity) + 1, "date": t["date"], "net": t.get("net_pts"),
                       "cum": round(cum, 2)})
    summary = {
        "trades": len(all_trades),
        "wins": len(wins),
        "losses": len(losses),
        "win_rate": round(100.0 * len(wins) / len(all_trades), 1) if all_trades else 0.0,
        "net_pts": round(sum(nets), 2),
        "avg_pts": round(sum(nets) / len(nets), 2) if nets else 0.0,
        "avg_win": round(sum(wins) / len(wins), 2) if wins else 0.0,
        "avg_loss": round(sum(losses) / len(losses), 2) if losses else 0.0,
        "best": round(max(nets), 2),
        "worst": round(min(nets), 2),
        "profit_factor": round(sum(wins) / abs(sum(losses)), 2) if losses and sum(losses) < 0 else None,
        "max_drawdown": round(dd, 2),
        "sessions_simulated": len(per_day),
        "sessions_with_trades": sum(1 for d in per_day if d["trades"] > 0),
    }
    return {"status": "ok", "summary": summary, "trades": all_trades,
            "per_day": per_day, "equity": equity, "config": _cfg_dict(cfg)}


def _cfg_dict(c: Config) -> dict:
    return {
        "start": c.start, "end": c.end, "index": c.index,
        "anchor_hour": c.anchor_hour, "anchor_minute": c.anchor_minute,
        "entry_threshold_bps": c.entry_threshold_bps, "direction": c.direction,
        "stop_pts": c.stop_pts, "target_pts": c.target_pts,
        "max_hold_mins": c.max_hold_mins, "entry_from": c.entry_from,
        "entry_cutoff": c.entry_cutoff, "squareoff": c.squareoff,
        "max_trades_per_day": c.max_trades_per_day,
        "cost_pts": c.cost_pts, "slippage_pts": c.slippage_pts,
    }


def meta() -> dict:
    """What this strategy offers the UI — indices, defaults, store coverage."""
    out = {"indices": ["NIFTY", "SENSEX", "BANKNIFTY"], "defaults": _cfg_dict(Config(start="", end=""))}
    try:
        s = MS.summary() or {}
        by = ((s.get("spot") or {}).get("by_underlying") or {})
        out["coverage"] = {k: {"from": v.get("first_month"), "to": v.get("last_month")}
                           for k, v in by.items()}
    except Exception:
        out["coverage"] = {}
    return out
