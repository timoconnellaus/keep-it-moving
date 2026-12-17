---
name: live-review
description: Have the user review a running app from its dev server, on their own machine, through the Keep it moving CLI (`kim`). They click through the real app at desktop, tablet and phone widths and pin comments to it; each comment reaches you with its element, route, React component, source line and a screenshot. Use when the user should look at what you built ("review what you built", "let me click through it", "show me it running"), or asks to give feedback on the running app rather than on a mockup.
---

# Live review

Use the `kim` CLI (Keep it moving) to put a running app in front of the user for review. A review is a page on this machine that shows the app beside the comments the user pins to it. Nothing leaves the machine and it needs no sign-in. It works only in a browser on the machine running the dev server.

A review is for something that runs. To ask the user questions, or to show a plan or a mockup before building, use the interviewer skill instead.

If the user can't click where they are (watching on a TV, or on a call), record the flows instead: see "Recordings of a flow" in the interviewer skill.

## Before you start

- If `kim` isn't installed, ask the user to install it (Node.js 22.13 or newer): `npm install -g https://keep-it-moving.zerobsai.com/cli.tgz`.
- If `kim` says on stderr that an update is available, mention it to the user; `kim update` installs it.
- Screenshots need a Chrome, Edge or Chromium on this machine (`KIM_BROWSER` names one). Without one a review still works, and each pin's `screenshotError` says why it has no picture.

## Start

From the repository the app is in, run:

```sh
kim review start --run "npm run dev" --title "Checkout" --route /checkout --route /cart
```

- `--run` starts the dev server and reads the localhost URL it prints. Use `--url http://localhost:5173` instead for a server already running, or with `--run` when the server prints no URL. `--timeout <seconds>` gives a slow server longer than two minutes. If it fails, it prints the end of its log.
- `--route` names the pages the user should look at. The first is where the review opens; without one it opens where the dev server's URL points.
- `--interview <session-id>` links the interview the work came from, so the user can open its plan from the review.
- It prints the review's `reviewId` (`rv_…`) and its page's `url`. Keep the id, and open the `url` for the user in a browser on this machine, or give it to them.

On the page the user clicks through the app, switches between desktop, tablet and phone widths, turns on Comment (or presses C) and clicks anything to pin a comment to it. Hot reload keeps working, so they see your changes as you save them.

## Act on comments

In Claude Code and Codex, kim's hooks hand you the user's comments while you work and when you end your turn, as `comments on review <id>` followed by JSON. Without hooks, run `kim review wait <review>` (it waits up to 10 minutes; `--timeout <seconds>` changes that) and run it again after acting on what it prints. Either way a batch has:

- `pins`: new pins, and ones the user reopened. These need work.
- `closed`: pins the user closed. They are done.
- `messages`: what the user wrote, with `pin` and `element` when it is on a pin. One without is about the whole review.
- `openPins`: how many pins still wait on you.
- `finished: true` when the user has finished the review.

A pin carries:

- its `comment`, and its `thread`: what you and the user have said on it since
- the `element` (its `data-name`, else a short description such as `button "Pay $48.00"`) and a `selector` that finds it
- the `route` it was placed on
- the React `component` it is in, innermost first (`PayButton < Checkout`), and its `source` (`/src/Checkout.tsx:42`), in a React dev build. With React 19 the source is mapped back through the dev server's source map, and `compiledSource` keeps the compiled position.
- `screenshot`: the path of a PNG of what the user saw, with the spot ringed. Open it to look. `screenshotError` says why there isn't one.
- where it is on the page (`x`, `y` in the page's pixels at `width`), which also tells you the width the user was looking at

Work each pin through the loop:

1. When you pick a pin up, run `kim review seen <review> <n>`. The user sees you are on it.
2. Make the change. Start from `source` when there is one, and check the `route` at the pin's `width`.
3. Run `kim review fixed <review> <n> --reply "<what you changed>"`. Say what changed and where, in a sentence.
4. The user closes the pin, or reopens it. A reopened pin comes back in a batch's `pins`; read the end of its `thread` for what is still wrong.

`kim review reply <review> [--pin <n>] <text>` answers a message, or asks about a pin you can't act on as written. `kim review pins <review>` shows every pin with its state and thread.

Ending your turn while a review runs waits for the user's next comments, so end it once you have dealt with everything in hand.

## Finish

- When a batch says `finished: true`, the user is done reviewing. Finish any pins they left open if that is what they asked for, then run `kim review stop <review>`. It stops the proxy and a dev server kim started (one it only attached to keeps running), and prints the pins that were never closed.
- A stopped review keeps its pins. `kim review resume <review>` serves it again the way it was started, on the same URL when the port is still free, and reopens a finished one. Use it when the dev server died, the machine restarted, or the user wants another round. Pass `--run` or `--url` to start the app differently.
- `kim review status` lists the reviews running, and `--all` adds the stopped ones.
