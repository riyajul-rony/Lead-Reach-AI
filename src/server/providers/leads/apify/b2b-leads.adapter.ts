import { runActorSyncGetDatasetItems, logApifyUsage } from "./client";
import { getApifySettings } from "./config";
import { withApifyKeyPool } from "./pool-service";
import type { RawLead } from "../types";
import { logger } from "@/server/logger";
import { normalizePersonName } from "@/lib/person-name";
import {
  classifyLeadSeniority,
  orderDecisionMakersByPrimaryPriority,
} from "@/lib/seniority-classifier";
import {
  extractLinkedInCompanyIdentity,
  matchesExistingCompanyGroup,
  resolveCompanyMetadataFromSource,
  type LinkedInCompanyIdentity,
} from "@/lib/linkedin-company";
import {
  PIPELINE_LABS_ACTOR_ID,
  PIPELINE_LABS_ALLOWED_SENIORITY,
  PIPELINE_LABS_ALLOWED_SIZES,
  US_STATE_CODE_TO_FULL_NAME,
  US_STATE_NAME_TO_CODE,
  cleanCompanyName,
  matchPipelineLabsIndustry,
  normalizeCountryFullName,
  normalizeStateFullName,
} from "@/lib/pipeline-labs";

export const DEFAULT_B2B_ACTOR_ID = PIPELINE_LABS_ACTOR_ID;

export const ALLOWED_US_STATES = new Set(Object.values(US_STATE_NAME_TO_CODE));

export const PIPELINE_LABS_SENIORITY_ENUM = PIPELINE_LABS_ALLOWED_SENIORITY;
export const PIPELINE_LABS_SIZE_ENUM = PIPELINE_LABS_ALLOWED_SIZES;

export interface B2BLeadsSearchOptions {
  jobTitles?: string[];
  seniority?: string[];
  industry?: string;
  industries?: string[];
  keywords?: string;
  companyDescriptions?: string[];
  location?: string;
  country?: string;
  state?: string;
  city?: string;
  companySize?: string;
  maxLeads: number;
  requireEmail?: boolean;
  requirePhone?: boolean;
  userId: string;
  onProgress?: (status: string, count: number) => void;
}

export interface B2BLeadRecord {
  firstName?: string;
  lastName?: string;
  fullName?: string;
  name?: string;
  title?: string;
  jobTitle?: string;
  seniority?: string;
  companyName: string;
  companyDomain?: string;
  companyIndustry?: string;
  companySize?: string;
  companyDescription?: string;
  companyLinkedinUrl?: string;
  email?: string;
  emailStatus?: string;
  phone?: string;
  linkedinUrl?: string;
  personCity?: string;
  personState?: string;
  personCountry?: string;
  location?: string;
  industry?: string;
  technologies?: string[];
  annualRevenue?: string;
}

/**
 * Normalizes user state input (e.g. "New York", "NY", "Texas", "TX") into a 2-letter US state code.
 */
export function normalizeStateCode(input?: string): string | undefined {
  if (!input) return undefined;
  const clean = input.trim().toLowerCase();
  if (ALLOWED_US_STATES.has(clean.toUpperCase())) {
    return clean.toUpperCase();
  }
  return US_STATE_NAME_TO_CODE[clean];
}

/**
 * Maps user-selected seniority levels to Pipeline Labs allowed `seniorityIncludes` enum values.
 */
export function mapPipelineLabsSeniority(seniority?: string[]): string[] | undefined {
  if (!seniority || seniority.length === 0) return undefined;
  const map: Record<string, string[]> = {
    founder: ["owner", "c_suite"],
    owner: ["owner"],
    cxo: ["c_suite", "owner"],
    "founder/cxo": ["c_suite", "owner"],
    c_level: ["c_suite"],
    c_suite: ["c_suite"],
    director: ["director"],
    partner: ["partner"],
    vp: ["vp"],
    head: ["director", "vp"],
    manager: ["manager"],
    staff: ["senior"],
    senior: ["senior"],
    entry: ["entry"],
    intern: ["intern"],
    trainee: ["intern"],
  };

  const result: string[] = [];
  for (const s of seniority) {
    if (!s) continue;
    const clean = s.toLowerCase().trim();
    const mapped =
      map[clean] ||
      (PIPELINE_LABS_ALLOWED_SENIORITY.includes(clean as any) ? [clean] : undefined);
    if (mapped) result.push(...mapped);
  }

  const unique = Array.from(new Set(result));
  return unique.length > 0 ? unique : undefined;
}

