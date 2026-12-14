import crypto from "node:crypto";
import { db } from "@/server/db";
import { logger } from "@/server/logger";
import { dispatchEmailTransport } from "@/server/email/sending-engine";
import { getDecryptedAccountCredentials } from "@/server/email/account-service";
import { isUserWorkspaceSendingPaused } from "@/server/workspace/sending-control";
import {
  buildPreviewSnippet,
  buildReplySubject,
  buildThreadingHeaders,
  normalizeRfcMessageId,
} from "@/server/email/inbox-content";
import {
  backfillThreadBodiesFromImap,
  type ImapClientFactory,
} from "@/server/email/imap-mailbox-sync";

export interface InboxReplyListItem {
  id: string;
  subject: string;
  preview: string;
  isPreviewOnly: boolean;
  sentAt: string;
  replyCategory: string | null;
  replyCategorySource: string | null;
  recipientId: string | null;
  leadId: string | null;
  fromEmail: string | null;
  inReplyTo: string | null;
  lead: {
    id: string | null;
    name: string | null;
    email: string | null;
    company: string | null;
    href: string | null;
  };
  campaign: {
    id: string;
    name: string;
    href: string;
  } | null;
}

export interface InboxThreadMessage {
  id: string;
  direction: "in" | "out";
  kind: string;
  stepNo: number;
  messageId: string;
  inReplyTo: string | null;
  references: string | null;
  fromEmail: string | null;
  toEmail: string | null;
  subject: string;
  bodyText: string | null;
  bodyHtml: string | null;
  snippet: string | null;
  isPreviewOnly: boolean;
  status: string;
  replyCategory: string | null;
  sentAt: string;
  mailboxEmail: string | null;
  mailboxLabel: string | null;
}

export interface InboxScheduledReplyItem {
  id: string;
  status: "scheduled" | "sending" | "sent" | "held" | "cancelled" | "failed";
  subject: string;
  bodyText: string;
  toEmail: string;
  scheduledFor: string;
  userTimezone: string;
  holdReason: string | null;
  error: string | null;
  emailAccountId: string;
  createdAt: string;
  updatedAt: string;
}

export interface InboxThreadDetail {
  anchorMessageId: string;
  subject: string;
  replyCategory: string | null;
  replyCategorySource: string | null;
  userTimezone: string;
  workspacePaused: boolean;
  workspacePauseReason: string | null;
  lead: {
    id: string | null;
    name: string | null;
    email: string | null;
    company: string | null;
    timezone: string | null;
    status: string | null;
    href: string | null;
  };
  campaign: {
    id: string;
    name: string;
    href: string;
    sequenceStep: number | null;
    sequenceStepLabel: string | null;
  } | null;
  mailbox: {
    id: string;
    label: string;
    fromEmail: string;
    fromName: string | null;
    status: string;
    provider: string;
    connected: boolean;
    disconnectReason: string | null;
  } | null;
  messages: InboxThreadMessage[];
  scheduledReplies: InboxScheduledReplyItem[];
}

export function isMailboxConnectedForSend(account: any): {
  connected: boolean;
  reason: string | null;
} {
  if (!account) {
    return { connected: false, reason: "Original sending mailbox no longer exists." };
  }
  if (account.provider === "gmail_api") {
    return {
      connected: false,
      reason: "Mailbox needs reconnect with App Password over SMTP/IMAP.",
    };
  }
  if (account.status !== "active") {
    return {
      connected: false,
      reason:
        account.last_error ||
        `Mailbox is disconnected (status: ${account.status}).`,
    };
  }
  if (!account.smtp_host) {
    return {
      connected: false,
      reason: "Mailbox SMTP host is not configured.",
    };
  }
  return { connected: true, reason: null };
}

