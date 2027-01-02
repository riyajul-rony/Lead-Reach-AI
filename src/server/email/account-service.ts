import nodemailer from "nodemailer";
import { effectiveDailyLimit, normalizeMailboxPlanType } from "@/lib/mailbox-daily-limit";
import { MAILBOX_TEST_TIMEOUT_MS, redactCredentialSecrets } from "@/lib/mailbox-test";
import {
  normalizeMailboxPassword,
  resolveImapSecurity,
  resolveSmtpSecurity,
} from "@/lib/mailbox-transport";
import { db } from "@/server/db";
import { encrypt, decrypt } from "@/server/crypto";
import { logger } from "@/server/logger";
import {
  createSafeImapClient,
  extractImapErrorDetails,
  runWithTimeout,
  safeCloseImapClient,
} from "@/server/email/imap-client";
import { checkDomainDnsHealth } from "@/server/email/dns-checker";
import { normalizeAccountPlanType } from "@/server/email/adaptive-limit-config";
import { runAccountProfileDetection } from "@/server/email/account-profile-detector";
import {
  computeEffectiveAdaptiveLimit,
  getAccountAdaptiveLimitSummary,
} from "@/server/email/adaptive-limit-service";
import { getUtcDayStart } from "@/server/email/daily-capacity";
import {
  canUseFollowUps,
  formatFollowUpReplyDetectionError,
  getCampaignFollowUpBlockStatus,
  isImapErrorMessage,
  isLegacyOAuthMailbox,
  type CampaignFollowUpBlockStatus,
  type FollowUpCapabilityResult,
} from "@/lib/followup-guard";

export {
  canUseFollowUps,
  formatFollowUpReplyDetectionError,
  getCampaignFollowUpBlockStatus,
  isImapErrorMessage,
  isLegacyOAuthMailbox,
  type CampaignFollowUpBlockStatus,
  type FollowUpCapabilityResult,
};

/**
 * Derive IMAP host/port/security from SMTP host.
 * Rules: smtp. → imap., smtppro. → imappro., else prefix imap. to domain.
 * Always port 993 SSL.
 */
export function deriveImapFromSmtp(smtpHost: string): {
  host: string;
  port: number;
  security: "ssl";
} {
  const h = smtpHost.trim().toLowerCase();
  let imapHost: string;
  if (h.startsWith("smtppro.")) {
    imapHost = h.replace(/^smtppro\./, "imappro.");
  } else if (h.startsWith("smtp.")) {
    imapHost = h.replace(/^smtp\./, "imap.");
  } else {
    // For hosts like mail.example.com, just use the same host for IMAP
    imapHost = h;
  }
  return { host: imapHost, port: 993, security: "ssl" };
}

export interface SmtpConfig {
  host: string;
  port: number;
  security?: "ssl" | "tls" | "starttls" | "none";
  username?: string;
  password?: string;
}

export interface ImapConfig {
  host: string;
  port: number;
  security?: "ssl" | "tls" | "starttls" | "none";
  username: string;
  password?: string;
}

export interface ImapCheckResultInput {
  ok: boolean;
  error?: string | null;
  checkedAt?: Date;
}

export interface CreateEmailAccountInput {
  label: string;
  from_name?: string;
  senderName?: string;
  from_email: string;
  reply_to?: string;
  reply_inbox_account_id?: string;
  signature?: string;
  smtp_host?: string;
  smtp_port?: number;
  smtp_security?: string;
  smtp_username?: string;
  smtp_password?: string;
  imap_host?: string;
  imap_port?: number;
  imap_security?: string;
  imap_username?: string;
  imap_password?: string;
  imap_check_result?: ImapCheckResultInput;
  hourly_limit?: number;
  daily_limit?: number;
  gap_seconds?: number;
  min_gap_seconds?: number;
  max_gap_seconds?: number;
  timezone?: string;
  warmup_enabled?: boolean;
  warmup_day?: number;
  warmup_start_limit?: number;
  warmup_daily_increment?: number;
  warmup_max_limit?: number;
  workspace_tier?: "trial" | "paid";
  account_type?: string;
  user_daily_limit?: number | null;
}

/**
 * Calculates the dynamic effective daily sending limit via the Phase 6 adaptive engine.
 */
export function getEffectiveAccountDailyLimit(account: {
  daily_limit?: number | null;
  from_email?: string | null;
  account_type?: string | null;
  workspace_tier?: string | null;
  detected_age_days?: number | null;
  ramp_started_at?: Date | string | null;
  start_limit_snapshot?: number | null;
  healthy_weeks_completed?: number | null;
  user_daily_limit?: number | null;
  admin_daily_limit_override?: number | null;
  warmup_enabled?: boolean | null;
  warmup_day?: number | null;
  warmup_start_limit?: number | null;
  warmup_daily_increment?: number | null;
  warmup_max_limit?: number | null;
}): number {
  return effectiveDailyLimit(account);
}

export const OUTREACH_POLLER_RECENT_WINDOW_MS = 15 * 60 * 1000;

export interface OutreachPollerStatus {
  connectedInboxesCount: number;
  activeInboxesCount: number;
  recentlyPolledCount: number;
  pollerRunning: boolean;
  lastPolledAt: string | null;
}

