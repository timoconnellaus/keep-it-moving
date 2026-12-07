// kim issue #312: the factory chat's engine half, in its pure parts (chat.mjs): a draft's fields
// and the issue it is filed as, the heartbeat's reasons to wake the coordinator (each once), what
// the coordinator may run, the hook's refusals in its workspace, and the snapshot kim gets.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  chatOf,
  coordinatorRefusal,
  draftFields,
  draftIssue,
  newDraft,
  newUpdate,
  noteWakes,
  parseDraftExamples,
  wakeMessage,
  wakeReasons,
  withMockups,
} from "./chat.mjs";
import { decide } from "./guard.mjs";
import { toChat } from "./kim.mjs";
import { newItem } from "./machine.mjs";
import { examplesProblem } from "./plan.mjs";

const EXAMPLES = [1, 2, 3, 4, 5]
  .map(
    (i) =>
      `${i}. Given a job with ${i} visits, when the owner opens it, then it shows ${i} visits.`,
  )
  .join("\n");

const draftWith = (flags, files = {}) => {
  const c = chatOf({});
  const fields = draftFields(flags, { read: (f) => files[f] });
  return newDraft(c, {
    ...fields,
    mockups: withMockups([], { add: flags.mockup ?? [], agree: flags.agree }),
  });
};

test("example 4: a draft holds its title, kind, size, screens, waits, examples, mockups (agreed and not chosen) and state", () => {
  const d = draftWith(
    {
      title: "Visits on a job",
      kind: "bug",
      size: "small",
      screens: true,
      waits: "12, #14",
      "examples-file": "ex.md",
      "data-file": "data.md",
      mockup: ["a.html", "b.html"],
      agree: "b.html",
    },
    { "ex.md": EXAMPLES, "data.md": "- visits: the job's visits list\n" },
  );
  assert.equal(d.id, "d1");
  assert.equal(d.title, "Visits on a job");
  assert.equal(d.kind, "bug");
  assert.equal(d.size, "small");
  assert.equal(d.screens, true);
  assert.deepEqual(d.waits, [12, 14]);
  assert.equal(d.examples.length, 5);
  assert.match(d.examples[0], /^Given a job with 1 visits/);
  assert.deepEqual(d.mockups, [
    { name: "a.html", agreed: false },
    { name: "b.html", agreed: true },
  ]);
  assert.equal(d.state, "drafting");
  assert.equal(d.issue, null);
  // Only one mockup is ever agreed: agreeing another un-agrees the first.
  assert.deepEqual(
    withMockups(d.mockups, { agree: "a.html" }).map((m) => m.agreed),
    [true, false],
  );
});

test("a draft's fields are checked: its kind, size, waits and how many examples", () => {
  const read = () => "";
  assert.throws(() => draftFields({ kind: "epic" }, { read }), /--kind/);
  assert.throws(() => draftFields({ size: "huge" }, { read }), /--size/);
  assert.throws(() => draftFields({ waits: "twelve" }, { read }), /--waits/);
  const sixteen = Array.from(
    { length: 16 },
    (_, i) => `- Given ${i}, when x, then y.`,
  ).join("\n");
  assert.throws(
    () => draftFields({ "examples-file": "f" }, { read: () => sixteen }),
    /too many/,
  );
  assert.throws(() => newDraft(chatOf({}), {}), /--title/);
  // A line that continues an example is joined to it.
  assert.deepEqual(
    parseDraftExamples(
      "1. Given a job,\n   when it opens,\n   then it shows.\nNotes",
    ),
    ["Given a job, when it opens, then it shows. Notes"],
  );
});

