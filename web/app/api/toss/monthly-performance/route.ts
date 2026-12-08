import { NextRequest, NextResponse } from "next/server";
import { isValidPortfolioSession, PORTFOLIO_COOKIE_NAME } from "@/lib/portfolio-auth";
import { supabaseRequest } from "@/lib/portfolio-supabase";

export const runtime = "nodejs";

function reply(body: object, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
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
    return Array.isArray(rows) ? reply({ months: rows }) : reply({ error: "월별 기록 형식이 올바르지 않습니다." }, 502);
  } catch {
    return reply({ error: "월별 기록을 불러오지 못했습니다. 저장 테이블 설정을 확인해 주세요." }, 503);
  }
}
