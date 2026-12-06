# Pila frontend (React + Vite)

Student, vendor and admin screens for the Pila canteen system, built from the finalized design (`Design_for_SIA.pdf`).
TindaPOS is **not** part of this app: it stays a separate zero-dependency app in `pos/`.

## Run it

```bash
# repo root: backend as usual
npm start                 # gateway :3000 + the six APIs

# in frontend/
npm install
npm run dev               # http://localhost:5173, /api is proxied to the gateway
```

## Ship it through the gateway

```bash
cd frontend && npm run build
```

`gateway/index.js` serves `frontend/dist` when it exists (with a fallback to `index.html` for client-side routes),
and falls back to the old `web/` placeholder when it doesn't. Open http://localhost:3000.

## Layout

| Path | What |
|---|---|
| `src/styles/tokens.css` | All colors, radii and fonts. Re-check against Figma and change values here only |
| `src/api.js` | Fetch wrapper + one object per service (`Auth`, `Menu`, `Orders`, `Queue`, `Notify`, `Reports`, `Gateway`) |
| `src/auth.jsx` | Session + role helpers; 401 signs you out |
| `src/notifications.jsx` | One `EventSource` per session; exposes `items`, `unread`, `connected`, `tick` |
| `src/hooks.js` | `useLive(fetcher)`: loads, then refreshes on a timer and on every live event (still correct if Notification is down) |
| `src/cart.jsx` | One-stall-per-tray cart |
| `src/pages/student/*` | Home, Stall (menu + tray), Orders, OrderDetail (ticket + progress), Alerts |
| `src/pages/vendor/*` | Live queue board, Menu & stock |
| `src/pages/admin/*` | System health, Reports, Users |

## Not in the Figma yet (built provisionally, marked `PROVISIONAL` in code)

Sign-in/register, My orders list, Alerts tab, Cancel order, Reject-with-reason dialog, Add/Edit item dialog,
user View dialog, cancelled/unclaimed order states, account menu / sign out.

## Blocked on backend

- **Create vendor account** (admin Users): button is disabled. Auth `/register` only creates students; needs an admin-only endpoint that creates a vendor and links a stall.
- **Item categories** ("Main dish", "Side", "Snack"): `menu.items` has no category column, so the menu shows price and stock/prep time instead.
