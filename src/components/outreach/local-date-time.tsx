"use client";

import { useSyncExternalStore } from "react";

const emptySubscribe = () => () => {};
const getClientSnapshot = () => true;
const getServerSnapshot = () => false;

function formatClientDate(
  value: string | Date | null | undefined,
  fallback: string,
  includeTimezone: boolean
): string {
  if (!value) return fallback;
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return fallback;
  try {
    const userTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const fmt = new Intl.DateTimeFormat(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: userTz,
      ...(includeTimezone ? { timeZoneName: "short" } : {}),
    });
    return fmt.format(d);
  } catch {
    return d.toLocaleString();
  }
}

function formatLeadLocalTime(
  timezone: string,
  atDate: string | Date | null | undefined
): string {
  const target = atDate ? new Date(atDate) : new Date();
  if (Number.isNaN(target.getTime())) return "";
  try {
    const fmt = new Intl.DateTimeFormat(undefined, {
      dateStyle: atDate ? "medium" : undefined,
      timeStyle: "short",
      timeZone: timezone,
      timeZoneName: "short",
    });
    return fmt.format(target);
  } catch {
    return "";
  }
}

/**
 * Formats an ISO timestamp strictly on the client using the user's browser timezone
 * (never locks to the SSR server timezone).
 */
export function LocalDateTime({
  value,
  fallback = "—",
  includeTimezone = false,
  className = "",
}: {
  value?: string | Date | null;
  fallback?: string;
  includeTimezone?: boolean;
  className?: string;
}) {
  const isClient = useSyncExternalStore(emptySubscribe, getClientSnapshot, getServerSnapshot);
  const formatted = isClient ? formatClientDate(value, fallback, includeTimezone) : "\u00A0";

  return (
    <time
      dateTime={value ? new Date(value).toISOString() : undefined}
      className={className}
      suppressHydrationWarning
    >
      {formatted}
    </time>
  );
}

/**
 * Renders the lead's current or target local time in their IANA timezone on the client.
 */
export function LeadLocalTimeBadge({
  timezone,
  atDate,
  labelPrefix = "Lead time",
  className = "",
}: {
  timezone?: string | null;
  atDate?: string | Date | null;
  labelPrefix?: string;
  className?: string;
}) {
  const isClient = useSyncExternalStore(emptySubscribe, getClientSnapshot, getServerSnapshot);
  if (!timezone || !isClient) return null;

  const display = formatLeadLocalTime(timezone, atDate);
  if (!display) return null;

  return (
    <span className={className} suppressHydrationWarning>
      {labelPrefix}: {display}
    </span>
  );
}
