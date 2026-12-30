-- AlterTable
ALTER TABLE "email_accounts" ADD COLUMN IF NOT EXISTS "consecutive_imap_failures" INTEGER NOT NULL DEFAULT 0;
