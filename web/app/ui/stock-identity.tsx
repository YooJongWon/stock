type StockIdentityProps = {
  ticker: string;
  name?: string | null;
  chartUrl: string;
};

export default function StockIdentity({ ticker, name, chartUrl }: StockIdentityProps) {
  const company = name && name.trim() !== ticker ? name.trim() : "";
  return (
    <a className="stock-identity" href={chartUrl} target="_blank" rel="noopener noreferrer"
      aria-label={`${ticker}${company ? " · " + company : ""} TradingView 차트 새 탭`}>
      <span className="stock-identity-ticker">{ticker}<span className="stock-identity-arrow" aria-hidden="true">↗</span></span>
      {company && <span className="stock-identity-name">{company}</span>}
    </a>
  );
}
