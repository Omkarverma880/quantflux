"""
The OI bias auto-trade rule over history, priced on stored option candles.

WHERE THE SCORE COMES FROM — every trade says which:
    tape      the score recorded live by the OI Lab bias tape. Exact, but it only exists from
              the day recording started.
    rebuilt   the score recomputed from stored option minutes by the OI Lab's own analytics
              (see score_rebuild.py). Available for any stored day; misses the order-book
              component, which was never stored.
    auto      tape where it was recorded, rebuilt everywhere else.

NO LOOK-AHEAD:
    the score of minute m is what the desk would have read during minute m; the order fills at
    the OPEN of minute m+1, plus slippage
    the target GTT cannot exist before the fill, so it is first checked on minute m+2; it fills
    at the target price the first time a candle's high reaches it (a GTT LIMIT at the target)
    expiry-day square-off fills at the open of the square-off minute, less slippage
    a contract fixed at entry is never re-centred; a minute with no print carries the last one

WHAT THIS STRATEGY IS: a bought option with no stop. Each position either reaches the target
or decays into its expiry. The summary therefore reports the capital tied up, how often the
target is reached, and what the expiries cost, beside the total — the total alone hides the
shape of the risk.
"""
from __future__ import annotations

import math
from dataclasses import asdict, dataclass, field
from datetime import date, datetime, timedelta
from typing import Optional

import numpy as np
import pandas as pd

from core.logger import get_logger
from research.market_store import store as MS
from research.oi_autotrade import config as CFG
from research.oi_autotrade import score_rebuild as RB
from research.oi_lab import indices as IX
from research.options_lab.execution import CostModel

logger = get_logger("research.oi_autotrade.backtest")

TICK = 0.05
EXIT_HORIZON_DAYS = 45          # how far past `end` open positions are followed to their exit
# Lot sizes in force today. A backtest cannot recover the lot size a past contract traded in,
# so these are a setting, and P&L scales linearly with them.
LOT_SIZE = {"NIFTY": 65, "SENSEX": 20, "BANKNIFTY": 30}


@dataclass
class Config:
    start: str = ""
    end: str = ""
    indices: tuple = ("NIFTY",)
    score_source: str = "auto"              # tape | rebuilt | auto
    # Per index: call_threshold, put_threshold, target {kind, value}, stop {enabled, kind,
    # value}, itm_points, expiry_kind, lots — the same shape the live desk uses. Anything an
    # index leaves out falls back to the desk defaults.
    per_index: dict = field(default_factory=dict)
    entry_from: int = 10 * 60
    entry_until: int = 15 * 60 + 15
    squareoff: int = 15 * 60 + 25
    lot_size: dict = field(default_factory=lambda: dict(LOT_SIZE))
    slippage_pts: float = 0.5
    with_fidelity: bool = True
    # Older single-value settings. Still accepted; when given they apply to every index that
    # does not set its own.
    call_threshold: Optional[float] = None
    put_threshold: Optional[float] = None
    target_multiple: Optional[float] = None
    expiry_kind: Optional[str] = None
    itm_points: Optional[dict] = None
    lots: Optional[dict] = None

    def for_index(self, index: str) -> dict:
        d = CFG._index_defaults()
        if self.call_threshold is not None:
            d["call_threshold"] = float(self.call_threshold)
        if self.put_threshold is not None:
            d["put_threshold"] = float(self.put_threshold)
        if self.target_multiple is not None:
            d["target"] = {"kind": "multiple", "value": float(self.target_multiple)}
        if self.expiry_kind:
            d["expiry_kind"] = self.expiry_kind
        if self.itm_points and index in self.itm_points:
            d["itm_points"] = int(self.itm_points[index])
        if self.lots and index in self.lots:
            d["lots"] = int(self.lots[index])
        mine = dict((self.per_index or {}).get(index) or {})
        for f in ("target", "stop"):
            if isinstance(mine.get(f), dict):
                mine[f] = {**d[f], **mine[f]}
        return {**d, **mine}

    def as_dict(self) -> dict:
        d = asdict(self)
        d["indices"] = list(self.indices)
        return d


def ceil_tick(x: float) -> float:
    return round(math.ceil(round(float(x) / TICK, 6)) * TICK, 2)


