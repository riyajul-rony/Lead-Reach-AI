import { describe, it, expect, vi, beforeEach } from "vitest";
import { db } from "@/server/db";
import { logger } from "@/server/logger";
import { dispatchRunningCampaigns } from "@/server/email/sending-engine";
import { dispatchDueFollowups, saveCampaignSequence } from "@/server/email/sequence-service";
import { createEmailAccount } from "@/server/email/account-service";
import { computeCampaignWaitingSummary } from "@/server/email/dispatch-diagnostics";
import { startFreeTrialForUser } from "@/server/billing/trial";

vi.mock("@/server/queues", async (importOriginal) => {
  const actual = (await importOriginal()) as any;
  return {
    ...actual,
    queueEmailSend: vi.fn().mockResolvedValue(true),
    queueEmailDispatch: vi.fn().mockResolvedValue(true),
  };
});

function uid(prefix: string) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

describe("Dispatch Diagnostics & Campaign Waiting Summary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("collects sending window closed in Asia/Dhaka evening, logs one summary line, and computes 'Waiting: sending window opens at 09:00 Asia/Dhaka'", async () => {
    const infoSpy = vi.spyOn(logger, "info");
    const userId = uid("u-dhaka-diag");
    await db.users.create({
      data: { id: userId, email: `${userId}@example.com`, role: "user", email_verified_at: new Date() },
    });
    await startFreeTrialForUser(userId, { trialDays: 14 });

    const acc = await createEmailAccount(userId, {
      label: "Dhaka Inbox",
      from_email: `${userId}@agency.io`,
      smtp_host: "smtp.agency.io",
      smtp_port: 587,
      smtp_username: `${userId}@agency.io`,
      smtp_password: "secret",
      imap_host: "imap.agency.io",
      imap_port: 993,
    });

    const camp = await db.outreach_campaigns.create({
      data: {
        id: uid("camp-dhaka"),
        user_id: userId,
        name: "Dhaka Evening Campaign",
        mode: "custom",
        status: "running",
        timezone: "Asia/Dhaka",
        send_window: { startHour: 9, endHour: 18 },
        days_of_week: [1, 2, 3, 4, 5],
      },
    });
    await db.outreach_campaign_accounts.create({
      data: { campaign_id: camp.id, email_account_id: acc.id },
    });

    await db.campaign_recipients.create({
      data: {
        id: uid("rec-dhaka-1"),
        user_id: userId,
        campaign_id: camp.id,
        email: "lead1@example.com",
        assigned_account_id: acc.id,
        status: "queued",
        unsubscribe_token: uid("tok1"),
      },
    });
    await db.campaign_recipients.create({
      data: {
        id: uid("rec-dhaka-2"),
        user_id: userId,
        campaign_id: camp.id,
        email: "lead2@example.com",
        assigned_account_id: acc.id,
        status: "queued",
        unsubscribe_token: uid("tok2"),
      },
    });

    // Tuesday 19:30 Asia/Dhaka = 13:30 UTC (evening in Dhaka, outside 09:00-18:00)
    const dhakaEvening = new Date("2026-12-01T13:30:00.000Z");

    const res = await dispatchRunningCampaigns(dhakaEvening);
    expect(res.dispatched).toBe(0);
    expect(res.scheduled).toBe(0);
    expect(res.skipReasons.sending_window_closed_campaign_tz).toBeGreaterThanOrEqual(2);
    expect(res.blockedCampaignIds).toContain(camp.id);

    const summaryLogs = infoSpy.mock.calls.filter(
      (call) => call[1] === "Email dispatch tick had queued recipients but nothing was dispatched"
    );
    expect(summaryLogs).toHaveLength(1);
    expect((summaryLogs[0][0] as any).campaignIds).toContain(camp.id);
    expect((summaryLogs[0][0] as any).skipReasons.sending_window_closed_campaign_tz).toBeGreaterThanOrEqual(2);

    const waiting = await computeCampaignWaitingSummary({
      campaign: camp,
      queuedCount: 2,
      sendingCount: 0,
      now: dhakaEvening,
    });
    expect(waiting.reasonCode).toBe("sending_window_closed_campaign_tz");
    expect(waiting.waitingSummary).toBe("Waiting: sending window opens at 09:00 Asia/Dhaka");

    await db.outreach_campaigns.update({ where: { id: camp.id }, data: { status: "paused" } });
    infoSpy.mockRestore();
  });

  it("collects unverified email, rate-limited, inactive inbox, and no-capacity reasons accurately", async () => {
    const infoSpy = vi.spyOn(logger, "info");
    const now = new Date("2026-12-01T06:00:00.000Z"); // 12:00 Asia/Dhaka (Tuesday, open window)

    // User 1: email not verified
    const unverifiedUserId = uid("u-unverified");
    await db.users.create({
      data: { id: unverifiedUserId, email: `${unverifiedUserId}@example.com`, role: "user", email_verified_at: null },
    });
    await startFreeTrialForUser(unverifiedUserId, { trialDays: 14 });
    const unverifiedCamp = await db.outreach_campaigns.create({
      data: {
        id: uid("camp-unverified"),
        user_id: unverifiedUserId,
        name: "Unverified User Camp",
        status: "running",
        timezone: "Asia/Dhaka",
        send_window: { startHour: 9, endHour: 18 },
        days_of_week: [1, 2, 3, 4, 5],
      },
    });
    await db.campaign_recipients.create({
      data: {
        id: uid("rec-unv"),
        user_id: unverifiedUserId,
        campaign_id: unverifiedCamp.id,
        email: "unv@example.com",
        status: "queued",
        unsubscribe_token: uid("tok-unv"),
      },
    });

    // User 2: verified user, 1 account at daily capacity, 1 account rate-limited, 1 account inactive
    const capUserId = uid("u-cap");
    await db.users.create({
      data: { id: capUserId, email: `${capUserId}@example.com`, role: "user", email_verified_at: new Date() },
    });
    await startFreeTrialForUser(capUserId, { trialDays: 14 });
    const fullAcc = await db.email_accounts.create({
      data: {
        id: uid("acc-full"),
        user_id: capUserId,
        label: "Full Inbox",
        from_email: `${capUserId}-full@agency.io`,
        status: "active",
        hourly_limit: 1,
        daily_limit: 5,
        user_daily_limit: 5,
      },
    });
    // Record 1 sent in the last hour so hourly_limit: 1 is exhausted
    await db.email_messages.create({
      data: {
        user_id: capUserId,
        recipient_id: uid("prior-rec"),
        email_account_id: fullAcc.id,
        direction: "out",
        kind: "initial",
        status: "sent",
        sent_at: new Date("2026-12-01T05:30:00.000Z"),
      },
    });

    const rateLimitedAcc = await db.email_accounts.create({
      data: {
        id: uid("acc-rl"),
        user_id: capUserId,
        label: "Rate Limited Inbox",
        from_email: `${capUserId}-rl@agency.io`,
        status: "active",
        rate_limited_until: new Date("2026-12-02T00:00:00.000Z"),
      },
    });

    const pausedAcc = await db.email_accounts.create({
      data: {
        id: uid("acc-paused"),
        user_id: capUserId,
        label: "Paused Inbox",
        from_email: `${capUserId}-paused@agency.io`,
        status: "needs_attention",
      },
    });

    const capCamp = await db.outreach_campaigns.create({
      data: {
        id: uid("camp-cap"),
        user_id: capUserId,
        name: "Capacity Camp",
        status: "running",
        timezone: "Asia/Dhaka",
        send_window: { startHour: 9, endHour: 18 },
        days_of_week: [1, 2, 3, 4, 5],
        source_ref: { sender_account_ids: [fullAcc.id] },
      },
    });
    const inactiveCamp = await db.outreach_campaigns.create({
      data: {
        id: uid("camp-inactive"),
        user_id: capUserId,
        name: "Inactive Account Camp",
        status: "running",
        timezone: "Asia/Dhaka",
        send_window: { startHour: 9, endHour: 18 },
        days_of_week: [1, 2, 3, 4, 5],
        source_ref: { sender_account_ids: [pausedAcc.id] },
      },
    });

    await db.campaign_recipients.create({
      data: {
        id: uid("rec-full"),
        user_id: capUserId,
        campaign_id: capCamp.id,
        assigned_account_id: fullAcc.id,
        email: "full@example.com",
        status: "queued",
        unsubscribe_token: uid("tok-full"),
      },
    });
    await db.campaign_recipients.create({
      data: {
        id: uid("rec-rl"),
        user_id: capUserId,
        campaign_id: capCamp.id,
        assigned_account_id: rateLimitedAcc.id,
        email: "rl@example.com",
        status: "queued",
        unsubscribe_token: uid("tok-rl"),
      },
    });
    await db.campaign_recipients.create({
      data: {
        id: uid("rec-paused"),
        user_id: capUserId,
        campaign_id: inactiveCamp.id,
        assigned_account_id: pausedAcc.id,
        email: "paused@example.com",
        status: "queued",
        unsubscribe_token: uid("tok-paused"),
      },
    });

    const res = await dispatchRunningCampaigns(now);
    expect(res.dispatched).toBe(0);
    expect(res.scheduled).toBe(0);
    expect(res.skipReasons.email_not_verified).toBeGreaterThanOrEqual(1);
    expect(res.skipReasons.no_inbox_capacity).toBeGreaterThanOrEqual(1);
    expect(res.skipReasons.account_rate_limited).toBeGreaterThanOrEqual(1);
    expect(res.skipReasons.inbox_inactive_or_unhealthy).toBeGreaterThanOrEqual(1);

    const capWaiting = await computeCampaignWaitingSummary({
      campaign: capCamp,
      queuedCount: 1,
      sendingCount: 0,
      now,
    });
    expect(capWaiting.reasonCode).toBe("no_inbox_capacity");
    expect(capWaiting.waitingSummary).toContain("Waiting: no inbox capacity until");

    await db.outreach_campaigns.update({ where: { id: unverifiedCamp.id }, data: { status: "paused" } });
    await db.outreach_campaigns.update({ where: { id: capCamp.id }, data: { status: "paused" } });
    await db.outreach_campaigns.update({ where: { id: inactiveCamp.id }, data: { status: "paused" } });
    infoSpy.mockRestore();
  });

  it("collects recipient_not_due and lead window closed in follow-up dispatch diagnostics", async () => {
    const infoSpy = vi.spyOn(logger, "info");
    const now = new Date("2026-12-01T13:30:00.000Z"); // 19:30 Asia/Dhaka, 08:30 America/New_York (closed for 9-18!)
    const userId = uid("u-fu-diag");
    await db.users.create({
      data: { id: userId, email: `${userId}@example.com`, role: "user", email_verified_at: new Date() },
    });
    await startFreeTrialForUser(userId, { trialDays: 14 });

    const acc = await createEmailAccount(userId, {
      label: "FU Diag Inbox",
      from_email: `${userId}@agency.io`,
      smtp_host: "smtp.agency.io",
      smtp_port: 587,
      smtp_username: `${userId}@agency.io`,
      smtp_password: "secret",
      imap_host: "imap.agency.io",
      imap_port: 993,
      imap_check_result: { ok: true, checkedAt: now },
    });

    const camp = await db.outreach_campaigns.create({
      data: {
        id: uid("camp-fu-diag"),
        user_id: userId,
        name: "Follow-up Diagnostics",
        status: "running",
        timezone: "UTC",
        send_window: { startHour: 9, endHour: 18 },
        days_of_week: [1, 2, 3, 4, 5],
        source_ref: { sender_account_ids: [acc.id] },
      },
    });
    await saveCampaignSequence(userId, camp.id, "Seq", [
      { step_no: 1, delay_days: 2, mode: "custom", subject_template: "Re: Hi", body_template: "Checking in" },
    ]);

    // Recipient 1: due now, but lead timezone is America/New_York (08:30 AM -> closed for 09:00-18:00)
    await db.campaign_recipients.create({
      data: {
        id: uid("rec-fu-ny"),
        user_id: userId,
        campaign_id: camp.id,
        assigned_account_id: acc.id,
        email: "fu-ny@example.com",
        vars: { timezone: "America/New_York" },
        status: "sent",
        current_step: 0,
        sent_at: new Date("2026-11-28T12:00:00.000Z"),
        next_followup_at: new Date("2026-12-01T12:00:00.000Z"),
        unsubscribe_token: uid("tok-fu-ny"),
      },
    });

    const res = await dispatchDueFollowups(now);
    expect(res.dispatched).toBe(0);
    expect(res.scheduled).toBe(0);
    expect(res.skipReasons.sending_window_closed_lead_tz).toBeGreaterThanOrEqual(1);
    expect(res.blockedCampaignIds).toContain(camp.id);

    const logs = infoSpy.mock.calls.filter(
      (c) => c[1] === "Follow-up dispatch tick had waiting recipients but nothing was dispatched"
    );
    expect(logs).toHaveLength(1);

    await db.outreach_campaigns.update({ where: { id: camp.id }, data: { status: "paused" } });
    infoSpy.mockRestore();
  });
});
