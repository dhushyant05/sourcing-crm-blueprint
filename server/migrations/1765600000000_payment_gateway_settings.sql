-- Up Migration
-- Cashfree keys entered by the super admin in the app. Secrets are AES-256-GCM ciphertext (key derived from JWT_SECRET via HKDF);
-- only the last 4 characters are kept in clear for display. Env vars stay the fallback when no row exists.
CREATE TABLE IF NOT EXISTS payment_gateway_settings (
  provider TEXT PRIMARY KEY,
  mode TEXT NOT NULL DEFAULT 'sandbox',
  app_id TEXT,
  secret_enc TEXT,
  secret_last4 TEXT,
  webhook_enc TEXT,
  webhook_last4 TEXT,
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS payment_gateway_audit (
  id BIGSERIAL PRIMARY KEY,
  provider TEXT NOT NULL,
  action TEXT NOT NULL,
  actor_id TEXT,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS payment_gateway_audit_at ON payment_gateway_audit (provider, at DESC);

-- Down Migration
DROP TABLE IF EXISTS payment_gateway_audit;
DROP TABLE IF EXISTS payment_gateway_settings;
