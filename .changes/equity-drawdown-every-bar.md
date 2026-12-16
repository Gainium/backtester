---
bump: patch
section: Fixed
---

- DCA and combo backtests measure the max equity drawdown on every bar instead of only the points drawn on the equity chart, so a dip between two chart points is no longer missed
