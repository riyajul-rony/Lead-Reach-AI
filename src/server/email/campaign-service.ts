import { randomBytes } from "node:crypto";
import { db } from "@/server/db";
import { logger } from "@/server/logger";
import { assertLimit } from "@/server/billing/limits";
import { saveCampaignSequence } from "@/server/email/sequence-service";
import { queueEmailDispatch, removeQueuedEmailSendJobs } from "@/server/queues";
import { activeCampaignWhere } from "@/server/email/campaign-filters";
import {
  canUseFollowUps,
  getCampaignFollowUpBlockStatus,
  sanitizeAccount,
} from "@/server/email/account-service";
import {
  computeCampaignWaitingSummary,
  loadExplicitCampaignSenderAccounts,
} from "@/server/email/dispatch-diagnostics";
import { assertWorkspaceLegalAcknowledgement } from "@/server/legal/acknowledgement";
import { assertUserWorkspaceSendingActive } from "@/server/workspace/sending-control";
import { assertTrialActive } from "@/server/billing/trial";
import {
  VariantInput,
  validateVariantInputs,
  getCampaignVariantStats,
} from "@/server/email/variant-service";
import { extractPersonFirstName, normalizePersonName } from "@/lib/person-name";
import { explainEffectiveDailyLimit } from "@/lib/mailbox-daily-limit";
import { isPrismaInvalidUuidError, shouldRejectInvalidUuid } from "@/lib/route-id";

export class CampaignNotFoundError extends Error {
  status = 404;
  constructor(message = "Campaign not found") {
    super(message);
    this.name = "CampaignNotFoundError";
  }
}

export class CampaignConflictError extends Error {
  status = 409;
  constructor(message = "Only draft campaigns can be updated") {
    super(message);
    this.name = "CampaignConflictError";
  }
}

export interface RecipientInput {
  email: string;
  name?: string;
  company?: string;
  website?: string;
  lead_id?: string;
  vars?: Record<string, any>;
}

export interface AccountAllocationInput {
  accountId: string;
  leadCount: number;
  dailyLimit?: number;
  minWaitMinutes?: number;
  maxWaitMinutes?: number;
}

export interface CreateCampaignStepInput {
  step_no: number;
  delay_days: number;
  subject?: string;
  body: string;
  same_thread?: boolean;
  trackingOpen?: boolean;
  trackingClick?: boolean;
  tracking_open?: boolean;
  tracking_click?: boolean;
}

export interface CreateCampaignInput {
  name: string;
  mode: "ai" | "custom";
  senderAccountIds: string[];
  recipientSource: "leads" | "sheet" | "csv" | "paste" | "manual";
  sourceRef?: any;
  recipients: RecipientInput[];
  subjectTemplate?: string;
  bodyTemplate?: string;
  steps?: CreateCampaignStepInput[];
  variants?: VariantInput[];
  presetMode?: "safe" | "balanced" | "aggressive";
  daysOfWeek?: number[];
  trackingOpen?: boolean;
  trackingClick?: boolean;
  trackingDomainId?: string | null;
  dailyLeadLimit?: number;
  previewApproved?: boolean;
  aiConfig?: {
    systemPrompt?: string;
    goalOrOffer?: string;
    tone?: string;
    textModel?: string;
  };
  openaiKeyId?: string;
  textModel?: string;
  sendWindow?: {
    startHour: number; // e.g. 9
    endHour: number;   // e.g. 18
  };
  timezone: string;
  jitterMinSec?: number;
  jitterMaxSec?: number;
  senderAddressFooter?: string;
  launchNow?: boolean;
  accountAllocations?: AccountAllocationInput[];
}

