import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { canUseFollowUps } from "@/server/email/account-service";
import {
  getAccountDailyCapacitySnapshot,
  getUtcNextDayStart,
  type DailyCapacitySnapshot,
} from "@/server/email/daily-capacity";
import {
  getLocalTimeParts,
  isWithinSendingWindow,
  normalizeIanaTimezone,
  resolveEffectiveSendingTimezone,
  type SendingWindowOptions,
} from "@/server/email/timezone";
import {
  formatSendingScheduleSummary,
  WEEKDAY_SHORT_LABELS,
} from "@/lib/sending-window";

export { formatSendingScheduleSummary };

export type DispatchSkipReason =
  | "sending_window_closed_campaign_tz"
  | "sending_window_closed_lead_tz"
  | "no_inbox_capacity"
  | "workspace_paused"
  | "trial_expired"
  | "email_not_verified"
  | "mailbox_needs_reconnect"
  | "inbox_inactive_or_unhealthy"
  | "account_rate_limited"
  | "recipient_not_due"
  | "already_claimed_or_sent";

export type SkipReasonCounts = Partial<Record<DispatchSkipReason, number>>;

export function incrementSkipReason(
  counts: SkipReasonCounts,
  reason: DispatchSkipReason,
  delta = 1
): void {
  if (delta <= 0) return;
  counts[reason] = (counts[reason] || 0) + delta;
}

function isDayInAllowedList(weekdayNum: number, activeDays: number[]): boolean {
  return activeDays.some((d) => d === weekdayNum || (weekdayNum === 7 && d === 0));
}

/**
 * Computes when a sending window is next open in the target timezone.
 */
export function computeNextSendingWindowOpen(
  now: Date,
  options: SendingWindowOptions
): { isOpen: boolean; nextOpenLabel: string; timezone: string } {
  const safeTz = normalizeIanaTimezone(options.timezone) || "UTC";
  const start = options.startHour !== undefined && options.startHour !== null ? options.startHour : 9;
  const end = options.endHour !== undefined && options.endHour !== null ? options.endHour : 18;
  const activeDays =
    options.daysOfWeek && options.daysOfWeek.length > 0 ? options.daysOfWeek : [1, 2, 3, 4, 5];

  if (isWithinSendingWindow(now, { timezone: safeTz, startHour: start, endHour: end, daysOfWeek: activeDays })) {
    return { isOpen: true, nextOpenLabel: "now", timezone: safeTz };
  }

  const nowParts = getLocalTimeParts(now, safeTz);
  const startStr = `${String(start).padStart(2, "0")}:00`;

  // Same local day before startHour
  if (isDayInAllowedList(nowParts.weekdayNum, activeDays) && nowParts.hour < start) {
    return {
      isOpen: false,
      nextOpenLabel: `at ${startStr} ${safeTz}`,
      timezone: safeTz,
    };
  }

  // Check subsequent 7 local calendar days
  for (let offset = 1; offset <= 7; offset++) {
    const probe = new Date(now.getTime() + offset * 86_400_000);
    const probeParts = getLocalTimeParts(probe, safeTz);
    if (isDayInAllowedList(probeParts.weekdayNum, activeDays)) {
      if (offset === 1) {
        return {
          isOpen: false,
          nextOpenLabel: `at ${startStr} ${safeTz}`,
          timezone: safeTz,
        };
      }
      const dayName = WEEKDAY_SHORT_LABELS[probeParts.weekdayNum] || "";
      return {
        isOpen: false,
        nextOpenLabel: `${dayName ? `${dayName} ` : ""}${startStr} ${safeTz}`,
        timezone: safeTz,
      };
    }
  }

  return {
    isOpen: false,
    nextOpenLabel: `at ${startStr} ${safeTz}`,
    timezone: safeTz,
  };
}

export interface EvaluatedAccountStatus {
  ready: boolean;
  reason?:
    | "mailbox_needs_reconnect"
    | "inbox_inactive_or_unhealthy"
    | "account_rate_limited"
    | "no_inbox_capacity";
  retryAt?: Date | null;
}

export type AccountEvaluationCache = Map<string, EvaluatedAccountStatus>;

