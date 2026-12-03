import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/server/db";
import { createEmailAccount, listEmailAccounts } from "@/server/email/account-service";

const { mockRequireUser, mockRedirect } = vi.hoisted(() => ({
  mockRequireUser: vi.fn(),
  mockRedirect: vi.fn((url: string) => {
    const err: any = new Error(`NEXT_REDIRECT:${url}`);
    err.digest = `NEXT_REDIRECT;replace;${url};307;`;
    throw err;
  }),
}));

vi.mock("@/server/auth/guards", () => ({
  requireUser: () => mockRequireUser(),
}));

vi.mock("@/server/worker/status", () => ({
  getWorkerSchedulerStatus: vi.fn().mockResolvedValue({
    workerRunning: true,
    warningMessage: null,
  }),
}));

vi.mock("next/navigation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/navigation")>();
  return {
    ...actual,
    redirect: (url: string) => mockRedirect(url),
    useSearchParams: () => new URLSearchParams(),
    usePathname: () => "/app/email-accounts",
  };
});

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: any) =>
    React.createElement("a", { href, ...rest }, children),
}));

import { WarmupDashboardClient } from "@/app/app/warmup/warmup-dashboard-client";
import { OutreachDashboard } from "@/app/app/outreach/outreach-dashboard";
import { SidebarProvider, Sidebar } from "@/components/ui/sidebar";
import WarmupPage from "@/app/app/warmup/page";
import LegacyEmailAccountsPage from "@/app/app/outreach/email-accounts/page";
import OutreachOverviewPage from "@/app/app/outreach/page";
import { metadata as emailAccountsMetadata } from "@/app/app/email-accounts/page";

function walkFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, out);
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

