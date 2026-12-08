"use client";

import { useEffect, useEffectEvent, useRef, useState, type FormEvent } from "react";

import type { MonthlyDashboardResult } from "./dashboard";
import TabHeader from "./tab-header";
import StockIdentity from "./stock-identity";
import type { TossHolding, TossSnapshot } from "@/lib/toss";
import { allocationTicker as tickerKey, MONTHLY_WEIGHT, type AllocationSettings } from "@/lib/monthly-allocation";
import { holdingChartUrl } from "@/lib/tradingview";

const refreshMs = 30_000;
const accountSnapshotDate = new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit",
});

type MonthlyPerformanceRow = {
  month_start: string;
  currency: string;
  opening_value: string | number;
  latest_value: string | number;
  opening_checked_at: string;
  latest_checked_at: string;
  adjusted?: { status: "adjusted" | "incomplete" | "unavailable" | "collecting"; profitLoss?: number; returnRate?: number | null; netExternalFlow?: number; transactionCount?: number; externalFlowCount?: number };
};

export default function TossConnection({ momentum }: {
  momentum: MonthlyDashboardResult["monthly_momentum"];
}) {
  const [needsAuth, setNeedsAuth] = useState(false);
  const [busy, setBusy] = useState(false);
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [snapshot, setSnapshot] = useState<TossSnapshot | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [allocation, setAllocation] = useState<AllocationSettings | null>(null);
  const [monthlyRows, setMonthlyRows] = useState<MonthlyPerformanceRow[] | null>(null);
  const [monthlyLoading, setMonthlyLoading] = useState(false);
  const [monthlyError, setMonthlyError] = useState("");
  const monthlyDialog = useRef<HTMLDialogElement>(null);
  const monthlyButton = useRef<HTMLButtonElement>(null);
  const confirmed = allocation?.confirmed;
  const capital = confirmed && confirmed.referenceDate === momentum?.reference_date ? confirmed.capitalCents / 100 : null;
  const inFlight = useRef(false);
  const hasSnapshot = snapshot !== null;
  const ranked = new Map(momentum?.items.map(({ ticker }, index) => [tickerKey(ticker), index + 1]));
  const previous = new Set(momentum?.previous?.items.map(({ ticker }) => tickerKey(ticker)));
  const holdings = snapshot?.accounts.flatMap((account) => account.holdings) ?? [];
  const held = new Set(holdings.filter(({ currency }) => currency === "USD").map(({ symbol }) => tickerKey(symbol)));
  const returns = [...new Set(holdings.map(({ currency }) => currency))].sort().map((currency) => ({
    currency,
    summary: summarizeReturn(holdings.filter((holding) => holding.currency === currency)),
  }));
  const missing = momentum?.items.filter(({ ticker }) => !held.has(tickerKey(ticker)));

  async function checkConnection(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    if (inFlight.current) return;

    inFlight.current = true;
    setBusy(true);
    try {
      if (needsAuth) {
        const auth = await fetch("/api/portfolio/auth", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ password }),
        });
        if (!auth.ok) {
          const data = await auth.json();
          setError(data.error ?? "인증에 실패했습니다.");
          return;
        }
        setError("");
        setPassword("");
        setNeedsAuth(false);
      }

      const response = await fetch("/api/toss", { cache: "no-store" });
      if (response.status === 401) {
        setError("");
        setNeedsAuth(true);
        setRefreshing(false);
        setSnapshot(null);
        setAllocation(null);
        return;
      }

      const data = await response.json();
      if (!response.ok) {
        setError(data.error ?? "연결 확인에 실패했습니다.");
        return;
      }
      setError("");
      setSnapshot(data);
      setRefreshing(true);
    } catch {
      setError("연결 확인에 실패했습니다. 잠시 후 다시 시도해 주세요.");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function openMonthlyPerformance() {
    monthlyDialog.current?.showModal();
    setMonthlyLoading(true);
    setMonthlyError("");
    try {
      const response = await fetch("/api/toss/monthly-performance", { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data?.error ?? "월별 기록을 불러오지 못했습니다.");
      setMonthlyRows(Array.isArray(data.months) ? data.months : []);
    } catch (cause) {
      setMonthlyError(cause instanceof Error ? cause.message : "월별 기록을 불러오지 못했습니다.");
    } finally {
      setMonthlyLoading(false);
    }
  }

  useEffect(() => {
    if (!hasSnapshot) return;
    const controller = new AbortController();
    async function loadSettings() {
      try {
        const response = await fetch("/api/portfolio/allocation", { cache: "no-store", signal: controller.signal });
        if (!response.ok) return;
        const data = await response.json() as AllocationSettings;
        if (!controller.signal.aborted) setAllocation(data);
      } catch {
        // Keep allocation unavailable when the saved capital cannot be read.
      }
    }
    void loadSettings();
    return () => controller.abort();
  }, [hasSnapshot]);

  const refresh = useEffectEvent(() => {
    if (!needsAuth && document.visibilityState === "visible") void checkConnection();
  });

  useEffect(() => {
    refresh();
    const onVisibilityChange = () => refresh();
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, []);

  useEffect(() => {
    if (!refreshing) return;
    const timer = window.setInterval(() => refresh(), refreshMs);
    return () => window.clearInterval(timer);
  }, [refreshing]);

  return (
    <section className="portfolio-page toss-page">
      <TabHeader title="토스"
        description="토스증권 계좌의 보유 종목과 수익률을 확인합니다."
        details={[
          { label: "계좌 연결", value: needsAuth ? "인증 필요" : snapshot ? `${snapshot.accountCount}개 계좌` : error ? "조회 실패" : "조회 대기",
            tone: error ? "warning" : undefined },
          { label: "데이터 갱신 (한국 시간)", timestamp: snapshot?.checkedAt,
            note: refreshing ? "30초마다 자동 조회" : undefined },
        ]}
        action={!needsAuth && (
          <button className="portfolio-primary toss-refresh" type="button" disabled={busy} onClick={() => void checkConnection()}>
            {busy ? "조회 중…" : "새로고침"}
          </button>
        )}
      />

      {needsAuth ? (
        <form className="portfolio-login" onSubmit={checkConnection}>
          <h2>계좌 조회 인증</h2>
          <label className="portfolio-field">
            <span>접근 비밀번호</span>
            <input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" required />
          </label>
          <button className="portfolio-primary" type="submit" disabled={busy}>
            {busy ? "조회 중…" : "인증하고 조회"}
          </button>
          {error && <p className="portfolio-error" role="alert">{error}</p>}
        </form>
      ) : (
        <>
          {error && <p className="portfolio-error" role="alert">{error}{snapshot && " 마지막으로 조회한 데이터를 표시합니다."}</p>}
          {snapshot ? (
            <>
              <div className="portfolio-panel toss-overview">
                <section aria-labelledby="toss-personal-return">
                  <div className="toss-overview-heading">
                    <h2 id="toss-personal-return">내 수익률</h2>
                    <div className="toss-return-actions">
                      <span>전체 계좌 · 현재 보유 종목</span>
                      <button ref={monthlyButton} className="portfolio-secondary toss-monthly-button" type="button" onClick={() => void openMonthlyPerformance()}>
                        월별 손익
                      </button>
                    </div>
                  </div>
                  {returns.length ? (
                    <>
                      <div className="toss-overview-returns">
                        {returns.map(({ currency, summary }) => (
                          <article key={currency} className="toss-performance">
                            {summary ? (
                              <dl className="toss-performance-values">
                                <div>
                                  <dt>{currency} 평가 수익률</dt>
                                  <dd className={profitLossClass(summary.rate)}>{percent.format(summary.rate)}</dd>
                                </div>
                                <div>
                                  <dt>평가손익</dt>
                                  <dd className={profitLossClass(summary.profit)}>{displayValue(summary.profit, currency, true)}</dd>
                                </div>
                                <div>
                                  <dt>매수원금</dt>
                                  <dd>{displayValue(summary.cost, currency)}</dd>
                                </div>
                              </dl>
                            ) : (
                              <p className="toss-overview-note">{currency} 평가 수익률 계산 불가 · 매수원금 또는 평가손익 미확인</p>
                            )}
                          </article>
                        ))}
                      </div>
                      <p className="toss-overview-note">통화별 평가손익 ÷ 매수원금 · 실현손익과 배당 제외</p>
                    </>
                  ) : <p className="toss-overview-note">수익률을 계산할 보유 종목이 없습니다.</p>}
                </section>
                <section className="toss-overview-allocation" aria-labelledby="toss-allocation-title">
                  <div className="toss-overview-heading">
                    <h2 id="toss-allocation-title">월간 모멘텀 배정</h2>
                    <span>{momentum ? momentum.reference_date + " 기준" : "순위 확인 대기"}</span>
                  </div>
                  <dl className="toss-allocation-values">
                    <div>
                      <dt>종목당 목표</dt>
                      <dd>{capital === null ? "—" : usd.format(capital * MONTHLY_WEIGHT)}</dd>
                    </div>
                    <div>
                      <dt>이번 달 확정 배정</dt>
                      <dd>{capital === null ? "확정 대기" : usd.format(capital)}</dd>
                    </div>
                  </dl>
                  <p className="toss-overview-note">종목당 {MONTHLY_WEIGHT * 100}% · 목표 현금 37.5%</p>
                  {capital === null && <p className="toss-overview-note">월간 모멘텀 탭에서 배정 자금을 확정해 주세요.</p>}
                  {capital === null && (confirmed || allocation?.legacyCents != null) &&
                    <p className="toss-overview-note">이전 배정 {usd.format((confirmed?.capitalCents ?? allocation?.legacyCents ?? 0) / 100)}</p>}
                  {missing && snapshot.accounts.length > 0 && (
                    <p className="toss-overview-note"><strong>미보유 상위 종목</strong> · {missing.length ? missing.map(({ ticker }) => ticker).join(" · ") : "모두 보유 중"}</p>
                  )}
                </section>
              </div>
              {snapshot.accounts.length === 0 && <div className="portfolio-panel">조회 가능한 토스증권 계좌가 없습니다.</div>}
              {snapshot.accounts.map(({ holdings, buyingPower }, index) => {
                const usdValue = sumHoldingValues(holdings, "USD");
                const krwValue = holdings.some(({ currency }) => currency === "KRW") ? sumHoldingValues(holdings, "KRW") : undefined;
                const usdBuyingPower = readNumber(buyingPower?.find(({ currency }) => currency === "USD")?.amount);
                const usdTotal = usdValue === null || usdBuyingPower === null ? null : usdValue + usdBuyingPower;
                const holdingRows = holdings.map((holding) => {
                  const ticker = tickerKey(holding.symbol);
                  const isUsd = holding.currency === "USD";
                  const rank = isUsd ? ranked.get(ticker) : undefined;
                  const outside = isUsd && ranked.size === 10 && rank === undefined;
                  const exited = outside && previous.has(ticker);
                  return { holding, rank, outside, exited, order: exited ? 0 : outside ? 1 : 2 };
                }).sort((a, b) => a.order - b.order);
                const outsideCount = holdingRows.filter(({ outside }) => outside).length;

                return (
                  <section key={index} className="portfolio-panel" aria-label={`토스증권 계좌 ${index + 1}`}>
                    <div className="portfolio-panel-heading">
                      <h2>계좌 {index + 1}</h2>
                    </div>
                    <div className="portfolio-summary toss-account-summary">
                      <article className="toss-account-total">
                        <span>달러 합계</span>
                        <strong>{usdTotal === null ? "—" : usd.format(usdTotal)}</strong>
                        <small>달러 주식 평가금액 + 달러 매수 가능</small>
                      </article>
                      <article>
                        <span>총 주식 평가금액</span>
                        <strong>{usdValue === null ? "—" : usd.format(usdValue)}</strong>
                        {krwValue !== undefined && <small>원화 평가액 {krwValue === null ? "조회 불가" : krw.format(krwValue)}</small>}
                      </article>
                      <article>
                        <span>달러 매수 가능</span>
                        <strong>{usdBuyingPower === null ? "—" : usd.format(usdBuyingPower)}</strong>
                        {usdBuyingPower === null && <small>조회 불가</small>}
                      </article>
                    </div>
                    <div className="portfolio-panel-heading">
                      <h2>보유 종목</h2>
                      <span className="portfolio-count">{holdings.length}개{outsideCount > 0 && (
                        <span className="holding-outside-count"> · 월간 목록 밖 {outsideCount}개</span>
                      )}</span>
                    </div>
                    {holdings.length === 0 ? (
                      <p className="toss-status">보유 종목이 없습니다.</p>
                    ) : (
                      <div className="portfolio-table-wrap toss-holdings">
                        <table className="portfolio-table" aria-label={`계좌 ${index + 1} 보유 종목`}>
                          <thead>
                            <tr>
                              <th scope="col">종목</th>
                              <th scope="col">총 매수금액</th>
                              <th scope="col">수익률</th>
                              <th scope="col">평가금액</th>
                            </tr>
                          </thead>
                          <tbody>
                            {holdingRows.map(({ holding, rank, outside, exited }) => {
                              const cost = holdingCost(holding);
                              const { symbol, name, currency, quantity, lastPrice, value, profitLoss } = holding;
                              const rate = readNumber(holding.returnRate) ?? (cost ? divide(profitLoss, cost) : null);
                              const status = rank ? `월간 ${rank}위` : outside
                                ? exited ? "월간 목록 이탈" : "월간 목록 밖"
                                : currency === "USD" ? "순위 확인 대기" : "대상 외";
                              const gap = rank && capital !== null && cost !== null
                                ? Math.round(capital * MONTHLY_WEIGHT * 100) - Math.round(cost * 100)
                                : null;
                              return (
                                <tr key={currency + ":" + symbol} className={outside ? "holding-outside" : undefined}>
                                  <td className="holding-identity">
                                    <StockIdentity ticker={symbol} name={name} chartUrl={holdingChartUrl(symbol, currency)} />
                                    <span className={rank ? "holding-rank ranked" : "holding-rank"}>{status}</span>
                                  </td>
                                  <td data-label="총 매수금액">
                                    <strong>{cost === null ? "—" : displayValue(cost, currency)}</strong>
                                    {gap !== null && <small>{gap === 0 ? "목표액 도달" : gap > 0 ? `매수원금 기준 ${usd.format(gap / 100)} 미달` : `매수원금 기준 ${usd.format(-gap / 100)} 초과`}</small>}
                                  </td>
                                  <td data-label="수익률" className={`toss-return ${profitLossClass(rate)}`}>
                                    <span>{rate === null ? "—" : percent.format(rate)}</span>
                                    <small>{formatMoney(profitLoss, currency)}</small>
                                  </td>
                                  <td data-label="평가금액">
                                    <strong>{formatMoney(value, currency)}</strong>
                                    <small>{formatNumber(quantity)}주 · 현재가 {lastPrice == null ? "—" : formatNumber(lastPrice) + " " + currency}</small>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </section>
                );
              })}
            </>
          ) : !error && <p className="toss-status" role="status">토스증권 계좌 조회 중…</p>}
        </>
      )}
      <dialog ref={monthlyDialog} className="toss-monthly-dialog" aria-labelledby="toss-monthly-title"
        onClose={() => monthlyButton.current?.focus({ preventScroll: true })}>
        <header className="toss-monthly-dialog-header">
          <div><span>USD ACCOUNT HISTORY</span><h2 id="toss-monthly-title">내 계좌 월별 손익</h2></div>
          <button className="portfolio-secondary" type="button" onClick={() => monthlyDialog.current?.close()}>닫기</button>
        </header>
        <p className="toss-monthly-explanation">
          달러 보유 종목 평가액과 달러 매수 가능액의 변화를 입금·출금·환전 흐름으로 보정하고, 흐름 시점을 반영한 Modified Dietz 수익률을 표시합니다. 매수·매도·배당·수수료는 계좌 가치에 반영됩니다.
          월별 시작점은 그 달 첫 조회 시점이며 첫 조회는 기준점으로만 저장합니다. 거래내역은 결제일 기준이라 일중 입출금은 날짜 단위로 계산됩니다. 증권 이관이나 거래내역 조회 실패 시 손익을 산출하지 않습니다. 과거 월의 평가액은 소급 저장되지 않습니다.
        </p>
        {monthlyLoading ? <p className="toss-monthly-state" role="status">월별 기록을 불러오는 중…</p>
          : monthlyError ? <p className="portfolio-error" role="alert">{monthlyError}</p>
            : !monthlyRows?.length ? <p className="toss-monthly-state">저장된 월별 기록이 없습니다. 토스 계좌를 조회하면 해당 월부터 기록됩니다.</p>
              : <div className="toss-monthly-table-wrap">
                <table className="toss-monthly-table">
                  <thead><tr><th scope="col">월</th><th scope="col">시작 조회일</th><th scope="col">최근 조회일</th><th scope="col">시작 평가액</th><th scope="col">최근 평가액</th><th scope="col">입출금 보정 손익</th><th scope="col">수익률</th></tr></thead>
                  <tbody>{monthlyRows.map((row) => {
                    const opening = Number(row.opening_value);
                    const latest = Number(row.latest_value);
                    const change = latest - opening;
                    const adjusted = row.adjusted;
                    const amount = adjusted?.status === "adjusted" && Number.isFinite(adjusted.profitLoss)
                      ? signedUsd.format(adjusted.profitLoss!) : "—";
                    const returnLabel = adjusted?.status === "adjusted" && adjusted.returnRate !== null && Number.isFinite(adjusted.returnRate)
                      ? percent.format(adjusted.returnRate!) : "—";
                    return <tr key={row.month_start}>
                      <th scope="row">{row.month_start.slice(0, 7).replace("-", ".")}</th>
                      <td>{accountSnapshotDate.format(new Date(row.opening_checked_at))}</td>
                      <td>{accountSnapshotDate.format(new Date(row.latest_checked_at))}</td>
                      <td>{Number.isFinite(opening) ? usd.format(opening) : "—"}</td>
                      <td>{Number.isFinite(latest) ? usd.format(latest) : "—"}</td>
                      <td className={adjusted?.status === "adjusted" ? (adjusted.profitLoss! < 0 ? "negative" : "positive") : undefined}>
                        {adjusted?.status === "adjusted" ? amount
                          : adjusted?.status === "incomplete" ? "계산 불가 · 이관 거래"
                            : adjusted?.status === "collecting" ? "기준 기록 대기" : "거래내역 확인 불가"}
                        {adjusted?.status === "adjusted"
                          ? <small>USD 거래 {adjusted.transactionCount ?? 0}건 · 순입출금 {signedUsd.format(adjusted.netExternalFlow ?? 0)}</small>
                          : adjusted?.status === "collecting" ? <small>첫 조회값을 기준으로 저장했습니다 · USD 거래 {adjusted.transactionCount ?? 0}건</small>
                            : <small>단순 평가액 변화 {signedUsd.format(change)}</small>}
                      </td>
                      <td className={adjusted?.status === "adjusted" && adjusted.returnRate !== null && adjusted.returnRate! < 0 ? "negative" : "positive"}>{returnLabel}</td>
                    </tr>;
                  })}</tbody>
                </table>
              </div>}
      </dialog>
    </section>
  );
}

function formatNumber(amount: string) {
  return amount.replace(/^-?\d+/, (integer) => integer.replace(/\B(?=(\d{3})+$)/g, ","));
}

function formatMoney(amount: string | null, currency: string) {
  const value = readNumber(amount);
  return value === null ? "—" : displayValue(value, currency);
}

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const krw = new Intl.NumberFormat("ko-KR", { style: "currency", currency: "KRW" });
const signedUsd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", signDisplay: "exceptZero" });
const signedKrw = new Intl.NumberFormat("ko-KR", { style: "currency", currency: "KRW", signDisplay: "exceptZero" });
function displayValue(value: number, currency: string, signed = false) {
  if (currency === "USD") return (signed ? signedUsd : usd).format(value);
  if (currency === "KRW") return (signed ? signedKrw : krw).format(value);
  return `${value.toLocaleString("ko-KR", { signDisplay: signed ? "exceptZero" : "auto" })} ${currency}`;
}

const percent = new Intl.NumberFormat("ko-KR", {
  style: "percent", signDisplay: "exceptZero", minimumFractionDigits: 2, maximumFractionDigits: 2,
});

function readNumber(amount: string | null | undefined) {
  if (typeof amount !== "string" || amount.trim() === "") return null;
  const number = Number(amount);
  return Number.isFinite(number) ? number : null;
}

function sumHoldingValues(holdings: TossHolding[], currency: "USD" | "KRW") {
  let total = 0;
  for (const holding of holdings) {
    if (holding.currency !== currency) continue;
    const value = readNumber(holding.value);
    if (value === null) return null;
    total += value;
  }
  return total;
}

function holdingCost(holding: TossHolding) {
  const purchaseAmount = readNumber(holding.purchaseAmount);
  if (purchaseAmount !== null) return purchaseAmount >= 0 ? purchaseAmount : null;
  const value = readNumber(holding.value);
  const profit = readNumber(holding.profitLoss);
  if (value === null || profit === null) return null;
  const cost = value - profit;
  return Number.isFinite(cost) && cost >= 0 ? cost : null;
}

function summarizeReturn(holdings: TossHolding[]) {
  let cost = 0;
  let profit = 0;
  for (const holding of holdings) {
    const purchase = holdingCost(holding);
    if (purchase === null) return null;
    const value = readNumber(holding.value);
    const gain = readNumber(holding.profitLoss) ?? (value === null ? null : value - purchase);
    if (gain === null) return null;
    cost += purchase;
    profit += gain;
  }
  const rate = profit / cost;
  return cost > 0 && Number.isFinite(cost) && Number.isFinite(rate) ? { cost, profit, rate } : null;
}

function divide(amount: string | null, cost: number) {
  const value = readNumber(amount);
  return value === null ? null : value / cost;
}

function profitLossClass(rate: number | null) {
  if (rate === null || Math.abs(rate) < 0.00005) return "";
  return rate < 0 ? "negative" : "positive";
}
