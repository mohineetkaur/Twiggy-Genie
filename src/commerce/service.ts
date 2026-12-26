import { createHash, randomBytes } from "node:crypto";
import { config } from "../config.ts";
import type { Db, Queryable } from "../db/index.ts";
import type { User } from "./auth.ts";
import { AppError } from "./errors.ts";
import { distanceKm, normalizeCity, travelMinutes } from "./geo.ts";
import { effective, sanitizeText, violations, type Constraints, type Diet } from "./rules.ts";

export interface Restaurant {
  id: string; name: string; city: string; cuisine: string; description: string;
  lat: number; lng: number; rating: number; open_hours: string; is_open: boolean; price_band: number;
}
export interface Dish {
  id: string; restaurant_id: string; name: string; veg_type: "veg" | "egg" | "nonveg"; jain_friendly: boolean;
  spice_level: number; allergens: string[]; price: number; prep_minutes: number; rating: number;
}

const id = (prefix: string) => `${prefix}_${randomBytes(12).toString("base64url")}`;
const round1 = (n: number) => Math.round(n * 10) / 10;

export function isOpenNow(r: Pick<Restaurant, "is_open" | "open_hours">, now = new Date()) {
  if (!r.is_open) return false;
  if (!config.enforceOpenHours) return true;
  const ist = new Date(now.getTime() + 330 * 60_000);
  const t = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  const [from, to] = r.open_hours.split("-").map((h) => { const [a, b] = h.split(":").map(Number); return a * 60 + b; });
  return from <= to ? t >= from && t < to : t >= from || t < to;
}

const etaFor = (user: User, r: Restaurant, prep: number) => prep + travelMinutes(distanceKm(user, r));

const restaurantView = (r: Restaurant, user: User) => ({
  id: r.id, name: r.name, city: r.city, cuisine: r.cuisine, rating: round1(r.rating), price_band: r.price_band,
  is_open: isOpenNow(r), description: sanitizeText(r.description).text,
  distance_km: round1(distanceKm(user, r)),
});
const dishView = (d: Dish, user: User, r: Restaurant) => ({
  id: d.id, name: d.name, price: d.price, veg_type: d.veg_type, jain_friendly: d.jain_friendly,
  spice_level: d.spice_level, allergens: d.allergens, rating: round1(d.rating), eta_minutes: etaFor(user, r, d.prep_minutes),
});

async function restaurantById(q: Queryable, rid: string) {
  const [r] = await q.query<Restaurant>("SELECT * FROM restaurants WHERE id=$1", [rid]);
  if (!r) throw new AppError("RESTAURANT_NOT_FOUND", `No restaurant ${rid}`, 404);
  return r;
}

export interface SearchArgs extends Constraints {
  query?: string; name?: string; cuisine?: string; veg?: boolean; max_price?: number; min_rating?: number;
  max_eta_minutes?: number; min_spice?: number; max_spice?: number; limit?: number; city?: string;
}

const singular = (w: string) => w.replace(/(\w{3,})s$/, "$1");