export async function createOutreachCampaign(userId: string, input: CreateCampaignInput) {
  await assertLimit(userId, "max_campaigns", 1);

  if (!input.name?.trim()) {
    throw new Error("Campaign name is required");
  }

  if (!input.senderAccountIds || input.senderAccountIds.length === 0) {
    throw new Error("At least one sender email account must be selected");
  }

  if (input.variants && Array.isArray(input.variants) && input.variants.length > 0) {
    validateVariantInputs(input.variants);
  }

  // Validate custom tracking domain ownership & verified status if explicitly specified
  let validatedTrackingDomainId: string | null = null;
  if (input.trackingDomainId) {
    const td = await db.tracking_domains.findFirst({
      where: {
        id: input.trackingDomainId,
        user_id: userId,
      },
      select: { id: true, status: true, domain: true },
    });
    if (!td) {
      throw new Error("Selected custom tracking domain not found.");
    }
    if (td.status !== "verified") {
      throw new Error(
        `Custom tracking domain (${td.domain}) is not verified yet. Please verify its CNAME DNS record first.`
      );
    }
    validatedTrackingDomainId = td.id;
  }

  // Verify accounts belong to user, are active, and are not legacy OAuth mailboxes
  const userAccounts = await db.email_accounts.findMany({
    where: { user_id: userId, status: "active" },
  });
  const validAccountIds = userAccounts
    .filter((a: any) => a.provider !== "gmail_api")
    .map((a: any) => a.id)
    .filter((id: string) => input.senderAccountIds.includes(id));

  if (validAccountIds.length === 0) {
    throw new Error("No active SMTP/IMAP sender email accounts selected");
  }

  // Pre-launch Reply Detection Guard: block launch if follow-up steps exist but sender fails canUseFollowUps
  const userAccountMap = new Map<string, any>(userAccounts.map((a: any) => [a.id, a]));
  const selectedAccounts = userAccounts
    .filter((a: any) => validAccountIds.includes(a.id))
    .map((a: any) =>
      a.reply_inbox_account_id && !a.reply_inbox
        ? { ...a, reply_inbox: userAccountMap.get(a.reply_inbox_account_id) || null }
        : a
    );
  const hasFollowupSteps = Array.isArray(input.steps) && input.steps.length > 0;
  if (input.launchNow && hasFollowupSteps) {
    for (const acc of selectedAccounts) {
      const check = canUseFollowUps(acc);
      if (!check.allowed) {
        throw new Error(check.errorMessage);
      }
    }
  }

  // Load suppressions only for candidate recipients in this batch
  const candidateEmails = Array.from(
    new Set(
      input.recipients
        .map((r) => (r.email || "").toLowerCase().trim())
        .filter((e) => e.length > 3 && e.includes("@"))
    )
  );

  const userSuppressions = candidateEmails.length > 0
    ? await db.suppressions.findMany({
        where: {
          user_id: userId,
          email: { in: candidateEmails },
        },
        select: { email: true },
      })
    : [];
  const suppressedSet = new Set(userSuppressions.map((s: any) => s.email.toLowerCase().trim()));

  // Deduplicate and filter recipients
  const seenEmails = new Set<string>();
  const validRecipients: RecipientInput[] = [];
  let suppressedCount = 0;

  for (const r of input.recipients) {
    const cleanEmail = (r.email || "").toLowerCase().trim();
    if (!cleanEmail || !cleanEmail.includes("@")) continue;

    if (suppressedSet.has(cleanEmail)) {
      suppressedCount++;
      continue;
    }

    if (seenEmails.has(cleanEmail)) continue;
    seenEmails.add(cleanEmail);

    validRecipients.push({
      ...r,
      email: cleanEmail,
    });
  }

  if (validRecipients.length === 0) {
    throw new Error(
      suppressedCount > 0
        ? `All ${suppressedCount} recipients were skipped due to suppressions / unsubscribes.`
        : "No valid recipient email addresses provided."
    );
  }

  if (input.launchNow) {
    await assertTrialActive(userId);
    await assertUserWorkspaceSendingActive(userId);
    await assertWorkspaceLegalAcknowledgement(userId);
  }

  // Create campaign record
  const campaign = await db.outreach_campaigns.create({
    data: {
      user_id: userId,
      name: input.name.trim(),
      mode: input.mode,
      status: input.launchNow ? "running" : "draft",
      recipient_source: input.recipientSource,
      source_ref: {
        ...(input.sourceRef || {}),
        sender_account_ids: validAccountIds,
        suppressed_filtered: suppressedCount,
      },
      subject_template: input.subjectTemplate,
      body_template: input.bodyTemplate,
      ai_config: input.aiConfig || null,
      openai_key_id: input.openaiKeyId || null,
      text_model: input.textModel || input.aiConfig?.textModel || "gpt-4o-mini",
      send_window: input.sendWindow || { startHour: 9, endHour: 18 },
      timezone: input.timezone || "UTC",
      jitter_min_sec: Math.max(input.jitterMinSec ?? 120, 30),
      jitter_max_sec: Math.min(input.jitterMaxSec ?? 300, 600),
      tracking_open: Boolean(input.trackingOpen),
      tracking_click: Boolean(input.trackingClick),
      tracking_domain_id: validatedTrackingDomainId,
      preset_mode: input.presetMode || "balanced",
      days_of_week: input.daysOfWeek && input.daysOfWeek.length > 0 ? input.daysOfWeek : [1, 2, 3, 4, 5],
      daily_lead_limit: input.dailyLeadLimit || null,
      launched_at: input.launchNow ? new Date() : null,
    },
  });

  // Link accounts in outreach_campaign_accounts
  try {
    await db.outreach_campaign_accounts.createMany({
      data: validAccountIds.map((accId: string) => ({
        campaign_id: campaign.id,
        email_account_id: accId,
      })),
    });
  } catch (err) {
    logger.warn({ err }, "Could not bulk-insert campaign accounts (continuing)");
  }

  // Save follow-up sequence steps to canonical campaign_steps via saveCampaignSequence
  if (input.steps && Array.isArray(input.steps) && input.steps.length > 0) {
    await saveCampaignSequence(
      userId,
      campaign.id,
      `${input.name} Sequence`,
      input.steps.map((s, idx) => ({
        step_no: s.step_no || idx + 1,
        delay_days: s.delay_days || 3,
        mode: input.mode,
        subject_template: s.same_thread ? "Re: {{previous_subject}}" : (s.subject || "Re: {{previous_subject}}"),
        body_template: s.body,
        tracking_open: Boolean(s.trackingOpen ?? s.tracking_open),
        tracking_click: Boolean(s.trackingClick ?? s.tracking_click),
      }))
    );
  }

  // Save A/B test variants if provided (supports step 0 and/or follow-up steps)
  if (input.variants && Array.isArray(input.variants) && input.variants.length > 0 && db.campaign_variants?.createMany) {
    await db.campaign_variants.createMany({
      data: input.variants.map((v) => ({
        campaign_id: campaign.id,
        step_no: v.step_no ?? 0,
        label: String(v.label).trim(),
        subject_template: v.subject_template ?? input.subjectTemplate ?? null,
        body_template: v.body_template ?? input.bodyTemplate ?? null,
        weight: Math.max(1, Math.floor(v.weight ?? 50)),
        is_active: v.is_active !== false,
      })),
    });
  }

  // Update email accounts sending limits if provided in allocations (strictly scoped to user's valid accounts)
  if (input.accountAllocations && Array.isArray(input.accountAllocations)) {
    for (const alloc of input.accountAllocations) {
      if (
        alloc.accountId &&
        validAccountIds.includes(alloc.accountId) &&
        (alloc.dailyLimit || alloc.minWaitMinutes || alloc.maxWaitMinutes)
      ) {
        try {
          const targetAcc = userAccountMap.get(alloc.accountId);
          const updateData: any = {};
          if (alloc.dailyLimit) {
            const limitInfo = explainEffectiveDailyLimit(targetAcc);
            const hardBound = limitInfo.planType === "free_gmail" ? limitInfo.hardCap : 500;
            const requested = Math.min(Math.max(Math.floor(alloc.dailyLimit), 5), hardBound);
            updateData.daily_limit = requested;
            if (requested <= limitInfo.allowedCap) {
              updateData.user_daily_limit = requested;
            }
          }
          if (alloc.minWaitMinutes) {
            updateData.min_gap_seconds = Math.max(Math.round(alloc.minWaitMinutes * 60), 30);
            updateData.gap_seconds = updateData.min_gap_seconds;
          }
          if (alloc.maxWaitMinutes) {
            updateData.max_gap_seconds = Math.max(
              Math.round(alloc.maxWaitMinutes * 60),
              updateData.min_gap_seconds || 30
            );
          }
          await db.email_accounts.update({
            where: { id: alloc.accountId, user_id: userId },
            data: updateData,
          });
        } catch {}
      }
    }
  }

  // Build assigned accounts list based on allocated lead counts (or fallback to round-robin)
  const assignedAccountList: string[] = [];
  if (input.accountAllocations && Array.isArray(input.accountAllocations)) {
    for (const alloc of input.accountAllocations) {
      if (validAccountIds.includes(alloc.accountId)) {
        const count = Math.max(0, Math.floor(alloc.leadCount || 0));
        for (let i = 0; i < count; i++) {
          assignedAccountList.push(alloc.accountId);
        }
      }
    }
  }

  // Lookup linked LinkedIn lead IDs so their recipient names and first_name merge tags are normalized
  const candidateLeadIds = Array.from(
    new Set(validRecipients.map((r) => r.lead_id).filter((id): id is string => Boolean(id)))
  );
  const linkedInLeadIds = new Set<string>();
  if (candidateLeadIds.length > 0 && typeof (db as any).leads?.findMany === "function") {
    try {
      const liRows = await db.leads.findMany({
        where: {
          id: { in: candidateLeadIds },
          user_id: userId,
          source: "linkedin",
        },
        select: { id: true },
      });
      for (const row of liRows) {
        if (row?.id) linkedInLeadIds.add(row.id);
      }
    } catch {
      // Fall back cleanly in tests or minimal mocks
    }
  }

  // Pre-assign accounts in round-robin and insert recipients with unguessable tokens
  const recipientRecords = validRecipients.map((rec, idx) => {
    const assignedAccountId = assignedAccountList[idx] || validAccountIds[idx % validAccountIds.length];
    const unguessableToken = randomBytes(16).toString("hex");
    const isLinkedInRec = Boolean(rec.lead_id && linkedInLeadIds.has(rec.lead_id));
    const normalizedRecName =
      rec.name && isLinkedInRec ? normalizePersonName(rec.name) : rec.name || "";
    const mergedVars = { ...(rec.vars || {}) };
    if (isLinkedInRec && typeof mergedVars.first_name === "string" && mergedVars.first_name.trim()) {
      mergedVars.first_name = extractPersonFirstName(mergedVars.first_name);
    }

    return {
      user_id: userId,
      campaign_id: campaign.id,
      lead_id: rec.lead_id || null,
      email: rec.email,
      name: normalizedRecName || null,
      company: rec.company || null,
      vars: {
        first_name: normalizedRecName
          ? isLinkedInRec
            ? extractPersonFirstName(normalizedRecName)
            : normalizedRecName.split(" ")[0]
          : "",
        company_name: rec.company || "",
        website: rec.website || "",
        ...mergedVars,
      },
      assigned_account_id: assignedAccountId,
      status: "queued",
      unsubscribe_token: unguessableToken,
      preview_approved: input.previewApproved ?? true,
      attempts: 0,
    };
  });

  // Bulk save recipients
  await db.campaign_recipients.createMany({
    data: recipientRecords,
  });

  logger.info(
    {
      campaignId: campaign.id,
      recipients: recipientRecords.length,
      suppressed: suppressedCount,
      inboxes: validAccountIds.length,
    },
    "Created outreach campaign successfully"
  );

  if (input.launchNow) {
    queueEmailDispatch(campaign.id).catch((err) => {
      logger.warn({ err, campaignId: campaign.id }, "Could not enqueue launch dispatch job");
    });
  }

  return {
    campaign,
    recipientsCount: recipientRecords.length,
    suppressedCount,
    senderAccountsCount: validAccountIds.length,
  };
}

