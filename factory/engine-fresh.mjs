// The installed engine against the one on the main branch (issue #98). `factory install` records
// what it installed (`<engine home>/engine.json`: the commit and its factory/ tree). Each
// reconcile fetches origin/<main> and compares main's factory/ tree with the installed one; a
// different tree is checked in the background (issue #299), so the beat's other steps go on:
// main's CI passing at that commit installs it from the check's own checkout of main, CI failing
// installs nothing and stops the line, and while CI runs nothing changes. When CI can't say, the
// tests run there, each failing test file run again alone once before it counts. While main's
// engine has failed its check and the installed one isn't it, no command starts a session. A
// project whose main has no factory/ folder (another project on the machine) is none of this.

import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { logChange } from "./changes.mjs";
import { rerunAlone } from "./checks.mjs";
import { gh, P, ROOT } from "./context.mjs";
import { MAIN_CHECKOUT } from "./queue.mjs";
import { readRegistry } from "./project.mjs";
import { isLive, readRecords, recordedItems } from "./sessions.mjs";
import { mainCheckout } from "./stages.mjs";
import { engineHome, paths, shared, update } from "./store.mjs";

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
// origin/<main> (a project whose main has no factory/ has none): once main's engine has failed
// its check (`failed`; `barred`, a later main checked after one that failed), nothing starts
// while the installed engine's tree isn't main's. While a check runs, sessions start on the
// installed engine.
export function sessionBar(s = savedState()) {
  const main = s?.engineMain;
  if (!main?.tree || !(main.failed || main.barred)) return null;
  const installed = installedEngine();
  if (installed?.tree === main.tree) return null;
  const why = main.failed
    ? (main.why ?? "whose tests failed")
    : "after one whose check failed, and its own check hasn't passed yet";
  return `starts no session: the installed engine (${short(installed?.commit)}) is behind origin/${P.mainBranch} (${short(main.commit)}): ${why}. It is installed once main's engine passes its check (the next reconcile checks a new commit; factory engine --retest checks this one again).`;
}

