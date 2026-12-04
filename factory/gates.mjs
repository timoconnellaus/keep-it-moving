// The owner's gates, as kim factory gates (README.md, "Where the owner sees it"): the
// walkthrough (the recorded videos, in parts, at both widths) and the mockup (the designer's
// options in rounds, with the critic's scores). The engine keeps its gates in its own state, since
// a push to kim replaces everything; the owner's decision comes back as a `gate.decided` event,
// which `gateEvent` turns into the item's next event. Pure, but for reading a run's files.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  DECISION_CLASSES,
  DECISION_EVENTS,
  decisionOptions,
} from "./machine.mjs";

// The machine's events for each gate's decision.
export const GATES = {
  walkthrough: {
    type: "video",
    approve: "walkthrough-approve",
    change: "walkthrough-comment",
  },
  mockup: {
    type: "mockup",
    approve: "mockup-approve",
    change: "mockup-change",
  },
};

// One gate per item and kind; each new recording or round of options is a new round of it.
export const gateId = (item, kind) => `${item.id}-${kind}`;

// The widths a walkthrough is recorded at, unless the project's config names others
// (`screens.widths`): each name is the e2e project the recording runs as, and in its file's path.
export const WIDTHS = { desktop: 1280, phone: 390 };

// The width a recording was made at: the width named last in its path (Playwright ends a
// result's folder with its project), or else the first width.
const widthOf = (file, widths) => {
  const names = Object.keys(widths);
  const last = names
    .map((w) => [w, file.lastIndexOf(w)])
    .filter(([, at]) => at >= 0)
    .sort((a, b) => b[1] - a[1])[0];
  return last ? last[0] : names[0];
};

// A mockup round's rounds are at most this many before the owner must pick (kim refuses more).
export const MAX_ROUNDS = 3;

// One recorded run: the videos (one per test and width), and each scene's words and findings.
export function readWalkthrough(dir, widths = WIDTHS) {
  if (!existsSync(dir)) return { videos: [], scenes: [] };
  const files = readdirSync(dir, { recursive: true }).map(String);
  const videos = files
    .filter((f) => f.endsWith(".mp4"))
    .sort()
    .map((f) => ({
      file: join(dir, f),
      source: f,
      width: widthOf(f, widths),
      bytes: statSync(join(dir, f)).size,
    }));
  const scenes = files
    .filter((f) => /scene-\d+-\d+\.json$/.test(f))
    .sort()
    .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")));
  return { videos, scenes };
}

