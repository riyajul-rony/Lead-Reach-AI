import { getConfig } from "@/server/config";
import { logger } from "@/server/logger";

export const GRAPH_API_VERSION = "v21.0";
export const GRAPH_BASE = `https://graph.facebook.com/${GRAPH_API_VERSION}`;

export const FACEBOOK_PAGE_SCOPES = [
  "pages_show_list",
  "pages_manage_posts",
  "pages_read_engagement",
] as const;

export const INSTAGRAM_PAGE_SCOPES = [
  "instagram_basic",
  "instagram_content_publish",
  "pages_show_list",
  "pages_read_engagement",
] as const;

export class MetaGraphApiError extends Error {
  readonly code?: number;
  readonly subcode?: number;
  readonly statusCode?: number;
  readonly isInvalidToken: boolean;

  constructor(
    message: string,
    opts?: {
      code?: number;
      subcode?: number;
      statusCode?: number;
    }
  ) {
    super(message);
    this.name = "MetaGraphApiError";
    this.code = opts?.code;
    this.subcode = opts?.subcode;
    this.statusCode = opts?.statusCode;
    this.isInvalidToken =
      opts?.code === 190 ||
      opts?.statusCode === 401 ||
      /error validating access token|invalid oauth access token|session has expired/i.test(
        message
      );
  }
}

export async function getMetaAppCredentials() {
  const [rawId, rawSecret] = await Promise.all([
    getConfig("META_APP_ID").catch(() => undefined),
    getConfig("META_APP_SECRET").catch(() => undefined),
  ]);
  const appId = (rawId || "").trim();
  const appSecret = (rawSecret || "").trim();
  return {
    appId,
    appSecret,
    configured: Boolean(appId && appSecret),
    requiredPermissions: [...FACEBOOK_PAGE_SCOPES],
  };
}

export function buildMetaOAuthDialogUrl(params: {
  appId: string;
  redirectUri: string;
  state: string;
  scopes: readonly string[];
}): string {
  const qs = new URLSearchParams({
    client_id: params.appId,
    redirect_uri: params.redirectUri,
    state: params.state,
    scope: params.scopes.join(","),
    response_type: "code",
  });
  return `https://www.facebook.com/${GRAPH_API_VERSION}/dialog/oauth?${qs.toString()}`;
}

export async function exchangeCodeForLongLivedMetaUserToken(params: {
  code: string;
  redirectUri: string;
  appId: string;
  appSecret: string;
}): Promise<{ accessToken: string; expiresInSeconds?: number }> {
  // 1. Exchange authorization code for short-lived user access token
  const shortUrl =
    `${GRAPH_BASE}/oauth/access_token?` +
    new URLSearchParams({
      client_id: params.appId,
      client_secret: params.appSecret,
      redirect_uri: params.redirectUri,
      code: params.code,
    });

  const shortRes = await fetch(shortUrl);
  const shortData = await shortRes.json().catch(() => ({}));
  if (!shortRes.ok || shortData.error || !shortData.access_token) {
    logger.error(
      { code: shortData.error?.code, status: shortRes.status },
      "Failed to exchange Meta OAuth code for short-lived token"
    );
    throw new MetaGraphApiError(
      shortData.error?.message || "Failed to exchange code with Facebook",
      {
        code: shortData.error?.code,
        subcode: shortData.error?.error_subcode,
        statusCode: shortRes.status,
      }
    );
  }

  // 2. Exchange short-lived user token for 60-day long-lived user token
  const longUrl =
    `${GRAPH_BASE}/oauth/access_token?` +
    new URLSearchParams({
      grant_type: "fb_exchange_token",
      client_id: params.appId,
      client_secret: params.appSecret,
      fb_exchange_token: String(shortData.access_token),
    });

  const longRes = await fetch(longUrl);
  const longData = await longRes.json().catch(() => ({}));
  if (!longRes.ok || longData.error || !longData.access_token) {
    logger.error(
      { code: longData.error?.code, status: longRes.status },
      "Failed to exchange short-lived Meta user token for long-lived token"
    );
    throw new MetaGraphApiError(
      longData.error?.message || "Failed to exchange for long-lived Facebook token",
      {
        code: longData.error?.code,
        subcode: longData.error?.error_subcode,
        statusCode: longRes.status,
      }
    );
  }

  return {
    accessToken: String(longData.access_token),
    expiresInSeconds:
      typeof longData.expires_in === "number" && longData.expires_in > 0
        ? longData.expires_in
        : undefined,
  };
}

/**
 * Inspect a Meta Page token via /debug_token.
 * Page access tokens obtained from a long-lived user token typically have expires_at = 0 (non-expiring).
 * Never fabricate an expiry date when expires_at === 0.
 */
export async function inspectMetaTokenExpiry(params: {
  inputToken: string;
  appId: string;
  appSecret: string;
}): Promise<{
  isValid: boolean;
  expiresAt: Date | null;
  expiresInSeconds?: number;
}> {
  const debugUrl =
    `${GRAPH_BASE}/debug_token?` +
    new URLSearchParams({
      input_token: params.inputToken,
      access_token: `${params.appId}|${params.appSecret}`,
    });

  const res = await fetch(debugUrl);
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.error || !json.data) {
    logger.warn(
      { code: json.error?.code, status: res.status },
      "Meta debug_token check failed"
    );
    return { isValid: true, expiresAt: null };
  }

  const info = json.data as {
    is_valid?: boolean;
    expires_at?: number;
  };

  if (info.is_valid === false) {
    return { isValid: false, expiresAt: null };
  }

  if (!info.expires_at || info.expires_at === 0) {
    return { isValid: true, expiresAt: null };
  }

  const expiresAt = new Date(info.expires_at * 1000);
  const remainingSec = Math.max(0, info.expires_at - Math.floor(Date.now() / 1000));
  return {
    isValid: true,
    expiresAt,
    expiresInSeconds: remainingSec,
  };
}
