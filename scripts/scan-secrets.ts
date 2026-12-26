/** Fails if something that looks like a credential is in the tree or in git history. */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const PATTERNS = [/AIza[0-9A-Za-z_-]{30,}/, /AQ\.[0-9A-Za-z_-]{30,}/, /gsk_[0-9A-Za-z]{30,}/, /sk-[0-9A-Za-z_-]{20,}/, /gh[pousr]_[0-9A-Za-z]{30,}/,
  /AKIA[0-9A-Z]{16}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/, /postgres(ql)?:\/\/[^:\s]+:[^@\s]{6,}@/];
const SKIP = new Set(["node_modules", ".git", "dist", ".data"]);
const hits: string[] = [];
const check = (where: string, text: string) => PATTERNS.forEach((p) => p.test(text) && hits.push(`${where}: ${p}`));

function walk(dir: string) {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name) || name === ".env") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path);
    else check(path, readFileSync(path, "utf8"));
  }
}
walk(".");
try {
  check("git history", execFileSync("git", ["log", "-p", "--all"], { maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "ignore"] }).toString());
  if (execFileSync("git", ["log", "--all", "--oneline", "--", ".env"], { stdio: ["ignore", "pipe", "ignore"] }).toString().trim()) hits.push("git history: .env was committed");
} catch { console.log("(no git history to scan yet)"); }
console.log(hits.length ? hits.join("\n") : "No secrets found.");
process.exitCode = hits.length ? 1 : 0;
