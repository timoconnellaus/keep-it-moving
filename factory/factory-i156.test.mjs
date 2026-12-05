// Factory item i156: the engine applies kim's `parallel.changed` `{ to }` as `factory parallel <n>`
// does (sets the state's parallel, logs the change by the owner, pushes), and the heartbeat fills
// the line to the new number in the same wake. Lowering it drains: nothing running is stopped,
// sent back or relaunched, and nothing new is fed until the count is below the number.
//
// Through the real `factory` command, in a throwaway project installed on a throwaway machine:
// stand-ins for orca (which makes each workspace as a git worktree, and logs every call), gh (no
// issues, no PRs) and kim (whose `factory wait` hands the heartbeat one batch, then waits).
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { newItem } from "./machine.mjs";
import { FIVE_EXAMPLES } from "./test-helpers.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function script(file, body) {
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
}

const TERMINAL = ["deployable", "done", "dropped"];

// A project with `busy` items at work (contract, build, verify… in turn) and `queued` items
// queued, its line and parallel as given, linked to a factory in kim.
function setup({ parallel, busy, queued, line = "running" }) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "i156-")));
  const bin = join(base, "bin");
  mkdirSync(bin);
  const ws = join(base, "ws");
  mkdirSync(ws);
  const orcaLog = join(base, "orca.log");
  writeFileSync(orcaLog, "");
  const batchFile = join(base, "batch.json");
  const served = join(base, "served");
  script(join(bin, "sandbox-exec"), 'shift 2\nexec "$@"');
  // Each queued issue is open with its five agreed examples (issue #47), and has no blocked-by
  // links (blockers.mjs); anything else is empty.
  const view = JSON.stringify({
    title: "An issue",
    labels: [{ name: "factory" }],
    body: FIVE_EXAMPLES,
    state: "OPEN",
  });
  script(
    join(bin, "gh"),
    `if [ "$1" = api ] && [ "$2" = graphql ]; then echo '{"data":{"repository":{"issues":{"nodes":[]}}}}'
elif [ "$1" = issue ] && [ "$2" = view ]; then cat <<'JSON'
${view}
JSON
else echo '[]'; fi`,
  );
  // `kim factory wait` hands out the batch once, then waits as a quiet kim would; anything else
  // (a push) succeeds.
  script(
    join(bin, "kim"),
    `if [ "$1" = factory ] && [ "$2" = wait ]; then
  if [ -f ${JSON.stringify(batchFile)} ] && [ ! -f ${JSON.stringify(served)} ]; then
    touch ${JSON.stringify(served)}; cat ${JSON.stringify(batchFile)}
  else sleep 120; echo '{"type":"events","cursor":null,"events":[]}'; fi
else echo '{}'; fi`,
  );
  script(
    join(bin, "orca"),
    `echo "$*" >> ${JSON.stringify(orcaLog)}
if [ "$1" = worktree ]; then
  while [ "$#" -gt 0 ]; do
    case "$1" in --name) name="$2";; --branch) branch="$2";; --repo) repo="\${2#path:}";; esac
    shift
  done
  git -C "$repo" worktree add -q -b "$branch" ${JSON.stringify(ws)}/"$name" >&2
  echo "{\\"worktree\\":{\\"path\\":\\"${ws}/$name\\"}}"
else echo '{}'; fi`,
  );
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    FACTORY_ENGINE_HOME: join(base, "engine"),
    FACTORY_COMMAND: join(base, "cmd", "factory"),
    FACTORY_LAUNCH_AGENTS: join(base, "agents"),
    FACTORY_NO_RETRO: "1",
  };
  for (const k of [
    "FACTORY_HOME",
    "FACTORY_SHARED",
    "FACTORY_PROJECT",
    "FACTORY_REPO",
    "FACTORY_PARENT_WORKTREE",
    "FACTORY_BOT",
  ])
    delete env[k];
  const root = join(base, "repo");
  mkdirSync(join(root, ".factory"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "onefiftysix",
  repo: "me/onefiftysix",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, "home"))} },
  launchd: { label: "dev.factory.test-i156" },
};
`,
  );
  const git = (...a) => execFileSync("git", a, { cwd: root, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  git(
    "-c",
    "user.email=f@x",
    "-c",
    "user.name=f",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "start",
  );
  const stations = ["contract", "build", "verify", "ci", "merge"];
  const items = {};
  for (let n = 1; n <= busy; n++) {
    const id = `i${n}`;
    const worktree = join(base, "busy-ws", id);
    mkdirSync(worktree, { recursive: true });
    items[id] = {
      ...newItem({
        id,
        kind: "change",
        title: `Busy ${n}`,
        source: { issue: n },
      }),
      station: stations[(n - 1) % stations.length],
      branch: `factory/${id}`,
      worktree,
    };
  }
  for (let n = 1; n <= queued; n++) {
    const id = `i${100 + n}`;
    items[id] = {
      ...newItem({
        id,
        kind: "change",
        title: `Queued ${n}`,
        source: { issue: 100 + n },
      }),
      station: "queued",
    };
  }
  mkdirSync(join(base, "state"), { recursive: true });
  const stateFile = join(base, "state", "state.json");
  writeFileSync(
    stateFile,
    JSON.stringify(
      {
        version: 1,
        items,
        ranking: [],
        line,
        parallel,
        kim: { id: "f-i156", url: "https://kim.test/f/f-i156", cursor: 1 },
      },
      null,
      2,
    ),
  );
  const factory = (...args) =>
    spawnSync(process.execPath, [FACTORY, ...args, "--project", root], {
      cwd: base,
      env,
      encoding: "utf8",
    });
  const installed = factory("install", "--no-agent");
  assert.equal(installed.status, 0, installed.stderr);
  const state = () => JSON.parse(readFileSync(stateFile, "utf8"));
  const editState = (fn) => {
    const s = state();
    fn(s);
    writeFileSync(stateFile, JSON.stringify(s, null, 2));
  };
  const busyNow = () =>
    Object.values(state().items).filter(
      (i) => i.station !== "queued" && !TERMINAL.includes(i.station),
    );
  let next = 10;
  const batch = (...events) => ({
    type: "events",
    cursor: next + events.length,
    events: events.map(([type, payload]) => ({
      id: ++next,
      type,
      payload,
      at: new Date().toISOString(),
    })),
  });
  // Applies a batch as the heartbeat does (`factory kim events --file`).
  const events = (...list) => {
    const file = join(base, `events-${next}.json`);
    writeFileSync(file, JSON.stringify(batch(...list)));
    return factory("kim", "events", "--file", file);
  };
  // Runs the heartbeat (`factory watch --feed`) with kim holding `list` as its next batch, until
  // `done(state)` holds or `ms` pass; returns what it printed. The deadline allows for a machine
  // busy with other sessions' checks (#227): a wake that finishes returns as soon as it does.
  const wake = async (list, done, ms = 150_000) => {
    writeFileSync(batchFile, JSON.stringify(batch(...list)));
    const child = spawn(
      process.execPath,
      [FACTORY, "watch", "--feed", "--project", root],
      { cwd: base, env, stdio: "pipe", detached: true },
    );
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    const deadline = Date.now() + ms;
    let ok = false;
    while (Date.now() < deadline) {
      await sleep(250);
      try {
        if (done(state())) {
          ok = true;
          break;
        }
      } catch {
        // the state is being written: look again
      }
    }
    // Let the wake's feed loop finish before stopping it.
    await sleep(ok ? 3000 : 0);
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      /* gone */
    }
    return { ok, out };
  };
  const launches = () =>
    readFileSync(orcaLog, "utf8")
      .split("\n")
      .filter((l) => l && !l.startsWith("worktree"));
  return {
    base,
    factory,
    state,
    editState,
    busyNow,
    events,
    wake,
    launches,
    served: () => existsSync(served),
  };
}

const out = (r) => `${r.stdout}\n${r.stderr}`;
const parallelChanges = (p) =>
  JSON.parse(p.factory("changes", "--json").stdout).filter(
    (c) => c.kind === "parallel",
  );
const snapshotLine = (p) => {
  const r = p.factory("kim", "push", "--dry-run");
  assert.equal(r.status, 0, out(r));
  return JSON.parse(r.stdout).line;
};

test("1. Given the line running at 3 with 3 items open and 6 queued, when kim sends parallel.changed { to: 5 }, then within that heartbeat wake the engine has parallel 5 and two more items have started at contract", async () => {
  const p = setup({ parallel: 3, busy: 3, queued: 6 });
  const before = Object.keys(p.state().items).filter(
    (id) => p.state().items[id].station === "queued",
  );
  const { ok, out: text } = await p.wake(
    [["parallel.changed", { to: 5 }]],
    (s) =>
      s.parallel === 5 &&
      Object.values(s.items).filter((i) => i.station !== "queued").length >= 5,
  );
  assert.ok(p.served(), "the heartbeat read kim's batch");
  assert.ok(ok, `the line didn't fill to 5 in the wake:\n${text}`);
  const s = p.state();
  assert.equal(s.parallel, 5);
  const started = before.filter((id) => s.items[id].station !== "queued");
  assert.equal(started.length, 2, `started: ${started.join(", ")}`);
  for (const id of started) assert.equal(s.items[id].station, "contract");
  assert.equal(p.busyNow().length, 5);
});

