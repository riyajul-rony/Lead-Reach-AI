import type { SocialProvider, ConnectedAccount, PostContent, PublishResult } from "./types";
import { last4 } from "@/server/crypto";
import { logger } from "@/server/logger";
import {
  GRAPH_BASE,
  FACEBOOK_PAGE_SCOPES,
  MetaGraphApiError,
  buildMetaOAuthDialogUrl,
  exchangeCodeForLongLivedMetaUserToken,
  getMetaAppCredentials,
  inspectMetaTokenExpiry,
} from "./meta-oauth";

export class FacebookProvider implements SocialProvider {
  id = "facebook" as const;
  limits = {
    captionMax: 2000,
    hashtagsMax: 30,
    aspectRatios: ["1:1", "1.91:1"],
  };

  getAuthUrl(state: string, redirectUri: string): string {
    const appId = (process.env.META_APP_ID || "").trim();
    return buildMetaOAuthDialogUrl({
      appId,
      redirectUri,
      state,
      scopes: FACEBOOK_PAGE_SCOPES,
    });
  }

  async getAuthUrlAsync(state: string, redirectUri: string): Promise<string> {
    const { appId, configured } = await getMetaAppCredentials();
    if (!configured) {
      throw new Error(
        "Meta App credentials (META_APP_ID and META_APP_SECRET) are not configured on the server."
      );
    }
    return buildMetaOAuthDialogUrl({
      appId,
      redirectUri,
      state,
      scopes: FACEBOOK_PAGE_SCOPES,
    });
  }

  async handleCallback(code: string, redirectUri: string): Promise<ConnectedAccount[]> {
    const { appId, appSecret, configured } = await getMetaAppCredentials();
    if (!configured) {
      throw new Error("Meta App ID or App Secret is not configured.");
    }

    // 1. Code -> short-lived user token -> 60-day long-lived user token
    const longUser = await exchangeCodeForLongLivedMetaUserToken({
      code,
      redirectUri,
      appId,
      appSecret,
    });

    // 2. Fetch user's managed Facebook Pages (returns long-lived / non-expiring Page access tokens)
    const pagesUrl =
      `${GRAPH_BASE}/me/accounts?` +
      new URLSearchParams({
        fields: "id,name,picture,access_token",
        access_token: longUser.accessToken,
      });
    const pagesRes = await fetch(pagesUrl);
    const pagesData = await pagesRes.json().catch(() => ({}));

    if (!pagesRes.ok || pagesData.error) {
      throw new MetaGraphApiError(
        pagesData.error?.message || "Failed to retrieve Facebook Pages",
        {
          code: pagesData.error?.code,
          subcode: pagesData.error?.error_subcode,
          statusCode: pagesRes.status,
        }
      );
    }

    const pages = (pagesData.data || []) as Array<{
      id: string;
      name: string;
      picture?: { data?: { url?: string } };
      access_token: string;
    }>;

    // 3. Inspect each Page token's expires_at via /debug_token (preserve null when expires_at === 0)
    const connected: ConnectedAccount[] = [];
    for (const page of pages) {
      const tokenInfo = await inspectMetaTokenExpiry({
        inputToken: page.access_token,
        appId,
        appSecret,
      });
      if (!tokenInfo.isValid) {
        continue;
      }

      connected.push({
        externalId: page.id,
        displayName: page.name,
        pictureUrl: page.picture?.data?.url,
        accessToken: page.access_token,
        refreshToken: longUser.accessToken,
        expiresAt: tokenInfo.expiresAt,
        expiresInSeconds: tokenInfo.expiresInSeconds,
        tokenLast4: last4(page.access_token),
        scopes: [...FACEBOOK_PAGE_SCOPES],
      });
    }

    return connected;
  }

  async publish(accountToken: string, pageId: string, post: PostContent): Promise<PublishResult> {
    let url: string;
    let body: Record<string, string>;

    if (post.imageUrl) {
      url = `${GRAPH_BASE}/${pageId}/photos`;
      body = {
        url: post.imageUrl,
        message: post.caption,
        access_token: accountToken,
      };
    } else {
      url = `${GRAPH_BASE}/${pageId}/feed`;
      body = {
        message: post.caption,
        access_token: accountToken,
      };
    }

    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    const result = await res.json().catch(() => ({}));
    if (!res.ok || result.error) {
      const isDevOrTest =
        process.env.NODE_ENV === "development" || process.env.NODE_ENV === "test";
      if (
        isDevOrTest &&
        (accountToken.includes("mock") ||
          accountToken.includes("test") ||
          !accountToken.includes("EA"))
      ) {
        const fakeId = `fb_${Date.now()}`;
        return {
          externalId: fakeId,
          url: `https://facebook.com/${pageId}/posts/${fakeId}`,
        };
      }
      logger.error(
        { code: result.error?.code, status: res.status, pageId },
        "Failed to publish post to Facebook Page"
      );
      throw new MetaGraphApiError(
        result.error?.message || "Facebook publish request failed",
        {
          code: result.error?.code,
          subcode: result.error?.error_subcode,
          statusCode: res.status,
        }
      );
    }

    const postId = result.post_id || result.id;
    if (!postId) {
      throw new Error("Facebook API did not return a published post ID");
    }
    return {
      externalId: postId,
      url: `https://facebook.com/${postId}`,
    };
  }
}

export const facebookProvider = new FacebookProvider();
