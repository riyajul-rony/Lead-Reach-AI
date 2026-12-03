const DISALLOWED_SOCIAL_HOSTS = [
  "facebook.com",
  "instagram.com",
  "wa.me",
  "whatsapp.com",
  "m.me",
  "messenger.com",
  "bit.ly",
  "linktr.ee",
  "t.me",
  "telegram.me",
  "threads.net",
];

const EXACT_TRACKING_PARAMS = new Set([
  "fbclid",
  "gclid",
  "gbraid",
  "wbraid",
  "dclid",
  "msclkid",
  "ttclid",
  "yclid",
  "mc_cid",
  "mc_eid",
  "igshid",
  "igsh",
  "_hsenc",
  "_hsmi",
  "mkt_tok",
  "fb_action_ids",
  "fb_action_types",
  "fb_ref",
  "fb_source",
  "ad_id",
  "adset_id",
  "campaign_id",
  "ref",
  "ref_src",
  "spm",
  "si",
  "cmpid",
]);

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function hasUnresolvedTemplatePlaceholder(raw?: string | null): boolean {
  if (!raw || typeof raw !== "string") return false;
  const decoded = safeDecode(raw);
  return (
    /\{\{[\s\S]*?\}\}/.test(raw) ||
    /\{\{[\s\S]*?\}\}/.test(decoded) ||
    /\{[a-z0-9_.-]+\}/i.test(decoded) ||
    /[{}]/.test(decoded) ||
    /%7b|%7d/i.test(raw) ||
    /\[[a-z][a-z0-9_.-]*\]/i.test(decoded)
  );
}

function isTrackingQueryParam(key: string): boolean {
  const lower = key.toLowerCase().trim();
  return (
    lower.startsWith("utm_") ||
    lower.startsWith("hsa_") ||
    EXACT_TRACKING_PARAMS.has(lower)
  );
}

function isValidDomainHost(host: string): boolean {
  if (!host || host.length > 253) return false;
  if (hasUnresolvedTemplatePlaceholder(host)) return false;
  if (!host.includes(".") || host.includes("..")) return false;
  return /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/i.test(host);
}

export interface CleanedMetaAdUrl {
  cleanUrl: string;
  domain: string;
}

/**
 * Cleans a Meta Ads landing/website URL:
 * - Rejects invalid/social hosts or hosts containing unresolved template placeholders like {{ad.name}}.
 * - Strips placeholder segments from paths (falling back to origin + clean segments before the placeholder).
 * - Strips tracking params (utm_*, fbclid, etc.) and any query params containing placeholders.
 */
export function cleanMetaAdUrl(rawUrl?: string | null): CleanedMetaAdUrl | null {
  if (!rawUrl || typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (
    !trimmed ||
    trimmed === "-" ||
    trimmed === "—" ||
    trimmed === "Not Available" ||
    trimmed.toLowerCase() === "null" ||
    trimmed.toLowerCase() === "undefined"
  ) {
    return null;
  }

  // Reject non-http schemes explicitly
  if (/^(?:javascript|data|mailto|tel|whatsapp):/i.test(trimmed)) {
    return null;
  }

  // Catch host-level placeholders before URL parsing mangles or throws
  const withoutScheme = trimmed.replace(/^https?:\/\//i, "");
  const rawAuthority = withoutScheme.split(/[/?#]/)[0] || "";
  if (!rawAuthority || hasUnresolvedTemplatePlaceholder(rawAuthority)) {
    return null;
  }

  let parsed: URL;
  try {
    const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    parsed = new URL(candidate);
  } catch {
    return null;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  const cleanDomain = host.replace(/^www\./, "");

  if (!isValidDomainHost(cleanDomain)) {
    return null;
  }

  if (DISALLOWED_SOCIAL_HOSTS.some((d) => cleanDomain === d || cleanDomain.endsWith(`.${d}`))) {
    return null;
  }

  // Keep only clean path segments before the first placeholder segment
  const rawSegments = parsed.pathname.split("/").filter((seg) => seg.length > 0);
  const cleanSegments: string[] = [];
  for (const seg of rawSegments) {
    if (hasUnresolvedTemplatePlaceholder(seg)) {
      break;
    }
    cleanSegments.push(seg);
  }
  const cleanPath = cleanSegments.length > 0 ? `/${cleanSegments.join("/")}` : "";

  // Strip tracking params and placeholder params
  const keptParams = new URLSearchParams();
  for (const [k, v] of parsed.searchParams.entries()) {
    if (isTrackingQueryParam(k)) continue;
    if (hasUnresolvedTemplatePlaceholder(k) || hasUnresolvedTemplatePlaceholder(v)) continue;
    keptParams.append(k, v);
  }

  const queryString = keptParams.toString();
  const cleanHash =
    parsed.hash && !hasUnresolvedTemplatePlaceholder(parsed.hash) ? parsed.hash : "";

  const cleanUrl = `${parsed.origin}${cleanPath}${queryString ? `?${queryString}` : ""}${cleanHash}`;
  if (hasUnresolvedTemplatePlaceholder(cleanUrl)) {
    return null;
  }

  return {
    cleanUrl,
    domain: cleanDomain,
  };
}
