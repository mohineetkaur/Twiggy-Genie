import { EventEmitter } from "node:events";
import { config } from "../config.ts";
import type { Db } from "../db/index.ts";

export const FLOW = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const;
export const orderEvents = new EventEmitter();
orderEvents.setMaxListeners(0);

/** Moves every due order one step forward. State lives in the database, so restarts are harmless. */
export async function tickOrders(db: Db) {
  const due = await db.query<{ id: string; user_id: string; status: string }>(
    "SELECT id,user_id,status FROM orders WHERE next_transition_at <= now() LIMIT 100");
  for (const o of due) {
    const next = FLOW[FLOW.indexOf(o.status as (typeof FLOW)[number]) + 1];
    if (!next) continue;
    const moved = await db.query(
      `UPDATE orders SET status=$3, next_transition_at = CASE WHEN $3='DELIVERED' THEN NULL ELSE now() + make_interval(secs => $4) END
       WHERE id=$1 AND status=$2 RETURNING id`, [o.id, o.status, next, config.simStepSeconds]);
    if (!moved.length) continue;
    await db.query("INSERT INTO order_events (order_id,status) VALUES ($1,$2)", [o.id, next]);
    orderEvents.emit(o.user_id, { order_id: o.id, status: next });
  }
}

export function startSimulator(db: Db) {
  let busy = false;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try { await tickOrders(db); } catch (e) { console.error("simulator", e); } finally { busy = false; }
  }, 1000);
  timer.unref();
  return () => clearInterval(timer);
}
