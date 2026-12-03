import { db } from "@/server/db";
import { extractPersonFirstName, normalizePersonName } from "@/lib/person-name";

export interface BackfillLinkedInNamesResult {
  dryRun: boolean;
  leadsScanned: number;
  leadsUpdated: number;
  recipientsScanned: number;
  recipientsUpdated: number;
  recipientsSkippedSent: number;
  recipientsSkippedUnreliableLink: number;
  recipientsUnchanged: number;
}

export function normalizeLinkedInLeadExtraNames(extraInput: any): {
  changed: boolean;
  nextExtra: Record<string, any>;
} {
  const extra =
    extraInput && typeof extraInput === "object" && !Array.isArray(extraInput)
      ? { ...extraInput }
      : {};
  let changed = false;

  const stringFields = ["founder_name", "manager_name", "first_name", "last_name", "full_name"] as const;
  for (const field of stringFields) {
    if (typeof extra[field] === "string" && extra[field].trim()) {
      const normalized = normalizePersonName(extra[field]);
      if (normalized !== extra[field]) {
        extra[field] = normalized;
        changed = true;
      }
    }
  }

  if (Array.isArray(extra.decision_makers)) {
    const updatedDms = extra.decision_makers.map((dm: any) => {
      if (!dm || typeof dm !== "object" || typeof dm.name !== "string" || !dm.name.trim()) {
        return dm;
      }
      const normalized = normalizePersonName(dm.name);
      if (normalized !== dm.name) {
        changed = true;
        return { ...dm, name: normalized };
      }
      return dm;
    });
    if (changed) {
      extra.decision_makers = updatedDms;
    }
  }

  if (extra.profile && typeof extra.profile === "object" && !Array.isArray(extra.profile)) {
    const profileCopy = { ...extra.profile };
    let profileChanged = false;
    for (const field of ["founder_name", "manager_name"] as const) {
      if (typeof profileCopy[field] === "string" && profileCopy[field].trim()) {
        const normalized = normalizePersonName(profileCopy[field]);
        if (normalized !== profileCopy[field]) {
          profileCopy[field] = normalized;
          profileChanged = true;
        }
      }
    }
    if (profileChanged) {
      extra.profile = profileCopy;
      changed = true;
    }
  }

  return { changed, nextExtra: extra };
}

/**
 * One-time, idempotent backfill for stored LinkedIn lead names and unsent linked campaign recipients.
 */
