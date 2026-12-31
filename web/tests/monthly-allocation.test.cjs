const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const source = fs.readFileSync(path.join(__dirname, "../lib/monthly-allocation.ts"), "utf8");
const moduleBinding = { exports: {} };
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
new Function("exports", code)(moduleBinding.exports);
const { allocationBalance, estimateRebalance, emergencyReviewTickers, MONTHLY_WEIGHT, MONTHLY_CASH_WEIGHT } = moduleBinding.exports;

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