def _frame(kind: str, index: str, start: str, end: str, cols: list[str]) -> pd.DataFrame:
    d = MS.read(kind, index, start, end, columns=cols)
    if d.empty:
        return d
    d["ts"] = pd.to_datetime(d["timestamp"])
    d["date"] = d["ts"].dt.date
    d["m"] = d["ts"].dt.hour * 60 + d["ts"].dt.minute
    if "expiry_date" in d.columns:
        d["expiry_date"] = pd.to_datetime(d["expiry_date"]).dt.date
    return d


def _coverage(index: str) -> Optional[str]:
    try:
        s = MS.summary() or {}
        out = []
        for kind in ("spot", "options"):
            b = ((s.get(kind) or {}).get("by_underlying") or {}).get(index) or {}
            if b.get("first_month"):
                out.append(f"{kind} {b['first_month']} to {b['last_month']}")
        return "; ".join(out) or None
    except Exception:
        return None


def _tape(db, index: str, start: date, end: date) -> dict[date, dict[int, float]]:
    if db is None:
        return {}
    from core.models import OIBiasTick
    out: dict[date, dict[int, float]] = {}
    for r in (db.query(OIBiasTick.trading_date, OIBiasTick.minute, OIBiasTick.score)
                .filter(OIBiasTick.index_key == index, OIBiasTick.trading_date >= start,
                        OIBiasTick.trading_date <= end, OIBiasTick.score.isnot(None)).all()):
        out.setdefault(r[0], {})[int(r[1])] = float(r[2])
    return out


def _expiry_for(expiries: list[date], kind: str, day: date) -> Optional[date]:
    ex = sorted(e for e in expiries if e >= day)
    if not ex:
        return None
    if kind != "monthly":
        return ex[0]
    by_month: dict[tuple, date] = {}
    for e in ex:
        k = (e.year, e.month)
        by_month[k] = max(by_month.get(k, e), e)
    return sorted(by_month.values())[0]


class _Contract:
    """Every stored minute of one contract, across days, in time order."""

    def __init__(self, g: pd.DataFrame):
        g = g.sort_values("ts")
        self.ts = g["ts"].to_numpy()
        self.open = g["open"].to_numpy(dtype=float)
        self.high = g["high"].to_numpy(dtype=float)
        self.low = g["low"].to_numpy(dtype=float)
        self.close = g["close"].to_numpy(dtype=float)

    def first_at_or_after(self, t: pd.Timestamp) -> Optional[int]:
        i = int(np.searchsorted(self.ts, np.datetime64(t), side="left"))
        return i if i < len(self.ts) else None


def _simulate(c: _Contract, entry_at: datetime, target_spec: dict, stop_spec: dict,
              expiry: date, squareoff: int, slip: float) -> dict:
    """One position, minute by minute, until its target, its stop or its expiry square-off.

    The stop is tested BEFORE the target inside a candle — a candle's high and low carry no
    order, so the costlier reading is the honest one. A candle that opens below the stop fills
    at that open, less slippage, as a stop on a gap would."""
    i = c.first_at_or_after(pd.Timestamp(entry_at))
    if i is None or pd.Timestamp(c.ts[i]) - pd.Timestamp(entry_at) > pd.Timedelta(minutes=5):
        return {"ok": False, "why": "no print within five minutes of the signal"}
    fill = round(float(c.open[i]) + slip, 2)
    target = CFG.target_price(fill, target_spec)
    stop = CFG.stop_price(fill, stop_spec)
    sq_at = pd.Timestamp(datetime.combine(expiry, datetime.min.time())
                         + timedelta(minutes=squareoff))
    last_i = i
    for j in range(i + 1, len(c.ts)):
        t = pd.Timestamp(c.ts[j])
        if t >= sq_at:
            px = max(round(float(c.open[j]) - slip, 2), TICK)
            return {"ok": True, "entry": fill, "entry_at": pd.Timestamp(c.ts[i]).to_pydatetime(),
                    "target": target, "exit": px, "exit_at": t.to_pydatetime(),
                    "reason": "EXPIRY", "peak": float(c.high[i + 1:j + 1].max()) if j > i else fill}
        if stop is not None and float(c.low[j]) <= stop:
            px = max(round(min(stop, float(c.open[j])) - slip, 2), TICK)
            return {"ok": True, "entry": fill, "entry_at": pd.Timestamp(c.ts[i]).to_pydatetime(),
                    "target": target, "stop": stop, "exit": px, "exit_at": t.to_pydatetime(),
                    "reason": "STOP", "peak": float(c.high[i + 1:j + 1].max())}
        if float(c.high[j]) >= target:
            return {"ok": True, "entry": fill, "entry_at": pd.Timestamp(c.ts[i]).to_pydatetime(),
                    "target": target, "stop": stop, "exit": target, "exit_at": t.to_pydatetime(),
                    "reason": "TARGET", "peak": float(c.high[i + 1:j + 1].max())}
        last_i = j
    # the store ran out before the square-off minute
    last_t = pd.Timestamp(c.ts[last_i])
    if last_t.date() >= expiry:
        px = max(round(float(c.close[last_i]) - slip, 2), TICK)
        return {"ok": True, "entry": fill, "entry_at": pd.Timestamp(c.ts[i]).to_pydatetime(),
                "target": target, "exit": px, "exit_at": last_t.to_pydatetime(),
                "reason": "EXPIRY", "peak": float(c.high[i:last_i + 1].max()),
                "note": "squared off at the last stored print on expiry day"}
    return {"ok": True, "open": True, "entry": fill,
            "entry_at": pd.Timestamp(c.ts[i]).to_pydatetime(), "target": target,
            "exit": float(c.close[last_i]), "exit_at": last_t.to_pydatetime(),
            "reason": "STILL_OPEN", "peak": float(c.high[i:last_i + 1].max()),
            "note": "the stored data ends before this position reached its target or expiry"}


