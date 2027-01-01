import type { TossSnapshot } from "./toss";

export const MONTHLY_WEIGHT = 0.08;
export const MONTHLY_STOCK_COUNT = 10;
export const MONTHLY_CASH_WEIGHT = 1 - MONTHLY_WEIGHT * MONTHLY_STOCK_COUNT;
export const MONTHLY_ALLOCATION_KEY = "monthlyAllocation";
export type AllocationQuote = { referenceDate: string; capitalCents: number; checkedAt: string; signature: string };
export type MonthlyAllocation = Omit<AllocationQuote, "signature"> & { confirmedAt: string; baseCapitalCents: number; adjustmentCents: number };
export type AllocationSettings = { confirmed: MonthlyAllocation | null; legacyCents: number | null };

export function usdCents(value: string | null | undefined) {
  if (typeof value !== "string" || !/^\d+(\.\d+)?$/.test(value)) return null;
  const cents = Math.round(Number(value) * 100);
  return Number.isSafeInteger(cents) ? cents : null;
}

export function usdAdjustmentCents(value: string): number | null {
  const input = value.trim();
  if (!input) return 0;
  const match = /^([+-]?)(\d+|\d{1,3}(?:,\d{3})+)(?:\.(\d{0,2}))?$/.exec(input);
  if (!match) return null;
  const magnitude = Number(match[2].replaceAll(",", "")) * 100 + Number((match[3] ?? "").padEnd(2, "0"));
  return Number.isSafeInteger(magnitude) ? (match[1] === "-" ? -magnitude : magnitude) : null;
}

export function adjustedCapitalCents(base: number, adjustment: number): number | null {
  const total = base + adjustment;
  return Number.isSafeInteger(base) && base >= 0 && Number.isSafeInteger(adjustment) &&
    Number.isSafeInteger(total) && total >= 0 ? total : null;
}

// The quote's capital is the signed Toss snapshot, never the user's adjusted total.
export function confirmAllocationQuote(value: unknown, confirmedAt: string): MonthlyAllocation | null {
  if (!value || typeof value !== "object") return null;
  const quote = value as Record<string, unknown>;
  const base = quote.capitalCents;
  const adjustment = quote.adjustmentCents === undefined ? 0 : quote.adjustmentCents;
  if (typeof base !== "number" || typeof adjustment !== "number") return null;
  const capitalCents = adjustedCapitalCents(base, adjustment);
  if (capitalCents === null) return null;
  return readAllocation({ referenceDate: quote.referenceDate, checkedAt: quote.checkedAt, confirmedAt,
    capitalCents, baseCapitalCents: base, adjustmentCents: adjustment });
}

export function allocationTicker(symbol: string) {
  return symbol.trim().toUpperCase().replace(/\./g, "-");
}

type RiskRanking = { reference_date: string; items: { ticker: string }[];
  emergency_review?: { reference_date: string; items: Record<string, { status: string }> };
  company_risk?: { items: Record<string, { status: string }> } };

export function emergencyReviewTickers(ranking: RiskRanking | null | undefined) {
  const selected = new Set(ranking?.items.map(({ ticker }) => allocationTicker(ticker)));
  const paused = new Set<string>();
  const remembered = ranking?.emergency_review;
  if (remembered && remembered.reference_date === ranking?.reference_date) {
    for (const ticker of Object.keys(remembered.items)) {
      if (selected.has(allocationTicker(ticker))) paused.add(allocationTicker(ticker));
    }
  }
  for (const [ticker, item] of Object.entries(ranking?.company_risk?.items ?? {})) {
    if (item.status === "review" && selected.has(allocationTicker(ticker))) paused.add(allocationTicker(ticker));
  }
  return paused;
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
  ranked: string[], previous: string[], paused: ReadonlySet<string> = new Set(),
) {
  const targetTickers = new Set(ranked.map(allocationTicker));
  // A pending urgent review excludes buys and automatic adjustment estimates.
  // A held position is not assumed sold, and a sold one stays in cash.
  const changes = [...targetTickers].filter((ticker) => !paused.has(ticker)).map((ticker) => {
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
  const legacy = row.baseCapitalCents === undefined && row.adjustmentCents === undefined;
  const baseCapitalCents = legacy ? row.capitalCents : row.baseCapitalCents;
  const adjustmentCents = legacy ? 0 : row.adjustmentCents;
  if (adjustedCapitalCents(baseCapitalCents, adjustmentCents) !== row.capitalCents) return null;
  return { referenceDate: row.referenceDate, capitalCents: row.capitalCents, checkedAt: row.checkedAt, confirmedAt: row.confirmedAt,
    baseCapitalCents, adjustmentCents };
}
