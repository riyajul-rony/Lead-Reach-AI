import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { db } from "@/server/db";
import { getUserUsageAndLimits } from "@/server/billing/limits";
import { trackUsageIncrement } from "@/server/billing/usage-tracker";
import {
  getCampaignDetails,
  listCampaigns,
} from "@/server/email/campaign-service";
import { OutreachDashboard } from "@/app/app/outreach/outreach-dashboard";
import { CampaignDetailClient } from "@/app/app/outreach/[id]/campaign-detail-client";

const { mockSession, mockQueueEmailSend, mockRemoveQueuedJobs, mockSendMail } = vi.hoisted(() => ({
  mockSession: vi.fn(),
  mockQueueEmailSend: vi.fn().mockResolvedValue(true),
  mockRemoveQueuedJobs: vi.fn().mockResolvedValue(2),
  mockSendMail: vi.fn().mockResolvedValue({ messageId: "<soft-del-test@agency.io>" }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("@/server/auth/session", () => ({
  getSessionUser: () => mockSession(),
}));

vi.mock("@/server/queues", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/queues")>();
  return {
    ...actual,
    queueEmailSend: (...args: any[]) => mockQueueEmailSend(...args),
    queueEmailDispatch: vi.fn().mockResolvedValue(true),
    removeQueuedEmailSendJobs: (...args: any[]) => mockRemoveQueuedJobs(...args),
  };
});

vi.mock("nodemailer", () => ({
  default: {
    createTransport: vi.fn(() => ({
      verify: vi.fn().mockResolvedValue(true),
      sendMail: mockSendMail,
      close: vi.fn(),
    })),
  },
}));

import { dispatchRunningCampaigns, sendSingleRecipientEmail } from "@/server/email/sending-engine";
import { dispatchDueFollowups, sendSingleRecipientFollowup } from "@/server/email/sequence-service";
import * as CampaignRoute from "@/app/api/v1/outreach/campaigns/[id]/route";
import * as UnsubscribeRoute from "@/app/api/v1/unsubscribe/[token]/route";

describe("Prompt 24: Campaign soft delete, cancellation, scheduler exclusion & history preservation", () => {
  let seq = 0;

  beforeEach(() => {
    vi.clearAllMocks();
    mockQueueEmailSend.mockResolvedValue(true);
    mockSendMail.mockResolvedValue({ messageId: `<soft-del-${++seq}@agency.io>` });
  });

  async function seedUserAndMailbox() {
    const userId = `u-p24-${++seq}-${Date.now()}`;
    await db.users.create({
      data: {
        id: userId,
        email: `${userId}@agency.io`,
        name: "Prompt 24 User",
        role: "user",
        status: "active",
        plan: "agency",
        email_verified_at: new Date(),
      },
    });
    mockSession.mockResolvedValue({
      user: {
        id: userId,
        email: `${userId}@agency.io`,
        name: "Prompt 24 User",
        email_verified_at: new Date(),
      },
    });
    const mailbox = await db.email_accounts.create({
      data: {
        user_id: userId,
        label: "Sender",
        from_name: "Sender",
        from_email: `sender-${seq}@agency.io`,
        provider: "smtp",
        status: "active",
        imap_check_status: "ok",
        daily_limit: 50,
        hourly_limit: 25,
      },
    });
    return { userId, mailbox };
  }

  it("rejects deleting a running campaign until paused, then soft-deletes and cancels queued sends & follow-ups", async () => {
    const { userId, mailbox } = await seedUserAndMailbox();

    const campaign = await db.outreach_campaigns.create({
      data: {
        user_id: userId,
        name: "Test Campaign To Delete",
        mode: "custom",
        status: "running",
        timezone: "UTC",
        send_window: { startHour: 0, endHour: 24 },
        days_of_week: [1, 2, 3, 4, 5, 6, 7],
        source_ref: { sender_account_ids: [mailbox.id] },
        dispatched_count: 1,
        initial_sent_count: 1,
      },
    });

    await db.campaign_steps.create({
      data: {
        campaign_id: campaign.id,
        step_no: 1,
        delay_days: 2,
        mode: "custom",
        subject_template: "Re: Follow up",
        body_template: "Checking in",
      },
    });

    const queuedRec = await db.campaign_recipients.create({
      data: {
        user_id: userId,
        campaign_id: campaign.id,
        email: `queued-${seq}@target.io`,
        assigned_account_id: mailbox.id,
        status: "queued",
        current_step: 0,
        unsubscribe_token: `unsub-q-${++seq}`,
      },
    });

    const sentRec = await db.campaign_recipients.create({
      data: {
        user_id: userId,
        campaign_id: campaign.id,
        email: `sent-${seq}@target.io`,
        assigned_account_id: mailbox.id,
        status: "sent",
        current_step: 0,
        next_followup_at: new Date(Date.now() - 60_000), // already due!
        unsubscribe_token: `unsub-s-${++seq}`,
      },
    });

    await db.email_messages.create({
      data: {
        user_id: userId,
        recipient_id: sentRec.id,
        email_account_id: mailbox.id,
        direction: "out",
        kind: "initial",
        step_no: 0,
        message_id: `<initial-sent-${seq}@agency.io>`,
        status: "sent",
        sent_at: new Date(),
      },
    });

    await db.suppressions.create({
      data: {
        user_id: userId,
        email: `existing-supp-${seq}@target.io`,
        reason: "unsubscribed",
        source_campaign_id: campaign.id,
      },
    });

    await trackUsageIncrement(userId, "monthly_outreach_emails", 1);

    // 1. Running campaign cannot be deleted directly
    const runningDeleteRes = await CampaignRoute.DELETE(
      new NextRequest(`http://localhost/api/v1/outreach/campaigns/${campaign.id}`, {
        method: "DELETE",
      }),
      { params: Promise.resolve({ id: campaign.id }) }
    );
    expect(runningDeleteRes.status).toBe(400);
    const runningErr = await runningDeleteRes.json();
    expect(runningErr.error).toContain("Pause");

    // 2. Pause the campaign first, then delete
    const pauseRes = await CampaignRoute.PATCH(
      new NextRequest(`http://localhost/api/v1/outreach/campaigns/${campaign.id}`, {
        method: "PATCH",
        body: JSON.stringify({ status: "paused" }),
      }),
      { params: Promise.resolve({ id: campaign.id }) }
    );
    expect(pauseRes.status).toBe(200);

    const deleteRes = await CampaignRoute.DELETE(
      new NextRequest(`http://localhost/api/v1/outreach/campaigns/${campaign.id}`, {
        method: "DELETE",
      }),
      { params: Promise.resolve({ id: campaign.id }) }
    );
    expect(deleteRes.status).toBe(200);

    // Soft delete: row still exists in DB with deleted_at set
    const rawRow = await db.outreach_campaigns.findUnique({ where: { id: campaign.id } });
    expect(rawRow).not.toBeNull();
    expect(rawRow.deleted_at).toBeTruthy();

    // Pending initial sends and follow-ups are cancelled
    const updatedQueued = await db.campaign_recipients.findUnique({ where: { id: queuedRec.id } });
    expect(updatedQueued.status).toBe("skipped");
    expect(updatedQueued.next_followup_at).toBeNull();

    const updatedSent = await db.campaign_recipients.findUnique({ where: { id: sentRec.id } });
    expect(updatedSent.status).toBe("sent");
    expect(updatedSent.next_followup_at).toBeNull();
    expect(mockRemoveQueuedJobs).toHaveBeenCalled();

    // Send logs, suppressions, and quota history stay intact
    const logs = await db.email_messages.findMany({ where: { recipient_id: sentRec.id } });
    expect(logs).toHaveLength(1);
    const suppressionsCount = await db.suppressions.count({ where: { user_id: userId } });
    expect(suppressionsCount).toBe(1);
    const usage = await getUserUsageAndLimits(userId);
    expect(usage.limits.monthly_outreach_emails.current).toBe(1);
    expect(usage.limits.max_campaigns.current).toBe(0);

    // List & Details & API GET ignore deleted campaign
    const list = await listCampaigns(userId);
    expect(list.find((c: any) => c.id === campaign.id)).toBeUndefined();
    const details = await getCampaignDetails(userId, campaign.id);
    expect(details).toBeNull();
    const apiGet = await CampaignRoute.GET(
      new NextRequest(`http://localhost/api/v1/outreach/campaigns/${campaign.id}`),
      { params: Promise.resolve({ id: campaign.id }) }
    );
    expect(apiGet.status).toBe(404);

    // Unsubscribe link from the deleted campaign still works and records suppression
    const unsubRes = await UnsubscribeRoute.GET(
      new NextRequest(`http://localhost/api/v1/unsubscribe/${sentRec.unsubscribe_token}`),
      { params: Promise.resolve({ token: sentRec.unsubscribe_token }) }
    );
    expect(unsubRes.status).toBe(200);
    const suppAfterUnsub = await db.suppressions.findFirst({
      where: { user_id: userId, email: sentRec.email },
    });
    expect(suppAfterUnsub).not.toBeNull();
  });

  it("scheduler and follow-up dispatcher completely ignore soft-deleted campaigns even if status were running", async () => {
    const { userId, mailbox } = await seedUserAndMailbox();

    // Simulate a deleted campaign that somehow still had status: "running" and queued/due recipients
    const ghostDeleted = await db.outreach_campaigns.create({
      data: {
        user_id: userId,
        name: "Deleted Ghost Campaign",
        mode: "custom",
        status: "running",
        deleted_at: new Date(),
        timezone: "UTC",
        send_window: { startHour: 0, endHour: 24 },
        days_of_week: [1, 2, 3, 4, 5, 6, 7],
        source_ref: { sender_account_ids: [mailbox.id] },
      },
    });

    await db.campaign_steps.create({
      data: {
        campaign_id: ghostDeleted.id,
        step_no: 1,
        delay_days: 1,
        mode: "custom",
        subject_template: "Re: Followup",
        body_template: "Should never send",
      },
    });

    const ghostQueued = await db.campaign_recipients.create({
      data: {
        user_id: userId,
        campaign_id: ghostDeleted.id,
        email: `ghost-q-${seq}@target.io`,
        assigned_account_id: mailbox.id,
        status: "queued",
        current_step: 0,
        unsubscribe_token: `ghost-uq-${++seq}`,
      },
    });

    const ghostDueFollowup = await db.campaign_recipients.create({
      data: {
        user_id: userId,
        campaign_id: ghostDeleted.id,
        email: `ghost-f-${seq}@target.io`,
        assigned_account_id: mailbox.id,
        status: "sent",
        current_step: 0,
        next_followup_at: new Date(Date.now() - 60_000),
        unsubscribe_token: `ghost-uf-${++seq}`,
      },
    });

    const dispatchRes = await dispatchRunningCampaigns(new Date());
    expect(dispatchRes.dispatched).toBe(0);
    expect(dispatchRes.scheduled).toBe(0);

    const fuDispatchRes = await dispatchDueFollowups(new Date());
    expect(fuDispatchRes.dispatched).toBe(0);
    expect(fuDispatchRes.scheduled).toBe(0);

    const singleInitial = await sendSingleRecipientEmail(ghostQueued.id);
    expect(singleInitial.skipped).toBe(true);

    const singleFollowup = await sendSingleRecipientFollowup(ghostDueFollowup.id);
    expect(singleFollowup.skipped).toBe(true);

    expect(mockQueueEmailSend).not.toHaveBeenCalled();
    expect(mockSendMail).not.toHaveBeenCalled();
  });

  it("renders Delete actions in campaign list and campaign detail UI", () => {
    const dashboardHtml = renderToStaticMarkup(
      React.createElement(OutreachDashboard, {
        initialCampaigns: [
          {
            id: "camp-ui-1",
            name: "Paused Test Campaign",
            mode: "custom",
            status: "paused",
            totalRecipients: 10,
            queuedCount: 5,
            sentCount: 5,
            repliesCount: 1,
            bouncedCount: 0,
            unsubscribedCount: 0,
            failedCount: 0,
            openedCount: 2,
          },
        ],
      })
    );
    expect(dashboardHtml).toContain("More actions for Paused Test Campaign");

    const detailHtml = renderToStaticMarkup(
      React.createElement(CampaignDetailClient, {
        campaignId: "camp-ui-1",
        initialData: {
          campaign: {
            id: "camp-ui-1",
            name: "Paused Test Campaign",
            status: "paused",
            mode: "custom",
            timezone: "UTC",
            send_window: { startHour: 9, endHour: 18 },
            days_of_week: [1, 2, 3, 4, 5],
          },
          stats: {
            total: 10,
            queued: 5,
            sent: 5,
            replied: 1,
            bounced: 0,
            unsubscribed: 0,
            failed: 0,
            replyRate: "20.0",
            bounceRate: "0.0",
          },
          senderAccounts: [],
          recipients: [],
          steps: [],
        },
      })
    );
    expect(detailHtml).toContain("Delete");
  });
});
