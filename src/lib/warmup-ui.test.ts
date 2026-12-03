import { describe, it, expect } from "vitest";
import {
  getWarmupDailyTarget,
  getWarmupStatusPillLabel,
  getWarmupStateKey,
  getActiveAccountsWithWarmupOff,
  getReplyCapabilityInfo,
} from "./warmup-ui";

describe("warmup-ui helpers", () => {
  it("computes status pill label for warming vs off accounts", () => {
    expect(getWarmupStatusPillLabel({ id: "1", status: "active", warmup_enabled: false })).toBe(
      "Warm-up Off"
    );
    expect(
      getWarmupStatusPillLabel({
        id: "1",
        status: "active",
        warmup_enabled: true,
        warmup_day: 1,
        warmup_start_limit: 10,
        warmup_daily_increment: 5,
        warmup_max_limit: 50,
      })
    ).toBe("Warming 10/day");

    expect(
      getWarmupDailyTarget({
        id: "1",
        status: "active",
        warmup_enabled: true,
        warmup_day: 3,
        warmup_start_limit: 10,
        warmup_daily_increment: 5,
        warmup_max_limit: 50,
      })
    ).toBe(20);
  });

  it("changes state key when warmup_enabled or status changes even with identical account count", () => {
    const before = [
      { id: "a", status: "active", warmup_enabled: false },
      { id: "b", status: "active", warmup_enabled: false },
    ];
    const afterToggle = [
      { id: "a", status: "active", warmup_enabled: true },
      { id: "b", status: "active", warmup_enabled: false },
    ];
    const afterPause = [
      { id: "a", status: "paused", warmup_enabled: true },
      { id: "b", status: "active", warmup_enabled: false },
    ];

    expect(getWarmupStateKey(before)).not.toBe(getWarmupStateKey(afterToggle));
    expect(getWarmupStateKey(afterToggle)).not.toBe(getWarmupStateKey(afterPause));
  });

  it("identifies active accounts with warm-up off for one-click pool activation", () => {
    const accounts = [
      { id: "1", status: "active", warmup_enabled: true },
      { id: "2", status: "active", warmup_enabled: false },
      { id: "3", status: "paused", warmup_enabled: false },
    ];
    const targets = getActiveAccountsWithWarmupOff(accounts);
    expect(targets.map((a) => a.id)).toEqual(["2"]);
  });

  it("derives reply detection badge strictly from real IMAP check data and never shows green without a successful check", () => {
    const workingWithPoll = getReplyCapabilityInfo({
      id: "1",
      status: "active",
      imap_host: "imap.gmail.com",
      has_imap_password: true,
      has_reply_detection: true,
      imap_check_status: "ok",
      imap_checked_at: "2026-12-03T10:00:00.000Z",
      last_polled_at: "2026-12-03T10:05:00.000Z",
    });
    expect(workingWithPoll.capable).toBe(true);
    expect(workingWithPoll.state).toBe("working");
    expect(workingWithPoll.variant).toBe("success");
    expect(workingWithPoll.badgeLabel).toContain("Working");
    expect(workingWithPoll.badgeLabel).toContain("Last polled");
    expect(workingWithPoll.tooltipContent).toContain("last polled");

    const workingCheckedOnly = getReplyCapabilityInfo({
      id: "1b",
      status: "active",
      imap_host: "imap.gmail.com",
      has_imap_password: true,
      has_reply_detection: true,
      imap_check_status: "ok",
      imap_checked_at: "2026-12-03T10:00:00.000Z",
      last_polled_at: null,
    });
    expect(workingCheckedOnly.capable).toBe(true);
    expect(workingCheckedOnly.state).toBe("working");
    expect(workingCheckedOnly.variant).toBe("success");
    expect(workingCheckedOnly.badgeLabel).toContain("Checked");

    const neverChecked = getReplyCapabilityInfo({
      id: "1c",
      status: "active",
      imap_host: "imap.gmail.com",
      has_imap_password: true,
      has_reply_detection: true,
      imap_check_status: null,
      last_polled_at: null,
    });
    expect(neverChecked.capable).toBe(false);
    expect(neverChecked.state).toBe("unchecked");
    expect(neverChecked.variant).not.toBe("success");
    expect(neverChecked.badgeLabel).toBe("IMAP not checked yet");

    const missingImap = getReplyCapabilityInfo({
      id: "2",
      status: "active",
      has_reply_detection: false,
    });
    expect(missingImap.capable).toBe(false);
    expect(missingImap.state).toBe("unchecked");
    expect(missingImap.variant).not.toBe("success");
    expect(missingImap.badgeLabel).toBe("Reply detection unavailable (IMAP not configured)");
    expect(missingImap.tooltipContent).toContain("Warm-up replies and stop-on-reply need IMAP");

    const oldOAuth = getReplyCapabilityInfo({
      id: "2b",
      provider: "gmail_api",
      status: "needs_attention",
      has_reply_detection: false,
      reply_detection_reason: "Reconnect with App Password",
    });
    expect(oldOAuth.capable).toBe(false);
    expect(oldOAuth.state).toBe("reconnect");
    expect(oldOAuth.variant).toBe("warning");
    expect(oldOAuth.badgeLabel).toBe("Reconnect with App Password");

    const imapProblem = getReplyCapabilityInfo({
      id: "3",
      status: "active",
      imap_host: "imap.gmail.com",
      has_imap_password: true,
      has_reply_detection: false,
      imap_check_status: "error",
      imap_check_error: "IMAP poll error (ETIMEDOUT) at 2026-12-01T16:45:00.000Z: Socket timeout",
      reply_detection_reason: "IMAP poll error (ETIMEDOUT) at 2026-12-01T16:45:00.000Z: Socket timeout",
    });
    expect(imapProblem.capable).toBe(false);
    expect(imapProblem.state).toBe("error");
    expect(imapProblem.variant).toBe("danger");
    expect(imapProblem.badgeLabel).toContain("Error:");
    expect(imapProblem.badgeLabel).toContain("ETIMEDOUT");
    expect(imapProblem.tooltipContent).toContain("ETIMEDOUT");
  });
});
