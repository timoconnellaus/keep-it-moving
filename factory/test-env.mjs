// The engine's tests run under CI's git settings on every machine (issues #236, #276): loaded
// with `node --import ./factory/test-env.mjs` (package.json's test:factory). It points git's
// global config at factory/test.gitconfig beside it (no user, init.defaultBranch = master), reads
// no system config, and removes the identity a shell may give git. This process and every child
// it spawns (a node --test file, git, sh) inherit it, so a commit that names no user fails here as
// it does on CI. The engine itself never imports it: outside the tests, git runs as the caller's.
// A scenario run of kim's engine items sets the same through kim's `scenarios.env`
// (.factory/config.mjs).
import { join } from "node:path";

process.env.GIT_CONFIG_GLOBAL = join(import.meta.dirname, "test.gitconfig");
process.env.GIT_CONFIG_NOSYSTEM = "1";
for (const name of [
  "GIT_AUTHOR_NAME",
  "GIT_AUTHOR_EMAIL",
  "GIT_COMMITTER_NAME",
  "GIT_COMMITTER_EMAIL",
  "EMAIL",
])
  delete process.env[name];
