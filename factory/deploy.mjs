// The owner's Deploy (README, "Deploys"): main, from a clean checkout, for every merged item
// waiting.

import { spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { P, sh } from "./context.mjs";
import { pushKim } from "./floor.mjs";
import { deployable } from "./line.mjs";
import { apply } from "./machine.mjs";
import { home, load, save } from "./store.mjs";

// Whether a deploy another process started is still running. One whose process is gone (it
// stopped half way) is not, so the next Deploy runs.
export function deployRunning(s) {
  const d = s.deploy;
  if (!d?.running) return false;
  if (!d.pid) return true;
  try {
    process.kill(d.pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}

// The owner's Deploy (factory/README.md, "Deploys"): the config's `deploy.run`, in the engine's own
// clean checkout of the main branch fetched to origin's head, so it ships whatever main is
// (commits that aren't items too). Every item waiting at deployable when it starts goes to done
// when it succeeds; when it fails they stay, the line runs on, and the floor says so, with Retry.
// The log is kept in the hidden home only, since a deploy's output may hold secrets. With nothing
// waiting, or a deploy running, or a request made before the last deploy finished, it does nothing.
export function deploy(s, { askedAt = null } = {}) {
  if (!P.deploy) {
    console.log(`(${P.name} has no deploy in its config: nothing to do)`);
    return null;
  }
  if (deployRunning(s)) {
    console.log("a deploy is running already: this request is left");
    return null;
  }
  // A press made before the last deploy finished was made while it ran (or before it began), and
  // is left: a second request while one runs is ignored, even when that deploy then fails. A
  // Retry pressed after it finished runs.
  const lastEnd = s.deploy?.last?.at;
  if (askedAt && lastEnd && askedAt < lastEnd) {
    console.log("asked for before the last deploy finished: left");
    return null;
  }
  const waiting = deployable(s).map((i) => i.id);
  if (!waiting.length) {
    console.log("nothing waits to deploy");
    return null;
  }
  const startedAt = new Date().toISOString();
  s.deploy = { ...s.deploy, running: true, pid: process.pid, startedAt };
  save(s);
  pushKim(s);

  const dir = join(home(), "deploy");
  const checkout = join(dir, "checkout");
  const log = join(dir, "logs", `${startedAt.replace(/[:.]/g, "-")}.log`);
  mkdirSync(dirname(log), { recursive: true });
  const write = (text) => writeFileSync(log, text, { flag: "a" });
  write(
    `deploy for ${P.name} at ${startedAt}\nwaiting: ${waiting.join(", ")}\n$ ${P.deploy.run}\n\n`,
  );
  let sha = null;
  let ok = false;
  try {
    sh("git", ["fetch", "--quiet", "origin", P.mainBranch]);
    sha = sh("git", ["rev-parse", `origin/${P.mainBranch}`]).trim();
    // A fresh checkout every time: nothing left from the last deploy.
    if (existsSync(checkout)) {
      try {
        sh("git", ["worktree", "remove", "--force", checkout]);
      } catch {
        rmSync(checkout, { recursive: true, force: true });
      }
    }
    sh("git", ["worktree", "prune"]);
    sh("git", ["worktree", "add", "--quiet", "--detach", checkout, sha]);
    write(`main is at ${sha}\n\n`);
    console.log(
      `deploying ${P.mainBranch} at ${sha.slice(0, 12)} (${waiting.join(", ")})`,
    );
    const out = openSync(log, "a");
    try {
      const r = spawnSync("/bin/sh", ["-c", P.deploy.run], {
        cwd: checkout,
        stdio: ["ignore", out, out],
        env: { ...process.env, FACTORY_DEPLOY_SHA: sha },
      });
      ok = r.status === 0;
      if (!ok)
        write(
          `\nthe deploy ${r.error ? `couldn't run: ${r.error.message}` : `exited with ${r.status ?? r.signal}`}\n`,
        );
    } finally {
      closeSync(out);
    }
  } catch (err) {
    write(`\n${err.stderr || err.message}\n`);
  }
  const at = new Date().toISOString();
  write(`\n${ok ? "deployed" : "failed"} at ${at}\n`);
  // The state as it is now: other processes may have changed it while this ran.
  const fresh = load();
  if (ok)
    for (const id of waiting) {
      const item = fresh.items[id];
      if (item?.station === "deployable")
        fresh.items[id] = apply(item, { type: "deployed", sha });
    }
  fresh.deploy = {
    running: false,
    last: { at, ok, sha, startedAt, log, items: waiting },
  };
  save(fresh);
  Object.assign(s, fresh);
  console.log(
    ok
      ? `deployed ${sha.slice(0, 12)}: ${waiting.join(", ")} done`
      : `the deploy failed: ${waiting.join(", ")} still wait (the log: ${log})`,
  );
  return { ok, sha, log, items: waiting };
}
