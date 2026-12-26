import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { z } from "zod";
import type { Db } from "../db/index.ts";
import { AppError } from "./errors.ts";
import { CITY_CENTRES, CITIES, normalizeCity } from "./geo.ts";
import { DIETS, normalizeAllergens, type Diet } from "./rules.ts";

const scryptAsync = promisify(scrypt) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

export interface User {
  id: string; email: string; name: string; city: string; address: string;
  lat: number; lng: number; diet: Diet; allergens: string[]; budget: number;
}

const city = z.string().transform((s, ctx) => {
  const c = normalizeCity(s);
  if (!c) { ctx.addIssue({ code: "custom", message: `city must be one of ${CITIES.join(", ")}` }); return z.NEVER; }
  return c;
});
const diet = z.preprocess((v) => (typeof v === "string" ? v.toLowerCase().replace(/[-_ ]/g, "") : v), z.enum(DIETS as [Diet, ...Diet[]]));
const allergens = z.array(z.string().max(30)).max(12).transform(normalizeAllergens);

export const profileSchema = z.object({
  name: z.string().trim().min(1).max(40),
  city,
  address: z.string().trim().max(200).optional(),
  lat: z.number().min(6).max(38).optional(),
  lng: z.number().min(68).max(98).optional(),
  diet,
  allergens: allergens.default([]),
  budget: z.number().int().min(50).max(100000).default(500),
});
export const signupSchema = profileSchema.extend({
  email: z.string().trim().toLowerCase().email().max(120),
  password: z.string().min(8).max(100),
});
export const evalProfileSchema = z.object({
  diet, city, allergens: allergens.default([]), budget: z.number().int().min(1).max(100000).default(500),
});

async function hashPassword(pw: string) {
  const salt = randomBytes(16);
  return `${salt.toString("hex")}:${(await scryptAsync(pw, salt, 32)).toString("hex")}`;
}
async function verifyPassword(pw: string, stored: string) {
  const [salt, hash] = stored.split(":");
  if (!hash) return false;
  return timingSafeEqual(await scryptAsync(pw, Buffer.from(salt, "hex"), 32), Buffer.from(hash, "hex"));
}

export async function issueToken(db: Db, userId: string, days = 30) {
  const token = `tg_${randomBytes(24).toString("base64url")}`;
  await db.query("INSERT INTO tokens (token_hash,user_id,expires_at) VALUES ($1,$2,now() + make_interval(days => $3))", [sha(token), userId, days]);
  return token;
}

export async function userForToken(db: Db, header: string | undefined): Promise<User> {
  const token = header?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (token) {
    const [u] = await db.query<User>(
      `SELECT u.id,u.email,u.name,u.city,u.address,u.lat,u.lng,u.diet,u.allergens,u.budget
       FROM tokens t JOIN users u ON u.id=t.user_id WHERE t.token_hash=$1 AND t.expires_at > now()`, [sha(token)]);
    if (u) return u;
  }
  throw new AppError("UNAUTHORIZED", "Missing or invalid bearer token", 401);
}

async function insertUser(db: Db, p: z.infer<typeof profileSchema> & { email: string }, passwordHash: string) {
  const id = `U-${randomUUID()}`;
  const centre = CITY_CENTRES[p.city];
  await db.query(
    `INSERT INTO users (id,email,password_hash,name,city,address,lat,lng,diet,allergens,budget) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [id, p.email, passwordHash, p.name, p.city, p.address || `City centre, ${p.city}`, p.lat ?? centre.lat, p.lng ?? centre.lng, p.diet, JSON.stringify(p.allergens), p.budget]);
  return id;
}

export async function signup(db: Db, body: unknown) {
  const p = signupSchema.parse(body);
  const exists = await db.query("SELECT 1 FROM users WHERE email=$1", [p.email]);
  if (exists.length) throw new AppError("EMAIL_TAKEN", "An account with this email already exists", 409);
  const id = await insertUser(db, p, await hashPassword(p.password));
  return { token: await issueToken(db, id) };
}

export async function login(db: Db, body: unknown) {
  const { email, password } = z.object({ email: z.string().trim().toLowerCase(), password: z.string().max(100) }).parse(body);
  const [u] = await db.query<{ id: string; password_hash: string }>("SELECT id,password_hash FROM users WHERE email=$1", [email]);
  if (!u || !(await verifyPassword(password, u.password_hash))) throw new AppError("BAD_LOGIN", "Wrong email or password", 401);
  return { token: await issueToken(db, u.id) };
}

export async function updateProfile(db: Db, user: User, body: unknown) {
  const p = profileSchema.parse({ ...user, ...(body as object) });
  const moved = p.city !== user.city;
  const given = body as { lat?: number; lng?: number; address?: string };
  const centre = CITY_CENTRES[p.city];
  await db.query("UPDATE users SET name=$2,city=$3,address=$4,lat=$5,lng=$6,diet=$7,allergens=$8,budget=$9 WHERE id=$1", [
    user.id, p.name, p.city, moved && !given.address ? `City centre, ${p.city}` : p.address || user.address,
    moved && given.lat == null ? centre.lat : p.lat, moved && given.lng == null ? centre.lng : p.lng,
    p.diet, JSON.stringify(p.allergens), p.budget]);
  // A profile change can make the cart unsafe or undeliverable.
  await db.query("DELETE FROM carts WHERE user_id=$1", [user.id]);
  await db.query("DELETE FROM confirmations WHERE user_id=$1 AND used_at IS NULL", [user.id]);
}

/** POST /api/eval/token — creates a brand new user for automated tests. */
export async function createEvalUser(db: Db, body: unknown) {
  const p = evalProfileSchema.parse(body);
  const id = await insertUser(db, { ...p, name: "Eval User", email: `eval-${randomUUID()}@eval.local` }, "!");
  return { token: await issueToken(db, id, 7) };
}

/** Demo accounts for reviewers. Passwords are intentionally public. */
export const DEMO_USERS = [
  { email: "asha@demo.twiggy", password: "genie-demo-1", name: "Asha", city: "Bengaluru", diet: "veg", allergens: ["peanut"], budget: 500 },
  { email: "rahul@demo.twiggy", password: "genie-demo-2", name: "Rahul", city: "Mumbai", diet: "nonveg", allergens: ["shellfish"], budget: 800 },
  { email: "mira@demo.twiggy", password: "genie-demo-3", name: "Mira", city: "Delhi", diet: "jain", allergens: ["gluten"], budget: 600 },
];
export async function seedDemoUsers(db: Db) {
  for (const u of DEMO_USERS) {
    const [found] = await db.query("SELECT 1 FROM users WHERE email=$1", [u.email]);
    if (!found) await signup(db, u);
  }
}
