import { db } from "@/server/db";
import { decrypt } from "@/server/crypto";
import { MetaGraphApiError } from "./meta-oauth";

export class SocialReconnectRequiredError extends Error {
  readonly accountId: string;
  readonly code?: number;

  constructor(accountId: string, message: string, code?: number) {
    super(message);
    this.name = "SocialReconnectRequiredError";
    this.accountId = accountId;
    this.code = code;
  }
}

export function maskSocialToken(
  tokenLast4?: string | null,
  hasEncryptedToken?: boolean
): string | null {
  if (tokenLast4 && tokenLast4.length > 0) {
    return `••••${tokenLast4}`;
  }
  if (hasEncryptedToken) {
    return "Encrypted (AES-256)";
  }
  return null;
}

export async function markSocialAccountNeedsReconnect(
  accountId: string,
  reason: string
): Promise<void> {
  const safeReason = reason.slice(0, 500);
  await db.social_accounts
    .update({
      where: { id: accountId },
      data: {
        status: "needs_reconnect",
        last_error: safeReason,
        updated_at: new Date(),
      },
    })
    .catch(() => {});
}

export async function ensureValidSocialToken(account: {
  id: string;
  provider: string;
  status?: string | null;
  access_token_enc?: string | null;
  refresh_token_enc?: string | null;
  token_expires_at?: Date | string | null;
}): Promise<{ token: string; refreshToken?: string }> {
  const isDevOrTest =
    process.env.NODE_ENV === "development" || process.env.NODE_ENV === "test";

  if (account.status === "needs_reconnect") {
    throw new SocialReconnectRequiredError(
      account.id,
      "Social account requires reconnection. Please re-authorize via Official OAuth."
    );
  }

  let token = "";
  if (account.access_token_enc) {
    try {
      token = decrypt(account.access_token_enc);
    } catch {
      if (!isDevOrTest) {
        const msg =
          "Failed to decrypt social account token. Please reconnect your social account.";
        await markSocialAccountNeedsReconnect(account.id, msg);
        throw new SocialReconnectRequiredError(account.id, msg);
      }
      token = "mock_access_token";
    }
  } else if (isDevOrTest) {
    token = "mock_access_token";
  }

  const isPlaceholderMockToken =
    !token ||
    token === "mock_token_dev" ||
    token === "mock_dev_token" ||
    token === "mock_access_token" ||
    /^token_\d+$/.test(token);

  if (!isDevOrTest && isPlaceholderMockToken) {
    const msg =
      "Social account is missing a valid access token. Please reconnect via Official OAuth.";
    await markSocialAccountNeedsReconnect(account.id, msg);
    throw new SocialReconnectRequiredError(account.id, msg);
  }

  // Only enforce expiry when token_expires_at is explicitly non-null (never fabricate expiry for non-expiring Page tokens)
  if (account.token_expires_at) {
    const expMs = new Date(account.token_expires_at).getTime();
    if (!Number.isNaN(expMs) && expMs <= Date.now()) {
      const msg =
        "Social access token has expired. Please reconnect your account to continue publishing.";
      await markSocialAccountNeedsReconnect(account.id, msg);
      throw new SocialReconnectRequiredError(account.id, msg, 190);
    }
  }

  let refreshToken: string | undefined;
  if (account.refresh_token_enc) {
    try {
      refreshToken = decrypt(account.refresh_token_enc);
    } catch {
      refreshToken = undefined;
    }
  }

  return { token, refreshToken };
}

/**
 * Inspects a publish error and marks the account `needs_reconnect` on Graph error 190 / 401
 * without silently retrying invalid tokens.
 */
export async function handleSocialPublishError(
  accountId: string,
  err: unknown
): Promise<boolean> {
  if (err instanceof MetaGraphApiError && err.isInvalidToken) {
    const codeLabel = err.code ? `Graph error ${err.code}` : "Invalid token";
    const msg = err.message
      ? `Meta ${codeLabel}: ${err.message}`
      : `Meta access token invalid or expired (${codeLabel}). Please reconnect.`;
    await markSocialAccountNeedsReconnect(accountId, msg);
    return true;
  }

  const msg = err instanceof Error ? err.message : String(err || "");
  if (/error validating access token|invalid oauth access token|\(#190\)/i.test(msg)) {
    await markSocialAccountNeedsReconnect(
      accountId,
      msg || "Access token invalid or expired. Please reconnect."
    );
    return true;
  }

  return false;
}