/**
 * Maps free-form or UI company size strings to Pipeline Labs `companySizeIncludes` enum values.
 */
export function mapPipelineLabsCompanySize(size?: string | string[]): string[] | undefined {
  if (!size) return undefined;
  const sizes = Array.isArray(size) ? size : [size];
  const result: string[] = [];

  for (const s of sizes) {
    if (!s) continue;
    const clean = s.toLowerCase().trim();
    if (clean === "all" || clean === "any") continue;

    if (clean === "1-10" || clean === "1 to 10" || clean === "seed") {
      result.push("1-10");
    } else if (
      clean === "11-20" ||
      clean === "11-25" ||
      clean === "11 to 25" ||
      clean === "11-50" ||
      clean === "small" ||
      clean === "21-50" ||
      clean === "26-50" ||
      clean === "26 to 50"
    ) {
      result.push("11-50");
    } else if (
      clean === "51-100" ||
      clean === "51 to 100" ||
      clean === "51-200" ||
      clean === "medium" ||
      clean === "101-200" ||
      clean === "101-250" ||
      clean === "101 to 250"
    ) {
      result.push("51-200");
    } else if (clean === "201-500" || clean === "251 to 500" || clean === "251-500" || clean === "mid-market") {
      result.push("201-500");
    } else if (clean === "501-1000" || clean === "501 to 1000") {
      result.push("501-1000");
    } else if (clean === "1000+") {
      result.push("1001-5000", "5001-10000", "10001+");
    } else if (clean === "1001-5000" || clean === "1001-2000" || clean === "2001-5000") {
      result.push("1001-5000");
    } else if (clean === "5001-10000" || clean === "5000+") {
      result.push("5001-10000");
    } else if (clean === "10000+" || clean === "10001+") {
      result.push("10001+");
    } else if (PIPELINE_LABS_ALLOWED_SIZES.includes(clean as any)) {
      result.push(clean);
    }
  }

  const unique = Array.from(new Set(result));
  return unique.length > 0 ? unique : undefined;
}

/**
 * Resolves user-supplied industries against the strict 93-item Pipeline Labs enum.
 * Any term that does not match a valid enum value (e.g., "Dental", "SaaS") is routed
 * automatically into `companyKeywordIncludes` so Apify schema validation never fails.
 */
export function resolveIndustryAndKeywords(
  industryInput?: string | string[],
  keywordInputs?: string[]
): {
  companyIndustryIncludes: string[];
  companyKeywordIncludes: string[];
} {
  const rawIndustries = Array.isArray(industryInput)
    ? industryInput
    : typeof industryInput === "string"
    ? industryInput.split(",")
    : [];

  const matchedIndustries: string[] = [];
  const routedKeywords: string[] = [];

  for (const raw of rawIndustries) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const matched = matchPipelineLabsIndustry(trimmed);
    if (matched) {
      matchedIndustries.push(matched);
    } else {
      routedKeywords.push(trimmed);
    }
  }

  const rawKeywords = Array.isArray(keywordInputs) ? keywordInputs : [];
  for (const kw of rawKeywords) {
    if (typeof kw !== "string") continue;
    for (const part of kw.split(",")) {
      const trimmed = part.trim();
      if (trimmed) routedKeywords.push(trimmed);
    }
  }

  return {
    companyIndustryIncludes: Array.from(new Set(matchedIndustries)),
    companyKeywordIncludes: Array.from(new Set(routedKeywords)),
  };
}

/**
 * Normalizes a LinkedIn person/company URL for reliable deduplication.
 */
export function normalizeLinkedInUrl(raw?: string | null): string | undefined {
  if (!raw || typeof raw !== "string") return undefined;
  let trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (!/^https?:\/\//i.test(trimmed)) {
    trimmed = `https://${trimmed}`;
  }
  try {
    const parsed = new URL(trimmed);
    if (!parsed.hostname.toLowerCase().includes("linkedin.com")) return undefined;
    const path = parsed.pathname.replace(/\/+$/, "").toLowerCase();
    return `https://www.linkedin.com${path}`;
  } catch {
    return undefined;
  }
}

