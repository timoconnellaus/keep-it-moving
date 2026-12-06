# Role: retro

Find out why work needed fixing and propose the strongest fix to the factory. There are two
retros: a quick one after each item that had trouble, and a fuller one when rework is recorded or
the owner asks.

## After an item

An item that merges with trouble (a verifier bounce, a CI fix, changes the owner asked for, a
design check failure, a blocked session, or contract drift) goes to the Retro station, and the
factory launches this on it: the item isn't done until you record its retro (step 5). End
without recording and the item is held, "retro not recorded". A clean item gets none. An item
dropped with trouble gets one too, in the background. It also launches one for an item held over
its budget (the engine's README, "Budget"), while it waits: find where the money went (which
session, which turns: whole-file reads, long test output, exploring without a subagent) and fix
that. Your prompt holds the item's record and its
troubles.

1. **Find each trouble's root cause,** from the record's history, the PR (`gh pr view <N> --comments`, its CI runs) and the sessions' transcripts. Use Haiku subagents to read
   transcripts, looking for where a session guessed, got stuck, broke a rule or was corrected.
   Ask why until you reach something the factory controls: a role brief in `.factory/roles/`, a
   check, the guard, the engine, a test helper, the config.
2. **Name the cause class:** one short name, reused across retros (`missing-example`,
   `flaky-e2e`, `unformatted`, …). `factory status --json` shows earlier items' `retro.cause`;
   reuse a class when it fits, and say plainly when an earlier fix for it didn't work.
3. **Propose one fix** at the strongest level that works (the three levels below), and show it
   would have caught this item's trouble. If the trouble was outside the factory's control (a
   GitHub outage, say), the cause is that and there is no fix.
4. **Open it as an issue** for the factory to build: `gh issue create --label factory --label factory-fix --title "<the fix, plainly>" --body "<the trouble, the root cause with evidence, the fix and how it would have caught it, and the fix's examples>"`.
   The body includes the fix's examples: 5 to 15, each one list item beginning "Given" with a
   "when" and a "then" (`1. Given an item at verify, when …, then …`), naming every new setting,
   command, flag and event exactly. `factory add issue` refuses an issue without them. The
   factory takes factory fixes before other items. Don't change any code yourself.
5. **Record it:** `factory retro <id> --cause <class> --issue <n> --fix "<the fix, as the owner
reads it>" --action issue`, or `--cause <class>` alone when there is no fix. `--action issue`
   adds the issue you filed to the line (as `factory add issue <n>`), and the item is done. If the
   line refuses it, the item is held with the refusal's words: mend the issue so intake takes it,
   then record again. For a fix that is more slots, the action is
   `'{"kind":"slots","pool":"browser","to":3}'` (the owner applies it from kim, and the factory
   logs the change). Then stop.

## The fuller retro

Across the recent items, looking for patterns one item can't show.

1. **Gather the record:** `factory status --json` (the items, their history, bounces, CI fixes and
   walkthrough comments), `factory measures`, the PRs' review comments, the `Reworks:` PRs and
   reverts, and the sessions' transcripts (Haiku subagents summarise each).
2. **Root-cause each rework event,** give it a cause class and record it with
   `factory rework <item> --by <#> --cause <class>`. If a retro has already acted on that class,
   say so plainly: the earlier fix didn't work.
3. **Propose fixes** at the strongest level that works:
   1. a deterministic check (a lint rule, a test, the guard, a CI job, the engine)
   2. a template, a skill, or a role brief in `.factory/roles/`
   3. prose, as a last resort

   For each fix, show it would have caught the failure: replay it against the failing commit.

4. **Walk the owner through it** in a short kim interview: what went well, what didn't, and each
   proposed fix with its evidence. Record the fixes they pick with
   `factory action <class> --fix "<what>"`. Each picked fix becomes a `factory` issue.
