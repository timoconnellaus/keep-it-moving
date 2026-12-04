// The e2e suite's web server: the real Worker and web app under `wrangler dev`, entirely local.
//
// - It builds first (the CLI the setup drives, and web-dist, the assets the Worker serves), unless
//   E2E_SKIP_BUILD=1.
// - Its state (Durable Objects, KV, R2) lives in e2e/.state/wrangler, wiped at every start, so each
//   run begins empty and never shares a database with your own `npm run dev`.
// - `--local` keeps every binding on this machine, and `--host localhost` keeps requests on
//   localhost (without it wrangler dev would hand the Worker the production hostname from the
//   routes in wrangler.jsonc). Nothing here reaches keep-it-moving.zerobsai.com or Cloudflare.
// - Your .dev.vars is not read (an empty --env-file takes its place), so no secret of yours
//   (Google, Stripe, VAPID) reaches the test Worker, and nothing it does can call those services
//   as you.
// - DEV_EMAIL signs the browser in: on a loopback hostname, and only there, the Worker treats every
//   request as this address (src/worker/auth.ts, currentUser). No Google, no cookie.
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = fileURLToPath(new URL("..", import.meta.url));
const E2E_EMAIL = "e2e@example.test";
const port = process.env.PORT ?? "5199";
const state = join(REPO, "e2e/.state/wrangler");

if (process.env.E2E_SKIP_BUILD !== "1") {
  // Quiet unless it fails: Vite's chunk-size warnings say nothing about the tests.
  try {
    execFileSync("npm", ["run", "build"], { cwd: REPO, stdio: "pipe" });
  } catch (error) {
    process.stderr.write(`${error.stdout ?? ""}${error.stderr ?? ""}`);
    process.exit(1);
  }
}
rmSync(state, { recursive: true, force: true });
mkdirSync(state, { recursive: true });
const noSecrets = join(REPO, "e2e/.state/empty.env");
writeFileSync(noSecrets, "");

const wrangler = spawn(
  join(REPO, "node_modules/.bin/wrangler"),
  [
    "dev",
    "--local",
    "--host",
    "localhost",
    "--ip",
    "localhost",
    "--port",
    port,
    "--persist-to",
    state,
    "--show-interactive-dev-session=false",
    "--env-file",
    noSecrets,
    "--var",
    `DEV_EMAIL:${E2E_EMAIL}`,
    "--var",
    "PUBLIC_URL:http://localhost",
  ],
  { cwd: REPO, stdio: "inherit", env: { ...process.env, CI: "1" } },
);
const stop = (signal) => wrangler.kill(signal);
process.on("SIGTERM", () => stop("SIGTERM"));
process.on("SIGINT", () => stop("SIGINT"));
wrangler.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
