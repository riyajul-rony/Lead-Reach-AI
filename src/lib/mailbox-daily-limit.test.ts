import { describe, it, expect, beforeEach, vi } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import { db } from "@/server/db";
import {
  effectiveDailyLimit,
  explainEffectiveDailyLimit,
} from "./mailbox-daily-limit";
import { SendingSpeedCard } from "@/components/outreach/sending-speed-card";
import { getAccountDailyCapacitySnapshot } from "@/server/email/daily-capacity";
import {
  getEffectiveAccountDailyLimit,
  listEmailAccounts,
} from "@/server/email/account-service";

const { mockGetSessionUser } = vi.hoisted(() => ({
  mockGetSessionUser: vi.fn(),
}));

vi.mock("@/server/auth/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/auth/session")>();
  return {
    ...actual,
    getSessionUser: () => mockGetSessionUser(),
  };
});

import { PATCH as patchEmailAccount } from "@/app/api/v1/email-accounts/[id]/route";

describe("Prompt 14 (B-08): Unified effectiveDailyLimit across UI & Scheduler", () => {
  let seq = 0;
  const uid = (prefix: string) => `${prefix}-${++seq}-${Date.now()}`;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns the exact same daily limit across cards, settings, wizard, review, and scheduler for every mailbox type & age", async () => {
    const userId = uid("user-consist");

    const fixtures = [
      {
        name: "new Free Gmail (<30d, legacy setting 75)",
        data: {
          id: uid("acc-gmail-new"),
          user_id: userId,
          label: "New Gmail",
          from_email: "new.founder@gmail.com",
          account_type: "free_gmail",
          detected_age_days: 12,
          daily_limit: 75,
          status: "active",
        },
        expectedLimit: 10,
        expectedAllowedMax: 10,
        expectedCappedText: "Your setting 75, effective today 10 because the account is new",
      },
      {
        name: "ramping Mailbox (90-364d tier, legacy setting 75)",
        data: {
          id: uid("acc-gmail-mid"),
          user_id: userId,
          label: "Mid Gmail",
          from_email: "mid.founder@gmail.com",
          account_type: "free_gmail",
          detected_age_days: 120,
          daily_limit: 75,
          status: "active",
        },
        expectedLimit: 30,
        expectedAllowedMax: 30,
        expectedCappedText: "Your setting 75, effective today 30 because the account is new",
      },
      {
        name: "aged Free Gmail (400d + legacy 300 + admin override 120 -> hard capped 50)",
        data: {
          id: uid("acc-gmail-aged"),
          user_id: userId,
          label: "Aged Gmail",
          from_email: "aged.founder@gmail.com",
          account_type: "free_gmail",
          detected_age_days: 400,
          healthy_weeks_completed: 2,
          daily_limit: 300,
          admin_daily_limit_override: 120,
          status: "active",
        },
        expectedLimit: 50,
        expectedAllowedMax: 50,
        expectedCappedText: "Your setting 300, effective today 50 because",
      },
      {
        name: "old Paid Google Workspace (400d + 6 healthy weeks + setting 75)",
        data: {
          id: uid("acc-ws-paid"),
          user_id: userId,
          label: "Workspace Paid",
          from_email: "sales@acme.io",
          account_type: "workspace_paid",
          workspace_tier: "paid",
          detected_age_days: 400,
          healthy_weeks_completed: 6,
          daily_limit: 75,
          user_daily_limit: 75,
          status: "active",
        },
        expectedLimit: 75,
        expectedAllowedMax: 100,
        expectedCappedText: null,
      },
      {
        name: "own-domain mailbox (trial default, 45d, legacy 300 untouched in DB)",
        data: {
          id: uid("acc-own-domain"),
          user_id: userId,
          label: "Own Domain",
          from_email: "alex@mycustomdomain.org",
          account_type: "workspace_trial",
          detected_age_days: 45,
          daily_limit: 300,
          status: "active",
        },
        expectedLimit: 20,
        expectedAllowedMax: 20,
        expectedCappedText: "Your setting 300, effective today 20 because the account is new",
      },
    ];

    for (const fx of fixtures) {
      await db.email_accounts.create({ data: fx.data });
    }

    const listed = await listEmailAccounts(userId);
    for (const fx of fixtures) {
      const apiMailbox = listed.find((a: any) => a.id === fx.data.id);
      expect(apiMailbox, fx.name).toBeDefined();

      // 1. Direct shared helper
      const explained = explainEffectiveDailyLimit(apiMailbox);
      expect(explained.effectiveLimit, fx.name).toBe(fx.expectedLimit);
      expect(explained.allowedCap, fx.name).toBe(fx.expectedAllowedMax);

      // 2. Accounts card / API effective_daily_limit
      expect(apiMailbox.effective_daily_limit, fx.name).toBe(fx.expectedLimit);
      expect(apiMailbox.adaptive_limit.effectiveDailyLimit, fx.name).toBe(fx.expectedLimit);

      // 3. Settings slider HTML & max cap enforcement
      const speedHtml = renderToStaticMarkup(
        React.createElement(SendingSpeedCard, {
          dailyLimit: explained.effectiveLimit,
          maxDailyLimit: explained.allowedCap,
          limitNote: explained.summaryText,
          minWaitMinutes: 3,
          maxWaitMinutes: 6,
          onChange: () => {},
        })
      );
      expect(speedHtml).toContain(`${fx.expectedLimit} emails per day`);
      expect(speedHtml).toContain(`max="${fx.expectedAllowedMax}"`);

      if (fx.expectedCappedText) {
        expect(explained.summaryText).toContain(fx.expectedCappedText);
        expect(speedHtml).toContain(fx.expectedCappedText);
      } else {
        expect(explained.summaryText).toBeNull();
      }

      // 4. Wizard & Review calculation using the same effectiveDailyLimit
      const wizardCap = effectiveDailyLimit(apiMailbox);
      const reviewDailyTotal = effectiveDailyLimit({
        ...apiMailbox,
        user_daily_limit: wizardCap,
      });
      expect(wizardCap, fx.name).toBe(fx.expectedLimit);
      expect(reviewDailyTotal, fx.name).toBe(fx.expectedLimit);

      // 5. Scheduler capacity snapshot & warmup helper
      const snap = await getAccountDailyCapacitySnapshot(apiMailbox);
      expect(snap.effectiveCampaignDailyCap, fx.name).toBe(fx.expectedLimit);
      expect(getEffectiveAccountDailyLimit(apiMailbox), fx.name).toBe(fx.expectedLimit);

      // Verify pre-existing high DB daily_limit was not overwritten by reading it
      const stored = await db.email_accounts.findUnique({ where: { id: fx.data.id } });
      expect(stored?.daily_limit, fx.name).toBe(fx.data.daily_limit);
    }
  });

  it("writes both user_daily_limit and daily_limit identically when saved via PATCH /api/v1/email-accounts/[id]", async () => {
    const userId = uid("user-patch-sync");
    const acc = await db.email_accounts.create({
      data: {
        id: uid("acc-patch-sync"),
        user_id: userId,
        label: "Sync Test",
        from_email: "sync@acme.io",
        account_type: "workspace_paid",
        workspace_tier: "paid",
        detected_age_days: 400,
        healthy_weeks_completed: 6,
        daily_limit: 75,
        user_daily_limit: null,
        status: "active",
      },
    });

    mockGetSessionUser.mockResolvedValue({ user: { id: userId, role: "user" } });
    const req = new NextRequest(`http://localhost/api/v1/email-accounts/${acc.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        daily_limit: 42,
        user_daily_limit: 42,
      }),
    });
    const res = await patchEmailAccount(req, { params: Promise.resolve({ id: acc.id }) });
    expect(res.status).toBe(200);

    const updated = await db.email_accounts.findUnique({ where: { id: acc.id } });
    expect(updated?.daily_limit).toBe(42);
    expect(updated?.user_daily_limit).toBe(42);
    expect(effectiveDailyLimit(updated)).toBe(42);
  });
});
