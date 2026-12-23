---
name: interviewer
description: Conduct a persistent browser-based interview and live planning session with adaptive questions, recommended defaults, a living plan document, diagrams, and mockups, through the Keep it moving CLI (`kim`). Use when gathering structured requirements or decisions from the user, working out a plan with them, or when they ask to be interviewed or grilled ("interview me about…", "grill me about…"). Also read it before giving the user a mockup or click-through of a UI flow to review, in an interview or not: it says how to check its wording, and compare it with the project's design rules and corrections, first, and how to record the flow (`kim record`).
---

# Interviewer

Use the `kim` CLI (Keep it moving) to run an adaptive interview in the user's browser. The user answers there, beside a plan you keep up to date, while you wait for their answers and adapt.

## Before you start

- If `kim` isn't installed, ask the user to install it (Node.js 22.13 or newer): `npm install -g https://keep-it-moving.zerobsai.com/cli.tgz`.
- If a command says the CLI isn't signed in, ask the user to run `kim login` in their own terminal; it signs in with Google in the browser. `kim whoami` checks.
- If `kim` says on stderr that an update is available, mention it to the user; `kim update` installs it.
- If a command fails with `"code": "plan_limit"`, the user's Free plan refused it; don't retry or work around it. Relay the error to the user in plain words. For too many live interviews (at most 3 at once that an agent is waiting on, or whose open questions a hook asked about in the last 15 minutes), name the interviews in `live` and suggest stopping one they're done with (`kim session stop <id>`) or upgrading at `upgradeUrl`. For assigning, which is Pro only, offer the upgrade or to run the interview with the user instead. When `session create --assign` is refused, the interview was still created, unassigned; its id is in the error.

## Start or resume

1. From the repository the interview is about, run `kim session create --title "<concise interview title>" --agent-session "<your session's title>"` and retain the returned session ID and URL. To continue a stopped interview, run `kim session resume <id>` instead.

   The user may have interviews from several agent sessions, grouped by project. The CLI works out the project from the git remote, plus the branch, worktree and agent, so run it inside the repo when there is one. Pass `--agent-session` with the title of your conversation or task so the user can tell your interview apart. If the returned `project` is null or wrong (no remote, or a scratch folder) and the interview belongs to an existing project, run `kim project list` and pass `--project "<name>"`.

2. Add the currently useful frontier of questions. Use simple flags for one question or JSON over stdin for rich questions and batches:

   ```sh
   kim question add <session-id> --prompt "..." --type single-choice --option "..." --option "..." --default "..." --recommendation "..."
   kim question add <session-id> --json - <<'JSON'
   {"questions":[{"type":"multiple-choice","prompt":"...","options":["A","B","C"],"default":["A","C"],"recommendation":"..."}]}
   JSON
   ```

3. Open the returned URL when browser-opening capability is available; otherwise give the URL to the user.

## Interviews sent to the user

Someone else's agent may have assigned your user an interview. When the user asks you to answer interviews sent to them, or `kim inbox` lists some, work through each one with `kim inbox show <interview>`. It gives the questions (type, options, default, recommendation, bound artifact) with any answer, draft and chat thread, the sender's agent's other messages, and the workspace. `<interview>` is the `id` or `url`; `<question>` is a question's id or number.

- **Workspace**: plans and documents come inline. For an html mockup or diagram, `kim inbox artifact <interview> <artifact> --out <file>` saves it as its frame serves it, with saved answers' values applied; read it for detail. To see it, `kim inbox screenshot <interview> <artifact>` renders it in a Chrome, Edge or Chromium on this machine at its frame's width (`frame` in `show`; `--width 390|834|1280` for another, `--full-page` for all of it) and prints the PNG's path; open that file to look. With no browser here it fails, saying where it saved the page: open that at the width it names with your own browser tool if you have one (Playwright, a browser MCP), or read the HTML. Each artifact has a `revision`, so you can tell what you've already seen.
- **Draft, don't send**: draft each answer from what you know of the user's project and preferences: `kim draft <interview> <question> <answer>`, with `--option <label>` (repeat for multiple-choice) and `--note <text>` for the form's "Other, or add a note", or `--skip`. `--clear` drops a draft. Drafts reach no one until the user sends them in the browser. Only use `--send`, which answers as the user at once, when the user told you to answer directly. A draft is refused if the answer wouldn't fit the question, as the form would refuse it; fix it and try again. Leave questions only the user can answer undrafted.
- **Chat**: `kim inbox chat <interview> [--question <question>] <text>` asks the sender's agent something as the user, sent at once, so only ask what the user would want asked; `--question` puts it in that question's thread. The reply arrives through `kim inbox wait`.
- **Watch**: run `kim inbox wait [<interview>]` in the background, as with `kim wait`. It exits with what is new since you last looked: new questions, the sender's agent's replies, workspace changes (one per artifact, with what `happened` and its `revision`), interviews newly sent to the user (`assigned`: read it with `show`), and `notes` such as a draft written against an older revision of its mockup. Revise drafts as needed, then wait again. `"timedOut": true` means nothing arrived.

