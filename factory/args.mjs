// The factory's command-line flags. A flag on this list is on or off; any other takes the next
// argument as its value. A flag with no value after it (the last argument, or followed by
// another flag) reads as on, so a missing name here can't silently turn a switch off.
export const SWITCHES = [
  "--screens",
  "--urgent",
  "--json",
  "--dry-run",
  "--no-gh",
  "--mockup-agreed",
  "--init",
  "--merge",
  "--feed",
  "--poll",
  "--walkthrough",
  "--no-launch",
  "--repeat",
  "--factory",
  "--no-agent",
  "--skip-checks",
  "--force",
  "--check",
  "--retest",
  "--needs-owner",
  "--no-screens",
];

// A flag on this list may be given more than once (`--issue 714 --issue 715`): given twice or
// more, it reads as a list.
export const REPEATABLE = ["--issue", "--mockup"];

export function flags(argv) {
  const out = { _: [] };
  for (let k = 0; k < argv.length; k++) {
    const a = argv[k];
    if (!a.startsWith("--")) out._.push(a);
    else if (
      SWITCHES.includes(a) ||
      k + 1 >= argv.length ||
      argv[k + 1].startsWith("--")
    )
      out[a.slice(2)] = true;
    else if (REPEATABLE.includes(a))
      out[a.slice(2)] =
        a.slice(2) in out ? [].concat(out[a.slice(2)], argv[++k]) : argv[++k];
    else out[a.slice(2)] = argv[++k];
  }
  return out;
}
