Item i281 (issue #281): on the board, a held card's "Waiting on …" chip stays inside its card in a narrow column.

## The agreed examples, and how each is met

The card's top row (`.item-card-top` in `src/web/factory/factory.css`) now wraps. The held chip takes the open-page link's room (an 8px gap and the 24px link) as its right margin, and the link steps back into it with a matching negative margin. So the chip and link always wrap onto the next line together. The chip can shrink (`min-width: 0`, capped at the row less that room) and wrap its words (`white-space: normal`). All of this is scoped to `.item-card-top .state-badge`, so the list and other pages keep the shared badge. The row's `.spacer` is hidden (its two gaps cost the factory-fix chip its room); an auto margin on what follows it pushes the right-hand group right.

1. **A factory-fix chip in a 340-wide column**: kind, id and chip sit on one line (centres within 4px), with the chip right of the id.
2. **Any coordinator chip on the board**: the chip goes onto its own line under the kind and id, with the link beside it, inside the card. Its words are not cut off (`scrollWidth <= clientWidth`, no ellipsis).
3. **At 1280 and 834 wide**, every part of each held card's top row lies within the card, and the chip next to the folded "Mockup" rail ends before the rail. **At 390** (the list), each held chip stays inside its row and nothing scrolls sideways.
4. **Either chip in a 196-wide column**: the chip gets its own line and wraps its words inside the chip ("Waiting on the / coordinator").
5. **A card with no chip**: kind, id and link stay on one line, and the top row is under 30px tall.

The journey is `e2e/board-held-chip.spec.ts`: two factories of its own, one with few stations (340-wide columns) and one with many (196-wide), on the Board view. It waits for the web fonts before measuring, because widths shift about 10px while they load. Its screen checks run at 1280 and 390; 834 is measured only, as the contract asked, because the Factory breadcrumb is cut off there on main.

Docs: `docs/factory.md` says where a held card's badge goes when it doesn't fit.

## Not done: the known-findings entry

The screen checks flag the folded rail's button (`label-content-name-mismatch`, `class="station-fold"`: named "Mockup: no items. Expand", shows "0 Mockup"). That finding is on main already. The map says to add it to `e2e/factory-known.json`, but the factory's guard refuses any edit to that file from this session ("change only in a factory item"), even though this is one. Without --checks the journey passes at desktop and phone. With --checks, phone passes and desktop fails on that finding alone.

Factory-Item: i281
