import { db } from "@/server/db";
import { cacheGet, cacheSet, cacheDel } from "@/server/cache";
import { activeCampaignWhere } from "@/server/email/campaign-filters";
import { canUseFollowUps, isLegacyOAuthMailbox } from "@/lib/followup-guard";
import { isWithinSendingWindow, resolveEffectiveSendingTimezone } from "@/server/email/timezone";
import { getUserUsageAndLimits, type ResourceUsage } from "@/server/billing/limits";

export type DashboardAlertSeverity = "error" | "warning" | "info";

export type DashboardAlertCategory =
  | "blocked_followup"
  | "mailbox_error"
  | "social_reconnect"
  | "outside_window"
  | "bounce_spike"
  | "unsubscribe_spike"
  | "quota_warning"
  | "pending_approval";

export interface DashboardAlert {
  id: string;
  category: DashboardAlertCategory;
  severity: DashboardAlertSeverity;
  title: string;
  description: string;
  actionLabel: string;
  actionHref: string;
}

const SEVERITY_RANK: Record<DashboardAlertSeverity, number> = {
  error: 0,
  warning: 1,
  info: 2,
};

const ALERTS_CACHE_TTL_SECONDS = 15;
const inMemoryAlertsCache = new Map<string, { alerts: DashboardAlert[]; expiresAt: number }>();

export function clearDashboardAlertsCache(userId?: string): void {
  if (userId) {
    inMemoryAlertsCache.delete(userId);
    void cacheDel(`dashboard:alerts:${userId}`).catch(() => {});
  } else {
    inMemoryAlertsCache.clear();
  }
}

export function sortDashboardAlerts(alerts: DashboardAlert[]): DashboardAlert[] {
  return [...alerts].sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);
}

const QUOTA_LABELS: Record<string, string> = {
  monthly_outreach_emails: "Monthly outreach emails",
  daily_outreach_emails: "Daily outreach emails",
  monthly_leads: "Monthly leads",
  monthly_social_posts: "Monthly social posts",
  monthly_ai_outreach_emails: "Monthly AI outreach emails",
};

export interface GetDashboardAlertsOptions {
  now?: Date;
  skipCache?: boolean;
  pendingApprovals?: number;
  limitsAndUsage?: Awaited<ReturnType<typeof getUserUsageAndLimits>>;
}

