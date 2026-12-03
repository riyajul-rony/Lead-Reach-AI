import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import http from "http";
import { NextRequest } from "next/server";
import { renderToStaticMarkup } from "react-dom/server";
import { db } from "@/server/db";
import { cleanExtractedEmail, normalizeAndRankLeadEmails } from "./enrichment";
import { formatLeadRecord } from "./formatter";
import {
  STANDARD_EXPORT_HEADERS,
  formatLeadRowForExport,
  generateCsvContent,
} from "./export-helpers";

vi.mock("@/server/auth/session", () => ({
  getSessionUser: vi.fn(),
}));

vi.mock("@/server/auth/guards", () => ({
  requireUser: vi.fn(),
}));

vi.mock("@/server/billing/trial", () => ({
  assertTrialActive: vi.fn().mockResolvedValue(undefined),
  isTrialExpiredError: vi.fn().mockReturnValue(false),
  getTrialStatus: vi.fn().mockResolvedValue({ status: "active" }),
}));

vi.mock("@/server/integrations/google-sheets", () => ({
  getValidGoogleAccessToken: vi.fn().mockResolvedValue({
    accessToken: "mock-google-token",
    email: "owner@agency.io",
  }),
  createAndPopulateGoogleSheet: vi.fn().mockResolvedValue({
    spreadsheetId: "sheet-123",
    spreadsheetUrl: "https://docs.google.com/spreadsheets/d/sheet-123",
  }),
}));

import { getSessionUser } from "@/server/auth/session";
import { requireUser } from "@/server/auth/guards";
import { createAndPopulateGoogleSheet } from "@/server/integrations/google-sheets";
import { POST as webscrapePost } from "@/app/api/v1/leads/webscrape/route";
import { POST as googleSheetsExportPost } from "@/app/api/v1/leads/export/google-sheets/route";
import { POST as validateRecipientsPost } from "@/app/api/v1/outreach/recipients/validate/route";
import LeadsOverviewPage from "@/app/app/leads/page";

