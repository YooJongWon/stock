const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const source = fs.readFileSync(path.join(__dirname, "../lib/monthly-allocation.ts"), "utf8");
const moduleBinding = { exports: {} };
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
new Function("exports", code)(moduleBinding.exports);
const { allocationBalance, estimateRebalance, MONTHLY_WEIGHT, MONTHLY_CASH_WEIGHT } = moduleBinding.exports;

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

test("missing USD amounts or an empty account list suspend the quote", () => {
  assert.equal(allocationBalance({ accountCount: 0, accounts: [] }), null);
  assert.equal(allocationBalance({ accountCount: 1, accounts: [account(null)] }), null);
  assert.equal(allocationBalance({ accountCount: 1, accounts: [account("0", [holding("AXTI", null)])] }), null);
});
