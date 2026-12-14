import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { db } from "@/server/db";
import * as sessionModule from "@/server/auth/session";
import { startFreeTrialForUser } from "@/server/billing/trial";
import {
  normalizeReacherResult,
  normalizeReacherBaseUrl,
  testReacherConnection,
  verifyEmailsBatch,
  saveReacherAdminConfig,
  DEFAULT_REACHER_BASE_URL,
  DEFAULT_REACHER_FROM_EMAIL,
  DEFAULT_REACHER_HELLO_NAME,
} from "./reacher";
import { POST as verifyEmailsRoute } from "@/app/api/v1/leads/verify-emails/route";
import {
  GET as getAdminReacherRoute,
  PUT as putAdminReacherRoute,
  POST as postAdminReacherRoute,
} from "@/app/api/v1/admin/reacher/route";
import { POST as testAdminReacherRoute } from "@/app/api/v1/admin/reacher/test/route";

describe("Self-Hosted Reacher Email Verification & Control Center APIs", () => {
  const ORIGINAL_URL = process.env.REACHER_BASE_URL;
  const ORIGINAL_SECRET = process.env.REACHER_API_SECRET;
  const ORIGINAL_ENC = process.env.APP_ENCRYPTION_KEY;

  beforeEach(() => {
    process.env.APP_ENCRYPTION_KEY =
      ORIGINAL_ENC || "YgQy3M3zuanQBqBR4D3mf2b/OFfDrcAa99WlPpa/wZU=";
    delete process.env.REACHER_BASE_URL;
    delete process.env.REACHER_API_SECRET;
    vi.restoreAllMocks();
  });

  afterEach(() => {
    if (ORIGINAL_URL) process.env.REACHER_BASE_URL = ORIGINAL_URL;
    else delete process.env.REACHER_BASE_URL;
    if (ORIGINAL_SECRET) process.env.REACHER_API_SECRET = ORIGINAL_SECRET;
    else delete process.env.REACHER_API_SECRET;
    process.env.APP_ENCRYPTION_KEY = ORIGINAL_ENC;
    vi.restoreAllMocks();
  });

  it("normalizes Reacher Base URL and strips trailing slashes", () => {
    expect(normalizeReacherBaseUrl("http://172.17.0.1:8080///")).toBe("http://172.17.0.1:8080");
    expect(normalizeReacherBaseUrl("  ")).toBe(DEFAULT_REACHER_BASE_URL);
    expect(normalizeReacherBaseUrl(undefined)).toBe("http://172.17.0.1:8080");
  });

  it("maps Reacher is_reachable, catch-all, and disposable flags accurately", () => {
    expect(
      normalizeReacherResult({
        is_reachable: "safe",
        smtp: { can_connect_smtp: true, is_catch_all: false },
        misc: { is_disposable: false },
      })
    ).toMatchObject({
      verificationStatus: "verified",
      dbEmailStatus: "valid",
      canConnectSmtp: true,
    });

    expect(
      normalizeReacherResult({
        is_reachable: "risky",
        smtp: { can_connect_smtp: true, is_catch_all: false },
      })
    ).toMatchObject({
      verificationStatus: "catch_all",
      dbEmailStatus: "risky",
    });

    expect(
      normalizeReacherResult({
        is_reachable: "safe",
        smtp: { is_catch_all: true },
      })
    ).toMatchObject({
      verificationStatus: "catch_all",
      dbEmailStatus: "risky",
    });

    expect(
      normalizeReacherResult({
        is_reachable: "invalid",
      })
    ).toMatchObject({
      verificationStatus: "invalid",
      dbEmailStatus: "invalid",
    });

    expect(
      normalizeReacherResult({
        is_reachable: "risky",
        misc: { is_disposable: true },
      })
    ).toMatchObject({
      verificationStatus: "invalid",
      dbEmailStatus: "invalid",
    });

    expect(
      normalizeReacherResult({
        is_reachable: "unknown",
        smtp: { can_connect_smtp: false },
      })
    ).toMatchObject({
      verificationStatus: "unknown",
      dbEmailStatus: "unknown",
      canConnectSmtp: false,
    });
  });

  it("sends from_email, hello_name, and optional x-reacher-secret header only when configured", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(
        JSON.stringify({
          is_reachable: "safe",
          smtp: { can_connect_smtp: true, is_catch_all: false },
          misc: { is_disposable: false },
        }),
        { status: 200 }
      )
    );

    await verifyEmailsBatch(["alice@example.com"], {
      baseUrl: "http://172.17.0.1:8080/",
      apiSecret: null,
      fromEmail: DEFAULT_REACHER_FROM_EMAIL,
      helloName: DEFAULT_REACHER_HELLO_NAME,
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url1, init1] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url1).toBe("http://172.17.0.1:8080/v0/check_email");
    expect((init1.headers as Record<string, string>)["x-reacher-secret"]).toBeUndefined();
    expect(JSON.parse(String(init1.body))).toEqual({
      to_email: "alice@example.com",
      from_email: "support@cerkitlabs.tech",
      hello_name: "cerkitlabs.tech",
    });

    await verifyEmailsBatch(["bob@example.com"], {
      baseUrl: "http://reacher:8080",
      apiSecret: "my-reacher-secret",
    });

    const [url2, init2] = fetchSpy.mock.calls[1] as [string, RequestInit];
    expect(url2).toBe("http://reacher:8080/v0/check_email");
    expect((init2.headers as Record<string, string>)["x-reacher-secret"]).toBe("my-reacher-secret");
  });

  it("caps batch concurrency to 2-3 requests and detects Port 25 blocked warnings", async () => {
    let active = 0;
    let peak = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 15));
      active--;
      return new Response(
        JSON.stringify({
          is_reachable: "unknown",
          smtp: { can_connect_smtp: false },
        }),
        { status: 200 }
      );
    });

    const outcome = await verifyEmailsBatch(
      ["a@ex.com", "b@ex.com", "c@ex.com", "d@ex.com", "e@ex.com"],
      { baseUrl: "http://172.17.0.1:8080", concurrency: 10 } // clamped to max 3
    );

    expect(peak).toBeLessThanOrEqual(3);
    expect(outcome.port25Warning).toBe(true);
    expect(outcome.results.size).toBe(5);
  });

  it("tests Reacher connection and reports Port 25 SMTP status & secret failures", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementationOnce(async () =>
      new Response(
        JSON.stringify({
          is_reachable: "safe",
          smtp: { can_connect_smtp: true },
        }),
        { status: 200 }
      )
    );

    const okRes = await testReacherConnection({ baseUrl: "http://172.17.0.1:8080" });
    expect(okRes.ok).toBe(true);
    expect(okRes.reachable).toBe(true);
    expect(okRes.canConnectSmtp).toBe(true);

    vi.spyOn(globalThis, "fetch").mockImplementationOnce(async () =>
      new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 })
    );

    const authFail = await testReacherConnection({
      baseUrl: "http://172.17.0.1:8080",
      apiSecret: "wrong",
    });
    expect(authFail.ok).toBe(false);
    expect(authFail.reachable).toBe(true);
    expect(authFail.error).toContain("x-reacher-secret");
  });

  it("enforces settings.manage permission on admin Reacher endpoints and allows admin updates", async () => {
    vi.spyOn(sessionModule, "getSessionUser").mockResolvedValue({
      user: { id: "user-nonadmin", email: "user@test.io", role: "user" },
    } as any);

    expect((await getAdminReacherRoute()).status).toBe(403);
    expect(
      (
        await putAdminReacherRoute(
          new NextRequest("http://localhost:3000/api/v1/admin/reacher", {
            method: "PUT",
            body: JSON.stringify({ baseUrl: "http://127.0.0.1:8080" }),
          })
        )
      ).status
    ).toBe(403);
    expect(
      (
        await testAdminReacherRoute(
          new NextRequest("http://localhost:3000/api/v1/admin/reacher/test", {
            method: "POST",
            body: JSON.stringify({}),
          })
        )
      ).status
    ).toBe(403);

    vi.spyOn(sessionModule, "getSessionUser").mockResolvedValue({
      user: { id: "admin-1", email: "admin@test.io", role: "super_admin" },
    } as any);

    const saveRes = await postAdminReacherRoute(
      new NextRequest("http://localhost:3000/api/v1/admin/reacher", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseUrl: "http://172.17.0.1:8080/",
          apiSecret: "secret-1234",
          enabled: true,
          fromEmail: "verify@cerkitlabs.tech",
          helloName: "cerkitlabs.tech",
        }),
      })
    );
    expect(saveRes.status).toBe(200);
    const saveJson = await saveRes.json();
    expect(saveJson.data.baseUrl).toBe("http://172.17.0.1:8080");
    expect(saveJson.data.maskedSecret).toBe("••••1234");
    expect(saveJson.data.fromEmail).toBe("verify@cerkitlabs.tech");
  });

  it("verifies unverified leads via Reacher, skips already-verified leads, and persists metadata", async () => {
    const userId = `reacher-user-${Date.now()}`;
    await db.users.create({
      data: { id: userId, email: `${userId}@test.io`, role: "user", status: "active", plan: "free" },
    });
    await startFreeTrialForUser(userId, { trialDays: 14 });
    await saveReacherAdminConfig({
      baseUrl: "http://172.17.0.1:8080",
      enabled: true,
      fromEmail: "support@cerkitlabs.tech",
      helloName: "cerkitlabs.tech",
      creditsPerVerification: 0,
    });

    const leadSafe = await db.leads.create({
      data: {
        user_id: userId,
        dedupe_key: `r-dk-1-${Date.now()}`,
        company_name: "Safe Corp",
        email: "safe@acme.com",
        email_status: "unknown",
        source: "linkedin",
      },
    });
    const leadCatchAll = await db.leads.create({
      data: {
        user_id: userId,
        dedupe_key: `r-dk-2-${Date.now()}`,
        company_name: "Catch Corp",
        email: "catch@acme.com",
        email_status: "unknown",
        source: "linkedin",
      },
    });
    const leadAlready = await db.leads.create({
      data: {
        user_id: userId,
        dedupe_key: `r-dk-3-${Date.now()}`,
        company_name: "Done Corp",
        email: "already@acme.com",
        email_status: "valid",
        email_verification_status: "verified",
        email_verification_provider: "reacher",
        email_verified_at: new Date(),
        source: "linkedin",
      },
    });

    vi.spyOn(sessionModule, "getSessionUser").mockResolvedValue({
      user: { id: userId, email: `${userId}@test.io`, role: "user" },
    } as any);

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const parsedBody = JSON.parse(String(init?.body || "{}"));
      if (parsedBody.to_email === "safe@acme.com") {
        return new Response(
          JSON.stringify({
            is_reachable: "safe",
            smtp: { can_connect_smtp: true, is_catch_all: false },
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          is_reachable: "risky",
          smtp: { can_connect_smtp: true, is_catch_all: true },
        }),
        { status: 200 }
      );
    });

    const res = await verifyEmailsRoute(
      new NextRequest("http://localhost:3000/api/v1/leads/verify-emails", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          leadIds: [leadSafe.id, leadCatchAll.id, leadAlready.id],
        }),
      })
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data.processedCount).toBe(2);
    expect(json.data.skippedAlreadyVerified).toBe(1);
    expect(json.data.port25Warning).toBe(false);
    expect(json.data.summary).toEqual({ verified: 1, catch_all: 1, invalid: 0, unknown: 0 });
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    const updated1 = await db.leads.findUnique({ where: { id: leadSafe.id } });
    expect(updated1?.email_verification_status).toBe("verified");
    expect(updated1?.email_verification_provider).toBe("reacher");
    expect(updated1?.email_status).toBe("valid");

    const updated2 = await db.leads.findUnique({ where: { id: leadCatchAll.id } });
    expect(updated2?.email_verification_status).toBe("catch_all");
    expect(updated2?.email_verification_provider).toBe("reacher");
    expect(updated2?.email_status).toBe("risky");
  });
});
