# Pila: Campus Canteen Pre-Order and Queue Management System

**INTE 301 (Systems Integration and Architecture) · Group RetroCompile · Proof of Concept**

Pila ("queue" in Filipino) lets students order from campus canteen stalls before their break, get a daily queue number with a live ETA, and pay and claim at the counter when their food is ready. Vendors manage a live order board, stock and open/closed state, and admins monitor system health, users and reports. The system is built from **six independent RESTful APIs** (Auth, Vendor & Menu, Order, Queue, Notification, Reporting). Each one owns its own PostgreSQL schema and documents itself with OpenAPI. They cooperate **only over HTTP**, behind a small gateway that also serves the web frontend.

---

## Architecture

```mermaid
flowchart LR
    B["Browser<br/>student · vendor · admin pages"] -->|"HTTP + SSE<br/>JWT"| G["Gateway :3000<br/>static web + /api/* proxy<br/>/api/health"]

    G --> AU["Auth API :4001"]
    G --> MN["Vendor & Menu API :4002"]
    G --> OR["Order API :4003"]
    G --> QU["Queue API :4004"]
    G --> NT["Notification API :4005<br/>(Server-Sent Events)"]
    G --> RP["Reporting API :4006<br/>(no tables)"]

    OR -- "1. block status / strike" --> AU
    OR -- "2. reserve / release stock" --> MN
    OR -- "3. ticket + ETA" --> QU
    OR -- "4. notify (soft-fail)" --> NT
    RP -- "orders" --> OR
    RP -- "items" --> MN
    AU -- "create stall<br/>(new vendor account)" --> MN

    subgraph PG["PostgreSQL · database canteen"]
      S1[(auth)]
      S2[(menu)]
      S3[(orders)]
      S4[(queue)]
      S5[(notify)]
    end
    AU --- S1
    MN --- S2
    OR --- S3
    QU --- S4
    NT --- S5
```

Plain-text version:

```
                 Browser (student / vendor / admin)
                         │  HTTP + SSE, JWT
                         ▼
               ┌───────────────────┐
               │  Gateway  :3000   │  serves the web app, proxies /api/<svc>/*, /api/health
               └───────────────────┘
     ┌──────────┬──────────┼──────────┬──────────┬──────────┐
     ▼          ▼          ▼          ▼          ▼          ▼
  Auth:4001  Menu:4002  Order:4003  Queue:4004  Notify:4005  Report:4006
     │          │        │  │  │  │      │          │          │ (no tables)
     │          │◄───────┘  │  │  └──────┼─────────►│          │
     │◄─────────┼───────────┘  └────────►│          │          │
     │          │   Order → Auth, Menu, Queue, Notification     │
     │          │◄──────────── Reporting → Menu, Order ─────────┘
     └─────────►│   Auth → Menu (create the stall for a new vendor account)
     ▼          ▼          ▼          ▼          ▼
  [auth]     [menu]    [orders]    [queue]    [notify]     ← one PostgreSQL DB "canteen", five schemas
```

| Process | Port | Gateway prefix | Schema |
|---|---|---|---|
| Gateway + frontend | 3000 | | |
| Auth API | 4001 | `/api/auth` | `auth` |
| Vendor & Menu API | 4002 | `/api/menu` | `menu` |
| Order API | 4003 | `/api/orders` | `orders` |
| Queue API | 4004 | `/api/queue` | `queue` |
| Notification API | 4005 | `/api/notify` | `notify` |
| Reporting API | 4006 | `/api/reports` | none |

Swagger UI for each API: `http://localhost:400X/docs` (linked from each service card on the admin **System health** page).

**Stack:** Node.js 20+ and Express, PostgreSQL via `pg` (raw SQL, no ORM), JWT (`jsonwebtoken`) and `bcryptjs`, `swagger-ui-express`, `http-proxy-middleware`, `concurrently`, `dotenv`. The frontend is React + Vite in `frontend/`; the gateway serves its build (`frontend/dist`) and falls back to the original plain-HTML pages in `web/` if it hasn't been built. No CDN, so it works offline. TindaPOS (`pos/`) stays plain HTML and JavaScript.

---

## Setup and run

**Requirements:** Node.js 20 or newer, PostgreSQL 13 or newer running on `localhost:5432`. Works on Windows, Linux and macOS (all scripts are Node, so there are no bash scripts and no Docker).

