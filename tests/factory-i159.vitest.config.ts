// Runs the web app's UI tests with the scroll watcher set up late (factory-i159-slow-observer.ts).
import { defineConfig } from "vitest/config";
import base from "../vitest.config.js";

export default defineConfig({
  ...base,
  test: {
    ...base.test,
    include: ["tests/ui.test.tsx"],
    setupFiles: ["tests/factory-i159-slow-observer.ts"],
  },
});
