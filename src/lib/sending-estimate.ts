import {
  effectiveDailyLimit,
  type MailboxLimitInput,
} from "./mailbox-daily-limit";
import { WEEKDAY_SHORT_LABELS } from "./sending-window";

export interface EstimateRecipientInput {
  timezone?: string | null;
  vars?: { timezone?: string | null } | null;
}

export interface EstimateAccountInput extends MailboxLimitInput {
  id: string;
  userDailyLimitOverride?: number | null;
  minWaitMinutes: number;
  maxWaitMinutes: number;
  sentToday?: number | null;
  remainingToday?: number | null;
  hourly_limit?: number | null;
  timezone?: string | null;
}

export interface EstimateCampaignScheduleInput {
  recipients?: EstimateRecipientInput[];
  totalLeads?: number;
  accounts: EstimateAccountInput[];
  sendWindow?: {
    startHour?: number | null;
    endHour?: number | null;
  } | null;
  daysOfWeek?: number[] | null;
  campaignTimezone?: string | null;
  now?: Date;
}

export interface CampaignSendEstimate {
  totalLeads: number;
  totalDailyCapacity: number;
  todayMax: number;
  todaySends: number;
  estimatedMinutes: number;
  estimatedDays: number;
  durationLabel: string;
  startLabel: string | null;
  summaryText: string;
  estimateDisclaimer: string;
  isWindowOpenNow: boolean;
  windowMinutesLeftToday: number;
  effectiveTimezone: string;
}

function isValidTz(tz?: string | null): tz is string {
  if (!tz || typeof tz !== "string" || !tz.trim() || tz.trim().length > 64) {
    return false;
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz.trim() });
    return true;
  } catch {
    return false;
  }
}

function resolveTimezonePriority(
  recipientTz?: string | null,
  campaignTz?: string | null,
  accountTz?: string | null
): string {
  if (isValidTz(recipientTz)) return recipientTz.trim();
  if (isValidTz(campaignTz)) return campaignTz.trim();
  if (isValidTz(accountTz)) return accountTz.trim();
  return "UTC";
}

function getLocalParts(
  date: Date,
  timezone: string
): { weekdayNum: number; hour: number; minute: number } {
  try {
    const formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone || "UTC",
      hour: "numeric",
      minute: "numeric",
      hour12: false,
      weekday: "short",
    });
    const parts = formatter.formatToParts(date);
    const weekdayStr = parts.find((p) => p.type === "weekday")?.value || "Mon";
    const hourStr = parts.find((p) => p.type === "hour")?.value || "0";
    const minuteStr = parts.find((p) => p.type === "minute")?.value || "0";
    const map: Record<string, number> = {
      Mon: 1,
      Tue: 2,
      Wed: 3,
      Thu: 4,
      Fri: 5,
      Sat: 6,
      Sun: 7,
    };
    const rawHour = parseInt(hourStr, 10);
    return {
      weekdayNum: map[weekdayStr] || 1,
      hour: rawHour === 24 ? 0 : rawHour,
      minute: parseInt(minuteStr, 10) || 0,
    };
  } catch {
    const d = date.getUTCDay();
    return {
      weekdayNum: d === 0 ? 7 : d,
      hour: date.getUTCHours(),
      minute: date.getUTCMinutes(),
    };
  }
}

function normalizeActiveDays(daysOfWeek?: number[] | null): number[] {
  const raw = daysOfWeek && daysOfWeek.length > 0 ? daysOfWeek : [1, 2, 3, 4, 5];
  const normalized = Array.from(
    new Set(raw.map((d) => (d === 0 ? 7 : d)).filter((d) => d >= 1 && d <= 7))
  );
  return normalized.length > 0 ? normalized : [1, 2, 3, 4, 5];
}

