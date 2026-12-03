import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { db } from "@/server/db";
import { encrypt } from "@/server/crypto";
import {
  canUseFollowUps,
  createEmailAccount,
  formatFollowUpReplyDetectionError,
  getCampaignFollowUpBlockStatus,
} from "@/server/email/account-service";
import {
  createOutreachCampaign,
  getCampaignDetails,
  listCampaigns,
  updateCampaignStatus,
} from "@/server/email/campaign-service";
import { recordWorkspaceLegalAcknowledgement } from "@/server/legal/acknowledgement";
import { startFreeTrialForUser } from "@/server/billing/trial";
import { FollowupEditor } from "@/app/app/followup/[campaignId]/followup-editor";

const { mockSession, mockQueueEmailSend, mockSendMail } = vi.hoisted(() => ({
  mockSession: vi.fn(),
  mockQueueEmailSend: vi.fn(),
  mockSendMail: vi.fn().mockResolvedValue({ messageId: "<fu-guard-test@agency.io>" }),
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

import {
  dispatchDueFollowups,
  saveCampaignSequence,
  sendSingleRecipientFollowup,
} from "@/server/email/sequence-service";
import { dispatchRunningCampaigns } from "@/server/email/sending-engine";
import * as SequenceRoute from "@/app/api/v1/outreach/campaigns/[id]/sequence/route";
import * as CampaignsRoute from "@/app/api/v1/outreach/campaigns/route";

describe("Prompt 02: Shared canUseFollowUps Guard Across Wizard, Builder, API & Scheduler", () => {
  let seq = 0;

  beforeEach(() => {
    vi.clearAllMocks();
    mockQueueEmailSend.mockResolvedValue(false);
    mockSendMail.mockResolvedValue({ messageId: `<fu-guard-${++seq}@agency.io>` });
  });

  async function seedVerifiedUser() {
    const userId = `u-p02-${++seq}-${Date.now()}`;
    await db.users.create({
      data: {
        id: userId,
        email: `${userId}@agency.io`,
        name: "Prompt 02 User",
        role: "user",
        status: "active",
        plan: "agency",
        email_verified_at: new Date(),
      },
    });
    await startFreeTrialForUser(userId, { trialDays: 14 });
    await recordWorkspaceLegalAcknowledgement(userId);
    mockSession.mockResolvedValue({
      user: {
        id: userId,
        email: `${userId}@agency.io`,
        name: "Prompt 02 User",
        email_verified_at: new Date(),
      },
    });
    return userId;
  }

  it("canUseFollowUps allows only mailboxes whose last IMAP check succeeded and returns consistent shared error text", () => {
    const okResult = canUseFollowUps({
      from_email: "ok@agency.io",
      provider: "smtp",
      status: "active",
      imap_check_status: "ok",
    });
    expect(okResult).toEqual({ allowed: true });

    const uncheckedResult = canUseFollowUps({
      from_email: "unchecked@agency.io",
      provider: "smtp",
      status: "active",
      imap_check_status: null,
    });
    expect(uncheckedResult.allowed).toBe(false);
    expect(uncheckedResult.errorMessage).toContain("unchecked@agency.io");
    expect(uncheckedResult.errorMessage).toContain("does not support reply detection");
    expect(uncheckedResult.errorMessage).toContain("Email Accounts");

    const failedResult = canUseFollowUps({
      from_email: "broken@agency.io",
      provider: "smtp",
      status: "active",
      imap_check_status: "error",
      imap_check_error: "IMAP authentication failed: Invalid credentials",
    });
    expect(failedResult.allowed).toBe(false);
    expect(failedResult.errorMessage).toBe(
      formatFollowUpReplyDetectionError(
        "broken@agency.io",
        "IMAP authentication failed: Invalid credentials"
      )
    );
    expect(failedResult.errorMessage).toContain("IMAP authentication failed: Invalid credentials");
    expect(failedResult.errorMessage).toContain("Fix the IMAP connection in Email Accounts");
  });

  it("wizard and sequence API both reject failing/unverified mailboxes with identical error text and allow working IMAP mailboxes", async () => {
    const userId = await seedVerifiedUser();

    const failingAcc = await db.email_accounts.create({
      data: {
        user_id: userId,
        provider: "smtp",
        label: "Failing IMAP",
        from_name: "Alex",
        from_email: `failing-${seq}@agency.io`,
        smtp_host: "smtp.agency.io",
        smtp_port: 587,
        smtp_username: `failing-${seq}@agency.io`,
        smtp_password_enc: encrypt("pass"),
        imap_host: "imap.agency.io",
        imap_port: 993,
        imap_username: `failing-${seq}@agency.io`,
        imap_password_enc: encrypt("pass"),
        status: "active",
        imap_check_status: "error",
        imap_checked_at: new Date(),
        imap_check_error: "IMAP connection timed out",
        last_error: "IMAP connection timed out",
      },
    });

    const expectedError = formatFollowUpReplyDetectionError(
      failingAcc.from_email,
      "IMAP connection timed out"
    );

    // 1. Wizard launch with follow-ups is blocked with exact shared error
    const wizardFailRes = await CampaignsRoute.POST(
      new NextRequest("http://localhost:3000/api/v1/outreach/campaigns", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Wizard Follow-up Blocked",
          mode: "custom",
          senderAccountIds: [failingAcc.id],
          recipientSource: "manual",
          subjectTemplate: "Hello",
          bodyTemplate: "Hi {{first_name}}",
          timezone: "UTC",
          launchNow: true,
          steps: [{ step_no: 1, delay_days: 3, subject: "Re: Hello", body: "Checking in" }],
          recipients: [{ email: "lead@target.io", name: "Pat" }],
        }),
      })
    );
    expect(wizardFailRes.status).toBe(400);
    const wizardFailJson = await wizardFailRes.json();
    expect(wizardFailJson.error).toBe(expectedError);

    // 2. Wizard campaign with NO follow-ups succeeds (initial emails only)
    const initialOnly = await createOutreachCampaign(userId, {
      name: "Initial Only Campaign",
      mode: "custom",
      senderAccountIds: [failingAcc.id],
      recipientSource: "manual",
      subjectTemplate: "Initial",
      bodyTemplate: "Hi {{first_name}}",
      timezone: "UTC",
      launchNow: false,
      recipients: [{ email: "lead1@target.io", name: "Pat" }],
    });

    // 3. Follow-up Builder / Sequence API rejects adding Step #1 to that campaign with the SAME error text!
    const seqFailRes = await SequenceRoute.POST(
      new NextRequest(`http://localhost:3000/api/v1/outreach/campaigns/${initialOnly.campaign.id}/sequence`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Followup Sequence",
          steps: [
            {
              step_no: 1,
              delay_days: 3,
              mode: "custom",
              subject_template: "Re: Initial",
              body_template: "Follow-up 1",
            },
          ],
        }),
      }),
      { params: Promise.resolve({ id: initialOnly.campaign.id }) }
    );
    expect(seqFailRes.status).toBe(400);
    const seqFailJson = await seqFailRes.json();
    expect(seqFailJson.error).toBe(expectedError);

    const savedStepsAfterReject = await db.campaign_steps.findMany({
      where: { campaign_id: initialOnly.campaign.id },
    });
    expect(savedStepsAfterReject).toHaveLength(0);

    // 4. Mailbox with a working IMAP check is allowed in BOTH wizard and sequence API
    const workingAcc = await createEmailAccount(userId, {
      label: "Working IMAP",
      from_name: "Alex",
      from_email: `working-${seq}@agency.io`,
      smtp_host: "smtp.agency.io",
      smtp_port: 587,
      smtp_username: `working-${seq}@agency.io`,
      smtp_password: "pass",
      imap_host: "imap.agency.io",
      imap_port: 993,
      imap_check_result: { ok: true, checkedAt: new Date() },
    });

    const wizardOk = await createOutreachCampaign(userId, {
      name: "Wizard Working Follow-up",
      mode: "custom",
      senderAccountIds: [workingAcc.id],
      recipientSource: "manual",
      subjectTemplate: "Initial",
      bodyTemplate: "Hi {{first_name}}",
      timezone: "UTC",
      launchNow: true,
      steps: [{ step_no: 1, delay_days: 2, subject: "Re: Initial", body: "Bump" }],
      recipients: [{ email: "lead2@target.io", name: "Sam" }],
    });
    expect(wizardOk.campaign.status).toBe("running");

    const seqOkRes = await SequenceRoute.POST(
      new NextRequest(`http://localhost:3000/api/v1/outreach/campaigns/${wizardOk.campaign.id}/sequence`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Updated Sequence",
          steps: [
            { step_no: 1, delay_days: 2, mode: "custom", subject_template: "Re: Initial", body_template: "Bump 1" },
            { step_no: 2, delay_days: 4, mode: "custom", subject_template: "Re: Initial", body_template: "Bump 2" },
          ],
        }),
      }),
      { params: Promise.resolve({ id: wizardOk.campaign.id }) }
    );
    expect(seqOkRes.status).toBe(200);
    const seqOkJson = await seqOkRes.json();
    expect(seqOkJson.data.steps).toHaveLength(2);
  });

  it("FollowupEditor renders visible blocked banner without deleting saved steps when blocked, and allows editing when unblocked", () => {
    const blockedMsg = formatFollowUpReplyDetectionError(
      "sender@agency.io",
      "IMAP authorization failed"
    );

    const blockedHtml = renderToStaticMarkup(
      React.createElement(FollowupEditor, {
        campaignId: "camp-1",
        initialSequenceName: "My Seq",
        initialSteps: [
          {
            step_no: 1,
            delay_days: 3,
            mode: "custom",
            subject_template: "Re: Hello",
            body_template: "Saved step body",
          },
        ],
        followupBlocked: true,
        followupBlockMessage: blockedMsg,
      })
    );
    expect(blockedHtml).toContain("Follow-ups Blocked (Saved Steps Preserved)");
    expect(blockedHtml).toContain("Fix in Email Accounts");
    expect(blockedHtml).toContain("IMAP authorization failed");
    expect(blockedHtml).toContain("Saved step body");

    const okHtml = renderToStaticMarkup(
      React.createElement(FollowupEditor, {
        campaignId: "camp-1",
        initialSequenceName: "My Seq",
        initialSteps: [],
        followupBlocked: false,
        followupBlockMessage: null,
      })
    );
    expect(okHtml).not.toContain("Follow-ups Blocked");
  });

  it("preserves existing saved follow-ups on failing mailbox, blocks only follow-ups (initial emails still send), marks them visible, and auto-clears when IMAP check succeeds", async () => {
    const userId = await seedVerifiedUser();

    const mailbox = await createEmailAccount(userId, {
      label: "Previously Working",
      from_name: "Alex",
      from_email: `recover-${seq}@agency.io`,
      smtp_host: "smtp.agency.io",
      smtp_port: 587,
      smtp_username: `recover-${seq}@agency.io`,
      smtp_password: "pass",
      imap_host: "imap.agency.io",
      imap_port: 993,
      imap_check_result: { ok: true, checkedAt: new Date() },
    });

    const created = await createOutreachCampaign(userId, {
      name: "Existing Followup Campaign",
      mode: "custom",
      senderAccountIds: [mailbox.id],
      recipientSource: "manual",
      subjectTemplate: "Hello {{first_name}}",
      bodyTemplate: "Initial email body",
      timezone: "UTC",
      sendWindow: { startHour: 0, endHour: 24 },
      daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
      launchNow: true,
      steps: [{ step_no: 1, delay_days: 2, subject: "Re: Hello", body: "Saved follow-up body" }],
      recipients: [
        { email: "initial@target.io", name: "Initial Lead" },
        { email: "followup@target.io", name: "Followup Lead" },
      ],
    });

    const fuRec = await db.campaign_recipients.findFirst({
      where: { campaign_id: created.campaign.id, email: "followup@target.io" },
    });
    await db.campaign_recipients.update({
      where: { id: fuRec.id },
      data: {
        status: "sent",
        assigned_account_id: mailbox.id,
        current_step: 0,
        last_sent_at: new Date(Date.now() - 3 * 86400_000),
        next_followup_at: new Date(Date.now() - 3600_000),
        thread_message_id: "<init-1@agency.io>",
      },
    });
    await db.email_messages.create({
      data: {
        user_id: userId,
        recipient_id: fuRec.id,
        email_account_id: mailbox.id,
        direction: "out",
        kind: "initial",
        step_no: 0,
        message_id: "<init-1@agency.io>",
        status: "sent",
        sent_at: new Date(Date.now() - 3 * 86400_000),
      },
    });

    // Now the mailbox's IMAP check starts failing
    await db.email_accounts.update({
      where: { id: mailbox.id },
      data: {
        imap_check_status: "error",
        imap_checked_at: new Date(),
        imap_check_error: "IMAP poll error (EAUTH): Invalid credentials",
        last_error: "IMAP poll error (EAUTH): Invalid credentials",
      },
    });

    // 1. Saved steps are NOT deleted, campaign stays running, and block status is visible in details & list
    const stepsWhileBlocked = await db.campaign_steps.findMany({
      where: { campaign_id: created.campaign.id },
    });
    expect(stepsWhileBlocked).toHaveLength(1);

    const detailsBlocked = await getCampaignDetails(userId, created.campaign.id);
    expect(detailsBlocked?.campaign.status).toBe("running");
    expect(detailsBlocked?.followUpBlockStatus?.blocked).toBe(true);
    expect(detailsBlocked?.followUpBlockStatus?.errorMessage).toContain("EAUTH");
    expect(detailsBlocked?.followUpBlockStatus?.errorMessage).toContain("Email Accounts");

    const listedBlocked = await listCampaigns(userId);
    const campSummary = listedBlocked.find((c: any) => c.id === created.campaign.id);
    expect(campSummary?.followupBlocked).toBe(true);
    expect(campSummary?.followupBlockedReason).toContain("EAUTH");

    // 2. Scheduler & single follow-up dispatch NEVER send follow-ups while blocked
    const schedBlocked = await dispatchDueFollowups(new Date());
    expect(schedBlocked.dispatched).toBe(0);
    expect(schedBlocked.scheduled).toBe(0);
    expect(mockSendMail).not.toHaveBeenCalled();

    const singleBlocked = await sendSingleRecipientFollowup(fuRec.id, new Date());
    expect(singleBlocked).toMatchObject({
      skipped: true,
      followupBlocked: true,
    });
    expect((singleBlocked as any).reason).toContain("EAUTH");
    expect(mockSendMail).not.toHaveBeenCalled();

    // 3. Initial emails STILL send normally!
    const initDispatch = await dispatchRunningCampaigns(new Date());
    expect(initDispatch.dispatched).toBeGreaterThanOrEqual(1);
    const initRecAfter = await db.campaign_recipients.findFirst({
      where: { campaign_id: created.campaign.id, email: "initial@target.io" },
    });
    expect(initRecAfter?.status).toBe("sent");

    // 4. Saved steps still preserved
    expect(
      await db.campaign_steps.findMany({ where: { campaign_id: created.campaign.id } })
    ).toHaveLength(1);

    // 5. When IMAP check succeeds again, blocked state clears automatically and follow-up sends!
    mockSendMail.mockClear();
    await db.email_accounts.update({
      where: { id: mailbox.id },
      data: {
        imap_check_status: "ok",
        imap_checked_at: new Date(),
        imap_check_error: null,
        last_error: null,
        next_allowed_at: null,
      },
    });

    const detailsRecovered = await getCampaignDetails(userId, created.campaign.id);
    expect(detailsRecovered?.followUpBlockStatus?.blocked).toBe(false);
    expect(getCampaignFollowUpBlockStatus([detailsRecovered!.senderAccounts[0]], 1).blocked).toBe(false);

    const fuRecovered = await sendSingleRecipientFollowup(fuRec.id, new Date());
    expect(fuRecovered).toMatchObject({ success: true, stepNo: 1 });
    expect(mockSendMail).toHaveBeenCalledTimes(1);
  });

  it("updateCampaignStatus rejects launching a draft with follow-ups on a failing mailbox BEFORE changing status to running", async () => {
    const userId = await seedVerifiedUser();
    const badAcc = await createEmailAccount(userId, {
      label: "Unchecked",
      from_name: "Alex",
      from_email: `draft-bad-${seq}@agency.io`,
      smtp_host: "smtp.agency.io",
      smtp_port: 587,
      smtp_username: `draft-bad-${seq}@agency.io`,
      smtp_password: "pass",
      imap_host: "imap.agency.io",
      imap_port: 993,
    });

    const camp = await db.outreach_campaigns.create({
      data: {
        user_id: userId,
        name: "Draft With Saved Step",
        mode: "custom",
        status: "draft",
        timezone: "UTC",
        source_ref: { sender_account_ids: [badAcc.id] },
      },
    });
    await db.campaign_steps.createMany({
      data: [
        {
          campaign_id: camp.id,
          step_no: 1,
          delay_days: 3,
          mode: "custom",
          subject_template: "Re: Hi",
          body_template: "Follow-up",
        },
      ],
    });

    await expect(updateCampaignStatus(userId, camp.id, "running")).rejects.toThrow(
      /does not support reply detection/
    );

    const campAfter = await db.outreach_campaigns.findUnique({ where: { id: camp.id } });
    expect(campAfter?.status).toBe("draft");
  });
});
