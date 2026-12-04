import { describe, it, expect } from "vitest";
import { formatSendingScheduleSummary } from "@/lib/sending-window";
import { computeNextSendingWindowOpen } from "@/server/email/dispatch-diagnostics";
import {
  isWithinSendingWindow,
  resolveEffectiveSendingTimezone,
} from "@/server/email/timezone";

describe("Prompt 20 (B-11c): Sending window display, end-of-day 24:00, and midnight crossing", () => {
  it("formats default sending window hours, end-of-day (midnight), timezone, and days clearly", () => {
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

    expect(
      formatSendingScheduleSummary({
        timezone: "UTC",
        startHour: 0,
        endHour: 24,
        daysOfWeek: [1, 2, 3, 4, 5, 6, 7],
      })
    ).toBe("00:00–24:00 (End of day) UTC (Every day)");
  });

  it("handles exact boundary checks at 22:59, 23:00, 23:59, and 00:00 for 00-23 regression and 00-24 end-of-day", () => {
    // Regression: existing 00:00-23:00 behaves identically
    expect(
      isWithinSendingWindow(new Date("2026-10-20T22:59:59.000Z"), {
        timezone: "UTC",
        startHour: 0,
        endHour: 23,
        daysOfWeek: [1, 2, 3, 4, 5],
      })
    ).toBe(true);
    expect(
      isWithinSendingWindow(new Date("2026-10-20T23:00:00.000Z"), {
        timezone: "UTC",
        startHour: 0,
        endHour: 23,
        daysOfWeek: [1, 2, 3, 4, 5],
      })
    ).toBe(false);

    // End of day (endHour: 24) covers 23:00, 23:59 with zero pre-midnight gap
    const eod = {
      timezone: "UTC",
      startHour: 0,
      endHour: 24,
      daysOfWeek: [1, 2, 3, 4, 5],
    };
    expect(isWithinSendingWindow(new Date("2026-10-20T22:59:00.000Z"), eod)).toBe(true);
    expect(isWithinSendingWindow(new Date("2026-10-20T23:00:00.000Z"), eod)).toBe(true);
    expect(isWithinSendingWindow(new Date("2026-10-20T23:59:59.000Z"), eod)).toBe(true);
    // Saturday 00:00 is blocked when only Mon-Fri active
    expect(isWithinSendingWindow(new Date("2026-10-24T00:00:00.000Z"), eod)).toBe(false);
    // Every day: Saturday 00:00 is open
    expect(
      isWithinSendingWindow(new Date("2026-10-24T00:00:00.000Z"), {
        ...eod,
        daysOfWeek: [1, 2, 3, 4, 5, 6, 7],
      })
    ).toBe(true);
  });

  it("supports midnight-crossing windows (e.g. 22:00-02:00) attributed to the day the session started", () => {
    const windowCfg = {
      timezone: "UTC",
      startHour: 22,
      endHour: 2,
      daysOfWeek: [1, 2, 3, 4, 5], // Mon-Fri
    };

    // Tuesday 22:59 -> open
    expect(isWithinSendingWindow(new Date("2026-10-20T22:59:00.000Z"), windowCfg)).toBe(true);
    // Tuesday 23:00 & 23:59 -> open
    expect(isWithinSendingWindow(new Date("2026-10-20T23:00:00.000Z"), windowCfg)).toBe(true);
    expect(isWithinSendingWindow(new Date("2026-10-20T23:59:00.000Z"), windowCfg)).toBe(true);
    // Wednesday 00:00 (continuation of Tuesday's session) -> open
    expect(isWithinSendingWindow(new Date("2026-10-21T00:00:00.000Z"), windowCfg)).toBe(true);
    // Wednesday 01:59 -> open; Wednesday 02:00 -> closed
    expect(isWithinSendingWindow(new Date("2026-10-21T01:59:00.000Z"), windowCfg)).toBe(true);
    expect(isWithinSendingWindow(new Date("2026-10-21T02:00:00.000Z"), windowCfg)).toBe(false);

    // Friday 22:00 -> Saturday 01:59 is allowed (started Friday), Saturday 22:00 is NOT allowed
    expect(isWithinSendingWindow(new Date("2026-10-23T22:00:00.000Z"), windowCfg)).toBe(true); // Fri 22:00
    expect(isWithinSendingWindow(new Date("2026-10-24T01:59:00.000Z"), windowCfg)).toBe(true); // Sat 01:59 (from Fri)
    expect(isWithinSendingWindow(new Date("2026-10-24T02:00:00.000Z"), windowCfg)).toBe(false);
    expect(isWithinSendingWindow(new Date("2026-10-24T22:00:00.000Z"), windowCfg)).toBe(false); // Sat 22:00 blocked
    // Monday 01:59 is NOT allowed because Sunday 22:00 is outside Mon-Fri
    expect(isWithinSendingWindow(new Date("2026-10-26T01:59:00.000Z"), windowCfg)).toBe(false);
  });

  it("preserves recipient timezone resolution and DST transition boundaries cleanly", () => {
    const nyTz = resolveEffectiveSendingTimezone({
      recipientTimezone: "America/New_York",
      campaignTimezone: "UTC",
    });
    expect(nyTz).toBe("America/New_York");

    // Spring-forward DST Sunday 2026-03-08 (clocks jump 02:00->03:00, EDT = UTC-4 after jump)
    // Monday 2026-03-09 22:00 EDT = 2026-03-10T02:00:00Z -> open in 22:00-02:00 NY
    expect(
      isWithinSendingWindow(new Date("2026-03-10T02:00:00.000Z"), {
        timezone: nyTz,
        startHour: 22,
        endHour: 2,
        daysOfWeek: [1, 2, 3, 4, 5],
      })
    ).toBe(true);

    // Fall-back DST Sunday 2026-11-01 (EST = UTC-5 after 02:00 AM):
    // 2026-11-01T21:59 NY = 2026-11-02T02:59:00Z -> before 22:00 NY -> false
    // 2026-11-01T22:00 NY = 2026-11-02T03:00:00Z -> open if Sunday included
    expect(
      isWithinSendingWindow(new Date("2026-11-02T02:59:00.000Z"), {
        timezone: nyTz,
        startHour: 22,
        endHour: 2,
        daysOfWeek: [1, 2, 3, 4, 5, 6, 7],
      })
    ).toBe(false);
    expect(
      isWithinSendingWindow(new Date("2026-11-02T03:00:00.000Z"), {
        timezone: nyTz,
        startHour: 22,
        endHour: 2,
        daysOfWeek: [1, 2, 3, 4, 5, 6, 7],
      })
    ).toBe(true);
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