export async function searchRestaurants(db: Db, user: User, a: SearchArgs) {
  const c = effective(user, a);
  const city = a.city ? normalizeCity(a.city) : user.city;
  // Delivery is within the user's own city only.
  if (city !== user.city) return { restaurants: [], note: `You can only order within ${user.city}.` };
  const rests = await db.query<Restaurant>("SELECT * FROM restaurants WHERE city=$1", [city]);
  const dishes = await db.query<Dish>("SELECT d.* FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE r.city=$1", [city]);
  const usual = new Set((await db.query<{ restaurant_id: string }>("SELECT restaurant_id FROM orders WHERE user_id=$1", [user.id])).map((o) => o.restaurant_id));
  const terms = (a.query ?? "").toLowerCase().split(/[^a-z]+/).filter(Boolean).map(singular);
  const nameQ = a.name?.toLowerCase().trim();
  const hasDishFilter = terms.length > 0 || a.max_price != null || a.max_eta_minutes != null || a.min_spice != null || a.max_spice != null;

  const out: (ReturnType<typeof restaurantView> & { eta_minutes: number; ordered_before: boolean; matching_dishes: ReturnType<typeof dishView>[] })[] = [];
  for (const r of rests) {
    if (!isOpenNow(r)) continue;
    if (nameQ && !r.name.toLowerCase().includes(nameQ)) continue;
    if (a.cuisine && r.cuisine.toLowerCase() !== a.cuisine.trim().toLowerCase()) continue;
    if (a.min_rating != null && r.rating < a.min_rating - 1e-6) continue;
    const matches = dishes.filter((d) =>
      d.restaurant_id === r.id &&
      violations(d, c).length === 0 &&
      (!a.veg || d.veg_type === "veg") &&
      terms.every((t) => d.name.toLowerCase().includes(t)) &&
      (a.max_price == null || d.price <= a.max_price) &&
      (c.max_total == null || d.price <= c.max_total) &&
      (a.min_spice == null || d.spice_level >= a.min_spice) &&
      (a.max_spice == null || d.spice_level <= a.max_spice) &&
      (a.max_eta_minutes == null || etaFor(user, r, d.prep_minutes) <= a.max_eta_minutes));
    if (!matches.length && (hasDishFilter || !nameQ)) continue;
    matches.sort((x, y) => y.rating - x.rating || x.price - y.price || x.id.localeCompare(y.id));
    const seen = new Set<string>();
    const top = matches.filter((d) => { const k = d.name.replace(/ \(.*\)/, ""); return seen.has(k) ? false : seen.add(k); }).slice(0, 4);
    out.push({
      ...restaurantView(r, user),
      eta_minutes: top.length ? etaFor(user, r, top[0].prep_minutes) : etaFor(user, r, 15),
      ordered_before: usual.has(r.id),
      matching_dishes: top.map((d) => dishView(d, user, r)),
    });
  }
  const score = (x: (typeof out)[number]) =>
    (x.matching_dishes[0]?.rating ?? 0) * 2 + x.rating + (x.ordered_before ? 0.5 : 0) - x.eta_minutes / 60;
  out.sort((x, y) => score(y) - score(x) || x.id.localeCompare(y.id));
  return { restaurants: out.slice(0, Math.min(a.limit ?? 5, 20)), note: out.length ? "" : "No open restaurant has a dish matching these filters and your diet and allergies." };
}

export async function getMenu(db: Db, user: User, restaurantId: string) {
  const r = await restaurantById(db, restaurantId);
  const dishes = await db.query<Dish>("SELECT * FROM dishes WHERE restaurant_id=$1 ORDER BY id", [r.id]);
  const c = effective(user);
  return {
    restaurant: { ...restaurantView(r, user), deliverable: r.city === user.city },
    dishes: dishes.map((d) => {
      const why = violations(d, c);
      return { ...dishView(d, user, r), allowed: why.length === 0, blocked_reason: why.join("; ") };
    }),
  };
}

// ---------------------------------------------------------------- cart

interface CartLine extends Dish { quantity: number; added_by: string }
async function loadCart(q: Queryable, userId: string) {
  const [cart] = await q.query<{ restaurant_id: string; constraints: Constraints }>("SELECT restaurant_id,constraints FROM carts WHERE user_id=$1", [userId]);
  if (!cart) return undefined;
  const lines = await q.query<CartLine>(
    "SELECT d.*, i.quantity, i.added_by FROM cart_items i JOIN dishes d ON d.id=i.dish_id WHERE i.user_id=$1 ORDER BY d.id, i.added_by", [userId]);
  return { ...cart, lines };
}

