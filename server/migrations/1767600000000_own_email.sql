-- Own email (Outlook-style inbox in the app). Mail lives in real mailboxes at the mail host (Zoho Mail by default);
-- the API syncs them over IMAP and sends over SMTP. This is a local cache plus routing / permissions.

-- One IMAP/SMTP login (a Zoho Mail user or a Google account). Several Source Easy mailboxes can share one login (aliases such as support@ / sales@).
CREATE TABLE mail_accounts (
  id text PRIMARY KEY,
  login text NOT NULL UNIQUE,              -- the address used to sign in
  provider text NOT NULL DEFAULT 'zoho_in' CHECK (provider IN ('zoho_in', 'google', 'custom')),
  servers jsonb NOT NULL DEFAULT '{}'::jsonb,       -- custom only: imapHost/imapPort/smtpHost/smtpPort/smtpSecurity
  secret_enc text,                          -- AES-256-GCM app password (never returned)
  secret_set_at timestamptz,
  enabled boolean NOT NULL DEFAULT true,
  sync_state jsonb NOT NULL DEFAULT '{}'::jsonb,   -- { "<folder>": { "uidValidity": "...", "lastUid": n } }
  last_sync_at timestamptz,
  last_ok_at timestamptz,
  last_error text,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- What staff see: a personal mailbox (one owner) or a shared inbox (roles / members).
CREATE TABLE mailboxes (
  id text PRIMARY KEY,
  address text NOT NULL UNIQUE,
  display_name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('PERSONAL', 'SHARED')),
  owner_user_id text,
  audience text NOT NULL DEFAULT 'INDIA' CHECK (audience IN ('INDIA', 'CHINA')),
  roles text[] NOT NULL DEFAULT '{}',
  member_ids text[] NOT NULL DEFAULT '{}',
  account_id text REFERENCES mail_accounts(id) ON DELETE SET NULL,
  catch_all boolean NOT NULL DEFAULT false,
  enabled boolean NOT NULL DEFAULT true,
  sort int NOT NULL DEFAULT 100,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX mailboxes_personal_owner ON mailboxes (owner_user_id) WHERE kind = 'PERSONAL' AND enabled;

CREATE TABLE mail_messages (
  id text PRIMARY KEY,
  mailbox_id text NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE,
  account_id text,
  folder text NOT NULL CHECK (folder IN ('INBOX', 'SENT', 'DRAFTS', 'ARCHIVE', 'SPAM', 'TRASH')),
  imap_folder text,
  imap_uid bigint,
  uid_validity text,
  message_id text,
  in_reply_to text,
  refs text[] NOT NULL DEFAULT '{}',
  thread_id text NOT NULL,
  from_email text,
  from_name text,
  to_list jsonb NOT NULL DEFAULT '[]'::jsonb,
  cc_list jsonb NOT NULL DEFAULT '[]'::jsonb,
  bcc_list jsonb NOT NULL DEFAULT '[]'::jsonb,
  subject text NOT NULL DEFAULT '',
  snippet text NOT NULL DEFAULT '',
  text_body text NOT NULL DEFAULT '',
  html_body text,                           -- sanitised; remote images disabled
  remote_images boolean NOT NULL DEFAULT false,
  attachments jsonb NOT NULL DEFAULT '[]'::jsonb,
  sent_at timestamptz NOT NULL DEFAULT now(),
  seen boolean NOT NULL DEFAULT false,
  starred boolean NOT NULL DEFAULT false,
  spam_score real,
  status text,                              -- outbound / drafts: DRAFT, SENDING, SENT, FAILED, BOUNCED
  error text,
  lead_id text,
  customer_id text,
  supplier_id text,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX mail_messages_imap ON mail_messages (account_id, imap_folder, uid_validity, imap_uid) WHERE imap_uid IS NOT NULL;
CREATE INDEX mail_messages_box ON mail_messages (mailbox_id, folder, sent_at DESC);
CREATE INDEX mail_messages_thread ON mail_messages (thread_id);
CREATE INDEX mail_messages_msgid ON mail_messages (mailbox_id, message_id);

-- Flag / move changes waiting to be written back to the mail host.
CREATE TABLE mail_ops (
  id bigserial PRIMARY KEY,
  account_id text NOT NULL,
  message_id text NOT NULL,
  op text NOT NULL,                         -- seen, unseen, star, unstar, move:<FOLDER>, delete
  tries int NOT NULL DEFAULT 0,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE mail_signatures (
  user_id text PRIMARY KEY,
  html text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE mail_audit (
  id bigserial PRIMARY KEY,
  actor_id text,
  action text NOT NULL,
  mailbox_id text,
  account_id text,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  at timestamptz NOT NULL DEFAULT now()
);
