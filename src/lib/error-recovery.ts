export interface BoundaryRetryInput {
  retry?: (() => void) | null;
  reset?: (() => void) | null;
  routerRefresh?: (() => void) | null;
}

/**
 * Triggers a genuine Next.js 16 error boundary recovery:
 * prefers the framework-provided `retry()` prop (which re-fetches Server Components),
 * and falls back to `routerRefresh()` + `reset()` when only `reset` is supplied.
 */
export function executeBoundaryRetry({
  retry,
  reset,
  routerRefresh,
}: BoundaryRetryInput): "retry" | "refresh_and_reset" | "reload" {
  if (typeof retry === "function") {
    retry();
    return "retry";
  }

  if (typeof routerRefresh === "function" || typeof reset === "function") {
    routerRefresh?.();
    reset?.();
    return "refresh_and_reset";
  }

  if (typeof window !== "undefined" && typeof window.location?.reload === "function") {
    window.location.reload();
  }
  return "reload";
}

/**
 * Extracts `digest` safely from an unknown thrown error object without exposing messages/stack.
 */
export function extractErrorDigest(err: unknown): string | undefined {
  if (err && typeof err === "object" && "digest" in err) {
    const raw = (err as { digest?: unknown }).digest;
    if (typeof raw === "string" && raw.trim()) {
      return raw.trim();
    }
  }
  return undefined;
}

/**
 * Strips query strings and fragments from request paths so sensitive tokens or emails never reach logs.
 */
export function sanitizeRequestPathForLog(rawPath?: string | null): string {
  if (!rawPath || typeof rawPath !== "string") return "/";
  const beforeQuery = rawPath.split("?")[0]?.split("#")[0] || "/";
  return beforeQuery.startsWith("/") ? beforeQuery : `/${beforeQuery}`;
}
