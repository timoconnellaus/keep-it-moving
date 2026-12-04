// The factory's sessions in kim. Orca runs each factory session as a chat: it starts `claude` in
// stream-json mode and draws the stream. The factory puts a stand-in `claude` ahead of the real one
// on the PATH (`factory install` writes it; README, "Sessions in kim"). The stand-in hands every
// other use of `claude` straight to the real one. A factory session's chat goes through
// `kim factory relay` instead, which passes the stream through untouched both ways. It also sends
// kim the session's key events (started, approval needed, stopped, ended), a snapshot of the
// conversation at each stop, and the live stream only while the owner has the session open, and
// it takes the owner's approvals and replies back to Claude. Pure, so it is tested directly.

import { role } from "./machine.mjs";
import { itemAt } from "./store.mjs";

// Roles whose sessions read what the owner's kim must not hold: the contract writes the hidden
// scenarios, and the verifier runs them. Their sessions send kim events with no content (the
// tool's name and description, not its input), and no snapshot or live stream.
export const SECRET_ROLES = new Set(["contract", "verifier"]);

// Orca's chats run Claude in stream-json; a terminal or a one-off `claude -p` doesn't.
export const isChat = (argv) =>
  argv.some(
    (a, i) =>
      a === "--input-format=stream-json" ||
      (a === "--input-format" && argv[i + 1] === "stream-json"),
  );

// What the stand-in runs for `claude <argv>` in `cwd`: the relay for a chat in an open item's
// workspace (while the factory is on kim), otherwise the real Claude, unchanged. `kim` is the
// project's kim factory when its config names one; else the state's.
export function sessionCommand(state, { cwd, argv, real, kim = null }) {
  const direct = { command: real, args: argv, relayed: false };
  const factory = kim ?? state?.kim?.id;
  if (!isChat(argv) || !factory) return direct;
  const item = itemAt(state, cwd);
  if (!item || ["done", "dropped"].includes(item.station)) return direct;
  const r = role(item);
  if (!r || r === "idle") return direct;
  // A private item's brief is in its sessions' prompts, so none of its sessions carry content.
  const secret = SECRET_ROLES.has(r) || Boolean(item.source?.brief);
  return {
    command: "kim",
    args: [
      "factory",
      "relay",
      factory,
      "--item",
      item.id,
      "--role",
      r,
      "--title",
      `${item.title}`.slice(0, 200),
      ...(secret ? ["--content", "none"] : []),
      "--",
      real,
      ...argv,
    ],
    relayed: true,
    secret,
  };
}

// The stand-in's shell script. Fast for everything that isn't a factory chat: it finds the real
// `claude` (the next one on the PATH), and hands over unless the call is a stream-json chat whose
// folder is exactly an item's workspace in an installed project's state (Orca starts chats at
// its root). Only then does Node start, to run `relay.mjs`. `states` are the state files of
// every installed project (`factory install` writes the script again for each new one).
export function standIn({
  relay,
  state = null,
  states = state ? [state] : [],
}) {
  const files = states.map((f) => JSON.stringify(f)).join(" ");
  return `#!/bin/sh
# The factory's stand-in for claude (the engine's session.mjs). Written by factory install.
here=$(cd "$(dirname "$0")" && pwd -P)
real=
old_ifs=$IFS
IFS=:
for d in $PATH; do
  [ -n "$d" ] || continue
  [ "$(cd "$d" 2>/dev/null && pwd -P)" = "$here" ] && continue
  if [ -x "$d/claude" ]; then real="$d/claude"; break; fi
done
IFS=$old_ifs
[ -n "$real" ] || real="$HOME/.local/bin/claude"
case " $* " in
  *" --input-format stream-json "*|*" --input-format=stream-json "*) ;;
  *) exec "$real" "$@" ;;
esac
found=
for s in ${files}; do
  grep -qF "\\"worktree\\": \\"$(pwd -P)\\"" "$s" 2>/dev/null && { found=1; break; }
done
[ -n "$found" ] || exec "$real" "$@"
command -v node >/dev/null 2>&1 || exec "$real" "$@"
exec node ${JSON.stringify(relay)} "$real" "$@"
`;
}
