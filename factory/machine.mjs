// The factory's state machine (README.md, "Control is code"). Pure: given an item and
// an event, it returns the next item or throws. Nothing here touches the disk, git, GitHub or Orca,
// so every rule (bounce and fix limits, verdicts tied to a commit, where the owner is needed) is
// tested directly in machine.test.mjs.

// The checks' returns are many (the owner's budget, 2026-12-04), since each return is a fix; what
// can't be fixed is caught by `repeat` instead (a check's finding back unfixed, twice in a row).
export const LIMITS = {
  bounces: 10,
  designBounces: 10,
  ciFixes: 3,
  conflicts: 3,
  repeats: 2,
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
  "deployable", // merged, waiting for the owner's Deploy (only when the config has `deploy`)
  "done",
  "dropped",
];

// Where an item's work is over: merged (waiting to deploy, or done) or dropped. Its workspace is
// cleaned up, its quick retro runs, and it no longer takes a place on the line.
export const FINISHED = ["deployable", "done", "dropped"];

const at = () => new Date().toISOString();

// Each entry names the station the item was at after it, for the floor's history in kim.
function log(item, event, detail, station = item.station) {
  return [
    ...(item.history ?? []),
    { at: at(), event, station, ...(detail ? { detail } : {}) },
  ];
}

function move(item, station, event, extra = {}) {
  const { detail, ...fields } = extra;
  return {
    ...item,
    ...fields,
    station,
    waiting: null,
    history: log(item, event, detail, station),
  };
}

function hold(item, reason, event, detail) {
  return {
    ...item,
    waiting: { reason, since: at() },
    history: log(item, event, detail),
  };
}

export class TransitionError extends Error {}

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
    );
  if (n > LIMITS[count])
    return hold(
      counted,
      `stuck: the ${check} sent it back ${n} times`,
      e.type,
      e.detail,
    );
  return move(item, "build", e.type, {
    [count]: n,
    repeats,
    verdict: null,
    detail: e.detail,
  });
}

function expect(item, ...stations) {
  if (!stations.includes(item.station))
    throw new TransitionError(
      `${item.id} is at ${item.station}, not ${stations.join(" or ")}`,
    );
}

function needSha(e) {
  if (!/^[0-9a-f]{7,40}$/.test(e.sha ?? ""))
    throw new TransitionError(`${e.type} needs a commit sha`);
}

export function newItem({
  id,
  kind,
  title,
  source,
  screens = false,
  builderModel = "opus",
  mockupAgreed = false,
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
    builderModel,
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
    history: [{ at: at(), event: "queued", station: "queued" }],
  };
}

// The verifier must be the other model from the builder (Fable checks Opus's work and the reverse).
export function verifierModel(item) {
  return item.builderModel === "fable" ? "opus" : "fable";
}

