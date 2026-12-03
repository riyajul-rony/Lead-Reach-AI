import { describe, it, expect, vi, beforeEach } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const { capturedSql, capturedTimelines } = vi.hoisted(() => ({
  capturedSql: [] as string[],
  capturedTimelines: [] as Array<Array<{ label: string; leads: number; posts: number; emails: number }>>,
}));

vi.mock("@/server/auth/guards", () => ({
  requirePermission: vi.fn().mockResolvedValue({ id: "admin-1", role: "super_admin" }),
}));

vi.mock("@/server/billing/limits", () => ({
  getEffectiveLimits: vi.fn().mockResolvedValue({
    monthly_leads: 100,
    monthly_social_posts: 50,
    monthly_outreach_emails: 200,
  }),
}));

vi.mock("./usage-chart", () => ({
  UsageChart: (props: { timeline: Array<{ label: string; leads: number; posts: number; emails: number }> }) => {
    capturedTimelines.push(props.timeline);
    return React.createElement("div", { "data-testid": "usage-chart" });
  },
}));

vi.mock("@/server/db", () => ({
  db: {
    $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
      const sql = strings.join(" ");
      capturedSql.push(sql);
      if (sql.includes("FROM email_messages") && sql.includes("direction::text = 'out'")) {
        const now = new Date();
        const utcToday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
        return [{ day: utcToday, count: BigInt(7) }];
      }
      return [];
    }),
    plans: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    usage_counters: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    users: {
      findMany: vi.fn().mockResolvedValue([]),
      count: vi.fn().mockResolvedValue(0),
    },
  },
}));

import AdminUsagePage from "./page";

describe("AdminUsagePage 7-day email timeline", () => {
  beforeEach(() => {
    capturedSql.length = 0;
    capturedTimelines.length = 0;
  });

  it("queries email_messages using MessageDirection 'out' instead of 'outbound'", async () => {
    const element = await AdminUsagePage({ searchParams: Promise.resolve({}) });
    renderToStaticMarkup(element);

    const emailQuery = capturedSql.find((sql) => sql.includes("FROM email_messages"));
    expect(emailQuery).toBeDefined();
    expect(emailQuery).toContain("direction::text = 'out'");
    expect(emailQuery).not.toContain("'outbound'");

    expect(capturedTimelines.length).toBe(1);
    const totalEmailsInTimeline = capturedTimelines[0].reduce((sum, pt) => sum + pt.emails, 0);
    expect(totalEmailsInTimeline).toBe(7);
  });
});
