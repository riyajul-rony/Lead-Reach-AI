export interface SendingScheduleSummaryInput {
  timezone?: string | null;
  startHour?: number | null;
  endHour?: number | null;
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

/**
 * Formats sending window hours, timezone, and active weekdays into a single readable label.
 */
export function formatSendingScheduleSummary(options: SendingScheduleSummaryInput): string {
  const tz = (options.timezone || "").trim() || "UTC";
  const start = options.startHour !== undefined && options.startHour !== null ? options.startHour : 9;
  const end = options.endHour !== undefined && options.endHour !== null ? options.endHour : 18;
  const activeDays =
    options.daysOfWeek && options.daysOfWeek.length > 0 ? options.daysOfWeek : [1, 2, 3, 4, 5];

  const normalizedDays = Array.from(
    new Set(activeDays.map((d) => (d === 0 ? 7 : d)).filter((d) => d >= 1 && d <= 7))
  ).sort((a, b) => a - b);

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
  const endStr = `${String(end).padStart(2, "0")}:00`;
  return `${startStr}–${endStr} ${tz} (${daysLabel})`;
}
