"use client";

import { useEffect, useState } from "react";

// Scheduled NYSE/Nasdaq equity sessions (not an exchange live feed).
const nyDateTime = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
  weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const seoulTime = new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

const seoulDate = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit", weekday: "short",
});

type TradingStatus = { label: string; detail: string; color: string };

function nthWeekday(year: number, month: number, weekday: number, nth: number) {
  const first = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  return 1 + ((weekday - first + 7) % 7) + 7 * (nth - 1);
}
function lastWeekday(year: number, month: number, weekday: number) {
  const last = new Date(Date.UTC(year, month, 0));
  return last.getUTCDate() - ((last.getUTCDay() - weekday + 7) % 7);
}
function observed(year: number, month: number, day: number) {
  const date = new Date(Date.UTC(year, month - 1, day));
  const dayOfWeek = date.getUTCDay();
  if (dayOfWeek === 6) date.setUTCDate(date.getUTCDate() - 1);
  if (dayOfWeek === 0) date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}
function easterSunday(year: number) {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k + 7) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(year, month - 1, day));
}
function dayKey(year: number, month: number, day: number) {
  return [year, String(month).padStart(2, "0"), String(day).padStart(2, "0")].join("-");
}
function holidayName(year: number, month: number, day: number, weekday: string) {
  const key = dayKey(year, month, day);
  if (weekday === "Sat" || weekday === "Sun") return "주말 휴장";
  const goodFriday = easterSunday(year);
  goodFriday.setUTCDate(goodFriday.getUTCDate() - 2);
  const holidays: [string, string][] = [
    [dayKey(year, 1, 1), "신정"],
    [dayKey(year, 1, nthWeekday(year, 1, 1, 3)), "마틴 루터 킹 데이"],
    [dayKey(year, 2, nthWeekday(year, 2, 1, 3)), "대통령의 날"],
    [goodFriday.toISOString().slice(0, 10), "성금요일"],
    [dayKey(year, 5, lastWeekday(year, 5, 1)), "메모리얼 데이"],
    [observed(year, 6, 19), "준틴스 데이"],
    [observed(year, 7, 4), "독립기념일"],
    [dayKey(year, 9, nthWeekday(year, 9, 1, 1)), "노동절"],
    [dayKey(year, 11, nthWeekday(year, 11, 4, 4)), "추수감사절"],
    [observed(year, 12, 25), "크리스마스"],
  ];
  // NYSE does not observe New Year's Day on the prior Friday when Jan 1 falls on Saturday.
  return holidays.find(([date, name]) => date === key && (name !== "신정" || day === 1))?.[1] ?? null;
}
function getStatus(now: Date): TradingStatus {
  const parts = Object.fromEntries(nyDateTime.formatToParts(now).map(part => [part.type, part.value]));
  const year = Number(parts.year), month = Number(parts.month), day = Number(parts.day);
  const minutes = Number(parts.hour) * 60 + Number(parts.minute);
  const holiday = holidayName(year, month, day, parts.weekday);
  const dateLabel = `${parts.month}/${parts.day} ET`;
  if (holiday) return { label: "미국장 휴장", detail: `${dateLabel} · ${holiday}`, color: "#f0a4a4" };
  const thanksgiving = nthWeekday(year, 11, 4, 4);
  const earlyClose = (month === 11 && day === thanksgiving + 1)
    || (month === 12 && day === 24)
    || (month === 7 && day === 3);
  const closing = earlyClose ? 13 * 60 : 16 * 60;
  if (minutes < 9 * 60 + 30) return { label: "미국장 개장 전", detail: `${dateLabel} · 09:30 ET 개장`, color: "#a5b4c8" };
  if (minutes < closing) return {
    label: "미국장 거래 중",
    detail: `${dateLabel} · ${earlyClose ? "13:00" : "16:00"} ET 마감`,
    color: "#65dfb5",
  };
  return { label: "미국장 마감", detail: `${dateLabel} · ${earlyClose ? "조기 폐장" : "정규장 종료"}`, color: "#a5b4c8" };
}

function getKoreaDatePlan(now: Date) {
  const parts = Object.fromEntries(seoulDate.formatToParts(now).map(part => [part.type, part.value]));
  const year = Number(parts.year), month = Number(parts.month), day = Number(parts.day);
  const holiday = holidayName(year, month, day, parts.weekday);
  if (holiday) return { dateLabel: parts.month + "/" + parts.day, label: "휴장 예정 · " + holiday };
  const thanksgiving = nthWeekday(year, 11, 4, 4);
  const earlyClose = (month === 11 && day === thanksgiving + 1)
    || (month === 12 && day === 24)
    || (month === 7 && day === 3);
  return {
    dateLabel: parts.month + "/" + parts.day,
    label: earlyClose ? "조기 폐장 예정" : "정규장 예정",
  };
}
export default function UsMarketStatus() {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    const update = () => setNow(new Date());
    update();
    const timer = window.setInterval(update, 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const status = now ? getStatus(now) : null;
  const koreaPlan = now ? getKoreaDatePlan(now) : null;
  return (
    <div aria-label="미국 증시 거래 일정" style={{
      margin: "12px 0 2px", padding: "12px 16px", border: "1px solid #25384a",
      background: "#101b29", borderRadius: 10, display: "flex", flexDirection: "column",
      alignItems: "flex-start", gap: 9,
    }}>
      <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: "4px 9px" }}>
        <span aria-hidden="true" style={{
          width: 8, height: 8, borderRadius: "50%", background: status?.color ?? "#a5b4c8",
        }} />
        <strong style={{ color: status?.color ?? "#a5b4c8", fontSize: 13 }}>
          {status?.label ?? "미국장 일정 확인 중"}
        </strong>
        {status && <span style={{ fontSize: 12, color: "#b0c0d2" }}>{status.detail}</span>}
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "baseline", gap: "6px 22px", fontSize: 12 }}>
        <div style={{ display: "flex", flexWrap: "wrap", gap: "4px 8px" }}>
          <span style={{ color: "#91a3b9" }}>한국 현재 시각</span>
          <strong style={{ color: "#d3deeb" }}>{now ? seoulTime.format(now) : "확인 중"}</strong>
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: "4px 8px" }}>
          <span style={{ color: "#91a3b9" }}>오늘 미국장 · {koreaPlan?.dateLabel ?? "—"}</span>
          <strong style={{ color: "#d3deeb" }}>{koreaPlan?.label ?? "일정 확인 중"}</strong>
        </div>
      </div>
      <span style={{ fontSize: 10, color: "#91a3b9" }}>NYSE/Nasdaq 정규 거래 일정 기준</span>
    </div>
  );
}
