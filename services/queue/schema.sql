-- Queue service owns the "queue" schema only.
CREATE SCHEMA IF NOT EXISTS queue;

-- One counter per vendor per day; bumped with an atomic upsert.
CREATE TABLE IF NOT EXISTS queue.counters (
  vendor_id    int NOT NULL,
  service_date date NOT NULL,
  last_number  int NOT NULL DEFAULT 0,
  PRIMARY KEY (vendor_id, service_date)
);

CREATE TABLE IF NOT EXISTS queue.tickets (
  id           serial PRIMARY KEY,
  order_id     int NOT NULL UNIQUE,
  vendor_id    int NOT NULL,
  service_date date NOT NULL,
  queue_number int NOT NULL,
  prep_minutes int NOT NULL DEFAULT 0,
  status       text NOT NULL DEFAULT 'WAITING' CHECK (status IN ('WAITING', 'PREPARING', 'READY', 'DONE')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (vendor_id, service_date, queue_number)
);
