import { describe, expect, it } from "vitest";
// @ts-expect-error: the engine is plain JavaScript with no types.
import { CHANGE_KINDS as ENGINE_KINDS } from "../factory/changes.mjs";
import { CHANGE_KINDS } from "../src/shared/factory.js";

// The engine logs changes of these kinds and pushes them to kim; a kind kim's
// snapshot schema doesn't know makes every later push fail (#305 added "kind").
describe("change kinds", () => {
  it("kim accepts every kind of change the engine logs", () => {
    expect([...CHANGE_KINDS].sort()).toEqual([...ENGINE_KINDS].sort());
  });
});
