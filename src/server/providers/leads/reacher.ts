import { getConfig, setEncryptedConfig } from "@/server/config";
import { logger } from "@/server/logger";

export type NormalizedVerificationStatus = "verified" | "catch_all" | "invalid" | "unknown";
export type MappedDbEmailStatus = "valid" | "risky" | "invalid" | "unknown";

export const DEFAULT_REACHER_BASE_URL = "http://172.17.0.1:8080";
export const DEFAULT_REACHER_FROM_EMAIL = "support@cerkitlabs.tech";
export const DEFAULT_REACHER_HELLO_NAME = "cerkitlabs.tech";

export interface ReacherAdminConfig {
  baseUrl: string;
  secretConfigured: boolean;
  maskedSecret: string | null;
  enabled: boolean;
  fromEmail: string;
  helloName: string;
  creditsPerVerification: number;
  hasEnvUrlFallback: boolean;
  hasEnvSecretFallback: boolean;
}

export interface ReacherVerifyResponse {
  email: string;
  isReachable: string;
  verificationStatus: NormalizedVerificationStatus;
  dbEmailStatus: MappedDbEmailStatus;
  isCatchAll?: boolean;
  isDisposable?: boolean;
  canConnectSmtp?: boolean;
  error?: string;
}

export interface ReacherConnectionTestResult {
  ok: boolean;
  reachable: boolean;
  canConnectSmtp?: boolean;
  isReachableSample?: string;
  latencyMs?: number;
  error?: string;
}

function maskSecret(val?: string | null): string | null {
  if (!val || !val.trim()) return null;
  const clean = val.trim();
  if (clean.length <= 4) return "••••";
  return `••••${clean.slice(-4)}`;
}

export function normalizeReacherBaseUrl(rawUrl?: string | null): string {
  const cleaned = typeof rawUrl === "string" ? rawUrl.trim().replace(/\/+$/, "") : "";
  return cleaned || DEFAULT_REACHER_BASE_URL;
}

/**
 * Loads self-hosted Reacher runtime settings (ENV > encrypted system_settings > defaults).
 */
export async function getReacherSettings(): Promise<{
  baseUrl: string;
  apiSecret: string | null;
  enabled: boolean;
  fromEmail: string;
  helloName: string;
  creditsPerVerification: number;
  hasEnvUrlFallback: boolean;
  hasEnvSecretFallback: boolean;
}> {
  const [rawUrl, rawSecret, rawEnabled, rawFrom, rawHello, rawCredits] = await Promise.all([
    getConfig("REACHER_BASE_URL"),
    getConfig("REACHER_API_SECRET"),
    getConfig("REACHER_ENABLED"),
    getConfig("REACHER_FROM_EMAIL"),
    getConfig("REACHER_HELLO_NAME"),
    getConfig("REACHER_CREDITS_PER_VERIFICATION"),
  ]);

  const baseUrl = normalizeReacherBaseUrl(rawUrl);
  const apiSecret = rawSecret && rawSecret.trim().length > 0 ? rawSecret.trim() : null;
  const enabled =
    rawEnabled !== undefined && rawEnabled !== ""
      ? rawEnabled.toLowerCase().trim() !== "false" && rawEnabled.trim() !== "0"
      : true;
  const fromEmail =
    rawFrom && rawFrom.trim().includes("@") ? rawFrom.trim() : DEFAULT_REACHER_FROM_EMAIL;
  const helloName = rawHello && rawHello.trim().length > 0 ? rawHello.trim() : DEFAULT_REACHER_HELLO_NAME;
  const parsedCredits = Number(rawCredits);
  const creditsPerVerification =
    Number.isFinite(parsedCredits) && parsedCredits >= 0 ? Math.floor(parsedCredits) : 0;

  return {
    baseUrl,
    apiSecret,
    enabled,
    fromEmail,
    helloName,
    creditsPerVerification,
    hasEnvUrlFallback: Boolean(process.env.REACHER_BASE_URL?.trim()),
    hasEnvSecretFallback: Boolean(process.env.REACHER_API_SECRET?.trim()),
  };
}