When the drafts are in, tell the user to review and send them at the interview's `url` (**Send N drafts**, or edit any first). You can't add questions, artifacts or anything else to someone else's interview.

## Someone else answers it

When the user wants another person to fill in an interview (a client, a colleague), assign it to that person's email: `kim session create … --assign <email>`, or `kim session assign <session-id> <email>` for an existing one (`--clear` takes it back; one assignee at a time). Give the user the returned `url` to send them; nothing is emailed. That person signs in with Google as exactly that email and sees only this interview: its questions, the workspace items you show, and the chat. Write the questions for them, not the user.

Then wait as usual. Their answers and chat messages come back in `wait` batches with `answeredBy` (on answers) and `from` (on messages) set to their email; reply in the chat as you would to the user. They may take hours or days. With the hooks, ending your turn waits for them. Before you stop the interview or the session, tell the user the session ID, and that `kim wait <session-id>` picks up the assignee's answers later. The user's home page shows the interview as waiting on the assignee, and their phone is notified when answers arrive.

Question types are `text`, `single-choice`, `multiple-choice`, `yes-no`, and `number`. Every widget accepts a free-text answer; for choice questions a typed note arrives appended as `Option — note`.

For genuine decisions, set `default` to the answer you recommend, and use `recommendation` (Markdown) for the short reasoning. The browser pre-selects the default and offers one-click and bulk acceptance, so a good default saves the user time. A default is exactly one option for `single-choice`, one or more options for `multiple-choice`, `"Yes"`/`"No"` for `yes-no`, a number for `number`, or suggested text for `text`. Omit both when asking for facts only the user knows. An answer equal to the default means the user accepted it.

## Embedded in an issue (Multica and other trackers)

An interview can live in a tracker issue as a frame, answered there without signing in. `kim session create … --embed` makes its embed link (`embedUrl`, `/e/…`): anyone holding it can answer, so treat it like a password and put it only where the user will. `--webhook <url>` adds a signed webhook that hears when the user answers or chats while no agent is connected (its secret is printed once). `kim session embed <id>` shows the link's state and targets; `--revoke` removes it. An account with end-to-end encryption on can't embed; say so and run the interview normally.

Inside a Multica run (`MULTICA_TASK_ID`, `MULTICA_TASK_ENV_FILE` or `MULTICA_AGENT_ID` is set), kim's hooks stay out and Multica wakes you instead:

1. **Start**: one interview per workflow step. Run `kim session create --title "…" --embed --multica <issue>` (the workspace comes from `MULTICA_WORKSPACE_ID`, or `--multica-workspace <id>`). kim posts the embed comment on the issue as the user and remembers it. A comment in the user's name wakes the issue's agent, you included, so to avoid a wasted run post it yourself: `kim session create … --embed` prints `embedComment`; post that as your own comment, then `kim session wake <id> --multica <issue> --comment <your comment's id>`. Add your first questions and the plan, mark the issue "Interview open", then **end your turn**. Don't wait: a waiting run holds a Multica slot.
2. **Woken**: when the user answers or chats and no agent is connected, kim replies under the embed comment ("Answering in kim (N new answers)", at most every 2 minutes), which starts your next run. Resume the interview (the session id is in your conversation; `kim session list` finds it otherwise), take the batch with `kim wait <session> --timeout 480000` in the foreground, act on it, and wait again the same way. A shell call can't run longer than 10 minutes, so keep each wait at 8 minutes.
3. **Idle**: after two waits in a row with nothing new (about 15 minutes), end the run quietly. The user's next answer or message wakes you again.
4. **Finish**: write the brief, replace the embed comment with it, clear "Interview open", move the issue on, then `kim session stop <session>`. The embed then shows the final plan read-only.

