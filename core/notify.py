"""
Telegram notification layer — shared across the whole application.

Supports two independent bots:
  • Bot A ("a") — the original universal bot (DB key ``telegram``); default.
  • Bot B ("b") — a second bot (DB key ``telegram_b``) modules can opt into.

Each module chooses which bot to send through. Configured once in Settings →
Telegram. Persisted in PostgreSQL (survives Railway redeploys). Stdlib-only,
non-blocking, fails soft. All functions default to bot="a" for backward
compatibility with existing callers.
"""
from __future__ import annotations

import json
import time as _time
import urllib.parse
import urllib.request

from config import settings
from core.logger import get_logger

logger = get_logger("notify")

# DB key per bot. Bot A keeps the original key (+ legacy-file migration).
_KEYS = {"a": "telegram", "b": "telegram_b"}
_LABELS = {"a": "Bot A", "b": "Bot B"}
_FILE = settings.DATA_DIR / "telegram.json"      # legacy, Bot A only
_DEFAULT = {"enabled": False, "bot_token": "", "chat_id": ""}

# per-bot in-memory cache so frequent enabled()/send() checks don't hit the DB
_cache: dict = {}
_CACHE_TTL = 20.0


def _dbkey(bot: str) -> str:
    return _KEYS.get(bot, _KEYS["a"])


def _norm(d: dict) -> dict:
    return {"enabled": bool(d.get("enabled")),
            "bot_token": str(d.get("bot_token") or ""),
            "chat_id": str(d.get("chat_id") or "")}


def _read_file() -> dict:
    try:
        if _FILE.exists():
            return _norm(json.loads(_FILE.read_text()) or {})
    except Exception as exc:
        logger.debug("telegram file read failed: %s", exc)
    return dict(_DEFAULT)


def _write_to_db(db, bot: str, cfg: dict) -> None:
    from core.models import AppSetting
    key = _dbkey(bot)
    row = db.query(AppSetting).filter(AppSetting.key == key).first()
    if row:
        row.value = cfg
    else:
        db.add(AppSetting(key=key, value=cfg))
    db.commit()


def _load_from_db(bot: str) -> dict:
    from core.database import get_db_session
    from core.models import AppSetting
    db = get_db_session()
    try:
        row = db.query(AppSetting).filter(AppSetting.key == _dbkey(bot)).first()
        if row and row.value:
            return _norm(row.value)
        if bot == "a":       # one-time legacy-file migration for the original bot
            filecfg = _read_file()
            if filecfg.get("bot_token") or filecfg.get("chat_id"):
                _write_to_db(db, "a", filecfg)
                return filecfg
        return dict(_DEFAULT)
    except Exception as exc:
        logger.debug("telegram DB read failed (%s)", exc)
        return _read_file() if bot == "a" else dict(_DEFAULT)
    finally:
        db.close()


def load_config(bot: str = "a") -> dict:
    now = _time.monotonic()
    c = _cache.get(bot)
    if c and now - c["ts"] < _CACHE_TTL:
        return dict(c["value"])
    cfg = _load_from_db(bot)
    _cache[bot] = {"value": cfg, "ts": now}
    return dict(cfg)


def save_config(partial: dict, bot: str = "a") -> dict:
    cfg = load_config(bot)
    for k in ("enabled", "bot_token", "chat_id"):
        if partial and k in partial and partial[k] is not None:
            cfg[k] = bool(partial[k]) if k == "enabled" else str(partial[k])
    cfg = _norm(cfg)
    from core.database import get_db_session
    db = get_db_session()
    try:
        _write_to_db(db, bot, cfg)
    except Exception as exc:
        db.rollback()
        logger.error("telegram DB save failed: %s", exc)
    finally:
        db.close()
    if bot == "a":                       # best-effort legacy file mirror (Bot A only)
        try:
            _FILE.parent.mkdir(parents=True, exist_ok=True)
            _FILE.write_text(json.dumps(cfg, indent=2))
        except Exception:
            pass
    _cache[bot] = {"value": dict(cfg), "ts": _time.monotonic()}
    return cfg


def _send_raw(bot_token: str, chat_id: str, text: str, timeout: float = 6.0) -> dict:
    if not bot_token or not chat_id:
        return {"ok": False, "error": "Bot token / chat id not configured"}
    url = f"https://api.telegram.org/bot{bot_token}/sendMessage"
    data = urllib.parse.urlencode({
        "chat_id": chat_id, "text": text,
        "parse_mode": "HTML", "disable_web_page_preview": "true",
    }).encode()
    try:
        with urllib.request.urlopen(urllib.request.Request(url, data=data), timeout=timeout) as resp:
            body = json.loads(resp.read().decode())
        return {"ok": bool(body.get("ok")), "error": None if body.get("ok") else body.get("description")}
    except Exception as exc:
        logger.debug("telegram send failed: %s", exc)
        return {"ok": False, "error": str(exc)}


