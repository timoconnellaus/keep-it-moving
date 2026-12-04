import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    // The Worker's tests run in Node, where Cloudflare's runtime module is a stub.
    alias: {
      "cloudflare:workers": fileURLToPath(
        new URL("./tests/helpers/cloudflareWorkers.ts", import.meta.url),
      ),
    },
  },
  test: {
    environment: "node",
    // Only the unit and integration tests: the e2e journeys (e2e/*.spec.ts) are Playwright's
    // (`npm run test:e2e`), and the factory engine's are node:test files (`npm run test:factory`).
    include: ["tests/**/*.test.{ts,tsx}"],
    // GitHub's runners are slower than a laptop: the CLI tests spawn processes and wait on
    // sockets, which can pass 5 s there.
    testTimeout: process.env.CI ? 30_000 : 5_000,
    // Node 25's own localStorage would shadow jsdom's in the UI tests.
    execArgv: ["--no-experimental-webstorage"],
    coverage: { reporter: ["text", "json-summary"] },
    server: { deps: { inline: ["@cloudflare/workers-oauth-provider"] } },
  },
});
