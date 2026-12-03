import "dotenv/config";
import { backfillLinkedInPersonNames } from "../src/server/providers/leads/linkedin-name-backfill";
import { db } from "../src/server/db";

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  console.log(`[backfill-linkedin-names] Starting (dryRun=${dryRun})...`);

  const summary = await backfillLinkedInPersonNames({ dryRun });
  console.log("[backfill-linkedin-names] Summary:", JSON.stringify(summary, null, 2));
}

main()
  .catch((err) => {
    console.error("[backfill-linkedin-names] Failed:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await db.$disconnect();
  });