/**
 * Filters or prioritizes leads by requested country/state/city.
 */
export function filterOrPrioritizeByLocation(
  items: any[],
  criteria?: { country?: string; state?: string; city?: string }
): { items: any[]; filteredOutCount: number } {
  if (!items || items.length === 0 || !criteria) {
    return { items: items || [], filteredOutCount: 0 };
  }

  const reqCountryFull = criteria.country ? normalizeCountryFullName(criteria.country)?.toLowerCase() : undefined;
  const reqCountryRaw = criteria.country?.trim().toLowerCase();
  const reqStateFull = criteria.state ? normalizeStateFullName(criteria.state)?.toLowerCase() : undefined;
  const reqStateCode = criteria.state ? normalizeStateCode(criteria.state)?.toLowerCase() : undefined;
  const reqCity = criteria.city?.trim().toLowerCase();

  if (!reqCountryRaw && !reqStateFull && !reqCity) {
    return { items, filteredOutCount: 0 };
  }

  const strongMatches: any[] = [];
  const neutralMatches: any[] = [];
  let filteredOutCount = 0;

  for (const item of items) {
    if (!item) continue;
    const itemCountry = String(
      item.personCountry || item.country || item.companyCountry || item.company_country || ""
    )
      .toLowerCase()
      .trim();
    const itemState = String(
      item.personState || item.state || item.companyState || item.company_state || ""
    )
      .toLowerCase()
      .trim();
    const itemCity = String(
      item.personCity || item.city || item.companyCity || item.company_city || ""
    )
      .toLowerCase()
      .trim();

    if (
      (reqCountryRaw === "us" || reqCountryFull === "united states") &&
      itemCountry &&
      itemCountry !== "us" &&
      itemCountry !== "united states" &&
      itemCountry !== "usa"
    ) {
      filteredOutCount++;
      continue;
    }

    const hasStateRequirement = Boolean(reqStateFull || reqStateCode);
    const stateMatches =
      hasStateRequirement &&
      ((reqStateCode && (itemState === reqStateCode || itemState.includes(reqStateCode))) ||
        (reqStateFull && itemState.includes(reqStateFull)));

    const hasCityRequirement = Boolean(reqCity);
    const cityMatches = reqCity && itemCity.includes(reqCity);

    if (
      (hasStateRequirement && stateMatches) ||
      (hasCityRequirement && cityMatches) ||
      (!hasStateRequirement && !hasCityRequirement)
    ) {
      strongMatches.push(item);
    } else {
      neutralMatches.push(item);
    }
  }

  const combined = strongMatches.length > 0 ? [...strongMatches, ...neutralMatches] : items;
  return { items: combined, filteredOutCount };
}

/**
 * Converts raw Apify schema validation errors into human-readable messages.
 */
export function formatB2BApifyError(err: any): string {
  const raw = err?.message || String(err);
  if (raw.includes("rate limit") || raw.includes("429")) {
    return "Apify rate limit reached. Lead Reach AI will automatically rotate keys or retry.";
  }
  if (raw.includes("credit") || raw.includes("usage limit") || raw.includes("Monthly usage limit")) {
    return "Apify monthly credit limit reached. Please add a funded Apify API key in the admin panel.";
  }
  return raw;
}

/**
 * Builds the actor input object strictly conforming to Pipeline Labs input schema:
 * pipelinelabs/lead-scraper-apollo-zoominfo-lusha
 */
