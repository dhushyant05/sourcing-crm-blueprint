-- Up Migration
-- China Drop & Ship: a customer buys on Taobao / 1688 / Alibaba / AliExpress etc., ships to our China warehouse, we ship to India.
-- Modelled as a FREIGHT_ONLY shipping request (same quote / accept / booking / tracking flow) with service_type = 'CHINA_DROP_SHIP'.
ALTER TABLE shipping_requests ADD COLUMN IF NOT EXISTS service_type text NOT NULL DEFAULT 'STANDARD';
ALTER TABLE shipping_requests ADD COLUMN IF NOT EXISTS source_platform text;
ALTER TABLE shipping_requests ADD COLUMN IF NOT EXISTS china_tracking_number text;
ALTER TABLE shipping_requests ADD COLUMN IF NOT EXISTS china_courier text;
ALTER TABLE shipping_requests ADD COLUMN IF NOT EXISTS order_reference text;
ALTER TABLE shipping_requests ADD COLUMN IF NOT EXISTS warehouse_marking_code text;
ALTER TABLE shipping_requests ADD COLUMN IF NOT EXISTS mode_preference text;
ALTER TABLE shipping_requests ADD COLUMN IF NOT EXISTS warehouse_received_at timestamptz;
ALTER TABLE shipping_requests ADD COLUMN IF NOT EXISTS warehouse_received_by text;
ALTER TABLE shipping_requests ADD COLUMN IF NOT EXISTS actual_weight_kg numeric;
ALTER TABLE shipping_requests ADD COLUMN IF NOT EXISTS actual_dimensions_cm text;
ALTER TABLE shipping_requests ADD COLUMN IF NOT EXISTS warehouse_notes text;
CREATE INDEX IF NOT EXISTS shipping_requests_service ON shipping_requests (service_type) WHERE service_type <> 'STANDARD';
CREATE INDEX IF NOT EXISTS shipping_requests_mark ON shipping_requests (warehouse_marking_code) WHERE warehouse_marking_code IS NOT NULL;
-- One stable, server-generated marking code per customer (never taken from a request body).
CREATE TABLE IF NOT EXISTS customer_warehouse_marks (
  customer_id text PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,
  code text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Down Migration
DROP TABLE IF EXISTS customer_warehouse_marks;
DROP INDEX IF EXISTS shipping_requests_mark;
DROP INDEX IF EXISTS shipping_requests_service;
ALTER TABLE shipping_requests DROP COLUMN IF EXISTS warehouse_notes;
ALTER TABLE shipping_requests DROP COLUMN IF EXISTS actual_dimensions_cm;
ALTER TABLE shipping_requests DROP COLUMN IF EXISTS actual_weight_kg;
ALTER TABLE shipping_requests DROP COLUMN IF EXISTS warehouse_received_by;
ALTER TABLE shipping_requests DROP COLUMN IF EXISTS warehouse_received_at;
ALTER TABLE shipping_requests DROP COLUMN IF EXISTS mode_preference;
ALTER TABLE shipping_requests DROP COLUMN IF EXISTS warehouse_marking_code;
ALTER TABLE shipping_requests DROP COLUMN IF EXISTS order_reference;
ALTER TABLE shipping_requests DROP COLUMN IF EXISTS china_courier;
ALTER TABLE shipping_requests DROP COLUMN IF EXISTS china_tracking_number;
ALTER TABLE shipping_requests DROP COLUMN IF EXISTS source_platform;
ALTER TABLE shipping_requests DROP COLUMN IF EXISTS service_type;
