// Issue #179: before a builder writes into a role brief, a digest or factory/README.md what a
// session is shown, can read or can run, it opens the code that makes it true and names that
// file and line in the PR body. A test can't tell whether such a sentence is true, so the rule is
// prose in the builder's brief; these check the brief carries it, beside "Changing the engine".
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const ROOT = join(import.meta.dirname, "..");
const brief = readFileSync(join(ROOT, ".factory/roles/builder.md"), "utf8");

// The brief's top-level bullets and paragraphs, each joined onto one line.
const blocks = [];
for (const line of brief.split("\n")) {
  if (/^- /.test(line) || /^\S/.test(line) || !blocks.length) blocks.push(line);
  else if (line.trim() === "") blocks.push("");
  else blocks[blocks.length - 1] += " " + line.trim();
}
const flat = (s) => s.replace(/\s+/g, " ");
const engineAt = blocks.findIndex((b) => /^- \*\*Changing the engine/.test(b));
const ruleAt = blocks.findIndex((b) => /factory\/prompts\.mjs/.test(b));
const rule = () => {
  assert.ok(
    ruleAt >= 0,
    "the builder's brief has no rule naming factory/prompts.mjs as what makes a claim about a prompt true",
  );
  return flat(blocks[ruleAt]);
};

test("1. Given the builder's brief, then a rule says a sentence in a role brief, a digest or factory/README.md about what a session is shown, can read or can run is a claim about the code", () => {
  const r = rule();
  assert.match(r, /role brief/i);
  assert.match(r, /digest/i);
  assert.match(r, /factory\/README\.md/);
  assert.match(r, /shown/i);
  assert.match(r, /can read/i);
  assert.match(r, /can run/i);
  assert.match(r, /claim about the code/i);
});

test("2. Given that rule, then before writing such a sentence the builder opens what makes it true: factory/prompts.mjs for a prompt", () => {
  const r = rule();
  assert.match(r, /before writing it/i);
  assert.match(r, /open/i);
  assert.match(r, /factory\/prompts\.mjs[^.;]*prompt/i);
});

test("3. Given that rule, then it names factory/guard.mjs for what is refused", () => {
  const r = rule();
  assert.match(r, /factory\/guard\.mjs[^.;]*refused/i);
});

test("4. Given that rule, then the builder names that file and line in the PR body", () => {
  const r = rule();
  assert.match(r, /file and line/i);
  assert.match(r, /PR body/i);
});

test("5. Given that rule, when a role is asked to check something, then the brief says where that role can see it", () => {
  const r = rule();
  assert.match(r, /asked to check/i);
  assert.match(r, /where that role can see it/i);
});

test("6. Given that rule, when the role cannot see it anywhere, then the builder changes the engine so it can, or sends blocked --class spec", () => {
  const r = rule();
  assert.match(r, /cannot see it anywhere|can't see it anywhere/i);
  assert.match(r, /change the engine so it can/i);
  assert.match(r, /blocked --class spec/);
});

test("7. Given the builder's brief, then the rule is in the 'Changing the engine' bullet or the bullet beside it", () => {
  assert.ok(engineAt >= 0, "the 'Changing the engine' bullet is gone");
  rule();
  const between = blocks
    .slice(Math.min(engineAt, ruleAt) + 1, Math.max(engineAt, ruleAt))
    .filter((b) => b.trim());
  assert.ok(
    ruleAt === engineAt || between.length === 0,
    `the rule is ${between.length} bullets away from 'Changing the engine'`,
  );
  assert.match(
    blocks[ruleAt],
    /^- /,
    "the rule is a bullet of the brief's list",
  );
});

test("8. Given the builder's brief, then the 'Changing the engine' bullet still keeps every project's config valid, asks for node:test tests and says whether the owner must run factory install again", () => {
  assert.ok(engineAt >= 0, "the 'Changing the engine' bullet is gone");
  const b = flat(blocks[engineAt]);
  assert.match(b, /configs? valid/i);
  assert.match(b, /node:test/);
  assert.match(b, /factory install/);
});
