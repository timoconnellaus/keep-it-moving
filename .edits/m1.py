p='factory/machine.mjs'; s=open(p).read()
def rep(old,new):
    global s
    assert old in s, old[:80]
    s=s.replace(old,new,1)
rep('''  "merge",
  "deployable", // merged''','''  "merge",
  "retro", // merged with trouble: the retro session records what went wrong and files its fix
  "deployable", // merged''')
rep('''  "merge",
  "deployable",
];''','''  "merge",
  "retro",
  "deployable",
];''')
rep('''// ci-fix is reached only by a CI failure, and deployable only by the merge.
function stationApplies(item, station) {
  if (station === "mockup") return !!item.screens && !item.mockupAgreed;
  if (station === "design" || station === "walkthrough") return !!item.screens;
  return !["ci-fix", "deployable"].includes(station);''','''// ci-fix is reached only by a CI failure, and retro and deployable only by the merge.
function stationApplies(item, station) {
  if (station === "mockup") return !!item.screens && !item.mockupAgreed;
  if (station === "design" || station === "walkthrough") return !!item.screens;
  return !["ci-fix", "retro", "deployable"].includes(station);''')
rep('''    case "merged": {
      expect(item, "merge", "ci");
      const merged = move(item, e.deploy ? "deployable" : "done", "merged", {
        detail: e.sha,
      });''','''    // An item that had trouble (`troubles`) goes to the retro first: it isn't done until its
    // retro is recorded (`retro-recorded`, README.md "Retros").
    case "merged": {
      expect(item, "merge", "ci");
      const after = troubles(item).length
        ? "retro"
        : e.deploy
          ? "deployable"
          : "done";
      const merged = move(item, after, "merged", {
        detail: e.sha,
      });''')
old='''    case "deployed":
      expect(item, "deployable");
      return move(item, "done", "deployed", { detail: e.sha });
'''
rep(old, old+'''
    // The retro is recorded (`factory retro`), and its fix issue, when it filed one, is on the
    // line: the item is done, or waits for the owner's Deploy when the config has one.
    case "retro-recorded":
      expect(item, "retro");
      return move(item, e.deploy ? "deployable" : "done", "retro-recorded", {
        detail: e.detail,
      });
''')
rep('''      "ci-fix": "ci-fixer",
    }[item.station] ?? "idle"''','''      "ci-fix": "ci-fixer",
      retro: "retro",
    }[item.station] ?? "idle"''')
open(p,'w').write(s)
