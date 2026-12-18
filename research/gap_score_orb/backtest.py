"""
Chronological backtest for the Gap+Score+ORB strategy.

NO LOOK-AHEAD, by construction:
    - prev_close is read from the previous trading day's final bar at or
      before 15:15 — not today's close, not an intraday later bar
    - ORH/ORL are frozen at 09:19 and never recomputed
    - score_close is the 09:19 OIBiasTick row — a later row never updates it
    - a breakout is the first post-09:19 bar whose spot CROSSES ORH/ORL
      strictly; entry fills at the NEXT bar's open (spec §6 "Entry timing")
    - exit is the close of the last bar at or before 15:15; a future bar
      never leaks in

Per-day per-index walk, exactly the live engine's state machine, but
driven off historical bars instead of a live quote.

If product == 'option', the entry/exit premiums come from market_store
``options`` for the nearest weekly expiry's ATM strike (option_type CE or
PE, chosen by direction). If option data is unavailable for that day, the
trade still records with ``leg_source = "unavailable"`` and the leg P&L is
null — the spot-points audit column still shows the directional result.

If product == 'future', the backtest uses spot close as the fill price —
index futures track spot with a small basis; for an "I-just-want-to-see-
the-points-and-rupees" backtest that's close enough. The user can see
spot points independently.

Charges are a flat one-way estimate (STT + brokerage + stamp + slippage)
multiplied by qty — intentionally simple; fine-tune per broker later.
"""
from __future__ import annotations

import math
import threading
import time
import uuid
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from typing import Optional

from core.logger import get_logger
from core.models import OIBiasTick
from research.market_store import store as MS
from research.oi_lab import indices as IX

logger = get_logger("research.gap_score_orb.backtest")

OPENING_START_MIN = 9 * 60 + 15        # 09:15 inclusive
OPENING_END_MIN   = 9 * 60 + 19        # 09:19 inclusive
SCORE_READ_MIN    = 9 * 60 + 19
ENTRY_START_MIN   = 9 * 60 + 20
DEFAULT_ENTRY_CUTOFF_MIN = 14 * 60 + 50
DEFAULT_SQOFF_MIN        = 15 * 60 + 15

# All-in round-trip cost per unit (STT+brokerage+stamp+slippage, in INR).
# Applied once per trade; user can set to 0 for a "clean" theoretical result.
DEFAULT_COST_PER_UNIT_INR = 1.5

# Lot sizes — current Indian F&O contract specs. Options parquet rarely
# carries lot size, so we fall back to these. User can override per-call.
FALLBACK_LOT_SIZE = {"NIFTY": 75, "SENSEX": 20, "BANKNIFTY": 35}

# Strict score minute per spec §4. The bias tape writes one row per minute,
# so 09:19 should always exist on a day the tape was alive. A missing row
# means the tape was down for that minute — treat as INVALID_SCORE.
SCORE_STRICT_MIN = 9 * 60 + 19


# ── jobs registry (in-process) ─────────────────────────────────────────
_jobs: dict[str, dict] = {}
_jobs_lock = threading.Lock()


def start_job(user_id: int, body: dict, overrides: Optional[dict] = None) -> str:
    job_id = uuid.uuid4().hex[:12]
    with _jobs_lock:
        _jobs[job_id] = {"id": job_id, "user_id": user_id, "state": "pending",
                         "started_at": datetime.utcnow().isoformat(),
                         "progress": 0.0, "body": body}
    t = threading.Thread(target=_run_job, args=(job_id, body, overrides or {}),
                         daemon=True, name=f"gso-bt-{job_id}")
    t.start()
    return job_id


def get_job(job_id: str, user_id: int) -> Optional[dict]:
    with _jobs_lock:
        j = _jobs.get(job_id)
        if j is None or j.get("user_id") != user_id:
            return None
        return dict(j)


def _set(job_id: str, **kw):
    with _jobs_lock:
        if job_id in _jobs:
            _jobs[job_id].update(kw)


def _run_job(job_id: str, body: dict, overrides: dict) -> None:
    try:
        _set(job_id, state="running", progress=0.01)
        result = run(body, overrides)
        _set(job_id, state="done", progress=1.0, result=result,
             finished_at=datetime.utcnow().isoformat())
    except Exception as exc:
        logger.exception("gso backtest job %s failed", job_id)
        _set(job_id, state="failed", error=str(exc)[:400],
             finished_at=datetime.utcnow().isoformat())


