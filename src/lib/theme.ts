/**
 * Theme contract (ux charter §4.1, roadmap R-05). Dark is the default;
 * light is fully supported. The `data-theme` attribute on <html> is the
 * single source of truth at runtime. Persistence is two-layered:
 *
 * - settings KV key `theme` (SQLite, via /api/settings) — the durable,
 *   user-chosen preference;
 * - localStorage `THEME_STORAGE_KEY` — a same-browser mirror read by the
 *   inline boot script so the persisted choice applies before first paint
 *   (the Next.js preventing-flash-before-hydration pattern). ThemeSync
 *   reconciles a fresh browser profile from the KV after mount.
 *
 * Pure module: shared by the boot script, the settings page, the command
 * palette action and tests.
 */

export type Theme = "dark" | "light";

export const DEFAULT_THEME: Theme = "dark";

// Renamed with the F-10 rebrand; an old "dealscout-theme" mirror is simply
// ignored — ThemeSync restores the persisted KV choice after mount.
export const THEME_STORAGE_KEY = "dealdigga-theme";

/** Anything that is not exactly "light" renders dark (charter default). */
export function normalizeTheme(value: unknown): Theme {
  return value === "light" ? "light" : DEFAULT_THEME;
}

/**
 * Runs synchronously in <head> during HTML parsing, before first paint.
 * The server always renders data-theme="dark"; only a persisted "light"
 * needs correcting, so the no-preference path touches nothing.
 */
export const THEME_BOOT_SCRIPT = `(function(){try{if(localStorage.getItem("${THEME_STORAGE_KEY}")==="light")document.documentElement.setAttribute("data-theme","light")}catch(e){}})()`;

/** Currently applied theme (what the user sees right now). */
export function currentTheme(): Theme {
  if (typeof document === "undefined") return DEFAULT_THEME;
  return normalizeTheme(document.documentElement.getAttribute("data-theme"));
}

/** Apply to the live document and mirror for the next boot's first paint. */
export function applyTheme(theme: Theme): void {
  document.documentElement.setAttribute("data-theme", theme);
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Storage unavailable (private mode etc.) — the KV still persists.
  }
}

/**
 * Apply + persist to the settings KV. Resolves to true when the server
 * acknowledged the write; the visual change applies regardless (a theme
 * switch is trivially reversible — §1.3-class), so callers only need the
 * result to report persistence honestly.
 */
export async function setTheme(theme: Theme): Promise<boolean> {
  applyTheme(theme);
  try {
    const res = await fetch("/api/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ theme }),
    });
    return res.ok;
  } catch {
    return false;
  }
}