function analyzeWindowState(params: {
  now: Date;
  timezone: string;
  startHour: number;
  endHour: number;
  daysOfWeek: number[];
}) {
  const { weekdayNum, hour, minute } = getLocalParts(params.now, params.timezone);
  const currentMin = hour * 60 + minute;
  const startMin = Math.max(0, Math.min(23, Math.floor(params.startHour))) * 60;
  const endHourNorm = Math.max(0, Math.min(24, Math.floor(params.endHour)));
  const endMin = endHourNorm * 60;
  const prevWeekday = weekdayNum === 1 ? 7 : weekdayNum - 1;
  const isTodayActive = params.daysOfWeek.includes(weekdayNum);
  const isPrevDayActive = params.daysOfWeek.includes(prevWeekday);

  let isOpenNow = false;
  let minutesLeftToday = 0;
  let windowDurationMinutes = 0;

  if (endMin > startMin) {
    windowDurationMinutes = endMin - startMin;
    if (isTodayActive && currentMin >= startMin && currentMin < endMin) {
      isOpenNow = true;
      minutesLeftToday = endMin - currentMin;
    }
  } else if (endMin < startMin) {
    // Overnight window crossing midnight (e.g. 22:00-02:00)
    windowDurationMinutes = 24 * 60 - startMin + endMin;
    if (isTodayActive && currentMin >= startMin) {
      isOpenNow = true;
      minutesLeftToday = 24 * 60 - currentMin + endMin;
    } else if (isPrevDayActive && currentMin < endMin) {
      isOpenNow = true;
      minutesLeftToday = endMin - currentMin;
    }
  } else {
    // start === end === 24h fallback or zero-width -> treat start<end only unless 0..24
    windowDurationMinutes = 0;
  }

  let canStillOpenLaterToday = false;
  let startLabel: string | null = null;
  const startClock = `${String(Math.floor(startMin / 60)).padStart(2, "0")}:00`;

  if (!isOpenNow) {
    if (isTodayActive && currentMin < startMin) {
      canStillOpenLaterToday = true;
      startLabel = `starts today at ${startClock}`;
    } else {
      for (let offset = 1; offset <= 7; offset++) {
        const candidateDay = ((weekdayNum - 1 + offset) % 7) + 1;
        if (params.daysOfWeek.includes(candidateDay)) {
          if (offset === 1) {
            startLabel = `starts tomorrow at ${startClock}`;
          } else {
            const label = WEEKDAY_SHORT_LABELS[candidateDay] || "next active day";
            startLabel = `starts ${label} at ${startClock}`;
          }
          break;
        }
      }
    }
  }

  return {
    isOpenNow,
    minutesLeftToday,
    windowDurationMinutes,
    canStillOpenLaterToday,
    startLabel,
    weekdayNum,
  };
}

function formatDurationMinutes(totalMinutes: number): string {
  const safeMin = Math.max(1, totalMinutes);
  if (safeMin < 90) {
    const rounded = safeMin <= 5 ? Math.ceil(safeMin) : Math.round(safeMin / 5) * 5;
    const finalMin = Math.max(1, rounded);
    return `about ${finalMin} ${finalMin === 1 ? "minute" : "minutes"}`;
  }
  const hours = Math.round((safeMin / 60) * 10) / 10;
  if (hours === 1) return "about 1 hour";
  if (Number.isInteger(hours)) return `about ${hours} hours`;
  return `about ${hours} hours`;
}

function countCalendarSpanDays(
  startOffsetDays: number,
  sendingDaysNeeded: number,
  startWeekdayNum: number,
  daysOfWeek: number[]
): number {
  if (sendingDaysNeeded <= 0) return 0;
  let activeCount = 0;
  let offset = startOffsetDays;
  for (let guard = 0; guard < 3650; guard++) {
    const wd = ((startWeekdayNum - 1 + offset) % 7) + 1;
    if (daysOfWeek.includes(wd)) {
      activeCount++;
      if (activeCount >= sendingDaysNeeded) {
        return Math.max(1, offset + (startOffsetDays === 0 ? 1 : 0));
      }
    }
    offset++;
  }
  return sendingDaysNeeded;
}

/**
 * Estimates realistic campaign completion duration using lead count,
 * effective daily limits, mailbox intervals (plus 25/hr cap), sending window,
 * time remaining in today's window, and recipient/campaign timezones.
 */
