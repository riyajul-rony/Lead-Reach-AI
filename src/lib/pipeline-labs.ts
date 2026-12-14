/**
 * Exact input schema constants and normalization helpers for
 * Apify actor: pipelinelabs/lead-scraper-apollo-zoominfo-lusha
 */

export const PIPELINE_LABS_ACTOR_ID = "pipelinelabs/lead-scraper-apollo-zoominfo-lusha";

export const PIPELINE_LABS_ALLOWED_SENIORITY = [
  "c_suite",
  "owner",
  "vp",
  "director",
  "partner",
  "manager",
  "senior",
  "entry",
  "intern",
] as const;

export type PipelineLabsSeniority = (typeof PIPELINE_LABS_ALLOWED_SENIORITY)[number];

export const PIPELINE_LABS_SENIORITY_OPTIONS: Array<{
  id: PipelineLabsSeniority;
  label: string;
}> = [
  { id: "owner", label: "Owner" },
  { id: "c_suite", label: "Executive (C-Suite)" },
  { id: "vp", label: "VP" },
  { id: "director", label: "Director" },
  { id: "partner", label: "Partner" },
  { id: "manager", label: "Manager" },
  { id: "senior", label: "Senior" },
  { id: "entry", label: "Entry Level" },
  { id: "intern", label: "Intern" },
];

export const PIPELINE_LABS_ALLOWED_SIZES = [
  "1-10",
  "11-50",
  "51-200",
  "201-500",
  "501-1000",
  "1001-5000",
  "5001-10000",
  "10001+",
] as const;

export type PipelineLabsCompanySize = (typeof PIPELINE_LABS_ALLOWED_SIZES)[number];

export const PIPELINE_LABS_COMPANY_SIZE_OPTIONS: Array<{
  value: PipelineLabsCompanySize;
  label: string;
}> = [
  { value: "1-10", label: "1 – 10 employees (Seed / Boutique)" },
  { value: "11-50", label: "11 – 50 employees (Small)" },
  { value: "51-200", label: "51 – 200 employees (Medium)" },
  { value: "201-500", label: "201 – 500 employees (Mid-Market)" },
  { value: "501-1000", label: "501 – 1,000 employees" },
  { value: "1001-5000", label: "1,001 – 5,000 employees" },
  { value: "5001-10000", label: "5,001 – 10,000 employees" },
  { value: "10001+", label: "10,001+ employees (Enterprise)" },
];

/**
 * Exact 93 valid enum values for `companyIndustryIncludes` from Pipeline Labs actor schema.
 */
export const PIPELINE_LABS_INDUSTRIES = [
  "Accounting",
  "Agriculture",
  "Airlines/Aviation",
  "Animation",
  "Apparel & Fashion",
  "Architecture & Planning",
  "Automotive",
  "Aviation & Aerospace",
  "Banking",
  "Biotechnology",
  "Broadcast Media",
  "Building Materials",
  "Capital Markets",
  "Chemicals",
  "Civil Engineering",
  "Commercial Real Estate",
  "Computer & Network Security",
  "Computer Games",
  "Computer Hardware",
  "Computer Networking",
  "Computer Software",
  "Construction",
  "Consumer Electronics",
  "Consumer Goods",
  "Consumer Services",
  "Defense & Space",
  "Design",
  "E-Learning",
  "Education Management",
  "Electrical/Electronic Manufacturing",
  "Entertainment",
  "Environmental Services",
  "Events Services",
  "Financial Services",
  "Food & Beverages",
  "Food Production",
  "Furniture",
  "Government Administration",
  "Graphic Design",
  "Health, Wellness & Fitness",
  "Higher Education",
  "Hospital & Health Care",
  "Hospitality",
  "Human Resources",
  "Industrial Automation",
  "Information Services",
  "Information Technology & Services",
  "Insurance",
  "Internet",
  "Investment Banking",
  "Investment Management",
  "Law Practice",
  "Legal Services",
  "Leisure, Travel & Tourism",
  "Logistics & Supply Chain",
  "Luxury Goods & Jewelry",
  "Machinery",
  "Management Consulting",
  "Market Research",
  "Marketing & Advertising",
  "Mechanical or Industrial Engineering",
  "Media Production",
  "Medical Devices",
  "Medical Practice",
  "Mental Health Care",
  "Mining & Metals",
  "Non-Profit Organization Management",
  "Oil & Energy",
  "Online Media",
  "Outsourcing/Offshoring",
  "Pharmaceuticals",
  "Photography",
  "Professional Training & Coaching",
  "Public Relations & Communications",
  "Publishing",
  "Real Estate",
  "Recreation & Sports",
  "Renewables & Environment",
  "Research",
  "Restaurants",
  "Retail",
  "Security & Investigations",
  "Semiconductors",
  "Staffing & Recruiting",
  "Telecommunications",
  "Transportation/Trucking/Railroad",
  "Utilities",
  "Venture Capital & Private Equity",
  "Warehousing",
  "Wholesale",
  "Wine & Spirits",
  "Wireless",
  "Writing & Editing",
] as const;