// True while main's engine, different from the installed one, is being checked in the background
// (issue #299). Sessions still start, but an item found with none isn't counted as lost until the
// check ends: the beat that installs main's engine, or stops the line, settles it.
export function engineChecking(s = savedState()) {
  const main = s?.engineMain;
  if (!main?.tree || !main.checking) return false;
  return installedEngine()?.tree !== main.tree;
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

// The line the engine's failure stops, as `factory line` says it.
const STOPPED = "stopped: the engine on main fails its tests";

// How long an engine check may run before a beat stops it (issue #299): it is tried once more at
// the next beat, and a second one that runs over stops the line.
export const ENGINE_CHECK_MS = () =>
  Number(process.env.FACTORY_ENGINE_CHECK_MS) || 30 * 60_000;
// The local test run's own limit, inside the check's.
const LOCAL_TESTS_MS = 25 * 60_000;
// A commit with no CI run yet is waited on this long (CI starts a little after the push), when
// the config names its workflow (ci.workflow); after that, or with none, the tests run here.
const CI_START_MS = 15 * 60_000;
const RED_RUN = ["failure", "timed_out", "startup_failure"];
const GREEN_RUN = ["success", "skipped", "neutral"];

// The engine check running in the background: `<state>/engine-check.json`, `{ pid, sha, at }`,
// written by the beat that starts it and removed by the check when it ends.
const checkFile = () => join(shared(), "engine-check.json");
// The check's own checkout of main, apart from MAIN_CHECKOUT (which other steps move while the
// check's tests run).
export const ENGINE_CHECKOUT = () => join(shared(), "engine-main");

// A span of time as the line says it: minutes, or seconds under one.
const span = (ms) =>
  ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`;

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
};

// The running check's record, or null (a record whose process has gone is removed).
export function runningCheck() {
  let rec;
  try {
    rec = JSON.parse(readFileSync(checkFile(), "utf8"));
  } catch {
    return null;
  }
  if (rec?.pid && alive(rec.pid)) return rec;
  rmSync(checkFile(), { force: true });
  return null;
}

// Stops a running check: its whole process group (its npm, its tests), and its record.
function stopCheck(rec) {
  for (const target of [-rec.pid, rec.pid]) {
    try {
      process.kill(target, "SIGKILL");
      break;
    } catch {
      // Gone already, or not a group: the pid alone next.
    }
  }
  rmSync(checkFile(), { force: true });
}

function writeCheck(rec) {
  mkdirSync(shared(), { recursive: true });
  writeFileSync(checkFile(), `${JSON.stringify(rec)}\n`);
}

// Whether the installed engine is main's `sha` or newer: its commit has `sha` in its history (an
// engine installed by hand from a branch with main's fix in it, say).
function installedPast(sha) {
  const commit = installedEngine()?.commit;
  if (!commit) return false;
  if (commit === sha) return true;
  return (
    spawnSync("git", ["merge-base", "--is-ancestor", sha, commit], {
      cwd: ROOT,
      stdio: "ignore",
    }).status === 0
  );
}

// The line runs again when the engine's failure stopped it.
function resume(s) {
  if (String(s.line).startsWith(STOPPED)) {
    s.line = "running";
    s.lineSince = new Date().toISOString();
  }
}

// Main's engine is installed (or one past it): nothing bars a session, and the line runs. An
// install-now for it (or for an older main) is spent.
function upToDate(s, sha, tree) {
  s.engineMain = { commit: sha, tree, at: new Date().toISOString() };
  resume(s);
  const now = readInstallNow();
  if (now && (now.commit === sha || installedPast(now.commit)))
    rmSync(installNowFile(), { force: true });
}

// The schedule (issue #271): a new engine on main installs only 3 hours after the last install,
// at once while no item's session is live, or at once for the commit `factory install-now` named.
// Otherwise it waits, and sessions go on starting on the installed engine.
export const INSTALL_EVERY_MS = 3 * 60 * 60_000;

// `factory install-now <sha>`'s record, in the project's state: `{ commit, at }`, or null.
const installNowFile = () => join(shared(), "engine-install-now.json");
export function readInstallNow() {
  try {
    return JSON.parse(readFileSync(installNowFile(), "utf8"));
  } catch {
    return null;
  }
}

// `factory install-now <sha>`: the commit (full or abbreviated, fetched from origin when it isn't
// here) may be installed at once, at the next beat whose origin/<main> is it. Throws when no
// commit has that name.
export function installNow(ref) {
  const resolveRef = () =>
    git(ROOT, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`);
  let commit;
  try {
    commit = resolveRef();
  } catch {
    try {
      git(ROOT, "fetch", "--quiet", "origin");
      commit = resolveRef();
    } catch {
      throw new Error(`no commit ${ref} here or on origin`);
    }
  }
  mkdirSync(shared(), { recursive: true });
  writeFileSync(
    installNowFile(),
    `${JSON.stringify({ commit, at: new Date().toISOString() })}\n`,
  );
  logChange({
    kind: "engine",
    text: `the engine at ${short(commit)} may install at once (factory install-now)`,
  });
  return commit;
}

// Whether any item's session is live (its relay still runs), in any project the engine serves.
// The coordinator's chat doesn't count.
export function liveSession() {
  const states = new Set(
    Object.values(readRegistry().projects ?? {})
      .map((p) => p.state)
      .filter(Boolean),
  );
  try {
    states.add(shared());
  } catch {
    // No project here: the registry's alone.
  }
  for (const dir of states)
    for (const id of recordedItems(dir)) {
      if (id === "coordinator") continue;
      if (readRecords(dir, id).some((r) => isLive(r))) return true;
    }
  return false;
}

