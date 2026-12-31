"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { tradingViewChartUrl } from "@/lib/tradingview";
import TossConnection from "./toss-connection";
import Momentum from "./momentum";
import MonthlyAllocationPanel from "./monthly-allocation";
import TabHeader from "./tab-header";
import UsMarketStatus from "./us-market-status";
import StockIdentity from "./stock-identity";
import { emergencyReviewTickers, allocationTicker } from "@/lib/monthly-allocation";

type MonthlyMomentumItem = { ticker: string; name: string | null; exchange: string | null; return_pct: number; high52_distance_pct?: number };
type SectorPerformance = { symbol: string; sector: string; change_pct: number | null };

type FilingEvidence = { date: string; form: string; message: string; facts?: string[]; guidance?: string };

type CompanyRisk = {
  status: "review" | "watch" | "observe" | "unavailable";
  details: string[];
  evidence: FilingEvidence[];
};

type EmergencyCompanyRisk = CompanyRisk & { first_detected_at?: string | null; last_detected_at?: string | null };

const companyRiskLabels = {
  review: "중대 기업 위험 · 별도 검토",
  watch: "주의 · 추가 확인",
  observe: "월말까지 관찰",
  unavailable: "자료 확인 필요",
};

const companyRiskHelp = {
  review: "파산·회생, 채무 조기상환 문제, 기존 재무제표 신뢰성 문제, 상장 종료 등 중대한 공시가 확인됐습니다. 보유 근거를 우선 점검할 단계입니다.",
  watch: "상장 요건 미충족, 자산 손상, 자기자본이 음수인 경우, 유동자산이 유동부채보다 적은 경우, 또는 리밸런싱 이후 고점 대비 8% 이상 하락이 확인됐습니다. 관련 공시와 재무 상황을 추가로 확인할 단계입니다.",
  observe: "공시·최신 재무·가격 자료를 확인했고, 위 두 상태에 해당하는 신호는 없었습니다. 월말 순위 갱신까지 추이를 관찰합니다.",
  unavailable: "SEC 공시, 최신 재무 수치, 고점 대비 하락률 중 하나 이상을 확인하지 못했습니다. 자료가 확보되면 다시 점검합니다.",
} satisfies Record<CompanyRisk["status"], string>;

type MonthlyMomentum = {
  reference_date: string;
  period_start: string;
  period_end: string;
  eligible_count: number;
  source?: string;
  selection_policy?: string;
  items: MonthlyMomentumItem[];
  rebalance_open_at?: string;
  company_risk?: { checked_at: string; price_date: string | null; items: Record<string, CompanyRisk> };
  emergency_review?: { reference_date: string; items: Record<string, EmergencyCompanyRisk> };
  daily_risk?: { reference_date: string; items: Record<string, { status: "severe" | "warning" | "normal" | "pending" | "unavailable"; drawdown_pct?: number }> };
  next_rebalance?: { ranking_date: string; open_at: string };
  previous?: { reference_date: string; items: MonthlyMomentumItem[] };
};

export type MonthlyDashboardResult = {
  data_date: string | null;
  last_successful_run_at?: string;
  spy_regime?: string;
  monthly_momentum?: MonthlyMomentum | null;
  monthly_ranking_quality?: {
    reference_date: string;
    total_count: number;
    missing_count: number;
    eligible_count: number;
    min_coverage_pct: number;
    status: "published" | "held";
  } | null;
  sector_reference_date?: string;
  sector_performance?: SectorPerformance[];
  stock_sectors?: Record<string, string>;
};

function count(value: number | undefined) {
  return (typeof value === "number" && Number.isFinite(value) ? value : 0).toLocaleString("ko-KR");
}

function localDate(value: string | null) {
  if (!value) return "—";

  const date = new Date(value);

  return Number.isNaN(date.valueOf())
    ? value
    : new Intl.DateTimeFormat("ko-KR", {
        year: "numeric",
        month: "long",
        day: "numeric",
        weekday: "long",
        hour: "numeric",
        minute: "2-digit",
        hour12: true,
        timeZone: "Asia/Seoul",
      }).format(date);
}

