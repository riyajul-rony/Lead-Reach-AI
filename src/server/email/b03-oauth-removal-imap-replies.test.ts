import fs from "node:fs";
import path from "node:path";
import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { db } from "@/server/db";
import { encrypt } from "@/server/crypto";
import {
  accountHasWorkingReplyDetection,
  createEmailAccount,
  updateEmailAccount,
} from "@/server/email/account-service";
import {
  createOutreachCampaign,
  getCampaignDetails,
  listCampaigns,
} from "@/server/email/campaign-service";
import { computeCampaignWaitingSummary } from "@/server/email/dispatch-diagnostics";
import { dispatchRunningCampaigns } from "@/server/email/sending-engine";
import { dispatchDueFollowups, saveCampaignSequence } from "@/server/email/sequence-service";
import { runSelfWarmupTick } from "@/server/email/warmup-pool-service";
import { pollInboxesForReplies } from "@/server/worker/reply-poller";
import { recordWorkspaceLegalAcknowledgement } from "@/server/legal/acknowledgement";
import { startFreeTrialForUser } from "@/server/billing/trial";
import { getReplyCapabilityInfo } from "@/lib/warmup-ui";

const {
  mockSession,
  mockSmtpVerify,
  mockSentMail,
  mockImapConnect,
  mockImapLockRelease,
  mockClassifyReplyIntent,
} = vi.hoisted(() => ({
  mockSession: vi.fn(),
  mockSmtpVerify: vi.fn().mockResolvedValue(true),
  mockSentMail: vi.fn().mockResolvedValue({ messageId: "<sent-smtp-1@gmail.com>" }),
  mockImapConnect: vi.fn().mockResolvedValue(undefined),
  mockImapLockRelease: vi.fn(),
  mockClassifyReplyIntent: vi.fn().mockResolvedValue({
    category: "interested",
    confidence: 0.96,
    source: "ai",
  }),
}));

vi.mock("@/server/auth/session", () => ({
  getSessionUser: () => mockSession(),
}));

vi.mock("nodemailer", () => ({
  default: {
    createTransport: vi.fn(() => ({
      verify: mockSmtpVerify,
      sendMail: mockSentMail,
      close: vi.fn(),
    })),
  },
}));

vi.mock("@/server/email/imap-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/email/imap-client")>();
  return {
    ...actual,
    createSafeImapClient: vi.fn(() => {
      const emitter = new EventEmitter() as any;
      emitter.connect = mockImapConnect;
      emitter.getMailboxLock = vi.fn(async () => ({ release: mockImapLockRelease }));
      emitter.logout = vi.fn(async () => undefined);
      emitter.close = vi.fn();
      return {
        client: emitter,
        getLastError: () => null,
      };
    }),
  };
});

vi.mock("@/server/ai/reply-classifier", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/ai/reply-classifier")>();
  return {
    ...actual,
    classifyReplyIntent: (...args: any[]) => mockClassifyReplyIntent(...args),
  };
});

import * as AccountsRoute from "@/app/api/v1/email-accounts/route";
import * as AccountByIdRoute from "@/app/api/v1/email-accounts/[id]/route";
import * as ResumeAccountRoute from "@/app/api/v1/email-accounts/[id]/resume/route";

