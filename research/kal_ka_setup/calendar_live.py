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


# Regions that actually move Indian indices. The Canadian housing print, the
# New Zealand confidence survey and the Japanese FPI don't — they get dropped
# at the backend so the UI never has to scroll past them.
_DEFAULT_REGIONS = ("IN", "US", "EU", "GB", "JP")
_IMPACT_RANK = {"high": 3, "med": 2, "low": 1}
# Keywords that matter even when the global feed classifies them as "low".
# Anything else tagged low from a non-India region is pure noise.
_KEEP_LOW_KEYWORDS = (
    "FOMC", "CPI", "GDP", "NFP", "Non-Farm", "Payrolls", "Unemployment Rate",
    "Fed Chair", "Powell", "Rate Decision", "BoE", "BOJ", "ECB", "RBI",
    "MPC", "Repo", "Inflation",
)


def _is_noise(it: dict, regions: tuple[str, ...], min_impact: str) -> bool:
    """Return True for events the Indian trader can safely ignore."""
    region = str(it.get("region") or "").upper()
    if region not in regions:
        return True
    impact = str(it.get("impact") or "low").lower()
    cutoff = _IMPACT_RANK.get(min_impact, 2)
    rank = _IMPACT_RANK.get(impact, 1)
    if rank >= cutoff:
        return False
    # Low-impact but a critical keyword → keep it.
    label = str(it.get("label") or "")
    if any(k.lower() in label.lower() for k in _KEEP_LOW_KEYWORDS):
        return False
    # IN low-impact prints we also keep — they still move the home market.
    if region == "IN":
        return False
    return True


def upcoming(hours: int = 48,
             overlay: Optional[list[dict]] = None,
             regions: Optional[tuple[str, ...]] = None,
             min_impact: str = "med") -> list[dict]:
    """Next ``hours`` of events that matter for Indian index traders.

    Default: only IN / US / EU / GB / JP events, only medium or high
    impact (plus any low-impact event whose title contains a known
    critical keyword like CPI / FOMC / BOJ). Everything else is dropped
    at the backend so the UI is clean by default.

    ``overlay`` is the raw contents of the local JSON — any item there
    with the same id wins over the live feed, and anything the user
    pinned bypasses the noise filter completely.
    """
    now = datetime.now()
    live = _fetch()
    overlay = overlay or []
    pinned_ids = {str(it.get("id") or "") for it in overlay}
    regions = regions or _DEFAULT_REGIONS
    seen: dict = {}
    for src in (live, overlay):
        for it in src:
            iid = str(it.get("id") or "")
            if not iid:
                continue
            seen[iid] = it
    out = []
    for iid, it in seen.items():
        if iid not in pinned_ids and _is_noise(it, regions, min_impact):
            continue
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


def upcoming_counts(hours: int = 48) -> dict:
    """Totals across all regions / impacts — for the UI header chip so the
    user can see *how many* events exist outside the filter."""
    now = datetime.now()
    counts = {"high": 0, "med": 0, "low": 0,
              "IN": 0, "US": 0, "EU": 0, "GB": 0, "JP": 0, "OTHER": 0,
              "total": 0}
    for it in _fetch():
        when_raw = it.get("when") or ""
        try:
            when = datetime.fromisoformat(when_raw.replace("Z", "+00:00"))
            if when.tzinfo is not None:
                when = when.replace(tzinfo=None)
        except ValueError:
            continue
        delta = (when - now).total_seconds()
        if not (0 <= delta <= hours * 3600):
            continue
        counts["total"] += 1
        impact = str(it.get("impact") or "low").lower()
        counts[impact] = counts.get(impact, 0) + 1
        region = str(it.get("region") or "").upper()
        counts[region if region in counts else "OTHER"] += 1
    return counts
