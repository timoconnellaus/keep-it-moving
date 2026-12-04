import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { machineryText } from "../e2e/machinery-text.js";

// Item i129: "1 steps" on a screen is machine text (e2e/machinery-text.ts), and the builder's
// brief tells it to compare its scene pictures with the agreed mockup (.factory/roles/builder.md).
const found = (text: string) => machineryText(text).map((f) => f.text);

describe("1 followed by a plural count noun", () => {
  it("Given a stage with one step, when its count reads '0 of 1 steps built', then '1 steps' is a finding", () => {
    const f = machineryText("0 of 1 steps built");
    expect(f.map((x) => x.text)).toEqual(["1 steps"]);
    expect(f[0]?.rule.length).toBeGreaterThan(0);
  });

  it("Given each plural count noun the item names, when it follows 1, then it is a finding", () => {
    for (const noun of [
      "steps",
      "items",
      "stages",
      "sessions",
      "examples",
      "files",
      "days",
      "hours",
      "minutes",
    ])
      expect(found(`Waiting on 1 ${noun} now`), noun).toContain(`1 ${noun}`);
  });

  it("Given a count that agrees with its noun, when it is checked, then it is not a finding", () => {
    expect(
      machineryText(
        "1 step built. 0 of 2 steps built. 11 steps, 21 items and 0 stages. 1 of 3 sessions. It took 1.5 hours.",
      ),
    ).toEqual([]);
  });

  it("Given '1 steps' twice in one screen, when it is checked, then it is named once", () => {
    expect(found("1 steps built\nthen 1 steps again")).toEqual(["1 steps"]);
  });

  it("Given an empty screen, when it is checked, then there is no finding", () => {
    expect(machineryText("")).toEqual([]);
  });
});

describe("the builder's brief, under Screens", () => {
  const brief = readFileSync(
    join(import.meta.dirname, "..", ".factory", "roles", "builder.md"),
    "utf8",
  );
  // The Screens bullet, read as words: no line breaks, backticks or emphasis.
  const plain = (s: string) =>
    s.replace(/[`*_]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
  const start = brief.indexOf("**Screens:**");
  const rest = brief.slice(start + 1);
  const next = rest.search(/\n- \*\*/);
  const screens = plain(next === -1 ? rest : rest.slice(0, next));

  it("Given a screen build, when the builder reads its brief, then it is told to read the scene pictures at both widths beside the agreed mockup before built", () => {
    expect(start).toBeGreaterThan(-1);
    expect(screens).toContain(
      "before built, read the scene pictures at both widths beside the agreed mockup.",
    );
  });

  it("Given the build departs from the mockup, when the builder reads its brief, then it is told to match it or list each departure and why in the PR body, and never to drop a rule or part silently", () => {
    expect(screens).toContain(
      "match it, or list each departure and why in the pr body.",
    );
    expect(screens).toContain("never drop one of its rules or parts silently.");
  });
});
