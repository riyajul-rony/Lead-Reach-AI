import { z } from "zod";
import { db } from "@/server/db";
import { removeQueuedEmailSendJobs } from "@/server/queues";
import { isPrismaInvalidUuidError, shouldRejectInvalidUuid } from "@/lib/route-id";

export const BULK_DELETE_MAX_LEADS = 500;
export const ALLOWED_LEAD_PAGE_SIZES = [25, 50, 100] as const;

export const LEAD_TABLE_SELECT = {
  id: true,
  company_name: true,
  email: true,
  email_status: true,
  email_verification_status: true,
  email_verification_provider: true,
  email_verified_at: true,
  email_source: true,
  additional_emails: true,
  phone: true,
  phone_raw: true,
  website: true,
  rating: true,
  reviews_count: true,
  city: true,
  state: true,
  country: true,
  address: true,
  notes: true,
  tags: true,
  status: true,
  source: true,
  search_id: true,
  facebook_url: true,
  instagram_url: true,
  linkedin_url: true,
  extra: true,
  collected_at: true,
} as const;

export const updateLeadSchema = z
  .object({
    company_name: z.string().trim().min(1, "Company name is required").max(200).optional(),
    email: z
      .union([z.string().trim(), z.null()])
      .optional()
      .refine(
        (val) => val === undefined || val === null || val === "" || z.string().email().safeParse(val).success,
        { message: "Invalid email address format" }
      ),
    phone: z.union([z.string().trim().max(50), z.null()]).optional(),
    website: z.union([z.string().trim().max(500), z.null()]).optional(),
    address: z.union([z.string().trim().max(300), z.null()]).optional(),
    city: z.union([z.string().trim().max(120), z.null()]).optional(),
    state: z.union([z.string().trim().max(120), z.null()]).optional(),
    country: z.union([z.string().trim().max(120), z.null()]).optional(),
    notes: z.union([z.string().trim().max(5000), z.null()]).optional(),
    tags: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
    status: z
      .enum(["new", "contacted", "replied", "bounced", "unsubscribed", "do_not_contact"])
      .optional(),
  })
  .strict();

export type UpdateLeadInput = z.infer<typeof updateLeadSchema>;

export interface LeadListQueryParams {
  page?: number;
  pageSize?: number;
  searchId?: string;
  q?: string;
  source?: string;
  emailStatus?: string;
  listId?: string;
}

export function normalizeLeadPageSize(raw?: number | string | null): number {
  const num = Number(raw);
  if (num === 25 || num === 50 || num === 100) return num;
  if (Number.isFinite(num) && num > 0) {
    return Math.min(100, Math.max(1, Math.floor(num)));
  }
  return 50;
}

export function buildLeadWhereClause(
  userId: string,
  params: LeadListQueryParams
): Record<string, any> {
  const where: Record<string, any> = { user_id: userId };

  if (params.searchId) {
    where.search_id = params.searchId;
  }

  if (params.listId && !shouldRejectInvalidUuid(params.listId)) {
    where.list_members = { some: { list_id: params.listId } };
  }

  if (params.source && ["google_maps", "meta_ads", "linkedin"].includes(params.source)) {
    where.source = params.source;
  }

  if (params.emailStatus === "has_email") {
    where.email = { not: null };
  } else if (params.emailStatus === "missing_email") {
    where.email = null;
  } else if (
    params.emailStatus &&
    ["verified", "catch_all", "unverified"].includes(params.emailStatus)
  ) {
    if (params.emailStatus === "unverified") {
      where.email_verification_status = null;
    } else {
      where.email_verification_status = params.emailStatus;
    }
  } else if (
    params.emailStatus &&
    ["valid", "risky", "invalid", "unknown"].includes(params.emailStatus)
  ) {
    where.email_status = params.emailStatus;
  }

  const q = params.q?.trim();
  if (q) {
    where.OR = [
      { company_name: { contains: q, mode: "insensitive" } },
      { email: { contains: q, mode: "insensitive" } },
      { phone: { contains: q, mode: "insensitive" } },
      { city: { contains: q, mode: "insensitive" } },
      { website: { contains: q, mode: "insensitive" } },
      { address: { contains: q, mode: "insensitive" } },
    ];
  }

  return where;
}