export async function backfillLinkedInPersonNames(options?: {
  dryRun?: boolean;
  batchSize?: number;
  database?: typeof db;
}): Promise<BackfillLinkedInNamesResult> {
  const dryRun = Boolean(options?.dryRun);
  const batchSize = Math.max(10, Math.min(options?.batchSize ?? 200, 500));
  const database = options?.database ?? db;

  const result: BackfillLinkedInNamesResult = {
    dryRun,
    leadsScanned: 0,
    leadsUpdated: 0,
    recipientsScanned: 0,
    recipientsUpdated: 0,
    recipientsSkippedSent: 0,
    recipientsSkippedUnreliableLink: 0,
    recipientsUnchanged: 0,
  };

  // 1. Paginated scan of stored LinkedIn leads
  const seenLeadIds = new Set<string>();
  let leadOffset = 0;
  while (true) {
    const leadsBatch = await database.leads.findMany({
      where: { source: "linkedin" },
      select: { id: true, source: true, extra: true },
      orderBy: { id: "asc" },
      skip: leadOffset,
      take: batchSize,
    });

    if (leadsBatch.length === 0) break;
    let newInBatch = 0;

    for (const lead of leadsBatch) {
      if (seenLeadIds.has(lead.id)) continue;
      seenLeadIds.add(lead.id);
      newInBatch++;
      if (lead.source !== "linkedin") continue;
      result.leadsScanned++;
      const { changed, nextExtra } = normalizeLinkedInLeadExtraNames(lead.extra);
      if (!changed) continue;

      if (!dryRun) {
        await database.leads.update({
          where: { id: lead.id },
          data: { extra: nextExtra },
        });
      }
      result.leadsUpdated++;
    }

    if (leadsBatch.length < batchSize || newInBatch === 0) break;
    leadOffset += leadsBatch.length;
  }

  // 2. Paginated scan of campaign_recipients (update ONLY unsent rows reliably linked to LinkedIn leads)
  const seenRecIds = new Set<string>();
  let recOffset = 0;
  while (true) {
    const recBatch = await database.campaign_recipients.findMany({
      select: {
        id: true,
        lead_id: true,
        name: true,
        vars: true,
        status: true,
        sent_at: true,
        last_sent_at: true,
        thread_message_id: true,
        current_step: true,
      },
      orderBy: { id: "asc" },
      skip: recOffset,
      take: batchSize,
    });

    if (recBatch.length === 0) break;
    let newInBatch = 0;

    const batchLeadIds = Array.from(
      new Set(recBatch.map((r: any) => r.lead_id).filter((id: unknown): id is string => typeof id === "string" && id.length > 0))
    );
    const linkedLeadsMap = new Map<string, { id: string; source: string }>();
    if (batchLeadIds.length > 0) {
      const leadRows = await database.leads.findMany({
        where: { id: { in: batchLeadIds } },
        select: { id: true, source: true },
      });
      for (const lr of leadRows) {
        if (lr?.id) linkedLeadsMap.set(lr.id, lr);
      }
    }

    for (const rec of recBatch) {
      if (seenRecIds.has(rec.id)) continue;
      seenRecIds.add(rec.id);
      newInBatch++;
      result.recipientsScanned++;

      const linkedLead = rec.lead_id ? linkedLeadsMap.get(rec.lead_id) : undefined;
      // Skip unreliable links (missing lead_id or not a LinkedIn lead)
      if (!rec.lead_id || !linkedLead || linkedLead.source !== "linkedin") {
        result.recipientsSkippedUnreliableLink++;
        continue;
      }

      // Skip already-sent or non-queued recipients so historical sent data stays immutable
      const isUnsent =
        rec.status === "queued" &&
        !rec.sent_at &&
        !rec.last_sent_at &&
        !rec.thread_message_id &&
        (rec.current_step ?? 0) === 0;

      if (!isUnsent) {
        result.recipientsSkippedSent++;
        continue;
      }

      const rawVars =
        rec.vars && typeof rec.vars === "object" && !Array.isArray(rec.vars)
          ? { ...(rec.vars as Record<string, any>) }
          : {};
      const nextName =
        typeof rec.name === "string" && rec.name.trim()
          ? normalizePersonName(rec.name)
          : rec.name;

      const nameChanged = nextName !== rec.name;
      let varsChanged = false;

      if (typeof rawVars.first_name === "string" && rawVars.first_name.trim()) {
        const normalizedFirst = extractPersonFirstName(rawVars.first_name);
        if (normalizedFirst !== rawVars.first_name) {
          rawVars.first_name = normalizedFirst;
          varsChanged = true;
        }
      } else if (typeof nextName === "string" && nextName.trim()) {
        const derivedFirst = extractPersonFirstName(nextName);
        if (derivedFirst && derivedFirst !== rawVars.first_name) {
          rawVars.first_name = derivedFirst;
          varsChanged = true;
        }
      }

      if (!nameChanged && !varsChanged) {
        result.recipientsUnchanged++;
        continue;
      }

      if (!dryRun) {
        await database.campaign_recipients.update({
          where: { id: rec.id },
          data: {
            ...(nameChanged ? { name: nextName } : {}),
            ...(varsChanged ? { vars: rawVars } : {}),
          },
        });
      }
      result.recipientsUpdated++;
    }

    if (recBatch.length < batchSize || newInBatch === 0) break;
    recOffset += recBatch.length;
  }

  return result;
}
