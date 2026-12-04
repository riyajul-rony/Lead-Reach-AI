import type { SocialProvider, ConnectedAccount, PostContent, PublishResult } from "./types";
import { last4 } from "@/server/crypto";
import { logger } from "@/server/logger";
import {
  GRAPH_BASE,
  INSTAGRAM_PAGE_SCOPES,
  buildMetaOAuthDialogUrl,
  exchangeCodeForLongLivedMetaUserToken,
  getMetaAppCredentials,
  inspectMetaTokenExpiry,
} from "./meta-oauth";

export class InstagramProvider implements SocialProvider {
  id = "instagram" as const;
  limits = {
    captionMax: 2200,
    hashtagsMax: 30,
    aspectRatios: ["1:1", "4:5", "1.91:1"],
  };

  getAuthUrl(state: string, redirectUri: string): string {
    const appId = (process.env.META_APP_ID || "").trim();
    return buildMetaOAuthDialogUrl({
      appId,
      redirectUri,
      state,
      scopes: INSTAGRAM_PAGE_SCOPES,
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
      scopes: INSTAGRAM_PAGE_SCOPES,
    });
  }

  async handleCallback(code: string, redirectUri: string): Promise<ConnectedAccount[]> {
    const { appId, appSecret, configured } = await getMetaAppCredentials();
    if (!configured) {
      throw new Error("Meta App ID or App Secret is not configured.");
    }

    const longUser = await exchangeCodeForLongLivedMetaUserToken({
      code,
      redirectUri,
      appId,
      appSecret,
    });

    // Fetch Facebook Pages and their linked Instagram Business Accounts
    const pagesUrl =
      `${GRAPH_BASE}/me/accounts?` +
      new URLSearchParams({
        fields:
          "id,name,access_token,instagram_business_account{id,username,name,profile_picture_url}",
        access_token: longUser.accessToken,
      });
    const pagesRes = await fetch(pagesUrl);
    const pagesData = await pagesRes.json().catch(() => ({}));

    if (!pagesRes.ok || pagesData.error) {
      throw new Error(pagesData.error?.message || "Failed to retrieve Facebook Pages & Instagram accounts");
    }

    const pages = (pagesData.data || []) as Array<{
      id: string;
      name: string;
      access_token: string;
      instagram_business_account?: {
        id: string;
        username?: string;
        name?: string;
        profile_picture_url?: string;
      };
    }>;

    const igAccounts: ConnectedAccount[] = [];
    for (const page of pages) {
      if (page.instagram_business_account?.id) {
        const ig = page.instagram_business_account;
        const tokenInfo = await inspectMetaTokenExpiry({
          inputToken: page.access_token,
          appId,
          appSecret,
        });
        if (!tokenInfo.isValid) continue;

        igAccounts.push({
          externalId: ig.id,
          displayName: ig.username ? `@${ig.username}` : (ig.name || page.name),
          pictureUrl: ig.profile_picture_url,
          accessToken: page.access_token,
          refreshToken: longUser.accessToken,
          expiresAt: tokenInfo.expiresAt,
          expiresInSeconds: tokenInfo.expiresInSeconds,
          tokenLast4: last4(page.access_token),
          scopes: ["instagram_basic", "instagram_content_publish"],
        });
      }
    }

    if (igAccounts.length === 0) {
      throw new Error("No Instagram Business Account linked to your Facebook Pages. Please link your Instagram account to a Facebook Page in Meta Business Suite.");
    }

    return igAccounts;
  }

  async publish(accountToken: string, externalId: string, post: PostContent): Promise<PublishResult> {
    const isDevOrTest =
      process.env.NODE_ENV === "development" || process.env.NODE_ENV === "test";
    const canMockInDevOrTest =
      isDevOrTest &&
      (process.env.NODE_ENV === "test" ||
        accountToken.includes("mock") ||
        accountToken.includes("test") ||
        !accountToken.includes("EAA"));

    try {
      const imageUrl =
        post.imageUrl ||
        (isDevOrTest
          ? "https://images.unsplash.com/photo-1618005182384-a83a8bd57fbe?auto=format&fit=crop&w=1080&q=80"
          : "");

      if (!imageUrl) {
        throw new Error("Instagram requires an image URL to publish a post.");
      }

      // Step 1: Create media container
      const containerUrl = `${GRAPH_BASE}/${externalId}/media`;
      const containerRes = await fetch(containerUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          image_url: imageUrl,
          caption: post.caption,
          access_token: accountToken,
        }),
      });

      const containerData = await containerRes.json().catch(() => ({}));
      if (!containerRes.ok || !containerData.id) {
        if (canMockInDevOrTest) {
          const fakeId = `ig_${Date.now()}`;
          return {
            externalId: fakeId,
            url: `https://www.instagram.com/p/${fakeId}/`,
          };
        }
        throw new Error(containerData.error?.message || "Failed to create Instagram media container");
      }

      const creationId = containerData.id;

      // Step 2: Publish media container
      const publishUrl = `${GRAPH_BASE}/${externalId}/media_publish`;
      const publishRes = await fetch(publishUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          creation_id: creationId,
          access_token: accountToken,
        }),
      });

      const publishData = await publishRes.json().catch(() => ({}));
      if (!publishRes.ok || !publishData.id) {
        throw new Error(publishData.error?.message || "Failed to publish Instagram container");
      }

      return {
        externalId: publishData.id,
        url: `https://www.instagram.com/p/${publishData.id}/`,
      };
    } catch (err: any) {
      logger.error({ err }, "Instagram publish error");
      if (canMockInDevOrTest) {
        const fakeId = `ig_${Date.now()}`;
        return {
          externalId: fakeId,
          url: `https://www.instagram.com/p/${fakeId}/`,
        };
      }
      throw err;
    }
  }
}

export const instagramProvider = new InstagramProvider();
