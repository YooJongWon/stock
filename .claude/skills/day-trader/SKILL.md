---
name: day-trader
description: Apply the stock project's existing US swing and monthly momentum rules to candidates, portfolio sizing, and risk reviews.
---

# Project trading workflow

Use this skill when reviewing this repository's candidates or the user's portfolio.

## Establish the data snapshot

1. Read `web/public/data/latest-run-status.json` and the relevant candidate file before using a recommendation.
2. State each source's reference date. Treat stored JSON/CSV as a dated snapshot, not a live quote.
3. If status is not successful, data are stale, or the requested ticker is absent, say so and do not fill gaps with guesses.
4. For current TradingView comparisons, state exchange, ticker, timeframe, and retrieval time. Treat TradingView MCP output as a secondary cross-check.

## Apply the repository's rules

- For the US swing screener, follow the filters, scoring, stops, targets, and holding period in `README.md`.
- For monthly momentum, follow `MOMENTUM.md` and `web/public/data/latest-results.json`; respect the stored SPY regime and company-risk warnings.
- Keep technical candidates, final BUY/WATCH/WAIT classifications, and the user's actual holdings distinct.
- When reviewing allocation, calculate position weights from provided account values. Do not assume equal current weights from original purchase amounts.
- Show arithmetic for cash and equity percentages and give scenario ranges only when the investor's horizon and risk tolerance are known. If unknown, do not pressure the user to deploy cash.

## Safety and scope

This project is an analysis screener, not an order system. Never execute or route trades, imply guaranteed returns, or call a candidate a personalized buy instruction. Do not alter the project's screening strategy when investigating a data issue. Explain that third-party prices and indicators can be delayed or differ from broker execution prices.
