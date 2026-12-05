// Issue #136: a screens issue's `## Data` section, read and checked (plan.mjs).
import assert from "node:assert/strict";
import { test } from "node:test";
import { dataProblem, parseData, parseNeeds } from "./plan.mjs";

const BODY = `Intro.

## Data
- station time — on main: factory/measures.mjs
* costs, on main: \`src/web/factory/Board.tsx\`
- the config: on main: .factory/config.mjs.
- tokens by kind: Needs: #734
- a change log
Prose in the section isn't a line.

## Examples
- on main: nothing/here.mjs
`;

test("parseData reads the section's list items and their endings, to the next heading", () => {
  assert.deepEqual(parseData(BODY), [
    {
      text: "station time — on main: factory/measures.mjs",
      onMain: "factory/measures.mjs",
    },
    {
      text: "costs, on main: `src/web/factory/Board.tsx`",
      onMain: "src/web/factory/Board.tsx",
    },
    {
      text: "the config: on main: .factory/config.mjs.",
      onMain: ".factory/config.mjs",
    },
    { text: "tokens by kind: Needs: #734", needs: 734 },
    { text: "a change log" },
  ]);
  assert.equal(parseData("no section\n- x: Needs: #1"), null);
  assert.deepEqual(parseData("## Data\n\n## Next\n- a"), []);
});

test("a Data line's Needs: #n is an issue need, not a stage need (issue #70)", () => {
  assert.deepEqual(parseNeeds(BODY), [{ issue: 734, raw: "#734" }]);
});

const ok = {
  onMain: (p) => p === "factory/measures.mjs",
  issueExists: (n) => n === 133,
};

test("dataProblem asks for a missing or empty section", () => {
  assert.match(dataProblem(5, "body", ok), /no ## Data section/);
  assert.match(dataProblem(5, "## Data\ntext\n", ok), /empty ## Data section/);
});

test("dataProblem names every bad line, and says to file the work as its own item", () => {
  const p = dataProblem(
    5,
    "## Data\n- a\n- b: on main: factory/nope.mjs\n- c: Needs: #999\n- d: Needs: #5\n- e: on main: factory/measures.mjs\n- f: Needs: #133\n",
    ok,
  );
  assert.match(p, /"a"/);
  assert.match(p, /factory\/nope\.mjs/);
  assert.match(p, /#999/);
  assert.match(p, /#5 is this issue/);
  assert.doesNotMatch(p, /"e:|"f:/);
  assert.match(p, /own item/);
});

test("dataProblem passes when every line says where its data is", () => {
  assert.equal(
    dataProblem(
      5,
      "## Data\n- e: on main: factory/measures.mjs\n- f: Needs: #133\n",
      ok,
    ),
    null,
  );
});

test("dataProblem says main couldn't be read rather than blaming a path", () => {
  const p = dataProblem(5, "## Data\n- e: on main: factory/measures.mjs\n", {
    ...ok,
    onMain: () => {
      throw new Error("git fetch origin main failed: offline");
    },
  });
  assert.match(p, /can't be checked yet.*offline/);
});