test("example 5: the issue a confirmed draft is filed as has its examples, labels and mockups; mockup-agreed only with an agreed mockup", () => {
  const files = { "ex.md": EXAMPLES };
  const agreed = draftIssue(
    draftWith(
      {
        title: "Visits",
        kind: "change",
        screens: true,
        "examples-file": "ex.md",
        mockup: ["a.html"],
        agree: "b.html",
        waits: "9",
      },
      files,
    ),
  );
  assert.equal(agreed.title, "Visits");
  assert.deepEqual(agreed.labels, ["factory", "screens", "mockup-agreed"]);
  assert.equal(examplesProblem("draft", agreed.body), null, agreed.body);
  assert.match(agreed.body, /- Agreed: b\.html/);
  assert.match(agreed.body, /- Not chosen: a\.html/);
  assert.match(agreed.body, /Waits behind: #9/);
  const none = draftIssue(
    draftWith(
      {
        title: "Fix",
        kind: "factory",
        "examples-file": "ex.md",
        mockup: ["a.html"],
      },
      files,
    ),
  );
  assert.deepEqual(none.labels, ["factory", "factory-fix"]);
  assert.deepEqual(
    draftIssue(
      draftWith({ title: "Bug", kind: "bug", "examples-file": "ex.md" }, files),
    ).labels,
    ["factory", "bug"],
  );
});

const held = (id, cls, reason = "the spec says two things") => ({
  ...newItem({ id, kind: "change", title: id }),
  station: "build",
  waiting: { reason, since: "2026-12-05T00:00:00Z", class: cls },
});

test("example 7: the heartbeat wakes the coordinator for a hold for it, a retro's fix issue, a queued item that can't start, doctor findings and a merged engine change", () => {
  const queued = {
    ...newItem({ id: "i9", kind: "change", title: "nine" }),
    history: [{ event: "spec-waits", detail: "stage 4 step 2" }],
  };
  const retro = {
    ...newItem({ id: "i8", kind: "change", title: "eight" }),
    station: "done",
    retro: { issue: 77, cause: "spec" },
  };
  const s = {
    items: {
      i1: held("i1", "spec"),
      i2: held("i2", "factory"),
      i3: held("i3", "spec", "off-feed"),
      i9: queued,
      i8: retro,
    },
    chat: { changeSeen: 4 },
  };
  const changes = [
    { n: 4, kind: "engine", text: "old" },
    { n: 5, kind: "engine", text: "engine abc123 installed" },
    { n: 6, kind: "parallel", text: "parallel 3" },
  ];
  const findings = [
    {
      invariant: "orphan-gate",
      item: "i2",
      detail: "a gate with no item",
      repair: "drop it",
    },
  ];
  const reasons = wakeReasons(s, { changes, findings });
  const keys = reasons.map((r) => r.key);
  assert.ok(keys.includes("hold:i1:2026-12-05T00:00:00Z"), keys.join());
  assert.ok(
    !keys.some((k) => k.startsWith("hold:i2")),
    "a factory hold is the owner's",
  );
  assert.ok(
    !keys.some((k) => k.startsWith("hold:i3")),
    "off the feed is GitHub's",
  );
  assert.ok(keys.includes("queued:i9:stage 4 step 2"));
  assert.ok(keys.includes("retro:i8:77"));
  assert.ok(keys.includes("change:5"));
  assert.ok(!keys.includes("change:4") && !keys.includes("change:6"));
  assert.ok(keys.some((k) => k.startsWith("doctor:orphan-gate:i2")));
  const message = wakeMessage(reasons);
  assert.equal(message.text.split("\n").length, reasons.length);
  assert.equal(message.item, null, "several items: the wake names none");

  // Each once: noted, the same state wakes nothing; a new hold of the same item wakes again.
  noteWakes(s, reasons, { changes });
  assert.deepEqual(wakeReasons(s, { changes, findings }), []);
  s.items.i1.waiting.since = "2026-12-06T00:00:00Z";
  assert.deepEqual(
    wakeReasons(s, { changes, findings }).map((r) => r.key),
    ["hold:i1:2026-12-06T00:00:00Z"],
  );
});

test("the first beat notes where the change log is: the engine changes before it wake nothing", () => {
  const s = { items: {} };
  const changes = [
    { n: 1, kind: "engine", text: "a" },
    { n: 2, kind: "engine", text: "b" },
  ];
  assert.deepEqual(wakeReasons(s, { changes }), []);
  noteWakes(s, [], { changes });
  assert.equal(s.chat.changeSeen, 2);
  const more = [...changes, { n: 3, kind: "engine", text: "c" }];
  assert.deepEqual(
    wakeReasons(s, { changes: more }).map((r) => r.key),
    ["change:3"],
  );
});

test("example 10: factory refuses the coordinator what is the owner's: a gate, merge, add, kind, the line's run, install", () => {
  assert.match(coordinatorRefusal("merge", ["i1"]), /heartbeat merges/);
  assert.match(coordinatorRefusal("add", ["issue", "4"]), /factory draft/);
  assert.match(coordinatorRefusal("kind", ["i1", "bug"]), /propose/);
  assert.match(coordinatorRefusal("install", []), /owner's/);
  assert.match(coordinatorRefusal("rank", ["4"]), /owner's/);
  assert.match(
    coordinatorRefusal("event", ["i1", "owner-approve"]),
    /gate is the owner's/,
  );
  assert.match(
    coordinatorRefusal("event", ["i1", "verify-pass"]),
    /gate is the owner's/,
  );
  assert.match(coordinatorRefusal("line", ["run"]), /owner's/);
  for (const [cmd, rest] of [
    ["event", ["i1", "resolve"]],
    ["event", ["i1", "reclass"]],
    ["line", ["stop"]],
    ["status", []],
    ["draft", ["new"]],
    ["propose", ["i1"]],
    ["update", ["did it"]],
  ])
    assert.equal(
      coordinatorRefusal(cmd, rest),
      null,
      `${cmd} ${rest.join(" ")}`,
    );
});

test("example 10, in the hook: in the coordinator's workspace gh can't merge, approve, write the API, change settings or identity, or file an issue; kim and its settings are closed", () => {
  const state = { items: {}, coordinatorWorktree: "/w/coordinator" };
  const home = "/h/.factory-home";
  const bash = (command, cwd = "/w/coordinator") =>
    decide({ tool_name: "Bash", tool_input: { command }, cwd }, state, home);
  for (const command of [
    "gh pr merge 12 --squash",
    "gh pr review 12 --approve",
    "gh api -X PUT repos/me/x/branches/main/protection",
    "gh api repos/me/x/issues/1/labels -f labels=x",
    "gh repo edit --default-branch dev",
    "gh secret set TOKEN",
    "gh variable set X",
    "gh ruleset list",
    "gh auth login",
    "gh issue create --title x",
    "kim factory chat f1 --text hi",
    "kim login",
    `cat ${home}/state.json`,
  ])
    assert.ok(bash(command), `${command} is refused`);
  assert.match(bash("gh issue create --title x"), /factory draft/);
  for (const command of [
    "gh pr view 12",
    "gh issue view 4",
    "gh api repos/me/x/issues/4",
    "gh api -X GET repos/me/x/pulls",
    "factory status",
    "factory draft show",
  ])
    assert.equal(bash(command), null, `${command} is allowed`);
  assert.match(
    decide(
      {
        tool_name: "Write",
        tool_input: { file_path: "/w/coordinator/.claude/settings.json" },
        cwd: "/w/coordinator",
      },
      state,
      home,
    ),
    /Claude settings/,
  );
  // Outside its workspace nothing of this applies.
  assert.equal(bash("gh pr merge 12", "/w/elsewhere"), null);
});

test("example 8: an update is kept in the snapshot, flagged when it needs the owner; drafts go without their data lines, and the wakes stay the engine's", () => {
  const c = chatOf({});
  newUpdate(c, { text: "Moved i4 on" });
  newUpdate(c, { text: "Which mockup for i5?", item: "i5", needsOwner: true });
  newDraft(c, {
    title: "T",
    examples: ["Given a, when b, then c."],
    data: ["x: y"],
  });
  c.wakes["hold:i1:x"] = "2026-12-06T00:00:00Z";
  const snap = toChat(c);
  assert.deepEqual(
    snap.updates.map((u) => [u.id, u.needsOwner, u.settled]),
    [
      ["u1", false, false],
      ["u2", true, false],
    ],
  );
  assert.equal(snap.updates[1].item, "i5");
  assert.equal(snap.drafts[0].title, "T");
  assert.ok(!("data" in snap.drafts[0]));
  assert.deepEqual(Object.keys(snap).sort(), [
    "drafts",
    "proposals",
    "updates",
  ]);
  assert.deepEqual(toChat(undefined), {
    drafts: [],
    proposals: [],
    updates: [],
  });
});