export function buildActorInput(
  options: B2BLeadsSearchOptions,
  _actorId = DEFAULT_B2B_ACTOR_ID
): Record<string, any> {
  const totalResults = Math.max(1, options.maxLeads || 25);
  const rawCountry = options.country?.trim() || "US";
  const rawLoc = options.location?.trim();

  let detectedStateFull = options.state ? normalizeStateFullName(options.state) : undefined;
  let detectedCity = options.city?.trim() || undefined;

  if (!detectedStateFull && rawLoc) {
    const parts = rawLoc.split(",").map((p) => p.trim());
    for (const part of parts) {
      const code = normalizeStateCode(part);
      if (code && US_STATE_CODE_TO_FULL_NAME[code]) {
        detectedStateFull = US_STATE_CODE_TO_FULL_NAME[code];
        break;
      }
    }
    const firstPart = parts[0];
    const isCountry = Boolean(
      firstPart &&
        (firstPart.toUpperCase() === "US" ||
          firstPart.toUpperCase() === "USA" ||
          firstPart.toLowerCase() === "united states" ||
          firstPart.toUpperCase() === "UK" ||
          firstPart.toUpperCase() === "GB" ||
          firstPart.toUpperCase() === "CA" ||
          firstPart.toUpperCase() === "AU" ||
          firstPart.toLowerCase() === rawCountry.toLowerCase())
    );
    if (!detectedCity && firstPart && !normalizeStateCode(firstPart) && !isCountry) {
      detectedCity = firstPart;
    }
  }

  const personTitleIncludes = Array.isArray(options.jobTitles)
    ? options.jobTitles.map((t) => (typeof t === "string" ? t.trim() : "")).filter(Boolean)
    : [];

  const seniorityIncludes = mapPipelineLabsSeniority(options.seniority);
  const companySizeIncludes = mapPipelineLabsCompanySize(options.companySize);

  const countryFull = normalizeCountryFullName(rawCountry);
  const personLocationCountryIncludes = countryFull ? [countryFull] : [];

  const personLocationStateIncludes: string[] = [];
  if (detectedStateFull) {
    for (const part of detectedStateFull.split(",")) {
      const normalized = normalizeStateFullName(part);
      if (normalized) personLocationStateIncludes.push(normalized);
    }
  }

  const personLocationCityIncludes: string[] = [];
  if (detectedCity) {
    for (const part of detectedCity.split(",")) {
      const trimmed = part.trim();
      if (trimmed) personLocationCityIncludes.push(trimmed);
    }
  }

  const explicitKeywords: string[] = [];
  if (Array.isArray(options.companyDescriptions)) {
    for (const d of options.companyDescriptions) {
      if (typeof d === "string" && d.trim()) explicitKeywords.push(d.trim());
    }
  }
  if (options.keywords?.trim()) {
    explicitKeywords.push(options.keywords.trim());
  }

  const { companyIndustryIncludes, companyKeywordIncludes } = resolveIndustryAndKeywords(
    options.industries && options.industries.length > 0 ? options.industries : options.industry,
    explicitKeywords
  );

  const hasIndustries = companyIndustryIncludes.length > 0;
  const hasKeywords = companyKeywordIncludes.length > 0;

  const input: Record<string, any> = {
    totalResults,
    includeTitleVariants: true,
    roleMatchMode: "any",
    hasEmail: options.requireEmail !== false,
    hasPhone: Boolean(options.requirePhone),
    companyMatchMode: hasIndustries && hasKeywords ? "all" : "any",
    companyNameMatchMode: "broad",
    companyDomainMatchMode: "strict",
    // Critical multi-tenant SaaS settings: never share pagination cursors across tenants
    dontSaveProgress: true,
    resetProgress: false,
    countOnly: false,
  };

  if (personTitleIncludes.length > 0) input.personTitleIncludes = personTitleIncludes;
  if (seniorityIncludes && seniorityIncludes.length > 0) {
    input.seniorityIncludes = seniorityIncludes;
  }
  if (personLocationCountryIncludes.length > 0) {
    input.personLocationCountryIncludes = personLocationCountryIncludes;
  }
  if (personLocationStateIncludes.length > 0) {
    input.personLocationStateIncludes = Array.from(new Set(personLocationStateIncludes));
  }
  if (personLocationCityIncludes.length > 0) {
    input.personLocationCityIncludes = Array.from(new Set(personLocationCityIncludes));
  }
  if (hasIndustries) {
    input.companyIndustryIncludes = companyIndustryIncludes;
  }
  if (hasKeywords) {
    input.companyKeywordIncludes = companyKeywordIncludes;
    input.companyKeywordMode = "broad";
  }
  if (companySizeIncludes && companySizeIncludes.length > 0) {
    input.companySizeIncludes = companySizeIncludes;
  }

  return input;
}

export interface GroupedCompanyLead {
  companyName: string;
  companyDomain?: string;
  website?: string;
  city?: string;
  state?: string;
  country?: string;
  industry?: string;
  companySize?: string;
  companyLinkedinUrl?: string;
  companyLinkedinId?: string;
  companyMetaConfidence?: string;
  companyMetaSource?: string;
  decision_makers: Array<{
    name: string;
    title: string;
    seniority?: string;
    email?: string;
    emailStatus?: string;
    phone?: string;
    profileUrl?: string;
    isVerifiedRole: boolean;
  }>;
}

