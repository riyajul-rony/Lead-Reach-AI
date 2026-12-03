const MIN_VALID_META_DATE_MS = Date.UTC(2004, 0, 1); // Meta / Facebook launched in 2004
const MS_PER_DAY = 1000 * 60 * 60 * 24;
const SECONDS_THRESHOLD = 1e12; // Values below 1e12 represent Unix seconds; >= 1e12 represent milliseconds

/**
 * Parses a Meta Ad start date from Unix seconds, Unix milliseconds, or ISO/date strings.
 * Rejects missing values, epoch 0 / pre-2004 (1970) dates, and future dates later than today.
 */
export function parseMetaAdStartDate(raw: unknown, referenceNow: Date = new Date()): Date | null {
  if (raw === null || raw === undefined) return null;

  let ms: number | null = null;

  if (raw instanceof Date) {
    ms = raw.getTime();
  } else if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw <= 0) return null;
    ms = raw < SECONDS_THRESHOLD ? raw * 1000 : raw;
  } else if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
      const num = Number(trimmed);
      if (!Number.isFinite(num) || num <= 0) return null;
      ms = num < SECONDS_THRESHOLD ? num * 1000 : num;
    } else {
      const parsedMs = Date.parse(trimmed);
      if (!Number.isFinite(parsedMs)) return null;
      ms = parsedMs;
    }
  } else {
    return null;
  }

  if (ms === null || !Number.isFinite(ms)) return null;
  if (ms < MIN_VALID_META_DATE_MS) return null;

  const endOfTodayUtcMs = Date.UTC(
    referenceNow.getUTCFullYear(),
    referenceNow.getUTCMonth(),
    referenceNow.getUTCDate(),
    23,
    59,
    59,
    999
  );
  if (ms > endOfTodayUtcMs) return null;

  return new Date(ms);
}

/**
 * Returns a canonical ISO timestamp string when valid, or undefined when missing/invalid/1970/future.
 */
export function normalizeMetaAdStartDateIso(raw: unknown, referenceNow: Date = new Date()): string | undefined {
  const parsed = parseMetaAdStartDate(raw, referenceNow);
  return parsed ? parsed.toISOString() : undefined;
}

/**
 * Computes non-negative whole days running from a valid Meta Ad start date, or undefined if invalid.
 */
export function computeMetaAdRunningDays(raw: unknown, referenceNow: Date = new Date()): number | undefined {
  const parsed = parseMetaAdStartDate(raw, referenceNow);
  if (!parsed) return undefined;
  return Math.max(0, Math.floor((referenceNow.getTime() - parsed.getTime()) / MS_PER_DAY));
}

/**
 * Formats a Meta Ad start date for display, returning "Unknown" when missing, 1970, future, or invalid.
 */
export function formatMetaAdStartDate(raw: unknown, referenceNow: Date = new Date()): string {
  const parsed = parseMetaAdStartDate(raw, referenceNow);
  if (!parsed) return "Unknown";
  return parsed.toLocaleDateString("en-US", { timeZone: "UTC" });
}

/**
 * Extracts the earliest raw start date stored across a lead / formatted lead record.
 */
export function resolveLeadStartDateRaw(lead: any): unknown {
  if (!lead || typeof lead !== "object") return undefined;
  return (
    lead.start_date ||
    lead.extra?.start_date ||
    lead.extra?.first_seen_date ||
    lead.extra?.ads?.[0]?.startDate ||
    undefined
  );
}

/**
 * Computes valid days running for new or previously stored Meta Ad leads without showing bogus 1970 durations.
 */
export function resolveLeadRunningDays(lead: any, referenceNow: Date = new Date()): number | undefined {
  if (!lead || typeof lead !== "object") return undefined;

  // Prefer computing directly from any valid stored start date across top-level and nested ads
  const candidates: unknown[] = [
    lead.start_date,
    lead.extra?.start_date,
    lead.extra?.first_seen_date,
    ...(Array.isArray(lead.extra?.ads) ? lead.extra.ads.map((a: any) => a?.startDate) : []),
  ];

  const validDates = candidates
    .map((c) => parseMetaAdStartDate(c, referenceNow))
    .filter((d): d is Date => d !== null);

  if (validDates.length > 0) {
    validDates.sort((a, b) => a.getTime() - b.getTime());
    return Math.max(0, Math.floor((referenceNow.getTime() - validDates[0].getTime()) / MS_PER_DAY));
  }

  // If raw start date fields exist but none were valid (e.g., 1970/future/0), never fall back to bogus running_days
  const hasAnyStartField = candidates.some((c) => c !== undefined && c !== null && c !== "");
  if (hasAnyStartField) {
    return undefined;
  }

  // Only allow precomputed running_days when within realistic Meta Ad Library range
  const rawDays = lead.extra?.running_days;
  const maxRealisticDays = Math.floor((referenceNow.getTime() - MIN_VALID_META_DATE_MS) / MS_PER_DAY);
  if (typeof rawDays === "number" && Number.isFinite(rawDays) && rawDays >= 0 && rawDays <= maxRealisticDays) {
    return Math.floor(rawDays);
  }

  return undefined;
}
