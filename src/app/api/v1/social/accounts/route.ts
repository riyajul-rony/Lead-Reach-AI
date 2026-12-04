import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import { db, scoped } from "@/server/db";
import { encrypt, last4 } from "@/server/crypto";
import { assertLimit } from "@/server/billing/limits";
import { getAppUrl, getConfig } from "@/server/config";
import { FACEBOOK_PAGE_SCOPES, getMetaAppCredentials } from "@/server/providers/social/meta-oauth";
import { maskSocialToken } from "@/server/providers/social/token-service";

export async function GET() {
  const session = await getSessionUser();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const [rawAccounts, metaCreds, linkedinClientId, linkedinClientSecret, appUrl] =
    await Promise.all([
      db.social_accounts.findMany({
        where: scoped(session.user.id),
      }),
      getMetaAppCredentials(),
      getConfig("LINKEDIN_CLIENT_ID").catch(() => undefined),
      getConfig("LINKEDIN_CLIENT_SECRET").catch(() => undefined),
      getAppUrl().catch(() => "http://localhost:3000"),
    ]);

  const safeAccounts = (rawAccounts || []).map((acc: any) => ({
    id: acc.id,
    provider: acc.provider,
    external_id: acc.external_id,
    display_name: acc.display_name,
    picture_url: acc.picture_url,
    status: acc.status || "active",
    last_error: acc.last_error || null,
    token_expires_at: acc.token_expires_at || null,
    token_last4: acc.token_last4 || null,
    token_masked: maskSocialToken(acc.token_last4, Boolean(acc.access_token_enc)),
    scopes: acc.scopes || [],
    created_at: acc.created_at,
  }));

  const baseAppUrl = appUrl.replace(/\/$/, "");

  return NextResponse.json({
    data: safeAccounts,
    config: {
      metaConfigured: metaCreds.configured,
      linkedinConfigured: Boolean(linkedinClientId?.trim() && linkedinClientSecret?.trim()),
      facebookRedirectUri: `${baseAppUrl}/api/v1/social/oauth/facebook`,
      instagramRedirectUri: `${baseAppUrl}/api/v1/social/oauth/instagram`,
      requiredPermissions: [...FACEBOOK_PAGE_SCOPES],
    },
  });
}

export async function POST(req: NextRequest) {
  const session = await getSessionUser();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const { provider, external_id, display_name, access_token, picture_url } = body;

  if (!provider || !["facebook", "instagram", "linkedin"].includes(provider)) {
    return NextResponse.json({ error: "Invalid provider. Must be facebook, instagram, or linkedin." }, { status: 400 });
  }

  if (!external_id || !display_name) {
    return NextResponse.json({ error: "External ID (Page ID / Account ID) and Display Name are required." }, { status: 400 });
  }

  // Check limits if adding a brand new social account
  const existing = await db.social_accounts.findFirst({
    where: {
      user_id: session.user.id,
      provider: provider as any,
      external_id: String(external_id).trim(),
    },
  });

  if (!existing) {
    try {
      await assertLimit(session.user.id, "max_social_accounts", 1);
    } catch (err: any) {
      return NextResponse.json({ error: err.message }, { status: 429 });
    }
  }

  const isDevOrTest =
    process.env.NODE_ENV === "development" || process.env.NODE_ENV === "test";
  const rawToken = typeof access_token === "string" ? access_token.trim() : "";

  if (
    !isDevOrTest &&
    (!rawToken ||
      rawToken === "mock_token_dev" ||
      rawToken === "mock_dev_token" ||
      rawToken === "mock_access_token")
  ) {
    return NextResponse.json(
      { error: "A valid Access Token is required. Please connect via Official OAuth or enter a valid token." },
      { status: 400 }
    );
  }

  const cleanToken = rawToken || `token_${Date.now()}`;
  const tokenLast4 = last4(cleanToken);
  const encryptedToken = encrypt(cleanToken);

  const saved = await db.social_accounts.upsert({
    where: {
      user_id_provider_external_id: {
        user_id: session.user.id,
        provider: provider as any,
        external_id: String(external_id).trim(),
      },
    },
    create: {
      user_id: session.user.id,
      provider: provider as any,
      external_id: String(external_id).trim(),
      display_name: String(display_name).trim(),
      picture_url: picture_url || null,
      access_token_enc: encryptedToken,
      token_last4: tokenLast4,
      scopes: ["publish_posts"],
      status: "active",
      last_error: null,
    },
    update: {
      display_name: String(display_name).trim(),
      picture_url: picture_url || null,
      access_token_enc: encryptedToken,
      token_last4: tokenLast4,
      status: "active",
      last_error: null,
      updated_at: new Date(),
    },
  });

  return NextResponse.json({
    data: {
      id: saved.id,
      provider: saved.provider,
      external_id: saved.external_id,
      display_name: saved.display_name,
      status: saved.status,
      token_last4: tokenLast4,
      token_masked: maskSocialToken(tokenLast4, true),
    },
  });
}