// When main's engine at `sha` waits until (an ISO time), or null when it may install now: the
// last install 3 hours ago or more, install-now naming it, or no live session.
function waitsUntil(sha, now) {
  const last = Date.parse(installedEngine()?.at ?? "");
  if (!Number.isFinite(last)) return null;
  const until = last + INSTALL_EVERY_MS;
  if (now >= until) return null;
  if (readInstallNow()?.commit === sha) return null;
  if (!liveSession()) return null;
  return new Date(until).toISOString();
}

// Main's engine at `sha` failed its check (`why`): nothing is installed, no session starts, and
// the line stops with the reason (`stop`; an install that failed only bars the sessions).
function failed(s, { sha, tree, why, stop = true }) {
  s.engineMain = {
    commit: sha,
    tree,
    failed: true,
    why,
    at: new Date().toISOString(),
  };
  if (stop) {
    s.line = `${STOPPED} (${short(sha)}): ${why}. The installed engine (${short(installedEngine()?.commit)}) stays, and no session starts until main's engine passes (factory engine --retest checks it again)`;
    s.lineSince = new Date().toISOString();
  }
}

// Reconcile's first step, quick: fetches origin/<main> and compares its factory/ with the
// installed engine. Up to date (or installed past it by hand), the line the engine stopped runs
// again. Otherwise the check of main's engine (`factory engine --check`) runs in the background,
// started by the `start` this returns once the caller has saved `s`; while it runs the installed
// engine stays and sessions start on it. A check over its time limit is stopped and tried again
// at the next beat, once. A main whose check already failed is checked again only at a new commit
// or by `factory engine --retest`. Changes `s` (the line, `engineMain`); the caller saves it.
export function checkEngine(s, { now = Date.now() } = {}) {
  let sha;
  try {
    sha = mainCheckout({
      root: ROOT,
      mainBranch: P.mainBranch,
      dir: MAIN_CHECKOUT(),
    });
  } catch (err) {
    console.error(
      `(the engine wasn't checked against origin/${P.mainBranch}: ${err.message.split("\n")[0]})`,
    );
    return {};
  }
  let tree;
  try {
    tree = git(ROOT, "rev-parse", `${sha}:factory`);
  } catch {
    // No engine on this project's main: nothing about the engine holds it.
    delete s.engineMain;
    return {};
  }
  const was = s.engineMain;
  const running = runningCheck();
  if (installedEngine()?.tree === tree || installedPast(sha)) {
    // Installed (by the check, or by hand since it failed): a check of an older main stops.
    if (running && running.sha !== sha) stopCheck(running);
    upToDate(s, sha, tree);
    if (installedEngine()?.tree !== tree) s.engineMain.installedPast = true;
    return {};
  }
  // The same main whose check already failed: nothing new to check (a new commit checks again).
  if (was?.failed && was.commit === sha && was.tree === tree) return {};
  const same = was?.commit === sha && was.tree === tree;
  if (running) {
    const age = now - Date.parse(running.at);
    if (running.sha === sha && age < ENGINE_CHECK_MS()) {
      console.log(
        `the engine check of origin/${P.mainBranch} (${short(sha)}) is still running (${span(age)})`,
      );
      return {};
    }
    stopCheck(running);
    if (running.sha === sha) {
      const timeouts = (same ? (was.timeouts ?? 0) : 0) + 1;
      const limit = span(ENGINE_CHECK_MS());
      if (timeouts >= 2) {
        failed(s, {
          sha,
          tree,
          why: `its check timed out twice (over ${limit} each)`,
        });
        console.error(
          `the engine check of origin/${P.mainBranch} (${short(sha)}) timed out again after ${limit}: the line stops`,
        );
        return { failed: true };
      }
      s.engineMain = {
        ...was,
        commit: sha,
        tree,
        timeouts,
        at: new Date().toISOString(),
      };
      console.error(
        `the engine check of origin/${P.mainBranch} (${short(sha)}) timed out after ${limit} and was stopped: it runs again at the next beat`,
      );
      return {};
    }
  }
  // A session is live and the last install was under 3 hours ago: main's engine waits, the
  // installed one stays and sessions start on it; the next beat asks again.
  const until = waitsUntil(sha, now);
  if (until) {
    s.engineMain = {
      commit: sha,
      tree,
      waiting: true,
      until,
      at: new Date().toISOString(),
      ...(same && was.timeouts ? { timeouts: was.timeouts } : {}),
      ...(was?.failed || was?.barred ? { barred: true } : {}),
    };
    console.log(
      `origin/${P.mainBranch} (${short(sha)}) has a different engine from the installed one (${short(installedEngine()?.commit)}): a session is live, so it waits to install at ${until} (factory install-now ${short(sha)} installs it at the next beat)`,
    );
    return {};
  }
  // A main after one whose check failed keeps the sessions barred until its own check passes.
  s.engineMain = {
    commit: sha,
    tree,
    checking: true,
    at: new Date().toISOString(),
    ...(same && was.timeouts ? { timeouts: was.timeouts } : {}),
    ...(was?.failed || was?.barred ? { barred: true } : {}),
  };
  return { start: () => startCheck(sha) };
}