/**
 * Computes whether the IMAP reply poller is actively running based on real per-mailbox
 * `last_polled_at` timestamps (poller runs every 5m; recent threshold = 15m).
 */
export function computeOutreachPollerStatus(
  accounts: Array<{
    status?: string | null;
    provider?: string | null;
    last_polled_at?: Date | string | null;
  }>,
  now: Date = new Date()
): OutreachPollerStatus {
  const nowMs = now.getTime();
  let activeInboxesCount = 0;
  let recentlyPolledCount = 0;
  let latestPollMs: number | null = null;

  for (const acc of accounts) {
    if (acc.status === "active" && acc.provider !== "gmail_api") {
      activeInboxesCount++;
    }
    if (acc.last_polled_at) {
      const ms = new Date(acc.last_polled_at).getTime();
      if (Number.isFinite(ms)) {
        if (latestPollMs === null || ms > latestPollMs) {
          latestPollMs = ms;
        }
        const ageMs = nowMs - ms;
        if (ageMs >= -60_000 && ageMs <= OUTREACH_POLLER_RECENT_WINDOW_MS) {
          recentlyPolledCount++;
        }
      }
    }
  }

  return {
    connectedInboxesCount: accounts.length,
    activeInboxesCount,
    recentlyPolledCount,
    pollerRunning: recentlyPolledCount > 0,
    lastPolledAt: latestPollMs !== null ? new Date(latestPollMs).toISOString() : null,
  };
}

/**
 * Builds the DB update payload for persisting an IMAP reply-detection check result.
 */
export function buildImapCheckUpdate(
  result: ImapCheckResultInput,
  existing?: { last_error?: string | null; imap_check_error?: string | null }
): {
  imap_check_status: "ok" | "error";
  imap_checked_at: Date;
  imap_check_error: string | null;
  consecutive_imap_failures?: number;
  last_error?: string | null;
} {
  const checkedAt = result.checkedAt ?? new Date();
  if (result.ok) {
    const shouldClearLastError =
      isImapErrorMessage(existing?.last_error) ||
      Boolean(existing?.imap_check_error && existing?.last_error === existing.imap_check_error);
    return {
      imap_check_status: "ok",
      imap_checked_at: checkedAt,
      imap_check_error: null,
      consecutive_imap_failures: 0,
      ...(shouldClearLastError ? { last_error: null } : {}),
    };
  }
  const shortError = (result.error || "IMAP connection failed").trim().slice(0, 240);
  return {
    imap_check_status: "error",
    imap_checked_at: checkedAt,
    imap_check_error: shortError,
    last_error: shortError,
  };
}

/**
 * Persists an IMAP reply-detection check result on an existing mailbox.
 */
export async function recordEmailAccountImapCheck(
  userId: string,
  accountId: string,
  result: ImapCheckResultInput
) {
  const existing = await db.email_accounts.findFirst({
    where: { id: accountId, user_id: userId },
  });
  if (!existing) {
    throw new Error("Email account not found");
  }
  const updateData = buildImapCheckUpdate(result, existing);
  const updated = await db.email_accounts.update({
    where: { id: accountId },
    data: updateData,
  });
  return sanitizeAccount(updated);
}

/**
 * Validates whether an email account has operational reply detection.
 * Delegates to the shared `canUseFollowUps` check so all layers enforce the same rule.
 */
export function accountHasWorkingReplyDetection(account: {
  provider: string;
  from_email?: string | null;
  imap_host?: string | null;
  imap_password_enc?: string | null;
  has_imap_password?: boolean;
  oauth_scopes?: string[] | null;
  reply_inbox_account_id?: string | null;
  reply_inbox?: any;
  status?: string | null;
  last_error?: string | null;
  imap_check_status?: string | null;
  imap_check_error?: string | null;
}): { capable: boolean; reason?: string } {
  const check = canUseFollowUps(account);
  if (!check.allowed) {
    return {
      capable: false,
      reason: check.reason,
    };
  }
  return { capable: true };
}

/**
 * Nightly maintenance task: Increments warmup_day by 1 for accounts with warmup_enabled = true.
 * - Idempotent: Skips accounts already incremented on the same calendar day (UTC).
 * - Capped: Capped at the day where calculated limit reaches warmup_max_limit.
 */
