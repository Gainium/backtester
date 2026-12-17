---
bump: patch
section: Fixed
---

- Backtests: a deal opened at a candle's close (ASAP start with indicator settings) is no longer closed inside that same candle at a price from before its entry; its first take-profit, stop-loss and DCA check is on the next candle.
