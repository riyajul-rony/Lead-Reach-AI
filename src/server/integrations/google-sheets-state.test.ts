import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { db } from "@/server/db";
import { encrypt } from "@/server/crypto";
import {
  getGoogleAuthUrl,
  getGoogleConnectionStatus,
  getGooglePickerConfig,
  getValidGoogleAccessToken,
  hasGrantedSheetsScope,
} from "@/server/integrations/google-sheets";
import { GoogleSheetsConnectionCard } from "@/components/integrations/google-sheets-connection-card";
import * as GoogleStatusRoute from "@/app/api/v1/auth/google/status/route";
import * as SheetsFilesRoute from "@/app/api/v1/integrations/google-sheets/files/route";
import * as PickerTokenRoute from "@/app/api/v1/integrations/google-sheets/picker-token/route";
import * as SheetsExportRoute from "@/app/api/v1/leads/export/google-sheets/route";

const { mockSession } = vi.hoisted(() => ({
  mockSession: vi.fn(),
}));

vi.mock("@/server/auth/session", () => ({
  getSessionUser: () => mockSession(),
}));

vi.mock("@/server/config", () => ({
  getAppUrl: async () => "http://localhost:3000",
  getConfig: async (key: string) => {
    if (key === "GOOGLE_CLIENT_ID") return "test-client-id";
    if (key === "GOOGLE_CLIENT_SECRET") return "test-client-secret";
    return null;
  },
}));

const DEV_KEY_B64 = Buffer.alloc(32, "leadreach-dev-google-sheets").toString("base64");

