# Trading assistant setup

This change adds three project-scoped components for Claude Code:

1. **TradingView MCP** — `.mcp.json` starts the read-only `mcp-tradingview-server` from the pinned upstream commit `fd405ae7999f174bbd548d6313f1963d8ad2785c`. Its documented tools read indicator snapshots and historical OHLCV data. It does not place orders and does not require TradingView login cookies.
2. **Trading analyst agent** — `.claude/agents/trading-analyst.md` reads project candidate data and explains portfolio/risk context. It has read-only file tools.
3. **Day Trader skill** — `.claude/skills/day-trader/SKILL.md` applies this repository's existing swing and monthly momentum rules and data-freshness checks.

## Prerequisite

Install `uv` on the machine running Claude Code. On the next Claude Code start, approve the project-scoped `tradingview` MCP server when prompted. The first start downloads the pinned public package and its dependencies. If network access or `uvx` is unavailable, the MCP server will not start; the agent and skill instructions remain available.

## Use

- Ask Claude Code to use the `trading-analyst` agent for candidate and portfolio analysis.
- The `day-trader` skill is available to the agent and can also be invoked directly.
- Ask for TradingView indicator or historical OHLCV cross-checks by ticker, exchange, and timeframe.

The MCP package is an independent community project, not an official TradingView product. Its data is supplementary and may be delayed or incomplete. The project screener's point-in-time SEC checks and reference-date rules remain authoritative for its own classifications. Review the upstream source and license before use in a production environment.
