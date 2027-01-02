import { ImapFlow } from "imapflow";
import { logger } from "@/server/logger";

export interface SafeImapClientOptions {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  accountId?: string;
  connectionTimeout?: number;
  greetingTimeout?: number;
  socketTimeout?: number;
  tls?: { rejectUnauthorized?: boolean; servername?: string };
  onClientError?: (err: { message: string; code?: string }) => void;
}

export interface SafeImapClientHandle {
  client: ImapFlow;
  getLastError: () => { message: string; code?: string } | null;
}

/**
 * Extracts a safe, credential-free error code and message from an unknown IMAP error.
 */
export function extractImapErrorDetails(err: unknown): { code: string; message: string } {
  const anyErr = err as {
    code?: unknown;
    responseStatus?: unknown;
    responseText?: unknown;
    authenticationFailed?: unknown;
    message?: unknown;
    cause?: unknown;
  } | null;
  const causeErr = anyErr?.cause as { code?: unknown; message?: unknown } | undefined;

  const rawCode =
    (anyErr?.authenticationFailed ? "AUTHENTICATIONFAILED" : "") ||
    (typeof anyErr?.code === "string" && anyErr.code.trim()) ||
    (typeof anyErr?.responseStatus === "string" && anyErr.responseStatus.trim()) ||
    (typeof causeErr?.code === "string" && causeErr.code.trim()) ||
    "IMAP_ERROR";

  const baseMessage = err instanceof Error ? err.message : String(err || "Unknown IMAP error");
  const extraDetail =
    typeof anyErr?.responseText === "string" && anyErr.responseText.trim()
      ? anyErr.responseText.trim()
      : typeof causeErr?.message === "string" && causeErr.message.trim()
        ? causeErr.message.trim()
        : "";
  const combined =
    extraDetail && !baseMessage.includes(extraDetail)
      ? `${baseMessage}: ${extraDetail}`
      : baseMessage;

  const cleanMessage = combined.replace(/\s+/g, " ").trim().slice(0, 180) || "Unknown IMAP error";
  return { code: rawCode, message: cleanMessage };
}

/**
 * Attaches an 'error' listener immediately so Node EventEmitter never throws an
 * unhandled 'error' event (e.g. ImapFlow TLSSocket ETIMEOUT) and crashes the process.
 */
export function attachImapErrorListener(
  client: { on?: (event: string, listener: (...args: any[]) => void) => unknown },
  context: { accountId?: string; host: string; onError?: (info: { message: string; code?: string }) => void }
): () => { message: string; code?: string } | null {
  let lastError: { message: string; code?: string } | null = null;

  if (typeof client.on === "function") {
    client.on("error", (err: unknown) => {
      const details = extractImapErrorDetails(err);
      lastError = details;
      logger.warn(
        {
          accountId: context.accountId,
          host: context.host,
          code: details.code,
          err: details.message,
        },
        "IMAP client socket/connection error event"
      );
      context.onError?.(details);
    });
  }

  return () => lastError;
}

/**
 * Creates an ImapFlow instance with explicit timeouts and an immediate 'error' listener
 * attached before connect() can be called. Never logs credentials.
 */
export function createSafeImapClient(opts: SafeImapClientOptions): SafeImapClientHandle {
  const host = opts.host.trim();
  const port = Number(opts.port) || 993;
  const client = new ImapFlow({
    host,
    port,
    secure: opts.secure,
    auth: {
      user: opts.user.trim(),
      pass: opts.pass,
    },
    logger: false,
    connectionTimeout: opts.connectionTimeout ?? 10_000,
    greetingTimeout: opts.greetingTimeout ?? 7_000,
    socketTimeout: opts.socketTimeout ?? 30_000,
    tls: {
      servername: host,
      ...(opts.tls || {}),
    },
  });

  const getLastError = attachImapErrorListener(client as unknown as { on?: (...args: any[]) => unknown }, {
    accountId: opts.accountId,
    host: opts.host,
    onError: opts.onClientError,
  });

  return { client, getLastError };
}

/**
 * Runs a promise with a strict timeout, always clearing the timer in finally.
 */
export async function runWithTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  timeoutMessage: string
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(timeoutMessage)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Gracefully logs out an IMAP client with a short timeout; if logout hangs or fails
 * (or forceClose is set after a timeout/socket error), destroys the socket via close().
 */
export async function safeCloseImapClient(
  client: { logout?: () => Promise<unknown>; close?: () => void } | null | undefined,
  opts: { forceClose?: boolean; logoutTimeoutMs?: number } = {}
): Promise<void> {
  if (!client) return;

  if (opts.forceClose) {
    try {
      client.close?.();
    } catch {}
    return;
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (typeof client.logout === "function") {
      await Promise.race([
        client.logout(),
        new Promise<void>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("IMAP logout timeout")),
            opts.logoutTimeoutMs ?? 3000
          );
        }),
      ]);
    }
  } catch {
    try {
      client.close?.();
    } catch {}
  } finally {
    if (timer) clearTimeout(timer);
    try {
      client.close?.();
    } catch {}
  }
}
