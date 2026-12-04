import type { Instrumentation } from "next";
import { extractErrorDigest, sanitizeRequestPathForLog } from "@/lib/error-recovery";

export function register() {
  // No-op startup hook; server request errors are handled by onRequestError below.
}

/**
 * Logs unexpected Next.js server errors with their digest and safe routing metadata only.
 * Never logs query strings, cookies, headers, tokens, emails, or request bodies.
 */
export const onRequestError: Instrumentation.onRequestError = async (
  err,
  request,
  context
) => {
  const payload = {
    digest: extractErrorDigest(err) ?? "unknown",
    path: sanitizeRequestPathForLog(request?.path),
    method: request?.method || "GET",
    routePath: context?.routePath || "unknown",
    routeType: context?.routeType || "render",
  };

  if (process.env.NEXT_RUNTIME === "edge") {
    console.error("[Next.js Server Error]", JSON.stringify(payload));
    return;
  }

  const { logger } = await import("@/server/logger");
  logger.error(payload, "Unhandled Next.js server error");
};
