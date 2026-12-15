// Signs `kim` in to the local Worker, through the real CLI (dist/cli.js, built by server.mjs) as
// an agent would. Where the Worker is goes to e2e/.state/seed.json for the specs (helpers.ts).
//
// kim runs under a HOME of its own in e2e/.state (helpers.ts), so your own login is never read or
// changed. It signs in through the Worker's OAuth flow; on localhost DEV_EMAIL stands in for
// Google, so following the sign-in link is enough.
import { spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { FullConfig } from "@playwright/test";
import { CLI, KIM_HOME, kimEnv, SEED, type Seed } from "./helpers.js";

export default async function globalSetup(config: FullConfig) {
  const base = config.projects[0]!.use.baseURL!;
  if (!/^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(base))
    throw new Error(`The e2e suite runs on a local Worker only, not ${base}`);
  await until(async () => (await fetch(`${base}/health`)).ok, base);

  rmSync(KIM_HOME, { recursive: true, force: true });
  mkdirSync(join(KIM_HOME, "work"), { recursive: true });
  mkdirSync(join(KIM_HOME, "bin"), { recursive: true });
  // kim opens the sign-in page in a browser; here nothing should.
  for (const name of ["open", "xdg-open"])
    writeFileSync(join(KIM_HOME, "bin", name), "#!/bin/sh\nexit 0\n", {
      mode: 0o755,
    });
  const seed: Seed = { base };
  writeFileSync(SEED, JSON.stringify(seed, null, 2));

  await login();
}

/** `kim login`, completed by following its sign-in link (DEV_EMAIL answers for Google). */
async function login() {
  const child = spawn("node", [CLI, "login"], {
    env: kimEnv(),
    stdio: ["ignore", "ignore", "pipe"],
  });
  let said = "";
  child.stderr.on("data", (chunk) => (said += chunk));
  try {
    const link = await until(
      () => said.match(/http\S+\/authorize\S+/)?.[0],
      "kim login's sign-in link",
    );
    await fetch(link, { redirect: "follow" });
    await until(() => /Signed in\./.test(said), "kim login to finish");
  } catch (error) {
    throw new Error(`${(error as Error).message}\nkim login said:\n${said}`);
  } finally {
    child.kill();
  }
}

async function until<T>(
  check: () => T | Promise<T>,
  what: string,
  ms = 30_000,
): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    try {
      const value = await check();
      if (value) return value as NonNullable<T>;
    } catch {
      // not yet
    }
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