const INDUSTRY_CANONICAL_MAP: Map<string, string> = new Map(
  PIPELINE_LABS_INDUSTRIES.map((ind) => [ind.toLowerCase(), ind])
);

/**
 * Matches a user-supplied industry string strictly (case-insensitive) against the 93 valid
 * Pipeline Labs industry enums. Returns the exact enum casing if valid, or null otherwise.
 */
export function matchPipelineLabsIndustry(raw?: string | null): string | null {
  if (!raw || typeof raw !== "string") return null;
  const clean = raw.trim().replace(/\s+/g, " ");
  if (!clean) return null;
  return INDUSTRY_CANONICAL_MAP.get(clean.toLowerCase()) ?? null;
}

export const PIPELINE_LABS_COUNTRIES: Array<{ code: string; name: string }> = [
  { code: "US", name: "United States" },
  { code: "GB", name: "United Kingdom" },
  { code: "CA", name: "Canada" },
  { code: "AU", name: "Australia" },
  { code: "BD", name: "Bangladesh" },
  { code: "DE", name: "Germany" },
  { code: "FR", name: "France" },
  { code: "IN", name: "India" },
  { code: "AE", name: "United Arab Emirates" },
  { code: "SG", name: "Singapore" },
  { code: "NL", name: "Netherlands" },
  { code: "ES", name: "Spain" },
  { code: "IT", name: "Italy" },
  { code: "BR", name: "Brazil" },
  { code: "MX", name: "Mexico" },
  { code: "NZ", name: "New Zealand" },
  { code: "IE", name: "Ireland" },
  { code: "ZA", name: "South Africa" },
  { code: "PH", name: "Philippines" },
  { code: "MY", name: "Malaysia" },
  { code: "PK", name: "Pakistan" },
  { code: "NG", name: "Nigeria" },
  { code: "SA", name: "Saudi Arabia" },
];

const COUNTRY_CODE_TO_FULL_NAME: Record<string, string> = PIPELINE_LABS_COUNTRIES.reduce(
  (acc, c) => {
    acc[c.code.toUpperCase()] = c.name;
    acc[c.name.toLowerCase()] = c.name;
    return acc;
  },
  {
    USA: "United States",
    UK: "United Kingdom",
    UAE: "United Arab Emirates",
  } as Record<string, string>
);

export function normalizeCountryFullName(input?: string | null): string | undefined {
  if (!input || typeof input !== "string") return undefined;
  const trimmed = input.trim();
  if (!trimmed) return undefined;
  return (
    COUNTRY_CODE_TO_FULL_NAME[trimmed.toUpperCase()] ||
    COUNTRY_CODE_TO_FULL_NAME[trimmed.toLowerCase()] ||
    trimmed
  );
}

export const US_STATE_CODE_TO_FULL_NAME: Record<string, string> = {
  AL: "Alabama",
  AK: "Alaska",
  AZ: "Arizona",
  AR: "Arkansas",
  CA: "California",
  CO: "Colorado",
  CT: "Connecticut",
  DE: "Delaware",
  DC: "District of Columbia",
  FL: "Florida",
  GA: "Georgia",
  HI: "Hawaii",
  ID: "Idaho",
  IL: "Illinois",
  IN: "Indiana",
  IA: "Iowa",
  KS: "Kansas",
  KY: "Kentucky",
  LA: "Louisiana",
  ME: "Maine",
  MD: "Maryland",
  MA: "Massachusetts",
  MI: "Michigan",
  MN: "Minnesota",
  MS: "Mississippi",
  MO: "Missouri",
  MT: "Montana",
  NE: "Nebraska",
  NV: "Nevada",
  NH: "New Hampshire",
  NJ: "New Jersey",
  NM: "New Mexico",
  NY: "New York",
  NC: "North Carolina",
  ND: "North Dakota",
  OH: "Ohio",
  OK: "Oklahoma",
  OR: "Oregon",
  PA: "Pennsylvania",
  RI: "Rhode Island",
  SC: "South Carolina",
  SD: "South Dakota",
  TN: "Tennessee",
  TX: "Texas",
  UT: "Utah",
  VT: "Vermont",
  VA: "Virginia",
  WA: "Washington",
  WV: "West Virginia",
  WI: "Wisconsin",
  WY: "Wyoming",
};

