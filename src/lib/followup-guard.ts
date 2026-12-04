export interface FollowUpMailboxLike {
  id?: string;
  from_email?: string | null;
  provider?: string | null;
  status?: string | null;
  last_error?: string | null;
  imap_check_status?: string | null;
  imap_check_error?: string | null;
  reply_inbox?: {
    provider?: string | null;
    status?: string | null;
    last_error?: string | null;
    imap_check_status?: string | null;
    imap_check_error?: string | null;
  } | null;
}

export interface FollowUpCapabilityResult {
  allowed: boolean;
  reason?: string;
  errorMessage?: string;
}

export interface CampaignFollowUpBlockStatus {
  blocked: boolean;
  reason: string | null;
  errorMessage: string | null;
  blockedAccounts: Array<{ id: string; from_email: string; reason: string }>;
}

const IMAP_ERROR_PATTERN = /^imap\b|imap.*(failed|authorization|authentication|error)/i;

export function isImapErrorMessage(error?: string | null): boolean {
  return Boolean(error && IMAP_ERROR_PATTERN.test(error));
}

export function isLegacyOAuthMailbox(account: { provider?: string | null }): boolean {
  return account?.provider === "gmail_api";
}

/**
 * Single shared user-facing error message when follow-ups are blocked due to
 * missing or failing IMAP reply detection.
 */
export function formatFollowUpReplyDetectionError(
  accountEmail?: string | null,
  reason?: string | null
): string {
  const mailboxLabel = accountEmail ? `sender account (${accountEmail})` : "sender account";
  const detail = (reason || "IMAP reply-detection check has not succeeded yet.").trim();
  return `Cannot use follow-up steps: ${mailboxLabel} does not support reply detection (${detail}). Fix the IMAP connection in Email Accounts and run Test to enable follow-ups and stop-on-reply.`;
}

/**
 * Shared guard determining whether a mailbox can safely run follow-up steps.
 * Follow-ups are allowed ONLY if the mailbox's last IMAP reply-detection check
 * succeeded (`imap_check_status === "ok"`).
 */
export function canUseFollowUps(
  mailbox: FollowUpMailboxLike | null | undefined
): FollowUpCapabilityResult {
  if (!mailbox) {
    const reason = "No sender mailbox assigned.";
    return {
      allowed: false,
      reason,
      errorMessage: formatFollowUpReplyDetectionError(null, reason),
    };
  }

  if (isLegacyOAuthMailbox(mailbox)) {
    const reason = "Reconnect with App Password";
    return {
      allowed: false,
      reason,
      errorMessage: formatFollowUpReplyDetectionError(mailbox.from_email, reason),
    };
  }

  if (mailbox.status && mailbox.status !== "active") {
    const reason = `Account status is '${mailbox.status}'. Reply polling is paused until credentials are fixed.`;
    return {
      allowed: false,
      reason,
      errorMessage: formatFollowUpReplyDetectionError(mailbox.from_email, reason),
    };
  }

  const effectiveTarget =
    mailbox.reply_inbox && mailbox.imap_check_status !== "ok"
      ? mailbox.reply_inbox
      : mailbox;

  if (effectiveTarget.status && effectiveTarget.status !== "active") {
    const reason = `Reply inbox status is '${effectiveTarget.status}'.`;
    return {
      allowed: false,
      reason,
      errorMessage: formatFollowUpReplyDetectionError(mailbox.from_email, reason),
    };
  }

  if (effectiveTarget.imap_check_status === "error") {
    const reason =
      effectiveTarget.imap_check_error ||
      effectiveTarget.last_error ||
      "IMAP reply-detection check failed.";
    return {
      allowed: false,
      reason,
      errorMessage: formatFollowUpReplyDetectionError(mailbox.from_email, reason),
    };
  }

  if (isImapErrorMessage(effectiveTarget.last_error)) {
    const reason = effectiveTarget.last_error || "IMAP connection error detected.";
    return {
      allowed: false,
      reason,
      errorMessage: formatFollowUpReplyDetectionError(mailbox.from_email, reason),
    };
  }

  if (effectiveTarget.imap_check_status !== "ok") {
    const reason =
      effectiveTarget.imap_check_error || "IMAP reply-detection check has not succeeded yet.";
    return {
      allowed: false,
      reason,
      errorMessage: formatFollowUpReplyDetectionError(mailbox.from_email, reason),
    };
  }

  return { allowed: true };
}

/**
 * Computes whether a campaign's follow-up steps are blocked based on its sender mailboxes'
 * IMAP reply-detection check status (never deletes saved steps; clears automatically when fixed).
 */
export function getCampaignFollowUpBlockStatus(
  mailboxes: FollowUpMailboxLike[],
  stepsCount: number
): CampaignFollowUpBlockStatus {
  if (stepsCount <= 0) {
    return {
      blocked: false,
      reason: null,
      errorMessage: null,
      blockedAccounts: [],
    };
  }

  if (!mailboxes || mailboxes.length === 0) {
    const reason = "No sender mailbox assigned.";
    return {
      blocked: true,
      reason,
      errorMessage: formatFollowUpReplyDetectionError(null, reason),
      blockedAccounts: [],
    };
  }

  const blockedAccounts: Array<{ id: string; from_email: string; reason: string }> = [];
  let firstErrorMessage: string | null = null;
  let firstReason: string | null = null;

  for (const mailbox of mailboxes) {
    const check = canUseFollowUps(mailbox);
    if (!check.allowed) {
      const r = check.reason || "IMAP reply-detection check failed.";
      blockedAccounts.push({
        id: mailbox.id || "",
        from_email: mailbox.from_email || "unknown",
        reason: r,
      });
      if (!firstErrorMessage) {
        firstErrorMessage =
          check.errorMessage || formatFollowUpReplyDetectionError(mailbox.from_email, r);
        firstReason = r;
      }
    }
  }

  return {
    blocked: blockedAccounts.length > 0,
    reason: firstReason,
    errorMessage: firstErrorMessage,
    blockedAccounts,
  };
}
