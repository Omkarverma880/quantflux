"""
Footprint — APPROXIMATED per-minute buy / sell delta from stored OHLCV.

We do not store tick-level order flow, so a true footprint (bid/ask execution per
price level) is not possible with the current store. This module computes an honest
proxy using a position-weighted volume split:

    frac_up  = (close - low) / (high - low)     bar closed near the high → net buying
    buy_vol  = volume * frac_up
    sell_vol = volume * (1 - frac_up)
    delta    = buy_vol - sell_vol
    CVD      = cumulative delta over the day

A ``delta_stack`` flag fires when 3 same-sign deltas run in a row (buy_stack_3 /
sell_stack_3). A ``trapped`` flag fires when a strong-buy candle is immediately
followed by a close below the previous close (and mirror for sells) — the pattern the
Cipher footprint calls "trapped buyers".

Every caller display MUST label the output "approximated from OHLCV" so nobody
mistakes it for true footprint.
"""
from __future__ import annotations

from datetime import date
from typing import Optional

import pandas as pd

from research.market_store import store as MS


def day(index: str, trading_date: date, interval_min: int = 1) -> dict:
    """One day's approximated footprint for the index."""
    index = index.upper()
    df = MS.read("spot", index, trading_date.isoformat(), trading_date.isoformat(),
                 ["timestamp", "open", "high", "low", "close", "volume"])
    if df.empty:
        return {"index": index, "available": False,
                "message": f"no spot OHLCV stored for {index} on {trading_date}",
                "trading_date": trading_date.isoformat(), "bars": []}
    df["ts"] = pd.to_datetime(df["timestamp"])
    df = df.sort_values("ts").reset_index(drop=True)
    if interval_min > 1:
        df = df.set_index("ts").resample(f"{int(interval_min)}min").agg({
            "open": "first", "high": "max", "low": "min", "close": "last", "volume": "sum",
        }).dropna(subset=["open", "high", "low", "close"]).reset_index()

    bars: list[dict] = []
    cvd = 0.0
    last_delta_sign = 0
    run = 0
    for i, r in df.iterrows():
        O, H, L, C, V = float(r["open"]), float(r["high"]), float(r["low"]), float(r["close"]), float(r.get("volume") or 0)
        rng = max(H - L, 1e-9)
        frac_up = max(0.0, min(1.0, (C - L) / rng))
        buy = V * frac_up
        sell = V * (1.0 - frac_up)
        delta = buy - sell
        cvd += delta
        sign = 1 if delta > 0 else (-1 if delta < 0 else 0)
        if sign != 0 and sign == last_delta_sign:
            run += 1
        else:
            run = 1 if sign != 0 else 0
        last_delta_sign = sign
        stack = None
        if run >= 3:
            stack = "buy_stack_x3" if sign > 0 else "sell_stack_x3"
        trapped = None
        if i > 0:
            prev = bars[-1]
            if prev.get("delta", 0) > 0 and C < prev["c"] and delta < 0:
                trapped = "trapped_buyers"
            if prev.get("delta", 0) < 0 and C > prev["c"] and delta > 0:
                trapped = "trapped_sellers"
        bars.append({
            "ts": r["ts"].isoformat(),
            "minute": int(r["ts"].hour) * 60 + int(r["ts"].minute),
            "o": O, "h": H, "l": L, "c": C, "v": V,
            "buy": round(buy, 2), "sell": round(sell, 2), "delta": round(delta, 2),
            "cvd": round(cvd, 2), "stack": stack, "trapped": trapped,
        })
    totals = {
        "volume": sum(b["v"] for b in bars),
        "buy_vol": round(sum(b["buy"] for b in bars), 2),
        "sell_vol": round(sum(b["sell"] for b in bars), 2),
        "net_delta": round(sum(b["delta"] for b in bars), 2),
        "cvd_close": bars[-1]["cvd"] if bars else 0,
    }
    pos_delta = sum(b["delta"] for b in bars if b["delta"] > 0)
    neg_delta = sum(b["delta"] for b in bars if b["delta"] < 0)
    imbalance = None
    if pos_delta + (-neg_delta) > 0:
        imbalance = round(100.0 * pos_delta / (pos_delta + (-neg_delta)), 1)
    return {
        "index": index, "available": True,
        "trading_date": trading_date.isoformat(), "interval_min": int(interval_min),
        "bars": bars, "totals": totals, "buy_imbalance_pct": imbalance,
        "note": ("Approximated from OHLCV — buy / sell volume is split by the close's "
                 "position inside each bar's range. This is a proxy, not true "
                 "order-flow footprint, because tick-level trades are not stored."),
    }
