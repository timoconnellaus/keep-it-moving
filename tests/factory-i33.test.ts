import { describe, expect, it } from "vitest";
import { machineryText } from "../e2e/machinery-text.js";

// Item i33: words on a screen that came from the machine, not a person, are findings
// (e2e/machinery-text.ts, run over every scene's visible text by the screen checks).
const found = (text: string) => machineryText(text).map((f) => f.text);

describe("machine text on screen", () => {
  it("a raw id on screen is a finding", () => {
    const f = machineryText(
      "Saved as 3f2b8c1e-9a4d-4c2b-8e1f-0a1b2c3d4e5f just now",
    );
    expect(f.map((x) => x.text)).toContain(
      "3f2b8c1e-9a4d-4c2b-8e1f-0a1b2c3d4e5f",
    );
    for (const x of f) expect(x.rule).toEqual(expect.any(String));
    expect(f[0]?.rule.length).toBeGreaterThan(0);
  });

  it("keys, raw dates and empty values on screen are findings", () => {
    expect(found("Sort by created_at")).toContain("created_at");
    expect(found("Owner: sessionId")).toContain("sessionId");
    expect(found("Started 2026-12-04T03:15:00Z")).toContain(
      "2026-12-04T03:15:00Z",
    );
    expect(found("Answered by undefined")).toContain("undefined");
    expect(found("Title: [object Object]")).toContain("[object Object]");
    expect(found("Something went wrong").length).toBeGreaterThan(0);
  });

  it("a person's words are not findings", () => {
    expect(
      machineryText(
        "Plan the launch\nWhich day do we launch?\n2 of 2 answered\nMidweek leaves time to fix what breaks.\nWatch it on your iPhone",
      ),
    ).toEqual([]);
  });

  it("an empty screen has no findings", () => {
    expect(machineryText("")).toEqual([]);
  });
});
