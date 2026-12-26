import { useEffect, useState } from "react";
import { api } from "./api.ts";
import { ALLERGENS, DIETS } from "./Auth.tsx";

/** Public page for friends joining a group order. */
export function Join({ token }: { token: string }) {
  const [name, setName] = useState("");
  const [diet, setDiet] = useState("nonveg");
  const [allergens, setAllergens] = useState<string[]>([]);
  const [menu, setMenu] = useState<any>(null);
  const [note, setNote] = useState("");

  useEffect(() => {
    api(`/group/${token}?diet=${diet}&allergens=${allergens.join(",")}`).then(setMenu).catch((e) => { setMenu(null); setNote(e.message); });
  }, [token, diet, allergens]);

  const add = async (d: any) => {
    try {
      await api(`/group/${token}/items`, { dish_id: d.id, quantity: 1, friend: name, diet, exclude_allergens: allergens });
      setNote(`Added ${d.name}. ${menu.host} will review and place the order.`);
    } catch (e) { setNote((e as Error).message); }
  };

  return (
    <main className="auth wide">
      <h1>Join {menu ? `${menu.host}'s` : "a"} order</h1>
      {menu && <p className="muted">From {menu.restaurant}. Only dishes safe for you and {menu.host} are shown.</p>}
      <div className="card">
        <label>Your name<input value={name} maxLength={20} onChange={(e) => setName(e.target.value)} /></label>
        <label>Your diet<select value={diet} onChange={(e) => setDiet(e.target.value)}>{DIETS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        <fieldset><legend>Your allergies</legend>
          {ALLERGENS.map(([v, l]) => (
            <label key={v} className="check"><input type="checkbox" checked={allergens.includes(v)}
              onChange={(e) => setAllergens(e.target.checked ? [...allergens, v] : allergens.filter((a) => a !== v))} />{l}</label>
          ))}
        </fieldset>
      </div>
      {note && <p className="warn" role="status">{note}</p>}
      {menu?.dishes.map((d: any) => (
        <div className="line card" key={d.id}>
          <span>{d.name} · ₹{d.price}</span>
          <button disabled={!name.trim()} onClick={() => add(d)}>Add</button>
        </div>
      ))}
    </main>
  );
}
