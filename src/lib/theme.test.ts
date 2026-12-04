import { describe, it, expect, vi } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  THEME_COOKIE_NAME,
  LEGACY_THEME_COOKIE_NAME,
  THEME_CHANGE_EVENT,
  THEME_PRE_PAINT_SCRIPT,
  resolveServerTheme,
  resolveClientTheme,
  hasSavedThemePreference,
  persistAndBroadcastTheme,
} from "./theme";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import { readFileSync } from "node:fs";
import path from "node:path";

function runPrePaintScript(opts: {
  cookie?: string;
  storage?: Record<string, string | null>;
  prefersLight?: boolean;
}) {
  let currentCookie = opts.cookie ?? "";
  const store = new Map<string, string>();
  if (opts.storage) {
    for (const [k, v] of Object.entries(opts.storage)) {
      if (v != null) store.set(k, v);
    }
  }
  const attributes = new Map<string, string>();
  const style: Record<string, string> = {};
  let cookieWriteCount = 0;
  let storageWriteCount = 0;

  const mockDocument = {
    get cookie() {
      return currentCookie;
    },
    set cookie(v: string) {
      cookieWriteCount++;
      currentCookie = v;
    },
    documentElement: {
      setAttribute(name: string, value: string) {
        attributes.set(name, value);
      },
      getAttribute(name: string) {
        return attributes.get(name) ?? null;
      },
      style,
    },
  };

  const mockLocalStorage = {
    getItem(k: string) {
      return store.has(k) ? (store.get(k) as string) : null;
    },
    setItem(k: string, v: string) {
      storageWriteCount++;
      store.set(k, v);
    },
  };

  const mockWindow = {
    matchMedia: (query: string) => ({
      matches:
        query === "(prefers-color-scheme: light)"
          ? Boolean(opts.prefersLight)
          : !opts.prefersLight,
    }),
    localStorage: mockLocalStorage,
  };

  const fn = new Function(
    "window",
    "document",
    "localStorage",
    THEME_PRE_PAINT_SCRIPT
  );
  fn(mockWindow, mockDocument, mockLocalStorage);

  return {
    dataTheme: attributes.get("data-theme"),
    colorScheme: style.colorScheme,
    cookieWriteCount,
    storageWriteCount,
  };
}

