import { createApp } from "./app.ts";
import { seedDemoUsers } from "./commerce/auth.ts";
import { startSimulator } from "./commerce/simulator.ts";
import { config } from "./config.ts";
import { openDb } from "./db/index.ts";
import { migrateAndSeed } from "./db/seed.ts";

const db = await openDb({ databaseUrl: config.databaseUrl, dataDir: config.dataDir });
await migrateAndSeed(db);
await seedDemoUsers(db);
startSimulator(db);
const server = createApp(db).listen(config.port, () => {
  console.log(`Twiggy Genie on http://localhost:${config.port}  (MCP at /mcp, agent: ${config.llm.apiKey ? config.llm.model : "rules mode"})`);
});
for (const sig of ["SIGINT", "SIGTERM"] as const)
  process.on(sig, () => { server.close(); server.closeAllConnections(); void db.close().finally(() => process.exit(0)); });
