// The engine's tests run under CI's git settings on every machine (issues #236, #276; i75, i186,
// i52). CI's runner has no global git config: its default branch is master and it has no user.
// A test that leaned on this machine's init.defaultBranch or user.name passed here and failed on
// CI. Loaded with `node --import ./factory/test-env.mjs --test ...`, this points every git the
// tests spawn at factory/test.gitconfig (default branch master, no user, user.useConfigOnly) and
// clears the identity variables, so such a test fails here too. The engine never imports it.
import { fileURLToPath } from "node:url";

process.env.GIT_CONFIG_GLOBAL = fileURLToPath(
  new URL("./test.gitconfig", import.meta.url),
);
process.env.GIT_CONFIG_NOSYSTEM = "1";
for (const name of [
  "GIT_AUTHOR_NAME",
  "GIT_AUTHOR_EMAIL",
  "GIT_COMMITTER_NAME",
  "GIT_COMMITTER_EMAIL",
  "EMAIL",
]) {
  delete process.env[name];
}
