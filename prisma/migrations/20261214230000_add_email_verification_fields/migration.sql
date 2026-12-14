-- Additive non-destructive migration for email verification metadata on leads

ALTER TABLE "leads"
  ADD COLUMN IF NOT EXISTS "email_verification_status" TEXT,
  ADD COLUMN IF NOT EXISTS "email_verification_provider" TEXT,
  ADD COLUMN IF NOT EXISTS "email_verified_at" TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS "leads_user_id_email_verification_status_idx"
  ON "leads"("user_id", "email_verification_status");
