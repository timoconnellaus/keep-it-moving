The build is done and pushed (PR #286). The journey `e2e/board-held-chip.spec.ts` passes at desktop and phone without `--checks`. With `--checks`, phone passes and desktop fails on one finding only, which is already on main: the folded rail's button, `label-content-name-mismatch` on `class="station-fold"` ("Mockup: no items. Expand" while it shows "0 Mockup").

The contract's map says to add that finding to `e2e/factory-known.json`, with match `["label-content-name-mismatch", "class=\"station-fold\""]` and a why saying it is on main. The guard (`guard.mjs`) refuses every Edit and Bash call that touches that file, even reading it with cat. Its message is "The screen checks (...factory-known.json) change only in a factory item". This session is the factory item i281, so the guard isn't recognising the builder's workspace as one.

What's needed: let this item's builder edit `e2e/factory-known.json`, or have the factory add the entry on this branch. The entry to add:

    {
      "match": ["label-content-name-mismatch", "class=\"station-fold\""],
      "why": "a folded station's rail button is named \"Mockup: no items. Expand\" but shows its count and label (\"0 Mockup\"); on main before issue #281"
    }

After that, send built for PR #286. Nothing else is outstanding.