1. **PostgreSQL user.** `DATABASE_URL` must match a real login. Use the default `postgres` superuser with your password, or create a dedicated one in `psql`:
   ```sql
   CREATE ROLE canteen LOGIN PASSWORD 'canteen' CREATEDB;
   ```
   You don't need to create the `canteen` database yourself; `db:setup` does it.
2. **Config.** Copy `.env.example` to `.env` and set `DATABASE_URL`, for example
   `postgres://postgres:YOUR_PASSWORD@localhost:5432/canteen`. Change `JWT_SECRET` and `SERVICE_KEY` to any random strings.
3. **Install and run:**
   ```bash
   npm install
   npm run db:setup     # creates database "canteen" + the five schemas and tables
   npm run seed         # demo accounts, stalls, menus, and earlier orders for today
   npm --prefix frontend install && npm --prefix frontend run build   # React app served by the gateway
   npm start            # gateway + six APIs in one terminal (colored, named output)
   ```
   Skip the frontend build and the gateway serves the older `web/` pages instead. Re-run the build after pulling frontend changes.
4. Open **http://localhost:3000**.

| Script | What it does |
|---|---|
| `npm run db:setup` | Create the database if missing, then the schemas and tables (safe to re-run) |
| `npm run db:reset` | Drop and recreate all five schemas |
| `npm run seed` | Clear and re-insert the demo data (idempotent) |
| `npm start` | Run all 7 processes with `concurrently` |
| `npm run demo` | `db:reset` + `seed` + `start`, a clean slate before presenting |
| `npm run smoke` | End-to-end acceptance test over real HTTP (see below) |
| `npm run pos` | Start **TindaPOS**, the separate point-of-sale app, on http://localhost:5050 (see below) |
| `npm run stop-service -- notify` | Stop one service by port (for the fault-tolerance demo) |
| `npm run service -- notify` | Start one service on its own (to bring it back after stopping it) |

### Smoke test

`npm run smoke` runs the acceptance checklist with real HTTP calls through the gateway, including live SSE events.

- If the system is **not running**, it starts all 7 processes itself and runs **every** check. That includes stopping and restarting the Notification and Queue services to prove fault tolerance, and checking the Order service's integration logs. Then it shuts everything down.
- If `npm start` is **already running**, it skips the fault-tolerance checks and runs the rest.

It adds test orders to today's data, so run `npm run demo` (or `db:reset` + `seed`) before presenting.

---

## TindaPOS: a separate app built on our APIs

`pos/` is a **separate application**: a counter point-of-sale system for any stall already in the database. It is the proof that our APIs are a real integration surface, not modules wired together inside one program.

- **No shared code and no database.** It has its own `package.json`, has zero npm dependencies, and loads nothing from `shared/` or `services/`. The only thing it knows about our system is one URL (`CANTEEN_API_URL`, default `http://localhost:3000`). The smoke test checks this.
- **Its own process and port** (5050). Its small Node server serves the POS screen and forwards `/api/*` to our gateway, adding the header `X-Client: TindaPOS/1.0`. The gateway logs every request from it, e.g. `TindaPOS/1.0 -> POST /api/orders/walk-in => Order API 201`.
- **Everything comes from our APIs:**

| POS feature | API used |
|---|---|
| Cashier login (stall accounts only) | Auth `POST /login` |
| Store name, open/closed toggle | Vendor & Menu `GET /vendors`, `PATCH /vendors/:id` |
| Item buttons with live stock | Vendor & Menu `GET /vendors/:id/items` |
| Ring up a walk-in sale (cash or GCash, change, receipt) | Order `POST /walk-in` → Menu reserves stock |
| Pickup: collect payment for a READY pre-order | Order `GET /vendor`, `PATCH /:id/status` (CLAIMED + payment method) |
| Live feed of new pre-orders | Notification `GET /stream` (SSE) |
| Today's reading (pre-order vs counter sales, cash vs GCash) | Reporting `GET /summary` + Order `GET /vendor` |
| Status bar with the six services | Gateway `GET /api/health` |

**Run it:** start the system (`npm start`), then in a second terminal run `npm run pos` (or `cd pos && npm start`). Open http://localhost:5050 and log in as `kuya@canteen.test` / `vendor123`. To point it at another machine running the system, set `CANTEEN_API_URL=http://<that-ip>:3000`.