function extractItemFields(item: any) {
  const domainRaw =
    item.companyDomain ||
    item.company_domain ||
    item.website ||
    item.companyWebsite ||
    item.company_website ||
    undefined;
  const domain =
    typeof domainRaw === "string" && domainRaw.trim()
      ? domainRaw
          .trim()
          .toLowerCase()
          .replace(/^https?:\/\//, "")
          .replace(/^www\./, "")
          .replace(/\/.*$/, "")
      : undefined;

  const rawCompanyName = String(
    item.companyName || item.company || item.company_name || item.company_name_for_emails || ""
  ).trim();
  const companyName = cleanCompanyName(rawCompanyName, domain);

  const firstName =
    typeof (item.firstName ?? item.first_name) === "string"
      ? normalizePersonName(String(item.firstName ?? item.first_name))
      : undefined;
  const lastName =
    typeof (item.lastName ?? item.last_name) === "string"
      ? normalizePersonName(String(item.lastName ?? item.last_name))
      : undefined;

  const rawFullName = String(
    item.fullName ||
      item.full_name ||
      item.name ||
      [firstName, lastName].filter(Boolean).join(" ") ||
      ""
  ).trim();
  const fullName = normalizePersonName(rawFullName);

  const title = String(
    item.title || item.position || item.jobTitle || item.job_title || item.headline || ""
  ).trim();
  const rawSeniority = item.seniority || item.seniorityLevel || item.seniority_level || undefined;
  const seniority = classifyLeadSeniority(
    title,
    typeof rawSeniority === "string" ? rawSeniority : undefined
  );

  const rawEmail = item.email || item.personal_email || item.businessEmail || undefined;
  const email =
    typeof rawEmail === "string" && rawEmail.trim().includes("@")
      ? rawEmail.trim().toLowerCase()
      : undefined;

  const rawPhone =
    item.phone ||
    item.mobile_phone ||
    item.work_direct_phone ||
    item.corporate_phone ||
    item.mobile_number ||
    item.company_phone ||
    undefined;
  const phone = typeof rawPhone === "string" && rawPhone.trim() ? rawPhone.trim() : undefined;

  const linkedinUrl = normalizeLinkedInUrl(
    item.linkedinUrl ||
      item.linkedInUrl ||
      item.person_linkedin_url ||
      item.linkedin ||
      item.profileUrl
  );

  const resolvedMeta = resolveCompanyMetadataFromSource(item);
  const companyLinkedinUrl = normalizeLinkedInUrl(
    resolvedMeta.identity.linkedinCompanyUrl ||
      item.companyLinkedinUrl ||
      item.companyLinkedInUrl ||
      item.company_linkedin_url ||
      item.company_linkedin
  );

  const personCity =
    (typeof (item.personCity ?? item.city) === "string" && (item.personCity ?? item.city).trim()) ||
    undefined;
  const personState =
    (typeof (item.personState ?? item.state) === "string" && (item.personState ?? item.state).trim()) ||
    undefined;
  const personCountry =
    (typeof (item.personCountry ?? item.country) === "string" &&
      (item.personCountry ?? item.country).trim()) ||
    undefined;

  const companyIndustry =
    (typeof (item.companyIndustry ?? item.industry ?? item.company_industry) === "string" &&
      (item.companyIndustry ?? item.industry ?? item.company_industry).trim()) ||
    (resolvedMeta.industry !== "Unknown" ? resolvedMeta.industry : undefined);

  const companySize =
    resolvedMeta.companySize !== "Unknown"
      ? resolvedMeta.companySize
      : typeof (item.companySizeRange ?? item.companySize ?? item.company_size) === "string"
      ? String(item.companySizeRange ?? item.companySize ?? item.company_size).trim()
      : undefined;

  const companyDescription =
    typeof (item.companyDescription ?? item.company_description) === "string"
      ? String(item.companyDescription ?? item.company_description).trim()
      : undefined;

  const technologies = Array.isArray(item.technologies)
    ? item.technologies.filter((t: unknown): t is string => typeof t === "string" && t.trim().length > 0)
    : undefined;

  const annualRevenue =
    typeof (item.annualRevenue ?? item.annual_revenue) === "string"
      ? String(item.annualRevenue ?? item.annual_revenue).trim()
      : undefined;

  const scraperEmailStatus =
    typeof (item.emailStatus ?? item.email_status) === "string"
      ? String(item.emailStatus ?? item.email_status).trim()
      : undefined;

  const website = domain
    ? `https://${domain}`
    : typeof (item.website ?? item.companyWebsite) === "string" &&
      String(item.website ?? item.companyWebsite).trim().startsWith("http")
    ? String(item.website ?? item.companyWebsite).trim()
    : undefined;

  return {
    firstName,
    lastName,
    fullName,
    title,
    seniority,
    email,
    scraperEmailStatus,
    phone,
    linkedinUrl,
    personCity,
    personState,
    personCountry,
    companyName,
    companyDomain: domain || resolvedMeta.identity.domain,
    website,
    companyIndustry,
    companySize,
    companyDescription,
    companyLinkedinUrl,
    companyLinkedinId: resolvedMeta.identity.linkedinCompanyId,
    companyMetaConfidence: resolvedMeta.confidence,
    companyMetaSource: resolvedMeta.sourceLabel,
    technologies,
    annualRevenue,
    resolvedMeta,
  };
}

/**
 * Deduplicates raw B2B person items by normalized `linkedinUrl` and `email` within a batch.
 */
export function dedupeB2BRawItems(items: any[]): any[] {
  const seenLinkedIn = new Set<string>();
  const seenEmails = new Set<string>();
  const seenFallback = new Set<string>();
  const unique: any[] = [];

  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const fields = extractItemFields(item);
    if (fields.linkedinUrl && seenLinkedIn.has(fields.linkedinUrl)) {
      continue;
    }
    if (fields.email && seenEmails.has(fields.email)) {
      continue;
    }
    if (!fields.linkedinUrl && !fields.email) {
      const fbKey = `${fields.fullName.toLowerCase()}::${fields.companyName.toLowerCase()}::${fields.title.toLowerCase()}`;
      if (seenFallback.has(fbKey)) continue;
      seenFallback.add(fbKey);
    }

    if (fields.linkedinUrl) seenLinkedIn.add(fields.linkedinUrl);
    if (fields.email) seenEmails.add(fields.email);
    unique.push(item);
  }

  return unique;
}

