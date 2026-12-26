import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { AddressInfo } from "node:net";
import { createApp } from "../src/app.ts";
import { openDb } from "../src/db/index.ts";
import { migrateAndSeed } from "../src/db/seed.ts";
import type { LlmClient } from "../src/genie/llm.ts";

/** Real HTTP server on a random port with an in-memory Postgres. */
export async function startHarness(llm: LlmClient | null = null) {
  const db = await openDb({});
  await migrateAndSeed(db);
  let base = "";
  const server = createApp(db, { llm, mcpUrl: () => `${base}/mcp` }).listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const http = async (path: string, token?: string, body?: unknown, method = body ? "POST" : "GET") => {
    const res = await fetch(base + path, {
      method, body: body ? JSON.stringify(body) : undefined,
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    });
    return { status: res.status, data: (await res.json().catch(() => null)) as any };
  };
  const user = async (profile: Record<string, unknown> = {}) =>
    (await http("/api/eval/token", undefined, { diet: "nonveg", allergens: [], city: "Bengaluru", budget: 500, ...profile })).data.token as string;
  const mcp = async (token: string) => {
    const client = new Client({ name: "test", version: "1" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const r: any = await client.callTool({ name, arguments: args });
      const data = r.structuredContent ?? (() => { try { return JSON.parse(r.content[0].text); } catch { return { raw: r.content[0].text }; } })();
      return { ok: !r.isError, data };
    };
    return { client, call };
  };
  const chat = async (token: string, message: string) => {
    const res = await fetch(`${base}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify({ message }) });
    const events = (await res.text()).split("\n\n").filter((l) => l.startsWith("data: ")).map((l) => JSON.parse(l.slice(6)));
    const done = events.find((e) => e.type === "done");
    if (!done) throw new Error(`chat failed: ${JSON.stringify(events)}`);
    return { reply: done.reply as string, done, events };
  };
  const close = async () => { server.closeAllConnections(); server.close(); await db.close(); };
  return { db, base, http, user, mcp, chat, close };
}
export type Harness = Awaited<ReturnType<typeof startHarness>>;
