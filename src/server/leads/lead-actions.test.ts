import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { db } from "@/server/db";
import { trackUsageIncrement } from "@/server/billing/usage-tracker";
import { getUserUsageAndLimits } from "@/server/billing/limits";
import { GatheredLeadsTable } from "@/components/leads/gathered-leads-table";

const { mockSession, mockRemoveQueuedJobs } = vi.hoisted(() => ({
  mockSession: vi.fn(),
  mockRemoveQueuedJobs: vi.fn().mockResolvedValue(0),
}));

vi.mock("@/server/auth/session", () => ({
  getSessionUser: () => mockSession(),
}));

vi.mock("@/server/queues", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/queues")>();
  return {
    ...actual,
    removeQueuedEmailSendJobs: (...args: any[]) => mockRemoveQueuedJobs(...args),
  };
});

import * as LeadsRoute from "@/app/api/v1/leads/route";
import * as LeadDetailRoute from "@/app/api/v1/leads/[id]/route";
import * as BulkDeleteRoute from "@/app/api/v1/leads/bulk-delete/route";
import { BULK_DELETE_MAX_LEADS } from "@/server/leads/lead-service";

describe("Prompt 23: Gathered Leads row actions, edit, delete, pagination & queue cleanup", () => {
  let seq = 0;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  async function seedUser(suffix: string) {
    const userId = `u-p23-${suffix}-${++seq}-${Date.now()}`;
    await db.users.create({
      data: {
        id: userId,
        email: `${userId}@agency.io`,
        name: "Leads User",
        role: "user",
        status: "active",
        plan: "agency",
        email_verified_at: new Date(),
      },
    });
    mockSession.mockResolvedValue({
      user: {
        id: userId,
        email: `${userId}@agency.io`,
        name: "Leads User",
      },
    });
    return userId;
  }

  async function seedLead(userId: string, overrides: Record<string, any> = {}) {
    const n = ++seq;
    return db.leads.create({
      data: {
        user_id: userId,
        dedupe_key: `dk-${userId}-${n}`,
        company_name: overrides.company_name ?? `Test Co ${n}`,
        email: overrides.email === undefined ? `lead${n}@example.com` : overrides.email,
        email_status: overrides.email_status ?? "valid",
        phone: overrides.phone ?? "+15550001111",
        website: overrides.website ?? `https://co${n}.example.com`,
        city: overrides.city ?? "Austin",
        source: overrides.source ?? "google_maps",
        status: overrides.status ?? "new",
        collected_at: overrides.collected_at ?? new Date(Date.now() - n * 1000),
      },
    });
  }

  it("supports server-side pagination, page size, search, and filters on GET /api/v1/leads", async () => {
    const userId = await seedUser("pag");
    for (let i = 0; i < 6; i++) {
      await seedLead(userId, {
        company_name: i < 2 ? `Alpha Dental ${i}` : `Beta Clinic ${i}`,
        source: i % 2 === 0 ? "google_maps" : "linkedin",
        email: i === 5 ? null : `contact${i}@test.io`,
      });
    }

    const resPage1 = await LeadsRoute.GET(
      new NextRequest("http://localhost/api/v1/leads?page=1&pageSize=2")
    );
    expect(resPage1.status).toBe(200);
    const json1 = await resPage1.json();
    expect(json1.data.leads).toHaveLength(2);
    expect(json1.data.total).toBe(6);
    expect(json1.data.pagination).toEqual({
      page: 1,
      pageSize: 2,
      total: 6,
      totalPages: 3,
    });

    const resSearch = await LeadsRoute.GET(
      new NextRequest("http://localhost/api/v1/leads?q=Alpha&source=google_maps")
    );
    const jsonSearch = await resSearch.json();
    expect(jsonSearch.data.total).toBe(1);
    expect(jsonSearch.data.leads[0].company_name).toContain("Alpha Dental");
  });

  it("returns 404 (not 403) when accessing, editing, or deleting another user's lead", async () => {
    const ownerId = await seedUser("owner");
    const lead = await seedLead(ownerId, { company_name: "Secret Corp" });

    await seedUser("other");
    const getRes = await LeadDetailRoute.GET(
      new NextRequest(`http://localhost/api/v1/leads/${lead.id}`),
      { params: Promise.resolve({ id: lead.id }) }
    );
    expect(getRes.status).toBe(404);

    const patchRes = await LeadDetailRoute.PATCH(
      new NextRequest(`http://localhost/api/v1/leads/${lead.id}`, {
        method: "PATCH",
        body: JSON.stringify({ company_name: "Hijacked" }),
      }),
      { params: Promise.resolve({ id: lead.id }) }
    );
    expect(patchRes.status).toBe(404);

    const delRes = await LeadDetailRoute.DELETE(
      new NextRequest(`http://localhost/api/v1/leads/${lead.id}`, { method: "DELETE" }),
      { params: Promise.resolve({ id: lead.id }) }
    );
    expect(delRes.status).toBe(404);
  });

  it("validates email on PATCH and resets email_status to 'unknown'", async () => {
    const userId = await seedUser("patch");
    const lead = await seedLead(userId, {
      email: "old@verified.io",
      email_status: "valid",
    });

    const invalidRes = await LeadDetailRoute.PATCH(
      new NextRequest(`http://localhost/api/v1/leads/${lead.id}`, {
        method: "PATCH",
        body: JSON.stringify({ email: "not-an-email" }),
      }),
      { params: Promise.resolve({ id: lead.id }) }
    );
    expect(invalidRes.status).toBe(400);

    const validRes = await LeadDetailRoute.PATCH(
      new NextRequest(`http://localhost/api/v1/leads/${lead.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          company_name: "Updated Corp",
          email: "NewContact@Verified.io",
          notes: "Decision maker verified manually",
        }),
      }),
      { params: Promise.resolve({ id: lead.id }) }
    );
    expect(validRes.status).toBe(200);
    const updatedJson = await validRes.json();
    expect(updatedJson.data.lead.company_name).toBe("Updated Corp");
    expect(updatedJson.data.lead.email).toBe("newcontact@verified.io");
    expect(updatedJson.data.lead.email_status).toBe("unknown");
  });

  it("bulk deletes 15 test leads, enforces max bulk limit, and leaves monthly_leads quota unchanged", async () => {
    const userId = await seedUser("bulk15");
    const createdIds: string[] = [];
    for (let i = 0; i < 15; i++) {
      const lead = await seedLead(userId, { company_name: `Test Lead ${i + 1}` });
      createdIds.push(lead.id);
    }
    await trackUsageIncrement(userId, "monthly_leads", 15);
    const usageBefore = await getUserUsageAndLimits(userId);
    expect(usageBefore.limits.monthly_leads.current).toBe(15);

    // Enforce max limit (> 500 rejected)
    const tooManyRes = await BulkDeleteRoute.POST(
      new NextRequest("http://localhost/api/v1/leads/bulk-delete", {
        method: "POST",
        body: JSON.stringify({
          ids: Array.from({ length: BULK_DELETE_MAX_LEADS + 1 }, (_, i) => `id-${i}`),
        }),
      })
    );
    expect(tooManyRes.status).toBe(400);

    // Delete all 15 test leads in bulk
    const delRes = await BulkDeleteRoute.POST(
      new NextRequest("http://localhost/api/v1/leads/bulk-delete", {
        method: "POST",
        body: JSON.stringify({ ids: createdIds }),
      })
    );
    expect(delRes.status).toBe(200);
    const delJson = await delRes.json();
    expect(delJson.data.deletedCount).toBe(15);

    const remainingCount = await db.leads.count({ where: { user_id: userId } });
    expect(remainingCount).toBe(0);

    // Billing quota must remain 15 (deleting leads never refunds monthly_leads)
    const usageAfter = await getUserUsageAndLimits(userId);
    expect(usageAfter.limits.monthly_leads.current).toBe(15);
  });

  it("warns on running campaign conflicts, removes queued recipients, and preserves sent recipient & message history", async () => {
    const userId = await seedUser("running-camp");
    const queuedLead = await seedLead(userId, { company_name: "Queued Lead Co" });
    const sentLead = await seedLead(userId, { company_name: "Already Sent Co" });

    const campaign = await db.outreach_campaigns.create({
      data: {
        user_id: userId,
        name: "Live Outreach Campaign",
        mode: "custom",
        status: "running",
        timezone: "UTC",
      },
    });

    const queuedRec = await db.campaign_recipients.create({
      data: {
        user_id: userId,
        campaign_id: campaign.id,
        lead_id: queuedLead.id,
        email: queuedLead.email,
        status: "queued",
        current_step: 0,
        unsubscribe_token: `tok-q-${++seq}`,
      },
    });

    const sentRec = await db.campaign_recipients.create({
      data: {
        user_id: userId,
        campaign_id: campaign.id,
        lead_id: sentLead.id,
        email: sentLead.email,
        status: "sent",
        current_step: 0,
        next_followup_at: new Date(Date.now() + 86400000),
        unsubscribe_token: `tok-s-${++seq}`,
      },
    });

    await db.email_messages.create({
      data: {
        user_id: userId,
        recipient_id: sentRec.id,
        email_account_id: "ea-1",
        direction: "out",
        kind: "initial",
        step_no: 0,
        message_id: `<msg-${seq}@agency.io>`,
        status: "sent",
        sent_at: new Date(),
      },
    });

    // Check-only warns about running campaign
    const checkRes = await BulkDeleteRoute.POST(
      new NextRequest("http://localhost/api/v1/leads/bulk-delete", {
        method: "POST",
        body: JSON.stringify({ ids: [queuedLead.id, sentLead.id], checkOnly: true }),
      })
    );
    expect(checkRes.status).toBe(200);
    const checkJson = await checkRes.json();
    expect(checkJson.data.conflicts.affectedLeadIds).toHaveLength(2);
    expect(checkJson.data.conflicts.campaigns[0].name).toBe("Live Outreach Campaign");

    // Confirm delete
    const delRes = await BulkDeleteRoute.POST(
      new NextRequest("http://localhost/api/v1/leads/bulk-delete", {
        method: "POST",
        body: JSON.stringify({ ids: [queuedLead.id, sentLead.id] }),
      })
    );
    expect(delRes.status).toBe(200);
    const delJson = await delRes.json();
    expect(delJson.data.deletedCount).toBe(2);
    expect(delJson.data.removedFromQueueCount).toBe(1);
    expect(mockRemoveQueuedJobs).toHaveBeenCalledWith([`send_${queuedRec.id}_step_0`]);

    // Queued recipient is gone; sent recipient & email_messages remain intact with lead_id null & follow-up cleared
    const queuedRow = await db.campaign_recipients.findUnique({ where: { id: queuedRec.id } });
    expect(queuedRow).toBeNull();

    const preservedSentRow = await db.campaign_recipients.findUnique({ where: { id: sentRec.id } });
    expect(preservedSentRow).not.toBeNull();
    expect(preservedSentRow.status).toBe("sent");
    expect(preservedSentRow.lead_id).toBeNull();
    expect(preservedSentRow.next_followup_at).toBeNull();

    const preservedMessages = await db.email_messages.findMany({
      where: { recipient_id: sentRec.id },
    });
    expect(preservedMessages).toHaveLength(1);
  });

  it("renders GatheredLeadsTable with checkboxes, filters, page-size selector, and row actions", () => {
    const html = renderToStaticMarkup(
      React.createElement(GatheredLeadsTable, {
        initialLeads: [
          {
            id: "lead-ui-1",
            company_name: "Acme Dental",
            email: "hello@acmedental.com",
            email_status: "valid",
            email_source: "manual",
            phone: "+15551234567",
            phone_raw: null,
            website: "https://acmedental.com",
            rating: 4.9,
            reviews_count: 12,
            city: "Austin",
            state: "TX",
            country: "US",
            address: "100 Main St",
            notes: null,
            tags: [],
            status: "new",
            source: "google_maps",
            search_id: null,
            facebook_url: null,
            instagram_url: null,
            linkedin_url: null,
            collected_at: new Date().toISOString(),
          },
        ],
        initialTotal: 1,
        initialPage: 1,
        initialPageSize: 25,
      })
    );

    expect(html).toContain("Select all leads on this page");
    expect(html).toContain("Select Acme Dental");
    expect(html).toContain("Rows per page:");
    expect(html).toContain("Filter by source");
    expect(html).toContain("Edit Acme Dental");
    expect(html).toContain("Delete Acme Dental");
  });
});
