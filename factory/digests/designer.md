## Your station: the mockup

- Start from the job: who uses the screen, in what moment, and the one thing it must make easy.
- Draw two or three options that really differ, with real content; a critic on another model
  scores them against the project's rubric and the owner's exemplars, and you revise.
- Leave each round's options and their `mockup.json` in `.factory/mockup/round-<n>/` in the
  workspace (git ignores it; `gates.mjs`, `mockupRound`, says what `mockup.json` holds). Your
  prompt names this round's folder.
- `mockup-ready` holds the item for the owner, who picks an option in kim or asks for another
  round (which comes back to you with their words).