def _stats(pnl: np.ndarray) -> dict:
    base = {"trades": 0, "net": 0.0, "avg": None, "median": None, "win_rate": None,
            "best": None, "worst": None, "profit_factor": None, "max_drawdown": None,
            "t_stat": None, "p_value": None}
    if not len(pnl):
        return base
    wins, losses = pnl[pnl > 0], pnl[pnl <= 0]
    eq = np.cumsum(pnl)
    gl = float(-losses.sum())
    t = (float(pnl.mean() / (pnl.std(ddof=1) / np.sqrt(len(pnl))))
         if len(pnl) > 1 and pnl.std(ddof=1) > 0 else None)
    p = None
    if len(pnl) >= 5:
        rng = np.random.default_rng(7)
        p = float((rng.choice(pnl, size=(5000, len(pnl)), replace=True).mean(axis=1) <= 0).mean())
    base.update({
        "trades": int(len(pnl)), "net": round(float(pnl.sum()), 0),
        "avg": round(float(pnl.mean()), 1), "median": round(float(np.median(pnl)), 1),
        "win_rate": round(100.0 * len(wins) / len(pnl), 1),
        "best": round(float(pnl.max()), 0), "worst": round(float(pnl.min()), 0),
        "profit_factor": round(float(wins.sum()) / gl, 2) if gl > 0 else None,
        "max_drawdown": round(float((np.maximum.accumulate(eq) - eq).max()), 0),
        "t_stat": round(t, 2) if t is not None else None,
        "p_value": round(p, 4) if p is not None else None,
    })
    return base


def _verdict(s: dict, n_days: int) -> dict:
    n, t, net = s["trades"], s.get("t_stat"), s.get("net") or 0.0
    if n == 0:
        return {"tone": "none", "headline": "No position was taken in this span.",
                "detail": "The score never reached a threshold inside the entry window on a "
                          "day the data could price — the skip reasons say which."}
    if n < 30:
        return {"tone": "thin", "headline": f"{n} trades is too few to conclude anything.",
                "detail": f"Net {net:,.0f}. A bought option with no stop has a lopsided "
                          f"payoff — a handful of targets can carry many small losses, or the "
                          f"reverse — so a small sample moves a long way on one trade."}
    if net <= 0:
        return {"tone": "bad", "headline": f"This lost money: {net:,.0f} over {n} trades.",
                "detail": "Targets did not pay for the positions that decayed into expiry."}
    if t is None or t < 2.0:
        return {"tone": "weak", "headline": f"Profitable but not significant: {net:,.0f}, t={t}.",
                "detail": "A t-statistic under 2 means a run of this size is ordinary luck."}
    return {"tone": "ok", "headline": f"Net {net:,.0f} over {n} trades, t={t}.",
            "detail": "Read it against the worst trade, the drawdown and the capital tied up "
                      "— not on its own."}


