// Factory item i120: the contract brief says how to write an example that something does not
// happen: assert the action (or state) is absent and the reason is shown, never that a name is
// absent from the whole output; a check for leaked text looks only for a made-up marker.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const ROOT = join(import.meta.dirname, "..");
const brief = readFileSync(
  join(ROOT, ".factory", "roles", "contract.md"),
  "utf8",
);
const digest = readFileSync(
  join(ROOT, "factory", "digests", "contract.md"),
  "utf8",
);
const flat = (s) => s.replace(/\s+/g, " ");

// Step 4 of the brief, "Make them executable", up to step 5.
function step4() {
  const start = brief.indexOf("Make them executable");
  assert.ok(start >= 0, "the brief still has its step 'Make them executable'");
  const end = brief.indexOf("Check they fail now", start);
  assert.ok(end > start, "step 5 'Check they fail now' still follows step 4");
  return flat(brief.slice(start, end));
}

// The paragraph (or sentence run) in `text` that speaks of an example where something does not
// happen.
function rule(text) {
  const t = flat(text);
  const at = t.search(/(does not|doesn't|did not|didn't) happen/i);
  assert.ok(
    at >= 0,
    "names an example saying something does not happen:\n" + t,
  );
  return t.slice(Math.max(0, at - 200), at + 900);
}

test("1. Given the contract brief, when it says how to make examples executable, then it names an example saying something does not happen", () => {
  rule(step4());
});

test("2. Given that rule in the brief, then it asserts the forbidden effect is absent: the action's own words or the state (no item added, none started)", () => {
  const r = rule(step4());
  assert.match(r, /forbidden effect|the effect|the action/i, r);
  assert.match(r, /absent/i, r);
  assert.match(r, /state/i, r);
});

test("3. Given that rule in the brief, then it also asserts the positive sign of why: the reason shown", () => {
  const r = rule(step4());
  assert.match(r, /positive/i, r);
  assert.match(r, /reason/i, r);
});

test("4. Given that rule in the brief, then it says never to assert that a name, id or ordinary word is absent from the whole output, since a correct build may mention it", () => {
  const r = rule(step4());
  assert.match(r, /never/i, r);
  assert.match(r, /\bname\b/i, r);
  assert.match(r, /\bid\b/i, r);
  assert.match(r, /ordinary word/i, r);
  assert.match(r, /whole output/i, r);
  assert.match(r, /correct build may mention/i, r);
});

test("5. Given that rule in the brief, then a check for leaked text looks only for a made-up marker", () => {
  const r = rule(step4());
  assert.match(r, /leak/i, r);
  assert.match(r, /made-up marker/i, r);
});

test("6. Given the engine's contract digest, which every project's contract session reads, then it carries the same rule: the effect and the reason, never a name absent, a made-up marker for leaks", () => {
  const r = rule(digest);
  assert.match(r, /absent/i, r);
  assert.match(r, /reason/i, r);
  assert.match(r, /never/i, r);
  assert.match(r, /\bname\b/i, r);
  assert.match(r, /made-up marker/i, r);
});

test("7. Given the brief's other rules in step 4, then they still stand: the manifest, factory-<id> file names and the walkthrough at both widths", () => {
  const s = step4();
  assert.match(s, /manifest\.json/);
  assert.match(s, /factory-<id>/);
  assert.match(s, /--project=desktop/);
  assert.match(s, /--project=phone/);
});
