"""
Candlestick + simple chart-pattern scanner on stored spot OHLC.

Reads from ``market_store`` (kind='spot'). Returns a scan summary (counts per pattern)
and the specific bars each pattern fires on, so the UI can show both the headline
tally and the strongest recent hits.

Pattern rules are the standard definitions:
  Doji              |close - open| <= 10% of range
  Marubozu          wick each side <= 5% of range
  Hammer            lower wick >= 2 x body, upper wick <= body, bullish context
  Inverted Hammer   upper wick >= 2 x body, lower wick <= body, bullish context
  Hanging Man       hammer shape AT a swing high
  Shooting Star     inverted-hammer shape AT a swing high
  Bullish Engulfing red bar then green bar whose body fully covers the previous body
  Bearish Engulfing green bar then red bar whose body fully covers the previous body
  Morning Star      down bar, small-body bar (gap down OK), strong up bar (closes > 50%
                    of first bar's body)
  Evening Star      up bar, small-body bar, strong down bar (closes < 50% of first
                    bar's body)

Chart patterns are light-touch:
  Double Top        two local highs within 0.3% of each other, separated by >= 3 bars
  Double Bottom     mirror
  Rectangle         last 10 bars inside a band whose high/low are <= 0.8% apart

Everything is pure Python + pandas. No new DB table, no new model.
"""
from __future__ import annotations

from datetime import date, timedelta
from typing import Optional

import pandas as pd

from research.market_store import store as MS

CANDLE_PATTERNS = (
    "doji", "hammer", "inverted_hammer", "hanging_man", "shooting_star",
    "bullish_engulfing", "bearish_engulfing", "morning_star", "evening_star",
    "marubozu",
)
CHART_PATTERNS = ("double_top", "double_bottom", "rectangle")
PATTERN_LABELS = {
    "doji": "Doji", "hammer": "Hammer", "inverted_hammer": "Inverted Hammer",
    "hanging_man": "Hanging Man", "shooting_star": "Shooting Star",
    "bullish_engulfing": "Bullish Engulfing", "bearish_engulfing": "Bearish Engulfing",
    "morning_star": "Morning Star", "evening_star": "Evening Star", "marubozu": "Marubozu",
    "double_top": "Double Top", "double_bottom": "Double Bottom", "rectangle": "Rectangle",
}
PATTERN_TONE = {
    "doji": "neutral", "hammer": "bullish", "inverted_hammer": "bullish",
    "hanging_man": "bearish", "shooting_star": "bearish",
    "bullish_engulfing": "bullish", "bearish_engulfing": "bearish",
    "morning_star": "bullish", "evening_star": "bearish", "marubozu": "neutral",
    "double_top": "bearish", "double_bottom": "bullish", "rectangle": "neutral",
}


def _load(index: str, start: date, end: date) -> pd.DataFrame:
    df = MS.read("spot", index, start.isoformat(), end.isoformat(),
                 ["timestamp", "open", "high", "low", "close", "volume"])
    if df.empty:
        return df
    df["ts"] = pd.to_datetime(df["timestamp"])
    df = df.sort_values("ts").reset_index(drop=True)
    return df


def _body(o, c): return abs(c - o)
def _rng(h, l): return max(h - l, 1e-9)
def _upper(o, c, h): return h - max(o, c)
def _lower(o, c, l): return min(o, c) - l
def _is_bull(o, c): return c > o
def _is_bear(o, c): return c < o


def _candles(df: pd.DataFrame) -> list[dict]:
    """Walk the frame once, tag each bar with the candlestick patterns it fires on."""
    out = []
    o = df["open"].tolist(); h = df["high"].tolist(); l = df["low"].tolist()
    c = df["close"].tolist(); ts = df["ts"].tolist()
    n = len(df)
    # swing-high/low detection: a bar strictly higher than its 2 neighbours on each side
    def swing_high(i):
        return i >= 2 and i < n - 2 and all(h[i] > h[j] for j in (i - 2, i - 1, i + 1, i + 2))
    def swing_low(i):
        return i >= 2 and i < n - 2 and all(l[i] < l[j] for j in (i - 2, i - 1, i + 1, i + 2))
    for i in range(n):
        tags: list[str] = []
        O, H, L, C = o[i], h[i], l[i], c[i]
        body = _body(O, C); rng = _rng(H, L); up = _upper(O, C, H); dn = _lower(O, C, L)
        if body <= 0.10 * rng:
            tags.append("doji")
        if up <= 0.05 * rng and dn <= 0.05 * rng and body >= 0.60 * rng:
            tags.append("marubozu")
        # hammer / inverted hammer shapes (body small, long wick)
        if body > 0 and dn >= 2 * body and up <= body and body <= 0.40 * rng:
            tags.append("hanging_man" if swing_high(i) else "hammer")
        if body > 0 and up >= 2 * body and dn <= body and body <= 0.40 * rng:
            tags.append("shooting_star" if swing_high(i) else "inverted_hammer")
        # engulfing
        if i > 0:
            O1, C1 = o[i - 1], c[i - 1]
            if _is_bear(O1, C1) and _is_bull(O, C) and O <= C1 and C >= O1 and body > _body(O1, C1):
                tags.append("bullish_engulfing")
            if _is_bull(O1, C1) and _is_bear(O, C) and O >= C1 and C <= O1 and body > _body(O1, C1):
                tags.append("bearish_engulfing")
        # morning / evening star (needs 3 bars)
        if i >= 2:
            O1, C1 = o[i - 2], c[i - 2]
            O2, C2 = o[i - 1], c[i - 1]
            mid = 0.5 * (O1 + C1)
            if _is_bear(O1, C1) and _body(O2, C2) <= 0.35 * _body(O1, C1) and _is_bull(O, C) and C > mid:
                tags.append("morning_star")
            if _is_bull(O1, C1) and _body(O2, C2) <= 0.35 * _body(O1, C1) and _is_bear(O, C) and C < mid:
                tags.append("evening_star")
        if tags:
            out.append({"ts": ts[i].isoformat(), "o": float(O), "h": float(H),
                        "l": float(L), "c": float(C), "patterns": tags})
    return out


