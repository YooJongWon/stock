---
name: day-trader
description: Apply this stock project's existing US swing and monthly momentum rules to candidate and portfolio analysis.
---

# Project trading workflow

Use this skill when reviewing this repository's candidate lists or user-provided portfolio data.

## Establish the data snapshot

1. Read `web/public/data/latest-run-status.json` and the relevant candidate file before discussing a signal.
2. State each source's reference date. Treat stored JSON and CSV as dated snapshots, not live quotes.
3. If status is not successful, prices are stale, or the requested ticker is absent, say so and do not fill gaps with guesses.
4. For a TradingView comparison, state exchange, ticker, timeframe, and retrieval time. Treat MCP values as a secondary cross-check.

## Apply this project's rules

- For the US swing screener, follow filters, score, stop, target, and holding-period details in `README.md`.
- For monthly momentum, follow `MOMENTUM.md` and `web/public/data/latest-results.json`. Report the stored SPY regime and company-risk warnings.
- Keep technical candidates, final BUY/WATCH/WAIT classifications, and the user's actual holdings distinct.
- Calculate weights from current account values provided by the user. Do not assume original purchase allocations are today's values.
- Show cash and equity percentage arithmetic clearly. If horizon or risk tolerance is unknown, avoid pushing the user to deploy cash or add capital.

## Safety and data limits

This project screens and analyzes stocks; it does not execute orders. Never place or route trades, imply guaranteed returns, or present a screening result as a personalized buy instruction. Do not change the project's strategy when investigating data issues. Third-party prices and indicators may be delayed or incomplete and may differ from broker execution prices.