# ── core walker ────────────────────────────────────────────────────────
def run(body: dict, overrides: Optional[dict] = None) -> dict:
    """Synchronous entry point — walks every date × index and returns the
    aggregated result dict. Safe to call from a FastAPI handler for short
    ranges; use ``start_job`` for long ranges.

    ``body`` shape::

        {"start": "YYYY-MM-DD", "end": "YYYY-MM-DD",
         "indices": ["NIFTY", "SENSEX", "BANKNIFTY"],
         "per_index": {
             "NIFTY":  {"product": "option", "itm_points": 0, "lots": 1,
                        "flat_gap_policy": "skip"},
             ...
         },
         "entry_cutoff_min": 890, "squareoff_min": 915,
         "cost_per_unit_inr": 3.0}
    """
    overrides = overrides or {}
    try:
        start = date.fromisoformat(str(body.get("start")))
        end = date.fromisoformat(str(body.get("end")))
    except Exception:
        raise ValueError("start / end must be YYYY-MM-DD")
    if end < start:
        raise ValueError("end must be on or after start")
    indices = [str(i).upper() for i in (body.get("indices") or ["NIFTY", "SENSEX"])
               if str(i).upper() in {"NIFTY", "SENSEX", "BANKNIFTY"}]
    per_index = body.get("per_index") or {}
    entry_cutoff = int(body.get("entry_cutoff_min") or DEFAULT_ENTRY_CUTOFF_MIN)
    sqoff_min    = int(body.get("squareoff_min")    or DEFAULT_SQOFF_MIN)
    cost_per_unit = float(body.get("cost_per_unit_inr") or DEFAULT_COST_PER_UNIT_INR)

    # import DB session locally so this module stays importable without
    # dragging db plumbing into unit tests.
    from core.database import SessionLocal
    db = SessionLocal()
    sessions: list[dict] = []
    trades: list[dict] = []
    try:
        cur = start
        total_days = (end - start).days + 1
        while cur <= end:
            if cur.weekday() < 5:          # Mon..Fri
                for idx in indices:
                    try:
                        s, t = _walk_day(db, idx, cur,
                                         per_index.get(idx) or {},
                                         entry_cutoff, sqoff_min, cost_per_unit)
                        if s: sessions.append(s)
                        if t: trades.append(t)
                    except Exception as exc:
                        logger.debug("backtest skipped %s %s: %s", idx, cur, exc)
                        sessions.append({"trading_date": cur.isoformat(),
                                         "index": idx, "outcome": "INVALID_DATA",
                                         "note": f"{type(exc).__name__}: {exc}"[:200]})
            cur += timedelta(days=1)
    finally:
        db.close()

    return {"start": start.isoformat(), "end": end.isoformat(),
            "indices": indices,
            "sessions": sessions, "trades": trades,
            "summary": _summarize(trades, sessions)}


