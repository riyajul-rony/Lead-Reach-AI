import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  canUseFollowUps,
  getCampaignFollowUpBlockStatus,
} from "@/lib/followup-guard";
import { FollowupStepBuilder } from "@/components/outreach/followup-step-builder";
import { FollowupReplyWarning } from "@/components/outreach/followup-reply-warning";
import { findOwnedReconnectAccount } from "@/components/email-accounts/email-accounts-manager";

describe("Prompt 22: Wizard follow-up & reply-detection inline warning", () => {
  it("uses the shared Prompt 02 check to detect failed IMAP checks and legacy OAuth mailboxes", () => {
    const failedMailbox = {
      id: "acc-failed",
      from_email: "failed@agency.io",
      provider: "smtp",
      status: "active",
      imap_check_status: "error",
      imap_check_error: "IMAP authentication failed",
    };

    const oauthMailbox = {
      id: "acc-oauth",
      from_email: "legacy@gmail.com",
      provider: "gmail_api",
      status: "paused",
      imap_check_status: null,
    };

    const healthyMailbox = {
      id: "acc-ok",
      from_email: "healthy@agency.io",
      provider: "smtp",
      status: "active",
      imap_check_status: "ok",
    };

    expect(canUseFollowUps(healthyMailbox).allowed).toBe(true);
    expect(getCampaignFollowUpBlockStatus([failedMailbox], 0).blocked).toBe(false);

    const failedStatus = getCampaignFollowUpBlockStatus([failedMailbox], 1);
    expect(failedStatus.blocked).toBe(true);
    expect(failedStatus.reason).toContain("IMAP authentication failed");
    expect(failedStatus.blockedAccounts).toHaveLength(1);

    const oauthStatus = getCampaignFollowUpBlockStatus([oauthMailbox], 1);
    expect(oauthStatus.blocked).toBe(true);
    expect(oauthStatus.reason).toBe("Reconnect with App Password");
  });

  it("renders inline warning at the follow-up step with reason and both quick actions", () => {
    const blockStatus = getCampaignFollowUpBlockStatus(
      [
        {
          id: "acc-123",
          from_email: "sales@agency.io",
          provider: "smtp",
          status: "active",
          imap_check_status: "error",
          imap_check_error: "IMAP login rejected",
        },
      ],
      1
    );

    const html = renderToStaticMarkup(
      React.createElement(FollowupStepBuilder, {
        steps: [
          {
            step_no: 1,
            delay_days: 3,
            subject: "Re: Quick question",
            body: "Checking in",
            same_thread: true,
          },
        ],
        onChange: vi.fn(),
        replyDetectionWarning: blockStatus,
        onChooseAnotherMailbox: vi.fn(),
        reconnectHref: "/app/email-accounts?reconnect=acc-123",
      })
    );

    expect(html).toContain("followup-step-reply-warning");
    expect(html).toContain("IMAP login rejected");
    expect(html).toContain("Choose another mailbox");
    expect(html).toContain("Reconnect with App Password");
    expect(html).toContain("/app/email-accounts?reconnect=acc-123");
  });

  it("does not show follow-up warning when no follow-up steps exist or mailbox is healthy", () => {
    const healthyStatus = getCampaignFollowUpBlockStatus(
      [
        {
          id: "acc-ok",
          from_email: "ok@agency.io",
          provider: "smtp",
          status: "active",
          imap_check_status: "ok",
        },
      ],
      1
    );

    const htmlHealthy = renderToStaticMarkup(
      React.createElement(FollowupStepBuilder, {
        steps: [
          {
            step_no: 1,
            delay_days: 3,
            subject: "Re: Quick question",
            body: "Checking in",
            same_thread: true,
          },
        ],
        onChange: vi.fn(),
        replyDetectionWarning: healthyStatus,
        onChooseAnotherMailbox: vi.fn(),
      })
    );

    expect(htmlHealthy).not.toContain("followup-step-reply-warning");

    const blockedButZeroSteps = renderToStaticMarkup(
      React.createElement(FollowupStepBuilder, {
        steps: [],
        onChange: vi.fn(),
        replyDetectionWarning: getCampaignFollowUpBlockStatus(
          [
            {
              id: "acc-err",
              from_email: "err@agency.io",
              provider: "smtp",
              status: "active",
              imap_check_status: "error",
            },
          ],
          1
        ),
      })
    );

    expect(blockedButZeroSteps).not.toContain("followup-step-reply-warning");
  });

  it("renders blocking warning state for Step 5 Launch explanation with both actions", () => {
    const blockStatus = getCampaignFollowUpBlockStatus(
      [
        {
          id: "acc-oauth",
          from_email: "old@gmail.com",
          provider: "gmail_api",
          status: "paused",
        },
      ],
      1
    );

    const html = renderToStaticMarkup(
      React.createElement(FollowupReplyWarning, {
        blockStatus,
        variant: "blocking",
        onChooseAnotherMailbox: vi.fn(),
        reconnectHref: "/app/email-accounts?reconnect=acc-oauth",
        onTurnOffFollowups: vi.fn(),
        testId: "wizard-step5-followup-warning",
      })
    );

    expect(html).toContain("Launch disabled: follow-ups require working IMAP reply detection");
    expect(html).toContain("Reconnect with App Password");
    expect(html).toContain("Choose another mailbox");
    expect(html).toContain("Turn off follow-ups");
  });

  it("verifies ?reconnect=<id> only matches mailboxes owned by the current user", () => {
    const userMailboxes = [
      { id: "11111111-1111-4111-8111-111111111111", from_email: "mine@agency.io" },
    ];

    expect(
      findOwnedReconnectAccount(userMailboxes, "11111111-1111-4111-8111-111111111111")
    ).toEqual({
      id: "11111111-1111-4111-8111-111111111111",
      from_email: "mine@agency.io",
    });

    // Foreign or unknown mailbox id must return null without opening or leaking anything
    expect(
      findOwnedReconnectAccount(userMailboxes, "22222222-2222-4222-8222-222222222222")
    ).toBeNull();
    expect(findOwnedReconnectAccount(userMailboxes, "")).toBeNull();
    expect(findOwnedReconnectAccount(userMailboxes, null)).toBeNull();
  });
});
