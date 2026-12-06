// The factory's state machine (README.md, "Control is code"). Pure: given an item and
// an event, it returns the next item or throws. Nothing here touches the disk, git, GitHub or Orca,
// so every rule (bounce and fix limits, verdicts tied to a commit, where the owner is needed) is
// tested directly in machine.test.mjs.

// The checks' returns are many (the owner's budget, 2026-12-04), since each return is a fix; what
// can't be fixed is caught by `repeat` instead (a check's finding back unfixed, twice in a row).
// CI fixes are the exception: two rounds without CI passing, then the coordinator looks (the
// owner, 2026-12-04; a project may set its own, `ci.fixRounds`, which comes in on the event).
export const LIMITS = {
  bounces: 10,
  designBounces: 10,
  ciFixes: 2,
  conflicts: 3,
  repeats: 2,
  // scenarios-wrong returns before the next holds for the coordinator (#301).
  scenariosWrong: 2,
};

// Stations in order. `waiting` on an item says it is held for the owner at its station.
export const STATIONS = [
  "queued", // examples agreed (or a ready stage step); not started
  "contract", // pairing the item with its criteria and examples, checking drift, writing scenarios
  "mockup", // screens without an agreed mockup: the designer's options, critique and pick
  "build",
  "verify", // scenarios run by script from a clean checkout, plus the LLM verifier
  "design", // screens only: Fable checks walkthrough frames against the mockup and screen rules
  "walkthrough", // screens only: the owner watches the recorded walkthrough
  "ci", // waiting for CI on the verified commit
  "ci-fix",
  "merge",
  "retro", // merged with trouble: the retro session records what went wrong and files its fix
  "deployable", // merged, waiting for the owner's Deploy (only when the config has `deploy`)
  "done",
  "dropped",
];

// Where an item's work is over: merged (waiting to deploy, or done) or dropped. Its workspace is
// cleaned up, its quick retro runs, and it no longer takes a place on the line.
export const FINISHED = ["deployable", "done", "dropped"];

// The stations a factory may list, and main's (a project with no factories.ts): today's line
// (factories.mjs, README.md "Factories"). An event that moves an item on carries its factory's
// list as `stations`; without one, the item runs through these.
export const DEFAULT_STATIONS = [
  "contract",
  "mockup",
  "build",
  "verify",
  "design",
  "walkthrough",
  "ci",
  "ci-fix",
  "merge",
  "retro",
  "deployable",
];

// Whether a station the factory lists is one this item goes through on its way forward. The
// screens-only stations apply only to screens items (the mockup only without an agreed one);
// ci-fix is reached only by a CI failure, and retro and deployable only by the merge.
function stationApplies(item, station) {
  if (station === "mockup") return !!item.screens && !item.mockupAgreed;
  if (station === "design" || station === "walkthrough") return !!item.screens;
  return !["ci-fix", "retro", "deployable"].includes(station);
}

// The station an item moves to after `from`, in its factory's `stations` (the engine's order
// places a station the list doesn't have). Past the end of the list, the item is done.
export function nextStation(item, from, stations = DEFAULT_STATIONS) {
  const list =
    Array.isArray(stations) && stations.length ? stations : DEFAULT_STATIONS;
  const k = list.indexOf(from);
  const after =
    k >= 0
      ? list.slice(k + 1)
      : list.filter((st) => STATIONS.indexOf(st) > STATIONS.indexOf(from));
  return after.find((st) => stationApplies(item, st)) ?? "done";
}

const at = () => new Date().toISOString();
const isSha = (s) => /^[0-9a-f]{7,40}$/.test(String(s ?? ""));

// Each entry names the station the item was at after it, for the floor's history in kim. `facts`
// are kept on the entry: a hold's class, or that the event brought something new (`news`).
function log(item, event, detail, station = item.station, facts = {}) {
  return [
    ...(item.history ?? []),
    { at: at(), event, station, ...(detail ? { detail } : {}), ...facts },
  ];
}

// `news`: the event brings the item something new (the owner's words, a merged fix), so a hold
// after it isn't the one before it again.
function move(item, station, event, extra = {}) {
  const { detail, news, ...fields } = extra;
  return {
    ...item,
    ...fields,
    station,
    waiting: null,
    history: log(item, event, detail, station, news ? { news: true } : {}),
  };
}

// Every hold is classed when it is raised (README.md, "Holds"):
// - factory: the factory's own tools, limits or CI broke; the item waits on a factory fix.
// - spec: the spec contradicts the code or itself; the item waits on the coordinator.
// - product: a real choice for the owner. Only these reach the owner's decisions in kim.
export const HOLD_CLASSES = ["factory", "spec", "product"];

// A hold's class from an event: `class`, or the old `factory: true` (`blocked --factory`).
function classOf(e) {
  const c = e.class ?? (e.factory === true ? "factory" : undefined);
  if (!HOLD_CLASSES.includes(c))
    throw new TransitionError(
      `${e.type} needs --class ${HOLD_CLASSES.join("|")}${c === undefined ? "" : ` (not ${c})`}`,
    );
  return c;
}

// The item's holds, oldest first, from its history: where each was raised, its class (as the
// coordinator last reclassed it), the commit the item was at, whether anything new arrived
// after it (an answer, a merged fix, the owner's words), and for an answered product hold,
// `answerMs`: how long the owner took.
export function holdsOf(item) {
  const out = [];
  for (const h of item.history ?? []) {
    if (h.hold)
      out.push({
        at: h.at,
        event: h.event,
        station: h.station ?? null,
        class: h.class ?? "product",
        head: h.head ?? null,
        repeat: !!h.repeat,
        news: false,
      });
    else if (!out.length) continue;
    else if (["reclass", "escalate"].includes(h.event) && h.class)
      out.at(-1).class = h.class;
    else {
      if (h.news) out.at(-1).news = true;
      // The entry that answered a product hold says how long the owner took (apply, answered).
      if (typeof h.answerMs === "number" && out.at(-1).answerMs === undefined)
        out.at(-1).answerMs = h.answerMs;
    }
  }
  return out;
}

// A hold, classed. It repeats the one before it ("the same way") when it is at the same station,
// of the same class, at the same commit, and nothing new (an answer, a merged fix) arrived since:
// then a bare retry is refused (`resolve` with no detail) and the owner isn't offered one.
function hold(
  item,
  reason,
  event,
  detail,
  { class: cls, prevent = null, issues = [] } = {},
) {
  const prev = holdsOf(item).at(-1);
  const head = item.head ?? null;
  const repeat =
    !!prev &&
    prev.station === item.station &&
    prev.class === cls &&
    prev.head === head &&
    !prev.news;
  return {
    ...item,
    waiting: {
      reason,
      since: at(),
      class: cls,
      repeat,
      ...(prevent ? { prevent } : {}),
      ...(issues.length ? { issues } : {}),
    },
    history: log(item, event, detail, item.station, {
      hold: true,
      class: cls,
      head,
      ...(repeat ? { repeat: true } : {}),
      ...(prevent ? { prevent } : {}),
      ...(issues.length ? { issues } : {}),
    }),
  };
}

