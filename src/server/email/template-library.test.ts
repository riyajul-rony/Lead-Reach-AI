import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { db } from "@/server/db";

const { mockSession } = vi.hoisted(() => ({
  mockSession: vi.fn(),
}));

vi.mock("@/server/auth/session", () => ({
  getSessionUser: () => mockSession(),
}));

import { GET as listRouteGet, POST as listRoutePost } from "@/app/api/v1/outreach/templates/route";
import {
  GET as detailRouteGet,
  PATCH as detailRoutePatch,
  DELETE as detailRouteDelete,
} from "@/app/api/v1/outreach/templates/[id]/route";
import { POST as duplicateRoutePost } from "@/app/api/v1/outreach/templates/[id]/duplicate/route";
import { createOutreachCampaign } from "@/server/email/campaign-service";
import { renderEmailTemplate } from "@/server/email/template-renderer";

describe("Prompt 12 — Workspace Outreach Template Library", () => {
  const userA = `user-tpl-a-${Date.now()}`;
  const userB = `user-tpl-b-${Date.now()}`;
  let wsAId = "";
  let wsBId = "";

  beforeEach(async () => {
    vi.clearAllMocks();
    await db.users.create({
      data: { id: userA, email: `${userA}@test.io`, name: "User A", role: "user", status: "active" },
    });
    await db.users.create({
      data: { id: userB, email: `${userB}@test.io`, name: "User B", role: "user", status: "active" },
    });

    const existingWsA = await db.workspaces.findFirst({ where: { user_id: userA } });
    wsAId = existingWsA
      ? existingWsA.id
      : (
          await db.workspaces.create({
            data: { user_id: userA, name: "Workspace A", is_default: true },
          })
        ).id;

    const existingWsB = await db.workspaces.findFirst({ where: { user_id: userB } });
    wsBId = existingWsB
      ? existingWsB.id
      : (
          await db.workspaces.create({
            data: { user_id: userB, name: "Workspace B", is_default: true },
          })
        ).id;

    mockSession.mockResolvedValue({
      sessionId: "sess-a",
      user: { id: userA, email: `${userA}@test.io`, role: "user" },
    });
  });

  it("supports create, list (paginated), edit, duplicate, preview spintax/merge tags, A/B variants, and delete", async () => {
    // 1. Create template with spintax, merge tags, and A/B Variant B
    const createReq = new NextRequest("http://localhost:3000/api/v1/outreach/templates", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        workspaceId: wsAId,
        name: "B2B Construction Outreach",
        category: "Cold Intro",
        subject_template: "{Quick question|Thought} for {{company_name}}",
        body_template: "{Hi|Hello} {{first_name|there}}, saw {{website}}. Best, {{sender_first_name}}",
        variants: [
          {
            label: "B",
            subject_template: "Idea for {{company_name}}",
            body_template: "Hey {{first_name}}, short question for you.",
            weight: 50,
          },
        ],
      }),
    });
    const createRes = await listRoutePost(createReq);
    expect(createRes.status).toBe(201);
    const createdJson = await createRes.json();
    const createdId = createdJson.data.template.id;
    expect(createdJson.data.template.workspace_id).toBe(wsAId);
    expect(createdJson.data.template.variants).toHaveLength(1);

    // 2. Preview renders spintax and merge tags cleanly
    const renderedSubj = renderEmailTemplate(
      createdJson.data.template.subject_template,
      { company_name: "Bechtel Group" },
      "https://app.leadreach.ai/u/tok"
    );
    expect(renderedSubj).toMatch(/^(Quick question|Thought) for Bechtel Group$/);

    // 3. Edit (PATCH)
    const patchReq = new NextRequest(`http://localhost:3000/api/v1/outreach/templates/${createdId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "B2B Construction Outreach v2",
        subject_template: "Updated subject for {{company_name}}",
      }),
    });
    const patchRes = await detailRoutePatch(patchReq, {
      params: Promise.resolve({ id: createdId }),
    });
    expect(patchRes.status).toBe(200);
    const patchJson = await patchRes.json();
    expect(patchJson.data.template.name).toBe("B2B Construction Outreach v2");

    // 4. Duplicate
    const dupReq = new NextRequest(
      `http://localhost:3000/api/v1/outreach/templates/${createdId}/duplicate`,
      { method: "POST" }
    );
    const dupRes = await duplicateRoutePost(dupReq, {
      params: Promise.resolve({ id: createdId }),
    });
    expect(dupRes.status).toBe(201);
    const dupJson = await dupRes.json();
    expect(dupJson.data.template.name).toBe("B2B Construction Outreach v2 (Copy)");
    expect(dupJson.data.template.variants).toHaveLength(1);

    // 5. List paginated
    const listReq = new NextRequest(
      `http://localhost:3000/api/v1/outreach/templates?workspaceId=${wsAId}&page=1&pageSize=1`
    );
    const listRes = await listRouteGet(listReq);
    expect(listRes.status).toBe(200);
    const listJson = await listRes.json();
    expect(listJson.data.total).toBeGreaterThanOrEqual(2);
    expect(listJson.data.templates).toHaveLength(1);

    // 6. Use saved template to create a new campaign
    const acc = await db.email_accounts.create({
      data: {
        user_id: userA,
        label: "Sender",
        from_name: "Alex Sender",
        from_email: `alex-${Date.now()}@test.io`,
        provider: "smtp",
        status: "active",
      },
    });
    const loadedRes = await detailRouteGet(
      new NextRequest(`http://localhost:3000/api/v1/outreach/templates/${createdId}`),
      { params: Promise.resolve({ id: createdId }) }
    );
    const loadedTpl = (await loadedRes.json()).data.template;

    const campResult = await createOutreachCampaign(userA, {
      name: "Campaign From Template",
      mode: "custom",
      senderAccountIds: [acc.id],
      recipientSource: "manual",
      recipients: [{ email: "prospect@bechtel.com", name: "Brendan Bechtel", company: "Bechtel Group" }],
      subjectTemplate: loadedTpl.subject_template,
      bodyTemplate: loadedTpl.body_template,
      variants: loadedTpl.variants.map((v: any) => ({
        step_no: 0,
        label: v.label,
        subject_template: v.subject_template,
        body_template: v.body_template,
        weight: v.weight,
      })),
      timezone: "America/New_York",
    });
    expect(campResult.campaign.subject_template).toBe("Updated subject for {{company_name}}");

    // 7. Delete
    const delRes = await detailRouteDelete(
      new NextRequest(`http://localhost:3000/api/v1/outreach/templates/${dupJson.data.template.id}`, {
        method: "DELETE",
      }),
      { params: Promise.resolve({ id: dupJson.data.template.id }) }
    );
    expect(delRes.status).toBe(200);
  });

  it("enforces strict workspace ownership on every template API route", async () => {
    const createRes = await listRoutePost(
      new NextRequest("http://localhost:3000/api/v1/outreach/templates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspaceId: wsAId,
          name: "Private Workspace A Template",
          subject_template: "Hi {{first_name}}",
          body_template: "Private body",
        }),
      })
    );
    const tplId = (await createRes.json()).data.template.id;

    // Switch session to User B
    mockSession.mockResolvedValue({
      sessionId: "sess-b",
      user: { id: userB, email: `${userB}@test.io`, role: "user" },
    });

    // User B cannot list User A's workspace (returns 404, never leaks existence)
    const listB = await listRouteGet(
      new NextRequest(`http://localhost:3000/api/v1/outreach/templates?workspaceId=${wsAId}`)
    );
    expect(listB.status).toBe(404);

    // User B cannot create into User A's workspace
    const createBIntoA = await listRoutePost(
      new NextRequest("http://localhost:3000/api/v1/outreach/templates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspaceId: wsAId,
          name: "Unauthorized",
          subject_template: "Test",
          body_template: "Test",
        }),
      })
    );
    expect(createBIntoA.status).toBe(404);

    // User B cannot GET, PATCH, DELETE, or duplicate User A's template
    expect(
      (
        await detailRouteGet(
          new NextRequest(`http://localhost:3000/api/v1/outreach/templates/${tplId}`),
          { params: Promise.resolve({ id: tplId }) }
        )
      ).status
    ).toBe(404);

    expect(
      (
        await detailRoutePatch(
          new NextRequest(`http://localhost:3000/api/v1/outreach/templates/${tplId}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name: "Hacked" }),
          }),
          { params: Promise.resolve({ id: tplId }) }
        )
      ).status
    ).toBe(404);

    expect(
      (
        await duplicateRoutePost(
          new NextRequest(`http://localhost:3000/api/v1/outreach/templates/${tplId}/duplicate`, {
            method: "POST",
          }),
          { params: Promise.resolve({ id: tplId }) }
        )
      ).status
    ).toBe(404);

    expect(
      (
        await detailRouteDelete(
          new NextRequest(`http://localhost:3000/api/v1/outreach/templates/${tplId}`, {
            method: "DELETE",
          }),
          { params: Promise.resolve({ id: tplId }) }
        )
      ).status
    ).toBe(404);

    // Passing own workspace B while trying to access template in A also returns 404
    expect(
      (
        await detailRouteGet(
          new NextRequest(`http://localhost:3000/api/v1/outreach/templates/${tplId}?workspaceId=${wsBId}`),
          { params: Promise.resolve({ id: tplId }) }
        )
      ).status
    ).toBe(404);
  });
});
