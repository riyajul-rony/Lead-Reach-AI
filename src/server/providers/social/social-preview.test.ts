import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { db } from "@/server/db";
import { encrypt } from "@/server/crypto";
import { CampaignSetupForm } from "@/components/social/campaign-setup-form";

const { mockSession, mockGenerateSocialPost } = vi.hoisted(() => ({
  mockSession: vi.fn(),
  mockGenerateSocialPost: vi.fn(),
}));

vi.mock("@/server/auth/session", () => ({
  getSessionUser: () => mockSession(),
}));

vi.mock("@/server/config", () => ({
  getConfig: async () => null,
}));

vi.mock("@/server/ai/social-generator", () => ({
  generateSocialPost: (...args: any[]) => mockGenerateSocialPost(...args),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), prefetch: vi.fn() }),
}));

import * as ApiKeysRoute from "@/app/api/v1/api-keys/route";
import * as PreviewRoute from "@/app/api/v1/social/preview/route";

describe("Prompt 29: Honest Social Preview (Real OpenAI vs Sample preview when AI not configured)", () => {
  let seq = 0;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    vi.stubEnv("OPENAI_API_KEY", "");
  });

  async function seedUser(suffix: string) {
    const userId = `u-p29-${suffix}-${++seq}-${Date.now()}`;
    await db.users.create({
      data: {
        id: userId,
        email: `${userId}@agency.io`,
        name: "Social User",
        role: "user",
        status: "active",
        plan: "agency",
      },
    });
    mockSession.mockResolvedValue({
      user: { id: userId, email: `${userId}@agency.io`, name: "Social User" },
    });
    return userId;
  }

  it("returns sample preview without calling AI or faking Demo AI labels when no key is configured", async () => {
    await seedUser("no-key");

    const keysRes = await ApiKeysRoute.GET();
    const keysJson = await keysRes.json();
    expect(keysRes.status).toBe(200);
    expect(keysJson.hasSystemOpenAiKey).toBe(false);

    const req = new NextRequest("http://localhost/api/v1/social/preview", {
      method: "POST",
      body: JSON.stringify({
        business_name: "Test Roofing",
        business_category: "Roofing",
        prompt: "Spring roof inspection checklist",
      }),
    });
    const res = await PreviewRoute.POST(req);
    expect(res.status).toBe(200);
    const json = await res.json();

    expect(mockGenerateSocialPost).not.toHaveBeenCalled();
    expect(json.data.isAiConfigured).toBe(false);
    expect(json.data.previewMode).toBe("sample");
    expect(json.data.imageUrl).toBeUndefined();

    const html = renderToStaticMarkup(
      React.createElement(CampaignSetupForm, {
        provider: "facebook",
        initialHasSystemOpenAiKey: false,
        initialApiKeys: [],
      })
    );
    expect(html).toContain("Sample preview (AI not configured)");
    expect(html).toContain("/app/settings/api-keys");
    expect(html).toContain("Generate Sample Preview");
    expect(html).not.toContain("Demo AI");
    expect(html).not.toContain("Live AI Preview");
    expect(html).not.toContain("Preview AI Generation");
  });

  it("wires real generateSocialPost when user OpenAI key is configured and hides Sample notice", async () => {
    const userId = await seedUser("with-key");
    const rawKey = "sk-test-1234567890abcdef";
    const keyRec = await db.api_keys.create({
      data: {
        user_id: userId,
        provider: "openai",
        label: "Primary OpenAI",
        key_enc: encrypt(rawKey),
        key_last4: "cdef",
        status: "active",
      },
    });

    mockGenerateSocialPost.mockResolvedValueOnce({
      caption: "Real AI caption crafted by OpenAI",
      hashtags: ["#AIReal", "#Social"],
      imagePrompt: "Architectural shot",
      imageUrl: "https://cdn.example.com/ai-generated.png",
    });

    const req = new NextRequest("http://localhost/api/v1/social/preview", {
      method: "POST",
      body: JSON.stringify({
        business_name: "Lead Reach Studio",
        business_category: "Agency",
        prompt: "Launch announcement",
        openai_key_id: keyRec.id,
      }),
    });
    const res = await PreviewRoute.POST(req);
    expect(res.status).toBe(200);
    const json = await res.json();

    expect(mockGenerateSocialPost).toHaveBeenCalledTimes(1);
    expect(mockGenerateSocialPost.mock.calls[0][0].apiKey).toBe(rawKey);
    expect(json.data.isAiConfigured).toBe(true);
    expect(json.data.previewMode).toBe("ai");
    expect(json.data.caption).toBe("Real AI caption crafted by OpenAI");
    expect(json.data.imageUrl).toBe("https://cdn.example.com/ai-generated.png");

    // System key status boolean never leaks actual key text
    vi.stubEnv("OPENAI_API_KEY", "sk-system-secret-never-leak");
    const keysRes = await ApiKeysRoute.GET();
    const keysText = await keysRes.text();
    expect(keysText).toContain('"hasSystemOpenAiKey":true');
    expect(keysText).not.toContain("sk-system-secret-never-leak");

    const html = renderToStaticMarkup(
      React.createElement(CampaignSetupForm, {
        provider: "facebook",
        initialHasSystemOpenAiKey: false,
        initialApiKeys: [{ id: keyRec.id, label: "Primary OpenAI", key_last4: "cdef" }],
      })
    );
    expect(html).toContain("Generate Preview");
    expect(html).not.toContain("Sample preview (AI not configured)");
  });
});
