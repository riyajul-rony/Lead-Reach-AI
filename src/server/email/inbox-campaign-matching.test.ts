import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/server/db";
import { createEmailAccount } from "@/server/email/account-service";
import { createOutreachCampaign } from "@/server/email/campaign-service";
import { pollInboxesForReplies } from "@/server/worker/reply-poller";
import { backfillThreadBodiesFromImap } from "@/server/email/imap-mailbox-sync";
import { listInboxReplies, getInboxThreadDetail } from "@/server/email/inbox-reply-service";

const { mockClassifyReplyIntent } = vi.hoisted(() => ({
  mockClassifyReplyIntent: vi.fn().mockResolvedValue({
    category: "interested",
    confidence: 0.91,
    source: "ai",
  }),
}));

vi.mock("@/server/ai/reply-classifier", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/ai/reply-classifier")>();
  return {
    ...actual,
    classifyReplyIntent: (...args: any[]) => mockClassifyReplyIntent(...args),
  };
});

describe("Inbox Privacy, Campaign Matching, UID Cursor, Stop-on-Reply & Backfill", () => {
  let seq = 0;

  beforeEach(() => {
    vi.clearAllMocks();
    seq++;
  });

  async function seedUserAndMailbox(suffix: string) {
    const userId = `u-match-${seq}-${suffix}`;
    await db.users.create({
      data: {
        id: userId,
        email: `${userId}@example.com`,
        name: "Inbox Owner",
        role: "user",
        timezone: "America/New_York",
      },
    });
    const mailbox = await createEmailAccount(userId, {
      label: `Primary-${suffix}`,
      from_name: "Alex",
      from_email: `alex-${seq}-${suffix}@agency.com`,
      smtp_host: "smtp.gmail.com",
      smtp_port: 587,
      smtp_username: `alex-${seq}-${suffix}@agency.com`,
      smtp_password: "app-password",
      imap_host: "imap.gmail.com",
      imap_port: 993,
      imap_password: "app-password",
      imap_check_result: { ok: true, checkedAt: new Date() },
    });
    return { userId, mailbox };
  }

  it("1. Privacy: never stores unrelated inbox mail that neither references our Message-IDs nor comes from a workspace lead/recipient", async () => {
    const { userId, mailbox } = await seedUserAndMailbox("privacy");

    const strangerRaw = [
      `From: "Netflix Billing" <billing@netflix.com>`,
      `To: <${mailbox.from_email}>`,
      `Subject: Your monthly receipt`,
      `Message-ID: <receipt-stranger-${seq}@netflix.com>`,
      `Content-Type: text/plain; charset=utf-8`,
      ``,
      `Thank you for your payment.`,
    ].join("\r\n");

    const res = await pollInboxesForReplies({
      createClient: ({ accountId }) => {
        const emitter = new EventEmitter() as any;
        emitter.connect = vi.fn(async () => {});
        emitter.getMailboxLock = vi.fn(async () => ({ release: vi.fn() }));
        emitter.status = vi.fn(async () => ({
          messages: 1,
          uidValidity: 9001,
          uidNext: 52,
        }));
        emitter.fetch = vi.fn(async function* () {
          if (accountId === mailbox.id) {
            yield {
              uid: 51,
              envelope: {
                from: [{ address: "billing@netflix.com" }],
                to: [{ address: mailbox.from_email }],
                subject: "Your monthly receipt",
                messageId: `<receipt-stranger-${seq}@netflix.com>`,
                date: new Date(),
              },
              source: Buffer.from(strangerRaw, "utf8"),
            };
          }
        });
        emitter.logout = vi.fn(async () => {});
        emitter.close = vi.fn();
        return emitter;
      },
    });

    expect(res.repliesFound).toBe(0);
    const msgs = await db.email_messages.findMany({ where: { user_id: userId } });
    expect(msgs).toHaveLength(0);

    // UID cursor & UIDVALIDITY persisted even when mail was skipped for privacy
    const updatedAcc = await db.email_accounts.findUnique({ where: { id: mailbox.id } });
    expect(updatedAcc?.last_imap_uid).toBe(51);
    expect(String(updatedAcc?.last_imap_uidvalidity)).toBe("9001");
  });

  it("2. Matches campaign unambiguously via In-Reply-To, and marks ambiguous multi-campaign leads as unmatched without guessing while stopping all pending follow-ups", async () => {
    const { userId, mailbox } = await seedUserAndMailbox("ambig");

    const campA = await createOutreachCampaign(userId, {
      name: "Campaign Alpha",
      mode: "custom",
      senderAccountIds: [mailbox.id],
      recipientSource: "manual",
      subjectTemplate: "Partnership A",
      bodyTemplate: "Hi there",
      timezone: "UTC",
      recipients: [{ email: `lead-${seq}@target.com`, name: "Pat Lee", company: "Target Co" }],
    });
    const campB = await createOutreachCampaign(userId, {
      name: "Campaign Beta",
      mode: "custom",
      senderAccountIds: [mailbox.id],
      recipientSource: "manual",
      subjectTemplate: "Partnership B",
      bodyTemplate: "Hello there",
      timezone: "UTC",
      recipients: [{ email: `lead-${seq}@target.com`, name: "Pat Lee", company: "Target Co" }],
    });

    const recA = await db.campaign_recipients.findFirst({
      where: { campaign_id: campA.campaign.id },
    });
    const recB = await db.campaign_recipients.findFirst({
      where: { campaign_id: campB.campaign.id },
    });

    const outMsgIdA = `<out-a-${seq}@agency.com>`;
    const outMsgIdB = `<out-b-${seq}@agency.com>`;

    await db.campaign_recipients.update({
      where: { id: recA.id },
      data: {
        status: "sent",
        assigned_account_id: mailbox.id,
        thread_message_id: outMsgIdA,
        generated_subject: "Partnership A",
        sent_at: new Date(),
        next_followup_at: new Date(Date.now() + 86400_000),
      },
    });
    await db.campaign_recipients.update({
      where: { id: recB.id },
      data: {
        status: "sent",
        assigned_account_id: mailbox.id,
        thread_message_id: outMsgIdB,
        generated_subject: "Partnership B",
        sent_at: new Date(),
        next_followup_at: new Date(Date.now() + 2 * 86400_000),
      },
    });
    await db.email_messages.create({
      data: {
        user_id: userId,
        recipient_id: recA.id,
        email_account_id: mailbox.id,
        direction: "out",
        kind: "initial",
        message_id: outMsgIdA,
        subject: "Partnership A",
        status: "sent",
      },
    });

    // Ambiguous inbound message: no In-Reply-To / References, generic subject matching neither campaign
    const ambiguousReplyId = `<ambig-reply-${seq}@target.com>`;
    const ambiguousRaw = [
      `From: "Pat Lee" <lead-${seq}@target.com>`,
      `To: <${mailbox.from_email}>`,
      `Subject: Checking in`,
      `Message-ID: ${ambiguousReplyId}`,
      `Content-Type: text/html; charset=utf-8`,
      ``,
      `<p>Please call me at 555-0100.</p><script>evil()</script><img src="https://track.example/p.png" />`,
    ].join("\r\n");

    // Unambiguous inbound message: references outMsgIdA -> Campaign Alpha
    const exactReplyId = `<exact-reply-${seq}@target.com>`;
    const exactRaw = [
      `From: "Pat Lee" <lead-${seq}@target.com>`,
      `To: <${mailbox.from_email}>`,
      `Subject: Re: Partnership A`,
      `Message-ID: ${exactReplyId}`,
      `In-Reply-To: ${outMsgIdA}`,
      `Content-Type: text/plain; charset=utf-8`,
      ``,
      `Got your note on Partnership A.\n\nOn Mon, Dec 14, 2026 Alex wrote:\n> Partnership A`,
    ].join("\r\n");

    await pollInboxesForReplies({
      createClient: ({ accountId }) => {
        const emitter = new EventEmitter() as any;
        emitter.connect = vi.fn(async () => {});
        emitter.getMailboxLock = vi.fn(async () => ({ release: vi.fn() }));
        emitter.status = vi.fn(async () => ({ messages: 2, uidValidity: 100, uidNext: 13 }));
        emitter.fetch = vi.fn(async function* () {
          if (accountId !== mailbox.id) return;
          yield {
            uid: 11,
            envelope: {
              from: [{ address: `lead-${seq}@target.com` }],
              to: [{ address: mailbox.from_email }],
              subject: "Checking in",
              messageId: ambiguousReplyId,
              date: new Date("2026-12-14T10:00:00.000Z"),
            },
            source: Buffer.from(ambiguousRaw, "utf8"),
          };
          yield {
            uid: 12,
            envelope: {
              from: [{ address: `lead-${seq}@target.com` }],
              to: [{ address: mailbox.from_email }],
              subject: "Re: Partnership A",
              messageId: exactReplyId,
              inReplyTo: outMsgIdA,
              date: new Date("2026-12-14T10:05:00.000Z"),
            },
            source: Buffer.from(exactRaw, "utf8"),
          };
        });
        emitter.logout = vi.fn(async () => {});
        emitter.close = vi.fn();
        return emitter;
      },
    });

    // Both recipients in workspace had pending follow-ups stopped even though UID 11 was ambiguous
    const afterA = await db.campaign_recipients.findUnique({ where: { id: recA.id } });
    const afterB = await db.campaign_recipients.findUnique({ where: { id: recB.id } });
    expect(afterA?.status).toBe("replied");
    expect(afterA?.next_followup_at).toBeNull();
    expect(afterB?.status).toBe("replied");
    expect(afterB?.next_followup_at).toBeNull();

    // Check listInboxReplies: ambiguous reply has campaign === null; exact reply has Campaign Alpha
    const list = await listInboxReplies({ userId });
    const ambigItem = list.items.find((i) => i.fromEmail === `lead-${seq}@target.com` && i.campaign === null);
    const exactItem = list.items.find((i) => i.campaign?.id === campA.campaign.id);
    expect(ambigItem).toBeDefined();
    expect(exactItem).toBeDefined();
    expect(exactItem?.preview).toBe("Got your note on Partnership A.");

    // Unmatched filter shows only unmatched
    const unmatchedOnly = await listInboxReplies({ userId, campaignId: "unmatched" });
    expect(unmatchedOnly.items.every((i) => i.campaign === null)).toBe(true);
    expect(unmatchedOnly.items.length).toBeGreaterThanOrEqual(1);

    // Full sanitized HTML & body stored on ambiguous message
    const storedAmbig = await db.email_messages.findFirst({
      where: { user_id: userId, message_id: ambiguousReplyId },
    });
    expect(storedAmbig?.body_text).toContain("Please call me at 555-0100.");
    expect(storedAmbig?.body_html).not.toContain("<script");
    expect(storedAmbig?.body_html).not.toContain("<img");
  });

  it("3. Uses UID cursor for incremental sync and resets safely on UIDVALIDITY change with Message-ID dedupe", async () => {
    const { userId, mailbox } = await seedUserAndMailbox("uid");
    const camp = await createOutreachCampaign(userId, {
      name: "UID Cursor Camp",
      mode: "custom",
      senderAccountIds: [mailbox.id],
      recipientSource: "manual",
      subjectTemplate: "UID Test",
      bodyTemplate: "Hello",
      timezone: "UTC",
      recipients: [{ email: `uidlead-${seq}@target.com`, name: "UID Lead" }],
    });
    const rec = await db.campaign_recipients.findFirst({ where: { campaign_id: camp.campaign.id } });
    await db.campaign_recipients.update({
      where: { id: rec.id },
      data: { status: "sent", assigned_account_id: mailbox.id, sent_at: new Date() },
    });

    const msg1Id = `<uid-msg-1-${seq}@target.com>`;
    const msg2Id = `<uid-msg-2-${seq}@target.com>`;
    const makeRaw = (id: string, body: string) =>
      `From: <uidlead-${seq}@target.com>\r\nTo: <${mailbox.from_email}>\r\nSubject: Re: UID Test\r\nMessage-ID: ${id}\r\nContent-Type: text/plain\r\n\r\n${body}`;

    // Poll 1: establishes UID 200 and UIDVALIDITY 555
    await pollInboxesForReplies({
      createClient: ({ accountId }) => {
        const emitter = new EventEmitter() as any;
        emitter.connect = vi.fn(async () => {});
        emitter.getMailboxLock = vi.fn(async () => ({ release: vi.fn() }));
        emitter.status = vi.fn(async () => ({ messages: 1, uidValidity: 555, uidNext: 201 }));
        emitter.fetch = vi.fn(async function* () {
          if (accountId !== mailbox.id) return;
          yield {
            uid: 200,
            envelope: {
              from: [{ address: `uidlead-${seq}@target.com` }],
              subject: "Re: UID Test",
              messageId: msg1Id,
              date: new Date(),
            },
            source: Buffer.from(makeRaw(msg1Id, "First reply"), "utf8"),
          };
        });
        emitter.logout = vi.fn(async () => {});
        emitter.close = vi.fn();
        return emitter;
      },
    });

    // Poll 2: same UIDVALIDITY=555, uidNext=201 -> should NOT even call fetch for this mailbox!
    const fetchSpy2 = vi.fn(async function* () {});
    await pollInboxesForReplies({
      createClient: ({ accountId }) => {
        const emitter = new EventEmitter() as any;
        emitter.connect = vi.fn(async () => {});
        emitter.getMailboxLock = vi.fn(async () => ({ release: vi.fn() }));
        emitter.status = vi.fn(async () =>
          accountId === mailbox.id
            ? { messages: 1, uidValidity: 555, uidNext: 201 }
            : { messages: 0 }
        );
        emitter.fetch = accountId === mailbox.id ? fetchSpy2 : vi.fn(async function* () {});
        emitter.logout = vi.fn(async () => {});
        emitter.close = vi.fn();
        return emitter;
      },
    });
    expect(fetchSpy2).not.toHaveBeenCalled();

    // Poll 3: UIDVALIDITY changed to 777 (UIDs renumbered 1, 2) -> resets cursor, dedupes msg1, stores msg2
    const res3 = await pollInboxesForReplies({
      createClient: ({ accountId }) => {
        const emitter = new EventEmitter() as any;
        emitter.connect = vi.fn(async () => {});
        emitter.getMailboxLock = vi.fn(async () => ({ release: vi.fn() }));
        emitter.status = vi.fn(async () => ({ messages: 2, uidValidity: 777, uidNext: 3 }));
        emitter.fetch = vi.fn(async function* () {
          if (accountId !== mailbox.id) return;
          yield {
            uid: 1,
            envelope: {
              from: [{ address: `uidlead-${seq}@target.com` }],
              subject: "Re: UID Test",
              messageId: msg1Id,
              date: new Date(),
            },
            source: Buffer.from(makeRaw(msg1Id, "First reply"), "utf8"),
          };
          yield {
            uid: 2,
            envelope: {
              from: [{ address: `uidlead-${seq}@target.com` }],
              subject: "Re: UID Test",
              messageId: msg2Id,
              date: new Date(),
            },
            source: Buffer.from(makeRaw(msg2Id, "Second reply after UIDVALIDITY reset"), "utf8"),
          };
        });
        emitter.logout = vi.fn(async () => {});
        emitter.close = vi.fn();
        return emitter;
      },
    });

    expect(res3.repliesFound).toBe(1);
    const msgs = await db.email_messages.findMany({ where: { user_id: userId, direction: "in" } });
    expect(msgs).toHaveLength(2);
    const accAfter = await db.email_accounts.findUnique({ where: { id: mailbox.id } });
    expect(accAfter?.last_imap_uid).toBe(2);
    expect(String(accAfter?.last_imap_uidvalidity)).toBe("777");
  });

  it("4. Backfills existing threads from IMAP Inbox & Sent by Message-ID and labels unfound messages as preview only", async () => {
    const { userId, mailbox } = await seedUserAndMailbox("backfill");
    const camp = await createOutreachCampaign(userId, {
      name: "Backfill Camp",
      mode: "custom",
      senderAccountIds: [mailbox.id],
      recipientSource: "manual",
      subjectTemplate: "Backfill Intro",
      bodyTemplate: "Hi",
      timezone: "UTC",
      recipients: [{ email: `bf-${seq}@target.com`, name: "BF Lead" }],
    });
    const rec = await db.campaign_recipients.findFirst({ where: { campaign_id: camp.campaign.id } });

    const outId = `<bf-out-${seq}@agency.com>`;
    const inFoundId = `<bf-in-found-${seq}@target.com>`;
    const inMissingId = `<bf-in-missing-${seq}@target.com>`;

    await db.email_messages.create({
      data: {
        user_id: userId,
        recipient_id: rec.id,
        email_account_id: mailbox.id,
        direction: "out",
        kind: "initial",
        message_id: outId,
        subject: "Backfill Intro",
        snippet: "Hi...",
        status: "sent",
        sent_at: new Date("2026-12-10T10:00:00.000Z"),
      },
    });
    const anchor = await db.email_messages.create({
      data: {
        user_id: userId,
        recipient_id: rec.id,
        email_account_id: mailbox.id,
        direction: "in",
        kind: "reply",
        message_id: inFoundId,
        in_reply_to: outId,
        subject: "Re: Backfill Intro",
        snippet: "Full reply preview",
        status: "received",
        sent_at: new Date("2026-12-10T11:00:00.000Z"),
      },
    });
    await db.email_messages.create({
      data: {
        user_id: userId,
        recipient_id: rec.id,
        email_account_id: mailbox.id,
        direction: "in",
        kind: "reply",
        message_id: inMissingId,
        in_reply_to: outId,
        subject: "Re: Backfill Intro",
        snippet: "Deleted from IMAP snippet",
        status: "received",
        sent_at: new Date("2026-12-10T12:00:00.000Z"),
      },
    });

    const bfRes = await backfillThreadBodiesFromImap({
      userId,
      createClient: () => {
        let lockedFolder = "";
        const emitter = new EventEmitter() as any;
        emitter.connect = vi.fn(async () => {});
        emitter.list = vi.fn(async () => [
          { path: "INBOX" },
          { path: "Sent", specialUse: "\\Sent" },
        ]);
        emitter.getMailboxLock = vi.fn(async (folder: string) => {
          lockedFolder = folder;
          return { release: vi.fn() };
        });
        emitter.search = vi.fn(async (query: any) => {
          const mid = query?.header?.["message-id"] || "";
          if (lockedFolder === "Sent" && mid.includes(`bf-out-${seq}`)) return [10];
          if (lockedFolder === "INBOX" && mid.includes(`bf-in-found-${seq}`)) return [20];
          return [];
        });
        emitter.fetch = vi.fn(async function* (range: string) {
          if (lockedFolder === "Sent" && range === "10") {
            yield {
              uid: 10,
              source: Buffer.from(
                `From: <${mailbox.from_email}>\r\nMessage-ID: ${outId}\r\nSubject: Backfill Intro\r\nContent-Type: text/plain\r\n\r\nFull outbound pitch body.`,
                "utf8"
              ),
            };
          }
          if (lockedFolder === "INBOX" && range === "20") {
            yield {
              uid: 20,
              source: Buffer.from(
                `From: <bf-${seq}@target.com>\r\nMessage-ID: ${inFoundId}\r\nSubject: Re: Backfill Intro\r\nContent-Type: text/plain\r\n\r\nFull inbound reply body.`,
                "utf8"
              ),
            };
          }
        });
        emitter.logout = vi.fn(async () => {});
        emitter.close = vi.fn();
        return emitter;
      },
    });

    expect(bfRes.updated).toBe(2);
    expect(bfRes.notFound).toBe(1);

    const detail = await getInboxThreadDetail(userId, anchor.id);
    expect(detail?.messages).toHaveLength(3);
    expect(detail?.messages[0].bodyText).toBe("Full outbound pitch body.");
    expect(detail?.messages[0].isPreviewOnly).toBe(false);
    expect(detail?.messages[1].bodyText).toBe("Full inbound reply body.");
    expect(detail?.messages[1].isPreviewOnly).toBe(false);
    expect(detail?.messages[2].bodyText).toBeNull();
    expect(detail?.messages[2].isPreviewOnly).toBe(true);
  });
});
