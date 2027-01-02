import crypto from "node:crypto";
import nodemailer from "nodemailer";
import { resolveSmtpSecurity } from "@/lib/mailbox-transport";
import { db } from "@/server/db";
import { activeCampaignWhere } from "@/server/email/campaign-filters";
import { logger } from "@/server/logger";
import { decrypt } from "@/server/crypto";
import { getDecryptedAccountCredentials, getEffectiveAccountDailyLimit } from "@/server/email/account-service";
import { getUserApiKey } from "@/server/api-keys/service";
import { renderEmailTemplate, resolveSpintax } from "@/server/email/template-renderer";
import { generateOutreachEmail } from "@/server/ai/outreach-generator";
import { assertLimit } from "@/server/billing/limits";
import { trackUsageIncrement } from "@/server/billing/usage-tracker";
import { queueEmailSend } from "@/server/queues";
import {
  computeSendJitterSeconds,
  resolveAccountJitterBounds,
} from "@/server/email/send-jitter";
import { createSignedTrackingToken } from "@/server/email/tracking-token";
import { selectVariantForRecipient } from "@/server/email/variant-service";
import { resolveTrackingBaseUrl } from "@/server/email/tracking-domain-service";
import { resolveUserWorkspaceBusinessAddress } from "@/server/workspace/settings";
import {
  getPausedUserIdsSet,
  isUserWorkspaceSendingPaused,
} from "@/server/workspace/sending-control";
import { getTrialExpiredUserIdsSet, getTrialStatus } from "@/server/billing/trial";
import { formatFromHeader, resolveSenderFirstName } from "@/server/email/sender-identity";
import { buildPreviewSnippet, sanitizeInboundEmailHtml } from "@/server/email/inbox-content";
import {
  commitAccountDailyCapacity,
  ensureAccountRampStarted,
  getAccountDailyCapacitySnapshot,
  isGmailDailyLimitError,
  markAccountRateLimitedForToday,
  releaseAccountDailyCapacity,
  reserveAccountDailyCapacity,
  type DailyCapacityReservation,
} from "@/server/email/daily-capacity";
import {
  isPermanentHardBounceSmtpError,
  isSmtpAuthFailureError,
  recordAccountAuthFailure,
  recordHardBounceAndSuppress,
  resetAccountAuthFailures,
} from "@/server/email/deliverability-pause";
import {
  getLocalTimeParts,
  isValidIanaTimezone,
  isWithinSendingWindow,
  normalizeIanaTimezone,
  resolveEffectiveSendingTimezone,
  type SendingWindowOptions,
} from "@/server/email/timezone";
import {
  getUnverifiedUserIdsSet,
  incrementSkipReason,
  loadCampaignCandidateAccounts,
  resolveRecipientAccountDiagnostic,
  type AccountEvaluationCache,
  type DispatchSkipReason,
  type SkipReasonCounts,
} from "@/server/email/dispatch-diagnostics";

export {
  getLocalTimeParts,
  isValidIanaTimezone,
  isWithinSendingWindow,
  normalizeIanaTimezone,
  resolveEffectiveSendingTimezone,
};
export type { SendingWindowOptions };

const BASE_URL = process.env.NEXTAUTH_URL || process.env.APP_URL || "http://localhost:3000";

/**
 * Pure Message Mode body builder:
 * - Never appends or prepends footers, "---", addresses, or unsubscribe copy.
 * - Preserves plain-text messages as text/plain ONLY (`html: undefined`) unless
 *   tracking (open pixel / click wrapping) or explicit HTML markup requires HTML.
 */
function stripHtmlToPlainText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|tr|li|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function isUnsubscribeTrackingUrl(
  rawUrl: string,
  unsubscribeUrl: string,
  unsubscribeToken: string
): boolean {
  return (
    rawUrl === unsubscribeUrl ||
    rawUrl.includes("/api/v1/unsubscribe/") ||
    rawUrl.includes("/unsubscribe/") ||
    (unsubscribeToken ? rawUrl.includes(`/u/${unsubscribeToken}`) : false)
  );
}

/**
 * Pure Message Mode body builder:
 * - Plain text without tracking sends text/plain ONLY (no HTML part).
 * - HTML input strips tags for text/plain and preserves user HTML unescaped.
 * - Never appends footers, signatures, addresses, or unsubscribe text.
 */
