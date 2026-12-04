// What the journeys share: the real `kim` CLI, signed in to the local Worker by global-setup.ts
// under a HOME of its own, and what global-setup put there (seed.json).
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO = fileURLToPath(new URL("..", import.meta.url));
export const STATE = join(REPO, "e2e/.state");
export const SEED = join(STATE, "seed.json");
export const KIM_HOME = join(STATE, "home");
export const CLI = join(REPO, "dist/cli.js");

export interface Seed {
  /** The local Worker, e.g. http://localhost:5199. */
  base: string;
  /** The example factory (docs/factory/example-state.json), pushed as it is. */
  factory: { id: string };
}

export const seed = (): Seed => JSON.parse(readFileSync(SEED, "utf8"));

/** kim's environment: this run's HOME and the local Worker, never your own login or production. */
export function kimEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: KIM_HOME,
    USERPROFILE: KIM_HOME,
    XDG_CONFIG_HOME: join(KIM_HOME, ".config"),
    KEEP_IT_MOVING_URL: seed().base,
    KEEP_IT_MOVING_NO_AUTO_UPDATE: "1",
    PATH: `${join(KIM_HOME, "bin")}:${process.env.PATH}`,
  };
  delete env.KEEP_IT_MOVING_TOKEN;
  delete env.CLAUDE_CODE_SESSION_ID;
  delete env.CLAUDE_CODE_REMOTE_SESSION_ID;
  return env;
}

/** Runs `kim <args>` as the agent would and returns what it printed (JSON). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- each command prints its own shape
export function kim(...args: string[]): any {
  return JSON.parse(
    execFileSync("node", [CLI, ...args], {
      env: kimEnv(),
      cwd: join(KIM_HOME, "work"),
      encoding: "utf8",
    }),
  );
}

/** An interview made for one test, with its questions added, as an agent would. */
export function interview(title: string, questions: object[]) {
  const session = kim(
    "session",
    "create",
    "--title",
    title,
    "--project",
    "E2E",
  );
  for (const question of questions)
    kim("question", "add", session.id, "--json", JSON.stringify(question));
  return {
    id: session.id as string,
    path: new URL(session.url as string).pathname,
  };
}

export const factoryPath = (rest = "") => `/f/${seed().factory.id}${rest}`;
