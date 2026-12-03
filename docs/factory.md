# Factories

A **factory** is a software factory's face in kim. A headless engine on the owner's machine (any script driving agent sessions) moves work items through stations; it pushes its whole state to kim after each change. The owner watches the floor in kim, reorders stages, stops and restarts the line, and answers gates (a recorded walkthrough, a round of mockups, a decision the factory can't make alone). kim keeps only the owner's own inputs and hands each one to the engine as an event.

This file is the contract between the service and the screens: the data the web app receives, the routes it calls, and where the screens are. The schemas themselves are in [`src/shared/factory.ts`](../src/shared/factory.ts); [`docs/factory/example-state.json`](factory/example-state.json) is a full snapshot with the mockups' sample data (a test checks it stays valid).

## Who owns what

| Data                                                                                       | Owner              | How it moves                                                                                 |
| ------------------------------------------------------------------------------------------ | ------------------ | -------------------------------------------------------------------------------------------- |
| Stations, line state, measures, items (with history), stages (with steps and notes), gates | The engine         | `kim factory push` replaces the whole snapshot; `kim factory gate` adds or replaces one gate |
| Stage ranking, line stop/run, comments pinned to a walkthrough, gate decisions             | The owner (in kim) | Kept by kim; each change is queued as an event for `kim factory wait`                        |
| CI results, PRs closed or merged, pushes to the default branch                             | GitHub             | The factory's webhook; queued as `github.*` events                                           |

One factory per project (the git remote, as for interviews). A workspace holds up to 20.

## Screens

Agreed mockups: home, floor-b (list, the default), floor-a (board), stage-order, video-gate, mockup-gate, item, notification. The decision gate follows the other gates' layout.

| URL                         | Screen                                                                                                                                | Data                                                        |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `/`                         | **Home**: heading "Home", a **Factories** list above the interviews                                                                   | `GET /api/browser/overview` → `factories: FactorySummary[]` |
| `/f/<factory>`              | **Floor**: List (default) or Board, a switch remembered per viewer (`localStorage`, wrapped in try/catch); on a phone always the list | `FactoryView`                                               |
| `/f/<factory>/stages`       | **Stage order**: drag to reorder; finished stages listed below, not draggable                                                         | `state.stages`, `order`, `owner.ranking`                    |
| `/f/<factory>/items/<item>` | **Item**: stations strip, history (All / Yours / Failures), summary, the owner's gates                                                | `state.items[i]`, `owner.decisions`, `state.gates`          |
| `/f/<factory>/gates/<gate>` | **Gate**: the walkthrough (video), the mockup rounds, or a decision's question, context and options                                   | `state.gates[g]`, `owner.comments`, `owner.decisions`       |

The Worker serves the app (`index.html`) for every `/f/…` path, and `src/web/main.tsx` hands those to `src/web/factory/FactoryApp.tsx`. The screens are in `src/web/factory/`: `Floor.tsx`, `StageOrder.tsx`, `Item.tsx`, `Gate.tsx` (`VideoGate.tsx`, `MockupGate.tsx`, `DecisionGate.tsx`), the `useFactory(id)` hook, their shared parts (`parts.tsx`), what they work out from a view (`logic.ts`, tested in `tests/factory-ui.test.tsx`) and their styles (`factory.css`); the Factories list is `HomeFactories.tsx`, on `src/web/Home.tsx`. Push notifications (`src/web/public/sw.js`) open the URLs above; on a phone a walkthrough opens at its phone-width recording.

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
  line: Snapshot["line"] | null; // what the engine says: running or stopped (reason, since), parallel, working
  ownerLine: {
    state: "running" | "stopped";
    reason: string | null;
    at: string;
  } | null; // the owner's last stop/run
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

An item that waits at a gate the owner has decided (in the current round) is no longer in `waiting`, even before the engine moves it on. A stopped line is not "waiting for you"; the floor shows it as a banner (`line.reason`). When `ownerLine` is newer than `line.since` and differs from `line.state`, the engine hasn't taken the owner's stop or run yet: show it as pending ("Stopping…").

### The snapshot

`state` is exactly what the engine pushed, after defaults. Text fields (marked _text_) are sealed in an encrypted account; everything else is plain.

- `stations[]`: `{ id, label (text), terminal }`, in floor order. Terminal stations (done, dropped) hold finished items: the floor shows the last few and "Show N more".
- `line`: `{ state: "running" | "stopped", reason (text|null), since, parallel, working }`: "Running · 3 at a time · 3 sessions working now".
- `measures`: `{ window (text, "last 30 days"), list[]: { id, label, value, detail } }` (all text but `id`): the four tiles.
- `items[]`:
  - `id` ("F-112"), `title`, `kind` (text: feature, bug, change, factory…), `station`, `activity` (the line under the title: "Walkthrough recorded in 3 parts"), `updatedAt`.
  - `waiting: { reason (text), since, gate (id|null) } | null`.
  - `source` (text: "Stage 91, step 5"), `stage` (a stage id or null).
  - `pr: { number, url (text), state: open|merged|closed|null } | null`.
  - `counts: { bounces, ciFixes, changesAsked }`, `tags[]` (text: "Pulled forward for Stage 91").
  - `history[]`, oldest first: `{ at, type (the engine's event id), title (text: "Verify failed"), station, summary (text|null: one plain sentence for the owner; when set, the page shows it and folds the whole detail under "Full finding"), detail (text, Markdown; without a summary, its first paragraph, or its first sentences when that paragraph is long, lead and the rest folds), actor: owner|agent|engine|github, outcome: ok|fail|null, tag (text: "Bounce 1"), sessions[]: { title, agent, duration, url } (text), links[]: { label (text), url (text|null), gate (id|null) } }`. "Yours" is `actor === "owner"`; "Failures" is `outcome === "fail"`. A link with a `gate` opens that gate ("See the options", "Open the recording").
  - `links[]` and `summary[]: { label, value, detail }` (text): the item page's summary ("Queued to merged · 6 h 53 min").
- `stages[]`, in the engine's order: `{ id, title (text), state: not-started|in-progress|finished, finishedAt, steps[]: { id, title (text), state: built|building|pulled|not-built, note (text) }, notes[]: { label, title, detail } (text) }`. A note is one line of the stage-order mockup: "Needs Stage 89, step 3 · Job card: record page · step 5 puts a quote on a job card".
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

| Route                                                                | Body                                                                                                                                                                                                                                                                                                                                                                            | What it does                                                                                                                                                     |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/browser/factories/<id>/ranking`                           | `{ stages: [stageId, …] }`                                                                                                                                                                                                                                                                                                                                                      | The owner's order (any subset of the snapshot's stage ids; the rest follow in the engine's order). Event `ranking.changed`. Returns `{ stages, at }`.            |
| `POST /api/browser/factories/<id>/line`                              | `{ state: "stopped", reason }` or `{ state: "running" }`                                                                                                                                                                                                                                                                                                                        | Stop (with a reason) or run the line. Event `line.stopped` / `line.running`.                                                                                     |
| `POST /api/browser/factories/<id>/gates/<gate>/comments`             | `{ part, width, seconds, text }`                                                                                                                                                                                                                                                                                                                                                | A comment pinned to a moment of the walkthrough's current round. Returns the `FactoryComment`. Refused once the round is decided.                                |
| `DELETE /api/browser/factories/<id>/gates/<gate>/comments/<comment>` |                                                                                                                                                                                                                                                                                                                                                                                 | Removes one, before the decision.                                                                                                                                |
| `POST /api/browser/factories/<id>/gates/<gate>/decision`             | video: `{ decision: "approve" }` or `{ decision: "changes", comment? }` (needs a comment pinned or `comment`); mockup: `{ decision: "pick", option, comment? }` or `{ decision: "another-round", comment }` (refused at `maxRounds`); decision: `{ decision: "choose", option, comment? }` (refused for an unknown option, or without a comment when the option `needsComment`) | The owner's decision on the gate's current round, carrying the round's comments. Returns the `FactoryDecision`. The engine gets `gate.decided` 10 seconds later. |
| `DELETE /api/browser/factories/<id>/gates/<gate>/decision`           |                                                                                                                                                                                                                                                                                                                                                                                 | Undo, within those 10 seconds ("Too late to undo" after).                                                                                                        |
| `GET /api/browser/factories/<id>/blobs/<blob>`                       |                                                                                                                                                                                                                                                                                                                                                                                 | A video or mockup file (see below).                                                                                                                              |
| `GET /api/browser/factories/<id>/grant?fp=<fingerprint>`             |                                                                                                                                                                                                                                                                                                                                                                                 | The factory's key grant, as for an interview (`encryption` finds it by itself through `/api/browser/grants`).                                                    |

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

Use the object URL for `<video>` and `<img>`. Frame an HTML mockup with `srcdoc` and `sandbox="allow-scripts"` (never `allow-same-origin`), as encrypted interviews frame their mockups. Blob ids are hashes of the files, so a fetched blob can be cached for the page's life. Videos are about 1.25 MB a part; files are at most 25 MB.

## Live updates

- **A factory's pages**: `wss://<host>/ws/factories/<id>`, through `liveSocket` (`src/web/liveSocket.ts`), with `probe: probeStatus("/api/browser/factories/<id>")`. On connect and after every change (a push, an owner input from any tab, a decision or its undo) it sends `{ "type": "factory", "factory": FactoryView }`: unseal it and replace the page's state. A deleted factory closes the socket with 4404. As with interviews, only the newest unsealed state should land (`arrivals` in `App.tsx`).
- **Home**: the existing `/ws/overview` socket sends `{ "type": "overview" }` when an interview or factory changes; refetch `/api/browser/overview` (`useOverview` reads `sessions`; read `factories` beside it).

## Notifications

Built, in `src/web/public/sw.js`. When a push brings the owner something new (an item newly waiting at a gate or blocked, or the line stopped by the engine, not by the owner), the service worker shows one notification, replacing the last: the item's title (or the project's name when it is sealed), what it waits for ("Walkthrough ready to watch", "3 mockups to choose from · critic's pick is B", a decision's question (or "Needs your decision" when it is sealed), "Blocked: …", or "<project> factory stopped" and the reason), and "· N more wait for you (in <project>)". A tap opens `/f/<id>/gates/<gate>`, `/f/<id>/items/<item>` or `/f/<id>`. Sealed text never appears in a notification.

## The engine's side

The engine talks to kim only through the CLI (`kim factory --help`):

```sh
kim factory create                         # in the repo: its project's factory (once)
kim factory webhook --register             # GitHub webhook for CI, PRs and pushes, via `gh api`
kim factory push --file state.json         # after every change: the whole state
kim factory wait --ack <cursor>            # blocks until events; prints {factory, cursor, events}
```

`push` reads the snapshot above. Where a gate needs a file, write `"file": "<path>"` (relative to the JSON) instead of `"blob"`: the CLI seals it with the factory's key, uploads it once (its id is a hash of the file) and puts the `blob` in its place. A push replaces everything, gates included, so the engine keeps its open gates in its own state. History is the engine's to trim: the snapshot is one row of at most 1.9 MB (a few hundred items with their last few dozen events fit easily).

`wait` hibernates on a WebSocket until there is an event, then prints them. Events stay until acknowledged: pass the last `cursor` as `--ack` on the next wait (or `kim factory ack <cursor>`), so an engine that was offline gets everything on reconnect. The newest wait replaces an older one. Events:

| Type                                                                             | Payload                                                                                                                                                                       |
| -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gate.decided`                                                                   | `{ gate, item, type, round, decision, option, comment, comments: [{ part, width, seconds, text }] }` (a decision gate: `decision: "choose"`, `option` its id, `comments: []`) |
| `ranking.changed`                                                                | `{ stages: [all stage ids, in the order to work them], ranked: [the owner's ranking] }`                                                                                       |
| `line.stopped` / `line.running`                                                  | `{ reason }` / `{}`                                                                                                                                                           |
| `github.check_suite`, `github.check_run`, `github.workflow_run` (completed only) | `{ name, sha, branch, conclusion, prs: [numbers] }` (`runId` for a workflow run)                                                                                              |
| `github.pull_request` (closed only)                                              | `{ action, pr, merged, sha, branch, base, mergeSha }`                                                                                                                         |
| `github.push` (to the default branch only)                                       | `{ branch, sha, before }`                                                                                                                                                     |

Each event is `{ id, type, at, payload }`, and the CLI opens sealed fields before printing.

## Limits

20 factories a workspace; a snapshot of at most 1.9 MB; 5,000 unacknowledged events a factory (past that, the oldest GitHub events go); 200 comments a gate; files of at most 25 MB, 1,000 a factory and 2 GB a workspace. Files the snapshot no longer uses are deleted an hour after upload. See [billing.md](billing.md) for what they cost.