/**
 * Groups flat person lead records by canonical LinkedIn Company ID, LinkedIn Company URL,
 * or non-conflicting company domain (never by company name alone).
 */
export function groupPersonLeadsByCompany(
  rawItems: any[],
  fallback?: {
    rawLoc?: string;
    country?: string;
    detectedCity?: string;
    detectedState?: string;
    industry?: string;
    companySize?: string;
  }
): GroupedCompanyLead[] {
  const groups: Array<{ identity: LinkedInCompanyIdentity; data: GroupedCompanyLead }> = [];

  for (const item of rawItems) {
    if (!item) continue;
    const fields = extractItemFields(item);
    if (!fields.companyName) continue;

    const dmRecord = {
      name: fields.fullName,
      title: fields.title || "Decision Maker",
      seniority: fields.seniority,
      email: fields.email,
      emailStatus: fields.scraperEmailStatus,
      phone: fields.phone,
      profileUrl: fields.linkedinUrl,
      isVerifiedRole: true,
    };

    const incomingIdentity = fields.resolvedMeta.identity;
    const existingGroup = groups.find((g) =>
      matchesExistingCompanyGroup(g.identity, incomingIdentity)
    );

    if (!existingGroup) {
      const dms = fields.fullName ? [dmRecord] : [];
      groups.push({
        identity: { ...incomingIdentity },
        data: {
          companyName: fields.companyName,
          companyDomain: fields.companyDomain,
          website: fields.website,
          city: fields.personCity || fallback?.detectedCity || undefined,
          state: fields.personState || fallback?.detectedState || undefined,
          country: fields.personCountry || fallback?.country || "United States",
          industry: fields.companyIndustry || "Unknown",
          companySize: fields.companySize || "Unknown",
          companyLinkedinUrl: fields.companyLinkedinUrl,
          companyLinkedinId: fields.companyLinkedinId,
          companyMetaConfidence: fields.companyMetaConfidence,
          companyMetaSource: fields.companyMetaSource,
          decision_makers: dms,
        },
      });
    } else {
      if (!existingGroup.identity.linkedinCompanyId && incomingIdentity.linkedinCompanyId) {
        existingGroup.identity.linkedinCompanyId = incomingIdentity.linkedinCompanyId;
        existingGroup.data.companyLinkedinId = incomingIdentity.linkedinCompanyId;
      }
      if (!existingGroup.identity.linkedinCompanySlug && incomingIdentity.linkedinCompanySlug) {
        existingGroup.identity.linkedinCompanySlug = incomingIdentity.linkedinCompanySlug;
      }
      if (!existingGroup.data.companyLinkedinUrl && fields.companyLinkedinUrl) {
        existingGroup.data.companyLinkedinUrl = fields.companyLinkedinUrl;
      }
      if (existingGroup.data.companySize === "Unknown" && fields.companySize) {
        existingGroup.data.companySize = fields.companySize;
      }
      if (existingGroup.data.industry === "Unknown" && fields.companyIndustry) {
        existingGroup.data.industry = fields.companyIndustry;
      }
      if (
        fields.fullName &&
        !existingGroup.data.decision_makers.some(
          (dm) => dm.name.toLowerCase() === fields.fullName.toLowerCase()
        )
      ) {
        existingGroup.data.decision_makers.push(dmRecord);
      }
    }
  }

  return groups.map((g) => ({
    ...g.data,
    decision_makers: orderDecisionMakersByPrimaryPriority(g.data.decision_makers),
  }));
}

