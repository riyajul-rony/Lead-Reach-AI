import { describe, it, expect } from "vitest";
import { formatSendingScheduleSummary } from "@/lib/sending-window";
import { computeNextSendingWindowOpen } from "@/server/email/dispatch-diagnostics";

describe("Sending window display & resume calculation", () => {
  it("formats default sending window hours, timezone, and days clearly", () => {
    expect(
      formatSendingScheduleSummary({
        timezone: "Asia/Dhaka",
        startHour: 9,
        endHour: 18,
        daysOfWeek: [1, 2, 3, 4, 5],
      })
    ).toBe("09:00–18:00 Asia/Dhaka (Mon–Fri)");

    expect(
      formatSendingScheduleSummary({
        timezone: "UTC",
        startHour: 8,
        endHour: 20,
        daysOfWeek: [1, 2, 3, 4, 5, 6, 7],
      })
    ).toBe("08:00–20:00 UTC (Every day)");
  });

  it("reports exact resume time when Asia/Dhaka window is closed in the evening or on weekend", () => {
    // Tuesday 19:30 Asia/Dhaka = 13:30 UTC
    const tuesdayEvening = new Date("2026-12-01T13:30:00.000Z");
    const eveningOpen = computeNextSendingWindowOpen(tuesdayEvening, {
      timezone: "Asia/Dhaka",
      startHour: 9,
      endHour: 18,
      daysOfWeek: [1, 2, 3, 4, 5],
    });
    expect(eveningOpen.isOpen).toBe(false);
    expect(eveningOpen.nextOpenLabel).toBe("at 09:00 Asia/Dhaka");

    // Friday 19:30 Asia/Dhaka = 13:30 UTC -> next active day is Monday
    const fridayEvening = new Date("2026-12-04T13:30:00.000Z");
    const weekendOpen = computeNextSendingWindowOpen(fridayEvening, {
      timezone: "Asia/Dhaka",
      startHour: 9,
      endHour: 18,
      daysOfWeek: [1, 2, 3, 4, 5],
    });
    expect(weekendOpen.isOpen).toBe(false);
    expect(weekendOpen.nextOpenLabel).toBe("Mon 09:00 Asia/Dhaka");

    // Inside window: Tuesday 10:00 Asia/Dhaka = 04:00 UTC
    const tuesdayMorning = new Date("2026-12-01T04:00:00.000Z");
    const inside = computeNextSendingWindowOpen(tuesdayMorning, {
      timezone: "Asia/Dhaka",
      startHour: 9,
      endHour: 18,
      daysOfWeek: [1, 2, 3, 4, 5],
    });
    expect(inside.isOpen).toBe(true);
  });
});
