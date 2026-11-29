-- Up Migration
-- Super-admin "Integrations" settings (AI search, email sending, support email channel, mobile OTP/SMS). Same pattern as
-- payment_gateway_settings: secrets are AES-256-GCM ciphertext (key derived from JWT_SECRET via HKDF with its own info label),
-- only the last 4 characters are kept in clear. Non-secret fields live in `config`. Env vars stay the fallback when no row exists.
CREATE TABLE IF NOT EXISTS integration_settings (
  provider TEXT PRIMARY KEY,
  enabled BOOLEAN NOT NULL DEFAULT false,
  config JSONB NOT NULL DEFAULT '{}'::jsonb,
  secrets_enc JSONB NOT NULL DEFAULT '{}'::jsonb,
  secrets_last4 JSONB NOT NULL DEFAULT '{}'::jsonb,
  tested_hash TEXT,
  tested_at TIMESTAMPTZ,
  tested_ok BOOLEAN,
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS integration_audit (
  id BIGSERIAL PRIMARY KEY,
  provider TEXT NOT NULL,
  action TEXT NOT NULL,
  actor_id TEXT,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS integration_audit_at ON integration_audit (provider, at DESC);

-- Down Migration
DROP TABLE IF EXISTS integration_audit;
DROP TABLE IF EXISTS integration_settings;
