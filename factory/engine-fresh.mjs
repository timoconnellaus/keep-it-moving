// The installed engine against the one on the main branch (issue #98). `factory install` records
// what it installed (`<engine home>/engine.json`: the commit and its factory/ tree). Each
// reconcile fetches origin/<main> into the engine's own checkout of main and compares main's
// factory/ tree with the installed one: a different tree whose tests pass there is installed from
// that checkout; one whose tests fail installs nothing and stops the line. While the installed
// engine is behind main's factory/ (its tests failed), no command starts a session, so no session
// runs on an engine main has moved past. A project whose main has no factory/ folder (another
// project on the machine) is none of this.

import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { P, ROOT } from "./context.mjs";
import { MAIN_CHECKOUT } from "./queue.mjs";
import { mainCheckout } from "./stages.mjs";
import { engineHome, paths, shared } from "./store.mjs";

export const engineFile = () => join(engineHome(), "engine.json");
const short = (sha) => (sha ? String(sha).slice(0, 7) : "unknown");
const firstLine = (x) =>
  String(x ?? "")
    .trim()
    .split("\n")
    .filter(Boolean)
    .at(-1) ?? "";

const git = (cwd, ...args) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();

// What `factory install` installed: `{ commit, tree, at, from }`, or null (installed before the
// record, or never).
export function installedEngine() {
  try {
    return JSON.parse(readFileSync(engineFile(), "utf8"));
  } catch {
    return null;
  }
}

// The record of an install from the checkout `dir` (the engine's folder in it): its HEAD and that
// commit's factory/ tree. Null outside git (an install run from the installed copy itself).
export function engineRecordOf(dir) {
  try {
    const commit = git(dir, "rev-parse", "HEAD");
    const tree = git(dir, "rev-parse", `${commit}:factory`);
    const from = git(dir, "rev-parse", "--show-toplevel");
    return { commit, tree, from, at: new Date().toISOString() };
  } catch {
    return null;
  }
}

export function writeEngineRecord(record) {
  mkdirSync(engineHome(), { recursive: true });
  writeFileSync(engineFile(), `${JSON.stringify(record, null, 2)}\n`);
}

// The saved state, read without load(): load() resets the merge base of the command's save.
function savedState() {
  try {
    return JSON.parse(readFileSync(paths.state(), "utf8"));
  } catch {
    return null;
  }
}

// Why no session may start now, or null. `s.engineMain` is what the last reconcile saw on
// origin/<main> (a project whose main has no factory/ has none): while the installed engine's
// tree isn't that one, nothing starts.
export function sessionBar(s = savedState()) {
  const main = s?.engineMain;
  if (!main?.tree) return null;
  const installed = installedEngine();
  if (installed?.tree === main.tree) return null;
  return `starts no session: the installed engine (${short(installed?.commit)}) is behind origin/${P.mainBranch} (${short(main.commit)}), whose tests failed. It is installed once main's engine passes npm run test:factory (the next reconcile checks again).`;
}

// A launch refused because the installed engine is behind main's.
export class EngineBehind extends Error {}

// Items whose session a stale engine refused: launched again by the reconcile that finds the
// engine up to date (heldForEngine / takeHeld).
const heldFile = () => join(shared(), "engine-held.json");
export function heldForEngine(id) {
  const ids = new Set(readHeld());
  ids.add(id);
  mkdirSync(shared(), { recursive: true });
  writeFileSync(heldFile(), `${JSON.stringify([...ids])}\n`);
}
function readHeld() {
  try {
    return JSON.parse(readFileSync(heldFile(), "utf8"));
  } catch {
    return [];
  }
}
export function takeHeld() {
  const ids = readHeld();
  rmSync(heldFile(), { force: true });
  return ids;
}

// The line the engine's test failure stops, as `factory line` says it.
const STOPPED = "stopped: the engine on main fails its tests";