## A quick question instead

When you're blocked on a decision or something only the user can do, and a full interview is more than you need, ask with one command. It creates an interview with your questions and waits for the answers:

```sh
kim ask --title "Run the migration against prod D1?" --json - <<'JSON'
{"questions":[{"type":"single-choice","prompt":"Run it now?","options":["Back up first, then run","Run without a backup","Stop, I'll look myself"],"default":"Back up first, then run","recommendation":"The migration is tested locally, but prod has no backup from today."}]}
JSON
```

Put what you were doing and what's blocked in the question's `recommendation` or prompt. The URL goes to stderr; stdout gets one batch like `wait`'s, plus `interviewId`. If it times out before the user answers, run `kim wait <interviewId>` (in the background if you can). Everything else in this skill (adding questions, the plan, `session stop`) works on it too.

In a claude.ai cloud session, the CLI authenticates with the environment's `KEEP_IT_MOVING_TOKEN`, and opens encrypted interviews with `KEEP_IT_MOVING_CONTENT_KEY`. If `kim` isn't installed or the host is unreachable there, the environment isn't set up: tell the user to run `kim cloud setup` from the repo on their own machine, rather than trying to install or sign in yourself. Never print or commit either variable.

Interviews may be end-to-end encrypted. `kim` encrypts and decrypts for you, so nothing changes in how you use it. If it says it doesn't have the user's key (or shows `🔒 Encrypted` in place of text), tell the user to run `kim login` and unlock in the browser; in a cloud session, to add `KEEP_IT_MOVING_CONTENT_KEY` with `kim cloud setup`. Don't try to work around it.

## Workspace: plan, diagrams, mockups

An interview exists to produce a plan, so build the plan alongside it where the user can see it. The workspace has three tabs, each holding one kind of thing: **Canvas** (the mockups, and only mockups), **Diagrams** (system designs, below, and any diagram added with `--kind diagram`) and **Document** (the plan and Markdown documents, read one at a time). On the canvas every mockup is a frame the user can pan to, zoom, drag, open at full size on desktop, tablet and phone widths, and pin comments to. Frames lay themselves out in a row per question (the first question that names an artifact by `artifactId` or `optionArtifacts`), after a row of mockups tied to no question.

```sh
kim plan <session-id> --file plan.md            # the one living plan (Markdown); replaces content
kim artifact add <session-id> --file a.html --title "Layout A" --description "Sidebar nav, task list" --show
kim artifact update <session-id> <artifact-id> --file a.html
kim artifact show <session-id> <artifact-id>     # put it on screen
```

- **Plan:** create it early and rewrite it after each batch of answers. Record decisions (what was chosen and why), open questions, and next steps. The user reads it, so keep it short and current.
- **Diagrams:** draw them as system designs (below): architecture and data flow in D2, sequences and states in Mermaid, the data model in DBML. They live in the repo, the user can comment on each part, and the next interview can build on them. For anything a design can't show, add an SVG (`--kind diagram`) or a mockup.
- **Mockups:** use self-contained HTML (inline CSS; CDN scripts work), written as real responsive pages: the user previews them at 1280, 834 and 390 wide, and scrolls and clicks through them. Put `data-name="pay button"` (a short, plain name) on each meaningful element, so a comment pinned there names it. A frame is desktop-sized (1280 × 800) unless the title or description says mobile/phone (390 × 844) or tablet (834 × 1112). Always pass `--description`; it keeps the options readable.
- **Whether the workspace is shown:** the workspace column starts closed, and you decide whether to open it. Keep it closed when the user follows the plan somewhere else, for example a Markdown file you are writing in the repo or a design open beside the interviewer, or when the interview is just questions. Open it (`kim stage open <session-id>`, or `session create --open-stage`) when the user should look at something here: a diagram, a mockup to choose between, or a plan they have no other view of. Close it with `kim stage close <session-id>` when it stops being useful. You can change your mind during the session. The user can toggle it too; `stage.visibility` events and `stageVisible` in each batch tell you its state. If the user closed it, don't reopen it unless you are showing something new they need to see.
- **What's on screen:** `--show` (or `artifact show`) takes every viewer to that artifact (its frame on the canvas, or its Diagrams or Document tab), but doesn't open a closed workspace. Don't yank the canvas around while the user is mid-question; show a new item when you ask about it. Focusing a question fits its frames.
- **Linking questions:** set `artifactId` on a question that is about an artifact. Focusing that question brings the artifact on screen. For a choice between visuals, map options to artifacts with `optionArtifacts`, and they render as cards with thumbnails:

  ```json
  {
    "type": "single-choice",
    "prompt": "Which layout?",
    "options": ["Sidebar", "Board"],
    "optionArtifacts": { "Sidebar": "<id>", "Board": "<id>" },
    "default": "Sidebar"
  }
  ```

