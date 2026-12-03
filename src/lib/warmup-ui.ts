export interface WarmupUiAccountLike {
  id: string;
  provider?: string | null;
  status: string;
  imap_host?: string | null;
  has_imap_password?: boolean;
  reply_inbox_account_id?: string | null;
  reply_inbox?: {
    id?: string;
    from_email?: string;
    imap_check_status?: string | null;
    imap_checked_at?: string | Date | null;
    imap_check_error?: string | null;
    last_polled_at?: string | Date | null;
  } | null;
  has_reply_detection?: boolean;
  reply_detection_reason?: string | null;
  last_polled_at?: string | Date | null;
  last_error?: string | null;
  imap_check_status?: string | null;
  imap_checked_at?: string | Date | null;
  imap_check_error?: string | null;
  warmup_enabled?: boolean | null;
  warmup_day?: number | null;
  warmup_start_limit?: number | null;
  warmup_daily_increment?: number | null;
  warmup_max_limit?: number | null;
}

/**
 * Computes today's warm-up volume target for a mailbox based on its ramp config.
 */
export function getWarmupDailyTarget(acc: WarmupUiAccountLike): number {
  const day = Math.max(1, Number(acc.warmup_day) || 1);
  const start = Math.max(1, Number(acc.warmup_start_limit) || 10);
  const inc = Math.max(1, Number(acc.warmup_daily_increment) || 5);
  const max = Math.max(start, Number(acc.warmup_max_limit) || 50);
  return Math.min(max, start + (day - 1) * inc);
}

/**
 * Returns a concise pill label for an inbox's warm-up state.
 */
export function getWarmupStatusPillLabel(acc: WarmupUiAccountLike): string {
  if (!acc.warmup_enabled) return "Warm-up Off";
  const target = getWarmupDailyTarget(acc);
  return `Warming ${target}/day`;
}

/**
 * Builds a deterministic React effect key so warm-up summaries refresh
 * whenever any account's status or warmup_enabled changes.
 */
export function getWarmupStateKey(accounts: WarmupUiAccountLike[]): string {
  return accounts
    .map((a) => `${a.id}:${a.status}:${Boolean(a.warmup_enabled)}`)
    .join("|");
}

/**
 * Returns active accounts that currently have warm-up disabled.
 */
export function getActiveAccountsWithWarmupOff<T extends WarmupUiAccountLike>(accounts: T[]): T[] {
  return accounts.filter((a) => a.status === "active" && !a.warmup_enabled);
}

function formatCheckTimestamp(value?: string | Date | null): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function truncateShortReason(reason: string, maxLen = 52): string {
  const clean = reason.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

/**
 * Returns clear capability badge text and tooltip explanation for reply detection
 * derived strictly from persisted IMAP check & poll status (never green without a successful check).
 */
export function getReplyCapabilityInfo(acc: WarmupUiAccountLike): {
  capable: boolean;
  state: "working" | "reconnect" | "error" | "unchecked";
  variant: "success" | "warning" | "danger";
  badgeLabel: string;
  tooltipTitle: string;
  tooltipContent: string;
} {
  const reason = acc.reply_detection_reason || "";
  if (acc.provider === "gmail_api" || reason === "Reconnect with App Password") {
    return {
      capable: false,
      state: "reconnect",
      variant: "warning",
      badgeLabel: "Reconnect with App Password",
      tooltipTitle: "Reconnect Required",
      tooltipContent:
        "This legacy Google OAuth mailbox is paused. Reconnect with an App Password over SMTP and IMAP to resume sending and reply detection.",
    };
  }

  const effectiveCheckStatus =
    acc.imap_check_status ?? acc.reply_inbox?.imap_check_status ?? null;
  const rawCheckError =
    acc.imap_check_error || acc.reply_inbox?.imap_check_error || null;
  const effectiveError =
    rawCheckError ||
    acc.last_error ||
    (effectiveCheckStatus === "error" ? reason : null) ||
    null;

  const isImapErr = Boolean(
    effectiveCheckStatus === "error" ||
      rawCheckError ||
      (acc.last_error &&
        /^imap\b|imap.*(failed|authorization|authentication|error|poll|rejected|timeout)|authentication failed|account status/i.test(
          acc.last_error
        ))
  );

  if (effectiveCheckStatus === "error" || (acc.status && acc.status !== "active") || isImapErr) {
    const fullReason =
      effectiveError ||
      (acc.status && acc.status !== "active"
        ? `Account status is ${acc.status}`
        : "IMAP check failed");
    return {
      capable: false,
      state: "error",
      variant: "danger",
      badgeLabel: `Error: ${truncateShortReason(fullReason)}`,
      tooltipTitle: "Reply Detection Error",
      tooltipContent: fullReason,
    };
  }

  if (effectiveCheckStatus === "ok" && acc.has_reply_detection !== false) {
    const lastPolled = acc.last_polled_at ?? acc.reply_inbox?.last_polled_at ?? null;
    const lastChecked = acc.imap_checked_at ?? acc.reply_inbox?.imap_checked_at ?? null;
    const formattedPoll = formatCheckTimestamp(lastPolled);
    const formattedCheck = formatCheckTimestamp(lastChecked);

    const badgeLabel = formattedPoll
      ? `Working · Last polled ${formattedPoll}`
      : formattedCheck
        ? `Working · Checked ${formattedCheck}`
        : "Working";

    return {
      capable: true,
      state: "working",
      variant: "success",
      badgeLabel,
      tooltipTitle: "Reply Detection Working",
      tooltipContent: formattedPoll
        ? `IMAP reply-detection check passed and inbox was last polled on ${formattedPoll}.`
        : "IMAP connection check passed. Waiting for the next reply-poller run.",
    };
  }

  const hasImapConfigured = Boolean(
    (acc.imap_host && acc.has_imap_password) || acc.reply_inbox_account_id || acc.reply_inbox
  );

  return {
    capable: false,
    state: "unchecked",
    variant: "warning",
    badgeLabel: hasImapConfigured
      ? "IMAP not checked yet"
      : "Reply detection unavailable (IMAP not configured)",
    tooltipTitle: hasImapConfigured ? "IMAP Check Required" : "IMAP Required for Replies",
    tooltipContent: hasImapConfigured
      ? "No successful IMAP reply-detection check has been recorded yet. Click Test in Email Accounts to verify."
      : reason ||
        "Warm-up replies and stop-on-reply need IMAP on this inbox. Connect via App Password + IMAP or link an IMAP reply inbox.",
  };
}
