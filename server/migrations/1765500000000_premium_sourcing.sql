-- Up Migration
-- Premium "Find a supplier / Source a product" requests (paid, Cashfree), versioned fee settings, promo banners,
-- and self-registration markers on customer portal logins (email verified by one-time code at sign-up).

ALTER TABLE customer_users ADD COLUMN IF NOT EXISTS email_verified_at timestamptz;
ALTER TABLE customer_users ADD COLUMN IF NOT EXISTS phone_verified_at timestamptz;
ALTER TABLE customer_users ADD COLUMN IF NOT EXISTS self_registered boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX IF NOT EXISTS customer_users_email_lc ON customer_users (lower(email)) WHERE email IS NOT NULL AND self_registered;

-- Every fee change is a new row; requests point at the version they were priced with.
CREATE TABLE IF NOT EXISTS premium_fee_versions (
  id bigserial PRIMARY KEY,
  enabled boolean NOT NULL DEFAULT false,
  currency text NOT NULL DEFAULT 'INR',
  library_fee numeric(12,2) NOT NULL DEFAULT 0,      -- charged upfront: supplier found in our library
  sourcing_fee numeric(12,2) NOT NULL DEFAULT 0,     -- new sourcing: the difference is a top-up when staff mark "Sourcing"
  express_surcharge numeric(12,2) NOT NULL DEFAULT 0,
  gst_pct numeric(5,2) NOT NULL DEFAULT 18,
  category_rules jsonb NOT NULL DEFAULT '[]',        -- [{ category, libraryFee, sourcingFee }]
  pitch text,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS premium_requests (
  id text PRIMARY KEY,
  ref text NOT NULL UNIQUE,
  customer_id text NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  customer_user_id text REFERENCES customer_users(id) ON DELETE SET NULL,
  product text NOT NULL,
  description text,
  category text,
  specs text,
  target_price numeric(14,2),
  target_currency text,
  quantity text,
  destination text,
  timeline text,
  urgency text NOT NULL DEFAULT 'STANDARD',
  contact_email text,
  contact_phone text,
  status text NOT NULL DEFAULT 'AWAITING_PAYMENT',
  fee_version_id bigint REFERENCES premium_fee_versions(id),
  price jsonb NOT NULL,                              -- snapshot of what the customer was charged
  topup jsonb,                                       -- { amount, gst, total, status: DUE|PAID|WAIVED }
  outcome text,                                      -- LIBRARY | SOURCING
  result jsonb,                                      -- supplier details (visible to the customer only once shared)
  shared_at timestamptz,
  shared_by text,
  assigned_to text,
  closed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS premium_requests_customer ON premium_requests (customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS premium_requests_status ON premium_requests (status, created_at DESC);

CREATE TABLE IF NOT EXISTS premium_payments (
  id text PRIMARY KEY,
  request_id text NOT NULL REFERENCES premium_requests(id) ON DELETE CASCADE,
  purpose text NOT NULL DEFAULT 'INITIAL',           -- INITIAL | TOPUP
  order_id text NOT NULL UNIQUE,                     -- Cashfree order_id (ours)
  cf_order_id text,
  payment_session_id text,
  amount numeric(12,2) NOT NULL,
  gst numeric(12,2) NOT NULL DEFAULT 0,
  total numeric(12,2) NOT NULL,
  currency text NOT NULL DEFAULT 'INR',
  status text NOT NULL DEFAULT 'CREATED',            -- CREATED | PAID | FAILED | EXPIRED | REFUNDED
  cf_payment_id text,
  refund jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  paid_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS premium_payments_request ON premium_payments (request_id);

CREATE TABLE IF NOT EXISTS premium_events (
  id bigserial PRIMARY KEY,
  request_id text NOT NULL REFERENCES premium_requests(id) ON DELETE CASCADE,
  kind text NOT NULL,
  actor_kind text NOT NULL,                          -- STAFF | CUSTOMER | SYSTEM
  actor_id text,
  data jsonb NOT NULL DEFAULT '{}',
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS premium_events_request ON premium_events (request_id, id);

CREATE TABLE IF NOT EXISTS premium_banners (
  id text PRIMARY KEY,
  title text NOT NULL DEFAULT '',
  image_file_id text NOT NULL,
  mobile_file_id text,
  link text,
  starts_at timestamptz,
  ends_at timestamptz,
  sort integer NOT NULL DEFAULT 0,
  active boolean NOT NULL DEFAULT true,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Down Migration
DROP TABLE IF EXISTS premium_banners;
DROP TABLE IF EXISTS premium_events;
DROP TABLE IF EXISTS premium_payments;
DROP TABLE IF EXISTS premium_requests;
DROP TABLE IF EXISTS premium_fee_versions;
DROP INDEX IF EXISTS customer_users_email_lc;
ALTER TABLE customer_users DROP COLUMN IF EXISTS self_registered;
ALTER TABLE customer_users DROP COLUMN IF EXISTS phone_verified_at;
ALTER TABLE customer_users DROP COLUMN IF EXISTS email_verified_at;
