// The one fake gh and orca every engine test shares (test-fakes.mjs, issue #238), and the check
// that keeps it the only one: a test file in this folder that writes its own gh or orca program
// fails here unless it is an adopted scenario (factory-<id>) or on STUB_ALLOW_LIST, which may only
// shrink. The check reads the folder this file sits in, so a copy of factory/ is checked as the
// real one is.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { newItem } from "./machine.mjs";
import { isAdoptedScenario, writesOwnStub } from "./scenarios.mjs";
import { fakeTools, STUB_ALLOW_LIST } from "./test-fakes.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");
const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), "test-fakes-")));
const call = (fakes, tool, args, cwd) =>
  spawnSync(join(fakes.bin, tool), args, { cwd, encoding: "utf8" });
const json = (r) => JSON.parse(r.stdout);

// --- the fakes ---------------------------------------------------------------------------------

test("with no overrides, gh's blocked-by query has no blocking issues", () => {
  const f = fakeTools(tmp());
  const r = call(f, "gh", [
    "api",
    "graphql",
    "-f",
    "query=…",
    "-f",
    "owner=me",
    "-f",
    "name=repo",
    "-F",
    "number=7",
  ]);
  assert.equal(r.status, 0, r.stderr);
  const repo = json(r).data.repository;
  assert.deepEqual(repo.issues.nodes, []);
  assert.equal(repo.issue.number, 7);
  assert.deepEqual(repo.issue.blockedBy.nodes, []);
});

test("gh issue view is an open factory issue with five examples, --repo anywhere", () => {
  const f = fakeTools(tmp());
  for (const args of [
    ["issue", "view", "--repo", "me/repo", "12", "--json", "title,labels,body"],
    ["issue", "view", "12", "--json", "labels"],
  ]) {
    const r = call(f, "gh", args);
    assert.equal(r.status, 0, r.stderr);
    const i = json(r);
    assert.equal(i.number, 12);
    assert.equal(i.state, "OPEN");
    assert.equal(i.title, "Issue 12");
    assert.deepEqual(i.labels, [{ name: "factory" }]);
    assert.match(i.body, /^1\. Given .*\n2\. .*\n3\. .*\n4\. .*\n5\. /);
  }
});

test("a call the fakes don't know exits non-zero, names the tool and its arguments, and is logged", () => {
  const f = fakeTools(tmp());
  const g = call(f, "gh", ["frobnicate", "--hard", "x"]);
  assert.notEqual(g.status, 0);
  assert.equal(g.stderr, "fake gh: no answer for frobnicate --hard x\n");
  const o = call(f, "orca", ["teleport", "now"]);
  assert.notEqual(o.status, 0);
  assert.equal(o.stderr, "fake orca: no answer for teleport now\n");
  assert.deepEqual(f.calls(), [
    { tool: "gh", args: ["frobnicate", "--hard", "x"] },
    { tool: "orca", args: ["teleport", "now"] },
  ]);
});

test("an override answers its calls; every other call keeps its default", () => {
  const f = fakeTools(tmp(), {
    gh: { "issue view": { number: 5, title: "Mine", labels: [] } },
    orca: { "agent launch": "launched" },
  });
  const v = call(f, "gh", ["issue", "view", "--repo", "me/r", "5"]);
  assert.deepEqual(json(v), { number: 5, title: "Mine", labels: [] });
  assert.equal(call(f, "orca", ["agent", "launch"]).stdout, "launched\n");
  assert.equal(
    call(f, "gh", ["issue", "list", "--repo", "me/r"]).stdout,
    "[]\n",
  );
  assert.equal(
    json(call(f, "gh", ["api", "graphql", "-f", "query=x"])).data.repository
      .issues.nodes.length,
    0,
  );
});

test("the longest matching key wins, and a function answer sees the call's arguments", () => {
  const f = fakeTools(tmp(), {
    gh: {
      issue: "any issue call",
      "issue view": (args) => ({ asked: args.at(-1) }),
    },
  });
  assert.equal(
    call(f, "gh", ["issue", "close", "3"]).stdout,
    "any issue call\n",
  );
  assert.deepEqual(json(call(f, "gh", ["issue", "view", "9"])), {
    asked: "9",
  });
  f.answer({});
  assert.equal(json(call(f, "gh", ["issue", "view", "9"])).title, "Issue 9");
});

