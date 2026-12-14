export type CompanyMetadataConfidence = "high" | "medium" | "low";

export interface LinkedInCompanyIdentity {
  linkedinCompanyId?: string;
  linkedinCompanySlug?: string;
  linkedinCompanyUrl?: string;
  domain?: string;
}

export interface ResolvedCompanyMetadata {
  companySize: string;
  industry: string;
  confidence: CompanyMetadataConfidence;
  sourceLabel: string;
  identity: LinkedInCompanyIdentity;
}

function cleanDomain(raw?: string | null): string | undefined {
  if (!raw || typeof raw !== "string") return undefined;
  let trimmed = raw.trim().toLowerCase();
  if (!trimmed) return undefined;
  trimmed = trimmed.replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
  if (!trimmed || !trimmed.includes(".") || trimmed.includes("linkedin.com")) {
    return undefined;
  }
  return trimmed;
}

function normalizeLinkedInCompanyUrl(raw?: string | null): string | undefined {
  if (!raw || typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const withProto = trimmed.startsWith("http") ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(withProto);
    if (!parsed.hostname.toLowerCase().includes("linkedin.com")) return undefined;
    const cleanPath = parsed.pathname.replace(/\/+$/, "");
    return `https://www.linkedin.com${cleanPath}`;
  } catch {
    return undefined;
  }
}

/**
 * Extracts canonical LinkedIn Company ID, company URL slug, and website domain from an item.
 */
