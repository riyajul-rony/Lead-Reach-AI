import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { db } from "@/server/db";

const {
  mockNotFound,
  mockRequireUser,
  mockSession,
  mockRouterRefresh,
  mockLoggerError,
} = vi.hoisted(() => ({
  mockNotFound: vi.fn(() => {
    const err: any = new Error("NEXT_HTTP_ERROR_FALLBACK;404");
    err.digest = "NEXT_HTTP_ERROR_FALLBACK;404";
    throw err;
  }),
  mockRequireUser: vi.fn(),
  mockSession: vi.fn(),
  mockRouterRefresh: vi.fn(),
  mockLoggerError: vi.fn(),
}));

vi.mock("next/navigation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/navigation")>();
  return {
    ...actual,
    notFound: () => mockNotFound(),
    useRouter: () => ({
      push: vi.fn(),
      replace: vi.fn(),
      refresh: () => mockRouterRefresh(),
    }),
    usePathname: () => "/app/outreach",
    useSearchParams: () => new URLSearchParams(),
  };
});

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: any) =>
    React.createElement("a", { href, ...rest }, children),
}));

vi.mock("@/server/auth/guards", () => ({
  requireUser: () => mockRequireUser(),
  requirePermission: () => mockRequireUser(),
}));

vi.mock("@/server/auth/session", () => ({
  getSessionUser: () => mockSession(),
}));

vi.mock("@/server/logger", () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: (...args: any[]) => mockLoggerError(...args),
    debug: vi.fn(),
  },
}));

import NotFound from "@/app/not-found";
import AppNotFound from "@/app/app/not-found";
import GlobalError from "@/app/error";
import AppSegmentError from "@/app/app/error";
import GlobalDocumentError from "@/app/global-error";
import OutreachCampaignDetailPage from "@/app/app/outreach/[id]/page";
import LeadSearchSourcePage from "@/app/app/leads/[source]/page";
import { GET as campaignGetRoute, PATCH as campaignPatchRoute, DELETE as campaignDeleteRoute } from "@/app/api/v1/outreach/campaigns/[id]/route";
import { GET as templateGetRoute } from "@/app/api/v1/outreach/templates/[id]/route";
import { GET as templatesListRoute } from "@/app/api/v1/outreach/templates/route";
import { GET as searchGetRoute } from "@/app/api/v1/leads/searches/[id]/route";
import { onRequestError } from "@/instrumentation";

function collectText(node: any): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(collectText).join("");
  if (node && typeof node === "object" && node.props?.children !== undefined) {
    return collectText(node.props.children);
  }
  return "";
}

function findElementByText(node: any, textMatch: string): any {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElementByText(child, textMatch);
      if (found) return found;
    }
    return null;
  }

  const hasClickableType =
    node.type === "button" || typeof node.type === "function" || typeof node.type === "object";
  if (
    hasClickableType &&
    typeof node.props?.onClick === "function" &&
    collectText(node.props?.children).includes(textMatch)
  ) {
    return node;
  }

  if (node.props?.children !== undefined) {
    return findElementByText(node.props.children, textMatch);
  }
  return null;
}

