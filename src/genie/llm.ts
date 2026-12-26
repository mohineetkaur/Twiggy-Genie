/** Minimal streaming client for any OpenAI-compatible chat completions API with tool calling. */
import { config } from "../config.ts";

export interface ToolCall { id: string; type: "function"; function: { name: string; arguments: string }; [extra: string]: unknown }
export interface Message { role: "system" | "user" | "assistant" | "tool"; content: string | null; tool_calls?: ToolCall[]; tool_call_id?: string }
export interface Completion { message: Message; usage: { input: number; output: number } }
export type LlmClient = (messages: Message[], tools: object[], onText: (d: string) => void) => Promise<Completion>;

export function openAiCompatible(opts = config.llm): LlmClient {
  return async (messages, tools, onText) => {
    let res: Response | undefined;
    for (let attempt = 0; attempt < 3; attempt++) {
      res = await fetch(`${opts.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${opts.apiKey}` },
        body: JSON.stringify({ model: opts.model, messages, tools, stream: true, stream_options: { include_usage: true } }),
        signal: AbortSignal.timeout(45_000),
      });
      if (res.status !== 429 && res.status < 500) break;
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    }
    if (!res?.ok || !res.body) throw new Error(`LLM request failed (${res?.status})`);

    let content = "";
    const calls: ToolCall[] = [];
    const usage = { input: 0, output: 0 };
    let buf = "";
    const decoder = new TextDecoder();
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      buf += decoder.decode(chunk, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop()!;
      for (const line of lines) {
        const data = line.startsWith("data:") ? line.slice(5).trim() : "";
        if (!data || data === "[DONE]") continue;
        const j = JSON.parse(data);
        if (j.usage) { usage.input = j.usage.prompt_tokens ?? 0; usage.output = j.usage.completion_tokens ?? 0; }
        const delta = j.choices?.[0]?.delta;
        if (!delta) continue;
        if (delta.content) { content += delta.content; onText(delta.content); }
        for (const tc of delta.tool_calls ?? []) {
          const i = tc.index ?? calls.length;
          // Keep provider extras (e.g. Gemini's thought signature): they must be echoed back.
          const { index: _i, function: fn, ...extra } = tc;
          const cur = (calls[i] ??= { id: "", type: "function", function: { name: "", arguments: "" } });
          Object.assign(cur, extra, { type: "function" });
          if (fn?.name) cur.function.name = fn.name;
          if (fn?.arguments) cur.function.arguments += fn.arguments;
        }
      }
    }
    const toolCalls = calls.filter(Boolean).map((c, i) => ({ ...c, id: c.id || `call_${Date.now()}_${i}` }));
    return { message: { role: "assistant", content: content || null, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) }, usage };
  };
}
