// The factory's doctor (issue #300): the invariants the state must keep, checked every beat, each
// finding with the repair it needs. `checkState` is pure (the state, and what GitHub said, in;
// the findings out), so a simulation can call it after every `machine.apply`. `readGithub` reads
// what the GitHub checks need, with its `gh` injectable; `doctorBeat` is the heartbeat's: it
// prints the findings and makes only the safe repairs, each logged on the item's history.
//
// A finding is `{ invariant, item, detail, repair }`:
//   history-order    an entry earlier than the one before it (an event stamped outside the lock)
//   hold-unclassed   a blocked or gate entry without `hold` or `class`
//   retro-stalled    a retro launched over an hour ago with no verdict (relaunched once, then a
//                    factory-fix issue is filed)
//   orphan-hold      an open factory-fix issue naming an item whose history never names it
//   unfed-hold       a hold waiting on an open issue without the `factory` label: feed never
//                    builds it, so the hold never ends
//   feed-refused     a queued item feed refused on three beats or more, with no hold (held for
//                    the coordinator with the refusal)

import { FINISHED } from "./machine.mjs";

export const RETRO_STALL_MS = 60 * 60_000;
export const FEED_REFUSALS = 3;
// The events that hold an item for someone: a session's block and the owner's gates.
const HELD_EVENTS = ["blocked", "mockup-ready", "walkthrough-ready"];
// The repairs the heartbeat makes by itself; every other finding is for the coordinator.
export const SAFE = ["retro-stalled", "feed-refused"];

const finding = (invariant, item, detail, repair) => ({
  invariant,
  item,
  detail,
  repair,
});

// Whether anything on the item names issue `n`: an entry's issues or issue, its words, its hold,
// its retro.
function names(item, n) {
  const said = (v) => new RegExp(`#${n}(?!\\d)`).test(String(v ?? ""));
  return (
    (item.history ?? []).some(
      (h) =>
        (h.issues ?? []).map(Number).includes(n) ||
        Number(h.issue) === n ||
        said(h.detail) ||
        said(h.summary),
    ) ||
    (item.waiting?.issues ?? []).map(Number).includes(n) ||
    Number(item.retro?.issue) === n ||
    Number(item.retro?.stalledIssue) === n
  );
}

