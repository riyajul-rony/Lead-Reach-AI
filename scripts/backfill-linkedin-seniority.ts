import "dotenv/config";
import { backfillLinkedInSeniority } from "../src/server/providers/leads/linkedin-seniority-backfill";
import { db } from "../src/server/db";

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  console.log(`[backfill-linkedin-seniority] Starting (dryRun=${dryRun})...`);

  const summary = await backfillLinkedInSeniority({ dryRun });
  console.log("[backfill-linkedin-seniority] Summary:", JSON.stringify(summary, null, 2));
}

main()
  .catch((err) => {
    console.error("[backfill-linkedin-seniority] Failed:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await db.$disconnect();
  });
