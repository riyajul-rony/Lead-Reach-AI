export type ThemeMode = "light" | "dark";

export const THEME_COOKIE_NAME = "leadreach_theme";
export const LEGACY_THEME_COOKIE_NAME = "autohub_theme";
export const THEME_CHANGE_EVENT = "leadreach-theme-change";
export const THEME_COOKIE_MAX_AGE = 31536000;

export function normalizeThemeValue(value: unknown): ThemeMode | null {
  if (value === "light" || value === "dark") {
    return value;
  }
  return null;
}

export function resolveServerTheme(cookieStore: {
  get: (name: string) => { value?: string } | undefined;
}): ThemeMode {
  const primary = normalizeThemeValue(cookieStore.get(THEME_COOKIE_NAME)?.value);
  if (primary) return primary;
  const legacy = normalizeThemeValue(cookieStore.get(LEGACY_THEME_COOKIE_NAME)?.value);
  if (legacy) return legacy;
  return "dark";
}

function readSingleCookie(cookieString: string, name: string): ThemeMode | null {
  if (!cookieString) return null;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = cookieString.match(new RegExp(`(?:^|;\\s*)${escaped}=([^;]*)`));
  if (!match || !match[1]) return null;
  try {
    return normalizeThemeValue(decodeURIComponent(match[1].trim()));
  } catch {
    return normalizeThemeValue(match[1].trim());
  }
}

export function readThemeCookieFromString(cookieString: string): ThemeMode | null {
  return (
    readSingleCookie(cookieString, THEME_COOKIE_NAME) ??
    readSingleCookie(cookieString, LEGACY_THEME_COOKIE_NAME)
  );
}

export function readThemeFromStorage(
  storage?: Pick<Storage, "getItem"> | null
): ThemeMode | null {
  if (!storage) return null;
  try {
    return (
      normalizeThemeValue(storage.getItem(THEME_COOKIE_NAME)) ??
      normalizeThemeValue(storage.getItem(LEGACY_THEME_COOKIE_NAME))
    );
  } catch {
    return null;
  }
}

export function getSystemThemePreference(win?: {
  matchMedia?: (query: string) => { matches: boolean };
}): ThemeMode {
  try {
    if (win?.matchMedia?.("(prefers-color-scheme: light)")?.matches) {
      return "light";
    }
    if (win?.matchMedia?.("(prefers-color-scheme: dark)")?.matches) {
      return "dark";
    }
  } catch {
    // Fallback to dark when matchMedia is unavailable
  }
  return "dark";
}

export function hasSavedThemePreference(opts?: {
  cookieString?: string;
  storage?: Pick<Storage, "getItem"> | null;
}): boolean {
  const cookieStr =
    opts?.cookieString ?? (typeof document !== "undefined" ? document.cookie : "");
  const storage =
    opts?.storage !== undefined
      ? opts.storage
      : typeof window !== "undefined"
        ? window.localStorage
        : null;
  return Boolean(readThemeCookieFromString(cookieStr) || readThemeFromStorage(storage));
}

export function resolveClientTheme(opts?: {
  cookieString?: string;
  storage?: Pick<Storage, "getItem"> | null;
  matchMedia?: (query: string) => { matches: boolean };
}): ThemeMode {
  const cookieStr =
    opts?.cookieString ?? (typeof document !== "undefined" ? document.cookie : "");
  const fromCookie = readThemeCookieFromString(cookieStr);
  if (fromCookie) return fromCookie;

  const storage =
    opts?.storage !== undefined
      ? opts.storage
      : typeof window !== "undefined"
        ? window.localStorage
        : null;
  const fromStorage = readThemeFromStorage(storage);
  if (fromStorage) return fromStorage;

  const mm =
    opts?.matchMedia ??
    (typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia.bind(window)
      : undefined);
  return getSystemThemePreference(mm ? { matchMedia: mm } : undefined);
}

export function applyThemeToDocument(
  theme: ThemeMode,
  doc: Pick<Document, "documentElement"> | undefined = typeof document !== "undefined"
    ? document
    : undefined
): void {
  if (!doc?.documentElement) return;
  doc.documentElement.setAttribute("data-theme", theme);
  if (doc.documentElement.style) {
    doc.documentElement.style.colorScheme = theme;
  }
}

export function persistAndBroadcastTheme(
  theme: ThemeMode,
  opts?: {
    doc?: Document;
    storage?: Pick<Storage, "setItem"> | null;
    win?: Window;
  }
): void {
  const doc = opts?.doc ?? (typeof document !== "undefined" ? document : undefined);
  const win = opts?.win ?? (typeof window !== "undefined" ? window : undefined);
  const storage =
    opts?.storage !== undefined
      ? opts.storage
      : win?.localStorage;

  applyThemeToDocument(theme, doc);

  try {
    storage?.setItem(THEME_COOKIE_NAME, theme);
  } catch {
    // Ignore storage quota or private-mode errors
  }

  try {
    if (doc) {
      doc.cookie = `${THEME_COOKIE_NAME}=${theme}; path=/; max-age=${THEME_COOKIE_MAX_AGE}; SameSite=Lax`;
    }
  } catch {
    // Ignore cookie write errors
  }

  try {
    if (win && typeof win.dispatchEvent === "function" && typeof CustomEvent === "function") {
      win.dispatchEvent(new CustomEvent(THEME_CHANGE_EVENT, { detail: theme }));
    }
  } catch {
    // Ignore CustomEvent errors in non-DOM test environments
  }
}

/**
 * Tiny synchronous pre-paint script run in <head>.
 * Priority: saved cookie (leadreach_theme -> autohub_theme) -> saved localStorage -> system prefers-color-scheme.
 * Never writes cookies or localStorage automatically so unset users continue tracking OS theme changes.
 */
export const THEME_PRE_PAINT_SCRIPT = `(function(){try{var m=document.cookie.match(/(?:^|;\\s*)leadreach_theme=(light|dark)(?:;|$)/)||document.cookie.match(/(?:^|;\\s*)autohub_theme=(light|dark)(?:;|$)/);var t=m&&m[1];if(!t){try{var ls=localStorage.getItem('leadreach_theme')||localStorage.getItem('autohub_theme');if(ls==='light'||ls==='dark')t=ls;}catch(e){}}if(!t){try{t=window.matchMedia&&window.matchMedia('(prefers-color-scheme: light)').matches?'light':'dark';}catch(e){t='dark';}}if(t!=='light'&&t!=='dark')t='dark';document.documentElement.setAttribute('data-theme',t);document.documentElement.style.colorScheme=t;}catch(e){try{document.documentElement.setAttribute('data-theme','dark');}catch(_){}}})();`;
