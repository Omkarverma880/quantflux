"""
Historical pattern scanner — "what happened next".

Given a condition over daily bars, walk 5 years of market_store spot data and
report the next-day outcome distribution.

A rule is a dict with these keys (all optional, ALL that are set must be true):
    broke_n_day_box_down     int  — today broke the low of the last N days
    broke_n_day_box_up       int
    close_near_low_pct       float  — close within X% of day low
    close_near_high_pct      float
    gap_down_pct             float  — open gap down by at least X%
    gap_up_pct               float
    rsi_below                float
    rsi_above                float
    red_candle               bool

Returns:
    {matches: int, scanned: int,
     outcomes: {next_broke_low_pct, next_broke_high_pct,
                next_higher_close_pct, median_next_pct},
     samples: [{date, close, next_date, next_close, next_pct, next_broke_low, next_broke_high}, ...]}
"""
from __future__ import annotations

from datetime import date, timedelta
from typing import Optional

import pandas as pd


def _rsi(close: pd.Series, period: int = 14) -> pd.Series:
    delta = close.diff()
    gain = delta.clip(lower=0).ewm(alpha=1 / period, adjust=False).mean()
    loss = (-delta.clip(upper=0)).ewm(alpha=1 / period, adjust=False).mean()
    rs = gain / loss.replace(0, 1e-12)
    return 100 - (100 / (1 + rs))


def _daily(index: str, years: int) -> pd.DataFrame:
    """Daily OHLC from 1-min spot bars in market_store."""
    try:
        from research.market_store import store as MS
    except Exception:
        return pd.DataFrame()
    end = date.today()
    start = date(end.year - years, end.month, end.day)
    try:
        d = MS.read("spot", index, start.isoformat(), end.isoformat(),
                    columns=["timestamp", "open", "high", "low", "close"])
    except Exception:
        return pd.DataFrame()
    if d is None or d.empty:
        return pd.DataFrame()
    d = d.copy()
    d["ts"] = pd.to_datetime(d["timestamp"])
    d["date"] = d["ts"].dt.date
    agg = (d.groupby("date")
             .agg(open=("open", "first"), high=("high", "max"),
                  low=("low", "min"),  close=("close", "last"))
             .reset_index().sort_values("date"))
    agg["close"] = agg["close"].astype(float)
    agg["rsi14"] = _rsi(agg["close"], 14)
    return agg


def _matches(row: pd.Series, prev: pd.DataFrame, rule: dict) -> bool:
    try:
        if rule.get("broke_n_day_box_down"):
            n = int(rule["broke_n_day_box_down"])
            if len(prev) < n:
                return False
            if row["low"] >= prev["low"].tail(n).min():
                return False
        if rule.get("broke_n_day_box_up"):
            n = int(rule["broke_n_day_box_up"])
            if len(prev) < n:
                return False
            if row["high"] <= prev["high"].tail(n).max():
                return False
        if rule.get("close_near_low_pct"):
            band = float(rule["close_near_low_pct"]) / 100.0
            rng = row["high"] - row["low"]
            if rng <= 0:
                return False
            if (row["close"] - row["low"]) / rng > band:
                return False
        if rule.get("close_near_high_pct"):
            band = float(rule["close_near_high_pct"]) / 100.0
            rng = row["high"] - row["low"]
            if rng <= 0:
                return False
            if (row["high"] - row["close"]) / rng > band:
                return False
        if rule.get("gap_down_pct") and len(prev):
            gap = (row["open"] - prev["close"].iloc[-1]) / prev["close"].iloc[-1] * 100.0
            if gap > -float(rule["gap_down_pct"]):
                return False
        if rule.get("gap_up_pct") and len(prev):
            gap = (row["open"] - prev["close"].iloc[-1]) / prev["close"].iloc[-1] * 100.0
            if gap < float(rule["gap_up_pct"]):
                return False
        if "rsi_below" in rule and pd.notna(row.get("rsi14")):
            if row["rsi14"] >= float(rule["rsi_below"]):
                return False
        if "rsi_above" in rule and pd.notna(row.get("rsi14")):
            if row["rsi14"] <= float(rule["rsi_above"]):
                return False
        if rule.get("red_candle"):
            if row["close"] >= row["open"]:
                return False
    except Exception:
        return False
    return True


def run(index: str, rule: dict, years: int = 5, limit: int = 60) -> dict:
    df = _daily(index, years)
    if df.empty:
        return {"matches": 0, "scanned": 0, "outcomes": {}, "samples": [],
                "note": "No daily history in market_store for this index"}
    matches = []
    for i in range(1, len(df) - 1):
        prev = df.iloc[:i]
        row = df.iloc[i]
        if not _matches(row, prev, rule):
            continue
        nxt = df.iloc[i + 1]
        move_pct = (nxt["close"] - row["close"]) / row["close"] * 100.0
        matches.append({
            "date": str(row["date"]),
            "close": float(row["close"]),
            "next_date": str(nxt["date"]),
            "next_close": float(nxt["close"]),
            "next_pct": round(float(move_pct), 2),
            "next_broke_low": bool(nxt["low"] < row["low"]),
            "next_broke_high": bool(nxt["high"] > row["high"]),
        })
    if not matches:
        return {"matches": 0, "scanned": int(len(df)), "outcomes": {},
                "samples": [], "note": "No past day matched this condition"}
    nb_low = sum(1 for m in matches if m["next_broke_low"])
    nb_high = sum(1 for m in matches if m["next_broke_high"])
    higher_close = sum(1 for m in matches if m["next_pct"] > 0)
    import statistics
    median_pct = round(statistics.median(m["next_pct"] for m in matches), 2)
    return {
        "matches": len(matches), "scanned": int(len(df)),
        "outcomes": {
            "next_broke_low_pct":  round(100.0 * nb_low  / len(matches), 1),
            "next_broke_high_pct": round(100.0 * nb_high / len(matches), 1),
            "next_higher_close_pct": round(100.0 * higher_close / len(matches), 1),
            "median_next_pct": median_pct,
        },
        "samples": matches[-limit:],
    }
