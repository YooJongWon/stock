import { readFile } from "node:fs/promises";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { isValidAllocationSignature, isValidPortfolioSession, PORTFOLIO_COOKIE_NAME } from "@/lib/portfolio-auth";
import { supabaseRequest } from "@/lib/portfolio-supabase";
import { MONTHLY_ALLOCATION_KEY, readAllocation, confirmAllocationQuote, usdCents } from "@/lib/monthly-allocation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function reply(body: object, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

function authorized(request: NextRequest) {
  return isValidPortfolioSession(request.cookies.get(PORTFOLIO_COOKIE_NAME)?.value);
}

async function readOwner() {
  const response = await supabaseRequest("private_portfolio_data?select=calculator_settings,updated_at&id=eq.owner");
  const [owner] = await response.json() as { calculator_settings: Record<string, unknown> | null; updated_at: string }[];
  return owner;
}

export async function GET(request: NextRequest) {
  if (!authorized(request)) return reply({ error: "인증이 필요합니다." }, 401);
  try {
    const settings = (await readOwner())?.calculator_settings;
    return reply({
      confirmed: readAllocation(settings?.[MONTHLY_ALLOCATION_KEY]),
      legacyCents: usdCents(typeof settings?.total === "string" ? settings.total : null),
    });
  } catch {
    return reply({ error: "저장된 배정 자금을 불러오지 못했습니다." }, 503);
  }
}

export async function POST(request: NextRequest) {
  if (!authorized(request)) return reply({ error: "인증이 필요합니다." }, 401);
  const body: unknown = await request.json().catch(() => null);
  const confirmed = confirmAllocationQuote(body, new Date().toISOString());
  if (!confirmed) return reply({ error: "배정 금액을 다시 조회해 주세요." }, 400);
  const { referenceDate, capitalCents, baseCapitalCents, adjustmentCents, checkedAt } = confirmed;
  const quoteAge = Date.now() - Date.parse(checkedAt);
  if (quoteAge < -60_000 || quoteAge > 15 * 60_000 ||
      !isValidAllocationSignature(referenceDate, baseCapitalCents, checkedAt, (body as Record<string, unknown>).signature)) {
    return reply({ error: "토스 조회 정보가 만료되었거나 변경됐습니다. 다시 조회해 주세요." }, 409);
  }

  try {
    const latest = JSON.parse(await readFile(path.join(process.cwd(), "public", "data", "latest-results.json"), "utf8"));
    if (latest.monthly_momentum?.reference_date !== referenceDate || latest.monthly_momentum?.items?.length !== 10) {
      return reply({ error: "월간 순위가 변경됐습니다. 페이지를 새로고침해 주세요." }, 409);
    }
    const owner = await readOwner();
    if (!owner) return reply({ error: "배정 자금 저장 계정을 확인할 수 없습니다." }, 503);
    const settings = owner.calculator_settings ?? {};
    const stored = readAllocation(settings[MONTHLY_ALLOCATION_KEY]);
    if (stored?.referenceDate === referenceDate && stored.checkedAt === checkedAt && stored.capitalCents === capitalCents &&
        stored.baseCapitalCents === baseCapitalCents && stored.adjustmentCents === adjustmentCents) {
      return reply({ confirmed: stored });
    }
    if (stored && Date.parse(stored.checkedAt) > Date.parse(checkedAt)) {
      return reply({ error: "더 최근에 조회한 배정 금액이 저장돼 있습니다. 다시 조회해 주세요." }, 409);
    }
    const result = await supabaseRequest(`private_portfolio_data?id=eq.owner&updated_at=eq.${encodeURIComponent(owner.updated_at)}`, {
      method: "PATCH",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({
        calculator_settings: { ...settings, [MONTHLY_ALLOCATION_KEY]: confirmed },
        updated_at: confirmed.confirmedAt,
      }),
    });
    if (!(await result.json()).length) return reply({ error: "저장 정보가 변경됐습니다. 다시 시도해 주세요." }, 409);
    return reply({ confirmed });
  } catch {
    return reply({ error: "배정 자금을 저장하지 못했습니다. 다시 시도해 주세요." }, 503);
  }
}