describe("Prompt 15 (B-09): Theme Persistence, Pre-Paint Script & Multi-Tab Sync", () => {
  it("resolves server theme from leadreach_theme cookie with autohub_theme read fallback and dark default", () => {
    const mkStore = (entries: Record<string, string | undefined>) => ({
      get: (name: string) =>
        entries[name] !== undefined ? { value: entries[name] } : undefined,
    });

    expect(resolveServerTheme(mkStore({ [THEME_COOKIE_NAME]: "light" }))).toBe("light");
    expect(resolveServerTheme(mkStore({ [THEME_COOKIE_NAME]: "dark" }))).toBe("dark");
    expect(resolveServerTheme(mkStore({ [LEGACY_THEME_COOKIE_NAME]: "light" }))).toBe("light");
    expect(
      resolveServerTheme(
        mkStore({ [THEME_COOKIE_NAME]: "dark", [LEGACY_THEME_COOKIE_NAME]: "light" })
      )
    ).toBe("dark");
    expect(resolveServerTheme(mkStore({}))).toBe("dark");
    expect(resolveServerTheme(mkStore({ [THEME_COOKIE_NAME]: "invalid" }))).toBe("dark");
  });

  it("handles cookie present + localStorage empty without overwriting localStorage before paint", () => {
    const res = runPrePaintScript({
      cookie: "leadreach_theme=light",
      storage: {},
      prefersLight: false,
    });
    expect(res.dataTheme).toBe("light");
    expect(res.colorScheme).toBe("light");
    expect(res.cookieWriteCount).toBe(0);
    expect(res.storageWriteCount).toBe(0);
  });

  it("handles localStorage present + cookie empty before first paint without auto-writing cookie", () => {
    const res = runPrePaintScript({
      cookie: "",
      storage: { [THEME_COOKIE_NAME]: "light" },
      prefersLight: false,
    });
    expect(res.dataTheme).toBe("light");
    expect(res.cookieWriteCount).toBe(0);
    expect(res.storageWriteCount).toBe(0);

    const legacyLs = runPrePaintScript({
      cookie: "",
      storage: { [LEGACY_THEME_COOKIE_NAME]: "light" },
      prefersLight: false,
    });
    expect(legacyLs.dataTheme).toBe("light");
    expect(legacyLs.cookieWriteCount).toBe(0);
  });

  it("follows system prefers-color-scheme when both cookie and localStorage are empty and writes nothing", () => {
    const sysLight = runPrePaintScript({ cookie: "", storage: {}, prefersLight: true });
    expect(sysLight.dataTheme).toBe("light");
    expect(sysLight.cookieWriteCount).toBe(0);
    expect(sysLight.storageWriteCount).toBe(0);

    const sysDark = runPrePaintScript({ cookie: "", storage: {}, prefersLight: false });
    expect(sysDark.dataTheme).toBe("dark");
    expect(sysDark.cookieWriteCount).toBe(0);
    expect(sysDark.storageWriteCount).toBe(0);

    expect(hasSavedThemePreference({ cookieString: "", storage: null })).toBe(false);
    expect(
      resolveClientTheme({
        cookieString: "",
        storage: null,
        matchMedia: (q) => ({ matches: q === "(prefers-color-scheme: light)" }),
      })
    ).toBe("light");
  });

  it("prefers saved cookie when cookie and localStorage differ so SSR and pre-paint never flip", () => {
    const res = runPrePaintScript({
      cookie: `${LEGACY_THEME_COOKIE_NAME}=dark; ${THEME_COOKIE_NAME}=light`,
      storage: { [THEME_COOKIE_NAME]: "dark" },
      prefersLight: false,
    });
    expect(res.dataTheme).toBe("light");

    const clientVal = resolveClientTheme({
      cookieString: `${THEME_COOKIE_NAME}=light`,
      storage: { getItem: () => "dark" },
      matchMedia: () => ({ matches: false }),
    });
    expect(clientVal).toBe("light");
  });

  it("persists to leadreach_theme cookie + localStorage and broadcasts to sibling toggles/tabs", () => {
    const store = new Map<string, string>();
    const dispatchedEvents: string[] = [];
    let cookieStr = "";
    const attrs = new Map<string, string>();

    const mockDoc = {
      get cookie() {
        return cookieStr;
      },
      set cookie(v: string) {
        cookieStr = v;
      },
      documentElement: {
        setAttribute(k: string, v: string) {
          attrs.set(k, v);
        },
        style: {},
      },
    } as unknown as Document;

    const mockWin = {
      dispatchEvent: vi.fn((ev: Event) => {
        dispatchedEvents.push(ev.type);
        return true;
      }),
    } as unknown as Window;

    persistAndBroadcastTheme("light", {
      doc: mockDoc,
      storage: {
        setItem: (k, v) => {
          store.set(k, v);
        },
      },
      win: mockWin,
    });

    expect(attrs.get("data-theme")).toBe("light");
    expect(store.get(THEME_COOKIE_NAME)).toBe("light");
    expect(store.has(LEGACY_THEME_COOKIE_NAME)).toBe(false);
    expect(cookieStr).toContain(`${THEME_COOKIE_NAME}=light`);
    expect(cookieStr).toContain("SameSite=Lax");
    expect(cookieStr).toContain("path=/");
    expect(dispatchedEvents).toContain(THEME_CHANGE_EVENT);

    // Simulating a second tab / reload reading back from cookie or localStorage
    expect(
      resolveClientTheme({
        cookieString: cookieStr,
        storage: { getItem: (k) => store.get(k) ?? null },
      })
    ).toBe("light");
  });

  it("renders ThemeToggle without opacity jump and keeps RootLayout suppressHydrationWarning", () => {
    const html = renderToStaticMarkup(React.createElement(ThemeToggle));
    expect(html).not.toContain("opacity-50");
    expect(html).toContain("hidden dark:block");
    expect(html).toContain("block dark:hidden");

    const layoutSrc = readFileSync(
      path.join(process.cwd(), "src", "app", "layout.tsx"),
      "utf8"
    );
    expect(layoutSrc).toContain("suppressHydrationWarning");
    expect(layoutSrc).toContain("THEME_PRE_PAINT_SCRIPT");
    expect(layoutSrc).toContain("resolveServerTheme");
  });
});
