"""
Scalper backtest — chronological replay of the same engine rules over OIBiasTick history.

NO LOOK-AHEAD, by construction:
    - the score evaluated at minute m is strictly < now_minute ("closed candle only")
    - an entry fills at the open of minute m+1 (here the recorded spot at m+1)
    - SL / TGT / score-exit on a bar look only at that bar, not later bars
    - a missing minute is a gap, never a fabricated print

Chronological walk per index per day — exactly what the engine does live. No optimisation
is performed here; the user provides the per-index rules, the backtest reports.
"""
from __future__ import annotations

import threading
import time
import uuid
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from typing import Optional

from core.models import OIBiasTick
from research.market_store import store as MS
from research.scalper import config as CFG
from research.scalper import engine as E
from core.logger import get_logger

logger = get_logger("research.scalper.backtest")


@dataclass
class BacktestConfig:
    start: str
    end: str
    indices: tuple
    per_index: dict = field(default_factory=dict)   # per-index overrides
    score_max_age_min: int = 3


def _bars_for_day(db, index: str, day: date) -> list[dict]:
    """Bars with the OI Lab score (from OIBiasTick) and the INDEX intra-minute OHLC
    (from market_store "spot" when available) merged on minute.

    The bias tape stores only one spot per minute (the close) which means SL/TGT can
    only be tested close-vs-close. market_store carries the per-minute open/high/low/
    close for the index — merging them in makes intra-minute SL and TGT realistic in
    the backtest. The merge is always safe: if market_store has no data for a day,
    the bars fall back to tape-only (same as the live engine).
    """
    bars = E._load_bars(db, index, day)
    if not bars:
        return bars
    try:
        d = MS.read("spot", index, day.isoformat(), day.isoformat(),
                    ["timestamp", "open", "high", "low", "close"])
    except Exception as exc:
        logger.debug("spot OHLC unavailable for %s %s: %s", index, day, exc)
        d = None
    if d is None or d.empty:
        return bars
    import pandas as pd
    d["ts"] = pd.to_datetime(d["timestamp"])
    d["m"] = d["ts"].dt.hour * 60 + d["ts"].dt.minute
    d = d.sort_values("m").drop_duplicates("m", keep="last")
    by_m = {int(r["m"]): r for _, r in d.iterrows()}
    for b in bars:
        r = by_m.get(int(b["minute"]))
        if r is None:
            continue
        b["spot_open"] = float(r["open"])
        b["spot_high"] = float(r["high"])
        b["spot_low"] = float(r["low"])
        # the tape's "spot" is the minute close; keep it for consistency
        b["spot"] = float(r["close"])
    return bars


def _walk_day(db, user_id: int, run_id: str, index: str, day: date,
              cfg: dict) -> dict:
    bars = _bars_for_day(db, index, day)
    if not bars:
        return {"day": day.isoformat(), "index": index, "bars": 0, "trades": 0}
    icfg = CFG.index_cfg(cfg, index)
    # walk closed minutes: minute m is closed as of minute m+1
    minutes = [b["minute"] for b in bars]
    trades_opened = 0
    reversal_hint: Optional[str] = None
    for m in minutes:
        # emulate "now = m + 1", so m is the latest closed candle
        now_dt = datetime.combine(day, datetime.min.time()) + timedelta(minutes=m + 1)
        res = E.process_minute(db, user_id, "backtest", index, bars, m, now_dt,
                                cfg, run_id=run_id,
                                reversal_hint=reversal_hint)
        # exit_and_reverse hint: if a trade just closed on score reversal, the opposite
        # direction may enter on the NEXT confirmed signal — we flag it.
        reversal_hint = None
        if res.get("closed") and icfg.get("reversal_mode") == "exit_and_reverse":
            # find the just-closed trade direction
            from research.scalper.models import ScalperTrade
            last_closed = (db.query(ScalperTrade)
                             .filter(ScalperTrade.id.in_(res["closed"]))
                             .order_by(ScalperTrade.id.desc()).first())
            if last_closed and last_closed.exit_reason == "SCORE":
                reversal_hint = "PE" if last_closed.direction == "CE" else "CE"
        if res.get("action") == "opened":
            trades_opened += 1
    # close any opens left at EOD using the last bar as the EOD bar at squareoff
    _force_eod_close(db, user_id, "backtest", index, day, bars, icfg, run_id)
    return {"day": day.isoformat(), "index": index, "bars": len(bars),
            "trades_opened": trades_opened}