export async function getCampaignDetails(userId: string, campaignId: string) {
  if (shouldRejectInvalidUuid(campaignId)) {
    return null;
  }

  let campaign: any = null;
  try {
    campaign = await db.outreach_campaigns.findFirst({
      where: activeCampaignWhere({ id: campaignId, user_id: userId }),
    });
  } catch (err) {
    if (isPrismaInvalidUuidError(err)) return null;
    throw err;
  }

  if (!campaign) return null;

  // Load recipients
  const recipients = await db.campaign_recipients.findMany({
    where: { campaign_id: campaignId, user_id: userId },
    take: 150,
  });

  // Compute status metrics: dispatched & initialSent come from monotonic counters / immutable send log;
  // replied, bounced, unsubscribed are separate outcome metrics.
  const [
    total,
    queuedOnly,
    sendingOnly,
    replied,
    bounced,
    unsubscribed,
    failed,
    opened,
    clicked,
  ] = await Promise.all([
    db.campaign_recipients.count({ where: { campaign_id: campaignId } }),
    db.campaign_recipients.count({ where: { campaign_id: campaignId, status: "queued" } }),
    db.campaign_recipients.count({ where: { campaign_id: campaignId, status: "sending" } }),
    db.campaign_recipients.count({ where: { campaign_id: campaignId, status: "replied" } }),
    db.campaign_recipients.count({ where: { campaign_id: campaignId, status: "bounced" } }),
    db.campaign_recipients.count({ where: { campaign_id: campaignId, status: "unsubscribed" } }),
    db.campaign_recipients.count({ where: { campaign_id: campaignId, status: "failed" } }),
    db.campaign_recipients.count({ where: { campaign_id: campaignId, open_count: { gt: 0 } } }),
    db.campaign_recipients.count({ where: { campaign_id: campaignId, click_count: { gt: 0 } } }),
  ]);
  const queued = queuedOnly + sendingOnly;

  const waitingStatus = await computeCampaignWaitingSummary({
    campaign,
    queuedCount: queuedOnly,
    sendingCount: sendingOnly,
  }).catch(() => ({ waitingSummary: null }));

  // Load sender accounts (strictly scoped and sanitized to strip encrypted credentials)
  const rawSenderAccounts = await loadExplicitCampaignSenderAccounts(campaign);
  const senderAccounts = rawSenderAccounts.map(sanitizeAccount);

  // Load campaign steps
  let steps: any[] = [];
  try {
    if (db.campaign_steps?.findMany) {
      steps = await db.campaign_steps.findMany({
        where: { campaign_id: campaignId },
        orderBy: { step_no: "asc" },
      });
    }
  } catch {}

  // Cross-check / fallback against immutable email_messages send log when monotonic counter is 0
  let logDispatched = 0;
  let logInitialSent = 0;
  const logStepCounts = new Map<number, number>();
  const recipientIds = recipients.map((r: any) => r.id).filter(Boolean);
  if (recipientIds.length > 0 && db.email_messages?.findMany) {
    try {
      const sentMsgs = await db.email_messages.findMany({
        where: {
          recipient_id: { in: recipientIds },
          direction: "out",
          status: "sent",
        },
        select: { recipient_id: true, step_no: true },
      });
      const initialRecipientSet = new Set<string>();
      for (const m of sentMsgs || []) {
        logDispatched++;
        const sNo = Number(m.step_no ?? 0);
        logStepCounts.set(sNo, (logStepCounts.get(sNo) || 0) + 1);
        if (sNo === 0 && m.recipient_id) {
          initialRecipientSet.add(m.recipient_id);
        }
      }
      logInitialSent = initialRecipientSet.size;
    } catch {}
  }

  const dispatched = Math.max(Number(campaign.dispatched_count || 0), logDispatched);
  const initialSent = Math.max(Number(campaign.initial_sent_count || 0), logInitialSent);
  const reachedDenominator = initialSent > 0 ? initialSent : dispatched;

  const stepsWithStats = steps.map((st: any) => ({
    ...st,
    sent_count: Math.max(Number(st.sent_count || 0), logStepCounts.get(Number(st.step_no)) || 0),
  }));

  const followUpBlockStatus = getCampaignFollowUpBlockStatus(rawSenderAccounts, stepsWithStats.length);

  // Load A/B test variant performance stats
  const variantStats = await getCampaignVariantStats(campaignId).catch(() => []);

  return {
    campaign,
    stats: {
      total,
      queued,
      sent: dispatched,
      dispatched,
      initialSent,
      replied,
      bounced,
      unsubscribed,
      failed,
      opened,
      clicked,
      replyRate: reachedDenominator > 0 ? ((replied / reachedDenominator) * 100).toFixed(1) : "0.0",
      bounceRate: reachedDenominator > 0 ? ((bounced / reachedDenominator) * 100).toFixed(1) : "0.0",
      unsubscribeRate: reachedDenominator > 0 ? ((unsubscribed / reachedDenominator) * 100).toFixed(1) : "0.0",
      openRate: reachedDenominator > 0 ? ((opened / reachedDenominator) * 100).toFixed(1) : "0.0",
      clickRate: reachedDenominator > 0 ? ((clicked / reachedDenominator) * 100).toFixed(1) : "0.0",
    },
    senderAccounts,
    recipients,
    steps: stepsWithStats,
    variantStats,
    waitingStatus,
    followUpBlockStatus,
  };
}

