import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import { db } from "@/server/db";
import { encrypt } from "@/server/crypto";
import {
  buildMailboxTestBannerFromResponse,
  buildMailboxTestLoadingState,
  MAILBOX_TEST_TIMEOUT_MS,
  redactCredentialSecrets,
  runCheckWithTimeout,
} from "./mailbox-test";
import { MailboxTestFeedback } from "@/components/email-accounts/mailbox-test-feedback";

const {
  mockGetSessionUser,
  mockSmtpVerify,
  mockSmtpSendMail,
  mockImapConnect,
  mockImapLock,
} = vi.hoisted(() => ({
  mockGetSessionUser: vi.fn(),
  mockSmtpVerify: vi.fn(),
  mockSmtpSendMail: vi.fn(),
  mockImapConnect: vi.fn(),
  mockImapLock: vi.fn(),
}));

vi.mock("@/server/auth/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/auth/session")>();
  return {
    ...actual,
    getSessionUser: () => mockGetSessionUser(),
  };
});

vi.mock("nodemailer", () => ({
  default: {
    createTransport: vi.fn(() => ({
      verify: () => mockSmtpVerify(),
      sendMail: (...args: any[]) => mockSmtpSendMail(...args),
      close: vi.fn(),
    })),
  },
}));

vi.mock("@/server/email/imap-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/email/imap-client")>();
  return {
    ...actual,
    createSafeImapClient: vi.fn(() => ({
      client: {
        connect: () => mockImapConnect(),
        getMailboxLock: () => mockImapLock(),
        logout: vi.fn().mockResolvedValue(undefined),
        close: vi.fn(),
      },
      getLastError: () => null,
    })),
  };
});

import { POST as testExistingAccountPost } from "@/app/api/v1/email-accounts/[id]/route";

