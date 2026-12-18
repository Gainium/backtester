---
bump: patch
section: Fixed
---

- Backtests on short intervals no longer slow down with the size of the exchange price list: USD rates are looked up once per pair instead of on every bar