export async function listCampaigns(userId: string) {
  const campaigns = await db.outreach_campaigns.findMany({
    where: activeCampaignWhere({ user_id: userId }),
    orderBy: { created_at: "desc" },
  });

  const campaignIds = campaigns.map((c: any) => c.id);
  const stepCountsMap = new Map<string, number>();
  const campaignAccountIdsMap = new Map<string, string[]>();
  const accountsById = new Map<string, any>();

  if (campaignIds.length > 0) {
    try {
      const [stepRows, linkRows, userAccounts] = await Promise.all([
        db.campaign_steps?.findMany
          ? db.campaign_steps.findMany({
              where: { campaign_id: { in: campaignIds } },
              select: { campaign_id: true, step_no: true },
            })
          : Promise.resolve([]),
        db.outreach_campaign_accounts?.findMany
          ? db.outreach_campaign_accounts.findMany({
              where: { campaign_id: { in: campaignIds } },
              select: { campaign_id: true, email_account_id: true },
            })
          : Promise.resolve([]),
        db.email_accounts?.findMany
          ? db.email_accounts.findMany({
              where: { user_id: userId },
              select: {
                id: true,
                from_email: true,
                provider: true,
                status: true,
                last_error: true,
                imap_check_status: true,
                imap_check_error: true,
                reply_inbox_account_id: true,
              },
            })
          : Promise.resolve([]),
      ]);

      for (const s of stepRows || []) {
        stepCountsMap.set(s.campaign_id, (stepCountsMap.get(s.campaign_id) || 0) + 1);
      }
      for (const l of linkRows || []) {
        if (!l?.campaign_id || !l?.email_account_id) continue;
        const arr = campaignAccountIdsMap.get(l.campaign_id) || [];
        arr.push(l.email_account_id);
        campaignAccountIdsMap.set(l.campaign_id, arr);
      }
      for (const a of userAccounts || []) {
        accountsById.set(a.id, a);
      }
      for (const [id, a] of accountsById.entries()) {
        if (a.reply_inbox_account_id && !a.reply_inbox) {
          accountsById.set(id, { ...a, reply_inbox: accountsById.get(a.reply_inbox_account_id) || null });
        }
      }
    } catch {}
  }

  const campaignsWithStats = await Promise.all(
    campaigns.map(async (c: any) => {
      const [total, queued, replied, bounced, unsubscribed, failed, opened] = await Promise.all([
        db.campaign_recipients.count({ where: { campaign_id: c.id } }),
        db.campaign_recipients.count({ where: { campaign_id: c.id, status: "queued" } }),
        db.campaign_recipients.count({ where: { campaign_id: c.id, status: "replied" } }),
        db.campaign_recipients.count({ where: { campaign_id: c.id, status: "bounced" } }),
        db.campaign_recipients.count({ where: { campaign_id: c.id, status: "unsubscribed" } }),
        db.campaign_recipients.count({ where: { campaign_id: c.id, status: "failed" } }),
        db.campaign_recipients.count({ where: { campaign_id: c.id, open_count: { gt: 0 } } }),
      ]);
      const dispatched = Number(c.dispatched_count || 0);
      const initialSent = Number(c.initial_sent_count || 0);

      const waitingStatus =
        c.status === "running"
          ? await computeCampaignWaitingSummary({
              campaign: c,
              queuedCount: queued,
            }).catch(() => ({ waitingSummary: null }))
          : { waitingSummary: null };

      const linkedIds = campaignAccountIdsMap.get(c.id) || [];
      const fallbackIds: string[] = Array.isArray(c.source_ref?.sender_account_ids)
        ? c.source_ref.sender_account_ids
        : [];
      const effectiveIds = linkedIds.length > 0 ? linkedIds : fallbackIds;
      const campaignMailboxes = effectiveIds.map((id) => accountsById.get(id)).filter(Boolean);
      const stepsCount = stepCountsMap.get(c.id) || 0;
      const fuBlock = getCampaignFollowUpBlockStatus(campaignMailboxes, stepsCount);

      return {
        ...c,
        totalRecipients: total,
        queuedCount: queued,
        sentCount: dispatched,
        dispatchedCount: dispatched,
        initialSentCount: initialSent,
        repliesCount: replied,
        bouncedCount: bounced,
        unsubscribedCount: unsubscribed,
        failedCount: failed,
        openedCount: opened,
        waitingSummary: waitingStatus.waitingSummary,
        followupBlocked: fuBlock.blocked,
        followupBlockedReason: fuBlock.errorMessage,
      };
    })
  );

  return campaignsWithStats;
}

export async function updateCampaignStatus(
  userId: string,
  campaignId: string,
  status: "draft" | "running" | "paused" | "completed" | "cancelled"
) {
  if (shouldRejectInvalidUuid(campaignId)) {
    throw new CampaignNotFoundError();
  }

  let campaign: any = null;
  try {
    campaign = await db.outreach_campaigns.findFirst({
      where: activeCampaignWhere({ id: campaignId, user_id: userId }),
    });
  } catch (err) {
    if (isPrismaInvalidUuidError(err)) throw new CampaignNotFoundError();
    throw err;
  }

  if (!campaign) {
    throw new CampaignNotFoundError();
  }

  if (status === "running" && campaign.status !== "running") {
    await assertTrialActive(userId);
    await assertUserWorkspaceSendingActive(userId);
    await assertWorkspaceLegalAcknowledgement(userId);
  }

  if (status === "running") {
    const stepsCount = await db.campaign_steps.count({
      where: { campaign_id: campaignId },
    });
    if (stepsCount > 0) {
      const campaignAccounts = await loadExplicitCampaignSenderAccounts(campaign);
      for (const acc of campaignAccounts) {
        const check = canUseFollowUps(acc);
        if (!check.allowed) {
          throw new Error(check.errorMessage);
        }
      }
    }
  }

  const updated = await db.outreach_campaigns.update({
    where: { id: campaignId },
    data: {
      status,
      launched_at: status === "running" && !campaign.launched_at ? new Date() : campaign.launched_at,
    },
  });

  if (status === "running") {
    queueEmailDispatch(campaignId).catch((err) => {
      logger.warn({ err, campaignId }, "Could not enqueue dispatch job on status update");
    });
  }

  return updated;
}

