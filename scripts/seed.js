// Seeds demo data. Idempotent: clears every service schema and reinserts.
// This setup script is the only code allowed to write into several schemas; the
// running services never do. Each row is inserted into the schema that owns it.
const bcrypt = require('bcryptjs');
const { Client } = require('pg');
const config = require('../shared/config');
require('../shared/db'); // registers numeric/date type parsers

const VENDORS = [
  {
    name: 'Kusina ni Aling Nena',
    emoji: '🍲',
    description: 'Home-style Filipino rice meals, cooked fresh every morning.',
    isOpen: true,
    items: [
      ['Chicken Adobo Rice Meal', 65, 5, 30],
      ['Pork Sinigang Rice Meal', 75, 6, 20],
      ['Tapsilog', 80, 7, 25],
      ['Pancit Canton', 50, 4, 2], // low stock for the race-condition demo
      ['Extra Rice', 15, 1, 100],
    ],
  },
  {
    name: "Kuya's Snack Corner",
    emoji: '🥤',
    description: 'Merienda, cold drinks and halo-halo between classes.',
    isOpen: true,
    items: [
      ['Turon', 20, 3, 40],
      ['Banana Cue', 20, 3, 40],
      ['Siomai (4 pcs)', 35, 4, 50],
      ['Iced Tea', 25, 1, 60],
      ['Halo-Halo', 55, 5, 15],
    ],
  },
  {
    name: 'Café Kape',
    emoji: '☕',
    description: 'Brewed coffee and pastries. Closed for the day.',
    isOpen: false,
    items: [
      ['Brewed Barako Coffee', 40, 3, 30],
      ['Iced Spanish Latte', 85, 4, 20],
      ['Ensaymada', 35, 1, 15],
    ],
  },
];

const USERS = [
  { name: 'Canteen Admin', email: 'admin@canteen.test', password: 'admin123', role: 'admin' },
  { name: 'Aling Nena', email: 'nena@canteen.test', password: 'vendor123', role: 'vendor', vendor: 0 },
  { name: 'Kuya Ben', email: 'kuya@canteen.test', password: 'vendor123', role: 'vendor', vendor: 1 },
  { name: 'Juan dela Cruz', email: 'juan@canteen.test', password: 'student123', role: 'student' },
  { name: 'Maria Santos', email: 'maria@canteen.test', password: 'student123', role: 'student', strikes: 2 },
];

// Past orders from earlier today: [student email, vendor index, [[item name, qty]], final status]
const PAST_ORDERS = [
  ['juan@canteen.test', 0, [['Chicken Adobo Rice Meal', 1], ['Extra Rice', 1]], 'CLAIMED'],
  ['maria@canteen.test', 1, [['Turon', 2], ['Iced Tea', 1]], 'CLAIMED'],
  ['maria@canteen.test', 0, [['Tapsilog', 1]], 'CLAIMED'],
  ['juan@canteen.test', 1, [['Siomai (4 pcs)', 1], ['Iced Tea', 1]], 'CLAIMED'],
  ['juan@canteen.test', 0, [['Pork Sinigang Rice Meal', 1]], 'CLAIMED'],
  ['maria@canteen.test', 0, [['Chicken Adobo Rice Meal', 1]], 'UNCLAIMED'],
  ['juan@canteen.test', 1, [['Halo-Halo', 1]], 'CLAIMED'],
  ['maria@canteen.test', 0, [['Pork Sinigang Rice Meal', 1]], 'CANCELLED'],
  ['juan@canteen.test', 0, [['Tapsilog', 1], ['Extra Rice', 1]], 'CLAIMED'],
  ['maria@canteen.test', 1, [['Banana Cue', 2]], 'CLAIMED'],
  ['juan@canteen.test', 0, [['Chicken Adobo Rice Meal', 2]], 'CLAIMED'],
  // Counter sales rung up on the TindaPOS client (no student, no queue ticket).
  [null, 1, [['Turon', 3], ['Iced Tea', 1]], 'WALKIN', 'CASH'],
  [null, 0, [['Pork Sinigang Rice Meal', 1], ['Extra Rice', 1]], 'WALKIN', 'GCASH'],
  [null, 1, [['Siomai (4 pcs)', 2]], 'WALKIN', 'CASH'],
];

const MIN = 60 * 1000;

function manilaMidnight(now) {
  const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  return new Date(`${ymd}T00:00:00+08:00`);
}