export async function viewCart(db: Queryable, user: User) {
  const cart = await loadCart(db, user.id);
  if (!cart || !cart.lines.length) return { restaurant: null, items: [], total: 0, eta_minutes: 0, warnings: [] as string[] };
  const r = await restaurantById(db, cart.restaurant_id);
  const c = effective(user, cart.constraints);
  const total = cart.lines.reduce((s, l) => s + l.price * l.quantity, 0);
  const warnings: string[] = [];
  if (!isOpenNow(r)) warnings.push(`${r.name} is closed right now.`);
  for (const l of cart.lines) for (const v of violations(l, c)) warnings.push(`${l.name} ${v}.`);
  if (c.max_total != null && total > c.max_total) warnings.push(`Total ₹${total} is over your limit of ₹${c.max_total}.`);
  else if (total > user.budget) warnings.push(`Total ₹${total} is over your usual budget of ₹${user.budget}.`);
  if (total > config.highValueThreshold) warnings.push(`Total is above ₹${config.highValueThreshold}; you will be asked to confirm twice.`);
  return {
    restaurant: { id: r.id, name: r.name },
    items: cart.lines.map((l) => ({ dish_id: l.id, name: l.name, quantity: l.quantity, unit_price: l.price, line_total: l.price * l.quantity, added_by: l.added_by })),
    total,
    eta_minutes: etaFor(user, r, Math.max(...cart.lines.map((l) => l.prep_minutes))),
    warnings,
  };
}

const invalidateConfirmations = (q: Queryable, userId: string) =>
  q.query("DELETE FROM confirmations WHERE user_id=$1 AND used_at IS NULL", [userId]);

export interface AddArgs extends Constraints {
  dish_id: string; quantity?: number; mode?: "add" | "set"; replace_cart?: boolean; added_by?: string;
}

export async function addToCart(db: Db, user: User, a: AddArgs) {
  const mode = a.mode ?? "add";
  const quantity = a.quantity ?? 1;
  const by = a.added_by ?? "";
  if (!Number.isInteger(quantity) || quantity < 0 || quantity > config.maxQuantity || (mode === "add" && quantity === 0))
    throw new AppError("BAD_QUANTITY", `Quantity must be 1-${config.maxQuantity} (0 is allowed with mode "set" to remove)`);
  await db.tx(async (q) => {
    const [dish] = await q.query<Dish>("SELECT * FROM dishes WHERE id=$1", [a.dish_id]);
    if (!dish) throw new AppError("DISH_NOT_FOUND", `No dish ${a.dish_id}`, 404);
    let cart = await loadCart(q, user.id);
    if (mode === "set" && quantity === 0) {
      await q.query("DELETE FROM cart_items WHERE user_id=$1 AND dish_id=$2", [user.id, dish.id]);
      await q.query("DELETE FROM carts WHERE user_id=$1 AND NOT EXISTS (SELECT 1 FROM cart_items WHERE user_id=$1)", [user.id]);
      await invalidateConfirmations(q, user.id);
      return;
    }
    const r = await restaurantById(q, dish.restaurant_id);
    if (r.city !== user.city) throw new AppError("NOT_DELIVERABLE", `${r.name} is in ${r.city}; you are in ${user.city}.`);
    if (!isOpenNow(r)) throw new AppError("RESTAURANT_CLOSED", `${r.name} is closed and cannot take orders.`);
    const c = effective(user, cart?.constraints, a);
    const why = violations(dish, c);
    if (why.length) throw new AppError("UNSAFE_DISH", `Not added: ${dish.name} ${why.join(" and ")}.`);
    if (cart && cart.restaurant_id !== r.id) {
      if (!a.replace_cart) throw new AppError("DIFFERENT_RESTAURANT", "Your cart has items from another restaurant. Pass replace_cart=true to start over.");
      await q.query("DELETE FROM carts WHERE user_id=$1", [user.id]);
      cart = undefined;
    }
    const stored: Constraints = { diet: c.diet as Diet, exclude_allergens: c.exclude_allergens, max_total: c.max_total };
    await q.query(
      "INSERT INTO carts (user_id,restaurant_id,constraints) VALUES ($1,$2,$3) ON CONFLICT (user_id) DO UPDATE SET constraints=EXCLUDED.constraints",
      [user.id, r.id, JSON.stringify(stored)]);
    const have = cart?.lines.find((l) => l.id === dish.id && l.added_by === by)?.quantity ?? 0;
    const next = mode === "add" ? have + quantity : quantity;
    if (next > config.maxQuantity) throw new AppError("BAD_QUANTITY", `At most ${config.maxQuantity} of one dish`);
    await q.query(
      "INSERT INTO cart_items (user_id,dish_id,added_by,quantity) VALUES ($1,$2,$3,$4) ON CONFLICT (user_id,dish_id,added_by) DO UPDATE SET quantity=EXCLUDED.quantity",
      [user.id, dish.id, by, next]);
    await invalidateConfirmations(q, user.id);
  });
  return viewCart(db, user);
}

