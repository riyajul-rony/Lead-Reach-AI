import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockPathname, mockSearchParams } = vi.hoisted(() => ({
  mockPathname: vi.fn(() => "/app/outreach"),
  mockSearchParams: vi.fn(() => new URLSearchParams()),
}));

vi.mock("next/navigation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/navigation")>();
  return {
    ...actual,
    usePathname: () => mockPathname(),
    useSearchParams: () => mockSearchParams(),
  };
});

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: any) =>
    React.createElement("a", { href, ...rest }, children),
}));

import { OutreachTabs, OUTREACH_TABS } from "./outreach-tabs";
import { OutreachDashboard } from "@/app/app/outreach/outreach-dashboard";

function extractTabLabelsInOrder(html: string): string[] {
  const matches = Array.from(
    html.matchAll(/role="tab"[^>]*>[\s\S]*?<span>([^<]+)<\/span>/g)
  );
  return matches.map((m) => m[1].replace(/&amp;/g, "&"));
}

describe("Prompt 11 — Stable 4-Tab Outreach Navigation", () => {
  beforeEach(() => {
    mockPathname.mockReturnValue("/app/outreach");
    mockSearchParams.mockReturnValue(new URLSearchParams());
  });

  it("renders all 4 Outreach tabs in exact order across Campaigns, Leads, Replies, Templates, and Campaign Wizard/Detail routes", () => {
    const expectedLabels = ["Campaigns", "Leads", "Inbox & Replies", "Templates"];
    const states: Array<{ path: string; search: string; active: string }> = [
      { path: "/app/outreach", search: "", active: "tab-btn-campaigns" },
      { path: "/app/outreach/leads", search: "", active: "tab-btn-leads" },
      { path: "/app/outreach", search: "tab=replies", active: "tab-btn-replies" },
      { path: "/app/outreach/templates", search: "", active: "tab-btn-templates" },
      { path: "/app/outreach/new", search: "", active: "tab-btn-campaigns" },
      { path: "/app/outreach/camp-123", search: "", active: "tab-btn-campaigns" },
    ];

    for (const st of states) {
      mockPathname.mockReturnValue(st.path);
      mockSearchParams.mockReturnValue(new URLSearchParams(st.search));

      const html = renderToStaticMarkup(React.createElement(OutreachTabs));
      expect(extractTabLabelsInOrder(html)).toEqual(expectedLabels);
      expect(html).not.toContain("Email Accounts");
      expect(html).not.toContain("tab-btn-accounts");

      for (const t of OUTREACH_TABS) {
        expect(html).toContain(`href="${t.href}"`);
      }

      const activePattern = new RegExp(`id="${st.active}"[^>]*aria-selected="true"`);
      expect(html).toMatch(activePattern);
    }
  });

  it("never drops Leads or Templates tabs in OutreachDashboard regardless of accounts count, campaigns, or active tab", () => {
    const expectedLabels = ["Campaigns", "Leads", "Inbox & Replies", "Templates"];

    // State A: 0 accounts, 0 campaigns
    const emptyHtml = renderToStaticMarkup(
      React.createElement(OutreachDashboard, {
        initialCampaigns: [],
        initialAccountsCount: 0,
        initialReplies: [],
        totalRepliesCount: 0,
      })
    );
    expect(extractTabLabelsInOrder(emptyHtml)).toEqual(expectedLabels);
    expect(emptyHtml).not.toContain("tab-btn-accounts");

    // State B: loaded campaigns & ?tab=replies
    mockSearchParams.mockReturnValue(new URLSearchParams("tab=replies"));
    const repliesHtml = renderToStaticMarkup(
      React.createElement(OutreachDashboard, {
        initialCampaigns: [
          {
            id: "c-1",
            name: "Demo Campaign",
            mode: "custom",
            status: "running",
            totalRecipients: 10,
            queuedCount: 5,
            sentCount: 5,
            repliesCount: 2,
            bouncedCount: 0,
            unsubscribedCount: 0,
            failedCount: 0,
            openedCount: 3,
          },
        ],
        initialAccountsCount: 3,
        initialReplies: [],
        totalRepliesCount: 2,
      })
    );
    expect(extractTabLabelsInOrder(repliesHtml)).toEqual(expectedLabels);
    expect(repliesHtml).not.toContain("tab-btn-accounts");
  });
});