export async function deleteCampaign(userId: string, campaignId: string) {
  if (shouldRejectInvalidUuid(campaignId)) {
    throw new CampaignNotFoundError();
  }

  let campaign: any = null;
  try {
    campaign = await db.outreach_campaigns.findFirst({
      where: activeCampaignWhere({ id: campaignId, user_id: userId }),
    });
  } catch (err) {
    if (isPrismaInvalidUuidError(err)) throw new CampaignNotFoundError();
    throw err;
  }

  if (!campaign) {
    throw new CampaignNotFoundError();
  }

  // Enforce rule: a running campaign must be paused first before it can be deleted.
  if (campaign.status === "running" || campaign.status === "scheduled") {
    throw new Error("Pause this campaign before deleting it.");
  }

  // Best-effort cancellation of any pending BullMQ send / follow-up jobs
  try {
    const [pendingRecipients, steps] = await Promise.all([
      db.campaign_recipients.findMany({
        where: { campaign_id: campaignId, user_id: userId },
        select: { id: true, status: true, current_step: true, next_followup_at: true },
      }),
      db.campaign_steps?.findMany
        ? db.campaign_steps.findMany({
            where: { campaign_id: campaignId },
            select: { step_no: true },
          })
        : Promise.resolve([]),
    ]);

    const stepNos = (steps || []).map((s: any) => Number(s.step_no)).filter((n: number) => n > 0);
    const jobIds: string[] = [];
    for (const r of pendingRecipients || []) {
      if (r.status === "queued" || r.status === "sending") {
        jobIds.push(`send_${r.id}_step_${Number(r.current_step || 0)}`);
      }
      if (r.next_followup_at) {
        for (const sNo of stepNos) {
          jobIds.push(`followup_${r.id}_step_${sNo}`);
        }
      }
    }
    if (jobIds.length > 0) {
      await removeQueuedEmailSendJobs(jobIds);
    }
  } catch {
    // Non-fatal queue cleanup
  }

  // Cancel all scheduled initial sends and follow-ups while keeping send logs & suppressions intact
  const cancelledInitial = await db.campaign_recipients.updateMany({
    where: {
      campaign_id: campaignId,
      user_id: userId,
      status: { in: ["queued", "sending"] },
    },
    data: {
      status: "skipped",
      next_followup_at: null,
      scheduled_at: null,
    },
  });

  await db.campaign_recipients.updateMany({
    where: {
      campaign_id: campaignId,
      user_id: userId,
      next_followup_at: { not: null },
    },
    data: {
      next_followup_at: null,
    },
  });

  const deletedAt = new Date();
  await db.outreach_campaigns.update({
    where: { id: campaignId },
    data: {
      deleted_at: deletedAt,
      status: "cancelled",
    },
  });

  logger.info(
    { campaignId, userId, cancelledQueued: cancelledInitial?.count ?? 0 },
    "Soft-deleted outreach campaign and cancelled scheduled sends/follow-ups"
  );

  return {
    id: campaignId,
    deletedAt: deletedAt.toISOString(),
    cancelledQueuedCount: cancelledInitial?.count ?? 0,
  };
}

export interface DuplicateCampaignResult {
  campaign: any;
  recipientsCount: number;
  excludedLeadsCount: number;
  excludedLeadsBreakdown: {
    suppressed: number;
    unsubscribed: number;
    bounced: number;
  };
  excludedMailboxesCount: number;
  excludedMailboxes: Array<{ id: string; email: string | null; reason: string }>;
}

/**
 * Duplicates a non-deleted campaign into a clean draft ("Copy of <name>")
 * with the same settings, sequence, templates, A/B variants, and active mailboxes.
 * Never copies sent stats, replies, send logs, or tracking events.
 */
