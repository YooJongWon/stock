import { NextRequest, NextResponse } from "next/server";
import { createAllocationQuote, isValidPortfolioSession, PORTFOLIO_COOKIE_NAME, portfolioAuthConfigured } from "@/lib/portfolio-auth";

import { fetchTossSnapshot, TossError, type TossSnapshot } from "@/lib/toss";
import { allocationBalance } from "@/lib/monthly-allocation";
import { supabaseRequest } from "@/lib/portfolio-supabase";

export const runtime = "nodejs";
const monthlyHistoryTable = "private_toss_monthly_performance";

function reply(body: object, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

function monthInSeoul(timestamp: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Seoul", year: "numeric", month: "2-digit",
  }).formatToParts(new Date(timestamp));
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  return year && month ? `${year}-${month}-01` : null;
}

function usdAmount(value: string | null | undefined) {
  if (!value || !/^-?\d+(?:\.\d+)?$/.test(value)) return null;
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : null;
}

function usdAccountValue(snapshot: TossSnapshot) {
  if (!snapshot.accounts.length) return null;
  let total = 0;
  for (const account of snapshot.accounts) {
    const cash = usdAmount(account.buyingPower?.find(({ currency }) => currency === "USD")?.amount);
    if (cash === null) return null;
    total += cash;
    for (const holding of account.holdings.filter(({ currency }) => currency === "USD")) {
      const value = usdAmount(holding.value);
      if (value === null) return null;
      total += value;
    }
  }
  return Number.isFinite(total) ? total : null;
}

async function recordMonthlyPerformance(snapshot: TossSnapshot) {
  const monthStart = monthInSeoul(snapshot.checkedAt);
  const totalUsd = usdAccountValue(snapshot);
  if (!monthStart || totalUsd === null) return;

  const opening = {
    month_start: monthStart,
    currency: "USD",
    opening_value: totalUsd,
    latest_value: totalUsd,
    opening_checked_at: snapshot.checkedAt,
    latest_checked_at: snapshot.checkedAt,
  };
  await supabaseRequest(`${monthlyHistoryTable}?on_conflict=month_start`, {
    method: "POST",
    headers: { Prefer: "resolution=ignore-duplicates,return=minimal" },
    body: JSON.stringify([opening]),
  });
  await supabaseRequest(
    `${monthlyHistoryTable}?month_start=eq.${monthStart}&latest_checked_at=lt.${encodeURIComponent(snapshot.checkedAt)}`,
    {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ latest_value: totalUsd, latest_checked_at: snapshot.checkedAt }),
    },
  );
}

export async function GET(request: NextRequest) {
  if (!portfolioAuthConfigured()) {
    return reply({ error: "포트폴리오 인증 환경변수가 설정되지 않았습니다." }, 503);
  }
  if (!isValidPortfolioSession(request.cookies.get(PORTFOLIO_COOKIE_NAME)?.value)) {
    return reply({ error: "포트폴리오 인증이 필요합니다." }, 401);
  }

  const rankingDate = request.nextUrl.searchParams.get("allocation");
  async function snapshotReply(snapshot: TossSnapshot) {
    // Historical snapshots are best-effort so an unconfigured history table
    // does not block the live Toss account view.
    await recordMonthlyPerformance(snapshot).catch(() => undefined);
    if (!rankingDate || !/^\d{4}-\d{2}-\d{2}$/.test(rankingDate)) return reply(snapshot);
    const balance = allocationBalance(snapshot);
    if (!balance) return reply({ error: "달러 매수 가능 금액이나 보유 종목 평가액이 일부 누락됐습니다. 다시 조회해 주세요." }, 502);
    return reply({ ...snapshot, quote: createAllocationQuote(rankingDate, balance.capitalCents, snapshot.checkedAt) });
  }

  const relayUrl = process.env.TOSS_RELAY_URL;
  const relaySecret = process.env.TOSS_RELAY_SECRET;
  const clientId = process.env.TOSS_CLIENT_ID;
  const clientSecret = process.env.TOSS_CLIENT_SECRET;

  try {
    if (relayUrl || relaySecret) {
      if (!relayUrl || !relaySecret || new URL(relayUrl).protocol !== "https:") {
        return reply({ error: "토스증권 중계 서버 설정을 확인해 주세요." }, 503);
      }

      const response = await fetch(new URL("/snapshot", relayUrl), {
        cache: "no-store",
        redirect: "error",
        headers: { Authorization: `Bearer ${relaySecret}` },
        signal: AbortSignal.timeout(28000),
      });
      if (response.status === 401) {
        return reply({ error: "토스증권 중계 서버 인증에 실패했습니다." }, 502);
      }
      const data = await response.json();
      if (!response.ok) throw new TossError(data?.upstreamStatus ?? response.status);
      return await snapshotReply(data);
    }

    if (!clientId || !clientSecret) {
      return reply({ error: "토스증권 API 키가 서버에 설정되지 않았습니다." }, 503);
    }
    return await snapshotReply(await fetchTossSnapshot(clientId, clientSecret));
  } catch (error) {
    if (error instanceof TossError) {
      if (error.status === 403) {
        return reply({ error: "토스증권이 접근을 거부했습니다. 서버의 발신 IP와 API 권한을 확인해 주세요." }, 502);
      }
      if (error.status === 401) {
        return reply({ error: "토스증권 인증에 실패했습니다. API 키 설정을 확인하거나 다시 시도해 주세요." }, 502);
      }
      if (error.status === 429) {
        return reply({ error: "토스증권 호출 한도에 도달했습니다. 잠시 후 다시 시도해 주세요." }, 429);
      }
    }
    return reply({ error: "토스증권 연결에 실패했습니다. 잠시 후 다시 시도해 주세요." }, 502);
  }
}