// Starts `factory engine --check` in the background, in its own process group, with this
// process's output, and records it.
function startCheck(sha) {
  console.log(
    `origin/${P.mainBranch} (${short(sha)}) has a different engine from the installed one (${short(installedEngine()?.commit)}): checking it in the background`,
  );
  const child = spawn(
    process.execPath,
    [
      join(import.meta.dirname, "factory.mjs"),
      "engine",
      "--check",
      "--project",
      ROOT,
    ],
    {
      cwd: ROOT,
      env: process.env,
      detached: true,
      stdio: ["ignore", "inherit", "inherit"],
    },
  );
  child.on("error", (err) =>
    console.error(`(the engine check couldn't start: ${err.message})`),
  );
  if (child.pid)
    writeCheck({ pid: child.pid, sha, at: new Date().toISOString() });
  child.unref();
}

// Main's CI at `sha` (the push's runs, the config's workflow when it names one), newest attempt
// of each: `{ state: "green" | "waiting" | "red" | "unknown", url, jobs, why }`. "unknown" (gh
// failed, no run, a run cancelled) means the tests run here instead.
export function ciVerdict(sha, { dir = ROOT, now = Date.now() } = {}) {
  let runs;
  try {
    runs = JSON.parse(
      gh([
        "run",
        "list",
        "--commit",
        sha,
        "--event",
        "push",
        ...(P.ci?.workflow ? ["--workflow", P.ci.workflow] : []),
        "--json",
        "databaseId,status,conclusion,url,name",
        "--limit",
        "20",
      ]),
    );
  } catch (err) {
    return {
      state: "unknown",
      why: `gh failed: ${firstLine(err.stderr || err.message)}`,
    };
  }
  if (!Array.isArray(runs)) return { state: "unknown", why: "gh said no runs" };
  // gh lists the newest first: each workflow's latest attempt.
  const latest = [
    ...new Map([...runs].reverse().map((r) => [r.name, r])).values(),
  ];
  if (!latest.length) {
    let age = Number.POSITIVE_INFINITY;
    try {
      age = now - Number(git(dir, "show", "-s", "--format=%ct", sha)) * 1000;
    } catch {
      // Unknown: not waited on.
    }
    return P.ci?.workflow && age < CI_START_MS
      ? { state: "waiting", why: "no run has started yet" }
      : { state: "unknown", why: "no CI run on it" };
  }
  const going = latest.find((r) => r.status !== "completed");
  if (going) return { state: "waiting", url: going.url };
  const red = latest.filter((r) => RED_RUN.includes(r.conclusion));
  if (red.length) {
    const jobs = red.flatMap((r) => {
      try {
        const view = JSON.parse(
          gh(["run", "view", String(r.databaseId), "--json", "jobs"]),
        );
        const names = (view.jobs ?? [])
          .filter((j) => RED_RUN.includes(j.conclusion))
          .map((j) => j.name);
        return names.length ? names : [r.name];
      } catch {
        return [r.name];
      }
    });
    return { state: "red", url: red[0].url, jobs };
  }
  if (latest.every((r) => GREEN_RUN.includes(r.conclusion)))
    return { state: "green", url: latest[0].url };
  const odd = latest.find((r) => !GREEN_RUN.includes(r.conclusion));
  return {
    state: "unknown",
    url: odd.url,
    why: `its CI run was ${odd.conclusion}`,
  };
}

