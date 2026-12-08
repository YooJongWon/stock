import { NextRequest, NextResponse } from "next/server";
import { isValidPortfolioSession, PORTFOLIO_COOKIE_NAME } from "@/lib/portfolio-auth";
import { supabaseRequest } from "@/lib/portfolio-supabase";
import { fetchTossUsdTransactions, type TossTransaction } from "@/lib/toss";

export const runtime = "nodejs";

function reply(body: object, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

function seoulDate(value: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date(value));
  const get = (type: string) => parts.find((part) => part.type === type)?.value;
  const year = get("year"), month = get("month"), day = get("day");
  return year && month && day ? `${year}-${month}-${day}` : null;
}

function adjustedResult(row: Record<string, unknown>, transactions: TossTransaction[]) {
  const from = seoulDate(String(row.opening_checked_at));
  const to = seoulDate(String(row.latest_checked_at));
  const opening = Number(row.opening_value);
  const latest = Number(row.latest_value);
  const openingTime = Date.parse(String(row.opening_checked_at));
  const latestTime = Date.parse(String(row.latest_checked_at));
  if (!from || !to || !Number.isFinite(opening) || !Number.isFinite(latest) || !Number.isFinite(openingTime) || !Number.isFinite(latestTime)) {
    return { status: "unavailable" };
  }
  let netExternalFlow = 0;
  let weightedFlows = 0;
  let unsupported = false;
  let transactionCount = 0;
  let externalFlowCount = 0;
  const firstDay = Date.parse(`${from}T00:00:00Z`);
  const lastDay = Date.parse(`${to}T00:00:00Z`);
  const periodDays = Math.max(1, (lastDay - firstDay) / 86_400_000);
  for (const transaction of transactions) {
    if (transaction.currency !== "USD" || transaction.settlementDate.slice(0, 10) < from || transaction.settlementDate.slice(0, 10) > to) continue;
    transactionCount += 1;
    const amount = Number(transaction.netAmount ?? transaction.amount);
    if (!Number.isFinite(amount)) { unsupported = true; continue; }
    let flow = 0;
    switch (transaction.transactionType) {
      case "DEPOSIT": case "EXCHANGE_IN": flow = amount; break;
      case "WITHDRAWAL": case "EXCHANGE_OUT": flow = -amount; break;
      case "SECURITIES_TRANSFER_IN": case "SECURITIES_TRANSFER_OUT": unsupported = true; break;
      case "BUY": case "SELL": case "DIVIDEND": case "INTEREST": case "FEE": break;
      default: unsupported = true;
    }
    if (flow && transaction.isCancellation) flow *= -1;
    if (flow) {
      externalFlowCount += 1;
      netExternalFlow += flow;
      const flowDay = Date.parse(`${transaction.settlementDate.slice(0, 10)}T00:00:00Z`);
      const weight = Math.max(0, Math.min(1, (lastDay - flowDay) / (periodDays * 86_400_000)));
      weightedFlows += flow * weight;
    }
  }
  if (openingTime === latestTime) return { status: "collecting", transactionCount };
  if (unsupported) return { status: "incomplete", transactionCount };
  const profitLoss = latest - opening - netExternalFlow;
  const dietzCapital = opening + weightedFlows;
  return {
    status: "adjusted", transactionCount, externalFlowCount, netExternalFlow, profitLoss,
    returnRate: dietzCapital > 0 ? profitLoss / dietzCapital : null,
  };
}

async function transactionHistory(from: string, to: string) {
  const relayUrl = process.env.TOSS_RELAY_URL;
  const relaySecret = process.env.TOSS_RELAY_SECRET;
  if (relayUrl || relaySecret) {
    if (!relayUrl || !relaySecret || new URL(relayUrl).protocol !== "https:") throw new Error("Relay is not configured");
    const url = new URL("/transactions", relayUrl);
    url.searchParams.set("from", from);
    url.searchParams.set("to", to);
    const response = await fetch(url, {
      cache: "no-store", redirect: "error", headers: { Authorization: `Bearer ${relaySecret}` },
      signal: AbortSignal.timeout(28000),
    });
    if (!response.ok) throw new Error("Transaction relay failed");
    const data = await response.json();
    if (!Array.isArray(data?.transactions)) throw new Error("Invalid transaction relay response");
    return data.transactions as TossTransaction[];
  }
  const clientId = process.env.TOSS_CLIENT_ID;
  const clientSecret = process.env.TOSS_CLIENT_SECRET;
  if (!clientId || !clientSecret) throw new Error("Toss API is not configured");
  return fetchTossUsdTransactions(clientId, clientSecret, from, to);
}

export async function GET(request: NextRequest) {
  if (!isValidPortfolioSession(request.cookies.get(PORTFOLIO_COOKIE_NAME)?.value)) {
    return reply({ error: "토스 계좌 조회 인증이 필요합니다." }, 401);
  }

  try {
    const response = await supabaseRequest(
      "private_toss_monthly_performance?select=month_start,currency,opening_value,latest_value,opening_checked_at,latest_checked_at&order=month_start.desc&limit=60",
    );
    const rows: unknown = await response.json();
    if (!Array.isArray(rows)) return reply({ error: "월별 기록 형식이 올바르지 않습니다." }, 502);
    const dates = rows.flatMap((row: Record<string, unknown>) => [
      seoulDate(String(row.opening_checked_at)), seoulDate(String(row.latest_checked_at)),
    ]).filter((date): date is string => date !== null);
    let transactions: TossTransaction[] | null = null;
    if (dates.length) {
      try { transactions = await transactionHistory(dates.sort()[0], dates.sort().at(-1)!); } catch { /* report unavailable per row */ }
    }
    const months = rows.map((row: Record<string, unknown>) => {
      const from = seoulDate(String(row.opening_checked_at));
      const to = seoulDate(String(row.latest_checked_at));
      const adjusted = transactions && from && to
        ? adjustedResult(row, transactions)
        : { status: "unavailable" };
      return { ...row, adjusted };
    });
    return reply({ months });
  } catch {
    return reply({ error: "월별 기록을 불러오지 못했습니다. 저장 테이블 설정을 확인해 주세요." }, 503);
  }
}
