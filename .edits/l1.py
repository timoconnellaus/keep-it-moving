p='factory/launch.mjs'; s=open(p).read()
def rep(old,new):
    global s
    assert old in s, old[:80]
    s=s.replace(old,new,1)
start=s.index('export function launchRetro(s, item) {')
end=s.index('export const ROLE_EVENTS = {')
s=s[:start]+'''// The retro's prompt: the item, its record and troubles, and the role's "After an item". At the
// Retro station (`station`), the item waits on the retro's record: it says so.
function retroPrompt(item, record, { station = false, worktree } = {}) {
  const file = join(P.docs.roles, "retro.md");
  return [
    `You are the retro for factory item ${item.id}: ${item.title}. Do the quick retro ("After an item") in your role below.`,
    station
      ? `The item is at the Retro station: it is merged, and it isn't done until you record its retro. Its troubles: ${record.troubles.join("; ")}.`
      : "",
    `${readFirst()} \\`factory\\` is a command on your PATH; run it as a plain command.`,
    `Its workspace ${worktree === item.worktree ? "is" : "was"} ${item.worktree ?? item.workspaceWas}; its sessions' transcripts are under $CLAUDE_CONFIG_DIR/projects/ (or ~/.claude/projects/), in the folder named from that path with every / and . turned into -.`,
    `When you finish, run \\`factory retro ${item.id} --cause <class> [--issue <n> --fix "<the fix in words>" --action issue]\\` and stop.`,
    "",
    "The item's record:",
    "```json",
    JSON.stringify(record, null, 2),
    "```",
    "",
    digest("retro"),
    "",
    existsSync(file) ? readFileSync(file, "utf8") : "",
  ]
    .filter((l, k) => k !== 1 || l)
    .join("\\n");
}

const launchRecord = (extra = {}) => ({
  role: "retro",
  at: new Date().toISOString(),
  skills: P.sessions?.skills ?? null,
  codeMode: P.sessions?.codeMode === true,
  tools: P.sessions?.tools?.retro ?? null,
  ...extra,
});

const orcaLaunch = (worktree, prompt) =>
  sh("orca", [
    "agent",
    "launch",
    "--agent",
    "claude",
    "--worktree",
    `path:${worktree}`,
    "--model",
    modelFor("retro"),
    ...effortArgs("retro"),
    "--prompt",
    prompt,
    "--json",
  ]);

// The retro of an item held over its budget, while it waits (README.md, "Budget"): in the
// standing retro workspace, its session the workspace's own ("retro"), not the item's.
export function launchRetro(s, item) {
  const worktree = retroWorkspace(s);
  s.retroWorktree = worktree;
  guardWorkspace(worktree, { role: "retro", id: "retro" });
  const record = { ...item, troubles: troubles(item) };
  writeLaunch(shared(), "retro", launchRecord());
  orcaLaunch(worktree, retroPrompt(item, record, { worktree }));
  console.log(
    `launched the retro for ${item.id}: ${record.troubles.join("; ")}`,
  );
  return {
    ...item,
    retro: { launchedAt: new Date().toISOString(), troubles: record.troubles },
  };
}

// The Retro station's session (README.md, "Retros"): an item merged with trouble waits at retro
// until its retro is recorded. It runs in the item's own workspace (still there: the item isn't
// finished), or in the standing retro workspace when that is gone; either way its session record
// is the item's (role retro, station retro), so the heartbeat's no-session check and kim see it.
// The launch is noted on the item (`retro.launchedAt`, `retro.troubles`), in the state file and
// on `item`.
function launchRetroStation(item, { dryRun } = {}) {
  const record = { ...item, troubles: troubles(item) };
  const model = P.models.ids[modelFor("retro")] ?? modelFor("retro");
  if (dryRun) return { role: "retro", model, args: [], resume: null };
  let worktree = item.worktree;
  if (!worktree || !existsSync(worktree)) {
    worktree = retroWorkspace(peek());
    update((d) => {
      d.retroWorktree = worktree;
    });
    // The standing workspace has no item: the stand-in reads which one from this launch.
    writeLaunch(shared(), "retro", launchRecord({ item: item.id }));
  }
  guardWorkspace(worktree, { role: "retro", id: item.id });
  const stopped = stopItemSessions(item.id, {
    why: `${item.id} launches its retro`,
  });
  writeLaunch(shared(), item.id, launchRecord({ station: "retro" }));
  orcaLaunch(worktree, retroPrompt(item, record, { station: true, worktree }));
  const retro = {
    ...item.retro,
    launchedAt: new Date().toISOString(),
    troubles: record.troubles,
  };
  item.retro = retro;
  update((d) => {
    if (d.items?.[item.id])
      d.items[item.id] = { ...d.items[item.id], retro };
  });
  console.log(
    `launched the retro for ${item.id}: ${record.troubles.join("; ")}`,
  );
  return { role: "retro", model, resume: null, stopped: stopped.length };
}

'''+s[end:]
rep('''  const r = role(item);
  if (!r || r === "idle")
    throw new Error(`${item.id} at ${item.station} has no session to launch`);
''','''  const r = role(item);
  if (!r || r === "idle")
    throw new Error(`${item.id} at ${item.station} has no session to launch`);
  // The retro's issue was closed at the merge, so its label isn't read; its workspace may be the
  // standing retro one.
  if (r === "retro") {
    const bar = dryRun ? null : sessionBar();
    if (bar) {
      heldForEngine(item.id);
      throw new EngineBehind(`${item.id} ${bar}`);
    }
    return launchRetroStation(item, { dryRun });
  }
''')
open(p,'w').write(s)
