"""
Anchored VWAP (Yesterday 1PM) — index strategy.

Anchors the VWAP calculation to a specific candle of the previous trading day
(default 13:00 IST) and trades the current session on breaks of that anchored
line. The default takes "1pm" as the anchor because that is where many desks
re-mark the day's book — a close above or below yesterday's 1pm anchored VWAP
tends to lead the overnight continuation / fade.

    engine.py   AVWAP math, per-day signal + backtest, pure-read from market_store

Isolated — reads only stored spot OHLCV, writes nothing, touches no other engine.
Backtest only; no broker path lives here.
"""
