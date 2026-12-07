// The per-item budget and the contract's map of the work (README.md, "Budget" and "Verify").
//
// - An item whose sessions have cost more than `budget.item` (list dollars, from its workspace's
//   transcripts) is held for the coordinator as a factory problem when it moves to a station with
//   a session, and isn't launched; resolving it lets it carry on to twice the budget.
// - The contract's map.md goes into the builder's prompt, labelled a hint; contract-ok goes
//   without it.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { itemLimit, overBudget } from "./budget.mjs";
import { newItem, troubles } from "./machine.mjs";
import { ITEM_BUDGET, validate } from "./project.mjs";
import { countCost, projectDir, workspaceCost } from "./tokens.mjs";

const ID = "i9";
const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), "factory-budget-")));

// A transcript line: one Opus message costing `dollars` in output tokens ($20 a million).
const spend = (id, dollars, model = "claude-opus-5-5") =>
  JSON.stringify({
    type: "assistant",
    message: {
      id,
      model,
      usage: { input_tokens: 0, output_tokens: Math.round(dollars * 50_000) },
    },
  });

// A transcript of `dollars` for the workspace, under a fake home's ~/.claude/projects.
function transcript(home, worktree, name, dollars) {
  const dir = join(home, ".claude", "projects", projectDir(worktree));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${name}.jsonl`), spend(`m-${name}`, dollars));
}

// ---------------------------------------------------------------------------------------------
// Pricing

test("a transcript is priced by its messages' models, cache reads included, each message once", () => {
  const line = (id, model) =>
    JSON.stringify({
      message: {
        id,
        model,
        usage: {
          input_tokens: 1_000_000,
          cache_creation_input_tokens: 1_000_000,
          cache_read_input_tokens: 1_000_000,
          output_tokens: 1_000_000,
        },
      },
    });
  // Opus: 4 + 5 + 0.2 + 20; Sonnet: 2 + 2.5 + 0.1 + 10.
  const text = [
    line("a", "claude-opus-5-5"),
    line("a", "claude-opus-5-5"),
    line("b", "claude-sonnet-5-5"),
  ].join("\n");
  assert.equal(countCost(text).toFixed(2), "43.80");
  // A model it doesn't know is priced as Opus.
  assert.equal(countCost(line("c", "claude-new-9")).toFixed(2), "29.20");
});

test("a workspace's cost adds its sessions, and is null with none", () => {
  const home = tmp();
  const ws = "/Users/x/work/factory-i9";
  transcript(home, ws, "s1", 10);
  transcript(home, ws, "s2", 2.5);
  const roots = [join(home, ".claude", "projects")];
  assert.equal(workspaceCost(ws, { roots }).toFixed(2), "12.50");
  assert.equal(workspaceCost("/nowhere", { roots }), null);
});

// ---------------------------------------------------------------------------------------------
// The rule

test("an item is over budget past its limit, which grows with each hold resolved", () => {
  const item = newItem({ id: ID, kind: "factory", title: "x", source: null });
  assert.equal(overBudget(item, 29.99, 30), null);
  assert.equal(overBudget(item, null, 30), null);
  const e = overBudget(item, 31.5, 30);
  assert.equal(e.type, "over-budget");
  assert.equal(e.reason, "over budget: $31.50 of $30.00");
  const once = { ...item, budgetHolds: 1 };
  assert.equal(itemLimit(once, 30), 60);
  assert.equal(overBudget(once, 45, 30), null);
  assert.match(overBudget(once, 61, 30).reason, /\$61\.00 of \$60\.00/);
});

test("budget.item defaults to the engine's, takes dollars, and refuses anything else", () => {
  const base = { name: "b", repo: "me/b" };
  assert.equal(validate(base, { root: "/r" }).budget.item, ITEM_BUDGET);
  assert.equal(
    validate({ ...base, budget: { item: 12.5 } }, { root: "/r" }).budget.item,
    12.5,
  );
  for (const bad of [{ item: 0 }, { item: "30" }, { item: -1 }])
    assert.throws(
      () => validate({ ...base, budget: bad }, { root: "/r" }),
      /budget\.item must be a number of dollars/,
    );
  assert.throws(
    () => validate({ ...base, budget: { total: 5 } }, { root: "/r" }),
    /budget\.total is not a setting/,
  );
});

// ---------------------------------------------------------------------------------------------
// The engine, through the real `factory` command

function project({ station, budget = 30, map = null }) {
  const dir = tmp();
  const root = join(dir, "repo");
  const work = join(dir, "work");
  const state = join(dir, "state");
  const hidden = join(dir, "hidden");
  const home = join(dir, "home");
  mkdirSync(join(root, ".factory", "roles"), { recursive: true });
  mkdirSync(home);
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "budget",
  repo: "me/budget",
  paths: { state: ${JSON.stringify(state)}, home: ${JSON.stringify(hidden)} },
  budget: { item: ${budget} },
};
`,
  );
  for (const r of ["contract", "builder", "verifier"])
    writeFileSync(join(root, ".factory", "roles", `${r}.md`), `# ${r}\n`);
  const git = (cwd, ...a) =>
    execFileSync("git", a, { cwd, encoding: "utf8", stdio: "pipe" });
  git(root, "init", "-q", "-b", "main");
  git(root, "add", ".");
  git(root, "-c", "user.email=f@x", "-c", "user.name=f", "commit", "-qm", "s");
  mkdirSync(work);
  git(work, "init", "-q", "-b", `factory/${ID}`);

  const scen = join(hidden, "scenarios", ID);
  mkdirSync(scen, { recursive: true });
  writeFileSync(
    join(scen, "manifest.json"),
    JSON.stringify({
      files: [{ from: "a.test.ts", to: `tests/factory-${ID}.test.ts` }],
      commands: [`npx vitest run tests/factory-${ID}.test.ts`],
    }),
  );
  writeFileSync(join(scen, "a.test.ts"), "// hidden\n");
  writeFileSync(join(scen, "interface.md"), "- `party.add({ name })`\n");
  if (map !== null) writeFileSync(join(scen, "map.md"), map);

  const item = {
    ...newItem({ id: ID, kind: "factory", title: "Parties", source: null }),
    station,
    worktree: work,
    branch: `factory/${ID}`,
  };
  mkdirSync(state, { recursive: true });
  writeFileSync(
    join(state, "state.json"),
    JSON.stringify({ items: { [ID]: item } }),
  );

  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("FACTORY_")) delete env[k];
  Object.assign(env, {
    HOME: home,
    FACTORY_PROJECT: root,
    FACTORY_ENGINE_HOME: join(dir, "engine"),
    FACTORY_NO_RETRO: "1",
    FACTORY_NO_PROOF: "1",
  });
  const factory = (...args) => {
    const r = spawnSync(
      process.execPath,
      [join(import.meta.dirname, "factory.mjs"), ...args],
      {
        cwd: root,
        env,
        encoding: "utf8",
      },
    );
    const output = `${r.stdout ?? ""}${r.stderr ?? ""}`;
    assert.equal(r.status, 0, `factory ${args.join(" ")}:\n${output}`);
    return output;
  };
  const read = () =>
    JSON.parse(readFileSync(join(state, "state.json"), "utf8")).items[ID];
  return {
    factory,
    read,
    spent: (name, dollars) => transcript(home, work, name, dollars),
  };
}