// Reconcile's first step: checks origin/<main>'s factory/ against the installed engine, and
// installs it from the engine's checkout of main when its tests pass there. Changes `s` (the
// line, `engineMain`); the caller saves it. Returns `{ installed, failed }`.
export function checkEngine(s) {
  let sha;
  const dir = MAIN_CHECKOUT();
  try {
    sha = mainCheckout({ root: ROOT, mainBranch: P.mainBranch, dir });
  } catch (err) {
    console.error(
      `(the engine wasn't checked against origin/${P.mainBranch}: ${err.message.split("\n")[0]})`,
    );
    return {};
  }
  let tree;
  try {
    tree = git(dir, "rev-parse", `${sha}:factory`);
  } catch {
    // No engine on this project's main: nothing about the engine holds it.
    delete s.engineMain;
    return {};
  }
  const installed = installedEngine();
  const was = s.engineMain;
  if (installed?.tree === tree) {
    s.engineMain = { commit: sha, tree, at: new Date().toISOString() };
    // Installed by hand since its tests failed here: the line the failure stopped runs again.
    if (String(s.line).startsWith(STOPPED)) {
      s.line = "running";
      s.lineSince = new Date().toISOString();
    }
    return {};
  }
  // The same main whose tests already failed: nothing new to test (a new commit tests again).
  if (was?.failed && was.commit === sha && was.tree === tree) return {};
  console.log(
    `origin/${P.mainBranch} (${short(sha)}) has a different engine from the installed one (${short(installed?.commit)}): running npm run test:factory there`,
  );
  // The checkout's dependencies first (the project's `commands.install`, #240): main's tests
  // run against what main's lockfile installs, not against whatever the checkout last had.
  const setup = P.commands?.install
    ? spawnSync("sh", ["-c", P.commands.install], {
        cwd: dir,
        env: process.env,
        encoding: "utf8",
        timeout: 15 * 60_000,
        maxBuffer: 64 * 1024 * 1024,
      })
    : null;
  const tests =
    setup && setup.status !== 0
      ? setup
      : spawnSync("npm", ["run", "test:factory"], {
          cwd: dir,
          env: process.env,
          encoding: "utf8",
          timeout: 30 * 60_000,
          maxBuffer: 64 * 1024 * 1024,
        });
  if (tests.status !== 0) {
    s.engineMain = {
      commit: sha,
      tree,
      failed: true,
      at: new Date().toISOString(),
    };
    s.line = `${STOPPED} (${short(sha)}): the installed engine (${short(installed?.commit)}) stays, and no session starts until main's engine passes`;
    s.lineSince = new Date().toISOString();
    const out = `${tests.stdout ?? ""}\n${tests.stderr ?? ""}`
      .trim()
      .split("\n")
      .slice(-20)
      .join("\n");
    console.error(
      `the engine on origin/${P.mainBranch} (${short(sha)}) fails its tests, so it isn't installed and the line stops:\n${out || firstLine(tests.error?.message)}`,
    );
    return { failed: true };
  }
  // Not the launchd agent: the heartbeat runs under it, and only the owner loads a changed one.
  const install = spawnSync(
    process.execPath,
    [
      join(dir, "factory", "factory.mjs"),
      "install",
      "--project",
      ROOT,
      "--no-agent",
    ],
    { cwd: dir, env: process.env, encoding: "utf8" },
  );
  if (install.status !== 0) {
    s.engineMain = {
      commit: sha,
      tree,
      failed: true,
      at: new Date().toISOString(),
    };
    console.error(
      `(the engine on origin/${P.mainBranch} (${short(sha)}) passes its tests but didn't install: ${firstLine(install.stderr || install.error?.message)})`,
    );
    return { failed: true };
  }
  s.engineMain = { commit: sha, tree, at: new Date().toISOString() };
  // A line the engine's failure stopped runs again once main's engine is in.
  if (String(s.line).startsWith(STOPPED)) {
    s.line = "running";
    s.lineSince = new Date().toISOString();
  }
  console.log(
    `reinstalled the engine from origin/${P.mainBranch} (${short(sha)}): its tests pass`,
  );
  return { installed: true };
}

// `factory status`'s engine line.
export function engineLine(s) {
  const installed = installedEngine();
  const main = s?.engineMain;
  const head = `engine: installed from ${installed?.commit ? short(installed.commit) : "an unrecorded commit (run factory install)"}`;
  if (!main?.tree) return head;
  return installed?.tree === main.tree
    ? `${head}, up to date with origin/${P.mainBranch}`
    : `${head}, behind origin/${P.mainBranch} (${short(main.commit)})`;
}