describe("Prompt 01 (B-03): Remove Google OAuth Mailbox Connection, App Password + IMAP Only", () => {
  let seq = 0;

  beforeEach(() => {
    vi.clearAllMocks();
    seq++;
    mockSmtpVerify.mockResolvedValue(true);
    mockImapConnect.mockResolvedValue(undefined);
    mockSentMail.mockResolvedValue({ messageId: "<sent-smtp-1@gmail.com>" });
    mockClassifyReplyIntent.mockResolvedValue({
      category: "interested",
      confidence: 0.96,
      source: "ai",
    });
  });

  it("1. Removes all mailbox OAuth code/routes and blocks creating or switching to gmail_api", async () => {
    const repoRoot = process.cwd();
    expect(fs.existsSync(path.join(repoRoot, "src/server/email/google-oauth.ts"))).toBe(false);
    expect(
      fs.existsSync(path.join(repoRoot, "src/app/api/v1/auth/google/outreach/start/route.ts"))
    ).toBe(false);
    expect(
      fs.existsSync(path.join(repoRoot, "src/app/api/v1/auth/google/outreach/callback/route.ts"))
    ).toBe(false);

    // Google Sheets integration and login OAuth client remain intact
    expect(fs.existsSync(path.join(repoRoot, "src/server/integrations/google-sheets.ts"))).toBe(true);
    expect(fs.existsSync(path.join(repoRoot, "src/app/api/v1/auth/google/callback/route.ts"))).toBe(true);

    // UI manager has no Connect with Google, no Outlook preset, and includes Outlook warning note
    const managerSrc = fs.readFileSync(
      path.join(repoRoot, "src/components/email-accounts/email-accounts-manager.tsx"),
      "utf8"
    );
    expect(managerSrc).not.toContain("Connect with Google");
    expect(managerSrc).not.toContain("google/outreach/start");
    expect(managerSrc).not.toContain("smtp.office365.com");
    expect(managerSrc).toContain("Outlook / Microsoft 365 is not supported with an App Password");

    const userId = `u-no-oauth-${Date.now()}-${seq}`;
    await db.users.create({
      data: { id: userId, email: `${userId}@test.io`, name: "No OAuth", role: "user", plan: "agency" },
    });
    mockSession.mockResolvedValue({ user: { id: userId, email: `${userId}@test.io` } });

    const createOAuthRes = await AccountsRoute.POST(
      new NextRequest("http://localhost:3000/api/v1/email-accounts", {
        method: "POST",
        body: JSON.stringify({
          provider: "gmail_api",
          from_email: `nope-${seq}@gmail.com`,
          smtp_host: "smtp.gmail.com",
          smtp_port: 587,
          smtp_security: "tls",
          smtp_password: "abcdefghijklmnop",
        }),
      })
    );
    expect(createOAuthRes.status).toBe(400);

    const smtpAcc = await createEmailAccount(userId, {
      label: "Valid SMTP",
      from_email: `valid-${seq}@gmail.com`,
      smtp_host: "smtp.gmail.com",
      smtp_port: 587,
      smtp_password: "abcdefghijklmnop",
      imap_host: "imap.gmail.com",
      imap_port: 993,
    });

    const patchOAuthRes = await AccountByIdRoute.PATCH(
      new NextRequest(`http://localhost:3000/api/v1/email-accounts/${smtpAcc.id}`, {
        method: "PATCH",
        body: JSON.stringify({ provider: "gmail_api" }),
      }),
      { params: Promise.resolve({ id: smtpAcc.id }) }
    );
    expect(patchOAuthRes.status).toBe(400);
    await expect(
      updateEmailAccount(userId, smtpAcc.id, { provider: "gmail_api" as any })
    ).rejects.toThrow(/no longer supported/i);
  });

  it("2. Requires BOTH SMTP and IMAP connection tests to pass before saving when validate_before_save is true", async () => {
    const userId = `u-presave-${Date.now()}-${seq}`;
    await db.users.create({
      data: { id: userId, email: `${userId}@test.io`, name: "Presave", role: "user", plan: "agency" },
    });
    mockSession.mockResolvedValue({ user: { id: userId, email: `${userId}@test.io` } });

    // Case A: SMTP passes, IMAP fails -> must reject with 400 and NOT save
    mockSmtpVerify.mockResolvedValueOnce(true);
    mockImapConnect.mockRejectedValueOnce(new Error("AUTHENTICATIONFAILED"));

    const failImapRes = await AccountsRoute.POST(
      new NextRequest("http://localhost:3000/api/v1/email-accounts", {
        method: "POST",
        body: JSON.stringify({
          from_email: `imapfail-${seq}@gmail.com`,
          smtp_host: "smtp.gmail.com",
          smtp_port: 587,
          smtp_security: "tls",
          smtp_password: "abcdefghijklmnop",
          imap_host: "imap.gmail.com",
          imap_port: 993,
          imap_security: "ssl",
          validate_before_save: true,
        }),
      })
    );
    expect(failImapRes.status).toBe(400);
    const failImapJson = await failImapRes.json();
    expect(failImapJson.error).toContain("IMAP Check Failed");
    expect(failImapJson.data.smtp.ok).toBe(true);
    expect(failImapJson.data.imap.ok).toBe(false);

    const notSaved = await db.email_accounts.findFirst({
      where: { user_id: userId, from_email: `imapfail-${seq}@gmail.com` },
    });
    expect(notSaved).toBeNull();

    // Case B: Both SMTP and IMAP succeed -> saves with provider=smtp
    mockSmtpVerify.mockResolvedValueOnce(true);
    mockImapConnect.mockResolvedValueOnce(undefined);

    const okRes = await AccountsRoute.POST(
      new NextRequest("http://localhost:3000/api/v1/email-accounts", {
        method: "POST",
        body: JSON.stringify({
          from_email: `okboth-${seq}@gmail.com`,
          smtp_host: "smtp.gmail.com",
          smtp_port: 587,
          smtp_security: "tls",
          smtp_password: "abcdefghijklmnop",
          imap_host: "imap.gmail.com",
          imap_port: 993,
          imap_security: "ssl",
          validate_before_save: true,
        }),
      })
    );
    expect(okRes.status).toBe(201);
    const okJson = await okRes.json();
    expect(okJson.data.provider).toBe("smtp");
    expect(okJson.data.has_reply_detection).toBe(true);
  });

  it("3. Pauses legacy gmail_api mailboxes with 'Mailbox needs reconnect', preserves history, and resumes sending after reconnect", async () => {
    const userId = `u-legacy-${Date.now()}-${seq}`;
    await db.users.create({
      data: {
        id: userId,
        email: `${userId}@test.io`,
        name: "Legacy Owner",
        role: "user",
        status: "active",
        plan: "agency",
        email_verified_at: new Date(),
      },
    });
    await startFreeTrialForUser(userId, { trialDays: 14 });
    await recordWorkspaceLegalAcknowledgement(userId);
    mockSession.mockResolvedValue({ user: { id: userId, email: `${userId}@test.io` } });

    const legacyEmail = `legacy-box-${seq}@gmail.com`;
    const legacyAccount = await db.email_accounts.create({
      data: {
        user_id: userId,
        provider: "gmail_api",
        label: "Legacy OAuth Inbox",
        from_name: "Legacy Sender",
        from_email: legacyEmail,
        oauth_access_token_enc: encrypt("old-access"),
        oauth_refresh_token_enc: encrypt("old-refresh"),
        oauth_scopes: ["https://www.googleapis.com/auth/gmail.send"],
        status: "needs_attention",
        warmup_enabled: true, // Even if a row still had warmup_enabled=true, worker skips it
        last_error: "Reconnect with App Password",
      },
    });

    // Account capabilities & UI badge
    expect(accountHasWorkingReplyDetection(legacyAccount)).toEqual({
      capable: false,
      reason: "Reconnect with App Password",
    });
    expect(
      getReplyCapabilityInfo({
        id: legacyAccount.id,
        provider: legacyAccount.provider,
        status: legacyAccount.status,
      }).badgeLabel
    ).toBe("Reconnect with App Password");

    // Live test & resume blocked until reconnected
    const testRes = await AccountByIdRoute.POST(
      new NextRequest(`http://localhost:3000/api/v1/email-accounts/${legacyAccount.id}`, {
        method: "POST",
      }),
      { params: Promise.resolve({ id: legacyAccount.id }) }
    );
    const testJson = await testRes.json();
    expect(testJson.data.allOk).toBe(false);
    expect(testJson.data.smtp.error).toBe("Reconnect with App Password");

    const resumeRes = await ResumeAccountRoute.POST(
      new NextRequest(`http://localhost:3000/api/v1/email-accounts/${legacyAccount.id}/resume`, {
        method: "POST",
      }),
      { params: Promise.resolve({ id: legacyAccount.id }) }
    );
    expect(resumeRes.status).toBe(400);

    // Existing campaign + queued recipient + due follow-up + prior send history on the same mailbox
    const campaign = await db.outreach_campaigns.create({
      data: {
        user_id: userId,
        name: "Legacy Campaign Preserved",
        mode: "custom",
        status: "running",
        timezone: "UTC",
        send_window: { startHour: 0, endHour: 24 },
        days_of_week: [0, 1, 2, 3, 4, 5, 6, 7],
        source_ref: { sender_account_ids: [legacyAccount.id] },
      },
    });
    await db.campaign_steps.createMany({
      data: [
        {
          campaign_id: campaign.id,
          step_no: 1,
          delay_days: 1,
          mode: "custom",
          subject_template: "Re: Hi",
          body_template: "Followup",
        },
      ],
    });

    const queuedRecipient = await db.campaign_recipients.create({
      data: {
        user_id: userId,
        campaign_id: campaign.id,
        assigned_account_id: legacyAccount.id,
        email: "queued-lead@company.com",
        name: "Queued Lead",
        status: "queued",
        unsubscribe_token: `tok-q-${seq}`,
      },
    });
    const followupRecipient = await db.campaign_recipients.create({
      data: {
        user_id: userId,
        campaign_id: campaign.id,
        assigned_account_id: legacyAccount.id,
        email: "fu-lead@company.com",
        name: "Followup Lead",
        status: "sent",
        current_step: 0,
        last_sent_at: new Date(Date.now() - 3 * 86400_000),
        next_followup_at: new Date(Date.now() - 3 * 86400_000), // older than 24h stale threshold
        thread_message_id: "<prior-msg@gmail.com>",
        unsubscribe_token: `tok-fu-${seq}`,
      },
    });
    await db.email_messages.create({
      data: {
        user_id: userId,
        recipient_id: followupRecipient.id,
        email_account_id: legacyAccount.id,
        direction: "out",
        kind: "initial",
        step_no: 0,
        message_id: "<prior-msg@gmail.com>",
        status: "sent",
        sent_at: new Date(Date.now() - 3 * 86400_000),
      },
    });

    // Waiting summary shows 'Mailbox needs reconnect'
    const waiting = await computeCampaignWaitingSummary({
      campaign,
      queuedCount: 1,
    });
    expect(waiting.waitingSummary).toBe("Mailbox needs reconnect");
    expect(waiting.reasonCode).toBe("mailbox_needs_reconnect");

    // Schedulers pause queued & follow-up sends cleanly (not failed, not needs_review, no sends)
    const dispatchRes = await dispatchRunningCampaigns();
    expect(dispatchRes.dispatched).toBe(0);
    expect(dispatchRes.skipReasons.mailbox_needs_reconnect).toBeGreaterThanOrEqual(1);

    const fuDispatchRes = await dispatchDueFollowups();
    expect(fuDispatchRes.dispatched).toBe(0);
    expect(fuDispatchRes.skipReasons.mailbox_needs_reconnect).toBeGreaterThanOrEqual(1);

    const qAfterPause = await db.campaign_recipients.findUnique({ where: { id: queuedRecipient.id } });
    const fuAfterPause = await db.campaign_recipients.findUnique({ where: { id: followupRecipient.id } });
    expect(qAfterPause?.status).toBe("queued");
    expect(fuAfterPause?.status).toBe("sent");
    expect(mockSentMail).not.toHaveBeenCalled();

    // Warm-up pool also skips legacy OAuth mailboxes
    await db.email_accounts.create({
      data: {
        user_id: userId,
        provider: "smtp",
        label: "Healthy Warmup Peer",
        from_email: `peer-${seq}@gmail.com`,
        smtp_host: "smtp.gmail.com",
        smtp_port: 587,
        smtp_password_enc: encrypt("pass"),
        imap_host: "imap.gmail.com",
        imap_port: 993,
        imap_password_enc: encrypt("pass"),
        status: "active",
        warmup_enabled: true,
      },
    });
    const warmupTransportSpy = vi.fn();
    await runSelfWarmupTick(warmupTransportSpy);
    expect(warmupTransportSpy).not.toHaveBeenCalled();

    // Reconnect the SAME mailbox record with App Password + IMAP
    const reconnectRes = await AccountByIdRoute.PATCH(
      new NextRequest(`http://localhost:3000/api/v1/email-accounts/${legacyAccount.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          provider: "smtp",
          smtp_host: "smtp.gmail.com",
          smtp_port: 587,
          smtp_security: "tls",
          smtp_username: legacyEmail,
          smtp_password: "abcdefghijklmnop",
          imap_host: "imap.gmail.com",
          imap_port: 993,
          imap_security: "ssl",
          imap_username: legacyEmail,
          imap_password: "abcdefghijklmnop",
          validate_before_save: true,
        }),
      }),
      { params: Promise.resolve({ id: legacyAccount.id }) }
    );
    expect(reconnectRes.status).toBe(200);
    const reconnectJson = await reconnectRes.json();
    expect(reconnectJson.data.id).toBe(legacyAccount.id);
    expect(reconnectJson.data.provider).toBe("smtp");
    expect(reconnectJson.data.status).toBe("active");
    expect(reconnectJson.data.needs_app_password_reconnect).toBe(false);
    expect(reconnectJson.data.has_reply_detection).toBe(true);

    const rawAfterReconnect = await db.email_accounts.findUnique({ where: { id: legacyAccount.id } });
    expect(rawAfterReconnect?.oauth_access_token_enc).toBeNull();
    expect(rawAfterReconnect?.oauth_refresh_token_enc).toBeNull();
    expect(rawAfterReconnect?.last_error).toBeNull();

    // Prior history preserved on same mailbox
    const priorMsg = await db.email_messages.findFirst({
      where: { user_id: userId, email_account_id: legacyAccount.id, message_id: "<prior-msg@gmail.com>" },
    });
    expect(priorMsg).toBeTruthy();

    // Sending resumes cleanly after reconnect!
    const resumedDispatch = await dispatchRunningCampaigns();
    expect(resumedDispatch.dispatched).toBeGreaterThanOrEqual(1);
    const qAfterResume = await db.campaign_recipients.findUnique({ where: { id: queuedRecipient.id } });
    expect(qAfterResume?.status).toBe("sent");
    expect(mockSentMail).toHaveBeenCalled();
  });

  it("4. Polls App Password mailbox via IMAP: matches In-Reply-To/References, handles same sender/recipient address, HTML-only replies, stop-on-reply, AI category, Unibox & REPLIES count", async () => {
    const userId = `u-imap-full-${Date.now()}-${seq}`;
    await db.users.create({
      data: {
        id: userId,
        email: `${userId}@test.io`,
        name: "Reply Tester",
        role: "user",
        status: "active",
        plan: "agency",
      },
    });
    await startFreeTrialForUser(userId, { trialDays: 14 });
    await recordWorkspaceLegalAcknowledgement(userId);

    const selfEmail = `self-test-${seq}@gmail.com`;
    const mailbox = await createEmailAccount(userId, {
      label: "App Password Gmail",
      from_name: "Alex",
      from_email: selfEmail,
      smtp_host: "smtp.gmail.com",
      smtp_port: 587,
      smtp_security: "tls",
      smtp_username: selfEmail,
      smtp_password: "abcdefghijklmnop",
      imap_host: "imap.gmail.com",
      imap_port: 993,
      imap_security: "ssl",
      imap_username: selfEmail,
      imap_password: "abcdefghijklmnop",
    });

    const campRes = await createOutreachCampaign(userId, {
      name: "Self-Test & References Campaign",
      mode: "custom",
      senderAccountIds: [mailbox.id],
      recipientSource: "manual",
      subjectTemplate: "Quick idea",
      bodyTemplate: "Hi {{first_name}}",
      timezone: "UTC",
      recipients: [
        // Recipient 1: same email address as sender mailbox (self-test!)
        { email: selfEmail, name: "Self Test" },
        // Recipient 2: normal external prospect replying to follow-up step via References
        { email: `prospect-${seq}@acme.com`, name: "Dana Prospect", company: "Acme" },
      ],
    });
    const campaignId = campRes.campaign.id;

    const allRecipients = await db.campaign_recipients.findMany({
      where: { campaign_id: campaignId, user_id: userId },
    });
    const selfRec = allRecipients.find((r: any) => r.email === selfEmail);
    const extRec = allRecipients.find((r: any) => r.email === `prospect-${seq}@acme.com`);

    const selfOutboundMsgId = `<out-self-${seq}@gmail.com>`;
    const extStep0MsgId = `<out-ext-step0-${seq}@gmail.com>`;
    const extFollowupMsgId = `<out-ext-step1-${seq}@gmail.com>`;

    // Simulate outbound initial email to self + follow-up scheduled
    await db.campaign_recipients.update({
      where: { id: selfRec.id },
      data: {
        status: "sent",
        assigned_account_id: mailbox.id,
        thread_message_id: selfOutboundMsgId,
        current_step: 1,
        next_followup_at: new Date(Date.now() + 2 * 86400_000),
      },
    });
    await db.email_messages.create({
      data: {
        user_id: userId,
        recipient_id: selfRec.id,
        email_account_id: mailbox.id,
        direction: "out",
        kind: "initial",
        step_no: 0,
        message_id: selfOutboundMsgId,
        subject: "Quick idea",
        status: "sent",
        sent_at: new Date(),
      },
    });

    // Simulate outbound follow-up step 1 to external prospect
    await db.campaign_recipients.update({
      where: { id: extRec.id },
      data: {
        status: "sent",
        assigned_account_id: mailbox.id,
        thread_message_id: extStep0MsgId,
        current_step: 2,
        next_followup_at: new Date(Date.now() + 3 * 86400_000),
      },
    });
    await db.email_messages.create({
      data: {
        user_id: userId,
        recipient_id: extRec.id,
        email_account_id: mailbox.id,
        direction: "out",
        kind: "followup",
        step_no: 1,
        message_id: extFollowupMsgId,
        subject: "Re: Quick idea",
        status: "sent",
        sent_at: new Date(),
      },
    });

    // Raw RFC-2822 messages in INBOX:
    // 1) Our own outbound message to self (must be skipped because of recorded message_id / X-LeadReachAI header!)
    const outboundInInboxRaw = [
      `From: "Alex" <${selfEmail}>`,
      `To: <${selfEmail}>`,
      `Subject: Quick idea`,
      `Message-ID: ${selfOutboundMsgId}`,
      `X-LeadReachAI-Campaign-Id: ${campaignId}`,
      `X-LeadReachAI-Recipient-Id: ${selfRec.id}`,
      `Content-Type: text/plain; charset=utf-8`,
      ``,
      `Hi Self`,
    ].join("\r\n");

    // 2) Real HTML-only reply from the SAME address (selfEmail -> selfEmail) matching In-Reply-To
    const selfReplyMsgId = `<reply-self-${seq}@mail.gmail.com>`;
    const selfReplyRaw = [
      `From: "Alex" <${selfEmail}>`,
      `To: <${selfEmail}>`,
      `Subject: Re: Quick idea`,
      `Message-ID: ${selfReplyMsgId}`,
      `In-Reply-To: ${selfOutboundMsgId}`,
      `References: ${selfOutboundMsgId}`,
      `Content-Type: text/html; charset=utf-8`,
      ``,
      `<div><p>Yes, let's book a call <strong>tomorrow</strong>!</p></div>`,
    ].join("\r\n");

    // 3) External reply referencing follow-up step 1's Message-ID in References (no In-Reply-To on envelope)
    const extReplyMsgId = `<reply-ext-${seq}@acme.com>`;
    const extReplyRaw = [
      `From: "Dana Prospect" <prospect-${seq}@acme.com>`,
      `To: <${selfEmail}>`,
      `Subject: Re: Quick idea`,
      `Message-ID: ${extReplyMsgId}`,
      `References: ${extFollowupMsgId}`,
      `Content-Type: text/plain; charset=utf-8`,
      ``,
      `Sounds interesting, send me a calendar link.`,
    ].join("\r\n");

    const buildImapMessages = () => [
      {
        uid: 101,
        envelope: {
          from: [{ address: selfEmail }],
          subject: "Quick idea",
          messageId: selfOutboundMsgId,
          date: new Date(),
        },
        source: Buffer.from(outboundInInboxRaw, "utf8"),
      },
      {
        uid: 102,
        envelope: {
          from: [{ address: selfEmail }],
          subject: "Re: Quick idea",
          messageId: selfReplyMsgId,
          inReplyTo: selfOutboundMsgId,
          date: new Date(),
        },
        source: Buffer.from(selfReplyRaw, "utf8"),
      },
      {
        uid: 103,
        envelope: {
          from: [{ address: `prospect-${seq}@acme.com` }],
          subject: "Re: Quick idea",
          messageId: extReplyMsgId,
          date: new Date(),
        },
        source: Buffer.from(extReplyRaw, "utf8"),
      },
    ];

    const pollRes1 = await pollInboxesForReplies({
      createClient: () => {
        const emitter = new EventEmitter() as any;
        emitter.connect = vi.fn(async () => {});
        emitter.getMailboxLock = vi.fn(async () => ({ release: vi.fn() }));
        emitter.status = vi.fn(async () => ({ messages: 3 }));
        emitter.fetch = vi.fn(async function* () {
          for (const m of buildImapMessages()) yield m;
        });
        emitter.logout = vi.fn(async () => {});
        emitter.close = vi.fn();
        return emitter;
      },
    });

    expect(pollRes1.repliesFound).toBe(2);

    // Stop-on-reply + AI category on both recipients
    const selfRecAfter = await db.campaign_recipients.findUnique({ where: { id: selfRec.id } });
    const extRecAfter = await db.campaign_recipients.findUnique({ where: { id: extRec.id } });
    expect(selfRecAfter?.status).toBe("replied");
    expect(selfRecAfter?.next_followup_at).toBeNull();
    expect(selfRecAfter?.reply_category).toBe("interested");

    expect(extRecAfter?.status).toBe("replied");
    expect(extRecAfter?.next_followup_at).toBeNull();
    expect(extRecAfter?.reply_category).toBe("interested");

    // Unibox (email_messages direction='in') has both replies, with HTML-to-text snippet & AI category
    const inboundUnibox = await db.email_messages.findMany({
      where: { user_id: userId, direction: "in" },
    });
    expect(inboundUnibox).toHaveLength(2);
    const selfInboundMsg = inboundUnibox.find((m: any) => m.message_id === selfReplyMsgId);
    expect(selfInboundMsg).toBeTruthy();
    expect(selfInboundMsg.snippet).toContain("Yes, let's book a call tomorrow!");
    expect(selfInboundMsg.snippet).not.toContain("<div>");
    expect(selfInboundMsg.reply_category).toBe("interested");

    // Campaign REPLIES count reflects both replies
    const details = await getCampaignDetails(userId, campaignId);
    expect(details?.stats.replied).toBe(2);
    const listed = await listCampaigns(userId);
    const listedCamp = listed.find((c: any) => c.id === campaignId);
    expect(listedCamp?.repliesCount).toBe(2);

    // Second poll with same messages is idempotent (no duplicate Unibox rows)
    const pollRes2 = await pollInboxesForReplies({
      createClient: () => {
        const emitter = new EventEmitter() as any;
        emitter.connect = vi.fn(async () => {});
        emitter.getMailboxLock = vi.fn(async () => ({ release: vi.fn() }));
        emitter.status = vi.fn(async () => ({ messages: 3 }));
        emitter.fetch = vi.fn(async function* () {
          for (const m of buildImapMessages()) yield m;
        });
        emitter.logout = vi.fn(async () => {});
        emitter.close = vi.fn();
        return emitter;
      },
    });
    expect(pollRes2.repliesFound).toBe(0);
    const inboundAfterSecondPoll = await db.email_messages.findMany({
      where: { user_id: userId, direction: "in" },
    });
    expect(inboundAfterSecondPoll).toHaveLength(2);
  });
});