export async function listUserLeads(userId: string, params: LeadListQueryParams = {}) {
  const page = Math.max(1, Math.floor(Number(params.page) || 1));
  const pageSize = normalizeLeadPageSize(params.pageSize);
  const skip = (page - 1) * pageSize;

  const where = buildLeadWhereClause(userId, params);

  const [leads, total] = await Promise.all([
    db.leads.findMany({
      where,
      select: LEAD_TABLE_SELECT,
      orderBy: { collected_at: "desc" },
      skip,
      take: pageSize,
    }),
    db.leads.count({ where }),
  ]);

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  return {
    leads,
    total,
    page,
    pageSize,
    totalPages,
  };
}

export interface RunningCampaignConflictSummary {
  affectedLeadIds: string[];
  queuedCount: number;
  campaigns: Array<{ id: string; name: string }>;
}

/**
 * Checks whether any of the specified leads are currently queued or awaiting follow-up
 * in a running (non-deleted) outreach campaign.
 */
export async function getRunningCampaignConflictsForLeads(
  userId: string,
  leadIds: string[]
): Promise<RunningCampaignConflictSummary> {
  const uniqueIds = Array.from(new Set(leadIds.filter(Boolean)));
  if (uniqueIds.length === 0) {
    return { affectedLeadIds: [], queuedCount: 0, campaigns: [] };
  }

  try {
    const rows = await db.campaign_recipients.findMany({
      where: {
        user_id: userId,
        lead_id: { in: uniqueIds },
        OR: [
          { status: { in: ["queued", "sending"] } },
          { next_followup_at: { not: null } },
        ],
      },
      include: {
        campaign: {
          select: { id: true, name: true, status: true, deleted_at: true },
        },
      },
    });

    const affectedLeadSet = new Set<string>();
    const campaignMap = new Map<string, string>();
    let queuedCount = 0;

    for (const row of rows || []) {
      const camp = row.campaign;
      if (!camp || camp.deleted_at != null) continue;
      if (camp.status !== "running" && camp.status !== "scheduled") continue;
      if (row.lead_id) affectedLeadSet.add(row.lead_id);
      campaignMap.set(camp.id, camp.name || "Untitled Campaign");
      queuedCount++;
    }

    return {
      affectedLeadIds: Array.from(affectedLeadSet),
      queuedCount,
      campaigns: Array.from(campaignMap.entries()).map(([id, name]) => ({ id, name })),
    };
  } catch {
    return { affectedLeadIds: [], queuedCount: 0, campaigns: [] };
  }
}

export async function getUserLeadDetail(userId: string, leadId: string) {
  if (shouldRejectInvalidUuid(leadId)) return null;

  let lead: any = null;
  try {
    lead = await db.leads.findFirst({
      where: { id: leadId, user_id: userId },
      select: LEAD_TABLE_SELECT,
    });
  } catch (err) {
    if (isPrismaInvalidUuidError(err)) return null;
    throw err;
  }

  if (!lead) return null;

  const activeCampaignConflicts = await getRunningCampaignConflictsForLeads(userId, [lead.id]);
  return {
    lead,
    activeCampaignConflicts,
  };
}

export async function updateUserLead(
  userId: string,
  leadId: string,
  rawInput: UpdateLeadInput
) {
  if (shouldRejectInvalidUuid(leadId)) return null;

  let existing: any = null;
  try {
    existing = await db.leads.findFirst({
      where: { id: leadId, user_id: userId },
      select: { id: true, email: true, email_status: true },
    });
  } catch (err) {
    if (isPrismaInvalidUuidError(err)) return null;
    throw err;
  }

  if (!existing) return null;

  const data: Record<string, any> = {};
  if (rawInput.company_name !== undefined) data.company_name = rawInput.company_name;
  if (rawInput.phone !== undefined) data.phone = rawInput.phone ? rawInput.phone : null;
  if (rawInput.website !== undefined) data.website = rawInput.website ? rawInput.website : null;
  if (rawInput.address !== undefined) data.address = rawInput.address ? rawInput.address : null;
  if (rawInput.city !== undefined) data.city = rawInput.city ? rawInput.city : null;
  if (rawInput.state !== undefined) data.state = rawInput.state ? rawInput.state : null;
  if (rawInput.country !== undefined) data.country = rawInput.country ? rawInput.country : null;
  if (rawInput.notes !== undefined) data.notes = rawInput.notes ? rawInput.notes : null;
  if (rawInput.tags !== undefined) data.tags = rawInput.tags;
  if (rawInput.status !== undefined) data.status = rawInput.status;

  if (rawInput.email !== undefined) {
    const normalizedEmail = rawInput.email ? rawInput.email.trim().toLowerCase() : null;
    data.email = normalizedEmail;
    // Whenever a lead's email is edited, reset email_status to "unknown" (or null if cleared)
    data.email_status = normalizedEmail ? "unknown" : null;
    if (normalizedEmail && normalizedEmail !== (existing.email || "").toLowerCase()) {
      data.email_source = "manual";
    }
  }

  const updated = await db.leads.update({
    where: { id: existing.id },
    data,
    select: LEAD_TABLE_SELECT,
  });

  return updated;
}