export function buildEmailMultipartBodies(opts: {
  bodyText: string;
  legalAddress?: string;
  unsubscribeUrl: string;
  trackingOpen?: boolean;
  trackingClick?: boolean;
  unsubscribeToken: string;
  baseUrl: string;
}): { text: string; html?: string } {
  const looksLikeHtml = /<(?:html|body|p|div|br|table|a|span)\b/i.test(opts.bodyText);
  const needsTrackingHtml = Boolean(opts.trackingOpen) || Boolean(opts.trackingClick);

  if (!looksLikeHtml && !needsTrackingHtml) {
    return { text: opts.bodyText };
  }

  if (looksLikeHtml) {
    const plainText = stripHtmlToPlainText(opts.bodyText);
    let htmlOut = opts.bodyText;

    if (opts.trackingClick) {
      htmlOut = htmlOut.replace(
        /<a\b([^>]*?)href=(["'])(https?:\/\/[^"']+)\2([^>]*)>/gi,
        (full, before: string, quote: string, rawUrl: string, after: string) => {
          if (isUnsubscribeTrackingUrl(rawUrl, opts.unsubscribeUrl, opts.unsubscribeToken)) {
            return full;
          }
          const signedToken = createSignedTrackingToken(opts.unsubscribeToken, rawUrl);
          const clickUrl = `${opts.baseUrl}/api/v1/track/click/${signedToken}`;
          return `<a${before}href=${quote}${clickUrl}${quote}${after}>`;
        }
      );
    }

    if (opts.trackingOpen) {
      const pixel = `<img src="${opts.baseUrl}/api/v1/track/open/${opts.unsubscribeToken}" width="1" height="1" style="display:none !important;" alt="" />`;
      if (/<\/body>/i.test(htmlOut)) {
        htmlOut = htmlOut.replace(/<\/body>/i, `  ${pixel}\n</body>`);
      } else {
        htmlOut = `${htmlOut}\n${pixel}`;
      }
    }

    return { text: plainText, html: htmlOut };
  }

  const text = opts.bodyText;

  const escapeHtml = (str: string) =>
    str
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");

  const formattedHtmlParagraphs = opts.bodyText
    .split(/\r?\n\r?\n/)
    .map((para) => {
      const urlRegex = /(https?:\/\/[^\s<>"']+)/gi;
      let lastIndex = 0;
      let htmlPara = "";
      let match: RegExpExecArray | null;

      while ((match = urlRegex.exec(para)) !== null) {
        const rawUrl = match[0];
        const matchStart = match.index;
        htmlPara += escapeHtml(para.slice(lastIndex, matchStart)).replace(/\r?\n/g, "<br />");
        lastIndex = matchStart + rawUrl.length;

        // Unsubscribe links are NEVER wrapped with click tracking
        const isUnsubLink =
          rawUrl === opts.unsubscribeUrl ||
          rawUrl.includes("/api/v1/unsubscribe/") ||
          rawUrl.includes("/unsubscribe/") ||
          (opts.unsubscribeToken ? rawUrl.includes(`/u/${opts.unsubscribeToken}`) : false);

        if (isUnsubLink || !opts.trackingClick) {
          htmlPara += `<a href="${escapeHtml(rawUrl)}" style="color: #0284c7; text-decoration: underline;">${escapeHtml(rawUrl)}</a>`;
        } else {
          const signedToken = createSignedTrackingToken(opts.unsubscribeToken, rawUrl);
          const clickUrl = `${opts.baseUrl}/api/v1/track/click/${signedToken}`;
          htmlPara += `<a href="${clickUrl}" style="color: #0284c7; text-decoration: underline;">${escapeHtml(rawUrl)}</a>`;
        }
      }

      htmlPara += escapeHtml(para.slice(lastIndex)).replace(/\r?\n/g, "<br />");
      return `<p style="margin: 0 0 16px 0; line-height: 1.6;">${htmlPara}</p>`;
    })
    .join("");

  let html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
</head>
<body style="margin: 0; padding: 16px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 14px; color: #1e293b; background-color: #ffffff;">
  <div>
    ${formattedHtmlParagraphs}
  </div>
`;

  if (opts.trackingOpen) {
    html += `  <img src="${opts.baseUrl}/api/v1/track/open/${opts.unsubscribeToken}" width="1" height="1" style="display:none !important;" alt="" />\n`;
  }

  html += `</body>
</html>`;

  return { text, html };
}

/**
 * Calculates a randomized jitter delay in seconds to protect sender domain reputation.
 */
export function calculateRandomJitterSec(minSec?: number, maxSec?: number): number {
  return computeSendJitterSeconds(minSec, maxSec);
}

/**
 * Rotates and selects the next available, least-loaded sender account for a campaign.
 * Enforces both the 25/hr hard cap and dynamic daily warm-up limits.
 */
export async function selectAvailableAccountForCampaign(campaignId: string, userId: string) {
  // 1. Fetch connected campaign accounts
  let accountIds: string[] = [];
  try {
    const links = await db.outreach_campaign_accounts.findMany({
      where: { campaign_id: campaignId },
      select: { email_account_id: true },
    });
    accountIds = links.map((l: any) => l.email_account_id);
  } catch {}

  if (accountIds.length === 0) {
    const campaign = await db.outreach_campaigns.findFirst({
      where: { id: campaignId },
      select: { source_ref: true },
    });
    accountIds = (campaign?.source_ref as any)?.sender_account_ids || [];
  }

  const whereClause: any = { user_id: userId };
  if (accountIds.length > 0) {
    whereClause.id = { in: accountIds };
  }

  const allAccounts = await db.email_accounts.findMany({
    where: whereClause,
  });

  const candidateAccounts = allAccounts.filter(
    (a: any) => a.status === "active" && a.provider !== "gmail_api"
  );

  if (candidateAccounts.length === 0) {
    const hasLegacyOAuth = allAccounts.some((a: any) => a.provider === "gmail_api");
    if (hasLegacyOAuth) {
      return {
        account: null,
        throttled: true,
        needsReconnect: true,
        reason: "Mailbox needs reconnect",
      };
    }
    return { account: null, throttled: false, reason: "No active sender accounts found for campaign" };
  }

  const now = new Date();
  const sixtyMinutesAgo = new Date(now.getTime() - 60 * 60 * 1000);

  const evaluatedAccounts: Array<{
    account: any;
    sentLastHour: number;
    sentToday: number;
    hourlyCap: number;
    dailyCap: number;
    availableCapacity: number;
  }> = [];

  for (const account of candidateAccounts) {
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

    const capacity = await getAccountDailyCapacitySnapshot(account, now);
    const hourlyCap = Math.min(account.hourly_limit || 25, 25);
    const dailyCap = capacity.effectiveCampaignDailyCap;
    const sentToday = capacity.campaignSentToday;

    const isHourlyThrottled = sentLastHour >= hourlyCap;
    const isDailyThrottled = capacity.isRateLimitedToday || capacity.remainingCampaignToday <= 0;
    const isWaitGapActive = Boolean(account.next_allowed_at && new Date(account.next_allowed_at) > now);

    if (!isHourlyThrottled && !isDailyThrottled && !isWaitGapActive) {
      evaluatedAccounts.push({
        account,
        sentLastHour,
        sentToday,
        hourlyCap,
        dailyCap,
        availableCapacity: Math.min(hourlyCap - sentLastHour, capacity.remainingCampaignToday),
      });
    }
  }

  if (evaluatedAccounts.length === 0) {
    return {
      account: null,
      throttled: true,
      reason: "All assigned sender accounts have reached their hourly (25/hr) or daily warmup limit",
    };
  }

  // Select least loaded account (fewest sends in the last hour)
  evaluatedAccounts.sort((a, b) => a.sentLastHour - b.sentLastHour);
  return { account: evaluatedAccounts[0].account, throttled: false };
}

export interface DispatchTransportInput {
  account: {
    id: string;
    user_id?: string;
    provider: string;
    from_name?: string | null;
    senderName?: string | null;
    from_email: string;
    reply_to?: string | null;
    reply_inbox_account_id?: string | null;
  };
  to: string;
  subject: string;
  text: string;
  html?: string;
  explicitMessageId: string;
  inReplyTo?: string | null;
  references?: string | null;
  headers?: Record<string, string>;
}

/**
 * Shared email transport: routes through Gmail API or validated external SMTP.
 * Enforces explicit RFC Message-ID and threading headers for both send paths.
 */
export async function dispatchEmailTransport(
  input: DispatchTransportInput
): Promise<{ messageId: string }> {
  const {
    account,
    to,
    subject,
    text,
    html,
    explicitMessageId,
    inReplyTo,
    references,
    headers = {},
  } = input;

  // Resolve effective Reply-To header: account.reply_to -> linked reply_inbox -> account.from_email
  let effectiveReplyTo = account.reply_to?.trim() || "";
  if (!effectiveReplyTo && account.reply_inbox_account_id) {
    try {
      const linkedInbox = await db.email_accounts.findFirst({
        where: account.user_id
          ? { id: account.reply_inbox_account_id, user_id: account.user_id }
          : { id: account.reply_inbox_account_id },
        select: { from_email: true },
      });
      if (linkedInbox?.from_email) {
        effectiveReplyTo = linkedInbox.from_email.trim();
      }
    } catch {}
  }
  if (!effectiveReplyTo) {
    effectiveReplyTo = account.from_email;
  }

  const mergedHeaders: Record<string, string> = {
    ...headers,
    "Message-ID": explicitMessageId,
  };
  if (inReplyTo) {
    mergedHeaders["In-Reply-To"] = inReplyTo;
    mergedHeaders["References"] = references || inReplyTo;
  }

  if (account.provider === "gmail_api") {
    throw new Error("Mailbox needs reconnect: reconnect with App Password over SMTP and IMAP before sending.");
  }

  // SMTP transport
  const creds = await getDecryptedAccountCredentials(account.id);
  if (!creds || !creds.smtp_host) {
    throw new Error("Invalid SMTP credentials for account");
  }

  const smtpHost = creds.smtp_host.trim();
  const smtpPort = Number(creds.smtp_port) || 587;
  const resolvedSmtp = resolveSmtpSecurity(smtpPort, creds.smtp_security);

  const transport = nodemailer.createTransport({
    host: smtpHost,
    port: smtpPort,
    secure: resolvedSmtp.secure,
    ...(resolvedSmtp.requireTLS ? { requireTLS: true } : {}),
    auth: {
      user: creds.smtp_username || account.from_email,
      pass: creds.smtp_password,
    },
    tls: {
      servername: smtpHost,
      rejectUnauthorized: false,
    },
    connectionTimeout: 8000,
    greetingTimeout: 6000,
    socketTimeout: 10000,
  });

  try {
    await transport.sendMail({
      from: formatFromHeader(account),
      to,
      replyTo: effectiveReplyTo,
      subject,
      text,
      ...(html ? { html } : {}),
      messageId: explicitMessageId,
      headers: mergedHeaders,
    });
    return { messageId: explicitMessageId };
  } finally {
    if (transport && typeof transport.close === "function") {
      transport.close();
    }
  }
}

/**
 * Sends a single email to a recipient, observing rate limits, headers, suppressions,
 * dual dispatch (Gmail REST API vs SMTP), and threading.
 */
export async function sendSingleRecipientEmail(recipientId: string) {
  const recipient = await db.campaign_recipients.findFirst({
    where: { id: recipientId },
  });

  if (!recipient || recipient.status !== "queued") {
    return {
      skipped: true,
      reason: recipient
        ? `Recipient status is '${recipient.status}' (only 'queued' can be dispatched)`
        : "Recipient not found",
    };
  }

  const campaign = await db.outreach_campaigns.findFirst({
    where: activeCampaignWhere({ id: recipient.campaign_id }),
  });

  if (!campaign || campaign.deleted_at || campaign.status !== "running") {
    return { skipped: true, reason: "Campaign is not running" };
  }

  const wsPause = await isUserWorkspaceSendingPaused(recipient.user_id);
  if (wsPause.paused) {
    return {
      throttled: true,
      workspacePaused: true,
      reason: wsPause.reason || "Workspace sending is paused by an administrator",
    };
  }

  const trialStatus = await getTrialStatus(recipient.user_id);
  if (trialStatus.status === "expired") {
    return {
      throttled: true,
      trialExpired: true,
      reason: "Free trial expired. Upgrade at /app/settings/billing to resume sending.",
    };
  }

  // Check plan limits (monthly and daily outreach quotas)
  try {
    await assertLimit(recipient.user_id, "monthly_outreach_emails", 1);
    await assertLimit(recipient.user_id, "daily_outreach_emails", 1);
  } catch (err: any) {
    logger.warn({ recipientId, userId: recipient.user_id, err: err.message }, "Outreach quota exceeded");
    return { skipped: true, reason: err.message };
  }

  // 1. Double check suppression
  const suppression = await db.suppressions.findFirst({
    where: { user_id: recipient.user_id, email: recipient.email.toLowerCase() },
  });

  if (suppression) {
    await db.campaign_recipients.update({
      where: { id: recipient.id },
      data: { status: "unsubscribed", error: "Suppression match" },
    });
    return { skipped: true, reason: "Suppressed" };
  }

  // 2. Resolve sender account
  let account: any = null;
  if (recipient.assigned_account_id) {
    account = await db.email_accounts.findFirst({
      where: { id: recipient.assigned_account_id },
    });
  }

  if (account && account.provider === "gmail_api") {
    return {
      skipped: true,
      throttled: true,
      needsReconnect: true,
      reason: "Mailbox needs reconnect",
    };
  }

  if (!account || account.status !== "active") {
    const wasDeliverabilityPaused = account?.status === "paused_deliverability";
    const selection = await selectAvailableAccountForCampaign(campaign.id, recipient.user_id);
    if (!selection.account) {
      if ((selection as any).needsReconnect) {
        return {
          skipped: true,
          throttled: true,
          needsReconnect: true,
          reason: "Mailbox needs reconnect",
        };
      }
      if (wasDeliverabilityPaused && recipient.assigned_account_id) {
        await db.campaign_recipients.update({
          where: { id: recipient.id },
          data: { assigned_account_id: null },
        }).catch(() => null);
      }
      return {
        throttled: selection.throttled || wasDeliverabilityPaused,
        pausedDeliverability: wasDeliverabilityPaused,
        reason: wasDeliverabilityPaused
          ? account.deliverability_pause_reason || "Sender account paused due to deliverability signals"
          : selection.reason || "No available sender account",
      };
    }
    account = selection.account;

    // Update recipient assignment
    await db.campaign_recipients.update({
      where: { id: recipient.id },
      data: { assigned_account_id: account.id },
    });
  }

  // Verify rate limit on resolved account
  const sixtyMinutesAgo = new Date(Date.now() - 60 * 60 * 1000);
  const sentLastHour = await db.email_messages.count({
    where: {
      email_account_id: account.id,
      sent_at: { gte: sixtyMinutesAgo },
      status: "sent",
    },
  });

  const hourlyCap = Math.min(account.hourly_limit || 25, 25);
  if (sentLastHour >= hourlyCap) {
    logger.warn({ accountId: account.id, sentLastHour, hourlyCap }, "Account reached hourly cap of 25");
    return { throttled: true, reason: "Hourly limit reached" };
  }

  // Check per-account wait gap cooldown
  if (account.next_allowed_at && new Date(account.next_allowed_at) > new Date()) {
    const cooldownMs = new Date(account.next_allowed_at).getTime() - Date.now();
    const cooldownSec = Math.ceil(cooldownMs / 1000);
    logger.warn({ accountId: account.id, cooldownSec }, "Account wait gap cooldown active");
    return { throttled: true, reason: `Account wait gap active (cooldown: ${cooldownSec}s remaining)` };
  }

  // Atomically reserve 1 UTC daily campaign capacity slot (enforces adaptive cap + 50% safety invariant)
  const capReservation = await reserveAccountDailyCapacity(account, new Date());
  if (!capReservation.allowed) {
    logger.warn(
      {
        accountId: account.id,
        sentToday: capReservation.snapshot.campaignSentToday,
        dailyCap: capReservation.snapshot.effectiveCampaignDailyCap,
      },
      "Account reached daily warmup limit"
    );
    return { throttled: true, reason: capReservation.reason };
  }
  const reservedSlot: DailyCapacityReservation = capReservation.reservation;

  const currentStep = recipient.current_step || 0;

  // Never resend initial email if recipient already has sent metadata
  if (currentStep === 0 && (recipient.sent_at || recipient.last_sent_at || recipient.thread_message_id)) {
    await releaseAccountDailyCapacity(reservedSlot);
    await db.campaign_recipients.update({
      where: { id: recipient.id },
      data: { status: "sent" },
    }).catch(() => null);
    return { skipped: true, reason: "Initial email already sent" };
  }

  // Idempotency guard: check if this exact step was already recorded as sent
  try {
    const alreadySentStep = await db.email_messages.findFirst({
      where: {
        recipient_id: recipient.id,
        direction: "out",
        kind: currentStep === 0 ? "initial" : "followup",
        step_no: currentStep,
        status: "sent",
      },
    });
    if (alreadySentStep) {
      await releaseAccountDailyCapacity(reservedSlot);
      await db.campaign_recipients.update({
        where: { id: recipient.id },
        data: { status: "sent" },
      }).catch(() => null);
      return { skipped: true, reason: `Step ${currentStep} already sent` };
    }
  } catch {}

  // 3. Atomically claim recipient ('queued' -> 'sending') so concurrent or retried workers cannot double-send
  const claimed = await db.campaign_recipients.updateMany({
    where: { id: recipient.id, status: "queued" },
    data: { status: "sending", sending_started_at: new Date() },
  });
  if (!claimed || claimed.count === 0) {
    await releaseAccountDailyCapacity(reservedSlot);
    return { skipped: true, reason: "Recipient already claimed or no longer queued" };
  }

  const trackingBaseUrl = await resolveTrackingBaseUrl(
    recipient.user_id,
    campaign.tracking_domain_id
  );
  const unsubscribeUrl = `${trackingBaseUrl}/u/${recipient.unsubscribe_token}`;
  const businessAddress = await resolveUserWorkspaceBusinessAddress(recipient.user_id);
  const templateVars = {
    ...((recipient.vars as any) || {}),
    business_address: businessAddress,
    sender_first_name: resolveSenderFirstName(account),
  };

  let finalSubject = "";
  let finalBody = "";
  let stepTrackingOpen = Boolean(campaign.tracking_open);
  let stepTrackingClick = Boolean(campaign.tracking_click);
  let isThreadedFollowup = false;
  let inReplyToId: string | undefined = undefined;
  let transportAcceptedMessageId: string | null = null;
  let selectedVariantId: string | null = recipient.variant_id || null;

  try {
    // Select A/B test variant if configured for this campaign step (preserves assigned variant_id on retry)
    const selectedVariant = await selectVariantForRecipient(campaign.id, currentStep, recipient);
    if (selectedVariant) {
      selectedVariantId = selectedVariant.id;
    }

    const effectiveSubjectTemplate =
      selectedVariant?.subject_template || campaign.subject_template;
    const effectiveBodyTemplate =
      selectedVariant?.body_template || campaign.body_template;

    // 4. Generate content for initial outreach or follow-up step
    if (currentStep === 0) {
      // Step 0: Initial Outreach
      if (campaign.mode === "ai") {
        let rawApiKey = "";
        if (campaign.openai_key_id) {
          const keyRecord = await db.api_keys.findFirst({
            where: { id: campaign.openai_key_id, user_id: recipient.user_id },
          });
          if (keyRecord?.key_enc) {
            try {
              rawApiKey = decrypt(keyRecord.key_enc);
            } catch {}
          }
        }
        if (!rawApiKey) {
          rawApiKey = (await getUserApiKey(recipient.user_id, "openai")) || "";
        }

        if (rawApiKey) {
          const generated = await generateOutreachEmail({
            apiKey: rawApiKey,
            senderName: account.from_name,
            recipientName: recipient.name || undefined,
            recipientCompany: recipient.company || undefined,
            recipientWebsite: (recipient.vars as any)?.website || undefined,
            goalOrOffer: (campaign.ai_config as any)?.goalOrOffer,
            tone: (campaign.ai_config as any)?.tone,
            textModel: campaign.text_model || (campaign.ai_config as any)?.textModel,
          });
          finalSubject = resolveSpintax(generated.subject);
          finalBody = resolveSpintax(generated.body);
        } else {
          finalSubject = renderEmailTemplate(
            effectiveSubjectTemplate || "Quick question for {{company_name|your business}}",
            templateVars,
            unsubscribeUrl
          );
          finalBody = renderEmailTemplate(
            effectiveBodyTemplate || "Hi {{first_name|there}},\n\nWould love to connect.",
            templateVars,
            unsubscribeUrl
          );
        }
      } else {
        finalSubject = renderEmailTemplate(
          effectiveSubjectTemplate || "Hello {{company_name|there}}",
          templateVars,
          unsubscribeUrl
        );
        finalBody = renderEmailTemplate(
          effectiveBodyTemplate || "Hi {{first_name|there}},\n\nWould love to connect.",
          templateVars,
          unsubscribeUrl
        );
      }
    } else {
      // Follow-up step (> 0)
      let stepRecord: any = null;
      try {
        if (db.campaign_steps?.findFirst) {
          stepRecord = await db.campaign_steps.findFirst({
            where: { campaign_id: campaign.id, step_no: currentStep },
          });
        }
      } catch {}

      if (typeof stepRecord?.tracking_open === "boolean") {
        stepTrackingOpen = stepRecord.tracking_open;
      }
      if (typeof stepRecord?.tracking_click === "boolean") {
        stepTrackingClick = stepRecord.tracking_click;
      }

      const previousSubject = recipient.generated_subject || campaign.subject_template || "Our conversation";
      const subjectTpl =
        selectedVariant?.subject_template ||
        stepRecord?.subject_template ||
        `Re: ${previousSubject.replace(/^Re:\s*/i, "")}`;

      finalSubject = renderEmailTemplate(
        subjectTpl,
        {
          previous_subject: previousSubject,
          ...templateVars,
        },
        unsubscribeUrl
      );

      finalBody = renderEmailTemplate(
        selectedVariant?.body_template ||
          stepRecord?.body_template ||
          "Following up on my previous note. Let me know if you have 5 minutes to chat.",
        templateVars,
        unsubscribeUrl
      );

      if (recipient.thread_message_id) {
        isThreadedFollowup = true;
        inReplyToId = recipient.thread_message_id;
      }
    }

    // Construct Pure Message body (text/plain only unless tracking/HTML is active)
    const { text: plainTextBody, html: htmlBody } = buildEmailMultipartBodies({
      bodyText: finalBody,
      unsubscribeUrl,
      trackingOpen: stepTrackingOpen,
      trackingClick: stepTrackingClick,
      unsubscribeToken: recipient.unsubscribe_token,
      baseUrl: trackingBaseUrl,
    });

    // Generate explicit RFC Message-ID
    const senderDomain = account.from_email.split("@")[1] || "leadreach.ai";
    const explicitMessageId = `<${crypto.randomUUID()}@${senderDomain}>`;

    const transportResult = await dispatchEmailTransport({
      account,
      to: recipient.email,
      subject: finalSubject,
      text: plainTextBody,
      html: htmlBody,
      explicitMessageId,
      inReplyTo: inReplyToId,
      references: inReplyToId,
      headers: {
        "List-Unsubscribe": `<${unsubscribeUrl}>`,
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
        "X-LeadReachAI-Campaign-Id": campaign.id,
        "X-LeadReachAI-Recipient-Id": recipient.id,
      },
    });

    const messageId = transportResult.messageId;
    transportAcceptedMessageId = messageId;

    const looksLikeUserHtml = /<(?:html|body|p|div|br|table|a|span)\b/i.test(finalBody);

    // 6. Record message in database
    await db.email_messages.create({
      data: {
        user_id: recipient.user_id,
        recipient_id: recipient.id,
        lead_id: recipient.lead_id || null,
        email_account_id: account.id,
        variant_id: selectedVariantId,
        direction: "out",
        kind: currentStep === 0 ? "initial" : "followup",
        step_no: currentStep,
        message_id: messageId,
        in_reply_to: inReplyToId || null,
        references: inReplyToId || null,
        from_email: account.from_email,
        to_email: recipient.email,
        subject: finalSubject,
        snippet: buildPreviewSnippet(plainTextBody || finalBody, 150) || finalBody.slice(0, 150),
        body_text: plainTextBody || finalBody,
        body_html: looksLikeUserHtml ? sanitizeInboundEmailHtml(finalBody) || null : null,
        status: "sent",
        sent_at: new Date(),
      },
    });

    // Monotonic campaign/step send counters (independent of recipient status transitions)
    try {
      await db.outreach_campaigns.update({
        where: { id: campaign.id },
        data: {
          dispatched_count: { increment: 1 },
          ...(currentStep === 0 ? { initial_sent_count: { increment: 1 } } : {}),
        },
      });
      if (currentStep > 0 && db.campaign_steps?.updateMany) {
        await db.campaign_steps.updateMany({
          where: { campaign_id: campaign.id, step_no: currentStep },
          data: { sent_count: { increment: 1 } },
        });
      }
    } catch {}

    // Reconcile daily capacity reservation & initialize ramp start timestamp on first campaign send
    commitAccountDailyCapacity(reservedSlot);
    await ensureAccountRampStarted(account);

    // 7. Calculate next follow-up date if further steps exist
    let nextFollowupAt: Date | null = null;
    try {
      if (db.campaign_steps?.findFirst) {
        const nextStep = await db.campaign_steps.findFirst({
          where: { campaign_id: campaign.id, step_no: currentStep + 1 },
        });
        if (nextStep) {
          const delayDays = nextStep.delay_days || 3;
          nextFollowupAt = new Date(Date.now() + delayDays * 24 * 60 * 60 * 1000);
        }
      }
    } catch {}

    await db.campaign_recipients.update({
      where: { id: recipient.id },
      data: {
        status: "sent",
        variant_id: selectedVariantId,
        sent_at: new Date(),
        last_sent_at: new Date(),
        generated_subject: finalSubject,
        generated_body: finalBody,
        thread_message_id: recipient.thread_message_id || messageId,
        current_step: currentStep,
        next_followup_at: nextFollowupAt,
        attempts: (recipient.attempts || 0) + 1,
        error: null,
      },
    });

    // Update account's next_allowed_at with randomized wait gap (default 120–300s)
    const { minSeconds: minGap, maxSeconds: maxGap } = resolveAccountJitterBounds(account, campaign);
    const gapSec = calculateRandomJitterSec(minGap, maxGap);
    const nextAllowed = new Date(Date.now() + gapSec * 1000);

    try {
      await db.email_accounts.update({
        where: { id: account.id },
        data: { next_allowed_at: nextAllowed },
      });
      if (account.consecutive_smtp_auth_failures > 0) {
        await resetAccountAuthFailures(account.id);
      }
    } catch {}

    logger.info(
      { recipientId: recipient.id, email: recipient.email, messageId, step: currentStep, gapSec },
      "Outreach email dispatched successfully"
    );

    trackUsageIncrement(recipient.user_id, "monthly_outreach_emails", 1).catch(() => null);

    return { success: true, messageId };
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : "Failed to send email";
    logger.error({ err, recipientId: recipient.id }, "Failed to send outreach email");

    if (!transportAcceptedMessageId) {
      await releaseAccountDailyCapacity(reservedSlot);
    }

    // Handle Gmail/provider daily rate limit (e.g. 550 5.4.5 or 454 4.7.0) without failing lead
    if (!transportAcceptedMessageId && account && isGmailDailyLimitError(errorMsg)) {
      const nextRetryAt = await markAccountRateLimitedForToday(account.id, errorMsg);
      await db.campaign_recipients.update({
        where: { id: recipient.id },
        data: {
          status: "queued",
          assigned_account_id: null,
          error: `Provider rate limit reached; queued for retry after ${nextRetryAt.toISOString()}`,
        },
      }).catch(() => null);
      return { throttled: true, rateLimited: true, error: errorMsg };
    }

    // Handle SMTP authentication failure: auto-pause ONLY this account on 3 consecutive failures
    if (!transportAcceptedMessageId && account && isSmtpAuthFailureError(errorMsg)) {
      const authRes = await recordAccountAuthFailure(account.id, errorMsg);
      await db.campaign_recipients.update({
        where: { id: recipient.id },
        data: {
          status: "queued",
          assigned_account_id: null,
          error: authRes.paused
            ? `Sender paused after ${authRes.consecutiveFailures} auth failures; queued cleanly`
            : `Transient sender auth failure (${authRes.consecutiveFailures}/3); retrying`,
        },
      }).catch(() => null);
      return {
        throttled: true,
        authFailed: true,
        accountPaused: authRes.paused,
        error: errorMsg,
      };
    }

    // Handle synchronous SMTP hard bounce (e.g. 550 5.1.1 User Unknown): suppress + evaluate >2% bounce rate
    if (!transportAcceptedMessageId && account && isPermanentHardBounceSmtpError(errorMsg)) {
      const bounceEval = await recordHardBounceAndSuppress({
        userId: recipient.user_id,
        accountId: account.id,
        recipientId: recipient.id,
        campaignId: campaign.id,
        email: recipient.email,
        reason: errorMsg,
      });
      return {
        success: false,
        bounced: true,
        accountPaused: bounceEval.paused,
        error: errorMsg,
      };
    }

    if (transportAcceptedMessageId) {
      // Partial failure: mail server accepted the message, but DB persistence failed.
      // Mark as needs_review (never failed/queued) so it is never auto-resent.
      await db.campaign_recipients.update({
        where: { id: recipient.id },
        data: {
          status: "needs_review",
          thread_message_id: recipient.thread_message_id || transportAcceptedMessageId,
          attempts: (recipient.attempts || 0) + 1,
          error: `Email accepted by transport (${transportAcceptedMessageId}) but DB update failed: ${errorMsg}. Do not auto-resend without verifying Sent folder.`,
        },
      }).catch(() => null);

      return { success: false, partialFailure: true, messageId: transportAcceptedMessageId, error: errorMsg };
    }

    await db.campaign_recipients.update({
      where: { id: recipient.id },
      data: {
        status: "failed",
        attempts: (recipient.attempts || 0) + 1,
        error: errorMsg,
      },
    });

    return { success: false, error: errorMsg };
  }
}

/**
 * Safely recovers recipients left in 'sending' state after a worker crash.
 * Marks them 'needs_review' after STUCK_SENDING_MINUTES (default 15m) — never auto-resends.
 */
export async function recoverStuckSendingRecipients(
  campaignId?: string,
  now: Date = new Date()
): Promise<number> {
  const rawMinutes = Number(process.env.STUCK_SENDING_MINUTES);
  const stuckMinutes = Number.isFinite(rawMinutes) && rawMinutes > 0 ? rawMinutes : 15;
  const stuckCutoff = new Date(now.getTime() - stuckMinutes * 60 * 1000);

  try {
    const whereClause: any = {
      status: "sending",
      sending_started_at: { lt: stuckCutoff },
    };
    if (campaignId) {
      whereClause.campaign_id = campaignId;
    }

    const res = await db.campaign_recipients.updateMany({
      where: whereClause,
      data: {
        status: "needs_review",
        error: `Recipient stayed in 'sending' for over ${stuckMinutes}m (possible worker crash). Marked as needs_review; never auto-resend.`,
      },
    });

    if (res.count > 0) {
      logger.warn(
        { campaignId, count: res.count, stuckMinutes, stuckCutoff: stuckCutoff.toISOString() },
        "Stuck sending recovery: Marked crashed 'sending' recipients as needs_review"
      );
    }
    return res.count;
  } catch (err) {
    logger.error({ err, campaignId }, "Failed to recover stuck 'sending' recipients");
    return 0;
  }
}

function classifySendResultSkipReason(result: any): DispatchSkipReason {
  const reasonText = String(result?.reason || result?.error || "").toLowerCase();
  if (result?.needsReconnect || reasonText.includes("reconnect")) return "mailbox_needs_reconnect";
  if (result?.workspacePaused) return "workspace_paused";
  if (result?.trialExpired) return "trial_expired";
  if (result?.rateLimited || reasonText.includes("rate limit")) return "account_rate_limited";
  if (
    result?.pausedDeliverability ||
    reasonText.includes("no active sender") ||
    reasonText.includes("not active") ||
    reasonText.includes("deliverability")
  ) {
    return "inbox_inactive_or_unhealthy";
  }
  if (
    reasonText.includes("already claimed") ||
    reasonText.includes("already sent") ||
    reasonText.includes("suppressed") ||
    reasonText.includes("only 'queued'")
  ) {
    return "already_claimed_or_sent";
  }
  return "no_inbox_capacity";
}

/**
 * Periodic dispatch loop: Finds running campaigns, validates sending window,
 * applies randomized jitter, and schedules emails through BullMQ.
 */
export async function dispatchRunningCampaigns(
  now: Date = new Date()
): Promise<{
  dispatched: number;
  throttled: number;
  scheduled: number;
  skipReasons: SkipReasonCounts;
  blockedCampaignIds: string[];
}> {
  const runningCampaigns = await db.outreach_campaigns.findMany({
    where: activeCampaignWhere({ status: "running" }),
  });
  const pausedUsers = await getPausedUserIdsSet();
  const trialExpiredUsers = await getTrialExpiredUserIdsSet(now);
  const unverifiedUsers = await getUnverifiedUserIdsSet(
    runningCampaigns.map((c: any) => c.user_id)
  );

  let totalDispatched = 0;
  let totalThrottled = 0;
  let totalScheduled = 0;
  let totalQueuedSeen = 0;
  const skipReasons: SkipReasonCounts = {};
  const blockedCampaignIds = new Set<string>();
  const accountEvalCache: AccountEvaluationCache = new Map();

  for (const campaign of runningCampaigns) {
    try {
      const isPaused = pausedUsers.has(campaign.user_id);
      const isTrialExpired = trialExpiredUsers.has(campaign.user_id);
      const isUnverified = unverifiedUsers.has(campaign.user_id);

      if (isPaused || isTrialExpired || isUnverified) {
        const queuedCount = await db.campaign_recipients.count({
          where: { campaign_id: campaign.id, status: "queued" },
        });
        if (queuedCount > 0) {
          totalQueuedSeen += queuedCount;
          incrementSkipReason(
            skipReasons,
            isPaused
              ? "workspace_paused"
              : isTrialExpired
                ? "trial_expired"
                : "email_not_verified",
            queuedCount
          );
          blockedCampaignIds.add(campaign.id);
        }
        continue; // Paused workspace, expired trial, or unverified email: preserve queued leads
      }
      // 0. Recover any recipients stuck in 'sending' after a worker crash (marks needs_review, never auto-resends)
      await recoverStuckSendingRecipients(campaign.id, now);

      const windowStart = (campaign.send_window as any)?.startHour ?? 9;
      const windowEnd = (campaign.send_window as any)?.endHour ?? 18;
      const daysOfWeek = campaign.days_of_week && campaign.days_of_week.length > 0
        ? campaign.days_of_week
        : [1, 2, 3, 4, 5];

      // 1. Fetch candidate queued recipients (multi-day campaigns stay queued without 24h expiry;
      //    crashed 'sending' recipients are recovered above by recoverStuckSendingRecipients)
      const queuedRecipients = await db.campaign_recipients.findMany({
        where: {
          campaign_id: campaign.id,
          status: "queued",
        },
        take: 20,
      });

      if (queuedRecipients.length === 0) {
        // Check if all recipients have finished
        const pending = await db.campaign_recipients.count({
          where: { campaign_id: campaign.id, status: { in: ["queued", "sending"] } },
        });

        if (pending === 0) {
          // Check if any followups are still scheduled
          const scheduledFollowups = await db.campaign_recipients.count({
            where: { campaign_id: campaign.id, next_followup_at: { not: null } },
          });

          if (scheduledFollowups === 0) {
            await db.outreach_campaigns.update({
              where: { id: campaign.id },
              data: { status: "completed", completed_at: new Date() },
            });
            logger.info({ campaignId: campaign.id }, "Campaign completed all steps");
          }
        }
        continue;
      }

      totalQueuedSeen += queuedRecipients.length;

      // Batch-fetch lead timezones and candidate sender accounts (avoids N+1 queries)
      const leadIds = Array.from(
        new Set(queuedRecipients.map((r: any) => r.lead_id).filter(Boolean))
      ) as string[];
      const leadTimezoneMap = new Map<string, string | null>();
      if (leadIds.length > 0 && db.leads?.findMany) {
        try {
          const leadRows = await db.leads.findMany({
            where: { id: { in: leadIds } },
            select: { id: true, timezone: true },
          });
          for (const l of leadRows) {
            leadTimezoneMap.set(l.id, l.timezone || null);
          }
        } catch {}
      }

      const assignedAccountIds = Array.from(
        new Set(queuedRecipients.map((r: any) => r.assigned_account_id).filter(Boolean))
      ) as string[];
      const candidateAccounts = await loadCampaignCandidateAccounts(campaign, assignedAccountIds);
      const accountMap = new Map<string, any>(candidateAccounts.map((a: any) => [a.id, a]));

      // 2. Dispatch eligible recipients inside their effective timezone sending window
      // Track cumulative delay strictly per sending account so multiple accounts run independently
      const perAccountNextSlotMs = new Map<string, number>();
      for (const rec of queuedRecipients) {
        const currentStep = rec.current_step ?? 0;
        if (currentStep === 0 && (rec.sent_at || rec.last_sent_at || rec.thread_message_id)) {
          incrementSkipReason(skipReasons, "already_claimed_or_sent");
          blockedCampaignIds.add(campaign.id);
          continue;
        }

        const acc = rec.assigned_account_id ? accountMap.get(rec.assigned_account_id) : null;
        if (acc?.provider === "gmail_api") {
          totalThrottled++;
          incrementSkipReason(skipReasons, "mailbox_needs_reconnect");
          blockedCampaignIds.add(campaign.id);
          continue;
        }

        const recipientTimezone =
          normalizeIanaTimezone((rec.vars as any)?.timezone) ||
          normalizeIanaTimezone(rec.lead_id ? leadTimezoneMap.get(rec.lead_id) : null);

        const effectiveTimezone = resolveEffectiveSendingTimezone({
          recipientTimezone,
          campaignTimezone: campaign.timezone,
          accountTimezone: acc?.timezone,
        });

        const inWindow = isWithinSendingWindow(now, {
          timezone: effectiveTimezone,
          startHour: windowStart,
          endHour: windowEnd,
          daysOfWeek,
        });

        if (!inWindow) {
          incrementSkipReason(
            skipReasons,
            recipientTimezone
              ? "sending_window_closed_lead_tz"
              : "sending_window_closed_campaign_tz"
          );
          blockedCampaignIds.add(campaign.id);
          continue; // Outside recipient/campaign local sending window; resume on next cycle
        }

        const accountStatus = await resolveRecipientAccountDiagnostic({
          assignedAccountId: rec.assigned_account_id,
          candidateAccounts,
          now,
          cache: accountEvalCache,
          allowFallback: !acc || (acc.status !== "active" && acc.provider !== "gmail_api"),
        });

        if (!accountStatus.ready) {
          totalThrottled++;
          incrementSkipReason(skipReasons, accountStatus.reason || "no_inbox_capacity");
          blockedCampaignIds.add(campaign.id);
          continue;
        }

        const { minSeconds: accountMinGap, maxSeconds: accountMaxGap } =
          resolveAccountJitterBounds(acc, campaign);
        let accountCooldownMs = 0;

        if (acc?.next_allowed_at && new Date(acc.next_allowed_at) > now) {
          accountCooldownMs = new Date(acc.next_allowed_at).getTime() - now.getTime();
        }

        const accountKey = rec.assigned_account_id || "__unassigned__";
        const jitterSec = calculateRandomJitterSec(accountMinGap, accountMaxGap);
        const existingSlotMs = perAccountNextSlotMs.get(accountKey);
        const totalDelayMs =
          existingSlotMs === undefined
            ? accountCooldownMs
            : Math.max(existingSlotMs, accountCooldownMs);
        perAccountNextSlotMs.set(accountKey, totalDelayMs + jitterSec * 1000);

        // Queue in BullMQ if available
        const enqueued = await queueEmailSend(rec.id, totalDelayMs, currentStep);
        if (enqueued) {
          totalScheduled++;
        } else {
          // If offline and account cooldown is active, mark throttled
          if (accountCooldownMs > 0) {
            totalThrottled++;
            incrementSkipReason(skipReasons, "no_inbox_capacity");
            blockedCampaignIds.add(campaign.id);
            continue;
          }

          // Fallback direct execution if Redis queue is offline
          const result = await sendSingleRecipientEmail(rec.id);
          if (result && "success" in result && result.success) {
            totalDispatched++;
          } else {
            if (result && "throttled" in result && result.throttled) {
              totalThrottled++;
            }
            incrementSkipReason(skipReasons, classifySendResultSkipReason(result));
            blockedCampaignIds.add(campaign.id);
          }
        }
      }
    } catch (err) {
      logger.error({ err, campaignId: campaign.id }, "Error in campaign dispatch loop");
    }
  }

  const nonQuietSkipReasons = Object.keys(skipReasons).filter(
    (k) => k !== "mailbox_needs_reconnect"
  );
  if (totalQueuedSeen > 0 && totalDispatched === 0 && totalScheduled === 0 && nonQuietSkipReasons.length > 0) {
    logger.info(
      {
        phase: "initial",
        queuedRecipients: totalQueuedSeen,
        campaignIds: Array.from(blockedCampaignIds),
        skipReasons,
      },
      "Email dispatch tick had queued recipients but nothing was dispatched"
    );
  }

  return {
    dispatched: totalDispatched,
    throttled: totalThrottled,
    scheduled: totalScheduled,
    skipReasons,
    blockedCampaignIds: Array.from(blockedCampaignIds),
  };
}
