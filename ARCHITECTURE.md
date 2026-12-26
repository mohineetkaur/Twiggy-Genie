# Architecture

## One deployable, three pieces

```mermaid
flowchart LR
  subgraph Clients
    W[Genie web app<br/>React]
    X[Claude Desktop / Cursor /<br/>MCP Inspector]
  end
  subgraph Service[Node service, Express]
    A[Genie agent<br/>src/genie]
    M[MCP server /mcp<br/>src/mcp]
    R[Commerce REST /api<br/>src/app.ts]
    S[Commerce service + guardrails<br/>src/commerce]
    T[Order simulator]
  end
  DB[(Postgres<br/>Neon or embedded PGlite)]
  L[LLM<br/>OpenAI-compatible]
  W -- "chat (SSE), cart, events" --> R
  R --> A
  A -- "MCP over Streamable HTTP, user's token" --> M
  A <--> L
  X -- "MCP + bearer token" --> M
  M --> S
  R --> S
  T --> DB
  S --> DB
```

Genie is an ordinary MCP client of its own server, so it gets no private shortcut for cart changes or ordering.
It reads a little directly from the service layer (cart snapshot, past "usual", dish vocabulary) to decide what to ask.

## Data model

```mermaid
erDiagram
  users ||--o{ tokens : has
  users ||--o| carts : has
  carts ||--|{ cart_items : contains
  users ||--o{ confirmations : previews
  users ||--o{ orders : places
  users ||--o{ group_links : shares
  users ||--o| chats : "agent state"
  restaurants ||--|{ dishes : serves
  restaurants ||--o{ orders : receives
  orders ||--|{ order_events : history
```

- Passwords: scrypt with a per-user salt. Tokens: 192-bit random, only the SHA-256 is stored, with expiry.
- Every query on carts, orders and confirmations is keyed by the token's `user_id`. Someone else's order id looks the same as a missing one.
- `orders.items` is a snapshot, so later menu changes do not rewrite history.
- `orders.confirmation_id` is `UNIQUE`: the database itself forbids two orders from one preview.

## The confirmation flow, and why it lives in code

`preview_order` stores `(random id, user, hash of cart + prices + address + diet + allergies, total, expiry)`.
`place_order` consumes it with one `UPDATE … WHERE used_at IS NULL AND expires_at > now()` inside a transaction, then
re-checks safety, opening state and the hash. So an id cannot be forged, reused, raced, borrowed from another user,
or applied to a cart that changed. A prompt can be talked out of a rule; a `WHERE` clause cannot.

Above ₹2,000 the first `place_order` returns `needs_second_confirmation` with a new id.

### What this does and does not guarantee

- **In Genie, a human yes is guaranteed.** The model is never given `place_order` or `cancel_order`. Server code calls
  them only when the user's whole message is an affirmation ("yes, but…" is not).
- **In third-party MCP clients it is not.** The server guarantees a fresh preview preceded the order, but it cannot see
  whether the client's model asked the person. We rely on the tool description, the `destructiveHint` annotation and the
  client's own tool-approval dialog. The next step would be MCP elicitation for clients that support it (needs stateful sessions).

## How the agent decides to ask or act

| Situation | Behaviour | Decided by |
|---|---|---|
| No food signal at all ("something nice") | one question, then act on the answer | code |
| "make it two" with an empty cart | ask "two of what?" | code |
| Named dish breaks diet or allergy | refuse, offer numbered safe alternatives | code |
| Named restaurant or dish unavailable | say so, offer closest options, add nothing | code (rules) / model |
| Anything actionable | pick the best-rated safe dish, preview, wait for yes | planner |

Acting is cheap because nothing is ordered without a yes, so Genie prefers a concrete proposal over more questions.

## Guardrails (`src/commerce/rules.ts`)

- Diet and allergies are checked at search, add, preview and place. Dish names are a backup for missing allergen tags.
- Request constraints (from the chat or tool arguments) can only tighten the profile, never relax it.
- Restaurant text is untrusted. Instruction-like text is stripped, but the real defence is structural: no tool can
  change the address, skip preview, or relax a rule. The sanitiser is a pattern match and can be evaded; the structure still holds.
- Model text is shown only after the turn's checks. A false "order placed" claim is replaced.

## Trade-offs

| Choice | Why | Cost |
|---|---|---|
| Single service | one URL, one deploy, no network between pieces | pieces cannot scale separately |
| Hand-written agent loop, no framework | the consent gate and limit injection are explicit and testable | more code to own |
| Rules planner alongside the LLM | works with no key, survives rate limits, gives a reproducible eval baseline | two planners; rules understand a narrow language |
| Stateless MCP | no session store, restart-safe | no server-initiated messages (elicitation) |
| Postgres via PGlite or `DATABASE_URL` | zero-setup local and tests, same SQL in production | PGlite is single-process |
| Search filters in JS over one city (~500 dishes) | simple and exact | would move to SQL at real scale |
| Whole LLM reply sent after checks | unverified text never reaches the screen | tool trace streams live, the text arrives at the end |
| Total = sum of dish prices | the dataset has no fees or taxes | real checkout would add them |
| `is_open` is authoritative; hours are opt-in | tests behave the same at any time of day | set `ENFORCE_OPEN_HOURS=true` for realism |

## Known limits

- Rate limits, order events and per-user turn locks are in memory: run one instance.
- Group links let anyone holding the link add up to the cart cap for 2 hours. The host still reviews and confirms.
- Allergen data is only as good as the menu. This is not a medical guarantee.
