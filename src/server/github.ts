/**
 * A factory's GitHub webhook: the events its engine needs (a workflow run
 * finished, a PR closed or merged, a push to the default branch), reduced
 * to the few plain fields it acts on. Nothing else of a payload is kept.
 */

/**
 * The events to subscribe a repo's webhook to: one CI event per run
 * (`workflow_run`; a check suite and its check runs would say the same
 * thing again), PRs and pushes.
 */
export const GITHUB_EVENTS = ["workflow_run", "pull_request", "push"] as const;

/**
 * How long the hub holds the first GitHub event of a burst, so the rest
 * of the burst joins it: the engine wakes once for all of them.
 */
export const GITHUB_SETTLE_MS = 3_000;

const encoder = new TextEncoder();

/** Whether `X-Hub-Signature-256` is this body's HMAC under the secret. */
export async function verifySignature(
  secret: string,
  body: Uint8Array,
  header: string | null | undefined,
): Promise<boolean> {
  const match = /^sha256=([0-9a-f]{64})$/i.exec(header ?? "");
  if (!match) return false;
  const signature = new Uint8Array(32);
  for (let index = 0; index < 32; index++)
    signature[index] = parseInt(match[1]!.slice(index * 2, index * 2 + 2), 16);
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  // verify compares in constant time.
  return crypto.subtle.verify("HMAC", key, signature, body);
}

type Json = Record<string, unknown>;
const obj = (value: unknown): Json =>
  value && typeof value === "object" ? (value as Json) : {};
const str = (value: unknown) => (typeof value === "string" ? value : null);
const prNumbers = (value: unknown) =>
  Array.isArray(value)
    ? value
        .map((pr) => obj(pr).number)
        .filter((number): number is number => typeof number === "number")
    : [];

/**
 * The event the engine hears, from a delivery: its type and payload, or
 * null for one it doesn't need (a check suite or run, a workflow starting,
 * a PR opened, a push to another branch). It is the allowlist: the Worker
 * drops a delivery it returns null for before the hub sees it.
 */
export function githubEvent(
  name: string,
  body: unknown,
): { type: string; payload: Json } | null {
  const data = obj(body);
  const action = str(data.action);
  if (name === "workflow_run") {
    if (action !== "completed") return null;
    const run = obj(data.workflow_run);
    return {
      type: "github.workflow_run",
      payload: {
        name: str(run.name),
        sha: str(run.head_sha),
        branch: str(run.head_branch),
        conclusion: str(run.conclusion),
        prs: prNumbers(run.pull_requests),
        runId: run.id ?? null,
      },
    };
  }
  if (name === "pull_request") {
    if (action !== "closed") return null;
    const pr = obj(data.pull_request);
    return {
      type: "github.pull_request",
      payload: {
        action,
        pr: typeof pr.number === "number" ? pr.number : null,
        merged: pr.merged === true,
        sha: str(obj(pr.head).sha),
        branch: str(obj(pr.head).ref),
        base: str(obj(pr.base).ref),
        mergeSha: str(pr.merge_commit_sha),
      },
    };
  }
  if (name === "push") {
    const main = str(obj(data.repository).default_branch);
    const ref = str(data.ref);
    if (!main || ref !== `refs/heads/${main}`) return null;
    return {
      type: "github.push",
      payload: {
        branch: main,
        sha: str(data.after),
        before: str(data.before),
      },
    };
  }
  return null;
}
