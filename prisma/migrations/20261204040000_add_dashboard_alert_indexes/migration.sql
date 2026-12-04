-- Additive non-destructive performance indexes for dashboard alerts & status queries
CREATE INDEX IF NOT EXISTS "email_accounts_user_id_idx"
  ON "email_accounts"("user_id");

CREATE INDEX IF NOT EXISTS "post_runs_user_id_status_idx"
  ON "post_runs"("user_id", "status");

CREATE INDEX IF NOT EXISTS "suppressions_user_id_created_at_idx"
  ON "suppressions"("user_id", "created_at");

CREATE INDEX IF NOT EXISTS "campaign_recipients_user_id_status_created_at_idx"
  ON "campaign_recipients"("user_id", "status", "created_at");