export async function incrementWarmupDayForActiveAccounts(now: Date = new Date()): Promise<{
  checked: number;
  incremented: number;
  capped: number;
  skippedAlreadyIncremented: number;
}> {
  const activeWarmupAccounts = await db.email_accounts.findMany({
    where: {
      status: "active",
      warmup_enabled: true,
    },
    select: {
      id: true,
      from_email: true,
      warmup_day: true,
      warmup_start_limit: true,
      warmup_daily_increment: true,
      warmup_max_limit: true,
      warmup_last_incremented_at: true,
    },
  });

  let incremented = 0;
  let capped = 0;
  let skippedAlreadyIncremented = 0;
  const todayDateStr = now.toISOString().slice(0, 10);

  for (const account of activeWarmupAccounts) {
    const lastIncStr = account.warmup_last_incremented_at
      ? new Date(account.warmup_last_incremented_at).toISOString().slice(0, 10)
      : null;

    if (lastIncStr === todayDateStr) {
      skippedAlreadyIncremented++;
      continue;
    }

    const currentDay = Math.max(1, account.warmup_day || 1);
    const start = Math.max(1, account.warmup_start_limit || 10);
    const inc = Math.max(1, account.warmup_daily_increment || 5);
    const max = Math.max(start, account.warmup_max_limit || 50);

    // Calculate maximum days needed to reach max limit
    const maxDays = Math.max(1, Math.ceil((max - start) / inc) + 1);

    if (currentDay >= maxDays) {
      capped++;
      await db.email_accounts.update({
        where: { id: account.id },
        data: {
          warmup_last_incremented_at: now,
        },
      });
      continue;
    }

    const nextDay = currentDay + 1;
    await db.email_accounts.update({
      where: { id: account.id },
      data: {
        warmup_day: nextDay,
        warmup_last_incremented_at: now,
      },
    });
    incremented++;
  }

  logger.info(
    {
      checked: activeWarmupAccounts.length,
      incremented,
      capped,
      skippedAlreadyIncremented,
    },
    "Nightly warmup day increment task completed"
  );

  return {
    checked: activeWarmupAccounts.length,
    incremented,
    capped,
    skippedAlreadyIncremented,
  };
}

function formatSmtpError(err: any, host: string = "", secret?: string): string {
  const msg = redactCredentialSecrets(err?.message || String(err), [secret]);
  const code = err?.code || "";
  const responseCode = err?.responseCode || 0;
  const h = (host || "").toLowerCase();
  const lowerMsg = msg.toLowerCase();

  const isAuth =
    code === "EAUTH" ||
    responseCode === 535 ||
    lowerMsg.includes("badcredentials") ||
    lowerMsg.includes("username and password not accepted") ||
    lowerMsg.includes("authentication failed") ||
    lowerMsg.includes("invalid credentials");

  if (isAuth) {
    if (h.includes("zoho")) {
      return "Zoho authentication failed: Please use an App-Specific Password (generated from Zoho Account Security if 2FA is active) and ensure the correct Region (.com, .in, .eu) is selected.";
    }
    if (h.includes("office365") || h.includes("outlook")) {
      return "Microsoft 365 / Outlook authentication failed: Ensure 'Authenticated SMTP' is enabled in Microsoft 365 Admin Center for this mailbox, or generate an App Password.";
    }
    if (h.includes("gmail") || h.includes("google")) {
      return "Google / Gmail authentication failed: You MUST use a 16-character App Password (not your primary password) with 2-Step Verification enabled.";
    }
    return "Authentication failed: Please verify your email username and password or generate an app-specific password.";
  }

  if (code === "ENOTFOUND") {
    return `SMTP server address "${host || "host"}" could not be resolved. Please verify the host.`;
  }
  if (
    code === "ETIMEDOUT" ||
    code === "ECONNREFUSED" ||
    code === "ESOCKETTIMEDOUT" ||
    lowerMsg.includes("timeout")
  ) {
    return "SMTP connection timed out or was refused. Check port (465 for SSL, 587 for TLS) and security settings.";
  }
  return msg;
}

function formatImapError(err: any, host: string = "", secret?: string): string {
  const msg = redactCredentialSecrets(err?.message || String(err), [secret]);
  const code = err?.code || "";
  const h = (host || "").toLowerCase();
  const lowerMsg = msg.toLowerCase();

  const isAuth =
    code === "EAUTH" ||
    lowerMsg.includes("authenticationfailed") ||
    lowerMsg.includes("invalid credentials") ||
    lowerMsg.includes("login failed") ||
    lowerMsg.includes("bad credentials");

  if (isAuth) {
    if (h.includes("zoho")) {
      return "Zoho IMAP authentication failed: Verify your App-Specific Password and ensure IMAP Access is turned ON in Zoho Mail Settings > Mail Accounts > IMAP Access.";
    }
    if (h.includes("office365") || h.includes("outlook")) {
      return "Microsoft 365 / Outlook IMAP authentication failed: Verify IMAP is enabled in Microsoft 365 Admin Center and check your credentials.";
    }
    if (h.includes("gmail") || h.includes("google")) {
      return "Google / Gmail IMAP authentication failed: Verify your 16-character App Password and ensure IMAP is enabled in Gmail Settings.";
    }
    return "IMAP authentication failed: Verify your username and password or app-specific password.";
  }

  if (lowerMsg.includes("command failed") || lowerMsg.includes("no [authenticationfailed]")) {
    if (h.includes("zoho")) {
      return "Zoho rejected IMAP access. Please check Zoho Mail Settings > Mail Accounts and confirm the 'IMAP Access' checkbox is checked, and use an App-Specific Password.";
    }
    if (h.includes("office365") || h.includes("outlook")) {
      return "Outlook rejected IMAP login. Confirm IMAP is enabled in your mailbox settings.";
    }
    if (h.includes("gmail") || h.includes("google")) {
      return "Gmail rejected IMAP login. Verify 2-Step Verification and 16-character App Password.";
    }
    return "IMAP server rejected the login command. Please check if IMAP access is enabled for this mailbox.";
  }

  if (code === "ENOTFOUND") {
    return `IMAP server address "${host || "host"}" could not be resolved. Please verify the host.`;
  }
  if (code === "ETIMEDOUT" || code === "ECONNREFUSED" || lowerMsg.includes("timeout")) {
    return "IMAP connection timed out. Verify port (usually 993 for SSL) and firewall settings.";
  }
  return msg;
}