function tradingViewUrl(candidate: { Ticker: string; Exchange?: string }) {
  const rawExchange = String(candidate.Exchange || "").toUpperCase();
  const exchange = rawExchange.includes("NYSE") || rawExchange === "NYQ" ? "NYSE"
    : rawExchange.includes("NASDAQ") || ["NMS", "NGM", "NCM"].includes(rawExchange) ? "NASDAQ"
    : "NASDAQ";
  return tradingViewChartUrl(exchange + ":" + (candidate.Ticker || ""));
}
export type MarketSession = { date: string; kind: "regular" | "early_close" | "closed"; close_et?: string };
const sessionLabels = { regular: "정규장", early_close: "조기 폐장", closed: "휴장" };
const tabs = [
  { id: "monthly", label: "월간 모멘텀" },
  { id: "momentum", label: "급등 모멘텀" },
  { id: "toss", label: "토스" },
] as const;
type TabId = typeof tabs[number]["id"];

export default function Dashboard({ result, marketSession, batchReferenceDate, failedSession, dataLoadError }: {
  result: MonthlyDashboardResult;
  marketSession: MarketSession | null;
  batchReferenceDate: string | null;
  failedSession?: string | null;
  dataLoadError?: "results" | "status";
}) {
  const [activeMenu, setActiveMenu] = useState<TabId>("monthly");

  function handleTabKey(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let targetIndex: number;
    switch (event.key) {
      case "ArrowLeft": targetIndex = (index + tabs.length - 1) % tabs.length; break;
      case "ArrowRight": targetIndex = (index + 1) % tabs.length; break;
      case "Home": targetIndex = 0; break;
      case "End": targetIndex = tabs.length - 1; break;
      default: return;
    }
    event.preventDefault();
    const target = tabs[targetIndex].id;
    setActiveMenu(target);
    document.getElementById(`${target}-tab`)?.focus();
  }

  return (
    <main className="shell" id="top">
      <header className="topbar">
        <a className="brand" href="#top"><span className="brand-mark" aria-hidden="true">S</span> US EQUITY SCREENER</a>
        <nav className="menu-tabs" aria-label="대시보드" role="tablist">
          {tabs.map(({ id, label }, index) => (
            <button type="button" role="tab" id={`${id}-tab`} aria-controls={`${id}-panel`}
              aria-selected={activeMenu === id} tabIndex={activeMenu === id ? 0 : -1}
              className={activeMenu === id ? "active" : ""} key={id}
              onKeyDown={(event) => handleTabKey(event, index)} onClick={() => setActiveMenu(id)}>
              {label}
            </button>
          ))}
        </nav>
      </header>
      <UsMarketStatus />

      {tabs.map(({ id }) => (
        <div className="dashboard-tab-panel" role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-tab`}
          hidden={activeMenu !== id} key={id}>
          {activeMenu === id && (id === "monthly"
            ? <MonthlyStrategy result={result} marketSession={marketSession} batchReferenceDate={batchReferenceDate} failedSession={failedSession} dataLoadError={dataLoadError} />
            : id === "toss" ? <TossConnection momentum={result.monthly_momentum} /> : <Momentum />)}
        </div>
      ))}
    </main>
  );
}

const momentumPercent = new Intl.NumberFormat("ko-KR", {
  style: "percent", signDisplay: "exceptZero", maximumFractionDigits: 1,
});

const sectorPercent = new Intl.NumberFormat("ko-KR", {
  style: "percent", signDisplay: "exceptZero", minimumFractionDigits: 2, maximumFractionDigits: 2,
});

function MonthlyStrategy({ result, marketSession, batchReferenceDate, failedSession, dataLoadError }: {
  result: MonthlyDashboardResult;
  marketSession: MarketSession | null;
  batchReferenceDate: string | null;
  failedSession?: string | null;
  dataLoadError?: "results" | "status";
}) {
  const { monthly_momentum: momentum, spy_regime: marketRegime, data_date: marketDate, last_successful_run_at: updatedAt, monthly_ranking_quality: rankingQuality,
    sector_reference_date: sectorDate, sector_performance: sectors = [], stock_sectors: stockSectors } = result;
  const filingDialog = useRef<HTMLDialogElement>(null);
  const companyRiskDialog = useRef<HTMLDialogElement>(null);
  const selectionDialog = useRef<HTMLDialogElement>(null);
  const selectionHelp = useRef<HTMLButtonElement>(null);
  const filingTrigger = useRef<HTMLButtonElement>(null);
  const [selectedFiling, setSelectedFiling] = useState<{ ticker: string; item: FilingEvidence } | null>(null);

  useEffect(() => {
    const dialog = filingDialog.current;
    if (selectedFiling && dialog && !dialog.open) dialog.showModal();
  }, [selectedFiling]);

  const previousRank = new Map(momentum?.previous?.items.map(({ ticker }, index) => [ticker, index + 1]));
  const urgentTickers = emergencyReviewTickers(momentum);
  const urgentItems = momentum?.items.filter(({ ticker }) => urgentTickers.has(allocationTicker(ticker))) ?? [];
  const tickers = new Set(momentum?.items.map(({ ticker }) => ticker));
  const exits = momentum?.previous?.items.filter(({ ticker }) => !tickers.has(ticker)) ?? [];
  const marketLabel = marketRegime === "BULL" ? "상승 환경" : marketRegime === "RISK_OFF" ? "위험 구간" : "확인 대기";
  const sectorsBySymbol = new Map(sectors.map((sector) => [sector.symbol, sector]));
  const orderedSectors = [...sectors].sort((a, b) => (b.change_pct ?? -Infinity) - (a.change_pct ?? -Infinity));

  return (
    <section className="monthly-dashboard" aria-label="월간 모멘텀 스크리너">
      <TabHeader title="월간 모멘텀"
        description="월말 모멘텀 순위 상위 10종목을 월중 유지합니다. 종목당 8% · 기본 현금 20%. 가격 위험은 경고, 중대 기업 위험은 매수 보류로 관리합니다."
        details={[
          { label: "기준 미국장", date: marketDate, note: "일일 점검 종가" },
          { label: "데이터 갱신 (한국 시간)", timestamp: updatedAt },
        ]}
        context={<>
          <span>SPY 시장 환경 <strong>{marketLabel}</strong></span>
          {marketSession && marketSession.kind !== "regular" && <span>배치일 미국장 일정 <strong>{sessionLabels[marketSession.kind]}</strong>
            {marketSession.date !== marketDate && <span> · {marketSession.date}</span>}
            {marketSession.kind === "early_close" && marketSession.close_et && ` · ${marketSession.close_et} ET`}</span>}
          {batchReferenceDate && batchReferenceDate !== marketDate && batchReferenceDate !== failedSession &&
            (marketSession?.kind === "regular" || batchReferenceDate !== marketSession?.date) && <span>최근 배치 기준 <strong>{batchReferenceDate}</strong></span>}
        </>}
      />

      {dataLoadError && <p className="monthly-panel-note" role="status">
        {dataLoadError === "results" ? "결과 파일을 읽지 못했습니다." : "배치 상태 파일을 읽지 못했습니다."}
      </p>}
      {failedSession && <p className="monthly-panel-note" role="status">미국장 {failedSession} 기준 배치에 실패했습니다. 아래는 마지막으로 게시된 결과입니다.</p>}

      <section className="sector-overview monthly-sector-overview" aria-labelledby="monthly-sector-title">
        <div className="sector-overview-heading">
          <div><h2 id="monthly-sector-title">섹터별 일일 등락률</h2><p>미국 11개 섹터 ETF · 직전 거래일 종가 대비</p></div>
          {sectorDate && sectorDate !== marketDate && <span>기준 미국장 <time dateTime={sectorDate}>{sectorDate.replaceAll("-", ".")}</time></span>}
        </div>
        {orderedSectors.length ? (
          <div className="sector-grid">
            {orderedSectors.map(({ symbol, sector, change_pct }) => (
              <div key={symbol} className={`sector-card ${change_pct == null ? "unknown" : change_pct > 0 ? "up" : change_pct < 0 ? "down" : "flat"}`}>
                <span>{sector}</span>
                <strong>{change_pct == null ? "종가 미확인" : sectorPercent.format(change_pct / 100)}</strong>
                <small>{symbol}</small>
              </div>
            ))}
          </div>
        ) : dataLoadError !== "results" && <p className="monthly-panel-note">섹터 등락률 데이터 게시 대기</p>}
      </section>

      {rankingQuality && <p className="monthly-panel-note" role="status">
        {rankingQuality.reference_date !== momentum?.reference_date && `${rankingQuality.reference_date} `}월말 집계 · 전체 {count(rankingQuality.total_count)}종목 · 필수 시세 누락 {count(rankingQuality.missing_count)}종목 · 조건 통과 {count(rankingQuality.eligible_count)}종목
        {rankingQuality.status === "held" && (
          <> · 순위 갱신 보류 (필수 시세 확보율 {rankingQuality.min_coverage_pct}% 이상 및 조건 통과 10종목 필요).
            {momentum ? " 직전 순위를 표시합니다." : " 아직 게시된 순위가 없습니다."}</>
        )}
      </p>}

      <div className="monthly-overview">
        <article><span>순위 기준일 · 미국장</span><strong>{momentum?.reference_date ?? "—"}</strong><small>월말 정규장 종가</small></article>
        <article><span>기준 리밸런싱 시점</span><strong>{localDate(momentum?.rebalance_open_at ?? null)}</strong><small>월말 직후 미국장 시가 · 한국 시간 · 경과한 일정은 참고</small></article>
        <article className="monthly-next-rebalance">
          <span>예상 리밸런싱 시점 · 한국 시간</span>
          <strong>{localDate(momentum?.next_rebalance?.open_at ?? null)}</strong>
          <small>{momentum?.next_rebalance
            ? `미국장 ${momentum.next_rebalance.ranking_date} 종가로 순위 확정 후 첫 정규장 시가`
            : "월간 순위 게시 후 표시"}</small>
          {rankingQuality?.status === "held" && rankingQuality.reference_date === momentum?.next_rebalance?.ranking_date &&
            <small className="monthly-next-rebalance-held">순위 갱신 보류 · 위 날짜는 예정 시점</small>}
        </article>
      </div>

      {momentum && (
        <section className={`monthly-panel${urgentItems.length ? " monthly-emergency-panel" : ""}`} aria-labelledby="monthly-emergency-title">
          <div className="monthly-panel-heading"><h2 id="monthly-emergency-title">긴급 기업 위험 검토 · {urgentItems.length}종목</h2></div>
          <p className="monthly-panel-note">{urgentItems.length ? "월간 순위는 유지합니다. 해당 종목의 신규·추가 매수 계산은 보류되며, 별도 확인 후 매도했다면 다음 월간 순위까지 현금으로 유지합니다. 매매 주문은 직접 판단하고 실행해야 합니다." : "현재 등록된 긴급 검토 종목이 없습니다. 공시 미확인 항목은 별도 확인이 필요합니다."}</p>
          <div className="monthly-emergency-list">
            {urgentItems.map(({ ticker, name, exchange }) => {
              const risk = momentum?.emergency_review?.items[ticker] ?? momentum?.company_risk?.items[ticker];
              return <article key={ticker} className="monthly-emergency-item">
                <div className="monthly-emergency-heading">
                  <StockIdentity ticker={ticker} name={name} chartUrl={tradingViewUrl({ Ticker: ticker, Exchange: exchange ?? undefined })} />
                  <span className="monthly-risk-badge review">긴급 검토 · 매수 보류</span>
                </div>
                {risk?.evidence?.slice(0, 3).map((item, index) => <button key={`${item.date}-${item.form}-${index}`} className="monthly-filing-button" type="button" aria-haspopup="dialog" onClick={(event) => {
                  filingTrigger.current = event.currentTarget;
                  setSelectedFiling({ ticker, item });
                }}><span>{item.message}</span><small>{item.date} · {item.form} · 공시 해석</small></button>)}
                {!risk?.evidence?.length && <p className="monthly-panel-note">중대 기업 위험 경고가 확인되었습니다. 공시 내용을 추가로 확인하세요.</p>}
              </article>;
            })}
          </div>
        </section>
      )}

      <MonthlyAllocationPanel key={momentum?.reference_date} ranking={momentum} />

      <section className="monthly-panel" aria-labelledby="monthly-current-title">
        <div className="monthly-panel-heading">
          <div>
            <div className="monthly-heading-with-help">
              <h2 id="monthly-current-title">월간 모멘텀 관찰 목록</h2>
              <button ref={selectionHelp} className="monthly-risk-help" type="button" aria-haspopup="dialog"
                aria-label="월간 모멘텀 종목 선정 기준 열기" aria-controls="monthly-selection-dialog"
                onClick={() => selectionDialog.current?.showModal()}>
                <span aria-hidden="true">ⓘ</span>
              </button>
            </div>
            {momentum && <p>{momentum.period_start}~{momentum.period_end} 수익률 · {count(momentum.eligible_count)}종목 중 상위 {momentum.items.length}개{momentum.source === "existing_momentum_price_cache" && " · 기존 가격 캐시 기준"}</p>}
          </div>
        </div>
        {momentum ? (
          <>
            {momentum.selection_policy !== "month_end_only" && <p className="monthly-panel-note" role="status">전략 전환: 현재 게시된 목록은 다음 월말 순위까지 유지하며, 이후에는 월말 상위 10종목으로 갱신합니다.</p>}
            <p className="monthly-panel-note">
              {momentum.previous
                ? `지난 목록(${momentum.previous.reference_date})과 비교합니다. 새로 상위 10위에 들면 신규 편입, 지난달에도 상위 10위였으면 유지로 표시합니다.`
                : "지난달과 이번 달의 상위 10종목을 비교합니다. 첫 비교 결과는 다음 월말 순위가 게시되면 표시됩니다."}
            </p>
            {momentum.company_risk && <p className="monthly-panel-note">
              SEC 점검 {localDate(momentum.company_risk.checked_at)} (한국 시간)
              {momentum.company_risk.price_date && momentum.company_risk.price_date !== marketDate &&
                ` · 기준 미국장 ${momentum.company_risk.price_date}`}
              {" · 최근 30일 주요 공시와 최신 재무 수치 기준"}
            </p>}
            <div className="monthly-table-wrap">
              <table className="monthly-strategy-table">
                <thead><tr><th scope="col">순위</th><th scope="col">종목</th><th scope="col">12−1 수익률</th><th scope="col">52주 고점까지</th><th scope="col">섹터</th><th scope="col">지난달 대비</th><th scope="col">
                  기업·가격 위험 경고
                  <button className="monthly-risk-help" type="button" aria-haspopup="dialog" aria-label="기업·가격 위험 경고 상태 안내 열기"
                    onClick={() => companyRiskDialog.current?.showModal()}>
                    <span aria-hidden="true">ⓘ</span>
                  </button>
                </th></tr></thead>
                <tbody>
                  {momentum.items.map(({ ticker, name, exchange, return_pct, high52_distance_pct }, index) => {
                    const prior = previousRank.get(ticker);
                    const risk = momentum.company_risk?.items[ticker];
                    const priceRisk = momentum.daily_risk?.items[ticker];
                    const sector = sectorsBySymbol.get(stockSectors?.[ticker] ?? "");
                    return (
                      <tr key={ticker}>
                        <td>{index + 1}</td>
                        <td><StockIdentity ticker={ticker} name={name} chartUrl={tradingViewUrl({ Ticker: ticker, Exchange: exchange ?? undefined })} /></td>
                        <td className={return_pct >= 0 ? "monthly-profit" : "monthly-loss"}>{momentumPercent.format(return_pct / 100)}</td>
                        <td className={typeof high52_distance_pct === "number" ? "monthly-profit" : undefined}>
                          {typeof high52_distance_pct === "number" ? momentumPercent.format(high52_distance_pct / 100) : "—"}
                        </td>
                        <td>{sector?.sector ?? "미확인"}</td>
                        <td>{momentum.previous ? <span className={prior ? "monthly-badge" : "monthly-badge monthly-badge-new"}>{prior ? `유지 · 이전 ${prior}위` : "신규 편입"}</span> : "—"}</td>
                        <td className="monthly-company-risk">
                          <div className="monthly-risk-badges">
                            {urgentTickers.has(allocationTicker(ticker))
                              ? <span className="monthly-risk-badge review">긴급 검토 · 매수 보류</span>
                              : risk
                                ? <span className={`monthly-risk-badge ${risk.status}`}>{companyRiskLabels[risk.status]}</span>
                                : <span className="monthly-risk-badge unavailable">배치 점검 대기</span>}
                            {(priceRisk?.status === "severe" || priceRisk?.status === "warning") && (
                              <span className={`monthly-risk-badge ${priceRisk.status === "severe" ? "review" : "watch"}`}>
                                가격 {priceRisk.status === "severe" ? "위험" : "주의"} · 고점 대비 {typeof priceRisk.drawdown_pct === "number" ? momentumPercent.format(priceRisk.drawdown_pct / 100) : "미확인"}
                              </span>
                            )}
                          </div>
                          {risk ? (
                            <>
                              {risk.evidence.length > 0 && (
                                <ul className="monthly-filing-list">
                                  {risk.evidence.map((item, index) => (
                                    <li key={`${item.date}-${item.form}-${index}`}>
                                      <button className="monthly-filing-button" type="button" aria-haspopup="dialog" onClick={(event) => {
                                        filingTrigger.current = event.currentTarget;
                                        setSelectedFiling({ ticker, item });
                                      }}>
                                        <span>{item.message}</span>
                                        <small>{item.date} · {item.form} · 한국어 해석 <span aria-hidden="true">›</span></small>
                                      </button>
                                    </li>
                                  ))}
                                </ul>
                              )}
                              {risk.details.map((detail) => <small key={detail}>{detail}</small>)}
                            </>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {momentum.previous && (
              <div className="monthly-exits">
                <strong>목록 이탈 · 보유 중이면 정리 검토</strong>
                <span>{exits.length ? exits.map(({ ticker }) => {
                  const sector = sectorsBySymbol.get(stockSectors?.[ticker] ?? "");
                  return sector ? `${ticker} (${sector.sector})` : ticker;
                }).join(" · ") : "이탈 종목 없음"}</span>
                <small>비교 기준 {momentum.previous.reference_date} 목록</small>
              </div>
            )}
          </>
        ) : <p className="monthly-panel-note">첫 월말 순위가 게시되면 이곳에 표시됩니다.</p>}
      </section>

      <dialog ref={selectionDialog} id="monthly-selection-dialog" className="monthly-filing-dialog"
        aria-labelledby="monthly-selection-title" onClose={() => selectionHelp.current?.focus({ preventScroll: true })}>
        <header className="monthly-filing-header">
          <h2 id="monthly-selection-title">월간 모멘텀 종목 선정 기준</h2>
          <form method="dialog"><button type="submit" autoFocus>닫기</button></form>
        </header>
        <div className="monthly-filing-body">
          <dl className="monthly-risk-help-list">
            <div>
              <dt>1. 월말 시세와 거래대금 확인</dt>
              <dd>미국 상장 종목 목록에서 월말 마지막 거래일 종가가 <strong>$10 이상</strong>이고, 최근 30거래일 평균 거래대금이 <strong>$3,000만 이상</strong>인 종목을 남깁니다. 거래대금은 일별 종가 × 거래량의 평균이며, 계산에 필요한 가격과 거래량이 모두 있어야 합니다.</dd>
            </div>
            <div>
              <dt>2. 최근 한 달을 제외한 수익률 계산</dt>
              <dd>월말을 기준으로 <strong>252거래일 전 종가부터 21거래일 전 종가까지</strong>의 가격 수익률을 계산합니다. 월말까지 최근 21거래일의 가격 변화는 이 순위에 반영하지 않습니다.</dd>
            </div>
            <div>
              <dt>3. 52주 고점 근접 확인</dt>
              <dd>월말 종가가 직전 252거래일 최고 종가의 <strong>95% 이상</strong>(고점 대비 5% 이내)인 종목만 남깁니다. 계산에 필요한 252개 거래일 종가가 모두 있어야 합니다. 표에는 월말 종가와 52주 최고 종가 사이의 거리를 최고 종가 대비 비율로 표시합니다.</dd>
            </div>
            <div>
              <dt>4. 수익률 상위 10종목 선정</dt>
              <dd>위 조건을 통과한 종목을 수익률 순으로 정렬하고 <strong>상위 10개</strong>를 선정합니다. 상위 50개는 참고용 후보로 저장합니다.</dd>
            </div>
            <div>
              <dt>기업·가격 위험 점검</dt>
              <dd>최근 30일 SEC 공시와 최신 재무, 리밸런싱 이후 고점 대비 하락률을 계속 점검합니다. 고점 대비 8% 이상 하락은 주의, 12% 이상 하락은 위험 경고입니다. 중대 기업 위험은 긴급 검토 및 매수 계산 보류로 관리하며, 월중 자동 제외나 예비 종목 교체는 하지 않습니다.</dd>
            </div>
            <div>
              <dt>배치 갱신 시점</dt>
              <dd>월말 순위와 종목 목록은 월 1회 갱신하고, 위험 상태만 미국 거래일마다 갱신합니다. 종목당 목표 8%, 주식 80%, 현금 20%이며 매매 주문은 자동 실행하지 않습니다.</dd>
            </div>
            <div>
              <dt>새 월말 순위를 게시하는 조건</dt>
              <dd>전체 조회 대상의 <strong>75% 이상</strong>에서 필수 시세를 확보하고, 기본 순위 조건을 통과한 종목이 <strong>10개 이상</strong>이어야 합니다. 기준에 못 미치면 새 월말 순위를 보류하고 기존 목록이 있으면 유지합니다.</dd>
            </div>
          </dl>
        </div>
      </dialog>

      <dialog ref={companyRiskDialog} className="monthly-filing-dialog" aria-labelledby="monthly-risk-help-title">
        <header className="monthly-filing-header">
          <h2 id="monthly-risk-help-title">기업·가격 위험 경고 상태 안내</h2>
          <form method="dialog"><button type="submit">닫기</button></form>
        </header>
        <div className="monthly-filing-body">
          <p className="monthly-panel-note">중대 기업 위험은 이번 월간 순위에서 매수 계산을 보류합니다. 실제 매도 여부는 별도 검토 대상이며 월중 순위나 종목 목록은 변경하지 않습니다.</p>
          <dl className="monthly-risk-help-list">
            {(Object.keys(companyRiskLabels) as CompanyRisk["status"][]).map((status) => (
              <div key={status}>
                <dt><span className={`monthly-risk-badge ${status}`}>{companyRiskLabels[status]}</span></dt>
                <dd>{companyRiskHelp[status]}</dd>
              </div>
            ))}
          </dl>
        </div>
      </dialog>

      <dialog ref={filingDialog} className="monthly-filing-dialog" aria-labelledby="monthly-filing-title" onClose={() => {
        setSelectedFiling(null);
        filingTrigger.current?.focus();
      }}>
        {selectedFiling && (
          <>
            <header className="monthly-filing-header">
              <div>
                <h2 id="monthly-filing-title">{selectedFiling.ticker} 공시 해석</h2>
                <p>SEC {selectedFiling.item.form} · <time dateTime={selectedFiling.item.date}>{selectedFiling.item.date}</time></p>
              </div>
              <form method="dialog"><button type="submit" autoFocus>닫기</button></form>
            </header>
            <div className="monthly-filing-body">
              <section className="monthly-filing-section" aria-labelledby="monthly-filing-facts">
                <h3 id="monthly-filing-facts"><span aria-hidden="true">#</span> 공시에서 확인한 내용</h3>
                <p>{selectedFiling.item.message}</p>
                {!!selectedFiling.item.facts?.length && (
                  <ul>{selectedFiling.item.facts.map((fact) => <li key={fact}>{fact}</li>)}</ul>
                )}
              </section>
              <section className="monthly-filing-section monthly-filing-guidance" aria-labelledby="monthly-filing-guidance">
                <h3 id="monthly-filing-guidance"><span aria-hidden="true">#</span> 보유 중이라면</h3>
                {selectedFiling.item.guidance
                  ? <p>{selectedFiling.item.guidance}</p>
                  : <p className="monthly-filing-pending"><strong>판단 대기</strong> 아직 이 공시의 투자 판단이 게시되지 않았어요.</p>}
              </section>
            </div>
          </>
        )}
      </dialog>

      <section className="monthly-panel monthly-playbook" aria-labelledby="monthly-playbook-title">
        <div className="monthly-panel-heading"><h2 id="monthly-playbook-title">매수·매도와 손실 관리</h2></div>
        <dl>
          <div><dt>후보 편입</dt><dd>월말 순위 상위 10개를 선정하고 다음 월말까지 유지합니다. 위험 경고로 인한 월중 자동 교체는 하지 않습니다.</dd></div>
          <div><dt>보유 종목 검토</dt><dd>목록에서 빠진 종목은 보유 여부와 관계없이 후보 목록에서 제외된 것입니다. 배치는 매도 주문을 실행하지 않으므로 실제 보유 종목의 매매는 사용자가 따로 판단해야 합니다.</dd></div>
          <div><dt>익절 기준</dt><dd>월간 후보 목록은 고정 수익률에 따른 분할익절을 계산하지 않습니다. 계좌 수익률은 토스 탭의 현재 보유 평가 기준으로 확인할 수 있습니다.</dd></div>
        </dl>
      </section>
    </section>
  );
}
