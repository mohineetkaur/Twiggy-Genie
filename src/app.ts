import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import express, { type NextFunction, type Request, type Response } from "express";
import { z, ZodError } from "zod";
import { config } from "./config.ts";
import * as auth from "./commerce/auth.ts";
import { AppError } from "./commerce/errors.ts";
import { CITIES } from "./commerce/geo.ts";
import { DIETS, type Diet } from "./commerce/rules.ts";
import * as commerce from "./commerce/service.ts";
import { orderEvents } from "./commerce/simulator.ts";
import type { Db } from "./db/index.ts";
import { Genie } from "./genie/agent.ts";
import { openAiCompatible, type LlmClient } from "./genie/llm.ts";
import { mcpHandler } from "./mcp/server.ts";

/** Fixed window, in memory: enough for one instance. */
function rateLimit(max: number, windowMs = 60_000) {
  const hits = new Map<string, { n: number; until: number }>();
  return (req: Request, res: Response, next: NextFunction) => {
    const key = (req.headers.authorization as string) || req.ip || "?";
    const now = Date.now();
    if (hits.size > 5000) for (const [k, v] of hits) if (v.until < now) hits.delete(k);
    const h = hits.get(key);
    if (!h || h.until < now) hits.set(key, { n: 1, until: now + windowMs });
    else if (++h.n > max) return void res.status(429).json({ error: { code: "RATE_LIMITED", message: "Too many requests, try again in a minute." } });
    next();
  };
}