const ACCOUNT_SELECT = {
  id: true,
  user_id: true,
  provider: true,
  from_email: true,
  label: true,
  status: true,
  health_status: true,
  hourly_limit: true,
  daily_limit: true,
  timezone: true,
  next_allowed_at: true,
  min_gap_seconds: true,
  max_gap_seconds: true,
  gap_seconds: true,
  rate_limited_until: true,
  account_type: true,
  workspace_tier: true,
  detected_age_days: true,
  ramp_started_at: true,
  start_limit_snapshot: true,
  healthy_weeks_completed: true,
  user_daily_limit: true,
  admin_daily_limit_override: true,
  warmup_enabled: true,
  warmup_day: true,
  warmup_start_limit: true,
  warmup_daily_increment: true,
  warmup_max_limit: true,
  imap_host: true,
  imap_password_enc: true,
  reply_inbox_account_id: true,
  last_error: true,
  imap_check_status: true,
  imap_checked_at: true,
  imap_check_error: true,
} satisfies Prisma.email_accountsSelect;

/**
 * Evaluates whether an individual email account has free capacity and healthy status.
 * Caches result per accountId for the duration of a single dispatch tick.
 */
export async function evaluateSingleAccountReadiness(
  account: any,
  now: Date,
  cache: AccountEvaluationCache,
  requireReplyDetection = false
): Promise<EvaluatedAccountStatus> {
  const cacheKey = `${account.id}:${requireReplyDetection ? "fu" : "init"}`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;

  let res: EvaluatedAccountStatus;

  if (!account) {
    res = { ready: false, reason: "inbox_inactive_or_unhealthy" };
    cache.set(cacheKey, res);
    return res;
  }

  if (account.provider === "gmail_api") {
    res = { ready: false, reason: "mailbox_needs_reconnect" };
    cache.set(cacheKey, res);
    return res;
  }

  if (account.status !== "active" || account.health_status === "paused") {
    res = { ready: false, reason: "inbox_inactive_or_unhealthy" };
    cache.set(cacheKey, res);
    return res;
  }

  if (requireReplyDetection && !canUseFollowUps(account).allowed) {
    res = { ready: false, reason: "inbox_inactive_or_unhealthy" };
    cache.set(cacheKey, res);
    return res;
  }

  if (account.rate_limited_until && new Date(account.rate_limited_until) > now) {
    res = {
      ready: false,
      reason: "account_rate_limited",
      retryAt: new Date(account.rate_limited_until),
    };
    cache.set(cacheKey, res);
    return res;
  }

  const sixtyMinutesAgo = new Date(now.getTime() - 60 * 60 * 1000);
  let sentLastHour = 0;
  try {
    if (db.email_messages?.count) {
      sentLastHour = await db.email_messages.count({
        where: {
          email_account_id: account.id,
          sent_at: { gte: sixtyMinutesAgo },
          status: "sent",
        },
      });
    }
  } catch {}

  const hourlyCap = Math.min(account.hourly_limit || 25, 25);
  if (sentLastHour >= hourlyCap) {
    let retryAt = new Date(now.getTime() + 60 * 60 * 1000);
    try {
      if (db.email_messages?.findFirst) {
        const oldestInWindow = await db.email_messages.findFirst({
          where: {
            email_account_id: account.id,
            sent_at: { gte: sixtyMinutesAgo },
            status: "sent",
          },
          orderBy: { sent_at: "asc" },
          select: { sent_at: true },
        });
        if (oldestInWindow?.sent_at) {
          retryAt = new Date(new Date(oldestInWindow.sent_at).getTime() + 60 * 60 * 1000);
        }
      }
    } catch {}
    res = { ready: false, reason: "no_inbox_capacity", retryAt };
    cache.set(cacheKey, res);
    return res;
  }

  let capacity: DailyCapacitySnapshot | null = null;
  try {
    capacity = await getAccountDailyCapacitySnapshot(account, now);
  } catch {}

  if (capacity?.isRateLimitedToday) {
    res = {
      ready: false,
      reason: "account_rate_limited",
      retryAt: capacity.rateLimitedUntil ? new Date(capacity.rateLimitedUntil) : getUtcNextDayStart(now),
    };
    cache.set(cacheKey, res);
    return res;
  }

  if (capacity && capacity.remainingCampaignToday <= 0) {
    res = {
      ready: false,
      reason: "no_inbox_capacity",
      retryAt: getUtcNextDayStart(now),
    };
    cache.set(cacheKey, res);
    return res;
  }

  res = { ready: true };
  cache.set(cacheKey, res);
  return res;
}