def _walk_day(db, index: str, day: date, ix_cfg: dict,
              entry_cutoff: int, sqoff_min: int, cost_per_unit: float) -> tuple:
    """One (index, date). Returns (session_dict, trade_dict|None)."""
    product = str(ix_cfg.get("product") or "option").lower()
    lots    = max(1, int(ix_cfg.get("lots") or 1))
    itm_pts = int(ix_cfg.get("itm_points") or 0)
    flat_policy = str(ix_cfg.get("flat_gap_policy") or "skip").lower()

    sess = {"trading_date": day.isoformat(), "index": index,
            "state": "WAIT_FOR_SESSION", "outcome": None,
            "product": product, "lots": lots,
            "prev_close": None, "today_open": None,
            "gap_points": None, "gap_regime": None,
            "orh": None, "orl": None,
            "score_close": None, "score_regime": None, "direction": None,
            "breakout_minute": None, "breakout_spot": None,
            "note": None}

    # 1) prev close at or before 15:15 of the previous trading day
    prev_close, prev_date = _prev_session_close(index, day)
    if prev_close is None:
        sess["outcome"] = "INVALID_DATA"
        sess["note"] = "prev session close not in market_store"
        return sess, None
    sess["prev_close"] = prev_close

    # 2) today's bars — need 09:15..09:19 complete + at least one bar after
    bars = _spot_bars_minute(index, day)
    if not bars:
        sess["outcome"] = "INVALID_DATA"; sess["note"] = "no bars in market_store"
        return sess, None
    bars_by_min = {int(b["minute"]): b for b in bars}

    # 3) ORH/ORL
    want = list(range(OPENING_START_MIN, OPENING_END_MIN + 1))
    opening = [bars_by_min[m] for m in want if m in bars_by_min]
    if len(opening) < 5:
        sess["outcome"] = "INVALID_OPENING_RANGE"
        sess["note"] = f"only {len(opening)} of 5 opening bars present"
        return sess, None
    today_open = float(opening[0]["open"])
    sess["today_open"] = today_open
    sess["orh"] = float(max(b["high"] for b in opening))
    sess["orl"] = float(min(b["low"]  for b in opening))

    gap = round(today_open - prev_close, 2)
    sess["gap_points"] = gap
    sess["gap_regime"] = "GAP_UP" if gap > 0 else "GAP_DOWN" if gap < 0 else "FLAT"

    # 4) flat-gap policy
    if sess["gap_regime"] == "FLAT" and flat_policy == "skip":
        sess["outcome"] = "SKIP_FLAT_GAP"; sess["state"] = "SKIP_FLAT_GAP"
        return sess, None

    # 5) 09:19 score
    score = _score_at(db, index, day, SCORE_READ_MIN)
    if score is None:
        sess["outcome"] = "INVALID_SCORE"
        sess["note"] = "no bias-tape row at 09:19 for this day"
        return sess, None
    sess["score_close"] = float(score)
    if score > 0:
        sess["score_regime"] = "POSITIVE"; sess["direction"] = "CE"
    elif score < 0:
        sess["score_regime"] = "NEGATIVE"; sess["direction"] = "PE"
    else:
        sess["score_regime"] = "NEUTRAL"
        sess["outcome"] = "SKIP_NEUTRAL_SCORE"
        return sess, None
    # direction toggles
    if sess["direction"] == "CE" and not bool(ix_cfg.get("long_enabled", True)):
        sess["outcome"] = "SKIP_FLAT_GAP"
        sess["note"] = "LONG disabled in config — score was positive"
        return sess, None
    if sess["direction"] == "PE" and not bool(ix_cfg.get("short_enabled", True)):
        sess["outcome"] = "SKIP_FLAT_GAP"
        sess["note"] = "SHORT disabled in config — score was negative"
        return sess, None

    # 6) walk 09:20..entry_cutoff for a strict break.
    # Spec §6: "First post-09:19 spot OBSERVATION strictly greater than ORH"
    # For a 1-min bar, the "observation" that touches above ORH is the bar's
    # HIGH (for LONG) or LOW (for SHORT) — not just the close. Using close
    # loses every breakout where price spiked above/below the OR within a
    # bar but settled back. We record the trigger level, not the full bar.
    orh, orl, direction = sess["orh"], sess["orl"], sess["direction"]
    breakout = None
    for m in range(ENTRY_START_MIN, entry_cutoff + 1):
        b = bars_by_min.get(m)
        if b is None:
            continue
        if direction == "CE" and float(b["high"]) > orh:
            # trigger spot = ORH + a hair (bar touched above it)
            breakout = {"minute": m, "spot": float(b["high"])}; break
        if direction == "PE" and float(b["low"]) < orl:
            breakout = {"minute": m, "spot": float(b["low"])}; break
    if breakout is None:
        sess["outcome"] = "NO_BREAKOUT"; sess["state"] = "NO_BREAKOUT"
        return sess, None
    sess["breakout_minute"] = breakout["minute"]
    sess["breakout_spot"]   = breakout["spot"]

    # 7) entry fill = next available minute's OPEN (spec §6 backtest convention)
    entry_bar_minute, entry_price = _next_open_after(bars_by_min,
                                                     breakout["minute"],
                                                     max_minute=sqoff_min - 1)
    if entry_bar_minute is None:
        sess["outcome"] = "ENTRY_FAILED"
        sess["note"] = "no bar after breakout minute to fill entry"
        return sess, None

    # 8) Resolve the option / future leg with its full minute-by-minute
    # premium series — we need the series (not just entry+exit prints) so
    # we can walk forward and honour an SL / TGT / max-hold set in config.
    leg = _resolve_leg(index, day, direction, breakout["spot"],
                       entry_bar_minute, sqoff_min,
                       product=product, itm_points=itm_pts,
                       full_series=True)

    sl_cfg      = (ix_cfg.get("stop_loss") or {})
    tg_cfg      = (ix_cfg.get("target")    or {})
    max_hold    = int(ix_cfg.get("max_hold_min") or 0)
    sl_on       = bool(sl_cfg.get("enabled"))
    tg_on       = bool(tg_cfg.get("enabled"))

    exit_bar_minute = None; exit_price = None; exit_reason = "EOD"
    exit_leg_price = None

    # Walk per-minute across the hold window to find the earliest exit
    # among {SL hit, TGT hit, max_hold, sqoff}. Uses the option series
    # when available (so SL / TGT are honoured in PREMIUM units); falls
    # back to spot for the futures proxy.
    entry_leg = leg.get("entry_leg_price")
    series = leg.get("leg_series") or {}            # {minute: {open,high,low,close}}
    for m in range(entry_bar_minute, sqoff_min + 1):
        # max hold first (compares against minutes since entry)
        if max_hold and (m - entry_bar_minute) >= max_hold:
            exit_bar_minute = m; exit_reason = "MAX_HOLD"; break
        # SL / TGT on OPTION PREMIUM when we have it
        if (sl_on or tg_on) and entry_leg and m in series:
            bar = series[m]
            lo, hi, cl = float(bar["low"]), float(bar["high"]), float(bar["close"])
            # bought-leg P&L: exit > entry → gain
            if sl_on:
                sl_lvl = _risk_level(entry_leg, sl_cfg, is_stop=True)
                if sl_lvl is not None and lo <= sl_lvl:
                    exit_bar_minute = m; exit_reason = "SL"
                    exit_leg_price = sl_lvl; break
            if tg_on:
                tg_lvl = _risk_level(entry_leg, tg_cfg, is_stop=False)
                if tg_lvl is not None and hi >= tg_lvl:
                    exit_bar_minute = m; exit_reason = "TGT"
                    exit_leg_price = tg_lvl; break
    if exit_bar_minute is None:
        # EOD fallback: close of last bar at or before sqoff_min
        exit_bar_minute, exit_price = _last_close_at_or_before(bars_by_min, sqoff_min)
        if exit_bar_minute is None:
            sess["outcome"] = "EXIT_EXCEPTION"
            sess["note"] = "no bar at or before square-off time"
            return sess, None
    else:
        exit_bar = bars_by_min.get(exit_bar_minute)
        exit_price = float(exit_bar["close"]) if exit_bar is not None else entry_price

    # If we exited on option SL/TGT, pin the leg price to that level.
    if exit_leg_price is None and exit_bar_minute in series:
        exit_leg_price = float(series[exit_bar_minute]["close"])
    if exit_leg_price is None:
        exit_leg_price = leg.get("exit_leg_price")

    trade = {"trading_date": day.isoformat(), "index": index,
             "product": product, "direction": direction,
             "mode": "backtest",
             "entry_minute": entry_bar_minute, "entry_spot": entry_price,
             "exit_minute":  exit_bar_minute,  "exit_spot":  exit_price,
             "exit_reason":  exit_reason,
             "breakout_minute": breakout["minute"],
             "breakout_spot":   breakout["spot"],
             "orh": orh, "orl": orl,
             "score_close": sess["score_close"],
             "gap_points":  sess["gap_points"],
             "gap_regime":  sess["gap_regime"],
             "lots": lots}

    dir_sign = 1 if direction == "CE" else -1
    trade["gross_spot_points"] = round((exit_price - entry_price) * dir_sign, 2)

    # fold the leg metadata back in but overwrite exit_leg_price with our
    # SL/TGT-aware pick, and drop the raw series from the response payload.
    for k, v in leg.items():
        if k == "leg_series":
            continue
        if k == "exit_leg_price":
            trade["exit_leg_price"] = exit_leg_price
        else:
            trade[k] = v

    # ₹ PnL — per-index costs from config (fallback to run-level override)
    qty = int(trade.get("lot_size") or FALLBACK_LOT_SIZE.get(index, 1)) * lots
    trade["qty"] = qty
    _cost = float(ix_cfg.get("cost_per_unit_inr", cost_per_unit))
    _slip = float(ix_cfg.get("slippage_inr", 0.0))
    if trade.get("entry_leg_price") is not None and trade.get("exit_leg_price") is not None:
        gross_pts = round(trade["exit_leg_price"] - trade["entry_leg_price"], 2)
        trade["gross_leg_pts"] = gross_pts
        gross_inr = round(gross_pts * qty, 2)
        trade["gross_pnl_inr"] = gross_inr
        charges = round((_cost + _slip) * qty, 2)
        trade["charges_inr"] = charges
        trade["net_pnl_inr"] = round(gross_inr - charges, 2)
        trade["result"] = ("WIN" if trade["net_pnl_inr"] > 0
                           else "LOSS" if trade["net_pnl_inr"] < 0 else "BREAKEVEN")
    else:
        # still fill spot-points audit; leg unavailable
        trade["gross_leg_pts"] = None
        trade["gross_pnl_inr"] = None
        trade["charges_inr"] = None
        trade["net_pnl_inr"] = None
        trade["result"] = ("WIN" if trade["gross_spot_points"] > 0
                           else "LOSS" if trade["gross_spot_points"] < 0 else "BREAKEVEN")

    sess["state"] = "CLOSED"; sess["outcome"] = "TRADED_CLOSED"
    return sess, trade


