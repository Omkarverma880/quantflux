"""
Equity X-Ray — the seven score components.

Each function returns a value in [-1.0, +1.0] where +1 is bullish and -1 is bearish,
or None when its inputs are not available. None values are dropped and the final score
is normalised by the sum of PRESENT weights — the same graceful-degradation trick
the OI Lab bias() uses.

Pure functions, no I/O. Inputs come from:
    snap        {last_price, day_open, day_high, day_low, day_close, volume,
                 day_change_pct, depth:{buy:[{quantity}], sell:[{quantity}]}}
    daily       {ema20, ema50, avg_volume_20d, beta,
                 today_delivery_pct, median_delivery_pct_20d, inst_label}
    nifty_snap  {day_change_pct, last_price}
"""
from __future__ import annotations

import math
from typing import Optional


def _tanh(x: float) -> float:
    return math.tanh(x)


def _clip(x: float, lo: float = -1.0, hi: float = 1.0) -> float:
    return max(lo, min(hi, x))


def _sign(x: float) -> float:
    return 1.0 if x > 0 else -1.0 if x < 0 else 0.0


def _num(v, default: Optional[float] = None) -> Optional[float]:
    if v is None:
        return default
    try:
        f = float(v)
    except (TypeError, ValueError):
        return default
    if f != f or f in (float("inf"), float("-inf")):
        return default
    return f


# ── 1. Delivery surge ─────────────────────────────────────────────────
def delivery_surge(snap: dict, daily: dict, nifty_snap: dict) -> Optional[float]:
    """Today's delivery % vs the stock's own 20-day median.

    Delivery being unusually high on a positive day = conviction buying.
    Unusually low on a weak day = intraday distribution.
    """
    today = _num(daily.get("today_delivery_pct"))
    med = _num(daily.get("median_delivery_pct_20d"))
    if today is None or med is None:
        return None
    denom = max(med, 5.0)
    return _clip(_tanh((today - med) / denom))


# ── 2. Institutional footprint ────────────────────────────────────────
def institutional_footprint(snap: dict, daily: dict, nifty_snap: dict) -> Optional[float]:
    """+1 when the stock is on the FII/MF *raised* list, -1 on the *cut* list, else None.

    Published lists are quarterly in cadence — this is a slow-moving bias term that
    the fast components rotate around.
    """
    label = (daily.get("inst_label") or "").strip().lower()
    if label == "raised":
        return 1.0
    if label == "cut":
        return -1.0
    return None


# ── 3. Relative volume (rvol) ─────────────────────────────────────────
def rvol(snap: dict, daily: dict, nifty_snap: dict) -> Optional[float]:
    """Volume today vs 20-day average, signed by today's price direction.

    High volume with a positive price move = bullish; high volume with a drop = bearish.
    """
    today_vol = _num(snap.get("volume"))
    avg_vol = _num(daily.get("avg_volume_20d"))
    pchg = _num(snap.get("day_change_pct"))
    if not today_vol or not avg_vol or avg_vol <= 0 or pchg is None:
        return None
    ratio = (today_vol / avg_vol) - 1.0
    return _clip(_tanh(ratio) * _sign(pchg))


# ── 4. Trend stack (EMA) ──────────────────────────────────────────────
def trend_stack(snap: dict, daily: dict, nifty_snap: dict) -> Optional[float]:
    """Classic 20 > 50 EMA stack with close above / below."""
    close = _num(snap.get("last_price"))
    ema20 = _num(daily.get("ema20"))
    ema50 = _num(daily.get("ema50"))
    if close is None or ema20 is None or ema50 is None:
        return None
    if close > ema20 > ema50:
        return 1.0
    if close < ema20 < ema50:
        return -1.0
    return 0.0


# ── 5. Alpha vs NIFTY ─────────────────────────────────────────────────
def alpha_vs_nifty(snap: dict, daily: dict, nifty_snap: dict) -> Optional[float]:
    """Today's return minus beta-adjusted NIFTY return.

    Positive alpha on a day the broad market is flat/down = relative strength.
    """
    stock_ret = _num(snap.get("day_change_pct"))
    beta = _num(daily.get("beta"))
    nifty_ret = _num((nifty_snap or {}).get("day_change_pct"))
    if stock_ret is None or nifty_ret is None or beta is None:
        return None
    alpha = (stock_ret - beta * nifty_ret) / 100.0
    return _clip(_tanh(alpha * 10.0))


