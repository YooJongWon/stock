"use client";

import { useEffect, useEffectEvent, useState } from "react";
import {
  allocationBalance, estimateRebalance, emergencyReviewTickers, MONTHLY_WEIGHT, MONTHLY_CASH_WEIGHT,
  adjustedCapitalCents, usdAdjustmentCents,
  type AllocationQuote, type AllocationSettings,
} from "@/lib/monthly-allocation";
import type { TossSnapshot } from "@/lib/toss";

type Ranking = { reference_date: string; items: { ticker: string }[]; previous?: { items: { ticker: string }[] };
  emergency_review?: { reference_date: string; items: Record<string, { status: string }> };
  company_risk?: { items: Record<string, { status: string }> } };
type Preview = { quote: AllocationQuote; balance: NonNullable<ReturnType<typeof allocationBalance>> };
const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const signedDollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", signDisplay: "exceptZero" });
const koreaTime = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", dateStyle: "short", timeStyle: "short" });
const format = (cents: number) => dollars.format(cents / 100);

export default function MonthlyAllocationPanel({ ranking }: { ranking: Ranking | null | undefined }) {
  const [settings, setSettings] = useState<AllocationSettings | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [adjustment, setAdjustment] = useState("");
  const [pending, setPending] = useState<"load" | "save" | null>(null);
  const [message, setMessage] = useState("");
  const [needsAuth, setNeedsAuth] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    async function restore() {
      try {
        const response = await fetch("/api/portfolio/allocation", { cache: "no-store", signal: controller.signal });
        if (controller.signal.aborted) return;
        if (response.status === 401) {
          setNeedsAuth(true);
          setMessage("토스 탭에서 계좌를 인증한 뒤 돌아와 주세요.");
          return;
        }
        if (!response.ok) throw new Error("저장된 배정 자금을 불러오지 못했습니다.");
        const data = await response.json() as AllocationSettings;
        if (!controller.signal.aborted) setSettings(data);
      } catch {
        if (!controller.signal.aborted) setMessage("저장된 배정 자금을 불러오지 못했습니다.");
      }
    }
    void restore();
    return () => controller.abort();
  }, []);

  const saved = settings?.confirmed;
  const forThisRank = saved && saved.referenceDate === ranking?.reference_date ? saved : null;
  const quote = preview?.quote;
  const adjustmentCents = usdAdjustmentCents(adjustment);
  const draftCapital = quote && adjustmentCents !== null ? adjustedCapitalCents(quote.capitalCents, adjustmentCents) : null;
  const quoteDiffers = draftCapital !== null && (!forThisRank || forThisRank.capitalCents !== draftCapital);
  const priorCents = saved?.capitalCents ?? settings?.legacyCents ?? null;
  const planTarget = draftCapital !== null ? Math.round(draftCapital * MONTHLY_WEIGHT) : null;
  const paused = emergencyReviewTickers(ranking);
  const cashTarget = MONTHLY_CASH_WEIGHT + paused.size * MONTHLY_WEIGHT;
  const plan = preview && planTarget !== null && ranking
    ? estimateRebalance(preview.balance, planTarget, ranking.items.map(({ ticker }) => ticker),
      ranking.previous?.items.map(({ ticker }) => ticker) ?? [], paused)
    : null;

  async function loadToss() {
    if (!ranking || ranking.items.length !== 10 || pending) return;
    const targetToKeep = draftCapital ?? forThisRank?.capitalCents ?? null;
    setPending("load");
    setMessage("");
    setPreview(null);
    try {
      const response = await fetch(`/api/toss?allocation=${encodeURIComponent(ranking.reference_date)}`, { cache: "no-store" });
      const data = await response.json();
      if (response.status === 401) setNeedsAuth(true);
      if (!response.ok) throw new Error(data.error ?? "토스 계좌를 조회하지 못했습니다.");
      const balance = allocationBalance(data as TossSnapshot);
      if (!balance || !data.quote || data.quote.referenceDate !== ranking.reference_date ||
          data.quote.capitalCents !== balance.capitalCents) throw new Error("토스 달러 합계를 확인하지 못했습니다.");
      if (targetToKeep !== null) setAdjustment(((targetToKeep - balance.capitalCents) / 100).toFixed(2));
      setPreview({ balance, quote: data.quote });
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "토스 계좌를 조회하지 못했습니다.");
    } finally {
      setPending(null);
    }
  }

  const loadInitialPreview = useEffectEvent(loadToss);
  const needsNewAllocation = settings !== null && !forThisRank && ranking?.items.length === 10;
  useEffect(() => {
    if (needsNewAllocation) void loadInitialPreview();
  }, [needsNewAllocation]);

  async function confirmAllocation() {
    if (!quote || pending || adjustmentCents === null || draftCapital === null || !quoteDiffers) return;
    setPending("save");
    setMessage("");
    try {
      const response = await fetch("/api/portfolio/allocation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...quote, adjustmentCents }),
      });
      const data = await response.json();
      if (response.status === 401) setNeedsAuth(true);
      if (!response.ok) throw new Error(data.error ?? "확정 금액을 저장하지 못했습니다.");
      setSettings((current) => ({ confirmed: data.confirmed, legacyCents: current?.legacyCents ?? null }));
      setMessage("이번 달 배정 자금을 저장했습니다.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "확정 금액을 저장하지 못했습니다.");
    } finally {
      setPending(null);
    }
  }

  return (
    <section className="monthly-panel monthly-allocation-panel" aria-labelledby="monthly-allocation-title">
      <header className="monthly-panel-heading">
        <div>
          <h2 id="monthly-allocation-title">이번 달 배정과 리밸런싱</h2>
          <p>{ranking ? `미국장 ${ranking.reference_date} 순위 기준 · 종목당 ${MONTHLY_WEIGHT * 100}%` : "월간 순위 게시 후 계산할 수 있습니다."}</p>
        </div>
        <button className="portfolio-primary" type="button" onClick={loadToss}
          disabled={!!pending || needsAuth || ranking?.items.length !== 10}>
          {pending === "load" ? "토스 조회 중…" : preview ? "토스 다시 조회" : "토스 달러 합계 불러오기"}
        </button>
      </header>
      <dl className="monthly-allocation-metrics">
        <div><dt>이번 달 확정 배정</dt><dd>{forThisRank ? format(forThisRank.capitalCents) : "확정 대기"}</dd></div>
        <div><dt>확정 종목당 목표</dt><dd>{forThisRank ? format(Math.round(forThisRank.capitalCents * MONTHLY_WEIGHT)) : "—"}</dd></div>
        <div><dt>{paused.size ? "검토 종목 미보유 시 목표 현금" : "목표 현금"} · {Math.round(cashTarget * 100)}%</dt><dd>{forThisRank ? format(Math.round(forThisRank.capitalCents * cashTarget)) : "—"}</dd></div>
      </dl>
      {paused.size > 0 && <p className="monthly-panel-note monthly-allocation-shortfall">긴급 검토 {Array.from(paused).join(" · ")} 매수 보류. 보유 중인 종목의 매도를 가정하지 않으며, 직접 매도 후에는 해당 배정을 현금으로 유지합니다.</p>}
      {forThisRank
        ? <p className="monthly-panel-note">확정 {koreaTime.format(new Date(forThisRank.confirmedAt))} · 다음 월간 순위까지 이 금액을 사용합니다.{forThisRank.adjustmentCents !== 0 && ` · 토스 ${format(forThisRank.baseCapitalCents)} / 조정 ${signedDollars.format(forThisRank.adjustmentCents / 100)}`}</p>
        : priorCents !== null && <p className="monthly-panel-note">{saved ? "직전 확정 배정" : "이전에 직접 저장한 배정"} {format(priorCents)}</p>}
      {message && <p className="monthly-panel-note" role="status">{message}</p>}

      {preview && (
        <div className="monthly-allocation-preview">
          <div className="monthly-panel-heading">
            <div>
              <h3>리밸런싱 추정</h3>
              <p>{koreaTime.format(new Date(preview.quote.checkedAt))} 조회 · USD 주식 평가액 {format(preview.balance.stockCents)} + 달러 매수 가능 {format(preview.balance.buyingPowerCents)}</p>
            </div>
            <button className="portfolio-primary" type="button" onClick={confirmAllocation} disabled={!!pending || needsAuth || !quoteDiffers}>
              {pending === "save" ? "저장 중…" : forThisRank ? "이번 달 배정 다시 확정" : "이번 달 배정 확정"}
            </button>
          </div>
          <div className="monthly-allocation-adjustment">
            <div><span>토스 실제 달러 합계</span><strong>{format(preview.quote.capitalCents)}</strong></div>
            <label htmlFor="monthly-capital-adjustment">배정금 조정 (USD)
              <input id="monthly-capital-adjustment" type="text" inputMode="decimal" value={adjustment}
                placeholder="예: +500 또는 -100" onChange={(event) => setAdjustment(event.target.value)}
                disabled={!!pending} aria-invalid={draftCapital === null} />
            </label>
            {priorCents !== null && <button className="portfolio-primary" type="button" disabled={!!pending}
              onClick={() => setAdjustment(((priorCents - preview.quote.capitalCents) / 100).toFixed(2))}>
              {forThisRank ? "현재 확정액 맞추기" : "직전 배정액 맞추기"}
            </button>}
          </div>
          <p className="monthly-panel-note">조정액은 배정 계산에만 반영하며 실제 토스 예수금에는 합산하지 않습니다.</p>
          {draftCapital === null && <p className="monthly-panel-note monthly-allocation-shortfall" role="alert">유효한 달러 조정액을 입력해 주세요. 최종 배정액은 0 이상이어야 합니다.</p>}
          {plan && draftCapital !== null && planTarget !== null && <>
          <dl className="monthly-allocation-metrics">
            <div><dt>조정 후 배정 제안</dt><dd>{format(draftCapital)}</dd>
              {priorCents !== null && <small>기존 배정 대비 {signedDollars.format((draftCapital - priorCents) / 100)}</small>}</div>
            <div><dt>조정 기준 · 종목당</dt><dd>{format(planTarget)}</dd>
              <small>조정 후 배정의 {MONTHLY_WEIGHT * 100}%</small></div>
            <div><dt>예상 매도액</dt><dd>{format(plan.sellCents)}</dd></div>
            <div><dt>예상 매수액</dt><dd>{format(plan.buyCents)}</dd></div>
            <div><dt>교체 후 예상 예수금</dt><dd className={plan.cashAfterCents < 0 ? "monthly-loss" : "monthly-profit"}>{format(plan.cashAfterCents)}</dd>
              <small>현재보다 {signedDollars.format((plan.sellCents - plan.buyCents) / 100)}</small></div>
          </dl>
          {quoteDiffers && forThisRank && <p className="monthly-panel-note">다시 확정하기 전까지 기존 종목당 목표는 유지됩니다.</p>}
          <p className="monthly-panel-note">
            USD 보유 전 계좌 합산 · 상위 10종목을 평가액 기준으로 조정하고 지난 목록 이탈 종목의 매도를 가정합니다.
            기타 보유 종목은 유지하며, 체결가·수수료·결제 시점에 따라 실제 주문 가능액은 달라질 수 있습니다.
          </p>
          {plan.cashAfterCents < 0 && <p className="monthly-panel-note monthly-allocation-shortfall">예상 매수 가능액이 부족합니다. 주문 전 실제 매수 가능 금액을 확인하세요.</p>}
          {plan.actions.length > 0 && (
            <details className="monthly-allocation-actions">
              <summary>종목별 예상 조정 · {plan.actions.length}개</summary>
              <ul>{plan.actions.map(({ ticker, value, difference }) => (
                <li key={ticker}><strong>{ticker}</strong><span>현재 {format(value)}</span>
                  <span className={difference < 0 ? "monthly-loss" : "monthly-profit"}>
                    {difference < 0 ? "매도" : "매수"} {format(Math.abs(difference))}
                  </span></li>
              ))}</ul>
            </details>
          )}
          </>}
        </div>
      )}
    </section>
  );
}
