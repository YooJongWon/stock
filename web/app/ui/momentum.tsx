"use client";

import { useEffect, useState } from "react";
import MomentumBollinger, { type BollingerWatchlist } from "./momentum-bollinger";
import TabHeader from "./tab-header";

type Snapshot = {
  bollinger?: BollingerWatchlist;
  status: string;
  data_date?: string;
  generated_at?: string;
};

export default function Momentum() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/data/latest-momentum.json", { cache: "no-store", signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error("Could not load the Bollinger Band watchlist");
        return response.json() as Promise<Snapshot>;
      })
      .then((data) => { if (!controller.signal.aborted) setSnapshot(data); })
      .catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, []);

  const failed = snapshot?.status === "failed";
  const unavailable = snapshot?.bollinger?.status === "unavailable";
  const failedScan = failed || unavailable;
  const age = snapshot?.generated_at ? Date.now() - Date.parse(snapshot.generated_at) : NaN;
  const stale = !Number.isFinite(age) || age > 96 * 3600 * 1000;
  return <section className="momentum-panel">
    <TabHeader
      title="급등 모멘텀"
      description="장중에 확인할 미국 주식 후보를 볼린저밴드로 미리 추립니다."
      details={[
        { label: "기준 미국장", date: snapshot?.data_date, note: failedScan ? "조회 시도 기준" : undefined },
        { label: "데이터 갱신 (한국 시간)", timestamp: failedScan ? undefined : snapshot?.generated_at,
          value: failedScan ? "갱신 실패" : undefined, tone: failedScan ? "warning" : undefined },
      ]}
    />
    {error ? <p role="alert">볼린저밴드 관찰 목록을 불러오지 못했습니다.</p>
      : snapshot ? <MomentumBollinger watchlist={snapshot.bollinger} stale={stale} failed={failed} />
        : <p role="status">볼린저밴드 관찰 목록을 불러오는 중입니다.</p>}
  </section>;
}
