// Issue #165, examples 5 and 6: `factory measures` gains a rebuilds block, resumed versus fresh.
// A rebuild is a builder session of an item that already had a builder session; it resumed when
// its record names the session it resumed (`resumed`), else it started fresh. For each: the
// count, the mean cost of the rebuild session at plan rates, the mean cost from the rebuild to
// merge (every session of a merged item from the rebuild on), and the share that bounced again.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { newItem } from "./machine.mjs";
import { projectDir } from "./tokens.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");
const tmp = (name) => realpathSync(mkdtempSync(join(tmpdir(), `${name}-`)));
const at = (m) =>
  new Date(Date.parse("2026-12-01T08:00:00.000Z") + m * 60_000).toISOString();
const SONNET = "claude-sonnet-5-5";
// Sonnet's list output rate is $10 per M; with plan.factor 1 a session's cost is its output × 1e-5.
const outputFor = (dollars) => Math.round(dollars * 100_000);

// One item: its sessions [role, minute, dollars, resumed], and whether it merged or bounced again
// after its rebuild (minute 30).
function item(id, { rebuild, resumed, merged, bouncedAgain, extra = [] }) {
  const history = [
    { event: "added", at: at(0) },
    { event: "contract-ok", at: at(5) },
    { event: "built", at: at(20) },
    { event: "verify-fail", at: at(25), station: "verify" },
    { event: "built", at: at(40) },
  ];
  if (bouncedAgain)
    history.push({ event: "verify-fail", at: at(45), station: "verify" });
  if (merged)
    history.push(
      { event: "verify-pass", at: at(45) },
      { event: "merged", at: at(60) },
    );
  return {
    id,
    station: merged ? "done" : "build",
    pr: merged ? 1000 + Number(id.slice(1)) : null,
    bounces: bouncedAgain ? 2 : 1,
    history,
    sessions: [
      ["contract", 1, 0.25, null],
      ["builder", 10, 1, null],
      ["builder", 30, rebuild, resumed ? `first-${id}` : null],
      ...extra,
    ],
  };
}

// Six resumed rebuilds (rebuild costs 1, 1, 1, 2, 2, 2: mean $1.50; merged i201 to i204, each with
// a $0.50 CI fix after: to merge 1.5, 1.5, 1.5, 2.5, mean $1.75; i205 and i206 bounced again: 33%).
// Five fresh (each $3: mean $3.00; merged i301 to i304 with a $0.50 CI fix: to merge $3.50; i305
// bounced again: 20%). i400 has only its first build: no rebuild.
const CI = ["ci-fixer", 50, 0.5, null];
const REBUILDS = [
  item("i201", { rebuild: 1, resumed: true, merged: true, extra: [CI] }),
  item("i202", { rebuild: 1, resumed: true, merged: true, extra: [CI] }),
  item("i203", { rebuild: 1, resumed: true, merged: true, extra: [CI] }),
  item("i204", { rebuild: 2, resumed: true, merged: true, extra: [CI] }),
  item("i205", { rebuild: 2, resumed: true, bouncedAgain: true }),
  item("i206", { rebuild: 2, resumed: true, bouncedAgain: true }),
  item("i301", { rebuild: 3, merged: true, extra: [CI] }),
  item("i302", { rebuild: 3, merged: true, extra: [CI] }),
  item("i303", { rebuild: 3, merged: true, extra: [CI] }),
  item("i304", { rebuild: 3, merged: true, extra: [CI] }),
  item("i305", { rebuild: 3, bouncedAgain: true }),
];
const FIRST_ONLY = [
  {
    id: "i400",
    station: "verify",
    pr: null,
    history: [
      { event: "added", at: at(0) },
      { event: "contract-ok", at: at(5) },
      { event: "built", at: at(20) },
    ],
    sessions: [
      ["contract", 1, 0.25, null],
      ["builder", 10, 1, null],
    ],
  },
];