export async function getDashboardAlerts(
  userId: string,
  options: GetDashboardAlertsOptions = {}
): Promise<DashboardAlert[]> {
  const skipCache = Boolean(options.skipCache || options.now);
  const cacheKey = `dashboard:alerts:${userId}`;

  if (!skipCache) {
    const mem = inMemoryAlertsCache.get(userId);
    if (mem && Date.now() < mem.expiresAt) {
      return mem.alerts;
    }
    const redisCached = await cacheGet<DashboardAlert[]>(cacheKey).catch(() => null);
    if (Array.isArray(redisCached)) {
      inMemoryAlertsCache.set(userId, {
        alerts: redisCached,
        expiresAt: Date.now() + ALERTS_CACHE_TTL_SECONDS * 1000,
      });
      return redisCached;
    }
  }

  const now = options.now ?? new Date();
  const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);

  // Stage 1: Fetch all primary alert sources concurrently
  const [
    mailboxes,
    reconnectSocialAccounts,
    activeCampaigns,
    pendingApprovalsCount,
    sent7dCount,
    bouncedRecipients7d,
    unsub7dCount,
    limitsAndUsage,
  ] = await Promise.all([
    db.email_accounts.findMany({
      where: { user_id: userId },
      take: 100,
      select: {
        id: true,
        label: true,
        from_email: true,
        provider: true,
        status: true,
        last_error: true,
        imap_check_status: true,
        imap_check_error: true,
        reply_inbox_account_id: true,
      },
    }),
    db.social_accounts.findMany({
      where: { user_id: userId, status: "needs_reconnect" as any },
      take: 50,
      select: {
        id: true,
        provider: true,
        display_name: true,
        last_error: true,
      },
    }),
    db.outreach_campaigns.findMany({
      where: activeCampaignWhere({
        user_id: userId,
        status: { in: ["running", "scheduled"] } as any,
      }),
      take: 50,
      select: {
        id: true,
        name: true,
        status: true,
        send_window: true,
        timezone: true,
        days_of_week: true,
      },
    }),
    typeof options.pendingApprovals === "number"
      ? Promise.resolve(options.pendingApprovals)
      : db.post_runs.count({
          where: { user_id: userId, status: "pending_approval" as any },
        }),
    db.email_messages.count({
      where: {
        user_id: userId,
        direction: "out" as any,
        status: "sent",
        sent_at: { gte: sevenDaysAgo },
      },
    }),
    db.campaign_recipients.findMany({
      where: {
        user_id: userId,
        status: "bounced" as any,
      },
      select: {
        last_sent_at: true,
        sent_at: true,
        created_at: true,
      },
      orderBy: { created_at: "desc" },
      take: 500,
    }),
    db.suppressions.count({
      where: {
        user_id: userId,
        reason: "unsubscribed",
        created_at: { gte: sevenDaysAgo },
      },
    }),
    options.limitsAndUsage ? Promise.resolve(options.limitsAndUsage) : getUserUsageAndLimits(userId),
  ]);

  const campaignIds = activeCampaigns.map((c: { id: string }) => c.id);

  // Stage 2: Load follow-up steps, sequences & assigned mailboxes for active campaigns in parallel
  const [followUpSteps, campaignAccounts, followUpSequences] =
    campaignIds.length > 0
      ? await Promise.all([
          db.campaign_steps.findMany({
            where: { campaign_id: { in: campaignIds }, step_no: { gte: 2 } },
            take: 200,
            select: { campaign_id: true, step_no: true },
          }),
          db.outreach_campaign_accounts.findMany({
            where: { campaign_id: { in: campaignIds } },
            take: 200,
            select: { campaign_id: true, email_account_id: true },
          }),
          db.followup_sequences.findMany({
            where: { user_id: userId, campaign_id: { in: campaignIds } },
            take: 200,
            select: { campaign_id: true, status: true },
          }),
        ])
      : [[], [], []];

  const mailboxById = new Map<string, any>();
  for (const m of mailboxes as any[]) {
    mailboxById.set(m.id, m);
  }

  const alerts: DashboardAlert[] = [];

  // 1. Mailbox errors & reply-detection issues
  const brokenMailboxes: Array<{ email: string; detail: string }> = [];
  for (const rawAcc of mailboxes as any[]) {
    const replyInbox = rawAcc.reply_inbox_account_id
      ? mailboxById.get(rawAcc.reply_inbox_account_id) || null
      : null;
    const mailboxWithInbox = { ...rawAcc, reply_inbox: replyInbox };
    const followUpCheck = canUseFollowUps(mailboxWithInbox);

    const hasAccountError =
      rawAcc.status === "paused_deliverability" ||
      rawAcc.status === "needs_attention" ||
      Boolean(rawAcc.last_error);

    if (hasAccountError || isLegacyOAuthMailbox(rawAcc) || !followUpCheck.allowed) {
      const detail =
        rawAcc.last_error ||
        rawAcc.imap_check_error ||
        followUpCheck.reason ||
        `Status is ${rawAcc.status}`;
      brokenMailboxes.push({
        email: rawAcc.from_email || rawAcc.label || "Mailbox",
        detail,
      });
    }
  }

  if (brokenMailboxes.length > 0) {
    const previewList = brokenMailboxes
      .slice(0, 2)
      .map((b) => `${b.email} (${b.detail})`)
      .join("; ");
    alerts.push({
      id: "mailbox-errors",
      category: "mailbox_error",
      severity: "error",
      title: `${brokenMailboxes.length} Mailbox / Reply-Detection Issue${
        brokenMailboxes.length === 1 ? "" : "s"
      }`,
      description: previewList,
      actionLabel: "Fix Mailboxes",
      actionHref: "/app/email-accounts",
    });
  }

  // 2. Social accounts needing reconnection (Prompt 30)
  if ((reconnectSocialAccounts as any[]).length > 0) {
    const list = reconnectSocialAccounts as Array<{
      id: string;
      provider: string;
      display_name?: string | null;
      last_error?: string | null;
    }>;
    const names = list
      .slice(0, 2)
      .map((a) => `${a.display_name || a.provider}`)
      .join(", ");
    alerts.push({
      id: "social-reconnect",
      category: "social_reconnect",
      severity: "error",
      title: `${list.length} Social Account${list.length === 1 ? "" : "s"} Need Reconnection`,
      description: `${names} — authorization expired or was revoked. Reconnect to resume publishing.`,
      actionLabel: "Reconnect Page",
      actionHref: "/app/social",
    });
  }

  // 3. Blocked follow-ups on active campaigns
  const stepCampaignsSet = new Set(
    (followUpSteps as Array<{ campaign_id: string }>).map((s) => s.campaign_id)
  );
  for (const seq of followUpSequences as Array<{ campaign_id: string | null; status?: string }>) {
    if (seq.campaign_id && seq.status !== "paused") {
      stepCampaignsSet.add(seq.campaign_id);
    }
  }

  const campaignAccountIdsMap = new Map<string, string[]>();
  for (const link of campaignAccounts as Array<{ campaign_id: string; email_account_id: string }>) {
    const arr = campaignAccountIdsMap.get(link.campaign_id) ?? [];
    arr.push(link.email_account_id);
    campaignAccountIdsMap.set(link.campaign_id, arr);
  }

  for (const campaign of activeCampaigns as Array<{
    id: string;
    name: string;
    status: string;
    send_window: any;
    timezone: string;
    days_of_week: number[];
  }>) {
    if (stepCampaignsSet.has(campaign.id)) {
      const assignedIds = campaignAccountIdsMap.get(campaign.id) ?? [];
      const assignedMailboxes = assignedIds
        .map((id) => mailboxById.get(id))
        .filter(Boolean)
        .map((acc) => ({
          ...acc,
          reply_inbox: acc.reply_inbox_account_id
            ? mailboxById.get(acc.reply_inbox_account_id) || null
            : null,
        }));

      const anyWorkingFollowUpMailbox = assignedMailboxes.some(
        (m) => canUseFollowUps(m).allowed
      );

      if (!anyWorkingFollowUpMailbox) {
        alerts.push({
          id: `blocked-followup-${campaign.id}`,
          category: "blocked_followup",
          severity: "error",
          title: `Follow-ups Blocked: ${campaign.name}`,
          description:
            assignedMailboxes.length === 0
              ? "Campaign has follow-up steps configured, but no active IMAP-verified mailbox is assigned."
              : "Assigned mailbox failed IMAP reply detection, so follow-ups are paused to prevent duplicate emails.",
          actionLabel: "Review Campaign",
          actionHref: `/app/outreach/${campaign.id}`,
        });
      }
    }
  }

  // 4. Bounce or unsubscribe spikes (7-day window)
  const bounced7dCount = (
    bouncedRecipients7d as Array<{
      last_sent_at?: Date | string | null;
      sent_at?: Date | string | null;
      created_at?: Date | string | null;
    }>
  ).filter((r) => {
    const ts = new Date(r.last_sent_at || r.sent_at || r.created_at || 0).getTime();
    return ts >= sevenDaysAgo.getTime();
  }).length;

  if (bounced7dCount >= 5 && (sent7dCount === 0 || bounced7dCount / sent7dCount >= 0.05)) {
    const rate =
      sent7dCount > 0 ? `${((bounced7dCount / sent7dCount) * 100).toFixed(1)}%` : "high";
    alerts.push({
      id: "bounce-spike",
      category: "bounce_spike",
      severity: sent7dCount > 0 && bounced7dCount / sent7dCount >= 0.1 ? "error" : "warning",
      title: `Bounce Spike Detected (${rate})`,
      description: `${bounced7dCount} recipient bounce${
        bounced7dCount === 1 ? "" : "s"
      } recorded in the last 7 days${sent7dCount > 0 ? ` across ${sent7dCount} sent emails` : ""}.`,
      actionLabel: "Inspect Outreach",
      actionHref: "/app/outreach",
    });
  }

  if (unsub7dCount >= 3 && (sent7dCount === 0 || unsub7dCount / sent7dCount >= 0.03)) {
    const rate =
      sent7dCount > 0 ? `${((unsub7dCount / sent7dCount) * 100).toFixed(1)}%` : "elevated";
    alerts.push({
      id: "unsubscribe-spike",
      category: "unsubscribe_spike",
      severity: "warning",
      title: `Unsubscribe Spike Detected (${rate})`,
      description: `${unsub7dCount} opt-out${
        unsub7dCount === 1 ? "" : "s"
      } in the last 7 days. Review campaign targeting and messaging.`,
      actionLabel: "View Campaigns",
      actionHref: "/app/outreach",
    });
  }

  // 5. Pending social post approvals
  if (pendingApprovalsCount > 0) {
    alerts.push({
      id: "pending-social-approvals",
      category: "pending_approval",
      severity: "warning",
      title: "Social Posts Awaiting Review",
      description: `${pendingApprovalsCount} scheduled social post${
        pendingApprovalsCount === 1 ? "" : "s"
      } require your approval before publishing.`,
      actionLabel: "Review",
      actionHref: "/app/social/history",
    });
  }

  // 6. Quota close to (>= 80%) or at limit (>= 100%) for usage/consumption quotas
  const limitsMap = (limitsAndUsage?.limits || {}) as Record<string, ResourceUsage>;
  for (const [key, label] of Object.entries(QUOTA_LABELS)) {
    const usage = limitsMap[key];
    if (!usage || usage.limit <= 0) continue;
    if (usage.isExceeded || usage.percentage >= 80) {
      const exceeded = usage.isExceeded || usage.percentage >= 100;
      alerts.push({
        id: `quota-${key}`,
        category: "quota_warning",
        severity: exceeded ? "error" : "warning",
        title: exceeded ? `Quota Reached: ${label}` : `Quota Near Limit: ${label}`,
        description: `${usage.current.toLocaleString()} / ${usage.limit.toLocaleString()} used (${usage.percentage}%).`,
        actionLabel: "Manage Plan",
        actionHref: "/app/settings/billing",
      });
    }
  }

  // 7. Running campaigns waiting outside their sending window (info severity)
  for (const campaign of activeCampaigns as Array<{
    id: string;
    name: string;
    status: string;
    send_window: any;
    timezone: string;
    days_of_week: number[];
  }>) {
    if (campaign.status !== "running") continue;
    const sw =
      campaign.send_window && typeof campaign.send_window === "object"
        ? (campaign.send_window as Record<string, any>)
        : {};
    const tz = resolveEffectiveSendingTimezone({ campaignTimezone: campaign.timezone });
    const inside = isWithinSendingWindow(now, {
      timezone: tz,
      startHour: typeof sw.startHour === "number" ? sw.startHour : 9,
      endHour: typeof sw.endHour === "number" ? sw.endHour : 18,
      endMinute: typeof sw.endMinute === "number" ? sw.endMinute : 0,
      daysOfWeek: Array.isArray(campaign.days_of_week) ? campaign.days_of_week : [1, 2, 3, 4, 5],
    });
    if (!inside) {
      alerts.push({
        id: `outside-window-${campaign.id}`,
        category: "outside_window",
        severity: "info",
        title: `Waiting for Sending Window: ${campaign.name}`,
        description: `Currently outside active hours (${tz}). Sends will resume automatically when the window opens.`,
        actionLabel: "View Schedule",
        actionHref: `/app/outreach/${campaign.id}`,
      });
    }
  }

  const sorted = sortDashboardAlerts(alerts);

  if (!skipCache) {
    inMemoryAlertsCache.set(userId, {
      alerts: sorted,
      expiresAt: Date.now() + ALERTS_CACHE_TTL_SECONDS * 1000,
    });
    void cacheSet(cacheKey, sorted, ALERTS_CACHE_TTL_SECONDS).catch(() => {});
  }

  return sorted;
}
