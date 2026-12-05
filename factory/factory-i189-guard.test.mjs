// Factory item i189 (issue #189): the guard's refusal of a factory or gh call holding a backtick
// says nothing was sent and names the way to send Markdown: --detail-file for factory, --body-file
// for gh. A call without one still passes.
import assert from "node:assert/strict";
import { test } from "node:test";
import { compoundCall } from "./guard.mjs";

// The verifier's third attempt on i149: one line, a single-quoted detail holding raw backticks.
const VERIFIER =
  "factory event i149 scenarios-wrong --summary 'The scenarios check the wrong field' --detail 'Scenario 3 asserts `status` but the agreed example names `state`; see `tests/x.test.ts`.'";

test("example 5: the verifier's single-quoted detail with backticks is refused, saying nothing was sent and naming --detail-file and --body-file", () => {
  const why = compoundCall(VERIFIER);
  assert.ok(why, "the call was let through");
  assert.match(why, /nothing was sent/i);
  assert.ok(why.includes("--detail-file"), why);
  assert.ok(why.includes("--body-file"), why);
});

test("example 5: escaped backticks inside double quotes are refused the same way", () => {
  const why = compoundCall(
    'factory event i1 verify-fail --summary "s" --detail "the \\`kind\\` enum"',
  );
  assert.ok(why, "the call was let through");
  assert.match(why, /nothing was sent/i);
  assert.ok(why.includes("--detail-file"), why);
});

test("example 6: a gh issue create with a backtick in its body is refused, naming --body-file", () => {
  const why = compoundCall(
    "gh issue create --title 'Guard' --body 'The `compoundCall` check lets it through'",
  );
  assert.ok(why, "the call was let through");
  assert.match(why, /nothing was sent/i);
  assert.ok(why.includes("--body-file"), why);
});

test("a backtick-free call still passes, and so does one sending its detail or body from a file", () => {
  assert.equal(
    compoundCall(
      "factory event i1 verify-fail --summary 's' --detail \"the 'kind' enum (line 467)\"",
    ),
    null,
  );
  assert.equal(
    compoundCall(
      "factory event i1 verify-fail --summary 's' --detail-file notes.md",
    ),
    null,
  );
  assert.equal(
    compoundCall("gh issue create --title t --body-file body.md"),
    null,
  );
});
