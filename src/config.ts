import { existsSync } from "node:fs";

if (existsSync(".env") && process.env.NODE_ENV !== "test") process.loadEnvFile(".env");

const num = (v: string | undefined, d: number) => (v && Number.isFinite(Number(v)) ? Number(v) : d);

export const config = {
  port: num(process.env.PORT, 8787),
  publicUrl: process.env.PUBLIC_URL || "",
  databaseUrl: process.env.DATABASE_URL || "",
  dataDir: process.env.PGLITE_DIR ?? ".data/pg",
  llm: {
    apiKey: process.env.LLM_API_KEY || "",
    baseUrl: (process.env.LLM_BASE_URL || "https://generativelanguage.googleapis.com/v1beta/openai").replace(/\/$/, ""),
    model: process.env.LLM_MODEL || "gemini-3.5-flash-lite",
    priceIn: num(process.env.LLM_PRICE_IN, 0.3),
    priceOut: num(process.env.LLM_PRICE_OUT, 2.5),
  },
  simStepSeconds: num(process.env.SIM_STEP_SECONDS, 20),
  confirmTtlSeconds: num(process.env.CONFIRM_TTL_SECONDS, 300),
  enforceOpenHours: process.env.ENFORCE_OPEN_HOURS === "true",
  allowedOrigins: (process.env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean),
  highValueThreshold: 2000,
  maxQuantity: 50,
};