export class TransitionError extends Error {}

// The hold an item whose issue lost its `factory` label waits in (issue #193).
export const OFF_FEED =
  "Taken off the feed: nothing runs until it is put back or dropped.";
export const isOffFeed = (item) => item.waiting?.reason === OFF_FEED;

// An item that arrives at ci joins the merge queue: the time it arrived (its move's history entry)
// is its place in it. A move to design keeps none.
function toCi(item) {
  if (item.station !== "ci") return item;
  return { ...item, queuedAt: item.history.at(-1).at, queue: null };
}

// When an item arrived at ci: `queuedAt`, or for an item from before the queue, the first entry
// of its latest run of entries at ci.
export function queuedAt(item) {
  if (item.queuedAt) return item.queuedAt;
  const h = item.history ?? [];
  let i = h.length - 1;
  while (i > 0 && h[i - 1]?.station === "ci") i--;
  return h[i]?.station === "ci" ? h[i].at : (h.at(-1)?.at ?? "");
}

// The merge queue (README.md, "The merge queue"): the open items at ci with a verdict and no
// hold, and the item at merge, which is the front until it merges. First in, first out, by when
// each arrived at ci; items that arrived at the same moment keep the state's order.
export function mergeQueue(items) {
  const list = Object.values(items ?? {});
  const atMerge = list.filter((i) => i.station === "merge" && !i.waiting);
  const atCi = list
    .map((item, n) => ({ item, n }))
    .filter(({ item: i }) => i.station === "ci" && i.verdict && !i.waiting)
    .sort(
      (a, b) => queuedAt(a.item).localeCompare(queuedAt(b.item)) || a.n - b.n,
    )
    .map(({ item }) => item);
  const byArrival = (a, b) => queuedAt(a).localeCompare(queuedAt(b));
  return [...atMerge.sort(byArrival), ...atCi];
}

// 1 -> "1st", 2 -> "2nd", 3 -> "3rd", 4 -> "4th", 11 -> "11th", 21 -> "21st".
export function ordinal(n) {
  const k = Math.abs(n) % 100;
  const suffix =
    k >= 11 && k <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" }[k % 10] ?? "th");
  return `${n}${suffix}`;
}

// Main's latest run, from GitHub's check runs on its head commit
// (`{ total_count, check_runs: [{ name, status, conclusion }] }`): "red" when a completed run
// failed, "green" when there are runs and all completed well, otherwise null (none, or going).
const RED_RUN = ["failure", "timed_out", "cancelled", "action_required"];
const GREEN_RUN = ["success", "skipped", "neutral"];
export function mainRun(json) {
  const runs = json?.check_runs ?? [];
  const failing = runs
    .filter((r) => r.status === "completed" && RED_RUN.includes(r.conclusion))
    .map((r) => r.name);
  if (failing.length) return { state: "red", failing };
  if (
    runs.length &&
    runs.every(
      (r) => r.status === "completed" && GREEN_RUN.includes(r.conclusion),
    )
  )
    return { state: "green", failing: [] };
  return { state: null, failing: [] };
}

// A PR's failing checks, by name, from its `statusCheckRollup`.
const RED_CHECK = [
  "FAILURE",
  "TIMED_OUT",
  "CANCELLED",
  "ERROR",
  "ACTION_REQUIRED",
];
export function failingChecks(rollup) {
  return (rollup ?? [])
    .filter((c) => RED_CHECK.includes(c.conclusion ?? c.state))
    .map((c) => c.name ?? c.context);
}

// Main is red for the front: every check failing on it also fails on main's latest run.
export function failsOnMain(front, main) {
  return (
    front.length > 0 &&
    main?.state === "red" &&
    front.every((n) => main.failing.includes(n))
  );
}

// A check's return to the builder, counted in `count`. `e.repeat` says a finding from the check's
// last return is still there: the builder couldn't fix it. Back unfixed twice in a row, or past
// the check's budget, the item is held for the owner instead.
function sendBack(item, e, count, check) {
  const n = (item[count] ?? 0) + 1;
  const repeats = e.repeat ? (item.repeats ?? 0) + 1 : 0;
  const counted = { ...item, [count]: n, repeats };
  if (repeats >= LIMITS.repeats)
    return hold(
      counted,
      `stuck: the ${check} found the same thing ${repeats + 1} times in a row`,
      e.type,
      e.detail,
      { class: "factory" },
    );
  if (n > LIMITS[count])
    return hold(
      counted,
      `stuck: the ${check} sent it back ${n} times`,
      e.type,
      e.detail,
      { class: "factory" },
    );
  return move(item, "build", e.type, {
    [count]: n,
    repeats,
    verdict: null,
    detail: e.detail,
  });
}

// The events a session in an item's workspace may send, by its role (role(), from the station).
export const ROLE_EVENTS = {
  contract: [
    "contract-ok",
    "contract-drift",
    "needs-issue",
    "reroute",
    "blocked",
  ],
  designer: ["mockup-ready", "blocked"],
  builder: ["built", "blocked"],
  verifier: ["verify-pass", "verify-fail", "scenarios-wrong", "blocked"],
  design: ["design-pass", "design-fail", "blocked"],
  "ci-fixer": ["fixed", "main-red", "scenarios-wrong", "blocked"],
  // The repair of a factory hold (README.md, "Holds"): it clears the hold, reports that it
  // couldn't, or hands it to the owner as a question.
  repair: ["resolve", "repair-failed", "escalate"],
};

// What the item's station expects, for a refusal (#302): "at verify the factory expects
// verify-pass, verify-fail, scenarios-wrong or blocked", or "" at a station with no session.
export function expectedAt(item) {
  const events = ROLE_EVENTS[role(item)];
  if (!events) return "";
  const list =
    events.length > 1
      ? `${events.slice(0, -1).join(", ")} or ${events.at(-1)}`
      : events[0];
  return `at ${item.station} the factory expects ${list}`;
}

function expect(item, ...stations) {
  if (!stations.includes(item.station)) {
    const at = expectedAt(item);
    throw new TransitionError(
      `${item.id} is at ${item.station}, not ${stations.join(" or ")}${at ? `: ${at}` : ""}`,
    );
  }
}

function needSha(e) {
  if (!/^[0-9a-f]{7,40}$/.test(e.sha ?? ""))
    throw new TransitionError(`${e.type} needs a commit sha`);
}

// Whether a PR's body says it built only part of issue n: a line `Part of #n`.
export function partOf(body, issue) {
  return String(body ?? "")
    .split(/\r?\n/)
    .some((line) => {
      const m = /^\s*part of #(\d+)\b/i.exec(line);
      return !!m && Number(m[1]) === Number(issue);
    });
}

