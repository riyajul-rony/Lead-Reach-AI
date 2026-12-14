import { describe, expect, it } from "vitest";
import {
  buildPreviewSnippet,
  buildReplySubject,
  buildThreadingHeaders,
  sanitizeInboundEmailHtml,
  stripQuotedText,
} from "@/server/email/inbox-content";
import { getCspHeaderConfig } from "@/lib/csp";

describe("Inbox Content: HTML Sanitization, Quoted Text Stripping, Threading & CSP", () => {
  describe("1. HTML Sanitization (sanitize-html allowlist)", () => {
    it("strips scripts, event handlers, iframes, javascript: URIs, and remote images by default", () => {
      const malicious = `
        <div style="background-image: url(https://evil.example/track.png); color: #111111;">
          <p onclick="alert(1)">Hello <strong>there</strong>!</p>
          <script>alert("xss")</script>
          <iframe src="https://evil.example/frame"></iframe>
          <img src="https://tracker.example/pixel.gif" width="1" height="1" />
          <a href="javascript:alert(2)">Bad Link</a>
          <a href="https://example.com/demo">Good Link</a>
        </div>
      `;

      const clean = sanitizeInboundEmailHtml(malicious);
      expect(clean).toContain("Hello <strong>there</strong>!");
      expect(clean).toContain('href="https://example.com/demo"');
      expect(clean).toContain('rel="noopener noreferrer nofollow"');
      expect(clean).not.toContain("<script");
      expect(clean).not.toContain("alert(");
      expect(clean).not.toContain("onclick");
      expect(clean).not.toContain("<iframe");
      expect(clean).not.toContain("<img");
      expect(clean).not.toContain("tracker.example");
      expect(clean).not.toContain("javascript:");
      expect(clean).not.toContain("evil.example");
      expect(clean).not.toContain("url(");
    });

    it("keeps current app CSP configuration intact", () => {
      const cfg = getCspHeaderConfig({
        NODE_ENV: "production",
        APP_URL: "https://leadreachai.cerkitlabs.tech",
      });
      expect(cfg.headerName).toBe("Content-Security-Policy");
      expect(cfg.value).toContain("frame-ancestors 'none'");
      expect(cfg.value).toContain("object-src 'none'");
      expect(cfg.value).toContain("base-uri 'self'");
      expect(cfg.value).toContain("form-action 'self'");
    });
  });

  describe("2. Quoted-text stripping for previews", () => {
    it("strips Gmail 'On ... wrote:' and '>' quote blocks from list previews", () => {
      const body = [
        "Sounds great, let's meet Thursday at 2pm.",
        "",
        "On Mon, Dec 14, 2026 at 10:00 AM Alex <alex@agency.com> wrote:",
        "> Hi Dana,",
        "> Wanted to follow up on my previous email.",
      ].join("\n");

      expect(stripQuotedText(body)).toBe("Sounds great, let's meet Thursday at 2pm.");
      expect(buildPreviewSnippet(body, 150)).toBe("Sounds great, let's meet Thursday at 2pm.");
    });

    it("strips Outlook 'From: / Sent:' and Original Message separators", () => {
      const body = [
        "Thanks, send the deck over.",
        "-----Original Message-----",
        "From: Alex <alex@agency.com>",
        "Sent: Monday, December 14, 2026 9:00 AM",
        "Subject: Quick question",
        "",
        "Original pitch text here.",
      ].join("\n");

      expect(stripQuotedText(body)).toBe("Thanks, send the deck over.");
    });
  });

  describe("3. Reply subject & RFC threading headers", () => {
    it("adds Re: prefix once without duplicating existing Re:", () => {
      expect(buildReplySubject("Quick question")).toBe("Re: Quick question");
      expect(buildReplySubject("Re: Quick question")).toBe("Re: Quick question");
      expect(buildReplySubject("RE: re: Quick question")).toBe("Re: Quick question");
      expect(buildReplySubject("")).toBe("Re: (no subject)");
    });

    it("builds ordered, deduplicated In-Reply-To and References chain", () => {
      const headers = buildThreadingHeaders([
        { message_id: "<msg-1@agency.com>", in_reply_to: null, references: null },
        {
          message_id: "<msg-2@prospect.com>",
          in_reply_to: "<msg-1@agency.com>",
          references: "<msg-1@agency.com>",
        },
        {
          message_id: "<msg-3@agency.com>",
          in_reply_to: "<msg-2@prospect.com>",
          references: "<msg-1@agency.com> <msg-2@prospect.com>",
        },
      ]);

      expect(headers.inReplyTo).toBe("<msg-3@agency.com>");
      expect(headers.references).toBe(
        "<msg-1@agency.com> <msg-2@prospect.com> <msg-3@agency.com>"
      );
    });
  });
});
