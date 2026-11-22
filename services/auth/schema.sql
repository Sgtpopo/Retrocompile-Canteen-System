-- Auth service owns the "auth" schema only.
CREATE SCHEMA IF NOT EXISTS auth;

CREATE TABLE IF NOT EXISTS auth.users (
  id            serial PRIMARY KEY,
  name          text NOT NULL,
  email         text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  role          text NOT NULL CHECK (role IN ('student', 'vendor', 'admin')),
  vendor_id     int NULL,              -- id from menu.vendors; NOT a foreign key (other schema)
  strikes       int NOT NULL DEFAULT 0 CHECK (strikes >= 0),
  blocked_until timestamptz NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
