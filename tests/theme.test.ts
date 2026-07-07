import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import {
  DEFAULT_THEME,
  THEME_BOOT_SCRIPT,
  THEME_STORAGE_KEY,
  normalizeTheme,
} from "@/lib/theme";

/**
 * R-05 theme verification (ux charter §4.1/§4.4/§6):
 *  1. token parity — both theme blocks define the identical token set, and
 *     every custom property the app consumes resolves in BOTH themes;
 *  2. token purity — no raw palette values (hex/rgb/hsl/oklch or Tailwind
 *     palette classes) anywhere in src outside the sanctioned places;
 *  3. computed WCAG contrast for the §4.4 text tokens on their surfaces,
 *     in BOTH themes, parsed from globals.css (not hard-coded).
 *
 * Static analysis over the real source tree — the browser-independent
 * stand-in for "verified in dark *and* light" (§6.7).
 */

const ROOT = path.resolve(__dirname, "..");
const SRC = path.join(ROOT, "src");
const CSS_PATH = path.join(SRC, "app", "globals.css");
const css = readFileSync(CSS_PATH, "utf8");

// ------------------------------------------------------------ css parsing

/**
 * Body of the `selector { … }` rule (no nesting inside these blocks).
 * Anchored to a line start so mentions in comments never match.
 */
function blockBody(selector: RegExp): string {
  const m = selector.exec(css);
  expect(m, `selector ${selector} present in globals.css`).toBeTruthy();
  const open = css.indexOf("{", (m as RegExpExecArray).index);
  const close = css.indexOf("}", open);
  return css.slice(open + 1, close);
}

function customProps(body: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of body.matchAll(/--([a-z0-9-]+)\s*:\s*([^;]+);/g)) {
    out.set(m[1], m[2].trim());
  }
  return out;
}

const darkVars = customProps(blockBody(/^:root\s*\{/m));
const lightVars = customProps(blockBody(/^\[data-theme="light"\]\s*\{/m));
const themeMap = customProps(blockBody(/^@theme inline\s*\{/m));

// Guard the guard: the three blocks must be genuinely distinct rules.
it("parses three distinct blocks from globals.css", () => {
  expect(darkVars.get("bg-base")).not.toBe(lightVars.get("bg-base"));
  expect(themeMap.has("color-ink")).toBe(true);
  expect(themeMap.has("bg-base")).toBe(false);
});

/** Vars injected at runtime by next/font — exist outside the theme blocks. */
const RUNTIME_VARS = new Set(["font-geist-sans", "font-geist-mono"]);

// ------------------------------------------------------------- file walk

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : [p];
  });
}

const srcFiles = walk(SRC).filter((f) => /\.(tsx?|css|svg)$/.test(f));
const rel = (f: string) => path.relative(ROOT, f);

/** Sanctioned raw-color locations (ux §4.4: "all UI color goes through
 * tokens"): the token definitions themselves, and the favicon — an external
 * SVG resource that cannot read the document's custom properties. */
const RAW_COLOR_ALLOWLIST = new Set(["src/app/globals.css", "src/app/icon.svg"]);

// ============================================================ 1. parity

describe("theme token parity (§4.1: both themes ship together)", () => {
  it("defines the same custom-property set in :root and [data-theme=light]", () => {
    expect([...lightVars.keys()].sort()).toEqual([...darkVars.keys()].sort());
  });

  it("every @theme utility mapping resolves in BOTH theme blocks", () => {
    for (const [name, value] of themeMap) {
      for (const m of value.matchAll(/var\(--([a-z0-9-]+)\)/g)) {
        const target = m[1];
        if (RUNTIME_VARS.has(target)) continue;
        expect(darkVars.has(target), `--${name} → --${target} in :root`).toBe(true);
        expect(lightVars.has(target), `--${name} → --${target} in light`).toBe(true);
      }
    }
  });

  it("every var(--x) used across src resolves in BOTH theme blocks", () => {
    for (const file of srcFiles) {
      if (rel(file) === "src/app/globals.css") continue;
      const text = readFileSync(file, "utf8");
      for (const m of text.matchAll(/var\(--([a-z0-9-]+)\)/g)) {
        const name = m[1];
        if (RUNTIME_VARS.has(name)) continue;
        // Utility-layer names (--color-*, --shadow-*) resolve via @theme.
        const viaTheme = themeMap.get(name);
        if (viaTheme !== undefined) {
          const inner = /var\(--([a-z0-9-]+)\)/.exec(viaTheme)?.[1];
          expect(inner, `--${name} maps to a raw token`).toBeTruthy();
          if (RUNTIME_VARS.has(inner as string)) continue;
          expect(darkVars.has(inner as string), `${rel(file)}: --${name} → --${inner} dark`).toBe(true);
          expect(lightVars.has(inner as string), `${rel(file)}: --${name} → --${inner} light`).toBe(true);
          continue;
        }
        expect(darkVars.has(name), `${rel(file)}: --${name} defined in :root`).toBe(true);
        expect(lightVars.has(name), `${rel(file)}: --${name} defined in light`).toBe(true);
      }
    }
  });
});

