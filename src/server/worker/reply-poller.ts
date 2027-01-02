import type { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { resolveImapSecurity } from "@/lib/mailbox-transport";
import { db } from "@/server/db";
import { logger } from "@/server/logger";
import { getDecryptedAccountCredentials, isImapErrorMessage } from "@/server/email/account-service";
import {
  attachImapErrorListener,
  createSafeImapClient,
  extractImapErrorDetails,
  runWithTimeout,
  safeCloseImapClient,
} from "@/server/email/imap-client";
import { classifyReplyIntent } from "@/server/ai/reply-classifier";
import { detectDeterministicOptOut } from "@/server/email/opt-out-detector";
import { handleIncomingWarmupEmail, isWarmupMessageHeaders } from "@/server/email/warmup-pool-service";
import { recordHardBounceAndSuppress } from "@/server/email/deliverability-pause";
import {
  buildPreviewSnippet,
  normalizeRfcMessageId,
} from "@/server/email/inbox-content";
import {
  extractPlainTextFromMailparser,
  extractReferencesHeader,
  extractSanitizedHtmlFromMailparser,
} from "@/server/email/imap-mailbox-sync";
import { holdScheduledRepliesForLeadEvent } from "@/server/email/scheduled-reply-hold";

export interface PollResult {
  checked: number;
  repliesFound: number;
  bouncesFound: number;
  autoRepliesFound: number;
}

export interface PollInboxesOptions {
  perAccountTimeoutMs?: number;
  concurrency?: number;
  now?: Date;
  createClient?: (config: {
    accountId: string;
    host: string;
    port: number;
    secure: boolean;
    user: string;
    pass: string;
  }) => ImapFlow | any;
}

/**
 * Checks if incoming subject or headers indicate an automated Out-of-Office auto-responder.
 */
export function isAutoReplyMessage(subject = "", bodyText = ""): boolean {
  const cleanSubject = subject.toLowerCase().trim();
  const isSubjectAuto =
    cleanSubject.startsWith("automatic reply:") ||
    cleanSubject.startsWith("auto-reply:") ||
    cleanSubject.startsWith("out of office:") ||
    cleanSubject.startsWith("autoreply:") ||
    cleanSubject.includes("i am away from the office") ||
    cleanSubject.includes("out of the office until");

  const cleanBody = bodyText.toLowerCase();
  const isBodyAuto =
    cleanBody.includes("i am out of the office") ||
    cleanBody.includes("i am currently out of office") ||
    cleanBody.includes("this is an automated response");

  return isSubjectAuto || isBodyAuto;
}

/**
 * Checks if incoming sender or subject indicates a bounce / delivery failure.
 */
export function isBounceMessage(fromAddress = "", subject = ""): boolean {
  const cleanFrom = fromAddress.toLowerCase().trim();
  const cleanSubj = subject.toLowerCase().trim();

  return (
    cleanFrom.includes("mailer-daemon") ||
    cleanFrom.includes("postmaster") ||
    cleanFrom.includes("bounce") ||
    cleanSubj.includes("delivery status notification") ||
    cleanSubj.includes("undeliverable") ||
    cleanSubj.includes("mail delivery failed") ||
    cleanSubj.includes("returned mail")
  );
}

export const IMAP_CONSECUTIVE_FAILURE_THRESHOLD = 3;

export function isNoConnectionImapError(code?: string, message?: string): boolean {
  const c = String(code || "").trim();
  const m = String(message || "");
  return c === "NoConnection" || /connection not available|noconnection/i.test(m);
}

function parseUidValidity(val: unknown): bigint | null {
  if (typeof val === "bigint") return val >= BigInt(0) ? val : null;
  if (typeof val === "number" && Number.isFinite(val) && val >= 0) {
    return BigInt(Math.trunc(val));
  }
  if (typeof val === "string" && /^\d+$/.test(val.trim())) {
    return BigInt(val.trim());
  }
  return null;
}

function normalizeSubjectForMatch(subject = ""): string {
  return subject.replace(/^(?:re|fwd|fw):\s*/gi, "").trim().toLowerCase();
}

export interface InboundWorkspaceMatchResult {
  allowed: boolean;
  matchedRecipient: any | null;
  matchedLead: any | null;
  ambiguousCampaign: boolean;
  referencedMessageIds: string[];
}

/**
 * Privacy & attribution resolver:
 * 1. Allows storage ONLY if the message references one of our Message-IDs OR comes from an address
 *    that is a lead or campaign recipient in that workspace. Never stores unrelated inbox mail.
 * 2. Matches campaign unambiguously via In-Reply-To/References, single contacted campaign, or
 *    unique subject match; never guesses when ambiguous.
 */
export async function matchInboundMessageToWorkspace(input: {
  userId: string;
  monitoredAccountIds: string[];
  fromAddress: string;
  subject: string;
  refCandidates: string[];
}): Promise<InboundWorkspaceMatchResult> {
  const cleanFrom = input.fromAddress.toLowerCase().trim();
  const { userId, monitoredAccountIds, refCandidates } = input;

  let referencedOurMessage = false;
  let matchedRecipient: any | null = null;
  let ambiguousCampaign = false;

  // Step 1: Exact Message-ID reference check (In-Reply-To / References)
  if (refCandidates.length > 0) {
    const [matchedMsgs, matchedThreadRecipients] = await Promise.all([
      db.email_messages.findMany({
        where: {
          user_id: userId,
          message_id: { in: refCandidates },
        },
      }),
      db.campaign_recipients.findMany({
        where: {
          user_id: userId,
          thread_message_id: { in: refCandidates },
        },
      }),
    ]);

    if ((matchedMsgs && matchedMsgs.length > 0) || (matchedThreadRecipients && matchedThreadRecipients.length > 0)) {
      referencedOurMessage = true;
    }

    const recipientIds = new Set<string>();
    const candidateRecipients: any[] = [];
    for (const r of matchedThreadRecipients || []) {
      if (r?.id && !recipientIds.has(r.id)) {
        recipientIds.add(r.id);
        candidateRecipients.push(r);
      }
    }
    const missingIds = Array.from(
      new Set(
        (matchedMsgs || [])
          .map((m: any) => m.recipient_id)
          .filter((id: any): id is string => typeof id === "string" && !recipientIds.has(id))
      )
    );
    if (missingIds.length > 0) {
      const fetched = await db.campaign_recipients.findMany({
        where: { id: { in: missingIds }, user_id: userId },
      });
      for (const r of fetched || []) {
        if (r?.id && !recipientIds.has(r.id)) {
          recipientIds.add(r.id);
          candidateRecipients.push(r);
        }
      }
    }

    const distinctCampaignIds = new Set(
      candidateRecipients.map((r: any) => r.campaign_id).filter(Boolean)
    );
    if (distinctCampaignIds.size === 1 && candidateRecipients.length > 0) {
      matchedRecipient = candidateRecipients[0];
    } else if (distinctCampaignIds.size > 1) {
      ambiguousCampaign = true;
    }
  }

  // Step 2: Check workspace leads and campaign_recipients by sender email
  const [matchedLead, workspaceRecipients] = await Promise.all([
    db.leads?.findFirst
      ? db.leads
          .findFirst({
            where: {
              user_id: userId,
              OR: [
                { email: { equals: cleanFrom, mode: "insensitive" } as any },
                { additional_emails: { has: cleanFrom } },
              ],
            },
          })
          .catch(() => null)
      : Promise.resolve(null),
    db.campaign_recipients.findMany({
      where: {
        user_id: userId,
        email: cleanFrom,
      },
    }),
  ]);

  const isKnownWorkspaceContact =
    referencedOurMessage || Boolean(matchedLead) || (workspaceRecipients && workspaceRecipients.length > 0);

  if (!isKnownWorkspaceContact) {
    return {
      allowed: false,
      matchedRecipient: null,
      matchedLead: null,
      ambiguousCampaign: false,
      referencedMessageIds: refCandidates,
    };
  }

  // Step 3: If not yet attributed to a campaign, resolve ONLY if unambiguous (never guess!)
  if (!matchedRecipient && !ambiguousCampaign && workspaceRecipients && workspaceRecipients.length > 0) {
    const contactedRecipients = workspaceRecipients.filter(
      (r: any) =>
        Boolean(r.sent_at) ||
        Boolean(r.last_sent_at) ||
        Boolean(r.thread_message_id) ||
        ["sent", "replied", "unsubscribed", "bounced"].includes(r.status)
    );

    const monitoredContacted = contactedRecipients.filter(
      (r: any) => r.assigned_account_id && monitoredAccountIds.includes(r.assigned_account_id)
    );

    const pool = monitoredContacted.length > 0 ? monitoredContacted : contactedRecipients;
    const distinctCampaigns = new Set(pool.map((r: any) => r.campaign_id).filter(Boolean));

    if (distinctCampaigns.size === 1 && pool.length > 0) {
      matchedRecipient = pool[0];
    } else if (distinctCampaigns.size > 1) {
      const cleanSubj = normalizeSubjectForMatch(input.subject);
      if (cleanSubj.length > 3) {
        const subjectMatches = pool.filter((r: any) => {
          const gen = normalizeSubjectForMatch(r.generated_subject || "");
          return gen.length > 3 && (gen === cleanSubj || gen.includes(cleanSubj) || cleanSubj.includes(gen));
        });
        const matchedCampaigns = new Set(subjectMatches.map((r: any) => r.campaign_id).filter(Boolean));
        if (matchedCampaigns.size === 1 && subjectMatches.length > 0) {
          matchedRecipient = subjectMatches[0];
        } else {
          ambiguousCampaign = true;
        }
      } else {
        ambiguousCampaign = true;
      }
    }
  }

  return {
    allowed: true,
    matchedRecipient,
    matchedLead: matchedLead || null,
    ambiguousCampaign,
    referencedMessageIds: refCandidates,
  };
}

/**
 * Stops ALL pending follow-ups to a lead address across the workspace,
 * independent of whether the reply could be attributed to a single campaign.
 */
export async function stopAllPendingFollowupsForAddress(input: {
  userId: string;
  email: string;
  recipientId?: string | null;
  isOptOut: boolean;
  now?: Date;
}): Promise<{ stoppedCount: number }> {
  const now = input.now ?? new Date();
  const cleanEmail = input.email.toLowerCase().trim();
  const newStatus = input.isOptOut ? "unsubscribed" : "replied";

  const targetWhere: any = {
    user_id: input.userId,
    OR: [
      { status: { in: ["queued", "sending", "sent", "failed", "needs_review"] } },
      { next_followup_at: { not: null } },
    ],
  };

  if (cleanEmail && input.recipientId) {
    const [byEmail, byId] = await Promise.all([
      db.campaign_recipients.findMany({
        where: { ...targetWhere, email: cleanEmail },
        select: { id: true, replied_at: true, status: true },
      }),
      db.campaign_recipients.findMany({
        where: { ...targetWhere, id: input.recipientId },
        select: { id: true, replied_at: true, status: true },
      }),
    ]);
    const uniqueRows = new Map<string, any>();
    for (const r of [...(byEmail || []), ...(byId || [])]) {
      if (r?.id && r.status !== "bounced" && r.status !== "unsubscribed") {
        uniqueRows.set(r.id, r);
      }
    }
    let stoppedCount = 0;
    for (const row of uniqueRows.values()) {
      await db.campaign_recipients.update({
        where: { id: row.id },
        data: {
          status: row.status === "replied" && !input.isOptOut ? "replied" : newStatus,
          replied_at: row.replied_at || now,
          next_followup_at: null,
          ...(input.isOptOut ? { reply_category: "unsubscribe" } : {}),
        },
      });
      stoppedCount++;
    }
    return { stoppedCount };
  }

  if (cleanEmail) {
    const res = await db.campaign_recipients.updateMany({
      where: {
        user_id: input.userId,
        email: cleanEmail,
        status: { notIn: ["bounced", "unsubscribed", "replied"] },
      },
      data: {
        status: newStatus,
        replied_at: now,
        next_followup_at: null,
        ...(input.isOptOut ? { reply_category: "unsubscribe" } : {}),
      },
    });
    const extraRes = await db.campaign_recipients.updateMany({
      where: {
        user_id: input.userId,
        email: cleanEmail,
        next_followup_at: { not: null },
      },
      data: {
        next_followup_at: null,
        ...(input.isOptOut ? { status: "unsubscribed", reply_category: "unsubscribe" } : {}),
      },
    });
    return { stoppedCount: (res?.count ?? 0) + (extraRes?.count ?? 0) };
  }

  return { stoppedCount: 0 };
}

/**
 * Records stop-on-reply FIRST, stores full message body/HTML/headers, holds any pending scheduled
 * replies, and then safely runs AI reply categorization.
 * Any AI error/timeout leaves reply_category as 'uncategorized' without affecting stop-on-reply
 * and NEVER auto-adds leads to global suppressions based on an AI guess.
 */
export async function recordHumanReplyAndClassify(input: {
  recipient?: { id: string; user_id: string; campaign_id: string; status: string; email?: string | null; lead_id?: string | null } | null;
  userId?: string;
  leadId?: string | null;
  accountId: string;
  messageId: string;
  inReplyTo?: string | null;
  references?: string | null;
  fromEmail?: string | null;
  toEmail?: string | null;
  subject: string;
  bodyText: string;
  bodyHtml?: string | null;
  imapUid?: number | null;
  sentAt?: Date | string;
  allowSubsequentReply?: boolean;
}): Promise<{ recorded: boolean; category: string; optedOut?: boolean; messageRecordId?: string }> {
  const userId = input.recipient?.user_id || input.userId;
  if (!userId) {
    return { recorded: false, category: "uncategorized", optedOut: false };
  }

  if (
    !input.allowSubsequentReply &&
    input.recipient &&
    (input.recipient.status === "replied" || input.recipient.status === "unsubscribed")
  ) {
    return { recorded: false, category: "uncategorized", optedOut: false };
  }

  const optOutCheck = detectDeterministicOptOut(input.bodyText);
  const now = new Date();
  let targetEmail = input.fromEmail?.toLowerCase().trim() || input.recipient?.email?.toLowerCase().trim() || "";
  if (!targetEmail && input.recipient?.id) {
    const recRow = await db.campaign_recipients
      .findUnique({
        where: { id: input.recipient.id },
        select: { email: true },
      })
      .catch(() => null);
    targetEmail = recRow?.email?.toLowerCase().trim() || "";
  }

  // 1. CRITICAL: Execute Stop-on-Reply across the workspace BEFORE any AI or secondary call
  if (input.recipient) {
    if (input.recipient.status !== "replied" && input.recipient.status !== "unsubscribed") {
      await db.campaign_recipients.update({
        where: { id: input.recipient.id },
        data: {
          status: optOutCheck.isOptOut ? "unsubscribed" : "replied",
          replied_at: now,
          next_followup_at: null,
          reply_category: optOutCheck.isOptOut ? "unsubscribe" : "uncategorized",
        },
      });
    } else if (optOutCheck.isOptOut && input.recipient.status !== "unsubscribed") {
      await db.campaign_recipients.update({
        where: { id: input.recipient.id },
        data: {
          status: "unsubscribed",
          next_followup_at: null,
          reply_category: "unsubscribe",
        },
      });
    }
  }

  if (targetEmail) {
    await stopAllPendingFollowupsForAddress({
      userId,
      email: targetEmail,
      recipientId: input.recipient?.id,
      isOptOut: optOutCheck.isOptOut,
      now,
    });
  }

  const snippet = buildPreviewSnippet(input.bodyText, 150) || input.bodyText.slice(0, 150);

  const savedMessage = await db.email_messages.create({
    data: {
      user_id: userId,
      recipient_id: input.recipient?.id || null,
      lead_id: input.leadId || input.recipient?.lead_id || null,
      email_account_id: input.accountId,
      direction: "in",
      kind: "reply",
      message_id: input.messageId,
      in_reply_to: input.inReplyTo || null,
      references: input.references || null,
      from_email: targetEmail || null,
      to_email: input.toEmail?.toLowerCase().trim() || null,
      subject: input.subject,
      snippet,
      body_text: input.bodyText || null,
      body_html: input.bodyHtml || null,
      imap_uid: input.imapUid ?? null,
      status: "received",
      reply_category: optOutCheck.isOptOut ? "unsubscribe" : "uncategorized",
      reply_category_confidence: optOutCheck.isOptOut ? 1 : null,
      reply_category_source: optOutCheck.isOptOut ? "rule_opt_out" : "fallback",
      sent_at: input.sentAt ? new Date(input.sentAt) : now,
    },
  });

  // 2. Hold any scheduled replies for this lead/recipient and notify the user
  await holdScheduledRepliesForLeadEvent({
    userId,
    email: targetEmail || input.recipient?.email,
    recipientId: input.recipient?.id,
    event: optOutCheck.isOptOut ? "unsubscribed" : "replied",
  }).catch(() => null);

  // 3. Conservative deterministic opt-out suppression (AI never auto-suppresses)
  if (optOutCheck.isOptOut) {
    if (targetEmail) {
      const existingSup = await db.suppressions
        .findFirst({
          where: { user_id: userId, email: targetEmail },
        })
        .catch(() => null);
      if (!existingSup) {
        await db.suppressions
          .create({
            data: {
              user_id: userId,
              email: targetEmail,
              reason: "unsubscribed",
              source_campaign_id: input.recipient?.campaign_id || undefined,
            },
          })
          .catch(() => null);
      }
    }

    return {
      recorded: true,
      category: "unsubscribe",
      optedOut: true,
      messageRecordId: savedMessage?.id,
    };
  }

  // 4. Non-blocking safe AI classification after stop-on-reply is persisted (never auto-suppresses)
  let finalCategory = "uncategorized";
  try {
    const classification = await classifyReplyIntent({
      userId,
      subject: input.subject,
      bodyText: input.bodyText,
    });
    finalCategory = classification.category;

    if (classification.category !== "uncategorized" || classification.source === "ai") {
      if (savedMessage?.id && db.email_messages?.update) {
        await db.email_messages.update({
          where: { id: savedMessage.id },
          data: {
            reply_category: classification.category as any,
            reply_category_confidence: classification.confidence,
            reply_category_source: classification.source,
          },
        });
      }
      if (input.recipient?.id) {
        await db.campaign_recipients.update({
          where: { id: input.recipient.id },
          data: { reply_category: classification.category as any },
        });
      }
    }
  } catch (aiErr: any) {
    logger.warn(
      { recipientId: input.recipient?.id, userId, err: aiErr?.message },
      "Post-reply AI categorization failed; reply kept as uncategorized"
    );
  }

  return {
    recorded: true,
    category: finalCategory,
    optedOut: false,
    messageRecordId: savedMessage?.id,
  };
}

function readHeaderString(headers: any, key: string): string {
  if (!headers) return "";
  const lowerKey = key.toLowerCase();
  if (typeof headers.get === "function") {
    const val = headers.get(lowerKey) ?? headers.get(key);
    if (Array.isArray(val)) return val.map((v) => String(v || "").trim()).filter(Boolean).join(" ");
    if (val && typeof val === "object" && "text" in val) return String((val as any).text || "").trim();
    return val ? String(val).trim() : "";
  }
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lowerKey && v != null) {
      if (Array.isArray(v)) return v.map((item) => String(item || "").trim()).filter(Boolean).join(" ");
      return String(v).trim();
    }
  }
  return "";
}

