-- Up Migration
-- Per-user mute of one chat (staff app / web): muted users get no notification or push for new messages in it.
CREATE TABLE IF NOT EXISTS chat_mutes (
  user_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, conversation_id)
);
CREATE INDEX IF NOT EXISTS chat_mutes_conv ON chat_mutes (conversation_id);

-- Down Migration
DROP TABLE IF EXISTS chat_mutes;
