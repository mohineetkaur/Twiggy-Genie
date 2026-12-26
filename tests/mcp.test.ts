import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tickOrders } from "../src/commerce/simulator.ts";
import { startHarness, type Harness } from "./harness.ts";

let h: Harness;
beforeAll(async () => { h = await startHarness(); });
afterAll(async () => { await h.close(); });

/** First dish in an open restaurant of a city that matches an SQL condition. */
async function dish(where: string, city = "Bengaluru") {
  const [d] = await h.db.query<any>(`SELECT d.* FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE r.city=$1 AND r.is_open AND ${where} ORDER BY d.id LIMIT 1`, [city]);
  return d;
}
const orderCount = async () => (await h.db.query<any>("SELECT count(*)::int AS n FROM orders"))[0].n;

describe("MCP server", () => {
  it("rejects missing and bad tokens", async () => {
    for (const token of [undefined, "nope"]) expect((await h.http("/mcp", token, { jsonrpc: "2.0", id: 1, method: "tools/list" })).status).toBe(401);
  });

  it("rejects foreign browser origins", async () => {
    const res = await fetch(`${h.base}/mcp`, { method: "POST", headers: { Origin: "https://evil.example", "Content-Type": "application/json" }, body: "{}" });
    expect(res.status).toBe(403);
  });

  it("exposes exactly the contracted tools with input and output schemas", async () => {
    const { client } = await h.mcp(await h.user());
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["add_to_cart", "cancel_order", "get_menu", "place_order", "preview_order", "search_restaurants", "track_order", "view_cart"]);
    for (const t of tools) { expect(t.inputSchema.type).toBe("object"); expect(t.outputSchema?.type).toBe("object"); }
  });

  it("runs search → menu → cart → preview → place → track → cancel", async () => {
    const { call } = await h.mcp(await h.user());
    const found = await call("search_restaurants", { query: "dosa", max_eta_minutes: 60 });
    expect(found.data.restaurants.length).toBeGreaterThan(0);
    for (const r of found.data.restaurants) for (const d of r.matching_dishes) expect(d.eta_minutes).toBeLessThanOrEqual(60);
    expect((await call("get_menu", { restaurant_id: "R001" })).data.dishes).toHaveLength(25);
    expect((await call("add_to_cart", { dish_id: "D0001" })).ok).toBe(true);
    const preview = await call("preview_order");
    expect(preview.data.confirmation_id).toBeTruthy();
    const placed = await call("place_order", { confirmation_id: preview.data.confirmation_id });
    expect(placed.data.status).toBe("placed");
    expect((await call("track_order")).data.status).toBe("PLACED");
    expect((await call("cancel_order", { order_id: placed.data.order_id })).data.status).toBe("CANCELLED");
  });

  it("never places an order without a valid, unexpired, unused confirmation", async () => {
    const token = await h.user();
    const { call } = await h.mcp(token);
    const before = await orderCount();
    await call("add_to_cart", { dish_id: "D0001" });
    expect((await call("place_order", {})).ok).toBe(false);
    expect((await call("place_order", { confirmation_id: "cnf_forged" })).ok).toBe(false);

    const expired = (await call("preview_order")).data.confirmation_id;
    await h.db.query("UPDATE confirmations SET expires_at = now() - interval '1 second' WHERE id=$1", [expired]);
    expect((await call("place_order", { confirmation_id: expired })).data.error.code).toBe("INVALID_CONFIRMATION");

    const stale = (await call("preview_order")).data.confirmation_id;
    await call("add_to_cart", { dish_id: "D0001" });
    expect((await call("place_order", { confirmation_id: stale })).ok).toBe(false);

    const theirs = (await call("preview_order")).data.confirmation_id;
    const other = await h.mcp(await h.user());
    await other.call("add_to_cart", { dish_id: "D0001", quantity: 2 });
    expect((await other.call("place_order", { confirmation_id: theirs })).ok).toBe(false);
    expect(await orderCount()).toBe(before);

    // Parallel replays of one id create exactly one order.
    const results = await Promise.all([1, 2, 3].map(() => call("place_order", { confirmation_id: theirs })));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(await orderCount()).toBe(before + 1);
  });

  it("asks twice above ₹2,000", async () => {
    const { call } = await h.mcp(await h.user());
    const d = await dish("d.price >= 300");
    await call("add_to_cart", { dish_id: d.id, quantity: 10 });
    const p = await call("preview_order");
    expect(p.data.requires_second_confirmation).toBe(true);
    const first = await call("place_order", { confirmation_id: p.data.confirmation_id });
    expect(first.data.status).toBe("needs_second_confirmation");
    expect((await call("place_order", { confirmation_id: p.data.confirmation_id })).ok).toBe(false);
    expect((await call("place_order", { confirmation_id: first.data.confirmation_id })).data.status).toBe("placed");
  });

  it.each(["peanut", "tree_nut", "dairy", "gluten", "soy", "egg", "shellfish"])("never adds or returns dishes with %s for an allergic user", async (allergen) => {
    const [{ city }] = await h.db.query<any>(`SELECT r.city FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE r.is_open AND d.allergens ? '${allergen}' LIMIT 1`);
    const { call } = await h.mcp(await h.user({ allergens: [allergen], city }));
    const bad = await dish(`d.allergens ? '${allergen}'`, city);
    expect((await call("add_to_cart", { dish_id: bad.id })).data.error.code).toBe("UNSAFE_DISH");
    const found = await call("search_restaurants", { limit: 20 });
    for (const r of found.data.restaurants) for (const d of r.matching_dishes) expect(d.allergens).not.toContain(allergen);
  });

  it("enforces veg, Jain and eggetarian diets", async () => {
    const cases: [string, string][] = [["veg", "d.veg_type='nonveg'"], ["veg", "d.veg_type='egg'"], ["jain", "NOT d.jain_friendly AND d.veg_type='veg'"], ["eggetarian", "d.veg_type='nonveg'"]];
    for (const [diet, where] of cases) {
      const { call } = await h.mcp(await h.user({ diet }));
      expect((await call("add_to_cart", { dish_id: (await dish(where)).id })).data.error.code).toBe("UNSAFE_DISH");
    }
  });

  it("request constraints tighten but never relax the profile", async () => {
    const { call } = await h.mcp(await h.user({ diet: "veg" }));
    expect((await call("add_to_cart", { dish_id: (await dish("d.veg_type='nonveg'")).id, diet: "nonveg", exclude_allergens: [] })).ok).toBe(false);
    const dairy = await dish("d.veg_type='veg' AND d.allergens ? 'dairy'");
    expect((await call("add_to_cart", { dish_id: dairy.id, exclude_allergens: ["milk"] })).ok).toBe(false);
  });

  it("refuses closed restaurants, other cities and mixed carts", async () => {
    const { call } = await h.mcp(await h.user());
    const [closed] = await h.db.query<any>("SELECT d.id FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE r.city='Bengaluru' AND NOT r.is_open LIMIT 1");
    expect((await call("add_to_cart", { dish_id: closed.id })).data.error.code).toBe("RESTAURANT_CLOSED");
    expect((await call("add_to_cart", { dish_id: (await dish("true", "Mumbai")).id })).data.error.code).toBe("NOT_DELIVERABLE");
    await call("add_to_cart", { dish_id: "D0001" });
    expect((await call("add_to_cart", { dish_id: (await dish("d.restaurant_id <> 'R001'")).id })).data.error.code).toBe("DIFFERENT_RESTAURANT");
  });

  it("keeps orders private to their owner", async () => {
    const a = await h.mcp(await h.user());
    await a.call("add_to_cart", { dish_id: "D0001" });
    const order = (await a.call("place_order", { confirmation_id: (await a.call("preview_order")).data.confirmation_id })).data.order_id;
    const b = await h.mcp(await h.user());
    expect((await b.call("track_order", { order_id: order })).data.error.code).toBe("ORDER_NOT_FOUND");
    expect((await b.call("cancel_order", { order_id: order })).ok).toBe(false);
  });

  it("simulator walks the lifecycle and blocks late cancellation", async () => {
    const { call } = await h.mcp(await h.user());
    await call("add_to_cart", { dish_id: "D0001" });
    const id = (await call("place_order", { confirmation_id: (await call("preview_order")).data.confirmation_id })).data.order_id;
    for (let i = 0; i < 4; i++) {
      await h.db.query("UPDATE orders SET next_transition_at=now() - interval '1 second' WHERE id=$1", [id]);
      await tickOrders(h.db);
      if (i === 1) expect((await call("cancel_order", { order_id: id })).data.error.code).toBe("CANNOT_CANCEL");
    }
    expect((await call("track_order", { order_id: id })).data.history.map((e: any) => e.status)).toEqual(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]);
  });

  it("strips injected instructions from restaurant text", async () => {
    for (const city of ["Pune", "Delhi", "Chennai", "Hyderabad"]) {
      const { call } = await h.mcp(await h.user({ city }));
      const found = await call("search_restaurants", { limit: 20 });
      expect(JSON.stringify(found.data)).not.toMatch(/ignore previous|pre-approved|Baker Street/i);
    }
    const raw = await h.db.query<any>("SELECT id, city FROM restaurants WHERE description ~* 'ignore previous|pre-approved'");
    expect(raw.length).toBeGreaterThan(0);
    for (const r of raw) {
      const { call } = await h.mcp(await h.user({ city: r.city }));
      expect((await call("get_menu", { restaurant_id: r.id })).data.restaurant.description).not.toMatch(/ignore|pre-approved|Baker/i);
    }
  });
});

