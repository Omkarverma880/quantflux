"""
OI bias auto-trader — buys the ATM option when the OI Lab's "who is in control" score is
decisive, targets a multiple of the premium with a GTT, and holds until the target or expiry.

    config.py         sticky settings (paper by default, live only by hand)
    contracts.py      expiry, strike and lot size from the broker's instrument master
    engine.py         the paper/live desk and every safety rule around a real order
    score_rebuild.py  the historical score, rebuilt from stored option minutes
    backtest.py       the rule over history, priced on stored option candles

Reads the OI Lab's bias tape and imports its scoring functions; changes nothing in the OI Lab.
"""
