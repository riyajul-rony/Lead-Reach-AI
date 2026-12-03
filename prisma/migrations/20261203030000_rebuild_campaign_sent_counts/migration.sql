-- Additive migration: monotonic dispatched/delivered counters + rebuild from immutable email_messages send log.
ALTER TABLE "outreach_campaigns"
  ADD COLUMN IF NOT EXISTS "dispatched_count" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "initial_sent_count" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "campaign_steps"
  ADD COLUMN IF NOT EXISTS "sent_count" INTEGER NOT NULL DEFAULT 0;

-- Rebuild campaign-level dispatched_count (all outbound sent emails across all steps)
-- and initial_sent_count (unique recipients sent Step 0 initial outreach) from email_messages.
UPDATE "outreach_campaigns" oc
SET
  "dispatched_count" = COALESCE(agg."dispatched_count", 0),
  "initial_sent_count" = COALESCE(agg."initial_sent_count", 0)
FROM (
  SELECT
    cr."campaign_id",
    COUNT(em."id")::INTEGER AS "dispatched_count",
    COUNT(DISTINCT CASE WHEN em."step_no" = 0 THEN em."recipient_id" END)::INTEGER AS "initial_sent_count"
  FROM "email_messages" em
  INNER JOIN "campaign_recipients" cr ON cr."id" = em."recipient_id"
  WHERE em."direction" = 'out'::"MessageDirection"
    AND em."status" = 'sent'::"MessageStatus"
  GROUP BY cr."campaign_id"
) agg
WHERE oc."id" = agg."campaign_id";

-- Rebuild per-step sent_count for follow-up steps from email_messages.
UPDATE "campaign_steps" cs
SET "sent_count" = COALESCE(agg."step_sent_count", 0)
FROM (
  SELECT
    cr."campaign_id",
    em."step_no",
    COUNT(em."id")::INTEGER AS "step_sent_count"
  FROM "email_messages" em
  INNER JOIN "campaign_recipients" cr ON cr."id" = em."recipient_id"
  WHERE em."direction" = 'out'::"MessageDirection"
    AND em."status" = 'sent'::"MessageStatus"
    AND em."step_no" > 0
  GROUP BY cr."campaign_id", em."step_no"
) agg
WHERE cs."campaign_id" = agg."campaign_id"
  AND cs."step_no" = agg."step_no";