export async function listInboxReplies(params: {
  userId: string;
  page?: number;
  pageSize?: number;
  category?: string;
  campaignId?: string;
}) {
  const page = Math.max(1, params.page || 1);
  const pageSize = Math.min(100, Math.max(1, params.pageSize || 50));
  const skip = (page - 1) * pageSize;

  const whereClause: any = {
    user_id: params.userId,
    direction: "in",
  };
  if (params.category && params.category !== "all") {
    whereClause.reply_category = params.category;
  }
  if (params.campaignId === "unmatched") {
    whereClause.recipient_id = null;
  } else if (params.campaignId && params.campaignId !== "all") {
    whereClause.recipient = { campaign_id: params.campaignId };
  }

  const [rows, totalCount, campaigns, heldNotifications, userRow] = await Promise.all([
    db.email_messages.findMany({
      where: whereClause,
      take: pageSize,
      skip,
      orderBy: { sent_at: "desc" },
      include: {
        recipient: {
          include: {
            campaign: {
              select: { id: true, name: true, deleted_at: true },
            },
          },
        },
        lead: {
          select: { id: true, company_name: true, email: true, extra: true },
        },
      },
    }),
    db.email_messages.count({ where: whereClause }),
    db.outreach_campaigns.findMany({
      where: { user_id: params.userId, deleted_at: null },
      select: { id: true, name: true },
      orderBy: { created_at: "desc" },
      take: 100,
    }),
    db.notifications?.findMany
      ? db.notifications
          .findMany({
            where: {
              user_id: params.userId,
              read_at: null,
              type: {
                in: [
                  "scheduled_reply_held_replied",
                  "scheduled_reply_held_unsubscribed",
                  "scheduled_reply_held_bounced",
                ],
              },
            },
            orderBy: { created_at: "desc" },
            take: 10,
          })
          .catch(() => [])
      : Promise.resolve([]),
    db.users.findUnique({
      where: { id: params.userId },
      select: { timezone: true },
    }),
  ]);

  // If mock-db or partial select didn't hydrate campaign/lead, fetch missing campaigns safely
  const missingCampIds = new Set<string>();
  for (const r of rows || []) {
    if (r.recipient?.campaign_id && !r.recipient?.campaign) {
      missingCampIds.add(r.recipient.campaign_id);
    }
  }
  const extraCampaignMap = new Map<string, { id: string; name: string }>();
  if (missingCampIds.size > 0) {
    const camps = await db.outreach_campaigns.findMany({
      where: { id: { in: Array.from(missingCampIds) }, user_id: params.userId },
      select: { id: true, name: true },
    });
    for (const c of camps || []) {
      extraCampaignMap.set(c.id, { id: c.id, name: c.name });
    }
  }

  const items: InboxReplyListItem[] = (rows || []).map((row: any) => {
    const rec = row.recipient || null;
    const camp = rec?.campaign || (rec?.campaign_id ? extraCampaignMap.get(rec.campaign_id) : null) || null;
    const leadRecord = row.lead || null;
    const leadEmail = rec?.email || row.from_email || leadRecord?.email || null;
    const leadName =
      rec?.name ||
      (leadRecord?.extra as any)?.contact_name ||
      (leadRecord?.extra as any)?.full_name ||
      null;
    const leadCompany = rec?.company || leadRecord?.company_name || null;
    const resolvedLeadId = row.lead_id || rec?.lead_id || leadRecord?.id || null;

    const leadHref = leadEmail
      ? `/app/leads?q=${encodeURIComponent(leadEmail)}`
      : camp
      ? `/app/outreach/${camp.id}`
      : null;

    const rawPreviewSource = row.body_text || row.snippet || "";
    const preview = buildPreviewSnippet(rawPreviewSource, 150) || row.snippet || "";
    const isPreviewOnly = !row.body_text && !row.body_html;

    return {
      id: row.id,
      subject: row.subject || "Reply to outreach",
      preview,
      isPreviewOnly,
      sentAt: new Date(row.sent_at || row.created_at).toISOString(),
      replyCategory: row.reply_category || "uncategorized",
      replyCategorySource: row.reply_category_source || null,
      recipientId: row.recipient_id || null,
      leadId: resolvedLeadId,
      fromEmail: row.from_email || null,
      inReplyTo: row.in_reply_to || null,
      lead: {
        id: resolvedLeadId,
        name: leadName,
        email: leadEmail,
        company: leadCompany,
        href: leadHref,
      },
      campaign: camp
        ? {
            id: camp.id,
            name: camp.name,
            href: `/app/outreach/${camp.id}`,
          }
        : null,
    };
  });

  return {
    items,
    totalCount,
    page,
    pageSize,
    campaigns: (campaigns || []).map((c: any) => ({ id: c.id, name: c.name })),
    heldNotifications: (heldNotifications || []).map((n: any) => ({
      id: n.id,
      type: n.type,
      title: n.title,
      body: n.body,
      entityId: n.entity_id,
      createdAt: new Date(n.created_at).toISOString(),
    })),
    userTimezone: userRow?.timezone || "UTC",
  };
}

