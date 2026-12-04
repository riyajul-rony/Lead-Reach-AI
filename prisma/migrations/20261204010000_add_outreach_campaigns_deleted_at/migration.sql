-- Additive soft-delete column for outreach_campaigns (preserves send logs, suppressions, and quota history)
ALTER TABLE "outreach_campaigns"
  ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS "outreach_campaigns_user_id_deleted_at_idx"
  ON "outreach_campaigns"("user_id", "deleted_at");

CREATE INDEX IF NOT EXISTS "outreach_campaigns_status_deleted_at_idx"
  ON "outreach_campaigns"("status", "deleted_at");