describe("Prompt 27: Google Sheets shared connection state, drive.file scope, Picker & refresh safety", () => {
  let seq = 0;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
  });

  async function seedUser(suffix: string) {
    const userId = `u-p27-${suffix}-${++seq}-${Date.now()}`;
    await db.users.create({
      data: {
        id: userId,
        email: `${userId}@agency.io`,
        name: "Sheets User",
        role: "user",
        status: "active",
        plan: "agency",
      },
    });
    mockSession.mockResolvedValue({
      user: { id: userId, email: `${userId}@agency.io`, name: "Sheets User" },
    });
    return userId;
  }

  it("requests only drive.file (non-sensitive) for new Google Sheets OAuth URLs", async () => {
    const res = await getGoogleAuthUrl("outreach_sheets");
    expect(res.url).toBeTruthy();
    const url = new URL(res.url!);
    const scopeParam = url.searchParams.get("scope") || "";
    const scopes = scopeParam.split(/\s+/);
    expect(scopes).toContain("https://www.googleapis.com/auth/drive.file");
    expect(scopes).not.toContain("https://www.googleapis.com/auth/spreadsheets");
    expect(scopes).not.toContain("https://www.googleapis.com/auth/drive.readonly");
  });

  it("preserves existing row.scopes when Google token refresh response omits scope", async () => {
    const userId = await seedUser("preserve-scope");
    const encKey = process.env.APP_ENCRYPTION_KEY ? undefined : DEV_KEY_B64;

    await db.google_connections.create({
      data: {
        user_id: userId,
        google_email: "owner@gmail.com",
        access_token_enc: encrypt("old-access-token", encKey),
        refresh_token_enc: encrypt("refresh-token-123", encKey),
        expires_at: new Date(Date.now() - 10_000),
        scopes: [
          "openid",
          "https://www.googleapis.com/auth/userinfo.email",
          "https://www.googleapis.com/auth/drive.file",
        ],
        status: "active",
      },
    });

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          access_token: "fresh-access-token",
          expires_in: 3600,
          // Intentionally omit `scope` to match real Google refresh responses
        }),
        { status: 200 }
      )
    );

    const tokenRes = await getValidGoogleAccessToken(userId);
    fetchSpy.mockRestore();

    expect(tokenRes.accessToken).toBe("fresh-access-token");
    expect(tokenRes.hasSheetsScope).toBe(true);
    expect(tokenRes.needsReconnect).toBe(false);

    const status = await getGoogleConnectionStatus(userId);
    expect(status.sheetsReady).toBe(true);
    expect(status.hasSheetsScope).toBe(true);
  });

  it("accepts legacy broader Sheets/Drive scopes without forcing reconnect", async () => {
    expect(hasGrantedSheetsScope(["https://www.googleapis.com/auth/spreadsheets"])).toBe(true);
    expect(hasGrantedSheetsScope(["https://www.googleapis.com/auth/drive.readonly"])).toBe(true);

    const userId = await seedUser("legacy-scope");
    const encKey = process.env.APP_ENCRYPTION_KEY ? undefined : DEV_KEY_B64;
    await db.google_connections.create({
      data: {
        user_id: userId,
        google_email: "legacy@gmail.com",
        access_token_enc: encrypt("legacy-access-token", encKey),
        refresh_token_enc: encrypt("legacy-refresh-token", encKey),
        expires_at: new Date(Date.now() + 3_600_000),
        scopes: [
          "openid",
          "https://www.googleapis.com/auth/userinfo.email",
          "https://www.googleapis.com/auth/spreadsheets",
        ],
        status: "active",
      },
    });

    const statusRes = await GoogleStatusRoute.GET();
    const filesRes = await SheetsFilesRoute.GET();
    const statusJson = await statusRes.json();
    const filesJson = await filesRes.json();

    expect(statusJson.data.sheetsReady).toBe(true);
    expect(statusJson.data.needsReconnect).toBe(false);
    expect(filesJson.data.sheetsReady).toBe(true);
    expect(filesJson.data.files).toEqual([]);
  });

  it("marks needs_reconnect on invalid_grant refresh failure without touching mailboxes", async () => {
    const userId = await seedUser("invalid-grant");
    const encKey = process.env.APP_ENCRYPTION_KEY ? undefined : DEV_KEY_B64;
    await db.google_connections.create({
      data: {
        user_id: userId,
        google_email: "revoked@gmail.com",
        access_token_enc: encrypt("expired-access", encKey),
        refresh_token_enc: encrypt("revoked-refresh", encKey),
        expires_at: new Date(Date.now() - 10_000),
        scopes: ["https://www.googleapis.com/auth/drive.file"],
        status: "active",
      },
    });

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: "invalid_grant",
          error_description: "Token has been expired or revoked.",
        }),
        { status: 400 }
      )
    );

    const tokenRes = await getValidGoogleAccessToken(userId);
    fetchSpy.mockRestore();

    expect(tokenRes.accessToken).toBeUndefined();
    expect(tokenRes.needsReconnect).toBe(true);

    const status = await getGoogleConnectionStatus(userId);
    expect(status.sheetsReady).toBe(false);
    expect(status.needsReconnect).toBe(true);
  });

  it("aligns wizard/status/export states when Sheets permission is missing and handles unconfigured Picker safely", async () => {
    const userId = await seedUser("missing-scope");
    const encKey = process.env.APP_ENCRYPTION_KEY ? undefined : DEV_KEY_B64;

    await db.google_connections.create({
      data: {
        user_id: userId,
        google_email: "profileonly@gmail.com",
        access_token_enc: encrypt("profile-token", encKey),
        refresh_token_enc: encrypt("profile-refresh", encKey),
        expires_at: new Date(Date.now() + 3_600_000),
        scopes: ["openid", "https://www.googleapis.com/auth/userinfo.email"],
        status: "active",
      },
    });

    const [statusRes, filesRes, exportRes] = await Promise.all([
      GoogleStatusRoute.GET(),
      SheetsFilesRoute.GET(),
      SheetsExportRoute.POST(
        new NextRequest("http://localhost/api/v1/leads/export/google-sheets", {
          method: "POST",
          body: JSON.stringify({ leads: [{ company_name: "Acme Co", email: "a@acme.com" }] }),
        })
      ),
    ]);

    const statusJson = await statusRes.json();
    const filesJson = await filesRes.json();
    const exportJson = await exportRes.json();

    expect(statusJson.data.connected).toBe(true);
    expect(statusJson.data.hasSheetsScope).toBe(false);
    expect(statusJson.data.sheetsReady).toBe(false);

    expect(filesJson.data.sheetsReady).toBe(false);
    expect(filesJson.data.hasSheetsScope).toBe(false);

    expect(exportJson.ok).toBe(false);
    expect(exportJson.sheetsReady).toBe(false);
    expect(exportJson.hasSheetsScope).toBe(false);

    // Picker missing env does not crash
    vi.stubEnv("NEXT_PUBLIC_GOOGLE_PICKER_API_KEY", "");
    vi.stubEnv("NEXT_PUBLIC_GOOGLE_CLOUD_PROJECT_NUMBER", "");
    vi.stubEnv("GOOGLE_CLOUD_PROJECT_NUMBER", "");
    expect(getGooglePickerConfig().configured).toBe(false);
    const pickerRes = await PickerTokenRoute.GET();
    expect(pickerRes.status).toBe(400);

    // Settings > Integrations shared card clearly shows Missing Permission + Sheets-only note
    const cardHtml = renderToStaticMarkup(
      React.createElement(GoogleSheetsConnectionCard, { initialStatus: statusJson.data })
    );
    expect(cardHtml).toContain("Permission Missing");
    expect(cardHtml).toContain("Reconnect Sheets");
    expect(cardHtml).toContain("never for email mailboxes");
  });
});