# ── data helpers ──────────────────────────────────────────────────────
def _spot_bars_minute(index: str, day: date) -> list[dict]:
    try:
        import pandas as pd
        d = MS.read("spot", index, day.isoformat(), day.isoformat(),
                    columns=["timestamp", "open", "high", "low", "close", "volume"])
    except Exception as exc:
        logger.debug("market_store spot read failed for %s %s: %s", index, day, exc)
        return []
    if d is None or d.empty:
        return []
    import pandas as pd
    ts = pd.to_datetime(d["timestamp"])
    d = d.assign(minute=ts.dt.hour * 60 + ts.dt.minute).sort_values("minute")
    out = []
    for _, r in d.iterrows():
        out.append({"minute": int(r["minute"]),
                    "open": float(r["open"]), "high": float(r["high"]),
                    "low":  float(r["low"]),  "close": float(r["close"])})
    return out


def _prev_session_close(index: str, today: date,
                        look_back: int = 10) -> tuple[Optional[float], Optional[date]]:
    """Previous trading session's final spot at or before 15:15."""
    try:
        import pandas as pd
    except Exception:
        return None, None
    for i in range(1, look_back + 1):
        cand = today - timedelta(days=i)
        try:
            d = MS.read("spot", index, cand.isoformat(), cand.isoformat(),
                        columns=["timestamp", "close"])
        except Exception:
            continue
        if d is None or d.empty:
            continue
        ts = pd.to_datetime(d["timestamp"])
        d = d.assign(minute=ts.dt.hour * 60 + ts.dt.minute).sort_values("minute")
        at_or_before = d[d["minute"] <= 15 * 60 + 15]
        if at_or_before.empty:
            continue
        return float(at_or_before["close"].iloc[-1]), cand
    return None, None


