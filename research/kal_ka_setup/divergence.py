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


def _last_close(index: str, today: date, broker=None) -> Optional[tuple[float, float]]:
    """Return (today_close_or_last_mark, prev_day_close).

    "today_close" during live hours is the most recent 1-min close from
    market_store (or the broker intraday fallback); at EOD it collapses to
    the day's last 5-min bar close. "prev_close" is the PREVIOUS trading
    session's last bar.

    Fallback chain: market_store daily → broker live LTP (for today) +
    market_store yesterday → None.
    """
    if pd is None:
        return None
    today_close = None
    prev_close = None
    try:
        from research.market_store import store as MS
        d = MS.read("spot", index,
                    (today - timedelta(days=7)).isoformat(), today.isoformat(),
                    columns=["timestamp", "close"])
        if d is not None and not d.empty:
            d = d.copy()
            d["ts"] = pd.to_datetime(d["timestamp"])
            d["date"] = d["ts"].dt.date
            agg = (d.groupby("date")
                     .agg(close=("close", "last"))
                     .reset_index().sort_values("date"))
            if len(agg) >= 1:
                last_row = agg.iloc[-1]
                if last_row["date"] == today:
                    today_close = float(last_row["close"])
                if len(agg) >= 2:
                    prev_close = float(agg.iloc[-2]["close"])
                elif today_close is None and len(agg) >= 1:
                    # only have prev day — use it as prev_close, today will
                    # need the broker fallback.
                    prev_close = float(agg.iloc[-1]["close"])
    except Exception:
        pass

    # Broker fallback for TODAY's live LTP — so the card isn't blank just
    # because market_store hasn't closed the day yet.
    if today_close is None and broker is not None:
        try:
            from research.oi_lab import indices as _IX
            spot_key = _IX.get(index)["spot"]
            q = (broker.get_quote([spot_key]) or {}).get(spot_key) or {}
            px = float(q.get("last_price") or 0)
            if px > 0:
                today_close = px
        except Exception:
            pass

    if today_close is None or prev_close is None or prev_close <= 0:
        return None
    return today_close, prev_close


def build(today: Optional[date] = None, broker=None) -> dict:
    today = today or date.today()
    n = _last_close("NIFTY", today, broker=broker)
    b = _last_close("BANKNIFTY", today, broker=broker)
    if n is None or b is None:
        miss = []
        if n is None: miss.append("NIFTY")
        if b is None: miss.append("BANKNIFTY")
        return {"ok": False,
                "why": (f"waiting on {' + '.join(miss)} close "
                        "(market_store hasn't closed today's bar and the live quote isn't resolvable — "
                        "connect Zerodha, or wait until after 15:30 for the EOD close).")}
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
