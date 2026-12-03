const MID_NAME_PARTICLES = new Set([
  "de",
  "da",
  "di",
  "do",
  "dos",
  "das",
  "del",
  "della",
  "van",
  "von",
  "der",
  "den",
  "ten",
  "ter",
  "la",
  "le",
  "du",
  "des",
  "bin",
  "binti",
  "ibn",
  "abu",
]);

const HAS_UPPER_LATIN = /\p{Lu}/u;
const HAS_LOWER_LATIN = /\p{Ll}/u;
const DOTTED_INITIALS_RE = /^(?:\p{L}\.)+\p{L}?$/u;
const SINGLE_LETTER_RE = /^\p{L}$/u;
const MC_PREFIX_RE = /^mc(\p{L}{2,})$/iu;

function capitalizeFirst(value: string): string {
  if (!value) return value;
  const chars = Array.from(value);
  const [first, ...rest] = chars;
  return first.toLocaleUpperCase("en-US") + rest.join("").toLocaleLowerCase("en-US");
}

function formatSimpleToken(token: string): string {
  if (!token) return token;

  // Initials like "j.r.", "j.k.", "j.", or single-letter middle initial "b"
  if (DOTTED_INITIALS_RE.test(token) || SINGLE_LETTER_RE.test(token)) {
    return token.toLocaleUpperCase("en-US");
  }

  // Handle special "Mc" prefix only (explicitly no "Mac" rule)
  const mcMatch = token.match(MC_PREFIX_RE);
  if (mcMatch) {
    return `Mc${capitalizeFirst(mcMatch[1])}`;
  }

  return capitalizeFirst(token);
}

function formatApostropheToken(token: string): string {
  if (!token) return token;
  if (!token.includes("'") && !token.includes("’")) {
    return formatSimpleToken(token);
  }

  const parts = token.split(/(['’])/);
  return parts
    .map((part, idx) => {
      if (part === "'" || part === "’" || !part) return part;
      // Preserve single-letter "'s" suffix if it ever appears at end
      if (idx === parts.length - 1 && part.length === 1 && part.toLowerCase() === "s") {
        return part.toLocaleLowerCase("en-US");
      }
      return formatSimpleToken(part);
    })
    .join("");
}

function formatWord(word: string, wordIndex: number, totalWords: number): string {
  if (!word) return word;
  const lower = word.toLocaleLowerCase("en-US");

  // Particles inside a multi-word name stay lowercase, except leading word (wordIndex === 0)
  // and final word (prevents altering single-syllable surnames like "Minh Le" or "Kevin Do").
  if (wordIndex > 0 && wordIndex < totalWords - 1 && MID_NAME_PARTICLES.has(lower)) {
    return lower;
  }

  // "al-" prefix particle (e.g., "Al-Mansoor" at start vs "Tariq al-Mansoor" mid-name)
  if (lower.startsWith("al-") && word.length > 3) {
    const rest = word.slice(3);
    const formattedRest = rest
      .split("-")
      .map((seg) => formatApostropheToken(seg))
      .join("-");
    return `${wordIndex === 0 ? "Al" : "al"}-${formattedRest}`;
  }

  // Hyphenated names (e.g., "anne-marie" -> "Anne-Marie")
  if (word.includes("-")) {
    return word
      .split("-")
      .map((seg) => formatApostropheToken(seg))
      .join("-");
  }

  return formatApostropheToken(word);
}

/**
 * Normalizes all-lowercase or all-uppercase person names to proper case while
 * leaving already mixed-case names unchanged.
 */
export function normalizePersonName(rawName?: string | null): string {
  if (typeof rawName !== "string") return "";
  const collapsed = rawName.trim().replace(/\s+/g, " ");
  if (!collapsed) return "";

  const hasUpper = HAS_UPPER_LATIN.test(collapsed);
  const hasLower = HAS_LOWER_LATIN.test(collapsed);

  // Do not modify names that already contain intentional mixed case
  if (hasUpper && hasLower) {
    return collapsed;
  }
  if (!hasUpper && !hasLower) {
    return collapsed;
  }

  const words = collapsed.split(" ");
  return words.map((word, idx) => formatWord(word, idx, words.length)).join(" ");
}

/**
 * Extracts the normalized first name for merge tags like {{first_name}}.
 */
export function extractPersonFirstName(rawName?: string | null): string {
  const normalized = normalizePersonName(rawName);
  if (!normalized) return "";
  return normalized.split(/\s+/)[0] || "";
}
