import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { api, sse, store } from "./api.ts";
import { Auth, ProfileFields } from "./Auth.tsx";
import { useVoice } from "./useVoice.ts";

interface Tool { id: number; name: string; args: unknown; status: string; summary?: string; ms?: number }
interface Msg { role: "user" | "genie" | "system"; text: string; tools?: Tool[]; preview?: any }

const STEPS = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];
const label = (s: string) => s.replace(/_/g, " ").toLowerCase();

/** Only **bold** is rendered; everything else stays text, so menu data can't inject markup. */
const Rich = ({ text }: { text: string }) => <>{text.split(/\*\*(.+?)\*\*/g).map((s, i) => (i % 2 ? <b key={i}>{s}</b> : s))}</>;

export function App() {
  const [me, setMe] = useState<any>(undefined);
  const load = useCallback(() => {
    if (!store.get()) return setMe(null);
    api("/me").then(setMe).catch(() => { store.set(""); setMe(null); });
  }, []);
  useEffect(load, [load]);
  if (me === undefined) return <p className="muted pad">Loading…</p>;
  if (!me) return <Auth onDone={load} />;
  return <Home key={me.id} me={me} reload={load} />;
}

function Home({ me, reload }: { me: any; reload: () => void }) {
  const [messages, setMessages] = useState<Msg[]>([{ role: "genie", text: `Hi ${me.name}! What would you like to eat?` }]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [cart, setCart] = useState<any>(null);
  const [orders, setOrders] = useState<any[]>([]);
  const [suggest, setSuggest] = useState<{ meal: string; ideas: string[] } | null>(null);
  const [panel, setPanel] = useState<"" | "profile" | "mcp">("");
  const [profile, setProfile] = useState(me);
  const [mcpToken, setMcpToken] = useState("");
  const [link, setLink] = useState("");
  const [error, setError] = useState("");
  const end = useRef<HTMLDivElement>(null);

  const refresh = useCallback(() => {
    api("/cart").then(setCart).catch(() => {});
    api("/orders").then(setOrders).catch(() => {});
  }, []);
  useEffect(() => {
    refresh();
    api("/suggestions").then(setSuggest).catch(() => {});
    // Friends may add to a shared cart at any time.
    const t = setInterval(refresh, 5000);
    return () => clearInterval(t);
  }, [refresh]);

  useEffect(() => {
    const ctl = new AbortController();
    const connect = () => sse("/events", { signal: ctl.signal }, (e) => {
      setMessages((m) => [...m, { role: "system", text: `Order ${e.order_id.slice(-6)} is now ${label(e.status)}` }]);
      refresh();
    }).catch(() => {}).finally(() => { if (!ctl.signal.aborted) setTimeout(connect, 3000); });
    void connect();
    return () => ctl.abort();
  }, [refresh]);

  useEffect(() => { end.current?.scrollIntoView({ block: "nearest" }); }, [messages]);

  const voice = useVoice((t) => void send(t));

  async function send(text: string) {
    text = text.trim();
    if (!text || busy) return;
    setInput("");
    setBusy(true);
    setMessages((m) => [...m, { role: "user", text }, { role: "genie", text: "", tools: [] }]);
    const patch = (fn: (g: Msg) => Msg) => setMessages((m) => {
      const i = m.map((x) => x.role).lastIndexOf("genie");
      return m.map((x, j) => (j === i ? fn(x) : x));
    });
    let spoken = "";
    try {
      await sse("/chat", { method: "POST", body: JSON.stringify({ message: text }) }, (e) => {
        if (e.type === "text") { spoken += e.delta; patch((g) => ({ ...g, text: g.text + e.delta })); }
        else if (e.type === "tool") patch((g) => ({ ...g, tools: [...(g.tools ?? []).filter((t) => t.id !== e.id), e] }));
        else if (e.type === "preview") patch((g) => ({ ...g, preview: e.data }));
        else if (e.type === "cart" || e.type === "order") refresh();
        else if (e.type === "notice" || e.type === "error") patch((g) => ({ ...g, text: `${g.text}${e.message}\n` }));
      });
      voice.say(spoken);
    } catch (e) {
      patch((g) => ({ ...g, text: (e as Error).message }));
    } finally {
      setBusy(false);
      refresh();
    }
  }

  const act = async (fn: () => Promise<unknown>) => {
    setError("");
    try { await fn(); refresh(); } catch (e) { setError((e as Error).message); }
  };
  const last = messages.length - 1;

  return (
    <div className="layout">
      <header>
        <h1>Twiggy <span>Genie</span></h1>
        <span className="muted">{me.city} · {me.diet}{me.allergens.length ? ` · no ${me.allergens.join(", ").replace(/_/g, " ")}` : ""} · ₹{me.budget}</span>
        <nav>
          <button onClick={() => setPanel(panel === "profile" ? "" : "profile")}>Profile</button>
          <button onClick={() => setPanel(panel === "mcp" ? "" : "mcp")}>Use with Claude / Cursor</button>
          <button onClick={() => { store.set(""); location.reload(); }}>Log out</button>
        </nav>
      </header>

      {panel === "profile" && (
        <form className="drawer card" onSubmit={(e) => { e.preventDefault(); void act(async () => { await api("/me", { ...profile, address: profile.address || undefined, lat: undefined, lng: undefined }, "PUT"); setPanel(""); reload(); }); }}>
          <ProfileFields value={profile} onChange={setProfile} />
          <p className="muted">Saving clears your cart and the chat memory.</p>
          <button className="primary">Save</button>
        </form>
      )}
      {panel === "mcp" && (
        <div className="drawer card">
          <p>Connect any MCP client to <code>{location.origin}/mcp</code> with this bearer token. It acts as you, so keep it private.</p>
          <button className="primary" onClick={() => setMcpToken(store.get())}>Show my token</button>
          {mcpToken && <pre>{JSON.stringify({ mcpServers: { twiggy: { url: `${location.origin}/mcp`, headers: { Authorization: `Bearer ${mcpToken}` } } } }, null, 2)}</pre>}
        </div>
      )}

      <section className="chat">
        <div className="log" aria-live="polite">
          {messages.map((m, i) => (
            <div key={i} className={`msg ${m.role}`}>
              {!!m.tools?.length && (
                <details open={i === last && busy} className="trace">
                  <summary>{m.tools.length} tool call{m.tools.length > 1 ? "s" : ""}: {m.tools.map((t) => t.name).join(" → ")}</summary>
                  {m.tools.map((t) => (
                    <div key={t.id} className={`tool ${t.status}`}>
                      <code>{t.name}</code> <span>{t.status === "start" ? "running…" : t.summary}</span>{t.ms != null && <em>{t.ms} ms</em>}
                      <pre>{JSON.stringify(t.args)}</pre>
                    </div>
                  ))}
                </details>
              )}
              <div className="bubble">{m.text ? <Rich text={m.text} /> : <span className="muted">Thinking…</span>}</div>
              {m.preview && i === last && !busy && (
                <div className="actions">
                  <button className="primary" onClick={() => send("yes")}>Yes, place order (₹{m.preview.total})</button>
                  <button onClick={() => send("no")}>Not now</button>
                </div>
              )}
            </div>
          ))}
          <div ref={end} />
        </div>
        {suggest && messages.length < 3 && (
          <div className="chips"><span className="muted">For {suggest.meal}:</span>{suggest.ideas.map((s) => <button key={s} onClick={() => send(s)}>{s}</button>)}</div>
        )}
        <form className="composer" onSubmit={(e: FormEvent) => { e.preventDefault(); void send(input); }}>
          {voice.supported && <button type="button" onClick={voice.toggle} className={voice.listening ? "rec" : ""} aria-label="Speak your order">{voice.listening ? "Listening…" : "🎤"}</button>}
          <input value={input} maxLength={500} onChange={(e) => setInput(e.target.value)} placeholder="e.g. kuch teekha under 300, no peanuts" aria-label="Message Genie" />
          <label className="check" title="Read replies aloud"><input type="checkbox" checked={voice.speak} onChange={(e) => voice.setSpeak(e.target.checked)} />🔊</label>
          <button className="primary" disabled={busy || !input.trim()}>Send</button>
        </form>
      </section>

      <aside>
        <div className="card">
          <h2>Cart</h2>
          {!cart?.items.length ? <p className="muted">Empty. Ask Genie for something.</p> : (
            <>
              <p className="muted">{cart.restaurant.name} · about {cart.eta_minutes} min</p>
              {cart.items.map((i: any) => (
                <div className="line" key={i.dish_id + i.added_by}>
                  <span>{i.quantity} × {i.name}{i.added_by && <em> for {i.added_by}</em>}</span><span>₹{i.line_total}</span>
                </div>
              ))}
              <div className="line total"><span>Total</span><span>₹{cart.total}</span></div>
              {cart.warnings.map((w: string) => <p key={w} className="warn">{w}</p>)}
              <div className="actions">
                <button onClick={() => send("preview my order")} disabled={busy}>Review and order</button>
                <button onClick={() => act(() => api("/cart", undefined, "DELETE"))}>Clear</button>
                <button onClick={() => act(async () => setLink(`${location.origin}/join/${(await api("/group", {})).token}`))}>Invite friends</button>
              </div>
              {link && <p className="muted">Share for 2 hours: <a href={link} target="_blank" rel="noreferrer">{link}</a></p>}
            </>
          )}
          {error && <p className="error" role="alert">{error}</p>}
        </div>
        <div className="card">
          <h2>Orders</h2>
          {!orders.length && <p className="muted">No orders yet.</p>}
          {orders.slice(0, 4).map((o) => (
            <div key={o.id} className="order">
              <div className="line"><span>{o.restaurant_name}</span><span>₹{o.total}</span></div>
              {o.status === "CANCELLED" ? <p className="warn">Cancelled</p> : (
                <>
                  <div className="progress">{STEPS.map((s, i) => <i key={s} className={i <= STEPS.indexOf(o.status) ? "on" : ""} />)}</div>
                  <p className="muted">{label(o.status)}</p>
                </>
              )}
              {["PLACED", "ACCEPTED"].includes(o.status) && <button onClick={() => act(() => api(`/orders/${o.id}/cancel`, {}))}>Cancel order</button>}
            </div>
          ))}
        </div>
      </aside>
    </div>
  );
}