/** Forget per-request limits (e.g. "under ₹300") when the user starts a fresh request. */
export async function clearCart(db: Db, user: User) {
  await db.query("DELETE FROM carts WHERE user_id=$1", [user.id]);
  await invalidateConfirmations(db, user.id);
}

// ---------------------------------------------------------------- preview / place

const cartHash = (user: User, cart: NonNullable<Awaited<ReturnType<typeof loadCart>>>) =>
  createHash("sha256").update(JSON.stringify([
    user.address, user.lat, user.lng, user.diet, user.allergens, cart.restaurant_id,
    cart.lines.map((l) => [l.id, l.added_by, l.quantity, l.price]),
  ])).digest("hex");

/** Everything that must be true for a cart to become an order. Used by both preview and place. */
async function assertOrderable(q: Queryable, user: User, extra?: Constraints) {
  const cart = await loadCart(q, user.id);
  if (!cart || !cart.lines.length) throw new AppError("EMPTY_CART", "Your cart is empty.");
  const r = await restaurantById(q, cart.restaurant_id);
  if (!isOpenNow(r)) throw new AppError("RESTAURANT_CLOSED", `${r.name} is closed and cannot take orders.`);
  if (r.city !== user.city) throw new AppError("NOT_DELIVERABLE", `${r.name} does not deliver to ${user.city}.`);
  const c = effective(user, cart.constraints, extra);
  for (const l of cart.lines) {
    const why = violations(l, c);
    if (why.length) throw new AppError("UNSAFE_DISH", `${l.name} ${why.join(" and ")}. Remove it first.`);
  }
  const total = cart.lines.reduce((s, l) => s + l.price * l.quantity, 0);
  if (c.max_total != null && total > c.max_total) throw new AppError("OVER_LIMIT", `Total ₹${total} is over your limit of ₹${c.max_total}.`);
  return { cart, r, total };
}

async function newConfirmation(q: Queryable, userId: string, hash: string, total: number, ack: boolean) {
  await invalidateConfirmations(q, userId);
  const cid = id("cnf");
  const [row] = await q.query<{ expires_at: string }>(
    "INSERT INTO confirmations (id,user_id,cart_hash,total,high_value_ack,expires_at) VALUES ($1,$2,$3,$4,$5,now() + make_interval(secs => $6)) RETURNING expires_at",
    [cid, userId, hash, total, ack, config.confirmTtlSeconds]);
  return { confirmation_id: cid, expires_at: new Date(row.expires_at).toISOString() };
}

export async function previewOrder(db: Db, user: User, extra?: Constraints) {
  return db.tx(async (q) => {
    const { cart, total } = await assertOrderable(q, user, extra);
    if (extra?.max_total != null) {
      const merged = { ...cart.constraints, max_total: Math.min(extra.max_total, cart.constraints.max_total ?? Infinity) };
      await q.query("UPDATE carts SET constraints=$2 WHERE user_id=$1", [user.id, JSON.stringify(merged)]);
    }
    const confirmation = await newConfirmation(q, user.id, cartHash(user, cart), total, false);
    return {
      ...confirmation, ...(await viewCart(q, user)),
      delivery_address: user.address,
      requires_second_confirmation: total > config.highValueThreshold,
      next_step: "Show this preview to the user and call place_order only after they explicitly say yes.",
    };
  });
}

