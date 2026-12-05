// Issue #193: a queued item whose issue has lost the factory label is skipped by feed (which
// starts the next queued item) and refused by start, staying queued.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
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

const issueItem = (n, extra = {}) => ({
  ...newItem({
    id: `i${n}`,
    kind: "bug",
    title: `Issue ${n}`,
    source: { issue: n },
  }),
  needs: [],
  ...extra,
});

// labels: { [n]: ["factory", ...] }, each issue open; one not listed can't be read.
function setup({ items, labels }) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "i193-queue-")));
  const root = join(base, "repo");
  mkdirSync(join(root, ".factory"), { recursive: true });
  const hidden = join(base, "hidden");
  mkdirSync(hidden, { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "main", root], { stdio: "ignore" });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "offfeed",
  repo: "me/offfeed",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(hidden)} },
};
`,
  );
  const bin = join(base, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "gh"),
    `#!${process.execPath}
if (process.argv[2] === "api" && process.argv[3] === "graphql") { console.log(JSON.stringify({ data: { repository: { issues: { nodes: [] }, issue: { number: 1, title: "", blockedBy: { nodes: [] } } } } })); process.exit(0); }
const a = process.argv.slice(2);
const labels = ${JSON.stringify(labels)};
if (a[0] === "issue" && a[1] === "view") {
  const n = a.slice(2).find((x, k, all) => String(Number(x)) === x && all[k - 1] !== "--repo");
  if (!labels[n]) { console.error("could not resolve to an issue " + n); process.exit(1); }
  console.log(JSON.stringify({ number: Number(n), state: "OPEN", title: "Issue " + n, body: ${JSON.stringify(FIVE_EXAMPLES)}, labels: labels[n].map((name) => ({ name })) }));
} else console.log("[]");
`,
  );
  chmodSync(join(bin, "gh"), 0o755);
  const orcaLog = join(base, "orca.log");
  const worktree = join(base, "workspace");
  mkdirSync(worktree, { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "factory/work"], {
    cwd: worktree,
    stdio: "ignore",
  });
  writeFileSync(
    join(bin, "orca"),
    `#!/bin/sh\necho "$@" >> ${JSON.stringify(orcaLog)}\necho '{"path": ${JSON.stringify(worktree)}}'\n`,
  );
  chmodSync(join(bin, "orca"), 0o755);
  mkdirSync(join(base, "engine", "bin"), { recursive: true });
  writeFileSync(join(base, "engine", "bin", "guard.mjs"), "");
  mkdirSync(join(base, "state"), { recursive: true });
  const stateFile = join(base, "state", "state.json");
  writeFileSync(
    stateFile,
    JSON.stringify({
      version: 1,
      items,
      ranking: [],
      line: "running",
      parallel: 3,
    }),
  );
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("FACTORY_")),
  );
  env.PATH = `${bin}:${process.env.PATH}`;
  env.FACTORY_ENGINE_HOME = join(base, "engine");
  env.FACTORY_NO_RETRO = "1";
  const factory = (...args) =>
    spawnSync(process.execPath, [FACTORY, ...args, "--project", root], {
      cwd: base,
      env,
      encoding: "utf8",
    });
  const state = () => JSON.parse(readFileSync(stateFile, "utf8"));
  const orcaCalls = () =>
    existsSync(orcaLog) ? readFileSync(orcaLog, "utf8") : "";
  return { factory, state, orcaCalls };
}

const out = (r) => `${r.stdout}\n${r.stderr}`;

test("5. feed passes over a queued item whose issue lost the factory label and starts the next one", () => {
  const p = setup({
    items: {
      i93: issueItem(93, { urgent: true }),
      i94: issueItem(94),
    },
    labels: { 93: ["bug"], 94: ["factory", "bug"] },
  });
  const r = p.factory("feed");
  assert.equal(r.status, 0, out(r));
  const s = p.state();
  assert.equal(s.items.i93.station, "queued", out(r));
  assert.equal(s.items.i93.worktree ?? null, null);
  assert.equal(s.items.i94.station, "contract", out(r));
  assert.match(p.orcaCalls(), /factory-i94/);
  assert.doesNotMatch(p.orcaCalls(), /factory-i93/);
  // Why it was passed over is said.
  assert.match(out(r), /i93[^\n]*taken off the feed/i);
});

test("6. start naming a queued item whose issue lost the factory label is refused, and it stays queued", () => {
  const p = setup({
    items: { i93: issueItem(93) },
    labels: { 93: ["bug"] },
  });
  const r = p.factory("start", "i93");
  assert.notEqual(r.status, 0, out(r));
  assert.match(out(r), /taken off the feed/i);
  const i = p.state().items.i93;
  assert.equal(i.station, "queued");
  assert.ok(!i.history.some((h) => h.event === "start"));
  assert.doesNotMatch(p.orcaCalls(), /worktree create/);
});
