// The Node a project's CI uses (issue #40): the major in its checkout's `.nvmrc` (`22`, or `v22`),
// found among nvm's installs. The scenario runs, the checks before `built` and `fixed`, and the
// builder's, verifier's and CI fixer's prompts all use it, so a test that passes on the machine
// passes on CI's Node too (a session's own Node can be newer, and act differently).
//
// The install is the newest of that major under `$NVM_DIR/versions/node/` (`~/.nvm` when NVM_DIR
// is unset), compared numerically: `v22.10.1` is newer than `v22.9.0`. When none is installed,
// nothing runs on another Node: the callers fail with `missingNode`'s message. A checkout with no
// `.nvmrc` keeps the engine's old behaviour (no lookup, the PATH as it was).

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// The major a checkout's `.nvmrc` names (`22`), or null when it has none (or names no major).
export function nvmrcMajor(dir) {
  const file = join(dir, ".nvmrc");
  if (!existsSync(file)) return null;
  const m = /^\s*v?(\d+)(?:\.\d+){0,2}\s*$/.exec(readFileSync(file, "utf8"));
  return m ? Number(m[1]) : null;
}

const parse = (name) => {
  const m = /^v(\d+)\.(\d+)\.(\d+)$/.exec(name);
  return m ? m.slice(1).map(Number) : null;
};
const newer = (a, b) => {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
};

export const nvmDir = (env = process.env) =>
  env.NVM_DIR || join(homedir(), ".nvm");

// The newest install of `major` under `<nvmDir>/versions/node`: `{ version, bin }`, or null.
export function findNode(major, { env = process.env } = {}) {
  const root = join(nvmDir(env), "versions", "node");
  let names = [];
  try {
    names = readdirSync(root);
  } catch {
    return null;
  }
  const best = names
    .map((name) => ({ name, v: parse(name) }))
    .filter((x) => x.v && x.v[0] === major)
    .sort((a, b) => newer(b.v, a.v))[0];
  return best
    ? { version: best.name, bin: join(root, best.name, "bin") }
    : null;
}

export const missingNode = (major) =>
  `Node ${major} isn't installed: this project's .nvmrc says CI uses Node ${major}, and nothing runs on another Node. Install it with \`nvm install ${major}\`, then try again.`;

// A checkout's Node: null when it has no `.nvmrc` (behave as before); otherwise `{ major, version,
// bin }` when that major is installed, or `{ major, missing }` (the message) when it isn't.
export function projectNode(dir, { env = process.env } = {}) {
  const major = nvmrcMajor(dir);
  if (major == null) return null;
  const found = findNode(major, { env });
  return found ? { major, ...found } : { major, missing: missingNode(major) };
}
