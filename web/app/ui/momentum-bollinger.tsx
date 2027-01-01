import { useState } from "react";
import { tradingViewChartUrl } from "@/lib/tradingview";
import StockIdentity from "./stock-identity";

type RiskAlert = { date: string; message: string; url: string };
type CompanyRisk = {
  market_cap: number | null;
  alerts: RiskAlert[];
  filings_checked: boolean;
  fundamentals_checked: boolean;
  earnings: { date: string; through: string; soon: boolean } | null;
};
type Setup = {
  ticker: string;
  name: string;
  exchange?: string;
  close: number;
  rvol: number;
  prior_high20: number;
  breakout_pct: number;
  close_location: number;
  dollar_volume20: number;
  sma50: number;
  atr14: number;
  reference_stop: number;
  reference_target: number;
  stop_atr: number;
  target_r: number;
  entry_min: number;
  entry_max: number;
  growth: { revenue_growth: number; net_income_growth: number; quarter_end: string; filed: string; earnings_filed: string; earnings_url: string; financials_url: string };
  company_risk?: CompanyRisk;
};
export type BollingerWatchlist = {
  strategy?: string;
  version?: number;
  status: "success" | "degraded" | "unavailable";
  checked: number;
  missing: number;
  universe: number;
  setups?: Setup[];
  entry_session?: string;
  exit_session?: string;
  growth_stats?: { chart_candidates: number; checked: number; missing: number; earnings_events: number; growth_known: number; qualified: number };
  risk_checked_at?: string;
  halts_checked?: boolean;
  excluded?: { ticker: string; reason: RiskAlert }[];
};

const usd = (amount: number | null | undefined) =>
  typeof amount === "number" && Number.isFinite(amount)
    ? amount.toLocaleString("en-US", { style: "currency", currency: "USD" })
    : "—";
const percent = (ratio: number) => `${(ratio * 100).toFixed(2)}%`;

const compactUsd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 2 });

function RiskCell({ risk }: { risk?: CompanyRisk }) {
  if (!risk) return <td>확인 대기</td>;
  const incomplete = !risk.filings_checked || !risk.fundamentals_checked;
  return <td className="momentum-company-risk">
    <div>{risk.alerts.length ? "주의 공시·재무" : incomplete ? "일부 미확인" : "점검 범위 내 경고 없음"}</div>
    <small>{risk.market_cap == null ? "시총 미확인" : `추정 시총 ${compactUsd.format(risk.market_cap)}`}</small>
    <small>{risk.earnings
      ? `${risk.earnings.soon ? "실적 임박" : "예상 실적일"} ${risk.earnings.date}${risk.earnings.date !== risk.earnings.through ? `~${risk.earnings.through}` : ""}`
      : "예상 실적일 미확인"}</small>
    {(risk.alerts.length > 0 || incomplete) && <details>
      <summary>확인 근거</summary>
      {!risk.filings_checked && <small>SEC 공시·종목 매핑 미확인</small>}
      {risk.filings_checked && !risk.fundamentals_checked && <small>최근 재무 완충 지표 일부 또는 전부 미확인</small>}
      {risk.alerts.map((item) =>
        <small key={item.url + item.message}><a href={item.url} target="_blank" rel="noreferrer">{item.date} · {item.message}</a></small>
      )}
    </details>}
  </td>;
}

function SetupRow({ item }: { item: Setup }) {
  const [opening, setOpening] = useState("");
  const price = Number(opening);
  const entered = opening.trim() !== "";
  const eligible = entered && Number.isFinite(price) && price >= item.entry_min && price <= item.entry_max && price > item.atr14 * item.stop_atr;
  const risk = item.atr14 * item.stop_atr;
  const exchange = item.exchange === "NYSE American" ? "AMEX" : item.exchange;
  const symbol = `${exchange ? exchange + ":" : ""}${item.ticker.replace(/-/g, ".")}`;
  const company = item.company_risk;
  return <tr>
    <th scope="row"><StockIdentity ticker={item.ticker} name={item.name} chartUrl={tradingViewChartUrl(symbol)} /></th>
    <td>{usd(item.close)}</td>
    <td>{usd(item.prior_high20)} · {percent(item.breakout_pct)}</td>
    <td>{item.rvol.toFixed(2)}배</td>
    <td><strong className="monthly-profit">매출 +{percent(item.growth.revenue_growth)}</strong><br/><strong className="monthly-profit">순이익 +{percent(item.growth.net_income_growth)}</strong><br/><small>{item.growth.quarter_end} 분기</small><br/><small><a href={item.growth.earnings_url} target="_blank" rel="noreferrer">실적공시 {item.growth.earnings_filed}</a> · <a href={item.growth.financials_url} target="_blank" rel="noreferrer">10-Q {item.growth.filed}</a></small></td>
    <td><div>{usd(item.entry_min)} ~ {usd(item.entry_max)}</div><small>ATR {usd(item.atr14)}</small></td>
    <td><div className="monthly-loss">손절 {entered ? eligible ? usd(price - risk) : "—" : usd(item.reference_stop)}</div>
      <div className="monthly-profit">익절 {entered ? eligible ? usd(price + risk * item.target_r) : "—" : usd(item.reference_target)}</div>
      <small>{entered ? eligible ? "입력 시가 기준" : "진입 조건 불충족" : "전일 종가 기준 참고"}</small>
      <div><input aria-label={`${item.ticker} 다음 정규장 시가 (USD)`} type="number" min="0" step="0.01" inputMode="decimal" value={opening} onChange={event => setOpening(event.target.value)} placeholder="다음 시가 입력" style={{width:"112px",padding:"6px",marginTop:"6px",background:"transparent",color:"inherit",border:"1px solid var(--line)",borderRadius:"5px"}} /></div></td>
    <RiskCell risk={company} />
  </tr>;
}

