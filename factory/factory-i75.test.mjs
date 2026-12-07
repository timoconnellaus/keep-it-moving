// Factory item i75 (issue #75): an item's branch is brought up to main when its build starts, and
// `built` is refused on a branch behind main.
//
// i32's branch was cut when its contract started and never moved; by the time its builder ran,
// main had five more merges, and the verifier spent a pass on a branch that couldn't run its
// scenarios. Now the engine merges origin/<main> into the workspace each time it launches the
// builder (telling the builder which files conflict when the merge can't be made), and `built` is
// refused, after a fetch, while origin/<main>'s head isn't in the branch.
//
// Each test sets an item up with itemAt (factory/test-helpers.mjs) and drives the real `factory`
// command, with a stand-in `orca` that records every session launched and a `gh` that can't
// reach GitHub.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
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
import { itemAt } from "./test-helpers.mjs";

// The stand-ins go on PATH before itemAt, which copies the environment for its `factory`.
const bin = realpathSync(mkdtempSync(join(tmpdir(), "factory-i75-bin-")));
const ORCA_LOG = join(bin, "orca.log");
writeFileSync(
  join(bin, "orca"),
  `#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(ORCA_LOG)}\necho '{}'\n`,
);
writeFileSync(
  join(bin, "gh"),
  // Only an issue's labels can be read (its `factory` label: on the feed, issue #193).
  `#!/bin/sh\ncase "$*" in *labels*) echo '{"labels":[{"name":"factory"}]}'; exit 0;; esac\necho 'gh: no network' >&2\nexit 1\n`,
);
chmodSync(join(bin, "orca"), 0o755);
chmodSync(join(bin, "gh"), 0o755);
process.env.PATH = `${bin}:${process.env.PATH}`;

const who = ["-c", "user.email=main@example.com", "-c", "user.name=m"];

function at(station, id) {
  writeFileSync(ORCA_LOG, "");
  const p = itemAt(station, { id });
  // The engine's guard, as `factory install` leaves it: a builder's launch writes its settings.
  mkdirSync(join(p.dir, "engine", "bin"), { recursive: true });
  writeFileSync(join(p.dir, "engine", "bin", "guard.mjs"), "// stand-in\n");
  const inRoot = (...a) =>
    execFileSync("git", a, { cwd: p.root, encoding: "utf8", stdio: "pipe" });
  // A merge on main after the branch was cut: a new file on origin/main.
  p.mainMoves = (file, text = `${file} from main\n`) => {
    inRoot("pull", "-q", "--ff-only", "origin", "main");
    writeFileSync(join(p.root, file), text);
    inRoot("add", file);
    inRoot(...who, "commit", "-q", "-m", `main: ${file}`);
    inRoot("push", "-q", "origin", "main");
    return inRoot("rev-parse", "HEAD").trim();
  };
  p.mainHead = () =>
    execFileSync("git", ["rev-parse", "main"], {
      cwd: p.origin,
      encoding: "utf8",
    }).trim();
  p.contains = (sha) => {
    try {
      p.git("merge-base", "--is-ancestor", sha, "HEAD");
      return true;
    } catch {
      return false;
    }
  };
  p.merging = () => {
    try {
      p.git("rev-parse", "-q", "--verify", "MERGE_HEAD");
      return true;
    } catch {
      return false;
    }
  };
  p.tracked = () => p.git("status", "--porcelain", "--untracked-files=no");
  p.launches = () =>
    readFileSync(ORCA_LOG, "utf8")
      .split(/\n(?=agent launch )/)
      .filter((l) => l.startsWith("agent launch"));
  p.commitOnBranch = (file, text) => {
    writeFileSync(join(p.work, file), text);
    p.git("add", file);
    p.git("commit", "-q", "-m", `build: ${file}`);
    p.git("push", "-q", "origin", "HEAD");
  };
  p.stateFile = () => readFileSync(join(p.dir, "state", "state.json"), "utf8");
  return p;
}

const built = (p, ...more) =>
  p.run(p.work, "event", p.id, "built", "--no-launch", ...more);

test("1. Given an item at contract whose branch was cut before main moved, when contract-ok launches its builder, then the workspace has origin/main merged in, and its built goes on to verify on that commit", () => {
  const p = at("contract", "i31");
  const before = p.head();
  const main = p.mainMoves("from-main.txt");
  assert.equal(p.contains(main), false, "the branch starts behind main");

  p.factory(p.root, "event", p.id, "contract-ok");
  assert.equal(p.state().station, "build");
  assert.equal(p.launches().length, 1, "the builder was launched");
  assert.equal(p.contains(main), true, "origin/main's head is in the branch");
  assert.equal(p.contains(before), true, "the build's commits are kept");
  assert.ok(existsSync(join(p.work, "from-main.txt")));
  assert.equal(p.merging(), false, "no merge is left half done");
  assert.equal(p.tracked(), "");

  const r = built(p);
  assert.equal(r.status, 0, r.stderr);
  const i = p.state();
  assert.equal(i.station, "verify");
  assert.equal(i.history.at(-1).detail, p.head());
});

test("2. Given an item at verify whose main moved during the review, when verify-fail sends it back and its builder launches, then the workspace has origin/main merged in, and built goes on to verify", () => {
  const p = at("verify", "i32");
  const main = p.mainMoves("e2e-scene.txt");
  const r = p.run(
    p.work,
    "event",
    p.id,
    "verify-fail",
    "--summary",
    "The build misses an agreed example.",
    "--detail",
    "example 3 fails",
  );
  assert.equal(r.status, 0, r.stderr);
  assert.equal(p.state().station, "build");
  assert.equal(p.launches().length, 1, "the builder was launched");
  assert.equal(p.contains(main), true, "origin/main's head is in the branch");
  assert.ok(existsSync(join(p.work, "e2e-scene.txt")));
  assert.equal(p.merging(), false);

  const b = built(p);
  assert.equal(b.status, 0, b.stderr);
  assert.equal(p.state().station, "verify");
  assert.equal(p.state().history.at(-1).detail, p.head());
});

