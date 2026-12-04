import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  summarizeSendingInterval,
  resolveCampaignJitterFromIntervals,
  resolveIntervalBoundsSeconds,
} from "./sending-interval";
import { resolveAccountJitterBounds } from "@/server/email/send-jitter";
import { db } from "@/server/db";
import { createOutreachCampaign } from "@/server/email/campaign-service";
import { readFileSync } from "node:fs";
import path from "node:path";

describe("Prompt 19 (B-11b): Single Source of Truth for Sending Interval & Jitter", () => {
  const origEnv = {
    min: process.env.SEND_JITTER_MIN_SECONDS,
    max: process.env.SEND_JITTER_MAX_SECONDS,
  };

  beforeEach(() => {
    delete process.env.SEND_JITTER_MIN_SECONDS;
    delete process.env.SEND_JITTER_MAX_SECONDS;
  });

  afterEach(() => {
    if (origEnv.min === undefined) delete process.env.SEND_JITTER_MIN_SECONDS;
    else process.env.SEND_JITTER_MIN_SECONDS = origEnv.min;
    if (origEnv.max === undefined) delete process.env.SEND_JITTER_MAX_SECONDS;
    else process.env.SEND_JITTER_MAX_SECONDS = origEnv.max;
  });

  it("keeps Step 3, Step 5 Review, campaign jitter payload, Campaign Detail, and scheduler bounds identical", async () => {
    const alloc = { minWaitMinutes: 3, maxWaitMinutes: 6 };

    // 1. Step 3 & Step 5 Review share summarizeSendingInterval
    const wizardSummary = summarizeSendingInterval([alloc]);
    expect(wizardSummary.minSeconds).toBe(180);
    expect(wizardSummary.maxSeconds).toBe(360);
    expect(wizardSummary.displayText).toBe("3-6 min plus small random jitter");

    // 2. Payload submitted to campaign API matches Step 3 exactly (180-360s)
    const submitJitter = resolveCampaignJitterFromIntervals([alloc]);
    expect(submitJitter).toEqual({ jitterMinSec: 180, jitterMaxSec: 360 });

    // 3. Create campaign and verify persisted account + campaign match scheduler & detail view
    const userId = `user-interval-${Date.now()}`;
    const acc = await db.email_accounts.create({
      data: {
        id: `acc-interval-${Date.now()}`,
        user_id: userId,
        provider: "smtp",
        label: "Interval Inbox",
        from_email: "sender@acme.io",
        status: "active",
        min_gap_seconds: 180,
        max_gap_seconds: 420,
      },
    });

    const created = await createOutreachCampaign(userId, {
      name: "Interval Sync Campaign",
      mode: "custom",
      recipientSource: "manual",
      senderAccountIds: [acc.id],
      recipients: [{ email: "lead@target.io" }],
      subjectTemplate: "Quick hello",
      bodyTemplate: "Hi there",
      timezone: "UTC",
      jitterMinSec: submitJitter.jitterMinSec,
      jitterMaxSec: submitJitter.jitterMaxSec,
      launchNow: false,
      accountAllocations: [
        {
          accountId: acc.id,
          leadCount: 1,
          minWaitMinutes: alloc.minWaitMinutes,
          maxWaitMinutes: alloc.maxWaitMinutes,
        },
      ],
    });

    const updatedAcc = await db.email_accounts.findUnique({ where: { id: acc.id } });
    const schedulerBounds = resolveAccountJitterBounds(updatedAcc, created.campaign);
    const detailSummary = summarizeSendingInterval(
      updatedAcc ? [updatedAcc] : [],
      created.campaign
    );

    expect(schedulerBounds).toEqual({ minSeconds: 180, maxSeconds: 360 });
    expect(detailSummary.minSeconds).toBe(schedulerBounds.minSeconds);
    expect(detailSummary.maxSeconds).toBe(schedulerBounds.maxSeconds);
    expect(detailSummary.displayText).toBe(wizardSummary.displayText);
  });

  it("also handles non-default presets (e.g. 2.5-4 min Fast) without hardcoded 3-7 min mismatch", () => {
    const fastAlloc = { minWaitMinutes: 2.5, maxWaitMinutes: 4 };
    const summary = summarizeSendingInterval([fastAlloc]);
    const schedulerBounds = resolveIntervalBoundsSeconds(fastAlloc);

    expect(schedulerBounds).toEqual({ minSeconds: 150, maxSeconds: 240 });
    expect(summary.displayText).toBe("2.5-4 min plus small random jitter");

    const wizardSource = readFileSync(
      path.join(process.cwd(), "src", "app", "app", "outreach", "new", "outreach-wizard.tsx"),
      "utf8"
    );
    expect(wizardSource).not.toContain("3 to 7 minutes");
    expect(wizardSource).toContain("sendingIntervalSummary.displayText");
  });
});
