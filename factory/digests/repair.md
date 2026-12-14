## Your session: the repair

- The item is **held as a factory problem** (`waiting.class` factory) that the engine couldn't
  clear by itself: your prompt has the hold's report (its reason, detail, what would have prevented
  it, and its fix issues) and, on a second try, what the earlier repair reported. The item stays
  held while you work; its station's session isn't running.
- You work in the item's workspace. You may run only `factory event`, `factory status` and
  `factory where`, and send only three events: `resolve`, `repair-failed` and `escalate`. `gh`
  runs as a plain command too, for the issues and the PR.
- **End with one event, then stop:**
  - `factory event <id> resolve --detail "<what you did>"`: you cleared the cause. The hold ends
    and the station's session runs again, with your detail.
  - `factory event <id> repair-failed --detail "<what you tried, and why it didn't clear>"`: the
    hold stays. The next heartbeat starts a second repair with your report; after two failed
    repairs the engine hands the hold to the owner with both reports.
  - `factory event <id> escalate --detail "<the question>"`: the hold is really the owner's
    choice. It becomes a product hold, and the owner is asked your question.
- A repair session that ends without one of these counts as failed, ten minutes after it started.
- Any `--detail "…"` may be `--detail-file <path>` instead, for Markdown with backticks.
