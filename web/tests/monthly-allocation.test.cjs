const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const source = fs.readFileSync(path.join(__dirname, "../lib/monthly-allocation.ts"), "utf8");
const moduleBinding = { exports: {} };
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
new Function("exports", code)(moduleBinding.exports);
const { allocationBalance, estimateRebalance, emergencyReviewTickers, MONTHLY_WEIGHT, MONTHLY_CASH_WEIGHT,
  usdAdjustmentCents, adjustedCapitalCents, confirmAllocationQuote, readAllocation } = moduleBinding.exports;

const holding = (symbol, value, currency = "USD") => ({ symbol, value, currency });
const account = (amount, holdings = []) => ({ buyingPower: [{ currency: "USD", amount }], holdings });

test("monthly allocation counts each holding once and calculates the net effect on cash", () => {
  const balance = allocationBalance({ accountCount: 2, accounts: [
    account("2304.47", [holding("LITE", "2000"), holding("BRK.B", "500"), holding("OTHER", "9988.63")]),
    account("0", [holding("005930", "3000000", "KRW")]),
  ] });
  assert.equal(balance.capitalCents, 1479310);
  const plan = estimateRebalance(balance, Math.round(balance.capitalCents * MONTHLY_WEIGHT), ["BRK-B", "AXTI"], ["BRK.B", "LITE"]);
  assert.equal(plan.sellCents, 200000);
  assert.equal(plan.buyCents, 186690);
  assert.equal(plan.cashAfterCents, 243757);
  assert.ok(plan.actions.every(({ ticker }) => ticker !== "OTHER"));
});

test("monthly sizing uses 8 percent per stock and a 20 percent cash target", () => {
  assert.equal(MONTHLY_WEIGHT, .08);
  assert.equal(Math.round(MONTHLY_CASH_WEIGHT * 100), 20);
});

test("manual signed dollar adjustment uses integer cents", () => {
  assert.equal(usdAdjustmentCents(""), 0);
  assert.equal(usdAdjustmentCents("+873.30"), 87330);
  assert.equal(usdAdjustmentCents("-1,000.01"), -100001);
  assert.equal(adjustedCapitalCents(1412670, 87330), 1500000);
  assert.equal(adjustedCapitalCents(100, -101), null);
  for (const value of ["abc", "1e3", "1.234", "12,34", "-", "1.2.3"]) assert.equal(usdAdjustmentCents(value), null);
});

test("adjusted allocation preserves quote provenance, rejects inconsistent data and reads legacy records", () => {
  const quote = { referenceDate: "2026-12-31", capitalCents: 1412670, checkedAt: "2027-01-01T00:00:00Z" };
  const confirmedAt = "2027-01-01T00:05:00Z";
  const result = confirmAllocationQuote({ ...quote, adjustmentCents: 87330 }, confirmedAt);
  assert.equal(result.capitalCents, 1500000);
  assert.equal(result.baseCapitalCents, 1412670);
  assert.equal(result.adjustmentCents, 87330);
  assert.equal(Math.round(result.capitalCents * MONTHLY_WEIGHT), 120000);
  assert.deepEqual(readAllocation(result), result);
  assert.equal(readAllocation({ ...result, capitalCents: 1499999 }), null);
  assert.equal(confirmAllocationQuote({ ...quote, adjustmentCents: -1500000 }, confirmedAt), null);
  assert.equal(confirmAllocationQuote({ ...quote, adjustmentCents: "87330" }, confirmedAt), null);
  assert.deepEqual(readAllocation({ ...quote, confirmedAt }), { ...quote, confirmedAt, baseCapitalCents: quote.capitalCents, adjustmentCents: 0 });
});

test("manual allocation changes the target but never adds fictitious cash", () => {
  const balance = allocationBalance({ accountCount: 1, accounts: [account("1000", [holding("A", "9000")])] });
  const capital = adjustedCapitalCents(balance.capitalCents, 500000);
  const plan = estimateRebalance(balance, Math.round(capital * MONTHLY_WEIGHT), ["A", "B"], ["A"]);
  assert.equal(plan.cashAfterCents, balance.buyingPowerCents + plan.sellCents - plan.buyCents);
  assert.equal(plan.cashAfterCents, 760000);
});

test("urgent risk holds the ranked slot, suppresses buy suggestions and does not assume a sale", () => {
  const ranking = { reference_date: "2026-11-30", items: [{ ticker: "A" }, { ticker: "B" }],
    emergency_review: { reference_date: "2026-11-30", items: { A: { status: "review" }, RESERVE: { status: "review" } } },
    company_risk: { items: { A: { status: "observe" }, B: { status: "watch" } } } };
  const paused = emergencyReviewTickers(ranking);
  assert.deepEqual([...paused], ["A"]);
  const balance = { buyingPowerCents: 100000, holdings: new Map([["A", 5000]]) };
  const plan = estimateRebalance(balance, 8000, ["A", "B"], ["A"], paused);
  assert.deepEqual(plan.actions.map(({ ticker }) => ticker), ["B"]);
  assert.equal(plan.sellCents, 0);
  const sold = estimateRebalance({ ...balance, holdings: new Map() }, 8000, ["A", "B"], [], paused);
  assert.equal(sold.buyCents, 8000);
  assert.equal(sold.cashAfterCents, 92000);
});

test("missing USD amounts or an empty account list suspend the quote", () => {
  assert.equal(allocationBalance({ accountCount: 0, accounts: [] }), null);
  assert.equal(allocationBalance({ accountCount: 1, accounts: [account(null)] }), null);
  assert.equal(allocationBalance({ accountCount: 1, accounts: [account("0", [holding("AXTI", null)])] }), null);
});
