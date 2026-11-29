"""
The OI Lab bias score, rebuilt for a past minute from stored option candles.

The bias tape only holds what was recorded live, so it starts the day recording began. To test
the rule over a year, the score has to be recomputed for minutes nobody was watching.

It is recomputed with the OI Lab's OWN code — ``analytics.analyze`` for the score, the same
Black-Scholes functions for IV and gamma, the same buildup classifier, the same rate, the same
ATM +/- 7 window and the same time-to-expiry formula as ``OILabLive._build``. Only the inputs
are rebuilt here, from the Market Store instead of a live quote. Nothing in the OI Lab is
modified, and no part of the scoring is re-implemented, so the two cannot drift apart.

ONE COMPONENT CANNOT BE REBUILT. "Order book pressure" (weight 0.10) reads live bid and ask
quantities, and depth was never stored. Feeding it zeros would still count its weight and
shrink every score by about a tenth, which would quietly move every threshold crossing. So it
is dropped and the remaining weights are renormalised — the same arithmetic ``analytics.bias``
uses, over the components that have data. ``fidelity`` compares the result against recorded
tape minutes wherever both exist, so the size of the gap is measured, not assumed.
"""
from __future__ import annotations

from datetime import date, datetime, timedelta
from typing import Optional

import numpy as np
import pandas as pd

from research.black_scholes import greeks, implied_vol
from research.oi_lab import analytics as AN
from research.oi_lab import indices as IX
from research.oi_lab.live import MIN_T, RATE, _buildup

WINDOW = 7                                   # OILabLive.snapshot's default
NO_DEPTH = "Order book pressure"


class _Series:
    """One contract's minutes, indexed for 'the value as of minute m' lookups."""

    def __init__(self, g: pd.DataFrame):
        g = g.sort_values("m")
        self.m = g["m"].to_numpy()
        self.close = g["close"].to_numpy(dtype=float)
        self.oi = g["oi"].fillna(0).to_numpy(dtype=float)
        vol = g["volume"].fillna(0).to_numpy(dtype=float)
        tp = ((g["high"] + g["low"] + g["close"]) / 3.0).to_numpy(dtype=float)
        self.cum_vol = np.cumsum(vol)
        self.cum_tpv = np.cumsum(tp * vol)
        self.oi_max = np.maximum.accumulate(self.oi) if len(self.oi) else self.oi
        ref = np.searchsorted(self.m, IX.REF_MIN, side="left")
        self.oi_open = (float(self.oi[ref]) if ref < len(self.oi) and self.oi[ref] > 0 else None)

    def at(self, minute: int) -> Optional[int]:
        i = int(np.searchsorted(self.m, minute, side="right")) - 1
        return i if i >= 0 else None


def _prev_marks(prev: Optional[pd.DataFrame]) -> dict:
    """{contract: (last close, last oi)} of the previous session — the live cell's prev_close
    and prev_oi."""
    if prev is None or prev.empty:
        return {}
    last = prev.sort_values("m").groupby("contract").last()
    return {c: (float(r["close"]), float(r["oi"]) if pd.notna(r["oi"]) else None)
            for c, r in last.iterrows()}


def _step(strikes: list[float], spot: float, default: float) -> float:
    near = sorted(s for s in strikes if abs(s - spot) <= spot * 0.03)
    d = np.diff(near)
    d = d[d > 0]
    if not len(d):
        return default
    vals, counts = np.unique(np.round(d, 2), return_counts=True)
    return float(vals[np.argmax(counts)])


def renormalised(bias: dict) -> Optional[float]:
    comps = [c for c in (bias or {}).get("components") or [] if c.get("name") != NO_DEPTH]
    w = sum(c["weight"] for c in comps)
    if w <= 0:
        return None
    return round(100 * sum(c["value"] * c["weight"] for c in comps) / w, 1)


