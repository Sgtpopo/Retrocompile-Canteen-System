-- Vendor & Menu service owns the "menu" schema only.
CREATE SCHEMA IF NOT EXISTS menu;

CREATE TABLE IF NOT EXISTS menu.vendors (
  id          serial PRIMARY KEY,
  name        text NOT NULL,
  description text,
  emoji       text,
  is_open     boolean NOT NULL DEFAULT true
);

CREATE TABLE IF NOT EXISTS menu.items (
  id           serial PRIMARY KEY,
  vendor_id    int NOT NULL REFERENCES menu.vendors(id) ON DELETE CASCADE,
  name         text NOT NULL,
  price        numeric(8,2) NOT NULL CHECK (price >= 0),
  prep_minutes int NOT NULL DEFAULT 5 CHECK (prep_minutes >= 0),
  stock        int NOT NULL DEFAULT 0 CHECK (stock >= 0),
  is_available boolean NOT NULL DEFAULT true
);

CREATE INDEX IF NOT EXISTS items_vendor_idx ON menu.items (vendor_id);