describe("Prompt 17 (B-10b): Mailbox Test Button Checks & Feedback", () => {
  let seq = 0;
  const uid = (prefix: string) => `${prefix}-${++seq}-${Date.now()}`;

  beforeEach(() => {
    vi.clearAllMocks();
    mockSmtpVerify.mockResolvedValue(true);
    mockImapConnect.mockResolvedValue(undefined);
    mockImapLock.mockResolvedValue({ release: vi.fn() });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("runs real SMTP verify + IMAP reply-detection checks without sending any email and renders loading + success feedback", async () => {
    const userId = uid("user-test-ok");
    const acc = await db.email_accounts.create({
      data: {
        id: uid("acc-test-ok"),
        user_id: userId,
        label: "Primary Inbox",
        provider: "smtp",
        from_email: "sender@acme.io",
        smtp_host: "smtp.acme.io",
        smtp_port: 587,
        smtp_security: "tls",
        smtp_username: "sender@acme.io",
        smtp_password_enc: encrypt("super-secret-smtp-pw"),
        imap_host: "imap.acme.io",
        imap_port: 993,
        imap_security: "ssl",
        imap_username: "sender@acme.io",
        imap_password_enc: encrypt("super-secret-imap-pw"),
        status: "active",
      },
    });

    mockGetSessionUser.mockResolvedValue({ user: { id: userId, role: "user" } });

    // Loading banner state
    const loadingHtml = renderToStaticMarkup(
      React.createElement(MailboxTestFeedback, {
        state: buildMailboxTestLoadingState(),
      })
    );
    expect(loadingHtml).toContain("Running SMTP login and IMAP reply-detection checks");

    const req = new NextRequest(`http://localhost/api/v1/email-accounts/${acc.id}`, {
      method: "POST",
    });
    const res = await testExistingAccountPost(req, {
      params: Promise.resolve({ id: acc.id }),
    });
    expect(res.status).toBe(200);
    const json = await res.json();

    expect(json.data.allOk).toBe(true);
    expect(json.data.smtp.ok).toBe(true);
    expect(json.data.imap.ok).toBe(true);
    expect(mockSmtpVerify).toHaveBeenCalledTimes(1);
    expect(mockImapConnect).toHaveBeenCalledTimes(1);
    expect(mockImapLock).toHaveBeenCalledTimes(1);
    expect(mockSmtpSendMail).not.toHaveBeenCalled();

    const banner = buildMailboxTestBannerFromResponse({
      okResponse: true,
      json,
      smtpHost: acc.smtp_host,
      imapHost: acc.imap_host,
    });
    const html = renderToStaticMarkup(
      React.createElement(MailboxTestFeedback, { state: banner })
    );
    expect(html).toContain("SMTP Login: Passed");
    expect(html).toContain("IMAP Reply Check: Passed");
  });

  it("shows independent pass/fail details when one check fails and redacts secrets from errors", async () => {
    const userId = uid("user-test-fail");
    const appPassword = "abcd efgh ijkl mnop";
    const acc = await db.email_accounts.create({
      data: {
        id: uid("acc-test-fail"),
        user_id: userId,
        label: "Failing IMAP Inbox",
        provider: "smtp",
        from_email: "fail@zoho.com",
        smtp_host: "smtp.zoho.com",
        smtp_port: 465,
        smtp_security: "ssl",
        smtp_username: "fail@zoho.com",
        smtp_password_enc: encrypt(appPassword),
        imap_host: "imap.zoho.com",
        imap_port: 993,
        imap_security: "ssl",
        imap_username: "fail@zoho.com",
        imap_password_enc: encrypt(appPassword),
        status: "active",
      },
    });

    mockGetSessionUser.mockResolvedValue({ user: { id: userId, role: "user" } });
    mockSmtpVerify.mockResolvedValueOnce(true);
    mockImapConnect.mockRejectedValueOnce(
      new Error(`Zoho IMAP connection failed for password=${appPassword} AUTH PLAIN c2VjcmV0`)
    );

    const req = new NextRequest(`http://localhost/api/v1/email-accounts/${acc.id}`, {
      method: "POST",
    });
    const res = await testExistingAccountPost(req, {
      params: Promise.resolve({ id: acc.id }),
    });
    expect(res.status).toBe(200);
    const json = await res.json();

    expect(json.data.allOk).toBe(false);
    expect(json.data.smtp.ok).toBe(true);
    expect(json.data.imap.ok).toBe(false);
    expect(json.data.imap.error).not.toContain(appPassword);
    expect(json.data.imap.error).not.toContain("c2VjcmV0");
    expect(mockSmtpSendMail).not.toHaveBeenCalled();

    const banner = buildMailboxTestBannerFromResponse({
      okResponse: true,
      json,
      smtpHost: acc.smtp_host,
      imapHost: acc.imap_host,
    });
    const html = renderToStaticMarkup(
      React.createElement(MailboxTestFeedback, { state: banner })
    );
    expect(html).toContain("SMTP Login: Passed");
    expect(html).toContain("IMAP Reply Check: Failed");
    expect(html).toContain("SMTP login succeeded, but IMAP reply-detection check failed");
    expect(html).not.toContain(appPassword);
  });

  it("enforces a 15 second timeout per check and displays readable timeout feedback", async () => {
    expect(MAILBOX_TEST_TIMEOUT_MS).toBe(15_000);
    expect(
      redactCredentialSecrets("AUTH LOGIN dXNlcjpwYXNz password=MySecret99", ["MySecret99"])
    ).not.toContain("MySecret99");

    vi.useFakeTimers();
    const pendingPromise = runCheckWithTimeout(
      () => new Promise(() => {}),
      "SMTP login check",
      MAILBOX_TEST_TIMEOUT_MS
    );

    await vi.advanceTimersByTimeAsync(MAILBOX_TEST_TIMEOUT_MS + 10);
    const timedOutRes = await pendingPromise;
    expect(timedOutRes.ok).toBe(false);
    expect(timedOutRes.timedOut).toBe(true);
    expect(timedOutRes.error).toContain("timed out after 15 seconds");

    const timeoutBanner = buildMailboxTestBannerFromResponse({
      okResponse: false,
      timedOut: true,
    });
    const html = renderToStaticMarkup(
      React.createElement(MailboxTestFeedback, { state: timeoutBanner })
    );
    expect(html).toContain("timed out after 15 seconds");
    expect(html).toContain("SMTP Login: Failed");
    expect(html).toContain("IMAP Reply Check: Failed");
  });
});