export const US_STATE_NAME_TO_CODE: Record<string, string> = Object.entries(
  US_STATE_CODE_TO_FULL_NAME
).reduce((acc, [code, name]) => {
  acc[name.toLowerCase()] = code;
  return acc;
}, {} as Record<string, string>);

function toTitleCaseWords(value: string, preserveShortAcronyms = true): string {
  return value
    .trim()
    .replace(/\s+/g, " ")
    .split(" ")
    .filter(Boolean)
    .map((word) => {
      if (
        preserveShortAcronyms &&
        word.length <= 3 &&
        word === word.toUpperCase() &&
        /^[A-Z0-9&]+$/.test(word)
      ) {
        return word;
      }
      return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
    })
    .join(" ");
}

/**
 * Normalizes a US 2-letter state code (e.g. "TX") or full state name ("texas")
 * into full Title Case state name ("Texas") expected by Pipeline Labs.
 */
export function normalizeStateFullName(input?: string | null): string | undefined {
  if (!input || typeof input !== "string") return undefined;
  const trimmed = input.trim().replace(/\s+/g, " ");
  if (!trimmed) return undefined;

  const upper = trimmed.toUpperCase();
  if (US_STATE_CODE_TO_FULL_NAME[upper]) {
    return US_STATE_CODE_TO_FULL_NAME[upper];
  }

  const code = US_STATE_NAME_TO_CODE[trimmed.toLowerCase()];
  if (code && US_STATE_CODE_TO_FULL_NAME[code]) {
    return US_STATE_CODE_TO_FULL_NAME[code];
  }

  return toTitleCaseWords(trimmed);
}

const INVALID_COMPANY_NAME_VALUES = new Set([
  "not set",
  "n/a",
  "na",
  "none",
  "null",
  "undefined",
  "unknown",
  "-",
  "—",
  "company",
]);

/**
 * Cleans malformed/empty/"not set" company names by deriving a clean readable name from
 * companyDomain when needed, collapsing double spaces, and applying clean Title Case
 * so cold outreach variables like {{companyName}} never look broken.
 */
export function cleanCompanyName(rawName?: string | null, domain?: string | null): string {
  const cleanedRaw = typeof rawName === "string" ? rawName.trim().replace(/\s+/g, " ") : "";
  const isInvalid =
    !cleanedRaw ||
    INVALID_COMPANY_NAME_VALUES.has(cleanedRaw.toLowerCase()) ||
    /^not\s+set$/i.test(cleanedRaw);

  if (!isInvalid) {
    // Preserve intentional uppercase acronyms/mixed brand casing when reasonable,
    // while fixing ALL-CAPS or all-lowercase strings and collapsing spaces.
    const isAllLower = cleanedRaw === cleanedRaw.toLowerCase();
    const isAllUpper = cleanedRaw === cleanedRaw.toUpperCase() && cleanedRaw.length > 4;
    if (isAllLower || isAllUpper) {
      return toTitleCaseWords(cleanedRaw, !isAllUpper);
    }
    return cleanedRaw;
  }

  if (domain && typeof domain === "string") {
    let host = domain.trim().toLowerCase();
    host = host.replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
    // Strip common TLDs (including two-part ccTLDs like .co.uk)
    const stripped = host
      .replace(/\.(co|com|org|net|edu|gov)\.[a-z]{2}$/i, "")
      .replace(/\.[a-z]{2,10}$/i, "");
    const primaryLabel = stripped.split(".")[0] || "";
    const readable = primaryLabel.replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
    if (readable) {
      return toTitleCaseWords(readable);
    }
  }

  return "Unknown Company";
}
