"""
Settings for the OI bias auto-trader.

Stored per user in ``strategy_configs`` under one name, so they survive restarts.

EVERY TRADING DECISION IS PER INDEX. NIFTY, SENSEX and BANKNIFTY each have their own:

    enabled, lots, mode (paper | live), strike (ATM or N points in the money),
    call / put score thresholds, target, optional stop loss, expiry (weekly | monthly)

so one index can be tested with different numbers, or run live, without touching the others.
Only timing is shared: the entry window, the expiry-day square-off and the engine's own
safety limits.

``mode`` is sticky: each index starts as paper, becomes live only when the user switches that
index, and stays live until the user switches it back. Nothing in the engine changes a mode.

TARGET and STOP are each a (kind, value) pair, measured from the FILL price:

    multiple   target = fill x value            stop = fill x value        (value < 1)
    points     target = fill + value            stop = fill - value
    percent    target = fill x (1 + value/100)  stop = fill x (1 - value/100)

Every value a user can send is validated here, in one place, so the engine never has to guess
what a nonsense setting means. A config saved by an earlier version is migrated forward on
load, keeping every choice the user made — above all a live mode is never dropped.
"""
from __future__ import annotations

from copy import deepcopy

from core.models import StrategyConfig

CONFIG_NAME = "oi_autotrade"
INDICES = ("NIFTY", "SENSEX", "BANKNIFTY")
MODES = ("paper", "live")
EXPIRY_KINDS = ("weekly", "monthly")
TARGET_KINDS = ("multiple", "points", "percent")
STOP_KINDS = ("percent", "points", "multiple")
# How far in the money each index may be bought. 0 is ATM.
ITM_POINTS = {"NIFTY": (0, 50, 100, 150, 200),
              "SENSEX": (0, 100, 200, 300),
              "BANKNIFTY": (0, 100, 200, 300)}
# F&O on NSE and BSE stops trading at 15:30, and the app's background loop stops with it, so a
# square-off has to be placed — and given time to fill — before then.
LATEST_SQUAREOFF = 15 * 60 + 29


def _index_defaults() -> dict:
    return {
        "enabled": True,
        "lots": 1,
        "mode": "paper",
        "itm_points": 0,
        "call_threshold": 32.0,              # score >= this buys the call
        "put_threshold": -32.0,              # score <= this buys the put
        "target": {"kind": "multiple", "value": 2.0},
        "stop": {"enabled": False, "kind": "percent", "value": 30.0},
        "expiry_kind": "weekly",
        # Opt-in Scalper-style confirmation: when enabled, require N consecutive
        # one-minute bias-tape candles that all meet the threshold BEFORE entry.
        # Default is OFF (``enabled`` False, ``candles`` 1) — the desk behaves
        # exactly as before. Flip it on per index for a slower, confirmed entry.
        "confirm": {"enabled": False, "candles": 2},
    }


DEFAULTS: dict = {
    # The engine is always on. Paper mode only simulates, so "always running" is safe.
    "running": True,
    "indices": {k: _index_defaults() for k in INDICES},
    # ── shared timing ──
    "entry_from": 10 * 60,                   # 10:00 — no entry before
    "entry_until": 15 * 60 + 15,             # 15:15 — no entry after
    "squareoff": 15 * 60 + 25,               # expiry-day square-off
    # ── engine safety limits ──
    "max_entry_attempts": 2,                 # a rejected order may be retried once
    "score_max_age_min": 3,                  # ignore a score older than this
    "fill_timeout_s": 90,                    # cancel an unfilled order after this
}

# fields that used to be desk-wide and now live on each index
_LEGACY_TO_INDEX = ("call_threshold", "put_threshold", "expiry_kind")


def _clamp_minute(v, lo=9 * 60 + 15, hi=LATEST_SQUAREOFF) -> int:
    return max(lo, min(int(v), hi))


def _num(v, what: str) -> float:
    try:
        f = float(v)
    except (TypeError, ValueError):
        raise ValueError(f"{what} must be a number") from None
    if f != f or f in (float("inf"), float("-inf")):
        raise ValueError(f"{what} must be a number")
    return f


def _clean_target(v: dict, key: str) -> dict:
    v = dict(v or {})
    kind = str(v.get("kind", "multiple")).lower()
    if kind not in TARGET_KINDS:
        raise ValueError(f"{key} target must be multiple, points or percent")
    val = _num(v.get("value"), f"{key} target")
    if kind == "multiple" and not 1.05 <= val <= 10:
        raise ValueError(f"{key} target multiple must be between 1.05 and 10")
    if kind == "points" and not 0.5 <= val <= 5000:
        raise ValueError(f"{key} target points must be between 0.5 and 5000")
    if kind == "percent" and not 1 <= val <= 1000:
        raise ValueError(f"{key} target percent must be between 1 and 1000")
    return {"kind": kind, "value": round(val, 2)}