function setup(fixture) {
  const base = tmp("i165m");
  const root = join(base, "repo");
  const state = join(base, "state");
  mkdirSync(join(root, ".factory"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "one-six-five-m",
  repo: "me/one-six-five-m",
  paths: { state: ${JSON.stringify(state)}, home: ${JSON.stringify(join(base, "hidden"))} },
  plan: { factor: 1 },
};
`,
  );
  const git = (...a) =>
    execFileSync("git", a, {
      cwd: root,
      stdio: "ignore",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "f",
        GIT_AUTHOR_EMAIL: "f@x",
        GIT_COMMITTER_NAME: "f",
        GIT_COMMITTER_EMAIL: "f@x",
      },
    });
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-q", "-m", "init");

  const configDir = join(base, "claude");
  const items = {};
  let n = 0;
  for (const it of fixture) {
    items[it.id] = {
      ...newItem({
        id: it.id,
        kind: "factory",
        title: `Item ${it.id}`,
        source: { issue: Number(it.id.slice(1)) },
      }),
      station: it.station,
      pr: it.pr,
      bounces: it.bounces ?? 0,
      history: it.history,
    };
    const cwd = join(base, "workspaces", `factory-${it.id}`);
    const dir = join(state, "sessions", it.id);
    mkdirSync(dir, { recursive: true });
    const tdir = join(configDir, "projects", projectDir(cwd));
    mkdirSync(tdir, { recursive: true });
    for (const [role, minute, cost, resumed] of it.sessions) {
      n++;
      const earlierBuilders = it.sessions.filter(
        ([r, m]) => r === "builder" && m < minute,
      ).length;
      const sessionId =
        role === "builder"
          ? earlierBuilders
            ? `rebuild-${it.id}`
            : `first-${it.id}`
          : `${role}-${it.id}-${n}`;
      writeFileSync(
        join(dir, `${at(minute).replace(/[:.]/g, "-")}-${8_000_000 + n}.json`),
        JSON.stringify({
          item: it.id,
          role,
          station: { builder: "build", "ci-fixer": "ci-fix" }[role] ?? role,
          pid: 8_000_000 + n,
          child: null,
          sessionId,
          configDir,
          cwd,
          startedAt: at(minute),
          resumed,
        }),
      );
      const line = JSON.stringify({
        type: "assistant",
        timestamp: at(minute + 1),
        message: {
          id: `msg-${n}`,
          model: SONNET,
          usage: {
            input_tokens: 0,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
            output_tokens: outputFor(cost),
          },
        },
      });
      writeFileSync(join(tdir, `${sessionId}.jsonl`), `${line}\n`);
    }
  }
  mkdirSync(state, { recursive: true });
  writeFileSync(
    join(state, "state.json"),
    JSON.stringify({ version: 1, items, line: "running", parallel: 2 }),
  );

  const bin = join(base, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "gh"),
    `#!/bin/sh\nif [ "$1" = pr ] || [ "$1" = run ]; then echo '[]'; exit 0; fi\nexit 1\n`,
  );
  writeFileSync(join(bin, "orca"), `#!/bin/sh\necho '{}'\n`);
  chmodSync(join(bin, "gh"), 0o755);
  chmodSync(join(bin, "orca"), 0o755);
  const home = join(base, "home");
  mkdirSync(home);
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("FACTORY_")),
  );
  Object.assign(env, {
    PATH: `${bin}:${process.env.PATH}`,
    HOME: home,
    FACTORY_ENGINE_HOME: join(base, "engine"),
    FACTORY_NO_RETRO: "1",
  });
  return (...args) => {
    const r = spawnSync(
      process.execPath,
      [FACTORY, ...args, "--project", root],
      { cwd: base, env, encoding: "utf8" },
    );
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    return r.stdout;
  };
}

const near = (a, b, what) =>
  assert.ok(
    typeof a === "number" && Math.abs(a - b) < 1e-6,
    `${what}: expected ${b}, got ${a}`,
  );

test("example 5: 6 resumed and 5 fresh rebuilds: --json gives each row's count, mean rebuild cost, mean cost to merge and re-bounce share", () => {
  const cli = setup([...REBUILDS, ...FIRST_ONLY]);
  const m = JSON.parse(cli("measures", "--json"));
  assert.ok(m.rebuilds, `no rebuilds in: ${Object.keys(m).join(", ")}`);
  const { resumed, fresh } = m.rebuilds;
  assert.equal(resumed.count, 6);
  near(resumed.meanCost, 1.5, "resumed mean rebuild cost");
  near(resumed.meanToMerge, 1.75, "resumed mean cost to merge");
  assert.equal(resumed.bouncedAgain, "33%");
  assert.equal(fresh.count, 5);
  near(fresh.meanCost, 3, "fresh mean rebuild cost");
  near(fresh.meanToMerge, 3.5, "fresh mean cost to merge");
  assert.equal(fresh.bouncedAgain, "20%");
});

