import { simpleParser } from "mailparser";
import { convert as htmlToText } from "html-to-text";
import { db } from "@/server/db";
import { logger } from "@/server/logger";
import { getDecryptedAccountCredentials } from "@/server/email/account-service";
import {
  attachImapErrorListener,
  createSafeImapClient,
  extractImapErrorDetails,
  runWithTimeout,
  safeCloseImapClient,
} from "@/server/email/imap-client";
import {
  buildPreviewSnippet,
  normalizeRfcMessageId,
  parseMessageIdTokens,
  sanitizeInboundEmailHtml,
} from "@/server/email/inbox-content";

export type ImapClientFactory = (config: {
  accountId: string;
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
}) => any;

export function extractPlainTextFromMailparser(parsed: any): string {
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

export function extractSanitizedHtmlFromMailparser(parsed: any): string | null {
  const rawHtml = typeof parsed?.html === "string" ? parsed.html.trim() : "";
  if (!rawHtml) return null;
  const sanitized = sanitizeInboundEmailHtml(rawHtml);
  return sanitized || null;
}

export function extractReferencesHeader(parsed: any): string | null {
  const tokens = parseMessageIdTokens([
    parsed?.references,
    typeof parsed?.headers?.get === "function" ? parsed.headers.get("references") : undefined,
  ]);
  return tokens.length > 0 ? tokens.join(" ") : null;
}

async function openImapForAccount(
  account: any,
  createClient?: ImapClientFactory
): Promise<{
  client: any;
  getLastError: () => { message: string; code?: string } | null;
  isErrored: () => boolean;
}> {
  const creds = await getDecryptedAccountCredentials(account.id);
  if (!creds || !creds.imap_host) {
    throw new Error("Mailbox IMAP credentials are not configured");
  }

  const port = creds.imap_port || 993;
  const secure = creds.imap_security === "ssl" || port === 993;
  const user = creds.imap_username || account.from_email;
  const pass = creds.imap_password;
  if (!pass) {
    throw new Error("Mailbox IMAP password is missing");
  }

  let errored = false;
  if (createClient) {
    const client = createClient({
      accountId: account.id,
      host: creds.imap_host,
      port,
      secure,
      user,
      pass,
    });
    const getLastError = attachImapErrorListener(client, {
      accountId: account.id,
      host: creds.imap_host,
      onError: () => {
        errored = true;
      },
    });
    return { client, getLastError, isErrored: () => errored };
  }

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
      errored = true;
    },
  });
  return {
    client: safe.client,
    getLastError: safe.getLastError,
    isErrored: () => errored || Boolean(safe.getLastError()),
  };
}

/**
 * Resolves the Sent folder path on an open IMAP client via specialUse (\Sent) or common names.
 */
export async function findImapSentMailboxPath(client: any): Promise<string | null> {
  try {
    if (typeof client.list === "function") {
      const mailboxes = await client.list();
      if (Array.isArray(mailboxes)) {
        const specialSent = mailboxes.find(
          (m: any) =>
            m?.specialUse === "\\Sent" ||
            (Array.isArray(m?.flags) && m.flags.includes("\\Sent")) ||
            (m?.flags instanceof Set && m.flags.has("\\Sent"))
        );
        if (specialSent?.path) return String(specialSent.path);

        const byName = mailboxes.find((m: any) =>
          /^(?:sent|sent items|sent messages|\[gmail\]\/sent mail|inbox\.sent)$/i.test(
            String(m?.path || m?.name || "")
          )
        );
        if (byName?.path) return String(byName.path);
      }
    }
  } catch {}

  for (const candidate of ["Sent", "[Gmail]/Sent Mail", "Sent Items", "INBOX.Sent", "Sent Messages"]) {
    try {
      if (typeof client.status === "function") {
        await client.status(candidate, { messages: true });
        return candidate;
      }
    } catch {}
  }

  return null;
}

async function fetchMessageSourceByMessageIdInFolder(
  client: any,
  folderPath: string,
  messageId: string
): Promise<{ source: Buffer | string; uid?: number } | null> {
  const normalized = normalizeRfcMessageId(messageId);
  const bare = normalized ? normalized.replace(/^<|>$/g, "") : messageId.replace(/^<|>$/g, "").trim();
  if (!bare) return null;

  const lock = await client.getMailboxLock(folderPath);
  try {
    const searchCandidates = normalized ? [normalized, bare] : [bare];
    for (const queryId of searchCandidates) {
      let uids: number[] = [];
      if (typeof client.search === "function") {
        const res = await client.search({ header: { "message-id": queryId } }, { uid: true });
        if (Array.isArray(res)) uids = res;
      }
      if (uids.length > 0) {
        const targetUid = uids[uids.length - 1];
        for await (const msg of client.fetch(String(targetUid), { source: true, uid: true }, { uid: true })) {
          if (msg?.source) {
            return { source: msg.source, uid: msg.uid };
          }
        }
      }
    }
    return null;
  } finally {
    try {
      lock?.release?.();
    } catch {}
  }
}

/**
 * Checks whether a specific Message-ID exists in the mailbox's IMAP Sent folder.
 * Used to confirm stale "sending" replies before marking them sent or failed (never auto-resending).
 */