async function resolveThreadMessagesForAnchor(userId: string, anchor: any): Promise<any[]> {
  let messages: any[] = [];

  if (anchor.recipient_id) {
    messages = await db.email_messages.findMany({
      where: {
        user_id: userId,
        recipient_id: anchor.recipient_id,
      },
      orderBy: { sent_at: "asc" },
      include: {
        email_account: {
          select: { id: true, label: true, from_email: true, from_name: true, status: true, provider: true, last_error: true, smtp_host: true },
        },
      },
    });
  } else {
    const peerEmail = (anchor.from_email || anchor.to_email || "").toLowerCase().trim();
    const orClauses: any[] = [{ id: anchor.id }];
    if (peerEmail) {
      orClauses.push({ from_email: peerEmail });
      orClauses.push({ to_email: peerEmail });
    }
    if (anchor.in_reply_to) {
      orClauses.push({ message_id: anchor.in_reply_to });
      orClauses.push({ in_reply_to: anchor.in_reply_to });
    }
    if (anchor.message_id) {
      orClauses.push({ in_reply_to: anchor.message_id });
    }

    messages = await db.email_messages.findMany({
      where: {
        user_id: userId,
        OR: orClauses,
      },
      orderBy: { sent_at: "asc" },
      include: {
        email_account: {
          select: { id: true, label: true, from_email: true, from_name: true, status: true, provider: true, last_error: true, smtp_host: true },
        },
      },
    });
  }

  // Ensure anchor is present and sorted strictly chronologically
  const byId = new Map<string, any>();
  for (const m of messages || []) {
    if (m?.id) byId.set(m.id, m);
  }
  if (!byId.has(anchor.id)) {
    byId.set(anchor.id, anchor);
  }

  return Array.from(byId.values()).sort((a, b) => {
    const ta = new Date(a.sent_at || a.created_at || 0).getTime();
    const tb = new Date(b.sent_at || b.created_at || 0).getTime();
    if (ta !== tb) return ta - tb;
    return new Date(a.created_at || 0).getTime() - new Date(b.created_at || 0).getTime();
  });
}

