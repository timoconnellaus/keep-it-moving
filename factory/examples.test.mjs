// An issue's examples (issue #47): 5 to 15, each a list item or heading with a given, a when and a
// then.
import assert from "node:assert/strict";
import { test } from "node:test";
import { examplesProblem, parseExamples } from "./plan.mjs";

const example = (i) =>
  `Given a party of ${i}, when they open the invoice, then it shows ${i} lines.`;
const numbered = (k) =>
  Array.from({ length: k }, (_, i) => `${i + 1}. ${example(i + 1)}`).join("\n");

test("a body with no examples is refused, naming 0 and intake", () => {
  const p = examplesProblem(34, "Make the floor faster.\n\nIt is slow.");
  assert.match(p, /issue 34 has 0 examples/);
  assert.match(p, /5 to 15/);
  assert.match(p, /intake/i);
});

test("a fix's numbered steps aren't examples", () => {
  const body = `## The fix\n\n1. Read the body.\n2. Count the lines.\n3. Refuse.\n\nDone when:\n- it refuses\n- given nothing it is quiet`;
  assert.equal(parseExamples(body).length, 1);
  assert.match(examplesProblem(7, body), /has 1 examples/);
  assert.match(
    examplesProblem(7, body.replace("- given", "- nothing given")),
    /has 0 examples/,
  );
});

test("a paragraph mentioning given isn't an example", () => {
  assert.equal(
    parseExamples("Given the slowness, when it loads then it hangs.").length,
    0,
  );
});

test("4 examples are refused, naming 4 and 5 to 15", () => {
  const p = examplesProblem(9, numbered(4));
  assert.match(p, /issue 9 has 4 examples; 5 to 15/);
});

test("5 and 15 numbered examples pass", () => {
  assert.equal(examplesProblem(9, `Intro\n\n${numbered(5)}\n`), null);
  assert.equal(examplesProblem(9, numbered(15)), null);
});

test("16 examples are too many: split", () => {
  const p = examplesProblem(9, numbered(16));
  assert.match(p, /issue 9 has 16 examples, too many/);
  assert.match(p, /split/);
});

test("bulleted, bold and heading examples count", () => {
  const body = [
    `- ${example(1)}`,
    `* **Given** a party of 2, **when** they pay, **then** it's paid.`,
    `+ given a party of 3,`,
    `  when they open it,`,
    `  then it shows 3 lines.`,
    "",
    `### Given a party of 4, when they open the invoice, then it shows 4 lines ###`,
    "",
    "Some words.",
    "",
    `## **Given** a party of 5, when they leave, then it closes`,
    `1) ${example(6)}`,
  ].join("\n");
  const ex = parseExamples(body);
  assert.equal(ex.length, 6);
  assert.deepEqual(
    ex.map((e) => e.n),
    [1, 2, 3, 4, 5, 6],
  );
  assert.match(ex[2].text, /then it shows 3 lines/);
  assert.equal(examplesProblem(9, body), null);
});

test("an example without its when is refused, naming it", () => {
  const body = numbered(5).replace(
    "3. Given a party of 3, when they open the invoice,",
    "3. Given a party of 3, they open the invoice,",
  );
  const p = examplesProblem(9, body);
  assert.match(p, /example 3 has no "when"/);
  assert.doesNotMatch(p, /example [1245]/);
  const both = numbered(5).replace(
    "5. Given a party of 5, when they open the invoice, then",
    "5. Given a party of 5, they open the invoice, and",
  );
  assert.match(
    examplesProblem(9, both),
    /example 5 has no "when" and no "then"/,
  );
});

test("examples in a fenced code block aren't counted", () => {
  assert.equal(parseExamples("```\n" + numbered(5) + "\n```").length, 0);
});
