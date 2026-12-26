export const store = {
  get: () => { try { return localStorage.getItem("tg_token") ?? ""; } catch { return memory; } },
  set: (t: string) => { memory = t; try { t ? localStorage.setItem("tg_token", t) : localStorage.removeItem("tg_token"); } catch { /* private mode */ } },
};
let memory = "";

export async function api<T = any>(path: string, body?: unknown, method = body === undefined ? "GET" : "POST"): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method,
    headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...(store.get() ? { Authorization: `Bearer ${store.get()}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error?.message ?? "Request failed"), { status: res.status });
  return data as T;
}

/** Server-sent events over fetch, so the bearer token stays in a header. */
export async function sse(path: string, init: RequestInit, onEvent: (e: any) => void) {
  const res = await fetch(`/api${path}`, { ...init, headers: { Authorization: `Bearer ${store.get()}`, "Content-Type": "application/json" } });
  if (!res.ok || !res.body) throw new Error((await res.json().catch(() => ({}))).error?.message ?? "Request failed");
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buf += value;
    const parts = buf.split("\n\n");
    buf = parts.pop()!;
    for (const p of parts) if (p.startsWith("data: ")) onEvent(JSON.parse(p.slice(6)));
  }
}
