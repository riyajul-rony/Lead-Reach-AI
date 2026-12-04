import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { db } from "@/server/db";
import { GatheredLeadsTable } from "@/components/leads/gathered-leads-table";
import { SaveToListDialog } from "@/components/leads/save-to-list-dialog";
import { ManageListsDialog } from "@/components/leads/manage-lists-dialog";
import { SaveSearchToListButton } from "@/components/leads/save-search-to-list-button";
import { LiveLeadsFinder } from "@/components/leads/live-leads-finder";

const { mockSession } = vi.hoisted(() => ({
  mockSession: vi.fn(),
}));

vi.mock("@/server/auth/session", () => ({
  getSessionUser: () => mockSession(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
    back: vi.fn(),
  }),
  usePathname: () => "/app/leads/google-maps",
  useSearchParams: () => new URLSearchParams(),
}));

import * as ListsRoute from "@/app/api/v1/leads/lists/route";
import * as ListDetailRoute from "@/app/api/v1/leads/lists/[id]/route";
import * as SaveToListRoute from "@/app/api/v1/leads/lists/save/route";
import * as LeadsRoute from "@/app/api/v1/leads/route";
import { LEAD_LIST_NAME_MAX_LEN, SAVE_TO_LIST_MAX_LEADS } from "@/server/leads/lead-list-service";