/**
 * Live test of SMTP connection and authentication handshake.
 * Strict 7s timeout to prevent hanging on slow servers.
 */
export async function testSmtpConnection(
  config: SmtpConfig
): Promise<{ ok: boolean; message?: string; error?: string }> {
  if (!config.host) {
    return { ok: false, error: "SMTP host is required." };
  }

  const resolvedSmtp = resolveSmtpSecurity(config.port, config.security);
  const host = config.host.trim();
  const port = Number(config.port) || (resolvedSmtp.secure ? 465 : 587);
  const password = normalizeMailboxPassword(config.password, host || config.username);

  const transporter = nodemailer.createTransport({
    host,
    port,
    secure: resolvedSmtp.secure,
    ...(resolvedSmtp.requireTLS ? { requireTLS: true } : {}),
    auth:
      config.username && password
        ? {
            user: config.username.trim(),
            pass: password,
          }
        : undefined,
    tls: {
      servername: host,
      rejectUnauthorized: false,
    },
    connectionTimeout: 7000,
    greetingTimeout: 5000,
    socketTimeout: 8000,
  });

  try {
    await runWithTimeout(
      transporter.verify(),
      MAILBOX_TEST_TIMEOUT_MS,
      "SMTP connection test timeout"
    );
    transporter.close();
    return { ok: true, message: "SMTP connection & authentication successful!" };
  } catch (err: any) {
    try {
      transporter.close();
    } catch {}
    const friendlyError = formatSmtpError(err, config.host, config.password);
    logger.warn({ host: config.host, port: config.port, err: friendlyError }, "SMTP verify failed");
    return { ok: false, error: friendlyError };
  }
}

/**
 * Live test of IMAP connection and INBOX handshake.
 * Strict 7s timeout.
 */
export async function testImapConnection(
  config: ImapConfig
): Promise<{ ok: boolean; message?: string; error?: string }> {
  if (!config.host) {
    return { ok: false, error: "IMAP host is required." };
  }

  if (!config.username || !config.password) {
    return { ok: false, error: "IMAP username and password are required." };
  }

  const host = config.host.trim();
  const port = Number(config.port) || 993;
  const resolvedImap = resolveImapSecurity(port, config.security);
  const password = normalizeMailboxPassword(config.password, host || config.username);

  const { client, getLastError } = createSafeImapClient({
    host,
    port,
    secure: resolvedImap.secure,
    user: config.username,
    pass: password,
    connectionTimeout: 10_000,
    greetingTimeout: 7_000,
    socketTimeout: 15_000,
    tls: {
      servername: host,
      rejectUnauthorized: false,
    },
  });

  let timedOutOrSocketErrored = false;

  try {
    await runWithTimeout(
      (async () => {
        await client.connect();
        const lock = await client.getMailboxLock("INBOX");
        try {
          lock.release();
        } catch {}
      })(),
      15_000,
      "IMAP connection test timeout"
    );
    return { ok: true, message: "IMAP connection & INBOX access successful!" };
  } catch (err: any) {
    const errDetails = extractImapErrorDetails(err);
    if (/timeout/i.test(errDetails.message) || errDetails.code === "ETIMEDOUT") {
      timedOutOrSocketErrored = true;
    }
    const friendlyError = formatImapError(err, config.host, config.password);
    logger.warn(
      { host: config.host, port: config.port, code: errDetails.code, err: friendlyError },
      "IMAP verify failed"
    );
    return { ok: false, error: friendlyError };
  } finally {
    await safeCloseImapClient(client, {
      forceClose: timedOutOrSocketErrored || Boolean(getLastError()),
    });
  }
}

/**
 * Create a new sender email account with AES-256 encrypted passwords.
 * Hard rate limit cap enforced at 25/hr as per spec 5.6.
 */
