# Codex trading setup

This repository uses Codex-native project configuration:

1. **TradingView MCP** — `.codex/config.toml` registers a read-only community MCP server pinned to commit `fd405ae7999f174bbd548d6313f1963d8ad2785c`. Its documented tools return indicator snapshots and historical OHLCV data; it cannot place orders.
2. **Trading analyst agent** — `.codex/agents/trading-analyst.toml` defines a read-only analysis role, registered in `.codex/config.toml`.
3. **Day Trader skill** — `.agents/skills/day-trader/SKILL.md` applies the repository's existing US swing and monthly momentum rules.
4. **Screener Data Reliability skill** — the pre-existing stale-data/SEC diagnostic skill is available to Codex at `.agents/skills/screener-data-reliability/SKILL.md`.

## Prerequisites and use

Install `uv` on the machine running Codex. Trust this repository in Codex so its project-level `.codex/config.toml` is loaded. Codex may ask to approve the MCP server before starting it. The first start downloads the pinned package and its dependencies. If `uv` or network access is unavailable, the MCP server will not start; the role and skill instructions remain usable.

Ask Codex to delegate stock analysis to the `trading_analyst` role, or invoke `$day-trader` for the skill. Invoke `$screener-data-reliability` when diagnosing stale or missing screener data. For TradingView checks, provide the exchange, ticker, and timeframe.

The MCP package is an independent community project, not an official TradingView product. Its data can be delayed or incomplete. Treat it as a secondary cross-check; the project's point-in-time SEC checks and data freshness rules remain authoritative for its own classifications. The analyst role is read-only and does not execute or route trades.
