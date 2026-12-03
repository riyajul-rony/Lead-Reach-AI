-- Additive migration: add per-workspace reusable outreach_templates library table without modifying any existing tables or data.
CREATE TABLE IF NOT EXISTS "outreach_templates" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "category" TEXT,
    "subject_template" TEXT NOT NULL,
    "body_template" TEXT NOT NULL,
    "variants" JSONB,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "outreach_templates_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "outreach_templates_workspace_id_updated_at_idx"
    ON "outreach_templates"("workspace_id", "updated_at" DESC);

CREATE INDEX IF NOT EXISTS "outreach_templates_user_id_idx"
    ON "outreach_templates"("user_id");

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'outreach_templates_user_id_fkey'
    ) THEN
        ALTER TABLE "outreach_templates"
            ADD CONSTRAINT "outreach_templates_user_id_fkey"
            FOREIGN KEY ("user_id") REFERENCES "users"("id")
            ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'outreach_templates_workspace_id_fkey'
    ) THEN
        ALTER TABLE "outreach_templates"
            ADD CONSTRAINT "outreach_templates_workspace_id_fkey"
            FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id")
            ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;
