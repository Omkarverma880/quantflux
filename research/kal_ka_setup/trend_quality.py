"""
Trend-Quality score — is today trending or chopping?

Combines three signals into a 0-100 score:

  * Body ratio          avg(body / range) across today's 5-min bars
                        > 0.6 = bodies dominate → trending
                        < 0.4 = wicks dominate  → chop
  * Close efficiency    |close - open| / sum(|close - open|) over the day
                        close to 1.0 = straight run; close to 0 = round-trip
  * Range usage         today's range vs the 20-day ATR
                        > 1.3 = elevated; < 0.5 = compression

A verdict of "chop" is used by the recommender as a blocker so weak chop-day
entries don't get labeled ARMED.
"""
from __future__ import annotations

from datetime import date, timedelta
from typing import Optional

try:
    import pandas as pd
except Exception:   # pragma: no cover
    pd = None


def build(index: str, today: date, broker=None) -> dict:
    if pd is None:
        return {"ok": False, "why": "pandas not available"}
    try:
        from research.market_store import store as MS
        intra = MS.read("spot", index, today.isoformat(), today.isoformat(),
                        columns=["timestamp", "open", "high", "low", "close"])
    except Exception as exc:
        return {"ok": False, "why": f"intraday fetch failed: {exc}"[:200]}
    # Broker fallback — matches intraday.py behaviour: when today's bars
    # aren't in market_store yet, pull them from Zerodha so the card isn't
    # empty mid-session.
    if (intra is None or intra.empty) and broker is not None:
        from research.kal_ka_setup.intraday import _broker_minute_bars_today
        intra = _broker_minute_bars_today(broker, index, today)
    if intra is None or (hasattr(intra, "empty") and intra.empty) or len(intra) == 0:
        return {"ok": False, "why": "no intraday bars"}
    intra = intra.copy()
    intra["ts"] = pd.to_datetime(intra["timestamp"])
    intra = intra.sort_values("ts").reset_index(drop=True)
    intra["m"] = intra["ts"].dt.hour * 60 + intra["ts"].dt.minute
    bucket = (intra["m"] // 5) * 5
    intra["bucket"] = bucket
    bars = (intra.groupby("bucket")
                 .agg(open=("open", "first"), high=("high", "max"),
                      low=("low", "min"), close=("close", "last"))
                 .reset_index())
    if bars.empty:
        return {"ok": False, "why": "no aggregated bars"}

    bodies = (bars["close"] - bars["open"]).abs()
    ranges = (bars["high"] - bars["low"]).clip(lower=0.01)
    body_ratio = float((bodies / ranges).mean())

    sum_abs = float(bodies.sum())
    net_move = abs(float(bars["close"].iloc[-1] - bars["open"].iloc[0]))
    close_eff = (net_move / sum_abs) if sum_abs > 0 else 0.0

    # 20-day ATR
    try:
        daily = MS.read("spot", index,
                        (today - timedelta(days=45)).isoformat(),
                        today.isoformat(),
                        columns=["timestamp", "open", "high", "low", "close"])
        daily = daily.copy()
        daily["ts"] = pd.to_datetime(daily["timestamp"])
        daily["date"] = daily["ts"].dt.date
        agg = (daily.groupby("date")
                    .agg(high=("high", "max"), low=("low", "min"),
                         close=("close", "last"))
                    .reset_index().sort_values("date"))
        agg["prev_close"] = agg["close"].shift(1)
        agg["tr"] = agg[["high", "low", "prev_close"]].apply(
            lambda r: max(r["high"] - r["low"],
                           abs(r["high"] - (r["prev_close"] or r["low"])),
                           abs(r["low"]  - (r["prev_close"] or r["high"]))), axis=1)
        atr20 = float(agg["tr"].tail(20).mean())
    except Exception:
        atr20 = None

    today_range = float(bars["high"].max() - bars["low"].min())
    range_usage = (today_range / atr20) if (atr20 and atr20 > 0) else None

    # ── scoring (0-100) ──
    score = 50
    factors = []
    if body_ratio >= 0.6:      score += 20; factors.append(f"body {int(body_ratio*100)}%")
    elif body_ratio <= 0.4:    score -= 20; factors.append(f"body {int(body_ratio*100)}% (wicks dominate)")
    else:                      factors.append(f"body {int(body_ratio*100)}%")

    if close_eff >= 0.6:       score += 15; factors.append(f"efficiency {int(close_eff*100)}%")
    elif close_eff <= 0.3:     score -= 15; factors.append(f"efficiency {int(close_eff*100)}% (round-trip)")
    else:                      factors.append(f"efficiency {int(close_eff*100)}%")

    if range_usage is not None:
        if range_usage >= 1.3: score += 10; factors.append(f"range {int(range_usage*100)}% of ATR")
        elif range_usage <= 0.5: score -= 10; factors.append(f"range {int(range_usage*100)}% of ATR (compression)")
        else:                    factors.append(f"range {int(range_usage*100)}% of ATR")

    score = max(0, min(100, int(round(score))))
    if score >= 65:   verdict = "trending"
    elif score <= 40: verdict = "chop"
    else:             verdict = "mixed"

    return {"ok": True, "score": score, "verdict": verdict,
            "body_ratio": round(body_ratio, 3),
            "close_efficiency": round(close_eff, 3),
            "range_usage": round(range_usage, 2) if range_usage is not None else None,
            "atr20": round(atr20, 2) if atr20 else None,
            "today_range": round(today_range, 2),
            "factors": factors}