export async function duplicateCampaign(
  userId: string,
  campaignId: string,
  options: { includeLeads?: boolean } = {}
): Promise<DuplicateCampaignResult> {
  if (shouldRejectInvalidUuid(campaignId)) {
    throw new CampaignNotFoundError();
  }

  let source: any = null;
  try {
    source = await db.outreach_campaigns.findFirst({
      where: activeCampaignWhere({ id: campaignId, user_id: userId }),
    });
  } catch (err) {
    if (isPrismaInvalidUuidError(err)) throw new CampaignNotFoundError();
    throw err;
  }

  if (!source) {
    throw new CampaignNotFoundError();
  }

  const [linkRows, userAccounts, sourceSteps, sourceVariants] = await Promise.all([
    db.outreach_campaign_accounts?.findMany
      ? db.outreach_campaign_accounts.findMany({
          where: { campaign_id: campaignId },
          select: { email_account_id: true },
        })
      : Promise.resolve([]),
    db.email_accounts.findMany({
      where: { user_id: userId },
    }),
    db.campaign_steps?.findMany
      ? db.campaign_steps.findMany({
          where: { campaign_id: campaignId },
          orderBy: { step_no: "asc" },
        })
      : Promise.resolve([]),
    db.campaign_variants?.findMany
      ? db.campaign_variants.findMany({
          where: { campaign_id: campaignId },
        })
      : Promise.resolve([]),
  ]);

  const accountById = new Map<string, any>(userAccounts.map((a: any) => [a.id, a]));
  const linkedIds = (linkRows || []).map((l: any) => l.email_account_id).filter(Boolean);
  const fallbackIds = Array.isArray(source.source_ref?.sender_account_ids)
    ? source.source_ref.sender_account_ids.filter(Boolean)
    : [];
  const originalMailboxIds = Array.from(
    new Set(linkedIds.length > 0 ? linkedIds : fallbackIds)
  ) as string[];

  const validAccountIds: string[] = [];
  const excludedMailboxes: Array<{ id: string; email: string | null; reason: string }> = [];

  for (const accId of originalMailboxIds) {
    const acc = accountById.get(accId);
    if (!acc) {
      excludedMailboxes.push({ id: accId, email: null, reason: "deleted" });
    } else if (acc.provider === "gmail_api") {
      excludedMailboxes.push({
        id: accId,
        email: acc.from_email || null,
        reason: "disconnected (legacy OAuth)",
      });
    } else if (acc.status !== "active") {
      excludedMailboxes.push({
        id: accId,
        email: acc.from_email || null,
        reason: `status: ${acc.status}`,
      });
    } else {
      validAccountIds.push(accId);
    }
  }

  // Verify tracking domain still exists & is verified
  let copiedTrackingDomainId: string | null = null;
  if (source.tracking_domain_id && db.tracking_domains?.findFirst) {
    const td = await db.tracking_domains
      .findFirst({
        where: { id: source.tracking_domain_id, user_id: userId, status: "verified" },
        select: { id: true },
      })
      .catch(() => null);
    if (td) copiedTrackingDomainId = td.id;
  }

  // Copy clean source_ref without stale sent/suppressed counters
  const cleanSourceRef: Record<string, any> =
    source.source_ref && typeof source.source_ref === "object"
      ? { ...source.source_ref }
      : {};
  delete cleanSourceRef.suppressed_filtered;
  cleanSourceRef.sender_account_ids = validAccountIds;
  cleanSourceRef.duplicated_from_campaign_id = source.id;

  const copiedName = source.name.startsWith("Copy of ")
    ? source.name
    : `Copy of ${source.name}`;

  const draftCampaign = await db.outreach_campaigns.create({
    data: {
      user_id: userId,
      workspace_id: source.workspace_id || null,
      name: copiedName,
      mode: source.mode,
      status: "draft",
      recipient_source: source.recipient_source || "leads",
      source_ref: cleanSourceRef,
      subject_template: source.subject_template ?? null,
      body_template: source.body_template ?? null,
      ai_config: source.ai_config ?? null,
      openai_key_id: source.openai_key_id ?? null,
      text_model: source.text_model ?? null,
      send_window: source.send_window ?? { startHour: 9, endHour: 18 },
      timezone: source.timezone || "UTC",
      jitter_min_sec: source.jitter_min_sec ?? 120,
      jitter_max_sec: source.jitter_max_sec ?? 300,
      tracking_open: Boolean(source.tracking_open),
      tracking_click: Boolean(source.tracking_click),
      tracking_domain_id: copiedTrackingDomainId,
      preset_mode: source.preset_mode ?? "balanced",
      allocation_mode: source.allocation_mode ?? "round_robin",
      days_of_week:
        Array.isArray(source.days_of_week) && source.days_of_week.length > 0
          ? source.days_of_week
          : [1, 2, 3, 4, 5],
      daily_lead_limit: source.daily_lead_limit ?? null,
      dispatched_count: 0,
      initial_sent_count: 0,
      launched_at: null,
      completed_at: null,
      start_at: null,
      deleted_at: null,
    },
  });

  if (validAccountIds.length > 0 && db.outreach_campaign_accounts?.createMany) {
    await db.outreach_campaign_accounts.createMany({
      data: validAccountIds.map((accId) => ({
        campaign_id: draftCampaign.id,
        email_account_id: accId,
      })),
    });
  }

  // Copy sequence steps with sent_count reset to 0
  if (Array.isArray(sourceSteps) && sourceSteps.length > 0 && db.campaign_steps?.createMany) {
    await db.campaign_steps.createMany({
      data: sourceSteps.map((s: any) => ({
        campaign_id: draftCampaign.id,
        step_no: s.step_no,
        delay_days: s.delay_days,
        mode: s.mode || source.mode,
        subject_template: s.subject_template ?? null,
        body_template: s.body_template ?? null,
        ai_instruction: s.ai_instruction ?? null,
        tracking_open: s.tracking_open ?? false,
        tracking_click: s.tracking_click ?? false,
        sent_count: 0,
      })),
    });
  }

  // Copy A/B variants without stats
  if (Array.isArray(sourceVariants) && sourceVariants.length > 0 && db.campaign_variants?.createMany) {
    await db.campaign_variants.createMany({
      data: sourceVariants.map((v: any) => ({
        campaign_id: draftCampaign.id,
        step_no: v.step_no ?? 0,
        label: v.label,
        subject_template: v.subject_template ?? null,
        body_template: v.body_template ?? null,
        weight: v.weight ?? 50,
        is_active: v.is_active !== false,
      })),
    });
  }

  // Optionally copy leads, strictly excluding suppressed, unsubscribed, and hard-bounced emails
  let recipientsCount = 0;
  let suppressedExcluded = 0;
  let unsubscribedExcluded = 0;
  let bouncedExcluded = 0;

  if (options.includeLeads) {
    const sourceRecipients = await db.campaign_recipients.findMany({
      where: { campaign_id: campaignId, user_id: userId },
    });

    const candidateEmails = Array.from(
      new Set(
        (sourceRecipients || [])
          .map((r: any) => String(r.email || "").toLowerCase().trim())
          .filter((e: string) => e.includes("@"))
      )
    );

    const [suppressionRows, blockedHistoryRows] = await Promise.all([
      candidateEmails.length > 0
        ? db.suppressions.findMany({
            where: { user_id: userId, email: { in: candidateEmails } },
          })
        : Promise.resolve([]),
      candidateEmails.length > 0
        ? db.campaign_recipients.findMany({
            where: {
              user_id: userId,
              status: { in: ["bounced", "unsubscribed"] },
            },
          })
        : Promise.resolve([]),
    ]);

    const suppressionReasonByEmail = new Map<string, string>();
    for (const s of suppressionRows || []) {
      if (s?.email) {
        suppressionReasonByEmail.set(String(s.email).toLowerCase().trim(), String(s.reason || "manual"));
      }
    }
    const historicalStatusByEmail = new Map<string, string>();
    for (const h of blockedHistoryRows || []) {
      const em = String(h?.email || "").toLowerCase().trim();
      if (em && candidateEmails.includes(em)) {
        historicalStatusByEmail.set(em, String(h.status));
      }
    }

    const seenEmails = new Set<string>();
    const cleanRecipientRows: any[] = [];

    for (const r of sourceRecipients || []) {
      const cleanEmail = String(r.email || "").toLowerCase().trim();
      if (!cleanEmail || !cleanEmail.includes("@")) continue;
      if (seenEmails.has(cleanEmail)) continue;
      seenEmails.add(cleanEmail);

      const suppReason = suppressionReasonByEmail.get(cleanEmail);
      const sourceStatus = String(r.status || "");
      const histStatus = historicalStatusByEmail.get(cleanEmail);

      if (sourceStatus === "bounced" || histStatus === "bounced" || suppReason === "bounced") {
        bouncedExcluded++;
        continue;
      }
      if (
        sourceStatus === "unsubscribed" ||
        histStatus === "unsubscribed" ||
        suppReason === "unsubscribed"
      ) {
        unsubscribedExcluded++;
        continue;
      }
      if (suppReason) {
        suppressedExcluded++;
        continue;
      }

      const assignedAccountId =
        r.assigned_account_id && validAccountIds.includes(r.assigned_account_id)
          ? r.assigned_account_id
          : validAccountIds.length > 0
            ? validAccountIds[cleanRecipientRows.length % validAccountIds.length]
            : null;

      cleanRecipientRows.push({
        user_id: userId,
        campaign_id: draftCampaign.id,
        lead_id: r.lead_id || null,
        email: cleanEmail,
        name: r.name || null,
        company: r.company || null,
        vars: r.vars || null,
        assigned_account_id: assignedAccountId,
        variant_id: null,
        status: "queued",
        generated_subject: null,
        generated_body: null,
        thread_message_id: null,
        current_step: 0,
        next_followup_at: null,
        sent_at: null,
        last_sent_at: null,
        replied_at: null,
        sending_started_at: null,
        attempts: 0,
        error: null,
        unsubscribe_token: randomBytes(16).toString("hex"),
        preview_approved: true,
        open_count: 0,
        click_count: 0,
        reply_category: null,
        first_opened_at: null,
        first_clicked_at: null,
        last_opened_at: null,
        last_clicked_at: null,
        scheduled_at: null,
      });
    }

    if (cleanRecipientRows.length > 0) {
      await db.campaign_recipients.createMany({ data: cleanRecipientRows });
      recipientsCount = cleanRecipientRows.length;
    }
  }

  const excludedLeadsCount = suppressedExcluded + unsubscribedExcluded + bouncedExcluded;

  logger.info(
    {
      sourceCampaignId: source.id,
      newCampaignId: draftCampaign.id,
      includeLeads: Boolean(options.includeLeads),
      recipientsCount,
      excludedLeadsCount,
      excludedMailboxesCount: excludedMailboxes.length,
    },
    "Duplicated outreach campaign into clean draft"
  );

  return {
    campaign: draftCampaign,
    recipientsCount,
    excludedLeadsCount,
    excludedLeadsBreakdown: {
      suppressed: suppressedExcluded,
      unsubscribed: unsubscribedExcluded,
      bounced: bouncedExcluded,
    },
    excludedMailboxesCount: excludedMailboxes.length,
    excludedMailboxes,
  };
}