describe("Prompt 71: One Place to Connect Mailboxes (/app/email-accounts)", () => {
  let seq = 0;

  beforeEach(() => {
    vi.clearAllMocks();
    seq++;
  });

  it("1. Enforces one shared connect form component, one create-mailbox API route, and zero stale internal links", () => {
    const repoRoot = process.cwd();
    const srcRoot = path.join(repoRoot, "src");
    const allSrcFiles = walkFiles(srcRoot);

    // Duplicate Warm-up connect modal must be gone
    expect(
      fs.existsSync(path.join(repoRoot, "src/components/warmup/gmail-app-password-modal.tsx"))
    ).toBe(false);
    expect(
      fs.existsSync(path.join(repoRoot, "src/app/app/outreach/email-accounts/email-accounts-manager.tsx"))
    ).toBe(false);
    expect(
      fs.existsSync(path.join(repoRoot, "src/components/email-accounts/email-accounts-manager.tsx"))
    ).toBe(true);

    // Exactly one UI file may submit POST /api/v1/email-accounts
    const nonTestFiles = allSrcFiles.filter((f) => !f.endsWith(".test.ts") && !f.endsWith(".test.tsx"));
    const fetchPostEmailAccountFiles = nonTestFiles.filter((file) => {
      const content = fs.readFileSync(file, "utf8");
      return /fetch\(\s*["']\/api\/v1\/email-accounts["']\s*,\s*\{[\s\S]{0,160}method\s*:\s*["']POST["']/m.test(
        content
      );
    });
    expect(fetchPostEmailAccountFiles.map((f) => path.relative(repoRoot, f).replace(/\\/g, "/"))).toEqual([
      "src/components/email-accounts/email-accounts-manager.tsx",
    ]);

    // Exactly one API route creates mailboxes
    const createAccountApiRoutes = nonTestFiles.filter((file) => {
      const norm = file.replace(/\\/g, "/");
      if (!norm.includes("/src/app/api/") || !norm.endsWith("/route.ts")) return false;
      const content = fs.readFileSync(file, "utf8");
      return /export\s+async\s+function\s+POST\b/.test(content) && /createEmailAccount\s*\(/.test(content);
    });
    expect(createAccountApiRoutes.map((f) => path.relative(repoRoot, f).replace(/\\/g, "/"))).toEqual([
      "src/app/api/v1/email-accounts/route.ts",
    ]);

    // No non-test component/page links to the legacy /app/outreach/email-accounts path or ?tab=accounts
    for (const file of nonTestFiles) {
      const rel = path.relative(repoRoot, file).replace(/\\/g, "/");
      const content = fs.readFileSync(file, "utf8");
      expect(content, `${rel} still contains ?tab=accounts`).not.toContain("tab=accounts");
      expect(content, `${rel} still contains /app/outreach/email-accounts`).not.toContain(
        "/app/outreach/email-accounts"
      );
      expect(content, `${rel} still imports GmailAppPasswordModal`).not.toContain("GmailAppPasswordModal");
    }

    // Internal links updated to /app/email-accounts across Sidebar, Hub, Checklist, Wizard, Campaign Detail, Integrations
    const expectedLinks = [
      "src/app/app/layout.tsx",
      "src/app/app/page.tsx",
      "src/components/hub/get-started-checklist.tsx",
      "src/app/app/outreach/new/outreach-wizard.tsx",
      "src/app/app/outreach/[id]/campaign-detail-client.tsx",
      "src/app/app/settings/integrations/page.tsx",
      "src/app/app/warmup/warmup-dashboard-client.tsx",
    ];
    for (const rel of expectedLinks) {
      const content = fs.readFileSync(path.join(repoRoot, rel), "utf8");
      expect(content, `${rel} must link to /app/email-accounts`).toContain("/app/email-accounts");
    }

    // Top-level route carries noindex metadata and requireUser protection
    expect(emailAccountsMetadata.robots).toEqual({ index: false, follow: false });
    const pageSrc = fs.readFileSync(path.join(repoRoot, "src/app/app/email-accounts/page.tsx"), "utf8");
    expect(pageSrc).toContain("requireUser()");

    // Sidebar renders Email Accounts at top level and marks it active on /app/email-accounts
    const layoutSrc = fs.readFileSync(path.join(repoRoot, "src/app/app/layout.tsx"), "utf8");
    expect(layoutSrc).toContain('{ id: "email-accounts", label: "Email Accounts", href: "/app/email-accounts"');
    const sidebarHtml = renderToStaticMarkup(
      React.createElement(
        SidebarProvider,
        null,
        React.createElement(Sidebar, {
          sections: [
            {
              title: "Automations",
              items: [
                { id: "email-accounts", label: "Email Accounts", href: "/app/email-accounts", icon: "E" },
                { id: "outreach", label: "Cold Outreach", href: "/app/outreach", icon: "O" },
                { id: "warmup", label: "Warm-up", href: "/app/warmup", icon: "W" },
              ],
            },
          ],
        })
      )
    );
    expect(sidebarHtml).toMatch(
      /href="\/app\/email-accounts"[^>]*class="[^"]*bg-surface-hover text-text font-semibold/
    );
    expect(sidebarHtml).not.toMatch(
      /href="\/app\/outreach"[^>]*class="[^"]*bg-surface-hover text-text font-semibold/
    );
  });

  it("2. Redirects /app/outreach/email-accounts and /app/outreach?tab=accounts to /app/email-accounts, and removes Email Accounts tab from Outreach", async () => {
    expect(() => LegacyEmailAccountsPage()).toThrow("NEXT_REDIRECT:/app/email-accounts");
    expect(mockRedirect).toHaveBeenCalledWith("/app/email-accounts");

    mockRedirect.mockClear();
    await expect(
      OutreachOverviewPage({ searchParams: Promise.resolve({ tab: "accounts" }) })
    ).rejects.toThrow("NEXT_REDIRECT:/app/email-accounts");
    expect(mockRedirect).toHaveBeenCalledWith("/app/email-accounts");

    // OutreachDashboard renders Campaigns & Inbox/Replies tabs, never Email Accounts tab, and links empty state banner to /app/email-accounts
    const html = renderToStaticMarkup(
      React.createElement(OutreachDashboard, {
        initialCampaigns: [],
        initialAccountsCount: 0,
        initialReplies: [],
        totalRepliesCount: 0,
      })
    );
    expect(html).not.toContain("tab-btn-accounts");
    expect(html).not.toContain("Add Email Account");
    expect(html).toContain("Connect your first email to get started");
    expect(html).toContain('href="/app/email-accounts"');
    expect(html).toContain("Create your first cold outreach campaign in 3 steps");
  });

  it("3. Warm-up shares the exact mailbox list (never 0 when mailboxes exist), shows Manage mailboxes + <2 pool message, and has no connect button", async () => {
    const userId = `u-p71-warmup-${Date.now()}-${seq}`;
    await db.users.create({
      data: {
        id: userId,
        email: `${userId}@test.io`,
        name: "Warmup Shared User",
        role: "user",
        status: "active",
        plan: "agency",
      },
    });
    mockRequireUser.mockResolvedValue({
      id: userId,
      email: `${userId}@test.io`,
      role: "user",
    });

    // Empty state: 0/2 mailboxes connected, links to /app/email-accounts, no "+ Connect Gmail" button
    const emptyEl = await WarmupPage();
    const emptyHtml = renderToStaticMarkup(emptyEl);
    expect(emptyHtml).toContain("0/2 mailboxes connected");
    expect(emptyHtml).toContain("Manage mailboxes");
    expect(emptyHtml).toContain('href="/app/email-accounts"');
    expect(emptyHtml).not.toContain("Connect Gmail (App Password)");
    expect(emptyHtml).not.toContain("Connect App Password + IMAP");

    // Connect 2 Gmail App Password mailboxes (with warmup_enabled: false initially — previously easy to misread as 0)
    await createEmailAccount(userId, {
      label: "Gmail One",
      from_email: `one-${seq}@gmail.com`,
      smtp_host: "smtp.gmail.com",
      smtp_port: 587,
      smtp_security: "tls",
      smtp_username: `one-${seq}@gmail.com`,
      smtp_password: "abcdefghijklmnop",
      imap_host: "imap.gmail.com",
      imap_port: 993,
      imap_security: "ssl",
      warmup_enabled: false,
    });
    await createEmailAccount(userId, {
      label: "Gmail Two",
      from_email: `two-${seq}@gmail.com`,
      smtp_host: "smtp.gmail.com",
      smtp_port: 587,
      smtp_security: "tls",
      smtp_username: `two-${seq}@gmail.com`,
      smtp_password: "abcdefghijklmnop",
      imap_host: "imap.gmail.com",
      imap_port: 993,
      imap_security: "ssl",
      warmup_enabled: false,
    });

    const sharedAccounts = await listEmailAccounts(userId);
    expect(sharedAccounts).toHaveLength(2);

    const warmupEl = await WarmupPage();
    const warmupHtml = renderToStaticMarkup(warmupEl);
    expect(warmupHtml).toContain("2 account(s)");
    expect(warmupHtml).toContain(`one-${seq}@gmail.com`);
    expect(warmupHtml).toContain(`two-${seq}@gmail.com`);
    expect(warmupHtml).toContain("Manage mailboxes");
    expect(warmupHtml).toContain('href="/app/email-accounts"');
    expect(warmupHtml).not.toContain("No Email Accounts Connected Yet");
    expect(warmupHtml).not.toContain("Connect Gmail (App Password)");

    // Fewer than 2 mailboxes (1 mailbox) shows explicit 1/2 message and link to /app/email-accounts
    const singleAccountHtml = renderToStaticMarkup(
      React.createElement(WarmupDashboardClient, {
        initialAccounts: [sharedAccounts[0] as any],
        initialLogs: { items: [], total: 0, page: 1, limit: 15 },
      })
    );
    expect(singleAccountHtml).toContain("1/2 mailboxes connected");
    expect(singleAccountHtml).toContain("Fewer than 2 mailboxes are connected");
    expect(singleAccountHtml).toContain('href="/app/email-accounts"');
    expect(singleAccountHtml).not.toContain("Connect Gmail (App Password)");
  });
});
