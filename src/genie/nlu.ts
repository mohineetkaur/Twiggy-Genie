/** Deterministic language understanding (English + Hinglish). Used for safety-relevant parsing in
 *  both modes, and as the whole planner when no LLM key is configured. */
import { normalizeAllergens, type Diet } from "../commerce/rules.ts";

export interface Item { query: string; qty?: number }
export interface Parsed {
  yes: boolean; no: boolean;
  diet?: Diet; allergens: string[];
  maxTotal?: number; maxEta?: number;
  spicy?: boolean; mild?: boolean; light?: boolean; cheap?: boolean;
  cuisine?: string; dessert: boolean; meal?: string;
  items: Item[]; people?: number; setQty?: number; additive: boolean;
  swap?: { from: string; to: string }; remove?: string;
  restaurantName?: string;
  cancelOrder: boolean; track: boolean; usual: boolean; showCart: boolean; checkout: boolean;
  pick?: number; vague: boolean;
}

const NUM: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, a: 1, an: 1,
  ek: 1, do: 2, teen: 3, char: 4, chaar: 4, paanch: 5,
};
const num = (s?: string) => (s == null ? undefined : /^\d+$/.test(s) ? Number(s) : NUM[s]);
const NUMBER = "(\\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten|ek|do|teen|chaar|char|paanch)";

const ALLERGEN_WORD = "(peanuts?|groundnuts?|tree[ _-]?nuts?|cashews?|almonds?|nuts?|dairy|milk|lactose|gluten|wheat|soya?|eggs?|shellfish|prawns?|shrimps?|seafood)";

const AFFIRM = /^(yes|yess|yes please|yes,? (please )?(place|order)( it| the order)?|y|yep|yeah|yup|sure|ok(ay)?|confirm(ed)?|ok(ay)? confirm|go ahead|do it|place( it| the order| order)?|order it|haan?( ji)?|ha ji|haan? (kar ?do|order kar ?do|bhej ?do)|kar ?do|theek hai|bhej ?do)[\s.!]*$/i;
const NEGATE = /^(no|nope|nah|nahi+n?|don'?t( order)?|stop|leave it|not now|cancel|mat karo|rehne do)\b[^,]{0,20}$/i;

export const stem = (w: string) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);

