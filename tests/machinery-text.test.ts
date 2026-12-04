import { describe, expect, it } from "vitest";
import { machineryText } from "../e2e/machinery-text.js";

// The machine-text rules the factory's screen checks run over every scene (e2e/factory-checks.ts).
const rules = (text: string) => machineryText(text).map((f) => f.rule);

describe("machineryText", () => {
  it("finds words that came from the machine", () => {
    expect(rules("Status: in_progress")).toEqual(["a key in snake_case"]);
    expect(rules("Reason: noShow")).toEqual(["a key in camelCase"]);
    expect(rules("Starts 2026-12-03T09:00:00Z")).toEqual(["a raw date"]);
    expect(rules("Due 2026-12-03")).toEqual(["a raw date"]);
    expect(rules('{"weekday": 3}')).toEqual(["JSON"]);
    expect(rules("Weekday 3")).toEqual(["a weekday as a number"]);
    expect(rules("Day of the week 1")).toEqual(["a weekday as a number"]);
    expect(rules("Reminder 1440 minutes before")).toEqual([
      "minutes that read better as hours or days",
    ]);
    expect(rules("Total: NaN")).toEqual(["an empty value"]);
    expect(rules("Owner: undefined")).toEqual(["an empty value"]);
    expect(rules("Answer: [object Object]")).toEqual(["an empty value"]);
    expect(rules("(untitled)")).toEqual(["a placeholder name"]);
    expect(rules("Something went wrong")).toEqual(["a catch-all error"]);
    expect(rules("Interview 3f2b1c4d-1a2b-4c3d-8e9f-0a1b2c3d4e5f")).toEqual([
      "an id",
    ]);
    expect(rules("Paid from rec_01M8XK2Q9T7V")).toEqual(["an id"]);
    expect(rules("Marked by (name)")).toEqual([
      "a field name with a technical suffix",
    ]);
  });

  it("names each finding once, with its words", () => {
    expect(machineryText("in_progress, then in_progress again")).toEqual([
      { rule: "a key in snake_case", text: "in_progress" },
    ]);
  });

  it("leaves people's words alone", () => {
    expect(
      machineryText(
        "Wed 3 Dec, 9:00 am. The interview takes 90 minutes. Answered on your iPhone, pushed to GitHub.",
      ),
    ).toEqual([]);
    expect(machineryText("Reminder 100 minutes before, then 45 min.")).toEqual(
      [],
    );
    expect(
      machineryText("Factory: kim's e2e gets screen checks (#33)"),
    ).toEqual([]);
  });

  it("finds a plural after 1, once per words", () => {
    expect(machineryText("0 of 1 steps built, then 1 steps again")).toEqual([
      { rule: "a plural after 1", text: "1 steps" },
    ]);
    expect(machineryText("1  sessions waiting, 1 days ago")).toEqual([
      { rule: "a plural after 1", text: "1 sessions" },
      { rule: "a plural after 1", text: "1 days" },
    ]);
    expect(
      machineryText(
        "1 step, 2 steps, 11 steps, 21 items, 1.5 hours, 1 of 3 sessions",
      ),
    ).toEqual([]);
  });
});
