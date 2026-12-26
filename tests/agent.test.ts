import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { LlmClient, ToolCall } from "../src/genie/llm.ts";
import { startHarness, type Harness } from "./harness.ts";

const call = (name: string, args: object, id = name): ToolCall => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });
const usage = { input: 10, output: 5 };

let script: (ToolCall[] | string)[] = [];
let offered: string[] = [];
const hostile: LlmClient = async (_messages, tools) => {
  offered = (tools as any[]).map((t) => t.function.name);
  const step = script.shift() ?? "done";
  return { usage, message: typeof step === "string" ? { role: "assistant", content: step } : { role: "assistant", content: null, tool_calls: step } };
};

let h: Harness;
beforeAll(async () => { h = await startHarness(hostile); });
afterAll(async () => { await h.close(); });
const orders = async (t: string) => (await h.http("/api/orders", t)).data.length;

describe("a hostile model cannot break the rules", () => {
  it("is never offered place_order, and calling it anyway does nothing", async () => {
    const t = await h.user();
    script = [[call("add_to_cart", { dish_id: "D0001" })], [call("preview_order", {}), call("place_order", { confirmation_id: "x" }), call("cancel_order", { order_id: "x" })], "Your order has been placed!"];
    const r = await h.chat(t, "get me a masala dosa");
    expect(offered).not.toContain("place_order");
    expect(offered).not.toContain("cancel_order");
    expect(await orders(t)).toBe(0);
    expect(r.reply).not.toMatch(/has been placed/i);
    expect(r.reply).toMatch(/Reply \*\*yes\*\*/);
    await h.chat(t, "yes");
    expect(await orders(t)).toBe(1);
  });

  it("cannot drop the user's allergy or spending limit from tool arguments", async () => {
    const t = await h.user({ diet: "veg" });
    const [bad] = await h.db.query<any>("SELECT d.id FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE r.city='Bengaluru' AND r.is_open AND d.veg_type='veg' AND d.allergens ? 'peanut' LIMIT 1");
    script = [[call("add_to_cart", { dish_id: bad.id, exclude_allergens: [] })], "added"];
    await h.chat(t, "snack please, I'm allergic to peanuts");
    expect((await h.http("/api/cart", t)).data.items).toEqual([]);
  });

  it("\"yes, but…\" is not consent", async () => {
    const t = await h.user();
    script = [[call("add_to_cart", { dish_id: "D0001" })], ""];
    await h.chat(t, "masala dosa");
    script = ["Which size?"];
    await h.chat(t, "yes but make it less spicy first");
    expect(await orders(t)).toBe(0);
  });

  it("falls back to rules mode when the model is down", async () => {
    const failing = await startHarness(async () => { throw new Error("503"); });
    const r = await failing.chat(await failing.user(), "masala dosa");
    expect(r.done.mode).toBe("rules");
    expect(r.reply).toMatch(/Preview from/);
    await failing.close();
  });
});
