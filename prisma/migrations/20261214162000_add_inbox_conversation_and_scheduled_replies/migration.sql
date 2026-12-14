-- Additive non-destructive migration for Inbox conversation view, full bodies, IMAP UIDVALIDITY cursor, and scheduled replies

-- 1. Extend MessageStatus enum with 'sending'
ALTER TYPE "MessageStatus" ADD VALUE IF NOT EXISTS 'sending';

-- 2. Create ScheduledReplyStatus enum
DO $$ BEGIN
  CREATE TYPE "ScheduledReplyStatus" AS ENUM ('scheduled', 'sending', 'sent', 'held', 'cancelled', 'failed');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

-- 3. Add UIDVALIDITY tracking to email_accounts
ALTER TABLE "email_accounts"
  ADD COLUMN IF NOT EXISTS "last_imap_uidvalidity" BIGINT;

-- 4. Add full body, threading, and lead metadata columns to email_messages
ALTER TABLE "email_messages"
  ADD COLUMN IF NOT EXISTS "lead_id" UUID,
  ADD COLUMN IF NOT EXISTS "references" TEXT,
  ADD COLUMN IF NOT EXISTS "from_email" TEXT,
  ADD COLUMN IF NOT EXISTS "to_email" TEXT,
  ADD COLUMN IF NOT EXISTS "body_html" TEXT,
  ADD COLUMN IF NOT EXISTS "imap_uid" INTEGER,
  ADD COLUMN IF NOT EXISTS "scheduled_reply_id" UUID,
  ADD COLUMN IF NOT EXISTS "sending_started_at" TIMESTAMPTZ;

DO $$ BEGIN
  ALTER TABLE "email_messages"
    ADD CONSTRAINT "email_messages_lead_id_fkey"
    FOREIGN KEY ("lead_id") REFERENCES "leads"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

CREATE INDEX IF NOT EXISTS "email_messages_lead_id_idx" ON "email_messages"("lead_id");
CREATE INDEX IF NOT EXISTS "email_messages_user_id_from_email_idx" ON "email_messages"("user_id", "from_email");
CREATE INDEX IF NOT EXISTS "email_messages_user_id_message_id_idx" ON "email_messages"("user_id", "message_id");
CREATE INDEX IF NOT EXISTS "email_messages_in_reply_to_idx" ON "email_messages"("in_reply_to");

-- 5. Create scheduled_replies table
CREATE TABLE IF NOT EXISTS "scheduled_replies" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "user_id" UUID NOT NULL,
  "recipient_id" UUID,
  "lead_id" UUID,
  "email_account_id" UUID NOT NULL,
  "reply_to_message_id" UUID,
  "to_email" TEXT NOT NULL,
  "subject" TEXT NOT NULL,
  "body_text" TEXT NOT NULL,
  "in_reply_to" TEXT,
  "references" TEXT,
  "scheduled_for" TIMESTAMPTZ NOT NULL,
  "user_timezone" TEXT NOT NULL DEFAULT 'UTC',
  "status" "ScheduledReplyStatus" NOT NULL DEFAULT 'scheduled',
  "hold_reason" TEXT,
  "error" TEXT,
  "sent_message_id" TEXT,
  "sending_started_at" TIMESTAMPTZ,
  "sent_at" TIMESTAMPTZ,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "scheduled_replies_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "scheduled_replies_sent_message_id_key" UNIQUE ("sent_message_id"),
  CONSTRAINT "scheduled_replies_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "scheduled_replies_recipient_id_fkey" FOREIGN KEY ("recipient_id") REFERENCES "campaign_recipients"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "scheduled_replies_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "leads"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "scheduled_replies_email_account_id_fkey" FOREIGN KEY ("email_account_id") REFERENCES "email_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "scheduled_replies_status_scheduled_for_idx" ON "scheduled_replies"("status", "scheduled_for");
CREATE INDEX IF NOT EXISTS "scheduled_replies_user_id_recipient_id_status_idx" ON "scheduled_replies"("user_id", "recipient_id", "status");
CREATE INDEX IF NOT EXISTS "scheduled_replies_user_id_to_email_status_idx" ON "scheduled_replies"("user_id", "to_email", "status");
CREATE INDEX IF NOT EXISTS "scheduled_replies_user_id_status_scheduled_for_idx" ON "scheduled_replies"("user_id", "status", "scheduled_for");
