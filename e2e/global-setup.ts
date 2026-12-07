// Signs `kim` in to the local Worker and puts the example factory on it
// (docs/factory/example-state.json), through the real CLI (dist/cli.js, built by server.mjs) as an
// agent would. What it made is written to e2e/.state/seed.json for the specs (helpers.ts).
//
// kim runs under a HOME of its own in e2e/.state (helpers.ts), so your own login is never read or
// changed. It signs in through the Worker's OAuth flow; on localhost DEV_EMAIL stands in for
// Google, so following the sign-in link is enough.
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { FullConfig } from "@playwright/test";
import {
  CLI,
  KIM_HOME,
  kim,
  kimEnv,
  REPO,
  SEED,
  type Seed,
} from "./helpers.js";

export default async function globalSetup(config: FullConfig) {
  const base = config.projects[0]!.use.baseURL!;
  if (!/^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(base))
    throw new Error(`The e2e suite runs on a local Worker only, not ${base}`);
  await until(async () => (await fetch(`${base}/health`)).ok, base);

  rmSync(KIM_HOME, { recursive: true, force: true });
  const dir = join(KIM_HOME, "work");
  mkdirSync(join(dir, "files"), { recursive: true });
  mkdirSync(join(KIM_HOME, "bin"), { recursive: true });
  // kim opens the sign-in page in a browser; here nothing should.
  for (const name of ["open", "xdg-open"])
    writeFileSync(join(KIM_HOME, "bin", name), "#!/bin/sh\nexit 0\n", {
      mode: 0o755,
    });
  writeFileSync(SEED, JSON.stringify({ base }));

  await login();

  const factory = kim("factory", "create", "--project", "E2E");
  const file = join(dir, "state.json");
  writeFileSync(file, JSON.stringify(exampleState(dir), null, 2));
  kim("factory", "push", factory.id, "--file", file);

  const seed: Seed = { base, factory: { id: factory.id } };
  writeFileSync(SEED, JSON.stringify(seed, null, 2));
}

/**
 * The example factory, with its gates' files made here: a few bytes standing in for each recording
 * (the journeys check the page, not the video) and a plain page for each mockup, and its times moved
 * so the newest is two minutes ago.
 */
function exampleState(dir: string) {
  const state = JSON.parse(
    readFileSync(join(REPO, "docs/factory/example-state.json"), "utf8"),
  );
  for (const gate of state.gates) {
    for (const part of gate.video?.parts ?? [])
      for (const video of part.videos) {
        video.file = join(
          dir,
          "files",
          `${gate.id}-${part.id}-${video.width}.mp4`,
        );
        writeFileSync(video.file, `recording ${gate.id} ${part.id}`);
        delete video.blob;
      }
    for (const round of gate.mockup?.rounds ?? [])
      for (const option of round.options) {
        option.file = join(
          dir,
          "files",
          `${gate.id}-${round.round}-${option.id}.html`,
        );
        writeFileSync(
          option.file,
          `<!doctype html><meta charset="utf-8"><title>${option.title}</title><h1>${option.title}</h1>`,
        );
        delete option.blob;
      }
  }
  // A stage's spec, from docs/factory/specs/<stage>.md, uploaded as the engine's would be.
  for (const stage of state.stages) {
    if (!stage.spec) continue;
    stage.spec = {
      file: join(REPO, "docs/factory/specs", `${stage.id}.md`),
      contentType: "text/markdown",
    };
  }
  const iso = /^\d{4}-\d\d-\d\dT/;
  const times: number[] = [];
  JSON.stringify(state, (_, value) => {
    if (typeof value === "string" && iso.test(value))
      times.push(Date.parse(value));
    return value;
  });
  const shift = Date.now() - 120_000 - Math.max(...times);
  return JSON.parse(JSON.stringify(state), (_, value) =>
    typeof value === "string" && iso.test(value)
      ? new Date(Date.parse(value) + shift).toISOString()
      : value,
  );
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
