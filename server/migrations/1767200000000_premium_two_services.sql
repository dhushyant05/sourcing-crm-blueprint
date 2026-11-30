-- Up Migration
-- Split the single premium service into Find a supplier and Source a product.
-- Existing settings and requests map to Find a supplier. Both default to Free.
CREATE TABLE IF NOT EXISTS premium_service_settings_by_type (
  service_type text PRIMARY KEY CHECK (service_type IN ('FIND_SUPPLIER', 'SOURCE_PRODUCT')),
  billing_mode text NOT NULL DEFAULT 'free' CHECK (billing_mode IN ('free', 'paid')),
  promo_text text,
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO premium_service_settings_by_type (service_type, billing_mode, updated_by, updated_at)
SELECT 'FIND_SUPPLIER', billing_mode, updated_by, updated_at
FROM premium_service_settings WHERE id = 1
ON CONFLICT (service_type) DO NOTHING;

INSERT INTO premium_service_settings_by_type (service_type, billing_mode)
VALUES ('FIND_SUPPLIER', 'free'), ('SOURCE_PRODUCT', 'free')
ON CONFLICT (service_type) DO NOTHING;

DROP TABLE IF EXISTS premium_service_settings;
ALTER TABLE premium_service_settings_by_type RENAME TO premium_service_settings;

ALTER TABLE premium_requests ADD COLUMN IF NOT EXISTS service_type text NOT NULL DEFAULT 'FIND_SUPPLIER';
ALTER TABLE premium_requests DROP CONSTRAINT IF EXISTS premium_requests_service_type_chk;
ALTER TABLE premium_requests ADD CONSTRAINT premium_requests_service_type_chk CHECK (service_type IN ('FIND_SUPPLIER', 'SOURCE_PRODUCT'));
ALTER TABLE premium_requests ADD COLUMN IF NOT EXISTS reference_url text;
ALTER TABLE premium_requests ADD COLUMN IF NOT EXISTS lead_id text;
ALTER TABLE premium_requests ADD COLUMN IF NOT EXISTS lead_ref text;
CREATE INDEX IF NOT EXISTS premium_requests_service ON premium_requests (service_type, status, created_at DESC);

ALTER TABLE premium_fee_versions ADD COLUMN IF NOT EXISTS service_type text NOT NULL DEFAULT 'FIND_SUPPLIER';
ALTER TABLE premium_fee_versions DROP CONSTRAINT IF EXISTS premium_fee_versions_service_type_chk;
ALTER TABLE premium_fee_versions ADD CONSTRAINT premium_fee_versions_service_type_chk CHECK (service_type IN ('FIND_SUPPLIER', 'SOURCE_PRODUCT'));
CREATE INDEX IF NOT EXISTS premium_fee_versions_service ON premium_fee_versions (service_type, id DESC);

-- Down Migration
DROP INDEX IF EXISTS premium_fee_versions_service;
ALTER TABLE premium_fee_versions DROP CONSTRAINT IF EXISTS premium_fee_versions_service_type_chk;
ALTER TABLE premium_fee_versions DROP COLUMN IF EXISTS service_type;
DROP INDEX IF EXISTS premium_requests_service;
ALTER TABLE premium_requests DROP CONSTRAINT IF EXISTS premium_requests_service_type_chk;
ALTER TABLE premium_requests DROP COLUMN IF EXISTS lead_ref;
ALTER TABLE premium_requests DROP COLUMN IF EXISTS lead_id;
ALTER TABLE premium_requests DROP COLUMN IF EXISTS reference_url;
ALTER TABLE premium_requests DROP COLUMN IF EXISTS service_type;
CREATE TABLE IF NOT EXISTS premium_service_settings_id (
  id integer PRIMARY KEY CHECK (id = 1),
  billing_mode text NOT NULL DEFAULT 'free' CHECK (billing_mode IN ('free', 'paid')),
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO premium_service_settings_id (id, billing_mode, updated_by, updated_at)
SELECT 1, billing_mode, updated_by, updated_at FROM premium_service_settings WHERE service_type = 'FIND_SUPPLIER'
ON CONFLICT (id) DO NOTHING;
INSERT INTO premium_service_settings_id (id, billing_mode) VALUES (1, 'free') ON CONFLICT (id) DO NOTHING;
DROP TABLE IF EXISTS premium_service_settings;
ALTER TABLE premium_service_settings_id RENAME TO premium_service_settings;
