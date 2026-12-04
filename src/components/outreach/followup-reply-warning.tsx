"use client";

import React from "react";
import Link from "next/link";
import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { CampaignFollowUpBlockStatus } from "@/lib/followup-guard";

export interface FollowupReplyWarningProps {
  blockStatus: CampaignFollowUpBlockStatus;
  onChooseAnotherMailbox?: () => void;
  reconnectHref?: string;
  onTurnOffFollowups?: () => void;
  variant?: "warning" | "blocking";
  testId?: string;
}

/**
 * Shared inline warning shown when follow-up steps exist on a campaign whose
 * selected mailbox lacks working IMAP reply detection.
 */
export function FollowupReplyWarning({
  blockStatus,
  onChooseAnotherMailbox,
  reconnectHref = "/app/email-accounts",
  onTurnOffFollowups,
  variant = "warning",
  testId,
}: FollowupReplyWarningProps) {
  if (!blockStatus.blocked) return null;

  const isBlocking = variant === "blocking";
  const boxClass = isBlocking
    ? "border-rose-500/40 bg-rose-500/10 text-rose-900 dark:text-rose-200"
    : "border-amber-500/40 bg-amber-500/10 text-amber-900 dark:text-amber-200";
  const iconClass = isBlocking
    ? "text-rose-600 dark:text-rose-400"
    : "text-amber-600 dark:text-amber-400";
  const titleClass = isBlocking
    ? "text-rose-800 dark:text-rose-300"
    : "text-amber-900 dark:text-amber-200";

  return (
    <div
      role="alert"
      data-testid={testId}
      className={`p-4 rounded-xl border text-xs space-y-3 ${boxClass}`}
    >
      <div className="flex items-start gap-2.5">
        <AlertTriangle size={16} className={`${iconClass} shrink-0 mt-0.5`} />
        <div className="space-y-1">
          <div className={`font-semibold text-xs sm:text-sm ${titleClass}`}>
            {isBlocking
              ? "Launch disabled: follow-ups require working IMAP reply detection"
              : "Follow-ups blocked until IMAP reply detection is working"}
          </div>
          <p className="text-[11px] leading-relaxed opacity-95">
            {blockStatus.errorMessage ||
              blockStatus.reason ||
              "The selected sender mailbox does not have working IMAP reply detection."}
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 pt-1">
        {onChooseAnotherMailbox && (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={onChooseAnotherMailbox}
            className="text-xs"
          >
            Choose another mailbox
          </Button>
        )}
        <Link href={reconnectHref}>
          <Button type="button" variant="primary" size="sm" className="text-xs">
            Reconnect with App Password
          </Button>
        </Link>
        {onTurnOffFollowups && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onTurnOffFollowups}
            className="text-xs"
          >
            Turn off follow-ups
          </Button>
        )}
      </div>
    </div>
  );
}