def _clean_stop(v: dict, key: str, current: dict) -> dict:
    v = {**(current or {}), **dict(v or {})}
    out = {"enabled": bool(v.get("enabled", False))}
    kind = str(v.get("kind", "percent")).lower()
    if kind not in STOP_KINDS:
        raise ValueError(f"{key} stop must be percent, points or multiple")
    val = _num(v.get("value", 30), f"{key} stop")
    if kind == "percent" and not 1 <= val <= 95:
        raise ValueError(f"{key} stop percent must be between 1 and 95")
    if kind == "points" and not 0.5 <= val <= 5000:
        raise ValueError(f"{key} stop points must be between 0.5 and 5000")
    if kind == "multiple" and not 0.05 <= val <= 0.95:
        raise ValueError(f"{key} stop multiple must be between 0.05 and 0.95 (below the fill)")
    out.update(kind=kind, value=round(val, 2))
    return out


def clean(updates: dict | None, current: dict | None = None) -> dict:
    """Validate a partial update. Raises ValueError with a message the UI can show."""
    u = dict(updates or {})
    current = current or DEFAULTS
    out: dict = {}
    if "running" in u:
        out["running"] = bool(u["running"])
    for legacy in ("mode", "target_multiple", "strike_offset", *_LEGACY_TO_INDEX):
        if legacy in u:
            raise ValueError(f"{legacy.replace('_', ' ')} is set per index — "
                             f"send indices: {{NIFTY: {{{legacy}: ...}}}}")
    if "indices" in u:
        if not isinstance(u["indices"], dict):
            raise ValueError("indices must be an object")
        idx = {}
        for k, v in u["indices"].items():
            key = str(k).upper()
            if key not in INDICES:
                raise ValueError(f"index must be one of {', '.join(INDICES)}")
            v = dict(v or {})
            cur = (current.get("indices") or {}).get(key) or _index_defaults()
            entry = {}
            if "enabled" in v:
                entry["enabled"] = bool(v["enabled"])
            if "lots" in v:
                lots = int(_num(v["lots"], f"{key} lots"))
                if not 1 <= lots <= 50:
                    raise ValueError(f"{key} lots must be between 1 and 50")
                entry["lots"] = lots
            if "mode" in v:
                m = str(v["mode"]).lower()
                if m not in MODES:
                    raise ValueError("mode must be paper or live")
                entry["mode"] = m
            if "itm_points" in v:
                pts = int(_num(v["itm_points"], f"{key} strike"))
                if pts not in ITM_POINTS[key]:
                    allowed = ", ".join("ATM" if x == 0 else f"ITM {x}" for x in ITM_POINTS[key])
                    raise ValueError(f"{key} strike must be one of {allowed}")
                entry["itm_points"] = pts
            if "call_threshold" in v:
                c = _num(v["call_threshold"], f"{key} call score")
                if not 0 < c <= 100:
                    raise ValueError(f"{key} call score must be above 0 and at most 100")
                entry["call_threshold"] = round(c, 1)
            if "put_threshold" in v:
                p = _num(v["put_threshold"], f"{key} put score")
                if not -100 <= p < 0:
                    raise ValueError(f"{key} put score must be below 0 and at least -100")
                entry["put_threshold"] = round(p, 1)
            if "target" in v:
                entry["target"] = _clean_target(v["target"], key)
            if "stop" in v:
                entry["stop"] = _clean_stop(v["stop"], key, cur.get("stop"))
            if "expiry_kind" in v:
                e = str(v["expiry_kind"]).lower()
                if e not in EXPIRY_KINDS:
                    raise ValueError(f"{key} expiry must be weekly or monthly")
                entry["expiry_kind"] = e
            if "confirm" in v and isinstance(v["confirm"], dict):
                c = dict(v["confirm"])
                cand = int(_num(c.get("candles", 2), f"{key} confirmation candles"))
                if not 1 <= cand <= 5:
                    raise ValueError(f"{key} confirmation candles must be between 1 and 5")
                entry["confirm"] = {"enabled": bool(c.get("enabled", False)),
                                    "candles": cand}
            idx[key] = entry
        out["indices"] = idx
    for k in ("entry_from", "entry_until"):
        if k in u:
            out[k] = _clamp_minute(u[k])
    if "squareoff" in u:
        out["squareoff"] = _clamp_minute(u["squareoff"], lo=10 * 60)
    if "max_entry_attempts" in u:
        out["max_entry_attempts"] = max(1, min(int(u["max_entry_attempts"]), 5))
    if "score_max_age_min" in u:
        out["score_max_age_min"] = max(1, min(int(u["score_max_age_min"]), 15))
    if "fill_timeout_s" in u:
        out["fill_timeout_s"] = max(20, min(int(u["fill_timeout_s"]), 600))
    return out