// The comment the engine closes an issue item's issue with, at its merge.
export function closeComment(item) {
  return `Built by #${item.issueClose?.pr ?? item.pr} (factory item ${item.id}).`;
}

export function newItem({
  id,
  kind,
  title,
  source,
  screens = false,
  builderModel = "opus",
  builderPinned = false,
  mockupAgreed = false,
  factory = "main",
  route = null,
}) {
  if (!id || !kind || !title)
    throw new TransitionError("an item needs an id, a kind and a title");
  return {
    id,
    kind, // "step" | "bug" | "change" | "factory"
    title,
    source: source ?? null, // e.g. { stage: 91, step: 2 } or { issue: 702 }
    screens,
    mockupAgreed, // true when the owner agreed a mockup at intake
    factory, // the factory it runs in (factories.mjs); an item without one is main's
    builderModel,
    // The item named its builder (--builder): the work's table doesn't change it (models.mjs).
    ...(builderPinned ? { builderPinned: true } : {}),
    urgent: false,
    station: "queued",
    waiting: null,
    bounces: 0,
    ciFixes: 0,
    branch: null,
    worktree: null,
    pr: null,
    verdict: null, // { sha, model, at }: what was verified
    reworks: null, // for a bug: the PR it repairs
    // `route`: why it went to its factory (factories.mjs `route`), e.g. "to fast: label small".
    history: [
      {
        at: at(),
        event: "queued",
        station: "queued",
        ...(route ? { detail: route } : {}),
      },
    ],
  };
}

// The verifier must be the other model from the builder (Fable checks Opus's work and the reverse).
export function verifierModel(item) {
  return item.builderModel === "fable" ? "opus" : "fable";
}

// One event, one transition. Events that need the owner leave the item `waiting` at its station.
// An event with a commit (other than the merge's) records it as the item's `head`, so a hold knows
// whether a new commit came since the last one.
// A transition that clears the verdict keeps its commit as `verified`: the last commit a verifier
// reviewed, so the engine can tell a build it already reviewed (README.md, "Verify").
export function apply(item, e) {
  const head =
    isSha(e.sha) && e.type !== "merged" && item.head !== e.sha
      ? { ...item, head: e.sha }
      : item;
  let next = answered(item, e, transition(head, e));
  // Waiting on main ends when the item leaves ci-fix.
  if (next.mainRed && next.station !== "ci-fix")
    next = { ...next, mainRed: null };
  return item.verdict?.sha && !next.verdict
    ? { ...next, verified: item.verdict.sha }
    : next;
}

// An event that ends a product hold (anything but `reclass`: resolve, the owner's choices, a
// gate's answer, drop) carries `answerMs` on its history entry: how long the owner took, from the
// hold's entry to it.
function answered(item, e, next) {
  const w = item.waiting;
  if (
    !w ||
    [
      "reclass",
      "spec-waits",
      "off-feed",
      "on-feed",
      "repair",
      "repair-failed",
      "escalate",
    ].includes(e.type) ||
    next.waiting === w
  )
    return next;
  if ((w.class ?? "product") !== "product") return next;
  const n = item.history?.length ?? 0;
  const entry = next.history?.[n];
  const held = [...(item.history ?? [])].reverse().find((h) => h.hold);
  const from = Date.parse(held?.at ?? w.since ?? "");
  const to = Date.parse(entry?.at ?? "");
  if (!entry || !Number.isFinite(from) || !Number.isFinite(to)) return next;
  const history = [...next.history];
  history[n] = { ...entry, answerMs: Math.max(0, to - from) };
  return { ...next, history };
}

// The event that last brought the item to verify (built, fixed, contract-ok, head-moved,
// ci-passed-unverified), or null. A hold and its resolve at verify don't count.
export function verifyEntry(item) {
  const h = item.history ?? [];
  for (let k = h.length - 1; k >= 0; k--) {
    if (h[k].station !== "verify") return null;
    if (k === 0 || h[k - 1].station !== "verify") return h[k].event;
  }
  return null;
}

// What follows a scenario run the engine made at verify (README.md, "Verify"):
// - "judge": it failed; a short session judges the failure (verify-fail or scenarios-wrong).
// - "pass": it passed, back from the contract (scenarios-wrong) with the build a verifier already
//   reviewed: verify-pass with no session.
// - "reverify": it passed on a new commit after a reviewed one (a CI fix): a cheap session reads
//   only the diff since the reviewed commit.
// - "review": it passed on a new build: the verifier reviews the diff against the item.
export function verifyMode(item, run) {
  if (!run.passed) return "judge";
  const entry = verifyEntry(item);
  // A verdict may name its commit short.
  const reviewed =
    !!item.verified &&
    (run.sha.startsWith(item.verified) || item.verified.startsWith(run.sha));
  if (entry === "contract-ok" && reviewed) return "pass";
  if (
    ["fixed", "head-moved", "ci-passed-unverified"].includes(entry) &&
    item.verified &&
    !reviewed
  )
    return "reverify";
  return "review";
}

