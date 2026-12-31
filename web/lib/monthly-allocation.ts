import type { TossSnapshot } from "./toss";

export const MONTHLY_WEIGHT = 0.08;
export const MONTHLY_STOCK_COUNT = 10;
export const MONTHLY_CASH_WEIGHT = 1 - MONTHLY_WEIGHT * MONTHLY_STOCK_COUNT;
export const MONTHLY_ALLOCATION_KEY = "monthlyAllocation";
export type AllocationQuote = { referenceDate: string; capitalCents: number; checkedAt: string; signature: string };
export type MonthlyAllocation = Omit<AllocationQuote, "signature"> & { confirmedAt: string };
export type AllocationSettings = { confirmed: MonthlyAllocation | null; legacyCents: number | null };

export function usdCents(value: string | null | undefined) {
  if (typeof value !== "string" || !/^\d+(\.\d+)?$/.test(value)) return null;
  const cents = Math.round(Number(value) * 100);
  return Number.isSafeInteger(cents) ? cents : null;
}

export function allocationTicker(symbol: string) {
  return symbol.trim().toUpperCase().replace(/\./g, "-");
}

export function allocationBalance(snapshot: TossSnapshot) {
  if (!Array.isArray(snapshot.accounts) || !snapshot.accounts.length || snapshot.accountCount !== snapshot.accounts.length) return null;
  let buyingPowerCents = 0;
  let stockCents = 0;
  const holdings = new Map<string, number>();
  for (const account of snapshot.accounts) {
    const cash = usdCents(account.buyingPower?.find(({ currency }) => currency === "USD")?.amount);
    if (cash === null || !Array.isArray(account.holdings)) return null;
    buyingPowerCents += cash;
    for (const holding of account.holdings) {
      if (holding.currency !== "USD") continue;
      const value = usdCents(holding.value);
      if (value === null || typeof holding.symbol !== "string" || !holding.symbol.trim()) return null;
      const symbol = allocationTicker(holding.symbol);
      holdings.set(symbol, (holdings.get(symbol) ?? 0) + value);
      stockCents += value;
    }
  }
  const capitalCents = buyingPowerCents + stockCents;
  return Number.isSafeInteger(capitalCents) ? { buyingPowerCents, stockCents, capitalCents, holdings } : null;
}

export function estimateRebalance(
  balance: NonNullable<ReturnType<typeof allocationBalance>>, targetCents: number,
  ranked: string[], previous: string[],
) {
  const targetTickers = new Set(ranked.map(allocationTicker));
  const changes = [...targetTickers].map((ticker) => {
    const value = balance.holdings.get(ticker) ?? 0;
    return { ticker, value, target: targetCents, difference: targetCents - value };
  });
  for (const ticker of new Set(previous.map(allocationTicker))) {
    const value = balance.holdings.get(ticker) ?? 0;
    if (!targetTickers.has(ticker) && value > 0) changes.push({ ticker, value, target: 0, difference: -value });
  }
  const actions = changes.filter(({ difference }) => difference !== 0);
  const buyCents = actions.reduce((sum, { difference }) => sum + Math.max(0, difference), 0);
  const sellCents = actions.reduce((sum, { difference }) => sum + Math.max(0, -difference), 0);
  return { actions, buyCents, sellCents, cashAfterCents: balance.buyingPowerCents + sellCents - buyCents };
}

export function readAllocation(value: unknown): MonthlyAllocation | null {
  if (!value || typeof value !== "object") return null;
  const row = value as MonthlyAllocation;
  if (typeof row.referenceDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(row.referenceDate) ||
      !Number.isSafeInteger(row.capitalCents) || row.capitalCents < 0 ||
      typeof row.checkedAt !== "string" || !Number.isFinite(Date.parse(row.checkedAt)) ||
      typeof row.confirmedAt !== "string" || !Number.isFinite(Date.parse(row.confirmedAt))) return null;
  return { referenceDate: row.referenceDate, capitalCents: row.capitalCents, checkedAt: row.checkedAt, confirmedAt: row.confirmedAt };
}