// ============================================================= 2. purity

const PALETTE_NAMES =
  "slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|black|white";
const RAW_CLASS_RE = new RegExp(
  `\\b(?:bg|text|border|ring|outline|fill|stroke|decoration|divide|accent|caret|from|via|to|shadow)-(?:${PALETTE_NAMES})(?:-[0-9]{2,3})?(?![\\w-])`,
  "g",
);
const RAW_VALUE_RE = /#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b|\b(?:rgba?|hsla?|oklch|color-mix)\(/g;

describe("token purity (§6.6: no one-off colors outside globals.css)", () => {
  it("no Tailwind raw-palette color classes anywhere in src", () => {
    const hits: string[] = [];
    for (const file of srcFiles) {
      const text = readFileSync(file, "utf8");
      for (const m of text.matchAll(RAW_CLASS_RE)) hits.push(`${rel(file)}: ${m[0]}`);
    }
    expect(hits).toEqual([]);
  });

  it("no raw hex/rgb/hsl/oklch values outside the sanctioned places", () => {
    const hits: string[] = [];
    for (const file of srcFiles) {
      if (RAW_COLOR_ALLOWLIST.has(rel(file))) continue;
      const text = readFileSync(file, "utf8");
      for (const m of text.matchAll(RAW_VALUE_RE)) hits.push(`${rel(file)}: ${m[0]}`);
    }
    expect(hits).toEqual([]);
  });
});

// =========================================================== 3. contrast

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
}