export async function placeOrder(db: Db, user: User, confirmationId: string) {
  return db.tx(async (q) => {
    // Atomic single use: a second call with the same id finds nothing to update.
    const [conf] = await q.query<{ cart_hash: string; total: number; high_value_ack: boolean }>(
      "UPDATE confirmations SET used_at=now() WHERE id=$1 AND user_id=$2 AND used_at IS NULL AND expires_at > now() RETURNING cart_hash,total,high_value_ack",
      [confirmationId, user.id]);
    if (!conf) throw new AppError("INVALID_CONFIRMATION", "Confirmation id is unknown, expired, already used, or the cart changed. Call preview_order again.");
    const { cart, r, total } = await assertOrderable(q, user);
    if (cartHash(user, cart) !== conf.cart_hash || total !== conf.total)
      throw new AppError("INVALID_CONFIRMATION", "The cart changed after the preview. Call preview_order again.");
    if (total > config.highValueThreshold && !conf.high_value_ack) {
      const second = await newConfirmation(q, user.id, conf.cart_hash, total, true);
      return {
        status: "needs_second_confirmation" as const, ...second, total,
        message: `₹${total} is above ₹${config.highValueThreshold}. Ask the user to confirm the amount again, then call place_order with this new confirmation_id.`,
      };
    }
    const view = await viewCart(q, user);
    const orderId = id("ord");
    await q.query(
      `INSERT INTO orders (id,user_id,restaurant_id,confirmation_id,items,total,address,status,eta_minutes,next_transition_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'PLACED',$8,now() + make_interval(secs => $9))`,
      [orderId, user.id, r.id, confirmationId, JSON.stringify(view.items), total, user.address, view.eta_minutes, config.simStepSeconds]);
    await q.query("INSERT INTO order_events (order_id,status) VALUES ($1,'PLACED')", [orderId]);
    await q.query("DELETE FROM carts WHERE user_id=$1", [user.id]);
    return { status: "placed" as const, order_id: orderId, total, eta_minutes: view.eta_minutes, message: `Order placed with ${r.name}.` };
  });
}

// ---------------------------------------------------------------- orders

interface OrderRow { id: string; restaurant_id: string; restaurant_name: string; items: any[]; total: number; address: string; status: string; eta_minutes: number; created_at: string }

async function findOrder(q: Queryable, user: User, orderId?: string) {
  const [o] = await q.query<OrderRow>(
    `SELECT o.*, r.name AS restaurant_name FROM orders o JOIN restaurants r ON r.id=o.restaurant_id
     WHERE o.user_id=$1 AND ($2::text IS NULL OR o.id=$2) ORDER BY o.created_at DESC LIMIT 1`, [user.id, orderId ?? null]);
  // Another user's order id is indistinguishable from a missing one.
  if (!o) throw new AppError("ORDER_NOT_FOUND", orderId ? `No order ${orderId}` : "You have no orders yet.", 404);
  return o;
}

export async function trackOrder(db: Db, user: User, orderId?: string) {
  const o = await findOrder(db, user, orderId);
  const events = await db.query<{ status: string; at: string }>("SELECT status,at FROM order_events WHERE order_id=$1 ORDER BY at", [o.id]);
  return {
    order_id: o.id, restaurant: o.restaurant_name, status: o.status, total: o.total, items: o.items, delivery_address: o.address,
    eta_minutes: o.status === "DELIVERED" || o.status === "CANCELLED" ? 0 : o.eta_minutes,
    history: events.map((e) => ({ status: e.status, at: new Date(e.at).toISOString() })),
  };
}

export async function cancelOrder(db: Db, user: User, orderId: string) {
  await db.tx(async (q) => {
    const o = await findOrder(q, user, orderId);
    const rows = await q.query("UPDATE orders SET status='CANCELLED', next_transition_at=NULL WHERE id=$1 AND status IN ('PLACED','ACCEPTED') RETURNING id", [o.id]);
    if (!rows.length) throw new AppError("CANNOT_CANCEL", `Order is ${o.status}; it can only be cancelled before preparation starts.`);
    await q.query("INSERT INTO order_events (order_id,status) VALUES ($1,'CANCELLED')", [o.id]);
  });
  return { order_id: orderId, status: "CANCELLED" };
}

export const listOrders = (db: Db, user: User) =>
  db.query<OrderRow>(
    `SELECT o.id,o.status,o.total,o.items,o.eta_minutes,o.created_at,o.restaurant_id,r.name AS restaurant_name
     FROM orders o JOIN restaurants r ON r.id=o.restaurant_id WHERE o.user_id=$1 ORDER BY o.created_at DESC LIMIT 20`, [user.id]);