export function extractLinkedInCompanyIdentity(item: any): LinkedInCompanyIdentity {
  if (!item || typeof item !== "object") return {};

  const org = item.organization && typeof item.organization === "object" ? item.organization : undefined;
  const rawId =
    item.company_linkedin_id ??
    item.companyLinkedinId ??
    item.company_id ??
    item.companyId ??
    item.organization_id ??
    org?.linkedin_id ??
    org?.id;

  const rawUrl =
    item.company_linkedin_url ||
    item.company_linkedin ||
    item.companyLinkedinUrl ||
    org?.linkedin_url ||
    org?.company_linkedin_url;

  const normalizedUrl = normalizeLinkedInCompanyUrl(
    typeof rawUrl === "string" ? rawUrl : undefined
  );

  let slug: string | undefined;
  let idFromUrl: string | undefined;
  if (normalizedUrl) {
    const match = normalizedUrl.match(/linkedin\.com\/company\/([^/?#]+)/i);
    if (match && match[1]) {
      slug = match[1].toLowerCase();
      if (/^\d+$/.test(slug)) {
        idFromUrl = slug;
      }
    }
  }

  const explicitNumericId =
    rawId !== undefined && rawId !== null && String(rawId).trim()
      ? String(rawId).trim().replace(/^urn:li:organization:/i, "")
      : undefined;

  const domain = cleanDomain(
    item.website ||
      item.company_domain ||
      item.companyDomain ||
      item.company_website ||
      org?.primary_domain ||
      org?.website_url ||
      org?.domain
  );

  return {
    linkedinCompanyId: explicitNumericId || idFromUrl,
    linkedinCompanySlug: slug,
    linkedinCompanyUrl: normalizedUrl,
    domain,
  };
}

/**
 * Converts numeric employee counts or raw size strings to clear employee bands without
 * falling back to search filter guesses.
 */
export function formatEmployeeCountBand(rawSize: unknown): string {
  if (rawSize === null || rawSize === undefined) return "Unknown";

  if (typeof rawSize === "number" && Number.isFinite(rawSize) && rawSize > 0) {
    const n = Math.floor(rawSize);
    if (n <= 10) return "1-10 employees";
    if (n <= 50) return "11-50 employees";
    if (n <= 200) return "51-200 employees";
    if (n <= 500) return "201-500 employees";
    if (n <= 1000) return "501-1,000 employees";
    if (n <= 5000) return "1,001-5,000 employees";
    if (n <= 10000) return "5,001-10,000 employees";
    return "10,001+ employees";
  }

  if (typeof rawSize !== "string") return "Unknown";
  const trimmed = rawSize.trim();
  if (!trimmed || trimmed.toLowerCase() === "unknown" || trimmed.toLowerCase() === "not specified") {
    return "Unknown";
  }

  // Handle pure numeric strings (e.g. "50000", "50,000", "50000+")
  const numericOnly = trimmed.replace(/,/g, "");
  if (/^\d+$/.test(numericOnly)) {
    return formatEmployeeCountBand(Number(numericOnly));
  }
  if (/^10000\+$|^10001\+$|^10,000\+$|^10,001\+$/.test(trimmed.toLowerCase())) {
    return "10,001+ employees";
  }

  // Keep source range intact cleanly (avoid corrupting or shrinking ranges like 10001+ or 201-500)
  return trimmed;
}

function isLowConfidenceCompanyMatch(item: any, identity: LinkedInCompanyIdentity): boolean {
  if (!item || typeof item !== "object") return true;

  if (
    item.company_match_confidence === "low" ||
    item.companyMatchConfidence === "low" ||
    item.matched_by === "name" ||
    item.matched_by === "name_only" ||
    item.matchedBy === "name" ||
    item.matchedBy === "name_only"
  ) {
    return true;
  }

  // Detect conflicting nested organization vs person's company LinkedIn URL/ID
  const org = item.organization && typeof item.organization === "object" ? item.organization : undefined;
  if (org) {
    const personLiUrl = normalizeLinkedInCompanyUrl(
      item.company_linkedin_url || item.company_linkedin || item.companyLinkedinUrl
    );
    const orgLiUrl = normalizeLinkedInCompanyUrl(org.linkedin_url || org.company_linkedin_url);
    if (personLiUrl && orgLiUrl && personLiUrl.toLowerCase() !== orgLiUrl.toLowerCase()) {
      return true;
    }

    const personLiId = item.company_linkedin_id ?? item.companyLinkedinId ?? item.company_id;
    const orgLiId = org.linkedin_id ?? org.id;
    if (
      personLiId !== undefined &&
      orgLiId !== undefined &&
      String(personLiId).trim() !== String(orgLiId).trim()
    ) {
      return true;
    }
  }

  // Require at least a LinkedIn company ID, LinkedIn company URL, or explicit company domain to claim high/medium confidence
  if (!identity.linkedinCompanyId && !identity.linkedinCompanySlug && !identity.domain) {
    return true;
  }

  return false;
}

/**
 * Resolves company size and source-verbatim industry for a LinkedIn B2B lead item.
 * Never guesses from search filters or ambiguous name-only matches.
 */
export function resolveCompanyMetadataFromSource(item: any): ResolvedCompanyMetadata {
  const identity = extractLinkedInCompanyIdentity(item);
  const lowConfidence = isLowConfidenceCompanyMatch(item, identity);

  const sourceLabel = identity.linkedinCompanyId || identity.linkedinCompanySlug
    ? "Source: LinkedIn Company"
    : identity.domain
    ? "Source: Company Domain"
    : "Source: Unverified";

  if (lowConfidence) {
    return {
      companySize: "Unknown",
      industry: "Unknown",
      confidence: "low",
      sourceLabel,
      identity,
    };
  }

  const org = item.organization && typeof item.organization === "object" ? item.organization : undefined;
  const rawSize =
    item.companySize ??
    item.companySizeRange ??
    item.employees ??
    item.company_size ??
    item.size ??
    item.employeeCount ??
    item.employee_count ??
    item.company_employees ??
    org?.estimated_num_employees ??
    org?.employees ??
    org?.company_size ??
    org?.employee_count;

  const rawIndustry =
    item.industry ||
    item.company_industry ||
    org?.industry ||
    item.companyIndustry;

  const industry =
    typeof rawIndustry === "string" && rawIndustry.trim()
      ? rawIndustry.trim()
      : "Unknown";

  const companySize = formatEmployeeCountBand(rawSize);
  const confidence: CompanyMetadataConfidence =
    identity.linkedinCompanyId || identity.linkedinCompanySlug ? "high" : "medium";

  return {
    companySize,
    industry,
    confidence,
    sourceLabel,
    identity,
  };
}

/**
 * Checks whether an incoming person item matches an existing grouped company strictly by
 * LinkedIn Company ID, LinkedIn Company URL slug, or non-conflicting domain — NEVER by name alone.
 */
export function matchesExistingCompanyGroup(
  existingIdentity: LinkedInCompanyIdentity,
  incomingIdentity: LinkedInCompanyIdentity
): boolean {
  if (existingIdentity.linkedinCompanyId && incomingIdentity.linkedinCompanyId) {
    return existingIdentity.linkedinCompanyId === incomingIdentity.linkedinCompanyId;
  }
  if (existingIdentity.linkedinCompanySlug && incomingIdentity.linkedinCompanySlug) {
    return existingIdentity.linkedinCompanySlug === incomingIdentity.linkedinCompanySlug;
  }
  // Allow domain match only when neither record has conflicting LinkedIn company IDs/URLs
  const hasConflictingLinkedInIds =
    (existingIdentity.linkedinCompanyId &&
      incomingIdentity.linkedinCompanyId &&
      existingIdentity.linkedinCompanyId !== incomingIdentity.linkedinCompanyId) ||
    (existingIdentity.linkedinCompanySlug &&
      incomingIdentity.linkedinCompanySlug &&
      existingIdentity.linkedinCompanySlug !== incomingIdentity.linkedinCompanySlug);

  if (hasConflictingLinkedInIds) {
    return false;
  }

  if (existingIdentity.domain && incomingIdentity.domain) {
    return existingIdentity.domain === incomingIdentity.domain;
  }

  return false;
}
