-- Additive non-destructive migration for Prompt 30 (Facebook OAuth & encrypted token masking)
ALTER TABLE "social_accounts" ADD COLUMN IF NOT EXISTS "token_last4" TEXT;

CREATE INDEX IF NOT EXISTS "social_accounts_user_id_status_idx"
  ON "social_accounts"("user_id", "status");