function transition(item, e) {
  switch (e.type) {
    case "start":
      expect(item, "queued");
      return move(item, nextStation(item, "queued", e.stations), "start", {
        branch: e.branch ?? item.branch,
        worktree: e.worktree ?? item.worktree,
      });

    // The contract tags the work (`work`: { kind, size }), which picks each station's model
    // (models.mjs); the engine resolves the builder's when it applies the event.
    case "contract-ok": {
      expect(item, "contract");
      const work = e.work ? { work: { ...e.work } } : {};
      // Back from a scenarios-wrong: the build stands, so the fixed scenarios go straight to verify.
      if (item.contractReturn)
        return move(item, item.contractReturn, "contract-ok", {
          ...work,
          contractReturn: null,
          detail: e.detail,
        });
      return move(
        item,
        nextStation(item, "contract", e.stations),
        "contract-ok",
        {
          ...work,
          detail: e.detail,
        },
      );
    }

    // The verifier or the CI fixer found the hidden scenarios themselves wrong (they assert what
    // the examples never agreed, or don't typecheck): back to the contract with the finding. The
    // build is kept (its PR and branch), the verdict and the scenario run are not, and it doesn't
    // use up the verifier's returns; contract-ok then sends it straight back to verify.
    case "scenarios-wrong": {
      expect(item, "verify", "ci-fix");
      // Twice back to the contract already: the third goes to the coordinator, held as the
      // spec's, rather than round again (#301).
      const n = (item.scenariosWrong ?? 0) + 1;
      if (n > LIMITS.scenariosWrong)
        return hold(
          { ...item, scenariosWrong: n },
          `the hidden scenarios were found wrong ${n} times: the coordinator looks at the spec and the scenarios before the contract tries again`,
          "scenarios-wrong",
          e.detail,
          {
            class: "spec",
            prevent:
              "scenarios proven at contract-ok, and examples clear enough to write them right",
          },
        );
      return move(item, "contract", "scenarios-wrong", {
        contractReturn: "verify",
        scenariosWrong: n,
        verdict: null,
        scenarioRun: null,
        repeats: 0,
        detail: e.detail,
      });
    }

    case "mockup-ready":
      // The designer has options, a critique and a pick. For now the owner agrees every mockup.
      expect(item, "mockup");
      return hold(item, "agree the mockup", "mockup-ready", e.detail, {
        class: "product",
      });

    case "mockup-approve":
      expect(item, "mockup");
      return move(
        item,
        nextStation({ ...item, mockupAgreed: true }, "mockup", e.stations),
        "mockup-approve",
        {
          mockupAgreed: true,
          detail: e.detail,
        },
      );

    case "mockup-change":
      // The owner changed the design: recorded as design rework, which feeds the rubric.
      expect(item, "mockup");
      return move(item, "mockup", "mockup-change", {
        designRework: (item.designRework ?? 0) + 1,
        detail: e.detail,
        news: true,
      });

    // The spec and the code (or the spec and itself) disagree: a spec defect, which the
    // coordinator settles, then sends `resolve --detail`.
    case "contract-drift":
      expect(item, "contract");
      return hold(
        item,
        `spec drift: ${e.detail ?? "see the contract session"}`,
        "contract-drift",
        undefined,
        { class: "spec", prevent: e.prevent },
      );

    case "built":
      expect(item, "build", "ci-fix");
      return move(item, nextStation(item, "build", e.stations), "built", {
        pr: e.pr ?? item.pr,
        detail: e.sha,
      });

    case "verify-pass": {
      expect(item, "verify");
      needSha(e);
      const verdict = {
        sha: e.sha,
        model: e.model ?? verifierModel(item),
        at: at(),
      };
      return toCi(
        move(item, nextStation(item, "verify", e.stations), "verify-pass", {
          verdict,
          repeats: 0,
          detail: e.sha,
        }),
      );
    }

    case "verify-fail":
      expect(item, "verify");
      return sendBack(item, e, "bounces", "verifier");

    case "design-pass": {
      expect(item, "design");
      const to = nextStation(item, "design", e.stations);
      // A factory without the owner's walkthrough goes straight on.
      if (to !== "walkthrough")
        return move(item, to, "design-pass", { repeats: 0, detail: e.detail });
      return hold(
        move(item, "walkthrough", "design-pass", { repeats: 0 }),
        "watch the walkthrough",
        "walkthrough-ready",
        e.detail,
        { class: "product" },
      );
    }

    // The design check has its own budget: the verifier's returns don't use it up.
    case "design-fail":
      expect(item, "design");
      return sendBack(item, e, "designBounces", "design check");

    case "walkthrough-approve":
      expect(item, "walkthrough");
      return toCi(
        move(
          item,
          nextStation(item, "walkthrough", e.stations),
          "walkthrough-approve",
        ),
      );

    case "walkthrough-comment":
      // The owner asked for a change: that is rework, and the item goes back to the builder.
      expect(item, "walkthrough");
      return move(item, "build", "walkthrough-comment", {
        verdict: null,
        ownerRework: (item.ownerRework ?? 0) + 1,
        detail: e.detail,
        news: true,
      });

    case "ci-passed":
      expect(item, "ci");
      needSha(e);
      if (!item.verdict || item.verdict.sha !== e.sha)
        // CI passed on a commit the verifier never saw: verify that commit first.
        return move(item, "verify", "ci-passed-unverified", {
          verdict: null,
          ciRounds: 0,
          detail: e.sha,
        });
      return move(item, nextStation(item, "ci", e.stations), "ci-passed", {
        ciRounds: 0,
        detail: e.sha,
      });

    // The merge queue brought the front up to main (cmd-heartbeat.mjs, reconcile): it merged
    // origin/<main> into the branch and pushed it. The verdict carries to that commit, so the
    // queue's own merge of main isn't a new commit to verify; `from` is the commit before it.
    case "brought-up": {
      expect(item, "ci");
      needSha(e);
      if (!item.verdict) throw new TransitionError(`${item.id} has no verdict`);
      return {
        ...item,
        verdict: { ...item.verdict, sha: e.sha, from: item.verdict.sha },
        queue: { ...(item.queue ?? {}), main: e.main ?? null },
        history: log(
          item,
          "brought-up",
          e.detail ?? `brought up to ${e.main ?? "main"}`,
        ),
      };
    }

    // The CI fixer found the item's failures on main's latest run too: main is red, not the item.
    // It waits at ci-fix without a hold (nothing for the owner); the heartbeat sends `main-green`
    // once main's latest run is green, and relaunches the fixer.
    case "main-red":
      expect(item, "ci-fix");
      return {
        ...item,
        mainRed: { since: at(), detail: e.detail ?? null },
        history: log(item, "main-red", e.detail),
      };

    case "main-green":
      expect(item, "ci-fix");
      if (!item.mainRed)
        throw new TransitionError(`${item.id} isn't waiting on main`);
      return {
        ...item,
        mainRed: null,
        history: log(item, "main-green", e.detail ?? "main's CI is green"),
      };

    // A CI failure starts a fix round. `ciRounds` counts the rounds since CI last passed
    // (`ciFixes`, all of them, for the retro); past the limit (`e.fixRounds`, the config's
    // `ci.fixRounds`) no third fixer starts: the coordinator looks.
    case "ci-failed": {
      expect(item, "ci");
      const limit = Number.isInteger(e.fixRounds)
        ? e.fixRounds
        : LIMITS.ciFixes;
      const ciFixes = (item.ciFixes ?? 0) + 1;
      const ciRounds = (item.ciRounds ?? item.ciFixes ?? 0) + 1;
      if (ciRounds > limit)
        return hold(
          { ...item, ciFixes, ciRounds },
          `stuck: CI failed after ${limit} fix round${limit === 1 ? "" : "s"}`,
          "ci-failed",
          e.detail,
          {
            class: "factory",
            prevent: "a build that runs the project's CI checks before built",
          },
        );
      return move(item, "ci-fix", "ci-failed", {
        queue: null,
        ciFixes,
        ciRounds,
        detail: e.detail,
      });
    }

    // The PR conflicts with main, so GitHub runs no CI on it: the CI fixer merges main and
    // resolves it. Not a CI failure (main moved), so it has its own count: the conflicts in a row
    // that no merge of main has resolved (issue #112). A `fixed` that merged main starts it again,
    // so a busy main doesn't hold an item whose every conflict was resolved. `conflictSha` is the
    // PR's head at the conflict, from which the merge is looked for.
    case "conflict": {
      expect(item, "ci", "merge");
      const conflicts = (item.conflicts ?? 0) + 1;
      const conflictSha = e.sha ?? item.conflictSha ?? null;
      if (conflicts > LIMITS.conflicts)
        return hold(
          { ...item, conflicts, conflictSha },
          `stuck: the PR conflicted with main ${LIMITS.conflicts} times`,
          "conflict",
          e.detail,
          { class: "factory" },
        );
      return move(item, "ci-fix", "conflict", {
        conflicts,
        conflictSha,
        detail: e.detail,
      });
    }

    // No check has started on the PR for a long time (a workflow that never triggered, say):
    // the owner looks, since no session can make GitHub run CI.
    case "ci-silent":
      expect(item, "ci");
      return hold(item, "no CI has run on the PR", "ci-silent", e.detail, {
        class: "factory",
      });

    case "fixed":
      // A CI fix is a new commit after the verdict, so it is verified again.
      expect(item, "ci-fix");
      // A re-run with no new commit keeps the verdict: the commit is the one verified.
      if (e.sha && item.verdict?.sha === e.sha)
        return toCi(
          move(item, "ci", "fixed", {
            detail: `a re-run of ${e.sha}, no new commit`,
          }),
        );
      return move(item, "verify", "fixed", {
        verdict: null,
        detail: e.sha,
        ...(e.mergedMain ? { conflicts: 0, conflictSha: null } : {}),
      });

    // A factory hold's retry or the design check's launch brought the branch up to main
    // (up-to-main.mjs): origin/<main> merged in and pushed. A history entry only: the new head is
    // a commit like any other (head-moved sends a verified item back to verify).
    case "up-to-main":
      return { ...item, history: log(item, "up-to-main", e.detail) };

    // That bring-up conflicted: the merge was aborted, and the item is held for the coordinator
    // (a factory hold with no fix issue), naming the files; no session starts.
    case "up-to-main-conflict":
      if (FINISHED.includes(item.station))
        throw new TransitionError(`${item.id} is ${item.station}`);
      return hold(
        { ...item, waiting: null },
        e.reason ??
          `factory problem: the branch conflicts with main in ${(e.files ?? []).join(", ")}`,
        "up-to-main-conflict",
        e.detail,
        {
          class: "factory",
          prevent:
            "a branch kept up to main while it waited, or main's fix made where it doesn't touch the item's files",
        },
      );

    case "head-moved":
      // Reconcile saw a new commit on the PR that the verdict doesn't cover.
      if (!item.verdict || item.verdict.sha === e.sha) return item;
      // GitHub still reports the commit before the queue's bring-up: not a new commit.
      if (item.verdict.from && item.verdict.from === e.sha) return item;
      if (!["ci", "merge", "design", "walkthrough"].includes(item.station))
        return item;
      return move(item, "verify", "head-moved", {
        verdict: null,
        detail: e.sha,
      });

    // Merged. A project with a deploy (its config's `deploy`) holds it at deployable until the
    // owner's Deploy has shipped it; without one, it is done.
    // An issue item's issue closes at its merge (README.md, "Issues close at the merge"): the
    // close is left pending on the item for the heartbeat to make, and retried until it is made.
    // A PR whose body says `Part of #n` built only part of it: the issue stays open.
    // An item that had trouble (`troubles`) goes to the retro first: it isn't done until its
    // retro is recorded (`retro-recorded`, README.md "Retros").
    case "merged": {
      expect(item, "merge", "ci");
      const after = troubles(item).length
        ? "retro"
        : e.deploy
          ? "deployable"
          : "done";
      const merged = move(item, after, "merged", {
        detail: e.sha,
      });
      const issue = Number(item.source?.issue);
      if (!(issue > 0) || item.issueClose) return merged;
      if (partOf(e.body, issue))
        return {
          ...merged,
          history: log(
            merged,
            "issue-left-open",
            `issue #${issue} left open: part of it`,
          ),
        };
      return { ...merged, issueClose: { issue, pr: item.pr, pending: true } };
    }

    // The heartbeat closed the item's issue (or found it already closed): the close is made.
    case "issue-closed":
      if (!item.issueClose?.pending)
        throw new TransitionError(`${item.id} has no issue close pending`);
      return {
        ...item,
        issueClose: { ...item.issueClose, pending: false },
        history: log(item, "issue-closed", e.detail),
      };

    // The owner's Deploy shipped main with this item in it. A failed deploy is no event: the item
    // stays at deployable for the next one.
    case "deployed":
      expect(item, "deployable");
      return move(item, "done", "deployed", { detail: e.sha });

    // The retro is recorded (`factory retro`), and its fix issue, when it filed one, is on the
    // line: the item is done, or waits for the owner's Deploy when the config has one.
    case "retro-recorded":
      expect(item, "retro");
      return move(item, e.deploy ? "deployable" : "done", "retro-recorded", {
        detail: e.detail,
      });

    case "blocked": {
      // A finished item has no session left to hold (issue #300: refused before any fix issue
      // is filed for it).
      if (FINISHED.includes(item.station))
        throw new TransitionError(`${item.id} is ${item.station}`);
      // A session that can't finish its station says why, and what kind of hold it is: the
      // factory's fault (it waits on the factory-fix issues in `issues`), a spec defect (it waits
      // on the coordinator), or a product choice (the owner decides).
      // A hold whose cause is main (its CI red) is the factory's, for the coordinator.
      const cls = item.mainRed ? (classOf(e), "factory") : classOf(e);
      const issues =
        cls === "factory"
          ? [...new Set((e.issues ?? []).map(Number).filter((n) => n > 0))]
          : [];
      const what = e.summary ?? e.detail ?? "see the session";
      const reason =
        cls === "factory"
          ? `factory problem: ${what}${issues.length ? ` (${issues.map((n) => `#${n}`).join(", ")})` : ""}`
          : cls === "spec"
            ? `spec defect: ${what}`
            : `blocked: ${e.detail ?? what}`;
      return hold(item, reason, "blocked", e.detail, {
        class: cls,
        prevent: e.prevent,
        issues,
      });
    }

    // Another open PR deletes or moves a file the item changes (open-prs.mjs, checked when
    // `built` or `fixed` brings it to verify): held for the owner before the verifier starts,
    // to wait for that PR, rebase onto it, or drop the item. `resolve` launches the verifier.
    case "open-pr-overlap":
      expect(item, "verify");
      return hold(item, e.reason, "open-pr-overlap", e.detail, {
        class: "product",
      });

    // The coordinator classes a hold again (a "factory" hold that is really the owner's choice).
    case "reclass": {
      if (!item.waiting) throw new TransitionError(`${item.id} is not waiting`);
      const cls = classOf(e);
      return {
        ...item,
        waiting: { ...item.waiting, class: cls },
        history: log(item, "reclass", e.detail, item.station, { class: cls }),
      };
    }

    // The item has cost more than its budget (factory.mjs, budgetHold): held for the coordinator
    // as a factory problem, never relaunched by itself. Resolving it lets the item carry on to
    // the next multiple of the budget (budgetHolds counts the holds).
    case "over-budget":
      if (item.waiting || FINISHED.includes(item.station))
        throw new TransitionError(
          `${item.id} is ${item.waiting ? "already held" : "finished"}`,
        );
      return hold(
        { ...item, budgetHolds: (item.budgetHolds ?? 0) + 1 },
        e.reason,
        "over-budget",
        e.detail,
        {
          class: "factory",
          prevent:
            "a smaller item, or a builder that explores through a subagent and reads by line range",
        },
      );

    case "resolve": {
      // Whatever held the item was dealt with; it carries on at its station. Something new came
      // with it when it has words (`detail`, or from a gate, `answered`: the owner's own note) or
      // the factory fix it waited on merged (`fix`). A hold that repeats the one before it can't
      // be retried bare: it would fail the same way again.
      if (!item.waiting) throw new TransitionError(`${item.id} is not waiting`);
      const news = !!(e.fix || (e.answered ?? !!e.detail));
      if (item.waiting.repeat && !news)
        throw new TransitionError(
          `${item.id} is held the same way as last time, with nothing new since (no new commit, no merged fix, no answer): resolve it with --detail saying what changed, or deal with what holds it`,
        );
      // A hold for CI's fix rounds, resolved, allows another set of rounds.
      const rounds = /^stuck: CI failed after/.test(item.waiting.reason ?? "")
        ? { ciRounds: 0 }
        : {};
      return {
        ...item,
        ...rounds,
        waiting: null,
        history: log(item, "resolve", e.detail, item.station, {
          ...(news ? { news: true } : {}),
          ...(e.by ? { by: e.by } : {}),
        }),
      };
    }

    // A repair session starts on a factory hold (cmd-heartbeat.mjs, repairHolds): the item stays
    // held; while the repair is open its workspace is the repair's (role()).
    case "repair": {
      if (item.waiting?.class !== "factory")
        throw new TransitionError(
          `${item.id} is not held as a factory problem`,
        );
      const r = repairState(item);
      if (r.open)
        throw new TransitionError(`${item.id}'s repair is already open`);
      return {
        ...item,
        history: log(item, "repair", e.detail, item.station, {
          try: r.count + 1,
        }),
      };
    }

    // The repair couldn't clear the hold: it stays (a factory problem), with the repair's report.
    // The next beat launches the second repair; after two, the engine escalates (`escalate`).
    case "repair-failed": {
      if (!item.waiting) throw new TransitionError(`${item.id} is not waiting`);
      if (!repairState(item).open)
        throw new TransitionError(`${item.id} has no open repair`);
      return {
        ...item,
        history: log(
          item,
          "repair-failed",
          e.detail || "no report",
          item.station,
          e.by ? { by: e.by } : {},
        ),
      };
    }

    // A factory hold that is really the owner's question: reclassed product (the owner's gate
    // opens), with the question, from the repair or from the engine after two failed repairs.
    case "escalate": {
      if (!item.waiting) throw new TransitionError(`${item.id} is not waiting`);
      return {
        ...item,
        waiting: { ...item.waiting, class: "product" },
        history: log(item, "escalate", e.detail, item.station, {
          class: "product",
          ...(e.by ? { by: e.by } : {}),
        }),
      };
    }

    // The owner's choices on an item held for them (decisionOptions lists which apply).
    case "owner-send-back":
      // Back to the builder with the last finding and the owner's note. The owner chose it, so it
      // is counted on its own and doesn't use up the verifier's or the design check's returns.
      if (!item.waiting)
        throw new TransitionError(`${item.id} is not waiting for the owner`);
      if (["queued", "contract", "mockup", ...FINISHED].includes(item.station))
        throw new TransitionError(
          `${item.id} at ${item.station} has nothing built to send back`,
        );
      return move(item, "build", "owner-send-back", {
        ownerSendBacks: (item.ownerSendBacks ?? 0) + 1,
        verdict: null,
        detail: e.detail,
        news: true,
      });

    case "owner-pass-design":
      // The owner overrules the design check's finding: on to the walkthrough, where they watch it.
      expect(item, "design");
      if (!item.waiting)
        throw new TransitionError(`${item.id} is not waiting for the owner`);
      return hold(
        move(item, "walkthrough", "owner-pass-design", {
          detail: e.detail,
          news: true,
        }),
        "watch the walkthrough",
        "walkthrough-ready",
        undefined,
        { class: "product" },
      );

    case "drop":
      return move(item, "dropped", "drop", { detail: e.detail });

    // The issue's `factory` label was taken off (issue #193): the item stays at its station, with
    // its branch, workspace and PR, and is held until the label is back (`on-feed`) or it is
    // dropped. Recorded once: an item already held so is left as it is. A hold it had before is
    // kept under the off-feed one and comes back with on-feed. Neither event is a trouble or a
    // return (troubles counts neither).
    case "off-feed": {
      // At retro the item is past its merge and its issue closed: the feed no longer applies.
      if (FINISHED.includes(item.station) || item.station === "retro")
        throw new TransitionError(`${item.id} is ${item.station}`);
      if (isOffFeed(item)) return item;
      const held = hold(item, OFF_FEED, "off-feed", e.detail, {
        class: "spec",
      });
      return item.waiting
        ? { ...held, waiting: { ...held.waiting, before: item.waiting } }
        : held;
    }

    // The label is back: the off-feed hold ends and the station carries on (its session is
    // launched again by whoever applied it).
    case "on-feed":
      if (!isOffFeed(item))
        throw new TransitionError(`${item.id} is not taken off the feed`);
      return {
        ...item,
        waiting: item.waiting.before ?? null,
        history: log(item, "on-feed", e.detail, item.station),
      };

    // A stage step whose spec now needs a step not yet built (issue #43): back to queued (or kept
    // there) with no hold, so it neither asks the owner nor takes a place on the line; the plan
    // says what it waits on, and feed starts it once that is built. Only before anything is
    // built for it: at the contract with no PR, or queued.
    case "spec-waits":
      if (!["queued", "contract"].includes(item.station) || item.pr)
        throw new TransitionError(
          `${item.id} is at ${item.station}${item.pr ? ` with PR #${item.pr}` : ""}: only a queued item, or one at the contract with no PR, goes back to wait`,
        );
      return move(item, "queued", "spec-waits", { detail: e.detail });

    // The contract finds the item can't be specified until another issue is built (issue #70):
    // the engine has linked it as blocked by that issue on GitHub. It goes back to queued, with
    // no hold and no retro (it isn't finished), and its workspace is cleaned up; feed starts it
    // again once the blocker closes. Only before anything is built: at the contract, with no PR.
    case "needs-issue":
      if (item.station !== "contract" || item.pr)
        throw new TransitionError(
          `${item.id} is at ${item.station}${item.pr ? ` with PR #${item.pr}` : ""}: only an item at the contract with no PR goes back to wait on an issue`,
        );
      if (item.source?.issue === undefined)
        throw new TransitionError(
          `${item.id} isn't from an issue: only an issue can be linked as blocked by another`,
        );
      return move(item, "queued", "needs-issue", {
        detail: e.detail,
        verdict: null,
      });

    // The contract finds the item isn't its factory's (issue #173): back to queued in the
    // project's default factory (`e.to`), with no hold, its workspace cleaned up as after
    // needs-issue; the feed starts it again at its new factory's first station. Only before
    // anything is built: at the contract, with no PR.
    case "reroute": {
      if (item.station !== "contract" || item.pr)
        throw new TransitionError(
          `${item.id} is at ${item.station}: only an item at the contract with no PR is sent back to be routed`,
        );
      if (!e.detail)
        throw new TransitionError(
          "reroute needs --detail: why the item isn't this factory's",
        );
      const from = item.factory ?? "main";
      return move(item, "queued", "reroute", {
        detail: `back from ${from}: ${e.detail}`,
        factory: e.to ?? "main",
        verdict: null,
      });
    }

    // Feed refused a queued item on beat after beat (an issue start refuses at intake): the
    // doctor holds it for the coordinator, with the refusal, so it stops being tried blind and
    // shows as waiting (issue #300). `resolve` puts it back on the line.
    case "feed-refused":
      expect(item, "queued");
      if (item.waiting) throw new TransitionError(`${item.id} is already held`);
      return hold(
        item,
        `feed refuses it: ${e.detail}`,
        "feed-refused",
        e.detail,
        {
          class: "spec",
          prevent:
            "an issue written to the intake's rules before it is labelled for the line",
        },
      );

    // The owner moves a queued item to another factory (`factory move <id> <factory>`).
    case "move": {
      if (item.station !== "queued")
        throw new TransitionError(
          `${item.id} is at ${item.station}; only a queued item moves`,
        );
      const from = item.factory ?? "main";
      return {
        ...item,
        factory: e.to,
        history: log(item, "move", `from ${from} to ${e.to}`, "queued"),
      };
    }

    default:
      throw new TransitionError(`unknown event ${e.type}`);
  }
}