// One event, one transition. Events that need the owner leave the item `waiting` at its station.
export function apply(item, e) {
  switch (e.type) {
    case "start":
      expect(item, "queued");
      return move(item, "contract", "start", {
        branch: e.branch ?? item.branch,
        worktree: e.worktree ?? item.worktree,
      });

    case "contract-ok":
      expect(item, "contract");
      // Back from a scenarios-wrong: the build stands, so the fixed scenarios go straight to verify.
      if (item.contractReturn)
        return move(item, item.contractReturn, "contract-ok", {
          contractReturn: null,
          detail: e.detail,
        });
      return move(
        item,
        item.screens && !item.mockupAgreed ? "mockup" : "build",
        "contract-ok",
        {
          detail: e.detail,
        },
      );

    // The verifier or the CI fixer found the hidden scenarios themselves wrong (they assert what
    // the examples never agreed, or don't typecheck): back to the contract with the finding. The
    // build is kept (its PR and branch), the verdict and the scenario run are not, and it doesn't
    // use up the verifier's returns; contract-ok then sends it straight back to verify.
    case "scenarios-wrong":
      expect(item, "verify", "ci-fix");
      return move(item, "contract", "scenarios-wrong", {
        contractReturn: "verify",
        scenariosWrong: (item.scenariosWrong ?? 0) + 1,
        verdict: null,
        scenarioRun: null,
        repeats: 0,
        detail: e.detail,
      });

    case "mockup-ready":
      // The designer has options, a critique and a pick. For now the owner agrees every mockup.
      expect(item, "mockup");
      return hold(item, "agree the mockup", "mockup-ready", e.detail);

    case "mockup-approve":
      expect(item, "mockup");
      return move(item, "build", "mockup-approve", {
        mockupAgreed: true,
        detail: e.detail,
      });

    case "mockup-change":
      // The owner changed the design: recorded as design rework, which feeds the rubric.
      expect(item, "mockup");
      return move(item, "mockup", "mockup-change", {
        designRework: (item.designRework ?? 0) + 1,
        detail: e.detail,
      });

    case "contract-drift":
      expect(item, "contract");
      return hold(
        item,
        `spec drift: ${e.detail ?? "see the contract session"}`,
        "contract-drift",
      );

    case "built":
      expect(item, "build", "ci-fix");
      return move(item, "verify", "built", {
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
      return move(item, item.screens ? "design" : "ci", "verify-pass", {
        verdict,
        repeats: 0,
        detail: e.sha,
      });
    }

    case "verify-fail":
      expect(item, "verify");
      return sendBack(item, e, "bounces", "verifier");

    case "design-pass":
      expect(item, "design");
      return hold(
        move(item, "walkthrough", "design-pass", { repeats: 0 }),
        "watch the walkthrough",
        "walkthrough-ready",
        e.detail,
      );

    // The design check has its own budget: the verifier's returns don't use it up.
    case "design-fail":
      expect(item, "design");
      return sendBack(item, e, "designBounces", "design check");

    case "walkthrough-approve":
      expect(item, "walkthrough");
      return move(item, "ci", "walkthrough-approve");

    case "walkthrough-comment":
      // The owner asked for a change: that is rework, and the item goes back to the builder.
      expect(item, "walkthrough");
      return move(item, "build", "walkthrough-comment", {
        verdict: null,
        ownerRework: (item.ownerRework ?? 0) + 1,
        detail: e.detail,
      });

    case "ci-passed":
      expect(item, "ci");
      needSha(e);
      if (!item.verdict || item.verdict.sha !== e.sha)
        // CI passed on a commit the verifier never saw: verify that commit first.
        return move(item, "verify", "ci-passed-unverified", {
          verdict: null,
          detail: e.sha,
        });
      return move(item, "merge", "ci-passed", { detail: e.sha });

    case "ci-failed": {
      expect(item, "ci");
      const ciFixes = item.ciFixes + 1;
      if (ciFixes > LIMITS.ciFixes)
        return hold(
          { ...item, ciFixes },
          `stuck: CI failed after ${LIMITS.ciFixes} fixes`,
          "ci-failed",
          e.detail,
        );
      return move(item, "ci-fix", "ci-failed", { ciFixes, detail: e.detail });
    }

    // The PR conflicts with main, so GitHub runs no CI on it: the CI fixer merges main and
    // resolves it. Not a CI failure (main moved), so it has its own count.
    case "conflict": {
      expect(item, "ci", "merge");
      const conflicts = (item.conflicts ?? 0) + 1;
      if (conflicts > LIMITS.conflicts)
        return hold(
          { ...item, conflicts },
          `stuck: the PR conflicted with main ${LIMITS.conflicts} times`,
          "conflict",
          e.detail,
        );
      return move(item, "ci-fix", "conflict", { conflicts, detail: e.detail });
    }

    // No check has started on the PR for a long time (a workflow that never triggered, say):
    // the owner looks, since no session can make GitHub run CI.
    case "ci-silent":
      expect(item, "ci");
      return hold(item, "no CI has run on the PR", "ci-silent", e.detail);

    case "fixed":
      // A CI fix is a new commit after the verdict, so it is verified again.
      expect(item, "ci-fix");
      // A re-run with no new commit keeps the verdict: the commit is the one verified.
      if (e.sha && item.verdict?.sha === e.sha)
        return move(item, "ci", "fixed", {
          detail: `a re-run of ${e.sha}, no new commit`,
        });
      return move(item, "verify", "fixed", { verdict: null, detail: e.sha });

    case "head-moved":
      // Reconcile saw a new commit on the PR that the verdict doesn't cover.
      if (!item.verdict || item.verdict.sha === e.sha) return item;
      if (!["ci", "merge", "design", "walkthrough"].includes(item.station))
        return item;
      return move(item, "verify", "head-moved", {
        verdict: null,
        detail: e.sha,
      });

    // Merged. A project with a deploy (its config's `deploy`) holds it at deployable until the
    // owner's Deploy has shipped it; without one, it is done.
    case "merged":
      expect(item, "merge", "ci");
      return move(item, e.deploy ? "deployable" : "done", "merged", {
        detail: e.sha,
      });

    // The owner's Deploy shipped main with this item in it. A failed deploy is no event: the item
    // stays at deployable for the next one.
    case "deployed":
      expect(item, "deployable");
      return move(item, "done", "deployed", { detail: e.sha });

    case "blocked":
      // A session that can't finish its station hands the item to the owner, saying why.
      return hold(
        item,
        `blocked: ${e.detail ?? "see the session"}`,
        "blocked",
        e.detail,
      );

    case "resolve":
      // The owner dealt with whatever held the item; it carries on at its station.
      if (!item.waiting) throw new TransitionError(`${item.id} is not waiting`);
      return {
        ...item,
        waiting: null,
        history: log(item, "resolve", e.detail),
      };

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
      });

    case "owner-pass-design":
      // The owner overrules the design check's finding: on to the walkthrough, where they watch it.
      expect(item, "design");
      if (!item.waiting)
        throw new TransitionError(`${item.id} is not waiting for the owner`);
      return hold(
        move(item, "walkthrough", "owner-pass-design", { detail: e.detail }),
        "watch the walkthrough",
        "walkthrough-ready",
      );

    case "drop":
      return move(item, "dropped", "drop", { detail: e.detail });

    default:
      throw new TransitionError(`unknown event ${e.type}`);
  }
}