// Main's engine tests in `dir` (the check's checkout), with CI's time limits (CI=1): the
// project's install command first (#240), then `npm run test:factory`, whose failing test files
// are each run again alone, once (issue #298): a test that passes alone is flaky, and fails
// nothing. `{ ok, flaky, why, output }`.
function localTests(dir) {
  const env = { ...process.env, CI: process.env.CI || "1" };
  delete env.NODE_TEST_CONTEXT;
  const run = (command, args, timeout = LOCAL_TESTS_MS) =>
    spawnSync(command, args, {
      cwd: dir,
      env,
      encoding: "utf8",
      timeout,
      maxBuffer: 64 * 1024 * 1024,
    });
  const output = (r) =>
    [r.stdout, r.stderr, r.error?.message]
      .filter((x) => typeof x === "string" && x.trim())
      .join("\n");
  if (P.commands?.install) {
    const setup = run("sh", ["-c", P.commands.install], 15 * 60_000);
    if (setup.status !== 0)
      return {
        ok: false,
        why: `its install command failed (${P.commands.install})`,
        output: output(setup),
      };
  }
  const check = { run: "npm run test:factory" };
  const tests = run("npm", ["run", "test:factory"]);
  if (tests.status === 0) return { ok: true, flaky: [] };
  const out = output(tests);
  const again =
    tests.status == null
      ? null
      : rerunAlone(check, out, {
          cwd: dir,
          run: (command) => run("sh", ["-c", command]),
        });
  if (again && !again.failing.length) return { ok: true, flaky: again.flaky };
  const failing = again?.failing ?? [];
  return {
    ok: false,
    why:
      tests.status == null
        ? `its tests didn't finish in ${LOCAL_TESTS_MS / 60_000} min`
        : failing.length
          ? `its tests fail (${failing.map((t) => `${t.file}: ${t.name}`).join("; ")})`
          : "its tests fail",
    output: out,
  };
}

// `factory engine --check`, in the background (or under --retest): main's engine is installed
// when main's CI passed at its commit, without running the tests here; while CI runs, nothing
// changes (the next beat asks again); when CI failed, the line stops with the failing jobs and
// the run's link. When CI can't say (gh fails, no run, a cancelled run), the tests run here.
export function engineCheck() {
  try {
    return checkMainEngine();
  } finally {
    try {
      if (JSON.parse(readFileSync(checkFile(), "utf8")).pid === process.pid)
        rmSync(checkFile(), { force: true });
    } catch {
      // No record.
    }
  }
}