function isLeadReachOutboundMessage(headers: any): boolean {
  return Boolean(
    readHeaderString(headers, "x-leadreachai-campaign-id") ||
      readHeaderString(headers, "x-leadreachai-recipient-id") ||
      readHeaderString(headers, "x-leadreachai-test-send") ||
      readHeaderString(headers, "x-leadreachai-inbox-reply")
  );
}

function normalizeMessageIdCandidates(inputs: Array<unknown>): string[] {
  const out = new Set<string>();
  const addToken = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    const bare = trimmed.replace(/^<+|>+$/g, "").trim();
    if (!bare) return;
    out.add(`<${bare}>`);
    out.add(bare);
  };

  for (const item of inputs) {
    if (!item) continue;
    if (Array.isArray(item)) {
      for (const sub of item) {
        if (typeof sub === "string") {
          const bracketMatches = sub.match(/<[^>]+>/g);
          if (bracketMatches) {
            bracketMatches.forEach(addToken);
          } else {
            sub.split(/\s+/).forEach(addToken);
          }
        }
      }
    } else if (typeof item === "string") {
      const bracketMatches = item.match(/<[^>]+>/g);
      if (bracketMatches) {
        bracketMatches.forEach(addToken);
      } else {
        item.split(/\s+/).forEach(addToken);
      }
    }
  }
  return Array.from(out);
}

