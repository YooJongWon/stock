const API = "https://openapi.tossinvest.com";
const requestOptions = { cache: "no-store", redirect: "error" } as const;
type Token = { value: string; expiresAt: number };

let cachedToken: Token | undefined;
let pendingToken: Promise<Token> | undefined;

export class TossError extends Error {
  readonly status: number;

  constructor(status: number) {
    super("Toss Securities API request failed");
    this.status = status;
  }
}

async function issueToken(clientId: string, clientSecret: string): Promise<Token> {
  const response = await fetch(`${API}/oauth2/token`, {
    ...requestOptions,
    method: "POST",
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id: clientId,
      client_secret: clientSecret,
    }),
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new TossError(response.status);

  const data = await response.json();
  if (typeof data?.access_token !== "string" || !data.access_token ||
      !Number.isFinite(data.expires_in) || data.expires_in <= 0) {
    throw new Error("Invalid token response");
  }

  return {
    value: data.access_token,
    expiresAt: Date.now() + Math.max(0, data.expires_in - 30) * 1000,
  };
}

async function getToken(clientId: string, clientSecret: string) {
  if (cachedToken && cachedToken.expiresAt > Date.now()) return cachedToken;

  pendingToken ??= issueToken(clientId, clientSecret)
    .then((token) => (cachedToken = token))
    .finally(() => { pendingToken = undefined; });
  return pendingToken;
}

export type TossHolding = {
  symbol: string;
  name: string;
  currency: string;
  quantity: string;
  lastPrice: string | null;
  value: string | null;
  profitLoss: string | null;
  purchaseAmount?: string | null;
  returnRate?: string | null;
};

const cashCurrencies = ["KRW", "USD"] as const;

export type TossBuyingPower = {
  currency: (typeof cashCurrencies)[number];
  amount: string | null;
};

export type TossSnapshot = {
  accountCount: number;
  checkedAt: string;
  accounts: { accountSeq: number; holdings: TossHolding[]; buyingPower?: TossBuyingPower[] }[];
};

export type TossTransaction = {
  transactionType: string;
  currency: string;
  amount: string;
  netAmount: string | null;
  settlementDate: string;
  isCancellation: boolean;
};

export async function fetchTossSnapshot(clientId: string, clientSecret: string): Promise<TossSnapshot> {
  const token = await getToken(clientId, clientSecret);
  const accounts = await readResult("/api/v1/accounts", token);
  if (!Array.isArray(accounts)) throw new Error("Invalid accounts response");

  const holdings = await Promise.all(accounts.map(async (account) => {
    if (!Number.isSafeInteger(account?.accountSeq) || account.accountSeq < 1) {
      throw new Error("Invalid account selector");
    }
    const accountSeq = String(account.accountSeq);
    const [result, buyingPower] = await Promise.all([
      readResult("/api/v1/holdings", token, accountSeq),
      Promise.all(cashCurrencies.map((currency) => readBuyingPower(token, accountSeq, currency))),
    ]);
    const items: unknown = result?.items;
    if (!Array.isArray(items)) throw new Error("Invalid holdings response");
    return {
      accountSeq: account.accountSeq,
      buyingPower,
      holdings: items.map((item) => ({
        symbol: item.symbol,
        name: item.name,
        currency: item.currency,
        quantity: item.quantity,
        lastPrice: item.lastPrice ?? null,
        value: item.marketValue?.amount ?? null,
        profitLoss: item.profitLoss?.amount ?? null,
        purchaseAmount: item.marketValue?.purchaseAmount ?? null,
        returnRate: item.profitLoss?.rate ?? null,
      })),
    };
  }));

  return { accountCount: accounts.length, checkedAt: new Date().toISOString(), accounts: holdings };
}

export async function fetchTossUsdTransactions(
  clientId: string,
  clientSecret: string,
  from: string,
  to: string,
): Promise<TossTransaction[]> {
  const token = await getToken(clientId, clientSecret);
  const accounts = await readResult("/api/v1/accounts", token);
  if (!Array.isArray(accounts)) throw new Error("Invalid accounts response");
  const all: TossTransaction[] = [];
  for (const account of accounts) {
    if (!Number.isSafeInteger(account?.accountSeq) || account.accountSeq < 1) throw new Error("Invalid account selector");
    let cursor: string | undefined;
    for (let page = 0; page < 100; page += 1) {
      const query = new URLSearchParams({ from, to, limit: "100" });
      if (cursor) query.set("cursor", cursor);
      const result = await readResult(`/api/v1/transactions?${query}`, token, String(account.accountSeq));
      const items = result?.items ?? result?.transactions;
      if (!Array.isArray(items)) throw new Error("Invalid transaction response");
      for (const item of items) {
        if (typeof item?.transactionType !== "string" || typeof item?.currency !== "string" ||
            typeof item?.settlementDate !== "string") throw new Error("Invalid transaction item");
        const rawAmount = item.amount;
        if (typeof rawAmount !== "string" || !/^\d+(?:\.\d+)?$/.test(rawAmount)) throw new Error("Invalid transaction amount");
        const amount = item.netAmount ?? rawAmount;
        if (amount !== null && (typeof amount !== "string" || !/^\d+(?:\.\d+)?$/.test(amount))) {
          throw new Error("Invalid transaction amount");
        }
        if (typeof item.isCancellation !== "boolean") throw new Error("Invalid cancellation flag");
        all.push({
          transactionType: item.transactionType,
          currency: item.currency,
          amount: rawAmount,
          netAmount: amount,
          settlementDate: item.settlementDate,
          isCancellation: item.isCancellation,
        });
      }
      const next = result?.nextCursor ?? result?.pagination?.nextCursor ?? result?.nextPageToken;
      const hasMore = result?.hasNext === true || result?.hasMore === true || Boolean(next);
      if (!hasMore) break;
      if (typeof next !== "string" || !next || page === 99) throw new Error("Incomplete transaction history");
      cursor = next;
    }
  }
  return all;
}

async function readBuyingPower(token: Token, account: string, currency: TossBuyingPower["currency"]): Promise<TossBuyingPower> {
  try {
    const result = await readResult(`/api/v1/buying-power?currency=${currency}`, token, account);
    const amount = result?.cashBuyingPower;
    return {
      currency,
      amount: result?.currency === currency && typeof amount === "string" && /^-?\d+(?:\.\d+)?$/.test(amount)
        ? amount
        : null,
    };
  } catch {
    return { currency, amount: null };
  }
}

async function readResult(path: string, token: Token, account?: string) {
  const headers = new Headers({ Authorization: `Bearer ${token.value}` });
  if (account) headers.set("X-Tossinvest-Account", account);

  const response = await fetch(`${API}${path}`, {
    ...requestOptions,
    headers,
    signal: AbortSignal.timeout(8000),
  });
  if (response.status === 401 && cachedToken === token) cachedToken = undefined;
  if (!response.ok) throw new TossError(response.status);
  return (await response.json())?.result;
}