test("2. Given that change, then the factory's change log has a parallel entry from 3 to 5 by the owner, and the snapshot carries 5 and when it was set", () => {
  const p = setup({ parallel: 3, busy: 3, queued: 0 });
  const t0 = Date.now();
  const r = p.events(["parallel.changed", { to: 5 }]);
  assert.equal(r.status, 0, out(r));
  assert.equal(p.state().parallel, 5);
  const last = parallelChanges(p).at(-1);
  assert.ok(last, "a parallel change is logged");
  assert.equal(last.text, "parallel 3 → 5");
  assert.equal(last.by, "owner");
  const line = snapshotLine(p);
  assert.equal(line.parallel, 5);
  assert.ok(
    Date.parse(line.parallelSince) >= t0 - 1000,
    `parallelSince: ${line.parallelSince}`,
  );
});

test("3. Given 5 items open at 5, when kim lowers it to 3, then nothing is stopped, sent back or relaunched; nothing is fed until a third item finishes, and then one is", () => {
  const p = setup({ parallel: 5, busy: 5, queued: 3 });
  const open = () =>
    Object.fromEntries(
      p.busyNow().map((i) => [i.id, [i.station, i.history.length, i.waiting]]),
    );
  const before = open();
  const r = p.events(["parallel.changed", { to: 3 }]);
  assert.equal(r.status, 0, out(r));
  assert.equal(p.state().parallel, 3);
  assert.deepEqual(open(), before, "the running items are as they were");
  assert.deepEqual(p.launches(), [], "no session was launched or relaunched");
  const queuedNow = () =>
    Object.values(p.state().items).filter((i) => i.station === "queued").length;

  const feed = p.factory("feed", "--no-gh");
  assert.match(out(feed), /At capacity \(5\/3\)/);
  assert.equal(queuedNow(), 3);
  assert.deepEqual(open(), before);

  // One finishes: 4 open, still over 3.
  p.editState((s) => (s.items.i1.station = "done"));
  assert.match(out(p.factory("feed", "--no-gh")), /At capacity \(4\/3\)/);
  assert.equal(queuedNow(), 3);
  // A second finishes: 3 open = 3.
  p.editState((s) => (s.items.i2.station = "done"));
  assert.match(out(p.factory("feed", "--no-gh")), /At capacity \(3\/3\)/);
  assert.equal(queuedNow(), 3);
  // A third finishes: 2 open, one is fed.
  p.editState((s) => (s.items.i3.station = "done"));
  const fed = p.factory("feed", "--no-gh");
  assert.equal(fed.status, 0, out(fed));
  assert.equal(queuedNow(), 2);
  assert.equal(p.busyNow().length, 3);
});

