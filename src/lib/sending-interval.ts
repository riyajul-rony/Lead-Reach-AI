export interface SendJitterBounds {
  minSeconds: number;
  maxSeconds: number;
}

export interface IntervalSourceInput {
  minWaitMinutes?: number | null;
  maxWaitMinutes?: number | null;
  min_gap_seconds?: number | null;
  max_gap_seconds?: number | null;
  gap_seconds?: number | null;
}

export interface CampaignJitterSourceInput {
  jitter_min_sec?: number | null;
  jitter_max_sec?: number | null;
}

export const DEFAULT_JITTER_MIN_SECONDS = 120;
export const DEFAULT_JITTER_MAX_SECONDS = 300;
export const DEFAULT_WIZARD_MIN_WAIT_MINUTES = 3;
export const DEFAULT_WIZARD_MAX_WAIT_MINUTES = 6;
export const MIN_ALLOWED_INTERVAL_SECONDS = 30;

export function formatMinutesNumber(minutes: number): string {
  const rounded = Math.round(minutes * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

/**
 * Resolves exact [minSeconds, maxSeconds] sending interval bounds for one inbox,
 * matching the scheduler's resolveAccountJitterBounds precedence.
 */
export function resolveIntervalBoundsSeconds(
  account?: IntervalSourceInput | null,
  campaign?: CampaignJitterSourceInput | null,
  fallbackBounds: SendJitterBounds = {
    minSeconds: DEFAULT_JITTER_MIN_SECONDS,
    maxSeconds: DEFAULT_JITTER_MAX_SECONDS,
  }
): SendJitterBounds {
  const minFromWait =
    account?.minWaitMinutes != null && Number.isFinite(account.minWaitMinutes) && account.minWaitMinutes > 0
      ? account.minWaitMinutes * 60
      : null;
  const maxFromWait =
    account?.maxWaitMinutes != null && Number.isFinite(account.maxWaitMinutes) && account.maxWaitMinutes > 0
      ? account.maxWaitMinutes * 60
      : null;

  const accountMin =
    minFromWait ??
    (account?.min_gap_seconds && account.min_gap_seconds > 0
      ? account.min_gap_seconds
      : account?.gap_seconds && account.gap_seconds > 0
        ? account.gap_seconds
        : null);
  const accountMax =
    maxFromWait ??
    (account?.max_gap_seconds && account.max_gap_seconds > 0
      ? account.max_gap_seconds
      : null);

  const minSeconds = Math.max(
    MIN_ALLOWED_INTERVAL_SECONDS,
    Math.floor(accountMin ?? campaign?.jitter_min_sec ?? fallbackBounds.minSeconds)
  );
  const maxSeconds = Math.max(
    minSeconds,
    Math.floor(
      accountMax ??
        campaign?.jitter_max_sec ??
        Math.max(minSeconds, fallbackBounds.maxSeconds)
    )
  );

  return { minSeconds, maxSeconds };
}

export interface SendingIntervalSummary {
  minSeconds: number;
  maxSeconds: number;
  minMinutes: number;
  maxMinutes: number;
  rangeText: string; // e.g. "3-6 min"
  displayText: string; // e.g. "3-6 min plus small random jitter"
}

/**
 * Single source of truth for displaying and submitting the sending interval
 * across Wizard Step 3, Step 5 Review, Campaign Detail, and Scheduler.
 */
export function summarizeSendingInterval(
  items: IntervalSourceInput[],
  campaign?: CampaignJitterSourceInput | null
): SendingIntervalSummary {
  const defaultFallback: SendJitterBounds = {
    minSeconds: DEFAULT_WIZARD_MIN_WAIT_MINUTES * 60,
    maxSeconds: DEFAULT_WIZARD_MAX_WAIT_MINUTES * 60,
  };

  if (!items || items.length === 0) {
    const bounds = resolveIntervalBoundsSeconds(null, campaign, defaultFallback);
    const minMinutes = bounds.minSeconds / 60;
    const maxMinutes = bounds.maxSeconds / 60;
    const rangeText =
      minMinutes === maxMinutes
        ? `${formatMinutesNumber(minMinutes)} min`
        : `${formatMinutesNumber(minMinutes)}-${formatMinutesNumber(maxMinutes)} min`;
    return {
      minSeconds: bounds.minSeconds,
      maxSeconds: bounds.maxSeconds,
      minMinutes,
      maxMinutes,
      rangeText,
      displayText: `${rangeText} plus small random jitter`,
    };
  }

  let overallMinSec = Infinity;
  let overallMaxSec = 0;

  for (const item of items) {
    const b = resolveIntervalBoundsSeconds(item, campaign, defaultFallback);
    if (b.minSeconds < overallMinSec) overallMinSec = b.minSeconds;
    if (b.maxSeconds > overallMaxSec) overallMaxSec = b.maxSeconds;
  }

  const minSeconds = Number.isFinite(overallMinSec) ? overallMinSec : defaultFallback.minSeconds;
  const maxSeconds = Math.max(minSeconds, overallMaxSec || defaultFallback.maxSeconds);
  const minMinutes = minSeconds / 60;
  const maxMinutes = maxSeconds / 60;
  const rangeText =
    Math.abs(minMinutes - maxMinutes) < 0.05
      ? `${formatMinutesNumber(minMinutes)} min`
      : `${formatMinutesNumber(minMinutes)}-${formatMinutesNumber(maxMinutes)} min`;

  return {
    minSeconds,
    maxSeconds,
    minMinutes,
    maxMinutes,
    rangeText,
    displayText: `${rangeText} plus small random jitter`,
  };
}

export function resolveCampaignJitterFromIntervals(
  items: IntervalSourceInput[]
): { jitterMinSec: number; jitterMaxSec: number } {
  const summary = summarizeSendingInterval(items);
  return {
    jitterMinSec: summary.minSeconds,
    jitterMaxSec: summary.maxSeconds,
  };
}
