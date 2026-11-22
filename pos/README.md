# TindaPOS

A counter point-of-sale app for canteen stalls, built as a **separate client** of the Pila canteen system's public REST APIs. It has no database, no npm dependencies, and no code shared with the system. It only knows the system's URL.

```bash
# the canteen system must be running first (npm start in the project root)
node server.js                                   # http://localhost:5050
CANTEEN_API_URL=http://192.168.1.20:3000 node server.js   # system on another machine
```

On Windows PowerShell: `$env:CANTEEN_API_URL="http://192.168.1.20:3000"; node server.js`

Log in with a stall account (`kuya@canteen.test` or `nena@canteen.test`, password `vendor123`).

- **Sell:** tap items, take cash or GCash, see the change, print the receipt. Each sale is recorded through `POST /api/orders/walk-in`.
- **Pickup:** students' pre-orders that are READY. Find one by queue number and collect payment, which marks it CLAIMED.
- **Today:** totals from the Reporting API and every paid transaction from the Order API.

`server.js` serves `public/` and forwards `/api/*` to the canteen gateway with the header `X-Client: TindaPOS/1.0`, so the system's logs show which app made each call.
