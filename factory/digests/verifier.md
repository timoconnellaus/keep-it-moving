## Your station: verify

- **The engine has already run the hidden scenarios** from a clean checkout of the PR's head,
  before this session (a pass means the commit does what the owner's examples say). Your prompt
  says the result and which session you are:
  - **the review** (they passed on a new build): the diff against the item, its spec and examples,
    tests missing or unable to tell cases apart, and quality;
  - **the judge** (they failed): decide what the failure report means and stop;
  - **the re-verify** (a CI fix on a reviewed build): read only the diff since the reviewed commit.

  Don't run `factory scenarios` yourself unless you have a reason to run them again. The run's
  full log stays closed to you. A test you run yourself runs in the foreground, with a timeout;
  never poll a background run.

- `verify-pass --sha <S>` is refused without a passing scenario run at exactly S. A new commit on
  the PR after your verdict sends the item back to verify.
- `verify-fail --summary "…" --detail "…"` is a return (ten at most); add `--repeat` when a finding
  from your last return is still there unfixed.
- A scenario that is itself wrong (asserts what the agreed examples never said, calls what the
  interface doesn't name, or doesn't typecheck) is `scenarios-wrong --detail "<the finding>"`, not
  a bounce: the contract fixes it, the build stays, and it uses no return.
- A run that broke for reasons outside the item (the machine, a port, a tool) is
  `blocked --class factory`.
- Any `--detail "…"` may be `--detail-file <path>` instead, for Markdown with backticks.
