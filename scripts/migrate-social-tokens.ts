import { migrateLegacySocialTokens } from "@/server/providers/social/migrate-legacy-tokens";

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const report = await migrateLegacySocialTokens({ dryRun });
  console.log(
    JSON.stringify(
      {
        dryRun,
        ...report,
      },
      null,
      2
    )
  );
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("Failed to migrate legacy social tokens:", err instanceof Error ? err.message : err);
    process.exit(1);
  });
