import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { db } from "@/server/db";
import { decrypt, encrypt } from "@/server/crypto";
import { clearConfigMemoryCache } from "@/server/config";
import { facebookProvider } from "@/server/providers/social/facebook";
import {
  SocialReconnectRequiredError,
  ensureValidSocialToken,
  handleSocialPublishError,
  maskSocialToken,
} from "@/server/providers/social/token-service";
import {
  isAesGcmEncryptedPayload,
  migrateLegacySocialTokens,
} from "@/server/providers/social/migrate-legacy-tokens";
import { SocialHubManager } from "@/components/social/social-hub-manager";

const { mockSession } = vi.hoisted(() => ({
  mockSession: vi.fn(),
}));

vi.mock("@/server/auth/session", () => ({
  getSessionUser: () => mockSession(),
}));

import * as AccountsRoute from "@/app/api/v1/social/accounts/route";
import * as OAuthRoute from "@/app/api/v1/social/oauth/[provider]/route";
import * as PublishRoute from "@/app/api/v1/social/posts/[id]/publish/route";

describe("Prompt 30: Facebook Page OAuth, long-lived tokens, Graph error 190 & legacy migration", () => {
  let seq = 0;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    clearConfigMemoryCache();
  });

  async function seedUser(suffix: string) {
    const userId = `u-p30-${suffix}-${++seq}-${Date.now()}`;
    await db.users.create({
      data: {
        id: userId,
        email: `${userId}@agency.io`,
        name: "Social Page Owner",
        role: "user",
        status: "active",
        plan: "agency",
      },
    });
    mockSession.mockResolvedValue({
      user: { id: userId, email: `${userId}@agency.io`, name: "Social Page Owner" },
    });
    return userId;
  }

  it("redirects safely to setup view when META_APP_ID/SECRET are unconfigured and shows setup instructions + Advanced fallback in UI", async () => {
    await seedUser("no-meta");
    vi.stubEnv("META_APP_ID", "");
    vi.stubEnv("META_APP_SECRET", "");

    const accRes = await AccountsRoute.GET();
    const accJson = await accRes.json();
    expect(accRes.status).toBe(200);
    expect(accJson.config.metaConfigured).toBe(false);
    expect(accJson.config.requiredPermissions).toEqual([
      "pages_show_list",
      "pages_manage_posts",
      "pages_read_engagement",
    ]);

    const authRes = await OAuthRoute.GET(
      new NextRequest("http://localhost:3000/api/v1/social/oauth/facebook?action=authorize"),
      { params: Promise.resolve({ provider: "facebook" }) }
    );
    expect(authRes.status).toBe(307);
    expect(authRes.headers.get("location")).toContain("/app/social?setup=facebook");

    const uiHtml = renderToStaticMarkup(
      React.createElement(SocialHubManager, {
        initialAccounts: [
          {
            id: "sa-1",
            provider: "facebook",
            external_id: "100200300",
            display_name: "Test Page",
            status: "needs_reconnect",
            token_masked: "••••9999",
            last_error: "Token expired",
          },
        ],
        initialConfig: accJson.config,
        initialModalProvider: "facebook",
      })
    );
    expect(uiHtml).toContain("Needs Reconnect");
    expect(uiHtml).toContain("••••9999");
    expect(uiHtml).toContain("META_APP_ID");
    expect(uiHtml).toContain("META_APP_SECRET");
    expect(uiHtml).toContain("pages_show_list");
    expect(uiHtml).toContain("Advanced: Manual Token Fallback");
  });

  it("exchanges code -> fb_exchange_token -> Page token, preserves null expiry when debug_token expires_at is 0, encrypts & masks token", async () => {
    const userId = await seedUser("oauth-callback");
    vi.stubEnv("META_APP_ID", "meta-app-123");
    vi.stubEnv("META_APP_SECRET", "meta-secret-xyz");

    // Step 1: authorize URL creates signed state
    const authRes = await OAuthRoute.GET(
      new NextRequest("http://localhost:3000/api/v1/social/oauth/facebook?action=authorize"),
      { params: Promise.resolve({ provider: "facebook" }) }
    );
    expect(authRes.status).toBe(307);
    const authLoc = new URL(authRes.headers.get("location")!);
    expect(authLoc.searchParams.get("client_id")).toBe("meta-app-123");
    const state = authLoc.searchParams.get("state")!;

    // Mock Graph API responses:
    // 1) short-lived code exchange
    // 2) fb_exchange_token long-lived user token
    // 3) /me/accounts returning 2 pages
    // 4) /debug_token for Page 1 -> expires_at: 0 (non-expiring)
    // 5) /debug_token for Page 2 -> expires_at: future timestamp
    const futureExpSec = Math.floor(Date.now() / 1000) + 86400 * 30;
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ access_token: "short_user_tok" }), { status: 200 })
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ access_token: "long_user_tok_5678", expires_in: 5184000 }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [
              { id: "pg_nonexp", name: "Forever Page", access_token: "EAA_page_secret_1111" },
              { id: "pg_timed", name: "Timed Page", access_token: "EAA_page_secret_2222" },
            ],
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ data: { is_valid: true, expires_at: 0 } }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ data: { is_valid: true, expires_at: futureExpSec } }),
          { status: 200 }
        )
      );

    const cbRes = await OAuthRoute.GET(
      new NextRequest(
        `http://localhost:3000/api/v1/social/oauth/facebook?code=fb-code-1&state=${encodeURIComponent(
          state
        )}`
      ),
      { params: Promise.resolve({ provider: "facebook" }) }
    );
    expect(cbRes.status).toBe(307);
    expect(cbRes.headers.get("location")).toContain("connected=facebook&count=2");
    expect(fetchSpy).toHaveBeenCalledTimes(5);
    expect(fetchSpy.mock.calls[1][0]).toContain("grant_type=fb_exchange_token");
    fetchSpy.mockRestore();

    const ForeverPage = await db.social_accounts.findFirst({
      where: { user_id: userId, external_id: "pg_nonexp" },
    });
    expect(ForeverPage).toBeTruthy();
    // Critical: non-expiring page token must keep token_expires_at = null (never fabricated expiry)
    expect(ForeverPage.token_expires_at).toBeNull();
    expect(ForeverPage.token_last4).toBe("1111");
    expect(isAesGcmEncryptedPayload(ForeverPage.access_token_enc)).toBe(true);
    expect(decrypt(ForeverPage.access_token_enc)).toBe("EAA_page_secret_1111");

    const TimedPage = await db.social_accounts.findFirst({
      where: { user_id: userId, external_id: "pg_timed" },
    });
    expect(TimedPage.token_expires_at).toBeTruthy();
    expect(TimedPage.token_last4).toBe("2222");

    // GET /api/v1/social/accounts masks token and never leaks encrypted or raw token
    const listRes = await AccountsRoute.GET();
    const listText = await listRes.text();
    const listJson = JSON.parse(listText);
    expect(listText).not.toContain("EAA_page_secret_1111");
    expect(listText).not.toContain("access_token_enc");
    expect(listJson.data[0].token_masked).toBe(maskSocialToken("1111", true));
  });

  it("marks account needs_reconnect on Graph error 190 without silent retries", async () => {
    const userId = await seedUser("err190");

    const acc = await db.social_accounts.create({
      data: {
        user_id: userId,
        provider: "facebook",
        external_id: "pg_revoked",
        display_name: "Revoked Page",
        access_token_enc: encrypt("EAA_revoked_token_9876"),
        token_last4: "9876",
        status: "active",
      },
    });

    const camp = await db.social_campaigns.create({
      data: {
        user_id: userId,
        social_account_id: acc.id,
        name: "FB Err 190 Campaign",
        status: "active",
        timezone: "UTC",
      },
    });

    const post = await db.post_runs.create({
      data: {
        user_id: userId,
        campaign_id: camp.id,
        scheduled_for: new Date(),
        status: "pending_approval",
        caption: "Publish test",
      },
    });

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: {
            message: "Error validating access token: Session has expired.",
            type: "OAuthException",
            code: 190,
            error_subcode: 463,
          },
        }),
        { status: 400 }
      )
    );

    const pubRes = await PublishRoute.POST(
      new NextRequest(`http://localhost/api/v1/social/posts/${post.id}/publish`, {
        method: "POST",
      }),
      { params: Promise.resolve({ id: post.id }) }
    );

    // Must not silently retry invalid Graph 190 token
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(pubRes.status).toBe(400);
    const pubJson = await pubRes.json();
    expect(pubJson.needsReconnect).toBe(true);
    fetchSpy.mockRestore();

    const updatedAcc = await db.social_accounts.findUnique({ where: { id: acc.id } });
    expect(updatedAcc?.status).toBe("needs_reconnect");
    expect(updatedAcc?.last_error).toContain("190");

    // Subsequent ensureValidSocialToken call blocks immediately without hitting Graph API
    await expect(ensureValidSocialToken(updatedAcc)).rejects.toThrow(
      SocialReconnectRequiredError
    );

    // Direct provider + handleSocialPublishError behavior check
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { message: "Invalid OAuth access token", code: 190 } }), {
        status: 400,
      })
    );
    try {
      await facebookProvider.publish("EAA_other_190", "pg_revoked", { caption: "hi" });
      throw new Error("Expected failure");
    } catch (err) {
      const handled = await handleSocialPublishError(acc.id, err);
      expect(handled).toBe(true);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("migrates plaintext legacy tokens once safely (idempotent + double-encryption guard)", async () => {
    const userId = await seedUser("migrate");

    const plainRow = await db.social_accounts.create({
      data: {
        user_id: userId,
        provider: "facebook",
        external_id: "pg_legacy_plain",
        display_name: "Legacy Plaintext Page",
        access_token_enc: "LEGACY_PLAINTEXT_TOKEN_ABCD",
        refresh_token_enc: null,
        token_last4: null,
        status: "active",
      },
    });

    const alreadyEncVal = encrypt("ALREADY_ENCRYPTED_WXYZ");
    const encRow = await db.social_accounts.create({
      data: {
        user_id: userId,
        provider: "facebook",
        external_id: "pg_already_enc",
        display_name: "Already Encrypted Page",
        access_token_enc: alreadyEncVal,
        token_last4: null,
        status: "active",
      },
    });

    // Run 1
    const r1 = await migrateLegacySocialTokens();
    expect(r1.encryptedAccessTokens).toBeGreaterThanOrEqual(1);

    const afterPlain = await db.social_accounts.findUnique({ where: { id: plainRow.id } });
    const afterEnc = await db.social_accounts.findUnique({ where: { id: encRow.id } });

    expect(isAesGcmEncryptedPayload(afterPlain.access_token_enc)).toBe(true);
    expect(decrypt(afterPlain.access_token_enc)).toBe("LEGACY_PLAINTEXT_TOKEN_ABCD");
    expect(afterPlain.token_last4).toBe("ABCD");

    // Existing ciphertext was NEVER double-encrypted!
    expect(afterEnc.access_token_enc).toBe(alreadyEncVal);
    expect(decrypt(afterEnc.access_token_enc)).toBe("ALREADY_ENCRYPTED_WXYZ");
    expect(afterEnc.token_last4).toBe("WXYZ");

    // Run 2 (idempotency check)
    const encSnapshotPlain = afterPlain.access_token_enc;
    const r2 = await migrateLegacySocialTokens();
    expect(r2.encryptedAccessTokens).toBe(0);
    expect(r2.backfilledLast4).toBe(0);

    const afterRun2Plain = await db.social_accounts.findUnique({ where: { id: plainRow.id } });
    expect(afterRun2Plain.access_token_enc).toBe(encSnapshotPlain);
    expect(decrypt(afterRun2Plain.access_token_enc)).toBe("LEGACY_PLAINTEXT_TOKEN_ABCD");
  });
});
