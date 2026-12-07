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
  lower: number;
  middle: number;
  upper: number;
  rvol: number | null;
  company_risk?: CompanyRisk;
};
type Zone = { lower: number; upper: number; volume_share: number };
type Rebound = Setup & {
  support: number;
  reward_risk: number;
  volume_profile?: {
    support: Zone | null;
    resistance: Zone | null;
    target: number;
    reward_risk: number;
    priority: boolean;
  } | null;
};
type InsideBreakout = Setup & {
  crossed_zone: Zone;
  upper_room: number;
  sma5: number;
  sma20: number;
  sma200: number;
  next_resistance?: Zone | null;
  reference_target?: number;
  reward_risk?: number;
};
export type BollingerWatchlist = {
  status: "success" | "degraded" | "unavailable";
  checked: number;
  missing: number;
  alignment_history_missing?: number;
  universe: number;
  rebound: Rebound[];
  inside_breakout?: InsideBreakout[];
  risk_checked_at?: string;
  halts_checked?: boolean;
  excluded?: { ticker: string; reason: RiskAlert }[];
};

const usd = (amount: number) => amount.toLocaleString("en-US", { style: "currency", currency: "USD" });
const percent = (ratio: number) => `${(ratio * 100).toFixed(2)}%`;

function formatZone(zone?: Zone | null) {
  return zone ? `${usd(zone.lower)}–${usd(zone.upper)} · ${percent(zone.volume_share)}` : "—";
}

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

function SetupRow({ item, haltsChecked }: { item: Rebound | InsideBreakout; haltsChecked?: boolean }) {
  const exchange = item.exchange === "NYSE American" ? "AMEX" : item.exchange;
  const symbol = `${exchange ? exchange + ":" : ""}${item.ticker.replace(/-/g, ".")}`;
  const company = item.company_risk;
  const priorityReady = haltsChecked && company?.filings_checked && company.fundamentals_checked
    && company.alerts.length === 0 && !!company.earnings && !company.earnings.soon;
  return <tr>
    <th scope="row"><StockIdentity ticker={item.ticker} name={item.name} chartUrl={tradingViewChartUrl(symbol)} /></th>
    <td>{usd(item.close)}</td>
    <td>{usd(item.lower)} / {usd(item.middle)} / {usd(item.upper)}</td>
    <td>{item.rvol == null ? "—" : `${item.rvol.toFixed(2)}배`}</td>
    {"support" in item ? <>
      <td>{usd(item.support)}</td>
      <td>{formatZone(item.volume_profile?.support)}</td>
      <td>{formatZone(item.volume_profile?.resistance)}</td>
      <td>{item.volume_profile ? `${usd(item.volume_profile.target)} · ${item.volume_profile.reward_risk.toFixed(2)}배` : "—"}</td>
      <td>{item.volume_profile?.priority ? priorityReady ? "우선 관찰" : "회사 위험 확인 대기" : "관찰"}</td>
    </> : <>
      <td>{usd(item.sma5)} / {usd(item.sma20)} / {usd(item.sma200)}</td>
      <td>{formatZone(item.crossed_zone)}</td><td>{usd(item.upper)} · {percent(item.upper_room)}</td>
      <td>{item.reference_target == null ? "—" : `${usd(item.reference_target)} · ${item.reward_risk?.toFixed(2)}배`}</td>
    </>}
    <RiskCell risk={company} />
  </tr>;
}

export default function MomentumBollinger({ watchlist, stale, failed }: {
  watchlist?: BollingerWatchlist;
  stale: boolean;
  failed: boolean;
}) {
  const ready = !!watchlist && watchlist.status !== "unavailable" && !stale && !failed;
  const sections = ready ? [
    { title: "밴드 안 반등", items: watchlist.rebound, columns: ["최근 저점", "단기 지지 매물대", "가까운 저항 매물대", "목표 · 보상/위험", "구분"],
      guide: "신호일 직전 20거래일의 일봉 고가·저가 범위에 거래량을 나눠 매물대를 추정합니다. 최근 저점 주변에 지지 매물대가 있고, 중심선과 가까운 저항 중 먼저 닿는 가격까지 남은 보상이 위험의 1.5배 이상이면 우선 표시합니다. 매물대 옆 비율은 20일 거래량 중 해당 구간의 추정 비중입니다." },
    { title: "정배열 매물대 돌파 확인", items: watchlist.inside_breakout, columns: ["SMA 5 / 20 / 200", "돌파한 단기 매물대", "밴드 상단 · 남은 거리", "목표 참고가 · 보상/위험"],
      guide: "5일선 > 20일선 > 200일선 정배열 상태에서 완료 일봉의 몸통이 직전 20거래일의 가까운 저항 매물대 상단을 넘고, 종가가 아직 볼린저밴드 안에 있는 종목입니다. 목표 참고가는 가까운 다음 저항과 밴드 상단 중 먼저 닿는 가격이며, 위험 거리는 돌파한 매물대 상단까지입니다. 거래대금이 큰 순서로 표시합니다. 매물대는 일봉 고가·저가 범위에 거래량을 나눠 계산한 근사값입니다." },
  ] : [];
  return <section className="momentum-section">
    <h2>볼린저밴드 관찰 목록</h2>
    <p className="momentum-muted">미국장 완료 일봉 · 20일 이동평균 ± 2표준편차 · 유형별 최대 20종목. 가격은 종가 기준 참고값입니다. 티커를 누르면 TradingView에서 장중 차트를 확인할 수 있습니다. 후보 선별 기준의 수익성은 아직 검증 전입니다.</p>
    {ready ? <p className="momentum-muted">{watchlist.universe.toLocaleString("ko-KR")}종목 중 {watchlist.checked.toLocaleString("ko-KR")}종목 점검 · 가격 누락 또는 이력 부족 {watchlist.missing.toLocaleString("ko-KR")}종목 · 200일선 이력 부족으로 정배열 매물대 돌파 확인에서 제외 {watchlist.alignment_history_missing ?? 0}종목{watchlist.status === "degraded" && " · 일부 데이터 제외"}</p>
      : <p role="status">{failed || watchlist?.status === "unavailable" ? "기준일 시세를 확인하지 못해 관찰 목록을 표시할 수 없습니다." : !watchlist ? "다음 스크리닝이 완료되면 관찰 목록을 표시합니다." : "최근 갱신 데이터가 없어 관찰 목록을 숨겼습니다."}</p>}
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
    {sections.map(({ title, guide, columns, items }) => <section key={title} className="momentum-section">
      <h3>{title} {items && ` · ${items.length}종목`}</h3>
      <p className="momentum-muted">{guide}</p>
      {!items && <p role="status">다음 스크리닝이 완료되면 새 조건의 후보가 표시됩니다.</p>}
      {items?.length === 0 && <p className="momentum-muted">이 기준을 충족한 종목이 없습니다.</p>}
      {!!items?.length && <div className="momentum-table-wrap" role="region" aria-label={`${title} 종목 표`} tabIndex={0}>
        <table className="momentum-table" aria-label={title}>
          <thead><tr>{["종목", "종가", "하단 / 중심 / 상단", "상대 거래량", ...columns, "회사 위험 · 실적일"].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
          <tbody>{items.map(item => <SetupRow item={item} haltsChecked={watchlist?.halts_checked} key={item.ticker} />)}</tbody>
        </table>
      </div>}
    </section>)}
  </section>;
}