describe("Prompt 26: Lead lists, Save to list, and Gathered Leads list filter", () => {
  let seq = 0;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  async function seedUser(suffix: string) {
    const userId = `u-p26-${suffix}-${++seq}-${Date.now()}`;
    await db.users.create({
      data: {
        id: userId,
        email: `${userId}@agency.io`,
        name: "List Owner",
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
        name: "List Owner",
      },
    });
    return userId;
  }

  async function seedSearch(userId: string, source = "google_maps") {
    return db.lead_searches.create({
      data: {
        user_id: userId,
        source,
        params: { keyword: "dentist", location: "Austin" },
        status: "completed",
      },
    });
  }

  async function seedLead(userId: string, overrides: Record<string, any> = {}) {
    const n = ++seq;
    return db.leads.create({
      data: {
        user_id: userId,
        search_id: overrides.search_id ?? null,
        dedupe_key: `dk-p26-${userId}-${n}`,
        company_name: overrides.company_name ?? `Lead Co ${n}`,
        email: overrides.email === undefined ? `lead${n}@example.com` : overrides.email,
        email_status: "valid",
        phone: "+15550001111",
        website: `https://co${n}.example.com`,
        city: "Austin",
        source: overrides.source ?? "google_maps",
        status: "new",
        collected_at: new Date(Date.now() - n * 1000),
      },
    });
  }

  it("enforces unique non-empty bounded list names and 404 ownership isolation", async () => {
    const ownerId = await seedUser("crud-owner");

    const blankRes = await ListsRoute.POST(
      new NextRequest("http://localhost/api/v1/leads/lists", {
        method: "POST",
        body: JSON.stringify({ name: "   " }),
      })
    );
    expect(blankRes.status).toBe(400);

    const longRes = await ListsRoute.POST(
      new NextRequest("http://localhost/api/v1/leads/lists", {
        method: "POST",
        body: JSON.stringify({ name: "x".repeat(LEAD_LIST_NAME_MAX_LEN + 1) }),
      })
    );
    expect(longRes.status).toBe(400);

    const createRes = await ListsRoute.POST(
      new NextRequest("http://localhost/api/v1/leads/lists", {
        method: "POST",
        body: JSON.stringify({ name: "TEST_GENERATED" }),
      })
    );
    expect(createRes.status).toBe(201);
    const createdJson = await createRes.json();
    const listId = createdJson.data.list.id;

    // Duplicate (case-insensitive) for same user -> 409
    const dupRes = await ListsRoute.POST(
      new NextRequest("http://localhost/api/v1/leads/lists", {
        method: "POST",
        body: JSON.stringify({ name: "test_generated" }),
      })
    );
    expect(dupRes.status).toBe(409);

    // Rename works
    const renameRes = await ListDetailRoute.PATCH(
      new NextRequest(`http://localhost/api/v1/leads/lists/${listId}`, {
        method: "PATCH",
        body: JSON.stringify({ name: "TEST_GENERATED_V2" }),
      }),
      { params: Promise.resolve({ id: listId }) }
    );
    expect(renameRes.status).toBe(200);
    const renameJson = await renameRes.json();
    expect(renameJson.data.list.name).toBe("TEST_GENERATED_V2");

    // Different user can use same name, and gets 404 when touching owner's list
    await seedUser("crud-other");
    const foreignCreate = await ListsRoute.POST(
      new NextRequest("http://localhost/api/v1/leads/lists", {
        method: "POST",
        body: JSON.stringify({ name: "TEST_GENERATED_V2" }),
      })
    );
    expect(foreignCreate.status).toBe(201);

    const foreignPatch = await ListDetailRoute.PATCH(
      new NextRequest(`http://localhost/api/v1/leads/lists/${listId}`, {
        method: "PATCH",
        body: JSON.stringify({ name: "Hijack" }),
      }),
      { params: Promise.resolve({ id: listId }) }
    );
    expect(foreignPatch.status).toBe(404);

    const foreignDelete = await ListDetailRoute.DELETE(
      new NextRequest(`http://localhost/api/v1/leads/lists/${listId}`, {
        method: "DELETE",
      }),
      { params: Promise.resolve({ id: listId }) }
    );
    expect(foreignDelete.status).toBe(404);

    // Verify owner's list is still intact
    mockSession.mockResolvedValue({
      user: { id: ownerId, email: `${ownerId}@agency.io`, name: "List Owner" },
    });
    const listRes = await ListsRoute.GET();
    const listJson = await listRes.json();
    expect(listJson.data.lists.map((l: any) => l.id)).toContain(listId);
  });

  it("saves leads idempotently, enforces max batch size, filters Gathered Leads, and deletes list without deleting leads", async () => {
    const userId = await seedUser("save-filter");
    const search = await seedSearch(userId, "meta_ads");
    const leadA = await seedLead(userId, { company_name: "Alpha Roofing", search_id: search.id });
    const leadB = await seedLead(userId, { company_name: "Beta Plumbing", search_id: search.id });
    const leadOutside = await seedLead(userId, { company_name: "Gamma Solar" });

    // Exceeding max limit returns 400
    const tooManyIds = Array.from({ length: SAVE_TO_LIST_MAX_LEADS + 1 }, (_, i) => `id-${i}`);
    const limitRes = await SaveToListRoute.POST(
      new NextRequest("http://localhost/api/v1/leads/lists/save", {
        method: "POST",
        body: JSON.stringify({
          createListName: "TOO_MANY",
          leadIds: tooManyIds,
        }),
      })
    );
    expect(limitRes.status).toBe(400);

    // Save by searchId creating TEST_GENERATED list
    const saveSearchRes = await SaveToListRoute.POST(
      new NextRequest("http://localhost/api/v1/leads/lists/save", {
        method: "POST",
        body: JSON.stringify({
          createListName: "TEST_GENERATED",
          searchId: search.id,
        }),
      })
    );
    expect(saveSearchRes.status).toBe(200);
    const saveJson1 = await saveSearchRes.json();
    const listId = saveJson1.data.list.id;
    expect(saveJson1.data.list.name).toBe("TEST_GENERATED");
    expect(saveJson1.data.addedCount).toBe(2);
    expect(saveJson1.data.alreadyInListCount).toBe(0);

    // Re-adding overlapping leads is idempotent (no error)
    const saveAgainRes = await SaveToListRoute.POST(
      new NextRequest("http://localhost/api/v1/leads/lists/save", {
        method: "POST",
        body: JSON.stringify({
          listId,
          leadIds: [leadA.id, leadB.id],
        }),
      })
    );
    expect(saveAgainRes.status).toBe(200);
    const saveJson2 = await saveAgainRes.json();
    expect(saveJson2.data.addedCount).toBe(0);
    expect(saveJson2.data.alreadyInListCount).toBe(2);
    expect(saveJson2.data.list.memberCount).toBe(2);

    // Filter GET /api/v1/leads by list_id
    const filteredRes = await LeadsRoute.GET(
      new NextRequest(`http://localhost/api/v1/leads?list_id=${listId}`)
    );
    expect(filteredRes.status).toBe(200);
    const filteredJson = await filteredRes.json();
    expect(filteredJson.data.total).toBe(2);
    const filteredIds = filteredJson.data.leads.map((l: any) => l.id);
    expect(filteredIds).toContain(leadA.id);
    expect(filteredIds).toContain(leadB.id);
    expect(filteredIds).not.toContain(leadOutside.id);

    // Delete the list -> removes lead_list_members, NEVER deletes leads
    const leadsBeforeDelete = await db.leads.count({ where: { user_id: userId } });
    expect(leadsBeforeDelete).toBe(3);

    const delRes = await ListDetailRoute.DELETE(
      new NextRequest(`http://localhost/api/v1/leads/lists/${listId}`, {
        method: "DELETE",
      }),
      { params: Promise.resolve({ id: listId }) }
    );
    expect(delRes.status).toBe(200);

    const remainingMembers = await db.lead_list_members.count({ where: { list_id: listId } });
    expect(remainingMembers).toBe(0);

    const leadsAfterDelete = await db.leads.count({ where: { user_id: userId } });
    expect(leadsAfterDelete).toBe(3);
  });

  it("renders list filter, Save to list actions across finders, and list management UI", () => {
    const lists = [
      {
        id: "list-1",
        name: "TEST_GENERATED",
        memberCount: 15,
      },
    ];

    const tableHtml = renderToStaticMarkup(
      React.createElement(GatheredLeadsTable, {
        initialLeads: [],
        initialTotal: 0,
        initialPage: 1,
        initialPageSize: 25,
        initialLists: lists,
        initialFilters: { listId: "list-1" },
      })
    );
    expect(tableHtml).toContain("Manage Lists");
    expect(tableHtml).toContain("All Lists");
    expect(tableHtml).toContain("TEST_GENERATED (15)");
    expect(tableHtml).toContain("emails found on websites (unverified)");

    const saveDialogHtml = renderToStaticMarkup(
      React.createElement(SaveToListDialog, {
        open: true,
        onClose: () => {},
        leadIds: ["lead-1", "lead-2"],
        initialLists: lists,
      })
    );
    expect(saveDialogHtml).toContain("Save leads to list");
    expect(saveDialogHtml).toContain("Create new list");
    expect(saveDialogHtml).toContain("TEST_GENERATED (15 leads)");

    const manageDialogHtml = renderToStaticMarkup(
      React.createElement(ManageListsDialog, {
        open: true,
        onClose: () => {},
        initialLists: lists,
      })
    );
    expect(manageDialogHtml).toContain("Manage lead lists");
    expect(manageDialogHtml).toContain("TEST_GENERATED");
    expect(manageDialogHtml).toContain("your leads stay in Gathered Leads");

    const searchBtnHtml = renderToStaticMarkup(
      React.createElement(SaveSearchToListButton, {
        searchId: "search-1",
        totalCount: 12,
      })
    );
    expect(searchBtnHtml).toContain("Save to list");

    for (const source of ["google_maps", "meta_ads", "linkedin"] as const) {
      const finderHtml = renderToStaticMarkup(
        React.createElement(LiveLeadsFinder, { source })
      );
      expect(finderHtml).toContain("Save to list");
    }
  });
});
