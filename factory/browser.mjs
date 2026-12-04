// What `factory run` (and its old name, `factory browser`) may run for a session, and the macOS
// sandbox it runs in (the owner's choice, 2026-12-04). Chromium registers a Mach service when it
// launches, which Claude's sandbox refuses ("bootstrap_check_in … Permission denied";
// `allowMachLookup` covers lookups, not this), so e2e tests, screen checks and pictures can't run
// in a session. The factory runs them in the item's workspace under its own profile: everything
// allowed but the factory's home, which stays hidden (read and write) as it is from the session.
// Only the commands the project's config names (`run`: { name: { run: [command, ...args], slot } });
// the rest of the line is their arguments. A command with a `slot` first waits for one of the
// machine's slots in that pool (slots.mjs), so heavy work doesn't all run at once.

// The macOS sandbox profile: everything but the factory's home.
export const profile = (home) =>
  `(version 1)(allow default)(deny file-read* file-write* (subpath ${JSON.stringify(home)}))`;

// The pool a command's entry takes a slot in, or null. `slot` says it; an entry without one, in
// the old shape (`browser`: { run, chromium }), takes a browser slot unless `chromium` is false.
export const slotOf = (entry) =>
  Object.hasOwn(entry, "slot")
    ? (entry.slot ?? null)
    : entry.chromium === false
      ? null
      : "browser";

// `argv` is what follows `factory run`: the command's name, its arguments, and `--checks` to
// run the screen checks (FACTORY_CHECKS=1). Anything not in `commands` is refused. The arguments
// never reach a shell, and whatever they point the command at runs in the same sandbox.
export function browserCommand(argv, { home, commands = {}, verb = "run" }) {
  const [name, ...rest] = argv;
  const known = Object.hasOwn(commands, name ?? "") ? commands[name] : null;
  if (!known)
    throw new Error(
      `factory ${verb} runs only: ${Object.keys(commands).join(", ") || "nothing (the project's config names no browser commands and no run commands)"} (got ${name ?? "nothing"})`,
    );
  const checks = rest.includes("--checks");
  const [command, ...base] = known.run;
  const args = [...base, ...rest.filter((a) => a !== "--checks")];
  const slot = slotOf(known);
  return {
    name,
    slot,
    // Commands that start Chromium take a browser slot.
    browser: slot === "browser",
    command: "sandbox-exec",
    args: ["-p", profile(home), command, ...args],
    env: checks ? { FACTORY_CHECKS: "1" } : {},
    show: `${checks ? "FACTORY_CHECKS=1 " : ""}${command} ${args.join(" ")}`,
  };
}

// --------------------------------------------------------------- a shell line's slotted commands

const MANAGERS = new Set(["npm", "pnpm", "yarn", "bun"]);
// Words that only wrap the command after them.
const WRAPPERS = new Set(["env", "time", "exec", "command", "nohup", "nice"]);

// A command's words as the shell would run it: variables set before it, wrappers (`env`, `time`)
// and a package manager's `run` (`pnpm run test` is `pnpm test`) left out.
function words(tokens) {
  let t = [...tokens];
  for (;;) {
    if (t[0] && /^[A-Za-z_][A-Za-z0-9_]*=/.test(t[0])) t.shift();
    else if (t[0] && WRAPPERS.has(t[0])) {
      const wrapper = t.shift();
      // env's own options: `env -u NAME -i cmd`.
      while (wrapper === "env" && t[0]?.startsWith("-"))
        if (["-u", "--unset", "-C", "--chdir"].includes(t.shift())) t.shift();
    } else break;
  }
  // A package's own bin is the command (`node_modules/.bin/playwright` is `playwright`).
  if (t[0] && /(^|\/)node_modules\/\.bin\//.test(t[0]))
    t[0] = t[0].split("/").pop();
  if (MANAGERS.has(t[0]) && ["run", "run-script"].includes(t[1]))
    t = [t[0], ...t.slice(2)];
  return t;
}

// The simple commands in a shell line, each as its words: split at `;`, `&&`, `||`, `|`, `&`,
// newlines, parentheses and command substitution, with quotes taken off.
export function shellCommands(line) {
  const out = [];
  let cur = [];
  let word = "";
  let quote = null;
  let inWord = false;
  const endWord = () => {
    if (inWord) cur.push(word);
    word = "";
    inWord = false;
  };
  const endCommand = () => {
    endWord();
    if (cur.length) out.push(cur);
    cur = [];
  };
  const s = String(line ?? "");
  // A here-document's lines are its command's input, not commands: `cat > f <<'EOF'` ... `EOF`.
  const heredocs = [];
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "\n" && !quote && heredocs.length) {
      endCommand();
      const lines = s.slice(i + 1).split("\n");
      let skip = 0;
      for (const { tag, dash } of heredocs.splice(0)) {
        while (
          skip < lines.length &&
          (dash ? lines[skip].replace(/^\t+/, "") : lines[skip]) !== tag
        )
          skip++;
        skip++; // the closing tag
      }
      i += lines.slice(0, skip).reduce((n, l) => n + l.length + 1, 0);
      continue;
    }
    if (!quote && c === "<" && s[i + 1] === "<" && s[i + 2] !== "<") {
      const m = /^<<(-?)\s*(['"]?)([\w.-]+)\2/.exec(s.slice(i));
      if (m) {
        endWord();
        heredocs.push({ tag: m[3], dash: m[1] === "-" });
        i += m[0].length - 1;
        continue;
      }
    }
    if (quote) {
      if (c === quote) quote = null;
      else if (c === "\\" && quote === '"' && i + 1 < s.length) word += s[++i];
      else word += c;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      inWord = true;
    } else if (c === "\\" && i + 1 < s.length) {
      if (s[i + 1] !== "\n") word += s[i + 1];
      i++;
      inWord = true;
    } else if (c === "$" && s[i + 1] === "(") {
      endCommand();
      i++;
    } else if (";&|\n()`".includes(c)) endCommand();
    else if (/\s/.test(c)) endWord();
    else {
      word += c;
      inWord = true;
    }
  }
  endCommand();
  return out;
}

// The slotted commands a shell line runs directly: for each, its name in `commands` (the
// config's `run`), its pool and the arguments after it. A command matches when its words start
// with the entry's (`pnpm test --filter x` is `test`); the longest entry wins.
export function slottedIn(line, commands = {}) {
  const entries = Object.entries(commands ?? {})
    .map(([name, e]) => ({ name, slot: slotOf(e), words: words(e.run) }))
    .filter((e) => e.slot && e.words.length)
    .sort((a, b) => b.words.length - a.words.length);
  if (!entries.length) return [];
  const found = [];
  for (const tokens of shellCommands(line)) {
    const w = words(tokens);
    const hit = entries.find(
      (e) => e.words.length <= w.length && e.words.every((x, n) => x === w[n]),
    );
    if (hit)
      found.push({
        name: hit.name,
        slot: hit.slot,
        args: w.slice(hit.words.length),
      });
  }
  return found;
}