test("example 5: each session's token record says whether it resumed, and which session", () => {
  const cli = setup([...REBUILDS, ...FIRST_ONLY]);
  const { tokens } = JSON.parse(cli("measures", "--json"));
  assert.ok(Array.isArray(tokens.sessions), "tokens.sessions is a list");
  const of = (id) => tokens.sessions.find((s) => s.sessionId === id);
  assert.equal(of("rebuild-i201")?.resumed, "first-i201");
  assert.equal(of("rebuild-i201")?.item, "i201");
  assert.equal(of("rebuild-i201")?.role, "builder");
  near(of("rebuild-i201")?.cost, 1, "rebuild-i201's cost");
  assert.ok(of("rebuild-i301"), "the fresh rebuild has a record");
  assert.equal(of("rebuild-i301").resumed ?? null, null);
  assert.ok(of("first-i400"), "a first build has a record");
  assert.equal(of("first-i400").resumed ?? null, null);
});

test("example 5: the text prints a rebuilds block with both rows", () => {
  const cli = setup([...REBUILDS, ...FIRST_ONLY]);
  const out = cli("measures");
  assert.match(out, /^rebuilds\b/m);
  assert.match(
    out,
    /^\s+resumed\s+6\b.*\$1\.50.*\$1\.75.*33%/m,
    `resumed row in:\n${out}`,
  );
  assert.match(
    out,
    /^\s+fresh\s+5\b.*\$3\.00.*\$3\.50.*20%/m,
    `fresh row in:\n${out}`,
  );
  assert.doesNotMatch(out, /no rebuilds yet/);
});

test("a row with no merged rebuild has no mean cost to merge: null in --json, - in the text", () => {
  const cli = setup([
    item("i501", { rebuild: 1, resumed: true, bouncedAgain: true }),
    item("i502", { rebuild: 3, merged: true, extra: [CI] }),
  ]);
  const m = JSON.parse(cli("measures", "--json"));
  assert.equal(m.rebuilds.resumed.count, 1);
  near(m.rebuilds.resumed.meanCost, 1, "resumed mean rebuild cost");
  assert.equal(m.rebuilds.resumed.meanToMerge, null);
  assert.equal(m.rebuilds.resumed.bouncedAgain, "100%");
  assert.equal(m.rebuilds.fresh.count, 1);
  near(m.rebuilds.fresh.meanToMerge, 3.5, "fresh mean cost to merge");
  assert.equal(m.rebuilds.fresh.bouncedAgain, "0%");
  const out = cli("measures");
  assert.match(out, /^\s+resumed\s+1\b.*\$1\.00.* - .*100%/m, out);
});

test("example 6: with no rebuilds yet, the rebuilds block says so and has no rows", () => {
  const cli = setup(FIRST_ONLY);
  const out = cli("measures");
  assert.match(out, /^rebuilds\b.*no rebuilds yet/m, out);
  assert.doesNotMatch(out, /^\s+(resumed|fresh)\s+\d/m);
  const m = JSON.parse(cli("measures", "--json"));
  assert.equal(m.rebuilds.resumed.count, 0);
  assert.equal(m.rebuilds.fresh.count, 0);
  assert.equal(m.rebuilds.resumed.meanCost, null);
  assert.equal(m.rebuilds.fresh.meanToMerge, null);
});

test("#301 example 9: measures prints scenarios-wrong per built item and who raised each", () => {
  const wrong = (by, extra = {}) => ({
    event: "scenarios-wrong",
    at: at(22),
    station: "contract",
    ...(by ? { by } : {}),
    ...extra,
  });
  const withWrong = (id, entries) => {
    const i = item(id, { rebuild: 1, merged: true });
    i.history.splice(3, 0, ...entries);
    return i;
  };
  const cli = setup([
    withWrong("i601", [wrong("verifier"), wrong("ci-fixer")]),
    withWrong("i602", [
      wrong("verifier"),
      wrong("verifier"),
      wrong("engine", { hold: true, class: "spec" }),
    ]),
    // Never built: its contract's returns aren't a built item's.
    {
      id: "i603",
      station: "contract",
      pr: null,
      history: [{ event: "added", at: at(0) }, wrong("verifier")],
      sessions: [],
    },
    ...FIRST_ONLY,
  ]);
  const m = JSON.parse(cli("measures", "--json"));
  assert.deepEqual(m.scenariosWrong, [
    { id: "i602", total: 3, by: { verifier: 2, engine: 1 } },
    { id: "i601", total: 2, by: { verifier: 1, "ci-fixer": 1 } },
  ]);
  const out = cli("measures");
  assert.match(out, /^scenarios wrong 5$/m, out);
  assert.match(out, /^\s+i602\s+3 \(2 verifier, 1 engine\)$/m, out);
  assert.match(out, /^\s+i601\s+2 \(1 verifier, 1 ci-fixer\)$/m, out);
});

test("#301 example 9: with none, measures says so", () => {
  const out = setup(FIRST_ONLY)("measures");
  assert.match(out, /^scenarios wrong none$/m, out);
});