export function createApp(db: Db, opts: { llm?: LlmClient | null; mcpUrl?: () => string } = {}) {
  const app = express();
  app.set("trust proxy", 1);
  app.disable("x-powered-by");
  app.use(express.json({ limit: "64kb" }));
  app.use((_req, res, next) => {
    res.set({ "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY" });
    next();
  });

  const llm = opts.llm !== undefined ? (opts.llm ?? undefined) : config.llm.apiKey ? openAiCompatible() : undefined;
  const genie = new Genie(db, opts.mcpUrl ?? (() => `http://127.0.0.1:${config.port}/mcp`), llm);

  app.all("/mcp", rateLimit(600), mcpHandler(db));

  const api = express.Router();
  const me = (req: Request) => auth.userForToken(db, req.headers.authorization);
  const h = (fn: (req: Request) => Promise<unknown>) => async (req: Request, res: Response, next: NextFunction) => {
    try { res.json((await fn(req)) ?? { ok: true }); } catch (e) { next(e); }
  };

  api.get("/health", h(async () => ({ ok: true, mode: llm ? "llm" : "rules" })));
  api.get("/meta", h(async () => ({ cities: CITIES, diets: DIETS, mode: llm ? "llm" : "rules", model: llm ? config.llm.model : null })));
  api.post("/eval/token", rateLimit(120), h((req) => auth.createEvalUser(db, req.body)));
  api.post("/auth/signup", rateLimit(20), h((req) => auth.signup(db, req.body)));
  api.post("/auth/login", rateLimit(20), h((req) => auth.login(db, req.body)));

  api.get("/me", h(async (req) => me(req)));
  api.put("/me", h(async (req) => { const u = await me(req); await auth.updateProfile(db, u, req.body); await genie.reset(u); return me(req); }));

  // Commerce API (REST). The same service functions back the MCP tools.
  const q = z.object({
    query: z.string().max(80), name: z.string().max(80), cuisine: z.string().max(40), city: z.string().max(30),
    veg: z.enum(["true", "false"]).transform((v) => v === "true"), max_price: z.coerce.number(), min_rating: z.coerce.number(),
    max_eta_minutes: z.coerce.number(), limit: z.coerce.number().int().min(1).max(20),
  }).partial();
  api.get("/restaurants", h(async (req) => commerce.searchRestaurants(db, await me(req), q.parse(req.query))));
  api.get("/restaurants/:id/menu", h(async (req) => commerce.getMenu(db, await me(req), String(req.params.id))));
  api.get("/cart", h(async (req) => commerce.viewCart(db, await me(req))));
  const item = z.object({
    dish_id: z.string().max(10), quantity: z.number().int().optional(), mode: z.enum(["add", "set"]).optional(), replace_cart: z.boolean().optional(),
  });
  api.post("/cart/items", h(async (req) => commerce.addToCart(db, await me(req), item.parse(req.body))));
  api.delete("/cart", h(async (req) => commerce.clearCart(db, await me(req))));
  api.post("/orders/preview", h(async (req) => commerce.previewOrder(db, await me(req))));
  api.post("/orders", h(async (req) => commerce.placeOrder(db, await me(req), z.string().max(60).parse(req.body?.confirmation_id))));
  api.get("/orders", h(async (req) => commerce.listOrders(db, await me(req))));
  api.get("/orders/:id", h(async (req) => commerce.trackOrder(db, await me(req), String(req.params.id))));
  api.post("/orders/:id/cancel", h(async (req) => commerce.cancelOrder(db, await me(req), String(req.params.id))));

  api.get("/suggestions", h(async (req) => {
    const u = await me(req);
    const hour = new Date(Date.now() + 330 * 60_000).getUTCHours();
    const [meal, ideas] = hour < 11 ? ["breakfast", ["masala dosa", "idli sambar under 200"]]
      : hour < 16 ? ["lunch", ["a light lunch in 30 minutes", "veg thali"]]
      : hour < 19 ? ["snack time", ["something spicy under 300", "pav bhaji"]]
      : hour < 23 ? ["dinner", ["dinner under 400", "paneer butter masala"]]
      : ["late night", ["a dessert under 300", "something quick"]];
    const usual = await commerce.usualOrder(db, u);
    return { meal, ideas: usual ? [`my usual from ${usual.restaurant}`, ...(ideas as string[])] : ideas, usual };
  }));

  // Genie
  api.post("/chat", rateLimit(30), async (req, res, next) => {
    try {
      const user = await me(req);
      const message = z.string().trim().min(1).max(500).parse(req.body?.message);
      const token = req.headers.authorization!.split(/\s+/)[1];
      res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no" });
      res.flushHeaders();
      const send = (e: unknown) => res.write(`data: ${JSON.stringify(e)}\n\n`);
      try {
        const result = await genie.handle(user, token, message, send);
        send({ type: "done", ...result });
      } catch (e) {
        console.error("chat", e);
        send({ type: "error", message: "Something went wrong. Nothing was ordered unless you saw an order confirmation." });
      }
      res.end();
    } catch (e) { next(e); }
  });
  api.post("/chat/reset", h(async (req) => genie.reset(await me(req))));

  // Live order tracking (SSE)
  api.get("/events", async (req, res, next) => {
    try {
      const user = await me(req);
      res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no" });
      res.flushHeaders();
      const send = (e: unknown) => res.write(`data: ${JSON.stringify(e)}\n\n`);
      orderEvents.on(user.id, send);
      const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
      req.on("close", () => { clearInterval(ping); orderEvents.off(user.id, send); });
    } catch (e) { next(e); }
  });

  // Group orders
  const friend = z.object({
    diet: z.enum(DIETS as [Diet, ...Diet[]]).optional(),
    exclude_allergens: z.array(z.string().max(30)).max(12).optional(),
  });
  api.post("/group", h(async (req) => ({ token: await commerce.createGroupLink(db, await me(req)) })));
  api.get("/group/:token", rateLimit(60), h((req) => commerce.groupMenu(db, String(req.params.token), friend.parse({
    diet: req.query.diet || undefined, exclude_allergens: req.query.allergens ? String(req.query.allergens).split(",") : undefined,
  }))));
  api.post("/group/:token/items", rateLimit(30), h((req) => commerce.groupAdd(db, String(req.params.token), friend.extend({
    dish_id: z.string().max(10), quantity: z.number().int().min(1).max(5), friend: z.string().max(40),
  }).parse(req.body))));

  api.use((_req, res) => void res.status(404).json({ error: { code: "NOT_FOUND", message: "No such endpoint" } }));
  app.use("/api", api);

  const dist = fileURLToPath(new URL("../web/dist", import.meta.url));
  if (existsSync(dist)) {
    app.use(express.static(dist));
    app.use((req, res, next) => (req.method === "GET" ? res.sendFile("index.html", { root: dist }) : next()));
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AppError) return void res.status(err.status).json({ error: { code: err.code, message: err.message } });
    if (err instanceof ZodError) return void res.status(400).json({ error: { code: "BAD_REQUEST", message: err.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") } });
    if ((err as { type?: string }).type === "entity.parse.failed") return void res.status(400).json({ error: { code: "BAD_JSON", message: "Invalid JSON" } });
    console.error(err);
    res.status(500).json({ error: { code: "INTERNAL", message: "Something went wrong" } });
  });
  return app;
}