async function main() {
  const db = new Client({ connectionString: config.DATABASE_URL });
  await db.connect();
  try {
    await db.query('BEGIN');
    await db.query(`TRUNCATE auth.users, menu.items, menu.vendors, orders.order_items, orders.orders,
                    queue.tickets, queue.counters, notify.notifications RESTART IDENTITY CASCADE`);

    // menu schema
    const vendorRows = [];
    const itemsByName = new Map();
    for (const v of VENDORS) {
      const { rows } = await db.query(
        'INSERT INTO menu.vendors (name, description, emoji, is_open) VALUES ($1, $2, $3, $4) RETURNING id, name',
        [v.name, v.description, v.emoji, v.isOpen]
      );
      vendorRows.push(rows[0]);
      for (const [name, price, prep, stock] of v.items) {
        const { rows: ir } = await db.query(
          'INSERT INTO menu.items (vendor_id, name, price, prep_minutes, stock) VALUES ($1, $2, $3, $4, $5) RETURNING id',
          [rows[0].id, name, price, prep, stock]
        );
        itemsByName.set(name, { id: ir[0].id, name, price, prep });
      }
    }

    // auth schema
    const usersByEmail = new Map();
    for (const u of USERS) {
      const hash = await bcrypt.hash(u.password, 10);
      const vendorId = u.vendor !== undefined ? vendorRows[u.vendor].id : null;
      const { rows } = await db.query(
        `INSERT INTO auth.users (name, email, password_hash, role, vendor_id, strikes)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, name`,
        [u.name, u.email, hash, u.role, vendorId, u.strikes || 0]
      );
      usersByEmail.set(u.email, rows[0]);
    }

    // orders + queue schemas: spread past orders over earlier today (Manila time)
    const now = new Date();
    const end = new Date(now.getTime() - 20 * MIN);
    const start = new Date(Math.max(manilaMidnight(now).getTime() + 30 * MIN, now.getTime() - 6 * 60 * MIN));
    const span = Math.max(end - start, PAST_ORDERS.length * MIN);
    const counters = new Map();
    const serviceDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(now);

    for (let i = 0; i < PAST_ORDERS.length; i++) {
      const [email, vIdx, lines, kind, payment] = PAST_ORDERS[i];
      const walkIn = kind === 'WALKIN';
      const status = walkIn ? 'CLAIMED' : kind;
      const student = walkIn ? { id: null, name: 'Walk-in customer' } : usersByEmail.get(email);
      const vendor = vendorRows[vIdx];
      const items = lines.map(([name, qty]) => ({ ...itemsByName.get(name), qty }));
      const total = items.reduce((s, it) => s + it.price * it.qty, 0);
      const prep = walkIn ? 0 : Math.max(...items.map((it) => it.prep));
      let queueNumber = null;
      if (!walkIn) {
        queueNumber = (counters.get(vendor.id) || 0) + 1;
        counters.set(vendor.id, queueNumber);
      }

      const placed = new Date(start.getTime() + Math.round((span * i) / PAST_ORDERS.length) + ((i * 7) % 5) * MIN);
      const at = (m) => new Date(placed.getTime() + m * MIN);
      const t = { accepted: null, preparing: null, ready: null, claimed: null, cancelled: null, unclaimed: null };
      if (walkIn) {
        t.accepted = placed;
        t.claimed = placed;
      } else if (status === 'CANCELLED') {
        t.cancelled = at(1);
      } else {
        const extra = (i * 3) % 4; // some variation in actual cook time
        t.accepted = at(1);
        t.preparing = at(2);
        t.ready = at(2 + prep + extra);
        if (status === 'CLAIMED') t.claimed = at(2 + prep + extra + 1 + (i % 3));
        if (status === 'UNCLAIMED') t.unclaimed = at(2 + prep + extra + config.UNCLAIMED_AFTER_MINUTES + 0.5);
      }

      const { rows } = await db.query(
        `INSERT INTO orders.orders (student_id, student_name, vendor_id, vendor_name, status, total, queue_number,
            prep_minutes, cancel_reason, placed_at, accepted_at, preparing_at, ready_at, claimed_at, cancelled_at, unclaimed_at,
            channel, payment_method)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING id`,
        [student.id, student.name, vendor.id, vendor.name, status, total, queueNumber, prep,
          status === 'CANCELLED' ? 'Cancelled by student' : null,
          placed, t.accepted, t.preparing, t.ready, t.claimed, t.cancelled, t.unclaimed,
          walkIn ? 'WALKIN' : 'PREORDER', walkIn ? payment : status === 'CLAIMED' ? 'CASH' : null]
      );
      for (const it of items) {
        await db.query('INSERT INTO orders.order_items (order_id, item_id, name, price, qty) VALUES ($1,$2,$3,$4,$5)', [
          rows[0].id, it.id, it.name, it.price, it.qty,
        ]);
      }
      if (!walkIn) {
        await db.query(
          `INSERT INTO queue.tickets (order_id, vendor_id, service_date, queue_number, prep_minutes, status, created_at)
           VALUES ($1, $2, $3, $4, $5, 'DONE', $6)`,
          [rows[0].id, vendor.id, serviceDate, queueNumber, prep, placed]
        );
      }
    }
    for (const [vendorId, last] of counters) {
      await db.query('INSERT INTO queue.counters (vendor_id, service_date, last_number) VALUES ($1, $2, $3)', [vendorId, serviceDate, last]);
    }

    await db.query('COMMIT');
    console.log(`Seeded ${vendorRows.length} vendors, ${itemsByName.size} items, ${USERS.length} users, ${PAST_ORDERS.length} past orders for ${serviceDate}.`);
    console.log('Logins: admin@canteen.test/admin123, nena@ & kuya@canteen.test/vendor123, juan@ & maria@canteen.test/student123');
  } catch (err) {
    await db.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    await db.end();
  }
}

main().catch((err) => {
  console.error('Seed failed:', err.message);
  if (/relation .* does not exist/.test(err.message)) console.error('Run "npm run db:setup" first.');
  process.exit(1);
});
