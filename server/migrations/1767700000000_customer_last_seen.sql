-- Up Migration
-- When the customer's portal / app was last open (heartbeat), shown to the support desk as "Last seen".
ALTER TABLE customer_users ADD COLUMN IF NOT EXISTS last_seen_at timestamptz;

-- Down Migration
ALTER TABLE customer_users DROP COLUMN IF EXISTS last_seen_at;
