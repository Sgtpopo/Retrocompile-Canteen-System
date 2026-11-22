-- Notification service owns the "notify" schema only.
CREATE SCHEMA IF NOT EXISTS notify;

CREATE TABLE IF NOT EXISTS notify.notifications (
  id         serial PRIMARY KEY,
  user_id    int NULL,
  vendor_id  int NULL,
  title      text NOT NULL,
  message    text NOT NULL,
  order_id   int NULL,
  is_read    boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (user_id IS NOT NULL OR vendor_id IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS notifications_user_idx ON notify.notifications (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS notifications_vendor_idx ON notify.notifications (vendor_id, created_at DESC);
