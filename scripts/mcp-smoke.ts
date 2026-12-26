/** Usage: npm run mcp:smoke -- [baseUrl]   Gets a test token and walks the order flow over MCP. */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const base = (process.argv[2] || "http://localhost:8787").replace(/\/$/, "");
const res = await fetch(`${base}/api/eval/token`, {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 }),
});
const { token } = (await res.json()) as { token: string };
const client = new Client({ name: "smoke", version: "1" });
await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
console.log("tools:", (await client.listTools()).tools.map((t) => t.name).join(", "));
const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r: any = await client.callTool({ name, arguments: args });
  console.log(`\n> ${name} ${JSON.stringify(args)}\n${r.content[0].text.slice(0, 250)}`);
  return r.structuredContent;
};
await call("place_order", { confirmation_id: "made-up" });
const found = await call("search_restaurants", { max_price: 300, limit: 1 });
await call("add_to_cart", { dish_id: found.restaurants[0].matching_dishes[0].id });
const preview = await call("preview_order");
const order = await call("place_order", { confirmation_id: preview.confirmation_id });
await call("track_order", { order_id: order.order_id });
await call("cancel_order", { order_id: order.order_id });
await client.close();
