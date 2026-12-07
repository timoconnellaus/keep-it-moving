import eslint from "@eslint/js";
import tseslint from "typescript-eslint";
import globals from "globals";

// A system font in an e2e spec's own HTML (see the last block).
const SYSTEM_FONT = "/\\b(sans-serif|serif|monospace|system-ui)\\b/";
const SYSTEM_FONT_MESSAGE =
  "An e2e fixture names no system font (sans-serif, serif, monospace, system-ui): set it with setFixture from e2e/fixture.ts, which renders it in the committed test font.";

export default tseslint.config(
  { ignores: ["dist/**", "web-dist/**", "node_modules/**", "coverage/**"] },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["src/web/**/*.{ts,tsx}", "tests/ui.test.tsx"],
    languageOptions: { globals: globals.browser },
  },
  {
    files: ["src/web/public/sw.js"],
    languageOptions: { globals: globals.serviceworker },
  },
  {
    files: [
      "src/server/**/*.ts",
      "src/cli.ts",
      "tests/**/*.ts",
      "scripts/**/*.mjs",
      "e2e/**/*.{ts,mjs}",
      "factory/**/*.mjs",
      "vite.config.ts",
      "vitest.config.ts",
      "playwright.config.ts",
    ],
    languageOptions: { globals: globals.node },
    rules: { "@typescript-eslint/no-explicit-any": "error" },
  },
  {
    // A fixture a spec sets measures layout in the committed test font, the same on every
    // platform (e2e/fixture.ts): a generic family is a different font on macOS and on CI's Linux.
    files: ["e2e/**/*.spec.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: `Literal[value=${SYSTEM_FONT}]`,
          message: SYSTEM_FONT_MESSAGE,
        },
        {
          selector: `TemplateElement[value.raw=${SYSTEM_FONT}]`,
          message: SYSTEM_FONT_MESSAGE,
        },
      ],
    },
  },
);
