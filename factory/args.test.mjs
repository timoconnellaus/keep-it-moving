import assert from "node:assert/strict";
import { test } from "node:test";
import { flags } from "./args.mjs";

test("a switch is on wherever it stands, and values are taken", () => {
  assert.deepEqual(flags(["scenarios", "i695", "--walkthrough"]), {
    _: ["scenarios", "i695"],
    walkthrough: true,
  });
  assert.deepEqual(
    flags(["event", "x", "built", "--sha", "abc1234", "--no-launch"]),
    {
      _: ["event", "x", "built"],
      sha: "abc1234",
      "no-launch": true,
    },
  );
});

test("a flag with no value after it reads as on, not as nothing", () => {
  assert.equal(flags(["watch", "--something-new"])["something-new"], true);
  assert.equal(
    flags(["watch", "--something-new", "--merge"])["something-new"],
    true,
  );
  assert.equal(
    flags(["add", "brief", "x", "--title", "A title"]).title,
    "A title",
  );
});

test("a screen item's walkthrough records both widths", async () => {
  const { walkthroughProblem } = await import("./scenarios.mjs");
  const run =
    "pnpm --filter @composable-os/app exec playwright test e2e/x.spec.ts";
  assert.match(walkthroughProblem({}), /needs a walkthrough block/);
  assert.match(
    walkthroughProblem({
      walkthrough: { command: `${run} --project=desktop`, videos: "v" },
    }),
    /--project=phone/,
  );
  assert.equal(
    walkthroughProblem({
      walkthrough: {
        command: `${run} --project=desktop --project=phone`,
        videos: "v",
      },
    }),
    null,
  );
});

test("--repeat is a switch: the detail after it is still read", () => {
  const f = flags(["s91-2", "verify-fail", "--repeat", "--detail", "1 again"]);
  assert.equal(f.repeat, true);
  assert.equal(f.detail, "1 again");
});

test("a repeatable flag given twice reads as a list, once as its value", () => {
  assert.deepEqual(flags(["--issue", "714", "--issue", "715"]).issue, [
    "714",
    "715",
  ]);
  assert.equal(flags(["--issue", "714"]).issue, "714");
});