// Which item goes next: bugs, then factory fixes from a retro, then items marked urgent, then
// stages in the owner's ranking (unranked stages after, by number), then step number. A step
// another stage waits on (`pulls`, from plan.mjs) takes that stage's rank and goes before its
// own steps.
export function order(items, ranking = [], pulls = {}) {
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
    ];
  };
  return [...items].sort((a, b) => {
    const ra = rank(a);
    const rb = rank(b);
    for (let k = 0; k < ra.length; k++)
      if (ra[k] !== rb[k]) return ra[k] - rb[k];
    return 0;
  });
}

// What a session in an item's workspace may do, from the item's station. Only the contract
// session writes scenarios; no session may read them after that (the scenario runner is a script).
export function role(item) {
  if (!item) return null;
  return (
    {
      contract: "contract",
      mockup: "designer",
      build: "builder",
      verify: "verifier",
      design: "design",
      "ci-fix": "ci-fixer",
    }[item.station] ?? "idle"
  );
}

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
    seen("blocked") ? `a session was blocked ${seen("blocked")} time(s)` : "",
    seen("contract-drift") ? "the contract drifted from the spec" : "",
    item.station === "dropped" ? "the item was dropped" : "",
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
  drop: "drop",
};

// The choices an item held for the owner offers when no walkthrough or mockup gate covers it
// (kim shows them as a decision gate), each with its event in DECISION_EVENTS: retry is `resolve`
// with the owner's note, send-back returns it to the builder, pass-design overrules the design
// check, drop ends it.
export function decisionOptions(item) {
  if (!item.waiting || ["walkthrough", "mockup"].includes(item.station))
    return [];
  const stuck = /^stuck/.test(item.waiting.reason);
  const options = [];
  // Past the builder: what it built can go back to it.
  if (["verify", "design", "ci", "ci-fix", "merge"].includes(item.station))
    options.push({
      id: "send-back",
      label: "Send it back to the builder",
      detail:
        "With the last finding and your note. It doesn't count against the limit.",
      primary: stuck,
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
  options.push({
    id: "retry",
    label: stuck ? "Try this station again" : "Carry on",
    detail: stuck
      ? "A fresh session at this station, with your note."
      : "You've dealt with what held it: the station's session runs again, with your note.",
    primary: !stuck,
    needsComment: stuck,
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