export interface DeleteLeadsResult {
  deletedCount: number;
  removedFromQueueCount: number;
  clearedFollowupsCount: number;
}

/**
 * Deletes user-owned leads.
 * - Removes ONLY queued/sending `campaign_recipients` from the queue and cancels their BullMQ jobs.
 * - Preserves already-sent/replied/bounced/unsubscribed `campaign_recipients`, `email_messages`, and `tracking_events`
 *   (clearing only `next_followup_at` if a sent recipient still had a scheduled follow-up).
 * - Never decrements `monthly_leads` quota in `usage_counters`.
 */
export async function deleteUserLeads(
  userId: string,
  leadIds: string[]
): Promise<DeleteLeadsResult> {
  const uniqueIds = Array.from(new Set(leadIds.filter((id) => typeof id === "string" && id.trim().length > 0)));
  if (uniqueIds.length === 0) {
    throw new Error("At least one lead ID is required");
  }
  if (uniqueIds.length > BULK_DELETE_MAX_LEADS) {
    throw new Error(`Cannot delete more than ${BULK_DELETE_MAX_LEADS} leads at once`);
  }

  const validQueryIds = uniqueIds.filter((id) => !shouldRejectInvalidUuid(id));
  if (validQueryIds.length === 0) {
    return { deletedCount: 0, removedFromQueueCount: 0, clearedFollowupsCount: 0 };
  }

  let ownedLeads: Array<{ id: string }> = [];
  try {
    ownedLeads = await db.leads.findMany({
      where: { user_id: userId, id: { in: validQueryIds } },
      select: { id: true },
    });
  } catch (err) {
    if (isPrismaInvalidUuidError(err)) {
      return { deletedCount: 0, removedFromQueueCount: 0, clearedFollowupsCount: 0 };
    }
    throw err;
  }

  const ownedIds = ownedLeads.map((l) => l.id).filter(Boolean);
  if (ownedIds.length === 0) {
    return { deletedCount: 0, removedFromQueueCount: 0, clearedFollowupsCount: 0 };
  }

  // 1. Find pending/queued recipients so we can cancel their BullMQ jobs and remove ONLY queued/sending rows
  const pendingRecipients = await db.campaign_recipients.findMany({
    where: {
      user_id: userId,
      lead_id: { in: ownedIds },
      status: { in: ["queued", "sending"] },
    },
    select: { id: true, current_step: true },
  });

  if (pendingRecipients.length > 0) {
    const jobIds = pendingRecipients.map(
      (r: any) => `send_${r.id}_step_${Number(r.current_step || 0)}`
    );
    await removeQueuedEmailSendJobs(jobIds);
  }

  const removedQueueRes = await db.campaign_recipients.deleteMany({
    where: {
      user_id: userId,
      lead_id: { in: ownedIds },
      status: { in: ["queued", "sending"] },
    },
  });

  // 2. For already-sent/replied/bounced recipients, preserve history & logs; only cancel any scheduled follow-up
  const clearedFollowupRes = await db.campaign_recipients.updateMany({
    where: {
      user_id: userId,
      lead_id: { in: ownedIds },
      status: { notIn: ["queued", "sending"] },
      next_followup_at: { not: null },
    },
    data: { next_followup_at: null },
  });

  // 3. Delete the lead rows (DB ON DELETE SET NULL clears lead_id on preserved recipients)
  const deletedRes = await db.leads.deleteMany({
    where: { user_id: userId, id: { in: ownedIds } },
  });

  return {
    deletedCount: Number(deletedRes?.count ?? ownedIds.length),
    removedFromQueueCount: Number(removedQueueRes?.count ?? pendingRecipients.length),
    clearedFollowupsCount: Number(clearedFollowupRes?.count ?? 0),
  };
}
