-- Up Migration
-- Customer notification centre (portal bell + customer app Alerts) and per-lead "share manufacturer details with customer".

CREATE TABLE IF NOT EXISTS customer_notifications (
  id text PRIMARY KEY,
  customer_user_id text NOT NULL,
  customer_id text,
  template text NOT NULL,
  title text NOT NULL,
  body text NOT NULL,
  reference text,
  target_kind text NOT NULL DEFAULT 'home',
  target_id text,
  dedupe_key text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz
);
CREATE INDEX IF NOT EXISTS customer_notifications_user ON customer_notifications (customer_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS customer_notifications_unread ON customer_notifications (customer_user_id) WHERE read_at IS NULL;

ALTER TABLE notification_outbox ADD COLUMN IF NOT EXISTS target_kind text;
ALTER TABLE notification_outbox ADD COLUMN IF NOT EXISTS target_id text;

-- One row per lead. Only super admin / Marketplace Team can change it. `details` is the snapshot of the chosen fields
-- copied from the supplier record when shared (the customer sees exactly this and nothing else). Off by default.
CREATE TABLE IF NOT EXISTS lead_manufacturer_shares (
  lead_id text PRIMARY KEY,
  enabled boolean NOT NULL DEFAULT false,
  supplier_id text,
  fields jsonb NOT NULL DEFAULT '[]'::jsonb,
  details jsonb,
  shared_by text,
  shared_at timestamptz,
  revoked_by text,
  revoked_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS lead_manufacturer_share_audit (
  id bigserial PRIMARY KEY,
  lead_id text NOT NULL,
  action text NOT NULL,
  supplier_id text,
  fields jsonb,
  actor_id text,
  actor_name text,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS lead_manufacturer_share_audit_lead ON lead_manufacturer_share_audit (lead_id, at DESC);

-- Down Migration
DROP TABLE IF EXISTS lead_manufacturer_share_audit;
DROP TABLE IF EXISTS lead_manufacturer_shares;
ALTER TABLE notification_outbox DROP COLUMN IF EXISTS target_id;
ALTER TABLE notification_outbox DROP COLUMN IF EXISTS target_kind;
DROP TABLE IF EXISTS customer_notifications;