class DayRebuilder:
    """All the scores for one index on one day, from that day's and the previous day's
    stored option minutes."""

    def __init__(self, index: str, day: date, opts_day: pd.DataFrame,
                 opts_prev: Optional[pd.DataFrame], spot_day: pd.DataFrame):
        self.index = index.upper()
        self.day = day
        self.cfg = IX.get(self.index)
        exps = sorted(e for e in opts_day["expiry_date"].dropna().unique() if e >= day)
        self.expiry = exps[0] if exps else None          # the live tape scores the NEAREST expiry
        self.ok = self.expiry is not None and not spot_day.empty
        if not self.ok:
            return
        chain = opts_day[opts_day["expiry_date"] == self.expiry]
        self.series = {c: _Series(g) for c, g in chain.groupby("contract")}
        self.meta = (chain.drop_duplicates("contract")
                     .set_index("contract")[["strike", "option_type"]].to_dict("index"))
        self.by_key = {(float(v["strike"]), v["option_type"]): c for c, v in self.meta.items()}
        self.strikes = sorted({float(v["strike"]) for v in self.meta.values()})
        self.prev = _prev_marks(opts_prev)
        sp = spot_day.sort_values("m")
        self.spot_m = sp["m"].to_numpy()
        self.spot_c = sp["close"].to_numpy(dtype=float)

    def spot_at(self, minute: int) -> Optional[float]:
        i = int(np.searchsorted(self.spot_m, minute, side="right")) - 1
        return float(self.spot_c[i]) if i >= 0 else None

    def _cell(self, contract: str, minute: int, spot: float, T: float) -> Optional[dict]:
        s = self.series.get(contract)
        if s is None:
            return None
        i = s.at(minute)
        if i is None:
            return None
        ltp = float(s.close[i])
        oi = float(s.oi[i])
        meta = self.meta[contract]
        is_call = meta["option_type"] == "CE"
        prev_close, prev_oi = self.prev.get(contract, (None, None))
        vol = float(s.cum_vol[i])
        vwap = float(s.cum_tpv[i] / vol) if vol > 0 else None
        iv = implied_vol(ltp, spot, float(meta["strike"]), T, RATE, is_call) if ltp > 0 else None
        g = greeks(spot, float(meta["strike"]), T, RATE, iv, is_call) if iv else {}
        chg = ltp - prev_close if prev_close else None
        oi_chg = oi - prev_oi if prev_oi is not None else None
        return {
            "ltp": round(ltp, 2), "prev_close": prev_close, "change": chg,
            "volume": int(vol), "vwap": round(vwap, 2) if vwap else None,
            "oi": int(oi), "prev_oi": int(prev_oi) if prev_oi is not None else None,
            "oi_chg": int(oi_chg) if oi_chg is not None else None,
            "oi_open": int(s.oi_open) if s.oi_open else None,
            "oi_since_open": int(oi - s.oi_open) if s.oi_open else None,
            "oi_day_high": int(s.oi_max[i]) or None,
            "buildup": _buildup(chg, oi_chg),
            "buy_qty": 0, "sell_qty": 0,              # depth was never stored
            "iv": round(iv * 100, 2) if iv else None, **g,
        }

    def score(self, minute: int) -> Optional[dict]:
        if not self.ok:
            return None
        spot = self.spot_at(minute)
        if not spot or not self.strikes:
            return None
        step = _step(self.strikes, spot, float(self.cfg["step"]))
        atm = min(self.strikes, key=lambda k: abs(k - spot))
        i = self.strikes.index(atm)
        window = self.strikes[max(0, i - WINDOW): i + WINDOW + 1]
        priced_at = datetime.combine(self.day, datetime.min.time()) + timedelta(minutes=minute)
        exp_close = (datetime.combine(self.expiry, datetime.min.time())
                     + timedelta(minutes=IX.SESSION_CLOSE_MIN))
        T = max((exp_close - priced_at).total_seconds() / (365 * 24 * 3600), MIN_T)
        rows = []
        for k in window:
            row = {"strike": k, "ce": None, "pe": None}
            for typ in ("CE", "PE"):
                c = self.by_key.get((k, typ))
                if c:
                    row[typ.lower()] = self._cell(c, minute, spot, T)
            rows.append(row)
        atm_row = next((r for r in rows if r["strike"] == atm), None)
        if atm_row is None or not atm_row["ce"] or not atm_row["pe"]:
            return None
        straddle = (atm_row["ce"]["ltp"] or 0) + (atm_row["pe"]["ltp"] or 0) or None
        ivs = [c["iv"] for c in (atm_row["ce"], atm_row["pe"]) if c and c.get("iv")]
        atm_iv = sum(ivs) / len(ivs) if ivs else None
        dte = max((self.expiry - self.day).days, 0)
        mins_left = max(IX.SESSION_CLOSE_MIN - minute, 0)
        try:
            A = AN.analyze(rows, spot, step, dte, mins_left, T, straddle, atm_iv,
                           probs=None, shifts=[])
        except Exception:
            return None
        b = A.get("bias") or {}
        return {"score": renormalised(b), "score_with_empty_book": b.get("score"),
                "spot": spot, "atm": atm, "expiry": self.expiry,
                "components": b.get("components") or []}


def fidelity(recorded: dict[int, float], rebuilt: dict[int, float],
             call_th: float, put_th: float) -> Optional[dict]:
    """How closely rebuilt minutes track recorded ones, and whether they cross the
    thresholds on the same side at the same time."""
    common = sorted(set(recorded) & set(rebuilt))
    if len(common) < 10:
        return None
    a = np.array([recorded[m] for m in common], dtype=float)
    b = np.array([rebuilt[m] for m in common], dtype=float)
    r = float(np.corrcoef(a, b)[0, 1]) if a.std() > 0 and b.std() > 0 else None

    def first(arr, test):
        for m, v in zip(common, arr):
            if test(v):
                return m
        return None

    out = {"minutes": len(common), "r": round(r, 3) if r is not None else None,
           "mae": round(float(np.mean(np.abs(a - b))), 2),
           "bias": round(float(np.mean(b - a)), 2)}
    for side, test in (("call", lambda v: v >= call_th), ("put", lambda v: v <= put_th)):
        ra, rb = first(a, test), first(b, test)
        out[f"{side}_recorded"] = IX.hhmm(ra) if ra else None
        out[f"{side}_rebuilt"] = IX.hhmm(rb) if rb else None
        out[f"{side}_agrees"] = (ra is None) == (rb is None)
    return out