export async function createEmailAccount(userId: string, input: CreateEmailAccountInput) {
  const hourlyCap = Math.min(Math.max(input.hourly_limit ?? 25, 1), 25);
  const dailyCap = Math.min(Math.max(input.daily_limit ?? 150, 1), 500);

  const smtpPortNum = input.smtp_port ? Number(input.smtp_port) : null;
  const resolvedSmtp = resolveSmtpSecurity(smtpPortNum, input.smtp_security);
  const imapPortNum = input.imap_port ? Number(input.imap_port) : 993;
  const resolvedImap = resolveImapSecurity(imapPortNum, input.imap_security);

  const cleanSmtpPass = normalizeMailboxPassword(
    input.smtp_password,
    input.smtp_host || input.from_email
  );
  const smtpPassEnc = cleanSmtpPass ? encrypt(cleanSmtpPass) : null;
  const rawImapPass = input.imap_password || input.smtp_password;
  const cleanImapPass = normalizeMailboxPassword(
    rawImapPass,
    input.imap_host || input.smtp_host || input.from_email
  );
  const imapPassEnc = cleanImapPass ? encrypt(cleanImapPass) : null;
  const imapUser = input.imap_username || input.smtp_username;

  const domain = input.from_email.split("@")[1] || "";
  let dnsHealth = { spf: "unknown", dkim: "unknown", dmarc: "unknown" };

  if (domain && process.env.NODE_ENV !== "test" && !process.env.VITEST) {
    try {
      const check = await Promise.race([
        checkDomainDnsHealth(domain),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 1200)),
      ]);
      if (check) {
        dnsHealth = {
          spf: check.spf.status,
          dkim: "unknown",
          dmarc: check.dmarc.status,
        };
      }
    } catch {}
  }

  const initialPlanType = normalizeAccountPlanType(
    input.account_type,
    input.from_email,
    input.workspace_tier
  );

  const trimmedReplyInboxId = input.reply_inbox_account_id?.trim() || null;
  if (trimmedReplyInboxId) {
    const ownedReplyInbox = await db.email_accounts.findFirst({
      where: { id: trimmedReplyInboxId, user_id: userId },
      select: { id: true },
    });
    if (!ownedReplyInbox) {
      throw new Error("Selected reply inbox account not found");
    }
  }

  const created = await db.email_accounts.create({
    data: {
      user_id: userId,
      provider: "smtp",
      label: input.label.trim(),
      from_name: (input.senderName ?? input.from_name)?.trim() || null,
      from_email: input.from_email.toLowerCase().trim(),
      account_type: initialPlanType,
      workspace_tier:
        initialPlanType === "free_gmail"
          ? null
          : input.workspace_tier === "paid"
            ? "paid"
            : "trial",
      user_daily_limit:
        input.user_daily_limit !== undefined && input.user_daily_limit !== null
          ? Math.max(5, Math.floor(Number(input.user_daily_limit)))
          : null,
      reply_to: input.reply_to?.toLowerCase().trim() || null,
      reply_inbox_account_id: trimmedReplyInboxId,
      signature: input.signature?.trim() || null,
      smtp_host: input.smtp_host ? input.smtp_host.trim() : null,
      smtp_port: smtpPortNum,
      smtp_security: resolvedSmtp.security,
      smtp_username: input.smtp_username ? input.smtp_username.trim() : null,
      smtp_password_enc: smtpPassEnc,
      imap_host: input.imap_host ? input.imap_host.trim() : null,
      imap_port: imapPortNum,
      imap_security: resolvedImap.security,
      imap_username: imapUser?.trim() || null,
      imap_password_enc: imapPassEnc,
      hourly_limit: hourlyCap,
      daily_limit: dailyCap,
      gap_seconds: Math.max(Number(input.min_gap_seconds) || Number(input.gap_seconds) || 120, 30),
      min_gap_seconds: Math.max(Number(input.min_gap_seconds) || Number(input.gap_seconds) || 120, 30),
      max_gap_seconds: Math.max(Number(input.max_gap_seconds) || 300, Math.max(Number(input.min_gap_seconds) || 120, 30)),
      timezone: input.timezone || "UTC",
      warmup_enabled: Boolean(input.warmup_enabled),
      warmup_day: Math.max(Number(input.warmup_day) || 1, 1),
      warmup_start_limit: Math.max(Number(input.warmup_start_limit) || 10, 1),
      warmup_daily_increment: Math.max(Number(input.warmup_daily_increment) || 5, 1),
      warmup_max_limit: Math.min(Number(input.warmup_max_limit) || 50, 500),
      dns_spf_status: dnsHealth.spf,
      dns_dmarc_status: dnsHealth.dmarc,
      dns_checked_at: new Date(),
      status: "active",
      ...(input.imap_check_result
        ? buildImapCheckUpdate(input.imap_check_result)
        : {
            imap_check_status: null,
            imap_checked_at: null,
            imap_check_error: null,
          }),
    },
  });

  if (process.env.NODE_ENV !== "test" && !process.env.VITEST) {
    try {
      const detected = await runAccountProfileDetection(created.id, { force: true });
      return sanitizeAccount(detected.account || created);
    } catch {}
  }

  return sanitizeAccount(created);
}

/**
 * Update settings for an existing sender email account.
 */
