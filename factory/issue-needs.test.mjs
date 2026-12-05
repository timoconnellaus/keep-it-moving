// Issue #70: a `factory` issue's needs on other issues (`Needs: #17`), read from its body and
// comments, waited on while open, and the add checks (plan.mjs).
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  issueNeedsOf,
  misplacedNeeds,
  parseNeeds,
  undeclaredMentions,
  waitsOn,
} from "./plan.mjs";

const n = (x) => ({ issue: x, raw: `#${x}` });

test("Needs:, Follows and Depends on name issues", () => {
  assert.deepEqual(parseNeeds("Needs: #17, #64"), [n(17), n(64)]);
  assert.deepEqual(parseNeeds("Follows #17"), [n(17)]);
  assert.deepEqual(parseNeeds("Depends on #17"), [n(17)]);
  assert.deepEqual(parseNeeds("- Needs: #17."), [n(17)]);
});

test("the bold form reads what is bold, whatever follows", () => {
  assert.deepEqual(
    parseNeeds("**Needs #17** (the `spec` class and its repeat guard, PR #56)"),
    [n(17)],
  );
  assert.deepEqual(parseNeeds("**Needs:** #17, #64"), [n(17), n(64)]);
});

test("stage and issue needs combine", () => {
  assert.deepEqual(parseNeeds("Needs: stage 89 step 5, #720"), [
    { stage: 89, step: "5", raw: "89.5" },
    n(720),
  ]);
});

test("code spans and blocks are never needs", () => {
  assert.deepEqual(parseNeeds("Quotes `Needs: #133`.\n"), []);
  assert.deepEqual(parseNeeds("```\nNeeds: #17\n```\n"), []);
  assert.deepEqual(parseNeeds("`Needs: #133`"), []);
});

test("a Data list item ending Needs: #n is an issue need", () => {
  assert.deepEqual(parseNeeds("## Data\n- tokens by kind: Needs: #734\n"), [
    n(734),
  ]);
});

test("the latest text with a needs line wins: body, then comments in order", () => {
  assert.deepEqual(issueNeedsOf("Needs: #17", [{ body: "Needs: #64" }]), [
    n(64),
  ]);
  assert.deepEqual(issueNeedsOf("No needs.", [{ body: "Needs: #17" }]), [
    n(17),
  ]);
  assert.deepEqual(
    issueNeedsOf("Needs: #17", [{ body: "Thanks, looks good." }]),
    [n(17)],
  );
});

test("an issue need waits only while that issue is open, named alone", () => {
  const stages = [{ stage: 89, steps: [{ id: "5", state: "built" }] }];
  const needs = parseNeeds("Needs: stage 89 step 5, #720");
  assert.equal(waitsOn(needs, stages, new Set([720])), "waits on #720");
  assert.equal(waitsOn(needs, stages, new Set()), null);
  assert.equal(
    waitsOn([n(17), n(64)], [], (x) => x !== 17),
    "waits on #64",
  );
  // An issue need isn't "unchecked" when the stages weren't read.
  assert.equal(waitsOn([n(17)], null, new Set([17])), "waits on #17");
});

test("a Needs: mid-line or in a heading is misplaced; a needs line, a Data ending or code isn't", () => {
  const heading =
    "## Fix (deterministic, in the engine; Needs: #70 for the waiting)";
  assert.deepEqual(misplacedNeeds(`${heading}\n\nText.`), [heading]);
  assert.deepEqual(misplacedNeeds("It waits. Needs: #17 first."), [
    "It waits. Needs: #17 first.",
  ]);
  assert.deepEqual(
    misplacedNeeds(
      "Needs: #17\n\n## Data\n- tokens: Needs: #734\n\nQuotes `Needs: #133`.",
    ),
    [],
  );
});

test("open factory issues mentioned must be declared in Needs: or Independent of:", () => {
  const open = new Set([16, 17, 19, 25]);
  assert.deepEqual(
    undeclaredMentions("Builds on #16, #17 and #19 (and #12).", [], open, 25),
    [16, 17, 19],
  );
  assert.deepEqual(
    undeclaredMentions(
      "Builds on #16 and #17 (#25).\n\nNeeds: #17\nIndependent of: #16",
      [],
      open,
      25,
    ),
    [],
  );
  assert.deepEqual(
    undeclaredMentions("Builds on #16.", [{ body: "Needs: #16" }], open, 25),
    [],
  );
  assert.deepEqual(undeclaredMentions("See `#16`.", [], open, 25), []);
});