/**
 * Searches B2B Leads using Pipeline Labs Apify Actor (`pipelinelabs/lead-scraper-apollo-zoominfo-lusha`)
 * via synchronous dataset endpoint with key-pool routing, clean normalization, and deduplication.
 */
export async function searchB2BLeadsApify(
  options: B2BLeadsSearchOptions
): Promise<{
  allLeads: RawLead[];
  b2bRecords: B2BLeadRecord[];
  runId: string;
  totalCostUsd?: number;
}> {
  const settings = await getApifySettings();
  const actorId = settings.actors.b2b_leads || DEFAULT_B2B_ACTOR_ID;
  const unitPrice = settings.unitPrices.b2b_leads ?? 0.0008;

  return withApifyKeyPool("b2b_leads_search", async ({ token, keyId }) => {
    const maxLeads = Math.max(1, options.maxLeads || 25);
    const actorInput = buildActorInput(options, actorId);

    logger.info(
      {
        actorId,
        keyId,
        maxLeads,
        builtInput: actorInput,
      },
      "[B2B Leads] Running Pipeline Labs Apify actor synchronously"
    );

    options.onProgress?.("Querying Pipeline Labs B2B database...", 25);

    const syncRes = await runActorSyncGetDatasetItems<any>(actorId, actorInput, {
      token,
      timeoutSecs: 120,
      memoryMbytes: 512,
      maxItems: Math.max(maxLeads * 2, 50),
    });

    options.onProgress?.("Cleaning and deduplicating extracted B2B contacts...", 60);

    const validDatasetItems = (syncRes.items || []).filter((item) => {
      if (!item || item.error || item.rowType === "diagnostic") return false;
      const comp = String(
        item.companyName || item.company || item.company_name || item.companyDomain || ""
      ).trim();
      const name = String(
        item.fullName || item.full_name || item.name || item.firstName || item.first_name || ""
      ).trim();
      return comp.length > 0 || name.length > 0;
    });

    const { items: locationFiltered, filteredOutCount } = filterOrPrioritizeByLocation(
      validDatasetItems,
      {
        country: options.country || "US",
        state: options.state,
        city: options.city,
      }
    );

    if (filteredOutCount > 0) {
      logger.info(
        { filteredOutCount, remaining: locationFiltered.length },
        "[B2B Leads] Filtered out cross-border location mismatches"
      );
    }

    const dedupedItems = dedupeB2BRawItems(locationFiltered);
    const rawItems = dedupedItems.slice(0, maxLeads);

    const b2bRecords: B2BLeadRecord[] = [];
    const leads: RawLead[] = [];

    for (const item of rawItems) {
      const f = extractItemFields(item);
      const locationStr =
        [f.personCity, f.personState, f.personCountry].filter(Boolean).join(", ") ||
        options.location ||
        normalizeCountryFullName(options.country) ||
        "United States";

      b2bRecords.push({
        firstName: f.firstName,
        lastName: f.lastName,
        fullName: f.fullName || undefined,
        name: f.fullName || undefined,
        title: f.title || undefined,
        jobTitle: f.title || undefined,
        seniority: f.seniority,
        companyName: f.companyName,
        companyDomain: f.companyDomain,
        companyIndustry: f.companyIndustry,
        companySize: f.companySize,
        companyDescription: f.companyDescription,
        companyLinkedinUrl: f.companyLinkedinUrl,
        email: f.email,
        emailStatus: f.scraperEmailStatus,
        phone: f.phone,
        linkedinUrl: f.linkedinUrl,
        personCity: f.personCity,
        personState: f.personState,
        personCountry: f.personCountry,
        location: locationStr,
        industry: f.companyIndustry || "Unknown",
        technologies: f.technologies,
        annualRevenue: f.annualRevenue,
      });

      const personDisplayName = f.fullName || "Decision Maker";
      const dmEntry = {
        name: personDisplayName,
        title: f.title || "Decision Maker",
        seniority: f.seniority,
        email: f.email,
        emailStatus: f.scraperEmailStatus,
        phone: f.phone,
        profileUrl: f.linkedinUrl,
        isVerifiedRole: true,
      };

      leads.push({
        sourceRef:
          f.linkedinUrl ||
          f.email ||
          f.companyLinkedinId ||
          f.companyDomain ||
          `b2b_${Math.random().toString(36).slice(2, 9)}`,
        companyName: f.companyName,
        website: f.website,
        email: f.email,
        phoneRaw: f.phone,
        phoneE164: f.phone,
        city: f.personCity,
        state: f.personState,
        country: f.personCountry || normalizeCountryFullName(options.country),
        businessType: f.companyIndustry || "Unknown",
        linkedinUrl: f.linkedinUrl || f.companyLinkedinUrl,
        extra: {
          first_name: f.firstName,
          last_name: f.lastName,
          full_name: f.fullName || undefined,
          founder_name: f.fullName || undefined,
          job_title: f.title || undefined,
          seniority: f.seniority,
          founder_email: f.email,
          founder_phones: f.phone ? [f.phone] : [],
          founder_socials: f.linkedinUrl ? [f.linkedinUrl] : [],
          person_city: f.personCity,
          person_state: f.personState,
          person_country: f.personCountry,
          company_domain: f.companyDomain,
          company_size: f.companySize || "Unknown",
          company_industry: f.companyIndustry || "Unknown",
          industry: f.companyIndustry || "Unknown",
          company_description: f.companyDescription,
          company_linkedin_id: f.companyLinkedinId,
          company_meta_confidence: f.companyMetaConfidence,
          company_meta_source: f.companyMetaSource || "Source: Pipeline Labs",
          technologies: f.technologies,
          annual_revenue: f.annualRevenue,
          // Keep scraper hint separate from Reacher email verification status
          scraper_email_status: f.scraperEmailStatus,
          linkedin_profile_url: f.linkedinUrl,
          company_linkedin_url: f.companyLinkedinUrl,
          decision_makers: f.fullName ? [dmEntry] : [],
          total_decision_makers: f.fullName ? 1 : 0,
          provider: "Apify · Pipeline Labs B2B Database",
          apifyKeyId: keyId,
        },
      });
    }

    logger.info(
      {
        actorId,
        keyId,
        runId: syncRes.runId,
        rawItemsCount: rawItems.length,
        leadsCount: leads.length,
      },
      "[B2B Leads] Pipeline Labs dataset parsed and deduplicated successfully"
    );

    const estCost = rawItems.length * unitPrice;
    const actualCost = syncRes.chargeUsd;
    await logApifyUsage({
      userId: options.userId,
      module: "b2b_leads",
      actorId,
      runId: syncRes.runId,
      itemCount: rawItems.length,
      estimatedCost: estCost,
      actualCost,
    });

    options.onProgress?.(
      `Retrieved ${leads.length} B2B contacts from Pipeline Labs`,
      leads.length
    );

    return {
      allLeads: leads,
      b2bRecords,
      runId: syncRes.runId,
      totalCostUsd: actualCost ?? estCost,
    };
  });
}
