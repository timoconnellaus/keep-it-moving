import { defineConfig, devices } from "@playwright/test";

// The e2e suite: the real Worker and web app under `wrangler dev`, with local state only
// (e2e/server.mjs), signed in by DEV_EMAIL on localhost. CONTRIBUTING.md (End-to-end tests) says
// how to run it and how to write a journey.
// - `desktop` (1280 px) runs every spec.
// - `phone` (390 px) runs only the tests tagged `@phone`: `test("…", { tag: "@phone" }, …)`. Tag a
//   test when its layout really differs at phone width (a sheet from the bottom, a reflowing list,
//   touch in place of hover), not by default. A walkthrough or screen-check run runs every test at
//   phone width too.
const PORT = Number(process.env.E2E_PORT ?? 5199);
const baseURL = `http://localhost:${PORT}`;
// The factory's recorded walkthrough: a video of every test, at both widths, slowed so a person
// can follow it, recorded at the viewport's own size so its words are readable.
const walkthrough = process.env.FACTORY_VIDEO === "1";
// The screen checks (FACTORY_CHECKS=1, `factory browser e2e … --checks`; e2e/factory-checks.ts)
// look at every scene at both widths, as a walkthrough records them: the phone project then runs
// every test too.
const everyWidth = walkthrough || process.env.FACTORY_CHECKS === "1";
const video = (width: number, height: number) =>
  walkthrough
    ? { video: { mode: "on" as const, size: { width, height } } }
    : {};

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.spec.ts",
  // One worker: the specs share the local Worker's state.
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI
    ? [["list"], ["html", { open: "never" }]]
    : [["list"]],
  globalSetup: "./e2e/global-setup.ts",
  expect: { timeout: 10_000 },
  // A walkthrough slows every step and pauses on each caption, so it gets four times the limit (#175).
  timeout: walkthrough ? 240_000 : 60_000,
  use: {
    baseURL,
    trace: "retain-on-failure",
    ...(walkthrough ? { launchOptions: { slowMo: 250 } } : {}),
  },
  projects: [
    {
      name: "desktop",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1280, height: 900 },
        ...video(1280, 900),
      },
    },
    {
      name: "phone",
      // A walkthrough records, and the screen checks check, every test at both widths.
      ...(everyWidth ? {} : { grep: /@phone/ }),
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        ...video(390, 844),
      },
    },
  ],
  webServer: {
    command: "node e2e/server.mjs",
    env: { PORT: String(PORT) },
    url: `${baseURL}/health`,
    // A server already on the port is reused only when asked (E2E_REUSE_SERVER=1, for a server you
    // started with `node e2e/server.mjs`): otherwise the run refuses to start, rather than write
    // into another checkout's Worker when several sessions run e2e on one machine. Pick a free
    // port with E2E_PORT.
    reuseExistingServer:
      !process.env.CI && process.env.E2E_REUSE_SERVER === "1",
    timeout: 120_000,
    stdout: "ignore",
    stderr: "pipe",
  },
});