/**
 * Loads a draft campaign with its sequence steps, A/B variants, mailboxes, and recipients
 * for editing/launching inside the Outreach Wizard.
 */
export async function getDraftCampaignForWizard(userId: string, campaignId: string): Promise<
  | { nonDraftStatus: string; campaignId: string }
  | { campaign: any }
  | null
> {
  if (shouldRejectInvalidUuid(campaignId)) return null;

  let campaign: any = null;
  try {
    campaign = await db.outreach_campaigns.findFirst({
      where: activeCampaignWhere({ id: campaignId, user_id: userId }),
    });
  } catch (err) {
    if (isPrismaInvalidUuidError(err)) return null;
    throw err;
  }

  if (!campaign) return null;

  if (campaign.status !== "draft") {
    return {
      nonDraftStatus: campaign.status as string,
      campaignId: campaign.id as string,
    };
  }

  const [linkRows, steps, variants, recipients] = await Promise.all([
    db.outreach_campaign_accounts?.findMany
      ? db.outreach_campaign_accounts.findMany({
          where: { campaign_id: campaign.id },
          select: { email_account_id: true },
        })
      : Promise.resolve([]),
    db.campaign_steps?.findMany
      ? db.campaign_steps.findMany({
          where: { campaign_id: campaign.id },
          orderBy: { step_no: "asc" },
        })
      : Promise.resolve([]),
    db.campaign_variants?.findMany
      ? db.campaign_variants.findMany({
          where: { campaign_id: campaign.id },
          orderBy: { label: "asc" },
        })
      : Promise.resolve([]),
    db.campaign_recipients.findMany({
      where: { campaign_id: campaign.id, user_id: userId },
      take: 2000,
    }),
  ]);

  const linkedIds = (linkRows || []).map((l: any) => l.email_account_id).filter(Boolean);
  const fallbackIds = Array.isArray(campaign.source_ref?.sender_account_ids)
    ? campaign.source_ref.sender_account_ids.filter(Boolean)
    : [];
  const senderAccountIds = linkedIds.length > 0 ? linkedIds : fallbackIds;

  return {
    campaign: {
      id: campaign.id,
      name: campaign.name,
      mode: campaign.mode === "ai" ? "ai" : "custom",
      status: campaign.status,
      recipientSource: campaign.recipient_source || "leads",
      sourceRef: campaign.source_ref || {},
      subjectTemplate: campaign.subject_template || "",
      bodyTemplate: campaign.body_template || "",
      aiConfig: campaign.ai_config || {},
      sendWindow: campaign.send_window || { startHour: 9, endHour: 18 },
      timezone: campaign.timezone || "UTC",
      jitterMinSec: campaign.jitter_min_sec ?? 120,
      jitterMaxSec: campaign.jitter_max_sec ?? 300,
      trackingOpen: Boolean(campaign.tracking_open),
      trackingClick: Boolean(campaign.tracking_click),
      trackingDomainId: campaign.tracking_domain_id || "",
      presetMode: campaign.preset_mode || "balanced",
      daysOfWeek:
        Array.isArray(campaign.days_of_week) && campaign.days_of_week.length > 0
          ? campaign.days_of_week
          : [1, 2, 3, 4, 5],
      senderAccountIds,
      steps: (steps || []).map((s: any) => ({
        step_no: s.step_no,
        delay_days: s.delay_days,
        subject: s.subject_template || "",
        body: s.body_template || "",
        same_thread: String(s.subject_template || "").startsWith("Re:"),
        tracking_open: Boolean(s.tracking_open),
        tracking_click: Boolean(s.tracking_click),
      })),
      variants: (variants || []).map((v: any) => ({
        step_no: v.step_no ?? 0,
        label: v.label,
        subject_template: v.subject_template || "",
        body_template: v.body_template || "",
        weight: v.weight ?? 50,
      })),
      recipients: (recipients || []).map((r: any) => ({
        email: r.email,
        name: r.name || "",
        company: r.company || "",
        website: r.vars?.website || "",
        lead_id: r.lead_id || undefined,
        vars: r.vars || {},
      })),
    },
  };
}

/**
 * Updates an existing draft campaign (and optionally launches it).
 * Rejects non-draft campaigns with 409 CampaignConflictError and missing/deleted ones with 404.
 */