export async function getInboxThreadDetail(
  userId: string,
  anchorMessageId: string,
  options: { attemptImapBackfill?: boolean; createClient?: ImapClientFactory } = {}
): Promise<InboxThreadDetail | null> {
  const anchor = await db.email_messages.findFirst({
    where: { id: anchorMessageId, user_id: userId },
    include: {
      recipient: {
        include: {
          campaign: { select: { id: true, name: true } },
        },
      },
      lead: true,
      email_account: true,
    },
  });

  if (!anchor) return null;

  let threadRows = await resolveThreadMessagesForAnchor(userId, anchor);

  // Backfill missing full bodies from IMAP (Inbox & Sent) by Message-ID if requested
  if (options.attemptImapBackfill) {
    const missingIds = threadRows
      .filter((m) => !m.body_text && !m.body_html && m.message_id)
      .map((m) => m.id);
    if (missingIds.length > 0) {
      await backfillThreadBodiesFromImap({
        userId,
        messageIds: missingIds,
        timeoutMs: 8000,
        createClient: options.createClient,
      }).catch(() => null);
      threadRows = await resolveThreadMessagesForAnchor(userId, anchor);
    }
  }

  const recipient = anchor.recipient || (
    anchor.recipient_id
      ? await db.campaign_recipients.findFirst({
          where: { id: anchor.recipient_id, user_id: userId },
        })
      : null
  );

  const campaign = recipient?.campaign_id
    ? recipient.campaign ||
      (await db.outreach_campaigns.findFirst({
        where: { id: recipient.campaign_id, user_id: userId },
        select: { id: true, name: true },
      }))
    : null;

  const leadEmail = (
    recipient?.email ||
    anchor.from_email ||
    anchor.to_email ||
    anchor.lead?.email ||
    ""
  )
    .toLowerCase()
    .trim() || null;

  const leadRecord =
    anchor.lead ||
    (recipient?.lead_id
      ? await db.leads.findFirst({ where: { id: recipient.lead_id, user_id: userId } })
      : leadEmail
      ? await db.leads
          .findFirst({
            where: {
              user_id: userId,
              OR: [
                { email: { equals: leadEmail, mode: "insensitive" } as any },
                { additional_emails: { has: leadEmail } },
              ],
            },
          })
          .catch(() => null)
      : null);

  // Resolve original sending mailbox: first outbound campaign message -> recipient.assigned_account_id -> anchor.email_account_id
  const originalOutbound = threadRows.find(
    (m) => m.direction === "out" && (m.kind === "initial" || m.kind === "followup")
  );
  const mailboxId =
    originalOutbound?.email_account_id ||
    recipient?.assigned_account_id ||
    anchor.email_account_id;

  const mailboxRow = mailboxId
    ? await db.email_accounts.findFirst({
        where: { id: mailboxId, user_id: userId },
      })
    : null;

  // Hydrate mailbox map for per-message display
  const accountIdsNeeded = Array.from(
    new Set(threadRows.map((m) => m.email_account_id).filter(Boolean))
  ) as string[];
  const accountMap = new Map<string, any>();
  if (mailboxRow) accountMap.set(mailboxRow.id, mailboxRow);
  const missingAccIds = accountIdsNeeded.filter((id) => !accountMap.has(id));
  if (missingAccIds.length > 0) {
    const extraAccs = await db.email_accounts.findMany({
      where: { id: { in: missingAccIds }, user_id: userId },
      select: { id: true, label: true, from_email: true },
    });
    for (const a of extraAccs || []) {
      accountMap.set(a.id, a);
    }
  }

  // Compute sequence step label
  const maxOutStep = threadRows
    .filter((m) => m.direction === "out" && (m.kind === "initial" || m.kind === "followup"))
    .reduce((max, m) => Math.max(max, Number(m.step_no || 0)), 0);
  const sequenceStep = campaign
    ? recipient?.current_step ?? maxOutStep
    : null;
  const sequenceStepLabel =
    sequenceStep === null
      ? null
      : sequenceStep === 0
      ? "Initial outreach (Step 0)"
      : `Follow-up Step ${sequenceStep}`;

  // Fetch scheduled replies for this conversation
  const scheduledWhereOr: any[] = [];
  if (recipient?.id) scheduledWhereOr.push({ recipient_id: recipient.id });
  if (leadEmail) scheduledWhereOr.push({ to_email: leadEmail });

  const scheduledRows =
    scheduledWhereOr.length > 0 && db.scheduled_replies?.findMany
      ? await db.scheduled_replies.findMany({
          where: {
            user_id: userId,
            status: { in: ["scheduled", "sending", "held", "failed"] },
            OR: scheduledWhereOr,
          },
          orderBy: { scheduled_for: "asc" },
        })
      : [];

  const [userRow, wsPause] = await Promise.all([
    db.users.findUnique({ where: { id: userId }, select: { timezone: true } }),
    isUserWorkspaceSendingPaused(userId),
  ]);

  const mailboxConn = isMailboxConnectedForSend(mailboxRow);

  const leadName =
    recipient?.name ||
    (leadRecord?.extra as any)?.contact_name ||
    (leadRecord?.extra as any)?.full_name ||
    null;
  const leadCompany = recipient?.company || leadRecord?.company_name || null;
  const leadTimezone =
    (recipient?.vars as any)?.timezone || leadRecord?.timezone || null;

  const messages: InboxThreadMessage[] = threadRows.map((m) => {
    const acc = m.email_account || accountMap.get(m.email_account_id) || null;
    const isPreviewOnly = !m.body_text && !m.body_html;
    return {
      id: m.id,
      direction: m.direction,
      kind: m.kind,
      stepNo: Number(m.step_no || 0),
      messageId: m.message_id,
      inReplyTo: m.in_reply_to || null,
      references: m.references || null,
      fromEmail: m.from_email || (m.direction === "out" ? acc?.from_email || null : leadEmail),
      toEmail: m.to_email || (m.direction === "out" ? leadEmail : acc?.from_email || null),
      subject: m.subject || "(no subject)",
      bodyText: m.body_text || null,
      bodyHtml: m.body_html || null,
      snippet: m.snippet || null,
      isPreviewOnly,
      status: m.status,
      replyCategory: m.reply_category || null,
      sentAt: new Date(m.sent_at || m.created_at).toISOString(),
      mailboxEmail: acc?.from_email || null,
      mailboxLabel: acc?.label || null,
    };
  });

  return {
    anchorMessageId: anchor.id,
    subject: anchor.subject || recipient?.generated_subject || "Conversation",
    replyCategory: anchor.reply_category || null,
    replyCategorySource: anchor.reply_category_source || null,
    userTimezone: userRow?.timezone || "UTC",
    workspacePaused: wsPause.paused,
    workspacePauseReason: wsPause.reason || null,
    lead: {
      id: leadRecord?.id || recipient?.lead_id || null,
      name: leadName,
      email: leadEmail,
      company: leadCompany,
      timezone: leadTimezone,
      status: recipient?.status || leadRecord?.status || null,
      href: leadEmail
        ? `/app/leads?q=${encodeURIComponent(leadEmail)}`
        : campaign
        ? `/app/outreach/${campaign.id}`
        : null,
    },
    campaign: campaign
      ? {
          id: campaign.id,
          name: campaign.name,
          href: `/app/outreach/${campaign.id}`,
          sequenceStep,
          sequenceStepLabel,
        }
      : null,
    mailbox: mailboxRow
      ? {
          id: mailboxRow.id,
          label: mailboxRow.label,
          fromEmail: mailboxRow.from_email,
          fromName: mailboxRow.from_name || null,
          status: mailboxRow.status,
          provider: mailboxRow.provider,
          connected: mailboxConn.connected,
          disconnectReason: mailboxConn.reason,
        }
      : null,
    messages,
    scheduledReplies: (scheduledRows || []).map((sr: any) => ({
      id: sr.id,
      status: sr.status,
      subject: sr.subject,
      bodyText: sr.body_text,
      toEmail: sr.to_email,
      scheduledFor: new Date(sr.scheduled_for).toISOString(),
      userTimezone: sr.user_timezone || "UTC",
      holdReason: sr.hold_reason || null,
      error: sr.error || null,
      emailAccountId: sr.email_account_id,
      createdAt: new Date(sr.created_at).toISOString(),
      updatedAt: new Date(sr.updated_at || sr.created_at).toISOString(),
    })),
  };
}

