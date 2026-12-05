// Factory item i189 (issue #189), through the real `factory` command: `factory event` takes its
// detail from a file with --detail-file, so Markdown with backticks can still be sent; it refuses
// both flags at once, a path inside the factory's home, and a file that isn't there, recording
// nothing each time.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { itemAt } from "./test-helpers.mjs";

const MARKDOWN =
  'The scenario asserts `kind` is `routine`, but the build sends `risky`.\n\n```js\nconst kind = "risky";\n```\n';

function atVerify() {
  const p = itemAt("verify", { id: "i1" });
  const before = p.state();
  const refused = (...args) => {
    const r = p.run(p.work, ...args);
    assert.notEqual(r.status, 0, `factory ${args.join(" ")} was not refused`);
    return r.stderr;
  };
  // Nothing recorded: the item is where it was, with the same history.
  const unchanged = () => {
    const i = p.state();
    assert.equal(i.station, "verify");
    assert.equal(i.history.length, before.history.length);
    assert.deepEqual(i.history.at(-1), before.history.at(-1));
  };
  return { p, refused, unchanged };
}

test("example 1: --detail-file records the file's Markdown as the event's detail, backticks intact", () => {
  const { p } = atVerify();
  writeFileSync(join(p.work, "notes.md"), MARKDOWN);
  p.factory(
    p.work,
    "event",
    "i1",
    "verify-fail",
    "--summary",
    "s",
    "--detail-file",
    "notes.md",
    "--no-launch",
  );
  const i = p.state();
  assert.equal(i.station, "build");
  const last = i.history.at(-1);
  assert.equal(last.event, "verify-fail");
  assert.equal(String(last.detail).trim(), MARKDOWN.trim());
  assert.ok(String(last.detail).includes("`kind`"));
});

test("example 1, from an absolute path outside the workspace", () => {
  const { p } = atVerify();
  const other = join(p.dir, "elsewhere");
  mkdirSync(other, { recursive: true });
  const file = join(other, "finding.md");
  writeFileSync(file, MARKDOWN);
  p.factory(
    p.work,
    "event",
    "i1",
    "verify-fail",
    "--summary",
    "s",
    "--detail-file",
    file,
    "--no-launch",
  );
  assert.equal(String(p.state().history.at(-1).detail).trim(), MARKDOWN.trim());
});

test("example 2: --detail and --detail-file together are refused, and nothing is recorded", () => {
  const { p, refused, unchanged } = atVerify();
  writeFileSync(join(p.work, "notes.md"), MARKDOWN);
  const err = refused(
    "event",
    "i1",
    "verify-fail",
    "--summary",
    "s",
    "--detail",
    "words",
    "--detail-file",
    "notes.md",
    "--no-launch",
  );
  assert.match(err, /use --detail or --detail-file, not both/);
  unchanged();
});

test("example 3: a --detail-file inside the factory's home is refused, naming the path, and nothing is recorded", () => {
  const { p, refused, unchanged } = atVerify();
  const inside = join(p.hidden, "interface.md"); // a file in the hidden home, which exists
  const err = refused(
    "event",
    "i1",
    "verify-fail",
    "--summary",
    "s",
    "--detail-file",
    inside,
    "--no-launch",
  );
  assert.ok(err.includes(inside), err);
  unchanged();
});

test("example 4: a --detail-file that doesn't exist is refused with 'no file at <path>', and nothing is recorded", () => {
  const { p, refused, unchanged } = atVerify();
  const missing = join(p.work, "no-such-notes.md");
  const err = refused(
    "event",
    "i1",
    "verify-fail",
    "--summary",
    "s",
    "--detail-file",
    missing,
    "--no-launch",
  );
  assert.ok(err.includes(`no file at ${missing}`), err);
  unchanged();
});