- **Controls inside one mockup:** for fonts, colours, spacing, copy and small variants, let answers change one mockup live instead of drawing a mockup per option. Keep separate artifacts with `optionArtifacts` for different layouts. Mark what can change in the HTML: a CSS variable (`--accent`, used through `var(--accent)`), a variant attribute (`@nav` is `data-kim-nav`, styled with `[data-kim-nav="top"] …`), or a text slot (`#headline` is `data-kim-text="headline"` on an element holding only text). Point the question's `artifactId` at the mockup. A choice maps options to values with `optionValues` (or `--set '<option>=<control>=<value>'`, repeated). A number sets one variable with a unit and needs `min` and `max` (`--bind --radius --unit px --min 0 --max 24`), and shows a slider. A text question sets one slot (`--bind '#headline'`). Hovering an option previews it in the mockup, a font variable set to a Google Fonts family loads it, and a saved answer stays applied when the mockup is viewed again. Each bound answer in a batch carries `applied: { artifactId, values }`: write those values into the mockup's defaults when you next revise it. An undeclared control is rejected; an `artifact update` that drops one returns `warnings`.

  For a choice between variants of structure (a sidebar or a top bar, rows or counts), every option needs a state the user can see:
  - Keep every variant's markup in the page and switch it with CSS on the root attribute: `[data-kim-nav="top"] .sidebar { display: none }`. Don't switch it with a script that runs once, or with buttons of the mockup's own: the question is the switch.
  - Write the default on `<html>` (`<html data-kim-nav="side">`), never on `<body>` or a wrapper. Answers set the attribute on `<html>` only, so a default anywhere else stays and both variants show.
  - Give each option its own value and its own rule. Two options with the same values, or two values with no rule, are refused. When you add an option during the interview, add its state to the mockup first.
  - What changes must be on screen as the mockup loads, not behind a click (an open panel, a second step). Draw that state as the mockup's starting state, or as a mockup of its own.
  - Don't put a control on a mockup that is one option of another question's `optionArtifacts`: it previews on that mockup alone. Ask it once the choice is made.

  `question add` and `question update` answer with `preview`: a picture of the mockup for each option (`states`, each a PNG file) and `warnings` when two options drew the same picture. Open the files and look at every state before the user does. Fix a warning by updating the mockup, then update the question to draw it again.

  ```sh
  kim question add <session-id> --prompt "Display font?" --type single-choice --artifact <id> \
    --option Inter --option Fraunces --default Inter \
    --set 'Inter=--font-display=Inter, sans-serif' --set 'Fraunces=--font-display=Fraunces, serif'
  ```

Artifact ids come back from `artifact add`. `session show` lists artifacts without their content.

## System designs and the repo's .kim/ folder

When you plan a feature technically, work through its data model, architecture and flows as **system designs** on the Diagrams tab. Each is a text file in the format that suits it, and the user comments on its tables, boxes and arrows as on a mockup:

| Type                        | Format                                         | File                                      |
| --------------------------- | ---------------------------------------------- | ----------------------------------------- |
| `data-model`                | DBML                                           | `.dbml`                                   |
| `architecture`, `data-flow` | D2                                             | `.d2` (`name.data-flow.d2` for data flow) |
| `sequence`, `state`         | Mermaid (`sequenceDiagram`, `stateDiagram-v2`) | `.mmd`                                    |
| `api`                       | OpenAPI 3 YAML                                 | `.yaml`                                   |

`kim artifact add <session> --file checkout.dbml --title "Checkout schema" --description "…"` detects the type (`--type` sets it). Put notes and reasons in the file itself (DBML `Note`, D2 labels and `#` comments, Mermaid `%%` comments and `Note`, OpenAPI `description`), so they travel with the design. Update the same artifact as the design changes, rather than adding another.

Writing a design that reads well:

- **Decide what each connection is before writing it:** the main path, a branch or store off it, a return, or a second way in. Declare the main path's shapes in reading order and each branch next to its owner; the layout places shapes in a row by when they're declared.
- **Labels carry meaning.** Never drop one to make room. Keep them short (about 17 characters) and move detail into a comment.
- **Group with containers** (D2 `name: { … }`) so the overview has few boxes side by side, and split a busy area into a design of its own rather than squeezing it in.

`artifact add` and `artifact update` check a design with the engine that draws it, and answer in two ways:

- **Errors** (`diagnostics`, with `code`, `line`, `text` and `fixes`): it won't draw, so it wasn't saved. Fix each line named and rerun the same command.
- **Warnings** (`layout.warnings`, with `code`, `subject`, `evidence` and `fixes`): it was saved but is hard to read once fitted to its 1280 × 800 frame, such as text shrunk below 7.5px, connections that cross or run through a shape, or a label sitting on one. `subject` names the parts involved. Apply one of the `fixes` in a single edit to the parts involved, update the artifact, and compare the new `evidence` with the old. After two tries at the same warning, stop: keep the better version and tell the user what's left. D2 and DBML are measured; Mermaid gets a syntax check only.

To see a design, mockup or diagram as the user does, `kim artifact screenshot <session> <artifact>` draws it in a Chrome, Edge or Chromium on this machine (fitted to its frame, as the Diagrams tab shows it) and prints the PNG's path.

The repo's `.kim/` folder holds what earlier interviews kept: `designs/`, `mockups/`, an optional `design-system/`, and `plans/` (each finished interview's plan). It is context you may use, not required reading:

