"""
Global indices auto-fetcher — Dow, S&P, Nasdaq, Nikkei, Hang Seng, KOSPI,
FTSE, DAX plus Brent / Crude / Gold / USDINR, from Yahoo Finance's public
chart endpoint. No API key, no paid feed.

Cached 5 minutes in-process so we don't hammer Yahoo on every 25s poll.

If the fetch fails (Yahoo rate-limited, network issue), caller falls back to
the user's manual ``globals.json`` as before, and finally to the "not wired"
placeholder.

Nothing in the rest of the repo imports Yahoo or adds a new dependency —
only ``urllib`` which is in the stdlib. Isolated.
"""
from __future__ import annotations

import json
import threading
import time
import urllib.error
import urllib.request
from typing import Optional

from core.logger import get_logger

logger = get_logger("research.kal_ka_setup.globals")

# Short list the UI shows first — US + Asia + India-adjacent macro.
DEFAULT_TICKERS = [
    ("Sensex",    "^BSESN"),
    ("Nifty 50",  "^NSEI"),
    ("Bank Nifty","^NSEBANK"),
    ("Dow",       "^DJI"),
    ("S&P 500",   "^GSPC"),
    ("Nasdaq",    "^IXIC"),
    ("Nikkei",    "^N225"),
    ("Hang Seng", "^HSI"),
    ("KOSPI",     "^KS11"),
    ("FTSE 100",  "^FTSE"),
    ("DAX",       "^GDAXI"),
    ("Brent",     "BZ=F"),
    ("Crude WTI", "CL=F"),
    ("Gold",      "GC=F"),
    ("USD / INR", "INR=X"),
]

# Yahoo chart endpoint — the only one that still works without a crumb / cookie.
_URL = "https://query1.finance.yahoo.com/v8/finance/chart/{sym}?range=1d&interval=1d&includePrePost=false"
_HEADERS = {
    "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
                  "(KHTML, like Gecko) Chrome/120.0 Safari/537.36",
    "Accept": "application/json,*/*;q=0.5",
}
_TIMEOUT_S = 8
_CACHE_TTL_S = 300        # 5 minutes
_RETRY_ATTEMPTS = 2       # one retry on transient throttle / network blip

_lock = threading.Lock()
_cache: dict[str, dict] = {}  # ticker → {"at": ts, "payload": {...}}


def _fetch_one(ticker: str) -> Optional[dict]:
    """One ticker → {close, change, change_pct} or None."""
    now = time.time()
    with _lock:
        c = _cache.get(ticker)
        if c and (now - c["at"]) < _CACHE_TTL_S:
            return c["payload"]
    url = _URL.format(sym=urllib.request.quote(ticker, safe=""))
    last_exc = None
    data = None
    for attempt in range(_RETRY_ATTEMPTS):
        try:
            req = urllib.request.Request(url, headers=_HEADERS)
            with urllib.request.urlopen(req, timeout=_TIMEOUT_S) as resp:
                raw = resp.read()
            data = json.loads(raw.decode("utf-8", errors="ignore"))
            break
        except (urllib.error.URLError, urllib.error.HTTPError,
                json.JSONDecodeError, TimeoutError) as exc:
            last_exc = exc
            # Quick back-off between attempts — still well under the 5-min cache TTL.
            if attempt + 1 < _RETRY_ATTEMPTS:
                time.sleep(0.4)
    if data is None:
        logger.debug("globals fetch failed for %s after %d tries: %s",
                     ticker, _RETRY_ATTEMPTS, last_exc)
        return None
    try:
        result = (((data.get("chart") or {}).get("result") or [None])[0]) or {}
        meta = result.get("meta") or {}
        close = float(meta.get("regularMarketPrice") or 0.0)
        prev = float(meta.get("chartPreviousClose") or meta.get("previousClose") or 0.0)
        if close <= 0 or prev <= 0:
            return None
        change = close - prev
        change_pct = (change / prev) * 100.0
        payload = {
            "close": round(close, 2),
            "prev_close": round(prev, 2),
            "change": round(change, 2),
            "change_pct": round(change_pct, 2),
            "currency": meta.get("currency"),
            "exchange": meta.get("exchangeName"),
        }
        with _lock:
            _cache[ticker] = {"at": now, "payload": payload}
        return payload
    except Exception as exc:
        logger.debug("globals parse failed for %s: %s", ticker, exc)
        return None


def fetch(tickers: Optional[list[tuple[str, str]]] = None) -> dict:
    """Fetch a batch; returns ``{"ok": bool, "rows": [...], "source": str}``.

    One sequential loop (Yahoo is OK with 15 serial requests under its rate
    limit). The cache makes the common case a no-op. If every single fetch
    fails, ``ok`` is False and the caller can fall back to the manual JSON.
    """
    tickers = tickers or DEFAULT_TICKERS
    rows = []
    ok_count = 0
    for name, sym in tickers:
        payload = _fetch_one(sym)
        if payload is None:
            rows.append({"name": name, "symbol": sym, "ok": False,
                         "close": None, "change": None, "change_pct": None})
        else:
            ok_count += 1
            rows.append({"name": name, "symbol": sym, "ok": True, **payload})
    return {"ok": ok_count > 0, "fetched": ok_count, "total": len(rows),
            "source": "yahoo_finance", "rows": rows}