def _score_at(db, index: str, day: date, target_min: int) -> Optional[float]:
    """STRICT: return the OIBiasTick score for exactly ``target_min``.

    Per spec §4: "A missing, stale or invalid 09:19 score must result in
    NO_TRADE_INVALID_SCORE. Do not infer direction from the label field or
    later score values." The earlier loose "any row <= target_min" lookup
    was wrong — it would pick up e.g. a 09:17 row on a day where 09:19 was
    missing, producing a trade the spec forbids.
    """
    row = (db.query(OIBiasTick)
             .filter(OIBiasTick.index_key == index,
                     OIBiasTick.trading_date == day,
                     OIBiasTick.minute == target_min,
                     OIBiasTick.score.isnot(None)).first())
    return float(row.score) if row is not None else None


def _next_open_after(bars_by_min: dict, m: int,
                     max_minute: int) -> tuple[Optional[int], Optional[float]]:
    for cand in range(m + 1, max_minute + 1):
        b = bars_by_min.get(cand)
        if b is not None:
            return cand, float(b["open"])
    return None, None


def _last_close_at_or_before(bars_by_min: dict,
                             m: int) -> tuple[Optional[int], Optional[float]]:
    for cand in range(m, -1, -1):
        b = bars_by_min.get(cand)
        if b is not None:
            return cand, float(b["close"])
    return None, None


