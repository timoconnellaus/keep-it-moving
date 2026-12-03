/**
 * A factory's GitHub webhook: the events its engine needs (CI finished, a
 * PR closed or merged, a push to the default branch), reduced to the few
 * plain fields it acts on. Nothing else of a payload is kept.
 */

/** The events to subscribe a repo's webhook to. */
export const GITHUB_EVENTS = [
  "check_suite",
  "check_run",
  "workflow_run",
  "pull_request",
  "push",
] as const;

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
 * null for one it doesn't need (a check starting, a PR opened, a push to
 * another branch).
 */
export function githubEvent(
  name: string,
  body: unknown,
): { type: string; payload: Json } | null {
  const data = obj(body);
  const action = str(data.action);
  if (
    name === "check_suite" ||
    name === "check_run" ||
    name === "workflow_run"
  ) {
    if (action !== "completed") return null;
    const run = obj(data[name]);
    const suite = name === "check_run" ? obj(run.check_suite) : run;
    return {
      type: `github.${name}`,
      payload: {
        name: name === "check_suite" ? str(obj(run.app).slug) : str(run.name),
        sha: str(run.head_sha),
        branch: str(suite.head_branch),
        conclusion: str(run.conclusion),
        prs: prNumbers(run.pull_requests),
        ...(name === "workflow_run" ? { runId: run.id ?? null } : {}),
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