describe("Prompt 13 — Real 404s, Tenant/UUID Safety, Working Retry & Server Digest Logging", () => {
  const origDatabaseUrl = process.env.DATABASE_URL;
  const userA = `u-p13-a-${Date.now()}`;
  const userB = `u-p13-b-${Date.now()}`;
  let campaignAId = "";
  let templateAId = "";
  let wsAId = "";

  beforeEach(async () => {
    vi.clearAllMocks();
    delete process.env.DATABASE_URL;

    await db.users.create({
      data: { id: userA, email: `${userA}@test.io`, name: "Owner A", role: "user", status: "active" },
    });
    await db.users.create({
      data: { id: userB, email: `${userB}@test.io`, name: "Owner B", role: "user", status: "active" },
    });

    const existingWsA = await db.workspaces.findFirst({ where: { user_id: userA } });
    wsAId = existingWsA
      ? existingWsA.id
      : (await db.workspaces.create({ data: { user_id: userA, name: "WS A", is_default: true } })).id;

    const camp = await db.outreach_campaigns.create({
      data: {
        user_id: userA,
        name: "User A Campaign",
        mode: "custom",
        status: "draft",
        recipient_source: "manual",
      },
    });
    campaignAId = camp.id;

    const tpl = await db.outreach_templates.create({
      data: {
        user_id: userA,
        workspace_id: wsAId,
        name: "User A Private Template",
        subject_template: "Hi {{first_name}}",
        body_template: "Body",
        variants: [],
      },
    });
    templateAId = tpl.id;

    mockRequireUser.mockResolvedValue({ id: userA, email: `${userA}@test.io`, role: "user" });
    mockSession.mockResolvedValue({
      sessionId: "sess-a",
      user: { id: userA, email: `${userA}@test.io`, role: "user" },
    });
  });

  afterEach(() => {
    if (origDatabaseUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = origDatabaseUrl;
    }
    vi.restoreAllMocks();
  });

  it("1. Returns 404 UI with link back to dashboard for unknown routes and invalid lead sources", async () => {
    const root404Html = renderToStaticMarkup(React.createElement(NotFound));
    expect(root404Html).toContain("404");
    expect(root404Html).toContain("Page Not Found");
    expect(root404Html).toContain('href="/app/dashboard"');

    const app404Html = renderToStaticMarkup(React.createElement(AppNotFound));
    expect(app404Html).toContain("404");
    expect(app404Html).toContain('href="/app/dashboard"');

    await expect(
      LeadSearchSourcePage({ params: Promise.resolve({ source: "nonexistent-route" }) })
    ).rejects.toThrow("NEXT_HTTP_ERROR_FALLBACK;404");
    expect(mockNotFound).toHaveBeenCalled();
  });

  it("2. Returns 404 (never 500 or 403) for unknown campaign IDs, invalid non-UUID IDs, Prisma P2023 errors, and another user/workspace records", async () => {
    // Unknown valid UUID -> page calls notFound() instead of rendering 200 inline fallback
    await expect(
      OutreachCampaignDetailPage({
        params: Promise.resolve({ id: "00000000-0000-4000-8000-000000000000" }),
      })
    ).rejects.toThrow("NEXT_HTTP_ERROR_FALLBACK;404");

    // Non-UUID slug when PostgreSQL DATABASE_URL is configured -> immediate 404 before DB hit
    process.env.DATABASE_URL = "postgresql://local:pass@localhost:5432/autohub";
    const findFirstSpy = vi.spyOn(db.outreach_campaigns, "findFirst");
    await expect(
      OutreachCampaignDetailPage({
        params: Promise.resolve({ id: "templates-wrong-slug" }),
      })
    ).rejects.toThrow("NEXT_HTTP_ERROR_FALLBACK;404");
    expect(findFirstSpy).not.toHaveBeenCalled();

    // API campaign GET/PATCH/DELETE with invalid non-UUID -> 404 (never 500)
    expect(
      (
        await campaignGetRoute(
          new NextRequest("http://localhost:3000/api/v1/outreach/campaigns/invalid-id"),
          { params: Promise.resolve({ id: "invalid-id" }) }
        )
      ).status
    ).toBe(404);
    expect(
      (
        await campaignPatchRoute(
          new NextRequest("http://localhost:3000/api/v1/outreach/campaigns/invalid-id", {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ status: "paused" }),
          }),
          { params: Promise.resolve({ id: "invalid-id" }) }
        )
      ).status
    ).toBe(404);
    expect(
      (
        await campaignDeleteRoute(
          new NextRequest("http://localhost:3000/api/v1/outreach/campaigns/invalid-id", {
            method: "DELETE",
          }),
          { params: Promise.resolve({ id: "invalid-id" }) }
        )
      ).status
    ).toBe(404);

    // API lead search with invalid UUID -> 404
    expect(
      (
        await searchGetRoute(
          new NextRequest("http://localhost:3000/api/v1/leads/searches/not-a-uuid"),
          { params: Promise.resolve({ id: "not-a-uuid" }) }
        )
      ).status
    ).toBe(404);

    // Belt-and-suspenders: if Prisma P2023 ("invalid input syntax for type uuid") ever surfaces from DB layer -> 404, never 500
    findFirstSpy.mockRejectedValueOnce(
      Object.assign(new Error('invalid input syntax for type uuid: "oops"'), { code: "P2023" })
    );
    await expect(
      OutreachCampaignDetailPage({
        params: Promise.resolve({ id: "00000000-0000-4000-8000-000000000001" }),
      })
    ).rejects.toThrow("NEXT_HTTP_ERROR_FALLBACK;404");

    // Cross-user / another workspace ID ALWAYS returns 404 (never 403!) so existence is not leaked
    delete process.env.DATABASE_URL;
    findFirstSpy.mockRestore();
    mockRequireUser.mockResolvedValue({ id: userB, email: `${userB}@test.io`, role: "user" });
    mockSession.mockResolvedValue({
      sessionId: "sess-b",
      user: { id: userB, email: `${userB}@test.io`, role: "user" },
    });

    // User B opening User A's campaign page -> 404
    await expect(
      OutreachCampaignDetailPage({
        params: Promise.resolve({ id: campaignAId }),
      })
    ).rejects.toThrow("NEXT_HTTP_ERROR_FALLBACK;404");

    // User B fetching User A's campaign API -> 404 (never 403)
    expect(
      (
        await campaignGetRoute(
          new NextRequest(`http://localhost:3000/api/v1/outreach/campaigns/${campaignAId}`),
          { params: Promise.resolve({ id: campaignAId }) }
        )
      ).status
    ).toBe(404);

    // User B fetching User A's template or listing User A's workspace -> 404 (never 403)
    expect(
      (
        await templateGetRoute(
          new NextRequest(`http://localhost:3000/api/v1/outreach/templates/${templateAId}`),
          { params: Promise.resolve({ id: templateAId }) }
        )
      ).status
    ).toBe(404);
    expect(
      (
        await templatesListRoute(
          new NextRequest(`http://localhost:3000/api/v1/outreach/templates?workspaceId=${wsAId}`)
        )
      ).status
    ).toBe(404);
  });

  it("3. Renders GlobalError, AppSegmentError, and GlobalDocumentError with digest & Dashboard link without leaking error message or stack", () => {
    const forced = Object.assign(new Error("INTERNAL_DB_SECRET_LEAK postgres://user:pass@host"), {
      digest: "3730261026",
      stack: "Error: INTERNAL_DB_SECRET_LEAK\n at SecretFile.ts:42",
    });

    const rootHtml = renderToStaticMarkup(
      React.createElement(GlobalError, { error: forced, retry: vi.fn(), reset: vi.fn() })
    );
    expect(rootHtml).toContain("Something went wrong");
    expect(rootHtml).toContain("Error Digest: 3730261026");
    expect(rootHtml).toContain("Try Again");
    expect(rootHtml).toContain('href="/app/dashboard"');
    expect(rootHtml).not.toContain("INTERNAL_DB_SECRET_LEAK");
    expect(rootHtml).not.toContain("SecretFile.ts");

    const appHtml = renderToStaticMarkup(
      React.createElement(AppSegmentError, { error: forced, retry: vi.fn(), reset: vi.fn() })
    );
    expect(appHtml).toContain("Error Digest: 3730261026");
    expect(appHtml).toContain('href="/app/dashboard"');
    expect(appHtml).not.toContain("INTERNAL_DB_SECRET_LEAK");

    const docHtml = renderToStaticMarkup(
      React.createElement(GlobalDocumentError, { error: forced, retry: vi.fn() })
    );
    expect(docHtml).toContain("<html");
    expect(docHtml).toContain("<body");
    expect(docHtml).toContain("Error Digest: 3730261026");
    expect(docHtml).toContain("Try Again");
    expect(docHtml).toContain('href="/app/dashboard"');
    expect(docHtml).not.toContain("INTERNAL_DB_SECRET_LEAK");
    expect(docHtml).not.toContain("SecretFile.ts");
  });

  it("4. Clicking 'Try Again' genuinely invokes Next.js 16 retry() or router.refresh() + reset() and recovers from a forced error", async () => {
    vi.resetModules();
    vi.doMock("react", async (importOriginal) => {
      const actual = await importOriginal<typeof import("react")>();
      return {
        ...actual,
        default: {
          ...actual,
          useEffect: () => {},
          useTransition: () => [false, (cb: () => void) => cb()],
        },
        useEffect: () => {},
        useTransition: () => [false, (cb: () => void) => cb()],
      };
    });

    try {
      const { default: IsolatedGlobalError } = await import("@/app/error");
      const { default: IsolatedAppError } = await import("@/app/app/error");
      const { default: IsolatedDocError } = await import("@/app/global-error");

      // Simulate a Server Component / segment recovering when retry() re-fetches
      let shouldThrow = true;
      const renderProtectedSegment = () => {
        if (shouldThrow) {
          throw Object.assign(new Error("Transient server crash"), { digest: "3730261026" });
        }
        return "Recovered Campaign View";
      };

      const attemptWithBoundary = (BoundaryComp: any, mode: "nextjs16-retry" | "legacy-reset") => {
        let currentResult = "";
        const retryFn = vi.fn(() => {
          shouldThrow = false;
          currentResult = renderProtectedSegment();
        });
        const resetFn = vi.fn(() => {
          shouldThrow = false;
          currentResult = renderProtectedSegment();
        });

        try {
          currentResult = renderProtectedSegment();
        } catch (err: any) {
          const element = BoundaryComp({
            error: err,
            retry: mode === "nextjs16-retry" ? retryFn : undefined,
            reset: resetFn,
          });
          const tryAgainBtn = findElementByText(element, "Try Again");
          expect(tryAgainBtn).not.toBeNull();
          tryAgainBtn.props.onClick();
        }

        return { currentResult, retryFn, resetFn };
      };

      // A: Next.js 16 retry() prop recovery on GlobalError
      shouldThrow = true;
      const resA = attemptWithBoundary(IsolatedGlobalError, "nextjs16-retry");
      expect(resA.retryFn).toHaveBeenCalledTimes(1);
      expect(resA.currentResult).toBe("Recovered Campaign View");

      // B: Legacy reset() + router.refresh() fallback on AppSegmentError
      shouldThrow = true;
      mockRouterRefresh.mockClear();
      const resB = attemptWithBoundary(IsolatedAppError, "legacy-reset");
      expect(mockRouterRefresh).toHaveBeenCalledTimes(1);
      expect(resB.resetFn).toHaveBeenCalledTimes(1);
      expect(resB.currentResult).toBe("Recovered Campaign View");

      // C: GlobalDocumentError html/body boundary retry() works
      shouldThrow = true;
      const resC = attemptWithBoundary(IsolatedDocError, "nextjs16-retry");
      expect(resC.retryFn).toHaveBeenCalledTimes(1);
      expect(resC.currentResult).toBe("Recovered Campaign View");
    } finally {
      vi.doUnmock("react");
      vi.resetModules();
    }
  });

  it("5. Logs server errors in instrumentation.ts onRequestError with digest only — stripping query strings, headers, cookies, tokens, and emails", async () => {
    const serverErr = Object.assign(new Error("boom user@secret.com sk-secret123456"), {
      digest: "3730261026",
    });

    await onRequestError(
      serverErr,
      {
        path: "/app/outreach/bad?token=supersecret&email=victim@company.com#frag",
        method: "GET",
        headers: {
          cookie: "leadreach_session=secret-session-cookie",
          authorization: "Bearer top-secret-jwt",
          "x-api-key": "secret-key",
        },
      },
      {
        routerKind: "App Router",
        routePath: "/app/outreach/[id]",
        routeType: "render",
        renderSource: "react-server-components",
        revalidateReason: undefined,
      }
    );

    expect(mockLoggerError).toHaveBeenCalledTimes(1);
    const [loggedObj] = mockLoggerError.mock.calls[0];

    expect(loggedObj).toEqual({
      digest: "3730261026",
      path: "/app/outreach/bad",
      method: "GET",
      routePath: "/app/outreach/[id]",
      routeType: "render",
    });

    const serialized = JSON.stringify(loggedObj);
    expect(serialized).not.toContain("supersecret");
    expect(serialized).not.toContain("victim@company.com");
    expect(serialized).not.toContain("secret-session-cookie");
    expect(serialized).not.toContain("top-secret-jwt");
    expect(serialized).not.toContain("user@secret.com");
  });
});