// `github` (readGithub's): `fixIssues`, the open factory-fix issues ({ number, body }), and
// `issues`, each held-on issue's { state, labels } by number. Without it, the GitHub checks are
// skipped. `now` is the time the check is made at.
export function checkState(state, { github = null, now = Date.now() } = {}) {
  const out = [];
  const items = Object.values(state?.items ?? {});
  for (const item of items) {
    const open = !FINISHED.includes(item.station);
    const history = item.history ?? [];
    // A finished item's history stalls nothing, so only an open one's is checked.
    if (open) {
      for (let k = 1; k < history.length; k++) {
        const a = Date.parse(history[k - 1].at);
        const b = Date.parse(history[k].at);
        if (Number.isFinite(a) && Number.isFinite(b) && b < a)
          out.push(
            finding(
              "history-order",
              item.id,
              `history out of order: ${item.id} at entry ${k}`,
              "re-stamp it no earlier than the entry before (the coordinator)",
            ),
          );
      }
      history.forEach((h, k) => {
        if (!HELD_EVENTS.includes(h.event) || (h.hold && h.class)) return;
        const lacks = [h.hold ? null : "hold", h.class ? null : "class"]
          .filter(Boolean)
          .join(" and ");
        out.push(
          finding(
            "hold-unclassed",
            item.id,
            `${h.event} entry ${k} of ${item.id} has no ${lacks}`,
            "class the hold (factory event <id> reclass --class ...) or record it again",
          ),
        );
      });
    }
    const r = item.retro;
    if (r?.launchedAt && !r.cause && !r.stalledIssue) {
      const age = now - Date.parse(r.launchedAt);
      if (age > RETRO_STALL_MS)
        out.push(
          finding(
            "retro-stalled",
            item.id,
            `retro for ${item.id} launched ${Math.round(age / 60_000)}m ago and never finished`,
            r.relaunches
              ? "file a factory-fix issue (it failed after a relaunch)"
              : "relaunch the retro, once",
          ),
        );
    }
    const refused = item.feedRefused;
    if (
      item.station === "queued" &&
      !item.waiting &&
      (refused?.beats ?? 0) >= FEED_REFUSALS
    )
      out.push(
        finding(
          "feed-refused",
          item.id,
          `feed refused ${item.id} on ${refused.beats} beats: ${refused.text}`,
          "hold it for the coordinator with the refusal",
        ),
      );
  }
  if (github) {
    const byId = new Map(items.map((i) => [i.id, i]));
    for (const issue of github.fixIssues ?? []) {
      const m = /factory item (\S+?)[\s.,:;)]/.exec(`${issue.body ?? ""} `);
      const item = m && byId.get(m[1]);
      if (!item || names(item, issue.number)) continue;
      out.push(
        finding(
          "orphan-hold",
          item.id,
          `orphan hold issue #${issue.number} for ${item.id}`,
          `link it to ${item.id}'s hold, or close it (the coordinator)`,
        ),
      );
    }
    for (const item of items) {
      if (FINISHED.includes(item.station)) continue;
      for (const n of item.waiting?.issues ?? []) {
        const i = github.issues?.[n];
        if (!i || i.state === "CLOSED") continue;
        if ((i.labels ?? []).some((l) => (l?.name ?? l) === "factory"))
          continue;
        out.push(
          finding(
            "unfed-hold",
            item.id,
            `hold on #${n} will never be fed`,
            `label #${n} factory so the line builds it, or fix it by hand (the coordinator)`,
          ),
        );
      }
    }
  }
  return out;
}

// What the GitHub checks read: the open factory-fix issues, and each issue an open item's hold
// waits on. `gh` is context.mjs's (the project's repository), or a test's. Null when it fails:
// those checks are skipped, with `error` saying why.
export function readGithub(state, gh) {
  try {
    const fixIssues = JSON.parse(
      gh([
        "issue",
        "list",
        "--state",
        "open",
        "--label",
        "factory-fix",
        "--json",
        "number,body",
        "--limit",
        "200",
      ]),
    );
    const wanted = new Set();
    for (const item of Object.values(state.items ?? {}))
      if (!FINISHED.includes(item.station))
        for (const n of item.waiting?.issues ?? []) wanted.add(Number(n));
    const issues = {};
    for (const n of wanted) {
      const i = JSON.parse(
        gh(["issue", "view", String(n), "--json", "state,labels"]),
      );
      issues[n] = { state: i.state, labels: i.labels ?? [] };
    }
    if (!Array.isArray(fixIssues)) throw new Error("not a list of issues");
    return { github: { fixIssues, issues } };
  } catch (err) {
    return {
      github: null,
      error: String(err?.message ?? err)
        .trim()
        .split("\n")[0],
    };
  }
}

// Feed's refusal of a queued item, counted: one a beat, so refusals within a minute of the last
// (the same beat's feeds) count once. The text is the latest refusal's.
export const REFUSAL_BEAT_MS = 60_000;
export function countRefusal(item, text, now = Date.now()) {
  const prev = item.feedRefused;
  const sameBeat = prev?.at && now - Date.parse(prev.at) < REFUSAL_BEAT_MS;
  return {
    text: String(text).split("\n")[0].slice(0, 500),
    beats: sameBeat ? prev.beats : (prev?.beats ?? 0) + 1,
    at: sameBeat ? prev.at : new Date(now).toISOString(),
  };
}

// A finding as `factory doctor` prints it.
export const showFinding = (f) => `${f.detail}\n  repair: ${f.repair}`;

// A line on an item's history saying what the doctor did.
export const doctorEntry = (item, detail, facts = {}) => ({
  at: new Date().toISOString(),
  event: "doctor",
  station: item.station,
  detail,
  ...facts,
});