# ── option / future leg resolution ────────────────────────────────────
def _risk_level(entry: float, risk: dict, is_stop: bool) -> Optional[float]:
    """Price at which SL (is_stop=True) or TGT (is_stop=False) triggers.
    Units: ``premium_pct`` (% of entry) or ``premium_pts`` (rupees)."""
    try:
        v = float(risk.get("value") or 0)
        if v <= 0: return None
        unit = str(risk.get("unit") or "premium_pct")
        delta = entry * (v / 100.0) if unit == "premium_pct" else v
        return round(entry - delta, 2) if is_stop else round(entry + delta, 2)
    except Exception:
        return None


def _resolve_leg(index: str, day: date, direction: str, ref_spot: float,
                 entry_min: int, exit_min: int,
                 product: str, itm_points: int = 0,
                 full_series: bool = False) -> dict:
    """Return the option-leg bits of the trade dict. For futures we proxy
    with spot (within 0.1% on an index future intraday) so the user has a
    working ₹ P&L without an F futures history store.

    When ``full_series`` is True, the dict also carries ``leg_series``, a
    ``{minute: {open,high,low,close}}`` map between entry and sqoff so the
    backtest can walk SL/TGT bar-by-bar."""
    if product == "future":
        # Use spot as the fill proxy — the user can refine with a futures
        # history store later, same shape of calls.
        lot = FALLBACK_LOT_SIZE.get(index, 1)
        return {"leg_source": "spot_proxy",
                "tradingsymbol": f"{index}-FUT", "exchange": "NFO",
                "strike": None, "expiry": None, "lot_size": lot,
                "entry_leg_price": None, "exit_leg_price": None,
                "leg_note": "futures leg priced as spot proxy — spot points "
                            "approximate a futures fill"}
    # options path — read market_store options for this day.
    try:
        import pandas as pd
        import pyarrow.dataset as ds
        d = MS.read("options", index, day.isoformat(), day.isoformat(),
                    columns=["timestamp", "strike", "option_type",
                             "expiry_date", "open", "high", "low", "close"],
                    where=(ds.field("option_type") == direction))
    except Exception as exc:
        logger.debug("options read failed %s %s: %s", index, day, exc)
        d = None
    if d is None or d.empty:
        return {"leg_source": "unavailable",
                "tradingsymbol": None, "exchange": "NFO",
                "strike": None, "expiry": None,
                "lot_size": FALLBACK_LOT_SIZE.get(index, 1),
                "entry_leg_price": None, "exit_leg_price": None,
                "leg_note": "no options data for this day in market_store"}
    # pick the nearest-future weekly expiry
    expiries = sorted({e for e in d["expiry_date"].dropna().unique()
                       if _as_date(e) is not None and _as_date(e) >= day})
    if not expiries:
        return {"leg_source": "unavailable",
                "tradingsymbol": None, "exchange": "NFO",
                "strike": None, "expiry": None,
                "lot_size": FALLBACK_LOT_SIZE.get(index, 1),
                "entry_leg_price": None, "exit_leg_price": None,
                "leg_note": "no expiries >= today in market_store"}
    expiry = _as_date(expiries[0])
    df = d[d["expiry_date"] == expiries[0]]
    if df.empty:
        return _unavailable(index)
    # nearest strike to ref_spot (+ ITM offset in the directionally helpful side)
    want = (ref_spot - itm_points) if direction == "CE" else (ref_spot + itm_points)
    strikes = sorted(float(s) for s in df["strike"].dropna().unique())
    if not strikes:
        return _unavailable(index)
    strike = min(strikes, key=lambda s: abs(s - want))
    one = df[df["strike"] == strike].copy()
    import pandas as pd
    ts = pd.to_datetime(one["timestamp"])
    one = one.assign(minute=ts.dt.hour * 60 + ts.dt.minute).sort_values("minute")
    by_m = {int(r["minute"]): r for _, r in one.iterrows()}
    entry_row = by_m.get(entry_min)
    if entry_row is None:
        # fall back to nearest minute in [entry_min, entry_min+5]
        for cand in range(entry_min, entry_min + 6):
            if cand in by_m:
                entry_row = by_m[cand]; break
    exit_row = by_m.get(exit_min)
    if exit_row is None:
        for cand in range(exit_min, exit_min - 10, -1):
            if cand in by_m:
                exit_row = by_m[cand]; break
    entry_px = float(entry_row["open"]) if entry_row is not None else None
    exit_px  = float(exit_row["close"]) if exit_row is not None else None
    # lot size not in options file — use index-level default
    lot_size = FALLBACK_LOT_SIZE.get(index, 1)
    out = {"leg_source": "market_store",
           "tradingsymbol": f"{index} {expiry.strftime('%d-%b-%Y').upper()} {int(strike)} {direction}",
           "exchange": "NFO" if index != "SENSEX" else "BFO",
           "strike": float(strike), "expiry": expiry.isoformat(),
           "lot_size": lot_size,
           "entry_leg_price": entry_px, "exit_leg_price": exit_px,
           "leg_note": None}
    if full_series:
        series = {}
        for m, r in by_m.items():
            if m < entry_min or m > exit_min:
                continue
            series[int(m)] = {
                "open":  float(r["open"]),  "high":  float(r["high"]),
                "low":   float(r["low"]),   "close": float(r["close"]),
            }
        out["leg_series"] = series
    return out


