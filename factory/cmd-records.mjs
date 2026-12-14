// The records' commands: rework, action, retro, measures, status.

import {
  factoriesOf,
  factoryId,
  factoryOf,
  parallelOf,
  workingIn,
} from "./factories.mjs";
import {
  changeLine,
  listChanges,
  parseAction,
  setVerdict,
} from "./changes.mjs";
import { P } from "./context.mjs";
import { deployRunning } from "./deploy.mjs";
import { engineLine } from "./engine-fresh.mjs";
import { gatherMeasures } from "./floor.mjs";
import {
  deployable,
  holdLines,
  machineNow,
  open,
  poolLine,
  print,
} from "./line.mjs";
import { addItem } from "./cmd-queue.mjs";
import {
  apply,
  HOLD_CLASSES,
  noteLast,
  order,
  STATIONS,
  troubles,
} from "./machine.mjs";
import { refreshNeeds, stagePlan } from "./queue.mjs";
import { isLive, readRecords, sessionLine } from "./sessions.mjs";
import { poolStatus } from "./slots.mjs";
import { load, paths, poolSize, save, sessionsCap, shared } from "./store.mjs";

// Whole minutes, for the time at each station in `factory measures`.
const minutes = (ms) => `${Math.round((ms ?? 0) / 60_000)}m`;

