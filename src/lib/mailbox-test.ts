export const MAILBOX_TEST_TIMEOUT_MS = 15_000;

export interface SingleProtocolCheckResult {
  ok: boolean;
  message?: string;
  error?: string;
  timedOut?: boolean;
}

export interface MailboxCheckDetail {
  ok: boolean;
  title: string;
  detail: string;
}

export interface MailboxTestBannerState {
  status: "testing" | "done";
  ok: boolean;
  summary: string;
  smtp?: MailboxCheckDetail;
  imap?: MailboxCheckDetail;
}

/**
 * Redacts raw credential values, App Passwords, and SASL AUTH tokens
 * so secrets never leak into logs or user-facing error banners.
 */
export function redactCredentialSecrets(
  rawMessage?: string | null,
  secrets: Array<string | null | undefined> = []
): string {
  if (!rawMessage) return "";
  let cleaned = String(rawMessage);

  for (const secret of secrets) {
    if (typeof secret === "string" && secret.trim().length >= 3) {
      const trimmed = secret.trim();
      cleaned = cleaned.split(trimmed).join("[REDACTED]");
      const compact = trimmed.replace(/\s+/g, "");
      if (compact.length >= 4 && compact !== trimmed) {
        cleaned = cleaned.split(compact).join("[REDACTED]");
      }
    }
  }

  cleaned = cleaned
    .replace(/\b(AUTH\s+(?:PLAIN|LOGIN|XOAUTH2)\s+)[A-Za-z0-9+/=._-]+/gi, "$1[REDACTED]")
    .replace(/\b((?:app_?password|smtp_?password|imap_?password|password|pass|token|secret)\s*[:=]\s*)[^\s,;]+/gi, "$1[REDACTED]");

  return cleaned;
}

export function formatFriendlyMailboxError(
  rawError?: string,
  host: string = "",
  protocol: "smtp" | "imap" = "smtp"
): string {
  const safeRaw = redactCredentialSecrets(rawError);
  if (!safeRaw) {
    return `${protocol.toUpperCase()} check failed. Verify host, port, and App Password.`;
  }

  const lower = safeRaw.toLowerCase();
  const h = host.toLowerCase();

  if (lower.includes("timed out") || lower.includes("timeout") || lower.includes("etimedout")) {
    return `${protocol.toUpperCase()} check timed out after 15 seconds. Verify server host, port, and firewall settings.`;
  }

  const isAuth =
    lower.includes("eauth") ||
    lower.includes("535") ||
    lower.includes("username and password not accepted") ||
    lower.includes("authentication failed") ||
    lower.includes("invalid credentials") ||
    lower.includes("login failed") ||
    lower.includes("command failed") ||
    lower.includes("authenticationfailed");

  if (isAuth) {
    if (h.includes("zoho")) {
      return `Zoho ${protocol.toUpperCase()} rejected credentials. Use an App-Specific Password and ensure IMAP Access is enabled in Zoho Mail Settings.`;
    }
    if (h.includes("office365") || h.includes("outlook")) {
      return `Microsoft 365 ${protocol.toUpperCase()} rejected login. Verify Authenticated SMTP / IMAP access and use an App Password if MFA is enabled.`;
    }
    if (h.includes("gmail") || h.includes("google")) {
      return `Gmail ${protocol.toUpperCase()} rejected your credentials. Ensure 2-Step Verification is enabled and enter your 16-character App Password.`;
    }
    return `${protocol.toUpperCase()} authentication failed. Check username and password or App Password.`;
  }

  if (lower.includes("enotfound")) {
    return `${protocol.toUpperCase()} server host${host ? ` "${host}"` : ""} could not be resolved.`;
  }

  if (lower.includes("econnrefused")) {
    return `${protocol.toUpperCase()} connection was refused. Verify port and SSL/TLS security mode.`;
  }

  return safeRaw;
}

export async function runCheckWithTimeout(
  fn: () => Promise<SingleProtocolCheckResult>,
  label: string,
  timeoutMs: number = MAILBOX_TEST_TIMEOUT_MS
): Promise<SingleProtocolCheckResult> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race<SingleProtocolCheckResult>([
      fn().catch((err: any) => ({
        ok: false,
        error: redactCredentialSecrets(err?.message || `${label} check failed`),
      })),
      new Promise<SingleProtocolCheckResult>((resolve) => {
        timer = setTimeout(() => {
          resolve({
            ok: false,
            timedOut: true,
            error: `${label} timed out after ${Math.round(timeoutMs / 1000)} seconds`,
          });
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function buildMailboxTestLoadingState(): MailboxTestBannerState {
  return {
    status: "testing",
    ok: true,
    summary: "Running SMTP login and IMAP reply-detection checks (no email sent)...",
  };
}

export function buildMailboxTestBannerFromResponse(params: {
  okResponse: boolean;
  json?: {
    error?: string;
    data?: {
      allOk?: boolean;
      smtp?: SingleProtocolCheckResult;
      imap?: SingleProtocolCheckResult;
    };
  } | null;
  smtpHost?: string | null;
  imapHost?: string | null;
  networkError?: string | null;
  timedOut?: boolean;
}): MailboxTestBannerState {
  if (params.timedOut) {
    const msg = `Connection test timed out after ${Math.round(MAILBOX_TEST_TIMEOUT_MS / 1000)} seconds. Check server host, ports, and firewall rules.`;
    return {
      status: "done",
      ok: false,
      summary: msg,
      smtp: { ok: false, title: "SMTP Login", detail: msg },
      imap: { ok: false, title: "IMAP Reply Check", detail: msg },
    };
  }

  if (params.networkError) {
    const safeErr = redactCredentialSecrets(params.networkError) || "Network request failed";
    return {
      status: "done",
      ok: false,
      summary: `Test request failed: ${safeErr}`,
    };
  }

  const data = params.json?.data;
  if (!params.okResponse || !data) {
    const errText =
      redactCredentialSecrets(params.json?.error) ||
      "Unable to verify mailbox connection.";
    return {
      status: "done",
      ok: false,
      summary: errText,
    };
  }

  const smtpOk = Boolean(data.smtp?.ok);
  const imapOk = Boolean(data.imap?.ok);
  const allOk = Boolean(data.allOk ?? (smtpOk && imapOk));

  const smtpDetail = smtpOk
    ? data.smtp?.message || "SMTP login verified"
    : formatFriendlyMailboxError(data.smtp?.error, params.smtpHost || "", "smtp");

  const imapDetail = imapOk
    ? data.imap?.message || "IMAP INBOX reply-detection ready"
    : formatFriendlyMailboxError(data.imap?.error, params.imapHost || "", "imap");

  let summary = "SMTP login and IMAP reply-detection checks passed (no email sent).";
  if (!smtpOk && !imapOk) {
    summary = "Both SMTP login and IMAP reply-detection checks failed.";
  } else if (!smtpOk) {
    summary = "SMTP login failed, while IMAP reply-detection succeeded.";
  } else if (!imapOk) {
    summary = "SMTP login succeeded, but IMAP reply-detection check failed.";
  }

  return {
    status: "done",
    ok: allOk,
    summary,
    smtp: {
      ok: smtpOk,
      title: "SMTP Login",
      detail: smtpDetail,
    },
    imap: {
      ok: imapOk,
      title: "IMAP Reply Check",
      detail: imapDetail,
    },
  };
}
