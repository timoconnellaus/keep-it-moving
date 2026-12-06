// kim issue #312, through the `factory` command: the coordinator's drafts, proposals and updates;
// the owner's confirms from kim's chat (`draft.confirmed`, `proposal.confirmed`), which only the
// engine acts on; the chat's messages (`chat.message`), which launch or resume the coordinator;
// the heartbeat's wakes; and the refusals in the coordinator's workspace. A stand-in `gh` keeps a
// small GitHub in a file through the shared fakes (test-fakes.mjs), which record the gh and orca
// calls; a stand-in `kim` records its own.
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
import { withExamples } from "./test-helpers.mjs";
import { fakeTools } from "./test-fakes.mjs";
import { projectDir } from "./tokens.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");
const tmp = (name) => realpathSync(mkdtempSync(join(tmpdir(), `${name}-`)));
const GIT_ENV = {
  GIT_AUTHOR_NAME: "f",
  GIT_AUTHOR_EMAIL: "f@x",
  GIT_COMMITTER_NAME: "f",
  GIT_COMMITTER_EMAIL: "f@x",
};

const EXAMPLES = [1, 2, 3, 4, 5]
  .map(
    (i) =>
      `${i}. Given a job with ${i} visits, when the owner opens it, then it shows ${i} visits.`,
  )
  .join("\n");

const issue = (number, extra = {}) => ({
  number,
  title: `Issue ${number}`,
  labels: [{ name: "factory" }],
  body: withExamples(`Issue ${number}'s work.`),
  state: "OPEN",
  ...extra,
});

// The fake gh's answer to every call (test-fakes.mjs): the world, in world.json in the fakes'
// folder, is { repo, issues, links: { "<n>": [m, ...] } }. It files issues (`issue create`, the
// next number), edits their titles, and answers what `add` and the blocked-by links ask. Written
// out as its source, so it uses nothing from this file.
function worldGh(args, { dir, require }) {
  const fs = require("node:fs");
  const file = require("node:path").join(dir, "world.json");
  const world = JSON.parse(fs.readFileSync(file, "utf8"));
  const keep = () => fs.writeFileSync(file, JSON.stringify(world));
  const find = (n) => world.issues.find((i) => i.number === Number(n));
  const flag = (name) =>
    args.flatMap((x, k) => (x === name ? [args[k + 1]] : []));
  const numbered = () =>
    args
      .slice(2)
      .find((x, k, all) => /^\d+$/.test(x) && all[k - 1] !== "--repo");
  const node = (i) => ({
    number: i.number,
    title: i.title,
    blockedBy: {
      nodes: (world.links[i.number] ?? []).map((m) => ({
        number: m,
        state: find(m)?.state ?? "OPEN",
        repository: { nameWithOwner: world.repo },
      })),
    },
  });
  const [a, b] = args;
  if (a === "issue" && b === "create") {
    const number = Math.max(0, ...world.issues.map((i) => i.number)) + 1;
    world.issues.push({
      number,
      title: flag("--title")[0],
      body: fs.readFileSync(flag("--body-file")[0], "utf8"),
      labels: flag("--label").map((name) => ({ name })),
      state: "OPEN",
    });
    keep();
    return `https://github.com/${world.repo}/issues/${number}`;
  }
  if (a === "issue" && b === "edit") {
    find(numbered()).title = flag("--title")[0];
    keep();
    return "";
  }
  if (a === "api" && b === "graphql") {
    const one = args.find((x) => x.startsWith("number="));
    if (one) {
      const i = find(one.slice(7));
      return { data: { repository: { issue: i ? node(i) : null } } };
    }
    const open = world.issues.filter(
      (i) => i.state === "OPEN" && i.labels.some((l) => l.name === "factory"),
    );
    return { data: { repository: { issues: { nodes: open.map(node) } } } };
  }
  if (a === "api" && args.includes("POST")) {
    const n = Number(
      /issues\/(\d+)\/dependencies\/blocked_by/.exec(args.join(" "))[1],
    );
    const id = Number(args.find((x) => x.startsWith("issue_id=")).slice(9));
    world.links[n] = [...(world.links[n] ?? []), id - 1000];
    keep();
    return {};
  }
  if (a === "api") {
    const m = /issues\/(\d+)/.exec(args.join(" "));
    const i = m && find(m[1]);
    if (!i) throw new Error("gh: Not Found (HTTP 404)");
    return `${1000 + i.number} ${i.state.toLowerCase()}`;
  }
  if (a === "issue" && b === "list")
    return world.issues.filter((i) => i.state === "OPEN");
  if (a === "issue" && b === "view") {
    const i = find(numbered());
    if (!i) throw new Error("no issue");
    return i;
  }
  return [];
}