def _merge(base: dict, upd: dict) -> dict:
    out = deepcopy(base)
    for k, v in upd.items():
        if k == "indices" and isinstance(v, dict):
            for ik, iv in v.items():
                cur = out["indices"].setdefault(ik, _index_defaults())
                for f, fv in (iv or {}).items():
                    if f in ("target", "stop", "confirm") and isinstance(fv, dict):
                        cur[f] = {**(cur.get(f) or {}), **fv}
                    else:
                        cur[f] = fv
        else:
            out[k] = v
    return out


def _migrate(stored: dict) -> dict:
    """Carry a config saved by an earlier version forward, keeping every choice in it.

    v1 had one desk-wide mode; v2 moved mode to each index but kept the score thresholds, the
    target multiple and the expiry desk-wide. Those desk-wide values are copied onto every
    index that does not have its own — so a user's 32 / -32 / 1.5x carries over exactly — and
    an old desk-wide "live" becomes live on each index rather than being quietly dropped.
    """
    stored = deepcopy(stored)
    idx = stored.setdefault("indices", {})
    old_mode = stored.pop("mode", None)
    stored.pop("strike_offset", None)
    tm = stored.pop("target_multiple", None)
    legacy = {k: stored.pop(k) for k in _LEGACY_TO_INDEX if k in stored}
    # BANKNIFTY did not exist before v3; it inherits nothing, so it starts on the defaults
    for k in INDICES:
        if k == "BANKNIFTY" and k not in idx:
            continue
        e = idx.setdefault(k, {})
        if old_mode in MODES:
            e.setdefault("mode", old_mode)
        for f, v in legacy.items():
            e.setdefault(f, v)
        if tm is not None:
            e.setdefault("target", {"kind": "multiple", "value": float(tm)})
    return stored


def modes(cfg: dict) -> dict:
    return {k: (cfg["indices"].get(k) or {}).get("mode", "paper") for k in INDICES}


def index_cfg(cfg: dict, index: str) -> dict:
    return {**_index_defaults(), **((cfg.get("indices") or {}).get(index) or {})}


def load(db, user_id: int) -> dict:
    row = (db.query(StrategyConfig)
             .filter(StrategyConfig.user_id == user_id,
                     StrategyConfig.strategy_name == CONFIG_NAME).first())
    stored = _migrate((row.config or {}) if row else {})
    # merge onto defaults, so a setting added later always has a value
    return _merge(DEFAULTS, {k: v for k, v in stored.items() if k in DEFAULTS})


def save(db, user_id: int, updates: dict) -> dict:
    current = load(db, user_id)
    cleaned = clean(updates, current)
    merged = _merge(current, cleaned)
    if merged["entry_from"] >= merged["entry_until"]:
        raise ValueError("the entry window must start before it ends")
    row = (db.query(StrategyConfig)
             .filter(StrategyConfig.user_id == user_id,
                     StrategyConfig.strategy_name == CONFIG_NAME).first())
    if row is None:
        db.add(StrategyConfig(user_id=user_id, strategy_name=CONFIG_NAME, config=merged))
    else:
        row.config = merged
    db.commit()
    return load(db, user_id)


# ── exit levels, shared by the desk and the backtest ────────────────────────
TICK = 0.05


def _ceil_tick(x: float) -> float:
    import math
    return round(math.ceil(round(float(x) / TICK, 6)) * TICK, 2)


def _floor_tick(x: float) -> float:
    import math
    return round(math.floor(round(float(x) / TICK, 6)) * TICK, 2)


def target_price(fill: float, spec: dict) -> float:
    """Target from the fill. Rounded UP to the tick, so it is never below what was asked."""
    kind, v = spec.get("kind", "multiple"), float(spec.get("value", 2.0))
    if kind == "points":
        raw = fill + v
    elif kind == "percent":
        raw = fill * (1 + v / 100.0)
    else:
        raw = fill * v
    return _ceil_tick(raw)


def stop_price(fill: float, spec: dict) -> float | None:
    """Stop from the fill, or None when the stop is off. Rounded DOWN to the tick, and never
    below one tick, so a stop can always be placed."""
    if not spec or not spec.get("enabled"):
        return None
    kind, v = spec.get("kind", "percent"), float(spec.get("value", 30.0))
    if kind == "points":
        raw = fill - v
    elif kind == "multiple":
        raw = fill * v
    else:
        raw = fill * (1 - v / 100.0)
    return max(TICK, _floor_tick(raw))


def describe_exits(icfg: dict) -> str:
    t = icfg.get("target") or {}
    s = icfg.get("stop") or {}
    tk, tv = t.get("kind"), t.get("value")
    tgt = (f"{tv:g}x premium" if tk == "multiple" else f"premium + {tv:g} pts" if tk == "points"
           else f"premium + {tv:g}%")
    if not s.get("enabled"):
        return f"target {tgt}, no stop"
    sk, sv = s.get("kind"), s.get("value")
    stp = (f"{sv:g}x premium" if sk == "multiple" else f"premium - {sv:g} pts" if sk == "points"
           else f"premium - {sv:g}%")
    return f"target {tgt}, stop {stp}"