export function parse(raw: string, vocab: Set<string>): Parsed {
  // A restaurant's name ("Chaat Point 23", "Sweet House 6") must not be read as a dish or cuisine.
  const rest = raw.match(/\b(?:from|at|se)\s+([A-Za-z]+(?: [A-Za-z]+){0,3} \d{1,3})\b/i);
  const text = (rest ? raw.replace(rest[1], " ") : raw).toLowerCase().replace(/[’]/g, "'").replace(/\s+/g, " ").trim();
  const has = (re: RegExp) => re.test(text);

  const allergens: string[] = [];
  const list = `${ALLERGEN_WORD}((\\s*(,|and|or|&|aur)\\s*)${ALLERGEN_WORD})*`;
  for (const re of [
    new RegExp(`(?:allergic to|allergy to|no|without|avoid|bina|free of)\\s+(?:any\\s+)?(${list})`, "g"),
    new RegExp(`(${list})[ -](?:free|allergy|allergies)`, "g"),
    new RegExp(`(${list})\\s+(?:se allergy|nahi+ chahiye|mat dalna)`, "g"),
  ]) for (const m of text.matchAll(re)) for (const w of m[1].matchAll(new RegExp(ALLERGEN_WORD, "g"))) allergens.push(w[0].replace(/[ -]/g, "_"));

  const nonveg = has(/\bnon[ -]?veg/);
  const diet: Diet | undefined = has(/\bjain\b/) ? "jain" : has(/\beggetarian\b/) ? "eggetarian"
    : !nonveg && has(/\b(vegetarian|veg|shakahari)\b/) ? "veg" : undefined;

  const eta = text.match(/(?:in|within|under|before)?\s*(\d{1,3})\s*(?:min(?:ute)?s?\b)/);
  const maxEta = eta ? Number(eta[1]) : has(/\b(quick|quickly|fast|jaldi|asap)\b/) ? 35 : undefined;
  const noEta = eta ? text.replace(eta[0], " ") : text;
  const money = noEta.match(/(?:under|below|less than|within|max(?:imum)?(?: of)?|up ?to|budget(?: of| is)?|₹|\brs\.?)\s*(?:₹|rs\.?\s*)?(\d{2,6})\b/)
    ?? noEta.match(/(\d{2,6})\s*(?:rs\.?|rupees|rupaye)?\s*(?:ke andar|ke under|tak\b|se kam|or less)/);

  const lessSpicy = has(/\b(less spicy|not (too )?spicy|mild|no spice|kam (teekha|spicy|mirch)|milder)\b/);
  const cuisine = has(/\bchinese\b/) ? "Chinese" : has(/\bsouth[ -]indian\b/) ? "South Indian" : has(/\bnorth[ -]indian\b/) ? "North Indian"
    : has(/\bsea ?food (food|place|restaurant)\b/) ? "Seafood" : has(/\b(street food|chaat)\b/) ? "Street Food" : has(/\bhealthy\b/) ? "Healthy" : undefined;

  // Dishes: maximal runs of words that occur in dish names.
  const items: Item[] = [];
  for (const part of text.split(/,|\+|\band\b|\baur\b|\bplus\b|\bwith\b/)) {
    const words = part.match(/[a-z]+|\d+/g) ?? [];
    for (let i = 0; i < words.length; i++) {
      if (!vocab.has(stem(words[i]))) continue;
      let j = i;
      while (j + 1 < words.length && vocab.has(stem(words[j + 1]))) j++;
      const run = words.slice(i, j + 1).map(stem);
      const before = text.includes(`allergic to ${words[i]}`) || new RegExp(`\\b(no|without|bina)\\s+${words[i]}`).test(part);
      const after = words[j + 1] === "free" || words[j + 1] === "allergy";
      if (!before && !after && !(run.length === 1 && ["veg", "special", "regular", "large", "combo", "coastal"].includes(run[0]))) {
        const prev = words[i - 1] === "of" ? words[i - 2] : words[i - 1];
        items.push({ query: run.join(" "), qty: num(prev) });
      }
      i = j;
    }
  }

  const people = text.match(new RegExp(`\\bfor ${NUMBER}\\b(?!\\s*(min|rs|rupee))`)) ?? text.match(new RegExp(`\\b${NUMBER} (people|log|persons?)\\b`));
  const setQty = text.match(new RegExp(`\\b(?:make (?:it|that|them)|change (?:it|that|the quantity) to|i want) ${NUMBER}\\b(?: instead)?[.!]*$`))
    ?? text.match(new RegExp(`^${NUMBER} (?:kar ?do|kardo|of (?:those|these|them|that))\\b`));
  const swap = text.match(/\b(?:swap|replace|change|badal)\s+(?:the |my )?(.+?)\s+(?:for|with|to|se)\s+(.+)/);
  const remove = text.match(/\b(?:remove|delete|drop|take out)\s+(?:the |my )?(.+)/) ?? text.match(/^(.+?)\s+(?:hata ?do|hatao|nikal ?do)\b/);
  const ordinal = text.match(/^(?:add |i'?ll take |get )?(?:the )?(?:option |number |#)?(1|2|3|first|second|third|pehla|doosra)(?: one| wala)?(?: please)?[.!]*$/);
  const cancelOrder = has(/\bcancel\b.*\border\b|\border\b.*\bcancel\b/);
  const track = !cancelOrder && has(/\b(track|status of|where('?s| is) my|order status|kahan (hai|tak))\b/);
  const usual = has(/\b(usual|same as (last|before)|same again|reorder|order again|pichla wala)\b/);
  const dessert = has(/\b(dessert|desserts|sweet|sweets|meetha|mithai)\b/);
  const meal = text.match(/\b(breakfast|lunch|dinner|snack|snacks|nashta|khana)\b/)?.[1];

  const p: Parsed = {
    yes: AFFIRM.test(text), no: NEGATE.test(text),
    diet, allergens: normalizeAllergens(allergens),
    maxTotal: money ? Number(money[1]) : undefined, maxEta,
    mild: lessSpicy, spicy: !lessSpicy && has(/\b(spicy|teekha|teekhi|chatpata|hot and spicy)\b/),
    light: has(/\b(light|halka)\b/), cheap: has(/\b(cheap|sasta|budget friendly)\b/),
    cuisine, dessert, meal, items, people: num(people?.[1]), setQty: num(setQty?.[1]),
    additive: has(/\b(add|also|as well|too|along with|aur bhi)\b/),
    swap: swap ? { from: swap[1], to: swap[2] } : undefined, remove: remove?.[1],
    restaurantName: rest?.[1], cancelOrder, track, usual,
    showCart: has(/\b(show|view|see|what'?s in).{0,12}\bcart\b|^cart$/),
    checkout: has(/\b(check ?out|preview|proceed)\b/),
    pick: ordinal ? ({ first: 1, second: 2, third: 3, pehla: 1, doosra: 2 } as Record<string, number>)[ordinal[1]] ?? Number(ordinal[1]) : undefined,
    vague: false,
  };
  p.vague = !(p.diet || p.allergens.length || p.maxTotal || p.maxEta || p.spicy || p.mild || p.light || p.cheap || p.cuisine || p.dessert ||
    p.items.length || p.restaurantName || p.usual || p.setQty || p.swap || p.remove || p.pick || p.yes || p.no || p.track ||
    p.cancelOrder || p.showCart || p.checkout || has(/\b(breakfast|biryani|dosa|thali)\b/));
  return p;
}
