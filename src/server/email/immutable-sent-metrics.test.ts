import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { db } from "@/server/db";
import { createEmailAccount } from "@/server/email/account-service";
import {
  createOutreachCampaign,
  getCampaignDetails,
  listCampaigns,
} from "@/server/email/campaign-service";
import { getUserUsageAndLimits } from "@/server/billing/limits";
import { recordWorkspaceLegalAcknowledgement } from "@/server/legal/acknowledgement";
import { startFreeTrialForUser } from "@/server/billing/trial";
import { CampaignDetailClient } from "@/app/app/outreach/[id]/campaign-detail-client";
import { OutreachDashboard } from "@/app/app/outreach/outreach-dashboard";

const { mockSendMail } = vi.hoisted(() => ({
  mockSendMail: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

vi.mock("@/server/queues", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/queues")>();
  return {
    ...actual,
    queueEmailSend: vi.fn().mockResolvedValue(false),
    queueEmailDispatch: vi.fn().mockResolvedValue(true),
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

import { sendSingleRecipientEmail } from "@/server/email/sending-engine";
import { sendSingleRecipientFollowup } from "@/server/email/sequence-service";
import * as UnsubscribeRoute from "@/app/api/v1/unsubscribe/[token]/route";

describe("Immutable Sent/Dispatched/Delivered Metrics & Migration", () => {
  let seq = 0;

  beforeEach(() => {
    vi.clearAllMocks();
    mockSendMail.mockImplementation(async () => ({
      messageId: `<immutable-${++seq}-${Date.now()}@agency.io>`,
    }));
  });

  it("send 4, unsubscribe 1 gives dispatched 4 and unsubscribed 1 across campaign list, Campaign Details, step table, and Analytics without altering billing quota", async () => {
    const userId = `u-metrics-${++seq}-${Date.now()}`;
    await db.users.create({
      data: {
        id: userId,
        email: `${userId}@agency.io`,
        name: "Metrics Owner",
        role: "user",
        status: "active",
        plan: "agency",
        email_verified_at: new Date(),
      },
    });
    await startFreeTrialForUser(userId, { trialDays: 14 });
    await recordWorkspaceLegalAcknowledgement(userId);

    const mailbox = await createEmailAccount(userId, {
      label: "Primary",
      from_name: "Alex",
      from_email: `alex-${seq}@agency.io`,
      smtp_host: "smtp.agency.io",
      smtp_port: 587,
      smtp_username: `alex-${seq}@agency.io`,
      smtp_password: "secret",
      imap_host: "imap.agency.io",
      imap_port: 993,
      imap_check_result: { ok: true, checkedAt: new Date() },
    });

    const created = await createOutreachCampaign(userId, {
      name: "Send 4 Unsub 1 Campaign",
      mode: "custom",
      senderAccountIds: [mailbox.id],
      recipientSource: "manual",
      subjectTemplate: "Hello {{first_name}}",
      bodyTemplate: "Hi {{first_name}}, pure note.",
      timezone: "UTC",
      sendWindow: { startHour: 0, endHour: 24 },
      daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
      launchNow: true,
      steps: [
        {
          step_no: 1,
          delay_days: 2,
          subject: "Re: Hello",
          body: "Follow-up 1",
        },
      ],
      recipients: [
        { email: "lead1@target.io", name: "Lead One" },
        { email: "lead2@target.io", name: "Lead Two" },
        { email: "lead3@target.io", name: "Lead Three" },
        { email: "lead4@target.io", name: "Lead Four" },
      ],
    });

    const recipients = await db.campaign_recipients.findMany({
      where: { campaign_id: created.campaign.id },
    });
    expect(recipients).toHaveLength(4);

    // Send all 4 initial emails (clear cooldown between mocked sends)
    for (const r of recipients) {
      await db.email_accounts.update({
        where: { id: mailbox.id },
        data: { next_allowed_at: null },
      });
      const res = await sendSingleRecipientEmail(r.id);
      expect(res).toHaveProperty("success", true);
    }

    // Wait briefly for fire-and-forget usage tracking to settle
    await new Promise((resolve) => setTimeout(resolve, 25));
    const usageBeforeUnsub = await getUserUsageAndLimits(userId);
    expect(usageBeforeUnsub.limits.monthly_outreach_emails.current).toBe(4);

    // Unsubscribe 1 lead via the real unsubscribe route
    const unsubLead = recipients[0];
    const unsubRes = await UnsubscribeRoute.GET(
      new NextRequest(`http://localhost:3000/api/v1/unsubscribe/${unsubLead.unsubscribe_token}`),
      { params: Promise.resolve({ token: unsubLead.unsubscribe_token }) }
    );
    expect(unsubRes.status).toBe(200);

    // 1. Campaign List shows dispatched=4, initialSent=4, unsubscribed=1
    const list = await listCampaigns(userId);
    expect(list).toHaveLength(1);
    expect(list[0].sentCount).toBe(4);
    expect(list[0].dispatchedCount).toBe(4);
    expect(list[0].initialSentCount).toBe(4);
    expect(list[0].unsubscribedCount).toBe(1);
    expect(list[0].bouncedCount).toBe(0);
    expect(list[0].repliesCount).toBe(0);

    // 2. Campaign Details shows dispatched=4, initialSent=4, unsubscribed=1, clear rates
    const details = await getCampaignDetails(userId, created.campaign.id);
    expect(details).not.toBeNull();
    expect(details!.stats.sent).toBe(4);
    expect(details!.stats.dispatched).toBe(4);
    expect(details!.stats.initialSent).toBe(4);
    expect(details!.stats.total).toBe(4);
    expect(details!.stats.unsubscribed).toBe(1);
    expect(details!.stats.unsubscribeRate).toBe("25.0");
    expect(details!.stats.replyRate).toBe("0.0");
    expect(details!.stats.bounceRate).toBe("0.0");

    // 3. Campaign Details UI (Analytics tiles + Step 0 / Step table) renders Dispatched=4, 100% Complete, Step 0 = 4/4, Unsubscribed = 1
    const detailHtml = renderToStaticMarkup(
      React.createElement(CampaignDetailClient, {
        campaignId: created.campaign.id,
        initialData: details as any,
      })
    );
    expect(detailHtml).toContain("Dispatched</span><div class=\"text-2xl font-bold text-fg mt-1\">4</div>");
    expect(detailHtml).toContain("100% Complete");
    expect(detailHtml).toContain("Unsubscribed</span><div class=\"text-2xl font-bold text-muted mt-1\">1</div>");
    expect(detailHtml).toContain("25.0% Rate");
    expect(detailHtml).toContain("4 <span class=\"text-xs font-normal text-muted\">/ 4 delivered</span>");
    expect(detailHtml).toContain("0 <span class=\"text-xs font-normal text-muted\">delivered</span>");

    // 4. Outreach Campaign List + Aggregate Analytics KPI renders Dispatched=4 and Do-Not-Email/unsubscribed=1
    const dashboardHtml = renderToStaticMarkup(
      React.createElement(OutreachDashboard, {
        initialCampaigns: list.map((c: any) => ({
          id: c.id,
          name: c.name,
          mode: c.mode,
          status: c.status,
          timezone: c.timezone,
          totalRecipients: c.totalRecipients,
          queuedCount: c.queuedCount,
          sentCount: c.sentCount,
          dispatchedCount: c.dispatchedCount,
          initialSentCount: c.initialSentCount,
          repliesCount: c.repliesCount,
          bouncedCount: c.bouncedCount,
          unsubscribedCount: c.unsubscribedCount,
          failedCount: c.failedCount,
          openedCount: c.openedCount,
        })),
      })
    );
    expect(dashboardHtml).toContain("Dispatched</span>");
    expect(dashboardHtml).toContain("<div class=\"text-2xl font-bold text-fg\">4</div>");
    expect(dashboardHtml).toContain("Do-Not-Email</span>");
    expect(dashboardHtml).toContain("25.0% unsubscribed");
    expect(dashboardHtml).toContain("1 unsubscribed");
    expect(dashboardHtml).toContain("100%");

    // 5. Billing quota remains unchanged at 4
    const usageAfterUnsub = await getUserUsageAndLimits(userId);
    expect(usageAfterUnsub.limits.monthly_outreach_emails.current).toBe(4);

    // 6. Follow-up step + reply + bounce keep separate metrics and accurate denominators
    const now = new Date(Date.now() + 3 * 86400_000);
    for (const r of [recipients[1], recipients[2]]) {
      await db.campaign_recipients.update({
        where: { id: r.id },
        data: { current_step: 0 },
      });
      await db.email_accounts.update({
        where: { id: mailbox.id },
        data: { next_allowed_at: null },
      });
      const fuRes = await sendSingleRecipientFollowup(r.id, now);
      expect(fuRes).toHaveProperty("success", true);
    }

    // Mark lead2 as replied and lead3 as bounced
    await db.campaign_recipients.update({
      where: { id: recipients[1].id },
      data: { status: "replied", replied_at: now, next_followup_at: null },
    });
    await db.campaign_recipients.update({
      where: { id: recipients[2].id },
      data: { status: "bounced", next_followup_at: null },
    });

    const afterOutcomes = await getCampaignDetails(userId, created.campaign.id);
    expect(afterOutcomes!.stats.dispatched).toBe(6); // 4 initial + 2 follow-ups
    expect(afterOutcomes!.stats.sent).toBe(6);
    expect(afterOutcomes!.stats.initialSent).toBe(4); // Progress still 4/4 (100%), not 150%
    expect(afterOutcomes!.stats.replied).toBe(1);
    expect(afterOutcomes!.stats.bounced).toBe(1);
    expect(afterOutcomes!.stats.unsubscribed).toBe(1);
    expect(afterOutcomes!.stats.replyRate).toBe("25.0");
    expect(afterOutcomes!.stats.bounceRate).toBe("25.0");
    expect(afterOutcomes!.stats.unsubscribeRate).toBe("25.0");
    expect(afterOutcomes!.steps[0].sent_count).toBe(2); // Step 1 delivered = 2
  });

  it("includes additive migration rebuilding outreach_campaigns and campaign_steps counts from email_messages", () => {
    const migrationPath = path.join(
      process.cwd(),
      "prisma",
      "migrations",
      "20261203030000_rebuild_campaign_sent_counts",
      "migration.sql"
    );
    const sql = fs.readFileSync(migrationPath, "utf8");
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS "dispatched_count"');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS "initial_sent_count"');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS "sent_count"');
    expect(sql).toContain('FROM "email_messages" em');
    expect(sql).toContain("em.\"direction\" = 'out'::\"MessageDirection\"");
    expect(sql).toContain("em.\"status\" = 'sent'::\"MessageStatus\"");
  });
});