// Which item goes next: bugs, then factory fixes from a retro, then items marked urgent, then
// stages in the owner's ranking (unranked stages after, by number), then step number. A step
// another stage waits on (`pulls`, from plan.mjs) takes that stage's rank and goes before its
// own steps. Items that tie on all that and came from issues go oldest issue (lowest number)
// first, whatever order they came in (`gh issue list` gives newest first), so a filed fix is
// never passed over by newer ones, unless one frees more waiting issues (`unblocks`, by issue
// number, from blockers.mjs: the waiting issues its blocked-by links hold back, through chains),
// which goes first. Items without an issue number (private briefs, steps) keep their places among
// them.
export function order(items, ranking = [], pulls = {}, unblocks = {}) {
  // A step pulled for an issue (its pull is "#<n>", plan.mjs) goes before every ranked stage.
  const pos = (stage) =>
    stage === undefined
      ? 0
      : typeof stage === "string"
        ? -1
        : ranking.includes(stage)
          ? ranking.indexOf(stage)
          : 1000 + stage;
  const rank = (i) => {
    const kind = { bug: 0, factory: 1 }[i.kind] ?? 2;
    const urgent = i.urgent ? 0 : 1;
    const stage = i.source?.stage;
    const pulledFor =
      stage === undefined ? undefined : pulls[`${stage}.${i.source.step}`];
    const r =
      pulledFor === undefined
        ? pos(stage)
        : Math.min(pos(stage), pos(pulledFor));
    return [
      kind,
      urgent,
      r,
      pulledFor === undefined ? 1 : 0,
      i.source?.step ?? 0,
      // An issue whose GitHub links hold others back goes first: the more it frees, the sooner
      // (blockers.mjs, issue #70).
      -(unblocks[i.source?.issue] ?? 0),
    ];
  };
  const cmp = (ra, rb) => {
    for (let k = 0; k < ra.length; k++)
      if (ra[k] !== rb[k]) return ra[k] - rb[k];
    return 0;
  };
  const sorted = [...items]
    .map((item) => ({ item, r: rank(item) }))
    .sort((a, b) => cmp(a.r, b.r));
  // Within each run of ties, the issue items are put in issue order in the places issue items
  // held; the rest (private briefs, steps) keep their places. A pairwise tiebreak can't do this:
  // it would not be transitive once an issue-less item sits between two issue items.
  for (let start = 0; start < sorted.length;) {
    let end = start + 1;
    while (end < sorted.length && cmp(sorted[start].r, sorted[end].r) === 0)
      end++;
    const slots = [];
    for (let k = start; k < end; k++)
      if (sorted[k].item.source?.issue !== undefined) slots.push(k);
    const byIssue = slots
      .map((k) => sorted[k])
      .sort((a, b) => a.item.source.issue - b.item.source.issue);
    slots.forEach((k, n) => (sorted[k] = byIssue[n]));
    start = end;
  }
  return sorted.map((x) => x.item);
}