/**
 * Returns admin-safe Reacher settings (never exposing plaintext x-reacher-secret).
 */
export async function getReacherAdminConfig(): Promise<ReacherAdminConfig> {
  const settings = await getReacherSettings();
  return {
    baseUrl: settings.baseUrl,
    secretConfigured: Boolean(settings.apiSecret),
    maskedSecret: maskSecret(settings.apiSecret),
    enabled: settings.enabled,
    fromEmail: settings.fromEmail,
    helloName: settings.helloName,
    creditsPerVerification: settings.creditsPerVerification,
    hasEnvUrlFallback: settings.hasEnvUrlFallback,
    hasEnvSecretFallback: settings.hasEnvSecretFallback,
  };
}

/**
 * Persists Reacher settings into encrypted system_settings.
 */
export async function saveReacherAdminConfig(input: {
  baseUrl?: string;
  apiSecret?: string;
  clearSecret?: boolean;
  enabled?: boolean;
  fromEmail?: string;
  helloName?: string;
  creditsPerVerification?: number;
}): Promise<ReacherAdminConfig> {
  if (input.baseUrl !== undefined) {
    const normalized = normalizeReacherBaseUrl(input.baseUrl);
    await setEncryptedConfig("REACHER_BASE_URL", normalized);
  }
  if (input.clearSecret) {
    await setEncryptedConfig("REACHER_API_SECRET", "");
  } else if (input.apiSecret !== undefined) {
    const clean = input.apiSecret.trim();
    if (clean && !clean.startsWith("••••")) {
      await setEncryptedConfig("REACHER_API_SECRET", clean);
    }
  }
  if (input.enabled !== undefined) {
    await setEncryptedConfig("REACHER_ENABLED", input.enabled ? "true" : "false");
  }
  if (input.fromEmail !== undefined && input.fromEmail.trim().includes("@")) {
    await setEncryptedConfig("REACHER_FROM_EMAIL", input.fromEmail.trim());
  }
  if (input.helloName !== undefined && input.helloName.trim()) {
    await setEncryptedConfig("REACHER_HELLO_NAME", input.helloName.trim());
  }
  if (input.creditsPerVerification !== undefined) {
    const val = Math.max(0, Math.floor(Number(input.creditsPerVerification) || 0));
    await setEncryptedConfig("REACHER_CREDITS_PER_VERIFICATION", String(val));
  }

  return getReacherAdminConfig();
}

/**
 * Maps Reacher `/v0/check_email` response (`is_reachable`, `smtp.is_catch_all`, `misc.is_disposable`)
 * to normalized verification status and Prisma `EmailStatus`.
 */
export function normalizeReacherResult(payload: any): {
  isReachable: string;
  verificationStatus: NormalizedVerificationStatus;
  dbEmailStatus: MappedDbEmailStatus;
  isCatchAll?: boolean;
  isDisposable?: boolean;
  canConnectSmtp?: boolean;
} {
  const isReachable = String(payload?.is_reachable || "unknown").toLowerCase().trim();
  const isCatchAll =
    typeof payload?.smtp?.is_catch_all === "boolean" ? payload.smtp.is_catch_all : undefined;
  const isDisposable =
    typeof payload?.misc?.is_disposable === "boolean" ? payload.misc.is_disposable : undefined;
  const canConnectSmtp =
    typeof payload?.smtp?.can_connect_smtp === "boolean"
      ? payload.smtp.can_connect_smtp
      : undefined;

  if (isReachable === "invalid" || isDisposable === true) {
    return {
      isReachable,
      verificationStatus: "invalid",
      dbEmailStatus: "invalid",
      isCatchAll,
      isDisposable,
      canConnectSmtp,
    };
  }

  if (isReachable === "risky" || isCatchAll === true) {
    return {
      isReachable,
      verificationStatus: "catch_all",
      dbEmailStatus: "risky",
      isCatchAll,
      isDisposable,
      canConnectSmtp,
    };
  }

  if (isReachable === "safe") {
    return {
      isReachable,
      verificationStatus: "verified",
      dbEmailStatus: "valid",
      isCatchAll,
      isDisposable,
      canConnectSmtp,
    };
  }

  return {
    isReachable,
    verificationStatus: "unknown",
    dbEmailStatus: "unknown",
    isCatchAll,
    isDisposable,
    canConnectSmtp,
  };
}

