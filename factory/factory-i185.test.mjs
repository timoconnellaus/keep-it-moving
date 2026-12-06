// Factory item i185: no write of the state may drop another's event, and an item whose station
// needs a session but has none is held as a factory problem once relaunching it (issue #127) has
// been tried three times.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { writeRecord } from "./sessions.mjs";
import { load, save } from "./store.mjs";
import { itemAt } from "./test-helpers.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");

// The item's three relaunches (issue #127) tried, the last over 40 minutes ago.
function spendRelaunches(p) {
  const file = join(p.dir, "state", "state.json");
  const s = JSON.parse(readFileSync(file, "utf8"));
  s.items[p.id].noSession = {
    ...s.items[p.id].noSession,
    tries: 3,
    lastTry: new Date(Date.now() - 41 * 60_000).toISOString(),
  };
  writeFileSync(file, JSON.stringify(s, null, 2));
}

// Stand-ins for gh and orca, so nothing here reaches GitHub or starts a chat. gh answers a PR
// view from the file $FAKE_PR names (written once the test knows the head), and files an issue as
// #900; anything else fails, as gh does offline.
const fake = mkdtempSync(join(tmpdir(), "i185-fake-"));
const prFile = join(fake, "pr.json");
writeFileSync(
  join(fake, "gh"),
  `#!/bin/sh
case "$1 $2" in
  "issue create") echo "https://github.com/me/item-at/issues/900" ;;
  "pr view") cat "$FAKE_PR" ;;
  *) echo "gh (fake): $*" >&2; exit 1 ;;
esac
`,
);
writeFileSync(join(fake, "orca"), "#!/bin/sh\nexit 0\n");
chmodSync(join(fake, "gh"), 0o755);
chmodSync(join(fake, "orca"), 0o755);
process.env.PATH = `${fake}:${process.env.PATH}`;
process.env.FAKE_PR = prFile;

const children = [];
after(() => {
  for (const c of children) c.kill("SIGKILL");
});

// The real factory command, run in the background, for the project itemAt made.
function factoryAsync(p, cwd, ...args) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("FACTORY_")) delete env[k];
  Object.assign(env, {
    FACTORY_PROJECT: p.root,
    FACTORY_ENGINE_HOME: join(p.dir, "engine"),
    FACTORY_NO_RETRO: "1",
    FACTORY_NO_PROOF: "1",
  });
  const child = spawn(process.execPath, [FACTORY, ...args], { cwd, env });
  const timer = setTimeout(() => child.kill("SIGKILL"), 60_000);
  child.on("exit", () => clearTimeout(timer));
  children.push(child);
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  return new Promise((done) =>
    child.on("exit", (status) => done({ status, out })),
  );
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const stateDir = (p) => join(p.dir, "state");
const beat = (p) => p.factory(p.root, "reconcile");

// A live session of the item's role: a process the engine takes for a relay.
function liveSession(p, role, station) {
  const child = spawn(
    process.execPath,
    ["-e", "setTimeout(() => {}, 120000)", "relay.mjs"],
    { stdio: "ignore" },
  );
  children.push(child);
  writeRecord(stateDir(p), {
    item: p.id,
    role,
    station,
    pid: child.pid,
    child: null,
    sessionId: `s-${child.pid}`,
    startedAt: new Date().toISOString(),
  });
  return child;
}

test(
  "1. Two processes send events for the same item 10 ms apart: both are in its history",
  { timeout: 300_000 },
  async () => {
    const p = itemAt("contract", { item: { pr: null } });
    // The state's lock held while both read the item, so both have read it before either writes.
    const lock = join(stateDir(p), "state.json.lock");
    mkdirSync(lock);
    const hold = (marker) =>
      factoryAsync(
        p,
        p.root,
        "event",
        p.id,
        "blocked",
        "--class",
        "spec",
        "--summary",
        `held by ${marker}`,
        "--prevent",
        "nothing",
        "--detail",
        marker,
      );
    const first = hold("EVENT-ONE-7c1");
    await wait(10);
    const second = hold("EVENT-TWO-7c2");
    await wait(3000);
    rmSync(lock, { recursive: true, force: true });
    const [a, b] = await Promise.all([first, second]);
    assert.equal(a.status, 0, a.out);
    assert.equal(b.status, 0, b.out);
    const details = p
      .state()
      .history.filter((h) => h.event === "blocked")
      .map((h) => h.detail);
    assert.ok(
      details.includes("EVENT-ONE-7c1"),
      `the first event is in the history: ${JSON.stringify(details)}`,
    );
    assert.ok(
      details.includes("EVENT-TWO-7c2"),
      `the second event is in the history: ${JSON.stringify(details)}`,
    );
  },
);

