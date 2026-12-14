import sanitizeHtml from "sanitize-html";

const SAFE_COLOR_RE = /^(?:#[0-9a-f]{3,8}|rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\)|rgba\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*(?:0|1|0?\.\d+)\s*\)|[a-z]{3,20})$/i;
const SAFE_SIZE_RE = /^\d+(?:\.\d+)?(?:px|pt|em|rem|%)?$/i;
const SAFE_SPACING_RE = /^(?:\d+(?:\.\d+)?(?:px|pt|em|rem|%)|auto)(?:\s+(?:\d+(?:\.\d+)?(?:px|pt|em|rem|%)|auto)){0,3}$/i;

/**
 * Sanitizes inbound HTML email bodies using sanitize-html allowlist.
 * - Removes all scripts, iframes, objects, forms, event handlers, and javascript: URIs.
 * - Blocks all remote images (<img> stripped) and CSS url(...) by default.
 */
export function sanitizeInboundEmailHtml(rawHtml: string): string {
  if (!rawHtml || typeof rawHtml !== "string") return "";

  return sanitizeHtml(rawHtml, {
    allowedTags: [
      "p",
      "br",
      "div",
      "span",
      "a",
      "b",
      "strong",
      "i",
      "em",
      "u",
      "s",
      "strike",
      "blockquote",
      "pre",
      "code",
      "ul",
      "ol",
      "li",
      "h1",
      "h2",
      "h3",
      "h4",
      "h5",
      "h6",
      "hr",
      "table",
      "thead",
      "tbody",
      "tfoot",
      "tr",
      "th",
      "td",
      "caption",
      "col",
      "colgroup",
      "small",
      "sub",
      "sup",
    ],
    allowedAttributes: {
      a: ["href", "title", "target", "rel"],
      "*": ["dir", "lang", "align", "valign", "colspan", "rowspan", "style"],
    },
    allowedSchemes: ["http", "https", "mailto"],
    allowedSchemesByTag: {
      a: ["http", "https", "mailto"],
    },
    allowProtocolRelative: false,
    disallowedTagsMode: "discard",
    allowedStyles: {
      "*": {
        color: [SAFE_COLOR_RE],
        "background-color": [SAFE_COLOR_RE],
        "font-size": [SAFE_SIZE_RE],
        "font-weight": [/^(?:normal|bold|bolder|lighter|[1-9]00)$/i],
        "font-style": [/^(?:normal|italic|oblique)$/i],
        "text-align": [/^(?:left|right|center|justify)$/i],
        "text-decoration": [/^(?:none|underline|line-through)$/i],
        "line-height": [SAFE_SIZE_RE],
        margin: [SAFE_SPACING_RE],
        "margin-top": [SAFE_SPACING_RE],
        "margin-right": [SAFE_SPACING_RE],
        "margin-bottom": [SAFE_SPACING_RE],
        "margin-left": [SAFE_SPACING_RE],
        padding: [SAFE_SPACING_RE],
        "padding-top": [SAFE_SPACING_RE],
        "padding-right": [SAFE_SPACING_RE],
        "padding-bottom": [SAFE_SPACING_RE],
        "padding-left": [SAFE_SPACING_RE],
      },
    },
    transformTags: {
      a: (tagName, attribs) => ({
        tagName,
        attribs: {
          ...attribs,
          target: "_blank",
          rel: "noopener noreferrer nofollow",
        },
      }),
    },
  }).trim();
}

/**
 * Wraps already-sanitized email HTML for rendering inside a sandboxed <iframe srcDoc>.
 * Enforces an inner iframe meta CSP blocking scripts, images, frames, and network fetches.
 */
export function buildSandboxedEmailSrcDoc(sanitizedHtml: string): string {
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'none'; script-src 'none'; connect-src 'none'; frame-src 'none'; object-src 'none';" />
  <style>
    html, body {
      margin: 0;
      padding: 0;
      background: transparent;
      color: #18181b;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      font-size: 14px;
      line-height: 1.55;
      word-break: break-word;
      overflow-wrap: anywhere;
    }
    p { margin: 0 0 10px 0; }
    p:last-child { margin-bottom: 0; }
    blockquote {
      margin: 10px 0;
      padding-left: 12px;
      border-left: 2px solid #d4d4d8;
      color: #52525b;
    }
    a { color: #047857; text-decoration: underline; }
    pre { white-space: pre-wrap; font-family: ui-monospace, monospace; font-size: 12px; }
    table { max-width: 100%; border-collapse: collapse; }
  </style>
</head>
<body>${sanitizedHtml}</body>
</html>`;
}

/**
 * Strips quoted reply threads and forwarded separators from plain text for clean inbox previews.
 */
export function stripQuotedText(rawText: string): string {
  if (!rawText || typeof rawText !== "string") return "";

  const normalized = rawText.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");
  const kept: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    // Stop at common quote headers ("On ... wrote:", Outlook separator, Original Message, Forwarded)
    if (
      /^on\s+.+wrote:\s*$/i.test(trimmed) ||
      /^-{4,}\s*original message\s*-{4,}$/i.test(trimmed) ||
      /^-{4,}\s*forwarded message\s*-{4,}$/i.test(trimmed) ||
      /^begin forwarded message:/i.test(trimmed) ||
      /^_{10,}$/.test(trimmed)
    ) {
      break;
    }

    // Two-line Gmail/Apple Mail quote header: "On <date>, <name> <email>" followed by "wrote:"
    if (
      /^on\s+.+/i.test(trimmed) &&
      i + 1 < lines.length &&
      /^.*wrote:\s*$/i.test(lines[i + 1].trim())
    ) {
      break;
    }

    // Outlook header block: From: ... followed soon by Sent:/Date:/To:/Subject:
    if (
      /^from:\s+.+/i.test(trimmed) &&
      i + 1 < lines.length &&
      /^(?:sent|date|to|subject):\s+/i.test(lines[i + 1].trim())
    ) {
      break;
    }

    // Skip individual '>' quoted lines
    if (trimmed.startsWith(">")) {
      continue;
    }

    kept.push(line);
  }

  const cleaned = kept
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();

  if (cleaned) return cleaned;

  // Fallback if entire message was quoted
  return normalized
    .split("\n")
    .map((l) => l.replace(/^>+\s?/, "").trim())
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

export function buildPreviewSnippet(bodyText: string, maxLen = 150): string {
  const stripped = stripQuotedText(bodyText);
  if (!stripped) return "";
  return stripped.slice(0, maxLen);
}

/**
 * Ensures a Message-ID token is wrapped in angle brackets `<...>`.
 */
export function normalizeRfcMessageId(raw?: string | null): string | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const match = trimmed.match(/<([^>\s]+)>/);
  const inner = (match ? match[1] : trimmed.replace(/^<+|>+$/g, "")).trim();
  if (!inner) return null;
  return `<${inner}>`;
}

/**
 * Extracts all `<id>` or whitespace-separated Message-ID tokens from References / In-Reply-To headers.
 */
export function parseMessageIdTokens(input: Array<unknown> | unknown): string[] {
  const arr = Array.isArray(input) ? input : [input];
  const seen = new Set<string>();
  const out: string[] = [];

  const pushToken = (raw: string) => {
    const normalized = normalizeRfcMessageId(raw);
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      out.push(normalized);
    }
  };

  for (const item of arr) {
    if (!item) continue;
    if (Array.isArray(item)) {
      for (const sub of item) {
        if (typeof sub === "string") {
          const matches = sub.match(/<[^>]+>/g);
          if (matches) matches.forEach(pushToken);
          else sub.split(/\s+/).forEach(pushToken);
        }
      }
    } else if (typeof item === "string") {
      const matches = item.match(/<[^>]+>/g);
      if (matches) matches.forEach(pushToken);
      else item.split(/\s+/).forEach(pushToken);
    }
  }

  return out;
}

/**
 * Builds a clean "Re: ..." subject without duplicating existing Re: prefixes.
 */
export function buildReplySubject(originalSubject?: string | null): string {
  const raw = (originalSubject || "").trim();
  if (!raw) return "Re: (no subject)";
  const stripped = raw.replace(/^(?:re:\s*)+/i, "").trim();
  return stripped ? `Re: ${stripped}` : "Re: (no subject)";
}

/**
 * Computes RFC-5322 In-Reply-To and References headers from ordered thread messages.
 */
export function buildThreadingHeaders(
  messages: Array<{
    message_id?: string | null;
    in_reply_to?: string | null;
    references?: string | null;
  }>,
  fallbackMessageId?: string | null
): { inReplyTo: string | null; references: string | null } {
  const refsOrder: string[] = [];
  const seen = new Set<string>();

  const addRef = (token: string | null) => {
    if (token && !seen.has(token)) {
      seen.add(token);
      refsOrder.push(token);
    }
  };

  let latestMessageId: string | null = null;

  for (const msg of messages) {
    for (const token of parseMessageIdTokens([msg.references, msg.in_reply_to])) {
      addRef(token);
    }
    const msgId = normalizeRfcMessageId(msg.message_id);
    if (msgId) {
      addRef(msgId);
      latestMessageId = msgId;
    }
  }

  const fallbackNormalized = normalizeRfcMessageId(fallbackMessageId);
  if (fallbackNormalized) {
    addRef(fallbackNormalized);
  }

  const inReplyTo = latestMessageId || fallbackNormalized || null;
  if (inReplyTo) {
    addRef(inReplyTo);
  }

  return {
    inReplyTo,
    references: refsOrder.length > 0 ? refsOrder.join(" ") : null,
  };
}