// A stand-in that logs its arguments (as JSON, one call a line) and prints `out`.
function standIn(bin, name, log, out) {
  writeFileSync(
    join(bin, name),
    `#!${process.execPath}
require("node:fs").appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + "\\n");
console.log(${JSON.stringify(out)});
`,
  );
  chmodSync(join(bin, name), 0o755);
}

// A project with no stages, on kim (factory "fac") unless `kim` is false.
function setup({ items = {}, issues = [], kim = true, chat } = {}) {
  const base = tmp("chat");
  const origin = join(base, "origin.git");
  const root = join(base, "repo");
  const git = (cwd, ...a) =>
    execFileSync("git", a, {
      cwd,
      env: { ...process.env, ...GIT_ENV },
      stdio: "ignore",
    });
  git(base, "init", "-q", "--bare", "-b", "main", origin);
  git(base, "clone", "-q", origin, root);
  git(root, "checkout", "-q", "-B", "main");
  mkdirSync(join(root, ".factory"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "chatty",
  repo: "me/chatty",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, "hidden"))} },
};
`,
  );
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "main");
  git(root, "push", "-q", "origin", "main");

  // The coordinator's standing workspace, as Orca makes it.
  const worktree = join(base, "coordinator");
  mkdirSync(worktree);
  git(worktree, "init", "-q", "-b", "factory/coordinator");
  // The shared fakes: gh keeps the world; orca answers every call with the workspace.
  const fakes = fakeTools(base, {
    gh: { "": worldGh },
    orca: { "": { path: worktree } },
  });
  const worldFile = join(fakes.dir, "world.json");
  writeFileSync(
    worldFile,
    JSON.stringify({ repo: "me/chatty", issues, links: {} }),
  );
  const bin = join(base, "bin");
  mkdirSync(bin);
  const kimLog = join(base, "kim.log");
  standIn(bin, "kim", kimLog, "{}");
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
      parallel: 2,
      ...(kim ? { kim: { id: "fac", url: "https://kim/fac" } } : {}),
      ...(chat ? { chat } : {}),
    }),
  );
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("FACTORY_")),
  );
  Object.assign(env, {
    PATH: `${fakes.bin}:${bin}:${process.env.PATH}`,
    FACTORY_ENGINE_HOME: join(base, "engine"),
    FACTORY_NO_RETRO: "1",
  });
  const factory = (args, { cwd = base } = {}) =>
    spawnSync(process.execPath, [FACTORY, ...args, "--project", root], {
      cwd,
      env,
      encoding: "utf8",
    });
  const calls = (name) =>
    name !== "kim"
      ? fakes
          .calls()
          .filter((c) => c.tool === name)
          .map((c) => c.args)
      : existsSync(kimLog)
        ? readFileSync(kimLog, "utf8")
            .trim()
            .split("\n")
            .filter(Boolean)
            .map((l) => JSON.parse(l))
        : [];
  let event = 0;
  // A batch from kim, applied as the heartbeat applies one.
  const events = (...list) => {
    const file = join(base, `batch-${++event}.json`);
    writeFileSync(
      file,
      JSON.stringify({
        cursor: event,
        events: list.map(([type, payload]) => ({
          id: event,
          at: new Date().toISOString(),
          type,
          payload,
        })),
      }),
    );
    return factory(["kim", "events", "--file", file]);
  };
  const write = (name, text) => {
    const f = join(base, name);
    writeFileSync(f, text);
    return f;
  };
  return {
    base,
    worktree,
    factory,
    events,
    write,
    calls,
    state: () => JSON.parse(readFileSync(stateFile, "utf8")),
    setState: (fn) => {
      const s = JSON.parse(readFileSync(stateFile, "utf8"));
      fn(s);
      writeFileSync(stateFile, JSON.stringify(s));
    },
    world: () => JSON.parse(readFileSync(worldFile, "utf8")),
    changes: () => {
      const f = join(base, "engine", "changes.json");
      return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")).changes : [];
    },
  };
}

const out = (r) => `${r.stdout}\n${r.stderr}`;
const ok = (r) => assert.equal(r.status, 0, out(r));
const launches = (p) =>
  p.calls("orca").filter((a) => a[0] === "agent" && a[1] === "launch");
const promptOf = (args) => args[args.indexOf("--prompt") + 1];
const wakes = (p) =>
  p.calls("kim").filter((a) => a[1] === "chat" && a.includes("wake"));

const queuedItem = (n, extra = {}) => ({
  ...newItem({
    id: `i${n}`,
    kind: "change",
    title: `Issue ${n}`,
    source: { issue: n },
  }),
  needs: [],
  ...extra,
});

test("example 4: the coordinator drafts an item with every field, changes it and shows it; kim's snapshot carries it", () => {
  const p = setup({ issues: [issue(3)] });
  const ex = p.write("ex.md", EXAMPLES);
  ok(
    p.factory([
      "draft",
      "new",
      "--title",
      "Visits on a job",
      "--kind",
      "change",
      "--size",
      "small",
      "--waits",
      "3",
      "--examples-file",
      ex,
      "--mockup",
      "a.html",
      "--mockup",
      "b.html",
    ]),
  );
  ok(
    p.factory(["draft", "set", "d1", "--agree", "b.html", "--size", "normal"]),
  );
  const shown = JSON.parse(p.factory(["draft", "show", "d1"]).stdout);
  assert.equal(shown.title, "Visits on a job");
  assert.equal(shown.size, "normal");
  assert.deepEqual(shown.waits, [3]);
  assert.equal(shown.examples.length, 5);
  assert.deepEqual(shown.mockups, [
    { name: "a.html", agreed: false },
    { name: "b.html", agreed: true },
  ]);
  assert.equal(shown.state, "drafting");
  // Every change is pushed to kim: the last push's snapshot has the draft.
  const push = p
    .calls("kim")
    .filter((a) => a[1] === "push")
    .at(-1);
  assert.ok(push, "the state was pushed");
  // Dropped, it can't change again.
  ok(p.factory(["draft", "drop", "d1"]));
  const r = p.factory(["draft", "set", "d1", "--title", "x"]);
  assert.notEqual(r.status, 0);
  assert.match(out(r), /dropped/);
});

test("example 5: the owner's confirm files one issue with its examples and labels (mockup-agreed with an agreed mockup), links its waits, adds it to the line and marks the draft filed", () => {
  const p = setup({ issues: [issue(3)] });
  const ex = p.write("ex.md", EXAMPLES);
  ok(
    p.factory([
      "draft",
      "new",
      "--title",
      "Visits on a job",
      "--kind",
      "bug",
      "--waits",
      "3",
      "--examples-file",
      ex,
      "--agree",
      "b.html",
    ]),
  );
  // Not confirmed: nothing is filed.
  assert.equal(
    p.calls("gh").filter((a) => a[0] === "issue" && a[1] === "create").length,
    0,
  );
  const r = p.events(["draft.confirmed", { draft: "d1" }]);
  ok(r);
  const filed = p.world().issues.find((i) => i.number === 4);
  assert.ok(filed, out(r));
  assert.equal(filed.title, "Visits on a job");
  assert.deepEqual(
    filed.labels.map((l) => l.name),
    ["factory", "bug", "mockup-agreed"],
  );
  assert.match(filed.body, /1\. Given a job with 1 visits/);
  assert.match(filed.body, /Agreed: b\.html/);
  assert.deepEqual(p.world().links["4"], [3], "it waits behind #3 on GitHub");
  const s = p.state();
  assert.equal(s.chat.drafts[0].state, "filed");
  assert.equal(s.chat.drafts[0].issue, 4);
  const item = s.items.i4;
  assert.ok(item, `#4 is on the line:\n${out(r)}`);
  assert.equal(item.station, "queued");
  assert.equal(item.kind, "bug");
  assert.equal(item.history.at(-1).event, "filed");
  assert.equal(item.history.at(-1).by, "owner");
  // A second confirm of the same draft files nothing more.
  ok(p.events(["draft.confirmed", { draft: "d1" }]));
  assert.equal(
    p.calls("gh").filter((a) => a[0] === "issue" && a[1] === "create").length,
    1,
  );
});

