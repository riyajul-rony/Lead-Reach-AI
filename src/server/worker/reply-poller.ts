import type { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { convert as htmlToText } from "html-to-text";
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

/**
 * Records stop-on-reply FIRST, then safely runs AI reply categorization.
 * Any AI error/timeout leaves reply_category as 'uncategorized' without affecting stop-on-reply
 * and NEVER auto-adds leads to global suppressions based on an AI guess.
 */
export async function recordHumanReplyAndClassify(input: {
  recipient: { id: string; user_id: string; campaign_id: string; status: string; email?: string | null };
  accountId: string;
  messageId: string;
  inReplyTo?: string | null;
  subject: string;
  bodyText: string;
  sentAt?: Date | string;
}): Promise<{ recorded: boolean; category: string; optedOut?: boolean }> {
  if (input.recipient.status === "replied" || input.recipient.status === "unsubscribed") {
    return { recorded: false, category: "uncategorized", optedOut: false };
  }

  const optOutCheck = detectDeterministicOptOut(input.bodyText);
  const now = new Date();

  // 1. CRITICAL: Execute Stop-on-Reply BEFORE any AI or secondary call
  await db.campaign_recipients.update({
    where: { id: input.recipient.id },
    data: {
      status: optOutCheck.isOptOut ? "unsubscribed" : "replied",
      replied_at: now,
      next_followup_at: null, // Permanently stops followup sequence
      reply_category: optOutCheck.isOptOut ? "unsubscribe" : "uncategorized",
    },
  });

  const savedMessage = await db.email_messages.create({
    data: {
      user_id: input.recipient.user_id,
      recipient_id: input.recipient.id,
      email_account_id: input.accountId,
      direction: "in",
      kind: "reply",
      message_id: input.messageId,
      in_reply_to: input.inReplyTo || null,
      subject: input.subject,
      snippet: input.bodyText.slice(0, 150),
      status: "received",
      reply_category: optOutCheck.isOptOut ? "unsubscribe" : "uncategorized",
      reply_category_confidence: optOutCheck.isOptOut ? 1 : null,
      reply_category_source: optOutCheck.isOptOut ? "rule_opt_out" : "fallback",
      sent_at: input.sentAt ? new Date(input.sentAt) : now,
    },
  });

  // 2. Conservative deterministic opt-out suppression (AI never auto-suppresses)
  if (optOutCheck.isOptOut) {
    let targetEmail = input.recipient.email?.toLowerCase().trim() || "";
    if (!targetEmail) {
      const recRow = await db.campaign_recipients.findUnique({
        where: { id: input.recipient.id },
        select: { email: true },
      }).catch(() => null);
      targetEmail = recRow?.email?.toLowerCase().trim() || "";
    }

    if (targetEmail) {
      const existingSup = await db.suppressions.findFirst({
        where: { user_id: input.recipient.user_id, email: targetEmail },
      }).catch(() => null);
      if (!existingSup) {
        await db.suppressions.create({
          data: {
            user_id: input.recipient.user_id,
            email: targetEmail,
            reason: "unsubscribed",
            source_campaign_id: input.recipient.campaign_id,
          },
        }).catch(() => null);
      }
    }

    return { recorded: true, category: "unsubscribe", optedOut: true };
  }

  // 3. Non-blocking safe AI classification after stop-on-reply is persisted (never auto-suppresses)
  let finalCategory = "uncategorized";
  try {
    const classification = await classifyReplyIntent({
      userId: input.recipient.user_id,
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
      await db.campaign_recipients.update({
        where: { id: input.recipient.id },
        data: { reply_category: classification.category as any },
      });
    }
  } catch (aiErr: any) {
    logger.warn(
      { recipientId: input.recipient.id, err: aiErr?.message },
      "Post-reply AI categorization failed; reply kept as uncategorized"
    );
  }

  return { recorded: true, category: finalCategory, optedOut: false };
}

function extractPlainTextFromParsed(parsed: any): string {
  const rawText = typeof parsed?.text === "string" ? parsed.text.trim() : "";
  if (rawText) return rawText;
  const rawHtml = typeof parsed?.html === "string" ? parsed.html.trim() : "";
  if (!rawHtml) return "";
  try {
    return htmlToText(rawHtml, {
      wordwrap: false,
      selectors: [
        { selector: "img", format: "skip" },
        { selector: "style", format: "skip" },
        { selector: "script", format: "skip" },
      ],
    }).trim();
  } catch {
    return "";
  }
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
      readHeaderString(headers, "x-leadreachai-test-send")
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
 * Polls a single IMAP inbox with strict per-account timeout, error listener, and cleanup.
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

    hostForLog = String(creds.imap_host);
    const port = creds.imap_port || 993;
    const secure = creds.imap_security === "ssl" || port === 993;
    const user = creds.imap_username || account.from_email;
    const pass = creds.imap_password;

    if (options.createClient) {
      client = options.createClient({
        accountId: account.id,
        host: creds.imap_host,
        port,
        secure,
        user,
        pass,
      });
      getLastError = attachImapErrorListener(client, {
        accountId: account.id,
        host: hostForLog,
        onError: () => {
          timedOutOrSocketErrored = true;
        },
      });
    } else {
      const safe = createSafeImapClient({
        accountId: account.id,
        host: creds.imap_host,
        port,
        secure,
        user,
        pass,
        connectionTimeout: 10_000,
        greetingTimeout: 7_000,
        socketTimeout: 30_000,
        onClientError: () => {
          timedOutOrSocketErrored = true;
        },
      });
      client = safe.client;
      getLastError = safe.getLastError;
    }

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

        try {
          // Fetch last 25 messages
          const status = await client.status("INBOX", { messages: true });
          const totalMsgs = status && typeof status === "object" && status.messages ? status.messages : 0;
          if (totalMsgs > 0) {
            const fetchRange = `${Math.max(1, totalMsgs - 24)}:*`;

            for await (const message of client.fetch(fetchRange, { envelope: true, source: true, uid: true })) {
              try {
                const envelope = message.envelope;
                if (!envelope || !message.source) continue;

                const fromAddress = envelope.from?.[0]?.address?.toLowerCase().trim() || "";
                const inReplyTo = (envelope.inReplyTo || "").trim();
                const subject = envelope.subject || "";

                if (!fromAddress) continue;

                // 0. Intercept Self Warm-up Pool messages BEFORE bounce or campaign lead matching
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

                    try {
                      if (message.uid) {
                        await client.messageFlagsAdd(String(message.uid), ["\\Seen"], { uid: true });
                      }
                    } catch {}
                    continue;
                  }
                }

                // 1. Check for Bounce (mailer-daemon / postmaster)
                if (isBounceMessage(fromAddress, subject)) {
                  const parsed = await (simpleParser as any)(message.source);
                  const bounceBody = extractPlainTextFromParsed(parsed);
                  const emailMatch = bounceBody.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
                  if (emailMatch) {
                    const bouncedEmail = emailMatch[0].toLowerCase();
                    const rec = await db.campaign_recipients.findFirst({
                      where: {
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

                // 2. Parse message & skip our own outbound campaign dispatches or already-recorded messages
                const parsed = await (simpleParser as any)(message.source);
                if (isLeadReachOutboundMessage(parsed.headers)) {
                  continue;
                }

                const resolvedMessageId = (
                  envelope.messageId ||
                  parsed.messageId ||
                  readHeaderString(parsed.headers, "message-id") ||
                  ""
                ).trim();
                const messageIdCandidates = normalizeMessageIdCandidates([resolvedMessageId]);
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
                  inReplyTo ||
                  (typeof parsed.inReplyTo === "string" ? parsed.inReplyTo.trim() : "") ||
                  readHeaderString(parsed.headers, "in-reply-to");
                const bodyText = extractPlainTextFromParsed(parsed);

                // 3. Match against campaign recipients:
                // Priority 1: exact Message-ID (In-Reply-To / References) across this user's campaigns
                let matchingRecipient: any = null;
                const refCandidates = normalizeMessageIdCandidates([
                  resolvedInReplyTo,
                  parsed.references,
                  parsed.headers?.get?.("references"),
                  readHeaderString(parsed.headers, "references"),
                ]);

                if (refCandidates.length > 0) {
                  matchingRecipient = await db.campaign_recipients.findFirst({
                    where: {
                      thread_message_id: { in: refCandidates },
                      user_id: account.user_id,
                    },
                  });

                  if (!matchingRecipient) {
                    const matchedOutMsg = await db.email_messages.findFirst({
                      where: {
                        user_id: account.user_id,
                        direction: "out",
                        message_id: { in: refCandidates },
                      },
                      select: { recipient_id: true },
                    });
                    if (matchedOutMsg?.recipient_id) {
                      matchingRecipient = await db.campaign_recipients.findFirst({
                        where: {
                          id: matchedOutMsg.recipient_id,
                          user_id: account.user_id,
                        },
                      });
                    }
                  }
                }

                // Priority 2: fromAddress belonging to monitored senders
                if (!matchingRecipient) {
                  matchingRecipient = await db.campaign_recipients.findFirst({
                    where: {
                      email: fromAddress,
                      assigned_account_id: { in: monitoredAccountIds },
                    },
                    orderBy: { last_sent_at: "desc" },
                  });
                }

                // Priority 3: subject match on recent dispatches
                if (!matchingRecipient && subject) {
                  const cleanSubj = subject.replace(/^(re|fwd|fw):\s*/i, "").trim().toLowerCase();
                  if (cleanSubj.length > 3) {
                    const candidates = await db.campaign_recipients.findMany({
                      where: {
                        email: fromAddress,
                        user_id: account.user_id,
                      },
                      orderBy: { last_sent_at: "desc" },
                      take: 5,
                    });
                    matchingRecipient =
                      candidates.find((c: any) => {
                        const gen = (c.generated_subject || "").toLowerCase().trim();
                        return gen && (gen.includes(cleanSubj) || cleanSubj.includes(gen));
                      }) || candidates[0];
                  }
                }

                if (matchingRecipient) {
                  // Check if this is an automated Out of Office reply
                  if (isAutoReplyMessage(subject, bodyText)) {
                    await db.email_messages.create({
                      data: {
                        user_id: matchingRecipient.user_id,
                        recipient_id: matchingRecipient.id,
                        email_account_id: account.id,
                        direction: "in",
                        kind: "auto_reply",
                        message_id: resolvedMessageId || `autoreply_${Date.now()}`,
                        in_reply_to: resolvedInReplyTo || null,
                        subject,
                        snippet: bodyText.slice(0, 150),
                        status: "received",
                        reply_category: "out_of_office",
                        reply_category_source: "rule",
                        sent_at: envelope.date || parsed.date || new Date(),
                      },
                    });
                    autoRepliesFound++;
                    logger.info(
                      { email: fromAddress, campaignId: matchingRecipient.campaign_id },
                      "Detected out-of-office auto-reply, followups maintained"
                    );
                    continue;
                  }

                  // 4. Genuine human reply: STOP-ON-REPLY GUARANTEE + safe AI classification
                  if (matchingRecipient.status !== "replied") {
                    const handled = await recordHumanReplyAndClassify({
                      recipient: matchingRecipient,
                      accountId: account.id,
                      messageId: resolvedMessageId || `reply_${Date.now()}`,
                      inReplyTo: resolvedInReplyTo,
                      subject,
                      bodyText,
                      sentAt: envelope.date || parsed.date || new Date(),
                    });

                    if (handled.recorded) {
                      repliesFound++;
                      logger.info(
                        {
                          email: fromAddress,
                          campaignId: matchingRecipient.campaign_id,
                          accountId: account.id,
                          category: handled.category,
                        },
                        "Detected human reply from recipient, stop-on-reply activated"
                      );
                    }
                  }
                }
              } catch {
                // Ignore single message parse error
              }
            }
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
            imap_check_status: "ok",
            imap_checked_at: pollSucceededAt,
            imap_check_error: null,
            ...(shouldClearLastError ? { last_error: null } : {}),
          },
        });
      })(),
      options.perAccountTimeoutMs,
      `IMAP poll timeout after ${Math.round(options.perAccountTimeoutMs / 1000)}s`
    );
  } catch (err: unknown) {
    const errDetails = extractImapErrorDetails(err);
    const clientErr = getLastError();
    const code =
      errDetails.code !== "IMAP_ERROR" ? errDetails.code : clientErr?.code || "IMAP_ERROR";
    const message = errDetails.message || clientErr?.message || "Unknown IMAP error";

    if (/timeout/i.test(message) || code === "ETIMEDOUT") {
      timedOutOrSocketErrored = true;
    }

    logger.warn(
      {
        accountId: account.id,
        host: hostForLog,
        code,
        err: message,
      },
      "Error polling IMAP inbox"
    );

    const errorAt = options.now.toISOString();
    const isAuthError =
      code === "EAUTH" ||
      /EAUTH|AUTHENTICATIONFAILED|Invalid credentials|BadCredentials/i.test(message);

    const shortError = isAuthError
      ? `IMAP authorization failed (${code}) at ${errorAt}: ${message}`.slice(0, 240)
      : `IMAP poll error (${code}) at ${errorAt}: ${message}`.slice(0, 240);

    await db.email_accounts
      .update({
        where: { id: account.id },
        data: {
          ...(isAuthError ? { status: "needs_attention" } : {}),
          last_error: shortError,
          imap_check_status: "error",
          imap_checked_at: options.now,
          imap_check_error: shortError,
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

  const perAccountTimeoutMs = options.perAccountTimeoutMs ?? 75_000;
  const concurrency = Math.max(1, Math.min(options.concurrency ?? 3, accountsWithImap.length));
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
