Factory item i282: retro is a station after Merge, shown in kim, and an item isn't done until its fix is filed and followed.

Closes #282

## The agreed examples, and how each is met

1. **One CI fix, merges → Retro, a retro session starts.** `machine.mjs` `merged` moves an item with `troubles(item)` to `retro` (from `merge` or `ci`); the move launches one retro session (`launchRetroStation`, `factory/launch.mjs:118`) in the standing retro workspace, its session record the item's (`role: retro`, `station: retro`, read from the launch's `item` in `session.mjs`).
2. **No troubles → straight to Done, no retro.** Unchanged path (`done`, or `deployable` with a deploy).
3. **`factory retro <id> --cause stale-branch --issue 301 --fix "…" --action issue` → Done.** `--action issue` means `{ kind: "issue", number: <--issue> }` (needs `--issue`); the issue is added to the line as `factory add issue` does (the add is factored into `addItem` in `cmd-queue.mjs`), then the machine's new `retro-recorded` event moves the item to done (deployable with a deploy).
4. **Retro session ends without recording → held "retro not recorded".** The heartbeat's no-session check notes it at one beat and holds it (class `spec`) at the next; it never relaunches the retro, and the item never leaves Retro by itself. `reconcile` doesn't merge an item at retro again. An item at retro is never taken off the feed: its issue closed at the merge, so the heartbeat doesn't read its labels (`factory/cmd-heartbeat.mjs`, the feed-label loop) and `off-feed` refuses it (`factory/machine.mjs`); its only hold is "retro not recorded".
5. **Retro tab shows troubles, then cause, fix and the issue link.** `toRetro` (kim.mjs) sends `troubles`, nullable `cause`, `url`, `followed`; the item page has History / Retro tabs (`role="tab"`, `role="tabpanel"`) when the item has a retro.
6. **Retro column between Merge and Done.** `STATIONS`/`DEFAULT_STATIONS` and kim's `LABELS` have `retro`; the board draws it like any station.
7. **"#301 at Build".** `followed` finds the item with `source.issue === 301`; the tab shows `#301 at <station label>`, `#301 merged`, or `#301 not on the line: <why>`.
8. **Add refused → held with the refusal's words, naming #301.** The item stays at retro, held for the coordinator: `fix #301 wasn't added to the line: <refusal>`; the recorded retro is kept.
9. **The PR body has `Closes #<issue>`.** `built`/`fixed` on an issue item are refused, nothing saved, without a `Closes #n` (or `Part of #n`) line (`closesProblem`, `factory/pr-check.mjs:25`); the builder brief says to write it.
10. **The issue closes at the merge.** Already on main; kept (the close is pending at the merge, also for an item going to retro).
11. **No `--action` → "no fix filed".** The item moves to done, nothing is added; the tab says "Recorded with no fix filed".

## Notes

- Dropped items with trouble keep the old background quick retro (adopted scenarios i193/i204 need it); done items no longer get it, since they had their Retro station. Budget-hold retros are unchanged.
- What a retro session is shown: its prompt is `retroPrompt` (`factory/launch.mjs:45`), with the retro digest (`factory/launch.mjs:61`); the commands it may run are `ROLE_COMMANDS.retro` (`factory/factory.mjs:139`): `retro`, `rework`, `status`, `measures`, `where`.
- Tests updated to the new rule: PR-body fakes now say `Closes #n`; tests whose merged items had trouble now expect `retro`; kim's schema tests read an older engine's retro with the new defaults; the sealed-fields fixture fills the new fields.
- New tests: `factory/retro-station.test.mjs`, two cases in `factory/no-session-hold.test.mjs`, `tests/factory-changes.test.ts`, and the journey `e2e/item-retro.spec.ts` (passes at both widths with the screen checks). No mockup was made for this item; the Retro tab uses the existing `.tabs` look and the facts rows.
- **The owner must run `factory install` again**: the engine changed (new station, `retro-recorded`, the `Closes` check, the retro launch). Existing configs stay valid (`retro` is in `DEFAULT_STATIONS`).

Factory-Item: i282
