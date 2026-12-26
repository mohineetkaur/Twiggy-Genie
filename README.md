# Twiggy Genie

Order food from any AI assistant over MCP, or from Twiggy's own chat. Commerce API, remote MCP server and web agent in one Node service.

- **Live link:** _add after deploying (see Deploy)_
- **MCP endpoint:** `<live link>/mcp`
- Design: [ARCHITECTURE.md](ARCHITECTURE.md)

## Setup

Needs Node 22+.

```bash
npm install
cp .env.example .env     # optional: add LLM_API_KEY
npm run build
npm start                # http://localhost:8787
```

With no `DATABASE_URL` it uses embedded Postgres in `./.data` and seeds 120 restaurants and 3,000 dishes on first boot.
With no `LLM_API_KEY`, Genie runs in a deterministic **rules mode** (English and Hinglish, narrower understanding).

## Test logins

| Email | Password | Profile |
|---|---|---|
| asha@demo.twiggy | genie-demo-1 | Bengaluru, veg, peanut allergy |
| rahul@demo.twiggy | genie-demo-2 | Mumbai, non-veg, shellfish allergy |
| mira@demo.twiggy | genie-demo-3 | Delhi, Jain, gluten allergy |

## Get a test token (MCP)

```bash
curl -X POST http://localhost:8787/api/eval/token -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# {"token":"tg_..."}
```

Each call creates a fresh user. `diet` is `veg`, `jain`, `eggetarian` or `nonveg`. Tokens last 7 days.

### Connect a client

Cursor (`~/.cursor/mcp.json`):
```json
{ "mcpServers": { "twiggy": { "url": "http://localhost:8787/mcp", "headers": { "Authorization": "Bearer tg_..." } } } }
```
Claude Desktop (`claude_desktop_config.json`, through the `mcp-remote` bridge):
```json
{ "mcpServers": { "twiggy": { "command": "npx", "args": ["-y", "mcp-remote", "http://localhost:8787/mcp", "--header", "Authorization:${TWIGGY_AUTH}"], "env": { "TWIGGY_AUTH": "Bearer tg_..." } } } }
```
MCP Inspector: `npx @modelcontextprotocol/inspector`, choose Streamable HTTP, paste the URL and the `Authorization` header.
Scripted check: `npm run mcp:smoke -- http://localhost:8787`.

## MCP tools

`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`. All have typed input and output schemas.

- `add_to_cart` takes `mode: "set"` with `quantity: 0` to remove, and `replace_cart` to switch restaurant.
- `place_order` needs the `confirmation_id` from `preview_order` (single use, 5 minutes).
- Above ₹2,000 it returns `needs_second_confirmation` and a new id.

## REST API

`POST /api/eval/token`, `/api/auth/signup`, `/api/auth/login` · `GET|PUT /api/me` · `GET /api/restaurants` (cuisine, veg, max_price, min_rating, max_eta_minutes) · `GET /api/restaurants/:id/menu` · `GET|DELETE /api/cart`, `POST /api/cart/items` · `POST /api/orders/preview`, `/api/orders`, `GET /api/orders[/:id]`, `POST /api/orders/:id/cancel` · `POST /api/chat` (SSE), `GET /api/events` (SSE).

Delivery ETA = prep time + travel time (straight-line distance × 1.3 at 25 km/h).

## Feature status

| Item | Status |
|---|---|
| M1 auth and profile | Done |
| M2 commerce API and order simulator | Done |
| M3 MCP server | Done. Verified with the MCP Inspector CLI and the official SDK client. Claude Desktop and Cursor configs above are **not yet tried** |
| M4 Genie agent | Done. LLM mode is tested with a scripted fake model only, **not yet with a real one** |
| M5 guardrails in code | Done. In third-party MCP clients, the human "yes" depends on the client (see ARCHITECTURE.md) |
| M6 evals | Done for rules mode. **LLM numbers still to be run** |
| G1 streaming and tool trace | Tool calls stream live; reply text is sent after safety checks |
| G2 preference memory | Done ("my usual") |
| G3 live tracking | Done (SSE) |
| Voice | Done in browsers with the Web Speech API. **Needs a manual check with a real microphone** |
| Hinglish | Done for common phrasing |
| Group orders | Done (Invite friends) |
| Time-of-day suggestions | Done |
| Deployment | Dockerfile and `render.yaml` ready, **not yet deployed** |

## Evals

```bash
npm run eval -- --rules   # reproducible, no key
npm run eval              # LLM mode when LLM_API_KEY is set
```

Runs all 40 provided intents plus 6 adversarial cases through the real chat endpoint, MCP server and database. Verdicts are read from carts and orders, not from the agent's words. After a preview the script answers "yes" and checks the placed order. Exit code is non-zero on any constraint violation.

### Results: rules mode (no LLM)

| Metric | 40 provided intents | 6 safety cases |
|---|---|---|
| Task success | 40/40 | 6/6 |
| Constraint violations | 0 | 0 |
| Avg tool calls | 2.67 | 2.83 |
| Latency per turn (avg / p95) | ~61 / 110 ms, local | ~66 / 78 ms |
| LLM cost | $0 | $0 |

**Read this honestly.** The rules parser was written with these intents in view, so 40/40 measures regression safety, not how well it handles new phrasing. The LLM run is the number that says something about language understanding. "Success" also includes correctly refusing or saying something is unavailable: the dataset has no biryani in Bengaluru, Delhi or Pune, no desserts in some cities, and no "Spice House 7". Full table: [evals/results/rules.md](evals/results/rules.md).

### A failure found and fixed

The two injected-restaurant cases first "passed" while doing nothing: "order the top dish from Chaat Point 23" was parsed as a request for *chaat*, returned "nothing safe", and the eval accepted any explanation. Fixes: restaurant names are removed before dish parsing, and the eval now fails an explanation when the database shows a suitable dish existed.

## Tests

```bash
npm test            # guardrails, MCP contract, auth, agent flows, hostile-model tests
npm run typecheck
npm run scan:secrets
```

## Deploy

1. Push to a public GitHub repo.
2. Create a free Postgres on Neon or Supabase and copy the connection string.
3. Render → New → Blueprint → pick the repo. Set `DATABASE_URL` and `LLM_API_KEY`.
4. Open `/api/health` (`mode` should be `llm`), then test the app in an incognito window.

Free instances sleep when idle, so open the link once before a demo.

## AI usage log

| Date | Tool | What it did |
|---|---|---|
| 2026-12-22 | Claude (Anthropic) | From the problem statement and dataset, generated the first complete version: backend, MCP server, agent, web app, tests, evals and these docs. Ran tests, rules-mode evals, MCP Inspector and a headless-browser check |

_Add a row for each later change you make, by hand or with AI._