export async function updateDraftCampaign(
  userId: string,
  campaignId: string,
  input: CreateCampaignInput
) {
  if (shouldRejectInvalidUuid(campaignId)) {
    throw new CampaignNotFoundError();
  }

  let existing: any = null;
  try {
    existing = await db.outreach_campaigns.findFirst({
      where: activeCampaignWhere({ id: campaignId, user_id: userId }),
    });
  } catch (err) {
    if (isPrismaInvalidUuidError(err)) throw new CampaignNotFoundError();
    throw err;
  }

  if (!existing) {
    throw new CampaignNotFoundError();
  }

  if (existing.status !== "draft") {
    throw new CampaignConflictError("Only draft campaigns can be edited.");
  }

  if (!input.name?.trim()) {
    throw new Error("Campaign name is required");
  }

  if (!input.senderAccountIds || input.senderAccountIds.length === 0) {
    throw new Error("At least one sender email account must be selected");
  }

  if (input.variants && Array.isArray(input.variants) && input.variants.length > 0) {
    validateVariantInputs(input.variants);
  }

  let validatedTrackingDomainId: string | null = null;
  if (input.trackingDomainId) {
    const td = await db.tracking_domains.findFirst({
      where: { id: input.trackingDomainId, user_id: userId },
      select: { id: true, status: true, domain: true },
    });
    if (!td) {
      throw new Error("Selected custom tracking domain not found.");
    }
    if (td.status !== "verified") {
      throw new Error(
        `Custom tracking domain (${td.domain}) is not verified yet. Please verify its CNAME DNS record first.`
      );
    }
    validatedTrackingDomainId = td.id;
  }

  const userAccounts = await db.email_accounts.findMany({
    where: { user_id: userId, status: "active" },
  });
  const validAccountIds = userAccounts
    .filter((a: any) => a.provider !== "gmail_api")
    .map((a: any) => a.id)
    .filter((id: string) => input.senderAccountIds.includes(id));

  if (validAccountIds.length === 0) {
    throw new Error("No active SMTP/IMAP sender email accounts selected");
  }

  const userAccountMap = new Map<string, any>(userAccounts.map((a: any) => [a.id, a]));
  const selectedAccounts = userAccounts
    .filter((a: any) => validAccountIds.includes(a.id))
    .map((a: any) =>
      a.reply_inbox_account_id && !a.reply_inbox
        ? { ...a, reply_inbox: userAccountMap.get(a.reply_inbox_account_id) || null }
        : a
    );

  const hasFollowupSteps = Array.isArray(input.steps) && input.steps.length > 0;
  if (input.launchNow && hasFollowupSteps) {
    for (const acc of selectedAccounts) {
      const check = canUseFollowUps(acc);
      if (!check.allowed) {
        throw new Error(check.errorMessage);
      }
    }
  }

  const candidateEmails = Array.from(
    new Set(
      (input.recipients || [])
        .map((r) => (r.email || "").toLowerCase().trim())
        .filter((e) => e.length > 3 && e.includes("@"))
    )
  );

  const userSuppressions =
    candidateEmails.length > 0
      ? await db.suppressions.findMany({
          where: { user_id: userId, email: { in: candidateEmails } },
          select: { email: true },
        })
      : [];
  const suppressedSet = new Set(
    userSuppressions.map((s: any) => s.email.toLowerCase().trim())
  );

  const seenEmails = new Set<string>();
  const validRecipients: RecipientInput[] = [];
  let suppressedCount = 0;

  for (const r of input.recipients || []) {
    const cleanEmail = (r.email || "").toLowerCase().trim();
    if (!cleanEmail || !cleanEmail.includes("@")) continue;
    if (suppressedSet.has(cleanEmail)) {
      suppressedCount++;
      continue;
    }
    if (seenEmails.has(cleanEmail)) continue;
    seenEmails.add(cleanEmail);
    validRecipients.push({ ...r, email: cleanEmail });
  }

  if (validRecipients.length === 0) {
    throw new Error(
      suppressedCount > 0
        ? `All ${suppressedCount} recipients were skipped due to suppressions / unsubscribes.`
        : "No valid recipient email addresses provided."
    );
  }

  if (input.launchNow) {
    await assertLimit(userId, "max_campaigns", 1);
    await assertTrialActive(userId);
    await assertUserWorkspaceSendingActive(userId);
    await assertWorkspaceLegalAcknowledgement(userId);
  }

  const updatedCampaign = await db.outreach_campaigns.update({
    where: { id: campaignId },
    data: {
      name: input.name.trim(),
      mode: input.mode,
      status: input.launchNow ? "running" : "draft",
      recipient_source: input.recipientSource,
      source_ref: {
        ...(input.sourceRef || {}),
        sender_account_ids: validAccountIds,
        suppressed_filtered: suppressedCount,
      },
      subject_template: input.subjectTemplate,
      body_template: input.bodyTemplate,
      ai_config: input.aiConfig || null,
      openai_key_id: input.openaiKeyId || null,
      text_model: input.textModel || input.aiConfig?.textModel || "gpt-4o-mini",
      send_window: input.sendWindow || { startHour: 9, endHour: 18 },
      timezone: input.timezone || "UTC",
      jitter_min_sec: Math.max(input.jitterMinSec ?? 120, 30),
      jitter_max_sec: Math.min(input.jitterMaxSec ?? 300, 600),
      tracking_open: Boolean(input.trackingOpen),
      tracking_click: Boolean(input.trackingClick),
      tracking_domain_id: validatedTrackingDomainId,
      preset_mode: input.presetMode || "balanced",
      days_of_week:
        input.daysOfWeek && input.daysOfWeek.length > 0 ? input.daysOfWeek : [1, 2, 3, 4, 5],
      daily_lead_limit: input.dailyLeadLimit || null,
      launched_at: input.launchNow ? new Date() : null,
    },
  });

  if (db.outreach_campaign_accounts?.deleteMany) {
    await db.outreach_campaign_accounts.deleteMany({ where: { campaign_id: campaignId } });
  }
  if (db.outreach_campaign_accounts?.createMany) {
    await db.outreach_campaign_accounts.createMany({
      data: validAccountIds.map((accId: string) => ({
        campaign_id: campaignId,
        email_account_id: accId,
      })),
    });
  }

  // Update follow-up steps (or clear all steps on draft if none)
  if (input.steps && Array.isArray(input.steps) && input.steps.length > 0) {
    await saveCampaignSequence(
      userId,
      campaignId,
      `${input.name} Sequence`,
      input.steps.map((s, idx) => ({
        step_no: s.step_no || idx + 1,
        delay_days: s.delay_days || 3,
        mode: input.mode,
        subject_template: s.same_thread
          ? "Re: {{previous_subject}}"
          : s.subject || "Re: {{previous_subject}}",
        body_template: s.body,
        tracking_open: Boolean(s.trackingOpen ?? s.tracking_open),
        tracking_click: Boolean(s.trackingClick ?? s.tracking_click),
      }))
    );
  } else if (db.campaign_steps?.deleteMany) {
    await db.campaign_steps.deleteMany({ where: { campaign_id: campaignId } });
  }

  // Replace A/B variants cleanly
  if (db.campaign_variants?.deleteMany) {
    await db.campaign_variants.deleteMany({ where: { campaign_id: campaignId } });
  }
  if (input.variants && Array.isArray(input.variants) && input.variants.length > 0 && db.campaign_variants?.createMany) {
    await db.campaign_variants.createMany({
      data: input.variants.map((v) => ({
        campaign_id: campaignId,
        step_no: v.step_no ?? 0,
        label: String(v.label).trim(),
        subject_template: v.subject_template ?? input.subjectTemplate ?? null,
        body_template: v.body_template ?? input.bodyTemplate ?? null,
        weight: Math.max(1, Math.floor(v.weight ?? 50)),
        is_active: v.is_active !== false,
      })),
    });
  }

  // Replace draft recipients with clean queued recipients
  await db.campaign_recipients.deleteMany({
    where: { campaign_id: campaignId, user_id: userId },
  });

  const assignedAccountList: string[] = [];
  if (input.accountAllocations && Array.isArray(input.accountAllocations)) {
    for (const alloc of input.accountAllocations) {
      if (validAccountIds.includes(alloc.accountId)) {
        const count = Math.max(0, Math.floor(alloc.leadCount || 0));
        for (let i = 0; i < count; i++) {
          assignedAccountList.push(alloc.accountId);
        }
      }
    }
  }

  const recipientRecords = validRecipients.map((rec, idx) => {
    const assignedAccountId =
      assignedAccountList[idx] || validAccountIds[idx % validAccountIds.length];
    return {
      user_id: userId,
      campaign_id: campaignId,
      lead_id: rec.lead_id || null,
      email: rec.email,
      name: rec.name || null,
      company: rec.company || null,
      vars: {
        first_name: rec.name ? rec.name.split(" ")[0] : "",
        company_name: rec.company || "",
        website: rec.website || "",
        ...(rec.vars || {}),
      },
      assigned_account_id: assignedAccountId,
      status: "queued",
      unsubscribe_token: randomBytes(16).toString("hex"),
      preview_approved: input.previewApproved ?? true,
      attempts: 0,
    };
  });

  await db.campaign_recipients.createMany({ data: recipientRecords });

  if (input.launchNow) {
    queueEmailDispatch(campaignId).catch((err) => {
      logger.warn({ err, campaignId }, "Could not enqueue launch dispatch job on draft update");
    });
  }

  return {
    campaign: updatedCampaign,
    recipientsCount: recipientRecords.length,
    suppressedCount,
    senderAccountsCount: validAccountIds.length,
  };
}
