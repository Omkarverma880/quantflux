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

from datetime import date, datetime, time, timedelta
from typing import Optional

import pandas as pd

from core.logger import get_logger
from research.market_store import store as MS

logger = get_logger("research.oi_xray2.footprint")

# Zerodha spot-feed symbols for the indices we support. Used ONLY for the live
# fallback when market_store has nothing stored for the requested date yet
# (typically: today during live market — the parquet store gets ingested EOD).
_SPOT_SYMBOL = {
    "NIFTY":     "NSE:NIFTY 50",
    "BANKNIFTY": "NSE:NIFTY BANK",
    "SENSEX":    "BSE:SENSEX",
    "FINNIFTY":  "NSE:NIFTY FIN SERVICE",
    "MIDCPNIFTY": "NSE:NIFTY MID SELECT",
    "BANKEX":    "BSE:BANKEX",
}


def _live_intraday(index: str, trading_date: date, broker) -> pd.DataFrame:
    """Try to pull today's minute-level candles from the broker as a fallback
    when the batch market_store has nothing for this date. Returns an empty
    DataFrame on any failure so the caller falls through gracefully.
    """
    if broker is None:
        return pd.DataFrame()
    sym = _SPOT_SYMBOL.get(index.upper())
    if sym is None:
        return pd.DataFrame()
    try:
        # resolve the instrument token on the fly — kite.ltp returns it alongside LTP
        q = broker.get_quote([sym]) or {}
        tok = (q.get(sym) or {}).get("instrument_token")
        if not tok:
            return pd.DataFrame()
        frm = datetime.combine(trading_date, time(9, 15))
        to = datetime.combine(trading_date, time(15, 30))
        rows = broker.get_historical_data(int(tok), frm, to, "minute") or []
        if not rows:
            return pd.DataFrame()
        df = pd.DataFrame(rows)
        # Kite returns 'date' with tz; align to the market_store shape
        df["timestamp"] = pd.to_datetime(df["date"]).dt.tz_localize(None)
        if "volume" not in df.columns:
            df["volume"] = 0
        return df[["timestamp", "open", "high", "low", "close", "volume"]]
    except Exception as exc:
        logger.debug("footprint live-fallback failed for %s %s: %s", index, trading_date, exc)
        return pd.DataFrame()


def day(index: str, trading_date: date, interval_min: int = 1, broker=None) -> dict:
    """One day's approximated footprint for the index.

    Reads from market_store (parquet, EOD ingest). If nothing is stored for the
    requested date — commonly the case for TODAY during live market — falls back
    to pulling the broker's live 1-minute candles so the Footprint panel still
    works intraday.
    """
    index = index.upper()
    df = MS.read("spot", index, trading_date.isoformat(), trading_date.isoformat(),
                 ["timestamp", "open", "high", "low", "close", "volume"])
    source = "store"
    if df.empty:
        # Live fallback for today's data (or any date the store doesn't have)
        df = _live_intraday(index, trading_date, broker)
        source = "live"
        if df.empty:
            return {"index": index, "available": False,
                    "message": (f"no spot OHLCV for {index} on {trading_date}. "
                                f"The batch store ingests at EOD; live fallback needs "
                                f"an active Zerodha session on this account."),
                    "trading_date": trading_date.isoformat(), "bars": []}
    df["ts"] = pd.to_datetime(df["timestamp"])
    df = df.sort_values("ts").reset_index(drop=True)
    if interval_min > 1:
        df = df.set_index("ts").resample(f"{int(interval_min)}min").agg({
            "open": "first", "high": "max", "low": "min", "close": "last", "volume": "sum",
        }).dropna(subset=["open", "high", "low", "close"]).reset_index()

    # Indian INDICES (NIFTY, SENSEX, BANKNIFTY) carry NO volume on the spot
    # feed — Kite returns volume=0 for every index candle. Without a fallback
    # the whole footprint collapses to zeros. When total volume across the day
    # is zero, substitute the bar's range (high - low) as an "activity proxy".
    # The buy/sell split by close-position still conveys where pressure sat,
    # just scaled by range instead of real volume. This is CLEARLY labelled as
    # a range-proxy in the returned `note`.
    total_vol = float(df["volume"].astype(float).fillna(0).sum())
    use_range_proxy = (total_vol <= 0)

    bars: list[dict] = []
    cvd = 0.0
    last_delta_sign = 0
    run = 0
    for i, r in df.iterrows():
        O, H, L, C, V = float(r["open"]), float(r["high"]), float(r["low"]), float(r["close"]), float(r.get("volume") or 0)
        rng = max(H - L, 1e-9)
        # Range-weighted activity when there's no real volume (index spots)
        activity = V if V > 0 else (rng if use_range_proxy else 0.0)
        frac_up = max(0.0, min(1.0, (C - L) / rng))
        buy = activity * frac_up
        sell = activity * (1.0 - frac_up)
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
        "index": index, "available": True, "source": source,
        "proxy": "range" if use_range_proxy else "volume",
        "trading_date": trading_date.isoformat(), "interval_min": int(interval_min),
        "bars": bars, "totals": totals, "buy_imbalance_pct": imbalance,
        "note": (
            ("Approximated from OHLCV — buy / sell activity is split by the close's "
             "position inside each bar's range. This is a proxy, not true "
             "order-flow footprint, because tick-level trades are not stored.")
            + (" · Live intraday candles from your broker (not the batch store)."
               if source == "live" else "")
            + (" · RANGE proxy — this index spot carries no volume, so buy / sell "
               "are weighted by the bar's range (high − low) instead of volume. "
               "Directional bias is still meaningful; the absolute numbers are in "
               "'range points', not contracts." if use_range_proxy else "")
        ),
    }