test("a confirmed draft whose examples don't pass is not filed, and the coordinator is told why", () => {
  const p = setup();
  const ex = p.write("ex.md", "1. Given one, when two, then three.\n");
  ok(p.factory(["draft", "new", "--title", "Thin", "--examples-file", ex]));
  ok(p.events(["draft.confirmed", { draft: "d1" }]));
  assert.equal(
    p.calls("gh").filter((a) => a[0] === "issue" && a[1] === "create").length,
    0,
  );
  const s = p.state();
  assert.equal(s.chat.drafts[0].state, "drafting");
  assert.match(s.chat.updates.at(-1).text, /d1 .*wasn't filed/);
  assert.equal(wakes(p).length, 1);
});

test("example 6: a proposal changes nothing until the owner confirms it; confirmed, the engine applies it and logs it in the item's history and changes.json", () => {
  const p = setup({ items: { i7: queuedItem(7) }, issues: [issue(7)] });
  ok(p.factory(["propose", "i7", "--kind", "bug", "--detail", "a defect"]));
  ok(p.factory(["propose", "i7", "--title", "Visits, fixed"]));
  // Unconfirmed: the item, GitHub and the change log are as they were.
  let s = p.state();
  assert.equal(s.items.i7.kind, "change");
  assert.equal(s.items.i7.title, "Issue 7");
  assert.deepEqual(
    s.chat.proposals.map((x) => [x.id, x.field, x.state]),
    [
      ["p1", "kind", "proposed"],
      ["p2", "title", "proposed"],
    ],
  );
  assert.equal(p.changes().length, 0);
  assert.equal(p.world().issues[0].title, "Issue 7");

  const r = p.events(
    ["proposal.confirmed", { proposal: "p1" }],
    ["proposal.confirmed", { proposal: "p2" }],
  );
  ok(r);
  s = p.state();
  assert.equal(s.items.i7.kind, "bug", out(r));
  assert.deepEqual(
    s.chat.proposals.map((x) => [x.state, x.why]),
    [
      ["applied", undefined],
      ["applied", undefined],
    ],
    out(r),
  );
  assert.equal(s.items.i7.title, "Visits, fixed");
  assert.equal(p.world().issues[0].title, "Visits, fixed");
  const history = s.items.i7.history.slice(-2);
  assert.match(history[0].detail, /change → bug/);
  assert.equal(history[1].event, "title");
  assert.equal(history[1].by, "owner");
  assert.deepEqual(
    s.chat.proposals.map((x) => x.state),
    ["applied", "applied"],
  );
  const logged = p.changes();
  assert.deepEqual(
    logged.map((c) => [c.kind, c.by]),
    [
      ["kind", "owner"],
      ["item", "owner"],
    ],
  );
  assert.match(logged[0].text, /kind i7 change → bug/);
  assert.match(logged[1].text, /Visits, fixed/);
  // A proposal for a finished item is refused when made.
  p.setState((x) => {
    x.items.i7.station = "done";
  });
  assert.notEqual(p.factory(["propose", "i7", "--kind", "change"]).status, 0);
});

test("example 8: the coordinator's update is stored, flagged when it needs the owner, until settled", () => {
  const p = setup({ items: { i7: queuedItem(7) } });
  ok(p.factory(["update", "Moved i7 on"]));
  ok(
    p.factory([
      "update",
      "Which mockup for i7?",
      "--item",
      "i7",
      "--needs-owner",
    ]),
  );
  let updates = p.state().chat.updates;
  assert.deepEqual(
    updates.map((u) => [u.id, u.needsOwner, u.settled, u.item]),
    [
      ["u1", false, false, null],
      ["u2", true, false, "i7"],
    ],
  );
  ok(p.factory(["update", "--settle", "u2"]));
  updates = p.state().chat.updates;
  assert.equal(updates[1].settled, true);
  assert.notEqual(p.factory(["update", "x", "--item", "i99"]).status, 0);
});

test("examples 1 and 3: the owner's message launches the coordinator fresh from its memory and the recent chat; next time it resumes the same session; after a long one it starts fresh again", () => {
  const p = setup();
  const message = (id, text) => [
    "chat.message",
    {
      entries: [
        {
          id,
          from: "owner",
          type: "message",
          text,
          at: "2026-12-06T09:00:00Z",
        },
      ],
      recent: [
        {
          id: id - 1,
          from: "coordinator",
          type: "reply",
          text: "Earlier reply",
        },
      ],
    },
  ];
  // Its memory, kept in the factory's shared folder.
  mkdirSync(join(p.base, "state", "coordinator"), { recursive: true });
  writeFileSync(
    join(p.base, "state", "coordinator", "memory.md"),
    "The owner wants visits first.\n",
  );
  ok(p.events(message(2, "What's next?")));
  let launch = launches(p);
  assert.equal(launch.length, 1);
  let prompt = promptOf(launch[0]);
  assert.match(prompt, /The owner wants visits first/);
  assert.match(prompt, /Earlier reply/);
  assert.match(prompt, /What's next\?/);
  assert.match(launch[0][launch[0].indexOf("--model") + 1], /opus/);
  const s = p.state();
  assert.equal(s.coordinatorWorktree, p.worktree);
  assert.ok(
    existsSync(join(p.worktree, ".factory", "coordinator", "memory.md")),
  );
  const launchFile = () =>
    JSON.parse(
      readFileSync(
        join(p.base, "state", "sessions", "coordinator", "launch.json"),
        "utf8",
      ),
    );
  assert.equal(launchFile().resume, null);

  // That session ended small: the next message resumes it, with only what is new.
  const config = join(p.base, "claude");
  const transcript = (sid, tokens) => {
    const dir = join(config, "projects", projectDir(p.worktree));
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, `${sid}.jsonl`),
      `${JSON.stringify({
        type: "assistant",
        timestamp: new Date(Date.now() - 2 * 3_600_000).toISOString(),
        message: { usage: { input_tokens: tokens } },
      })}\n`,
    );
    writeFileSync(
      join(p.base, "state", "sessions", "coordinator", `${sid}.json`),
      JSON.stringify({
        item: "coordinator",
        role: "coordinator",
        sessionId: sid,
        configDir: config,
        cwd: p.worktree,
        startedAt: new Date().toISOString(),
      }),
    );
  };
  transcript("s-small", 20_000);
  ok(p.events(message(4, "And then?")));
  launch = launches(p);
  assert.equal(launch.length, 2);
  prompt = promptOf(launch[1]);
  assert.match(prompt, /And then\?/);
  assert.doesNotMatch(prompt, /Earlier reply/);
  assert.equal(launchFile().resume, "s-small");

  // A long session isn't resumed: a fresh one starts from the memory file and the recent chat.
  transcript("s-long", 400_000);
  ok(p.events(message(6, "Status?")));
  launch = launches(p);
  prompt = promptOf(launch[2]);
  assert.match(prompt, /The owner wants visits first/);
  assert.match(prompt, /Earlier reply/);
  assert.equal(launchFile().resume, null);
});