export async function verifyMessageIdInSentFolder(
  account: any,
  messageId: string,
  options: { timeoutMs?: number; createClient?: ImapClientFactory } = {}
): Promise<{ confirmed: boolean; folder?: string | null; error?: string }> {
  if (!account || account.provider === "gmail_api" || !account.imap_host) {
    return { confirmed: false, error: "Mailbox IMAP is not connected or configured" };
  }

  let client: any = null;
  let isErrored = () => false;
  const timeoutMs = options.timeoutMs ?? 20_000;

  try {
    const opened = await openImapForAccount(account, options.createClient);
    client = opened.client;
    isErrored = opened.isErrored;

    return await runWithTimeout(
      (async () => {
        await client.connect();
        const sentPath = await findImapSentMailboxPath(client);
        if (!sentPath) {
          return { confirmed: false, folder: null, error: "Sent folder not found on mailbox" };
        }
        const found = await fetchMessageSourceByMessageIdInFolder(client, sentPath, messageId);
        return {
          confirmed: Boolean(found),
          folder: sentPath,
          ...(found ? {} : { error: `Message-ID ${messageId} not found in ${sentPath}` }),
        };
      })(),
      timeoutMs,
      "Sent folder verification timed out"
    );
  } catch (err: unknown) {
    const details = extractImapErrorDetails(err);
    return { confirmed: false, error: details.message };
  } finally {
    await safeCloseImapClient(client, { forceClose: isErrored() });
  }
}

/**
 * Backfills full message bodies (body_text, sanitized body_html, references) from IMAP Inbox & Sent
 * for existing email_messages that only have snippets. Any unfound message stays null ("preview only").
 */
export async function backfillThreadBodiesFromImap(params: {
  userId: string;
  messageIds?: string[];
  limit?: number;
  timeoutMs?: number;
  createClient?: ImapClientFactory;
}): Promise<{ checked: number; updated: number; notFound: number }> {
  const whereClause: any = {
    user_id: params.userId,
    body_text: null,
    body_html: null,
  };
  if (params.messageIds && params.messageIds.length > 0) {
    whereClause.id = { in: params.messageIds };
  }

  const missingMessages = await db.email_messages.findMany({
    where: whereClause,
    take: params.limit ?? 50,
    orderBy: { sent_at: "desc" },
  });

  if (!missingMessages || missingMessages.length === 0) {
    return { checked: 0, updated: 0, notFound: 0 };
  }

  const byAccount = new Map<string, any[]>();
  for (const msg of missingMessages) {
    if (!msg.email_account_id || !msg.message_id) continue;
    const list = byAccount.get(msg.email_account_id) || [];
    list.push(msg);
    byAccount.set(msg.email_account_id, list);
  }

  let updated = 0;
  let notFound = 0;

  for (const [accountId, msgs] of byAccount.entries()) {
    const account = await db.email_accounts.findFirst({
      where: { id: accountId, user_id: params.userId },
    });
    if (!account || account.status !== "active" || account.provider === "gmail_api" || !account.imap_host) {
      notFound += msgs.length;
      continue;
    }

    let client: any = null;
    let isErrored = () => false;

    try {
      const opened = await openImapForAccount(account, params.createClient);
      client = opened.client;
      isErrored = opened.isErrored;

      await runWithTimeout(
        (async () => {
          await client.connect();
          const sentPath = await findImapSentMailboxPath(client);

          for (const msg of msgs) {
            const foldersToSearch =
              msg.direction === "out"
                ? [sentPath, "INBOX"].filter((f): f is string => Boolean(f))
                : ["INBOX", sentPath].filter((f): f is string => Boolean(f));

            let matchedRaw: { source: Buffer | string; uid?: number } | null = null;
            for (const folder of foldersToSearch) {
              try {
                matchedRaw = await fetchMessageSourceByMessageIdInFolder(client, folder, msg.message_id);
                if (matchedRaw) break;
              } catch {}
            }

            if (!matchedRaw) {
              notFound++;
              continue;
            }

            const parsed = await (simpleParser as any)(matchedRaw.source);
            const bodyText = extractPlainTextFromMailparser(parsed);
            const bodyHtml = extractSanitizedHtmlFromMailparser(parsed);
            const references = extractReferencesHeader(parsed);

            if (!bodyText && !bodyHtml) {
              notFound++;
              continue;
            }

            const snippet = bodyText ? buildPreviewSnippet(bodyText, 150) : msg.snippet;

            await db.email_messages.update({
              where: { id: msg.id },
              data: {
                body_text: bodyText || null,
                body_html: bodyHtml,
                ...(references && !msg.references ? { references } : {}),
                ...(snippet ? { snippet } : {}),
                ...(matchedRaw.uid ? { imap_uid: matchedRaw.uid } : {}),
              },
            });
            updated++;
          }
        })(),
        params.timeoutMs ?? 30_000,
        "IMAP body backfill timed out"
      );
    } catch (err: unknown) {
      logger.warn(
        { accountId, err: extractImapErrorDetails(err).message },
        "IMAP body backfill failed for account"
      );
      notFound += msgs.length;
    } finally {
      await safeCloseImapClient(client, { forceClose: isErrored() });
    }
  }

  return { checked: missingMessages.length, updated, notFound };
}
