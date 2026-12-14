"use client";

import { useEffect, useState } from "react";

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
  const [formatted, setFormatted] = useState<string>("");

  useEffect(() => {
    if (!value) {
      setFormatted(fallback);
      return;
    }
    const d = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(d.getTime())) {
      setFormatted(fallback);
      return;
    }
    try {
      const userTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const fmt = new Intl.DateTimeFormat(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: userTz,
        ...(includeTimezone ? { timeZoneName: "short" } : {}),
      });
      setFormatted(fmt.format(d));
    } catch {
      setFormatted(d.toLocaleString());
    }
  }, [value, fallback, includeTimezone]);

  return (
    <time
      dateTime={value ? new Date(value).toISOString() : undefined}
      className={className}
      suppressHydrationWarning
    >
      {formatted || "\u00A0"}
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
  const [display, setDisplay] = useState<string>("");

  useEffect(() => {
    if (!timezone) {
      setDisplay("");
      return;
    }
    const target = atDate ? new Date(atDate) : new Date();
    if (Number.isNaN(target.getTime())) {
      setDisplay("");
      return;
    }
    try {
      const fmt = new Intl.DateTimeFormat(undefined, {
        dateStyle: atDate ? "medium" : undefined,
        timeStyle: "short",
        timeZone: timezone,
        timeZoneName: "short",
      });
      setDisplay(fmt.format(target));
    } catch {
      setDisplay("");
    }
  }, [timezone, atDate]);

  if (!timezone || !display) return null;

  return (
    <span className={className} suppressHydrationWarning>
      {labelPrefix}: {display}
    </span>
  );
}