test("4. Given the line stopped, when kim raises it to 5, then parallel changes and nothing is fed; when the line runs again, it fills to 5 in that wake", async () => {
  const p = setup({
    parallel: 3,
    busy: 3,
    queued: 4,
    line: "stopped: holiday",
  });
  const r = p.events(["parallel.changed", { to: 5 }]);
  assert.equal(r.status, 0, out(r));
  assert.equal(p.state().parallel, 5);
  const feed = p.factory("feed", "--no-gh");
  assert.match(out(feed), /The line is stopped/);
  assert.equal(p.busyNow().length, 3);

  const { ok, out: text } = await p.wake(
    [["line.running", {}]],
    (s) =>
      s.line === "running" &&
      Object.values(s.items).filter((i) => i.station !== "queued").length >= 5,
  );
  assert.ok(ok, `the line didn't fill to 5 when it ran:\n${text}`);
  assert.equal(p.busyNow().length, 5);
  assert.equal(p.state().parallel, 5);
});

test("5. Given fewer items queued than free slots, when kim raises it to 6, then every queued item starts and the feed loop stops without error", async () => {
  const p = setup({ parallel: 2, busy: 2, queued: 1 });
  const { ok, out: text } = await p.wake(
    [["parallel.changed", { to: 6 }]],
    (s) =>
      s.parallel === 6 &&
      Object.values(s.items).every((i) => i.station !== "queued"),
  );
  assert.ok(ok, `the queued item didn't start:\n${text}`);
  assert.equal(p.state().items.i101.station, "contract");
  assert.equal(p.busyNow().length, 3);
  assert.doesNotMatch(text, /factory feed failed/);
});

test("7. Given the engine was offline while the owner changed it to 4 then 6, when it reads its events, then it applies the latest only, ending at 6, and fills to 6", async () => {
  const p = setup({ parallel: 3, busy: 3, queued: 6 });
  const { ok, out: text } = await p.wake(
    [
      ["parallel.changed", { to: 4 }],
      ["parallel.changed", { to: 6 }],
    ],
    (s) =>
      s.parallel === 6 &&
      Object.values(s.items).filter((i) => i.station !== "queued").length >= 6,
  );
  assert.ok(ok, `the line didn't fill to 6:\n${text}`);
  assert.equal(p.state().parallel, 6);
  assert.equal(p.busyNow().length, 6);
  const changes = parallelChanges(p);
  assert.equal(changes.at(-1).text, "parallel 3 → 6");
  assert.equal(
    changes.filter((c) => /→ 4$/.test(c.text)).length,
    0,
    "the 4 in between was never applied",
  );
});

test("9. Given `factory parallel 2` run on the machine, when the engine pushes, then the snapshot carries 2 and when it was set", () => {
  const p = setup({ parallel: 3, busy: 0, queued: 0 });
  const t0 = Date.now();
  const r = p.factory("parallel", "2");
  assert.equal(r.status, 0, out(r));
  const line = snapshotLine(p);
  assert.equal(line.parallel, 2);
  assert.ok(
    Date.parse(line.parallelSince) >= t0 - 1000,
    `parallelSince: ${line.parallelSince}`,
  );
});