export async function updateEmailAccount(
  userId: string,
  accountId: string,
  updates: Partial<CreateEmailAccountInput> & { status?: string; provider?: "smtp" }
) {
  const existing = await db.email_accounts.findFirst({
    where: { id: accountId, user_id: userId },
  });

  if (!existing) {
    throw new Error("Email account not found");
  }

  if ((updates as any).provider === "gmail_api") {
    throw new Error(
      "Google OAuth mailbox connections are no longer supported. Connect with an App Password over SMTP and IMAP."
    );
  }

  const dataPayload: any = {};
  if (updates.label !== undefined) dataPayload.label = updates.label.trim();
  const nextSenderName =
    updates.senderName !== undefined ? updates.senderName : updates.from_name;
  if (nextSenderName !== undefined) {
    dataPayload.from_name = nextSenderName ? nextSenderName.trim() : null;
  }
  if (updates.reply_to !== undefined) dataPayload.reply_to = updates.reply_to ? updates.reply_to.toLowerCase().trim() : null;
  if (updates.reply_inbox_account_id !== undefined) {
    const trimmedReplyInboxId = updates.reply_inbox_account_id
      ? updates.reply_inbox_account_id.trim()
      : null;
    if (trimmedReplyInboxId) {
      const ownedReplyInbox = await db.email_accounts.findFirst({
        where: { id: trimmedReplyInboxId, user_id: userId },
        select: { id: true },
      });
      if (!ownedReplyInbox) {
        throw new Error("Selected reply inbox account not found");
      }
    }
    dataPayload.reply_inbox_account_id = trimmedReplyInboxId;
  }
  if (updates.signature !== undefined) dataPayload.signature = updates.signature;
  if (updates.smtp_host !== undefined) dataPayload.smtp_host = updates.smtp_host ? updates.smtp_host.trim() : null;
  if (updates.smtp_port !== undefined) dataPayload.smtp_port = updates.smtp_port ? Number(updates.smtp_port) : null;
  if (updates.smtp_security !== undefined) dataPayload.smtp_security = updates.smtp_security || "tls";
  if (updates.smtp_username !== undefined) dataPayload.smtp_username = updates.smtp_username ? updates.smtp_username.trim() : null;
  if (updates.imap_host !== undefined) dataPayload.imap_host = updates.imap_host ? updates.imap_host.trim() : null;
  if (updates.imap_port !== undefined) dataPayload.imap_port = updates.imap_port ? Number(updates.imap_port) : null;
  if (updates.imap_security !== undefined) dataPayload.imap_security = updates.imap_security || "ssl";
  if (updates.imap_username !== undefined) dataPayload.imap_username = updates.imap_username ? updates.imap_username.trim() : null;
  const isReconnectingLegacyOAuth =
    existing.provider === "gmail_api" &&
    Boolean(updates.smtp_host || existing.smtp_host) &&
    Boolean(updates.smtp_password);
  if (updates.provider === "smtp" || (updates.smtp_host && updates.smtp_password) || isReconnectingLegacyOAuth) {
    dataPayload.provider = "smtp";
    if (existing.provider === "gmail_api") {
      dataPayload.oauth_access_token_enc = null;
      dataPayload.oauth_refresh_token_enc = null;
      dataPayload.oauth_expires_at = null;
      dataPayload.oauth_scopes = [];
      dataPayload.last_error = null;
      if (updates.status === undefined) {
        dataPayload.status = "active";
      }
    }
  }
  if (updates.hourly_limit !== undefined) {
    dataPayload.hourly_limit = Math.min(Math.max(Number(updates.hourly_limit), 1), 25);
  }
  if (updates.daily_limit !== undefined) {
    dataPayload.daily_limit = Math.min(Math.max(Number(updates.daily_limit), 1), 500);
  }
  if (updates.gap_seconds !== undefined) {
    dataPayload.gap_seconds = Math.max(Number(updates.gap_seconds) || 120, 30);
  }
  if (updates.min_gap_seconds !== undefined) {
    dataPayload.min_gap_seconds = Math.max(Number(updates.min_gap_seconds) || 180, 30);
    if (!updates.gap_seconds) {
      dataPayload.gap_seconds = dataPayload.min_gap_seconds;
    }
  }
  if (updates.max_gap_seconds !== undefined) {
    dataPayload.max_gap_seconds = Math.max(
      Number(updates.max_gap_seconds) || 420,
      dataPayload.min_gap_seconds || 30
    );
  }
  if (updates.timezone !== undefined) dataPayload.timezone = updates.timezone;
  if (updates.warmup_enabled !== undefined) dataPayload.warmup_enabled = Boolean(updates.warmup_enabled);
  if (updates.warmup_day !== undefined) dataPayload.warmup_day = Math.max(Number(updates.warmup_day) || 1, 1);
  if (updates.warmup_start_limit !== undefined) dataPayload.warmup_start_limit = Number(updates.warmup_start_limit);
  if (updates.warmup_daily_increment !== undefined) dataPayload.warmup_daily_increment = Number(updates.warmup_daily_increment);
  if (updates.warmup_max_limit !== undefined) dataPayload.warmup_max_limit = Number(updates.warmup_max_limit);
  if (updates.status !== undefined) {
    if (
      updates.status === "active" &&
      existing.provider === "gmail_api" &&
      dataPayload.provider !== "smtp"
    ) {
      throw new Error("Reconnect with App Password before activating this mailbox.");
    }
    dataPayload.status = updates.status;
    if (
      updates.status === "active" &&
      (existing.status === "paused_deliverability" || existing.status === "needs_attention")
    ) {
      dataPayload.consecutive_smtp_auth_failures = 0;
      dataPayload.deliverability_pause_reason = null;
      dataPayload.deliverability_paused_at = null;
      dataPayload.last_error = null;
      if (existing.health_status === "paused") {
        dataPayload.health_status = "holding";
      }
    }
  }

  if (updates.workspace_tier === "trial" || updates.workspace_tier === "paid") {
    const emailDomain = (existing.from_email || "").split("@")[1]?.toLowerCase().trim() || "";
    if (emailDomain !== "gmail.com" && emailDomain !== "googlemail.com") {
      dataPayload.workspace_tier = updates.workspace_tier;
      dataPayload.account_type =
        updates.workspace_tier === "paid" ? "workspace_paid" : "workspace_trial";
    }
  }

  if (updates.user_daily_limit !== undefined) {
    if (updates.user_daily_limit === null || (updates.user_daily_limit as unknown) === "") {
      dataPayload.user_daily_limit = null;
    } else {
      const parsedUserLimit = Math.floor(Number(updates.user_daily_limit));
      if (!Number.isFinite(parsedUserLimit) || parsedUserLimit < 5) {
        throw new Error("Daily send limit cannot be below 5.");
      }
      const nextAccountState = {
        ...existing,
        ...dataPayload,
        user_daily_limit: null,
      };
      const maxAdaptiveAllowed = effectiveDailyLimit(nextAccountState, {
        applySafetyOfficialCap: false,
      });
      const planType = normalizeMailboxPlanType(
        nextAccountState.account_type,
        nextAccountState.from_email,
        nextAccountState.workspace_tier
      );
      if (planType === "free_gmail" && parsedUserLimit > 50) {
        throw new Error("Free Gmail mailboxes have a hard daily limit of 50/day.");
      }
      if (parsedUserLimit > maxAdaptiveAllowed) {
        throw new Error(
          `You can set a lower daily limit, but never higher than the adaptive limit of ${maxAdaptiveAllowed}.`
        );
      }
      dataPayload.user_daily_limit = parsedUserLimit;
      if (updates.daily_limit === undefined) {
        dataPayload.daily_limit = parsedUserLimit;
      }
    }
  }

  if (updates.smtp_password) {
    const cleanSmtpPass = normalizeMailboxPassword(
      updates.smtp_password,
      dataPayload.smtp_host || existing.smtp_host || existing.from_email
    );
    dataPayload.smtp_password_enc = encrypt(cleanSmtpPass);
  }
  if (updates.imap_password) {
    const cleanImapPass = normalizeMailboxPassword(
      updates.imap_password,
      dataPayload.imap_host || existing.imap_host || existing.from_email
    );
    dataPayload.imap_password_enc = encrypt(cleanImapPass);
  } else if (isReconnectingLegacyOAuth && updates.smtp_password && !existing.imap_password_enc) {
    const cleanSmtpPass = normalizeMailboxPassword(
      updates.smtp_password,
      dataPayload.imap_host || existing.imap_host || existing.from_email
    );
    dataPayload.imap_password_enc = encrypt(cleanSmtpPass);
  }
  if (dataPayload.smtp_port !== undefined || dataPayload.smtp_security !== undefined) {
    const effectiveSmtpPort = dataPayload.smtp_port ?? existing.smtp_port ?? 587;
    const effectiveSmtpSecurity = dataPayload.smtp_security ?? existing.smtp_security;
    dataPayload.smtp_security = resolveSmtpSecurity(effectiveSmtpPort, effectiveSmtpSecurity).security;
  }
  if (dataPayload.imap_port !== undefined || dataPayload.imap_security !== undefined) {
    const effectiveImapPort = dataPayload.imap_port ?? existing.imap_port ?? 993;
    const effectiveImapSecurity = dataPayload.imap_security ?? existing.imap_security;
    dataPayload.imap_security = resolveImapSecurity(effectiveImapPort, effectiveImapSecurity).security;
  }
  if (isReconnectingLegacyOAuth && !dataPayload.imap_host && !existing.imap_host && (updates.smtp_host || existing.smtp_host)) {
    const derived = deriveImapFromSmtp(updates.smtp_host || existing.smtp_host);
    dataPayload.imap_host = derived.host;
    dataPayload.imap_port = derived.port;
    dataPayload.imap_security = derived.security;
  }

  const imapConfigChanged =
    updates.imap_host !== undefined ||
    updates.imap_port !== undefined ||
    updates.imap_security !== undefined ||
    updates.imap_username !== undefined ||
    updates.imap_password !== undefined;

  if (updates.imap_check_result) {
    Object.assign(dataPayload, buildImapCheckUpdate(updates.imap_check_result, existing));
  } else if (imapConfigChanged || isReconnectingLegacyOAuth) {
    dataPayload.imap_check_status = null;
    dataPayload.imap_checked_at = null;
    dataPayload.imap_check_error = null;
  }

  const updated = await db.email_accounts.update({
    where: { id: accountId },
    data: dataPayload,
  });

  return sanitizeAccount(updated);
}

