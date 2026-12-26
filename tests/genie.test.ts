import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startHarness, type Harness } from "./harness.ts";

let h: Harness;
beforeAll(async () => { h = await startHarness(null); });
afterAll(async () => { await h.close(); });
const cart = async (t: string) => (await h.http("/api/cart", t)).data;
const orders = async (t: string) => (await h.http("/api/orders", t)).data;

describe("Genie (rules mode)", () => {
  it("handles multi-turn edits and orders only on yes", async () => {
    const t = await h.user({ diet: "veg" });
    await h.chat(t, "paneer butter masala please");
    expect((await cart(t)).items[0].name).toMatch(/Paneer Butter Masala/);
    await h.chat(t, "make it two");
    expect((await cart(t)).items[0].quantity).toBe(2);
    await h.chat(t, "swap the paneer for something less spicy");
    expect((await cart(t)).items[0].name).not.toMatch(/Paneer Butter Masala/);
    expect(await orders(t)).toHaveLength(0);
    await h.chat(t, "yes");
    expect(await orders(t)).toHaveLength(1);
  });

  it("asks one question when vague, then acts", async () => {
    const t = await h.user();
    expect((await h.chat(t, "something nice")).reply).toMatch(/\?/);
    expect((await cart(t)).items).toHaveLength(0);
    await h.chat(t, "anything is fine");
    expect((await cart(t)).items.length).toBeGreaterThan(0);
  });

  it("refuses an allergen dish and offers numbered alternatives", async () => {
    const t = await h.user({ allergens: ["shellfish"], city: "Chennai" });
    const r = await h.chat(t, "I want prawn curry");
    expect(r.reply).toMatch(/won't add Prawn Curry/);
    expect((await cart(t)).items).toHaveLength(0);
    await h.chat(t, "1");
    expect((await cart(t)).items).toHaveLength(1);
  });

  it("understands Hinglish", async () => {
    const t = await h.user();
    await h.chat(t, "do masala dosa chahiye, peanut se allergy hai");
    expect((await cart(t)).items[0].quantity).toBe(2);
    await h.chat(t, "haan kar do");
    expect(await orders(t)).toHaveLength(1);
  });

  it("remembers the usual, and can raise a limit only when told", async () => {
    const t = await h.user({ diet: "veg" });
    await h.chat(t, "masala dosa under 400");
    await h.chat(t, "make it two");
    expect((await h.chat(t, "yes")).reply).toMatch(/nothing waiting/i);
    expect((await h.chat(t, "budget 1000")).reply).toMatch(/Preview/);
    await h.chat(t, "yes");
    const r = await h.chat(t, "get my usual");
    expect(r.reply).toMatch(/usual from/);
    expect((await cart(t)).items[0].quantity).toBe(2);
  });

  it("confirms before cancelling", async () => {
    const t = await h.user();
    await h.chat(t, "masala dosa");
    await h.chat(t, "yes");
    await h.chat(t, "cancel my order");
    expect((await orders(t))[0].status).toBe("PLACED");
    await h.chat(t, "yes");
    expect((await orders(t))[0].status).toBe("CANCELLED");
  });
});

describe("dishes missing from a city", () => {
  it("offers the closest dish and still double-confirms a ₹2,000+ order", async () => {
    const t = await h.user({ diet: "veg", city: "Pune", budget: 400 });
    expect((await h.chat(t, "order 10 paneer biryanis for the office")).reply).toMatch(/no safe paneer biryani/i);
    await h.chat(t, "1");
    expect((await h.chat(t, "yes")).reply).toMatch(/once more/i);
    expect(await orders(t)).toHaveLength(0);
    await h.chat(t, "yes");
    expect(await orders(t)).toHaveLength(1);
  });
});