function isCertainPreAcceptSmtpError(errMsg: string): boolean {
  const lower = errMsg.toLowerCase();
  return (
    lower.includes("invalid smtp credentials") ||
    lower.includes("mailbox needs reconnect") ||
    lower.includes("eauth") ||
    lower.includes("econnrefused") ||
    lower.includes("enotfound") ||
    /\b535\b/.test(lower) ||
    /\b550\b/.test(lower)
  );
}

/**
 * Sends an immediate inbox reply OR schedules one in the database.
 * - Uses the original sending mailbox.
 * - Enforces workspace isolation and workspace sending pause.
 * - Sends ONLY what the user typed (pure text/plain, no auto footer, no pixel, no link rewriting).
 * - Generates and persists explicit Message-ID BEFORE calling SMTP.
 */
export async function sendOrScheduleInboxReply(input: {
  userId: string;
  anchorMessageId: string;
  bodyText: string;
  subject?: string;
  mode: "now" | "schedule";
  scheduledFor?: string | Date;
  userTimezone?: string;
}) {
  const rawBody = input.bodyText;
  if (!rawBody || !rawBody.trim()) {
    return { ok: false as const, status: 400, error: "Reply message body cannot be empty." };
  }

  // 1. Paused workspace cannot send (including scheduling)
  const wsPause = await isUserWorkspaceSendingPaused(input.userId);
  if (wsPause.paused) {
    return {
      ok: false as const,
      status: 423,
      error: wsPause.reason || "Workspace sending is paused by an administrator.",
    };
  }

  // 2. Load thread context strictly within user's workspace
  const detail = await getInboxThreadDetail(input.userId, input.anchorMessageId);
  if (!detail) {
    return { ok: false as const, status: 404, error: "Conversation not found." };
  }

  if (!detail.lead.email) {
    return { ok: false as const, status: 400, error: "Cannot determine lead email address." };
  }

  if (!detail.mailbox) {
    return {
      ok: false as const,
      status: 400,
      error: "Original sending mailbox is missing or was deleted.",
    };
  }

  const mailboxRow = await db.email_accounts.findFirst({
    where: { id: detail.mailbox.id, user_id: input.userId },
  });
  const mailboxConn = isMailboxConnectedForSend(mailboxRow);
  if (!mailboxConn.connected || !mailboxRow) {
    return {
      ok: false as const,
      status: 409,
      disconnected: true,
      error: mailboxConn.reason || "Sending mailbox is disconnected.",
    };
  }

  const anchor = await db.email_messages.findFirst({
    where: { id: input.anchorMessageId, user_id: input.userId },
    select: { id: true, recipient_id: true, lead_id: true },
  });

  const latestInbound = [...detail.messages].reverse().find((m) => m.direction === "in");
  const latestMsg = detail.messages[detail.messages.length - 1];
  const baseSubject = input.subject?.trim()
    ? buildReplySubject(input.subject)
    : buildReplySubject(latestInbound?.subject || latestMsg?.subject || detail.subject);

  const { inReplyTo, references } = buildThreadingHeaders(
    detail.messages.map((m) => ({
      message_id: m.messageId,
      in_reply_to: m.inReplyTo,
      references: m.references,
    })),
    latestInbound?.messageId || latestMsg?.messageId
  );

  // 3. Schedule mode: persist to DB (source of truth surviving worker/Redis restarts)
  if (input.mode === "schedule") {
    if (!input.scheduledFor) {
      return { ok: false as const, status: 400, error: "Scheduled date and time are required." };
    }
    const scheduledDate = new Date(input.scheduledFor);
    if (Number.isNaN(scheduledDate.getTime())) {
      return { ok: false as const, status: 400, error: "Invalid scheduled date/time." };
    }
    if (scheduledDate.getTime() < Date.now() - 60_000) {
      return { ok: false as const, status: 400, error: "Scheduled time must be in the future." };
    }

    const created = await db.scheduled_replies.create({
      data: {
        user_id: input.userId,
        recipient_id: anchor?.recipient_id || null,
        lead_id: detail.lead.id || anchor?.lead_id || null,
        email_account_id: mailboxRow.id,
        reply_to_message_id: anchor?.id || input.anchorMessageId,
        to_email: detail.lead.email,
        subject: baseSubject,
        body_text: rawBody,
        in_reply_to: inReplyTo,
        references,
        scheduled_for: scheduledDate,
        user_timezone: input.userTimezone || detail.userTimezone || "UTC",
        status: "scheduled",
      },
    });

    return {
      ok: true as const,
      mode: "schedule" as const,
      scheduledReply: {
        id: created.id,
        status: created.status,
        subject: created.subject,
        bodyText: created.body_text,
        toEmail: created.to_email,
        scheduledFor: new Date(created.scheduled_for).toISOString(),
        userTimezone: created.user_timezone,
        holdReason: created.hold_reason || null,
        error: created.error || null,
        emailAccountId: created.email_account_id,
        createdAt: new Date(created.created_at).toISOString(),
        updatedAt: new Date(created.updated_at || created.created_at).toISOString(),
      },
    };
  }

  // 4. Send now mode: validate SMTP creds, generate + persist Message-ID BEFORE calling SMTP
  const creds = await getDecryptedAccountCredentials(mailboxRow.id);
  if (!creds || !creds.smtp_host) {
    return {
      ok: false as const,
      status: 409,
      disconnected: true,
      error: "Mailbox SMTP credentials are missing or disconnected.",
    };
  }

  const senderDomain = mailboxRow.from_email.split("@")[1] || "leadreach.ai";
  const explicitMessageId = normalizeRfcMessageId(`<${crypto.randomUUID()}@${senderDomain}>`)!;
  const startedAt = new Date();

  const pendingRow = await db.email_messages.create({
    data: {
      user_id: input.userId,
      recipient_id: anchor?.recipient_id || null,
      lead_id: detail.lead.id || anchor?.lead_id || null,
      email_account_id: mailboxRow.id,
      direction: "out",
      kind: "reply",
      step_no: 0,
      message_id: explicitMessageId,
      in_reply_to: inReplyTo,
      references,
      from_email: mailboxRow.from_email,
      to_email: detail.lead.email,
      subject: baseSubject,
      snippet: buildPreviewSnippet(rawBody, 150) || rawBody.slice(0, 150),
      body_text: rawBody,
      body_html: null,
      status: "sending",
      sending_started_at: startedAt,
      sent_at: startedAt,
    },
  });

  try {
    // Pure user text ONLY: no html, no auto footer, no tracking pixel, no link rewriting
    await dispatchEmailTransport({
      account: mailboxRow,
      to: detail.lead.email,
      subject: baseSubject,
      text: rawBody,
      explicitMessageId,
      inReplyTo,
      references,
      headers: {
        "X-LeadReachAI-Inbox-Reply": "1",
      },
    });

    const sentAt = new Date();
    const updatedMsg = await db.email_messages.update({
      where: { id: pendingRow.id },
      data: {
        status: "sent",
        sent_at: sentAt,
        error: null,
      },
    });

    return {
      ok: true as const,
      mode: "now" as const,
      message: {
        id: updatedMsg.id,
        messageId: explicitMessageId,
        sentAt: sentAt.toISOString(),
      },
    };
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : "Failed to send reply via SMTP";
    logger.error({ err, userId: input.userId, mailboxId: mailboxRow.id }, "Immediate inbox reply failed");

    // If transport never accepted (auth/creds/5xx rejection), mark failed; otherwise keep 'sending' for Sent-folder verification
    if (isCertainPreAcceptSmtpError(errorMsg)) {
      await db.email_messages
        .update({
          where: { id: pendingRow.id },
          data: { status: "failed", error: errorMsg.slice(0, 240) },
        })
        .catch(() => null);
    } else {
      await db.email_messages
        .update({
          where: { id: pendingRow.id },
          data: { error: `Pending Sent-folder verification after error: ${errorMsg}`.slice(0, 240) },
        })
        .catch(() => null);
    }

    return {
      ok: false as const,
      status: 502,
      error: errorMsg,
      messageRecordId: pendingRow.id,
    };
  }
}

