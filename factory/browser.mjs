// What `factory browser` may run for a session, and the macOS sandbox it runs in (the owner's
// choice, 2026-12-04). Chromium registers a Mach service when it launches, which Claude's sandbox
// refuses ("bootstrap_check_in … Permission denied"; `allowMachLookup` covers lookups, not this),
// so e2e tests, screen checks and pictures can't run in a session. The factory runs them in the
// item's workspace under its own profile: everything allowed but the factory's home, which stays
// hidden (read and write) as it is from the session. Only the commands the project's config
// names (`browser`: { name: { run: [command, ...args], chromium } }); the rest of the line is
// their arguments.

// The macOS sandbox profile: everything but the factory's home.
export const profile = (home) =>
  `(version 1)(allow default)(deny file-read* file-write* (subpath ${JSON.stringify(home)}))`;

// `argv` is what follows `factory browser`: the command's name, its arguments, and `--checks` to
// run the screen checks (FACTORY_CHECKS=1). Anything not in `commands` is refused. The arguments
// never reach a shell, and whatever they point the command at runs in the same sandbox.
export function browserCommand(argv, { home, commands = {} }) {
  const [name, ...rest] = argv;
  const known = Object.hasOwn(commands, name ?? "") ? commands[name] : null;
  if (!known)
    throw new Error(
      `factory browser runs only: ${Object.keys(commands).join(", ") || "nothing (the project's config names no browser commands)"} (got ${name ?? "nothing"})`,
    );
  const checks = rest.includes("--checks");
  const [command, ...base] = known.run;
  const args = [...base, ...rest.filter((a) => a !== "--checks")];
  return {
    // Commands that start Chromium take a browser slot.
    browser: known.chromium !== false,
    command: "sandbox-exec",
    args: ["-p", profile(home), command, ...args],
    env: checks ? { FACTORY_CHECKS: "1" } : {},
    show: `${checks ? "FACTORY_CHECKS=1 " : ""}${command} ${args.join(" ")}`,
  };
}