function checkMainEngine() {
  const dir = ENGINE_CHECKOUT();
  let sha;
  let tree;
  try {
    sha = mainCheckout({ root: ROOT, mainBranch: P.mainBranch, dir });
    tree = git(dir, "rev-parse", `${sha}:factory`);
  } catch (err) {
    console.error(
      `(the engine check couldn't check out origin/${P.mainBranch}: ${firstLine(err.message)})`,
    );
    return {};
  }
  if (installedEngine()?.tree === tree) {
    update((d) => upToDate(d, sha, tree));
    return {};
  }
  const ci = ciVerdict(sha, { dir });
  if (ci.state === "waiting") {
    console.log(
      `waiting on CI for ${short(sha)}${ci.url ? ` (${ci.url})` : ci.why ? ` (${ci.why})` : ""}: the installed engine stays`,
    );
    return { waiting: true };
  }
  if (ci.state === "red") {
    const why = `its CI failed: ${ci.jobs.join(", ")} (${ci.url})`;
    update((d) => failed(d, { sha, tree, why }));
    console.error(
      `the engine on origin/${P.mainBranch} (${short(sha)}) isn't installed and the line stops: ${why}`,
    );
    return { failed: true };
  }
  let local = null;
  if (ci.state === "green")
    console.log(
      `origin/${P.mainBranch}'s CI passed at ${short(sha)} (${ci.url}): installing its engine`,
    );
  else {
    console.log(
      `main's CI can't say for ${short(sha)} (${ci.why}): running npm run test:factory here`,
    );
    local = localTests(dir);
    if (!local.ok) {
      update((d) => failed(d, { sha, tree, why: local.why }));
      const out = String(local.output ?? "")
        .trim()
        .split("\n")
        .slice(-20)
        .join("\n");
      console.error(
        `the engine on origin/${P.mainBranch} (${short(sha)}) fails its tests, so it isn't installed and the line stops: ${local.why}\n${out}`,
      );
      return { failed: true };
    }
    if (local.flaky.length)
      console.log(
        `flaky (passed run alone): ${local.flaky.map((t) => `${t.file}: ${t.name}`).join("; ")}`,
      );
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
    const why = `it didn't install: ${firstLine(install.stderr || install.error?.message)}`;
    update((d) => failed(d, { sha, tree, why, stop: false }));
    console.error(
      `(the engine on origin/${P.mainBranch} (${short(sha)}) passes but ${why})`,
    );
    return { failed: true };
  }
  update((d) => upToDate(d, sha, tree));
  if (local?.flaky?.length)
    logChange({
      kind: "engine",
      text: `flaky on origin/${P.mainBranch} at ${short(sha)} (passed run alone; its engine installed): ${local.flaky.map((t) => `${t.file}: ${t.name}`).join("; ")}`,
    });
  console.log(
    `reinstalled the engine from origin/${P.mainBranch} (${short(sha)}): ${ci.state === "green" ? "its CI passed" : "its tests pass"}`,
  );
  return { installed: true };
}

// `factory engine --retest`: main's engine is checked again now, here, even at a commit whose
// check failed (a flaky failure, or CI run again), and the retest is logged in the change log.
export function retestEngine() {
  const running = runningCheck();
  if (running) stopCheck(running);
  let was = null;
  update((d) => {
    was = d.engineMain ?? null;
    if (!was) return;
    const next = {
      ...was,
      ...(was.failed || was.barred ? { barred: true } : {}),
    };
    for (const k of [
      "failed",
      "why",
      "timeouts",
      "checking",
      "waiting",
      "until",
    ])
      delete next[k];
    d.engineMain = next;
  });
  writeCheck({
    pid: process.pid,
    sha: was?.commit ?? null,
    at: new Date().toISOString(),
  });
  logChange({
    kind: "engine",
    text: `engine check run again (factory engine --retest) for origin/${P.mainBranch} at ${short(was?.commit)}${was?.failed ? `, which failed: ${was.why ?? "its tests"}` : ""}`,
  });
  return engineCheck();
}

// `factory status`'s engine line.
export function engineLine(s) {
  const installed = installedEngine();
  const main = s?.engineMain;
  const head = `engine: installed from ${installed?.commit ? short(installed.commit) : "an unrecorded commit (run factory install)"}`;
  if (!main?.tree) return head;
  if (installed?.tree === main.tree)
    return `${head}, up to date with origin/${P.mainBranch}`;
  if (main.installedPast)
    return `${head}, past origin/${P.mainBranch} (${short(main.commit)}): installed by hand`;
  const running = runningCheck();
  const state = main.failed
    ? `: ${main.why ?? "its tests failed"}`
    : running
      ? `: its check is running (since ${running.at})`
      : main.waiting && main.until
        ? `: waits to install at ${main.until}, or at once when no session is live`
        : "";
  return `${head}, behind origin/${P.mainBranch} (${short(main.commit)})${state}`;
}
