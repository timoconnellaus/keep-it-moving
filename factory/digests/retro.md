## Your station: the retro

- **Retro is a station after Merge.** An item merged with trouble waits at Retro until you record
  its retro with `factory retro`: it isn't done until then. If you stop without recording, the
  heartbeat holds it ("retro not recorded"); nothing relaunches you. (A retro on an item dropped
  or held over budget is the same work; its item doesn't wait on it.)

- An item had trouble (a bounce, a CI fix, changes the owner asked for, a design failure, a hold,
  contract drift, or it went over its budget). Find the root cause in its record and its sessions'
  transcripts, not the symptom.
- Fix it at the strongest level that works: 1. a deterministic check (a lint script, a test, the
  guard, a CI job); 2. a template or a skill; 3. prose in a role brief, as a last resort. Replay it
  against the commit that failed, to show it would have caught it.
- Open the fix as a GitHub issue labelled `factory` and `factory-fix` (the line takes it before the
  next step), then `factory retro <id> --cause <class> --issue <n> --fix "<the fix in words>"
--action issue`: the issue is added to the line (as `factory add issue`) and the item is done. If
  the add is refused, the item is held with the refusal: write the issue so intake takes it (its
  examples, words of its own), then record again. `--action '{"kind":"slots","pool":"browser","to":3}'`
  when more slots would have helped (the owner applies it from kim); no `--action` when there is
  no fix to file (the Retro tab says "no fix filed"). Rework on a merged item is
  `factory rework <id> --by <#> --cause <class>`; a fix made is `factory action <class> --fix "…"`.
- The measures (`factory measures`): escape rate (merged items with rework within 30 days), the
  repeat-cause rate (rework whose cause a retro already acted on), first-pass yield, main health,
  and holds and returns per station and class.
