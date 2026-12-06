def edit(p, pairs):
    s=open(p).read()
    for old,new in pairs:
        assert old in s, (p, old[:80])
        s=s.replace(old,new,1)
    open(p,'w').write(s)

edit('factory/changes.mjs', [('''// `{ kind: "slots", pool, to }` or an issue action `{ kind: "issue", number }`. Anything else is
// refused, naming what is wrong.
export function parseAction(text) {
  let a;''','''// `{ kind: "slots", pool, to }` or an issue action `{ kind: "issue", number }`. The bare word
// `issue` is the issue action on the retro's `--issue` (`issue`, needed). Anything else is
// refused, naming what is wrong.
export function parseAction(text, { issue } = {}) {
  if (String(text).trim() === "issue") {
    const n = Number(String(issue ?? "").replace("#", ""));
    if (!(Number.isInteger(n) && n > 0))
      throw new Error(
        "--action issue needs --issue <n>: the fix issue the retro filed",
      );
    return { kind: "issue", number: n };
  }
  let a;''')])

edit('factory/cmd-records.mjs', [
('''import { HOLD_CLASSES, order, STATIONS } from "./machine.mjs";''','''import { addItem } from "./cmd-queue.mjs";
import {
  apply,
  HOLD_CLASSES,
  noteLast,
  order,
  STATIONS,
  troubles,
} from "./machine.mjs";'''),
('''  // The quick retro's verdict on one item: the cause class, and the factory-fix issue it opened.
  retro(f) {''','''  // The quick retro's verdict on one item: the cause class, and the factory-fix issue it opened.
  // On an item at the Retro station (README.md, "Retros") it is also the station's end: an issue
  // action's issue is added to the line (as `factory add issue`), and the item is done; an add
  // refused holds it at retro for the coordinator, with the refusal's words. No action: done.
  retro(f) {'''),
('''    if (f.fix === true || (f.fix !== undefined && !String(f.fix).trim()))
      throw new Error('retro --fix "<the fix in words>"');
    // The structured fix a button can act on, checked before anything is saved.
    const action =
      f.action === undefined
        ? null
        : f.action === true
          ? parseAction("")
          : parseAction(f.action);
    s.items[item.id] = {
      ...item,
      retro: {
        ...item.retro,
        doneAt: new Date().toISOString(),
        cause: String(f.cause),
        issue: f.issue ? Number(String(f.issue).replace("#", "")) : undefined,
        detail: f.detail,
        fix: f.fix === undefined ? null : String(f.fix).trim(),
        action,
        applied: null,
      },
    };
    save(s);
    console.log(''','''    if (f.fix === true || (f.fix !== undefined && !String(f.fix).trim()))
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
    console.log('''),
('''${action ? `; action: ${JSON.stringify(action)}` : ""}`,''','''${action ? `; action: ${JSON.stringify(action)}` : ""}${after}`,'''),
])
