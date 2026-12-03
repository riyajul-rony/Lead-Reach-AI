export type LeadSeniority =
  | "Founder/CXO"
  | "VP"
  | "Director / Senior Leadership"
  | "Manager"
  | "Senior"
  | "Entry / Associate"
  | "Assistant / Support"
  | "Unknown";

// Strict exclusion rules: evaluated BEFORE executive/leadership matching using word boundaries.
const ASSISTANT_SUPPORT_EXCLUSIONS: RegExp[] = [
  /\bexecutive\s+assistant\b/i,
  /\bpersonal\s+assistant\b/i,
  /\badmin(?:istrative)?\s+assistant\b/i,
  /\bassistant\s+to\b/i,
  /\bassistant\b/i,
  /\bp\.?\s*a\.?\b/i,
  /\bsecretary\b/i,
  /\baide\b/i,
  /\breceptionist\b/i,
];

const ENTRY_ASSOCIATE_EXCLUSIONS: RegExp[] = [
  /\bintern\b/i,
  /\binternship\b/i,
  /\btrainee\b/i,
  /\bapprentice\b/i,
  /\bassociate\b/i,
  /\bcoordinator\b/i,
  /\bspecialist\b/i,
  /\banalyst\b/i,
  /\bjunior\b/i,
  /\bjr\.?\b/i,
  /\baccount\s+executive\b/i,
  /\bbusiness\s+development\b/i,
  /\bsales\s+rep(?:resentative)?\b/i,
];

// Chief of Staff is specifically categorized under Director / Senior Leadership (never Founder/CXO).
const DIRECTOR_SENIOR_LEADERSHIP_PATTERNS: RegExp[] = [
  /\bchief\s+of\s+staff\b/i,
  /\bdirector\b/i,
  /\bhead\s+of\b/i,
  /\bprincipal\b/i,
];

// VP patterns are checked before President so "Vice President" never matches "President".
const VP_PATTERNS: RegExp[] = [
  /\b(?:e\.?v\.?p\.?|s\.?v\.?p\.?|a\.?v\.?p\.?|v\.?p\.?)\b/i,
  /\bvice[\s-]+president\b/i,
];

const FOUNDER_CXO_PATTERNS: RegExp[] = [
  /\bco[\s-]*founder\b/i,
  /\bfounder\b/i,
  /\bco[\s-]*owner\b/i,
  /\bowner\b/i,
  /\b(?:ceo|cfo|coo|cto|cmo|cio|ciso|cro|cpo|cso|cco|cxo)\b/i,
  /\bchief\s+(?:executive|financial|operating|operation|technology|technical|marketing|revenue|information|security|product|strategy|commercial|medical|legal|people|growth|data|digital|analytics|risk|compliance|human)\s+officer\b/i,
  /\bmanaging\s+partner\b/i,
  /\bmanaging\s+director\b/i,
  /\bgeneral\s+partner\b/i,
  /\bpresident\b/i,
];

const MANAGER_PATTERNS: RegExp[] = [
  /\bmanager\b/i,
  /\bmgr\b/i,
  /\bteam\s+lead\b/i,
  /\bdepartment\s+lead\b/i,
];

const SENIOR_IC_PATTERNS: RegExp[] = [
  /\bsenior\b/i,
  /\bsr\.?\b/i,
  /\bstaff\b/i,
  /\barchitect\b/i,
  /\blead\b/i,
];

function mapRawSeniorityFallback(rawSeniority?: string | null): LeadSeniority {
  if (!rawSeniority || typeof rawSeniority !== "string") return "Unknown";
  const clean = rawSeniority.trim().toLowerCase();
  if (!clean) return "Unknown";

  if (clean.includes("assistant") || clean.includes("support") || clean === "pa") {
    return "Assistant / Support";
  }
  if (clean === "founder/cxo" || clean === "founder" || clean === "c_suite" || clean === "c_level" || clean === "cxo" || clean === "owner") {
    return "Founder/CXO";
  }
  if (clean === "vp") return "VP";
  if (clean === "director" || clean === "director / senior leadership") {
    return "Director / Senior Leadership";
  }
  if (clean === "manager") return "Manager";
  if (clean === "senior" || clean === "staff") return "Senior";
  if (clean === "entry" || clean === "entry / associate" || clean === "associate" || clean === "intern") {
    return "Entry / Associate";
  }
  return "Unknown";
}

/**
 * Classifies a person's seniority strictly from their job title using word boundaries
 * with exclusion rules prioritized so assistants, associates, interns, and PAs are
 * never mislabelled as Founder/CXO.
 */
export function classifyLeadSeniority(
  jobTitle?: string | null,
  rawSeniority?: string | null
): LeadSeniority {
  const title = typeof jobTitle === "string" ? jobTitle.trim() : "";

  if (title) {
    // 1. Exclusions first — must never become Founder/CXO (or VP/Director)
    if (ASSISTANT_SUPPORT_EXCLUSIONS.some((re) => re.test(title))) {
      return "Assistant / Support";
    }
    if (ENTRY_ASSOCIATE_EXCLUSIONS.some((re) => re.test(title))) {
      return "Entry / Associate";
    }

    // 2. Chief of Staff and Director-tier leadership before C-suite/Chief checks
    if (DIRECTOR_SENIOR_LEADERSHIP_PATTERNS.some((re) => re.test(title))) {
      return "Director / Senior Leadership";
    }

    // 3. Vice President before President
    if (VP_PATTERNS.some((re) => re.test(title))) {
      return "VP";
    }

    // 4. Real Founders & C-Level Executives
    if (FOUNDER_CXO_PATTERNS.some((re) => re.test(title))) {
      return "Founder/CXO";
    }

    // 5. Managers
    if (MANAGER_PATTERNS.some((re) => re.test(title))) {
      return "Manager";
    }

    // 6. Senior individual contributors
    if (SENIOR_IC_PATTERNS.some((re) => re.test(title))) {
      return "Senior";
    }
  }

  return mapRawSeniorityFallback(rawSeniority);
}

/**
 * Returns true if the contact belongs to Assistant / Support and should not be chosen
 * as a company's primary outreach contact when a non-assistant decision maker exists.
 */
export function isAssistantSupportContact(
  title?: string | null,
  seniority?: string | null
): boolean {
  return classifyLeadSeniority(title, seniority) === "Assistant / Support";
}

/**
 * Stably re-orders a company's decision makers so non-Assistant contacts are preferred
 * as primary contacts whenever any exist, keeping relative order otherwise.
 */
export function orderDecisionMakersByPrimaryPriority<
  T extends { title?: string | null; seniority?: string | null; email?: string | null; [key: string]: any },
>(decisionMakers: T[]): T[] {
  if (!Array.isArray(decisionMakers) || decisionMakers.length <= 1) {
    return decisionMakers || [];
  }
  const nonAssistants: T[] = [];
  const assistants: T[] = [];

  for (const dm of decisionMakers) {
    if (isAssistantSupportContact(dm?.title, dm?.seniority)) {
      assistants.push(dm);
    } else {
      nonAssistants.push(dm);
    }
  }

  return [...nonAssistants, ...assistants];
}