test("orca worktree create makes a git workspace under the fakes' dir, on the branch asked for", () => {
  const dir = tmp();
  const f = fakeTools(dir);
  const args = [
    "worktree",
    "create",
    "--repo",
    "path:/x",
    "--name",
    "factory-i3",
    "--branch",
    "factory/i3",
    "--json",
  ];
  const a = json(call(f, "orca", args)).path;
  const b = json(call(f, "orca", args)).path;
  assert.notEqual(a, b);
  for (const p of [a, b]) {
    assert.ok(p.startsWith(dir), p);
    assert.equal(
      execFileSync("git", ["branch", "--show-current"], {
        cwd: p,
        encoding: "utf8",
      }).trim(),
      "factory/i3",
    );
  }
  assert.equal(call(f, "orca", ["agent", "launch", "--json"]).status, 0);
  assert.doesNotThrow(() => json(call(f, "orca", ["agent", "launch"])));
});

test("gh pr view is the PR of the workspace asked from: its head and the item's trailer", () => {
  const dir = tmp();
  const f = fakeTools(dir);
  const work = json(
    call(f, "orca", ["worktree", "create", "--branch", "factory/i8"]),
  ).path;
  const pr = json(call(f, "gh", ["pr", "view", "4", "--json", "body"], work));
  assert.equal(pr.number, 4);
  assert.match(pr.body, /Factory-Item: i8$/);
  assert.equal(
    pr.headRefOid,
    execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: work,
      encoding: "utf8",
    }).trim(),
  );
});

// Example 1: factory feed, through the real command, takes an issue with the fakes' defaults.
test("factory feed asks gh for blocked-by links, hears there are none, and takes the issue", () => {
  const base = tmp();
  const git = (cwd, ...a) =>
    execFileSync("git", a, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
  const origin = join(base, "origin.git");
  const root = join(base, "repo");
  git(base, "init", "-q", "--bare", "-b", "main", origin);
  mkdirSync(join(root, ".factory"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default { name: "fakes", repo: "me/fakes", paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, "hidden"))} } };\n`,
  );
  git(root, "init", "-q", "-b", "main");
  git(root, "add", ".");
  git(
    root,
    "-c",
    "user.email=f@example.com",
    "-c",
    "user.name=f",
    "commit",
    "-q",
    "-m",
    "start",
  );
  git(root, "remote", "add", "origin", origin);
  git(root, "push", "-q", "origin", "main");
  mkdirSync(join(base, "state"));
  const stateFile = join(base, "state", "state.json");
  const item = newItem({
    id: "i4",
    kind: "change",
    title: "Issue 4",
    source: { issue: 4 },
  });
  writeFileSync(
    stateFile,
    JSON.stringify({
      version: 1,
      items: { i4: { ...item, needs: [] } },
      ranking: [],
      line: "running",
      parallel: 1,
    }),
  );
  const f = fakeTools(base);
  mkdirSync(join(base, "engine", "bin"), { recursive: true });
  writeFileSync(join(base, "engine", "bin", "guard.mjs"), "");
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("FACTORY_")),
  );
  Object.assign(env, {
    PATH: `${f.bin}:${process.env.PATH}`,
    FACTORY_ENGINE_HOME: join(base, "engine"),
    FACTORY_NO_RETRO: "1",
  });
  const r = spawnSync(
    process.execPath,
    [FACTORY, "feed", "--no-launch", "--project", root],
    { cwd: base, env, encoding: "utf8" },
  );
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  const i = JSON.parse(readFileSync(stateFile, "utf8")).items.i4;
  assert.notEqual(i.station, "queued", `${r.stdout}\n${r.stderr}`);
  assert.ok(existsSync(i.worktree));
  const said = f
    .calls()
    .map((c) => `${c.tool} ${c.args.slice(0, 2).join(" ")}`);
  assert.ok(said.includes("gh api graphql"), said.join("\n"));
  assert.ok(said.includes("orca worktree create"), said.join("\n"));
});

// --- the check: one fake for every engine test ---------------------------------------------------

const here = import.meta.dirname;
const tests = readdirSync(here).filter((f) => f.endsWith(".test.mjs"));
const stubs = (name) => writesOwnStub(readFileSync(join(here, name), "utf8"));

test("no engine test writes its own gh or orca program, but adopted scenarios and the allow list", () => {
  const own = tests.filter(
    (f) => !isAdoptedScenario(f) && !STUB_ALLOW_LIST.includes(f) && stubs(f),
  );
  assert.deepEqual(
    own,
    [],
    `${own.join(", ")} ${own.length > 1 ? "write their" : "writes its"} own gh or orca program: use fakeTools from factory/test-fakes.mjs (or itemAt, which runs with it), so a new engine call is answered in one place. STUB_ALLOW_LIST may only shrink.`,
  );
});

test("every name on the allow list still writes its own stub", () => {
  const gone = STUB_ALLOW_LIST.filter((f) => !tests.includes(f) || !stubs(f));
  assert.deepEqual(
    gone,
    [],
    `${gone.join(", ")} no longer ${gone.length > 1 ? "write their" : "writes its"} own gh or orca program: remove ${gone.length > 1 ? "them" : "it"} from STUB_ALLOW_LIST in factory/test-fakes.mjs`,
  );
});

// What counts as writing one's own stub. The fixtures are built from parts, so this file isn't one.
const SHEBANG = "#" + "!";
const GH = "g" + "h";
const ORCA = "or" + "ca";
test("what counts as writing one's own gh or orca program", () => {
  const writes = [
    `writeFileSync(join(bin, "${GH}"), "${SHEBANG}/bin/sh\\necho []\\n");`,
    `writeFileSync(\n  join(base, "bin", "${ORCA}"),\n  \`${SHEBANG}\${process.execPath}\`,\n);`,
    `const script = (bin, name, body) => writeFileSync(join(bin, name), "${SHEBANG}" + body);\nscript(bin, "${GH}", "x");`,
    `for (const [name, body] of [["${ORCA}", \`x\`]]) writeFileSync(join(bin, name), "${SHEBANG}" + body);`,
    `for (const f of ["${GH}", "kim"]) writeFileSync(join(bin, f), "${SHEBANG}/bin/sh\\n");`,
  ];
  for (const src of writes) assert.equal(writesOwnStub(src), true, src);
  const not = [
    `const f = fakeTools(dir);\nassert.equal(f.calls()[0].tool, "${GH}");`,
    `spawnSync(join(f.bin, "${GH}"), ["issue", "list"]);`,
    `writeFileSync(join(bin, "claude"), "${SHEBANG}/bin/sh\\n");\nassert.deepEqual(tools, ["${GH}", "${ORCA}"]);`,
  ];
  for (const src of not) assert.equal(writesOwnStub(src), false, src);
  assert.equal(isAdoptedScenario("factory-i48.test.mjs"), true);
  assert.equal(isAdoptedScenario("factory-i115-cli.test.mjs"), true);
  assert.equal(isAdoptedScenario("factory-needs-cli.test.mjs"), false);
  assert.equal(isAdoptedScenario("example.test.mjs"), false);
});

