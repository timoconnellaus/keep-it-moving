// The commands that fill and order the line: queue, add, next, feed, parallel, screens, rank, line.

import {
  factoriesOf,
  defaultFactoryOf,
  parallelOf,
  routeItem,
} from "./factories.mjs";
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { keepBlockers, openBlockers, readBlockers } from "./blockers.mjs";
import { logChange, setParallel } from "./changes.mjs";
import { commands, gh, P } from "./context.mjs";
import { sessionBar } from "./engine-fresh.mjs";
import { fullFor, noRoom, open, print, waitForRoom } from "./line.mjs";
import { apply, FINISHED, newItem, order } from "./machine.mjs";
import {
  examplesProblem,
  looksLikeScreens,
  parseNeeds,
  pulledForLabel,
  unmetNeeds,
  unnamedOverlap,
} from "./plan.mjs";
import {
  dropIfClosed,
  factoryIssues,
  issueItem,
  needsStages,
  offFeedQueued,
  readySteps,
  readStages,
  refreshBlocks,
  refreshNeeds,
  sameSpec,
  screensDataProblem,
  stagePlan,
  stagesFromMain,
  stepId,
  stepSpec,
} from "./queue.mjs";
import { countRefusal } from "./doctor.mjs";
import { load, paths, save, sessionsCap, update } from "./store.mjs";

// The kinds the coordinator may set on an item (`factory kind <id> <kind>`, issue #283).
export const ITEM_KINDS = ["bug", "change", "factory"];

// The unfinished item from an issue whose work an engine issue may repeat, unnamed in its body:
// { issue (the other's), text }, or null.
function overlapOf(items, id, title, body) {
  const unfinished = items.filter(
    (i) => i.id !== id && i.source?.issue && !FINISHED.includes(i.station),
  );
  const found = unnamedOverlap(title, body, unfinished);
  if (!found) return null;
  const { id: other, station, source } = found.item;
  return {
    issue: source.issue,
    text: `overlaps ${other} (#${source.issue}, at ${station}): shares "${found.word}"`,
  };
}

// An engine issue that may repeat an unfinished item's work isn't added until its body names it.
function refuseOverlap(s, item, body) {
  const found = overlapOf(Object.values(s.items), item.id, item.title, body);
  if (!found) return;
  throw new Error(
    `${found.text}. Check each example against that item and origin/${P.mainBranch}, drop what it covers, then name #${found.issue} in the body.`,
  );
}

// Why feed holds an engine issue that isn't an item yet, for such an overlap (issue #187):
// { issue (the other's), reason }, or null.
function heldOverlap(items, x) {
  if (x.kind !== "factory") return null;
  const id = `i${x.issue}`;
  const found = overlapOf(items, id, x.title, x.body);
  return found && { issue: found.issue, reason: `${id} ${found.text}` };
}

// A queued item feed refused at intake: counted on the item, a beat at a time (issue #300), so the
// doctor holds one refused on beat after beat for the coordinator, with the refusal.
function noteRefusal(id, text) {
  try {
    update((d) => {
      const i = d.items[id];
      if (i?.station === "queued") i.feedRefused = countRefusal(i, text);
    });
  } catch (err) {
    console.error(`(couldn't note the refusal: ${err.message})`);
  }
}

// An item's kind changed, kept as it is otherwise (issue #283): in its history and the change
// log, `by` the coordinator (`factory kind`) or the owner (a confirmed proposal, chat.mjs).
// Returns the kind it had and the change logged (none when it was that kind already).
export function changeKind(id, to, { why = "", by = "coordinator" } = {}) {
  if (!ITEM_KINDS.includes(to))
    throw new Error(
      `no kind ${to}: an item's kind is ${ITEM_KINDS.slice(0, -1).join(", ")} or ${ITEM_KINDS.at(-1)}`,
    );
  const from = update((s) => {
    const item = s.items[id];
    if (!item) throw new Error(`no item ${id}`);
    const was = item.kind;
    if (was === to) return was;
    item.kind = to;
    item.history = [
      ...(item.history ?? []),
      {
        at: new Date().toISOString(),
        event: "kind",
        station: item.station,
        detail: `kind ${was} → ${to} (${by})${why ? `: ${why}` : ""}`,
        from: was,
        to,
        by,
      },
    ];
    return was;
  });
  if (from === to) return { from, change: null };
  const change = logChange({
    kind: "kind",
    text: `kind ${id} ${from} → ${to}`,
    project: P.name,
    by,
  });
  return { from, change };
}

