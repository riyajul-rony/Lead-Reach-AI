import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { db } from "@/server/db";
import { encrypt } from "@/server/crypto";
import {
  computeOutreachPollerStatus,
  sanitizeAccount,
} from "@/server/email/account-service";
import { startFreeTrialForUser } from "@/server/billing/trial";
import { getReplyCapabilityInfo } from "@/lib/warmup-ui";

const {
  mockSession,
  mockSmtpVerify,
  mockImapConnect,
  mockImapLockRelease,
} = vi.hoisted(() => ({
  mockSession: vi.fn(),
  mockSmtpVerify: vi.fn().mockResolvedValue(true),
  mockImapConnect: vi.fn().mockResolvedValue(undefined),
  mockImapLockRelease: vi.fn(),
}));

vi.mock("@/server/auth/session", () => ({
  getSessionUser: () => mockSession(),
}));

vi.mock("nodemailer", () => ({
  default: {
    createTransport: vi.fn(() => ({
      verify: mockSmtpVerify,
      sendMail: vi.fn().mockResolvedValue({ messageId: "<msg@test.io>" }),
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

import * as AccountsRoute from "@/app/api/v1/email-accounts/route";
import * as AccountByIdRoute from "@/app/api/v1/email-accounts/[id]/route";

describe("Prompt 16: Real IMAP Reply-Detection Check Status & Poller Status", () => {
  let seq = 0;

  beforeEach(() => {
    vi.clearAllMocks();
    mockSmtpVerify.mockResolvedValue(true);
    mockImapConnect.mockResolvedValue(undefined);
  });

  async function seedUser() {
    const userId = `u-p16-${++seq}-${Date.now()}`;
    await db.users.create({
      data: {
        id: userId,
        email: `${userId}@test.io`,
        name: "Prompt 16 User",
        role: "user",
        status: "active",
        plan: "agency",
        email_verified_at: new Date(),
      },
    });
    await startFreeTrialForUser(userId, { trialDays: 14 });
    mockSession.mockResolvedValue({
      user: { id: userId, email: `${userId}@test.io`, name: "Prompt 16 User" },
    });
    return userId;
  }

  it("save-time validation persists imap_check_status='ok' on success, while unvalidated save stays unchecked (never green)", async () => {
    const userId = await seedUser();

    // 1. Save with validate_before_save: true -> records imap_check_status = 'ok'
    const validatedRes = await AccountsRoute.POST(
      new NextRequest("http://localhost:3000/api/v1/email-accounts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          from_email: `verified-${seq}@gmail.com`,
          smtp_host: "smtp.gmail.com",
          smtp_port: 587,
          smtp_security: "tls",
          smtp_password: "abcd efgh ijkl mnop",
          validate_before_save: true,
        }),
      })
    );
    expect(validatedRes.status).toBe(201);
    const validatedJson = await validatedRes.json();
    expect(validatedJson.data.imap_check_status).toBe("ok");
    expect(validatedJson.data.imap_checked_at).toBeTruthy();
    expect(validatedJson.data.imap_check_error).toBeNull();

    const verifiedBadge = getReplyCapabilityInfo(validatedJson.data);
    expect(verifiedBadge.capable).toBe(true);
    expect(verifiedBadge.variant).toBe("success");
    expect(verifiedBadge.badgeLabel).toContain("Working");

    // 2. Save without validate_before_save -> imap_check_status is null -> badge is NOT green
    await seedUser();
    const unvalidatedRes = await AccountsRoute.POST(
      new NextRequest("http://localhost:3000/api/v1/email-accounts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          from_email: `unchecked-${seq}@gmail.com`,
          smtp_host: "smtp.gmail.com",
          smtp_port: 587,
          smtp_security: "tls",
          smtp_password: "abcd efgh ijkl mnop",
          validate_before_save: false,
        }),
      })
    );
    expect(unvalidatedRes.status).toBe(201);
    const unvalidatedJson = await unvalidatedRes.json();
    expect(unvalidatedJson.data.imap_check_status).toBeNull();
    expect(unvalidatedJson.data.imap_checked_at).toBeNull();

    const uncheckedBadge = getReplyCapabilityInfo(unvalidatedJson.data);
    expect(uncheckedBadge.capable).toBe(false);
    expect(uncheckedBadge.variant).not.toBe("success");
    expect(uncheckedBadge.badgeLabel).toBe("IMAP not checked yet");
  });

  it("connection test (POST /api/v1/email-accounts/[id]) and PATCH validate_before_save update IMAP check status on failure and recovery", async () => {
    const userId = await seedUser();

    const acc = await db.email_accounts.create({
      data: {
        user_id: userId,
        provider: "smtp",
        label: "Test Mailbox",
        from_email: `conn-${seq}@gmail.com`,
        smtp_host: "smtp.gmail.com",
        smtp_port: 587,
        smtp_security: "tls",
        smtp_username: `conn-${seq}@gmail.com`,
        smtp_password_enc: encrypt("secret123"),
        imap_host: "imap.gmail.com",
        imap_port: 993,
        imap_security: "ssl",
        imap_username: `conn-${seq}@gmail.com`,
        imap_password_enc: encrypt("secret123"),
        status: "active",
      },
    });

    // Failing live connection test stores error + status='error'
    mockImapConnect.mockRejectedValueOnce(
      Object.assign(new Error("Invalid credentials"), { code: "EAUTH" })
    );

    const failTestRes = await AccountByIdRoute.POST(
      new NextRequest(`http://localhost:3000/api/v1/email-accounts/${acc.id}`, {
        method: "POST",
      }),
      { params: Promise.resolve({ id: acc.id }) }
    );
    expect(failTestRes.status).toBe(200);
    const failTestJson = await failTestRes.json();
    expect(failTestJson.data.allOk).toBe(false);
    expect(failTestJson.data.imap.ok).toBe(false);
    expect(failTestJson.data.account.imap_check_status).toBe("error");
    expect(failTestJson.data.account.imap_check_error).toContain("IMAP authentication failed");
    expect(failTestJson.data.account.last_error).toContain("IMAP authentication failed");

    const errorBadge = getReplyCapabilityInfo(failTestJson.data.account);
    expect(errorBadge.capable).toBe(false);
    expect(errorBadge.state).toBe("error");
    expect(errorBadge.variant).toBe("danger");
    expect(errorBadge.badgeLabel).toContain("Error:");
    expect(errorBadge.badgeLabel).toContain("IMAP");

    // Failing PATCH validate_before_save also records error on the existing account
    mockImapConnect.mockRejectedValueOnce(
      Object.assign(new Error("Connection timed out"), { code: "ETIMEDOUT" })
    );
    const failPatchRes = await AccountByIdRoute.PATCH(
      new NextRequest(`http://localhost:3000/api/v1/email-accounts/${acc.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          imap_password: "new-bad-password",
          validate_before_save: true,
        }),
      }),
      { params: Promise.resolve({ id: acc.id }) }
    );
    expect(failPatchRes.status).toBe(400);
    const afterFailedPatch = await db.email_accounts.findUnique({ where: { id: acc.id } });
    expect(afterFailedPatch?.imap_check_status).toBe("error");
    expect(afterFailedPatch?.imap_check_error).toContain("timed out");

    // Passing live connection test clears error and sets status='ok'
    mockImapConnect.mockResolvedValueOnce(undefined);
    const okTestRes = await AccountByIdRoute.POST(
      new NextRequest(`http://localhost:3000/api/v1/email-accounts/${acc.id}`, {
        method: "POST",
      }),
      { params: Promise.resolve({ id: acc.id }) }
    );
    expect(okTestRes.status).toBe(200);
    const okTestJson = await okTestRes.json();
    expect(okTestJson.data.allOk).toBe(true);
    expect(okTestJson.data.account.imap_check_status).toBe("ok");
    expect(okTestJson.data.account.imap_check_error).toBeNull();
    expect(okTestJson.data.account.last_error).toBeNull();

    const recoveredBadge = getReplyCapabilityInfo(okTestJson.data.account);
    expect(recoveredBadge.capable).toBe(true);
    expect(recoveredBadge.variant).toBe("success");

    // Passing PATCH validate_before_save records status='ok'
    mockImapConnect.mockResolvedValueOnce(undefined);
    const okPatchRes = await AccountByIdRoute.PATCH(
      new NextRequest(`http://localhost:3000/api/v1/email-accounts/${acc.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          imap_password: "valid-app-password",
          validate_before_save: true,
        }),
      }),
      { params: Promise.resolve({ id: acc.id }) }
    );
    expect(okPatchRes.status).toBe(200);
    const okPatchJson = await okPatchRes.json();
    expect(okPatchJson.data.imap_check_status).toBe("ok");
    expect(okPatchJson.data.imap_check_error).toBeNull();
  });

  it("shows 'Reconnect with App Password' for legacy OAuth mailboxes and exposes safe check fields via sanitizeAccount", async () => {
    const userId = await seedUser();
    const oauthAcc = await db.email_accounts.create({
      data: {
        user_id: userId,
        provider: "gmail_api",
        label: "Legacy OAuth",
        from_email: `old-oauth-${seq}@gmail.com`,
        status: "needs_attention",
        last_error: "Reconnect with App Password",
        oauth_access_token_enc: encrypt("tok"),
      },
    });

    const sanitized = sanitizeAccount(oauthAcc);
    expect(sanitized.imap_check_status).toBeNull();
    expect(sanitized.last_polled_at).toBeNull();
    expect(sanitized.last_error).toBe("Reconnect with App Password");
    expect((sanitized as any).oauth_access_token_enc).toBeUndefined();

    const badge = getReplyCapabilityInfo(sanitized);
    expect(badge.capable).toBe(false);
    expect(badge.state).toBe("reconnect");
    expect(badge.badgeLabel).toBe("Reconnect with App Password");
  });

  it("computeOutreachPollerStatus only reports pollerRunning=true when at least one mailbox was polled recently", () => {
    const now = new Date("2026-12-03T12:00:00.000Z");

    // 0 mailboxes -> not running
    expect(computeOutreachPollerStatus([], now)).toEqual({
      connectedInboxesCount: 0,
      activeInboxesCount: 0,
      recentlyPolledCount: 0,
      pollerRunning: false,
      lastPolledAt: null,
    });

    // Connected mailbox never polled -> not running
    expect(
      computeOutreachPollerStatus(
        [{ status: "active", provider: "smtp", last_polled_at: null }],
        now
      ).pollerRunning
    ).toBe(false);

    // Connected mailbox with stale poll (30 minutes ago) -> not running
    const staleStatus = computeOutreachPollerStatus(
      [
        {
          status: "active",
          provider: "smtp",
          last_polled_at: new Date("2026-12-03T11:30:00.000Z"),
        },
      ],
      now
    );
    expect(staleStatus.pollerRunning).toBe(false);
    expect(staleStatus.lastPolledAt).toBe("2026-12-03T11:30:00.000Z");

    // At least one mailbox polled 4 minutes ago -> running
    const runningStatus = computeOutreachPollerStatus(
      [
        {
          status: "active",
          provider: "smtp",
          last_polled_at: new Date("2026-12-03T11:56:00.000Z"),
        },
        {
          status: "active",
          provider: "smtp",
          last_polled_at: null,
        },
      ],
      now
    );
    expect(runningStatus.pollerRunning).toBe(true);
    expect(runningStatus.recentlyPolledCount).toBe(1);
    expect(runningStatus.connectedInboxesCount).toBe(2);
    expect(runningStatus.lastPolledAt).toBe("2026-12-03T11:56:00.000Z");
  });

  it("serializes BigInt last_imap_uidvalidity safely without losing precision when toggling warm-up OFF", async () => {
    const userId = await seedUser();
    const bigUidValidity = BigInt("900719925474099312345");
    const acc = await db.email_accounts.create({
      data: {
        user_id: userId,
        provider: "smtp",
        label: "BigInt Warmup Account",
        from_email: `bigint-${seq}@example.com`,
        smtp_host: "smtp.example.com",
        smtp_port: 465,
        smtp_security: "ssl",
        smtp_username: `bigint-${seq}@example.com`,
        smtp_password_enc: encrypt("secret"),
        imap_host: "imap.example.com",
        imap_port: 993,
        imap_security: "ssl",
        imap_username: `bigint-${seq}@example.com`,
        imap_password_enc: encrypt("secret"),
        warmup_enabled: true,
        last_imap_uidvalidity: bigUidValidity,
        status: "active",
      },
    });

    const sanitized = sanitizeAccount(acc);
    expect(sanitized.last_imap_uidvalidity).toBe("900719925474099312345");
    expect(() => JSON.stringify(sanitized)).not.toThrow();

    mockSession.mockResolvedValue({
      user: { id: userId, email: `bigint-${seq}@example.com`, name: "BigInt User" },
    });
    const req = new NextRequest(`http://localhost/api/v1/email-accounts/${acc.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ warmup_enabled: false }),
    });
    const res = await AccountByIdRoute.PATCH(req, { params: Promise.resolve({ id: acc.id }) });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data.warmup_enabled).toBe(false);
    expect(json.data.last_imap_uidvalidity).toBe("900719925474099312345");
  });
});