/**
 * Polls a single IMAP inbox using UID cursor + UIDVALIDITY tracking, Message-ID dedupe,
 * strict workspace privacy filtering, and full body/sanitized HTML storage.
 */
async function pollSingleInboxAccount(
  account: any,
  options: {
    perAccountTimeoutMs: number;
    now: Date;
    createClient?: PollInboxesOptions["createClient"];
  }
): Promise<PollResult> {
  if (account.provider === "gmail_api" || !account.imap_host) {
    return { checked: 0, repliesFound: 0, bouncesFound: 0, autoRepliesFound: 0 };
  }

  let repliesFound = 0;
  let bouncesFound = 0;
  let autoRepliesFound = 0;
  let client: any = null;
  let getLastError: () => { message: string; code?: string } | null = () => null;
  let timedOutOrSocketErrored = false;
  let hostForLog = String(account.imap_host);

  try {
    const creds = await getDecryptedAccountCredentials(account.id);
    if (!creds || !creds.imap_host) {
      return { checked: 1, repliesFound: 0, bouncesFound: 0, autoRepliesFound: 0 };
    }

    hostForLog = String(creds.imap_host).trim();
    const port = Number(creds.imap_port) || 993;
    const secure = resolveImapSecurity(port, creds.imap_security).secure;
    const user = creds.imap_username || account.from_email;
    const pass = creds.imap_password;

    const createClientHandle = () => {
      if (options.createClient) {
        const c = options.createClient({
          accountId: account.id,
          host: creds.imap_host,
          port,
          secure,
          user,
          pass,
        });
        const errGetter = attachImapErrorListener(c, {
          accountId: account.id,
          host: hostForLog,
          onError: () => {
            timedOutOrSocketErrored = true;
          },
        });
        return { client: c, getLastError: errGetter };
      }
      return createSafeImapClient({
        accountId: account.id,
        host: hostForLog,
        port,
        secure,
        user,
        pass,
        connectionTimeout: 15_000,
        greetingTimeout: 10_000,
        socketTimeout: 60_000,
        tls: {
          servername: hostForLog,
          rejectUnauthorized: false,
        },
        onClientError: () => {
          timedOutOrSocketErrored = true;
        },
      });
    };

    const maxAttempts = 2;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      timedOutOrSocketErrored = false;
      const handle = createClientHandle();
      client = handle.client;
      getLastError = handle.getLastError;

      try {
        await runWithTimeout(
          (async () => {
            await client.connect();

        const lock = await client.getMailboxLock("INBOX");

        // Monitored sender accounts: this inbox + any inboxes forwarding replies here
        let monitoredAccountIds: string[] = [account.id];
        try {
          const forwarding = await db.email_accounts.findMany({
            where: {
              user_id: account.user_id,
              OR: [
                { reply_inbox_account_id: account.id },
                { reply_to: account.from_email },
              ],
            },
            select: { id: true },
          });
          if (forwarding && forwarding.length > 0) {
            monitoredAccountIds = [account.id, ...forwarding.map((f: any) => f.id)];
          }
        } catch {}

        let newLastUid: number | null =
          typeof account.last_imap_uid === "number" && account.last_imap_uid > 0
            ? account.last_imap_uid
            : null;
        let resolvedUidValidity: bigint | null = parseUidValidity(account.last_imap_uidvalidity);

        const warmupUidsToMarkSeen: number[] = [];
        const fetchedMessages: any[] = [];

        try {
          const mailboxMeta = (client as any).mailbox || {};
          const needsStatusCall =
            mailboxMeta.uidValidity === undefined ||
            mailboxMeta.exists === undefined ||
            typeof client.status === "function" && mailboxMeta.uidNext === undefined;
          const status = needsStatusCall
            ? await client.status("INBOX", {
                messages: true,
                uidValidity: true,
                uidNext: true,
              })
            : null;
          const totalMsgs =
            status && typeof status === "object" && typeof status.messages === "number"
              ? status.messages
              : typeof mailboxMeta.exists === "number"
              ? mailboxMeta.exists
              : 0;
          const currentUidValidity = parseUidValidity(status?.uidValidity ?? mailboxMeta.uidValidity);
          const uidNextRaw = status?.uidNext ?? mailboxMeta.uidNext;
          const uidNext =
            typeof uidNextRaw === "number" && Number.isFinite(uidNextRaw) && uidNextRaw > 0
              ? uidNextRaw
              : null;

          const storedUidValidity = parseUidValidity(account.last_imap_uidvalidity);
          const uidValidityChanged =
            currentUidValidity !== null &&
            storedUidValidity !== null &&
            currentUidValidity !== storedUidValidity;

          if (currentUidValidity !== null) {
            resolvedUidValidity = currentUidValidity;
          }

          if (uidValidityChanged) {
            logger.info(
              {
                accountId: account.id,
                previousUidValidity: storedUidValidity?.toString(),
                newUidValidity: currentUidValidity?.toString(),
              },
              "IMAP UIDVALIDITY changed; resetting UID cursor and relying on Message-ID dedupe"
            );
          }

          const effectiveLastUid =
            !uidValidityChanged && typeof account.last_imap_uid === "number" && account.last_imap_uid > 0
              ? account.last_imap_uid
              : null;

          let maxUidSeen = effectiveLastUid ?? 0;

          const hasNothingNewByUidNext =
            effectiveLastUid !== null && uidNext !== null && uidNext <= effectiveLastUid + 1;

          let fetchIterable: AsyncIterable<any> | null = null;
          if (!hasNothingNewByUidNext) {
            if (effectiveLastUid !== null) {
              fetchIterable = client.fetch(
                `${effectiveLastUid + 1}:*`,
                { envelope: true, source: true, uid: true },
                { uid: true }
              );
            } else if (totalMsgs > 0) {
              const initialRange = `${Math.max(1, totalMsgs - 99)}:*`;
              fetchIterable = client.fetch(initialRange, { envelope: true, source: true, uid: true });
            }
          }

          // CRITICAL: Drain the ImapFlow FETCH stream completely before running any DB queries,
          // SMTP warm-up replies, or messageFlagsAdd commands. Issuing nested IMAP commands or
          // stalling the FETCH stream with slow I/O causes ImapFlow deadlocks / ETIMEDOUT.
          if (fetchIterable) {
            for await (const message of fetchIterable) {
              if (typeof message?.uid === "number" && Number.isFinite(message.uid)) {
                if (message.uid > maxUidSeen) {
                  maxUidSeen = message.uid;
                }
                if (effectiveLastUid !== null && message.uid <= effectiveLastUid) {
                  continue;
                }
              }
              fetchedMessages.push(message);
            }
          }

          if (fetchedMessages.length > 0) {
            for (const message of fetchedMessages) {

              try {
                const envelope = message.envelope;
                if (!envelope || !message.source) continue;

                const fromAddress = envelope.from?.[0]?.address?.toLowerCase().trim() || "";
                const toAddress = envelope.to?.[0]?.address?.toLowerCase().trim() || account.from_email;
                const inReplyTo = (envelope.inReplyTo || "").trim();
                const subject = envelope.subject || "";

                if (!fromAddress) continue;

                // 0. Intercept Self Warm-up Pool messages BEFORE bounce or workspace lead matching
                const sourcePeek = Buffer.isBuffer(message.source)
                  ? message.source.subarray(0, 8192).toString("utf8").toLowerCase()
                  : String(message.source).slice(0, 8192).toLowerCase();
                if (sourcePeek.includes("x-leadreachai-warmup")) {
                  const warmupParsed = await (simpleParser as any)(message.source);
                  if (isWarmupMessageHeaders(warmupParsed.headers)) {
                    const rawRefs = warmupParsed.headers?.get("references");
                    const refIds: string[] = [];
                    if (typeof rawRefs === "string") {
                      const m = rawRefs.match(/<[^>]+>/g);
                      if (m) refIds.push(...m);
                    } else if (Array.isArray(rawRefs)) {
                      for (const item of rawRefs) {
                        const m = typeof item === "string" ? item.match(/<[^>]+>/g) : null;
                        if (m) refIds.push(...m);
                      }
                    }

                    await handleIncomingWarmupEmail({
                      receivingAccount: account,
                      fromAddress,
                      messageId: envelope.messageId || "",
                      inReplyTo,
                      references: refIds,
                      subject,
                      headers: warmupParsed.headers,
                    });

                    if (typeof message.uid === "number" && Number.isFinite(message.uid)) {
                      warmupUidsToMarkSeen.push(message.uid);
                    }
                    continue;
                  }
                }

                // 1. Check for Bounce (mailer-daemon / postmaster) affecting known recipients in this workspace
                if (isBounceMessage(fromAddress, subject)) {
                  const parsed = await (simpleParser as any)(message.source);
                  const bounceBody = extractPlainTextFromMailparser(parsed);
                  const emailMatch = bounceBody.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
                  if (emailMatch) {
                    const bouncedEmail = emailMatch[0].toLowerCase();
                    const rec = await db.campaign_recipients.findFirst({
                      where: {
                        user_id: account.user_id,
                        email: bouncedEmail,
                        assigned_account_id: { in: monitoredAccountIds },
                      },
                      orderBy: { last_sent_at: "desc" },
                    });
                    if (rec && rec.status !== "bounced") {
                      await recordHardBounceAndSuppress({
                        userId: rec.user_id,
                        accountId: rec.assigned_account_id || account.id,
                        recipientId: rec.id,
                        campaignId: rec.campaign_id,
                        email: bouncedEmail,
                        reason: "Delivery failed / bounced",
                      });
                      bouncesFound++;
                    }
                  }
                  continue;
                }

                // 2. Parse message & skip our own outbound campaign/inbox dispatches or already-recorded messages
                const parsed = await (simpleParser as any)(message.source);
                if (isLeadReachOutboundMessage(parsed.headers)) {
                  continue;
                }

                const rawMsgId = (
                  envelope.messageId ||
                  parsed.messageId ||
                  readHeaderString(parsed.headers, "message-id") ||
                  ""
                ).trim();
                const resolvedMessageId = normalizeRfcMessageId(rawMsgId) || rawMsgId;
                const messageIdCandidates = normalizeMessageIdCandidates([resolvedMessageId, rawMsgId]);
                if (messageIdCandidates.length > 0) {
                  const existingMessage = await db.email_messages.findFirst({
                    where: {
                      user_id: account.user_id,
                      message_id: { in: messageIdCandidates },
                    },
                    select: { id: true },
                  });
                  if (existingMessage) {
                    continue;
                  }
                }

                const resolvedInReplyTo =
                  normalizeRfcMessageId(
                    inReplyTo ||
                      (typeof parsed.inReplyTo === "string" ? parsed.inReplyTo.trim() : "") ||
                      readHeaderString(parsed.headers, "in-reply-to")
                  ) ||
                  inReplyTo ||
                  readHeaderString(parsed.headers, "in-reply-to");

                const refCandidates = normalizeMessageIdCandidates([
                  resolvedInReplyTo,
                  parsed.references,
                  parsed.headers?.get?.("references"),
                  readHeaderString(parsed.headers, "references"),
                ]);

                // 3. Privacy gate & strict campaign attribution (never stores unrelated inbox mail, never guesses)
                const match = await matchInboundMessageToWorkspace({
                  userId: account.user_id,
                  monitoredAccountIds,
                  fromAddress,
                  subject,
                  refCandidates,
                });

                if (!match.allowed) {
                  continue;
                }

                const bodyText = extractPlainTextFromMailparser(parsed);
                const bodyHtml = extractSanitizedHtmlFromMailparser(parsed);
                const referencesHeader = extractReferencesHeader(parsed);
                const snippet = buildPreviewSnippet(bodyText, 150) || bodyText.slice(0, 150);
                const finalMsgId =
                  resolvedMessageId ||
                  `<imap-${account.id}-${message.uid || Date.now()}@leadreach.local>`;

                // 4. Out-of-office auto-reply (stores full body if known contact, preserves followups)
                if (isAutoReplyMessage(subject, bodyText)) {
                  await db.email_messages.create({
                    data: {
                      user_id: account.user_id,
                      recipient_id: match.matchedRecipient?.id || null,
                      lead_id: match.matchedRecipient?.lead_id || match.matchedLead?.id || null,
                      email_account_id: account.id,
                      direction: "in",
                      kind: "auto_reply",
                      message_id: finalMsgId,
                      in_reply_to: resolvedInReplyTo || null,
                      references: referencesHeader,
                      from_email: fromAddress,
                      to_email: toAddress,
                      subject,
                      snippet,
                      body_text: bodyText || null,
                      body_html: bodyHtml,
                      imap_uid: typeof message.uid === "number" ? message.uid : null,
                      status: "received",
                      reply_category: "out_of_office",
                      reply_category_source: "rule",
                      sent_at: envelope.date || parsed.date || new Date(),
                    },
                  });
                  autoRepliesFound++;
                  logger.info(
                    { email: fromAddress, campaignId: match.matchedRecipient?.campaign_id ?? null },
                    "Detected out-of-office auto-reply, followups maintained"
                  );
                  continue;
                }

                // 5. Genuine human reply: STOP-ON-REPLY across workspace (even if campaign is unmatched/ambiguous)
                const handled = await recordHumanReplyAndClassify({
                  recipient: match.matchedRecipient,
                  userId: account.user_id,
                  leadId: match.matchedRecipient?.lead_id || match.matchedLead?.id || null,
                  accountId: account.id,
                  messageId: finalMsgId,
                  inReplyTo: resolvedInReplyTo,
                  references: referencesHeader,
                  fromEmail: fromAddress,
                  toEmail: toAddress,
                  subject,
                  bodyText,
                  bodyHtml,
                  imapUid: typeof message.uid === "number" ? message.uid : null,
                  sentAt: envelope.date || parsed.date || new Date(),
                  allowSubsequentReply: true,
                });

                if (handled.recorded) {
                  repliesFound++;
                  logger.info(
                    {
                      email: fromAddress,
                      campaignId: match.matchedRecipient?.campaign_id ?? null,
                      ambiguousCampaign: match.ambiguousCampaign,
                      accountId: account.id,
                      category: handled.category,
                    },
                    "Detected human reply from workspace lead/recipient, stop-on-reply executed"
                  );
                }
              } catch {
                // Ignore single message parse error
              }
            }
          }

          if (warmupUidsToMarkSeen.length > 0 && typeof client.messageFlagsAdd === "function") {
            try {
              await client.messageFlagsAdd(
                warmupUidsToMarkSeen.map(String),
                ["\\Seen"],
                { uid: true }
              );
            } catch {}
          }

          if (maxUidSeen > 0) {
            newLastUid = maxUidSeen;
          } else if (totalMsgs === 0 && uidNext && uidNext > 1) {
            newLastUid = uidNext - 1;
          }
        } finally {
          try {
            lock?.release?.();
          } catch {}
        }

        const pollSucceededAt = options.now ?? new Date();
        const shouldClearLastError =
          isImapErrorMessage(account.last_error) ||
          Boolean(account.imap_check_error && account.last_error === account.imap_check_error);

        await db.email_accounts.update({
          where: { id: account.id },
          data: {
            last_polled_at: pollSucceededAt,
            ...(newLastUid !== null ? { last_imap_uid: newLastUid } : {}),
            ...(resolvedUidValidity !== null ? { last_imap_uidvalidity: resolvedUidValidity } : {}),
            imap_check_status: "ok",
            imap_checked_at: pollSucceededAt,
            imap_check_error: null,
            consecutive_imap_failures: 0,
            ...(shouldClearLastError ? { last_error: null } : {}),
          },
        });
          })(),
          options.perAccountTimeoutMs,
          `IMAP poll timeout after ${Math.round(options.perAccountTimeoutMs / 1000)}s`
        );
        break;
      } catch (attemptErr: unknown) {
        const attemptDetails = extractImapErrorDetails(attemptErr);
        const attemptClientErr = getLastError();
        const attemptCode =
          attemptDetails.code !== "IMAP_ERROR"
            ? attemptDetails.code
            : attemptClientErr?.code || "IMAP_ERROR";
        const attemptMsg =
          attemptDetails.message || attemptClientErr?.message || "Unknown IMAP error";

        if (attempt < maxAttempts && isNoConnectionImapError(attemptCode, attemptMsg)) {
          logger.warn(
            {
              accountId: account.id,
              email: account.from_email,
              host: hostForLog,
              code: attemptCode,
              err: attemptMsg,
              attempt,
              maxAttempts,
            },
            "IMAP poll hit NoConnection; closing client and retrying with a fresh connection"
          );
          await safeCloseImapClient(client, { forceClose: true });
          client = null;
          continue;
        }
        throw attemptErr;
      }
    }
  } catch (err: unknown) {
    const errDetails = extractImapErrorDetails(err);
    const clientErr = getLastError();
    const hitNoConnection = isNoConnectionImapError(errDetails.code, errDetails.message);
    // ImapFlow rejects pending commands with generic NoConnection after an underlying socket/auth error.
    // Prefer the captured underlying error code/message so logs and UI show the actionable cause.
    const code =
      hitNoConnection && clientErr?.code
        ? clientErr.code
        : errDetails.code !== "IMAP_ERROR"
          ? errDetails.code
          : clientErr?.code || "IMAP_ERROR";
    const message =
      hitNoConnection && clientErr?.message
        ? clientErr.message
        : errDetails.message || clientErr?.message || "Unknown IMAP error";

    if (/timeout/i.test(message) || code === "ETIMEDOUT") {
      timedOutOrSocketErrored = true;
    }

    const errorAt = options.now.toISOString();
    const isAuthError =
      code === "EAUTH" ||
      /EAUTH|AUTHENTICATIONFAILED|Invalid credentials|BadCredentials/i.test(message);

    const prevFailures = Number(account.consecutive_imap_failures) || 0;
    const nextFailures = prevFailures + 1;
    const shouldEscalateError = isAuthError || nextFailures >= IMAP_CONSECUTIVE_FAILURE_THRESHOLD;

    logger.warn(
      {
        accountId: account.id,
        email: account.from_email,
        host: hostForLog,
        code,
        err: message,
        consecutiveFailures: nextFailures,
        threshold: IMAP_CONSECUTIVE_FAILURE_THRESHOLD,
        escalated: shouldEscalateError,
      },
      shouldEscalateError
        ? "Error polling IMAP inbox"
        : "Transient IMAP poll error below escalation threshold"
    );

    const shortError = isAuthError
      ? `IMAP authorization failed (${code}) at ${errorAt}: ${message}`.slice(0, 240)
      : `IMAP poll error (${code}) at ${errorAt}: ${message}`.slice(0, 240);

    await db.email_accounts
      .update({
        where: { id: account.id },
        data: {
          consecutive_imap_failures: nextFailures,
          imap_checked_at: options.now,
          ...(isAuthError ? { status: "needs_attention" } : {}),
          ...(shouldEscalateError
            ? {
                last_error: shortError,
                imap_check_status: "error",
                imap_check_error: shortError,
              }
            : {}),
        },
      })
      .catch((dbErr: unknown) => {
        logger.warn(
          {
            accountId: account.id,
            host: hostForLog,
            err: extractImapErrorDetails(dbErr).message,
          },
          "Failed to persist IMAP poll error on email account"
        );
      });
  } finally {
    await safeCloseImapClient(client, {
      forceClose: timedOutOrSocketErrored || Boolean(getLastError()),
    });
  }

  return {
    checked: 1,
    repliesFound,
    bouncesFound,
    autoRepliesFound,
  };
}

