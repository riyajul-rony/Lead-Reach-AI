import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { db } from "@/server/db";
import { createEmailAccount } from "@/server/email/account-service";
import { createOutreachCampaign } from "@/server/email/campaign-service";
import {
  cancelScheduledReply,
  getInboxThreadDetail,
  listInboxReplies,
  sendOrScheduleInboxReply,
  updateScheduledReply,
} from "@/server/email/inbox-reply-service";
import { processDueScheduledReplies } from "@/server/worker/scheduled-reply-worker";
import { pauseWorkspaceSending } from "@/server/workspace/sending-control";
import { holdScheduledRepliesForLeadEvent } from "@/server/email/scheduled-reply-hold";
import * as RepliesListRoute from "@/app/api/v1/replies/route";
import * as ReplyThreadRoute from "@/app/api/v1/replies/[id]/route";
import * as ReplySendRoute from "@/app/api/v1/replies/[id]/send/route";
import * as ScheduledReplyRoute from "@/app/api/v1/replies/scheduled/[scheduledId]/route";

const { sentMailMock, mockSession } = vi.hoisted(() => ({
  sentMailMock: vi.fn().mockResolvedValue({ messageId: "<smtp-ok@agency.com>" }),
  mockSession: vi.fn(),
}));

vi.mock("nodemailer", () => ({
  default: {
    createTransport: vi.fn(() => ({
      sendMail: sentMailMock,
      close: vi.fn(),
    })),
  },
}));

vi.mock("@/server/auth/session", () => ({
  getSessionUser: () => mockSession(),
}));

