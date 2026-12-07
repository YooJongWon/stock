import type { ReactNode } from "react";

const koreanTimestamp = new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

type Detail = {
  label: string;
  date?: string | null;
  timestamp?: string | null;
  value?: string;
  note?: string;
  tone?: "positive" | "warning";
};

function detailValue({ date, timestamp, value }: Detail) {
  if (timestamp) {
    const instant = new Date(timestamp);
    if (Number.isFinite(instant.getTime())) {
      const parts = Object.fromEntries(koreanTimestamp.formatToParts(instant).map(({ type, value }) => [type, value]));
      return <time dateTime={timestamp}>{parts.year}.{parts.month}.{parts.day} {parts.hour}:{parts.minute}</time>;
    }
  }
  if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return <time dateTime={date}>{date.replaceAll("-", ".")}</time>;
  }
  return value ?? "확인 대기";
}

export default function TabHeader({ title, description, details, action, context }: {
  title: string;
  description: string;
  details: Detail[];
  action?: ReactNode;
  context?: ReactNode;
}) {
  return (
    <header className="dashboard-tab-header">
      <div className="dashboard-tab-heading">
        <div>
          <h1>{title}</h1>
          <p>{description}</p>
        </div>
        {action && <div className="dashboard-tab-action">{action}</div>}
      </div>
      <dl className="dashboard-tab-details">
        {details.map(detail => (
          <div key={detail.label}>
            <dt>{detail.label}</dt>
            <dd data-tone={detail.tone}>
              <strong>{detailValue(detail)}</strong>
              {detail.note && <small>{detail.note}</small>}
            </dd>
          </div>
        ))}
      </dl>
      {context && <div className="dashboard-tab-context">{context}</div>}
    </header>
  );
}
