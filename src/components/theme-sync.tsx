"use client";

import { useEffect, useSyncExternalStore } from "react";
import {
  DEFAULT_THEME,
  applyTheme,
  currentTheme,
  normalizeTheme,
  type Theme,
} from "@/lib/theme";

function subscribeToThemeAttribute(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });
  return () => observer.disconnect();
}

/**
 * The theme currently applied to <html> — live, whichever surface changed it
 * (settings control, palette action, KV sync). SSR snapshot is the dark
 * default, so hydration always matches the server-rendered markup.
 */
export function useAppliedTheme(): Theme {
  return useSyncExternalStore(subscribeToThemeAttribute, currentTheme, () => DEFAULT_THEME);
}

/**
 * Reconciles the applied theme with the persisted settings-KV choice once
 * per app load (roadmap R-05). First paint is handled by the inline boot
 * script from the localStorage mirror; this covers the mirror-less case
 * (fresh browser profile, cleared storage) and keeps the mirror in step
 * with the KV. Renders nothing.
 */
export function ThemeSync() {
  useEffect(() => {
    const ctl = new AbortController();
    fetch("/api/settings", { signal: ctl.signal })
      .then((r) => r.json())
      .then((d: { settings?: { theme?: string } }) => {
        applyTheme(normalizeTheme(d.settings?.theme));
      })
      .catch(() => {
        // Offline/failed fetch: stay on the boot-script theme.
      });
    return () => ctl.abort();
  }, []);
  return null;
}