export const recordCommands = {
  rework(f) {
    const s = load();
    const item = s.items[f._[0]];
    if (!item) throw new Error(`no item ${f._[0]}`);
    if (!f.by || !f.cause)
      throw new Error("rework needs --by <PR or issue> and --cause <class>");
    s.rework = [
      ...(s.rework ?? []),
      {
        item: item.id,
        pr: item.pr,
        by: Number(String(f.by).replace("#", "")),
        cause: f.cause,
        at: new Date().toISOString(),
      },
    ];
    save(s);
    const seen = (s.actions ?? []).some((a) => a.cause === f.cause);
    console.log(
      `rework on ${item.id} (${f.cause})${seen ? ": a REPEAT, a retro already acted on this cause" : ""}`,
    );
  },

  action(f) {
    const s = load();
    if (!f._[0] || !f.fix)
      throw new Error("action needs a cause and --fix <what changed>");
    s.actions = [
      ...(s.actions ?? []),
      { cause: f._[0], fix: f.fix, at: new Date().toISOString() },
    ];
    save(s);
    console.log(`fix recorded for ${f._[0]}`);
  },

  // The quick retro's verdict on one item: the cause class, and the factory-fix issue it opened.
  // On an item at the Retro station (README.md, "Retros") it is also the station's end: an issue
  // action's issue is added to the line (as `factory add issue`), and the item is done; an add
  // refused holds it at retro for the coordinator, with the refusal's words. No action: done.
  retro(f) {
    const s = load();
    const item = s.items[f._[0]];
    if (!item) throw new Error(`no item ${f._[0]}`);
    if (!f.cause || f.cause === true)
      throw new Error("retro needs --cause <class> (or --cause none)");
    if (f.fix === true || (f.fix !== undefined && !String(f.fix).trim()))
      throw new Error('retro --fix "<the fix in words>"');
    const issue =
      f.issue === undefined || f.issue === true
        ? undefined
        : Number(String(f.issue).replace("#", ""));
    if (f.issue !== undefined && !(Number.isInteger(issue) && issue > 0))
      throw new Error("retro --issue <n>: the fix issue's number");
    // The structured fix a button can act on, checked before anything is saved.
    const action =
      f.action === undefined
        ? null
        : f.action === true
          ? parseAction("")
          : parseAction(f.action, { issue });
    let next = {
      ...item,
      retro: {
        ...item.retro,
        troubles: item.retro?.troubles ?? troubles(item),
        doneAt: new Date().toISOString(),
        cause: String(f.cause),
        issue,
        detail: f.detail,
        fix: f.fix === undefined ? null : String(f.fix).trim(),
        action,
        applied: null,
      },
    };
    let after = "";
    if (item.station === "retro") {
      let refusal = null;
      const n = action?.kind === "issue" ? action.number : null;
      // Already an item (and not dropped): it is on the line, or was.
      const there =
        n &&
        Object.values(s.items).some(
          (i) => Number(i.source?.issue) === n && i.station !== "dropped",
        );
      if (n && !there) {
        try {
          addItem(s, { _: ["issue", String(n)] });
        } catch (err) {
          refusal = String(err.message);
        }
      }
      if (refusal) {
        const summary = `fix #${n} wasn't added to the line: ${refusal}`;
        next = noteLast(
          apply(next, {
            type: "blocked",
            class: "spec",
            summary,
            detail: `The retro of ${item.id} filed #${n}, and adding it to the line was refused: ${refusal}. Mend the issue (or file it again), then record the retro again: factory retro ${item.id} --cause ${f.cause} --issue <n> --fix "<words>" --action issue.`,
            prevent:
              "a fix issue written to pass intake: its examples, and words of its own",
          }),
          { summary },
        );
        after = `; held: ${summary}`;
      } else {
        next = apply(next, {
          type: "retro-recorded",
          deploy: !!P.deploy,
          detail: n
            ? `retro recorded; fix #${n} is on the line`
            : "retro recorded; no fix filed",
        });
        after = `; ${item.id} is ${next.station}`;
      }
    }
    s.items[item.id] = next;
    save(s);
    console.log(
      `retro recorded for ${item.id}: ${f.cause}${f.issue ? ` (#${f.issue})` : ""}${f.fix ? `; fix: ${String(f.fix).trim()}` : ""}${action ? `; action: ${JSON.stringify(action)}` : ""}${after}`,
    );
  },

  // The machine's log of factory changes (changes.mjs), with this project's own, oldest first.
  changes(f) {
    const list = listChanges(P.name);
    if (f.json) return console.log(JSON.stringify(list, null, 2));
    if (!list.length) return console.log("no changes logged yet");
    for (const c of list) console.log(changeLine(c));
  },

  // The coordinator's verdict on a change: `factory change verdict <n> "<text>"`.
  change(f) {
    const [what, n, ...words] = f._;
    if (what !== "verdict")
      throw new Error('factory change verdict <n> "<text>"');
    const c = setVerdict(n, words.join(" "));
    console.log(changeLine(c));
  },

  measures(f) {
    // Every session's tokens, at the plan's rates, and by model.
    const tokensLine = (t) => {
      const n = (k) => `${(k / 1e6).toFixed(1)}M`;
      const usd = (c) => `$${c.toFixed(2)}`;
      const all = (x) => x.input + x.cacheWrite + x.cacheRead + x.output;
      return `tokens ${n(all(t.total))}, ${usd(t.total.cost)} at plan rates (rework ${usd(t.byRework.rework.cost)})${Object.entries(
        t.byModel,
      )
        .map(
          ([model, x]) => `\n  ${model.padEnd(12)} ${n(all(x))} ${usd(x.cost)}`,
        )
        .join("")}`;
    };
    // Resumed against fresh rebuilds (measures.mjs, rebuildTotals).
    const rebuildLines = (r) => {
      if (!r.resumed.count && !r.fresh.count)
        return "rebuilds (resumed vs fresh): no rebuilds yet";
      const usd = (c) => (c === null ? "-" : `$${c.toFixed(2)}`);
      return `rebuilds (resumed vs fresh, at plan rates)${["resumed", "fresh"]
        .map(
          (k) =>
            `\n  ${k.padEnd(7)}  ${r[k].count} · mean ${usd(r[k].meanCost)} a rebuild · mean ${usd(r[k].meanToMerge)} to merge · bounced again ${r[k].bouncedAgain}`,
        )
        .join("")}`;
    };
    const m = gatherMeasures(load());
    if (f.json) return console.log(JSON.stringify(m, null, 2));
    console.log(`Last ${m.window} merged items
  escape rate        ${m.escapeRate}  (merged items needing any fix within 30 days)${m.escaped.length ? ` ${m.escaped.join(", ")}` : ""}
  repeat-cause rate  ${m.repeatCauseRate}  (rework whose cause a retro had already fixed)
  first-pass yield   ${m.firstPassYield}  (no bounce, no CI fix, no change asked, no drift stop)
  bounces ${m.bounces} · CI fixes ${m.ciFixes} · drift stops ${m.contractStops}
main: ${m.mainGreen} of the last finished CI runs green
holds ${m.holds.total} (${HOLD_CLASSES.map((c) => `${m.holds.byClass[c] ?? 0} ${c}`).join(" · ")})${Object.entries(
      m.holds.byStation,
    )
      .map(
        ([st, by]) =>
          `\n  ${st.padEnd(12)} ${Object.entries(by)
            .map(([c, n]) => `${n} ${c}`)
            .join(", ")}`,
      )
      .join("")}
repaired ${m.holds.repaired.engine} by the engine · ${m.holds.repaired.repair} by a repair · ${m.holds.repaired.owner} by the owner
returns ${m.returns.total}${Object.entries(m.returns.byStation)
      .map(([st, n]) => `\n  ${st.padEnd(12)} ${n}`)
      .join("")}
scenarios wrong ${m.scenariosWrong.length ? m.scenariosWrong.reduce((n, x) => n + x.total, 0) : "none"}${m.scenariosWrong
      .map(
        (x) =>
          `\n  ${x.id.padEnd(12)} ${x.total} (${Object.entries(x.by)
            .map(([who, n]) => `${n} ${who}`)
            .join(", ")})`,
      )
      .join("")}
time at each station${Object.entries(m.time.byStation)
      .sort(([a], [b]) => STATIONS.indexOf(a) - STATIONS.indexOf(b))
      .map(
        ([st, t]) =>
          `\n  ${st.padEnd(12)} working ${minutes(t.working)} · waiting for the owner ${minutes(t.owner)} · waiting for a slot ${minutes(t.slot)} · idle ${minutes(t.idle)}`,
      )
      .join(
        "",
      )}${m.tokens ? `\n${tokensLine(m.tokens)}` : ""}${m.rebuilds ? `\n${rebuildLines(m.rebuilds)}` : ""}${Object.entries(
      m.firstTurn ?? {},
    )
      .map(([r, x]) => `\nfirst turn: ${r} ${(x.mean / 1000).toFixed(1)}k`)
      .join("")}`);
  },

  status(f) {
    const s = load();
    if (f.json)
      return console.log(
        JSON.stringify({ ...s, home: paths.state() }, null, 2),
      );
    // One item: its line, then its history, each event with its summary and detail.
    if (f._[0]) {
      const item = s.items[f._[0]];
      if (!item) throw new Error(`no item ${f._[0]}`);
      console.log(print(item, stagePlan(s).waits[item.id]));
      console.log(`factory: ${factoryId(item)}`);
      if (item.waiting) console.log(holdLines(s, item).join("\n"));
      const live = readRecords(shared(), item.id).filter((r) => isLive(r));
      console.log(
        live.length
          ? live.map((r) => `live session: ${sessionLine(r)}`).join("\n")
          : "no live session",
      );
      for (const h of item.history ?? []) {
        console.log(
          `\n${h.at}  ${h.event}${h.station ? ` (${h.station})` : ""}`,
        );
        if (h.summary) console.log(`  ${h.summary}`);
        if (h.detail) console.log(String(h.detail).replace(/^/gm, "    "));
        // The checks' flaky tests and those failing on main too (#298).
        if (h.flaky?.length)
          console.log(
            [
              "  flaky:",
              ...h.flaky.map((t) => `    ${t.file}: ${t.name}`),
            ].join("\n"),
          );
        for (const m of h.alsoOnMain ?? [])
          console.log(
            [
              `  also failing on main at ${String(m.sha).slice(0, 7)} (${m.check}${m.issue ? `, #${m.issue}` : ""}):`,
              ...m.tests.map((t) => `    ${t}`),
            ].join("\n"),
          );
      }
      return;
    }
    const factories = factoriesOf(P);
    const main = factories.find((x) => x.id === "main") ?? factories[0];
    console.log(
      `line ${s.line} · ${parallelOf(s, main)} at a time · browsers ${poolSize("browser", s)} at a time · ranking ${s.ranking.join(", ") || "none"}`,
    );
    const m = machineNow(s);
    console.log(
      `machine: sessions ${m.busy} of ${sessionsCap()} · ${poolStatus(s).map(poolLine).join(" · ")}`,
    );
    console.log(engineLine(s));
    refreshNeeds(s, null, true, false);
    const plan = stagePlan(s);
    const items = order(open(s), plan.ranking, plan.pulls, plan.unblocks);
    // The open issues feed doesn't add yet, as feed or queue last read them: those waiting on a
    // step (`issueNeeds`) or on another issue (`issueBlocks`, issue #70).
    const held = [
      ...(s.issueNeeds ?? []),
      ...Object.entries(s.issueBlocks?.issues ?? {})
        .filter(
          ([n]) => !(s.issueNeeds ?? []).some((x) => x.issue === Number(n)),
        )
        .map(([n, x]) => ({ issue: Number(n), title: x.title })),
    ].filter((x) => !s.items[`i${x.issue}`] && plan.waits[`i${x.issue}`]);
    if (!items.length && !held.length) console.log("No open items.");
    const itemLines = (list) => {
      for (const i of list) {
        console.log(print(i, plan.waits[i.id]));
        if (i.waiting) console.log(holdLines(s, i).join("\n"));
      }
    };
    // With a factories.ts, each factory in its order: a heading, then its open items (factories.mjs).
    if (!P.factoriesFile) itemLines(items);
    else {
      const groups = new Map(
        factories.map((x) => [x.id, { factory: x, items: [] }]),
      );
      for (const i of items) {
        const x = factoryOf(P, i);
        if (!groups.has(x.id)) groups.set(x.id, { factory: x, items: [] });
        groups.get(x.id).items.push(i);
      }
      for (const { factory, items: list } of groups.values()) {
        console.log(
          `factory ${factory.id} (${factory.name}): ${parallelOf(s, factory)} at a time, ${workingIn(s, P, factory).length} working`,
        );
        itemLines(list);
      }
    }
    for (const x of held)
      console.log(
        `${`i${x.issue}`.padEnd(8)} ${plan.waits[`i${x.issue}`].padEnd(11)} ${x.title ?? `issue #${x.issue}`} (open issue, not added yet)`,
      );
    const waiting = deployable(s);
    const last = s.deploy?.last;
    if (waiting.length || deployRunning(s))
      console.log(
        `\n${waiting.length} merged, waiting to deploy${deployRunning(s) ? " (deploying now)" : last && !last.ok ? ` (the last deploy failed at ${last.at}: ${last.log})` : ""}`,
      );
    for (const i of waiting) console.log(print(i));
  },
};
