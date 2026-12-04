import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { db } from "@/server/db";
import { getDraftCampaignForWizard } from "@/server/email/campaign-service";
import { DuplicateCampaignDialog } from "@/components/outreach/duplicate-campaign-dialog";
import { OutreachWizard } from "@/app/app/outreach/new/outreach-wizard";

const { mockSession, mockQueueEmailDispatch } = vi.hoisted(() => ({
  mockSession: vi.fn(),
  mockQueueEmailDispatch: vi.fn().mockResolvedValue(true),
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
    queueEmailDispatch: (...args: any[]) => mockQueueEmailDispatch(...args),
  };
});

import * as DuplicateRoute from "@/app/api/v1/outreach/campaigns/[id]/duplicate/route";
import * as CampaignRoute from "@/app/api/v1/outreach/campaigns/[id]/route";

describe("Prompt 25: Campaign duplicate, clean draft, exclusions & draft PATCH guard", () => {
  let seq = 0;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  async function seedUser() {
    const userId = `u-p25-${++seq}-${Date.now()}`;
    await db.users.create({
      data: {
        id: userId,
        email: `${userId}@agency.io`,
        name: "Prompt 25 User",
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
        name: "Prompt 25 User",
        email_verified_at: new Date(),
      },
    });
    return userId;
  }

  it("creates a clean draft 'Copy of <name>' with settings, sequence, A/B variants, and active mailboxes (excluding deleted/disconnected)", async () => {
    const userId = await seedUser();

    const activeMailbox = await db.email_accounts.create({
      data: {
        user_id: userId,
        label: "Active SMTP",
        from_email: `active-${seq}@agency.io`,
        provider: "smtp",
        status: "active",
        imap_check_status: "ok",
      },
    });
    const pausedMailbox = await db.email_accounts.create({
      data: {
        user_id: userId,
        label: "Paused SMTP",
        from_email: `paused-${seq}@agency.io`,
        provider: "smtp",
        status: "paused",
      },
    });
    const legacyOAuthMailbox = await db.email_accounts.create({
      data: {
        user_id: userId,
        label: "Legacy OAuth",
        from_email: `oauth-${seq}@gmail.com`,
        provider: "gmail_api",
        status: "active",
      },
    });

    const deletedMailboxId = "ea-deleted-missing-id";

    const source = await db.outreach_campaigns.create({
      data: {
        user_id: userId,
        name: "Q4 Agency Outreach",
        mode: "custom",
        status: "completed",
        recipient_source: "leads",
        source_ref: {
          sender_account_ids: [
            activeMailbox.id,
            pausedMailbox.id,
            legacyOAuthMailbox.id,
            deletedMailboxId,
          ],
          suppressed_filtered: 4,
        },
        subject_template: "Hi {{company_name}}",
        body_template: "Body A",
        send_window: { startHour: 8, endHour: 17 },
        timezone: "America/New_York",
        jitter_min_sec: 180,
        jitter_max_sec: 360,
        tracking_open: true,
        tracking_click: false,
        preset_mode: "safe",
        days_of_week: [1, 2, 3],
        dispatched_count: 42,
        initial_sent_count: 25,
        launched_at: new Date(),
        completed_at: new Date(),
      },
    });

    await db.outreach_campaign_accounts.createMany({
      data: [
        { campaign_id: source.id, email_account_id: activeMailbox.id },
        { campaign_id: source.id, email_account_id: pausedMailbox.id },
        { campaign_id: source.id, email_account_id: legacyOAuthMailbox.id },
        { campaign_id: source.id, email_account_id: deletedMailboxId },
      ],
    });

    await db.campaign_steps.create({
      data: {
        campaign_id: source.id,
        step_no: 1,
        delay_days: 4,
        mode: "custom",
        subject_template: "Re: {{previous_subject}}",
        body_template: "Follow-up 1",
        sent_count: 17,
      },
    });

    await db.campaign_variants.createMany({
      data: [
        {
          campaign_id: source.id,
          step_no: 0,
          label: "A",
          subject_template: "Hi {{company_name}}",
          body_template: "Body A",
          weight: 50,
          is_active: true,
        },
        {
          campaign_id: source.id,
          step_no: 0,
          label: "B",
          subject_template: "Quick idea for {{company_name}}",
          body_template: "Body B",
          weight: 50,
          is_active: true,
        },
      ],
    });

    const sourceRec = await db.campaign_recipients.create({
      data: {
        user_id: userId,
        campaign_id: source.id,
        email: `lead-${seq}@target.io`,
        status: "replied",
        replied_at: new Date(),
        sent_at: new Date(),
        open_count: 3,
        unsubscribe_token: `tok-src-${++seq}`,
      },
    });

    await db.email_messages.create({
      data: {
        user_id: userId,
        recipient_id: sourceRec.id,
        email_account_id: activeMailbox.id,
        direction: "out",
        kind: "initial",
        step_no: 0,
        message_id: `<orig-${seq}@agency.io>`,
        status: "sent",
        sent_at: new Date(),
      },
    });

    const res = await DuplicateRoute.POST(
      new NextRequest(`http://localhost/api/v1/outreach/campaigns/${source.id}/duplicate`, {
        method: "POST",
        body: JSON.stringify({ includeLeads: false }),
      }),
      { params: Promise.resolve({ id: source.id }) }
    );
    expect(res.status).toBe(201);
    const json = await res.json();
    const copy = json.data.campaign;

    expect(copy.id).not.toBe(source.id);
    expect(copy.name).toBe("Copy of Q4 Agency Outreach");
    expect(copy.status).toBe("draft");
    expect(copy.launched_at).toBeNull();
    expect(copy.completed_at).toBeNull();
    expect(copy.dispatched_count).toBe(0);
    expect(copy.initial_sent_count).toBe(0);
    expect(copy.timezone).toBe("America/New_York");
    expect(copy.send_window).toEqual({ startHour: 8, endHour: 17 });
    expect(copy.days_of_week).toEqual([1, 2, 3]);
    expect(copy.tracking_open).toBe(true);
    expect(copy.preset_mode).toBe("safe");

    // Excluded deleted/disconnected/paused mailboxes reported
    expect(json.data.excludedMailboxesCount).toBe(3);
    expect(json.data.recipientsCount).toBe(0);

    // Copied sequence step has sent_count = 0
    const copiedSteps = await db.campaign_steps.findMany({ where: { campaign_id: copy.id } });
    expect(copiedSteps).toHaveLength(1);
    expect(copiedSteps[0].delay_days).toBe(4);
    expect(copiedSteps[0].sent_count).toBe(0);

    // Copied A/B variants
    const copiedVariants = await db.campaign_variants.findMany({ where: { campaign_id: copy.id } });
    expect(copiedVariants).toHaveLength(2);

    // Never auto-dispatched & never copied recipients or email logs
    expect(mockQueueEmailDispatch).not.toHaveBeenCalled();
    const copiedRecs = await db.campaign_recipients.findMany({ where: { campaign_id: copy.id } });
    expect(copiedRecs).toHaveLength(0);

    // Wizard loader returns full clean draft
    const wizardData = await getDraftCampaignForWizard(userId, copy.id);
    expect(wizardData && "campaign" in wizardData).toBe(true);
    if (wizardData && "campaign" in wizardData && wizardData.campaign) {
      expect(wizardData.campaign.senderAccountIds).toEqual([activeMailbox.id]);
      expect(wizardData.campaign.steps).toHaveLength(1);
      expect(wizardData.campaign.variants).toHaveLength(2);
    }
  });

  it("with includeLeads=true copies clean queued leads and excludes suppressed, unsubscribed, and hard-bounced recipients", async () => {
    const userId = await seedUser();

    const mailbox = await db.email_accounts.create({
      data: {
        user_id: userId,
        label: "Primary",
        from_email: `primary-${seq}@agency.io`,
        provider: "smtp",
        status: "active",
        imap_check_status: "ok",
      },
    });

    const source = await db.outreach_campaigns.create({
      data: {
        user_id: userId,
        name: "Lead Copy Source",
        mode: "custom",
        status: "paused",
        timezone: "UTC",
        source_ref: { sender_account_ids: [mailbox.id] },
      },
    });

    await db.outreach_campaign_accounts.create({
      data: { campaign_id: source.id, email_account_id: mailbox.id },
    });

    // Clean lead (even if previously sent/replied, copied cleanly as queued with zero stats)
    await db.campaign_recipients.create({
      data: {
        user_id: userId,
        campaign_id: source.id,
        email: "clean@target.io",
        name: "Clean Prospect",
        status: "replied",
        replied_at: new Date(),
        sent_at: new Date(),
        open_count: 5,
        click_count: 2,
        thread_message_id: "<old-thread@agency.io>",
        unsubscribe_token: `u-clean-${++seq}`,
      },
    });

    // Unsubscribed
    await db.campaign_recipients.create({
      data: {
        user_id: userId,
        campaign_id: source.id,
        email: "unsub@target.io",
        status: "unsubscribed",
        unsubscribe_token: `u-unsub-${++seq}`,
      },
    });

    // Hard bounced
    await db.campaign_recipients.create({
      data: {
        user_id: userId,
        campaign_id: source.id,
        email: "bounced@target.io",
        status: "bounced",
        unsubscribe_token: `u-bounce-${++seq}`,
      },
    });

    // Suppressed manually
    await db.campaign_recipients.create({
      data: {
        user_id: userId,
        campaign_id: source.id,
        email: "manualsupp@target.io",
        status: "sent",
        unsubscribe_token: `u-supp-${++seq}`,
      },
    });
    await db.suppressions.create({
      data: {
        user_id: userId,
        email: "manualsupp@target.io",
        reason: "manual",
      },
    });

    const res = await DuplicateRoute.POST(
      new NextRequest(`http://localhost/api/v1/outreach/campaigns/${source.id}/duplicate`, {
        method: "POST",
        body: JSON.stringify({ includeLeads: true }),
      }),
      { params: Promise.resolve({ id: source.id }) }
    );
    expect(res.status).toBe(201);
    const json = await res.json();

    expect(json.data.recipientsCount).toBe(1);
    expect(json.data.excludedLeadsCount).toBe(3);
    expect(json.data.excludedLeadsBreakdown).toEqual({
      suppressed: 1,
      unsubscribed: 1,
      bounced: 1,
    });

    const copiedRecs = await db.campaign_recipients.findMany({
      where: { campaign_id: json.data.campaign.id },
    });
    expect(copiedRecs).toHaveLength(1);
    expect(copiedRecs[0].email).toBe("clean@target.io");
    expect(copiedRecs[0].status).toBe("queued");
    expect(copiedRecs[0].sent_at).toBeNull();
    expect(copiedRecs[0].replied_at).toBeNull();
    expect(copiedRecs[0].thread_message_id).toBeNull();
    expect(copiedRecs[0].open_count).toBe(0);
    expect(copiedRecs[0].click_count).toBe(0);
  });

  it("enforces draft-only PATCH: updates draft, returns 409 on non-draft, and 404 on missing campaign", async () => {
    const userId = await seedUser();
    const mailbox = await db.email_accounts.create({
      data: {
        user_id: userId,
        label: "Sender",
        from_email: `draftpatch-${seq}@agency.io`,
        provider: "smtp",
        status: "active",
        imap_check_status: "ok",
      },
    });

    const draft = await db.outreach_campaigns.create({
      data: {
        user_id: userId,
        name: "Copy of My Campaign",
        mode: "custom",
        status: "draft",
        timezone: "UTC",
      },
    });

    const running = await db.outreach_campaigns.create({
      data: {
        user_id: userId,
        name: "Running Campaign",
        mode: "custom",
        status: "running",
        timezone: "UTC",
      },
    });

    const patchDraftRes = await CampaignRoute.PATCH(
      new NextRequest(`http://localhost/api/v1/outreach/campaigns/${draft.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          name: "Copy of My Campaign (Edited)",
          mode: "custom",
          senderAccountIds: [mailbox.id],
          recipientSource: "paste",
          recipients: [{ email: "prospect@example.com", name: "Pat" }],
          subjectTemplate: "Hello",
          bodyTemplate: "Body",
          timezone: "UTC",
          launchNow: false,
        }),
      }),
      { params: Promise.resolve({ id: draft.id }) }
    );
    expect(patchDraftRes.status).toBe(200);
    const updatedJson = await patchDraftRes.json();
    expect(updatedJson.data.campaign.name).toBe("Copy of My Campaign (Edited)");
    expect(updatedJson.data.campaign.status).toBe("draft");

    // Non-draft campaign returns 409 Conflict
    const patchRunningRes = await CampaignRoute.PATCH(
      new NextRequest(`http://localhost/api/v1/outreach/campaigns/${running.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          name: "Attempt Edit Running",
          mode: "custom",
          senderAccountIds: [mailbox.id],
          recipientSource: "paste",
          recipients: [{ email: "prospect@example.com" }],
          subjectTemplate: "Hi",
          bodyTemplate: "Body",
          timezone: "UTC",
          launchNow: false,
        }),
      }),
      { params: Promise.resolve({ id: running.id }) }
    );
    expect(patchRunningRes.status).toBe(409);

    // Missing campaign returns 404
    const missingRes = await CampaignRoute.PATCH(
      new NextRequest("http://localhost/api/v1/outreach/campaigns/non-existent-id", {
        method: "PATCH",
        body: JSON.stringify({
          name: "Missing",
          mode: "custom",
          senderAccountIds: [mailbox.id],
          recipientSource: "paste",
          recipients: [{ email: "prospect@example.com" }],
          timezone: "UTC",
        }),
      }),
      { params: Promise.resolve({ id: "non-existent-id" }) }
    );
    expect(missingRes.status).toBe(404);
  });

  it("renders Duplicate dialog with optional leads checkbox and Wizard in draft-edit mode", () => {
    const dialogHtml = renderToStaticMarkup(
      React.createElement(DuplicateCampaignDialog, {
        campaign: { id: "c-1", name: "Spring Campaign" },
        onClose: vi.fn(),
      })
    );
    expect(dialogHtml).toContain("Copy of Spring Campaign");
    expect(dialogHtml).toContain("Include leads from original campaign");

    const wizardHtml = renderToStaticMarkup(
      React.createElement(OutreachWizard, {
        initialDraftCampaign: {
          id: "draft-1",
          name: "Copy of Spring Campaign",
          mode: "custom",
          status: "draft",
          recipientSource: "leads",
          subjectTemplate: "Hello",
          bodyTemplate: "World",
          timezone: "UTC",
          trackingOpen: false,
          trackingClick: false,
          senderAccountIds: [],
          steps: [],
          variants: [],
          recipients: [{ email: "lead@example.com", name: "Alex" }],
        },
      })
    );
    expect(wizardHtml).toContain("Edit Draft Campaign");
    expect(wizardHtml).toContain("Copy of Spring Campaign");
  });
});
