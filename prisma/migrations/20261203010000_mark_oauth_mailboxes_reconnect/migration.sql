-- Additive, data-preserving migration for Prompt 01 (B-03):
-- Google OAuth is no longer used for connecting or sending from mailboxes.
-- Preserve all existing OAuth mailbox rows along with their campaigns, recipients,
-- and message history, and mark them for App Password reconnection.
UPDATE "email_accounts"
SET
  "status" = 'needs_attention'::"EmailAccountStatus",
  "warmup_enabled" = false,
  "last_error" = 'Reconnect with App Password'
WHERE "provider" = 'gmail_api'::"EmailProviderId"
  AND ("smtp_password_enc" IS NULL OR "imap_password_enc" IS NULL);