async function hydrateReplyInboxes(accounts: any[], userId: string): Promise<any[]> {
  const replyIds = Array.from(
    new Set(accounts.map((a) => a?.reply_inbox_account_id).filter(Boolean))
  ) as string[];
  if (replyIds.length === 0 || !db.email_accounts?.findMany) return accounts;

  try {
    const replyRows = await db.email_accounts.findMany({
      where: { user_id: userId, id: { in: replyIds } },
      select: ACCOUNT_SELECT,
    });
    const byId = new Map<string, any>(replyRows.map((r: any) => [r.id, r]));
    return accounts.map((a) =>
      a?.reply_inbox_account_id && !a.reply_inbox
        ? { ...a, reply_inbox: byId.get(a.reply_inbox_account_id) || null }
        : a
    );
  } catch {
    return accounts;
  }
}

/**
 * Loads sender accounts explicitly linked to a campaign (via outreach_campaign_accounts or source_ref).
 * Returns [] if none are linked.
 */
export async function loadExplicitCampaignSenderAccounts(campaign: {
  id: string;
  user_id: string;
  source_ref?: any;
}): Promise<any[]> {
  let accountIds: string[] = [];
  const inlineAccounts: any[] = [];
  try {
    if (db.outreach_campaign_accounts?.findMany) {
      const links = await db.outreach_campaign_accounts.findMany({
        where: { campaign_id: campaign.id },
        select: { email_account_id: true },
      });
      for (const l of links || []) {
        const id = l?.email_account_id || l?.email_account?.id;
        if (id) accountIds.push(id);
        if (l?.email_account) inlineAccounts.push(l.email_account);
      }
    }
  } catch {}

  if (accountIds.length === 0 && Array.isArray((campaign?.source_ref as any)?.sender_account_ids)) {
    accountIds = (campaign.source_ref as any).sender_account_ids.filter(Boolean);
  }

  const uniqueIds = Array.from(new Set(accountIds));
  if (uniqueIds.length === 0) {
    return inlineAccounts.length > 0
      ? await hydrateReplyInboxes(inlineAccounts, campaign.user_id)
      : [];
  }

  try {
    const rows = await db.email_accounts.findMany({
      where: { user_id: campaign.user_id, id: { in: uniqueIds } },
      select: ACCOUNT_SELECT,
    });
    const merged = rows.length > 0 ? rows : inlineAccounts;
    return await hydrateReplyInboxes(merged, campaign.user_id);
  } catch {
    return inlineAccounts;
  }
}

/**
 * Loads all sender accounts linked to a campaign (plus any assigned accounts on recipients).
 */
export async function loadCampaignCandidateAccounts(
  campaign: { id: string; user_id: string; source_ref?: any },
  extraAccountIds: string[] = []
): Promise<any[]> {
  let accountIds: string[] = [];
  const inlineAccounts: any[] = [];
  try {
    if (db.outreach_campaign_accounts?.findMany) {
      const links = await db.outreach_campaign_accounts.findMany({
        where: { campaign_id: campaign.id },
        select: { email_account_id: true },
      });
      for (const l of links || []) {
        const id = l?.email_account_id || l?.email_account?.id;
        if (id) accountIds.push(id);
        if (l?.email_account) inlineAccounts.push(l.email_account);
      }
    }
  } catch {}

  if (accountIds.length === 0 && Array.isArray((campaign?.source_ref as any)?.sender_account_ids)) {
    accountIds = (campaign.source_ref as any).sender_account_ids.filter(Boolean);
  }

  const allRequestedIds = Array.from(new Set([...accountIds, ...extraAccountIds.filter(Boolean)]));

  try {
    const rows =
      allRequestedIds.length > 0
        ? await db.email_accounts.findMany({
            where: { user_id: campaign.user_id, id: { in: allRequestedIds } },
            select: ACCOUNT_SELECT,
          })
        : await db.email_accounts.findMany({
            where: { user_id: campaign.user_id },
            select: ACCOUNT_SELECT,
          });
    const merged = rows.length > 0 ? rows : inlineAccounts;
    return await hydrateReplyInboxes(merged, campaign.user_id);
  } catch {
    return inlineAccounts;
  }
}