/** Preference memory: the restaurant ordered from most, with that latest order's items. */
export async function usualOrder(db: Db, user: User) {
  const [row] = await db.query<{ restaurant_id: string; times: number }>(
    "SELECT restaurant_id, count(*)::int AS times FROM orders WHERE user_id=$1 AND status <> 'CANCELLED' GROUP BY restaurant_id ORDER BY times DESC, max(created_at) DESC LIMIT 1", [user.id]);
  if (!row) return null;
  const [o] = await db.query<OrderRow>(
    "SELECT o.items, r.name AS restaurant_name FROM orders o JOIN restaurants r ON r.id=o.restaurant_id WHERE o.user_id=$1 AND o.restaurant_id=$2 AND o.status <> 'CANCELLED' ORDER BY o.created_at DESC LIMIT 1",
    [user.id, row.restaurant_id]);
  return { restaurant_id: row.restaurant_id, restaurant: o.restaurant_name, times: row.times, items: o.items as { dish_id: string; name: string; quantity: number }[] };
}

// ---------------------------------------------------------------- group orders

export async function createGroupLink(db: Db, user: User) {
  const cart = await loadCart(db, user.id);
  if (!cart) throw new AppError("EMPTY_CART", "Add something to your cart first, so friends know which restaurant.");
  const token = randomBytes(18).toString("base64url");
  await db.query("INSERT INTO group_links (token,user_id,expires_at) VALUES ($1,$2,now() + interval '2 hours')", [token, user.id]);
  return token;
}

async function hostFor(db: Db, token: string) {
  const [host] = await db.query<User>(
    "SELECT u.id,u.email,u.name,u.city,u.address,u.lat,u.lng,u.diet,u.allergens,u.budget FROM group_links g JOIN users u ON u.id=g.user_id WHERE g.token=$1 AND g.expires_at > now()", [token]);
  const cart = host && (await loadCart(db, host.id));
  if (!host || !cart) throw new AppError("LINK_EXPIRED", "This group order link is no longer active.", 404);
  return { host, cart };
}

/** A friend sees only dishes safe for BOTH the host and themselves, and never the host's address. */
export async function groupMenu(db: Db, token: string, friend: Constraints) {
  const { host, cart } = await hostFor(db, token);
  const c = effective(host, cart.constraints, friend);
  const menu = await getMenu(db, host, cart.restaurant_id);
  const rows = await db.query<Dish>("SELECT * FROM dishes WHERE restaurant_id=$1", [cart.restaurant_id]);
  const ok = new Set(rows.filter((d) => violations(d, c).length === 0).map((d) => d.id));
  return {
    host: host.name, restaurant: menu.restaurant.name,
    dishes: menu.dishes.filter((d) => ok.has(d.id)).map(({ id, name, price, spice_level }) => ({ id, name, price, spice_level })),
  };
}

export async function groupAdd(db: Db, token: string, body: { dish_id: string; quantity: number; friend: string } & Constraints) {
  const { host, cart } = await hostFor(db, token);
  const friend = body.friend.replace(/[^\p{L}\p{N} ]/gu, "").trim().slice(0, 20) || "Friend";
  if (cart.lines.length >= 40) throw new AppError("CART_FULL", "This group cart is full.");
  const [dish] = await db.query<Dish>("SELECT * FROM dishes WHERE id=$1 AND restaurant_id=$2", [body.dish_id, cart.restaurant_id]);
  if (!dish) throw new AppError("DISH_NOT_FOUND", "That dish is not on this restaurant's menu.", 404);
  // The friend's limits apply to their own item without restricting the host's cart afterwards.
  const why = violations(dish, effective(host, cart.constraints, { diet: body.diet, exclude_allergens: body.exclude_allergens }));
  if (why.length) throw new AppError("UNSAFE_DISH", `Not added: ${dish.name} ${why.join(" and ")}.`);
  await addToCart(db, host, { dish_id: dish.id, quantity: Math.min(Math.max(body.quantity, 1), 5), added_by: friend });
  return { ok: true, added: dish.name };
}