// What a session in an item's workspace may do, from the item's station. Only the contract
// session writes scenarios; no session may read them after that (the scenario runner is a script).
const ROLES = {
  contract: "contract",
  mockup: "designer",
  build: "builder",
  verify: "verifier",
  design: "design",
  "ci-fix": "ci-fixer",
  retro: "retro",
};
export function role(item) {
  if (!item) return null;
  if (item.waiting && repairState(item).open) return "repair";
  return ROLES[item.station] ?? "idle";
}

// The repairs of an item's factory holds (README.md, "Holds"), read from its history: `count`,
// every repair launched on the item; `open`, the one launched and not yet reported (resolve,
// repair-failed or escalate), { at, try, station }, or null; `failed`, the reports of the
// repairs that failed on the item's current hold; `escalated`, whether that hold was escalated.
// A new hold starts its failures afresh, and a move ends an open repair.
const REPORTS = ["resolve", "repair-failed", "escalate"];
export function repairState(item) {
  let count = 0;
  let open = null;
  let failed = [];
  let escalated = false;
  for (const h of item?.history ?? []) {
    if (h.hold) {
      failed = [];
      escalated = false;
    }
    if (h.event === "repair") {
      count++;
      open = { at: h.at, try: h.try ?? count, station: h.station };
      continue;
    }
    if (h.event === "repair-failed") failed.push(h.detail ?? "no report");
    if (h.event === "escalate") escalated = true;
    if (
      open &&
      (REPORTS.includes(h.event) || h.hold || h.station !== open.station)
    )
      open = null;
  }
  return { count, open, failed, escalated };
}