export default function MomentumBollinger({ watchlist, stale, failed }: {
  watchlist?: BollingerWatchlist;
  stale: boolean;
  failed: boolean;
}) {
  const currentStrategy = watchlist?.strategy === "earnings_growth" && watchlist.version === 2;
  const ready = !!watchlist && currentStrategy && watchlist.status !== "unavailable" && !stale && !failed;
  const items = ready ? (watchlist.setups ?? []) : [];
  return <section className="momentum-section">
    <h2>실적 성장 모멘텀 후보 <small>· 실험 전략</small></h2>
    <p className="momentum-muted">최근 18개월 재사용 백테스트 +2.09% (39건) · 이전 구간 손실 및 표본 부족으로 수익성 미검증. 실제 매매·주문은 자동 실행하지 않습니다.</p>
    {currentStrategy && watchlist?.entry_session && <p className="momentum-muted">미국장 진입 기준일 {watchlist.entry_session} · 최대 보유 시 청산 예정일 {watchlist.exit_session ?? "—"}</p>}
    {currentStrategy && watchlist?.growth_stats && <p className="momentum-muted">돌파 {watchlist.growth_stats.chart_candidates} · SEC 확인 {watchlist.growth_stats.checked} · 실적 공시 {watchlist.growth_stats.earnings_events} · 성장 확인 {watchlist.growth_stats.growth_known} · 기준 충족 {watchlist.growth_stats.qualified} · 조회 불가 {watchlist.growth_stats.missing}</p>}
    {ready ? <p className="momentum-muted">{watchlist.universe.toLocaleString("ko-KR")}종목 중 {watchlist.checked.toLocaleString("ko-KR")}종목 점검 · 가격 누락 또는 이력 부족 {watchlist.missing.toLocaleString("ko-KR")}종목{watchlist.status === "degraded" && " · 일부 데이터 제외"}</p>
      : <p role="status">{failed || watchlist?.status === "unavailable" ? "기준일 시세 또는 SEC 실적 정보를 확인하지 못했습니다." : !currentStrategy ? "새 실적 성장 전략의 스크리닝 완료 대기 중입니다. 기존 급등 후보는 표시하지 않습니다." : "최근 갱신 데이터가 없어 관찰 목록을 숨겼습니다."}</p>}
    {ready && watchlist.risk_checked_at && <div className="momentum-muted">
      <p>회사 점검은 후보 기준의 최근 30일 SEC 공시와 최신 재무 지표를 확인합니다. 예상 실적일은 변동될 수 있습니다.</p>
      {!watchlist.halts_checked && <p role="status">거래정지 명단 미확인</p>}
      {!!watchlist.excluded?.length && <details>
        <summary>거래정지·상장 종료·파산 공시로 제외 {watchlist.excluded.length}종목</summary>
        <ul>{watchlist.excluded.map(({ ticker, reason }) => <li key={ticker}>
          <a href={reason.url} target="_blank" rel="noreferrer">{ticker} · {reason.date} · {reason.message}</a>
        </li>)}</ul>
      </details>}
    </div>}
    {ready && !watchlist.risk_checked_at && <p className="momentum-muted">다음 배치에서 회사 위험과 예상 실적일을 갱신합니다.</p>}
    <section className="momentum-section">
      <h3>전일 실적 성장 돌파 후보 · {items.length}종목</h3>
      <p className="momentum-muted">기존 20일 고점 돌파 조건 + 실적 공시 후 0~3거래일 + 전년 동기 매출·순이익 각각 20% 이상 성장. 다음 정규장 시가가 돌파가 이상이면서 신호 종가 ±0.5ATR 이내일 때만 진입 조건 충족. 손절 1.5ATR / 익절 2R(3ATR) / 최대 5거래일째 종가 청산. 실제 시가를 입력하면 참고 가격을 재계산합니다. 갭 하락 등으로 손절가 체결이 보장되지는 않습니다.</p>
      {ready && items.length === 0 && <p className="momentum-muted">이 기준을 충족하여 표시할 종목이 없습니다. 미확인 종목을 대체 편입하지 않습니다.</p>}
      {!!items.length && <div className="momentum-table-wrap" role="region" aria-label="전일 종가 돌파 후보" tabIndex={0}>
        <table className="momentum-table" aria-label="전일 종가 돌파 후보">
          <thead><tr>{["종목", "신호 종가", "직전 20일 고가 · 돌파율", "상대 거래량", "전년 동기 실적 성장", "진입 허용 시가", "손절 / 익절 계산", "회사 위험 · 실적일"].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
          <tbody>{items.map(item => <SetupRow item={item} key={item.ticker} />)}</tbody>
        </table>
      </div>}
    </section>
  </section>;
}