test("example 7: the heartbeat wakes the coordinator through kim's chat for a hold for it, once", () => {
  const held = {
    ...queuedItem(7),
    waiting: {
      reason: "spec defect: two answers",
      since: "2026-12-06T08:00:00Z",
      class: "spec",
    },
  };
  const p = setup({ items: { i7: held }, issues: [issue(7)] });
  const r = p.factory(["reconcile"]);
  ok(r);
  const woken = wakes(p);
  assert.equal(woken.length, 1, out(r));
  assert.deepEqual(woken[0].slice(0, 6), [
    "factory",
    "chat",
    "fac",
    "--type",
    "wake",
    "--item",
  ]);
  assert.match(woken[0].at(-1), /i7 is held for you \(spec\)/);
  ok(p.factory(["reconcile"]));
  assert.equal(wakes(p).length, 1, "the same hold wakes it once");
});

test("example 10: in the coordinator's workspace factory refuses what is the owner's: a gate, merge, add, kind, the line's run", () => {
  const p = setup({ items: { i7: queuedItem(7) }, issues: [issue(7)] });
  p.setState((s) => {
    s.coordinatorWorktree = p.worktree;
  });
  const at = { cwd: p.worktree };
  for (const [args, why] of [
    [["merge", "i7"], /heartbeat merges/],
    [["add", "issue", "7"], /factory draft/],
    [["kind", "i7", "bug"], /propose/],
    [["event", "i7", "owner-approve"], /gate is the owner's/],
    [["line", "run"], /owner's/],
    [["rank", "4"], /owner's/],
  ]) {
    const r = p.factory(args, at);
    assert.notEqual(r.status, 0, args.join(" "));
    assert.match(out(r), /refused: /);
    assert.match(out(r), why);
  }
  ok(p.factory(["status"], at));
  ok(p.factory(["update", "Looked at i7"], at));
  assert.equal(p.state().items.i7.kind, "change");
});
