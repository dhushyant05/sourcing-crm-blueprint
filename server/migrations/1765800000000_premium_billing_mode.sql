-- Up Migration
-- Super-admin billing mode for "Find a supplier": Free (default, no Cashfree) or Paid (existing Cashfree flow).
-- Each request stores the mode it was created under so a later switch does not start charging earlier free requests.
CREATE TABLE IF NOT EXISTS premium_service_settings (
  id integer PRIMARY KEY CHECK (id = 1),
  billing_mode text NOT NULL DEFAULT 'free' CHECK (billing_mode IN ('free', 'paid')),
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO premium_service_settings (id, billing_mode) VALUES (1, 'free') ON CONFLICT (id) DO NOTHING;

ALTER TABLE premium_requests ADD COLUMN IF NOT EXISTS billing_mode text NOT NULL DEFAULT 'paid';
ALTER TABLE premium_requests DROP CONSTRAINT IF EXISTS premium_requests_billing_mode_chk;
ALTER TABLE premium_requests ADD CONSTRAINT premium_requests_billing_mode_chk CHECK (billing_mode IN ('free', 'paid'));

-- Down Migration
ALTER TABLE premium_requests DROP CONSTRAINT IF EXISTS premium_requests_billing_mode_chk;
ALTER TABLE premium_requests DROP COLUMN IF EXISTS billing_mode;
DROP TABLE IF EXISTS premium_service_settings;
