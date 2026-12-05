-- Up Migration
-- Manual customer registration: the public form creates a PENDING request (no password); the Marketplace Team or the
-- super admin verifies by phone, approves and passes the one-time temporary password on by email.
ALTER TABLE portal_login_requests ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'ENQUIRY';   -- ENQUIRY | REGISTER
ALTER TABLE portal_login_requests ADD COLUMN IF NOT EXISTS city text;
ALTER TABLE portal_login_requests ADD COLUMN IF NOT EXISTS gst text;
ALTER TABLE portal_login_requests ADD COLUMN IF NOT EXISTS note text;
ALTER TABLE portal_login_requests ADD COLUMN IF NOT EXISTS note_by text;
ALTER TABLE portal_login_requests ADD COLUMN IF NOT EXISTS note_at timestamptz;
CREATE INDEX IF NOT EXISTS portal_login_requests_email ON portal_login_requests (lower(email)) WHERE email IS NOT NULL;
CREATE INDEX IF NOT EXISTS portal_login_requests_phone ON portal_login_requests (phone_key);

-- Down Migration
DROP INDEX IF EXISTS portal_login_requests_phone;
DROP INDEX IF EXISTS portal_login_requests_email;
ALTER TABLE portal_login_requests DROP COLUMN IF EXISTS note_at;
ALTER TABLE portal_login_requests DROP COLUMN IF EXISTS note_by;
ALTER TABLE portal_login_requests DROP COLUMN IF EXISTS note;
ALTER TABLE portal_login_requests DROP COLUMN IF EXISTS gst;
ALTER TABLE portal_login_requests DROP COLUMN IF EXISTS city;
ALTER TABLE portal_login_requests DROP COLUMN IF EXISTS source;