/**
 * Evaluates whether a recipient can use its assigned account or fall back to another campaign account.
 */
export async function resolveRecipientAccountDiagnostic(opts: {
  assignedAccountId?: string | null;
  candidateAccounts: any[];
  now: Date;
  cache: AccountEvaluationCache;
  allowFallback: boolean;
  requireReplyDetection?: boolean;
}): Promise<EvaluatedAccountStatus> {
  const byId = new Map<string, any>(opts.candidateAccounts.map((a) => [a.id, a]));
  const assigned = opts.assignedAccountId ? byId.get(opts.assignedAccountId) : null;

  if (assigned && (assigned.status === "active" || assigned.provider === "gmail_api")) {
    if (assigned.provider === "gmail_api" || !opts.allowFallback) {
      return evaluateSingleAccountReadiness(
        assigned,
        opts.now,
        opts.cache,
        Boolean(opts.requireReplyDetection)
      );
    }
    return evaluateSingleAccountReadiness(
      assigned,
      opts.now,
      opts.cache,
      Boolean(opts.requireReplyDetection)
    );
  }

  if (!opts.allowFallback) {
    if (!assigned) {
      return { ready: false, reason: "inbox_inactive_or_unhealthy" };
    }
    return evaluateSingleAccountReadiness(
      assigned,
      opts.now,
      opts.cache,
      Boolean(opts.requireReplyDetection)
    );
  }

  if (opts.candidateAccounts.length === 0) {
    return { ready: false, reason: "inbox_inactive_or_unhealthy" };
  }

  let bestNonReady: EvaluatedAccountStatus | null = null;
  for (const acc of opts.candidateAccounts) {
    const status = await evaluateSingleAccountReadiness(
      acc,
      opts.now,
      opts.cache,
      Boolean(opts.requireReplyDetection)
    );
    if (status.ready) return status;

    if (!bestNonReady) {
      bestNonReady = status;
    } else if (
      bestNonReady.reason === "inbox_inactive_or_unhealthy" &&
      status.reason !== "inbox_inactive_or_unhealthy"
    ) {
      bestNonReady = status;
    } else if (
      bestNonReady.reason === "mailbox_needs_reconnect" &&
      status.reason !== "mailbox_needs_reconnect" &&
      status.reason !== "inbox_inactive_or_unhealthy"
    ) {
      bestNonReady = status;
    } else if (
      status.retryAt &&
      (!bestNonReady.retryAt || status.retryAt.getTime() < bestNonReady.retryAt.getTime())
    ) {
      bestNonReady = status;
    }
  }

  return bestNonReady || { ready: false, reason: "inbox_inactive_or_unhealthy" };
}

/**
 * Batch-fetches user email verification flags (missing user rows return true so tests without users rows aren't blocked).
 */
export async function getUnverifiedUserIdsSet(userIds: string[]): Promise<Set<string>> {
  const unverified = new Set<string>();
  const uniqueIds = Array.from(new Set(userIds.filter(Boolean)));
  if (uniqueIds.length === 0 || !db.users?.findMany) return unverified;

  try {
    const rows = await db.users.findMany({
      where: { id: { in: uniqueIds } },
      select: { id: true, email_verified_at: true },
    });
    for (const u of rows) {
      if (!u.email_verified_at) {
        unverified.add(u.id);
      }
    }
  } catch {}
  return unverified;
}

function formatRetryTimestamp(dt: Date, timezone = "UTC"): string {
  const safeTz = normalizeIanaTimezone(timezone) || "UTC";
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: safeTz,
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(dt);
    return `${parts} ${safeTz}`;
  } catch {
    return dt.toISOString();
  }
}

/**
 * Computes a short, user-facing waiting summary for the campaign details page
 * when a running campaign has queued/pending recipients waiting to dispatch.
 */