// Examples 7–9: the check, run on a copy of this folder.
function copyWith(files) {
  const dir = tmp();
  const copy = join(dir, "factory");
  mkdirSync(copy);
  for (const f of readdirSync(here).filter(
    (f) => !f.endsWith(".test.mjs") || f === "test-fakes.test.mjs",
  ))
    cpSync(join(here, f), join(copy, f), { recursive: true });
  // The allow list's files, as stubs, so the copy passes as the real folder does.
  for (const f of STUB_ALLOW_LIST)
    writeFileSync(join(copy, f), readFileSync(join(here, f), "utf8"));
  for (const [f, text] of Object.entries(files))
    writeFileSync(join(copy, f), text);
  const r = spawnSync(
    process.execPath,
    [
      "--test",
      "--test-name-pattern",
      "^(no engine test writes|every name on the allow list)",
      join(copy, "test-fakes.test.mjs"),
    ],
    { cwd: dir, encoding: "utf8", env: outsideTheRunner() },
  );
  return { status: r.status, out: `${r.stdout}\n${r.stderr}` };
}
// node --test tells a child it runs under it (NODE_TEST_CONTEXT), which changes its exit code.
const outsideTheRunner = () =>
  Object.fromEntries(
    Object.entries(process.env).filter(([k]) => k !== "NODE_TEST_CONTEXT"),
  );
const ownStub = `import { writeFileSync } from "node:fs";\nimport { join } from "node:path";\nwriteFileSync(join(process.env.BIN ?? ".", "${GH}"), "${SHEBANG}/bin/sh\\necho []\\n");\n`;

test("a new test file with its own gh program fails the check, which names it and test-fakes.mjs", () => {
  const r = copyWith({ "example.test.mjs": ownStub });
  assert.notEqual(r.status, 0, r.out);
  assert.match(r.out, /example\.test\.mjs/);
  assert.match(r.out, /factory\/test-fakes\.mjs/);
});

test("an allow-listed file that no longer writes its own stub fails the check, asking for its removal", () => {
  const name = STUB_ALLOW_LIST[0];
  const r = copyWith({ [name]: "export {};\n" });
  assert.notEqual(r.status, 0, r.out);
  assert.match(r.out, new RegExp(`${name.replace(".", "\\.")}[^\\n]*remove`));
});

test("an adopted factory-<id> file with its own stub passes the check", () => {
  const r = copyWith({ "factory-i48.test.mjs": ownStub });
  assert.equal(r.status, 0, r.out);
});