def run(cfg: Config, db=None, progress=None) -> dict:
    if not cfg.start or not cfg.end:
        return {"status": "bad_request", "message": "Give a start and an end date."}
    start, end = date.fromisoformat(cfg.start), date.fromisoformat(cfg.end)
    if start > end:
        return {"status": "bad_request", "message": "The start date is after the end date."}
    if cfg.score_source not in ("tape", "rebuilt", "auto"):
        return {"status": "bad_request", "message": "score source must be tape, rebuilt or auto"}

    costs = CostModel(slippage_pts=0.0)        # slippage is applied to the fills themselves
    trades, skipped, fidelity_days = [], [], []
    coverage = {}
    pad_start = (start - timedelta(days=7)).isoformat()
    horizon = (end + timedelta(days=EXIT_HORIZON_DAYS)).isoformat()

    for index in cfg.indices:
        index = index.upper()
        spot = _frame("spot", index, cfg.start, cfg.end, ["timestamp", "close"])
        opts = _frame("options", index, pad_start, horizon,
                      ["timestamp", "contract", "expiry_date", "strike", "option_type",
                       "open", "high", "low", "close", "volume", "oi"])
        coverage[index] = _coverage(index)
        if spot.empty or opts.empty:
            skipped.append((f"{index}: the store holds no "
                            f"{'index minutes' if spot.empty else 'option minutes'} "
                            f"for this range", 1))
            continue
        tape = (_tape(db, index, start, end) if cfg.score_source in ("tape", "auto") else {})
        contracts = {c: _Contract(g) for c, g in opts.groupby("contract")}
        opt_days = sorted(opts["date"].unique())
        days = sorted(d for d in spot["date"].unique() if start <= d <= end)
        ic = cfg.for_index(index)
        lots = int(ic.get("lots") or 1)
        lot = int((cfg.lot_size or {}).get(index, LOT_SIZE.get(index, 1)))
        qty = lots * lot
        call_th, put_th = float(ic["call_threshold"]), float(ic["put_threshold"])

        for di, d in enumerate(days):
            if progress:
                progress(f"{index} {d} ({di + 1}/{len(days)})")
            o_day = opts[opts["date"] == d]
            if o_day.empty:
                skipped.append((f"{index}: no option minutes stored on that day", 1))
                continue
            prev_d = next((x for x in reversed(opt_days) if x < d), None)
            o_prev = opts[opts["date"] == prev_d] if prev_d else None
            s_day = spot[spot["date"] == d][["m", "close"]]

            recorded = tape.get(d) or {}
            use_tape = cfg.score_source == "tape" or (cfg.score_source == "auto" and recorded)
            if cfg.score_source == "tape" and not recorded:
                skipped.append((f"{index}: no bias tape was recorded that day", 1))
                continue
            rebuilder = None
            if not use_tape or (cfg.with_fidelity and recorded):
                rebuilder = RB.DayRebuilder(index, d, o_day, o_prev, s_day)
                if not rebuilder.ok and not use_tape:
                    skipped.append((f"{index}: could not rebuild the score (no expiry or "
                                    f"index data that day)", 1))
                    continue

            found = {"CE": None, "PE": None}
            rebuilt_scores: dict[int, float] = {}
            for m in range(cfg.entry_from, cfg.entry_until + 1):
                if use_tape:
                    sc = recorded.get(m)
                else:
                    r = rebuilder.score(m)
                    sc = r["score"] if r else None
                    if sc is not None:
                        rebuilt_scores[m] = sc
                if sc is None:
                    continue
                if found["CE"] is None and sc >= call_th:
                    found["CE"] = (m, sc)
                if found["PE"] is None and sc <= put_th:
                    found["PE"] = (m, sc)
                if found["CE"] and found["PE"]:
                    break

            if cfg.with_fidelity and recorded and rebuilder is not None and rebuilder.ok:
                rb = {m: v["score"] for m in sorted(recorded)
                      if cfg.entry_from <= m <= cfg.entry_until
                      for v in [rebuilder.score(m)] if v and v["score"] is not None}
                f = RB.fidelity(recorded, rb, call_th, put_th)
                if f:
                    fidelity_days.append({"index": index, "date": str(d), **f})

            for side, hit in found.items():
                if hit is None:
                    continue
                m, sc = hit
                spot_m = s_day[s_day["m"] <= m]
                if spot_m.empty:
                    skipped.append((f"{index}: no index price at the signal minute", 1))
                    continue
                spx = float(spot_m.iloc[-1]["close"])
                exp = _expiry_for(list(o_day["expiry_date"].dropna().unique()),
                                  ic["expiry_kind"], d)
                if exp is None:
                    skipped.append((f"{index}: the {ic['expiry_kind']} expiry is not in the "
                                    f"store for that day", 1))
                    continue
                listed = sorted(o_day[(o_day["expiry_date"] == exp)
                                      & (o_day["option_type"] == side)]["strike"].unique())
                if not listed:
                    skipped.append((f"{index}: no {side} strikes stored for that expiry", 1))
                    continue
                atm = float(min(listed, key=lambda k: abs(float(k) - spx)))
                # the same rule as the live desk: ITM is below ATM for a call, above for a put
                pts = int(ic.get("itm_points") or 0)
                want = atm - pts if side == "CE" else atm + pts
                strike = float(min(listed, key=lambda k: abs(float(k) - want)))
                if abs(strike - want) > 1e-6:
                    skipped.append((f"{index}: the {side} strike {want:g} (ITM {pts}) is not in "
                                    f"the stored chain", 1))
                    continue
                row = o_day[(o_day["expiry_date"] == exp) & (o_day["option_type"] == side)
                            & (o_day["strike"] == strike)]
                if row.empty:
                    skipped.append((f"{index}: the contract is not stored", 1))
                    continue
                cname = row.iloc[0]["contract"]
                fill_at = datetime.combine(d, datetime.min.time()) + timedelta(minutes=m + 1)
                sim = _simulate(contracts[cname], fill_at, ic["target"], ic["stop"], exp,
                                cfg.squareoff, cfg.slippage_pts)
                if not sim["ok"]:
                    skipped.append((f"{index}: {sim['why']}", 1))
                    continue
                gross = (sim["exit"] - sim["entry"]) * qty
                charge = costs.round_trip(sim["entry"], sim["exit"], qty)
                trades.append({
                    "index": index, "side": side, "signal_date": str(d),
                    "signal_time": IX.hhmm(m), "score": round(sc, 1),
                    "score_source": "tape" if use_tape else "rebuilt",
                    "spot": spx, "contract": cname, "strike": strike, "atm": atm,
                    "strike_choice": "ATM" if strike == atm else f"ITM {abs(strike - atm):g}",
                    "expiry": str(exp),
                    "qty": qty, "entry": sim["entry"],
                    "entry_at": sim["entry_at"].strftime("%Y-%m-%d %H:%M"),
                    "target": sim["target"], "stop": sim.get("stop"),
                    "exits": CFG.describe_exits(ic), "exit": round(sim["exit"], 2),
                    "exit_at": sim["exit_at"].strftime("%Y-%m-%d %H:%M"),
                    "exit_reason": sim["reason"],
                    "held_days": (sim["exit_at"].date() - sim["entry_at"].date()).days,
                    "peak": round(sim.get("peak") or 0, 2),
                    "peak_multiple": (round((sim.get("peak") or 0) / sim["entry"], 2)
                                      if sim["entry"] else None),
                    "gross_rs": round(gross, 0), "costs_rs": round(charge, 0),
                    "pnl_rs": round(gross - charge, 0),
                    "open_at_end": bool(sim.get("open")), "note": sim.get("note"),
                })

    done = [t for t in trades if not t["open_at_end"]]
    still_open = [t for t in trades if t["open_at_end"]]
    done.sort(key=lambda t: t["exit_at"])
    pnl = np.array([t["pnl_rs"] for t in done], dtype=float)
    overall = _stats(pnl)

    def group(key):
        out = {}
        for k in sorted({t[key] for t in done}):
            out[k] = _stats(np.array([t["pnl_rs"] for t in done if t[key] == k], dtype=float))
        return out

    # capital tied up: premium paid for every position open at the same time
    events = []
    for t in trades:
        cost = t["entry"] * t["qty"]
        events.append((t["entry_at"], cost))
        events.append((t["exit_at"], -cost))
    events.sort()
    running, peak_cap = 0.0, 0.0
    for _, c in events:
        running += c
        peak_cap = max(peak_cap, running)

    eq_by_day: dict[str, float] = {}
    for t in done:
        eq_by_day[t["exit_at"][:10]] = eq_by_day.get(t["exit_at"][:10], 0.0) + t["pnl_rs"]
    curve, acc = [], 0.0
    for d in sorted(eq_by_day):
        acc += eq_by_day[d]
        curve.append({"date": d, "equity": round(acc, 0)})

    tgt = [t for t in done if t["exit_reason"] == "TARGET"]
    exp_ = [t for t in done if t["exit_reason"] == "EXPIRY"]
    stp = [t for t in done if t["exit_reason"] == "STOP"]
    half = len(done) // 2
    reasons: dict[str, int] = {}
    for w, n in skipped:
        reasons[w] = reasons.get(w, 0) + n

    fid = None
    if fidelity_days:
        fid = {
            "days": len(fidelity_days),
            "median_r": round(float(np.median([f["r"] for f in fidelity_days
                                               if f["r"] is not None] or [0])), 3),
            "median_mae": round(float(np.median([f["mae"] for f in fidelity_days])), 2),
            "call_agreement_pct": round(100.0 * np.mean([f["call_agrees"] for f in fidelity_days]), 1),
            "put_agreement_pct": round(100.0 * np.mean([f["put_agrees"] for f in fidelity_days]), 1),
            "by_day": fidelity_days[-60:],
            "note": ("Rebuilt scores compared with the scores the bias tape recorded live, on "
                     "every day both exist. 'agreement' is whether each side crossed its "
                     "threshold on both or on neither."),
        }

    return {
        "status": "ok" if trades else "no_trades",
        "span": {"start": cfg.start, "end": cfg.end},
        "coverage": coverage,
        "overall": overall,
        "by_index": group("index"), "by_side": group("side"),
        "by_source": group("score_source"),
        "exits": {
            "target_hits": len(tgt), "expiries": len(exp_), "stops": len(stp),
            "stop_rate_pct": round(100.0 * len(stp) / len(done), 1) if done else None,
            "avg_stop_pnl": (round(float(np.mean([t["pnl_rs"] for t in stp])), 0)
                             if stp else None),
            "target_rate_pct": round(100.0 * len(tgt) / len(done), 1) if done else None,
            "avg_days_to_target": (round(float(np.mean([t["held_days"] for t in tgt])), 1)
                                   if tgt else None),
            "avg_expiry_pnl": (round(float(np.mean([t["pnl_rs"] for t in exp_])), 0)
                               if exp_ else None),
            "avg_expiry_recovery_pct": (round(100.0 * float(np.mean(
                [t["exit"] / t["entry"] for t in exp_ if t["entry"]])), 1) if exp_ else None),
        },
        "capital": {
            "peak_premium_deployed": round(peak_cap, 0),
            "return_on_peak_pct": (round(100.0 * overall["net"] / peak_cap, 1)
                                   if peak_cap and overall["trades"] else None),
        },
        "first_half": _stats(pnl[:half]), "second_half": _stats(pnl[half:]),
        "equity": curve,
        "trades": trades[-500:], "trades_truncated": len(trades) > 500,
        "still_open": len(still_open),
        "skipped": sum(reasons.values()),
        "skipped_reasons": sorted(reasons.items(), key=lambda kv: -kv[1])[:10],
        "fidelity": fid,
        "verdict": _verdict(overall, len(curve)),
        "config": cfg.as_dict(),
        "settings": {k: {"call": cfg.for_index(k)["call_threshold"],
                         "put": cfg.for_index(k)["put_threshold"],
                         "strike": ("ATM" if not cfg.for_index(k)["itm_points"]
                                    else f"ITM {cfg.for_index(k)['itm_points']}"),
                         "expiry": cfg.for_index(k)["expiry_kind"],
                         "exits": CFG.describe_exits(cfg.for_index(k))}
                     for k in cfg.indices},
        "notes": [
            "Fills: signal at minute m, bought at the open of m+1 plus slippage. The exits are "
            "checked from m+2: the stop before the target inside a candle, a gap below the stop "
            "filling at the open. Expiry square-off at the open of the square-off minute, less "
            "slippage.",
            "Lot sizes are a setting — a stored contract carries none, and past lot sizes "
            "differed. P&L scales linearly with them.",
            "Positions still open when the stored data ends are listed but left out of every "
            "statistic, because their outcome is not known.",
        ],
    }
