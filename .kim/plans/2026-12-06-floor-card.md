# The floor card

Agreed with the owner in an interview, 2026-12-06. The mockup is `.kim/mockups/floor-card/floor-card.html`; `today.html` is the card as it was. Three directions were drawn (a band on top, a tinted card, a bar along the bottom); the owner chose A, the band on top.

## What the owner said

- A card is for a glance at what's being worked on. The column already says the station, so the card says only whether it's waiting on him, and what's being done.
- The timer counts from when the item leaves the queue, not from when it was queued.
- Counts (bounces, CI fixes, changes asked) are useful context, not the main event: icons with numbers, only above 0.
- Cost in dollars on the card; tokens on the full page.
- A hold doesn't print its reason as a paragraph or change the card's size. He opens the card for details.
- No kind tag, no PR link, no role names.
- Issue titles carry no "Factory:" prefix; labels categorise issues. The card shows the title as is.
- Show more from the issue: its labels, its number, plan progress, size as signal bars (one small, two normal, three large), and a screen icon when it changes screens.

## Decisions

- **Yours:** a yellow band on top, "Waiting for you" with the time waiting large, and a dark button with the action. Only these cards are yellow.
- **An agent's:** a live dot, what it's doing, the time in that state. No band.
- **The coordinator's** (a factory hold): a shield icon, grey, "Coordinator · <reason in a few words>", one line.
- **Waiting for a session:** a clock, grey, "Next when a session is free".
- **Every card:** the issue number (links to GitHub) and the full-page button; the title; size bars, screen icon, the issue's labels as chips (not line labels: factory, factory-fix, screens, small, mockup-agreed), plan progress on the right; then the time on the line, counts above 0, and cost.

## Area labels

- kim's repo had none. The coordinator added them on 2026-12-06 and labelled the open issues: engine, tests, floor, item page, chat, overview, your turn, interview, hub, stage order.

## Filed

- Issue #325.