export const clock = (seconds) => {
  const s = Math.max(0, Math.round(seconds ?? 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

// The recording's parts: the same test at both widths plays as one part (the owner switches
// width), and a video too long for one file is cut into parts (factory.mjs, splitVideo). Each
// video is { file, source (its path in the run), width, seconds, part (1-based), of }.
export function walkthroughParts(videos, widths = WIDTHS) {
  const names = new RegExp(
    `[-_/.]?(${Object.keys(widths).join("|")})(?=[-_/.]|$)`,
    "g",
  );
  const test = (v) => v.source.replace(names, "");
  const groups = new Map();
  for (const v of videos) {
    const k = `${test(v)}#${v.part ?? 1}`;
    // Two videos at one width under one key are two parts, not one.
    let at = k;
    for (let n = 2; groups.get(at)?.some((x) => x.width === v.width); n++)
      at = `${k}~${n}`;
    groups.set(at, [...(groups.get(at) ?? []), v]);
  }
  const recordings = [...new Set(videos.map(test))];
  return [...groups.values()].map((vs, n) => {
    const first = vs[0];
    const cut = first.of > 1 ? `, part ${first.part} of ${first.of}` : "";
    const name =
      recordings.length > 1
        ? `Recording ${recordings.indexOf(test(first)) + 1}`
        : "The walkthrough";
    const seconds = Math.max(...vs.map((v) => v.seconds ?? 0));
    return {
      id: String(n + 1),
      title: `${name}${cut}`.slice(0, 200),
      seconds,
      scenes: [],
      videos: vs.map((v) => ({
        width: v.width,
        px: widths[v.width],
        file: v.file,
        contentType: "video/mp4",
        seconds: v.seconds ?? null,
      })),
    };
  });
}

// What the owner reads beside the recording: each scene (an agreed example acted out) and what
// the screen checks found. The run doesn't time its scenes, so they are listed, not pinned.
export function sceneSummary(scenes) {
  // One line per example, with the widths it was acted out at: the same example at both widths
  // reads once ("at 1280 and 390px: checks pass"), and a width with findings says so apart.
  const byExample = new Map();
  for (const s of scenes) {
    if (!byExample.has(s.example)) byExample.set(s.example, []);
    byExample.get(s.example).push(s);
  }
  const found = (s) => {
    const f = s.findings?.length
      ? s.findings.map((x) => String(x)).join("; ")
      : "checks pass";
    return `${f}${s.known?.length ? ` (${s.known.length} known on main)` : ""}`;
  };
  const lines = [...byExample].map(([example, at]) => {
    const results = new Set(at.map(found));
    if (results.size === 1)
      return `- **${example}** at ${at.map((s) => s.width).join(" and ")}px: ${[...results][0]}`;
    return `- **${example}**: ${at.map((s) => `at ${s.width}px, ${found(s)}`).join("; ")}`;
  });
  return [
    "The agreed examples, acted out at both widths. The checks and the design check passed it.",
    "",
    ...(lines.length ? lines : ["No scenes were recorded."]),
  ]
    .join("\n")
    .slice(0, 5000);
}

// A walkthrough gate for the item's latest recording. `previous` is the gate as the engine last
// kept it; a new recording is its next round.
export function walkthroughGate(item, { parts, scenes, previous = null, now }) {
  if (!parts.length)
    throw new Error(`${item.id} has no walkthrough video to show the owner`);
  return {
    id: gateId(item, "walkthrough"),
    item: item.id,
    type: "video",
    title: item.title.slice(0, 300),
    status: "open",
    openedAt: now,
    closedAt: null,
    round: previous ? previous.round + 1 : 1,
    summary: sceneSummary(scenes),
    by: null,
    video: { parts: parts.slice(0, 20) },
    mockup: null,
  };
}

// The critic scores each rubric line pass, weak or fail (the project's design rubric); kim
// shows a score out of 5. The mapping is fixed, so every number comes from a verdict the critic
// wrote.
export const VERDICT_SCORE = { pass: 5, weak: 3, fail: 1 };

// One round of the designer's options, from the `mockup.json` it leaves beside them
// (the project's roles/designer.md, "Hand it to the owner"). Refused without the critic's scores
// when there is more than one option: the owner never sees options nobody critiqued.
export function mockupRound(json, { round, request = null, dir }) {
  const options = json?.options ?? [];
  if (!options.length) throw new Error("mockup.json has no options");
  if (options.length > 6)
    throw new Error("mockup.json has more than 6 options");
  const ids = options.map((o) => String(o.id ?? ""));
  if (ids.some((id) => !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(id)))
    throw new Error("each option needs an id of letters and digits");
  if (new Set(ids).size !== ids.length)
    throw new Error("two options have the same id");
  if (json.pick != null && !ids.includes(String(json.pick)))
    throw new Error(`the pick ${json.pick} is not one of the options`);
  const out = options.map((o, n) => {
    if (!o.file) throw new Error(`option ${o.id} names no file`);
    const scores = (o.scores ?? []).map((s) => {
      const verdict = String(s.verdict ?? "").toLowerCase();
      if (!(verdict in VERDICT_SCORE))
        throw new Error(
          `option ${o.id}: "${s.line}" is scored "${s.verdict}", not pass, weak or fail`,
        );
      return {
        criterion: `${s.line} (${verdict})`.slice(0, 100),
        score: VERDICT_SCORE[verdict],
      };
    });
    if (options.length > 1 && !scores.length)
      throw new Error(
        `option ${o.id} has no critic's scores: run the critic first`,
      );
    const overall = scores.length
      ? Math.round(
          (10 * scores.reduce((t, s) => t + s.score, 0)) / scores.length,
        ) / 10
      : null;
    return {
      id: String(o.id),
      label: String(o.label ?? String.fromCharCode(65 + n)).slice(0, 10),
      title: String(o.title ?? `Option ${n + 1}`).slice(0, 200),
      file: join(dir, o.file),
      overall,
      scores: scores.slice(0, 20),
      strongest: o.strongest ? String(o.strongest).slice(0, 1000) : null,
      weakest: o.weakest ? String(o.weakest).slice(0, 1000) : null,
    };
  });
  return {
    round,
    request: request ? String(request).slice(0, 2000) : null,
    pick: json.pick != null ? String(json.pick) : null,
    options: out,
  };
}

// A mockup gate with a new round of options; earlier rounds stay for reference.
export function mockupGate(item, { round, why = null, previous = null, now }) {
  return {
    id: gateId(item, "mockup"),
    item: item.id,
    type: "mockup",
    title: item.title.slice(0, 300),
    status: "open",
    openedAt: previous?.openedAt ?? now,
    closedAt: null,
    round: round.round,
    summary: why ? String(why).slice(0, 5000) : null,
    by: null,
    video: null,
    mockup: {
      maxRounds: MAX_ROUNDS,
      rounds: [
        ...(previous?.mockup?.rounds ?? []).filter(
          (r) => r.round < round.round,
        ),
        round,
      ],
    },
  };
}

// The owner's walkthrough comments, as Markdown for the builder: time, part and width.
function commentLines(gate, comments) {
  const parts = new Map((gate.video?.parts ?? []).map((p) => [p.id, p.title]));
  return comments.map(
    (c) =>
      `- **${clock(c.seconds)}** in ${parts.get(c.part) ?? `part ${c.part}`}, ${c.width}: ${c.text}`,
  );
}

// The machine's event for a `gate.decided` payload, or null when it doesn't apply to the gate as
// the engine keeps it (another round, or a gate already decided). `option` is the picked option.
export function gateEvent(gate, payload) {
  if (gate?.status !== "open" || payload.round !== gate.round) return null;
  const comment = payload.comment?.trim() || null;
  if (gate.type === "decision") {
    if (payload.decision !== "choose") return null;
    const option = gate.decision.options.find((o) => o.id === payload.option);
    if (
      !option ||
      !DECISION_EVENTS[option.id] ||
      (option.needsComment && !comment)
    )
      return null;
    return {
      type: DECISION_EVENTS[option.id],
      ...(DECISION_CLASSES[option.id]
        ? { class: DECISION_CLASSES[option.id] }
        : {}),
      // Whether the owner said anything of their own: only that is something new for a retry.
      answered: !!comment,
      detail: [
        `The owner chose: ${option.label}.`,
        ...(comment ? [comment] : []),
        ...(gate.decision.context
          ? [`What held it:\n\n${gate.decision.context}`]
          : []),
      ].join("\n\n"),
    };
  }
  if (gate.type === "video") {
    if (payload.decision === "approve")
      return { type: GATES.walkthrough.approve, detail: comment ?? undefined };
    if (payload.decision !== "changes") return null;
    const lines = commentLines(gate, payload.comments ?? []);
    return {
      type: GATES.walkthrough.change,
      detail: [
        `The owner asked for changes on the walkthrough (recording ${gate.round}):`,
        ...(lines.length ? ["", ...lines] : []),
        ...(comment ? ["", comment] : []),
      ].join("\n"),
    };
  }
  const round = gate.mockup?.rounds.find((r) => r.round === gate.round);
  if (payload.decision === "pick") {
    const option = round?.options.find((o) => o.id === payload.option);
    if (!option) return null;
    const critic =
      round.pick && round.pick !== option.id
        ? ` (the critic picked ${round.options.find((o) => o.id === round.pick)?.label ?? round.pick})`
        : "";
    return {
      type: GATES.mockup.approve,
      detail: [
        `Picked ${option.label}: ${option.title}${critic}.`,
        ...(comment ? [comment] : []),
      ].join("\n\n"),
      option,
    };
  }
  if (payload.decision === "another-round")
    return {
      type: GATES.mockup.change,
      detail: `The owner asked for another round of options:\n\n${comment ?? "(no comment)"}`,
      request: comment,
    };
  return null;
}

// A decision gate for an item held for the owner with no walkthrough or mockup to decide on (a
// product hold: a blocked session's choice for the owner, or one the coordinator reclassed): the reason it is
// held, what held it (the last event's detail), and the choices decisionOptions gives. Null when
// there is nothing to choose. A new hold is the gate's next round.
export function decisionGate(item, { previous = null, now }) {
  const options = decisionOptions(item);
  if (options.length < 2) return null;
  const reason = item.waiting.reason;
  const context = item.history?.findLast((h) => h.detail)?.detail ?? null;
  return {
    id: gateId(item, "decision"),
    item: item.id,
    type: "decision",
    title: item.title.slice(0, 300),
    status: "open",
    openedAt: now,
    closedAt: null,
    round: Math.min(20, previous ? previous.round + 1 : 1),
    summary: null,
    by: null,
    video: null,
    mockup: null,
    decision: {
      question:
        `${reason[0].toUpperCase()}${reason.slice(1)}. What next?`.slice(
          0,
          300,
        ),
      context: context ? String(context).slice(0, 10_000) : null,
      options,
    },
  };
}

// The gate closed after the owner's decision (another recording or round opens it again).
export const closeGate = (gate, now) => ({
  ...gate,
  status: "closed",
  closedAt: now,
});
