def edit(p, pairs):
    s=open(p).read()
    for old,new in pairs:
        assert old in s, (p, old[:80])
        s=s.replace(old,new,1)
    open(p,'w').write(s)

edit('factory/session.mjs', [('''  if (!item && state.retroWorktree && isInside(cwd, state.retroWorktree)) {
    const lean = leanArgs(argv, {''','''  if (!item && state.retroWorktree && isInside(cwd, state.retroWorktree)) {
    // A Retro station's session launched here (launch.mjs, launchRetroStation) is the item's.
    const of = launches("retro")?.item;
    const forItem =
      of && state.items?.[of]?.station === "retro" ? String(of) : null;
    const lean = leanArgs(argv, {'''),
('''      record: { item: "retro", role: "retro", station: null },''','''      record: forItem
        ? { item: forItem, role: "retro", station: "retro" }
        : { item: "retro", role: "retro", station: null },''')])

edit('factory/factory.mjs', [('''  "ci-fixer": ["event", "run", "browser", "status", "where"],
  idle: ["status", "where"],''','''  "ci-fixer": ["event", "run", "browser", "status", "where"],
  retro: ["retro", "rework", "status", "measures", "where"],
  idle: ["status", "where"],'''),
('''  // An item that finished with trouble gets its quick retro, once; so does one held over budget.
  const needRetro = Object.values(after.items).filter(
    (i) =>
      !i.retro &&
      ((FINISHED.includes(i.station) && troubles(i).length) ||
        (i.waiting && i.budgetHolds)),
  );''','''  // An item held over budget gets its retro while it waits, once. An item merged with trouble
  // has its retro at the Retro station (launch.mjs), not here.
  const needRetro = Object.values(after.items).filter(
    (i) =>
      !i.retro &&
      i.station !== "retro" &&
      !FINISHED.includes(i.station) &&
      i.waiting &&
      i.budgetHolds,
  );''')])

edit('factory/line.mjs', [('''    if (["idle", null].includes(role(item))) continue;
    const held = budgetHold(s, item);''','''    if (["idle", null].includes(role(item))) continue;
    // The retro is the item's last station and costs little: it is never held over budget.
    const held = role(item) === "retro" ? null : budgetHold(s, item);''')])

edit('factory/cmd-items.mjs', [('''        next.station !== base.station &&
        !["idle", null].includes(role(next))
      )''','''        next.station !== base.station &&
        !["idle", null, "retro"].includes(role(next))
      )''')])
