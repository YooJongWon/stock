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
  company_risk?: CompanyRisk;
};
export type BollingerWatchlist = {
  status: "success" | "degraded" | "unavailable";
  checked: number;
  missing: number;
  universe: number;
  setups?: Setup[];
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
  const exchange = item.exchange === "NYSE American" ? "AMEX" : item.exchange;
  const symbol = `${exchange ? exchange + ":" : ""}${item.ticker.replace(/-/g, ".")}`;
  const company = item.company_risk;
  return <tr>
    <th scope="row"><StockIdentity ticker={item.ticker} name={item.name} chartUrl={tradingViewChartUrl(symbol)} /></th>
    <td>{usd(item.close)}</td>
    <td>{usd(item.prior_high20)} · {percent(item.breakout_pct)}</td>
    <td>{item.rvol.toFixed(2)}배</td>
    <td>{percent(item.close_location)}</td>
    <td>{usd(item.sma50)} · ATR {usd(item.atr14)}</td>
    <td>{usd(item.reference_stop)} / {usd(item.reference_target)}</td>
    <RiskCell risk={company} />
  </tr>;
}

export default function MomentumBollinger({ watchlist, stale, failed }: {
  watchlist?: BollingerWatchlist;
  stale: boolean;
  failed: boolean;
}) {
  const ready = !!watchlist && watchlist.status !== "unavailable" && !stale && !failed;
  const items = ready ? (watchlist.setups ?? []) : [];
  return <section className="momentum-section">
    <h2>급등 모멘텀 후보</h2>
    <p className="momentum-muted">미국장 완료 일봉으로 다음 세션 후보를 선정 · 최대 20종목. 이 표의 손절/목표가는 신호 종가 기준 참고값이며, 실제 진입가가 달라지면 다시 계산해야 합니다.</p>
    {ready ? <p className="momentum-muted">{watchlist.universe.toLocaleString("ko-KR")}종목 중 {watchlist.checked.toLocaleString("ko-KR")}종목 점검 · 가격 누락 또는 이력 부족 {watchlist.missing.toLocaleString("ko-KR")}종목{watchlist.status === "degraded" && " · 일부 데이터 제외"}</p>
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
    <section className="momentum-section">
      <h3>전일 종가 돌파 후보 · {items.length}종목</h3>
      <p className="momentum-muted">가격 ≥ $10, 20일 평균 거래대금 ≥ $30M, 종가가 50일선과 직전 20일 고가 위, 상대 거래량 ≥ 1.5배, 당일 고저 범위 상단 25%에서 마감한 종목입니다. 거래량 순으로 최대 20개를 표시합니다. 손절은 다음 세션 시가에서 신호일 ATR(14) 1배 아래, 목표는 1.5R로 가정합니다. 일봉만으로 손절/목표 도달 순서를 알 수 없어 백테스트에서는 같은 날 둘 다 닿으면 손절 우선으로 계산합니다. 시가 갭이 크면 표의 참고 가격은 무효이며 진입 전 재산정이 필요합니다.</p>
      {!watchlist && <p role="status">다음 스크리닝이 완료되면 후보가 표시됩니다.</p>}
      {items.length === 0 && <p className="momentum-muted">이 기준을 충족한 종목이 없습니다.</p>}
      {!!items.length && <div className="momentum-table-wrap" role="region" aria-label="전일 종가 돌파 후보" tabIndex={0}>
        <table className="momentum-table" aria-label="전일 종가 돌파 후보">
          <thead><tr>{["종목", "신호 종가", "직전 20일 고가 · 돌파율", "상대 거래량", "종가 위치", "50일선 · ATR14", "참고 손절 / 목표", "회사 위험 · 실적일"].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
          <tbody>{items.map(item => <SetupRow item={item} key={item.ticker} />)}</tbody>
        </table>
      </div>}
    </section>
  </section>;
}
