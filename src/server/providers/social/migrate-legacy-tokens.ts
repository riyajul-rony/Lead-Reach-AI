import { db } from "@/server/db";
import { decrypt, encrypt, last4 } from "@/server/crypto";

const AES_GCM_PAYLOAD_RE = /^v1:[^:\s]+:[^:\s]+:[^:\s]+$/;

/**
 * Reliable double-encryption guard:
 * Checks both the v1 AES-256-GCM envelope shape and verifies AES-GCM auth tag decryption succeeds.
 */
export function isAesGcmEncryptedPayload(value: string | null | undefined): boolean {
  if (!value || !AES_GCM_PAYLOAD_RE.test(value)) {
    return false;
  }
  try {
    decrypt(value);
    return true;
  } catch {
    return false;
  }
}

export interface LegacyTokenMigrationReport {
  scanned: number;
  encryptedAccessTokens: number;
  encryptedRefreshTokens: number;
  backfilledLast4: number;
  skippedAlreadyEncrypted: number;
}

/**
 * One-time idempotent backfill for legacy social_accounts rows:
 * - Encrypts plaintext tokens using AES-256-GCM without double-encrypting existing ciphertexts
 * - Extracts token_last4 from plaintext before encrypting (or from decrypted token if missing)
 * - Never logs any token values
 */
export async function migrateLegacySocialTokens(opts?: {
  dryRun?: boolean;
}): Promise<LegacyTokenMigrationReport> {
  const dryRun = Boolean(opts?.dryRun);
  const report: LegacyTokenMigrationReport = {
    scanned: 0,
    encryptedAccessTokens: 0,
    encryptedRefreshTokens: 0,
    backfilledLast4: 0,
    skippedAlreadyEncrypted: 0,
  };

  const rows = await db.social_accounts.findMany({
    select: {
      id: true,
      access_token_enc: true,
      refresh_token_enc: true,
      token_last4: true,
    },
  });

  for (const row of rows as Array<{
    id: string;
    access_token_enc: string | null;
    refresh_token_enc: string | null;
    token_last4: string | null;
  }>) {
    report.scanned++;
    const updates: Record<string, any> = {};

    if (row.access_token_enc) {
      if (isAesGcmEncryptedPayload(row.access_token_enc)) {
        report.skippedAlreadyEncrypted++;
        if (!row.token_last4) {
          const decrypted = decrypt(row.access_token_enc);
          if (decrypted) {
            updates.token_last4 = last4(decrypted);
            report.backfilledLast4++;
          }
        }
      } else {
        const raw = row.access_token_enc;
        updates.token_last4 = row.token_last4 || last4(raw);
        updates.access_token_enc = encrypt(raw);
        report.encryptedAccessTokens++;
        if (!row.token_last4) {
          report.backfilledLast4++;
        }
      }
    }

    if (row.refresh_token_enc && !isAesGcmEncryptedPayload(row.refresh_token_enc)) {
      updates.refresh_token_enc = encrypt(row.refresh_token_enc);
      report.encryptedRefreshTokens++;
    }

    if (Object.keys(updates).length > 0 && !dryRun) {
      await db.social_accounts.update({
        where: { id: row.id },
        data: {
          ...updates,
          updated_at: new Date(),
        },
      });
    }
  }

  return report;
}
