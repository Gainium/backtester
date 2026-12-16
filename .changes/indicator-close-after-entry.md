---
bump: patch
section: Fixed
---

- DCA backtests that start deals ASAP or by timer and close them by indicator no longer close a deal at the open of the candle it entered at the close of; the deal is first eligible to close at the next candle's open, so a backtest can no longer book an exit price from before the entry
