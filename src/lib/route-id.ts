const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Returns true when `value` matches standard PostgreSQL UUID syntax.
 */
export function isValidUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_REGEX.test(value.trim());
}

/**
 * In PostgreSQL-backed environments (`DATABASE_URL` configured), rejects any non-UUID ID
 * before querying so `@db.Uuid` filters never throw Prisma P2023 500 errors.
 * When running in in-memory MockDb unit tests (`DATABASE_URL` unset), allows mock IDs
 * such as `oc-...` while non-existent/invalid IDs still resolve cleanly to null -> 404.
 */
export function shouldRejectInvalidUuid(value: unknown): boolean {
  if (typeof value !== "string" || !value.trim()) return true;
  if (isValidUuid(value)) return false;
  return Boolean(process.env.DATABASE_URL);
}

/**
 * Detects Prisma P2023 / PostgreSQL invalid UUID syntax errors so an unexpected
 * non-UUID lookup fails closed as 404 instead of crashing with HTTP 500.
 */
export function isPrismaInvalidUuidError(err: unknown): boolean {
  const visited = new Set<unknown>();
  let current: unknown = err;

  while (current && typeof current === "object" && !visited.has(current)) {
    visited.add(current);
    const obj = current as Record<string, any>;

    if (obj.code === "P2023") return true;

    const msg = typeof obj.message === "string" ? obj.message.toLowerCase() : "";
    if (
      msg.includes("invalid input syntax for type uuid") ||
      msg.includes("error creating uuid") ||
      msg.includes("malformed uuid") ||
      msg.includes("inconsistent column data")
    ) {
      return true;
    }

    current = obj.cause || obj.meta?.driverAdapterError || null;
  }

  return false;
}