def send(text: str, bot: str = "a", cfg: dict | None = None) -> dict:
    """Send using the selected bot's config. No-op (soft) if disabled/unconfigured."""
    cfg = cfg or load_config(bot)
    if not cfg.get("enabled"):
        return {"ok": False, "error": "Telegram disabled"}
    return _send_raw(cfg["bot_token"], cfg["chat_id"], text)


def test(bot_token: str, chat_id: str) -> dict:
    return _send_raw(bot_token, chat_id, "✅ <b>QuantFlux</b> — Telegram connected successfully.")


def enabled(bot: str = "a") -> bool:
    c = load_config(bot)
    return bool(c["enabled"] and c["bot_token"] and c["chat_id"])


# ── Per-strategy Telegram preferences ────────────────────────────────────
#
# One central AppSetting row (key: ``strategy_telegram_prefs``) holds a dict
# keyed by strategy slug: {"scalper": {enabled, bot}, ...}. A missing or
# never-saved strategy falls back to the default — enabled=True, bot="b" —
# as the user asked. Writes merge, so saving one strategy never touches the
# others; this is the "cannot disappear" contract.

_STRATEGY_PREFS_KEY = "strategy_telegram_prefs"
STRATEGY_KEYS = ("scalper", "oi_autotrade", "gap_score_orb")
_STRATEGY_DEFAULT = {"enabled": True, "bot": "b"}
_prefs_cache: dict = {"value": None, "ts": 0.0}


def _norm_pref(d: dict | None) -> dict:
    d = d or {}
    bot = str(d.get("bot") or "b").lower()
    if bot not in ("a", "b"):
        bot = "b"
    return {"enabled": bool(d.get("enabled", True)), "bot": bot}


def _load_strategy_prefs() -> dict:
    now = _time.monotonic()
    if _prefs_cache["value"] is not None and now - _prefs_cache["ts"] < _CACHE_TTL:
        return dict(_prefs_cache["value"])
    from core.database import get_db_session
    from core.models import AppSetting
    out: dict = {}
    db = get_db_session()
    try:
        row = db.query(AppSetting).filter(AppSetting.key == _STRATEGY_PREFS_KEY).first()
        raw = (row.value or {}) if row else {}
        if isinstance(raw, dict):
            for k, v in raw.items():
                if isinstance(v, dict):
                    out[str(k)] = _norm_pref(v)
    except Exception as exc:
        logger.debug("strategy telegram prefs read failed: %s", exc)
    finally:
        db.close()
    _prefs_cache["value"] = out
    _prefs_cache["ts"] = now
    return dict(out)


def get_strategy_prefs() -> dict:
    """Full map with defaults filled in for every known strategy."""
    stored = _load_strategy_prefs()
    return {k: _norm_pref(stored.get(k) or _STRATEGY_DEFAULT) for k in STRATEGY_KEYS}


def get_strategy_pref(key: str) -> dict:
    stored = _load_strategy_prefs()
    return _norm_pref(stored.get(key) or _STRATEGY_DEFAULT)


def save_strategy_prefs(partial: dict) -> dict:
    """Merge-save — only the strategies supplied are touched. Others are kept."""
    if not isinstance(partial, dict):
        return get_strategy_prefs()
    from core.database import get_db_session
    from core.models import AppSetting
    db = get_db_session()
    try:
        row = db.query(AppSetting).filter(AppSetting.key == _STRATEGY_PREFS_KEY).first()
        current = {}
        if row and isinstance(row.value, dict):
            for k, v in row.value.items():
                if isinstance(v, dict):
                    current[str(k)] = _norm_pref(v)
        for k, v in partial.items():
            if k in STRATEGY_KEYS and isinstance(v, dict):
                current[k] = _norm_pref({**current.get(k, _STRATEGY_DEFAULT), **v})
        if row:
            row.value = current
        else:
            db.add(AppSetting(key=_STRATEGY_PREFS_KEY, value=current))
        db.commit()
    except Exception as exc:
        db.rollback()
        logger.error("strategy telegram prefs save failed: %s", exc)
    finally:
        db.close()
    _prefs_cache["value"] = None
    _prefs_cache["ts"] = 0.0
    return get_strategy_prefs()


def notify_strategy_order(strategy_key: str, text: str) -> None:
    """Fire-and-forget Telegram alert for an order the named strategy just placed.

    Never raises — a telegram failure must not break an order path. Reads the
    per-strategy preference (default: enabled, Bot B). A disabled strategy or
    an unconfigured bot results in a silent no-op.
    """
    try:
        pref = get_strategy_pref(strategy_key)
        if not pref.get("enabled"):
            return
        bot = pref.get("bot") or "b"
        if not enabled(bot):
            return
        send(text, bot=bot)
    except Exception as exc:
        logger.debug("notify_strategy_order(%s) failed: %s", strategy_key, exc)