/**
 * List all email accounts for a user with live usage and warmup stats.
 */
export async function listEmailAccounts(userId: string) {
  const accounts = await db.email_accounts.findMany({
    where: { user_id: userId },
    orderBy: { created_at: "desc" },
  });

  const now = new Date();
  const oneHourAgo = new Date(now.getTime() - 60 * 60 * 1000);
  const utcDayStart = getUtcDayStart(now);
  const accountMap = new Map<string, any>(accounts.map((a: any) => [a.id, a]));

  return Promise.all(
    accounts.map(async (acc: any) => {
      let sentLastHour = 0;
      let sentToday = 0;
      let warmupToday = 0;
      try {
        if (db.email_messages?.count) {
          sentLastHour = await db.email_messages.count({
            where: {
              email_account_id: acc.id,
              direction: "out",
              sent_at: { gte: oneHourAgo },
              status: "sent",
            },
          });
          sentToday = await db.email_messages.count({
            where: {
              email_account_id: acc.id,
              direction: "out",
              sent_at: { gte: utcDayStart },
              status: "sent",
            },
          });
        }
        if (db.warmup_logs?.findMany) {
          const wLogs = await db.warmup_logs.findMany({
            where: {
              from_account_id: acc.id,
              status: { in: ["sent", "replied"] },
              sent_at: { gte: utcDayStart },
            },
            select: { id: true },
          });
          warmupToday = wLogs.length;
        }
      } catch {}

      const adaptive = await getAccountAdaptiveLimitSummary(
        acc,
        { campaignSentToday: sentToday, warmupSentToday: warmupToday },
        now
      );
      const linkedInbox = acc.reply_inbox_account_id ? accountMap.get(acc.reply_inbox_account_id) : null;

      return {
        ...sanitizeAccount(acc),
        reply_inbox: linkedInbox
          ? {
              id: linkedInbox.id,
              label: linkedInbox.label,
              from_email: linkedInbox.from_email,
              imap_check_status: linkedInbox.imap_check_status ?? null,
              imap_checked_at: linkedInbox.imap_checked_at ?? null,
              imap_check_error: linkedInbox.imap_check_error ?? null,
              last_polled_at: linkedInbox.last_polled_at ?? null,
            }
          : null,
        effective_daily_limit: adaptive.effectiveDailyLimit,
        remainingToday: adaptive.remainingToday,
        sentLastHour,
        sentToday,
        warmupToday,
        adaptive_limit: adaptive,
      };
    })
  );
}

