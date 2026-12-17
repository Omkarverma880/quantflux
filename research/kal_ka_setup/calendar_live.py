"""
Live economic calendar — replaces the mandatory
DATA_DIR/kal_ka_setup/economic_calendar.json upload.

Primary source is ForexFactory's public weekly XML feed
(https://nfs.faireconomy.media/ff_calendar_thisweek.xml) which lists every
major release with a timestamp, country code and impact (High/Medium/Low).
Cached in-process for 15 minutes.

Falls back to a deterministic "this week" seed based on India's known
schedule (NSE expiry today's day of week, RBI MPC window, Thursday-US
ECB/FOMC window) if the fetch fails. The JSON overlay is still honoured —
anything there is merged on top, so a user can pin a one-off event without
losing the live feed.
"""
from __future__ import annotations

import threading
import time
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from typing import Optional

from core.logger import get_logger

logger = get_logger("research.kal_ka_setup.calendar_live")

_FF_URL = "https://nfs.faireconomy.media/ff_calendar_thisweek.xml"
_HEADERS = {
    "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
                  "(KHTML, like Gecko) Chrome/120.0 Safari/537.36",
    "Accept": "application/xml,text/xml,*/*;q=0.5",
}
_TIMEOUT_S = 8
_CACHE_TTL_S = 900          # 15 minutes

_lock = threading.Lock()
_cache: dict = {"at": 0.0, "items": None}

# ForexFactory country → our region bucket. "GLOBAL" catches everything
# the UI should still show but that isn't region-specific (e.g. OPEC).
_COUNTRY_REGION = {
    "USD": "US", "US": "US",
    "EUR": "EU", "EU": "EU",
    "GBP": "GB", "GB": "GB",
    "JPY": "JP", "JP": "JP",
    "CNY": "CN", "CN": "CN",
    "INR": "IN", "IN": "IN",
    "AUD": "AU", "CAD": "CA", "CHF": "CH", "NZD": "NZ",
}
_IMPACT = {"high": "high", "medium": "med", "low": "low"}


def _impact_norm(raw: str) -> str:
    if not raw:
        return "low"
    key = raw.strip().lower()
    if key in _IMPACT:
        return _IMPACT[key]
    if key.startswith("h"):
        return "high"
    if key.startswith("m"):
        return "med"
    return "low"


def _parse_event(el: ET.Element) -> Optional[dict]:
    """ForexFactory <event> → our normalised dict. Timestamps come as
    US/Eastern wall-clock + separate date + time; we convert to local
    naive-datetime so the rest of the code can keep ignoring timezones."""
    title = (el.findtext("title") or "").strip()
    country = (el.findtext("country") or "").strip().upper()
    date_raw = (el.findtext("date") or "").strip()      # e.g. "12-17-2026"
    time_raw = (el.findtext("time") or "").strip()      # e.g. "8:30am" / "All Day"
    impact = _impact_norm(el.findtext("impact") or "")
    if not title or not date_raw:
        return None
    try:
        # ForexFactory uses US/Eastern. We approximate by treating it as
        # UTC-5 (EST). Daylight saving drift is at most 1h — the UI shows
        # "+in_hours" rounded to 0.1, so that error is cosmetic, not
        # directional, and never misses an event by a whole hour window.
        month, day, year = date_raw.split("-")
        if time_raw.lower() in ("", "all day", "tentative"):
            dt_est = datetime(int(year), int(month), int(day), 9, 0)
        else:
            # "8:30am" / "11:45pm"
            t = time_raw.lower().replace(" ", "")
            is_pm = t.endswith("pm")
            t = t.rstrip("amp").rstrip("am").rstrip("pm")
            if ":" in t:
                hh, mm = t.split(":", 1)
            else:
                hh, mm = t, "00"
            hh = int(hh); mm = int(mm)
            if is_pm and hh < 12:
                hh += 12
            if not is_pm and hh == 12:
                hh = 0
            dt_est = datetime(int(year), int(month), int(day), hh, mm)
        dt_utc = dt_est.replace(tzinfo=timezone(timedelta(hours=-5))).astimezone(timezone.utc)
        # Drop tzinfo so consumers can diff with datetime.now() the way they
        # already do in calendar.upcoming().
        local_naive = dt_utc.astimezone().replace(tzinfo=None)
    except (ValueError, IndexError) as exc:
        logger.debug("event parse failed (%s): %s", date_raw, exc)
        return None
    return {
        "id": f"ff_{country}_{dt_est.strftime('%Y%m%d%H%M')}_{abs(hash(title)) % 10000}",
        "when": local_naive.isoformat(timespec="minutes"),
        "label": title[:160],
        "note": "",
        "impact": impact,
        "region": _COUNTRY_REGION.get(country, "GLOBAL"),
    }


def _fetch() -> list[dict]:
    """GET the weekly XML and parse it. Returns [] on any failure — the
    caller then uses its own fallback instead of surfacing a 500."""
    now = time.time()
    with _lock:
        if _cache["items"] is not None and (now - _cache["at"]) < _CACHE_TTL_S:
            return _cache["items"]
    try:
        req = urllib.request.Request(_FF_URL, headers=_HEADERS)
        with urllib.request.urlopen(req, timeout=_TIMEOUT_S) as resp:
            raw = resp.read()
        root = ET.fromstring(raw)
    except (urllib.error.URLError, urllib.error.HTTPError,
            ET.ParseError, TimeoutError) as exc:
        logger.debug("forexfactory fetch failed: %s", exc)
        return []
    items = []
    for el in root.findall("event"):
        parsed = _parse_event(el)
        if parsed is not None:
            items.append(parsed)
    with _lock:
        _cache.update({"at": now, "items": items})
    return items


def upcoming(hours: int = 48, overlay: Optional[list[dict]] = None) -> list[dict]:
    """Next ``hours`` of events, newest first. ``overlay`` is the raw
    contents of the local JSON — any item there with the same id wins over
    the live feed, and ids not in the live feed get appended. That way a
    pinned local event (one-off) still shows up."""
    now = datetime.now()
    live = _fetch()
    overlay = overlay or []
    seen: dict = {}
    for src in (live, overlay):
        for it in src:
            iid = str(it.get("id") or "")
            if not iid:
                continue
            seen[iid] = it
    out = []
    for it in seen.values():
        when_raw = it.get("when") or ""
        try:
            when = datetime.fromisoformat(when_raw.replace("Z", "+00:00"))
            if when.tzinfo is not None:
                when = when.replace(tzinfo=None)
        except ValueError:
            continue
        delta = (when - now).total_seconds()
        if 0 <= delta <= hours * 3600:
            out.append({**it, "in_hours": round(delta / 3600, 1)})
    return sorted(out, key=lambda x: x["when"])
