// Item i32 (issue #32): a merged item waits for the owner's Deploy. The config's `deploy` setting
// and the measures, tested directly. The whole flow, through the `factory` command, is in
// factory-i32-cli.test.mjs.
import assert from "node:assert/strict";
import { test } from "node:test";
import { measures } from "./measures.mjs";
import { ConfigError, validate } from "./project.mjs";

const base = { name: "kim", repo: "me/kim" };

test("1. Given a config with deploy: { run }, when the engine reads it, then it keeps the command; with no deploy, there is no gate", () => {
  const c = validate(
    { ...base, deploy: { run: "npm run deploy" } },
    { root: "/r/kim" },
  );
  assert.equal(c.deploy.run, "npm run deploy");
  assert.ok(
    !validate(base, { root: "/r/kim" }).deploy,
    "no deploy setting means no gate",
  );
});

test("2. Given a deploy with no command, or a gate flag, when the engine reads it, then the config is refused naming the setting", () => {
  for (const deploy of [{}, { run: "" }, { run: 5 }])
    assert.throws(
      () => validate({ ...base, deploy }, { root: "/r/kim" }),
      (e) => e instanceof ConfigError && /deploy\.run/.test(e.message),
      `deploy ${JSON.stringify(deploy)} is refused`,
    );
  // Having `deploy` is the gate: there is no separate flag.
  assert.throws(
    () =>
      validate(
        { ...base, deploy: { run: "npm run deploy", gate: true } },
        { root: "/r/kim" },
      ),
    (e) => e instanceof ConfigError && /deploy\.gate/.test(e.message),
  );
});

test("3. Given an item merged and waiting at Deployable, when the measures are taken, then it counts as merged at its merge", () => {
  const mergedAt = "2026-12-01T10:00:00.000Z";
  const item = {
    id: "i7",
    pr: 70,
    station: "deployable",
    bounces: 0,
    history: [
      { at: "2026-12-01T08:00:00.000Z", event: "queued", station: "queued" },
      { at: mergedAt, event: "merged", station: "deployable" },
    ],
  };
  const m = measures({
    items: [item],
    // A PR reworking it 29 days after its merge is within the escape window.
    reworkPrs: [{ pr: 90, reworks: 70, createdAt: "2026-12-30T09:00:00.000Z" }],
  });
  assert.equal(m.window, 1, "an item waiting to deploy is merged");
  assert.deepEqual(m.escaped, ["i7"]);
});
