import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { fetchTossSnapshot, fetchTossUsdTransactions, TossError, type TossSnapshot } from "../lib/toss.ts";

const { TOSS_CLIENT_ID: clientId, TOSS_CLIENT_SECRET: clientSecret, TOSS_RELAY_SECRET: secret } = process.env;
if (!clientId || !clientSecret || !secret || secret.length < 32) {
  throw new Error("Set TOSS_CLIENT_ID, TOSS_CLIENT_SECRET and TOSS_RELAY_SECRET (at least 32 characters).");
}

const digest = (value: string) => createHash("sha256").update(value).digest();
const expected = digest(`Bearer ${secret}`);
let pending: Promise<TossSnapshot> | undefined;

createServer(async (request, response) => {
  const reply = (status: number, body: object) => {
    response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "private, no-store" });
    response.end(JSON.stringify(body));
  };
  const url = new URL(request.url ?? "/", "http://localhost");
  if (request.method !== "GET" || !["/snapshot", "/transactions"].includes(url.pathname)) return reply(404, {});
  if (!timingSafeEqual(expected, digest(request.headers.authorization ?? ""))) return reply(401, {});

  try {
    if (url.pathname === "/transactions") {
      const from = url.searchParams.get("from") ?? "";
      const to = url.searchParams.get("to") ?? "";
      if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) {
        return reply(400, {});
      }
      return reply(200, { transactions: await fetchTossUsdTransactions(clientId, clientSecret, from, to) });
    }
    pending ??= fetchTossSnapshot(clientId, clientSecret).finally(() => { pending = undefined; });
    reply(200, await pending);
  } catch (error) {
    reply(502, { upstreamStatus: error instanceof TossError ? error.status : null });
  }
}).listen(8787, "127.0.0.1");