/** WCAG 2.x relative luminance. */
function luminance([r, g, b]: [number, number, number]): number {
  const f = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

function contrast(fgHex: string, bgHex: string): number {
  const [a, b] = [luminance(hexToRgb(fgHex)), luminance(hexToRgb(bgHex))];
  const [hi, lo] = a > b ? [a, b] : [b, a];
  return (hi + 0.05) / (lo + 0.05);
}

/** Source-over blend of a token at `alpha` on an opaque base (chip tints). */
function tint(topHex: string, alpha: number, baseHex: string): string {
  const t = hexToRgb(topHex);
  const b = hexToRgb(baseHex);
  const c = t.map((x, i) => Math.round(alpha * x + (1 - alpha) * b[i]));
  return `#${c.map((x) => x.toString(16).padStart(2, "0")).join("")}`;
}

function hexToken(vars: Map<string, string>, name: string): string {
  const v = vars.get(name);
  expect(v, `token --${name} defined`).toBeTruthy();
  expect(v, `token --${name} is a hex color`).toMatch(/^#[0-9a-fA-F]{6}$/);
  return v as string;
}

const AA_TEXT = 4.5;
/** The faint tier is meta/de-emphasis by §4.4 design (its charter dark value
 * is 3.7:1 on surface-1) — held to the §4.4 UI-element bar of 3:1 instead. */
const UI_ELEMENT = 3.0;

for (const [themeName, vars] of [
  ["dark", darkVars],
  ["light", lightVars],
] as const) {
  describe(`contrast — ${themeName} theme (§4.4: text ≥4.5:1, UI ≥3:1)`, () => {
    const surfaces = {
      "bg-base": hexToken(vars, "bg-base"),
      "surface-1": hexToken(vars, "surface-1"),
      "surface-2": hexToken(vars, "surface-2"),
    };

    it("body + muted text meet AA on every surface", () => {
      for (const token of ["fg", "fg-muted"]) {
        const ink = hexToken(vars, token);
        for (const [sName, s] of Object.entries(surfaces)) {
          expect(
            contrast(ink, s),
            `${token} on ${sName} (${ink} / ${s})`,
          ).toBeGreaterThanOrEqual(AA_TEXT);
        }
      }
    });

    it("faint/meta text meets the UI-element bar on every surface", () => {
      const ink = hexToken(vars, "fg-faint");
      for (const [sName, s] of Object.entries(surfaces)) {
        expect(contrast(ink, s), `fg-faint on ${sName}`).toBeGreaterThanOrEqual(UI_ELEMENT);
      }
    });

    it("score tiers meet AA as text on surfaces and on their chip tint", () => {
      for (const tier of ["tier-a", "tier-b", "tier-c", "tier-d"]) {
        const c = hexToken(vars, tier);
        expect(contrast(c, surfaces["surface-1"]), `${tier} on surface-1`).toBeGreaterThanOrEqual(AA_TEXT);
        expect(contrast(c, surfaces["surface-2"]), `${tier} on surface-2`).toBeGreaterThanOrEqual(AA_TEXT);
        // ScoreBadge chip: text-tier-x over bg-tier-x/10 on a table row.
        const chipBg = tint(c, 0.1, surfaces["surface-1"]);
        expect(contrast(c, chipBg), `${tier} on its /10 tint`).toBeGreaterThanOrEqual(AA_TEXT);
      }
    });

    it("risk chips (gate/cap/warn) meet AA on surfaces and chip tints", () => {
      for (const risk of ["risk-gate", "risk-cap", "risk-warn"]) {
        const c = hexToken(vars, risk);
        for (const [sName, s] of Object.entries(surfaces)) {
          expect(contrast(c, s), `${risk} on ${sName}`).toBeGreaterThanOrEqual(AA_TEXT);
          // FlagChip/StatusBadge: text over the /10 self-tint on any surface.
          expect(
            contrast(c, tint(c, 0.1, s)),
            `${risk} on its /10 tint over ${sName}`,
          ).toBeGreaterThanOrEqual(AA_TEXT);
        }
      }
    });

    it("accent + positive meet AA as text; primary button label meets AA", () => {
      const accent = hexToken(vars, "accent");
      const positive = hexToken(vars, "positive");
      for (const [sName, s] of Object.entries(surfaces)) {
        expect(contrast(accent, s), `accent on ${sName}`).toBeGreaterThanOrEqual(AA_TEXT);
      }
      // Sidebar active item: text-accent over bg-accent/10 on the rail.
      expect(
        contrast(accent, tint(accent, 0.1, surfaces["surface-1"])),
        "accent on its /10 tint",
      ).toBeGreaterThanOrEqual(AA_TEXT);
      expect(contrast(positive, surfaces["surface-1"]), "positive on surface-1").toBeGreaterThanOrEqual(AA_TEXT);
      expect(
        contrast(positive, tint(positive, 0.1, surfaces["surface-1"])),
        "positive on its /10 tint",
      ).toBeGreaterThanOrEqual(AA_TEXT);
      // Button primary: text-app on bg-accent.
      expect(
        contrast(hexToken(vars, "bg-base"), accent),
        "app-colored label on accent button",
      ).toBeGreaterThanOrEqual(AA_TEXT);
    });

    it("hatched low-confidence rendering stays legible (§4.4 hatch fill)", () => {
      // DimensionBars hatch stripes: fg-faint over the surface-2 track.
      expect(
        contrast(hexToken(vars, "fg-faint"), surfaces["surface-2"]),
        "hatch stripes on mini-bar track",
      ).toBeGreaterThanOrEqual(UI_ELEMENT);
    });
  });
}

// ======================================================== 4. theme module

describe("theme module (R-05 toggle contract)", () => {
  it("defaults to dark for anything but the literal 'light'", () => {
    expect(DEFAULT_THEME).toBe("dark");
    expect(normalizeTheme("light")).toBe("light");
    expect(normalizeTheme("dark")).toBe("dark");
    expect(normalizeTheme(undefined)).toBe("dark");
    expect(normalizeTheme(null)).toBe("dark");
    expect(normalizeTheme("LIGHT")).toBe("dark");
    expect(normalizeTheme("solarized")).toBe("dark");
  });

  it("boot script reads the storage mirror and only ever applies 'light'", () => {
    expect(THEME_BOOT_SCRIPT).toContain(THEME_STORAGE_KEY);
    expect(THEME_BOOT_SCRIPT).toContain('"light"');
    expect(THEME_BOOT_SCRIPT).toContain("data-theme");
    // The server-rendered default is dark; the script must not set it again
    // (and must never write anything but the light override).
    expect(THEME_BOOT_SCRIPT).not.toContain('"dark"');
    // Must be resilient to storage being unavailable.
    expect(THEME_BOOT_SCRIPT).toContain("try");
    expect(THEME_BOOT_SCRIPT).toContain("catch");
  });

  it("layout renders the dark default and mounts the boot script", () => {
    const layout = readFileSync(path.join(SRC, "app", "layout.tsx"), "utf8");
    expect(layout).toContain('data-theme="dark"');
    expect(layout).toContain("THEME_BOOT_SCRIPT");
    expect(layout).toContain("suppressHydrationWarning");
  });

  it("settings API exposes the theme key for KV persistence", () => {
    const route = readFileSync(path.join(SRC, "app", "api", "settings", "route.ts"), "utf8");
    expect(route).toContain('"theme"');
  });
});
