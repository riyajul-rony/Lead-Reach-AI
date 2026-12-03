-- Additive migration: track email source (e.g. web_scrape) and secondary validated emails on leads without losing existing data.
ALTER TABLE "leads"
  ADD COLUMN IF NOT EXISTS "email_source" TEXT,
  ADD COLUMN IF NOT EXISTS "additional_emails" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
