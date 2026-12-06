// i238 (issue #238): the engine's tests share one fake gh and orca (factory/test-fakes.mjs), so a
// new engine call is answered in one place and a session launch is cheap to test.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { newItem } from "./machine.mjs";
import { itemAt } from "./test-helpers.mjs";

const fakes = () => import("./test-fakes.mjs");
const tmp = (name) => realpathSync(mkdtempSync(join(tmpdir(), name)));
const out = (r) => `${r.stdout ?? ""}\n${r.stderr ?? ""}`;

// Call a fake as the engine does: by name, on a PATH with the fakes first.
const call = (f, tool, ...args) =>
  spawnSync(tool, args, {
    encoding: "utf8",
    env: { ...process.env, PATH: `${f.bin}:${process.env.PATH}` },
  });

const launches = (calls) =>
  calls.filter(
    (c) => c.tool === "orca" && c.args[0] === "agent" && c.args[1] === "launch",
  );

// A test file that writes its own gh program, as the engine's older tests do.
const OWN_GH = `import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("an example with its own gh", () => {
  const bin = join(mkdtempSync(join(tmpdir(), "own-gh-")), "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "gh"), "#!/bin/sh\\necho '[]'\\n");
  chmodSync(join(bin, "gh"), 0o755);
});
`;

// A copy of this engine's factory/ folder, with some files changed, whose fakes check then runs.
function checkCopy(changes) {
  const dir = tmp("i238-copy-");
  const copy = join(dir, "factory");
  cpSync(import.meta.dirname, copy, { recursive: true });
  for (const [name, text] of Object.entries(changes))
    writeFileSync(join(copy, name), text);
  return spawnSync(
    process.execPath,
    ["--test", join(copy, "test-fakes.test.mjs")],
    { cwd: dir, encoding: "utf8", timeout: 240_000, env: childEnv() },
  );
}

// The parent runs under node --test; the child must not see NODE_TEST_CONTEXT, or it skips its files.
function childEnv() {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return env;
}

test("1. With no overrides, feed's blocked-by query through gh api graphql finds none, and feed takes the issue", () => {
  const p = itemAt("contract");
  assert.ok(p.fakes, "itemAt runs the factory with the shared fakes");
  // A queued issue beside the item, with room on the line for it.
  const stateFile = join(p.dir, "state", "state.json");
  const s = JSON.parse(readFileSync(stateFile, "utf8"));
  s.items.i5 = {
    ...newItem({
      id: "i5",
      kind: "bug",
      title: "Issue 5",
      source: { issue: 5 },
    }),
    needs: [],
  };
  s.parallel = 5;
  writeFileSync(stateFile, JSON.stringify(s, null, 2));
  const fed = p.run(p.root, "feed");
  assert.equal(fed.status, 0, out(fed));
  const graphql = p.fakes
    .calls()
    .filter(
      (c) => c.tool === "gh" && c.args[0] === "api" && c.args[1] === "graphql",
    );
  assert.ok(graphql.length >= 1, "feed asked gh for blocked-by links");
  const i5 = JSON.parse(readFileSync(stateFile, "utf8")).items.i5;
  assert.notEqual(i5.station, "queued", out(fed));
  assert.equal(i5.waiting ?? null, null, out(fed));
});

test("2. gh called with arguments the fake doesn't know exits non-zero and says it has no answer for them", async () => {
  const { fakeTools } = await fakes();
  const f = fakeTools(tmp("i238-gh-"));
  const r = call(f, "gh", "frobnicate", "--zz-238");
  assert.notEqual(r.status, 0);
  assert.match(out(r), /fake gh: no answer for frobnicate --zz-238/);
  assert.deepEqual(f.calls().at(-1), {
    tool: "gh",
    args: ["frobnicate", "--zz-238"],
  });
});

test("3. orca called with arguments the fake doesn't know exits non-zero and says it has no answer for them", async () => {
  const { fakeTools } = await fakes();
  const f = fakeTools(tmp("i238-orca-"));
  const r = call(f, "orca", "frobnicate", "--zz-238");
  assert.notEqual(r.status, 0);
  assert.match(out(r), /fake orca: no answer for frobnicate --zz-238/);
  assert.deepEqual(f.calls().at(-1), {
    tool: "orca",
    args: ["frobnicate", "--zz-238"],
  });
});

test("4. An override for gh issue view answers that read, and every other call keeps its default", async () => {
  const { fakeTools } = await fakes();
  const issue = {
    number: 5,
    state: "OPEN",
    title: "Override 238-q7",
    body: "the override's body",
    labels: [{ name: "factory" }],
  };
  const f = fakeTools(tmp("i238-over-"), { gh: { "issue view": issue } });
  // As the engine reads it: the repo after the first two words.
  const r = call(
    f,
    "gh",
    "issue",
    "view",
    "--repo",
    "me/x",
    "5",
    "--json",
    "title,labels,body",
  );
  assert.equal(r.status, 0, out(r));
  assert.deepEqual(JSON.parse(r.stdout), issue);
  const g = call(
    f,
    "gh",
    "api",
    "graphql",
    "-f",
    "query=query { repository { issue(number: 5) { blockedBy(first: 50) { nodes { number } } } } }",
  );
  assert.equal(g.status, 0, out(g));
  assert.doesNotMatch(g.stdout, /Override 238-q7/);
  JSON.parse(g.stdout);
  const o = call(
    f,
    "orca",
    "agent",
    "launch",
    "--agent",
    "claude",
    "--prompt",
    "hi",
    "--json",
  );
  assert.equal(o.status, 0, out(o));
  assert.equal(f.calls().length, 3);
});