// Each role's station: the verifier's is verify.
export const STATION_OF = Object.fromEntries(
  Object.entries(ROLES).map(([station, r]) => [r, station]),
);

// What went wrong on an item, for the quick retro after it finishes. A clean item gives [].
export function troubles(item) {
  const seen = (type) => item.history.filter((h) => h.event === type).length;
  return [
    item.bounces
      ? `${item.bounces} verifier bounce${item.bounces > 1 ? "s" : ""}`
      : "",
    item.ciFixes ? `${item.ciFixes} CI fix${item.ciFixes > 1 ? "es" : ""}` : "",
    item.ownerRework
      ? `the owner asked for changes ${item.ownerRework} time(s)`
      : "",
    item.designBounces
      ? `the design check sent it back ${item.designBounces} time(s)`
      : "",
    item.designRework
      ? `the owner changed the mockup ${item.designRework} time(s)`
      : "",
    item.ownerSendBacks
      ? `the owner sent it back ${item.ownerSendBacks} time(s)`
      : "",
    item.scenariosWrong
      ? `the hidden scenarios were wrong ${item.scenariosWrong} time(s)`
      : "",
    item.budgetHolds
      ? `it went over its budget ${item.budgetHolds} time(s)`
      : "",
    seen("blocked") ? `a session was blocked ${seen("blocked")} time(s)` : "",
    seen("contract-drift") ? "the contract drifted from the spec" : "",
    // An item dropped before it started (its issue closed while it was queued) cost nothing, so
    // the drop alone is no trouble (issue #115).
    item.station === "dropped" && seen("start") ? "the item was dropped" : "",
  ].filter(Boolean);
}