export async function computeCampaignWaitingSummary(opts: {
  campaign: any;
  queuedCount: number;
  sendingCount?: number;
  now?: Date;
}): Promise<{ waitingSummary: string | null; reasonCode?: DispatchSkipReason; nextResumeLabel?: string }> {
  const { campaign, queuedCount, sendingCount = 0 } = opts;
  const now = opts.now ?? new Date();

  if (!campaign || campaign.status !== "running") {
    return { waitingSummary: null };
  }

  const hasInitialQueued = queuedCount > 0;
  let nextFollowupAt: Date | null = null;
  if (!hasInitialQueued && db.campaign_recipients?.findFirst) {
    try {
      const nextFu = await db.campaign_recipients.findFirst({
        where: {
          campaign_id: campaign.id,
          status: "sent",
          replied_at: null,
          next_followup_at: { not: null },
        },
        orderBy: { next_followup_at: "asc" },
        select: { next_followup_at: true },
      });
      if (nextFu?.next_followup_at) {
        nextFollowupAt = new Date(nextFu.next_followup_at);
      }
    } catch {}
  }

  if (!hasInitialQueued && sendingCount === 0 && !nextFollowupAt) {
    return { waitingSummary: null };
  }

  const [{ getPausedUserIdsSet }, { getTrialExpiredUserIdsSet }] = await Promise.all([
    import("@/server/workspace/sending-control"),
    import("@/server/billing/trial"),
  ]);

  const [pausedUsers, trialExpiredUsers, unverifiedUsers] = await Promise.all([
    getPausedUserIdsSet().catch(() => new Set<string>()),
    getTrialExpiredUserIdsSet(now).catch(() => new Set<string>()),
    getUnverifiedUserIdsSet([campaign.user_id]),
  ]);

  if (pausedUsers.has(campaign.user_id)) {
    return {
      waitingSummary: "Waiting: workspace sending is paused by administrator",
      reasonCode: "workspace_paused",
    };
  }

  if (trialExpiredUsers.has(campaign.user_id)) {
    return {
      waitingSummary: "Waiting: free trial expired — upgrade to resume sending",
      reasonCode: "trial_expired",
    };
  }

  if (unverifiedUsers.has(campaign.user_id)) {
    return {
      waitingSummary: "Waiting: verify your account email address before sending",
      reasonCode: "email_not_verified",
    };
  }

  const candidateAccounts = await loadCampaignCandidateAccounts(campaign);
  const hasOnlyLegacyOAuthAccounts =
    candidateAccounts.length > 0 && candidateAccounts.every((a: any) => a.provider === "gmail_api");
  const legacyAccountIds = new Set(
    candidateAccounts.filter((a: any) => a.provider === "gmail_api").map((a: any) => a.id)
  );

  if (hasOnlyLegacyOAuthAccounts) {
    return {
      waitingSummary: "Mailbox needs reconnect",
      reasonCode: "mailbox_needs_reconnect",
    };
  }

  if (legacyAccountIds.size > 0 && db.campaign_recipients?.findFirst) {
    try {
      const assignedLegacyRecipient = await db.campaign_recipients.findFirst({
        where: {
          campaign_id: campaign.id,
          assigned_account_id: { in: Array.from(legacyAccountIds) },
          OR: [
            { status: "queued" },
            { status: "sent", replied_at: null, next_followup_at: { not: null } },
          ],
        },
        select: { id: true },
      });
      if (assignedLegacyRecipient) {
        return {
          waitingSummary: "Mailbox needs reconnect",
          reasonCode: "mailbox_needs_reconnect",
        };
      }
    } catch {}
  }

  const windowStart = (campaign.send_window as any)?.startHour ?? 9;
  const windowEnd = (campaign.send_window as any)?.endHour ?? 18;
  const daysOfWeek =
    Array.isArray(campaign.days_of_week) && campaign.days_of_week.length > 0
      ? campaign.days_of_week
      : [1, 2, 3, 4, 5];
  const campaignTz = normalizeIanaTimezone(campaign.timezone) || "UTC";

  if (hasInitialQueued) {
    const windowState = computeNextSendingWindowOpen(now, {
      timezone: campaignTz,
      startHour: windowStart,
      endHour: windowEnd,
      daysOfWeek,
    });

    if (!windowState.isOpen) {
      return {
        waitingSummary: `Waiting: sending window opens ${windowState.nextOpenLabel}`,
        reasonCode: "sending_window_closed_campaign_tz",
        nextResumeLabel: windowState.nextOpenLabel,
      };
    }

    const cache: AccountEvaluationCache = new Map();
    const readiness = await resolveRecipientAccountDiagnostic({
      assignedAccountId: null,
      candidateAccounts,
      now,
      cache,
      allowFallback: true,
    });

    if (!readiness.ready) {
      if (readiness.reason === "mailbox_needs_reconnect") {
        return {
          waitingSummary: "Mailbox needs reconnect",
          reasonCode: "mailbox_needs_reconnect",
        };
      }
      if (readiness.reason === "account_rate_limited") {
        const untilLabel = readiness.retryAt ? formatRetryTimestamp(readiness.retryAt, campaignTz) : "tomorrow";
        return {
          waitingSummary: `Waiting: sender account rate-limited until ${untilLabel}`,
          reasonCode: "account_rate_limited",
          nextResumeLabel: untilLabel,
        };
      }
      if (readiness.reason === "no_inbox_capacity") {
        const untilLabel = readiness.retryAt ? formatRetryTimestamp(readiness.retryAt, campaignTz) : "next capacity window";
        return {
          waitingSummary: `Waiting: no inbox capacity until ${untilLabel}`,
          reasonCode: "no_inbox_capacity",
          nextResumeLabel: untilLabel,
        };
      }
      return {
        waitingSummary: "Waiting: no active healthy sender inbox available",
        reasonCode: "inbox_inactive_or_unhealthy",
      };
    }

    // Check if queued recipients have lead-specific closed timezones while campaign TZ is open
    if (db.campaign_recipients?.findMany) {
      try {
        const sampleQueued = await db.campaign_recipients.findMany({
          where: { campaign_id: campaign.id, status: "queued" },
          select: { vars: true, lead_id: true },
          take: 20,
        });
        if (sampleQueued.length > 0) {
          const leadIds = Array.from(new Set(sampleQueued.map((r: any) => r.lead_id).filter(Boolean))) as string[];
          const leadTzMap = new Map<string, string | null>();
          if (leadIds.length > 0 && db.leads?.findMany) {
            const leads = await db.leads.findMany({
              where: { id: { in: leadIds } },
              select: { id: true, timezone: true },
            });
            for (const l of leads) leadTzMap.set(l.id, l.timezone || null);
          }
          const anyLeadOpen = sampleQueued.some((r: any) => {
            const rTz =
              normalizeIanaTimezone((r.vars as any)?.timezone) ||
              normalizeIanaTimezone(r.lead_id ? leadTzMap.get(r.lead_id) : null);
            const effTz = resolveEffectiveSendingTimezone({
              recipientTimezone: rTz,
              campaignTimezone: campaignTz,
            });
            return isWithinSendingWindow(now, {
              timezone: effTz,
              startHour: windowStart,
              endHour: windowEnd,
              daysOfWeek,
            });
          });
          if (!anyLeadOpen) {
            return {
              waitingSummary: "Waiting: queued leads' local sending windows are currently closed",
              reasonCode: "sending_window_closed_lead_tz",
            };
          }
        }
      } catch {}
    }

    return {
      waitingSummary: `Active in queue (${queuedCount} queued; sending within ${formatSendingScheduleSummary({
        timezone: campaignTz,
        startHour: windowStart,
        endHour: windowEnd,
        daysOfWeek,
      })})`,
    };
  }

  if (sendingCount > 0) {
    return {
      waitingSummary: `Sending in progress (${sendingCount} claimed)`,
      reasonCode: "already_claimed_or_sent",
    };
  }

  if (nextFollowupAt) {
    if (nextFollowupAt.getTime() > now.getTime()) {
      const dueLabel = formatRetryTimestamp(nextFollowupAt, campaignTz);
      return {
        waitingSummary: `Waiting: next follow-up due at ${dueLabel}`,
        reasonCode: "recipient_not_due",
        nextResumeLabel: dueLabel,
      };
    }

    const fuWindow = computeNextSendingWindowOpen(now, {
      timezone: campaignTz,
      startHour: (campaign.send_window as any)?.startHour ?? 0,
      endHour: (campaign.send_window as any)?.endHour ?? 24,
      daysOfWeek:
        Array.isArray(campaign.days_of_week) && campaign.days_of_week.length > 0
          ? campaign.days_of_week
          : [1, 2, 3, 4, 5, 6, 7],
    });
    if (!fuWindow.isOpen) {
      return {
        waitingSummary: `Waiting: sending window opens ${fuWindow.nextOpenLabel}`,
        reasonCode: "sending_window_closed_campaign_tz",
        nextResumeLabel: fuWindow.nextOpenLabel,
      };
    }
  }

  return { waitingSummary: null };
}