test(
  "2. A session stops after another event moved its item: the stop doesn't rewrite the item's station",
  { timeout: 300_000 },
  () => {
    const p = itemAt("verify");
    // The verifier finds the scenarios wrong: the item goes to the contract.
    p.factory(
      p.work,
      "event",
      p.id,
      "scenarios-wrong",
      "--summary",
      "the scenarios are wrong",
      "--detail",
      "x",
      "--no-launch",
    );
    assert.equal(p.state().station, "contract");
    // The verifier's process still holds the state as it read it then.
    const was = process.env.FACTORY_SHARED;
    process.env.FACTORY_SHARED = stateDir(p);
    try {
      const stale = load();
      // The contract session sends contract-ok: the item goes back to verify.
      p.factory(
        p.work,
        "event",
        p.id,
        "contract-ok",
        "--detail",
        "1 scenarios",
        "--no-launch",
      );
      assert.equal(p.state().station, "verify");
      // The verifier's stop writes its copy, changing only something of its own on the item.
      stale.items[p.id] = { ...stale.items[p.id], stopMarker: "STOP-9f3" };
      save(stale);
    } finally {
      if (was === undefined) delete process.env.FACTORY_SHARED;
      else process.env.FACTORY_SHARED = was;
    }
    const item = p.state();
    assert.equal(
      item.station,
      "verify",
      "the item stays where contract-ok moved it",
    );
    assert.equal(
      item.history.at(-1).event,
      "contract-ok",
      "contract-ok is still the item's last event",
    );
    assert.equal(item.waiting ?? null, null);
  },
);

test(
  '3. An item at contract with no live session and no hold, relaunched three times: held as factory, "no session at contract"',
  { timeout: 300_000 },
  () => {
    const p = itemAt("contract", { item: { pr: null } });
    beat(p);
    spendRelaunches(p);
    beat(p);
    const item = p.state();
    assert.equal(item.station, "contract");
    assert.ok(item.waiting, "the item is held");
    assert.equal(item.waiting.class, "factory");
    assert.match(item.waiting.reason, /no session at contract/);
  },
);

test(
  "4. An item at contract with no live session for one beat only: not held yet",
  { timeout: 300_000 },
  () => {
    const p = itemAt("contract", { item: { pr: null } });
    beat(p);
    const item = p.state();
    assert.equal(item.station, "contract");
    assert.equal(
      item.waiting ?? null,
      null,
      "one beat without a session holds nothing",
    );
    // Once its relaunches are spent, the next beat, still with no session, does hold it.
    spendRelaunches(p);
    beat(p);
    assert.match(p.state().waiting?.reason ?? "", /no session at contract/);
  },
);

test(
  "5. An item at contract with a live contract session, over two beats: not held",
  { timeout: 300_000 },
  () => {
    const p = itemAt("contract", { item: { pr: null } });
    const session = liveSession(p, "contract", "contract");
    beat(p);
    beat(p);
    const item = p.state();
    assert.equal(item.station, "contract");
    assert.equal(
      item.waiting ?? null,
      null,
      "an item with its session isn't held",
    );
    assert.equal(session.exitCode, null, "its session still runs");
  },
);

test(
  "6. An item at contract already held, with no session, over two beats: its hold stays as it was",
  { timeout: 300_000 },
  () => {
    const p = itemAt("contract", { item: { pr: null } });
    p.factory(
      p.root,
      "event",
      p.id,
      "blocked",
      "--class",
      "spec",
      "--summary",
      "SPEC-HOLD-4d1",
      "--prevent",
      "a clearer spec",
      "--detail",
      "the spec contradicts itself",
    );
    const before = p.state();
    beat(p);
    beat(p);
    const item = p.state();
    assert.equal(item.waiting.class, "spec", "still the spec hold");
    assert.match(item.waiting.reason, /SPEC-HOLD-4d1/);
    assert.equal(
      item.history.length,
      before.history.length,
      "no new hold was added",
    );
  },
);

test(
  "7. An item at ci, whose station has no session, over two beats: not held",
  { timeout: 300_000 },
  () => {
    const p = itemAt("ci");
    writeFileSync(
      prFile,
      JSON.stringify({
        state: "OPEN",
        headRefOid: p.state().verdict.sha,
        statusCheckRollup: [{ status: "IN_PROGRESS" }],
        mergeable: "MERGEABLE",
        body: "",
      }),
    );
    beat(p);
    beat(p);
    const item = p.state();
    assert.equal(item.station, "ci");
    assert.equal(
      item.waiting ?? null,
      null,
      "ci waits on GitHub, not a session",
    );
  },
);