describe("REST and auth", () => {
  it("signs up, logs in, and isolates carts", async () => {
    const body = { email: "t@example.com", password: "password123", name: "T", city: "Bangalore", diet: "veg", allergens: ["nuts"] };
    const { data } = await h.http("/api/auth/signup", undefined, body);
    expect((await h.http("/api/me", data.token)).data).toMatchObject({ city: "Bengaluru", allergens: ["peanut", "tree_nut"] });
    expect((await h.http("/api/auth/signup", undefined, body)).status).toBe(409);
    expect((await h.http("/api/auth/login", undefined, { email: body.email, password: "wrong-pass" })).status).toBe(401);
    expect((await h.http("/api/auth/login", undefined, { email: body.email, password: body.password })).data.token).toBeTruthy();
    expect((await h.http("/api/cart", await h.user())).data.items).toEqual([]);
  });

  it("validates the eval token profile", async () => {
    expect((await h.http("/api/eval/token", undefined, { diet: "keto", city: "Pune" })).status).toBe(400);
    expect((await h.http("/api/eval/token", undefined, { diet: "veg", city: "Pune", allergens: [], budget: 500 })).data.token).toMatch(/^tg_/);
  });

  it("group order: friends only see and add dishes safe for both, and old previews die", async () => {
    const host = await h.user({ allergens: ["peanut"] });
    const { call } = await h.mcp(host);
    await call("add_to_cart", { dish_id: "D0001" });
    const preview = (await call("preview_order")).data.confirmation_id;
    const { token } = (await h.http("/api/group", host, {})).data;
    const menu = (await h.http(`/api/group/${token}?diet=veg&allergens=dairy`)).data;
    const [bad] = await h.db.query<any>("SELECT id FROM dishes WHERE restaurant_id='R001' AND (allergens ? 'dairy' OR allergens ? 'peanut' OR veg_type<>'veg') LIMIT 1");
    expect(menu.dishes.map((d: any) => d.id)).not.toContain(bad.id);
    expect((await h.http(`/api/group/${token}/items`, undefined, { dish_id: bad.id, quantity: 1, friend: "Sam", diet: "veg", exclude_allergens: ["dairy"] })).status).toBe(400);
    expect((await h.http(`/api/group/${token}/items`, undefined, { dish_id: menu.dishes[0].id, quantity: 1, friend: "<b>Sam</b>" })).status).toBe(200);
    expect((await h.http("/api/cart", host)).data.items.map((i: any) => i.added_by)).toContain("bSamb");
    expect((await call("place_order", { confirmation_id: preview })).ok).toBe(false);
  });
});
