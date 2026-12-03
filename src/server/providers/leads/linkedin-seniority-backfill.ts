import { db } from "@/server/db";
import {
  classifyLeadSeniority,
  isAssistantSupportContact,
  orderDecisionMakersByPrimaryPriority,
} from "@/lib/seniority-classifier";

export interface BackfillLinkedInSeniorityResult {
  dryRun: boolean;
  leadsScanned: number;
  leadsUpdated: number;
  assistantDemotedCount: number;
}

export function reclassifyLinkedInLeadExtra(lead: {
  email?: string | null;
  extra?: any;
}): {
  changed: boolean;
  assistantDemoted: boolean;
  nextEmail?: string | null;
  nextExtra: Record<string, any>;
} {
  const extra =
    lead.extra && typeof lead.extra === "object" && !Array.isArray(lead.extra)
      ? { ...lead.extra }
      : {};
  let changed = false;
  let assistantDemoted = false;
  let nextEmail = lead.email;

  if (Array.isArray(extra.decision_makers) && extra.decision_makers.length > 0) {
    const reclassifiedDms = extra.decision_makers.map((dm: any) => {
      if (!dm || typeof dm !== "object") return dm;
      const computedSeniority = classifyLeadSeniority(dm.title, dm.seniority);
      if (computedSeniority !== dm.seniority) {
        changed = true;
        return { ...dm, seniority: computedSeniority };
      }
      return dm;
    });

    const orderedDms = orderDecisionMakersByPrimaryPriority(reclassifiedDms as any[]);
    const prevFirst = reclassifiedDms[0];
    const nextFirst = orderedDms[0];
    const orderChanged = orderedDms.some((dm, idx) => dm !== reclassifiedDms[idx]);

    if (orderChanged) {
      changed = true;
      if (prevFirst && nextFirst && isAssistantSupportContact(prevFirst.title, prevFirst.seniority)) {
        assistantDemoted = true;
        // Keep primary contact fields aligned with the new non-assistant DM only if email matches safely or primary email is replaced with nextFirst's email
        if (nextFirst.name) extra.founder_name = nextFirst.name;
        if (nextFirst.title) extra.job_title = nextFirst.title;
        if (nextFirst.email) {
          extra.founder_email = nextFirst.email;
          nextEmail = nextFirst.email;
        }
        if (nextFirst.profileUrl) extra.linkedin_profile_url = nextFirst.profileUrl;
      }
    }

    extra.decision_makers = orderedDms;
    const primaryTitle = orderedDms[0]?.title || extra.job_title;
    const primarySeniority = classifyLeadSeniority(primaryTitle, orderedDms[0]?.seniority || extra.seniority);
    if (extra.seniority !== primarySeniority) {
      extra.seniority = primarySeniority;
      changed = true;
    }
  } else {
    const computed = classifyLeadSeniority(extra.job_title, extra.seniority);
    if (extra.seniority !== computed) {
      extra.seniority = computed;
      changed = true;
    }
  }

  return {
    changed,
    assistantDemoted,
    ...(nextEmail !== lead.email ? { nextEmail } : {}),
    nextExtra: extra,
  };
}

/**
 * One-time, idempotent backfill script logic that re-classifies seniority
 * across stored LinkedIn leads.
 */
export async function backfillLinkedInSeniority(options?: {
  dryRun?: boolean;
  batchSize?: number;
  database?: typeof db;
}): Promise<BackfillLinkedInSeniorityResult> {
  const dryRun = Boolean(options?.dryRun);
  const batchSize = Math.max(10, Math.min(options?.batchSize ?? 200, 500));
  const database = options?.database ?? db;

  const result: BackfillLinkedInSeniorityResult = {
    dryRun,
    leadsScanned: 0,
    leadsUpdated: 0,
    assistantDemotedCount: 0,
  };

  const seenLeadIds = new Set<string>();
  let offset = 0;

  while (true) {
    const batch = await database.leads.findMany({
      where: { source: "linkedin" },
      select: { id: true, source: true, email: true, extra: true },
      orderBy: { id: "asc" },
      skip: offset,
      take: batchSize,
    });

    if (batch.length === 0) break;
    let newInBatch = 0;

    for (const lead of batch) {
      if (seenLeadIds.has(lead.id)) continue;
      seenLeadIds.add(lead.id);
      newInBatch++;
      if (lead.source !== "linkedin") continue;
      result.leadsScanned++;

      const res = reclassifyLinkedInLeadExtra({ email: lead.email, extra: lead.extra });
      if (!res.changed) continue;

      if (res.assistantDemoted) {
        result.assistantDemotedCount++;
      }

      if (!dryRun) {
        await database.leads.update({
          where: { id: lead.id },
          data: {
            ...(res.nextEmail !== undefined ? { email: res.nextEmail } : {}),
            extra: res.nextExtra,
          },
        });
      }
      result.leadsUpdated++;
    }

    if (batch.length < batchSize || newInBatch === 0) break;
    offset += batch.length;
  }

  return result;
}