def _force_eod_close(db, user_id: int, source: str, index: str, day: date,
                     bars: list[dict], icfg: dict, run_id: str) -> None:
    from research.scalper.models import ScalperTrade
    opens = (db.query(ScalperTrade)
               .filter(ScalperTrade.user_id == user_id, ScalperTrade.source == source,
                       ScalperTrade.index_key == index, ScalperTrade.state == "OPEN",
                       ScalperTrade.run_id == run_id,
                       ScalperTrade.signal_date == day).all())
    if not opens:
        return
    # last bar at or before cfg.squareoff; else the last bar of the day
    sq = int(icfg.get("squareoff") or CFG.DEFAULTS["indices"][index]["squareoff"])
    tail = [b for b in bars if b["minute"] <= sq] or bars
    last = tail[-1]
    for t in opens:
        traversed = [b for b in bars if b["minute"] > (t.entry_minute or 0)
                     and b["minute"] <= last["minute"]]
        E._close_trade(db, t, last, "EOD", icfg, traversed)


# ── job runner ────────────────────────────────────────────────────────

_jobs: dict[str, dict] = {}
_jobs_lock = threading.Lock()
MAX_JOBS = 24


def start_job(user_id: int, cfg: dict, overrides: dict) -> str:
    job_id = uuid.uuid4().hex[:12]
    with _jobs_lock:
        done = sorted((j for j in _jobs.values() if j["status"] != "running"),
                      key=lambda j: j["started_at"])
        for j in done[: max(0, len(_jobs) - MAX_JOBS + 1)]:
            _jobs.pop(j["id"], None)
        _jobs[job_id] = {"id": job_id, "user_id": user_id, "status": "running",
                         "progress": "queued", "started_at": time.time()}
    th = threading.Thread(target=_run_job, args=(job_id, user_id, cfg, overrides),
                          daemon=True)
    th.start()
    return job_id


def _run_job(job_id: str, user_id: int, body: dict, overrides: dict) -> None:
    from core.database import SessionLocal
    db = SessionLocal()
    job = _jobs[job_id]
    try:
        start_s = str(body.get("start") or "").strip()
        end_s = str(body.get("end") or "").strip()
        if not start_s or not end_s:
            raise ValueError("start and end dates are required")
        start = date.fromisoformat(start_s)
        end = date.fromisoformat(end_s)
        if start > end:
            raise ValueError("start date is after end date")
        indices = tuple(i.upper() for i in (body.get("indices") or ["NIFTY"])
                        if i.upper() in CFG.INDICES)
        if not indices:
            raise ValueError("choose at least one index")
        # build the effective cfg for this backtest — base = user's live config,
        # then apply overrides for every index chosen so the backtest is reproducible.
        base = CFG.load(db, user_id)
        merged = CFG._merge(base, {"indices": overrides.get("indices") or {}})
        job["progress"] = "walking days"
        days = _trading_days(db, indices, start, end)
        total = len(days) * len(indices)
        done = 0
        for d in days:
            for idx in indices:
                _walk_day(db, user_id, job_id, idx, d, merged)
                done += 1
                job["progress"] = f"{done}/{total}: {idx} {d}"
        job["result"] = {
            "run_id": job_id,
            "start": start_s, "end": end_s,
            "indices": list(indices),
            "ledger": E.ledger(db, user_id, "backtest", run_id=job_id),
            "analytics": E.analytics(db, user_id, "backtest", run_id=job_id),
            "rejected": E.rejected_signals(db, user_id, "backtest", run_id=job_id),
            "config": merged,
        }
        job["status"] = "done"
    except Exception as exc:
        job["status"] = "error"
        job["message"] = f"{type(exc).__name__}: {exc}"[:400]
    finally:
        job["finished_at"] = time.time()
        db.close()


def _trading_days(db, indices: tuple, start: date, end: date) -> list[date]:
    """Any date in the window that has at least one tape row across the chosen indices."""
    rows = (db.query(OIBiasTick.trading_date).distinct()
              .filter(OIBiasTick.index_key.in_(indices),
                      OIBiasTick.trading_date >= start,
                      OIBiasTick.trading_date <= end).all())
    return sorted({r[0] for r in rows})


def get_job(job_id: str, user_id: int) -> Optional[dict]:
    j = _jobs.get(job_id)
    if j is None or j["user_id"] != user_id:
        return None
    out = {k: v for k, v in j.items() if k != "user_id"}
    out["elapsed_s"] = round((j.get("finished_at") or time.time()) - j["started_at"], 1)
    return out
