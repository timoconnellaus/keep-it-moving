// Issue #189, through the factory command: `--detail-file <path>` sends Markdown with backticks,
// which the guard refuses in a command line, as an event's detail.
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { itemAt } from "./test-helpers.mjs";

const NOTES =
  "## Finding\n\nThe `kind` enum is unchecked:\n\n```js\nconst x = `a${b}`;\n```\n";

function atVerify() {
  const p = itemAt("verify", { id: "i189", item: { pr: 190 } });
  const refused = (...args) => {
    const before = p.state();
    const r = p.run(p.work, "event", "i189", ...args, "--no-launch");
    if (r.status === 0)
      assert.fail(`factory ${args.join(" ")} was not refused`);
    const after = p.state();
    assert.equal(after.station, before.station);
    assert.deepEqual(after.history, before.history);
    return r.stderr;
  };
  return { ...p, refused };
}

test("a relative --detail-file is read from the caller's directory, its text the detail", () => {
  const p = atVerify();
  writeFileSync(join(p.work, "notes.md"), NOTES);
  p.factory(
    p.work,
    "event",
    "i189",
    "verify-fail",
    "--summary",
    "s",
    "--detail-file",
    "notes.md",
    "--no-launch",
  );
  const i = p.state();
  assert.equal(i.station, "build");
  assert.equal(i.history.at(-1).event, "verify-fail");
  assert.equal(i.history.at(-1).detail, NOTES);
});

test("an absolute --detail-file may be anywhere the command can read", () => {
  const p = atVerify();
  const dir = join(p.work, "..", "elsewhere");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "finding.md");
  writeFileSync(file, NOTES);
  p.factory(
    p.work,
    "event",
    "i189",
    "verify-fail",
    "--summary",
    "s",
    "--detail-file",
    file,
    "--no-launch",
  );
  assert.equal(p.state().history.at(-1).detail, NOTES);
});

test("--detail and --detail-file together are refused, nothing saved", () => {
  const p = atVerify();
  writeFileSync(join(p.work, "notes.md"), NOTES);
  const err = p.refused(
    "verify-fail",
    "--summary",
    "s",
    "--detail",
    "d",
    "--detail-file",
    "notes.md",
  );
  assert.match(err, /use --detail or --detail-file, not both/);
});

test("a --detail-file with no file is refused, naming the path as given", () => {
  const p = atVerify();
  assert.match(
    p.refused("verify-fail", "--summary", "s", "--detail-file", "missing.md"),
    /no file at missing\.md/,
  );
});

test("a --detail-file in the factory's hidden home is refused, however it is reached", () => {
  const p = atVerify();
  const inHome = join(p.hidden, "interface.md");
  assert.ok(
    p
      .refused("verify-fail", "--summary", "s", "--detail-file", inHome)
      .includes(inHome),
  );
  const viaDots = join(
    p.work,
    "..",
    "hidden",
    "scenarios",
    "i189",
    "interface.md",
  );
  assert.ok(
    p
      .refused("verify-fail", "--summary", "s", "--detail-file", viaDots)
      .includes(viaDots),
  );
  symlinkSync(join(p.work, "..", "hidden"), join(p.work, "h"));
  assert.match(
    p.refused(
      "verify-fail",
      "--summary",
      "s",
      "--detail-file",
      "h/scenarios/i189/interface.md",
    ),
    /h\/scenarios\/i189\/interface\.md.*hidden home/,
  );
  // Not there yet, still the home's: refused, not "no file".
  assert.match(
    p.refused("verify-fail", "--summary", "s", "--detail-file", "h/nothing.md"),
    /hidden home/,
  );
});
