-- Additive tables for Lead Lists & Lead List Memberships (deleting a list removes only memberships, never leads)
CREATE TABLE IF NOT EXISTS "lead_lists" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "user_id" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "lead_lists_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "lead_lists_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "lead_lists_user_id_name_key"
  ON "lead_lists"("user_id", "name");

CREATE INDEX IF NOT EXISTS "lead_lists_user_id_created_at_idx"
  ON "lead_lists"("user_id", "created_at" DESC);

CREATE TABLE IF NOT EXISTS "lead_list_members" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "list_id" UUID NOT NULL,
  "lead_id" UUID NOT NULL,
  "added_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "lead_list_members_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "lead_list_members_list_id_fkey" FOREIGN KEY ("list_id") REFERENCES "lead_lists"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "lead_list_members_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "leads"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "lead_list_members_list_id_lead_id_key"
  ON "lead_list_members"("list_id", "lead_id");

CREATE INDEX IF NOT EXISTS "lead_list_members_list_id_idx"
  ON "lead_list_members"("list_id");

CREATE INDEX IF NOT EXISTS "lead_list_members_lead_id_idx"
  ON "lead_list_members"("lead_id");
