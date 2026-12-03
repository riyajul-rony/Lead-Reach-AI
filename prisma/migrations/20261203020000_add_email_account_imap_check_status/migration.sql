-- Additive migration for Prompt 16:
-- Track explicit IMAP reply-detection check state per mailbox without altering or dropping existing data.
ALTER TABLE "email_accounts"
  ADD COLUMN IF NOT EXISTS "imap_check_status" TEXT,
  ADD COLUMN IF NOT EXISTS "imap_checked_at" TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS "imap_check_error" TEXT;