// The events a session must explain to the owner in one plain sentence (`--summary`): the item
// went back, or stopped. The detail stays for the agents.
export const NEEDS_SUMMARY = ["verify-fail", "design-fail", "blocked"];

// Facts about the event just logged (its summary for the owner; a factory problem and its issue),
// added to the item's last history entry.
export function noteLast(item, facts) {
  const kept = Object.fromEntries(
    Object.entries(facts).filter(([, v]) => v != null && v !== ""),
  );
  if (!Object.keys(kept).length || !item.history?.length) return item;
  return {
    ...item,
    history: [
      ...item.history.slice(0, -1),
      { ...item.history.at(-1), ...kept },
    ],
  };
}

// Each decision option's event in the machine.
export const DECISION_EVENTS = {
  "send-back": "owner-send-back",
  "pass-design": "owner-pass-design",
  retry: "resolve",
  "to-coordinator": "reclass",
  drop: "drop",
};

// The class an option's event sets: handing a hold to the coordinator makes it a spec defect.
export const DECISION_CLASSES = { "to-coordinator": "spec" };

// The choices an item held for the owner offers when no walkthrough or mockup gate covers it
// (kim shows them as a decision gate), each with its event in DECISION_EVENTS: retry is `resolve`
// with the owner's note, send-back returns it to the builder, pass-design overrules the design
// check, drop ends it.
// Only a product hold is the owner's to decide (a hold from before holds were classed is taken as
// one): a factory fault waits on its fix and a spec defect on the coordinator. A hold that repeats
// the one before it offers no retry, since nothing new would come with it, but to-coordinator
// (reclass as spec), so a product hold always has two choices and opens its gate.
export function decisionOptions(item) {
  if (!item.waiting || ["walkthrough", "mockup"].includes(item.station))
    return [];
  if ((item.waiting.class ?? "product") !== "product") return [];
  const stuck = /^stuck/.test(item.waiting.reason);
  const options = [];
  // Past the builder: what it built can go back to it.
  if (["verify", "design", "ci", "ci-fix", "merge"].includes(item.station))
    options.push({
      id: "send-back",
      label: "Send it back to the builder",
      detail:
        "With the last finding and your note. It doesn't count against the limit.",
      primary: stuck || !!item.waiting.repeat,
      needsComment: false,
    });
  if (item.station === "design")
    options.push({
      id: "pass-design",
      label: "Pass the design check",
      detail:
        "The finding is wrong or not worth fixing: on to the walkthrough.",
      primary: false,
      needsComment: true,
    });
  if (!item.waiting.repeat)
    options.push({
      id: "retry",
      label: stuck ? "Try this station again" : "Carry on",
      detail: stuck
        ? "A fresh session at this station, with your note."
        : "You've dealt with what held it: the station's session runs again, with your note.",
      primary: !stuck,
      needsComment: stuck,
    });
  // In its place, a repeat can go to the coordinator: held the same way twice, something in the
  // spec or the way the item is asked for may need changing. So the owner always has a choice
  // beyond dropping it, even before anything is built to send back.
  else
    options.push({
      id: "to-coordinator",
      label: "Hand it to the coordinator",
      detail:
        "It was held the same way twice. The coordinator works out what has to change, then carries it on.",
      primary: !options.some((o) => o.primary),
      needsComment: false,
    });
  options.push({
    id: "drop",
    label: "Drop it",
    detail: "End the item. Its workspace is removed and the retro runs.",
    primary: false,
    needsComment: true,
  });
  return options;
}

// The blast radius of a hold: what waits behind the held item. Other open items held on one of the
// same factory-fix issues, and stage steps not yet built whose Needs name the held step (one by
// one, or its whole stage). Each as `{ kind: "item" | "step", id, title }`; the rest of the line
// keeps moving. `stages` is the plan's (`stages.read`): `{ stage, name, steps: [{ id, text,
// state, needs: [{ stage, step, raw }] }] }`.
export function waitingBehind(item, items = [], stages = []) {
  if (!item?.waiting) return [];
  const issues = new Set(item.waiting.issues ?? []);
  const held = items
    .filter(
      (i) =>
        i.id !== item.id &&
        i.waiting &&
        !["done", "dropped"].includes(i.station) &&
        (i.waiting.issues ?? []).some((n) => issues.has(n)),
    )
    .map((i) => ({ kind: "item", id: i.id, title: i.title ?? i.id }));
  const src = item.source ?? {};
  const steps = [];
  if (src.stage !== undefined && src.step !== undefined)
    for (const st of stages)
      for (const x of st.steps ?? []) {
        if (["built", "superseded"].includes(x.state)) continue;
        if (st.stage === src.stage && String(x.id) === String(src.step))
          continue;
        const needs = (x.needs ?? []).some((n) =>
          n.stage === undefined
            ? new RegExp(`\\bstage ${src.stage}\\b`, "i").test(n.raw ?? "")
            : Number(n.stage) === Number(src.stage) &&
              (n.step === undefined || String(n.step) === String(src.step)),
        );
        if (needs)
          steps.push({
            kind: "step",
            id: `${st.stage}.${x.id}`,
            title: `Stage ${st.stage}, step ${x.id}${x.text ? `: ${String(x.text).split(/(?<=[.:;])\s/)[0]}` : ""}`,
          });
      }
  return [...held, ...steps];
}

// A thing behind a hold in words: "i9: Its title" or "Stage 91, step 3: Its title".
export const behindLine = (b) =>
  b.kind === "item" ? `${b.id}: ${b.title}` : b.title;
