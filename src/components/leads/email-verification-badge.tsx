"use client";

import { Badge } from "@/components/ui/badge";

interface EmailVerificationBadgeProps {
  verificationStatus?: string | null;
  emailStatus?: string | null;
  emailSource?: string | null;
  compact?: boolean;
}

export function resolveVerificationBadgeState(
  verificationStatus?: string | null,
  emailStatus?: string | null,
  emailSource?: string | null
): {
  label: string;
  className: string;
  variant: "success" | "warning" | "danger" | "neutral";
} {
  const v = (verificationStatus || "").toLowerCase().trim();
  const s = (emailStatus || "").toLowerCase().trim();

  if (v === "verified" || (!v && s === "valid")) {
    return {
      label: "Verified",
      variant: "success",
      className:
        "border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
    };
  }

  if (v === "catch_all" || (!v && s === "risky")) {
    return {
      label: "Catch-All",
      variant: "warning",
      className:
        "border-amber-500/40 bg-amber-500/15 text-amber-700 dark:text-amber-300",
    };
  }

  if (v === "invalid" || (!v && s === "invalid")) {
    return {
      label: "Invalid",
      variant: "danger",
      className:
        "border-rose-500/40 bg-rose-500/15 text-rose-700 dark:text-rose-300",
    };
  }

  return {
    label: emailSource === "web_scrape" ? "Website (unverified)" : "Unverified",
    variant: "neutral",
    className: "border-border bg-surface-2 text-muted",
  };
}

export function EmailVerificationBadge({
  verificationStatus,
  emailStatus,
  emailSource,
  compact = false,
}: EmailVerificationBadgeProps) {
  const state = resolveVerificationBadgeState(verificationStatus, emailStatus, emailSource);
  return (
    <Badge
      variant={state.variant}
      size="sm"
      className={`${compact ? "text-[9px] px-1.5 py-0" : "text-[10px] px-1.5 py-0"} ${state.className}`}
    >
      {state.label}
    </Badge>
  );
}