**What we added to the system for it:** one new public endpoint, `POST /orders/walk-in` (stall accounts only, documented in the Order API's Swagger). A counter sale uses the **same atomic stock reservation** as a student pre-order, so the POS and the student app can't oversell the same Turon. The sale is saved as `CLAIMED` with `channel = WALKIN`, gets no queue ticket, and shows up in the Reporting API as `walkInSales`. Walk-ins are left out of the no-show (unclaimed) rate.

---

## Demo accounts

| Role | Email | Password | Notes |
|---|---|---|---|
| Admin | `admin@canteen.test` | `admin123` | Canteen office |
| Vendor | `nena@canteen.test` | `vendor123` | Kusina ni Aling Nena 🍲 |
| Vendor | `kuya@canteen.test` | `vendor123` | Kuya's Snack Corner 🥤 |
| Student | `juan@canteen.test` | `student123` | |
| Student | `maria@canteen.test` | `student123` | Starts with 2 strikes; one more no-show blocks her |

Café Kape ☕ is seeded **closed** to show the closed-vendor state. Pancit Canton starts with **stock 2** for the race-condition demo. Eleven orders from earlier today (claimed, one unclaimed, one cancelled) are seeded so the reports aren't empty.

---

## Design Decisions

**Shared database vs real integration.** There is one PostgreSQL database (`canteen`) with **one schema per service**: `auth`, `menu`, `orders`, `queue`, `notify`. Reporting has no tables. **A service only queries its own schema.** Anything owned by another service is fetched over HTTP from that service's API, even where a SQL join would be easier. For example, `auth.users.vendor_id` and `orders.order_items.item_id` are plain integers, not foreign keys across schemas. Service-to-service calls go to `/internal/*` endpoints protected by the `X-Service-Key` header. Public endpoints use the user's JWT. Every inter-service call has a 3-second timeout.

**Queue logic.**
- There is one queue per vendor per day, and numbers restart at 1 every day (Asia/Manila date).
- Numbers come from an atomic upsert on `queue.counters` (`INSERT … ON CONFLICT DO UPDATE … RETURNING`), so two orders can never get the same number.
- Order prep time is the largest `prep_minutes` among its items, because items cook in parallel.
- ETA is the sum of prep times of the vendor's tickets ahead that are still WAITING or PREPARING, plus this order's own prep time. It is recomputed on every read.
- Status lifecycle: `PLACED → ACCEPTED → PREPARING → READY → CLAIMED`, `PLACED → CANCELLED` (student cancel or vendor reject with a reason; stock is released), and `READY → UNCLAIMED` (automatic). Any other transition returns **409**.

**Payment and no-shows.**
- There is no online payment. Students pay at the counter and the vendor marks the order *Claimed & paid*.
- A background job in the Order service runs every 30 s. Orders `READY` for longer than `UNCLAIMED_AFTER_MINUTES` (2 for the demo, 15 in production) become `UNCLAIMED`, and the job adds a strike through the Auth API.
- At `STRIKE_LIMIT` (3) strikes the student is blocked from ordering for `BLOCK_DAYS` (7) days. Blocked students can still log in and browse. Admins can unblock, which also resets strikes.

**Notifications.** Notifications are in-app only, over **Server-Sent Events**. They are saved to the database and also pushed live. `EventSource` can't send headers, so the stream takes the JWT as `?token=`. There is no SMS or email, to avoid cost.

**Auth across APIs.** Auth issues an HS256 JWT (8 h) with `sub`, `role`, `name` and `vendorId`. **Every service verifies the token on its own** with the shared secret and doesn't call Auth per request. Services only call Auth's internal endpoints for data that changes: block status and strikes. Auth itself calls Menu once, when an admin creates a vendor account (`POST /auth/users`): Menu creates the stall (closed) and Auth saves the vendor user linked to it.

**Reporting.** Reporting owns no data. Per request it calls Order `/internal/orders` and Menu `/internal/items`, then computes sales per vendor, top 5 items, average wait (`ready_at − placed_at`), orders per hour, and unclaimed rate. Grouping by date and hour uses Asia/Manila time. Vendors see only their own stall and admins see all stalls.

**Edge cases.**
- *Last serving race:* one transaction runs `UPDATE … SET stock = stock − qty WHERE stock >= qty AND is_available` for every item. Any failure rolls back everything and returns 409 naming the item. Items are locked in id order so concurrent orders can't deadlock.
- *Sold out mid-rush:* vendor toggles *Available* off or sets stock to 0, and new orders get 409. Existing orders continue.
- *Vendor closed:* reservation fails with `409 "Vendor is closed"`.
- *Notification down:* the order still succeeds and a warning is logged. Non-critical services fail softly.
- *New vendor account fails halfway:* if Auth can't save the user after Menu created the stall (for example a duplicate email), Auth asks Menu to delete that stall again, so no empty stall is left behind. Menu only deletes a stall that has no items yet.
- *Menu or Queue down:* placing an order returns **503** with a clear message. If Queue fails after stock was reserved, the order is deleted and the stock is released first, so nothing is lost.

**Choices we made that the spec left open.**
- The UI shows queue numbers as `#12`. Vendor notifications say `#Q-12`.
- "Best-selling" items and sales count **claimed** orders only. Peak hours count every non-cancelled order.
- A student can view a closed stall's menu and even try to order. The API refuses with "Vendor is closed", which makes that rule visible in the demo.
- Added `POST /notify/read-all` so opening the bell marks everything read in one call.
- Added `GET /openapi.json` on every service, next to `/docs`.
- `scripts/seed.js` is the only code that writes to several schemas (setup tooling, not a running service). It writes each row into the schema that owns it.
- `shared/service.js` and `shared/time.js` were added next to the planned shared helpers for the common Express bootstrap and Manila date math.
- Swagger pages are opened on the service ports directly, not through the gateway.

---

## Demo Script (about 7 minutes)

**Before presenting:** run `npm run demo`. Open three browser windows side by side: **Student (Juan)**, **Vendor (Aling Nena)**, **Admin**. Keep the terminal visible.

1. **Architecture (1 min).** Show the admin **System health** panel with six green services, then click **API documentation** on any service card to open its Swagger page. "Six independent APIs, each owns its own schema, and they only talk over HTTP."
2. **Happy path (2 min).** Juan picks *Kusina ni Aling Nena* and adds Chicken Adobo + Extra Rice, then places the order. His queue ticket and ETA appear. Point at the terminal: the `[order]` lines show `-> AUTH`, `-> MENU`, `-> QUEUE`, `-> NOTIFY`. The order pops onto Aling Nena's board without a refresh. She clicks **Accept → Start preparing → Mark ready**, and Juan gets a live toast. She clicks **Claimed & paid**, and today's sales go up.
3. **Race condition (1 min).** Open a private window as Maria. Juan and Maria each put **2× Pancit Canton** (stock 2) in the tray and click Place order at nearly the same time. One gets a queue number and the other gets "Pancit Canton is out of stock".
4. **Closed vendor (15 s).** Juan opens *Café Kape* (greyed out, "Closed"), adds something and tries to order. He gets "Vendor is closed".
5. **No-show policy (1.5 min).** Maria orders from Kuya's Snack Corner. In another private window log in as `kuya@canteen.test` and move it to **Ready**. Wait about 2–2.5 minutes (talk through the reports meanwhile). The order becomes **UNCLAIMED**, Maria gets a strike notification, and her banner shows she is blocked. Her next order gets a 403. In Admin → Users, click **Unblock**, and she can order again.
6. **Fault tolerance (1 min).** In a second terminal run `npm run stop-service -- notify`. The health panel turns red within 5 s, and Juan can still place an order (the terminal shows `!! NOTIFY failed … continuing`). "Non-critical services fail softly." Optional: `npm run stop-service -- queue` makes ordering return a clear 503 with no stock lost. Bring services back with `npm run service -- notify` (or `queue`).
7. **A separate app on the same APIs (1 min, optional).** In a second terminal run `npm run pos` and open http://localhost:5050 as Kuya. Ring up 2 Turon for cash. Point out that the stock drops in Juan's student app, the sale appears in the admin reports as a counter sale, and the gateway log shows `TindaPOS/1.0 -> POST /api/orders/walk-in`. "Another team could build this without touching our code. They only need our API docs and a URL."
8. **Reports (30 s).** Admin → Reports shows sales per stall, top items, average wait, orders per hour and unclaimed rate, all computed live by the Reporting API from the Order and Menu APIs.

---

## Future work

- Pickup time slots (orders are ASAP only in this PoC)
- Online payment (GCash / Maya)
- SMS and email notifications
- Ratings and reviews
- Mobile app
- Food photo uploads (emoji are used instead)
- Run each service with its own database user that can only access its own schema
- Retry or outbox for strikes and ticket syncs when Auth or Queue is briefly down
