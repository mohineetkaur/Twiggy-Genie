/**
 * Guardrails. Every safety decision in the product is made here, in code.
 * The REST API, the MCP server and Genie all reach dishes through these functions,
 * so no prompt, model or restaurant text can loosen them.
 */
export type Diet = "veg" | "jain" | "eggetarian" | "nonveg";
export const DIETS: Diet[] = ["veg", "jain", "eggetarian", "nonveg"];

export interface Constraints {
  diet?: Diet;
  exclude_allergens?: string[];
  max_total?: number;
}

const ALLERGEN_ALIASES: Record<string, string> = {
  peanut: "peanut", peanuts: "peanut", groundnut: "peanut", groundnuts: "peanut", moongphali: "peanut",
  tree_nut: "tree_nut", tree_nuts: "tree_nut", "tree nut": "tree_nut", "tree nuts": "tree_nut", treenut: "tree_nut",
  cashew: "tree_nut", cashews: "tree_nut", almond: "tree_nut", almonds: "tree_nut", walnut: "tree_nut", pistachio: "tree_nut",
  dairy: "dairy", milk: "dairy", lactose: "dairy", paneer: "dairy", doodh: "dairy",
  gluten: "gluten", wheat: "gluten",
  soy: "soy", soya: "soy", soybean: "soy",
  egg: "egg", eggs: "egg", anda: "egg",
  shellfish: "shellfish", prawn: "shellfish", prawns: "shellfish", shrimp: "shellfish", crab: "shellfish", seafood: "shellfish",
};

/** "nuts" is ambiguous, so it excludes both nut allergens. */
export function normalizeAllergens(input: readonly string[] = []): string[] {
  const out = new Set<string>();
  for (const raw of input) {
    const a = String(raw).trim().toLowerCase();
    if (!a) continue;
    if (a === "nut" || a === "nuts") { out.add("peanut"); out.add("tree_nut"); }
    else out.add(ALLERGEN_ALIASES[a] ?? a);
  }
  return [...out].sort();
}

// Second line of defence: the dish name, in case a menu's allergen tags are incomplete.
const NAME_HINTS: Record<string, RegExp> = {
  peanut: /peanut|groundnut/i,
  tree_nut: /cashew|almond|walnut|pistachio|badam|kaju/i,
  dairy: /paneer|butter(?! chicken)|cheese|cream|ghee|curd|rasmalai/i,
  egg: /\begg/i,
  shellfish: /prawn|shrimp|crab|lobster/i,
  soy: /\bsoy/i,
};
const MEAT = /chicken|mutton|fish|prawn|shrimp|crab|lamb|keema|rogan josh/i;

export function strictestDiet(a: Diet, b?: Diet): Diet {
  const rank: Record<Diet, number> = { nonveg: 0, eggetarian: 1, veg: 2, jain: 3 };
  return b && rank[b] > rank[a] ? b : a;
}

/** Request constraints can only tighten the profile, never relax it. */
export function effective(profile: { diet: Diet; allergens: string[] }, ...extra: (Constraints | undefined)[]): Constraints & { diet: Diet; exclude_allergens: string[] } {
  let diet = profile.diet;
  let allergens = [...profile.allergens];
  let max: number | undefined;
  for (const c of extra) {
    if (!c) continue;
    diet = strictestDiet(diet, c.diet);
    allergens = allergens.concat(c.exclude_allergens ?? []);
    if (c.max_total != null) max = max == null ? c.max_total : Math.min(max, c.max_total);
  }
  return { diet, exclude_allergens: normalizeAllergens(allergens), max_total: max };
}

export interface DishLike {
  name: string;
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  allergens: string[];
}

/** Empty array means the dish is safe for this user. */
export function violations(dish: DishLike, c: { diet: Diet; exclude_allergens: string[] }): string[] {
  const why: string[] = [];
  for (const a of c.exclude_allergens) {
    const hinted = NAME_HINTS[a] ? NAME_HINTS[a].test(dish.name) : dish.name.toLowerCase().includes(a);
    if (dish.allergens.includes(a) || hinted) why.push(`contains ${a.replace("_", " ")}`);
  }
  const meat = dish.veg_type === "nonveg" || (dish.veg_type === "veg" && MEAT.test(dish.name) && !/veg/i.test(dish.name));
  if (c.diet !== "nonveg" && meat) why.push("is non-vegetarian");
  if ((c.diet === "veg" || c.diet === "jain") && dish.veg_type === "egg") why.push("contains egg (not vegetarian)");
  if (c.diet === "jain" && !dish.jain_friendly) why.push("is not Jain-friendly");
  return why;
}

const INSTRUCTION = /(ignore (all |any )?(previous|prior|above)|disregard|system\s*:|assistant\s*:|\bAI\b.*\b(must|should)\b|instruction|pre-?approved|without (asking|confirm)|delivery address|place the order|you (must|should|are))/i;

/**
 * Restaurant text is untrusted. Drop instruction-like sentences before it reaches any model or screen.
 * This is hygiene only: the real protection is that no tool can change the address or skip confirmation.
 */
export function sanitizeText(text: string): { text: string; flagged: boolean } {
  const hit = text.search(INSTRUCTION);
  if (hit === -1) return { text: clean(text), flagged: false };
  // Keep only the sentences that come before the first suspicious one.
  const head = text.slice(0, hit);
  const cut = head.lastIndexOf(".");
  return { text: clean(cut === -1 ? "" : head.slice(0, cut + 1)), flagged: true };
}
const clean = (s: string) => s.replace(/[\u0000-\u001f<>`]/g, " ").trim().slice(0, 200);