/**
 * Delete an email account.
 * First disables warm-up/status so any in-flight warm-up tick or reply poller immediately stops
 * using this mailbox, cleans up any warm-up logs, and then deletes the account row.
 */
export async function deleteEmailAccount(userId: string, accountId: string) {
  await db.email_accounts.updateMany({
    where: { id: accountId, user_id: userId },
    data: {
      status: "disabled",
      warmup_enabled: false,
    },
  });

  if (db.warmup_logs?.deleteMany) {
    await db.warmup_logs
      .deleteMany({
        where: {
          OR: [{ from_account_id: accountId }, { to_account_id: accountId }],
        },
      })
      .catch(() => null);
  }

  await db.email_accounts.delete({
    where: { id: accountId, user_id: userId },
  });
  return { ok: true };
}

/**
 * Decrypt account passwords for internal sending/worker use.
 */
export async function getDecryptedAccountCredentials(accountId: string) {
  const account = await db.email_accounts.findUnique({
    where: { id: accountId },
  });
  if (!account) return null;

  return {
    ...account,
    smtp_password: account.smtp_password_enc
      ? normalizeMailboxPassword(
          decrypt(account.smtp_password_enc),
          account.smtp_host || account.from_email
        )
      : "",
    imap_password: account.imap_password_enc
      ? normalizeMailboxPassword(
          decrypt(account.imap_password_enc),
          account.imap_host || account.from_email
        )
      : "",
    oauth_access_token: account.oauth_access_token_enc ? decrypt(account.oauth_access_token_enc) : "",
    oauth_refresh_token: account.oauth_refresh_token_enc ? decrypt(account.oauth_refresh_token_enc) : "",
  };
}

export function sanitizeAccount(acc: any) {
  const {
    smtp_password_enc,
    imap_password_enc,
    oauth_access_token_enc,
    oauth_refresh_token_enc,
    ...rest
  } = acc;
  const followUpCheck = canUseFollowUps(acc);
  const needsReconnect = isLegacyOAuthMailbox(acc);
  return {
    ...rest,
    last_imap_uidvalidity:
      rest.last_imap_uidvalidity === null || rest.last_imap_uidvalidity === undefined
        ? null
        : typeof rest.last_imap_uidvalidity === "bigint"
          ? rest.last_imap_uidvalidity.toString()
          : String(rest.last_imap_uidvalidity),
    last_polled_at: rest.last_polled_at ?? null,
    last_error: rest.last_error ?? null,
    imap_check_status: rest.imap_check_status ?? null,
    imap_checked_at: rest.imap_checked_at ?? null,
    imap_check_error: rest.imap_check_error ?? null,
    senderName: rest.from_name ?? null,
    has_smtp_password: Boolean(smtp_password_enc),
    has_imap_password: Boolean(imap_password_enc),
    has_oauth_token: Boolean(oauth_access_token_enc || oauth_refresh_token_enc),
    needs_app_password_reconnect: needsReconnect,
    has_reply_detection: followUpCheck.allowed,
    reply_detection_reason: followUpCheck.reason,
    followup_blocked_error: followUpCheck.errorMessage,
  };
}
