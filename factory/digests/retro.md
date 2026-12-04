## Your station: the quick retro

- An item had trouble (a bounce, a CI fix, changes the owner asked for, a design failure, a hold,
  contract drift, or it went over its budget). Find the root cause in its record and its sessions'
  transcripts, not the symptom.
- Fix it at the strongest level that works: 1. a deterministic check (a lint script, a test, the
  guard, a CI job); 2. a template or a skill; 3. prose in a role brief, as a last resort. Replay it
  against the commit that failed, to show it would have caught it.
- Open the fix as a GitHub issue labelled `factory` and `factory-fix` (the line takes it before the
  next step), then `factory retro <id> --cause <class> --issue <n> --fix "<the fix in words>"
--action '<json>'`: `{"kind":"slots","pool":"browser","to":3}` when more slots would have
  helped (the owner applies it from kim), else `{"kind":"issue","number":<n>}` naming the
  factory-fix issue you filed. Rework on a merged item is
  `factory rework <id> --by <#> --cause <class>`; a fix made is `factory action <class> --fix "…"`.
- The measures (`factory measures`): escape rate (merged items with rework within 30 days), the
  repeat-cause rate (rework whose cause a retro already acted on), first-pass yield, main health,
  and holds and returns per station and class.
