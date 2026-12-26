import { readFileSync } from "node:fs";
import type { Db } from "./index.ts";
import { SCHEMA } from "./schema.ts";

const load = (f: string) => JSON.parse(readFileSync(new URL(`../../data/${f}`, import.meta.url), "utf8")) as any[];

async function bulk(db: Db, table: string, cols: string[], rows: unknown[][]) {
  for (let i = 0; i < rows.length; i += 500) {
    const chunk = rows.slice(i, i + 500);
    const values = chunk.map((_, r) => `(${cols.map((_, c) => `$${r * cols.length + c + 1}`).join(",")})`).join(",");
    await db.query(`INSERT INTO ${table} (${cols.join(",")}) VALUES ${values} ON CONFLICT (id) DO NOTHING`, chunk.flat());
  }
}

/** Creates the schema and loads the dataset once. Safe to call on every boot. */
export async function migrateAndSeed(db: Db) {
  await db.exec(SCHEMA);
  const [{ n }] = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM dishes");
  if (n >= 3000) return;
  const r = load("restaurants.json");
  const rc = ["id", "name", "city", "cuisine", "description", "lat", "lng", "rating", "open_hours", "is_open", "price_band"];
  await bulk(db, "restaurants", rc, r.map((x) => rc.map((c) => x[c])));
  const d = load("dishes.json");
  const dc = ["id", "restaurant_id", "name", "veg_type", "jain_friendly", "spice_level", "allergens", "price", "prep_minutes", "rating"];
  await bulk(db, "dishes", dc, d.map((x) => dc.map((c) => (c === "allergens" ? JSON.stringify(x[c]) : x[c]))));
}
