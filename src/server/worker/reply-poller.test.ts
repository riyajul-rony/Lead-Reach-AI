import { EventEmitter } from "node:events";
import { describe, it, expect, vi } from "vitest";
import { isAutoReplyMessage, isBounceMessage, pollInboxesForReplies } from "./reply-poller";
import { accountHasWorkingReplyDetection, createEmailAccount } from "@/server/email/account-service";
import { getReplyCapabilityInfo } from "@/lib/warmup-ui";
import { db } from "@/server/db";

describe("Phase 6: Compliance, Unsubscribe & Reply Detection", () => {
  describe("1. Auto-Reply & Out-of-Office Classification", () => {
    it("identifies out-of-office automated subjects and body text", () => {
      expect(isAutoReplyMessage("Automatic reply: Vacation notice", "I am out of the office until Monday.")).toBe(true);
      expect(isAutoReplyMessage("Out of Office: Dental appointment", "Please contact team.")).toBe(true);
      expect(isAutoReplyMessage("Auto-reply: Thanks for reaching out", "This is an automated response.")).toBe(true);
    });

    it("classifies genuine human responses as NOT auto-reply", () => {
      expect(isAutoReplyMessage("Re: Quick question", "Hi Alex, yes I have 10 minutes Thursday afternoon.")).toBe(false);
      expect(isAutoReplyMessage("Partnership inquiry", "Could you send over some case studies first?")).toBe(false);
    });
  });

  describe("2. Bounce & Delivery Failure Classification", () => {
    it("identifies mailer-daemon, postmaster, and failure notification subjects", () => {
      expect(isBounceMessage("mailer-daemon@googlemail.com", "Delivery Status Notification (Failure)")).toBe(true);
      expect(isBounceMessage("postmaster@targetdomain.com", "Undeliverable: Partnership inquiry")).toBe(true);
      expect(isBounceMessage("bounce-handler@outreach.com", "Mail delivery failed: returning message to sender")).toBe(true);
    });

    it("does not flag ordinary prospect senders as bounces", () => {
      expect(isBounceMessage("ceo@acmemotors.com", "Re: Partnership idea")).toBe(false);
      expect(isBounceMessage("marketing@dealership.com", "Thanks for reaching out")).toBe(false);
    });
  });

  describe("3. Tracking & Unsubscribe State Verification", () => {
    it("clears next_followup_at and adds suppression on unsubscribe", async () => {
      const testUserId = "user-unsub-test-789";
      const campaign = await db.outreach_campaigns.create({
        data: {
          user_id: testUserId,
          name: "Unsubscribe Test Campaign",
          mode: "custom",
          status: "running",
          timezone: "UTC",
        },
      });

      const recipient = await db.campaign_recipients.create({
        data: {
          user_id: testUserId,
          campaign_id: campaign.id,
          email: "prospect_unsub@target.com",
          status: "sent",
          unsubscribe_token: "test-token-unsub-999",
          next_followup_at: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000),
        },
      });

      // Simulate unsubscribe action
      await db.campaign_recipients.update({
        where: { id: recipient.id },
        data: { status: "unsubscribed", next_followup_at: null },
      });

      await db.suppressions.create({
        data: {
          user_id: testUserId,
          email: recipient.email.toLowerCase(),
          reason: "unsubscribed",
          source_campaign_id: campaign.id,
        },
      });

      const updated = await db.campaign_recipients.findUnique({
        where: { id: recipient.id },
      });
      expect(updated?.status).toBe("unsubscribed");
      expect(updated?.next_followup_at).toBeNull();

      const suppression = await db.suppressions.findFirst({
        where: { user_id: testUserId, email: recipient.email.toLowerCase() },
      });
      expect(suppression).toBeDefined();
      expect(suppression?.reason).toBe("unsubscribed");
    });
  });

  describe("4. IMAP-less Sender with Reply-To & Separate Reply Inbox Flow", () => {
    it("matches replies received by a designated Reply Inbox and activates Stop-On-Reply", async () => {
      const testUserId = "user-reply-inbox-test-101";

      // 1. Account B: The designated Reply Inbox (e.g. Gmail with IMAP)
      const replyInbox = await db.email_accounts.create({
        data: {
          user_id: testUserId,
          label: "Designated Reply Inbox",
          from_email: "reply_catcher@domain.com",
          imap_host: "imap.gmail.com",
          imap_port: 993,
          status: "active",
        },
      });

      // 2. Account A: Zoho Free sender without IMAP, pointing to Account B as Reply Inbox
      const senderAccount = await db.email_accounts.create({
        data: {
          user_id: testUserId,
          label: "Zoho Free Sender (No IMAP)",
          from_email: "outreach@zohofree.com",
          reply_to: "reply_catcher@domain.com",
          reply_inbox_account_id: replyInbox.id,
          smtp_host: "smtp.zoho.com",
          smtp_port: 465,
          imap_host: null,
          status: "active",
        },
      });

      // 3. Campaign & Recipient assigned to Account A
      const campaign = await db.outreach_campaigns.create({
        data: {
          user_id: testUserId,
          name: "Zoho Free Outreach",
          mode: "custom",
          status: "running",
          timezone: "UTC",
        },
      });

      const prospectEmail = "lead_buyer@enterprise.com";
      const threadMessageId = "<leadreach_zoho_test_456@domain.com>";

      const recipient = await db.campaign_recipients.create({
        data: {
          user_id: testUserId,
          campaign_id: campaign.id,
          assigned_account_id: senderAccount.id,
          email: prospectEmail,
          status: "sent",
          thread_message_id: threadMessageId,
          generated_subject: "Quick question on expansion",
          next_followup_at: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000), // Followup scheduled in 2 days
        },
      });

      // Verify initial followup state
      expect(recipient.next_followup_at).toBeDefined();

      // 4. Test monitoring linkage:
      // When reply poller inspects replyInbox, find forwarding accounts
      const forwarding = await db.email_accounts.findMany({
        where: {
          user_id: replyInbox.user_id,
          OR: [
            { reply_inbox_account_id: replyInbox.id },
            { reply_to: replyInbox.from_email },
          ],
        },
        select: { id: true },
      });
      const monitoredAccountIds = [replyInbox.id, ...forwarding.map((f: any) => f.id)];

      expect(monitoredAccountIds).toContain(senderAccount.id);

      // 5. Test matching by In-Reply-To thread ID
      const matchedByThread = await db.campaign_recipients.findFirst({
        where: {
          thread_message_id: threadMessageId,
          user_id: replyInbox.user_id,
        },
      });
      expect(matchedByThread?.id).toBe(recipient.id);

      // 6. Test matching by fromAddress via monitoredAccountIds fallback
      const matchedBySender = await db.campaign_recipients.findFirst({
        where: {
          email: prospectEmail,
          assigned_account_id: { in: monitoredAccountIds },
        },
      });
      expect(matchedBySender?.id).toBe(recipient.id);

      // 7. Simulate Reply Detected: Stop-on-Reply executes
      await db.campaign_recipients.update({
        where: { id: recipient.id },
        data: {
          status: "replied",
          replied_at: new Date(),
          next_followup_at: null,
        },
      });

      const updatedRecipient = await db.campaign_recipients.findUnique({
        where: { id: recipient.id },
      });

      expect(updatedRecipient?.status).toBe("replied");
      expect(updatedRecipient?.next_followup_at).toBeNull();
    });
  });

  describe("5. IMAP Error Event & Hanging Socket Resilience", () => {
    it("handles ImapFlow 'error' event (ETIMEDOUT) and hanging connections without crashing and still polls healthy accounts", async () => {
      const userId = `user-imap-resilience-${Date.now()}`;
      await db.users.create({
        data: {
          id: userId,
          email: `${userId}@example.com`,
          name: "Resilience Tester",
          role: "user",
        },
      });

      const errorAcc = await createEmailAccount(userId, {
        label: "Socket Error Account",
        from_email: `sockerr-${Date.now()}@example.com`,
        smtp_host: "smtp.example.com",
        smtp_port: 587,
        smtp_username: "sockerr@example.com",
        smtp_password: "secret-password-never-log",
        imap_host: "imap.broken-socket.example.com",
        imap_port: 993,
      });

      const hangAcc = await createEmailAccount(userId, {
        label: "Hanging Account",
        from_email: `hang-${Date.now()}@example.com`,
        smtp_host: "smtp.example.com",
        smtp_port: 587,
        smtp_username: "hang@example.com",
        smtp_password: "secret-password-never-log",
        imap_host: "imap.hanging.example.com",
        imap_port: 993,
      });

      const healthyAcc = await createEmailAccount(userId, {
        label: "Healthy Account",
        from_email: `healthy-${Date.now()}@example.com`,
        smtp_host: "smtp.example.com",
        smtp_port: 587,
        smtp_username: "healthy@example.com",
        smtp_password: "secret-password-never-log",
        imap_host: "imap.healthy.example.com",
        imap_port: 993,
      });

      // Seed a previous IMAP error on the healthy account to confirm recovery clears it
      await db.email_accounts.update({
        where: { id: healthyAcc.id },
        data: {
          last_error: "IMAP poll error (ECONNRESET) at 2026-11-30T00:00:00.000Z: Old reset",
          consecutive_imap_failures: 2,
        },
      });
      // Seed 2 prior consecutive transient failures so this poll crosses the threshold of 3
      await db.email_accounts.update({
        where: { id: errorAcc.id },
        data: { consecutive_imap_failures: 2 },
      });
      await db.email_accounts.update({
        where: { id: hangAcc.id },
        data: { consecutive_imap_failures: 2 },
      });

      const closeSpies: Record<string, ReturnType<typeof vi.fn>> = {};
      const logoutSpies: Record<string, ReturnType<typeof vi.fn>> = {};
      const now = new Date("2026-12-01T16:45:00.000Z");

      const result = await pollInboxesForReplies({
        perAccountTimeoutMs: 60,
        concurrency: 2,
        now,
        createClient: ({ accountId }) => {
          const emitter = new EventEmitter() as any;
          const closeSpy = vi.fn();
          const logoutSpy = vi.fn(async () => {});
          closeSpies[accountId] = closeSpy;
          logoutSpies[accountId] = logoutSpy;

          emitter.close = closeSpy;
          emitter.logout = logoutSpy;

          if (accountId === errorAcc.id) {
            emitter.connect = vi.fn(async () => {
              const sockErr = Object.assign(new Error("Socket timeout"), { code: "ETIMEDOUT" });
              // Emit 'error' just like ImapFlow's TLSSocket would; without listener Node crashes
              emitter.emit("error", sockErr);
              throw sockErr;
            });
          } else if (accountId === hangAcc.id) {
            emitter.connect = vi.fn(() => new Promise(() => {}));
            // Simulate logout also hanging so close() must be used
            const hangingLogout = vi.fn(() => new Promise(() => {}));
            logoutSpies[accountId] = hangingLogout;
            emitter.logout = hangingLogout;
          } else {
            emitter.connect = vi.fn(async () => {});
            emitter.getMailboxLock = vi.fn(async () => ({ release: vi.fn() }));
            emitter.status = vi.fn(async () => ({ messages: 0 }));
          }

          return emitter;
        },
      });

      expect(result.checked).toBeGreaterThanOrEqual(3);

      // Healthy account polled and prior IMAP error cleared
      const healthyAfter = await db.email_accounts.findUnique({ where: { id: healthyAcc.id } });
      expect(healthyAfter?.last_polled_at).toBeTruthy();
      expect(healthyAfter?.last_error).toBeNull();
      expect(healthyAfter?.imap_check_status).toBe("ok");
      expect(healthyAfter?.imap_checked_at).toBeTruthy();
      expect(healthyAfter?.imap_check_error).toBeNull();
      expect(healthyAfter?.consecutive_imap_failures).toBe(0);
      expect(logoutSpies[healthyAcc.id]).toHaveBeenCalled();

      // Error-emitting account did not crash, recorded ETIMEOUT + timestamp, kept active for SMTP, closed socket
      const errorAfter = await db.email_accounts.findUnique({ where: { id: errorAcc.id } });
      expect(errorAfter?.status).toBe("active");
      expect(errorAfter?.last_error).toContain("IMAP poll error (ETIMEDOUT)");
      expect(errorAfter?.last_error).toContain("2026-12-01T16:45:00.000Z");
      expect(errorAfter?.last_error).not.toContain("secret-password-never-log");
      expect(errorAfter?.imap_check_status).toBe("error");
      expect(errorAfter?.imap_checked_at).toBeTruthy();
      expect(errorAfter?.imap_check_error).toContain("IMAP poll error (ETIMEDOUT)");
      expect(closeSpies[errorAcc.id]).toHaveBeenCalled();

      // Hanging account timed out quickly, forced close() without blocking on hanging logout()
      const hangAfter = await db.email_accounts.findUnique({ where: { id: hangAcc.id } });
      expect(hangAfter?.last_error).toContain("IMAP poll error");
      expect(hangAfter?.last_error).toContain("timeout");
      expect(hangAfter?.imap_check_status).toBe("error");
      expect(hangAfter?.imap_check_error).toContain("timeout");
      expect(closeSpies[hangAcc.id]).toHaveBeenCalled();
      expect(logoutSpies[hangAcc.id]).not.toHaveBeenCalled();

      // Surfaces on Email Accounts UI as a reply detection problem
      const replyCheck = accountHasWorkingReplyDetection(errorAfter!);
      expect(replyCheck.capable).toBe(false);
      expect(replyCheck.reason).toContain("IMAP poll error (ETIMEDOUT)");

      const uiCap = getReplyCapabilityInfo({
        id: errorAfter!.id,
        status: errorAfter!.status,
        imap_host: errorAfter!.imap_host,
        has_imap_password: true,
        has_reply_detection: replyCheck.capable,
        reply_detection_reason: replyCheck.reason,
        imap_check_status: errorAfter!.imap_check_status,
        imap_checked_at: errorAfter!.imap_checked_at,
        imap_check_error: errorAfter!.imap_check_error,
        last_error: errorAfter!.last_error,
      });
      expect(uiCap.capable).toBe(false);
      expect(uiCap.state).toBe("error");
      expect(uiCap.badgeLabel).toContain("Error:");
      expect(uiCap.badgeLabel).toContain("ETIMEDOUT");
      expect(uiCap.tooltipContent).toContain("ETIMEDOUT");
    });
  });

  it("retries once on NoConnection with a fresh client, escalates only after 3 consecutive transient failures, and clears on success", async () => {
    const userId = `u-imap-retry-${Date.now()}`;
    const retryAcc = await createEmailAccount(userId, {
      label: "Retry Account",
      from_email: `retry-${Date.now()}@example.com`,
      smtp_host: "smtp.example.com",
      smtp_port: 587,
      smtp_username: "retry@example.com",
      smtp_password: "secret",
      imap_host: "imap.example.com",
      imap_port: 993,
    });
    const authFailAcc = await createEmailAccount(userId, {
      label: "Auth Fail Account",
      from_email: `auth-${Date.now()}@example.com`,
      smtp_host: "smtp.example.com",
      smtp_port: 587,
      smtp_username: "auth@example.com",
      smtp_password: "secret",
      imap_host: "imap.example.com",
      imap_port: 993,
    });

    const attemptsByAcc: Record<string, number> = {};
    const now = new Date("2026-12-30T16:45:00.000Z");

    // Pass 1: retryAcc hits NoConnection on attempt 1, succeeds on attempt 2; authFailAcc hits EAUTH immediately
    await pollInboxesForReplies({
      perAccountTimeoutMs: 500,
      concurrency: 1,
      now,
      createClient: ({ accountId }) => {
        attemptsByAcc[accountId] = (attemptsByAcc[accountId] || 0) + 1;
        const emitter = new EventEmitter() as any;
        emitter.close = vi.fn();
        emitter.logout = vi.fn(async () => {});

        if (accountId === retryAcc.id) {
          if (attemptsByAcc[accountId] === 1) {
            emitter.connect = vi.fn(async () => {
              throw Object.assign(new Error("Connection not available"), { code: "NoConnection" });
            });
          } else {
            emitter.connect = vi.fn(async () => {});
            emitter.getMailboxLock = vi.fn(async () => ({ release: vi.fn() }));
            emitter.status = vi.fn(async () => ({ messages: 0 }));
          }
        } else if (accountId === authFailAcc.id) {
          emitter.connect = vi.fn(async () => {
            throw Object.assign(new Error("Invalid credentials"), { code: "EAUTH" });
          });
        } else {
          emitter.connect = vi.fn(async () => {});
          emitter.getMailboxLock = vi.fn(async () => ({ release: vi.fn() }));
          emitter.status = vi.fn(async () => ({ messages: 0 }));
        }
        return emitter;
      },
    });

    expect(attemptsByAcc[retryAcc.id]).toBe(2);
    const retryAfterPass1 = await db.email_accounts.findUnique({ where: { id: retryAcc.id } });
    expect(retryAfterPass1?.imap_check_status).toBe("ok");
    expect(retryAfterPass1?.consecutive_imap_failures).toBe(0);
    expect(retryAfterPass1?.last_error).toBeNull();

    // EAUTH escalates immediately on failure 1
    const authAfterPass1 = await db.email_accounts.findUnique({ where: { id: authFailAcc.id } });
    expect(authAfterPass1?.status).toBe("needs_attention");
    expect(authAfterPass1?.imap_check_status).toBe("error");
    expect(authAfterPass1?.consecutive_imap_failures).toBe(1);

    // Pass 2 & 3: persistent NoConnection (both attempts fail each poll)
    const runFailingPoll = () =>
      pollInboxesForReplies({
        perAccountTimeoutMs: 500,
        concurrency: 1,
        now,
        createClient: () => {
          const emitter = new EventEmitter() as any;
          emitter.close = vi.fn();
          emitter.logout = vi.fn(async () => {});
          emitter.connect = vi.fn(async () => {
            throw Object.assign(new Error("Connection not available"), { code: "NoConnection" });
          });
          return emitter;
        },
      });

    // Failure 1 -> still not red
    await runFailingPoll();
    let acc = await db.email_accounts.findUnique({ where: { id: retryAcc.id } });
    expect(acc?.consecutive_imap_failures).toBe(1);
    expect(acc?.imap_check_status).toBe("ok");
    expect(acc?.last_error).toBeNull();

    // Failure 2 -> still not red
    await runFailingPoll();
    acc = await db.email_accounts.findUnique({ where: { id: retryAcc.id } });
    expect(acc?.consecutive_imap_failures).toBe(2);
    expect(acc?.imap_check_status).toBe("ok");
    expect(acc?.last_error).toBeNull();

    // Failure 3 -> escalates to error
    await runFailingPoll();
    acc = await db.email_accounts.findUnique({ where: { id: retryAcc.id } });
    expect(acc?.consecutive_imap_failures).toBe(3);
    expect(acc?.imap_check_status).toBe("error");
    expect(acc?.last_error).toContain("NoConnection");

    // Subsequent successful poll -> clears error & resets counter
    await pollInboxesForReplies({
      perAccountTimeoutMs: 500,
      concurrency: 1,
      now,
      createClient: () => {
        const emitter = new EventEmitter() as any;
        emitter.close = vi.fn();
        emitter.logout = vi.fn(async () => {});
        emitter.connect = vi.fn(async () => {});
        emitter.getMailboxLock = vi.fn(async () => ({ release: vi.fn() }));
        emitter.status = vi.fn(async () => ({ messages: 0 }));
        return emitter;
      },
    });
    acc = await db.email_accounts.findUnique({ where: { id: retryAcc.id } });
    expect(acc?.consecutive_imap_failures).toBe(0);
    expect(acc?.imap_check_status).toBe("ok");
    expect(acc?.imap_check_error).toBeNull();
    expect(acc?.last_error).toBeNull();
  });
});
