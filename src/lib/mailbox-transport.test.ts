import { describe, expect, it } from "vitest";
import {
  normalizeMailboxPassword,
  resolveImapSecurity,
  resolveSmtpSecurity,
} from "@/lib/mailbox-transport";
import { extractImapErrorDetails } from "@/server/email/imap-client";

describe("mailbox-transport security & password helpers", () => {
  it("enforces strict SMTP port-to-security mapping (prevents ERR_SSL_WRONG_VERSION_NUMBER)", () => {
    expect(resolveSmtpSecurity(465, "tls")).toEqual({
      secure: true,
      requireTLS: false,
      security: "ssl",
    });
    expect(resolveSmtpSecurity(587, "ssl")).toEqual({
      secure: false,
      requireTLS: true,
      security: "tls",
    });
    expect(resolveSmtpSecurity(587, undefined)).toEqual({
      secure: false,
      requireTLS: true,
      security: "tls",
    });
    expect(resolveSmtpSecurity(2525, "ssl")).toEqual({
      secure: true,
      requireTLS: false,
      security: "ssl",
    });
    expect(resolveSmtpSecurity(2525, "starttls")).toEqual({
      secure: false,
      requireTLS: true,
      security: "tls",
    });
    expect(resolveSmtpSecurity(25, "none")).toEqual({
      secure: false,
      requireTLS: false,
      security: "none",
    });
  });

  it("enforces strict IMAP port-to-security mapping", () => {
    expect(resolveImapSecurity(993, "tls")).toEqual({
      secure: true,
      security: "ssl",
    });
    expect(resolveImapSecurity(143, "ssl")).toEqual({
      secure: false,
      security: "tls",
    });
  });

  it("strips whitespace from Gmail App Passwords while leaving custom passwords untouched", () => {
    expect(normalizeMailboxPassword("abcd efgh ijkl mnop", "smtp.gmail.com")).toBe(
      "abcdefghijklmnop"
    );
    expect(normalizeMailboxPassword(" abcd\tefgh\nijkl mnop ", "imap.gmail.com")).toBe(
      "abcdefghijklmnop"
    );
    expect(normalizeMailboxPassword("abcd efgh ijkl mnop", "user@gmail.com")).toBe(
      "abcdefghijklmnop"
    );
    expect(normalizeMailboxPassword("my pass with spaces", "mail.example.com")).toBe(
      "my pass with spaces"
    );
  });

  it("extracts actionable IMAP error details instead of generic IMAP_ERROR", () => {
    const authErr = Object.assign(new Error("Command failed"), {
      authenticationFailed: true,
      responseText: "Invalid credentials (Failure)",
    });
    expect(extractImapErrorDetails(authErr)).toEqual({
      code: "AUTHENTICATIONFAILED",
      message: "Command failed: Invalid credentials (Failure)",
    });
  });
});
