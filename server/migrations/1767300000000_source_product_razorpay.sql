-- Up Migration
-- Source a product is the only customer-facing premium service, billed at ₹999 (GST inclusive / GST 0).
-- Razorpay is the active payment gateway; Cashfree keys and code are kept. Find a supplier records are preserved.

CREATE TABLE IF NOT EXISTS payment_active_gateway (
  id integer PRIMARY KEY CHECK (id = 1),
  provider text NOT NULL DEFAULT 'razorpay' CHECK (provider IN ('razorpay', 'cashfree')),
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO payment_active_gateway (id, provider) VALUES (1, 'razorpay') ON CONFLICT (id) DO NOTHING;

ALTER TABLE premium_payments ADD COLUMN IF NOT EXISTS gateway text NOT NULL DEFAULT 'cashfree';
ALTER TABLE premium_payments DROP CONSTRAINT IF EXISTS premium_payments_gateway_chk;
ALTER TABLE premium_payments ADD CONSTRAINT premium_payments_gateway_chk CHECK (gateway IN ('razorpay', 'cashfree'));

INSERT INTO premium_fee_versions (enabled, library_fee, sourcing_fee, express_surcharge, gst_pct, category_rules, pitch, created_by, service_type)
VALUES (
  true, 999, 999, 0, 0, '[]'::jsonb,
  'Source a product — ₹999 per request. Tell us the product, specifications, quantity, target price and a reference. We source and procure it, then send a Source Easy quote through the usual order flow. Supplier identity stays with our team.',
  NULL, 'SOURCE_PRODUCT'
);

UPDATE premium_service_settings SET billing_mode = 'paid', updated_at = now()
WHERE service_type = 'SOURCE_PRODUCT';

-- Down Migration
UPDATE premium_service_settings SET billing_mode = 'free', updated_at = now()
WHERE service_type = 'SOURCE_PRODUCT';
ALTER TABLE premium_payments DROP CONSTRAINT IF EXISTS premium_payments_gateway_chk;
ALTER TABLE premium_payments DROP COLUMN IF EXISTS gateway;
DROP TABLE IF EXISTS payment_active_gateway;
