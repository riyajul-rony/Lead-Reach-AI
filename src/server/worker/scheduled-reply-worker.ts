import crypto from "node:crypto";
import { db } from "@/server/db";
import { logger } from "@/server/logger";
import { dispatchEmailTransport } from "@/server/email/sending-engine";
import { getDecryptedAccountCredentials } from "@/server/email/account-service";
import { isMailboxConnectedForSend } from "@/server/email/inbox-reply-service";
import { buildPreviewSnippet, normalizeRfcMessageId } from "@/server/email/inbox-content";
import {
  verifyMessageIdInSentFolder,
  type ImapClientFactory,
} from "@/server/email/imap-mailbox-sync";
import { holdScheduledRepliesForLeadEvent } from "@/server/email/scheduled-reply-hold";
import { getPausedUserIdsSet } from "@/server/workspace/sending-control";

export interface ScheduledReplyProcessOptions {
  now?: Date;
  staleMinutes?: number;
  createClient?: ImapClientFactory;
}

export interface ScheduledReplyProcessResult {
  recoveredSent: number;
  recoveredFailed: number;
  processed: number;
  sent: number;
  held: number;
  failed: number;
  skippedPaused: number;
  duplicatePrevented: number;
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
 * Recovers stale "sending" scheduled_replies and immediate outbound reply email_messages
 * WITHOUT auto-resending. Checks the mailbox's Sent folder for the persisted Message-ID;
 * if confirmed, marks sent; if not confirmed, marks failed for manual review (preserving text).
 */
export async function recoverStaleSendingReplies(
  options: ScheduledReplyProcessOptions = {}
): Promise<{ recoveredSent: number; recoveredFailed: number }> {
  const now = options.now ?? new Date();
  const staleMinutes = options.staleMinutes ?? (Number(process.env.STALE_SENDING_MINUTES) || 10);
  const cutoff = new Date(now.getTime() - staleMinutes * 60 * 1000);

  let recoveredSent = 0;
  let recoveredFailed = 0;

  // 1. Recover stale scheduled_replies
  if (db.scheduled_replies?.findMany) {
    const staleScheduled = await db.scheduled_replies.findMany({
      where: {
        status: "sending",
        sending_started_at: { lt: cutoff },
      },
      take: 25,
    });

    for (const row of staleScheduled || []) {
      const msgId = row.sent_message_id;
      let confirmed = false;
      let checkError: string | undefined;

      if (msgId) {
        // First check if email_messages already recorded it as sent
        const existingSent = await db.email_messages.findFirst({
          where: {
            user_id: row.user_id,
            message_id: msgId,
            status: "sent",
          },
          select: { id: true },
        });
        if (existingSent) {
          confirmed = true;
        } else {
          const account = await db.email_accounts.findFirst({
            where: { id: row.email_account_id, user_id: row.user_id },
          });
          const check = await verifyMessageIdInSentFolder(account, msgId, {
            createClient: options.createClient,
          });
          confirmed = check.confirmed;
          checkError = check.error;
        }
      } else {
        checkError = "No Message-ID was persisted before SMTP dispatch.";
      }

      if (confirmed) {
        await db.scheduled_replies.update({
          where: { id: row.id },
          data: { status: "sent", sent_at: now, error: null },
        });
        if (msgId) {
          await db.email_messages
            .updateMany({
              where: { user_id: row.user_id, message_id: msgId, status: "sending" },
              data: { status: "sent", sent_at: now, error: null },
            })
            .catch(() => null);
        }
        recoveredSent++;
      } else {
        const failReason = `Stale 'sending' state could not be confirmed in Sent folder (${
          checkError || "not found"
        }). Marked failed for manual review; never auto-resent.`;
        await db.scheduled_replies.update({
          where: { id: row.id },
          data: { status: "failed", error: failReason.slice(0, 240) },
        });
        if (msgId) {
          await db.email_messages
            .updateMany({
              where: { user_id: row.user_id, message_id: msgId, status: "sending" },
              data: { status: "failed", error: failReason.slice(0, 240) },
            })
            .catch(() => null);
        }
        recoveredFailed++;
      }
    }
  }

  // 2. Recover stale immediate outbound inbox replies in email_messages
  if (db.email_messages?.findMany) {
    const staleImmediate = await db.email_messages.findMany({
      where: {
        direction: "out",
        kind: "reply",
        status: "sending",
        sending_started_at: { lt: cutoff },
      },
      take: 25,
    });

    for (const msg of staleImmediate || []) {
      const account = await db.email_accounts.findFirst({
        where: { id: msg.email_account_id, user_id: msg.user_id },
      });
      const check = msg.message_id
        ? await verifyMessageIdInSentFolder(account, msg.message_id, {
            createClient: options.createClient,
          })
        : { confirmed: false, error: "Missing Message-ID" };

      if (check.confirmed) {
        await db.email_messages.update({
          where: { id: msg.id },
          data: { status: "sent", sent_at: now, error: null },
        });
        recoveredSent++;
      } else {
        await db.email_messages.update({
          where: { id: msg.id },
          data: {
            status: "failed",
            error: `Could not confirm delivery in Sent folder (${
              check.error || "not found"
            }). Marked failed for manual review.`,
          },
        });
        recoveredFailed++;
      }
    }
  }

  return { recoveredSent, recoveredFailed };
}

async function detectPreSendHoldEvent(
  row: any
): Promise<"replied" | "unsubscribed" | "bounced" | null> {
  const cleanEmail = String(row.to_email || "").toLowerCase().trim();

  // 1. Check suppressions
  if (cleanEmail) {
    const sup = await db.suppressions.findFirst({
      where: { user_id: row.user_id, email: cleanEmail },
    });
    if (sup) {
      return sup.reason === "bounced" ? "bounced" : "unsubscribed";
    }
  }

  // 2. Check campaign_recipients status
  const recipients = await db.campaign_recipients.findMany({
    where: {
      user_id: row.user_id,
      ...(row.recipient_id ? { id: row.recipient_id } : { email: cleanEmail }),
    },
  });
  for (const rec of recipients || []) {
    if (rec.status === "unsubscribed") return "unsubscribed";
    if (rec.status === "bounced") return "bounced";
  }
  if (cleanEmail && row.recipient_id) {
    const otherRecipients = await db.campaign_recipients.findMany({
      where: { user_id: row.user_id, email: cleanEmail },
    });
    for (const rec of otherRecipients || []) {
      if (rec.status === "unsubscribed") return "unsubscribed";
      if (rec.status === "bounced") return "bounced";
    }
  }

  // 3. Check for any newer inbound message from this lead after scheduled reply was created/updated
  const baselineTime = new Date(row.updated_at || row.created_at || 0);
  const inboundOr: any[] = [];
  if (row.recipient_id) inboundOr.push({ recipient_id: row.recipient_id });
  if (cleanEmail) inboundOr.push({ from_email: cleanEmail });

  if (inboundOr.length > 0) {
    const newerInbound = await db.email_messages.findMany({
      where: {
        user_id: row.user_id,
        direction: "in",
        kind: { in: ["reply", "auto_reply"] },
        OR: inboundOr,
      },
      orderBy: { sent_at: "desc" },
      take: 5,
    });
    for (const msg of newerInbound || []) {
      const msgTime = new Date(msg.sent_at || msg.created_at || 0);
      if (msgTime.getTime() > baselineTime.getTime()) {
        return "replied";
      }
    }
  }

  return null;
}

/**
 * Processes due scheduled_replies stored in PostgreSQL.
 * - Survives worker/Redis restarts.
 * - Enforces workspace pause (paused workspace cannot send).
 * - Holds & notifies if lead replied, unsubscribed, or bounced before send time.
 * - Marks failed (keeping text) if mailbox is disconnected.
 * - Persists explicit Message-ID BEFORE SMTP and claims atomically so a reply is never sent twice.
 */
export async function processDueScheduledReplies(
  options: ScheduledReplyProcessOptions = {}
): Promise<ScheduledReplyProcessResult> {
  const now = options.now ?? new Date();
  const recovery = await recoverStaleSendingReplies({ ...options, now });

  const stats: ScheduledReplyProcessResult = {
    recoveredSent: recovery.recoveredSent,
    recoveredFailed: recovery.recoveredFailed,
    processed: 0,
    sent: 0,
    held: 0,
    failed: 0,
    skippedPaused: 0,
    duplicatePrevented: 0,
  };

  if (!db.scheduled_replies?.findMany) {
    return stats;
  }

  const dueRows = await db.scheduled_replies.findMany({
    where: {
      status: "scheduled",
      scheduled_for: { lte: now },
    },
    orderBy: { scheduled_for: "asc" },
    take: 50,
  });

  if (!dueRows || dueRows.length === 0) {
    return stats;
  }

  const pausedUsers = await getPausedUserIdsSet();

  for (const row of dueRows) {
    stats.processed++;

    // 1. Paused workspace cannot send scheduled replies
    if (pausedUsers.has(row.user_id)) {
      stats.skippedPaused++;
      continue;
    }

    // 2. Check if lead replied, unsubscribed, or bounced before send time
    const holdEvent = await detectPreSendHoldEvent(row);
    if (holdEvent) {
      const holdRes = await holdScheduledRepliesForLeadEvent({
        userId: row.user_id,
        email: row.to_email,
        recipientId: row.recipient_id,
        event: holdEvent,
      });
      if (holdRes.heldCount > 0) {
        stats.held++;
      }
      continue;
    }

    // 3. Check if this scheduled reply was already sent in email_messages (idempotency guard)
    const alreadySentMsg = await db.email_messages.findFirst({
      where: {
        user_id: row.user_id,
        scheduled_reply_id: row.id,
        status: "sent",
      },
      select: { id: true, message_id: true },
    });
    if (alreadySentMsg) {
      await db.scheduled_replies.updateMany({
        where: { id: row.id, status: "scheduled" },
        data: {
          status: "sent",
          sent_message_id: alreadySentMsg.message_id,
          sent_at: now,
        },
      });
      stats.duplicatePrevented++;
      continue;
    }

    // 4. Verify mailbox connection & credentials; mark failed (keeping text) if disconnected
    const mailbox = await db.email_accounts.findFirst({
      where: { id: row.email_account_id, user_id: row.user_id },
    });
    const conn = isMailboxConnectedForSend(mailbox);
    const creds = mailbox && conn.connected ? await getDecryptedAccountCredentials(mailbox.id) : null;
    if (!mailbox || !conn.connected || !creds || !creds.smtp_host) {
      const disconnectReason =
        conn.reason || "Mailbox is disconnected or SMTP credentials are missing.";
      const failedRes = await db.scheduled_replies.updateMany({
        where: { id: row.id, status: "scheduled" },
        data: {
          status: "failed",
          error: disconnectReason.slice(0, 240),
        },
      });
      if ((failedRes?.count ?? 0) > 0) {
        stats.failed++;
      }
      continue;
    }

    // 5. Generate explicit Message-ID and atomically claim scheduled -> sending BEFORE calling SMTP
    const senderDomain = mailbox.from_email.split("@")[1] || "leadreach.ai";
    const explicitMessageId = normalizeRfcMessageId(`<${crypto.randomUUID()}@${senderDomain}>`)!;

    const claimed = await db.scheduled_replies.updateMany({
      where: { id: row.id, status: "scheduled" },
      data: {
        status: "sending",
        sent_message_id: explicitMessageId,
        sending_started_at: now,
      },
    });
    if (!claimed || claimed.count === 0) {
      stats.duplicatePrevented++;
      continue;
    }

    const msgRecord = await db.email_messages.create({
      data: {
        user_id: row.user_id,
        recipient_id: row.recipient_id || null,
        lead_id: row.lead_id || null,
        email_account_id: mailbox.id,
        direction: "out",
        kind: "reply",
        step_no: 0,
        message_id: explicitMessageId,
        in_reply_to: row.in_reply_to || null,
        references: row.references || null,
        from_email: mailbox.from_email,
        to_email: row.to_email,
        subject: row.subject,
        snippet: buildPreviewSnippet(row.body_text, 150) || row.body_text.slice(0, 150),
        body_text: row.body_text,
        body_html: null,
        scheduled_reply_id: row.id,
        status: "sending",
        sending_started_at: now,
        sent_at: now,
      },
    });

    try {
      // Pure user text ONLY: no html, no auto footer, no tracking pixel, no link rewriting
      await dispatchEmailTransport({
        account: mailbox,
        to: row.to_email,
        subject: row.subject,
        text: row.body_text,
        explicitMessageId,
        inReplyTo: row.in_reply_to || undefined,
        references: row.references || undefined,
        headers: {
          "X-LeadReachAI-Inbox-Reply": "1",
        },
      });

      const sentAt = new Date();
      await db.email_messages.update({
        where: { id: msgRecord.id },
        data: { status: "sent", sent_at: sentAt, error: null },
      });
      await db.scheduled_replies.update({
        where: { id: row.id },
        data: { status: "sent", sent_at: sentAt, error: null },
      });
      stats.sent++;
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : "Failed to send scheduled reply";
      logger.error({ err, scheduledReplyId: row.id }, "Scheduled reply SMTP dispatch failed");

      if (isCertainPreAcceptSmtpError(errMsg)) {
        await db.email_messages
          .update({
            where: { id: msgRecord.id },
            data: { status: "failed", error: errMsg.slice(0, 240) },
          })
          .catch(() => null);
        await db.scheduled_replies
          .update({
            where: { id: row.id },
            data: { status: "failed", error: errMsg.slice(0, 240) },
          })
          .catch(() => null);
        stats.failed++;
      } else {
        // Ambiguous transport error: check Sent folder before deciding; never auto-resend
        const sentCheck = await verifyMessageIdInSentFolder(mailbox, explicitMessageId, {
          createClient: options.createClient,
        });
        if (sentCheck.confirmed) {
          const sentAt = new Date();
          await db.email_messages.update({
            where: { id: msgRecord.id },
            data: { status: "sent", sent_at: sentAt, error: null },
          });
          await db.scheduled_replies.update({
            where: { id: row.id },
            data: { status: "sent", sent_at: sentAt, error: null },
          });
          stats.sent++;
        } else {
          const failMsg = `SMTP error (${errMsg}) and message could not be confirmed in Sent folder (${
            sentCheck.error || "not found"
          }). Marked failed for manual review.`;
          await db.email_messages
            .update({
              where: { id: msgRecord.id },
              data: { status: "failed", error: failMsg.slice(0, 240) },
            })
            .catch(() => null);
          await db.scheduled_replies
            .update({
              where: { id: row.id },
              data: { status: "failed", error: failMsg.slice(0, 240) },
            })
            .catch(() => null);
          stats.failed++;
        }
      }
    }
  }

  return stats;
}
