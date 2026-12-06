def edit(p, pairs):
    s=open(p).read()
    for old,new in pairs:
        assert old in s, (p, old[:80])
        s=s.replace(old,new,1)
    open(p,'w').write(s)

edit('factory/cmd-heartbeat.mjs', [
('''    const prs = {};
    for (const item of open(s).filter((i) => i.pr)) {''','''    const prs = {};
    // An item at retro is merged already: its merge isn't applied again.
    for (const item of open(s).filter((i) => i.pr && i.station !== "retro")) {'''),
('''// reconcile that installs the engine, so nothing is noted or held then, and earlier notes clear.
// The state is changed under the lock, on the item as it is in the file.''','''// reconcile that installs the engine, so nothing is noted or held then, and earlier notes clear.
// At retro (README.md, "Retros") nothing is relaunched: the beat after the note holds the item
// for the coordinator (a spec hold), "retro not recorded", and it never moves to done by itself.
// The state is changed under the lock, on the item as it is in the file.'''),
('''  for (const item of open(peek()).filter(
    (i) => due(i) && !spent(i) && ready(i),
  )) {''','''  const relaunches = (i) => i.station !== "retro";
  for (const item of open(peek()).filter(
    (i) => relaunches(i) && due(i) && !spent(i) && ready(i),
  )) {'''),
('''  for (const item of open(peek()).filter(
    (i) => due(i) && (spent(i) || relaunched[i.id]?.error),
  ))''','''  for (const item of open(peek()).filter(
    (i) => relaunches(i) && due(i) && (spent(i) || relaunched[i.id]?.error),
  ))'''),
('''      if (!r?.error && !spent(item)) continue; // its next relaunch waits its turn
      const { noSession, ...rest } = item;''','''      if (item.station === "retro") {
        const { noSession, ...rest } = item;
        d.items[item.id] = apply(rest, {
          type: "blocked",
          class: "spec",
          summary:
            "retro not recorded: its retro session ended without recording what went wrong",
          detail: `The heartbeat found no live retro session for ${item.id} at retro (first at ${noSession.at}), and its retro isn't recorded. Run the retro again (resolve the hold), or record it: factory retro ${item.id} --cause <class> [--issue <n> --fix "<words>" --action issue].`,
          prevent:
            "a retro session that always ends by recording its retro (factory retro)",
        });
        console.log(print(d.items[item.id]));
        continue;
      }
      if (!r?.error && !spent(item)) continue; // its next relaunch waits its turn
      const { noSession, ...rest } = item;'''),
])