test("3. Given an item at contract already up to date with main, when contract-ok launches its builder, then the branch's head is unchanged and the builder is launched", () => {
  const p = at("contract", "i33");
  const before = p.head();
  p.factory(p.root, "event", p.id, "contract-ok");
  assert.equal(p.state().station, "build");
  assert.equal(p.launches().length, 1);
  assert.equal(p.head(), before, "no merge commit when nothing is new");
  assert.equal(p.tracked(), "");
});

test("4. Given a branch and main that both changed shared.txt, when contract-ok launches the builder, then the merge is aborted, the workspace is as it was, and the builder's prompt names shared.txt as conflicting with origin/main", () => {
  const p = at("contract", "i34");
  p.commitOnBranch("shared.txt", "the branch's line\n");
  const before = p.head();
  p.mainMoves("shared.txt", "main's line\n");

  p.factory(p.root, "event", p.id, "contract-ok");
  const i = p.state();
  assert.equal(i.station, "build");
  assert.equal(i.waiting ?? null, null, "the item isn't held: it builds");
  assert.equal(p.head(), before, "the branch's head is unchanged");
  assert.equal(p.merging(), false, "the merge was aborted");
  assert.equal(p.tracked(), "", "no conflict is left in the workspace");
  assert.equal(
    readFileSync(join(p.work, "shared.txt"), "utf8"),
    "the branch's line\n",
  );
  const launched = p.launches();
  assert.equal(launched.length, 1, "the builder was launched");
  assert.ok(launched[0].includes("shared.txt"), launched[0]);
  assert.match(launched[0], /origin\/main/);
  assert.match(launched[0], /conflict/i);
});

test("5. Given that conflicted item, when the builder merges origin/main, resolves shared.txt and commits, then built is accepted and the item is at verify", () => {
  const p = at("contract", "i35");
  p.commitOnBranch("shared.txt", "the branch's line\n");
  const main = p.mainMoves("shared.txt", "main's line\n");
  p.factory(p.root, "event", p.id, "contract-ok");
  assert.equal(p.state().station, "build");

  const refused = built(p);
  assert.notEqual(refused.status, 0, "built is refused while behind main");
  assert.equal(p.state().station, "build");

  p.git("fetch", "-q", "origin", "main");
  try {
    p.git("merge", "-q", "origin/main");
  } catch {
    // The conflict, as expected: resolved below.
  }
  writeFileSync(join(p.work, "shared.txt"), "both lines\n");
  p.git("add", "shared.txt");
  p.git("commit", "-q", "--no-edit");
  assert.equal(p.contains(main), true);

  const r = built(p);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(p.state().station, "verify");
  assert.equal(p.state().history.at(-1).detail, p.head());
});

test("6. Given an item at build whose main moved two commits since it last fetched, when the builder sends built, then it is refused naming 2 commits and git merge origin/main, nothing is saved, and no session is launched", () => {
  const p = at("build", "i36");
  p.mainMoves("one.txt");
  p.mainMoves("two.txt");
  const before = p.stateFile();

  const r = built(p);
  assert.notEqual(r.status, 0, "built is refused");
  const out = `${r.stdout}${r.stderr}`;
  assert.match(out, /\b2 commits\b/, out);
  assert.match(out, /git merge origin\/main/, out);
  assert.match(out, /\bbuilt\b/, out);
  assert.equal(p.stateFile(), before, "nothing is saved");
  assert.equal(p.state().station, "build");
  assert.equal(p.launches().length, 0, "no session was launched");
});

test("7. Given that item, when the builder merges origin/main and sends built again, then it is accepted and the item is at verify on the merged commit", () => {
  const p = at("build", "i37");
  const main = p.mainMoves("one.txt");
  assert.notEqual(built(p).status, 0);

  p.git("fetch", "-q", "origin", "main");
  p.git("merge", "-q", "--no-edit", "origin/main");
  assert.equal(p.contains(main), true);
  const r = built(p);
  assert.equal(r.status, 0, r.stderr);
  const i = p.state();
  assert.equal(i.station, "verify");
  assert.equal(i.history.at(-1).detail, p.head());
});

test("8. Given an item at build whose branch already has main's head, when the builder sends built, then it is accepted as before", () => {
  const p = at("build", "i38");
  const r = built(p);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(p.state().station, "verify");
});

test("9. Given a builder launched on main merged in, when main moves once more during the build, then built is refused naming 1 commit, and accepted after merging origin/main", () => {
  const p = at("contract", "i39");
  p.mainMoves("early.txt");
  p.factory(p.root, "event", p.id, "contract-ok");
  assert.equal(p.state().station, "build");
  const late = p.mainMoves("late.txt");
  assert.notEqual(p.mainHead(), "");

  const refused = built(p);
  assert.notEqual(refused.status, 0);
  const out = `${refused.stdout}${refused.stderr}`;
  assert.match(out, /\b1 commit\b/, out);
  assert.match(out, /git merge origin\/main/, out);
  assert.equal(p.state().station, "build");

  p.git("fetch", "-q", "origin", "main");
  p.git("merge", "-q", "--no-edit", "origin/main");
  assert.equal(p.contains(late), true);
  const r = built(p);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(p.state().station, "verify");
});
