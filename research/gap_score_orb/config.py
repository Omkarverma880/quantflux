"""
Per-user config for the Gap+Score+ORB strategy. Persisted in the shared
StrategyConfig table under its own name so it survives restarts and never
collides with Auto Trade or Scalper.

Each index (NIFTY / SENSEX / BANKNIFTY) carries its own:
    enabled, mode (paper|live), product (option|future), lots, itm_points,
    expiry_kind, flat_gap_policy

Shared knobs:
    running (desk master switch), entry_start/cutoff, squareoff,
    score_max_age_min, kill_switch, kill_reason
"""
from __future__ import annotations

from copy import deepcopy

from core.models import StrategyConfig

CONFIG_NAME = "gap_score_orb"
INDICES = ("NIFTY", "SENSEX", "BANKNIFTY")
MODES = ("paper", "live")
PRODUCTS = ("option", "future")
EXPIRY_KINDS = ("weekly", "monthly")
FLAT_GAP_POLICIES = ("skip", "trade")                  # spec default: SKIP
ITM_POINTS = {"NIFTY": (0, 50, 100, 150, 200),
              "SENSEX": (0, 100, 200, 300),
              "BANKNIFTY": (0, 100, 200, 300)}

# Hard clamps so the UI can never push the engine past 15:30.
LATEST_SQUAREOFF = 15 * 60 + 29


def _index_defaults() -> dict:
    return {
        "enabled": True,
        "mode": "paper",
        "product": "option",
        "lots": 1,
        "itm_points": 0,
        "expiry_kind": "weekly",
        "flat_gap_policy": "skip",                     # spec §18 default
    }


DEFAULTS: dict = {
    "running": True,                                   # master auto-entry gate
    "indices": {k: _index_defaults() for k in INDICES},
    # ── timing per spec §18 ──
    "opening_start_min": 9 * 60 + 15,                  # 09:15 — read-only
    "opening_end_min": 9 * 60 + 19,                    # 09:19 — read-only
    "score_read_min": 9 * 60 + 19,                     # closed 09:19 bar
    "entry_start_min": 9 * 60 + 20,                    # 09:20
    "entry_cutoff_min": 14 * 60 + 50,                  # 14:50
    "squareoff_min": 15 * 60 + 15,                     # 15:15
    # ── safety ──
    "score_max_age_min": 3,                            # tape must be fresh
    "kill_switch": False,
    "kill_reason": "",
    "max_entry_attempts": 2,
}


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


def _clean_index(key: str, raw: dict) -> dict:
    out = _index_defaults()
    if not isinstance(raw, dict):
        return out
    out["enabled"] = bool(raw.get("enabled", True))
    mode = str(raw.get("mode", "paper")).lower()
    out["mode"] = mode if mode in MODES else "paper"
    product = str(raw.get("product", "option")).lower()
    out["product"] = product if product in PRODUCTS else "option"
    try:
        out["lots"] = max(1, min(int(raw.get("lots", 1)), 50))
    except (TypeError, ValueError):
        out["lots"] = 1
    try:
        itm = int(raw.get("itm_points", 0))
    except (TypeError, ValueError):
        itm = 0
    allowed = ITM_POINTS.get(key, (0,))
    out["itm_points"] = itm if itm in allowed else allowed[0]
    ek = str(raw.get("expiry_kind", "weekly")).lower()
    out["expiry_kind"] = ek if ek in EXPIRY_KINDS else "weekly"
    fg = str(raw.get("flat_gap_policy", "skip")).lower()
    out["flat_gap_policy"] = fg if fg in FLAT_GAP_POLICIES else "skip"
    return out


def _clean(raw: dict) -> dict:
    out = deepcopy(DEFAULTS)
    if not isinstance(raw, dict):
        return out
    if "running" in raw:
        out["running"] = bool(raw["running"])
    for k in INDICES:
        out["indices"][k] = _clean_index(k, (raw.get("indices") or {}).get(k) or {})
    for k, lo, hi in (
        ("entry_start_min",  9 * 60 + 20, LATEST_SQUAREOFF - 1),
        ("entry_cutoff_min", 9 * 60 + 25, LATEST_SQUAREOFF - 1),
        ("squareoff_min",    10 * 60,     LATEST_SQUAREOFF),
    ):
        if k in raw:
            out[k] = _clamp_minute(raw[k], lo, hi)
    if "score_max_age_min" in raw:
        try:
            out["score_max_age_min"] = max(1, min(int(raw["score_max_age_min"]), 60))
        except (TypeError, ValueError):
            pass
    if "kill_switch" in raw:
        out["kill_switch"] = bool(raw["kill_switch"])
    if "kill_reason" in raw:
        out["kill_reason"] = str(raw.get("kill_reason") or "")[:300]
    return out


def load(db, user_id: int) -> dict:
    row = (db.query(StrategyConfig)
             .filter(StrategyConfig.user_id == user_id,
                     StrategyConfig.strategy_name == CONFIG_NAME).first())
    data = (row.config or {}) if row else {}
    return _clean(data)


def save(db, user_id: int, updates: dict) -> dict:
    cur = load(db, user_id)
    # deep-merge indices so a partial update doesn't wipe other knobs
    if isinstance(updates, dict):
        merged = deepcopy(cur)
        for k, v in updates.items():
            if k == "indices" and isinstance(v, dict):
                for ik, iv in v.items():
                    merged["indices"][ik] = {**merged["indices"].get(ik, {}),
                                             **(iv or {})}
            else:
                merged[k] = v
        updates = merged
    clean = _clean(updates)
    row = (db.query(StrategyConfig)
             .filter(StrategyConfig.user_id == user_id,
                     StrategyConfig.strategy_name == CONFIG_NAME).first())
    if row is None:
        row = StrategyConfig(user_id=user_id, strategy_name=CONFIG_NAME, config=clean)
        db.add(row)
    else:
        row.config = clean
    db.commit()
    return clean
