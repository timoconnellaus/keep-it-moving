# Factories

A **factory** is a software factory's face in kim. A headless engine on the owner's machine (any script driving agent sessions) moves work items through stations; it pushes its whole state to kim after each change. The owner watches the floor in kim, reorders stages, stops and restarts the line, and answers gates (a recorded walkthrough, a round of mockups, a decision the factory can't make alone). kim keeps only the owner's own inputs and hands each one to the engine as an event.

The engine that runs a factory for a project lives in this repository too: [`factory/`](../factory/README.md) (not part of the published `kim` package).

This file is the contract between the service and the screens: the data the web app receives, the routes it calls, and where the screens are. The schemas themselves are in [`src/shared/factory.ts`](../src/shared/factory.ts); [`docs/factory/example-state.json`](factory/example-state.json) is a full snapshot with the mockups' sample data (a test checks it stays valid).

## Who owns what

| Data                                                                                                | Owner              | How it moves                                                                                 |
| --------------------------------------------------------------------------------------------------- | ------------------ | -------------------------------------------------------------------------------------------- |
| Stations, line state, measures, items (with history), stages (with steps and notes), backlog, gates | The engine         | `kim factory push` replaces the whole snapshot; `kim factory gate` adds or replaces one gate |
| Stage ranking, line stop/run, comments pinned to a walkthrough, gate decisions                      | The owner (in kim) | Kept by kim; each change is queued as an event for `kim factory wait`                        |
| CI results, PRs closed or merged, pushes to the default branch                                      | GitHub             | The factory's webhook; queued as `github.*` events                                           |

One factory per project (the git remote, as for interviews). A workspace holds up to 20.

## Screens

Agreed mockups: home, floor-b (list, the default), floor-a (board), stage-order, video-gate, mockup-gate, item, notification. The decision gate follows the other gates' layout.

| URL                           | Screen                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Data                                                             |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `/`                           | **Home**: heading "Home", a **Factories** list above the interviews                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | `GET /api/browser/overview` → `factories: FactorySummary[]`      |
| `/f/<factory>`                | **Floor**: List (default) or Board, a switch remembered per viewer (`localStorage`, wrapped in try/catch); on a phone always the list. With two or more `factories`, each is a region named for it (its heading, `<parallel> at a time · <working> working`, its own **At a time** field sending `{ to, factory }`, its own "Items at each station" links over its stations as columns, stacked on a phone, and its items); "Waiting for you" stays one list above them, each row naming its factory, and the line row keeps only Stop/Run. One factory (or none) is the floor as before                                                                                                                                                     | `FactoryView`                                                    |
| `/f/<factory>/stages`         | **Stage order**: drag to reorder; finished stages listed below, not draggable                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | `state.stages`, `order`, `owner.ranking`                         |
| `/f/<factory>/backlog`        | **Backlog** (a project with no stages; the floor links it as "Backlog · n"): the open factory issues not yet items, in the order the feed adds them, under Bugs, Factory fixes and Changes; each row its place, its title linking to the issue on GitHub, its number, "Next" on the first that waits on nothing, what it waits on, and "Needs a mockup". Read only                                                                                                                                                                                                                                                                                                                                                                           | `state.backlog`                                                  |
| `/f/<factory>/stages/<stage>` | **Stage**: its title and progress, its summary (Markdown), what is moving now, every step with its state and a link to its item, and its spec rendered as agreed, with Open on GitHub. Opened at `#step-<id>` (from an item's "Stage 91, step 3"), that step is scrolled into view and marked                                                                                                                                                                                                                                                                                                                                                                                                                                                | `state.stages[s]`, its `spec` blob                               |
| `/f/<factory>/items/<item>`   | **Item**: stations strip, history (All / Yours / Failures), summary, the owner's gates                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `state.items[i]`, `owner.decisions`, `state.gates`               |
| `/f/<factory>/gates/<gate>`   | **Gate**: the walkthrough (video), the mockup rounds, or a decision's question, context and options                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | `state.gates[g]`, `owner.comments`, `owner.decisions`            |
| `/f/<factory>/sessions/<id>`  | **Session**: an agent session as a chat (the snapshot, then live lines and what the agent is typing while it is open): the owner's messages on the right, the agent's on the left, its tool calls folded into steps, each approval's answer at the call it settled, once stopped a reply box under the last message, and docked at the bottom its approval card and a status line                                                                                                                                                                                                                                                                                                                                                            | `sessions[i]`, the snapshot, `/ws/factories/<id>/sessions/<sid>` |
| `/f/<factory>/chat`           | **Chat**: the owner's chat with the coordinator beside a canvas (mockups in `.kim/mockups/factory-chat/`). The chat: the open drafts on top, then by time the owner's messages, the coordinator's replies (Markdown, the drafts, proposals and items they name as chips that open on the canvas), its updates gathered between two messages (folded to one line on a phone) and each update that needs the owner on its own; a message box at the foot. The canvas: tabs for the documents opened (at most four), the board and Your turn; a draft with its confirm (Add this to the line?) at its foot, a proposal as its change with Confirm changes, an item, an interview. On a phone a chip opens its document in a sheet over the chat | `view.chat`, `state.chat`, `waiting`                             |

The floor fills the window (no centred card). On it:

- **An item opens in a sheet** (`ItemSheet.tsx`: at the side, from the bottom on a phone) that shows the item's page (`ItemView` from `Item.tsx`). The address says which (`/f/<factory>?item=<item>`), so Back closes it, as do Escape and a click outside; "Full page" in the sheet, and the arrows on each card and row, open `/f/<factory>/items/<item>`.
- **Every station folds**, on the board (to a rail) and in the list (to its heading). With no choice stored, a station with nothing in it and a resting place (done, dropped) start folded and the rest open; the owner's choices are kept per factory in `localStorage` (`kim:factory:folds:<factory>`), and a choice that matches the default again is forgotten.
- **A card that waits for the owner** (an item in `waiting`: at an open gate, blocked with a reason, or with a session asking approval) has a yellow edge and a "Waiting for you" band saying what for; the heading counts them. A hold classed `factory` or `spec` isn't the owner's: it is left out of `waiting`, and no agent has it either. Such an item is **held** (`itemState`): its card and row wear a grey badge saying on whom ("With the coordinator: a factory fix", "Waiting on the coordinator") instead of the agent's dot (on a board card, a badge that doesn't fit beside the kind and id moves to a line of its own under them, inside the card, its words wrapping rather than cut off), its page that badge instead of "Agent working", its activity what it waits for ("Waiting on the coordinator: …", or for a factory fault "With the coordinator (a factory fix): …", led by "the coordinator must feed #<n>" for a fix issue no item builds), and the floor counts it as held ("2 in progress · 1 held"), not in progress or waiting for you.
- **Merged items waiting to deploy** (`state.deploy.waiting`) get a banner at the top ("Waiting to deploy", `DeployBanner` in `parts.tsx`): "2 merged, waiting to deploy", the items listed, and one **Deploy** button (`POST …/deploy`). While a deploy runs, or the owner's press is newer than the engine's last push (`owner.deploy`), the button is disabled and says Deploying. After a failed deploy the banner says when ("The deploy failed 5 min ago") and the button is **Retry**. With nothing waiting there is no banner. Those items count as done, not as an agent's.

The Worker serves the app (`index.html`) for every `/f/…` path, and `src/web/main.tsx` hands those to `src/web/factory/FactoryApp.tsx`. The screens are in `src/web/factory/`: `Floor.tsx`, `StageOrder.tsx`, `Backlog.tsx`, `Stage.tsx`, `Item.tsx`, `Gate.tsx` (`VideoGate.tsx`, `MockupGate.tsx`, `DecisionGate.tsx`), `Session.tsx`, the `useFactory(id)` hook, their shared parts (`parts.tsx`), what they work out from a view (`logic.ts`, tested in `tests/factory-ui.test.tsx`) and their styles (`factory.css`); the Factories list is `HomeFactories.tsx`, on `src/web/Home.tsx`. Push notifications (`src/web/public/sw.js`) open the URLs above; on a phone a walkthrough opens at its phone-width recording.

To look at the screens with the example, run a local Worker and put the example on it (it needs `ffmpeg`, for the recordings):

```sh
npm run build
npx wrangler dev --local --host localhost --port 8787 --var DEV_EMAIL:you@example.com --var PUBLIC_URL:http://localhost
node scripts/factory-example.mjs http://localhost:8787   # in another terminal; prints the factory's address
```

## Reading a factory

`GET /api/browser/factories/<id>` returns a `FactoryView`; `GET /api/browser/overview` lists each factory's `FactorySummary` beside the interviews (`sessions`). Both are sealed in an encrypted account: open them with `encryption.unseal(value)` from `src/web/keys.ts`, as the interview pages do. A field the browser can't open reads as `🔒 Encrypted`.

```ts
interface FactorySummary {
  id: string;
  title: string; // sealed
  kid: string | null; // the factory's key id; null when not encrypted
  url: string; // https://…/f/<id>
  project: { id; key; name; color } | null; // plain
  line: Snapshot["line"] | null; // what the engine says: running or stopped (reason, since), parallel (parallelSince), working
  ownerLine: {
    state: "running" | "stopped";
    reason: string | null;
    at: string;
  } | null; // the owner's last stop/run
  ownerParallel: { to: number; at: string } | null; // the owner's last number at a time, 1 to 10
  ownerParallels: Record<factoryId, { to: number; at: string }>; // the owner's last number for each named factory; pending on that factory until its `factories[].parallel` equals `to`
  current: { id; title; built; total } | null; // the first in-progress stage in the owner's order
  counts: { items: number; byStation: Record<stationId, number> }; // every station, in floor order
  waiting: FactoryWaiting[]; // newest first
  pushedAt: string | null;
  lastActivity: string;
}

interface FactoryWaiting {
  item: string; // item id
  title: string; // the item's title (sealed)
  station: string; // the station it waits in
  reason: string; // sealed, e.g. "Watch the walkthrough"
  since: string;
  gate: string | null; // null: blocked without a gate ("An item can't go on without you")
  gateType: "video" | "mockup" | "decision" | null;
  options: number | null; // a mockup gate's options this round, or a decision gate's options
  pick: string | null; // the critic's pick's label, e.g. "B" (sealed)
  question: string | null; // a decision gate's question (sealed); null for other gates
}

interface FactoryView extends FactorySummary {
  state: Snapshot | null; // null until the engine's first push
  order: string[]; // stage ids in the order the factory works them: the owner's ranking, then the engine's
  owner: {
    ranking: { stages: string[]; at: string } | null;
    comments: FactoryComment[]; // walkthrough comments, decided or not
    decisions: FactoryDecision[];
    deploy: { at: string } | null; // the owner's last Deploy or Retry
  };
  webhook: {
    configured: boolean;
    lastDelivery: string | null;
    lastEvent: string | null;
  }; // as of this state
  engine: { watching: boolean; seenAt: string | null }; // as of this state: an engine's `factory wait` was open; when it last waited or pushed
  createdAt: string;
}
```

An item that waits at a gate the owner has decided (in the current round) is no longer in `waiting`, even before the engine moves it on. A stopped line is not "waiting for you"; the floor shows it as a banner (`line.reason`). When `ownerLine` is newer than `line.since` and differs from `line.state`, the engine hasn't taken the owner's stop or run yet: show it as pending ("Stopping…"). Likewise the number at a time: while `ownerParallel.to` differs from `line.parallel` and is newer than `line.parallelSince` (or that is null), the line row says "3 → 5, waiting for the factory"; a `parallelSince` newer than the request (the machine's own `factory parallel`) wins. While more items run (not at a terminal station, not `queued`) than `line.parallel`, it says "5 running, 3 at a time: no new items until 2 finish"; nothing running is stopped. When the machine's session cap (`machine.sessions.max`) is lower than the number, it says the machine is what limits it.

### The snapshot

`state` is exactly what the engine pushed, after defaults. Text fields (marked _text_) are sealed in an encrypted account; everything else is plain. The push seals every string except those under a plain key (`PLAIN_KEYS` in `src/shared/factory.ts`: ids, times, states, a hold's `class`, an item's `factory`, a factory's `stations`), and the sealed schema must take what it seals. `tests/factory-sealed-fields.test.ts` checks the two agree: it fills every field of a snapshot and a gate (a new field fails it until the fixtures in `tests/helpers/sealedFields.ts` fill it), seals them as a push does, and names each path the sealed schema refuses.

- `stations[]`: `{ id, label (text), terminal }`, in floor order. Terminal stations (done, dropped) hold finished items: the floor shows the last few and "Show N more".
- `factories[]`, in the project's definition order (one, `main`, for a project without a definition): `{ id, name (text), stations[] (the station ids it runs), parallel, working }`. `parallel` is the owner's number for the factory when they set one, else its definition's; `working` counts the factory's items that are neither queued nor finished. A snapshot without it reads as `[]`.
- `line`: `{ state: "running" | "stopped", reason (text|null), since, parallel, parallelSince (ISO|null: when the engine's number was last set), working }`: "Running · 3 at a time · 3 sessions working now".
- `machine` (or null): the machine the engine runs on, which every project on it shares. `{ pools[]: { name (text), size, running, waiting }, sessions: { busy, max } | null }`: each slot pool (heavy commands such as e2e or integration tests wait for a slot in theirs) and the items every project works against the machine's cap. The line bar shows it after the line's detail: "Sessions 18 of 20 on this machine · heavy: 3 running, 1 waiting · browser: 1 running".
- `measures`: `{ window (text, "last 30 days"), list[]: { id, label, value, detail } }` (all text but `id`): the four tiles.
- `items[]`:
  - `id` ("F-112"), `title`, `kind` (text: feature, bug, change, factory…), `station`, `factory` (the id of the factory in the project's definition the item runs in; `"main"` from an engine that sends none), `activity` (the line under the title: "Walkthrough recorded in 3 parts"; for an item in the merge queue its place, "2nd to merge", with "· paused: main is red" while main's CI is red; for an item whose CI fixer found main red, "Waiting for main's CI: main is red"; none of these is a hold), `updatedAt`.
  - `startedAt`, `finishedAt` (set when it reaches done or dropped) `tokens` (the total its agent sessions used, cache reads included) and `kinds` (the same tokens by kind: `{ input, cacheWrite, cacheRead, output }`, whole numbers that sum to `tokens`), each optional and null when the engine doesn't send it. A card shows how long it has run (`finishedAt`, or now, minus `startedAt`: "3h 10m") and its tokens: with `kinds`, "600k in · 69k out · 93% cached" (in is fresh input and cache writes; the cache hit is cache reads over all input, rounded down), else the total ("850k tokens"), and neither when it is null. The item's summary shows the time, then In, Out and Cached rows (each with its full numbers on hover: "8,500,000 of 9,100,388 input tokens from the cache"), or a Tokens row from an engine before `kinds`.
  - `retro: { troubles (text[]), cause (text|null), issue (number|null), fix (text|null), action, applied: { at, change } | null, url (text|null), followed: { state: "line"|"off"|"merged", station (id|null), reason (text|null) } | null } | null`: the item's retro, non-null for an item at the Retro station (after Merge, for an item merged with trouble) or with a recorded retro. `troubles` is what went wrong (`1 CI fix`); `cause` is null until the retro is recorded; `url` is the filed issue's page; `followed` is how that issue is getting on: its own item on the line (`line`, at `station`), merged (`merged`), or not on the line (`off`, `reason` saying why: the add's refusal, dropped, or not added yet), null with no issue. An older engine's retro (no `troubles`, `url` or `followed`) reads as `[]`, null and null. The item page shows it on a Retro tab beside History: the troubles, the cause, the fix, the issue as a link, `#301 at Build` / `#301 merged` / `#301 not on the line: <why>`, and `no fix filed` without an action. `action` is the fix the owner can apply from kim: `{ kind: "slots", pool (text), to (whole, at least 1) }`, `{ kind: "issue", number (positive) }` (the factory-fix issue the retro filed; its button links to it), or null; any other is refused. `applied` is set once the engine has applied it, with the number of the change it logged.
  - `waiting: { reason (text), since, gate (id|null), class (factory|spec|product|null), repeat (bool), prevent (text|null), issues[] (numbers), behind[] (text) } | null`. `class` is what kind of hold it is (the engine's README, "Holds"; null from before holds were classed, taken as the owner's): only a `product` hold is listed in `waiting`. `repeat`: it repeats the hold before it, so no retry is offered. `prevent`: what would have prevented it. `issues`: the factory-fix issues it waits on. `behind`: what waits behind it ("i9: Its title", "Stage 92, step 1: Its title").
  - `source` (text: "Stage 91, step 5"), `stage` (a stage id or null).
  - `pr: { number, url (text), state: open|merged|closed|null } | null`.
  - `counts: { bounces, ciFixes, changesAsked }`, `tags[]` (text: "Pulled forward for Stage 91", "Pulled forward for issue #720", or "Waits on 89.5" for a queued issue that waits on a stage step not yet built, whose `activity` says the same).
  - `history[]`, oldest first: `{ at, type (the engine's event id), title (text: "Verify failed"), station, summary (text|null: one plain sentence for the owner; when set, the page shows it and folds the whole detail under "Full finding"), detail (text, Markdown; without a summary, its first paragraph, or its first sentences when that paragraph is long, lead and the rest folds), actor: owner|agent|engine|github, outcome: ok|fail|null, tag (text: "Bounce 1"), sessions[]: { title, agent, duration, url } (text), links[]: { label (text), url (text|null), gate (id|null) } }`. A `resolve` the coordinator sent is titled "Dealt with by the coordinator", actor `engine` (the owner's stays "Dealt with"); one a repair session sent (the engine's README, "Holds") is "Dealt with by a repair", actor `engine`. A repair's own entries are `repair` ("A repair session started"), `repair-failed` ("The repair couldn't clear it", outcome `fail`) and `escalate` ("Handed to the owner", the hold now `product`, its detail the question). "Yours" is `actor === "owner"`; "Failures" is `outcome === "fail"`. A link with a `gate` opens that gate ("See the options", "Open the recording").
  - `links[]` and `summary[]: { label, value, detail }` (text): the item page's summary ("Queued to merged · 6 h 53 min"; for an item in the merge queue, `{ label: "Merge queue", value: "2nd to merge", detail: "paused: main is red" | null }`).
- `stages[]`, in the engine's order (the unfinished, a stage with a step pulled forward for an issue first, then the finished, highest number first; 200 at most): `{ id, title (text), state: not-started|in-progress|finished, finishedAt, summary (text, Markdown, at most 2,000 characters, or null), spec ({ blob, contentType: "text/markdown" }: the spec file, or null when it is over 1 MB), url (text: the spec on GitHub, `https://github.com/<repo>/blob/<mainBranch>/<file>`, or null), steps[]: { id, title (text), state: built|building|pulled|not-built, note (text), item (the step's open item, else the done item that finished it last; null without one) }, notes[]: { label, title, detail } (text) }`. A note is one line of the stage-order mockup: "Needs Stage 89, step 3 · Job card: record page · step 5 puts a quote on a job card".
- `backlog[]`, in the order the feed adds them (bugs, factory fixes, then changes; within each, GitHub's order; 500 at most): `{ issue (number|null), title (text), kind: bug|factory|change|step, screens, mockupAgreed, waits (text|null: "waits on 89.5"), url (text|null: the issue on GitHub), stage, step (a stages project's ready step, `kind: "step"`, has these and no issue) }`: the open GitHub issues labelled `factory` the engine last read (`factory queue`, `factory feed`) that are not yet items, at any station. A snapshot without it reads as `[]`. In a sealed factory `kind` and `step` are sealed with the text (neither is a plain key).
- `changes[]`, oldest first: `{ n, at, kind: engine|parallel|sessions|slots|models, text (text: "parallel 3 → 5"), verdict (text|null) }`: the engine's numbered log of factory changes (the machine's, and this project's own), each with when it took effect and the coordinator's one-line verdict once written (the engine's README, "The change log"). A snapshot without it reads as `[]`. In a sealed factory `kind` is sealed with the text.
- `chat`: `{ drafts[], proposals[], updates[] }`, the coordinator's records for the chat (see "The chat"); a snapshot without it reads as all empty. `drafts[]`: `{ id ("d1"), title (text), kind: change|bug|factory, size: small|normal|large|null, screens, waits[] (issue numbers it waits behind), examples[] (text, at most 15), mockups[]: { name (text), agreed } (at most one agreed; the rest not chosen), state: drafting|filed|dropped, issue (its number once filed, else null), at, updatedAt }`. `proposals[]`: `{ id ("p1"), item, field: kind|title, to (text), detail (text|null), state: proposed|applied|failed, at }`. `updates[]`: `{ id ("u1"), at, text (text), item (id|null), needsOwner, settled }`: one with `needsOwner` and not `settled` is in Your turn.
- `deploy`: `{ waiting: [item ids], running, last: { at, ok, sha } | null }`, all plain: the items merged and waiting for the owner's Deploy (at the engine's Deployable station), whether a deploy runs now, and how the last one went. Its log stays with the engine. A snapshot without it reads as nothing waiting; an id in `waiting` must be an item.
- `gates[]`: `{ id, item, type: video|mockup|decision, title (text), status: open|closed, openedAt, closedAt, round, summary (text), by: session|null, video, mockup, decision }`. Only the field of the gate's type is set; the others are null.
  - `video.parts[]`: `{ id, title (text), seconds, scenes[]: { at (seconds), text (text) }, videos[]: { width: desktop|phone, px, blob, contentType, seconds } }`.
  - `mockup`: `{ maxRounds, rounds[]: { round, request (text: what the owner asked for), pick (the critic's option id), options[]: { id, label (text: "A"), title (text), blob, contentType, overall, scores[]: { criterion (text), score }, strongest (text), weakest (text) } } }`. `round` on the gate is the round the owner decides now; earlier rounds are kept for reference.
  - `decision`: `{ question (text), context (text, Markdown: the finding, why it stopped), options[]: { id, label (text: "Send back to build"), detail (text|null), primary (the engine's suggestion, marked "Suggested", and chosen to start with unless it needs a comment), needsComment (the owner must say why) } }`, 2 to 5 options with different ids. For an item the factory can't take on alone: stuck after too many bounces, a blocked session. `round` works as for other gates: the engine may open a new round on the same gate id. The page shows the question, the context as Markdown, the options as choice rows, a comment field (required when the chosen option needs it) and one button, "Decide" until an option is chosen and then its label; the floor's and item page's button for it is "Decide", with the item's waiting reason beside it.

### The owner's inputs

```ts
interface FactoryComment {
  id;
  gate;
  round;
  part;
  width: "desktop" | "phone";
  seconds;
  text /* sealed */;
  at;
}

interface FactoryDecision {
  gate;
  item;
  round;
  type: "video" | "mockup" | "decision";
  decision: "approve" | "changes" | "pick" | "another-round" | "choose";
  option: string | null; // the picked mockup option, or the chosen decision option
  comment: string | null; // sealed
  comments: Array<{ part; width; seconds; text }>; // the walkthrough's comments, as sent
  at: string;
  undoUntil: string | null; // the Undo button shows until then; null once the engine may have it
}
```

## Changing things

Every write is same-origin from the page (the hub refuses cross-site writes). Errors come back as `{ error }` with 400 (bad input), 403 (`Limit reached: …`), 404 (`Factory not found`, `Gate not found`) or 409. In an encrypted factory, seal every text the owner writes with `encryption.sealFor(view.kid, text)`: the hub refuses plain text there.

| Route                                                                | Body                                                                                                                                                                                                                                                                                                                                                                            | What it does                                                                                                                                                                                                                                                                                                                  |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/browser/factories/<id>/ranking`                           | `{ stages: [stageId, …] }`                                                                                                                                                                                                                                                                                                                                                      | The owner's order (any subset of the snapshot's stage ids; the rest follow in the engine's order). Event `ranking.changed`. Returns `{ stages, at }`.                                                                                                                                                                         |
| `POST /api/browser/factories/<id>/line`                              | `{ state: "stopped", reason }` or `{ state: "running" }`                                                                                                                                                                                                                                                                                                                        | Stop (with a reason) or run the line. Event `line.stopped` / `line.running`.                                                                                                                                                                                                                                                  |
| `POST /api/browser/factories/<id>/parallel`                          | `{ to, factory? }`, a whole number 1 to 10, and optionally a factory id (`main` when none)                                                                                                                                                                                                                                                                                      | The owner's number at a time, kept as `ownerParallel` (`{ to, at }`), or with `factory` as `ownerParallels[factory]`, so one factory's number never shows on another. Event `parallel.changed` (with `factory` when given). Anything else: 400 `{ error: "1 to 10" }`, nothing kept or queued.                                |
| `POST /api/browser/factories/<id>/gates/<gate>/comments`             | `{ part, width, seconds, text }`                                                                                                                                                                                                                                                                                                                                                | A comment pinned to a moment of the walkthrough's current round. Returns the `FactoryComment`. Refused once the round is decided.                                                                                                                                                                                             |
| `DELETE /api/browser/factories/<id>/gates/<gate>/comments/<comment>` |                                                                                                                                                                                                                                                                                                                                                                                 | Removes one, before the decision.                                                                                                                                                                                                                                                                                             |
| `POST /api/browser/factories/<id>/gates/<gate>/decision`             | video: `{ decision: "approve" }` or `{ decision: "changes", comment? }` (needs a comment pinned or `comment`); mockup: `{ decision: "pick", option, comment? }` or `{ decision: "another-round", comment }` (refused at `maxRounds`); decision: `{ decision: "choose", option, comment? }` (refused for an unknown option, or without a comment when the option `needsComment`) | The owner's decision on the gate's current round, carrying the round's comments. Returns the `FactoryDecision`. The engine gets `gate.decided` 10 seconds later.                                                                                                                                                              |
| `POST /api/browser/factories/<id>/deploy`                            | `{}`                                                                                                                                                                                                                                                                                                                                                                            | The owner's Deploy (or Retry): event `deploy.requested` with `{ waiting }`, the ids the snapshot shows waiting. The engine decides: nothing when none waits or a deploy runs. Returns `{ at, waiting }`.                                                                                                                      |
| `POST /api/browser/factories/<id>/fixes`                             | `{ item }`                                                                                                                                                                                                                                                                                                                                                                      | The owner applies an item's retro fix: event `fix.requested` with `{ item }`. The engine applies a slots action once (as `factory slots <pool> <to>`, logging the change) and nothing for any other; each press queues one event. 400 without `item`, 404 for an item the last snapshot doesn't have. Returns `{ at, item }`. |
| `POST /api/browser/factories/<id>/chat`                              | `{ text }` (at most 10,000 characters)                                                                                                                                                                                                                                                                                                                                          | The owner's message in the chat (see "The chat"): kept, then handed to the coordinator. Returns the entry.                                                                                                                                                                                                                    |
| `POST /api/browser/factories/<id>/drafts/<draft>/confirm`            | `{}`                                                                                                                                                                                                                                                                                                                                                                            | The owner's Add to the line on a draft still drafting: event `draft.confirmed` with `{ draft }`. 404 for a draft the snapshot doesn't have, 400 for one filed or dropped. Returns `{ at, draft }`.                                                                                                                            |
| `POST /api/browser/factories/<id>/proposals/<proposal>/confirm`      | `{}`                                                                                                                                                                                                                                                                                                                                                                            | The owner's confirm of a proposal still proposed: event `proposal.confirmed` with `{ proposal }`. Returns `{ at, proposal }`.                                                                                                                                                                                                 |
| `DELETE /api/browser/factories/<id>/gates/<gate>/decision`           |                                                                                                                                                                                                                                                                                                                                                                                 | Undo, within those 10 seconds ("Too late to undo" after).                                                                                                                                                                                                                                                                     |
| `GET /api/browser/factories/<id>/blobs/<blob>`                       |                                                                                                                                                                                                                                                                                                                                                                                 | A video, mockup or spec file (see below).                                                                                                                                                                                                                                                                                     |
| `GET /api/browser/factories/<id>/grant?fp=<fingerprint>`             |                                                                                                                                                                                                                                                                                                                                                                                 | The factory's key grant, as for an interview (`encryption` finds it by itself through `/api/browser/grants`).                                                                                                                                                                                                                 |

### Files

A blob comes back as `application/octet-stream` with `content-disposition: attachment`, so it never renders as a page on this site. Its real type is in `x-kim-content-type`, and `x-kim-sealed: 1` means it is sealed with the factory's key:

```ts
const response = await fetch(`/api/browser/factories/${id}/blobs/${blob}`);
let bytes = new Uint8Array(await response.arrayBuffer());
if (response.headers.get("x-kim-sealed") === "1")
  bytes = await openBytes((await encryption.keyring.get(view.kid!))!, bytes); // from src/shared/crypto.ts
const url = URL.createObjectURL(
  new Blob([bytes], { type: response.headers.get("x-kim-content-type")! }),
);
```

Use the object URL for `<video>` and `<img>`. A stage's spec (`text/markdown`) is read as text and rendered as Markdown (react-markdown with remark-gfm, no raw HTML), its relative links resolved against the stage's `url`. Frame an HTML mockup with `srcdoc` and `sandbox="allow-scripts"` (never `allow-same-origin`), as encrypted interviews frame their mockups. Blob ids are hashes of the files, so a fetched blob can be cached for the page's life. The Worker serves it from the bucket after asking the hub that the file is this factory's; it never passes through the hub. Videos are about 1.25 MB a part; files are at most 25 MB.

## Live updates

- **A factory's pages**: `wss://<host>/ws/factories/<id>`, through `liveSocket` (`src/web/liveSocket.ts`), with `probe: probeStatus("/api/browser/factories/<id>")`. On connect it sends the whole view, `{ "type": "factory", "factory": FactoryView }`: unseal it and replace the page's state. After a change (a push, an owner input from any tab, a decision or its undo, a session's event) it sends only `{ "type": "factory", "id", "version" }`, at most once per 300 ms however many changes came (`CHANGE_DEBOUNCE_MS` in `src/server/factoryRoutes.ts`): `FactoryView.version` counts a factory's changes, so a page whose view has an older version fetches `GET /api/browser/factories/<id>` again, one fetch at a time (`useFactory`). A deleted factory closes the socket with 4404. As with interviews, only the newest unsealed state should land (`arrivals` in `App.tsx`), and a view older than the one shown is dropped.
- **Home**: the existing `/ws/overview` socket sends `{ "type": "overview" }` when something the home list shows changes: an interview's event that changes its row, or a factory's summary (`FactorySummary`; a session's event that only changes the session doesn't); refetch `/api/browser/overview` (`useOverview` reads `sessions`; read `factories` beside it).

## Notifications

Built, in `src/web/public/sw.js`. When a push brings the owner something new (an item newly waiting at a gate or blocked, or the line stopped by the engine, not by the owner), the service worker shows one notification, replacing the last: the item's title (or the project's name when it is sealed), what it waits for ("Walkthrough ready to watch", "3 mockups to choose from · critic's pick is B", a decision's question (or "Needs your decision" when it is sealed), "Blocked: …", or "<project> factory stopped" and the reason), and "· N more wait for you (in <project>)". A tap opens `/f/<id>/gates/<gate>`, `/f/<id>/items/<item>` or `/f/<id>`. Sealed text never appears in a notification.

## Sessions

An engine can run each agent session (a Claude Code process in `stream-json` mode, which Orca drives) through `kim factory relay`, so the owner can see it and answer it from kim. The relay sits between Orca and the agent and passes every line through unchanged; kim only hears a few events, and the full conversation only while the owner has the session open.

```sh
kim factory relay <factory> --item <item> --role <role> [--title <text>] [--content none] -- claude -p --input-format stream-json --output-format stream-json --verbose ...
```

- **Pass-through.** Orca's stdin goes to the child and the child's stdout to Orca, line by line and never interleaved; stderr passes straight through. The relay exits with the child's code (or raises its signal) and forwards SIGTERM and SIGINT. Kim being down, slow or unreachable never holds a line: events wait in a queue of 500 (the oldest go first), the socket reconnects with backoff (1 s to 30 s), and a snapshot upload gives up after 20 s.
- **The session id** comes from `--session-id <id>`, `--resume <id>` or `-r <id>` (with `=` or a space), or else from the first line that carries `session_id`. A resume sends `session.resumed`, not `session.started`.
- **The spool.** Every line but `stream_event` (token deltas) is kept at `<kim config>/factory-sessions/<factory>/<session>.jsonl`, appended across resumes. Orca's user lines are spooled too, unless the child echoes them (`--replay-user-messages`), when the echo is spooled instead. When a permission request is answered (by the owner from kim, or in Orca) the relay spools a line of its own, `{ type: "permission_decision", request_id, behavior: "allow" | "deny", by: "owner" | "orca", message? }` (`message`: a denial's reason), which the session page shows at the call it settled.
- **`--content none`** sends no words: no title, tool input, last message, snapshot or live lines, only that the session is running, stopped, waiting and for which tool.
- In an encrypted factory the relay seals the title, a tool's description and input, the last message and the snapshot with the factory's key.

### Session records

`FactoryView.sessions` lists a factory's sessions, newest first, at most 100 (past that the oldest go, with their snapshots). A `FactorySession` (`src/shared/factorySessions.ts`) is `{ id, item, role, title, state, connected, content, startedAt, turnStartedAt, turnStoppedAt, updatedAt, lastMessage, pendingApproval, lastApproval, snapshot, exit }`. `state` is `live` (a turn running), `stopped` (a turn ended, waiting for the next user message), `ended` (the process exited) or `lost` (the relay's socket closed without `session.ended` and didn't come back within 2 minutes). `turnStartedAt` is when the current turn began (the session's start, then each `session.running` that starts a turn); `turnStoppedAt` is when it stopped or ended, null while it runs. `pendingApproval` is `{ requestId, tool, description, input, at }`; `lastApproval` is `{ requestId, tool, behavior: allow | deny | expired, by: orca | owner | null, at }`.

A pending approval is also a waiting entry: `FactoryWaiting.approval` is `{ session, role, tool, requestId }` (null for a gate), its reason "Approve <tool>". The floor shows an Approve button that opens the session, the home page counts it as waiting, and a push notification says "<item> <role> needs approval: <tool>" with Approve and Deny actions (where the platform shows them; a tap opens the session). A stopped session sends no notification.

### The relay's socket

The relay holds one hibernatable WebSocket per session: `GET /api/sessions/factories/<f>/sessions/<s>/relay` with the CLI's token (a factory key may use it). A newer relay for the same session replaces the older one (closed with 4409). Messages are JSON.

From the relay:

| Message                                 | When                                                                           |
| --------------------------------------- | ------------------------------------------------------------------------------ |
| `{ type: "event", event }`              | the events below, one small message each                                       |
| `{ type: "lines", from, lines: [...] }` | only while watching: spool lines from index `from`, in batches of up to 512 KB |
| `{ type: "partial", text }`             | only while watching: what the agent is typing (see below)                      |

Events (`relayEventSchema`):

| Type                                  | Payload                                                             | Sent                                                      |
| ------------------------------------- | ------------------------------------------------------------------- | --------------------------------------------------------- |
| `session.started` / `session.resumed` | `{ session, item, role, title, at, content }`                       | when the id is known; a resume expires a pending approval |
| `session.running`                     | `{ session }`                                                       | once a turn, when a user message goes in                  |
| `approval.requested`                  | `{ session, requestId, tool, description, input }`                  | a `can_use_tool` control request                          |
| `approval.settled`                    | `{ session, requestId, behavior, by: "orca" \| "owner" }`           | the first answer, from Orca or from kim                   |
| `session.stopped`                     | `{ session, subtype, lastMessage, snapshot: { at, bytes, lines } }` | a `result` line, after its snapshot is uploaded           |
| `session.ended`                       | `{ session, code, signal, snapshot }`                               | the child exited (waits at most 5 s for the last upload)  |

To the relay: `{ type: "watch", on, from }` (start or stop sending live lines; `from` is the snapshot's line count, so it sends what came after), `{ type: "approve", requestId, behavior: "allow" | "deny", message }`, `{ type: "reply", text }` (sealed in an encrypted factory) and `{ type: "replaced", message }`.

### The snapshot

At every `result` line and at exit the relay gzips the spool as it was then (strings over 20,000 characters cut), seals it in an encrypted factory, and puts it to `PUT /api/sessions/factories/<f>/sessions/<s>/snapshot` (the CLI's token, the factory's owner only, at most 20 MB). The Worker writes it to the bucket itself (`factories/<f>/sessions/<s>.jsonl.gz` under the workspace), without the hub; its size and line count reach the hub inside the `session.stopped` or `session.ended` event. The session page reads it from `GET /api/browser/factories/<f>/sessions/<s>/snapshot` (an attachment; `x-kim-sealed: 1` when it is sealed: open it with the factory's key, then gunzip). Events wait for the factory: a turn that stops before the relay has reached kim still gets its snapshot (of that turn's lines) and its sealing once kim answers.

### The session page

`/f/<f>/sessions/<s>` (`Session.tsx`) loads the snapshot, then, while the session is connected and has content, opens `wss://<host>/ws/factories/<f>/sessions/<s>`. The hub counts these sockets: the first sends the relay `watch on` (from the snapshot's line count), the last to close sends `watch off`, and the hub forwards each `lines` message to them as `{ type: "lines", from, lines }`. The page merges lines by index, so a catch-up after the snapshot never repeats one, and refetches the snapshot when a stop says it holds more than the page has. It follows the end unless the owner scrolled up.

It reads like a chat (`chat()` in `logic.ts`):

- The owner's messages sit on the right, the agent's text on the left as Markdown, and a "Turn ended" rule after each `result`.
- The main session's tool calls between two texts are one step, a `<details data-testid="step">` whose summary says what they did and how many ("Searched the code, 4 commands", with "1 failed" and "1 refused" in red). A call is refused when its result is an error and it had a `can_use_tool` request (or a spooled `permission_decision` that denied it), or its result opens with Claude Code's own refusal ("The user doesn't want to proceed with this tool use…", "Permission to use <Tool> … has been denied"). A command's own error, such as "Permission denied" from the shell or "Connection refused", is a failure, not a refusal. Only the latest step is open; a step the owner opens or closes stays as they left it.
- Each call has its own renderer: Bash is the command (a script's first line and "40 more lines", the whole of it inside), its output folded under it; Read is the path, from `src/` (or the last three parts); Edit and Write are the path and a line diff (`<del>` and `<ins>` per line; Write's content as added lines); TodoWrite is a read-only checklist (`role="checkbox"`, named by the todo's `content`, checked when completed); Agent and Task are a `<details data-testid="subagent">` with the description in the summary and the subagent's own calls (the lines whose `parent_tool_use_id` is that call) and report inside it. Other tools fold their input and output. Nothing shows raw JSON outside a fold.
- Thinking is one line: its first sentence.
- What the agent is typing shows as it comes. The relay reads Claude's `stream_event` text deltas (when it runs with `--include-partial-messages`), and only while watching sends the text so far as `{ type: "partial", text }` (sealed in an encrypted factory; at most every 80 ms, the last 8,000 characters). The hub forwards it to the page's sockets as it is. It is never spooled nor in the snapshot; the page drops it when the assistant's text line or a `result` comes.
- A status line is docked at the bottom (`aria-label="Session status"`): Working (a turn running, connected, no pending approval), Waiting or Finished, the turn's time ("1m 05s this turn", from `turnStartedAt` to now or `turnStoppedAt`; not shown once Finished) and the session's ("12m 30s total"), the cost (the last `result`'s `total_cost_usd`: "$0.42"), the context (the last main assistant line's input, cache read and cache creation tokens: "52k context") and the model by name ("Opus 5.5", from the init line or the assistant's `model`).
- Above it the dock holds the pending approval (its Bash command or file path, not JSON, in a box of its own that scrolls; Approve, or Deny with "Why not? (optional, for the agent)"). The dock is opaque, so the transcript never reads through it. Once answered, the decision shows in the transcript under its call ("Allowed by you", "Refused by you: <reason>", "… in Orca"), from the spooled `permission_decision` line.
- Under the last message, in the page's flow (not docked): the reply box while the session is stopped (the box and Send disabled, and one line saying so, while the relay isn't connected) or, once it has ended, "This session has finished. Replying to a finished session isn't possible from kim yet." The dock is held at the bottom of the screen at any width and is never taller than it; the transcript clips a line too long to wrap, so it can't widen a phone's layout viewport and push the dock below the screen.

The owner answers from the page:

- `POST /api/browser/factories/<f>/sessions/<s>/approval` `{ requestId, behavior: "allow" | "deny", message? }`: 409 when that request is no longer the pending one (Orca answered, or a resume expired it) or the relay isn't connected. The relay writes the `control_response` to the child and a `control_cancel_request` for it to Orca's stdout, so Orca drops its own prompt; an answer Orca sends afterwards is dropped.
- `POST /api/browser/factories/<f>/sessions/<s>/reply` `{ text }`: only while stopped and connected (409 otherwise). The relay writes it to the child as a user message.

Both work for the owner and linked accounts, as gates do.

### The stream-json shapes

Checked against Claude Code 2.1.336 (`claude -p --input-format stream-json --output-format stream-json --verbose --permission-prompt-tool stdio`, haiku):

```jsonc
// the agent asks (stdout)
{"type":"control_request","request_id":"<uuid>","request":{"subtype":"can_use_tool","tool_name":"Write","display_name":"Write","input":{...},"description":"hello.txt","permission_suggestions":[...],"tool_use_id":"toolu_..."}}
// allow (stdin)
{"type":"control_response","response":{"subtype":"success","request_id":"<uuid>","response":{"behavior":"allow","updatedInput":{...}}}}
// deny (stdin); the tool_result comes back with is_error: true and the message
{"type":"control_response","response":{"subtype":"success","request_id":"<uuid>","response":{"behavior":"deny","message":"..."}}}
// a user message (stdin); echoed with "isReplay": true under --replay-user-messages
{"type":"user","message":{"role":"user","content":"..."},"parent_tool_use_id":null,"session_id":"<id>"}
// the relay to Orca when kim answered first (the Agent SDK's SDKControlCancelRequest)
{"type":"control_cancel_request","request_id":"<uuid>"}
```

Nothing is printed before the first user message; then `system` `session_state_changed` and `init` lines carry `session_id`. A turn ends with `{"type":"result","subtype":"success","result":"<final text>","session_id":...}`.

With `--include-partial-messages` the text comes first as `{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"..."}},"parent_tool_use_id":null,"session_id":...}` lines (the Agent SDK's `SDKPartialAssistantMessage`), after a `message_start` event, then whole in the `assistant` line. A subagent's lines carry its Agent call's id in `parent_tool_use_id`.

## The chat

The owner talks to the factory's coordinator in a chat (kim issue #312; #26 draws it). The hub keeps what was said, one entry each, oldest first, in `view.chat`: `{ entries[]: { id, at, from: owner|coordinator|engine, type: message|reply|wake, text (sealed in an encrypted factory), item, session, delivered: session|engine|null }, session (the coordinator's session id, or null), confirming[]: { kind: draft|proposal, id, at } (the confirms the engine hasn't taken yet: a second press doesn't queue one again) }`, the last 200 of at most 1,000 kept. What the coordinator prepares is the engine's, in the snapshot's `chat`: drafts of new items, proposals for items on the line, and updates.

- **A message.** The owner's message (`POST …/chat`) or the engine's wake (`kim factory chat --type wake`, from the heartbeat) waits until the coordinator can take it. A coordinator session stopped with its relay connected gets it as its next turn; one at work gets it when it stops. With none, it goes to the engine as `chat.message`, which resumes the coordinator's last session when its context is small, or starts a fresh one from its memory file and the chat's recent history (20 entries). Messages while that one starts wait for its first stop.
- **A reply.** The coordinator's last words at each stop are its reply in the chat, and stream on the factory's socket like any change.
- **Drafts and proposals.** The coordinator writes them with `factory draft` and `factory propose`; the owner confirms one with Add to the line (`…/drafts/<draft>/confirm`) or Confirm (`…/proposals/<proposal>/confirm`); only the engine acts on it (`draft.confirmed`, `proposal.confirmed`) and the snapshot shows what it did.
- **Updates.** The coordinator's `factory update` notes what it did on its own; one with `--needs-owner` is in Your turn until it settles it, and the floor's Waiting for you lists it with a link to the chat.

## The engine's side

The engine talks to kim only through the CLI (`kim factory --help`):

```sh
kim factory create                         # in the repo: its project's factory (once)
kim factory webhook --register             # GitHub webhook for CI, PRs and pushes, via `gh api` (again: updates it)
kim factory push --file state.json         # after every change: the whole state
kim factory wait --ack <cursor>            # blocks until events; prints {factory, cursor, events}
kim factory chat --type wake --text <text> [--item <id>]   # wakes the coordinator, with what to look at
```

`push` reads the snapshot above. Where a gate or a stage's spec needs a file, write `"file": "<path>"` (relative to the JSON) instead of `"blob"`: the CLI seals it with the factory's key, uploads it once (its id is a hash of the file) and puts the `blob` in its place. Its type comes from the extension: `.mp4` and `.webm` videos, `.html` mockups, `.png`, `.jpg`, `.webp`, `.gif` and `.svg` images, and `.md` as `text/markdown` (a stage's spec). One `POST …/blobs/missing` asks which of a push's files the factory lacks, the CLI keeps each file's hash by its size and modified time (`factory-file-hashes.json` in its config folder), and an upload that fails on the way is sent once more. `PUT …/blobs/<blob>` streams to the bucket from the Worker: it asks the hub first, with no body (the factory is the caller's, there is room, the file isn't there already), then has it record the file, so the hub never reads a file's bytes. A push replaces everything, gates included, so the engine keeps its open gates in its own state. History is the engine's to trim: the snapshot is one row of at most 1.9 MB (a few hundred items with their last few dozen events fit easily).

`wait` hibernates on a WebSocket until there is an event, then prints them. Events stay until acknowledged: pass the last `cursor` as `--ack` on the next wait (or `kim factory ack <cursor>`), so an engine that was offline gets everything on reconnect. The newest wait replaces an older one. Events:

| Type                                       | Payload                                                                                                                                                                                                                                                                                |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gate.decided`                             | `{ gate, item, type, round, decision, option, comment, comments: [{ part, width, seconds, text }] }` (a decision gate: `decision: "choose"`, `option` its id, `comments: []`)                                                                                                          |
| `ranking.changed`                          | `{ stages: [all stage ids, in the order to work them], ranked: [the owner's ranking] }`                                                                                                                                                                                                |
| `line.stopped` / `line.running`            | `{ reason }` / `{}`                                                                                                                                                                                                                                                                    |
| `parallel.changed`                         | `{ to, factory? }` (the owner's number at a time, 1 to 10, for the named factory, `main` when none is given and sent only when the owner names one; the engine applies the batch's latest for each factory as `factory parallel <to>` and changes only that factory's number)          |
| `deploy.requested`                         | `{ waiting: [item ids] }` (what the owner saw waiting; the engine deploys what waits when it runs)                                                                                                                                                                                     |
| `fix.requested`                            | `{ item }` (the item whose retro fix the owner applied; the engine applies a slots action once, else logs why not)                                                                                                                                                                     |
| `chat.message`                             | `{ entries: [{ id, from, type, text, item, at }], recent: [{ from, type, text, at }], session }`: the chat's messages and wakes no coordinator session could take; the engine resumes the coordinator's last session, or starts one from its memory file and `recent` (see "The chat") |
| `draft.confirmed`                          | `{ draft }` (the engine files the draft as one issue, links its waits, adds it to the line and marks it filed)                                                                                                                                                                         |
| `proposal.confirmed`                       | `{ proposal }` (the engine applies the change and logs it in the item's history and the change log; a proposal never confirmed changes nothing)                                                                                                                                        |
| `github.workflow_run` (completed only)     | `{ name, sha, branch, conclusion, prs: [numbers], runId }`                                                                                                                                                                                                                             |
| `github.pull_request` (closed only)        | `{ action, pr, merged, sha, branch, base, mergeSha }`                                                                                                                                                                                                                                  |
| `github.push` (to the default branch only) | `{ branch, sha, before }`                                                                                                                                                                                                                                                              |

Each event is `{ id, type, at, payload }`, and the CLI opens sealed fields before printing.

The webhook subscribes to `workflow_run`, `pull_request` and `push` only: one CI event a run (a check suite and its check runs would repeat it). The Worker drops any delivery that isn't in the table above (a check run, a workflow requested, a PR opened, a push to another branch, GitHub's ping) before it reaches the hub. `kim factory webhook --register` run again (as `factory kim --init` does) moves the repo's existing hook to the new address, secret and events rather than adding a second one. GitHub events come in bursts, so the hub holds a burst's first for 3 seconds and the rest join it: a waiting engine gets them as one batch, and the next event after that starts a new burst.

## Limits

50 factories a workspace; 100 sessions a factory, a session snapshot of at most 20 MB, a relay message of at most 900 KB, a reply of at most 20,000 characters; a snapshot of at most 1.9 MB; 5,000 unacknowledged events a factory (past that, the oldest GitHub events go); 200 comments a gate; 1,000 chat entries a factory (past that, the oldest go), a chat message of at most 10,000 characters; files of at most 25 MB, 1,000 a factory and 2 GB a workspace. Files the snapshot no longer uses are deleted an hour after upload. See [billing.md](billing.md) for what they cost.
