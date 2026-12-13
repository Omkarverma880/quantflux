"""
OI X-Ray 2.0 add-ons — Pattern Scanner, Footprint (approximated), Replay.

Separate from everything else on purpose. Reads only from ``market_store`` (spot OHLCV)
and ``OIBiasTick`` (the recorded minute-by-minute score + spot). Writes nothing. Does
not change any OI Lab logic, score generation or any other engine — same isolation
contract as the other new tools.

    patterns.py    candlestick patterns (Doji, Hammer, Engulfing, Morning/Evening Star,
                   Marubozu, Shooting Star, Hanging Man, Inverted Hammer) and a few
                   chart patterns (Double Top/Bottom, Rectangle) on spot OHLC.
    footprint.py   per-minute buy/sell delta APPROXIMATED from OHLCV (we do not have
                   tick-level order flow stored). Clearly labelled as an approximation
                   in the UI; CVD, imbalance and trapped-buyer/seller hints included.
    replay.py      minute-by-minute replay of the score + spot from the recorded bias
                   tape, with optional spot OHLC merged in. The UI drives play/pause.
"""