/**
 * Tests connectivity and Port 25 SMTP reachability against the self-hosted Reacher instance.
 */
export async function testReacherConnection(overrides?: {
  baseUrl?: string;
  apiSecret?: string;
  fromEmail?: string;
  helloName?: string;
  testEmail?: string;
}): Promise<ReacherConnectionTestResult> {
  const settings = await getReacherSettings();
  const baseUrl = normalizeReacherBaseUrl(overrides?.baseUrl || settings.baseUrl);
  const candidateSecret =
    overrides?.apiSecret &&
    overrides.apiSecret.trim().length > 0 &&
    !overrides.apiSecret.trim().startsWith("••••")
      ? overrides.apiSecret.trim()
      : settings.apiSecret;
  const fromEmail = overrides?.fromEmail?.trim() || settings.fromEmail;
  const helloName = overrides?.helloName?.trim() || settings.helloName;
  const testEmail = overrides?.testEmail?.trim() || "support@gmail.com";

  const start = Date.now();
  try {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (candidateSecret) {
      headers["x-reacher-secret"] = candidateSecret;
    }

    const res = await fetch(`${baseUrl}/v0/check_email`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        to_email: testEmail,
        from_email: fromEmail,
        hello_name: helloName,
      }),
      signal: AbortSignal.timeout(20000),
    });

    const latencyMs = Date.now() - start;
    const data = await res.json().catch(() => null);

    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        return {
          ok: false,
          reachable: true,
          latencyMs,
          error: "Reacher rejected the x-reacher-secret header (Unauthorized/Forbidden).",
        };
      }
      return {
        ok: false,
        reachable: true,
        latencyMs,
        error:
          (data && (data.error || data.message)) ||
          `Reacher returned HTTP ${res.status}.`,
      };
    }

    const canConnectSmtp =
      typeof data?.smtp?.can_connect_smtp === "boolean"
        ? data.smtp.can_connect_smtp
        : undefined;

    return {
      ok: true,
      reachable: true,
      canConnectSmtp,
      isReachableSample: typeof data?.is_reachable === "string" ? data.is_reachable : undefined,
      latencyMs,
    };
  } catch (err: any) {
    logger.warn({ err: err?.message, baseUrl }, "[Reacher] Connection test failed");
    return {
      ok: false,
      reachable: false,
      error:
        err?.name === "TimeoutError"
          ? `Reacher connection timed out at ${baseUrl}.`
          : `Could not reach Reacher service at ${baseUrl}. Ensure the Docker container is running.`,
    };
  }
}

/**
 * Verifies a single email address against self-hosted Reacher `POST /v0/check_email`
 * with a 20-second timeout per email.
 */