test("5. Given itemAt('build'), factory launch i1 exits zero and the call log holds one agent launch", () => {
  const p = itemAt("build");
  assert.ok(p.fakes, "itemAt runs the factory with the shared fakes");
  const r = p.run(p.root, "launch", p.id);
  assert.equal(r.status, 0, out(r));
  assert.equal(
    launches(p.fakes.calls()).length,
    1,
    JSON.stringify(p.fakes.calls()),
  );
});

test("6. Given itemAt('contract'), contract-ok moves the item to build and the call log holds one agent launch", () => {
  const p = itemAt("contract");
  assert.ok(p.fakes, "itemAt runs the factory with the shared fakes");
  const r = p.run(
    p.work,
    "event",
    p.id,
    "contract-ok",
    "--kind",
    "routine",
    "--size",
    "small",
    "--detail",
    "1 scenario",
  );
  assert.equal(r.status, 0, out(r));
  assert.equal(p.state().station, "build");
  assert.equal(
    launches(p.fakes.calls()).length,
    1,
    JSON.stringify(p.fakes.calls()),
  );
});

test(
  "7. A new engine test that writes its own gh program fails the fakes check, which names it and factory/test-fakes.mjs",
  { timeout: 300_000 },
  () => {
    const r = checkCopy({ "example.test.mjs": OWN_GH });
    assert.notEqual(r.status, 0, out(r));
    assert.match(out(r), /example\.test\.mjs/);
    assert.match(out(r), /factory\/test-fakes\.mjs/);
  },
);

test(
  "8. A file on the allow list that no longer writes its own stub fails the check, which asks for its name to be removed",
  { timeout: 300_000 },
  async () => {
    const { STUB_ALLOW_LIST } = await fakes();
    assert.ok(Array.isArray(STUB_ALLOW_LIST) && STUB_ALLOW_LIST.length > 0);
    // The three moved onto the fakes are off the list.
    for (const moved of [
      "engine-fresh.test.mjs",
      "blockers-cli.test.mjs",
      "overlap.test.mjs",
    ])
      assert.ok(!STUB_ALLOW_LIST.includes(moved), `${moved} is off the list`);
    const name = STUB_ALLOW_LIST[0];
    const r = checkCopy({
      [name]:
        'import { test } from "node:test";\n\ntest("no stub here", () => {});\n',
    });
    assert.notEqual(r.status, 0, out(r));
    assert.ok(out(r).includes(name), out(r));
    assert.match(out(r), /remove/i);
  },
);

test(
  "9. An adopted factory-<id> scenario with its own stub passes the check",
  { timeout: 300_000 },
  () => {
    const r = checkCopy({ "factory-i48.test.mjs": OWN_GH });
    assert.equal(r.status, 0, out(r));
  },
);

test("10. contract-ok is refused for an engine scenario that writes its own gh program, naming factory/test-fakes.mjs", () => {
  const p = itemAt("contract", {
    files: { "factory/factory-i1.test.mjs": OWN_GH },
  });
  assert.ok(p.fakes, "itemAt runs the factory with the shared fakes");
  const r = p.run(
    p.work,
    "event",
    p.id,
    "contract-ok",
    "--kind",
    "routine",
    "--size",
    "small",
    "--detail",
    "1 scenario",
    "--no-launch",
  );
  assert.notEqual(r.status, 0, out(r));
  assert.match(out(r), /factory\/test-fakes\.mjs/);
  assert.equal(p.state().station, "contract");
  assert.equal(launches(p.fakes.calls()).length, 0);
});

test("11. Scenarios with no engine test go through contract-ok as before", () => {
  const p = itemAt("contract", {
    item: { screens: false },
    files: { "tests/factory-i1.test.js": OWN_GH },
  });
  const r = p.run(
    p.work,
    "event",
    p.id,
    "contract-ok",
    "--kind",
    "routine",
    "--size",
    "small",
    "--detail",
    "1 scenario",
    "--no-launch",
  );
  assert.equal(r.status, 0, out(r));
  assert.equal(p.state().station, "build");

  // A screens item, its journey and walkthrough in e2e/.
  const s = itemAt("contract", {
    item: { screens: true, mockupAgreed: true },
    files: { "e2e/factory-i1.spec.ts": OWN_GH },
  });
  const m = JSON.parse(readFileSync(join(s.hidden, "manifest.json"), "utf8"));
  m.walkthrough = {
    command:
      "npx playwright test e2e/factory-i1.spec.ts --project=desktop --project=phone",
    videos: "test-results",
  };
  writeFileSync(
    join(s.hidden, "manifest.json"),
    `${JSON.stringify(m, null, 2)}\n`,
  );
  const t = s.run(
    s.work,
    "event",
    s.id,
    "contract-ok",
    "--kind",
    "screens",
    "--size",
    "small",
    "--detail",
    "1 scenario",
    "--no-launch",
  );
  assert.equal(t.status, 0, out(t));
  assert.equal(s.state().station, "build");
});
