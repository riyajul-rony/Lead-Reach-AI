"use client";

import React, { useEffect, useState } from "react";
import { Sun, Moon } from "lucide-react";
import {
  applyThemeToDocument,
  hasSavedThemePreference,
  LEGACY_THEME_COOKIE_NAME,
  persistAndBroadcastTheme,
  resolveClientTheme,
  THEME_CHANGE_EVENT,
  THEME_COOKIE_NAME,
  type ThemeMode,
} from "@/lib/theme";

export interface ThemeToggleProps {
  className?: string;
}

export const ThemeToggle: React.FC<ThemeToggleProps> = ({ className = "" }) => {
  const [theme, setTheme] = useState<ThemeMode>("dark");
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
    const resolved = resolveClientTheme();
    setTheme(resolved);
    applyThemeToDocument(resolved);

    const onThemeEvent = (ev: Event) => {
      const next = (ev as CustomEvent<ThemeMode>)?.detail;
      if (next === "light" || next === "dark") {
        setTheme(next);
      } else {
        setTheme(resolveClientTheme());
      }
    };

    const onStorage = (ev: StorageEvent) => {
      if (
        ev.key === null ||
        ev.key === THEME_COOKIE_NAME ||
        ev.key === LEGACY_THEME_COOKIE_NAME
      ) {
        const synced = resolveClientTheme();
        setTheme(synced);
        applyThemeToDocument(synced);
      }
    };

    window.addEventListener(THEME_CHANGE_EVENT, onThemeEvent);
    window.addEventListener("storage", onStorage);

    const mediaQuery =
      typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-color-scheme: dark)")
        : null;
    const onSystemChange = () => {
      // Only follow OS theme live when user has not explicitly saved a preference.
      if (!hasSavedThemePreference()) {
        const systemResolved = resolveClientTheme();
        setTheme(systemResolved);
        applyThemeToDocument(systemResolved);
      }
    };
    mediaQuery?.addEventListener?.("change", onSystemChange);

    return () => {
      window.removeEventListener(THEME_CHANGE_EVENT, onThemeEvent);
      window.removeEventListener("storage", onStorage);
      mediaQuery?.removeEventListener?.("change", onSystemChange);
    };
  }, []);

  const toggleTheme = () => {
    const domTheme =
      typeof document !== "undefined"
        ? document.documentElement.getAttribute("data-theme")
        : null;
    const active: ThemeMode =
      domTheme === "light" || domTheme === "dark" ? domTheme : resolveClientTheme();
    const next: ThemeMode = active === "dark" ? "light" : "dark";
    setTheme(next);
    persistAndBroadcastTheme(next);
  };

  return (
    <button
      type="button"
      onClick={toggleTheme}
      aria-label={
        mounted
          ? `Switch to ${theme === "dark" ? "light" : "dark"} theme`
          : "Toggle theme"
      }
      title={
        mounted
          ? `Switch to ${theme === "dark" ? "light" : "dark"} theme`
          : "Toggle theme"
      }
      className={`w-8 h-8 rounded-[6px] border border-border bg-surface text-text-subtle hover:text-text hover:bg-surface-hover flex items-center justify-center transition-colors cursor-pointer select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${className}`}
    >
      {/* Pure CSS visibility matching html[data-theme] eliminates hydration icon flash/jump */}
      <Sun className="w-4 h-4 hidden dark:block" strokeWidth={1.5} />
      <Moon className="w-4 h-4 block dark:hidden" strokeWidth={1.5} />
    </button>
  );
};

ThemeToggle.displayName = "ThemeToggle";