export const queueCommands = {
  queue(f) {
    const s = load();
    const have = new Set(Object.keys(s.items));
    const open_ = f["no-gh"] ? [] : factoryIssues();
    let linkError = null;
    if (!f["no-gh"]) {
      refreshNeeds(s, open_);
      ({ error: linkError } = refreshBlocks(s));
    }
    const plan = stagePlan(s, f["no-gh"] ? undefined : open_);
    const steps = plan.ready
      .filter((x) => !have.has(stepId(x.stage, x.step)))
      .map((x) => ({
        ...newItem({
          id: stepId(x.stage, x.step),
          kind: "step",
          title: x.title,
          source: { stage: x.stage, step: x.step },
          builderModel: P.models.roles.builder,
        }),
      }));
    const issues = open_
      .filter((x) => !have.has(`i${x.issue}`))
      .map((x) => ({
        ...issueItem(x),
        waits: plan.waits[`i${x.issue}`] ?? null,
        held: heldOverlap(Object.values(s.items), x)?.reason,
      }));
    const all = order(
      [...issues, ...steps],
      plan.ranking,
      plan.pulls,
      plan.unblocks,
    );
    if (f.json) return console.log(JSON.stringify(all, null, 2));
    const line = (i, note = "") => {
      const pulled =
        i.source?.stage && plan.pulls[`${i.source.stage}.${i.source.step}`];
      const frees = plan.unblocks?.[i.source?.issue];
      return `${i.id.padEnd(8)} ${i.kind.padEnd(7)} ${i.title}${i.held ? `  (${i.held})` : ""}${pulled ? `  (pulled forward: ${pulledForLabel(pulled)} waits on it)` : ""}${frees && !i.waits ? `  (frees ${frees} waiting)` : ""}${i.waits ? `  (${i.waits})` : ""}${note}`;
    };
    for (const i of all.filter((x) => !x.waits)) console.log(line(i));
    // What waits, in its own section (issue #70): the issues not yet items, and the queued items
    // from issues, that wait on a step or on another issue.
    const queuedWaiting = order(
      Object.values(s.items).filter(
        (i) =>
          i.station === "queued" &&
          i.source?.issue !== undefined &&
          plan.waits[i.id],
      ),
      plan.ranking,
      plan.pulls,
    ).map((i) => ({ ...i, waits: plan.waits[i.id] }));
    const waiting = [...queuedWaiting, ...all.filter((x) => x.waits)];
    if (waiting.length) {
      console.log("\nwaiting:");
      for (const i of waiting)
        console.log(
          line(i, i.station === "queued" && have.has(i.id) ? "  (queued)" : ""),
        );
    }
    for (const c of plan.cycles ?? [])
      console.log(
        `\ncycle: ${[...c, c[0]].map((n) => `#${n}`).join(" → ")} are blocked by each other on GitHub: none is fed until a link is removed`,
      );
    if (linkError)
      console.log(
        `\n(the issues' blocked-by links couldn't be read on GitHub: ${linkError}; feed takes no issue until they can be)`,
      );
    console.log(
      `\nworking order: ${plan.ranking.join(", ") || "(no ranking: factory rank)"}`,
    );
    console.log(
      `\n${all.length} not yet items. Add one: factory add <stage>.<step> | issue <n>`,
    );
  },

  add(f) {
    const s = load();
    const [what, n] = f._;
    // `--factory <id>` puts the item there whatever the rules say. It is an on/off switch
    // elsewhere (`blocked --factory`, args.mjs), so its name arrives as the positional after the
    // item's (`add issue 302 --factory design`).
    const named =
      f.factory === undefined
        ? null
        : typeof f.factory === "string"
          ? f.factory
          : f._[what === "issue" || what === "brief" ? 2 : 1];
    if (f.factory !== undefined) {
      const ids = factoriesOf(P).map((x) => x.id);
      if (!named || named === true)
        throw new Error(
          `--factory needs a factory's id: this project's are ${ids.join(", ")}`,
        );
      if (!ids.includes(String(named)))
        throw new Error(
          `no factory ${named}: this project's are ${ids.join(", ")}`,
        );
    }
    let labels = [];
    let item;
    if (what === "brief") {
      // A private item: its brief stays in the factory's home (a security fix, say).
      if (!/^[a-z0-9-]{2,24}$/.test(n ?? ""))
        throw new Error("add brief <id> needs a short id");
      if (!f.title || !f.file)
        throw new Error("add brief <id> needs --title and --file");
      mkdirSync(dirname(paths.brief(n)), { recursive: true });
      copyFileSync(f.file, paths.brief(n));
      item = newItem({
        id: n,
        kind: f.kind ?? "change",
        title: f.title,
        source: { brief: true },
        screens: !!f.screens,
        mockupAgreed: !!f["mockup-agreed"],
        builderModel: f.builder ?? P.models.roles.builder,
        builderPinned: typeof f.builder === "string",
      });
    } else if (what === "issue") {
      const issue = Number(n);
      const {
        title,
        labels: issueLabels,
        body,
      } = JSON.parse(
        gh(["issue", "view", String(issue), "--json", "title,labels,body"]),
      );
      // Its agreed examples (issue #47): 5 to 15, each a given, a when and a then.
      const examples = examplesProblem(issue, body);
      if (examples) throw new Error(examples);
      // What it needs built first (its `Needs:` line): a step no spec has is refused here.
      const needs = parseNeeds(body);
      const { unknown, unreadable, unchecked } = unmetNeeds(
        needs,
        needsStages(),
      );
      if (unreadable.length)
        throw new Error(
          `issue ${issue} has a Needs: line the factory can't read (${unreadable.map((x) => `"${x}"`).join(", ")}): write it as "Needs: stage 89 step 5" (or "stage 89" for a whole stage)`,
        );
      // Its needs can't be checked while the stages can't be read: not added, and not blamed.
      if (unchecked.length)
        throw new Error(
          `issue ${issue} can't be added yet: it needs ${unchecked.join(", ")}, and the stages weren't read from origin/${P.mainBranch} (${stagesFromMain().error}). Try again once they can be read`,
        );
      if (unknown.length)
        throw new Error(
          `issue ${issue} needs ${unknown.join(", ")}, which no spec has: fix its Needs: line`,
        );
      labels = issueLabels.map((l) => l.name);
      const has = (name) => issueLabels.some((l) => l.name === name);
      // A screens issue says where each piece of data its page shows is (issue #136).
      if (has("screens")) {
        const problem = screensDataProblem(issue, body);
        if (problem) throw new Error(problem);
      }
      // What it is blocked by on GitHub (blockers.mjs, issue #70): an issue with an open blocker
      // isn't added (feed adds it once they close), nor one whose links can't be read, unless
      // --force (it is added, and still waits queued).
      const links = readBlockers(P.repo, issue);
      if (links.error && !f.force)
        throw new Error(
          `issue ${issue} can't be added yet: its blocked-by links couldn't be read on GitHub (${links.error}). Try again, or --force adds it unchecked`,
        );
      if (links.entry) {
        const open_ = openBlockers(links.entry, s.items, P.repo);
        if (open_.length && !f.force)
          throw new Error(
            `issue ${issue} waits on ${open_.map((b) => `#${b.number}`).join(", ")} (blocked by on GitHub): feed adds it once they close; --force adds it now, to wait queued`,
          );
        keepBlockers(s, P.repo, issue, links.entry);
      }
      item = newItem({
        id: `i${issue}`,
        kind:
          f.kind ??
          (has("bug") ? "bug" : has("factory-fix") ? "factory" : "change"),
        title,
        source: { issue },
        screens: !!f.screens || has("screens"),
        mockupAgreed: !!f["mockup-agreed"] || has("mockup-agreed"),
        builderModel: f.builder ?? P.models.roles.builder,
        builderPinned: typeof f.builder === "string",
      });
      item.needs = needs;
      if (item.kind === "factory") refuseOverlap(s, item, body);
    } else {
      const [stage, step] = (what ?? "").split(".").map(Number);
      if (!P.stages)
        throw new Error(`${P.name} has no stages: add issue <n> or brief <id>`);
      const { error } = stagesFromMain();
      if (error)
        throw new Error(
          `stage ${stage} step ${step} can't be added: the stages weren't read from origin/${P.mainBranch} (${error})`,
        );
      const ready = readySteps().find(
        (x) => x.stage === stage && x.step === step,
      );
      if (!ready)
        throw new Error(
          `stage ${stage} step ${step} is not ready${P.stages.next ? ` (${P.stages.next})` : ""}`,
        );
      item = newItem({
        id: stepId(stage, step),
        kind: f.kind ?? "step",
        title: ready.title,
        source: { stage, step },
        screens: !!f.screens,
        mockupAgreed: !!f["mockup-agreed"],
        builderModel: f.builder ?? P.models.roles.builder,
        builderPinned: typeof f.builder === "string",
      });
      // The step's spec as it is now, so feed can tell when a dropped step's spec has changed
      // (issue #43).
      item.spec = stepSpec(readStages(), stage, step);
    }
    const old = s.items[item.id];
    // A dropped stage step that is ready again is added afresh, its old record kept under
    // `previous` (issue #43), and so is a dropped issue added again by hand (issue #70: feed
    // never takes a dropped issue back by itself); any other item already there is refused.
    if (
      old &&
      !(
        old.station === "dropped" &&
        (item.source?.stage !== undefined || item.source?.issue !== undefined)
      )
    )
      throw new Error(`${item.id} is already an item`);
    if (old) item.previous = old;
    item = routeItem(P, item, labels, named ? String(named) : null);
    item.urgent = !!f.urgent;
    s.items[item.id] = item;
    save(s);
    // The kind it chose, so a wrong one is seen when it is added (`factory kind` corrects it).
    console.log(`added ${item.id} as ${item.kind}`);
    console.log(print(item, stagePlan(s).waits[item.id]));
  },

  next() {
    const s = load();
    if (s.line !== "running")
      return console.log(`The line is stopped (${s.line}). factory line run`);
    const full = noRoom(s);
    // The next item's wait for room is its time waiting for a slot (times.mjs).
    if (full) return (waitForRoom(s, full), console.log(full));
    refreshNeeds(s);
    const plan = stagePlan(s);
    const queued = open(s).filter((i) => i.station === "queued");
    // The first in order whose factory has room; when none has, the first's factory is full.
    const ready = order(
      queued.filter((i) => !plan.waits[i.id]),
      plan.ranking,
      plan.pulls,
      plan.unblocks,
    );
    const first = ready.find((i) => !fullFor(s, i));
    if (!first && ready.length) return console.log(fullFor(s, ready[0]));
    const waiting = queued
      .filter((i) => plan.waits[i.id])
      .map((i) => `${i.id} ${plan.waits[i.id]}`);
    console.log(
      first
        ? print(first)
        : `Nothing queued${waiting.length ? ` that can start (${waiting.join("; ")})` : ""}. factory queue lists what can be added.`,
    );
  },

  // Keep the line supplied: when there is room, start the next queued item, or else add and
  // start the next ready step of a ranked stage. Screen steps wait until screens are proved
  // (`factory screens proved`); bugs and factory fixes come in through `add`.
  feed(f) {
    const s = load();
    // No session on an engine main has moved past (issue #98): nothing is added or started.
    const bar = f["dry-run"] ? null : sessionBar(s);
    if (bar) return console.log(`feed ${bar}`);
    if (s.line !== "running")
      return (
        waitForRoom(s, null),
        console.log(`The line is stopped (${s.line}).`)
      );
    const full = noRoom(s);
    // The next item's wait for room is its time waiting for a slot (times.mjs); with room, the
    // wait (if any) ends now, as it starts.
    waitForRoom(s, full);
    if (full) return console.log(full);
    // Open factory issues (bugs, the retros' factory fixes) go before stage steps. One that needs
    // a step not yet built waits (issue #48), queued or not, until the step is built.
    const openIssues = f["no-gh"] ? null : factoryIssues();
    refreshNeeds(s, openIssues, !f["no-gh"]);
    // The issues' blocked-by links (issue #70): when they can't be read, no issue is fed this
    // beat, queued or new, rather than one fed blind; stage steps and private briefs still are.
    const linkError = f["no-gh"] ? null : refreshBlocks(s).error;
    if (linkError)
      console.log(
        `(the issues' blocked-by links couldn't be read on GitHub: ${linkError}; no issue is fed this beat)`,
      );
    const plan = stagePlan(s, openIssues ?? undefined);
    for (const c of plan.cycles ?? [])
      console.log(
        `cycle: ${[...c, c[0]].map((n) => `#${n}`).join(" → ")} are blocked by each other on GitHub: none is fed until a link is removed`,
      );
    const waiting = Object.entries(plan.waits).map(([id, w]) => `${id} ${w}`);
    // What waits is said whatever is fed, so an issue held by its Needs: line is never skipped
    // without a word.
    const sayWaiting = () => {
      for (const w of waiting) console.log(`${w} (not fed until then)`);
    };
    // The first queued item in order whose issue is still open (issue #115): one whose issue was
    // closed is dropped and the next is tried; one whose issue can't be read waits, with a line.
    // A queued item whose factory is full is passed over for one whose factory has room; the
    // first one passed over says why, when nothing can start.
    let item;
    let passed = null;
    // The items a dry run would drop: they hold no issue back, as once dropped they wouldn't.
    const wouldDrop = new Set();
    for (const next of order(
      open(s).filter(
        (i) =>
          i.station === "queued" &&
          // Held queued (feed refused it on beat after beat, issue #300): the coordinator's.
          !i.waiting &&
          !plan.waits[i.id] &&
          !f.skip?.includes(i.id) &&
          !(linkError && i.source?.issue !== undefined),
      ),
      plan.ranking,
      plan.pulls,
      plan.unblocks,
    )) {
      const full = fullFor(s, next);
      if (full) {
        passed ??= full;
        continue;
      }
      if (f["no-gh"] || next.source?.issue === undefined) {
        item = next;
        break;
      }
      const { item: checked, error } = dropIfClosed(next);
      if (error) {
        console.log(`${error} (not fed until it can be)`);
        continue;
      }
      if (checked === next) {
        // An issue whose `factory` label was taken off isn't started (issue #193): the next is.
        const off = offFeedQueued(next);
        if (off) {
          console.log(off);
          continue;
        }
        item = next;
        break;
      }
      const why = checked.history.at(-1).detail;
      if (f["dry-run"]) {
        console.log(`would drop ${next.id}: ${why}`);
        wouldDrop.add(next.id);
        continue;
      }
      s.items[next.id] = checked;
      save(s);
      console.log(`dropped ${next.id}: ${why}`);
    }
    if (!item) {
      const ranked = new Set(plan.ranking);
      // A step not yet an item, or a dropped one whose spec (its words or needs) has changed
      // since it was added (issue #43): that is added afresh, its old record kept under
      // `previous`. A dropped step whose spec is the same, or wasn't recorded, stays dropped.
      const changedDrop = (x) => {
        const old = s.items[stepId(x.stage, x.step)];
        return (
          old?.station === "dropped" &&
          !!old.spec &&
          !sameSpec(old.spec, stepSpec(plan.stages, x.stage, x.step))
        );
      };
      const candidates = plan.ready
        .filter((x) => !s.items[stepId(x.stage, x.step)] || changedDrop(x))
        .filter(
          (x) =>
            ranked.has(x.stage) ||
            plan.pulls[`${x.stage}.${x.step}`] !== undefined,
        )
        .filter(
          (x) =>
            s.screensProved ||
            !looksLikeScreens(x.text, P.screens.words ?? undefined),
        )
        .map((x) =>
          routeItem(
            P,
            newItem({
              id: stepId(x.stage, x.step),
              kind: "step",
              title: x.title,
              source: { stage: x.stage, step: x.step },
              builderModel: P.models.roles.builder,
            }),
          ),
        )
        .map((item) => {
          const old = s.items[item.id];
          return {
            ...item,
            spec: stepSpec(plan.stages, item.source.stage, item.source.step),
            ...(old ? { previous: old } : {}),
          };
        });
      const issues = (linkError ? [] : (openIssues ?? []))
        .filter((x) => !s.items[`i${x.issue}`])
        .filter((x) => !plan.waits[`i${x.issue}`])
        .filter((x) => !f.skip?.includes(`i${x.issue}`))
        // An engine issue that overlaps an unfinished item isn't added (issue #187), and is said.
        .filter((x) => {
          const held = heldOverlap(
            Object.values(s.items).filter((i) => !wouldDrop.has(i.id)),
            x,
          );
          if (!held) return true;
          console.log(
            `${held.reason}. Name #${held.issue} in the body, or close #${x.issue}`,
          );
          return false;
        })
        .map(issueItem);
      // What is added comes in routed (factories.mjs `route`): the first in order whose factory
      // has room; when none has, it waits, saying why.
      const fresh = order(
        [...issues, ...candidates],
        plan.ranking,
        plan.pulls,
        plan.unblocks,
      );
      item = fresh.find((i) => !fullFor(s, i));
      if (!item) {
        const why =
          passed ??
          (fresh.length
            ? fullFor(s, fresh[0])
            : fullFor(s, { factory: defaultFactoryOf(P) }));
        if (why) {
          sayWaiting();
          waitForRoom(s, why);
          return console.log(why);
        }
      }
      // Queued items wait only for their factories' room: say the first one's.
      if (!item && passed) return (waitForRoom(s, passed), console.log(passed));
      if (!item)
        return console.log(
          `Nothing to feed: no ready step in a ranked stage${waiting.length ? `, and ${waiting.join("; ")}` : ""}.`,
        );
      sayWaiting();
      if (f["dry-run"])
        return console.log(`would add and start ${item.id}: ${item.title}`);
      s.items[item.id] = item;
      save(s);
      console.log(`added ${item.id}: ${item.title}`);
    } else {
      sayWaiting();
      if (f["dry-run"])
        return console.log(`would start ${item.id}: ${item.title}`);
    }
    // With --no-gh the issue wasn't checked here, and start doesn't check it either.
    try {
      commands.start({ _: [item.id], "no-gh": f["no-gh"] });
    } catch (err) {
      // An issue start refuses at intake (its examples, or a screens issue's ## Data section) is
      // passed over with its reason, and the next is fed: one badly written issue can't stop the
      // whole feed. It stays queued and is tried again once it is fixed.
      if (!err?.intake) throw err;
      console.log(`${err.message} (${item.id} not fed until it is fixed)`);
      noteRefusal(item.id, err.message);
      return commands.feed({ ...f, skip: [...(f.skip ?? []), item.id] });
    }
  },

  // Moves a queued item to another factory: `factory move i300 main` (issue #173).
  move(f) {
    const [id, to] = f._;
    if (!id || !to) throw new Error("factory move <id> <factory>");
    const ids = factoriesOf(P).map((x) => x.id);
    const s = load();
    const item = s.items[id];
    if (!item) throw new Error(`no item ${id}`);
    if (!ids.includes(String(to)))
      throw new Error(`no factory ${to}: this project's are ${ids.join(", ")}`);
    const next = apply(item, { type: "move", to: String(to) });
    s.items[id] = next;
    save(s);
    console.log(print(next, stagePlan(s).waits[id]));
  },

  // Corrects an item's kind (issue #283): `factory kind i280 factory`. The coordinator's only (the
  // dispatch refuses it from an item's workspace); the item keeps its station, workspace and
  // holds, and the change goes in its history and the change log. A held item's next launch
  // (`event <id> resolve`) runs with the new kind.
  kind(f) {
    const [id, to] = f._.map(String);
    if (!f._[0] || !f._[1])
      throw new Error(`factory kind <id> <${ITEM_KINDS.join("|")}>`);
    if (!ITEM_KINDS.includes(to))
      throw new Error(
        `no kind ${to}: an item's kind is ${ITEM_KINDS.slice(0, -1).join(", ")} or ${ITEM_KINDS.at(-1)}`,
      );
    const why = typeof f.detail === "string" ? f.detail.trim() : "";
    const { from, change } = changeKind(id, to, { why, by: "coordinator" });
    if (from === to) return console.log(`${id} is already ${to}`);
    console.log(`${id} kind ${from} → ${to} (change ${change.n})`);
  },

  // How many items this project works at once: `factory parallel 10`. Every project together
  // works at most `factory sessions` (machine-wide).
  // `factory parallel 1 fast` sets one factory's number (factories.mjs); main's by default.
  parallel(f) {
    const n = Number(f._[0]);
    if (!Number.isInteger(n) || n < 1)
      throw new Error("factory parallel <n> [<factory>], n at least 1");
    const id = f._[1] === undefined ? "main" : String(f._[1]);
    const factory = factoriesOf(P).find((x) => x.id === id);
    if (!factory)
      throw new Error(
        `no factory ${id}: this project's are ${factoriesOf(P)
          .map((x) => x.id)
          .join(", ")}`,
      );
    const s = load();
    setParallel(s, n, {
      project: P.name,
      factory: id,
      from: parallelOf(s, factory),
    });
    save(s);
    console.log(
      `${n} items at a time${id === "main" ? "" : ` in ${id}`}; every project on this machine ${sessionsCap()} at a time`,
    );
  },

  screens(f) {
    const s = load();
    s.screensProved = f._[0] === "proved";
    save(s);
    console.log(
      `screen steps ${s.screensProved ? "may be fed" : "wait for small fixes first"}`,
    );
  },

  rank(f) {
    const s = load();
    s.ranking = f._.map(Number);
    save(s);
    console.log(`ranking: ${s.ranking.join(", ") || "(none)"}`);
  },

  line(f) {
    const s = load();
    s.line =
      f._[0] === "run"
        ? "running"
        : `stopped${f.detail ? `: ${f.detail}` : ""}`;
    s.lineSince = new Date().toISOString();
    save(s);
    console.log(`line ${s.line}`);
  },
};