export function estimateCampaignSendSchedule(
  input: EstimateCampaignScheduleInput
): CampaignSendEstimate {
  const now = input.now || new Date();
  const recipients = input.recipients || [];
  const totalLeads =
    input.totalLeads !== undefined ? Math.max(0, input.totalLeads) : recipients.length;
  const activeDays = normalizeActiveDays(input.daysOfWeek);
  const startHour =
    input.sendWindow?.startHour !== undefined && input.sendWindow?.startHour !== null
      ? input.sendWindow.startHour
      : 9;
  const endHour =
    input.sendWindow?.endHour !== undefined && input.sendWindow?.endHour !== null
      ? input.sendWindow.endHour
      : 18;
  const fallbackAccountTz = input.accounts[0]?.timezone || null;
  const defaultTz = resolveTimezonePriority(null, input.campaignTimezone, fallbackAccountTz);

  const estimateDisclaimer =
    "Estimate only — calculated from daily limits, intervals, sending window, and timezones.";

  if (input.accounts.length === 0 || totalLeads === 0) {
    return {
      totalLeads,
      totalDailyCapacity: 0,
      todayMax: 0,
      todaySends: 0,
      estimatedMinutes: 0,
      estimatedDays: 0,
      durationLabel: totalLeads === 0 ? "0 minutes" : "Select an inbox",
      startLabel: null,
      summaryText: totalLeads === 0 ? "Add leads to see sending estimate." : "Select at least one inbox.",
      estimateDisclaimer,
      isWindowOpenNow: false,
      windowMinutesLeftToday: 0,
      effectiveTimezone: defaultTz,
    };
  }

  // Group recipients by resolved timezone (recipient tz -> campaign tz -> account tz -> UTC)
  const tzCounts = new Map<string, number>();
  if (recipients.length > 0) {
    for (const r of recipients) {
      const rTz = resolveTimezonePriority(
        r.vars?.timezone || r.timezone,
        input.campaignTimezone,
        fallbackAccountTz
      );
      tzCounts.set(rTz, (tzCounts.get(rTz) || 0) + 1);
    }
  } else {
    tzCounts.set(defaultTz, totalLeads);
  }

  // Pick dominant timezone for display/window reference while evaluating open ratio across buckets
  let dominantTz = defaultTz;
  let dominantCount = -1;
  for (const [tz, cnt] of tzCounts.entries()) {
    if (cnt > dominantCount) {
      dominantCount = cnt;
      dominantTz = tz;
    }
  }

  // Compute per-inbox daily cap, remaining today, and average minutes per email
  const inboxRates = input.accounts.map((acc) => {
    const cap = effectiveDailyLimit(
      acc.userDailyLimitOverride != null
        ? { ...acc, user_daily_limit: acc.userDailyLimitOverride }
        : acc
    );
    const remainingFromCap =
      acc.remainingToday !== undefined && acc.remainingToday !== null
        ? Math.min(Number(acc.remainingToday), cap)
        : Math.max(0, cap - Math.max(0, Number(acc.sentToday ?? 0)));
    const minWait = Math.max(0.5, Number(acc.minWaitMinutes) || 3);
    const maxWait = Math.max(minWait, Number(acc.maxWaitMinutes) || minWait);
    const avgWait = (minWait + maxWait) / 2;
    const hourlyCap = Math.min(Math.max(1, Number(acc.hourly_limit) || 25), 25);
    const avgMinPerEmail = Math.max(avgWait, 60 / hourlyCap);
    return {
      cap,
      remainingToday: Math.max(0, remainingFromCap),
      avgMinPerEmail,
    };
  });

  const totalDailyCapacity = inboxRates.reduce((s, r) => s + r.cap, 0);
  const rawRemainingToday = inboxRates.reduce((s, r) => s + r.remainingToday, 0);
  const combinedEmailsPerMin = inboxRates.reduce((s, r) => s + 1 / r.avgMinPerEmail, 0);

  // Evaluate window across timezone buckets proportionally
  let weightedOpenShare = 0;
  let weightedRemainingMinutes = 0;
  const domWindow = analyzeWindowState({
    now,
    timezone: dominantTz,
    startHour,
    endHour,
    daysOfWeek: activeDays,
  });

  for (const [tz, count] of tzCounts.entries()) {
    const share = count / Math.max(1, totalLeads);
    const st =
      tz === dominantTz
        ? domWindow
        : analyzeWindowState({
            now,
            timezone: tz,
            startHour,
            endHour,
            daysOfWeek: activeDays,
          });
    if (st.isOpenNow || st.canStillOpenLaterToday) {
      const availMin = st.isOpenNow ? st.minutesLeftToday : st.windowDurationMinutes;
      weightedOpenShare += share;
      weightedRemainingMinutes += share * availMin;
    }
  }

  const effectiveRemainingWindowMinutes =
    weightedOpenShare > 0
      ? Math.round(weightedRemainingMinutes / weightedOpenShare)
      : domWindow.windowDurationMinutes;

  // How many emails can fit into today's window considering BOTH daily quota and window time left
  let todayTimeLimitedCap = 0;
  if (weightedOpenShare > 0 && effectiveRemainingWindowMinutes > 0) {
    todayTimeLimitedCap = inboxRates.reduce((sum, r) => {
      const byTime = Math.floor(effectiveRemainingWindowMinutes / r.avgMinPerEmail) + 1;
      return sum + Math.min(r.remainingToday, byTime);
    }, 0);
  }

  const todayMax = Math.min(rawRemainingToday, todayTimeLimitedCap);
  const todaySends = Math.min(totalLeads, todayMax);

  const windowCapacityPerDay =
    domWindow.windowDurationMinutes > 0
      ? inboxRates.reduce((sum, r) => {
          const byWindow = Math.floor(domWindow.windowDurationMinutes / r.avgMinPerEmail) + 1;
          return sum + Math.min(r.cap, byWindow);
        }, 0)
      : totalDailyCapacity;
  const effectiveDailyThroughput = Math.max(1, Math.min(totalDailyCapacity, windowCapacityPerDay));

  const activeMinutesForCount = (count: number) =>
    combinedEmailsPerMin > 0 ? Math.max(1, count / combinedEmailsPerMin) : count * 5;

  const remainingAfterToday = Math.max(0, totalLeads - todaySends);
  const batchMinutes = Math.round(activeMinutesForCount(totalLeads));

  let durationLabel: string;
  let estimatedDays: number;
  let summaryText: string;

  if (remainingAfterToday === 0) {
    // Completes in one active window session (either today or starting at next open window)
    estimatedDays = 1;
    durationLabel = formatDurationMinutes(batchMinutes);
    if (!domWindow.isOpenNow && !domWindow.canStillOpenLaterToday && domWindow.startLabel) {
      summaryText = `Estimated ${durationLabel} (${domWindow.startLabel}, send ${totalLeads} in next window).`;
    } else if (!domWindow.isOpenNow && domWindow.canStillOpenLaterToday && domWindow.startLabel) {
      summaryText = `Estimated ${durationLabel} (${domWindow.startLabel}, sending ${todaySends} today).`;
    } else {
      summaryText = `Estimated sending time: ${durationLabel} (sending ${todaySends} today).`;
    }
  } else {
    const extraSendingDays = Math.ceil(remainingAfterToday / effectiveDailyThroughput);
    const startsToday = todaySends > 0 || domWindow.canStillOpenLaterToday;
    const totalSendingDaysNeeded = (startsToday && todaySends > 0 ? 1 : 0) + extraSendingDays;
    estimatedDays = countCalendarSpanDays(
      startsToday ? 0 : 1,
      Math.max(1, totalSendingDaysNeeded),
      domWindow.weekdayNum,
      activeDays
    );
    durationLabel = `~${estimatedDays} ${estimatedDays === 1 ? "day" : "days"}`;
    if (todaySends === 0 && domWindow.startLabel) {
      summaryText = `Estimated ${durationLabel} (${domWindow.startLabel}, ~${effectiveDailyThroughput}/day).`;
    } else {
      summaryText = `Estimated ${durationLabel} (${todaySends} today, ${remainingAfterToday} remaining across subsequent windows).`;
    }
  }

  return {
    totalLeads,
    totalDailyCapacity,
    todayMax,
    todaySends,
    estimatedMinutes: batchMinutes,
    estimatedDays,
    durationLabel,
    startLabel: domWindow.startLabel,
    summaryText,
    estimateDisclaimer,
    isWindowOpenNow: domWindow.isOpenNow,
    windowMinutesLeftToday: domWindow.minutesLeftToday,
    effectiveTimezone: dominantTz,
  };
}
