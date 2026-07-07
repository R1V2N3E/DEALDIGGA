import { defineConfig, globalIgnores } from "eslint/config";
import coreWebVitals from "eslint-config-next/core-web-vitals";
import typescript from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...coreWebVitals,
  ...typescript,
  globalIgnores([
    "node_modules/**",
    ".next/**",
    ".next-verify/**",
    // per-agent verify build dirs (NEXT_DIST_DIR=.next-<item>)
    ".next-*/**",
    "out/**",
    "build/**",
    "drizzle/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
