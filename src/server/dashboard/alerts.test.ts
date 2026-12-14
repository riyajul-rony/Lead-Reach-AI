import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/server/db";
import { encrypt } from "@/server/crypto";
import { clearDashboardAlertsCache, getDashboardAlerts } from "@/server/dashboard/alerts";
import { DashboardAlertsPanel } from "@/components/dashboard/alerts-panel";

describe("Prompt 31: Real Dashboard Operational Alerts & Severity Sorting", () => {
  let seq = 0;

  beforeEach(() => {
    vi.clearAllMocks();
    clearDashboardAlertsCache();
  });

  async function seedUser(suffix: string, planSlug = "agency") {
    const userId = `u-p31-${suffix}-${++seq}-${Date.now()}`;
    await db.users.create({
      data: {
        id: userId,
        email: `${userId}@agency.io`,
        name: "Alert User",
        role: "user",
        status: "active",
        plan: planSlug,
      },
    });
    return userId;
  }

  it("shows All Clear only when there are zero operational problems", async () => {
    const userId = await seedUser("clean");
    const inbox = await db.email_accounts.create({
      data: {
        user_id: userId,
        from_email: "clean@domain.com",
        label: "Clean Mailbox",
        provider: "smtp",
        smtp_host: "smtp.domain.com",
        imap_host: "imap.domain.com",
        imap_check_status: "ok",
        status: "active",
      },
    });

    const campaign = await db.outreach_campaigns.create({
      data: {
        user_id: userId,
        name: "Healthy Campaign",
        mode: "template",
        status: "running",
        timezone: "UTC",
        send_window: { startHour: 9, endHour: 18, endMinute: 0 },
        days_of_week: [1, 2, 3, 4, 5],
      },
    });

    await db.outreach_campaign_accounts.create({
      data: { campaign_id: campaign.id, email_account_id: inbox.id },
    });

    // Tuesday 12:00 UTC -> inside window
    const alerts = await getDashboardAlerts(userId, {
      now: new Date("2026-12-01T12:00:00Z"),
      skipCache: true,
    });
    expect(alerts).toEqual([]);

    const html = renderToStaticMarkup(React.createElement(DashboardAlertsPanel, { alerts }));
    expect(html).toContain("All Clear");
  });

  it("surfaces all 7 real alert types in strict severity order (error -> warning -> info) with fix links", async () => {
    const userId = await seedUser("all-signals");

    // 1. Mailbox error + failed IMAP check -> mailbox_error (error)
    const brokenInbox = await db.email_accounts.create({
      data: {
        user_id: userId,
        from_email: "broken@domain.com",
        label: "Broken Mailbox",
        provider: "smtp",
        smtp_host: "smtp.domain.com",
        imap_host: "imap.domain.com",
        imap_check_status: "failed",
        imap_check_error: "IMAP authentication failed",
        status: "needs_attention",
        last_error: "IMAP auth error",
      },
    });

    // 2. Social account needing reconnect (Prompt 30) -> social_reconnect (error)
    await db.social_accounts.create({
      data: {
        user_id: userId,
        provider: "facebook",
        external_id: "pg-alert-1",
        display_name: "Alert Facebook Page",
        access_token_enc: encrypt("tok"),
        token_last4: "0001",
        status: "needs_reconnect",
        last_error: "Meta Graph error 190",
      },
    });

    // 3. Running campaign with follow-up step on broken mailbox (blocked_followup: error)
    //    evaluated outside its sending window (outside_window: info)
    const campaign = await db.outreach_campaigns.create({
      data: {
        user_id: userId,
        name: "Windowed Outreach",
        mode: "template",
        status: "running",
        timezone: "UTC",
        send_window: { startHour: 9, endHour: 17, endMinute: 0 },
        days_of_week: [1, 2, 3, 4, 5],
      },
    });
    await db.outreach_campaign_accounts.create({
      data: { campaign_id: campaign.id, email_account_id: brokenInbox.id },
    });
    await db.campaign_steps.create({
      data: {
        campaign_id: campaign.id,
        step_no: 2,
        delay_days: 3,
        subject: "Checking in",
        body: "Quick follow-up",
      },
    });

    // 4. Bounce + unsubscribe spike over recent 7 days (warning / error)
    const now = new Date("2026-12-01T22:00:00Z"); // 22:00 UTC -> outside 9-17 window!
    for (let i = 0; i < 40; i++) {
      await db.email_messages.create({
        data: {
          user_id: userId,
          direction: "out",
          status: "sent",
          sent_at: new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000),
          subject: "Hi",
          body_text: "Hello",
        },
      });
    }
    for (let i = 0; i < 6; i++) {
      // 6 / 40 = 15% bounce spike -> error
      await db.campaign_recipients.create({
        data: {
          user_id: userId,
          campaign_id: campaign.id,
          email: `bounced${i}@bad.example`,
          status: "bounced",
          sent_at: new Date(now.getTime() - 1 * 24 * 60 * 60 * 1000),
          created_at: new Date(now.getTime() - 1 * 24 * 60 * 60 * 1000),
        },
      });
    }
    for (let i = 0; i < 3; i++) {
      // 3 / 40 = 7.5% unsubscribe spike -> warning
      await db.suppressions.create({
        data: {
          user_id: userId,
          email: `unsub${i}@example.com`,
          reason: "unsubscribed",
          created_at: new Date(now.getTime() - 1 * 24 * 60 * 60 * 1000),
        },
      });
    }

    // 5. Pending social post approval -> pending_approval (warning)
    await db.post_runs.create({
      data: {
        user_id: userId,
        campaign_id: "sc-alert-1",
        scheduled_for: now,
        status: "pending_approval",
        caption: "Pending review post",
      },
    });

    // 6. Quota near limit -> quota_warning (warning)
    const alerts = await getDashboardAlerts(userId, {
      now,
      skipCache: true,
      limitsAndUsage: {
        plan: {
          name: "Agency",
          slug: "agency",
          description: "",
          price_monthly: 0,
          price_yearly: 0,
          currency: "USD",
          features: [],
        },
        limits: {
          monthly_leads: { current: 850, limit: 1000, remaining: 150, percentage: 85, isExceeded: false },
          monthly_social_posts: { current: 10, limit: 100, remaining: 90, percentage: 10, isExceeded: false },
          monthly_outreach_emails: { current: 40, limit: 5000, remaining: 4960, percentage: 1, isExceeded: false },
          daily_outreach_emails: { current: 40, limit: 500, remaining: 460, percentage: 8, isExceeded: false },
          monthly_ai_outreach_emails: { current: 0, limit: 1000, remaining: 1000, percentage: 0, isExceeded: false },
          max_social_accounts: { current: 1, limit: 10, remaining: 9, percentage: 10, isExceeded: false },
          max_email_accounts: { current: 1, limit: 10, remaining: 9, percentage: 10, isExceeded: false },
          max_campaigns: { current: 1, limit: 10, remaining: 9, percentage: 10, isExceeded: false },
        },
        overrides: {},
      },
    });

    const categories = alerts.map((a) => a.category);
    expect(categories).toContain("mailbox_error");
    expect(categories).toContain("social_reconnect");
    expect(categories).toContain("blocked_followup");
    expect(categories).toContain("bounce_spike");
    expect(categories).toContain("unsubscribe_spike");
    expect(categories).toContain("pending_approval");
    expect(categories).toContain("quota_warning");
    expect(categories).toContain("outside_window");

    // Verify strict severity sort: all errors before warnings, all warnings before infos
    const rank = { error: 0, warning: 1, info: 2 };
    for (let i = 1; i < alerts.length; i++) {
      expect(rank[alerts[i].severity]).toBeGreaterThanOrEqual(rank[alerts[i - 1].severity]);
    }
    expect(alerts[alerts.length - 1].category).toBe("outside_window");

    // Verify fix links on alerts
    expect(alerts.find((a) => a.category === "mailbox_error")?.actionHref).toBe("/app/email-accounts");
    expect(alerts.find((a) => a.category === "social_reconnect")?.actionHref).toBe("/app/social");
    expect(alerts.find((a) => a.category === "blocked_followup")?.actionHref).toBe(
      `/app/outreach/${campaign.id}`
    );
    expect(alerts.find((a) => a.category === "quota_warning")?.actionHref).toBe(
      "/app/settings/billing"
    );
    expect(alerts.find((a) => a.category === "outside_window")?.actionHref).toBe(
      `/app/outreach/${campaign.id}`
    );

    // Panel renders real alerts and MUST NOT show All Clear
    const html = renderToStaticMarkup(React.createElement(DashboardAlertsPanel, { alerts }));
    expect(html).not.toContain("All Clear");
    expect(html).toContain("Follow-ups Blocked: Windowed Outreach");
    expect(html).toContain("Waiting for Sending Window: Windowed Outreach");
    expect(html).toContain("Social Account");
  });

  it("caches alerts for a short TTL so repeated dashboard loads avoid duplicate DB queries", async () => {
    const userId = await seedUser("cache");
    const spy = vi.spyOn(db.email_accounts, "findMany");

    const first = await getDashboardAlerts(userId);
    const second = await getDashboardAlerts(userId);
    expect(first).toEqual([]);
    expect(second).toEqual([]);
    expect(spy).toHaveBeenCalledTimes(1);

    clearDashboardAlertsCache(userId);
    await getDashboardAlerts(userId);
    expect(spy).toHaveBeenCalledTimes(2);
    spy.mockRestore();
  });
});