test("an item over budget is held for the coordinator as a factory problem when it moves on, and isn't launched", () => {
  const p = project({ station: "build" });
  p.spent("builder", 31);
  const out = p.factory("event", ID, "built", "--pr", "5", "--sha", "abc1234");
  const item = p.read();
  assert.equal(item.station, "verify");
  assert.equal(item.waiting.reason, "over budget: $31.00 of $30.00");
  assert.equal(item.waiting.class, "factory");
  assert.equal(item.budgetHolds, 1);
  assert.equal(item.history.at(-1).event, "over-budget");
  assert.doesNotMatch(out, /launched/);
  assert.ok(troubles(item).some((t) => /over its budget/.test(t)));
});

test("an item within budget moves on as before", () => {
  const p = project({ station: "build" });
  p.spent("builder", 12);
  p.factory(
    "event",
    ID,
    "built",
    "--pr",
    "5",
    "--sha",
    "abc1234",
    "--no-launch",
  );
  const item = p.read();
  assert.equal(item.station, "verify");
  assert.equal(item.waiting, null);
  assert.equal(item.budgetHolds, undefined);
});

test("resolved, a held item carries on to twice its budget, then is held again", () => {
  const p = project({ station: "build" });
  p.spent("builder", 31);
  p.factory("event", ID, "built", "--pr", "5", "--sha", "abc1234");
  p.factory(
    "event",
    ID,
    "resolve",
    "--detail",
    "worth another budget",
    "--no-launch",
  );
  assert.equal(p.read().waiting, null);
  // Back to build at $40: under $60, so it moves on.
  p.factory(
    "event",
    ID,
    "verify-fail",
    "--summary",
    "a miss",
    "--detail",
    "x",
    "--no-launch",
  );
  assert.equal(p.read().station, "build");
  assert.equal(p.read().waiting, null);
  // Past $60 by the next move: held again.
  p.spent("again", 30);
  p.factory(
    "event",
    ID,
    "built",
    "--pr",
    "5",
    "--sha",
    "abc1235",
    "--no-launch",
  );
  const item = p.read();
  assert.equal(item.waiting.reason, "over budget: $61.00 of $60.00");
  assert.equal(item.budgetHolds, 2);
});

test("the contract's map.md goes into the builder's prompt as a hint, and contract-ok goes without it", () => {
  const MAP = "- change `src/server/parties.ts`, like `src/server/rooms.ts:40`";
  const p = project({ station: "contract", map: MAP });
  p.factory(
    "event",
    ID,
    "contract-ok",
    "--detail",
    "3 scenarios",
    "--no-launch",
  );
  const l = JSON.parse(p.factory("launch", ID, "--dry-run"));
  assert.equal(l.role, "builder");
  const text = l.args[l.args.indexOf("--prompt") + 1];
  assert.match(text, /map of the work \(a hint, not a rule/);
  assert.ok(text.includes(MAP), text);

  const bare = project({ station: "contract" });
  bare.factory(
    "event",
    ID,
    "contract-ok",
    "--detail",
    "3 scenarios",
    "--no-launch",
  );
  assert.equal(bare.read().station, "build");
  const l2 = JSON.parse(bare.factory("launch", ID, "--dry-run"));
  assert.doesNotMatch(
    l2.args[l2.args.indexOf("--prompt") + 1],
    /map of the work/,
  );
});
