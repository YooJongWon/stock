import { tradingViewChartUrl } from "@/lib/tradingview";
import StockIdentity from "./stock-identity";

type Setup = {
  ticker: string;
  name: string;
  exchange?: string;
  close: number;
  lower: number;
  middle: number;
  upper: number;
  rvol: number | null;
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
type InsideBreakout = Setup & { crossed_zone: Zone; upper_room: number };
export type BollingerWatchlist = {
  status: "success" | "degraded" | "unavailable";
  checked: number;
  missing: number;
  universe: number;
  rebound: Rebound[];
  inside_breakout?: InsideBreakout[];
};

const usd = (amount: number) => amount.toLocaleString("en-US", { style: "currency", currency: "USD" });
const percent = (ratio: number) => `${(ratio * 100).toFixed(2)}%`;

function formatZone(zone?: Zone | null) {
  return zone ? `${usd(zone.lower)}–${usd(zone.upper)} · ${percent(zone.volume_share)}` : "—";
}

function SetupRow({ item }: { item: Rebound | InsideBreakout }) {
  const exchange = item.exchange === "NYSE American" ? "AMEX" : item.exchange;
  const symbol = `${exchange ? exchange + ":" : ""}${item.ticker.replace(/-/g, ".")}`;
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
      <td>{item.volume_profile?.priority ? "우선 관찰" : "관찰"}</td>
    </> : <>
      <td>{formatZone(item.crossed_zone)}</td><td>{usd(item.upper)} · {percent(item.upper_room)}</td>
    </>}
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
    { title: "밴드 안 매물대 돌파 확인", items: watchlist.inside_breakout, columns: ["돌파한 단기 매물대", "밴드 상단 · 남은 거리"],
      guide: "완료 일봉의 몸통이 직전 20거래일의 가까운 저항 매물대 상단을 넘고, 종가가 아직 볼린저밴드 안에 있는 종목입니다. 거래대금이 큰 순서로 표시합니다." },
  ] : [];
  return <section className="momentum-section">
    <h2>볼린저밴드 관찰 목록</h2>
    <p className="momentum-muted">미국장 완료 일봉 · 20일 이동평균 ± 2표준편차 · 유형별 최대 20종목. 가격은 종가 기준 참고값입니다. 티커를 누르면 TradingView에서 장중 차트를 확인할 수 있습니다. 후보 선별 기준의 수익성은 아직 검증 전입니다.</p>
    {ready ? <p className="momentum-muted">{watchlist.universe.toLocaleString("ko-KR")}종목 중 {watchlist.checked.toLocaleString("ko-KR")}종목 점검 · 가격 누락 또는 이력 부족 {watchlist.missing.toLocaleString("ko-KR")}종목{watchlist.status === "degraded" && " · 일부 데이터 제외"}</p>
      : <p role="status">{failed || watchlist?.status === "unavailable" ? "기준일 시세를 확인하지 못해 관찰 목록을 표시할 수 없습니다." : !watchlist ? "다음 스크리닝이 완료되면 관찰 목록을 표시합니다." : "최근 갱신 데이터가 없어 관찰 목록을 숨겼습니다."}</p>}
    {sections.map(({ title, guide, columns, items }) => <section key={title} className="momentum-section">
      <h3>{title} {items && ` · ${items.length}종목`}</h3>
      <p className="momentum-muted">{guide}</p>
      {!items && <p role="status">다음 스크리닝이 완료되면 새 조건의 후보가 표시됩니다.</p>}
      {items?.length === 0 && <p className="momentum-muted">이 기준을 충족한 종목이 없습니다.</p>}
      {!!items?.length && <div className="momentum-table-wrap" role="region" aria-label={`${title} 종목 표`} tabIndex={0}>
        <table className="momentum-table" aria-label={title}>
          <thead><tr>{["종목", "종가", "하단 / 중심 / 상단", "상대 거래량", ...columns].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
          <tbody>{items.map(item => <SetupRow item={item} key={item.ticker} />)}</tbody>
        </table>
      </div>}
    </section>)}
  </section>;
}
