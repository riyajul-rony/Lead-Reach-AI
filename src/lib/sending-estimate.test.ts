import { describe, it, expect } from "vitest";
import { estimateCampaignSendSchedule } from "./sending-estimate";

describe("Prompt 18 (B-11a): Campaign Sending Time Estimate", () => {
  it("estimates ~20 minutes (not 1 day) for a small 4-email batch at 3-6 min intervals inside an open window", () => {
    const est = estimateCampaignSendSchedule({
      totalLeads: 4,
      accounts: [
        {
          id: "acc-1",
          from_email: "alex@gmail.com",
          account_type: "free_gmail",
          detected_age_days: 120,
          daily_limit: 75,
          minWaitMinutes: 3,
          maxWaitMinutes: 6,
          sentToday: 0,
        },
      ],
      sendWindow: { startHour: 9, endHour: 18 },
      daysOfWeek: [1, 2, 3, 4, 5],
      campaignTimezone: "UTC",
      // Tuesday 10:00 UTC -> 8 hours left in today's window
      now: new Date("2026-10-20T10:00:00.000Z"),
    });

    expect(est.totalDailyCapacity).toBe(30);
    expect(est.isWindowOpenNow).toBe(true);
    expect(est.todaySends).toBe(4);
    expect(est.durationLabel).toBe("about 20 minutes");
    expect(est.summaryText.toLowerCase()).toContain("estimated");
    expect(est.estimateDisclaimer.toLowerCase()).toContain("estimate");
  });

  it("accounts for effectiveDailyLimit, already sentToday count, and multi-day rollover above daily cap", () => {
    const est = estimateCampaignSendSchedule({
      totalLeads: 85,
      accounts: [
        {
          id: "acc-rollover",
          from_email: "alex@gmail.com",
          account_type: "free_gmail",
          detected_age_days: 120, // effectiveDailyLimit = 30
          daily_limit: 300,
          minWaitMinutes: 3,
          maxWaitMinutes: 6,
          sentToday: 10, // only 20 remaining today
        },
      ],
      sendWindow: { startHour: 9, endHour: 18 },
      daysOfWeek: [1, 2, 3, 4, 5],
      campaignTimezone: "UTC",
      // Tuesday 10:00 UTC -> enough time today for remaining 20 leads
      now: new Date("2026-10-20T10:00:00.000Z"),
    });

    expect(est.totalDailyCapacity).toBe(30);
    expect(est.todayMax).toBe(20);
    expect(est.todaySends).toBe(20);
    // Remaining 65 leads at 30/day = 3 more sending days (Wed, Thu, Fri) -> 4 active days
    expect(est.estimatedDays).toBe(4);
    expect(est.durationLabel).toBe("~4 days");
  });

  it("shows 'starts tomorrow at 09:00' when today's window has already closed", () => {
    const est = estimateCampaignSendSchedule({
      totalLeads: 4,
      accounts: [
        {
          id: "acc-closed",
          from_email: "alex@acme.io",
          account_type: "workspace_paid",
          workspace_tier: "paid",
          detected_age_days: 400,
          healthy_weeks_completed: 6,
          minWaitMinutes: 3,
          maxWaitMinutes: 6,
          sentToday: 0,
        },
      ],
      sendWindow: { startHour: 9, endHour: 18 },
      daysOfWeek: [1, 2, 3, 4, 5],
      campaignTimezone: "UTC",
      // Tuesday 19:30 UTC -> 09:00-18:00 already closed
      now: new Date("2026-10-20T19:30:00.000Z"),
    });

    expect(est.isWindowOpenNow).toBe(false);
    expect(est.todaySends).toBe(0);
    expect(est.startLabel).toBe("starts tomorrow at 09:00");
    expect(est.summaryText).toContain("starts tomorrow at 09:00");
  });

  it("uses recipient timezone logic when leads specify an active local window", () => {
    // 2026-10-20 19:00 UTC is 15:00 America/New_York (inside 09:00-18:00 with 180 min left)
    const est = estimateCampaignSendSchedule({
      recipients: [
        { vars: { timezone: "America/New_York" } },
        { vars: { timezone: "America/New_York" } },
        { vars: { timezone: "America/New_York" } },
        { vars: { timezone: "America/New_York" } },
      ],
      accounts: [
        {
          id: "acc-ny",
          from_email: "alex@acme.io",
          account_type: "workspace_paid",
          workspace_tier: "paid",
          detected_age_days: 400,
          healthy_weeks_completed: 6,
          minWaitMinutes: 3,
          maxWaitMinutes: 6,
        },
      ],
      sendWindow: { startHour: 9, endHour: 18 },
      daysOfWeek: [1, 2, 3, 4, 5],
      campaignTimezone: "UTC",
      now: new Date("2026-10-20T19:00:00.000Z"),
    });

    expect(est.effectiveTimezone).toBe("America/New_York");
    expect(est.isWindowOpenNow).toBe(true);
    expect(est.windowMinutesLeftToday).toBe(180);
    expect(est.todaySends).toBe(4);
    expect(est.durationLabel).toBe("about 20 minutes");
  });
});