export async function verifySingleEmailReacher(
  email: string,
  config: {
    baseUrl: string;
    apiSecret: string | null;
    fromEmail: string;
    helloName: string;
  },
  timeoutMs = 20000
): Promise<ReacherVerifyResponse> {
  const cleanEmail = email.trim().toLowerCase();
  const endpoint = `${normalizeReacherBaseUrl(config.baseUrl)}/v0/check_email`;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (config.apiSecret) {
    headers["x-reacher-secret"] = config.apiSecret;
  }

  const maxAttempts = 2;
  let lastError = "Reacher verification failed";

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify({
          to_email: cleanEmail,
          from_email: config.fromEmail,
          hello_name: config.helloName,
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });

      const data = await res.json().catch(() => null);

      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          const authErr: any = new Error(
            "Reacher authentication failed (invalid x-reacher-secret)."
          );
          authErr.fatalProviderError = true;
          throw authErr;
        }
        const msg =
          (data && (data.error || data.message)) ||
          `Reacher API returned HTTP ${res.status}`;
        if ((res.status === 429 || res.status >= 500) && attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, 500 * attempt));
          lastError = msg;
          continue;
        }
        return {
          email: cleanEmail,
          isReachable: "unknown",
          verificationStatus: "unknown",
          dbEmailStatus: "unknown",
          error: msg,
        };
      }

      const normalized = normalizeReacherResult(data);
      if (normalized.canConnectSmtp === false) {
        logger.warn(
          { email: cleanEmail, baseUrl: config.baseUrl },
          "[Reacher] Outbound SMTP Port 25 appears blocked (smtp.can_connect_smtp=false)"
        );
      }

      return {
        email: cleanEmail,
        isReachable: normalized.isReachable,
        verificationStatus: normalized.verificationStatus,
        dbEmailStatus: normalized.dbEmailStatus,
        isCatchAll: normalized.isCatchAll,
        isDisposable: normalized.isDisposable,
        canConnectSmtp: normalized.canConnectSmtp,
      };
    } catch (err: any) {
      if (err?.fatalProviderError) throw err;
      const isConnRefused =
        err?.cause?.code === "ECONNREFUSED" ||
        String(err?.message || "").toLowerCase().includes("econnrefused");
      if (isConnRefused) {
        const offlineErr: any = new Error(
          `Reacher verification service is unreachable at ${config.baseUrl}.`
        );
        offlineErr.fatalProviderError = true;
        throw offlineErr;
      }

      lastError =
        err?.name === "TimeoutError"
          ? "Reacher verification timed out (20s)"
          : err?.message || "Network error contacting Reacher";
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 500 * attempt));
      }
    }
  }

  return {
    email: cleanEmail,
    isReachable: "unknown",
    verificationStatus: "unknown",
    dbEmailStatus: "unknown",
    error: lastError,
  };
}

/**
 * Verifies a batch of emails with IP-safe low concurrency (2–3 concurrent requests)
 * and a 20-second per-email timeout so VPS IP reputation is protected.
 */
export async function verifyEmailsBatch(
  emails: string[],
  options: {
    baseUrl?: string;
    apiSecret?: string | null;
    fromEmail?: string;
    helloName?: string;
    concurrency?: number;
    timeoutMs?: number;
  } = {}
): Promise<{
  results: Map<string, ReacherVerifyResponse>;
  port25Warning: boolean;
}> {
  const settings = await getReacherSettings();
  if (!settings.enabled && !options.baseUrl) {
    throw new Error("Email verification is currently disabled by an administrator.");
  }

  const config = {
    baseUrl: normalizeReacherBaseUrl(options.baseUrl || settings.baseUrl),
    apiSecret: options.apiSecret !== undefined ? options.apiSecret : settings.apiSecret,
    fromEmail: options.fromEmail?.trim() || settings.fromEmail,
    helloName: options.helloName?.trim() || settings.helloName,
  };

  const uniqueEmails = Array.from(
    new Set(
      emails
        .map((e) => (typeof e === "string" ? e.trim().toLowerCase() : ""))
        .filter((e) => e.includes("@"))
    )
  );

  const results = new Map<string, ReacherVerifyResponse>();
  if (uniqueEmails.length === 0) {
    return { results, port25Warning: false };
  }

  // IP-safe low concurrency (default 2, max 3)
  const concurrency = Math.min(3, Math.max(1, options.concurrency ?? 2));
  const timeoutMs = options.timeoutMs ?? 20000;
  let port25Warning = false;

  for (let i = 0; i < uniqueEmails.length; i += concurrency) {
    const chunk = uniqueEmails.slice(i, i + concurrency);
    const chunkResults = await Promise.all(
      chunk.map((email) => verifySingleEmailReacher(email, config, timeoutMs))
    );

    for (const r of chunkResults) {
      results.set(r.email, r);
      if (r.canConnectSmtp === false) {
        port25Warning = true;
      }
    }

    if (i + concurrency < uniqueEmails.length) {
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  return { results, port25Warning };
}