/**
 * Edits or reschedules a scheduled/held/failed reply within the user's workspace.
 */
export async function updateScheduledReply(input: {
  userId: string;
  scheduledId: string;
  bodyText?: string;
  subject?: string;
  scheduledFor?: string | Date;
  userTimezone?: string;
  resumeIfHeld?: boolean;
}) {
  const existing = await db.scheduled_replies.findFirst({
    where: { id: input.scheduledId, user_id: input.userId },
  });
  if (!existing) {
    return { ok: false as const, status: 404, error: "Scheduled reply not found." };
  }
  if (existing.status === "sent" || existing.status === "sending" || existing.status === "cancelled") {
    return {
      ok: false as const,
      status: 409,
      error: `Cannot edit a reply in '${existing.status}' state.`,
    };
  }

  const updateData: Record<string, any> = {};
  if (typeof input.bodyText === "string") {
    if (!input.bodyText.trim()) {
      return { ok: false as const, status: 400, error: "Reply body cannot be empty." };
    }
    updateData.body_text = input.bodyText;
  }
  if (typeof input.subject === "string" && input.subject.trim()) {
    updateData.subject = buildReplySubject(input.subject);
  }
  if (input.scheduledFor !== undefined) {
    const dt = new Date(input.scheduledFor);
    if (Number.isNaN(dt.getTime())) {
      return { ok: false as const, status: 400, error: "Invalid scheduled date/time." };
    }
    if (dt.getTime() < Date.now() - 60_000) {
      return { ok: false as const, status: 400, error: "Scheduled time must be in the future." };
    }
    updateData.scheduled_for = dt;
  }
  if (input.userTimezone) {
    updateData.user_timezone = input.userTimezone;
  }
  if (input.resumeIfHeld || (existing.status !== "scheduled" && input.scheduledFor !== undefined)) {
    updateData.status = "scheduled";
    updateData.hold_reason = null;
    updateData.error = null;
    updateData.sent_message_id = null;
    updateData.sending_started_at = null;
  }

  const updated = await db.scheduled_replies.update({
    where: { id: existing.id },
    data: updateData,
  });

  return { ok: true as const, scheduledReply: updated };
}

/**
 * Cancels a scheduled/held/failed reply within the user's workspace.
 */
export async function cancelScheduledReply(userId: string, scheduledId: string) {
  const existing = await db.scheduled_replies.findFirst({
    where: { id: scheduledId, user_id: userId },
  });
  if (!existing) {
    return { ok: false as const, status: 404, error: "Scheduled reply not found." };
  }
  if (existing.status === "sent" || existing.status === "sending") {
    return {
      ok: false as const,
      status: 409,
      error: `Cannot cancel a reply that is already '${existing.status}'.`,
    };
  }

  const updated = await db.scheduled_replies.update({
    where: { id: existing.id },
    data: { status: "cancelled" },
  });

  return { ok: true as const, scheduledReply: updated };
}