describe("Webscrape Lead Email Persistence, Validation, Dedupe & Export", () => {
  let mockServer: http.Server;
  let mockBaseUrl: string;

  const USER_A_ID = `user-ws-a-${Date.now()}`;
  const USER_B_ID = `user-ws-b-${Date.now()}`;

  beforeAll(async () => {
    mockServer = http.createServer((req, res) => {
      const url = req.url || "/";
      if (url === "/" || url === "") {
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end(`
          <!DOCTYPE html>
          <html>
            <head><title>Apon Coffee House</title></head>
            <body>
              <h1>Apon Coffee House</h1>
              <a href="/contact">Contact Us</a>
              <p>Email: info@aponcoffeehouse.com</p>
              <p>Duplicate mixed case: INFO@AponCoffeeHouse.com</p>
              <img src="logo@2x.png" alt="Logo" />
              <p>Bad format: invalid..email@aponcoffeehouse.com or @broken.com</p>
            </body>
          </html>
        `);
        return;
      }
      if (url === "/contact") {
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end(`
          <!DOCTYPE html>
          <html>
            <body>
              <h2>Contact Apon Coffee House</h2>
              <p>General: <a href="mailto:info@aponcoffeehouse.com">info@aponcoffeehouse.com</a></p>
              <p>Orders: <a href="mailto:orders@aponcoffeehouse.com">orders@aponcoffeehouse.com</a></p>
              <p>Alerts: noreply@aponcoffeehouse.com</p>
              <p>Placeholder ignored: test@example.com and webmaster@wixpress.com</p>
            </body>
          </html>
        `);
        return;
      }
      res.writeHead(404);
      res.end("Not found");
    });

    await new Promise<void>((resolve) => {
      mockServer.listen(0, "127.0.0.1", () => {
        const addr = mockServer.address() as any;
        mockBaseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("validates email format, deduplicates case-insensitively, and ranks best primary email", () => {
    expect(cleanExtractedEmail("bad..dots@aponcoffeehouse.com")).toBeNull();
    expect(cleanExtractedEmail("logo@2x.png")).toBeNull();
    expect(cleanExtractedEmail("user@wixpress.com")).toBeNull();
    expect(cleanExtractedEmail("  Info@AponCoffeeHouse.com  ")).toBe("info@aponcoffeehouse.com");

    const ranked = normalizeAndRankLeadEmails({
      website: "https://www.aponcoffeehouse.com/about",
      companyEmails: [
        "noreply@aponcoffeehouse.com",
        "partner@gmail.com",
        "INFO@aponcoffeehouse.com",
        "info@aponcoffeehouse.com",
        "sales@aponcoffeehouse.com",
        "invalid@@domain",
      ],
      founderEmails: ["founder@aponcoffeehouse.com"],
    });

    expect(ranked.primaryEmail).toBe("founder@aponcoffeehouse.com");
    expect(ranked.additionalEmails).toEqual([
      "info@aponcoffeehouse.com",
      "sales@aponcoffeehouse.com",
      "partner@gmail.com",
      "noreply@aponcoffeehouse.com",
    ]);
    expect(ranked.allEmails).toHaveLength(5);
  });

  it("persists scraped email with web_scrape source, renders on /app/leads, exports CSV & Sheets, and validates for outreach", async () => {
    const search = await db.lead_searches.create({
      data: {
        user_id: USER_A_ID,
        source: "google_maps",
        status: "completed",
        params: { keyword: "coffee", location: "Dhaka" },
        found_count: 1,
        enriched_count: 0,
      },
    });

    const lead = await db.leads.create({
      data: {
        user_id: USER_A_ID,
        search_id: search.id,
        dedupe_key: `dedupe-apon-${Date.now()}`,
        company_name: "Apon Coffee House",
        email: null,
        website: mockBaseUrl,
        address: "Banani, Dhaka",
        city: "Dhaka",
        source: "google_maps",
        status: "new",
      },
    });

    // Multi-tenant guard: User B cannot overwrite User A's lead via webscrape
    (getSessionUser as any).mockResolvedValue({
      sessionId: "sess-b",
      user: { id: USER_B_ID, email: "b@agency.io", role: "user" },
    });
    const crossTenantRes = await webscrapePost(
      new NextRequest("http://localhost/api/v1/leads/webscrape", {
        method: "POST",
        body: JSON.stringify({
          searchId: search.id,
          items: [{ id: lead.id, company_name: "Apon Coffee House", website: mockBaseUrl }],
        }),
      })
    );
    expect(crossTenantRes.status).toBe(200);
    const untouchedLead = await db.leads.findUnique({ where: { id: lead.id } });
    expect(untouchedLead.email).toBeNull();

    // User A runs 'Web Scrape All Sites'
    (getSessionUser as any).mockResolvedValue({
      sessionId: "sess-a",
      user: { id: USER_A_ID, email: "a@agency.io", role: "user" },
    });
    const scrapeRes = await webscrapePost(
      new NextRequest("http://localhost/api/v1/leads/webscrape", {
        method: "POST",
        body: JSON.stringify({
          searchId: search.id,
          items: [{ id: lead.id, search_id: search.id, company_name: "Apon Coffee House", website: mockBaseUrl }],
        }),
      })
    );
    expect(scrapeRes.status).toBe(200);

    const scrapeJson = await scrapeRes.json();
    expect(scrapeJson.persistedCount).toBe(1);
    expect(scrapeJson.data).toHaveLength(1);
    expect(scrapeJson.data[0].id).toBe(lead.id);
    expect(scrapeJson.data[0].email).toBe("info@aponcoffeehouse.com");
    expect(scrapeJson.data[0].email_source).toBe("web_scrape");
    expect(scrapeJson.data[0].email_status).toBe("unknown");
    expect(scrapeJson.data[0].company_emails).toContain("info@aponcoffeehouse.com");
    expect(scrapeJson.data[0].company_emails).toContain("orders@aponcoffeehouse.com");
    // Case-insensitive dedupe ensures info@ appears only once
    expect(
      scrapeJson.data[0].company_emails.filter((e: string) => e === "info@aponcoffeehouse.com")
    ).toHaveLength(1);

    // 1. Verify persisted lead in DB & search counter
    const persisted = await db.leads.findUnique({ where: { id: lead.id } });
    expect(persisted.email).toBe("info@aponcoffeehouse.com");
    expect(persisted.email_source).toBe("web_scrape");
    expect(persisted.email_status).toBe("unknown");
    expect(persisted.additional_emails).toContain("orders@aponcoffeehouse.com");
    expect(persisted.additional_emails).not.toContain("info@aponcoffeehouse.com");

    const updatedSearch = await db.lead_searches.findUnique({ where: { id: search.id } });
    expect(updatedSearch.enriched_count).toBe(1);

    // 2. Verify /app/leads SSR table shows the scraped email and honest unverified copy
    (requireUser as any).mockResolvedValue({ id: USER_A_ID, email: "a@agency.io", role: "user" });
    const leadsPageEl = await LeadsOverviewPage({ searchParams: Promise.resolve({}) });
    const leadsHtml = renderToStaticMarkup(leadsPageEl);
    expect(leadsHtml).toContain("Apon Coffee House");
    expect(leadsHtml).toContain("info@aponcoffeehouse.com");
    expect(leadsHtml).toContain("Website (unverified)");
    expect(leadsHtml).toContain("emails found on websites (unverified)");
    expect(leadsHtml).not.toContain("Enriched with verified business emails");

    // 3. Verify CSV export works for both formatted lead and raw DB lead (even if company_emails is [])
    const rowFromDb = formatLeadRowForExport({ ...persisted, company_emails: [] });
    const csv = generateCsvContent(STANDARD_EXPORT_HEADERS, [rowFromDb]);
    expect(csv).toContain("info@aponcoffeehouse.com");
    expect(csv).toContain("orders@aponcoffeehouse.com");

    // 4. Verify Google Sheets export includes scraped emails
    const formattedForUi = formatLeadRecord(persisted);
    const sheetsRes = await googleSheetsExportPost(
      new NextRequest("http://localhost/api/v1/leads/export/google-sheets", {
        method: "POST",
        body: JSON.stringify({
          leads: [formattedForUi],
          title: "Coffee Export",
        }),
      })
    );
    expect(sheetsRes.status).toBe(200);
    expect(createAndPopulateGoogleSheet).toHaveBeenCalledTimes(1);
    const sheetCall = (createAndPopulateGoogleSheet as any).mock.calls[0][0];
    expect(sheetCall.rows[0][1]).toContain("info@aponcoffeehouse.com");

    // 5. Verify outreach recipient validation still accepts leads with email_status = "unknown"
    const validateRes = await validateRecipientsPost(
      new NextRequest("http://localhost/api/v1/outreach/recipients/validate", {
        method: "POST",
        body: JSON.stringify({
          source: "leads",
          searchId: search.id,
          onlyWithEmail: true,
        }),
      })
    );
    expect(validateRes.status).toBe(200);
    const validateJson = await validateRes.json();
    expect(validateJson.data.validRecipients).toHaveLength(1);
    expect(validateJson.data.validRecipients[0].email).toBe("info@aponcoffeehouse.com");
  });

  it("matches stored lead by searchId and company_name/website when item.id is omitted", async () => {
    const search = await db.lead_searches.create({
      data: {
        user_id: USER_A_ID,
        source: "google_maps",
        status: "completed",
        params: { keyword: "coffee", location: "Dhaka" },
        found_count: 1,
        enriched_count: 0,
      },
    });

    const lead = await db.leads.create({
      data: {
        user_id: USER_A_ID,
        search_id: search.id,
        dedupe_key: `dedupe-fallback-${Date.now()}`,
        company_name: "Apon Coffee House Branch 2",
        email: null,
        website: mockBaseUrl,
        source: "google_maps",
        status: "new",
      },
    });

    (getSessionUser as any).mockResolvedValue({
      sessionId: "sess-a",
      user: { id: USER_A_ID, email: "a@agency.io", role: "user" },
    });

    const res = await webscrapePost(
      new NextRequest("http://localhost/api/v1/leads/webscrape", {
        method: "POST",
        body: JSON.stringify({
          searchId: search.id,
          items: [{ company_name: "Apon Coffee House Branch 2", website: mockBaseUrl }],
        }),
      })
    );
    expect(res.status).toBe(200);
    const persisted = await db.leads.findUnique({ where: { id: lead.id } });
    expect(persisted.email).toBe("info@aponcoffeehouse.com");
    expect(persisted.email_source).toBe("web_scrape");
    expect(persisted.email_status).toBe("unknown");
  });
});
