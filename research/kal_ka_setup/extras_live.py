"""
Live fetchers for the "fundamentals" tiles that used to require editing
DATA_DIR/kal_ka_setup/extras.json by hand:

    • USD / INR           — Yahoo Finance INR=X
    • Brent crude         — Yahoo Finance BZ=F
    • India VIX           — Yahoo Finance ^INDIAVIX
    • NIFTY trailing P/E  — NSE Indiacharts public endpoint (best-effort)
    • RBI Repo rate       — hardcoded to the current policy rate (changes
                             only 4-6 times a year; one line in a code
                             bump beats a mandatory JSON upload).

All network calls share the 5-minute in-process cache from globals.py and
share its urllib-based GET so no new dependency is introduced. If any one
feed fails the tile is simply dropped from the response; it never breaks
the Technicals card.
"""
from __future__ import annotations

import json
import re
import time
import urllib.error
import urllib.request
from typing import Optional

from core.logger import get_logger
from research.kal_ka_setup.globals import _fetch_one as _yahoo_fetch

logger = get_logger("research.kal_ka_setup.extras_live")

# RBI Monetary Policy Committee last set the repo rate. Edit this one line
# when the MPC changes rates (announcement dates known 2+ months ahead).
RBI_REPO_PCT = 6.50

_NSE_PE_URL = "https://www.nseindia.com/api/allIndices"
_NSE_HEADERS = {
    "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
                  "(KHTML, like Gecko) Chrome/120.0 Safari/537.36",
    "Accept": "application/json,*/*;q=0.5",
    "Accept-Language": "en-US,en;q=0.9",
    "Referer": "https://www.nseindia.com/",
}
_NSE_CACHE_TTL_S = 300
_nse_cache: dict = {"at": 0.0, "pe": None}


def _fetch_nifty_pe() -> Optional[float]:
    """NSE allIndices endpoint carries trailing P/E per index. Needs a
    cookie handshake, so we hit the home page first in the same opener."""
    now = time.time()
    if _nse_cache["pe"] is not None and (now - _nse_cache["at"]) < _NSE_CACHE_TTL_S:
        return _nse_cache["pe"]
    try:
        opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor())
        req1 = urllib.request.Request("https://www.nseindia.com/", headers=_NSE_HEADERS)
        with opener.open(req1, timeout=5) as _:
            pass
        req2 = urllib.request.Request(_NSE_PE_URL, headers=_NSE_HEADERS)
        with opener.open(req2, timeout=5) as resp:
            raw = resp.read()
        data = json.loads(raw.decode("utf-8", errors="ignore"))
        for row in (data.get("data") or []):
            if str(row.get("indexSymbol") or "").upper() in ("NIFTY 50", "NIFTY"):
                pe = row.get("pe")
                if pe is not None:
                    val = float(pe)
                    _nse_cache.update({"at": now, "pe": val})
                    return val
    except (urllib.error.URLError, urllib.error.HTTPError,
            json.JSONDecodeError, ValueError, TimeoutError) as exc:
        logger.debug("NSE P/E fetch failed: %s", exc)
    return None


def fetch() -> dict:
    """Returns the Technicals-extras payload with as many live values as we
    can grab. Shape matches what the frontend already renders."""
    out: dict = {}
    sources: dict = {}

    usd = _yahoo_fetch("INR=X")
    if usd and isinstance(usd.get("close"), (int, float)):
        out["usd_inr"] = round(usd["close"], 2)
        sources["usd_inr"] = "yahoo"

    brent = _yahoo_fetch("BZ=F")
    if brent and isinstance(brent.get("close"), (int, float)):
        out["brent"] = round(brent["close"], 2)
        sources["brent"] = "yahoo"

    vix = _yahoo_fetch("^INDIAVIX")
    if vix and isinstance(vix.get("close"), (int, float)):
        out["india_vix"] = round(vix["close"], 2)
        sources["india_vix"] = "yahoo"

    pe = _fetch_nifty_pe()
    if pe is not None:
        out["pe_nifty"] = round(pe, 2)
        sources["pe_nifty"] = "nse"

    out["repo"] = f"{RBI_REPO_PCT:.2f}%"
    sources["repo"] = "static-rbi"

    out["_sources"] = sources
    return out