def _unavailable(index: str) -> dict:
    return {"leg_source": "unavailable",
            "tradingsymbol": None, "exchange": "NFO",
            "strike": None, "expiry": None,
            "lot_size": FALLBACK_LOT_SIZE.get(index, 1),
            "entry_leg_price": None, "exit_leg_price": None,
            "leg_note": "no suitable option row"}


def _as_date(v):
    if v is None:
        return None
    if hasattr(v, "date"):
        try: return v.date()
        except Exception: pass
    if isinstance(v, date):
        return v
    try:
        return date.fromisoformat(str(v)[:10])
    except Exception:
        return None


# ── summarise ─────────────────────────────────────────────────────────
def _summarize(trades: list[dict], sessions: list[dict]) -> dict:
    out = {"sessions": len(sessions), "trades": len(trades),
           "wins": 0, "losses": 0, "breakevens": 0,
           "gross_spot_points": 0.0,
           "gross_pnl_inr": 0.0, "net_pnl_inr": 0.0,
           "charges_inr": 0.0, "profit_factor": None,
           "per_index": {}}
    gains = 0.0; losses = 0.0
    counts_by_outcome: dict = {}
    for s in sessions:
        oc = s.get("outcome") or s.get("state") or "UNKNOWN"
        counts_by_outcome[oc] = counts_by_outcome.get(oc, 0) + 1
    out["sessions_by_outcome"] = counts_by_outcome
    for t in trades:
        idx = t.get("index") or "?"
        row = out["per_index"].setdefault(idx, {"trades": 0, "wins": 0, "losses": 0,
                                                "spot_pts": 0.0, "net_inr": 0.0})
        row["trades"] += 1
        res = t.get("result")
        if res == "WIN": out["wins"] += 1; row["wins"] += 1
        elif res == "LOSS": out["losses"] += 1; row["losses"] += 1
        elif res == "BREAKEVEN": out["breakevens"] += 1
        sp = t.get("gross_spot_points") or 0.0
        out["gross_spot_points"] += sp; row["spot_pts"] += sp
        g = t.get("gross_pnl_inr") or 0.0
        n = t.get("net_pnl_inr") or 0.0
        c = t.get("charges_inr") or 0.0
        out["gross_pnl_inr"] += g; out["net_pnl_inr"] += n
        out["charges_inr"]  += c
        row["net_inr"] += n
        if n > 0: gains += n
        elif n < 0: losses += -n
    out["gross_spot_points"] = round(out["gross_spot_points"], 2)
    out["gross_pnl_inr"] = round(out["gross_pnl_inr"], 2)
    out["net_pnl_inr"]   = round(out["net_pnl_inr"],   2)
    out["charges_inr"]   = round(out["charges_inr"],   2)
    if losses > 0:
        out["profit_factor"] = round(gains / losses, 2)
    elif gains > 0:
        out["profit_factor"] = float("inf")   # no losses recorded
    total = out["wins"] + out["losses"] + out["breakevens"]
    out["win_rate_pct"] = round(100.0 * out["wins"] / total, 1) if total else 0.0
    for r in out["per_index"].values():
        r["spot_pts"] = round(r["spot_pts"], 2)
        r["net_inr"]  = round(r["net_inr"],  2)
        t = r["wins"] + r["losses"]
        r["win_rate_pct"] = round(100.0 * r["wins"] / t, 1) if t else 0.0
    return out
