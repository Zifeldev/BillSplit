# Billsplit

**English** · [Русский](README.ru.md)

Split receipts with friends and keep track of your personal finances.

- **Bill split:** receipt photo → OCR → line items → each group member taps what they had → fair split including tax and tip → debts and a minimal set of transfers. A receipt can be in any currency; debts are calculated in the group currency at the rate on the purchase date.
- **Friends and groups:** friend requests by email, a personal invite link, group invite links (with a lifetime and a usage limit). Only friends can be added to a group directly.
- **Expenses without a receipt:** rent, taxis, Airbnb split equally, by percentage, by exact amounts or by shares.
- **Paying back:** "Pay with Venmo / PayPal / Zelle" buttons using the recipient's handles. Either side can mark a debt as settled: the debtor ("I paid") or the creditor ("received").
- **Finance:** bank statement import (CSV/OFX) → auto-categorization → budgets, goals, a dashboard in your home currency (50/30/20 rule, spending forecast, insights).
- **Investments:** deposits (rate, capitalization, term, monthly top-ups, effective rate, amount at maturity) and positions in stocks/ETFs/crypto/gold with live Yahoo Finance quotes. Portfolio in your home currency, one-year history, allocation, market trends (S&P 500, Nasdaq, BTC, ETH, gold, USD/KZT, EUR/USD + your own tickers). Calculators: deposit, compound interest with inflation and fund fees, loan (annuity and differentiated).
- **Real-time collaborative receipt splitting:** when several people have the same receipt open, everyone sees claims instantly without reloading ("Bob took Margherita", the item is highlighted), and you can see who else is viewing the receipt.
- **Net worth:** manual accounts (cards, cash, savings, credit cards, loans, property) + investments + debts with friends in one number, with daily history and the 30-day change.
- **Goals linked to savings:** a goal's progress follows the value of a deposit/asset; for a deposit you also get the month the goal will be reached.
- **End-of-month forecast:** actual cash flow to date + expected income/expenses based on your pattern over the last 3 months, the balance on the last day, upcoming subscriptions.
- **Export:** monthly report and net worth/portfolio report as PDF (with charts and Cyrillic support) and CSV for Excel.
- **Subscriptions and recurring payments** are detected automatically from statements (weekly/monthly/yearly). You get a reminder the day before a charge.
- **Notifications:** an in-app inbox and push via Expo: friend requests, a new group member, receipt recognized, "you owe $X", settlement, upcoming charge.
- **Client:** Expo (iOS, Android and Web from one codebase), see [apps/mobile/README.md](apps/mobile/README.md).

## Architecture

```
 iOS / Android / Web (Expo)
          │ HTTP/JSON  POST /billsplit.v1.<Service>/<Method>
          ▼
 ┌──────────────────┐  JWT, rate limit, CORS, request-id, request body limit
 │     gateway      │  grpc-gateway → gRPC; passes x-user-id to backends
 └──┬─────┬─────┬───┴──┐
    │gRPC │     │      │
  auth  social split  finance        ← each with its own Postgres schema
    ▲     ▲ │ ▲  │ ▲     ▲ │
    └─────┴─┘ │  │ └─────┘ │          internal gRPC: UserDirectory, GroupDirectory, SplitInternal
              │  ▼ Kafka   ▼
              │ receipt.uploaded ──► ocr-worker ──► ocr (Python, RapidOCR)
              └──────── receipt.parsed ◄──┘        └► OCR.space (fallback)
                 receipt.finalized ──► finance (receipt share → personal expense)
                 statement.uploaded ─► finance (statement import)
```

| Service | What it does | Data |
|---|---|---|
| `gateway` | the only public entry point (port 8088) | — |
| `auth` | sign-up, login, JWT, profile and home currency, user directory | `auth` schema |
| `social` | friends, groups, invite links | `social` schema |
| `split` | receipts, claims, split, debts, settlements, balances | `split` schema |
| `finance` | transactions, statements, categories, budgets, goals, dashboard, subscriptions, reminders | `finance` schema |
| `notify` | notification inbox, push via Expo, devices | `notify` schema |
| `ocr-worker` | receipt recognition (Kafka consumer): RapidOCR → OCR.space → Claude vision | — |
| `ocr` | Python + RapidOCR (PaddleOCR models on ONNX Runtime) | — |
| `web` | web build of the Expo app (nginx) + `.well-known` for universal links | — |

