export interface SendingScheduleSummaryInput {
  timezone?: string | null;
  startHour?: number | null;
  endHour?: number | null;
  endMinute?: number | null;
  daysOfWeek?: number[] | null;
}

export interface SendingWindowLocalCheckInput {
  weekdayNum: number; // 1 = Mon .. 7 = Sun
  hour: number;       // 0 .. 23
  minute?: number;    // 0 .. 59
  startHour?: number | null;
  endHour?: number | null;
  endMinute?: number | null;
  daysOfWeek?: number[] | null;
}

export const SENDING_WINDOW_DAY_OPTIONS: Array<{ value: number; label: string }> = [
  { value: 1, label: "Mon" },
  { value: 2, label: "Tue" },
  { value: 3, label: "Wed" },
  { value: 4, label: "Thu" },
  { value: 5, label: "Fri" },
  { value: 6, label: "Sat" },
  { value: 7, label: "Sun" },
];

export const WEEKDAY_SHORT_LABELS: Record<number, string> = {
  1: "Mon",
  2: "Tue",
  3: "Wed",
  4: "Thu",
  5: "Fri",
  6: "Sat",
  7: "Sun",
  0: "Sun",
};

export function normalizeAllowedDays(daysOfWeek?: number[] | null): number[] {
  const activeDays =
    daysOfWeek && daysOfWeek.length > 0 ? daysOfWeek : [1, 2, 3, 4, 5];
  const normalized = Array.from(
    new Set(activeDays.map((d) => (d === 0 ? 7 : d)).filter((d) => d >= 1 && d <= 7))
  ).sort((a, b) => a - b);
  return normalized.length > 0 ? normalized : [1, 2, 3, 4, 5];
}

export function isWeekdayAllowed(weekdayNum: number, daysOfWeek?: number[] | null): boolean {
  const normalized = normalizeAllowedDays(daysOfWeek);
  return normalized.includes(weekdayNum === 0 ? 7 : weekdayNum);
}

/**
 * Evaluates local wall-clock time against a sending window, supporting:
 * - Standard daytime windows (e.g. 09:00–17:00, 00:00–23:00)
 * - Full End-of-day windows (endHour: 24, covering through 23:59:59)
 * - Midnight-crossing windows (startHour > endHour, e.g. 22:00–02:00), where the
 *   overnight portion [00:00, end) belongs to the previous day's active schedule.
 */
export function isLocalTimeWithinSendingWindow(
  input: SendingWindowLocalCheckInput
): boolean {
  const startHour =
    input.startHour !== undefined && input.startHour !== null
      ? Math.max(0, Math.min(23, Math.floor(input.startHour)))
      : 9;
  const endHour =
    input.endHour !== undefined && input.endHour !== null
      ? Math.max(0, Math.min(24, Math.floor(input.endHour)))
      : 18;
  const extraEndMinute =
    input.endMinute !== undefined && input.endMinute !== null
      ? Math.max(0, Math.min(59, Math.floor(input.endMinute)))
      : 0;

  const startMin = startHour * 60;
  const endMin = endHour === 24 ? 24 * 60 : endHour * 60 + extraEndMinute;
  const currentMin = input.hour * 60 + Math.max(0, Math.min(59, Math.floor(input.minute ?? 0)));
  const weekdayNum = input.weekdayNum === 0 ? 7 : input.weekdayNum;

  if (endMin > startMin) {
    return (
      isWeekdayAllowed(weekdayNum, input.daysOfWeek) &&
      currentMin >= startMin &&
      currentMin < endMin
    );
  }

  if (endMin < startMin) {
    // Overnight window crossing midnight (e.g. 22:00–02:00)
    if (currentMin >= startMin) {
      return isWeekdayAllowed(weekdayNum, input.daysOfWeek);
    }
    if (currentMin < endMin) {
      const prevWeekday = weekdayNum === 1 ? 7 : weekdayNum - 1;
      return isWeekdayAllowed(prevWeekday, input.daysOfWeek);
    }
    return false;
  }

  return false;
}

export function formatWindowClockEnd(
  endHour?: number | null,
  endMinute?: number | null
): string {
  const end = endHour !== undefined && endHour !== null ? Math.floor(endHour) : 18;
  const min = endMinute !== undefined && endMinute !== null ? Math.floor(endMinute) : 0;
  if (end >= 24) {
    return "End of day (midnight)";
  }
  return `${String(Math.max(0, end)).padStart(2, "0")}:${String(Math.max(0, min)).padStart(2, "0")}`;
}

/**
 * Formats sending window hours, timezone, and active weekdays into a single readable label.
 */
export function formatSendingScheduleSummary(options: SendingScheduleSummaryInput): string {
  const tz = (options.timezone || "").trim() || "UTC";
  const start = options.startHour !== undefined && options.startHour !== null ? options.startHour : 9;
  const end = options.endHour !== undefined && options.endHour !== null ? options.endHour : 18;
  const normalizedDays = normalizeAllowedDays(options.daysOfWeek);

  let daysLabel = "Mon–Fri";
  if (normalizedDays.length === 7) {
    daysLabel = "Every day";
  } else if (
    normalizedDays.length === 5 &&
    normalizedDays.every((v, idx) => v === idx + 1)
  ) {
    daysLabel = "Mon–Fri";
  } else {
    daysLabel = normalizedDays.map((d) => WEEKDAY_SHORT_LABELS[d] || "").filter(Boolean).join(", ");
  }

  const startStr = `${String(start).padStart(2, "0")}:00`;
  const endStr = end >= 24 ? "24:00 (End of day)" : formatWindowClockEnd(end, options.endMinute);
  return `${startStr}–${endStr} ${tz} (${daysLabel})`;
}
