export type MailboxSecurityMode = "ssl" | "tls" | "starttls" | "none";

export interface ResolvedSmtpSecurity {
  secure: boolean;
  requireTLS: boolean;
  security: "ssl" | "tls" | "none";
}

export interface ResolvedImapSecurity {
  secure: boolean;
  security: "ssl" | "tls" | "none";
}

/**
 * Resolves strict, consistent SMTP TLS/SSL settings from port and optional security hint.
 * - Port 465: always implicit SSL/TLS (secure: true, requireTLS: false).
 * - Port 587: always STARTTLS (secure: false, requireTLS: true) — never secure: true,
 *   which causes OpenSSL ERR_SSL_WRONG_VERSION_NUMBER.
 * - Other ports: honor explicit security mode.
 */
export function resolveSmtpSecurity(
  port: number | string | null | undefined,
  security?: string | null
): ResolvedSmtpSecurity {
  const numPort = Number(port) || 587;
  const norm = String(security || "").trim().toLowerCase();

  if (numPort === 465) {
    return { secure: true, requireTLS: false, security: "ssl" };
  }
  if (numPort === 587) {
    return { secure: false, requireTLS: true, security: "tls" };
  }
  if (norm === "ssl") {
    return { secure: true, requireTLS: false, security: "ssl" };
  }
  if (norm === "none") {
    return { secure: false, requireTLS: false, security: "none" };
  }
  return { secure: false, requireTLS: true, security: "tls" };
}

/**
 * Resolves strict, consistent IMAP TLS/SSL settings from port and optional security hint.
 * - Port 993: always implicit SSL/TLS (secure: true).
 * - Port 143: always STARTTLS (secure: false).
 */
export function resolveImapSecurity(
  port: number | string | null | undefined,
  security?: string | null
): ResolvedImapSecurity {
  const numPort = Number(port) || 993;
  const norm = String(security || "").trim().toLowerCase();

  if (numPort === 993) {
    return { secure: true, security: "ssl" };
  }
  if (numPort === 143) {
    return { secure: false, security: "tls" };
  }
  if (norm === "ssl") {
    return { secure: true, security: "ssl" };
  }
  if (norm === "none") {
    return { secure: false, security: "none" };
  }
  return { secure: false, security: "tls" };
}

export function isGmailHostOrEmail(value?: string | null): boolean {
  const v = String(value || "").trim().toLowerCase();
  if (!v) return false;
  return (
    v.includes("gmail.com") ||
    v.includes("googlemail.com") ||
    v.endsWith(".google.com")
  );
}

/**
 * Normalizes a mailbox password safely before auth or encryption:
 * - For Gmail/Google hosts or addresses, strips all whitespace (e.g. copied 16-char App Passwords
 *   formatted as "abcd efgh ijkl mnop").
 * - For other providers, returns the password untouched.
 */
export function normalizeMailboxPassword(
  password: string | null | undefined,
  hostOrEmail?: string | null
): string {
  const raw = typeof password === "string" ? password : "";
  if (!raw) return "";
  if (isGmailHostOrEmail(hostOrEmail)) {
    return raw.replace(/\s+/g, "");
  }
  return raw;
}