def _chart_patterns(df: pd.DataFrame) -> list[dict]:
    """A light-touch scan on the whole frame for the three stable chart patterns."""
    out = []
    n = len(df)
    if n < 10:
        return out
    h = df["high"].tolist(); l = df["low"].tolist(); c = df["close"].tolist()
    ts = df["ts"].tolist()
    # rectangle on the most recent 12 bars
    last = min(12, n)
    hi = max(h[-last:]); lo = min(l[-last:])
    if lo > 0 and (hi - lo) / lo <= 0.008:
        out.append({"pattern": "rectangle", "from": ts[-last].isoformat(),
                    "to": ts[-1].isoformat(), "level_hi": hi, "level_lo": lo})
    # double top / bottom: scan last 60 bars
    window = min(60, n)
    sub = df.iloc[-window:].reset_index(drop=True)
    hh = sub["high"].tolist(); ll = sub["low"].tolist(); tt = sub["ts"].tolist()
    # local peaks + troughs
    peaks = [i for i in range(2, len(hh) - 2) if hh[i] > hh[i - 1] and hh[i] > hh[i + 1]
             and hh[i] >= hh[i - 2] and hh[i] >= hh[i + 2]]
    troughs = [i for i in range(2, len(ll) - 2) if ll[i] < ll[i - 1] and ll[i] < ll[i + 1]
               and ll[i] <= ll[i - 2] and ll[i] <= ll[i + 2]]
    for i in range(len(peaks) - 1):
        a, b = peaks[i], peaks[i + 1]
        if b - a >= 3 and abs(hh[a] - hh[b]) / max(hh[a], 1e-9) <= 0.003:
            out.append({"pattern": "double_top", "level": hh[a],
                        "from": tt[a].isoformat(), "to": tt[b].isoformat()})
    for i in range(len(troughs) - 1):
        a, b = troughs[i], troughs[i + 1]
        if b - a >= 3 and abs(ll[a] - ll[b]) / max(ll[a], 1e-9) <= 0.003:
            out.append({"pattern": "double_bottom", "level": ll[a],
                        "from": tt[a].isoformat(), "to": tt[b].isoformat()})
    return out


def scan(index: str, days: int = 20, interval_min: int = 15) -> dict:
    """Scan the last ``days`` session days at ``interval_min`` minute bars.

    When ``interval_min > 1`` the one-minute spot bars from market_store are resampled
    into the requested bucket (open=first, high=max, low=min, close=last, volume=sum).
    Returns both a per-pattern count and the concrete bars each pattern fired on.
    """
    index = index.upper()
    end = date.today()
    start = end - timedelta(days=max(2, days))
    df = _load(index, start, end)
    if df.empty:
        return {"index": index, "available": False, "message": "no spot OHLC in the store for this range",
                "counts": {}, "candles": [], "chart_patterns": [], "bars": 0,
                "interval_min": interval_min, "start": start.isoformat(), "end": end.isoformat()}
    if interval_min > 1:
        df = df.set_index("ts").resample(f"{int(interval_min)}min").agg({
            "open": "first", "high": "max", "low": "min", "close": "last", "volume": "sum",
        }).dropna(subset=["open", "high", "low", "close"]).reset_index()
    candles = _candles(df)
    counts: dict[str, int] = {p: 0 for p in CANDLE_PATTERNS}
    for c in candles:
        for p in c["patterns"]:
            counts[p] = counts.get(p, 0) + 1
    chart = _chart_patterns(df)
    for cp in chart:
        counts[cp["pattern"]] = counts.get(cp["pattern"], 0) + 1
    # recent 25 hits for the "latest signals" panel
    recent = candles[-25:][::-1]
    return {
        "index": index, "available": True,
        "start": df["ts"].min().date().isoformat(),
        "end": df["ts"].max().date().isoformat(),
        "bars": int(len(df)), "interval_min": int(interval_min),
        "counts": counts,
        "labels": PATTERN_LABELS, "tones": PATTERN_TONE,
        "recent": recent, "chart_patterns": chart[-10:],
    }
