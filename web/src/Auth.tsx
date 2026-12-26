import { useState, type FormEvent } from "react";
import { api, store } from "./api.ts";

export const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Pune", "Chennai"];
export const DIETS = [["veg", "Vegetarian"], ["jain", "Jain"], ["eggetarian", "Eggetarian"], ["nonveg", "Non-veg"]];
export const ALLERGENS = [["peanut", "Peanut"], ["tree_nut", "Tree nuts"], ["dairy", "Dairy"], ["gluten", "Gluten"], ["soy", "Soy"], ["egg", "Egg"], ["shellfish", "Shellfish"]];

export function ProfileFields({ value, onChange }: { value: any; onChange: (v: any) => void }) {
  const set = (k: string, v: unknown) => onChange({ ...value, [k]: v });
  return (
    <>
      <label>Name<input required maxLength={40} value={value.name} onChange={(e) => set("name", e.target.value)} /></label>
      <label>City<select value={value.city} onChange={(e) => set("city", e.target.value)}>{CITIES.map((c) => <option key={c}>{c}</option>)}</select></label>
      <label>Delivery address<input maxLength={200} value={value.address} placeholder="Defaults to the city centre" onChange={(e) => set("address", e.target.value)} /></label>
      <label>Diet<select value={value.diet} onChange={(e) => set("diet", e.target.value)}>{DIETS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
      <fieldset>
        <legend>Allergies</legend>
        {ALLERGENS.map(([v, l]) => (
          <label key={v} className="check">
            <input type="checkbox" checked={value.allergens.includes(v)}
              onChange={(e) => set("allergens", e.target.checked ? [...value.allergens, v] : value.allergens.filter((a: string) => a !== v))} />{l}
          </label>
        ))}
      </fieldset>
      <label>Default budget (₹)<input type="number" min={50} value={value.budget} onChange={(e) => set("budget", Number(e.target.value))} /></label>
    </>
  );
}

export function Auth({ onDone }: { onDone: () => void }) {
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [profile, setProfile] = useState({ name: "", city: "Bengaluru", address: "", diet: "veg", allergens: [] as string[], budget: 500 });
  const [error, setError] = useState("");

  const enter = async (path: string, body: unknown) => {
    setError("");
    try {
      store.set((await api<{ token: string }>(path, body)).token);
      onDone();
    } catch (e) { setError((e as Error).message); }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void enter(`/auth/${mode}`, mode === "login" ? { email, password } : { email, password, ...profile, address: profile.address || undefined });
  };

  return (
    <main className="auth">
      <h1>Twiggy <span>Genie</span></h1>
      <p className="muted">Say what you feel like eating. It respects your diet and allergies, and never orders without your yes.</p>
      <form onSubmit={submit} className="card">
        <div className="tabs">
          <button type="button" className={mode === "login" ? "on" : ""} onClick={() => setMode("login")}>Log in</button>
          <button type="button" className={mode === "signup" ? "on" : ""} onClick={() => setMode("signup")}>Sign up</button>
        </div>
        <label>Email<input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        <label>Password<input type="password" required minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        {mode === "signup" && <ProfileFields value={profile} onChange={setProfile} />}
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary">{mode === "login" ? "Log in" : "Create account"}</button>
      </form>
      <div className="demo">
        <span className="muted">Or try a demo account:</span>
        <button onClick={() => enter("/auth/login", { email: "asha@demo.twiggy", password: "genie-demo-1" })}>Asha · veg, peanut allergy</button>
        <button onClick={() => enter("/auth/login", { email: "rahul@demo.twiggy", password: "genie-demo-2" })}>Rahul · non-veg, shellfish</button>
        <button onClick={() => enter("/auth/login", { email: "mira@demo.twiggy", password: "genie-demo-3" })}>Mira · Jain, gluten-free</button>
      </div>
    </main>
  );
}
