-- Order service owns the "orders" schema only.
CREATE SCHEMA IF NOT EXISTS orders;

CREATE TABLE IF NOT EXISTS orders.orders (
  id            serial PRIMARY KEY,
  student_id    int NULL,             -- NULL for walk-in counter sales
  student_name  text NOT NULL,
  vendor_id     int NOT NULL,
  vendor_name   text NOT NULL,
  status        text NOT NULL DEFAULT 'PLACED'
                CHECK (status IN ('PLACED', 'ACCEPTED', 'PREPARING', 'READY', 'CLAIMED', 'CANCELLED', 'UNCLAIMED')),
  total         numeric(8,2) NOT NULL DEFAULT 0,
  queue_number  int,
  prep_minutes  int NOT NULL DEFAULT 0,
  note          text,
  cancel_reason text,
  placed_at     timestamptz NOT NULL DEFAULT now(),
  accepted_at   timestamptz,
  preparing_at  timestamptz,
  ready_at      timestamptz,
  claimed_at    timestamptz,
  cancelled_at  timestamptz,
  unclaimed_at  timestamptz
);

-- Counter sales from POS clients (added after v1; ALTERs keep older databases in sync).
ALTER TABLE orders.orders ALTER COLUMN student_id DROP NOT NULL;
ALTER TABLE orders.orders ADD COLUMN IF NOT EXISTS channel text NOT NULL DEFAULT 'PREORDER'
  CHECK (channel IN ('PREORDER', 'WALKIN'));
ALTER TABLE orders.orders ADD COLUMN IF NOT EXISTS payment_method text NULL
  CHECK (payment_method IN ('CASH', 'GCASH'));

CREATE TABLE IF NOT EXISTS orders.order_items (
  id       serial PRIMARY KEY,
  order_id int NOT NULL REFERENCES orders.orders(id) ON DELETE CASCADE,
  item_id  int NOT NULL,             -- menu.items id; snapshot, not a foreign key
  name     text NOT NULL,            -- snapshot at order time
  price    numeric(8,2) NOT NULL,    -- snapshot at order time
  qty      int NOT NULL CHECK (qty > 0)
);

CREATE INDEX IF NOT EXISTS orders_student_idx ON orders.orders (student_id);
CREATE INDEX IF NOT EXISTS orders_vendor_placed_idx ON orders.orders (vendor_id, placed_at);
CREATE INDEX IF NOT EXISTS orders_status_idx ON orders.orders (status);
CREATE INDEX IF NOT EXISTS order_items_order_idx ON orders.order_items (order_id);
