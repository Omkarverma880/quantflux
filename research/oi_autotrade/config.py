"""
Settings for the OI bias auto-trader.

Stored per user in ``strategy_configs`` under one name, so they survive restarts. ``mode`` is
sticky by design: it starts as paper, becomes live only when the user switches it, and stays
live until the user switches it back. Nothing in the engine ever changes it on its own.

Every value a user can send is clamped here, in one place, so the engine never has to guess
what a nonsense setting means.
"""
from __future__ import annotations

from copy import deepcopy

from core.models import StrategyConfig

CONFIG_NAME = "oi_autotrade"
INDICES = ("NIFTY", "SENSEX")
EXPIRY_KINDS = ("weekly", "monthly")

DEFAULTS: dict = {
    # The engine is always on. Paper mode only simulates, so "always running" is safe.
    "running": True,
    "mode": "paper",                         # paper | live — sticky, user-controlled only
    "indices": {
        "NIFTY": {"enabled": True, "lots": 1},
        "SENSEX": {"enabled": True, "lots": 1},
    },
    "call_threshold": 40.0,                  # score >= this buys the ATM call
    "put_threshold": -40.0,                  # score <= this buys the ATM put
    "entry_from": 10 * 60,                   # 10:00 — no entry before
    "entry_until": 15 * 60 + 15,             # 15:15 — no entry after
    "squareoff": 15 * 60 + 15,               # expiry-day square-off time
    "target_multiple": 2.0,                  # GTT target = entry price x this
    "expiry_kind": "weekly",                 # weekly | monthly
    "strike_offset": 0,                      # 0 = ATM; steps out of the money
    "max_entry_attempts": 2,                 # a rejected order may be retried once
    "score_max_age_min": 3,                  # ignore a score older than this
    "fill_timeout_s": 90,                    # cancel an unfilled entry after this
}


def _clamp_minute(v, lo=9 * 60 + 15, hi=15 * 60 + 29) -> int:
    return max(lo, min(int(v), hi))


def clean(updates: dict | None) -> dict:
    """Validate a partial update. Raises ValueError with a message the UI can show."""
    u = dict(updates or {})
    out: dict = {}
    if "running" in u:
        out["running"] = bool(u["running"])
    if "mode" in u:
        m = str(u["mode"]).lower()
        if m not in ("paper", "live"):
            raise ValueError("mode must be paper or live")
        out["mode"] = m
    if "indices" in u:
        if not isinstance(u["indices"], dict):
            raise ValueError("indices must be an object")
        idx = {}
        for k, v in u["indices"].items():
            key = str(k).upper()
            if key not in INDICES:
                raise ValueError(f"index must be one of {', '.join(INDICES)}")
            v = dict(v or {})
            entry = {}
            if "enabled" in v:
                entry["enabled"] = bool(v["enabled"])
            if "lots" in v:
                lots = int(v["lots"])
                if not 1 <= lots <= 50:
                    raise ValueError("lots must be between 1 and 50")
                entry["lots"] = lots
            idx[key] = entry
        out["indices"] = idx
    if "call_threshold" in u:
        c = float(u["call_threshold"])
        if not 0 < c <= 100:
            raise ValueError("the call threshold must be between 0 and 100")
        out["call_threshold"] = c
    if "put_threshold" in u:
        p = float(u["put_threshold"])
        if not -100 <= p < 0:
            raise ValueError("the put threshold must be between -100 and 0")
        out["put_threshold"] = p
    for k in ("entry_from", "entry_until", "squareoff"):
        if k in u:
            out[k] = _clamp_minute(u[k])
    if "target_multiple" in u:
        t = float(u["target_multiple"])
        if not 1.1 <= t <= 10:
            raise ValueError("the target multiple must be between 1.1 and 10")
        out["target_multiple"] = round(t, 2)
    if "expiry_kind" in u:
        e = str(u["expiry_kind"]).lower()
        if e not in EXPIRY_KINDS:
            raise ValueError("expiry must be weekly or monthly")
        out["expiry_kind"] = e
    if "strike_offset" in u:
        out["strike_offset"] = max(-5, min(int(u["strike_offset"]), 5))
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
                out["indices"].setdefault(ik, {}).update(iv)
        else:
            out[k] = v
    return out


def load(db, user_id: int) -> dict:
    row = (db.query(StrategyConfig)
             .filter(StrategyConfig.user_id == user_id,
                     StrategyConfig.strategy_name == CONFIG_NAME).first())
    stored = (row.config or {}) if row else {}
    # merge onto defaults, so a setting added later always has a value
    return _merge(DEFAULTS, {k: v for k, v in stored.items() if k in DEFAULTS})


def save(db, user_id: int, updates: dict) -> dict:
    cleaned = clean(updates)
    merged = _merge(load(db, user_id), cleaned)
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