# ── 6. Range position ─────────────────────────────────────────────────
def range_position(snap: dict, daily: dict, nifty_snap: dict) -> Optional[float]:
    """Where in today's hi–lo range does the price sit. -1 at the low, +1 at the high."""
    close = _num(snap.get("last_price"))
    hi = _num(snap.get("day_high"))
    lo = _num(snap.get("day_low"))
    if close is None or hi is None or lo is None or hi <= lo:
        return None
    return _clip(2.0 * (close - lo) / (hi - lo) - 1.0)


# ── 7. Order-book imbalance ───────────────────────────────────────────
def orderbook_imbalance(snap: dict, daily: dict, nifty_snap: dict) -> Optional[float]:
    """Bid vs ask quantity across the visible depth levels. Live-hours only."""
    depth = snap.get("depth") or {}
    buys = depth.get("buy") or []
    sells = depth.get("sell") or []
    bid = sum(_num(b.get("quantity"), 0.0) or 0.0 for b in buys)
    ask = sum(_num(a.get("quantity"), 0.0) or 0.0 for a in sells)
    if bid + ask <= 0:
        return None
    return _clip((bid - ask) / (bid + ask))


# ── Component registry ────────────────────────────────────────────────
# (name, callable, default weight) — the shape and weights mirror OI Lab's bias().
COMPONENTS: list[tuple[str, callable, float]] = [
    ("delivery_surge",          delivery_surge,          0.20),
    ("institutional_footprint", institutional_footprint, 0.20),
    ("rvol",                    rvol,                    0.15),
    ("trend_stack",             trend_stack,             0.15),
    ("alpha_vs_nifty",          alpha_vs_nifty,          0.10),
    ("range_position",          range_position,          0.10),
    ("orderbook_imbalance",     orderbook_imbalance,     0.10),
]


def label_for(score: Optional[float]) -> str:
    if score is None:
        return "Unavailable"
    if score >= 35:
        return "Strong Bullish"
    if score >= 12:
        return "Bullish"
    if score > -12:
        return "Neutral"
    if score > -35:
        return "Bearish"
    return "Strong Bearish"


def compute(snap: dict, daily: dict, nifty_snap: dict,
            market_open: bool = True) -> dict:
    """Run every component and return the composite score + breakdown.

    Returns:
        {score: float|None, label: str, components: [...], present_weight: float}

    ``components`` is a list of dicts, one per component, suitable for the UI's
    "why is the score what it is" panel. Dropped components (None value, or
    order-book outside live hours) carry ``skipped: True`` so the UI can show them
    greyed out instead of pretending they counted.
    """
    comps: list[dict] = []
    total_w = 0.0
    weighted = 0.0
    for name, fn, weight in COMPONENTS:
        if name == "orderbook_imbalance" and not market_open:
            comps.append({"name": name, "weight": weight, "value": None,
                          "contribution": 0.0, "skipped": True,
                          "reason": "market closed"})
            continue
        try:
            v = fn(snap, daily, nifty_snap)
        except Exception as exc:  # defensive — a bad feed must not crash the tick
            comps.append({"name": name, "weight": weight, "value": None,
                          "contribution": 0.0, "skipped": True,
                          "reason": f"error: {str(exc)[:60]}"})
            continue
        if v is None:
            comps.append({"name": name, "weight": weight, "value": None,
                          "contribution": 0.0, "skipped": True,
                          "reason": "no data"})
            continue
        v = _clip(v)
        contribution = v * weight
        comps.append({"name": name, "weight": weight, "value": round(v, 4),
                      "contribution": round(contribution, 4), "skipped": False})
        weighted += contribution
        total_w += weight
    if total_w <= 0:
        return {"score": None, "label": "Unavailable", "components": comps,
                "present_weight": 0.0}
    score = round(100.0 * weighted / total_w, 1)
    return {"score": score, "label": label_for(score), "components": comps,
            "present_weight": round(total_w, 4)}