Shared code lives in `internal/platform`: config, logger (slog), metrics, Redis cache, Kafka, Postgres (pool, per-schema migrations, TxManager), gRPC interceptors, rate limiting, exchange rates.

Each service uses the repository pattern: `repository.go` (interfaces + pgx implementation), `service.go` (business logic), `grpc.go` (transport).

## Running

> Full guide with every command, address, running on a phone and troubleshooting: **[docs/RUNNING.md](docs/RUNNING.md)**.

```bash
docker compose up -d --build              # the whole backend
cd apps/mobile && npm install && npx expo start   # client: w — web, QR — phone
```

| What | Address |
|---|---|
| Web app | http://localhost:8081 |
| API (gateway) | http://localhost:8088 |
| Grafana | http://localhost:3000 (admin/admin), **Billsplit Overview** dashboard |
| Prometheus | http://localhost:9090 |
| Kafka UI | http://localhost:8085 |

Environment variables are described in `.env.example`. The fallback OCR is enabled with an `OCRSPACE_API_KEY` key (free at https://ocr.space/ocrapi).

## API

Every method is called as `POST /billsplit.v1.<Service>/<Method>` with a JSON body. Contracts live in `api/proto/billsplit/v1`.

```bash
curl -s localhost:8088/billsplit.v1.AuthService/Register -d '{"email":"a@b.com","password":"password123","name":"Alice","currency":"USD"}'
curl -s localhost:8088/billsplit.v1.GroupService/ListMyGroups -H "Authorization: Bearer $TOKEN" -d '{}'
```

JSON fields are camelCase, `int64` values (all `*Cents`) come as strings, `bytes` (photos, statements) are base64-encoded.

## How the key parts work

**Receipt recognition.** `ocr-worker` receives `receipt.uploaded` and fetches the photo from `split` over internal gRPC (photos of up to 8 MB are not put into Kafka). Then:

1. **RapidOCR** — our own service, free and unlimited. Text boxes are grouped into rows vertically: "BANANAS … 1.96".
2. A heuristic parser reads the text: UPC codes, quantities like `2 AT 1 FOR`, discounts `1.00-`, SUBTOTAL/TAX/TOTAL, the date and the store.
3. If the items don't add up to the SUBTOTAL and a key is set, the worker tries **OCR.space** (25,000 requests per month for free). The photo is compressed to 1 MB before sending.
4. If that doesn't help either and `ANTHROPIC_API_KEY` is set, **Claude vision** is called. The default model is `claude-opus-5-5`; it can be changed with `ANTHROPIC_MODEL`. The response is strict JSON following a schema, and a server-side fallback kicks in if the model refuses. This is the paid option, so it comes last.
5. The "cleanest" result among the providers is chosen and sent to `receipt.parsed`. If nothing was recognized, the payer enters items manually (`UpdateItems`) or creates the receipt manually from the start (`CreateReceipt`).

**Multi-currency.** ECB rates come from Frankfurter (free, no key, about 30 currencies):

- Historical rates are cached in Redis for a month, current ones for an hour.
- If the API is unavailable, the last known rate is used.
- A receipt is stored in its own currency. On finalization, shares are converted to the group currency at the rate on the purchase date.
- In finance, transactions are stored in their original currency. The dashboard converts them to the home currency at the end-of-month rate.
- "Who owes whom" across all groups is shown in the home currency.

**Investments.** Deposits are calculated monthly, the way banks do it: interest accrues at rate/12 on the balance, is capitalized once per period, top-ups arrive at the start of the next month, and a partial month is prorated by days (`internal/finance/deposit.go`; the same model is in `apps/mobile/src/lib/invest.ts` for the calculator). Quotes (`internal/platform/market`) come from Yahoo's public chart/search API without a key and are cached in Redis (15 min – 1 h; the last successful response is kept for a day as a fallback). Quotes in pence (`GBp` etc.) are converted to the main currency.

**Real-time.** After committing, the split service publishes an event to Redis pub/sub (`rt:receipt:<id>`, package `internal/platform/realtime`). The gateway serves a WebSocket `GET /v1/realtime/receipts/{id}?access_token=<jwt>` (access is checked by calling `GetReceipt` on behalf of the user), subscribes to all receipts with a single `PSUBSCRIBE` and fans events out to its sockets; presence is stored in a Redis sorted set, so it also works with several gateway replicas. An event tells the client "reload the receipt"; the database remains the source of truth.

**Net worth, forecast, export.** Tables `accounts` and `net_worth_snapshots` (finance migration 00008); a net worth snapshot is written when the screen is opened and by a background job every 6 hours. The forecast (`internal/finance/forecast.go`) takes the average day of the month over the previous 3 months, scales expenses by how the current month is going, and doesn't count the salary twice if it has already arrived. PDFs are built on the server (`internal/finance/report`, go-pdf/fpdf + the DejaVu Sans font for Cyrillic and ₸); CSVs include a BOM so Excel opens Cyrillic correctly.

**Split.** All arithmetic is in cents. An item is divided by `shares`; tax and tip are split proportionally. Leftover cents are distributed with the largest remainder method, so the parts always add up to the total. Debts are simplified with a greedy algorithm: at most n−1 transfers.

**Zero-decimal currencies** (JPY, KRW, ISK…): all amounts are stored in the minor units of their currency (¥1500 = 1500, $15.00 = 1500). Conversion accounts for the difference in decimals (`fx.Apply`), and `ListCurrencies` returns `minorUnits`.

**Transactional outbox.** Events are written to the `outbox` table in the same transaction as the data. A relay moves them to Kafka (`FOR UPDATE SKIP LOCKED`, safe with several replicas). If Kafka is unavailable, events wait in the table instead of being lost.

**Security**
- **Service token:** every internal gRPC call carries `x-internal-token`. Without it, backends answer `Unauthenticated` even inside the docker network (verified).
- **A separate Postgres role per service** (`deploy/postgres/init.sql`): each role owns only its own schema, other schemas and `public` are inaccessible, and there is no permission to create schemas (verified: `permission denied for schema auth`).
- **Single-use refresh tokens:** every Refresh issues a new one (stored in Redis). Presenting an old token again is treated as theft and revokes all of the user's sessions. Logout revokes the token.
- **Rate limiting in Redis** (a token bucket in Lua) is shared by all gateway replicas. If Redis is unavailable, a local limiter takes over.
- **JWT** is verified only at the gateway. Backends receive `x-user-id` in metadata. The gateway doesn't forward client headers, so a user can't be spoofed (verified e2e).
- **Rate limit** — a token bucket per IP. Register/Login/Refresh have a separate strict limit: 5 attempts, then 429.
- **Passwords and login:** bcrypt; login for a non-existent email takes the same time as for an existing one (registered addresses can't be enumerated).
- **Invite links:** 128-bit random tokens. Lifetime and usage limit are checked under `SELECT … FOR UPDATE`.
- **Defensive limits:**
  - request body and gRPC message size limits;
  - timeouts at every level;
  - panic recovery;
  - image type is checked by content;
  - internal errors are not exposed to clients.
- **Only the gateway** is exposed; all other services are reachable only inside the docker network.

**Graceful shutdown** (`internal/platform/lifecycle`). Shutdown order on SIGTERM:
1. readiness starts returning 503;
2. a 2-second drain while the service still accepts requests;
3. in-flight HTTP and gRPC requests finish;
4. Kafka consumers finish processing the message they took and commit it (the rest arrive after the restart without going to the DLQ);
5. the outbox flushes pending events;
6. connections are closed.

Everything is bounded by `SHUTDOWN_TIMEOUT` (25 seconds). A second signal forces the process to exit.

**Reliability.**
- A receipt can't be finalized twice: the status transition is guarded by `WHERE status = PARSED`.
- Kafka: at-least-once delivery, all handlers are idempotent, 3 retries, then the DLQ (`<topic>.dlq`).
- gRPC clients retry on `UNAVAILABLE`.
- If split is unavailable, the dashboard is built without the debts section.

## Development

```bash
make tools proto   # protoc-gen-go, -go-grpc, -grpc-gateway and code generation
make test          # unit tests
make test-integration  # integration tests against real Postgres/Redis (testcontainers, requires Docker)
make up / make down / make logs
```

CI (`.github/workflows/ci.yml`): `go vet`, unit and integration tests, a check that generated proto code is up to date, `tsc` + `eslint` + web build of the frontend, Docker image builds.