/**
 * Polls active IMAP inboxes for replies, bounces, and auto-responders with bounded concurrency.
 * Immediately stops followup sequence when a genuine reply is detected.
 */
export async function pollInboxesForReplies(
  options: PollInboxesOptions = {}
): Promise<PollResult> {
  const activeAccounts = await db.email_accounts.findMany({
    where: { status: "active" },
  });

  const accountsWithImap = activeAccounts.filter(
    (acc: any) => acc.provider !== "gmail_api" && Boolean(acc.imap_host)
  );
  if (accountsWithImap.length === 0) {
    return { checked: 0, repliesFound: 0, bouncesFound: 0, autoRepliesFound: 0 };
  }

  const perAccountTimeoutMs = options.perAccountTimeoutMs ?? 90_000;
  const concurrency = Math.max(1, Math.min(options.concurrency ?? 1, accountsWithImap.length));
  const now = options.now ?? new Date();

  let checkedCount = 0;
  let repliesFound = 0;
  let bouncesFound = 0;
  let autoRepliesFound = 0;
  let nextIndex = 0;

  const worker = async () => {
    while (nextIndex < accountsWithImap.length) {
      const idx = nextIndex++;
      const account = accountsWithImap[idx];
      const res = await pollSingleInboxAccount(account, {
        perAccountTimeoutMs,
        now,
        createClient: options.createClient,
      });
      checkedCount += res.checked;
      repliesFound += res.repliesFound;
      bouncesFound += res.bouncesFound;
      autoRepliesFound += res.autoRepliesFound;
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  return { checked: checkedCount, repliesFound, bouncesFound, autoRepliesFound };
}
