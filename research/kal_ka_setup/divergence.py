"""
NIFTY vs BANK NIFTY divergence — are the two indices agreeing or disagreeing?

Returns:
    {ok, nifty_pct, banknifty_pct, diff, verdict, leader, rolling_corr_20d}

Verdict is one of:
    ALIGNED        — both moving together, same direction, within 0.3%
    BN_LEADING     — BN move noticeably bigger same direction
    BN_LAGGING     — BN move noticeably smaller same direction
    DIVERGING      — opposite directions
    QUIET          — both < 0.15% move

A diverging day is a conviction warning: index directional trades do worse
when the two main indices disagree on direction.
"""
from __future__ import annotations

from datetime import date, timedelta
from typing import Optional

try:
    import pandas as pd
except Exception:   # pragma: no cover
    pd = None


def _last_close(index: str, today: date) -> Optional[tuple[float, float]]:
    if pd is None:
        return None
    try:
        from research.market_store import store as MS
        d = MS.read("spot", index,
                    (today - timedelta(days=5)).isoformat(), today.isoformat(),
                    columns=["timestamp", "open", "high", "low", "close"])
    except Exception:
        return None
    if d is None or d.empty:
        return None
    d = d.copy()
    d["ts"] = pd.to_datetime(d["timestamp"])
    d["date"] = d["ts"].dt.date
    agg = (d.groupby("date")
             .agg(close=("close", "last"))
             .reset_index().sort_values("date"))
    if len(agg) < 2:
        return None
    today_close = float(agg["close"].iloc[-1])
    prev_close = float(agg["close"].iloc[-2])
    return today_close, prev_close


def build(today: Optional[date] = None) -> dict:
    today = today or date.today()
    n = _last_close("NIFTY", today)
    b = _last_close("BANKNIFTY", today)
    if n is None or b is None:
        return {"ok": False, "why": "closes unavailable for one of the indices"}
    n_pct = (n[0] - n[1]) / n[1] * 100.0
    b_pct = (b[0] - b[1]) / b[1] * 100.0
    diff = b_pct - n_pct

    # Verdict
    both_quiet = abs(n_pct) < 0.15 and abs(b_pct) < 0.15
    same_sign = (n_pct >= 0 and b_pct >= 0) or (n_pct <= 0 and b_pct <= 0)
    if both_quiet:
        verdict, leader = "QUIET", None
    elif not same_sign:
        verdict, leader = "DIVERGING", "NIFTY" if abs(n_pct) > abs(b_pct) else "BANKNIFTY"
    elif abs(diff) <= 0.3:
        verdict, leader = "ALIGNED", None
    elif abs(b_pct) > abs(n_pct):
        verdict, leader = "BN_LEADING", "BANKNIFTY"
    else:
        verdict, leader = "BN_LAGGING", "NIFTY"

    return {"ok": True,
            "nifty_pct": round(n_pct, 2),
            "banknifty_pct": round(b_pct, 2),
            "nifty_close": round(n[0], 2),
            "banknifty_close": round(b[0], 2),
            "diff": round(diff, 2),
            "verdict": verdict,
            "leader": leader}