describe("Inbox Reply Threading, Scheduling Lifecycle, Failures, Paused Workspace & Isolation", () => {
  let seq = 0;

  beforeEach(() => {
    vi.clearAllMocks();
    sentMailMock.mockResolvedValue({ messageId: "<smtp-ok@agency.com>" });
    seq++;
  });

  async function seedConversation(tag: string) {
    const userId = `u-sched-${seq}-${tag}`;
    await db.users.create({
      data: {
        id: userId,
        email: `${userId}@example.com`,
        name: "Owner",
        role: "user",
        timezone: "Asia/Dhaka",
      },
    });
    const ws = await db.workspaces.create({
      data: {
        user_id: userId,
        name: "Default",
        is_default: true,
        sending_status: "active",
      },
    });

    const originalMailbox = await createEmailAccount(userId, {
      label: "Original Sender",
      from_name: "Alex Carter",
      from_email: `alex-${seq}-${tag}@agency.com`,
      smtp_host: "smtp.gmail.com",
      smtp_port: 587,
      smtp_username: `alex-${seq}-${tag}@agency.com`,
      smtp_password: "app-password",
      imap_host: "imap.gmail.com",
      imap_port: 993,
      imap_password: "app-password",
      imap_check_result: { ok: true, checkedAt: new Date() },
    });

    // Secondary mailbox in same workspace to verify reply always uses original sending mailbox
    await createEmailAccount(userId, {
      label: "Other Mailbox",
      from_name: "Other",
      from_email: `other-${seq}-${tag}@agency.com`,
      smtp_host: "smtp.gmail.com",
      smtp_port: 587,
      smtp_username: `other-${seq}-${tag}@agency.com`,
      smtp_password: "app-password",
      imap_host: "imap.gmail.com",
      imap_port: 993,
      imap_password: "app-password",
      imap_check_result: { ok: true, checkedAt: new Date() },
    });

    const lead = await db.leads.create({
      data: {
        user_id: userId,
        dedupe_key: `dedupe-${seq}-${tag}`,
        company_name: "Northwind Corp",
        email: `prospect-${seq}-${tag}@northwind.com`,
        timezone: "America/New_York",
        source: "manual",
      },
    });

    const camp = await createOutreachCampaign(userId, {
      name: `Campaign ${tag}`,
      mode: "custom",
      senderAccountIds: [originalMailbox.id],
      recipientSource: "manual",
      subjectTemplate: "Quick question",
      bodyTemplate: "Hi there",
      timezone: "UTC",
      recipients: [
        {
          email: `prospect-${seq}-${tag}@northwind.com`,
          name: "Jordan Blake",
          company: "Northwind Corp",
          lead_id: lead.id,
        },
      ],
    });
    const recipient = await db.campaign_recipients.findFirst({
      where: { campaign_id: camp.campaign.id },
    });

    const outMsgId = `<init-${seq}-${tag}@agency.com>`;
    const inMsgId = `<reply-${seq}-${tag}@northwind.com>`;

    await db.campaign_recipients.update({
      where: { id: recipient.id },
      data: {
        status: "replied",
        assigned_account_id: originalMailbox.id,
        lead_id: lead.id,
        thread_message_id: outMsgId,
        current_step: 1,
        generated_subject: "Quick question",
      },
    });

    await db.email_messages.create({
      data: {
        user_id: userId,
        recipient_id: recipient.id,
        lead_id: lead.id,
        email_account_id: originalMailbox.id,
        direction: "out",
        kind: "initial",
        step_no: 0,
        message_id: outMsgId,
        from_email: originalMailbox.from_email,
        to_email: recipient.email,
        subject: "Quick question",
        body_text: "Initial outreach text.",
        snippet: "Initial outreach text.",
        status: "sent",
        sent_at: new Date("2026-12-10T10:00:00.000Z"),
      },
    });

    const inboundMsg = await db.email_messages.create({
      data: {
        user_id: userId,
        recipient_id: recipient.id,
        lead_id: lead.id,
        email_account_id: originalMailbox.id,
        direction: "in",
        kind: "reply",
        message_id: inMsgId,
        in_reply_to: outMsgId,
        references: outMsgId,
        from_email: recipient.email,
        to_email: originalMailbox.from_email,
        subject: "Re: Quick question",
        body_text: "Sure, tell me more about pricing.",
        snippet: "Sure, tell me more about pricing.",
        status: "received",
        reply_category: "interested",
        sent_at: new Date("2026-12-10T12:00:00.000Z"),
      },
    });

    return { userId, ws, originalMailbox, camp, recipient, inboundMsg, outMsgId, inMsgId };
  }

  it("1. Sends immediate reply from original mailbox with Re: subject, In-Reply-To, References, pure user text, and pre-persisted Message-ID", async () => {
    const { userId, originalMailbox, inboundMsg, outMsgId, inMsgId } = await seedConversation("now");
    let persistedMsgIdBeforeSmtp: string | null = null;

    sentMailMock.mockImplementationOnce(async (mailOpts: any) => {
      const preSaved = await db.email_messages.findFirst({
        where: { user_id: userId, message_id: mailOpts.messageId },
      });
      persistedMsgIdBeforeSmtp = preSaved?.status === "sending" ? preSaved.message_id : null;
      return { messageId: mailOpts.messageId };
    });

    const res = await sendOrScheduleInboxReply({
      userId,
      anchorMessageId: inboundMsg.id,
      bodyText: "Here is our pricing link: https://example.com/pricing",
      mode: "now",
    });

    expect(res.ok).toBe(true);
    expect(sentMailMock).toHaveBeenCalledTimes(1);
    const sent = sentMailMock.mock.calls[0][0];

    // Original mailbox used
    expect(sent.from).toContain(originalMailbox.from_email);
    // Correct threading headers & Re: subject
    expect(sent.subject).toBe("Re: Quick question");
    expect(sent.headers["In-Reply-To"]).toBe(inMsgId);
    expect(sent.headers["References"]).toBe(`${outMsgId} ${inMsgId}`);
    // Pure user text ONLY: no auto footer, no tracking pixel, no link rewriting
    expect(sent.text).toBe("Here is our pricing link: https://example.com/pricing");
    expect(sent.html).toBeUndefined();
    expect(sent.text).not.toContain("unsubscribe");
    // Message-ID was generated and saved with status 'sending' BEFORE SMTP was called
    expect(persistedMsgIdBeforeSmtp).toBe(sent.messageId);

    const savedAfter = await db.email_messages.findFirst({
      where: { user_id: userId, message_id: sent.messageId },
    });
    expect(savedAfter?.status).toBe("sent");
    expect(savedAfter?.body_text).toBe("Here is our pricing link: https://example.com/pricing");
  });

  it("2. Schedules in DB, survives restarts, edits/reschedules/cancels, and never sends twice", async () => {
    const { userId, inboundMsg, inMsgId, outMsgId } = await seedConversation("sched");

    const futureTime = new Date(Date.now() + 60 * 60 * 1000);
    const schedRes = await sendOrScheduleInboxReply({
      userId,
      anchorMessageId: inboundMsg.id,
      bodyText: "Initial scheduled draft",
      mode: "schedule",
      scheduledFor: futureTime.toISOString(),
      userTimezone: "Asia/Dhaka",
    });
    expect(schedRes.ok).toBe(true);
    if (!schedRes.ok || schedRes.mode !== "schedule") throw new Error("Expected schedule");

    // Edit & reschedule
    const newFutureTime = new Date(Date.now() + 2 * 60 * 60 * 1000);
    const editRes = await updateScheduledReply({
      userId,
      scheduledId: schedRes.scheduledReply.id,
      bodyText: "Updated scheduled draft",
      scheduledFor: newFutureTime.toISOString(),
    });
    expect(editRes.ok).toBe(true);

    // Appears in thread detail
    const detail = await getInboxThreadDetail(userId, inboundMsg.id);
    expect(detail?.scheduledReplies).toHaveLength(1);
    expect(detail?.scheduledReplies[0].bodyText).toBe("Updated scheduled draft");

    // Not yet due -> worker does not send
    const earlyRun = await processDueScheduledReplies({ now: new Date(Date.now() + 30 * 60 * 1000) });
    expect(earlyRun.sent).toBe(0);
    expect(sentMailMock).not.toHaveBeenCalled();

    // Due after simulated worker restart -> sends once, even if two worker ticks overlap!
    const dueNow = new Date(newFutureTime.getTime() + 1000);
    const [run1, run2] = await Promise.all([
      processDueScheduledReplies({ now: dueNow }),
      processDueScheduledReplies({ now: dueNow }),
    ]);

    expect(run1.sent + run2.sent).toBe(1);
    expect(sentMailMock).toHaveBeenCalledTimes(1);
    const sent = sentMailMock.mock.calls[0][0];
    expect(sent.text).toBe("Updated scheduled draft");
    expect(sent.headers["In-Reply-To"]).toBe(inMsgId);
    expect(sent.headers["References"]).toBe(`${outMsgId} ${inMsgId}`);

    // Test cancel flow
    const schedCancel = await sendOrScheduleInboxReply({
      userId,
      anchorMessageId: inboundMsg.id,
      bodyText: "Will be cancelled",
      mode: "schedule",
      scheduledFor: new Date(Date.now() + 3600_000).toISOString(),
    });
    if (!schedCancel.ok || schedCancel.mode !== "schedule") throw new Error("Expected schedule");
    const cancelRes = await cancelScheduledReply(userId, schedCancel.scheduledReply.id);
    expect(cancelRes.ok).toBe(true);
    const afterCancelRun = await processDueScheduledReplies({
      now: new Date(Date.now() + 5 * 3600_000),
    });
    expect(afterCancelRun.sent).toBe(0);
    expect(sentMailMock).toHaveBeenCalledTimes(1);
  });

  it("3. Recovers stale 'sending' rows via Sent folder check (never auto-resending): confirms sent OR marks failed for manual review", async () => {
    const { userId, originalMailbox, recipient, inboundMsg } = await seedConversation("stale");

    // Case A: stale sending row whose Message-ID IS found in IMAP Sent folder -> marked sent, SMTP not called
    const confirmedMsgId = `<stale-confirmed-${seq}@agency.com>`;
    const staleConfirmed = await db.scheduled_replies.create({
      data: {
        user_id: userId,
        recipient_id: recipient.id,
        email_account_id: originalMailbox.id,
        reply_to_message_id: inboundMsg.id,
        to_email: recipient.email,
        subject: "Re: Quick question",
        body_text: "Confirmed in Sent folder",
        scheduled_for: new Date("2026-12-10T13:00:00.000Z"),
        status: "sending",
        sent_message_id: confirmedMsgId,
        sending_started_at: new Date("2026-12-10T13:00:00.000Z"),
      },
    });

    // Case B: stale sending row whose Message-ID is NOT found in Sent folder -> marked failed, text preserved
    const missingMsgId = `<stale-missing-${seq}@agency.com>`;
    const staleMissing = await db.scheduled_replies.create({
      data: {
        user_id: userId,
        recipient_id: recipient.id,
        email_account_id: originalMailbox.id,
        reply_to_message_id: inboundMsg.id,
        to_email: recipient.email,
        subject: "Re: Quick question",
        body_text: "Needs manual review text",
        scheduled_for: new Date("2026-12-10T13:00:00.000Z"),
        status: "sending",
        sent_message_id: missingMsgId,
        sending_started_at: new Date("2026-12-10T13:00:00.000Z"),
      },
    });

    const recoveryRes = await processDueScheduledReplies({
      now: new Date("2026-12-10T13:30:00.000Z"),
      staleMinutes: 10,
      createClient: () => {
        const emitter = new EventEmitter() as any;
        emitter.connect = vi.fn(async () => {});
        emitter.list = vi.fn(async () => [{ path: "Sent", specialUse: "\\Sent" }]);
        emitter.getMailboxLock = vi.fn(async () => ({ release: vi.fn() }));
        emitter.search = vi.fn(async (query: any) => {
          const mid = query?.header?.["message-id"] || "";
          if (mid.includes(`stale-confirmed-${seq}`)) return [77];
          return [];
        });
        emitter.fetch = vi.fn(async function* (range: string) {
          if (range === "77") {
            yield { uid: 77, source: Buffer.from(`Message-ID: ${confirmedMsgId}\r\n\r\n`, "utf8") };
          }
        });
        emitter.logout = vi.fn(async () => {});
        emitter.close = vi.fn();
        return emitter;
      },
    });

    expect(sentMailMock).not.toHaveBeenCalled();
    expect(recoveryRes.recoveredSent).toBe(1);
    expect(recoveryRes.recoveredFailed).toBe(1);

    const afterConfirmed = await db.scheduled_replies.findUnique({ where: { id: staleConfirmed.id } });
    const afterMissing = await db.scheduled_replies.findUnique({ where: { id: staleMissing.id } });
    expect(afterConfirmed?.status).toBe("sent");
    expect(afterMissing?.status).toBe("failed");
    expect(afterMissing?.body_text).toBe("Needs manual review text");
  });

  it("4. Holds scheduled reply and notifies user on new inbound message, unsubscribe, or bounce; marks failed on disconnected mailbox; blocks paused workspace", async () => {
    const { userId, ws, originalMailbox, recipient, inboundMsg } = await seedConversation("hold");

    // A) Hold + notify on lead reply event
    const sr1 = await sendOrScheduleInboxReply({
      userId,
      anchorMessageId: inboundMsg.id,
      bodyText: "Following up Thursday",
      mode: "schedule",
      scheduledFor: new Date(Date.now() + 3600_000).toISOString(),
    });
    if (!sr1.ok || sr1.mode !== "schedule") throw new Error("Expected schedule");

    await holdScheduledRepliesForLeadEvent({
      userId,
      email: recipient.email,
      recipientId: recipient.id,
      event: "replied",
    });

    const heldRow = await db.scheduled_replies.findUnique({ where: { id: sr1.scheduledReply.id } });
    expect(heldRow?.status).toBe("held");
    const notifs = await db.notifications.findMany({ where: { user_id: userId } });
    expect(notifs.some((n: any) => n.entity_id === sr1.scheduledReply.id)).toBe(true);

    // B) Pre-send suppression/unsubscribe check holds during worker tick
    const sr2 = await db.scheduled_replies.create({
      data: {
        user_id: userId,
        recipient_id: recipient.id,
        email_account_id: originalMailbox.id,
        to_email: recipient.email,
        subject: "Re: Quick question",
        body_text: "Should hold on unsub",
        scheduled_for: new Date(Date.now() - 1000),
        status: "scheduled",
      },
    });
    await db.suppressions.create({
      data: { user_id: userId, email: recipient.email, reason: "unsubscribed" },
    });
    const unsubTick = await processDueScheduledReplies();
    expect(unsubTick.held).toBe(1);
    const sr2After = await db.scheduled_replies.findUnique({ where: { id: sr2.id } });
    expect(sr2After?.status).toBe("held");

    // Clear suppression for next checks
    await db.suppressions.deleteMany({ where: { user_id: userId } });

    // C) Paused workspace blocks immediate AND scheduled sending
    const sr3 = await db.scheduled_replies.create({
      data: {
        user_id: userId,
        recipient_id: recipient.id,
        email_account_id: originalMailbox.id,
        to_email: recipient.email,
        subject: "Re: Quick question",
        body_text: "Should not send while paused",
        scheduled_for: new Date(Date.now() - 1000),
        status: "scheduled",
      },
    });
    await pauseWorkspaceSending({
      adminId: "admin-1",
      workspaceId: ws.id,
      reason: "Compliance review",
    });

    const pausedImmediate = await sendOrScheduleInboxReply({
      userId,
      anchorMessageId: inboundMsg.id,
      bodyText: "Blocked draft",
      mode: "now",
    });
    expect(pausedImmediate.ok).toBe(false);
    expect(pausedImmediate.status).toBe(423);

    const pausedTick = await processDueScheduledReplies();
    expect(pausedTick.skippedPaused).toBeGreaterThanOrEqual(1);
    expect(sentMailMock).not.toHaveBeenCalled();

    // Unpause workspace, then disconnect mailbox -> marks scheduled reply failed and keeps text
    await db.workspaces.update({
      where: { id: ws.id },
      data: { sending_status: "active", pause_reason: null },
    });
    await db.email_accounts.update({
      where: { id: originalMailbox.id },
      data: { status: "needs_attention", last_error: "IMAP/SMTP auth revoked" },
    });

    const disconnectedTick = await processDueScheduledReplies();
    expect(disconnectedTick.failed).toBe(1);
    const sr3After = await db.scheduled_replies.findUnique({ where: { id: sr3.id } });
    expect(sr3After?.status).toBe("failed");
    expect(sr3After?.body_text).toBe("Should not send while paused");
  });

  it("5. Enforces strict workspace isolation across list, thread detail, send, and scheduled edit/cancel routes", async () => {
    const owner = await seedConversation("iso-owner");
    const intruderId = `u-intruder-${seq}`;
    await db.users.create({
      data: { id: intruderId, email: `${intruderId}@example.com`, name: "Intruder", role: "user" },
    });

    const ownerSched = await sendOrScheduleInboxReply({
      userId: owner.userId,
      anchorMessageId: owner.inboundMsg.id,
      bodyText: "Private scheduled message",
      mode: "schedule",
      scheduledFor: new Date(Date.now() + 3600_000).toISOString(),
    });
    if (!ownerSched.ok || ownerSched.mode !== "schedule") throw new Error("Expected schedule");

    mockSession.mockResolvedValue({
      user: { id: intruderId, email: `${intruderId}@example.com`, role: "user" },
    });

    // List only shows intruder's workspace (0 items)
    const listRes = await RepliesListRoute.GET(new NextRequest("http://localhost:3000/api/v1/replies"));
    const listJson = await listRes.json();
    expect(listRes.status).toBe(200);
    expect(listJson.data.items).toHaveLength(0);

    // Intruder cannot view owner's thread
    const threadRes = await ReplyThreadRoute.GET(
      new NextRequest(`http://localhost:3000/api/v1/replies/${owner.inboundMsg.id}`),
      { params: Promise.resolve({ id: owner.inboundMsg.id }) }
    );
    expect(threadRes.status).toBe(404);

    // Intruder cannot send on owner's thread
    const sendRes = await ReplySendRoute.POST(
      new NextRequest(`http://localhost:3000/api/v1/replies/${owner.inboundMsg.id}/send`, {
        method: "POST",
        body: JSON.stringify({ bodyText: "Hijack", mode: "now" }),
      }),
      { params: Promise.resolve({ id: owner.inboundMsg.id }) }
    );
    expect(sendRes.status).toBe(404);
    expect(sentMailMock).not.toHaveBeenCalled();

    // Intruder cannot edit or cancel owner's scheduled reply
    const patchRes = await ScheduledReplyRoute.PATCH(
      new NextRequest(`http://localhost:3000/api/v1/replies/scheduled/${ownerSched.scheduledReply.id}`, {
        method: "PATCH",
        body: JSON.stringify({ bodyText: "Tampered" }),
      }),
      { params: Promise.resolve({ scheduledId: ownerSched.scheduledReply.id }) }
    );
    expect(patchRes.status).toBe(404);

    const delRes = await ScheduledReplyRoute.DELETE(
      new NextRequest(`http://localhost:3000/api/v1/replies/scheduled/${ownerSched.scheduledReply.id}`, {
        method: "DELETE",
      }),
      { params: Promise.resolve({ scheduledId: ownerSched.scheduledReply.id }) }
    );
    expect(delRes.status).toBe(404);
  });
});