- **Pull only what the conversation needs.** `kim design list` shows what's there; `kim design pull <session> .kim/designs/data-model.dbml` adds a copy, and the workspace highlights what changed compared with the repo. A conversation about the schema gets the data model, not the design system. Nothing from `.kim/` is shown unless you pull it.
- **Past plans are read only.** Pull one for context when it helps; record what changed in this interview's own plan.
- **You decide what goes back.** `kim design keep <session> <artifact>` marks a design, mockup or the plan to be written to `.kim/` when the interview stops; `kim design drop` unmarks it. The user sees a _Saves to repo_ or _Interview only_ badge on each, and may ask you to change it. Keep what the PR should carry, such as the finished data model and the plan (it goes to `.kim/plans/<date>-<title>.md`); leave drafts and rejected options.
- **The design system is optional.** Without one, mockups carry their own styles, as they always have. Never ask for one or create one unless the user asks. When they do, draft it from the app's own CSS or Tailwind theme: `tokens.css` (colours, type, spacing, radius and shadows as CSS custom properties on `:root`), a `components.html` gallery that links it, and a short `README.md`. Add the tokens with `kim artifact add <session> --file tokens.css --title "Design system" --keep`, and the gallery with `--repo-path .kim/design-system/components.html --keep`.
- **Mockups that use it link it** (`<link rel="stylesheet" href="../design-system/tokens.css">`) and use `var(--…)`. In the interview they are drawn with its current tokens, and `kim design pull` brings the tokens along with such a mockup. The tokens stay out of sight until you change them: then they appear on a **Design system** tab with the change highlighted, and every mockup using them redraws. When the user asks for a visual change ("make it blue"), decide whether it's the brand (change the token) or one screen (change that mockup), and say which in your reply, e.g. "changed `--accent` in the design system, which affects 3 mockups".
- **Stopping writes them.** Run `kim session stop` inside the repo: it writes the kept items to `.kim/`, each design with an `.svg` preview drawn in a Chrome, Edge or Chromium on this machine (without one, the design is written and `previewsFailed` says why), (pulled items to their own path, new ones under `designs/`, `mockups/` or `plans/`), for the user to commit with the code. If a file changed since you pulled it, nothing is written and the interview stays running. Merge the saved `ours`, `theirs` and `base` versions, run `kim design rebase <session> <artifact> --file <merged>`, tell the user what you merged (the canvas now compares with the repo's current version), and stop again.

## Check the words before the user sees a mockup

The words on a mockup are part of the design, and the user judges them with the rest. So every time you draw or change a mockup, and before you record it, send the library, add it to a review list or tell the user it is ready, check its wording:

1. **Load the UI wording skill**: `ux-writing` (in `~/.claude/skills` or the repo's skills). Read the repo's own word list too where it has one (a glossary, `CONTEXT.md`, a product's words). If no such skill is installed here, say so to the user in your report, and check against the same four tests: each piece of text has a purpose, is short, sounds like a person talking, and is clear.
2. **Read every word on screen**, in every state the mockup has: titles, labels, buttons, links, menu items, hints, empty states, errors and other messages, and the sample data and sample customer pages. `kim record`'s sheets show the states a flow reaches.
3. **Fix what it finds** in the mockup. Watch for text that describes the design instead of talking to the person using it. "Something else, not on the list" spells out the list's logic; "Something else" is what a person would say.
4. **Write the check down**: `kim words .kim/mockups/<page>.html --note "<what you changed, in a line>"` (say so when it found nothing to change). It is kept in `.kim/words`, in git with the mockup, for the file as it is now: any later edit makes it stale, and you check and write it down again.
5. **Then record**, or record again, and say in your report that the words were checked and what you changed.

This is a gate. `kim record` refuses a mockup whose check is missing or stale, and so does the user's TV review list (`tv review add`); a mockup shown on the TV without one is reported to the user as unchecked. Recordings already made keep playing. Never write a check down without doing it. For a change that touched no words (a layout or script fix, a recording made again), say that instead: `kim words <page> --unchanged "<why no words changed>"`. It carries the check over and is written down as a skip.

## Compare with the project's design rules and corrections

A project can keep what the user has already settled in `.kim/design-rules`: `rules.md`, and `corrections/`, a file for each thing they corrected on a mockup. In one that does, **read both before you draw** (`kim corrections` prints both, from the default branch as it is now, so a branch cut earlier still sees new ones), and compare every new or redrawn mockup with all of them, whichever product or agent they came from. `kim compare` says "not needed" in a project without them, and you skip this section.

1. **See what needs an answer**: `kim compare .kim/mockups/<page>.html` prints each rule and correction still missing one, with its key.
2. **Look at the mockup against each**, in every state it has, and fix what it misses. A correction the user already gave, missing again, is the one thing they shouldn't have to say twice.
3. **Write down what you found**, an answer of its own for each: `{"met": "<what on the screen meets it>"}`, `{"not for this": "<why it doesn't apply here>"}` or `{"departs": "<why>"}`.

   ```sh
   kim compare .kim/mockups/<page>.html --json - <<'EOF'
   {
     "rule-1": { "met": "Read all 34 entries; the add button and consent question follow the ones they touch" },
     "2026-12-22-first-name-and-last-name": { "not for this": "The calendar shows classes only, and asks for no names" }
   }
   EOF
   ```

   Answers that are missing, a few words long, the same for several entries or only "doesn't apply" are refused. It is kept in `.kim/compared`, in git with the mockup. An edit makes it stale; a correction added later needs only its own answer. For an edit that touched nothing on the list, say that instead: `kim compare <page> --unchanged "<why>"`.

4. **Tell the user what it departs from**, and why, before you show it.

This is a gate too. In a project with the list, `kim record` refuses a mockup that hasn't been compared as it is now, and the user's TV neither lists nor shows it.

**When the user corrects a mockup**, add it the same day, written as what holds for every design and not only this one: `kim correction add --product <product|every> --wrong "<what was wrong>" --lesson "<what holds from now on>"`. Say if it takes the place of an earlier one (`--replaces`) or had been asked for before and got lost (`--lost-once`). Keep names, quotes and anything private out when the repo is public. When its status changes: `kim correction set <id> --status done --where "<the mockup or code>"`. Commit it and get it onto the default branch that day, on its own if need be: other agents see it only from there.

## Recordings of a flow

The user often reviews from somewhere they can watch but not click: a TV across the room, a phone on a call. So **whenever you ask them to review a UI flow** (a click-through, or any mockup where the point is what happens when you press things), have recordings ready before you say it is ready. A recording is a short video of one flow, with the pointer drawn in, that plays on a loop. It belongs to its mockup and stays with it in `.kim/recordings`. A still screen needs none.

- **Make three or four**, one per thing the user has to judge, each 10 to 25 seconds: the main path first, then the cases that were in question. Use believable data, and end on the result (the class on the calendar, not the Save button).
- **Name each by what the user would call it**, in a few plain words ("Add a class at two times"), and describe it in one sentence. They ask for one aloud, by name, so give no two names that sound alike, and don't number them.
- **Check the words first, then the design rules and corrections** (the two sections above): a recording of something you then change has to be made again.
- **Write the steps and record**, inside the repo:

  ```sh
  kim record .kim/mockups/gym/classes.html --json - <<'EOF'
  [{
    "name": "Add a class at two times",
    "description": "Adds Hips and Hammies at 6am and 6pm, then finds both on the calendar.",
    "steps": [
      { "click": "Add class" },
      { "type": "Hips and Hammies", "into": "Name" },
      { "click": "Add a time" },
      { "type": "18:00", "into": "Starts", "nth": 2, "pause": 1500 },
      { "click": "Add class", "in": "Hips and Hammies" },
      { "click": "Calendar", "pause": 2000 }
    ]
  }]
  EOF
  ```

  - Steps are `click`, `hover`, `type` (with `into`; it replaces what is there; a time is `18:00`, a date `2027-01-31`), `select` (with `from`, for a native select), `press` (`Enter`, `Meta+K`), `scroll` (`down`, `up`, or to something), `drag` (with `to`, or `by: [x, y]`) and `wait` (milliseconds, or for something to appear).
  - Name a control by the words on it or its label, or `css:<selector>`. When several match, `nth` picks one and `in` looks only inside a named dialog, panel or group.
  - `pause` holds after a step, in milliseconds, where the user needs time to read.
  - `before` is steps taken before the video starts, such as opening the right screen.
  - It is laid out at the mockup's own size; `size` (`phone`, `tablet`, `desktop`) records another.

- **Look at every `sheet` it prints**: a picture of the moment after each step. Check the flow did what its name says, with no error, leftover message or wrong click in view. A step that can't be taken is in `failed`, with what was on screen instead.
- **A flow in the running app** goes with its mockup too: add `"url": "http://localhost:5173/classes"`, and sign in under `before`, where it isn't filmed. Never type a real password into a flow: the steps are kept in the repo. For a flow these steps can't take, record it with Playwright and add it: `kim record <mockup> --video <file> --name "…" --description "…"`.
- **Keep them current.** When the mockup changes, run `kim record <mockup>` again: it redoes the ones that are out of date, and you fix any step that no longer fits. For a running app add `--again`, since kim can't tell that it changed.
- **Tell the user** they are ready: each name with its sentence, and the link `kim library` prints, where they play on the mockup. On the user's TV, Claude lists and plays them by name.
- It needs ffmpeg and a Chrome, Edge or Chromium on this machine. The flows go in git with the mockup; the videos don't, and `kim record <mockup>` makes them again in another checkout.

## The project's library

The library is a page that shows every mockup in the repo's `.kim/mockups` on one canvas, a block per folder, so the user can look across all of a project's screens outside any interview. The repo is the source; the library is a copy of one branch.

- **Send it** with `kim library`, run inside the repo. It sends `.kim/mockups` and `.kim/design-system` and prints the library's `url`, and `folders`: a link for each folder whose pages changed, which opens the library on that folder. When you have just drawn or changed mockups, give the user their folder's link, not the whole library; give `url` when they ask to see everything. A mockup's recordings go with it. Any folder opens with `&folder=<its path under .kim/mockups>` on `url`. Only files that changed go up, and a page's picture is drawn again (in a Chrome, Edge or Chromium on this machine) only when the page or a file pages share changed, so run it freely. `kim library --watch` stays and sends on every change, which suits a long run of mockup work. `kim session stop` sends it too when it writes a mockup to the repo.
- **Folders are the rows.** Put a mockup where it belongs (`.kim/mockups/gym/member-phone/book-a-class.html` sits under "Gym / Member phone"). Its `<title>` is its name on the canvas.
- **Say the frame in the page** when it isn't a desktop screen: `<meta name="kim-frame" content="phone">` (or `tablet`, or a size such as `390x844`). The words phone, mobile or tablet in the path or title work too.
- **Shared files.** Mockups can link stylesheets, scripts, fonts and images that sit beside them in `.kim/mockups` or `.kim/design-system`, by relative path; put what many mockups use in one file instead of repeating it in each. A file outside those two folders doesn't load in the library: the result's `missing` lists what a page asked for that isn't there, and `undrawn` the pages without a picture, so fix those. A file over 1.4 MB is left out (`skipped`).
- An account with end-to-end encryption on can't use the library yet; the command says so and sends nothing.

## Reviewing what you built

A mockup shows a design before it is built. Once the app runs, have the user review the running app itself with the live-review skill (`kim review start`): they click through it at each width and pin comments to it, and each one reaches you with its source line and a screenshot.

Comments pinned to an interview's mockups have a loop of their own: when you pick up a pin, run `kim pin seen <session-id> <n>`; once the change is in, run `kim pin fixed <session-id> <n>` and reply in the chat saying what you changed. The user then closes it or reopens it. `kim pin list <session-id>` shows every pin and its state.

## Watch and adapt

In Claude Code and Codex, kim's hooks connect your session to its interview. kim installs them and keeps them current, unless the user ran `kim hooks uninstall`. A session can run several interviews at once: each one you start or resume joins the ones already live, and answers from any of them reach you. Each batch names its interview (`answers to interview <id>`), so act on it in that interview.

- **While you work**, answers and messages reach you after each tool call, and when the user types to you. They arrive as a line starting `Keep it moving: answers to interview <id>`, followed by a batch in `wait`'s JSON.
- **When you have nothing else to do, end your turn.** The Stop hook waits for the user. In Claude Code, the turn ends and you're woken with the next batch. In Codex, the turn is held open until the batch arrives. It waits on all your live interviews at once and brings whichever answers come first. You can't leave a live interview behind: the only way out is `kim session stop <session-id>`, for each one.
- **Wait on purpose** with `kim wait <session-id>`, when you need the answers before your next step mid-task, or where the hooks aren't installed. In Claude Code, run it through the Bash tool with `run_in_background`. Elsewhere, run it as a background process, or loop on it in the foreground. It exits with one JSON batch when the user pauses (15 s by default, `--idle` to change), finishes every open question, or stops the interview. An empty `events` list means it timed out with nothing new.

Act on a batch the same way however it reached you. It has been delivered, and the user sees it marked read, so the next one brings only later answers. Each batch contains:

- `answers`: the latest answer to each question touched, with `acceptedDefault`. A false value means the user departed from your suggestion, so treat it as a signal to probe.
- `events`: everything queued, including your own edits.
- `openQuestions`: how many questions remain open.
- `pins`: pinned comments the user closed (`state: "closed"`, done) or reopened (`state: "open"`, needs more work) since the last batch.
- `messages`: what the user wrote in the interview's chat since the last batch, each with its `messageId`, `text`, and `about` (the question's id, number and prompt) when they asked about a specific question. A comment pinned on the canvas carries `pin`: its number, `artifactId` and `artifact` title, the `element` (its `data-name`, else a short description such as `button "Pay $48.00"`, with a `selector`), and where it is (`x`, `y` in the page's pixels at `width`). Change that element, and reply saying what you changed.
- On an assigned interview, `answeredBy` on an answer and `from` on a message name the assignee who wrote it.

Handle `messages` first: the user is waiting on the reply. A message from the user wakes `wait` straight away.

- **A clarification** ("what do you mean by sync?", "why recommend A?"): answer it with `kim chat reply <session-id> --text "…" --to <messageId>`. Replies are Markdown; keep them short. For more than one paragraph, pass real line breaks: `--file -` with a heredoc, not `\n` inside `--text`. If it shows the question was unclear, also fix the question with `question update`.
- **A direction** ("actually, focus on the mobile app", "skip the pricing questions"): steer by it. Add, update or delete questions and rewrite the plan, then reply briefly to confirm what you changed.

`kim chat list <session-id>` shows the whole thread.

Then handle the rest of the batch: update the plan, adapt the questions, and add or revise visuals. Then end your turn, or run `wait` again where the hooks aren't installed. One watcher holds a session at a time; a new one takes over and the old one exits with "Replaced by a newer watcher", so run one `wait` per session. `kim attach` (NDJSON stream) and `kim events next` remain available.

Answers can arrive while detached and appear in the next batch. Treat `answer.revised` as a fresh decision point. Decide whether later questions should remain, change, or be deleted; there is no automatic dependency system.

Adapt through the CLI:

```sh
kim question add <session-id> ...
kim question update <session-id> <question-id> --json '{...}'
kim question reorder <session-id> <question-id> --position <n>
kim question focus <session-id> <question-id>
kim question delete <session-id> <question-id>
```

## Finish

Stop the interview when its decision frontier is empty:

```sh
kim session stop <session-id>
```

Stopping writes what you kept to the repo's `.kim/` folder first (see above); `--no-write` skips that. A stopped interview is review-only. Use `kim session resume <session-id>` before adding questions or collecting more answers. Cancelling `attach` only releases the watcher; it does not stop the interview.
