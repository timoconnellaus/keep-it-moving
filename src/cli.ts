#!/usr/bin/env node
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import envPaths from "env-paths";
import { checkbox } from "./checkbox.js";
import { normalizeRemote, projectName } from "./shared/remote.js";
import {
  findBrowser,
  NoBrowser,
  renderDesignSvg,
  renderLiveShot,
  renderScreenshot,
  viewerFiles,
} from "./render.js";
import { encodeContentKey, Encryption } from "./sealedApi.js";
import { runRelay, type RelayKim, type RelaySocket } from "./relay.js";
import {
  blobId,
  open as openSealed,
  seal,
  handoffCode,
  importAccountKey,
  newAccountKey,
  sealBytes,
  SEALED_BLOB_OVERHEAD,
  unwrapWith,
} from "./shared/crypto.js";
import {
  BLOB_TYPES,
  FactoryGateSchema,
  FactorySnapshotSchema,
} from "./shared/factory.js";
import {
  type AgentId,
  canonicalSkill,
  installedAgents,
  installSkill,
  parseAgents,
  refreshSkill,
  rememberedAgents,
  SKILL_AGENTS,
  type SkillPaths,
  skillsFolder,
  uninstallSkill,
} from "./skill.js";
import {
  answersHeld,
  armWaiter,
  bindSession,
  markWoken,
  disarmWaiter,
  holdAnswers,
  endSession,
  liveBindings,
  waitedBindings,
  readBindings,
  runHook,
  runStop,
  takeHeld,
  unbindInterview,
  waiterArmed,
  type HookPayload,
  type InboxNews,
  type StopWaitOutcome,
  type Batch,
  type TakeOutcome,
} from "./hook.js";
import {
  HOOK_AGENTS,
  hookEventFor,
  STOP_HOLD_TIMEOUT_S,
  STOP_WAIT_TIMEOUT_S,
  forgetInstalledHooks,
  hooksStatus,
  isHookAgent,
  refreshHooks,
  setHooksOptOut,
  uninstallHooks,
  type HookAgentId,
  type HookRefreshResult,
} from "./hooks.js";
import {
  acquireUpdateLock,
  autoUpdateBlocked,
  belowMinimum,
  checkForUpdate,
  decideUpdate,
  readBuild,
  readUpdateState,
  TOO_OLD_HINT,
  UPDATE_HINT,
  updateDue,
  updateLocked,
  writeUpdateState,
} from "./update.js";
import { checkDesign, DesignCheckError, type Finding } from "./designCheck.js";
import { designTypeOf, parseDesignType } from "./designFiles.js";
import type { DesignType } from "./shared/designs.js";
import type { ArtifactView } from "./shared/schema.js";
import { frameSize } from "./shared/workspace.js";
import { DESIGN_VIEWER_PATH } from "./server/designPage.js";
import { COMMENTS_SOURCE } from "./server/artifactView.js";
import {
  locateSource,
  mapSource,
  REVIEW_PATH,
  serverUrlIn,
  startReviewProxy,
  type ShotRequest,
} from "./review.js";
import { PIN_COLOURS } from "./reviewPage.js";
import { createReviewHandler } from "./reviewServer.js";
import {
  isReviewId,
  newReviewId,
  ReviewStore,
  type AgentPin,
} from "./reviewStore.js";
import {
  applyWrites,
  defaultPath,
  keepRefusal,
  kimPath,
  linksTokens,
  TOKENS_PATH,
  listKimFiles,
  planWrites,
  previewPath,
  pullItem,
  repoRoot,
  type KeptItem,
  type KeptSession,
  type WriteStep,
} from "./designSync.js";

/**
 * KEEP_IT_MOVING_<name>, else the older INTERVIEWER_<name>, so environments
 * set up before the rename keep working.
 */
const setting = (name: string): string | undefined =>
  process.env[`KEEP_IT_MOVING_${name}`] || process.env[`INTERVIEWER_${name}`];

const defaultBase = (
  setting("URL") ?? "https://keep-it-moving.zerobsai.com"
).replace(/\/+$/, "");

/**
 * Whether this runs inside a Multica agent's run. A one-off run has
 * MULTICA_TASK_ID; a warm process Multica keeps for its next tasks has the
 * task's environment in a file instead, and only the agent's own variables.
 */
const insideMultica = () =>
  Boolean(
    process.env.MULTICA_TASK_ID ||
    process.env.MULTICA_TASK_ENV_FILE ||
    process.env.MULTICA_AGENT_ID,
  );

async function main(args: string[]): Promise<void> {
  // Hooks run between an agent's steps: no housekeeping, and never an error.
  // Inside a Multica run they stay out entirely: Multica wakes the agent,
  // and a hook holding the turn would hold its slot.
  if (args[0] === "hook")
    return insideMultica() ? undefined : hookCommand(args[1]);
  // A relay sits in a session's stream: nothing may print, nothing may wait.
  if (args[0] === "factory" && args[1] === "relay")
    return factoryRelay(args.slice(2));
  // A review is served by a detached kim, for as long as it runs.
  if (args[0] === "review" && args[1] === "__daemon")
    return reviewDaemon(args.slice(2));
  housekeeping(args[0]);
  if (!args.length || args.includes("--help") || args[0] === "help")
    return printHelp();
  const [group, action, ...rest] = args;
  if (group === "update")
    return args.includes("--background") ? backgroundUpdate(args) : update();
  if (group === "hooks") return hooksCommand(action, rest);
  if (group === "login") return login();
  if (group === "logout") return logout();
  if (group === "whoami") return whoami();
  if (group === "session") return sessionCommand(action, rest);
  if (group === "question") return questionCommand(action, rest);
  if (group === "artifact") return artifactCommand(action, rest);
  if (group === "design") return designCommand(action, rest);
  if (group === "stage") return stageCommand(action, rest);
  if (group === "chat") return chatCommand(action, rest);
  if (group === "project") return projectCommand(action);
  if (group === "key") return keyCommand(action, rest);
  if (group === "cloud") return cloudCommand(action, rest);
  if (group === "skill") return skillCommand(action, rest);
  if (group === "inbox") return inboxCommand(action, rest);
  if (group === "factory") return factoryCommand(action, rest);
  if (group === "review") return reviewCommand(action, rest);
  if (group === "pin") return pinCommand(action, rest);
  if (group === "draft")
    return draftCommand(
      [action, ...rest].filter((value): value is string => Boolean(value)),
    );
  if (group === "ask")
    return ask(
      [action, ...rest].filter((value): value is string => Boolean(value)),
    );
  if (group === "plan")
    return planCommand(
      [action, ...rest].filter((value): value is string => Boolean(value)),
    );
  if (group === "attach")
    return attach(
      [action, ...rest].filter((value): value is string => Boolean(value)),
    );
  if (group === "events" && action === "next") return eventsNext(rest);
  if (group === "wait")
    return waitForBatch(
      [action, ...rest].filter((value): value is string => Boolean(value)),
    );
  throw new Error(`Unknown command: ${args.join(" ")}`);
}

async function sessionCommand(action: string | undefined, args: string[]) {
  if (action === "create") {
    const embed = args.includes("--embed") || args.includes("--multica");
    if (embed) await refuseEncryptedEmbed();
    let session = await api("/api/sessions", {
      method: "POST",
      body: JSON.stringify({
        title: flag(args, "--title") ?? "Untitled interview",
        stageVisible: args.includes("--open-stage"),
        origin: detectOrigin(args),
      }),
    });
    bindToAgentSession((session as { id: string }).id);
    const assignee = flag(args, "--assign");
    const { id } = session as { id: string };
    let created: Record<string, unknown> = session as Record<string, unknown>;
    try {
      created = { ...created, ...(await embedAndWake(id, args, embed)) };
    } catch (error) {
      // Say what was made, so a failed embed doesn't strand it.
      if (error instanceof Error)
        throw new ApiError(
          `${error.message} The interview was created, without it: ${id}`,
          {
            ...(error instanceof ApiError ? error.details : {}),
            session: created,
          },
        );
      throw error;
    }
    if (!assignee) return output(created);
    session = created;
    try {
      return output({
        ...(session as object),
        ...((await assign(id, assignee)) as object),
      });
    } catch (error) {
      // Say what was made, so a refused assign doesn't strand it.
      if (error instanceof ApiError)
        throw new ApiError(
          `${error.message} The interview was created without an assignee: ${id}`,
          { ...error.details, session },
        );
      throw error;
    }
  }
  if (action === "list")
    return output(
      await api(`/api/sessions${args.includes("--all") ? "?all=true" : ""}`),
    );
  if (action === "delete") return deleteSessions(args);
  const id = positional(args, 0);
  if (action === "show") return output(await api(`/api/sessions/${id}`));
  if (action === "stop" || action === "resume") {
    // What the agent kept goes into the repo first; a conflict leaves the
    // interview running so the agent can merge and stop again.
    const write =
      action === "stop" && !args.includes("--no-write")
        ? await writeKept(id, { dryRun: false, quiet: true })
        : null;
    if (write?.conflicts.length) {
      output(write);
      process.exitCode = 1;
      return;
    }
    const result = (await api(`/api/sessions/${id}/${action}`, {
      method: "POST",
    })) as Record<string, unknown>;
    if (action === "stop") {
      forgetBinding(id);
    } else bindToAgentSession(id);
    if (!write) return output(result);
    const wrote: Record<string, unknown> = { ...write };
    delete wrote.conflicts;
    return output({ ...result, ...wrote });
  }
  if (action === "assign") {
    const email = args.includes("--clear") ? null : positional(args, 1);
    return output(await assign(id, email));
  }
  if (action === "embed") {
    if (args.includes("--revoke"))
      return output(
        await api(`/api/sessions/${id}/embed`, { method: "DELETE" }),
      );
    if (args.includes("--new")) {
      await refuseEncryptedEmbed();
      return output(await api(`/api/sessions/${id}/embed`, { method: "POST" }));
    }
    return output(await api(`/api/sessions/${id}/embed`));
  }
  if (action === "wake") {
    const remove = flag(args, "--remove");
    if (remove) {
      const removed = await api(
        `/api/sessions/${id}/wake/${encodeURIComponent(remove)}`,
        { method: "DELETE" },
      );
      // The last target gone, the Stop hook waits on it again.
      const { targets } = (await api(`/api/sessions/${id}/embed`)) as {
        targets?: unknown[];
      };
      markWokenBinding(id, Boolean(targets?.length));
      return output(removed);
    }
    if (!flag(args, "--webhook") && !flag(args, "--multica"))
      throw new Error("Give --webhook <url> or --multica <issue>");
    return output(await embedAndWake(id, args, false));
  }
  throw new Error(`Unknown session action: ${action ?? ""}`);
}

/**
 * An embed link can't open an end-to-end encrypted interview, and every
 * new interview of an account with encryption on is one: refuse before
 * making it.
 */
async function refuseEncryptedEmbed() {
  const account = (await rawApi("/api/sessions/kim/account")) as {
    publicKey?: string | null;
  };
  if (account.publicKey)
    throw new ApiError(
      "This account has end-to-end encryption on, and an encrypted interview can't be embedded: the embed page has no key to open it.",
      { code: "encrypted" },
    );
}

/**
 * `--embed` makes the interview's embed link; `--multica <issue>` has the
 * service post it on the issue as you (or, with `--comment`, reply under
 * that comment) and wake the issue's agent there; `--webhook <url>` adds a
 * signed webhook, whose secret is printed once.
 */
async function embedAndWake(
  id: string,
  args: string[],
  embed: boolean,
): Promise<Record<string, unknown>> {
  const result: Record<string, unknown> = {};
  let embedToken: string | undefined;
  if (embed) {
    const made = (await api(`/api/sessions/${id}/embed`, {
      method: "POST",
    })) as { embedUrl: string; embedToken: string; comment: string };
    embedToken = made.embedToken;
    result.embedUrl = made.embedUrl;
    result.embedComment = made.comment;
  }
  const issue = flag(args, "--multica");
  if (issue) {
    const workspaceId =
      flag(args, "--multica-workspace") ?? process.env.MULTICA_WORKSPACE_ID;
    result.multica = await api(`/api/sessions/${id}/wake`, {
      method: "POST",
      body: JSON.stringify({
        kind: "multica",
        issue,
        ...(workspaceId ? { workspaceId } : {}),
        ...(flag(args, "--comment")
          ? { commentId: flag(args, "--comment") }
          : {}),
        ...(embedToken ? { embedToken } : {}),
      }),
    });
  }
  const webhook = flag(args, "--webhook");
  if (webhook)
    result.webhook = await api(`/api/sessions/${id}/wake`, {
      method: "POST",
      body: JSON.stringify({ kind: "webhook", url: webhook }),
    });
  if (result.multica || result.webhook) markWokenBinding(id, true);
  return result;
}

/**
 * Deletes each interview named, or with --stopped every stopped one, and
 * prints what went. One that fails doesn't stop the rest; it is listed
 * under `failed` and the command exits 1.
 */
async function deleteSessions(args: string[]) {
  const ids = args.includes("--stopped")
    ? (
        (await api("/api/sessions?all=true")) as Array<{
          id: string;
          status: string;
        }>
      )
        .filter((session) => session.status === "stopped")
        .map((session) => session.id)
    : args.length
      ? args
      : [positional(args, 0)];
  const deleted: Array<{ id: string; title: string; assignee: string | null }> =
    [];
  const failed: Array<{ id: string; error: string }> = [];
  for (const id of ids)
    try {
      // The Worker forgets an assigned interview's share as it goes.
      const { title, assignee } = (await api(`/api/sessions/${id}`, {
        method: "DELETE",
      })) as { title: string; assignee: string | null };
      forgetBinding(id);
      deleted.push({ id, title, assignee });
    } catch (error) {
      failed.push({
        id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  output(failed.length ? { deleted, failed } : { deleted });
  if (failed.length) process.exitCode = 1;
}

/**
 * Hands an interview to someone else to answer, or takes it back with null.
 * They sign in with Google as that email at the returned URL.
 */
const assign = (id: string, email: string | null) =>
  api(`/api/sessions/${id}/assign`, {
    method: "POST",
    body: JSON.stringify({ email }),
  });

async function questionCommand(action: string | undefined, args: string[]) {
  const sessionId = positional(args, 0);
  if (action === "add") {
    const supplied = await jsonInput(args);
    const input = supplied ?? questionFromFlags(args);
    return output(
      await api(`/api/sessions/${sessionId}/questions`, {
        method: "POST",
        body: JSON.stringify(input),
      }),
    );
  }
  const questionId = positional(args, 1);
  if (action === "update") {
    const input = (await jsonInput(args)) ?? questionFromFlags(args);
    return output(
      await api(`/api/sessions/${sessionId}/questions/${questionId}`, {
        method: "PATCH",
        body: JSON.stringify(input),
      }),
    );
  }
  if (action === "delete")
    return output(
      await api(`/api/sessions/${sessionId}/questions/${questionId}`, {
        method: "DELETE",
      }),
    );
  if (action === "focus")
    return output(
      await api(`/api/sessions/${sessionId}/focus`, {
        method: "POST",
        body: JSON.stringify({
          questionId: questionId === "none" ? null : questionId,
        }),
      }),
    );
  if (action === "reorder") {
    const position = Number(flag(args, "--position"));
    return output(
      await api(`/api/sessions/${sessionId}/questions/${questionId}`, {
        method: "PATCH",
        body: JSON.stringify({ position }),
      }),
    );
  }
  throw new Error(`Unknown question action: ${action ?? ""}`);
}

/** Content from --file (a path, or - for stdin) or --content. */
async function artifactContent(args: string[]): Promise<string | undefined> {
  const file = flag(args, "--file");
  if (file === "-") {
    let text = "";
    for await (const chunk of process.stdin) text += chunk;
    return text;
  }
  if (file) return readFileSync(file, "utf8");
  return flag(args, "--content");
}

const KIND_BY_EXTENSION: Record<string, string> = {
  md: "document",
  markdown: "document",
  svg: "diagram",
  html: "mockup",
  htm: "mockup",
  css: "tokens",
};

/**
 * A saved design's response, with how it lays out: what to change, though
 * it was saved either way.
 */
function withWarnings(response: unknown, warnings: Finding[]): unknown {
  if (warnings.length === 0 || typeof response !== "object" || !response)
    return response;
  return {
    ...response,
    layout: {
      warnings,
      note: "Saved. These make it harder to read; fix what's cheap and update it, or tell the user why not.",
    },
  };
}

/** Artifact fields from a file or --content. */
async function artifactInput(args: string[]): Promise<{ content?: string }> {
  const content = await artifactContent(args);
  return content === undefined ? {} : { content };
}

function artifactFields(args: string[], input: { content?: string }) {
  const fields: Record<string, unknown> = {};
  const title = flag(args, "--title");
  if (title) fields.title = title;
  if (input.content !== undefined) fields.content = input.content;
  const description = flag(args, "--description");
  if (description !== undefined) fields.description = description;
  if (args.includes("--show")) fields.show = true;
  if (args.includes("--keep")) fields.keep = true;
  if (args.includes("--no-keep")) fields.keep = false;
  const base = flag(args, "--base");
  const repoPath = flag(args, "--repo-path");
  if (base !== undefined || repoPath !== undefined) {
    if (!repoPath)
      throw new Error(
        "--base needs --repo-path, the file's path in the repo (e.g. .kim/designs/data-model.dbml)",
      );
    fields.repo = {
      path: repoPath,
      baseCommit: flag(args, "--base-commit") ?? null,
      baseContent: base === undefined ? null : readFileSync(base, "utf8"),
    };
  }
  return fields;
}

/** The repo the current directory is in, which must be the interview's. */
async function interviewRepo(sessionId: string): Promise<string> {
  const root = repoRoot(process.cwd());
  if (!root)
    throw new Error(
      "Run this inside the interview's repo: kim reads and writes its .kim/ folder",
    );
  const session = (await api(`/api/sessions/${sessionId}`)) as {
    project: { key: string } | null;
  };
  const here = repoOrigin(root).projectKey;
  // A repo keeps the key it had before it got a remote: its folder's name.
  const common = git(
    root,
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  );
  const keys = [
    here,
    common && `local/${basename(dirname(common)).toLowerCase()}`,
  ];
  if (session.project && here && !keys.includes(session.project.key))
    throw new Error(
      `This interview belongs to ${session.project.key}, but this folder is in ${here}; run it from that repo`,
    );
  return root;
}

interface KeptResponse {
  session: KeptSession & { status: string };
  artifacts: KeptItem[];
}

/**
 * Writes what the agent kept into the repo's .kim/ folder. Nothing is
 * written if any file changed since the interview copied it: each
 * conflict's versions are saved for the agent to merge.
 */
async function writeKept(
  sessionId: string,
  options: { dryRun: boolean; quiet: boolean },
) {
  // A deployment from before .kim/ has nothing kept, and stopping still works.
  const response = await authorizedFetch(`/api/sessions/${sessionId}/kept`);
  if (response.status === 404 && options.quiet) return null;
  if (!response.ok) throw await apiError(response);
  const kept = await encryption.open((await response.json()) as KeptResponse);
  if (!kept.artifacts.length) {
    if (options.quiet) return null;
    return { written: [], conflicts: [], note: "Nothing is marked to keep" };
  }
  const root = await interviewRepo(sessionId);
  const steps = planWrites(root, kept.session, kept.artifacts);
  const summary = (step: WriteStep) => ({
    artifactId: step.artifactId,
    title: step.title,
    path: step.path,
    action: step.action,
  });
  if (options.dryRun) return { plan: steps.map(summary), conflicts: [] };
  const { written, conflicts } = applyWrites(root, steps);
  const previews = conflicts.length
    ? { written: [], failed: [] }
    : await writePreviews(sessionId, root, kept.artifacts, steps);
  return {
    written: written.map(summary),
    ...(previews.written.length ? { previews: previews.written } : {}),
    ...(previews.failed.length ? { previewsFailed: previews.failed } : {}),
    unchanged: steps
      .filter((step) => step.action === "unchanged")
      .map((step) => step.path),
    conflicts,
    ...(conflicts.length
      ? {
          nextStep:
            "Nothing was written. Each conflict's file changed since the interview copied it. Merge ours with theirs (base is what the interview started from), then run `kim design rebase <session> <artifact> --file <merged>` for each, show the user, and write again.",
        }
      : {}),
  };
}

/**
 * Each written design's rendered SVG, beside it in the repo, so a PR shows
 * the picture: the design viewer draws it in a browser on this machine
 * and exports it. A design that didn't change gets one only if it has
 * none. A preview that fails leaves the design written, and says why.
 */
async function writePreviews(
  sessionId: string,
  root: string,
  items: KeptItem[],
  steps: WriteStep[],
) {
  const written: string[] = [];
  const failed: Array<{ path: string; error: string }> = [];
  let browser: string | null | undefined;
  for (const step of steps) {
    const item = items.find((candidate) => candidate.id === step.artifactId);
    if (item?.kind !== "design") continue;
    const path = previewPath(step.path);
    if (step.action === "unchanged" && existsSync(join(root, path))) continue;
    if (browser === undefined)
      try {
        browser = findBrowser();
      } catch (error) {
        if (!(error instanceof NoBrowser)) throw error;
        browser = null;
      }
    if (!browser) {
      failed.push({
        path,
        error:
          "No Chrome, Edge or Chromium here to draw it with (KIM_BROWSER names one); the design is written without its preview",
      });
      continue;
    }
    try {
      const { content } = (await api(
        `/api/sessions/${sessionId}/artifacts/${item.id}/page`,
      )) as { content: string };
      writeFileSync(
        join(root, path),
        await renderDesignSvg(content, defaultBase, browser),
      );
      written.push(path);
    } catch (error) {
      failed.push({
        path,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return { written, failed };
}

async function designCommand(action: string | undefined, args: string[]) {
  if (action === "list") {
    const root = repoRoot(process.cwd());
    if (!root) throw new Error("Run this inside a repo");
    return output({ root, files: listKimFiles(root) });
  }
  const sessionId = positional(args, 0);
  if (!sessionId) throw new Error("A session id is required");
  if (action === "pull") {
    const paths = args.slice(1).filter((arg, index, all) => {
      if (isFlag(arg)) return false;
      const previous = all[index - 1];
      return previous !== "--title" && previous !== "--description";
    });
    if (!paths.length) throw new Error("Name the .kim/ files to pull");
    const root = await interviewRepo(sessionId);
    const added = [];
    // A mockup using the design system needs its tokens to draw; they
    // come along, out of sight until the interview changes them.
    const linked = paths.some((path) => {
      const file = kimPath(root, process.cwd(), path);
      return (
        /\.html?$/i.test(file) &&
        linksTokens(readFileSync(join(root, file), "utf8"))
      );
    });
    if (
      linked &&
      existsSync(join(root, TOKENS_PATH)) &&
      !paths.some((path) => kimPath(root, process.cwd(), path) === TOKENS_PATH)
    ) {
      const session = (await api(`/api/sessions/${sessionId}`)) as {
        artifacts: Array<{ kind: string }>;
      };
      if (!session.artifacts.some((artifact) => artifact.kind === "tokens"))
        added.push(
          await api(`/api/sessions/${sessionId}/artifacts`, {
            method: "POST",
            body: JSON.stringify({
              ...pullItem(root, TOKENS_PATH),
              title: "Design system",
            }),
          }),
        );
    }
    for (const path of paths) {
      const item = pullItem(root, kimPath(root, process.cwd(), path));
      const refusal = args.includes("--keep") && keepRefusal(item);
      if (refusal) throw new Error(refusal);
      const title = paths.length === 1 ? flag(args, "--title") : undefined;
      const description = flag(args, "--description");
      added.push(
        await api(`/api/sessions/${sessionId}/artifacts`, {
          method: "POST",
          body: JSON.stringify({
            ...item,
            title: title ?? item.title,
            ...(description !== undefined ? { description } : {}),
            keep: args.includes("--keep"),
            show: args.includes("--show"),
          }),
        }),
      );
    }
    return output({ artifacts: added });
  }
  if (action === "keep" || action === "drop") {
    const artifactId = positional(args, 1);
    if (!artifactId) throw new Error("An artifact id is required");
    if (action === "keep") {
      const session = (await api(`/api/sessions/${sessionId}`)) as {
        artifacts: Array<{
          id: string;
          kind: KeptItem["kind"];
          title: string;
          repo?: { path: string };
        }>;
      };
      const artifact = session.artifacts.find((item) => item.id === artifactId);
      if (!artifact) throw new Error("Artifact not found");
      const refusal = keepRefusal({ ...artifact, repo: artifact.repo ?? null });
      if (refusal) throw new Error(refusal);
    }
    return output(
      await api(`/api/sessions/${sessionId}/artifacts/${artifactId}`, {
        method: "PATCH",
        body: JSON.stringify({ keep: action === "keep" }),
      }),
    );
  }
  if (action === "write")
    return output(
      (await writeKept(sessionId, {
        dryRun: args.includes("--dry-run"),
        quiet: false,
      }))!,
    );
  if (action === "rebase") {
    // After a conflict: the merged version becomes the interview's, and
    // the repo file as it is now becomes what it is compared with.
    const artifactId = positional(args, 1);
    const file = flag(args, "--file");
    if (!artifactId || !file)
      throw new Error(
        "Usage: kim design rebase <session> <artifact> --file <merged>",
      );
    const kept = (await api(`/api/sessions/${sessionId}/kept`)) as KeptResponse;
    const item = kept.artifacts.find((artifact) => artifact.id === artifactId);
    if (!item) throw new Error("That artifact isn't marked to keep");
    const root = await interviewRepo(sessionId);
    const path = item.repo?.path ?? defaultPath(item, kept.session);
    const current = join(root, path);
    return output(
      await api(`/api/sessions/${sessionId}/artifacts/${artifactId}`, {
        method: "PATCH",
        body: JSON.stringify({
          content: readFileSync(file === "-" ? 0 : file, "utf8"),
          repo: {
            path,
            baseCommit: git(root, "rev-parse", "HEAD"),
            baseContent: existsSync(current)
              ? readFileSync(current, "utf8")
              : null,
          },
          show: true,
        }),
      }),
    );
  }
  throw new Error(`Unknown design action: ${action ?? ""}`);
}

async function artifactCommand(action: string | undefined, args: string[]) {
  const sessionId = positional(args, 0);
  if (action === "add") {
    const input = await artifactInput(args);
    if (input.content === undefined)
      throw new Error("--file <path|-> or --content is required");
    const file = flag(args, "--file");
    const typeFlag = flag(args, "--type");
    const designType = typeFlag
      ? parseDesignType(typeFlag)
      : designTypeOf(file, input.content);
    const kind = designType
      ? "design"
      : (flag(args, "--kind") ??
        KIND_BY_EXTENSION[file?.split(".").pop()?.toLowerCase() ?? ""]);
    if (!kind)
      throw new Error(
        "--kind is required (document, diagram, mockup); designs (.dbml, .d2, .mmd, OpenAPI .yaml) are detected",
      );
    if (kind === "design" && !designType)
      throw new Error(
        "A design needs --type (data-model, architecture, data-flow, sequence, state, api)",
      );
    const warnings = designType
      ? await checkDesign(designType, input.content, file)
      : [];
    const fields = artifactFields(args, input);
    if (designType) fields.designType = designType;
    fields.title ??= file?.split("/").pop() ?? "Untitled";
    return output(
      withWarnings(
        await api(`/api/sessions/${sessionId}/artifacts`, {
          method: "POST",
          body: JSON.stringify({ kind, ...fields }),
        }),
        warnings,
      ),
    );
  }
  const artifactId = positional(args, 1);
  if (action === "update") {
    const input = await artifactInput(args);
    let warnings: Finding[] = [];
    if (input.content !== undefined) {
      const view = (await api(`/api/sessions/${sessionId}`)) as {
        artifacts?: Array<{ id: string; designType?: DesignType | null }>;
      };
      const designType = view.artifacts?.find(
        (artifact) => artifact.id === artifactId,
      )?.designType;
      if (designType)
        warnings = await checkDesign(
          designType,
          input.content,
          flag(args, "--file"),
        );
    }
    return output(
      withWarnings(
        await api(`/api/sessions/${sessionId}/artifacts/${artifactId}`, {
          method: "PATCH",
          body: JSON.stringify(artifactFields(args, input)),
        }),
        warnings,
      ),
    );
  }
  if (action === "show")
    return output(
      await api(`/api/sessions/${sessionId}/stage`, {
        method: "POST",
        body: JSON.stringify({
          artifactId: artifactId === "none" ? null : artifactId,
        }),
      }),
    );
  if (action === "delete")
    return output(
      await api(`/api/sessions/${sessionId}/artifacts/${artifactId}`, {
        method: "DELETE",
      }),
    );
  if (action === "screenshot") {
    if (!artifactId) throw new Error("An artifact id is required");
    const session = (await api(`/api/sessions/${sessionId}`)) as {
      artifacts: ArtifactView[];
    };
    const artifact = session.artifacts.find((item) => item.id === artifactId);
    if (!artifact) throw new Error("Artifact not found");
    const page =
      artifact.format === "html" || artifact.format === "svg"
        ? ((await api(
            `/api/sessions/${sessionId}/artifacts/${artifactId}/page`,
          )) as { content: string })
        : { content: "" };
    const frame = frameSize(artifact);
    return screenshotArtifact(
      {
        id: artifact.id,
        title: artifact.title,
        format: artifact.format,
        revision: artifact.revision,
        frame: { width: frame.w, height: frame.h },
        content: page.content,
      },
      args,
      "you wrote it, so read your file",
    );
  }
  throw new Error(`Unknown artifact action: ${action ?? ""}`);
}

/** Creates or replaces the session's single plan document. */
async function planCommand(args: string[]) {
  const sessionId = positional(args, 0);
  const content = await artifactContent(args);
  if (content === undefined)
    throw new Error("--file <path|-> or --content is required");
  const fields = artifactFields(args, { content });
  fields.title ??= "Plan";
  return output(
    await api(`/api/sessions/${sessionId}/artifacts`, {
      method: "POST",
      body: JSON.stringify({ kind: "plan", ...fields }),
    }),
  );
}

/** Runs git in a directory (default: this process's), or returns null. */
function git(cwd: string | undefined, ...args: string[]): string | null {
  try {
    return (
      execFileSync("git", args, {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        ...(cwd ? { cwd } : {}),
      }).trim() || null
    );
  } catch {
    return null;
  }
}

/**
 * The repo a directory belongs to: its project key (the normalised remote,
 * or the main checkout's folder without one), branch and worktree.
 */
function repoOrigin(cwd?: string): Record<string, string> {
  const origin: Record<string, string> = {};
  const remote = git(cwd, "remote", "get-url", "origin");
  const common = git(
    cwd,
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  );
  if (remote) origin.projectKey = normalizeRemote(remote);
  else if (common)
    origin.projectKey = `local/${basename(dirname(common)).toLowerCase()}`;
  const branch = git(cwd, "rev-parse", "--abbrev-ref", "HEAD");
  if (branch) origin.branch = branch;
  const top = git(cwd, "rev-parse", "--show-toplevel");
  if (top) origin.worktree = basename(top);
  return origin;
}

/** "claude-code_2-1-286_agent" → "Claude Code", from the shared AI_AGENT convention. */
function agentName(): string | undefined {
  const raw = process.env.AI_AGENT?.split("_")[0];
  if (raw)
    return raw
      .split("-")
      .map((word) => word[0]!.toUpperCase() + word.slice(1))
      .join(" ");
  if (process.env.CLAUDECODE) return "Claude Code";
  return undefined;
}

/**
 * Where this interview runs. The project is the git remote, so every
 * worktree and cloud session of a repo lands in one project; without a
 * remote it is the main checkout's folder. --project names one explicitly.
 */
function detectOrigin(args: string[]): Record<string, string> {
  const origin: Record<string, string> = {};
  const set = (key: string, value: string | null | undefined) => {
    if (value) origin[key] = value;
  };
  const repo = repoOrigin();
  set("projectKey", repo.projectKey);
  set("project", flag(args, "--project"));
  set("branch", repo.branch);
  set("worktree", repo.worktree);
  set("agent", flag(args, "--agent") ?? agentName());
  set("agentSession", flag(args, "--agent-session"));
  const location =
    flag(args, "--location") ??
    (process.env.CLAUDE_CODE_REMOTE === "true" ? "cloud" : undefined);
  set("location", location ?? (process.env.CLAUDECODE ? "local" : undefined));
  return origin;
}

// ---------------------------------------------------------------- factories

/** The engine's events on a wait, and how long one waits by default. */
const FACTORY_WAIT_MS = 600_000;
/** The largest file a factory takes (the service checks it too). */
const FACTORY_FILE_MAX = 25 * 1024 * 1024;
const MEDIA_BY_EXTENSION: Record<string, string> = {
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".html": "text/html",
  ".htm": "text/html",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".md": "text/markdown",
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface FactoryListed {
  id: string;
  title: string;
  project: { key: string; name: string } | null;
}

/**
 * A factory named on the command line (its id, its project's name or key,
 * or its title), or the one for the repo this runs in.
 */
async function factoryRef(ref: string | undefined): Promise<string> {
  if (ref && UUID.test(ref)) return ref;
  const { factories } = (await api("/api/sessions/factories")) as {
    factories: FactoryListed[];
  };
  const projectKey = ref ? null : repoOrigin().projectKey;
  if (!ref && !projectKey)
    throw new Error(
      "Name the factory (its id or project), or run this in its repo",
    );
  const wanted = (ref ?? "").toLowerCase();
  const found = factories.find((factory) =>
    ref
      ? factory.id === ref ||
        factory.project?.name.toLowerCase() === wanted ||
        factory.project?.key === ref ||
        factory.title.toLowerCase() === wanted
      : factory.project?.key === projectKey,
  );
  if (!found)
    throw new Error(
      ref
        ? `No factory ${ref}; \`kim factory list\` lists them`
        : `This repo (${projectKey}) has no factory; \`kim factory create\` makes one`,
    );
  return found.id;
}

async function factoryCommand(action: string | undefined, args: string[]) {
  if (action === "create") {
    const origin = detectOrigin(args);
    return output(
      await api("/api/sessions/factories", {
        method: "POST",
        body: JSON.stringify({
          title:
            flag(args, "--title") ??
            origin.project ??
            (origin.projectKey ? projectName(origin.projectKey) : "Factory"),
          origin: {
            ...(origin.projectKey ? { projectKey: origin.projectKey } : {}),
            ...(origin.project ? { project: origin.project } : {}),
          },
        }),
      }),
    );
  }
  if (action === "list") return output(await api("/api/sessions/factories"));
  const named = positionals(args);
  // `ack <cursor>` in the factory's repo names no factory.
  const ref =
    action === "ack" && named.length === 1 && /^\d+$/.test(named[0]!)
      ? undefined
      : named[0];
  const id = await factoryRef(ref);
  const path = `/api/sessions/factories/${encodeURIComponent(id)}`;
  if (action === "show") return output(await api(path));
  if (action === "push") {
    const file = flag(args, "--file");
    if (!file) throw new Error("--file <state.json|-> is required");
    const state = FactorySnapshotSchema.parse(
      await withUploads(id, await readJsonFile(file), fileDir(file)),
    );
    return output(
      await api(`${path}/state`, {
        method: "PUT",
        body: JSON.stringify(state),
      }),
    );
  }
  if (action === "gate") {
    const file = flag(args, "--file");
    if (!file) throw new Error("--file <gate.json|-> is required");
    const gate = FactoryGateSchema.parse(
      await withUploads(id, await readJsonFile(file), fileDir(file)),
    );
    return output(
      await api(`${path}/gates/${encodeURIComponent(gate.id)}`, {
        method: "PUT",
        body: JSON.stringify(gate),
      }),
    );
  }
  if (action === "upload") {
    const files = named.slice(1);
    if (!files.length) throw new Error("Name the files to upload");
    const uploaded = await uploadFactoryFiles(
      id,
      files.map((file) => ({ file: resolve(file) })),
    );
    return output({
      files: files.map((file, n) => ({ file, ...uploaded[n]! })),
    });
  }
  if (action === "ranking") return output(await api(`${path}/ranking`));
  if (action === "wait") return output(await factoryWait(id, path, args));
  if (action === "ack") {
    const cursor = ref === undefined ? named[0] : named[1];
    if (!cursor || !/^\d+$/.test(cursor))
      throw new Error("Give the cursor of the last event handled");
    return output(
      await api(`${path}/ack`, {
        method: "POST",
        body: JSON.stringify({ cursor: Number(cursor) }),
      }),
    );
  }
  if (action === "stop" || action === "run")
    return output(
      await api(`${path}/line`, {
        method: "POST",
        body: JSON.stringify(
          action === "stop"
            ? { state: "stopped", reason: flag(args, "--reason") ?? null }
            : { state: "running" },
        ),
      }),
    );
  if (action === "chat") {
    // The engine wakes the factory's coordinator through the chat.
    if (flag(args, "--type") !== "wake")
      throw new Error("--type wake is required: the engine's chat is a wake");
    const file = flag(args, "--text-file");
    const text = file ? readFileSync(file, "utf8") : flag(args, "--text");
    if (!text?.trim()) throw new Error("--text <text> or --text-file <file>");
    return output(
      await api(`${path}/chat`, {
        method: "POST",
        body: JSON.stringify({
          type: "wake",
          text,
          item: flag(args, "--item") ?? null,
        }),
      }),
    );
  }
  if (action === "webhook") return output(await factoryWebhook(id, path, args));
  if (action === "delete") return output(await api(path, { method: "DELETE" }));
  throw new Error(`Unknown factory action: ${action ?? ""}`);
}

/**
 * `kim factory relay <factory> --item <id> --role <role> [--title <text>]
 * [--content none] -- <command> <args…>`: runs an agent session (Claude
 * Code in stream-json mode, as Orca starts it) under kim's relay, which
 * passes the stream through untouched and tells kim its key events. Exits
 * as the child does.
 */
async function factoryRelay(args: string[]) {
  const split = args.indexOf("--");
  if (split < 0 || split === args.length - 1)
    throw new Error(
      "Give the command after --: kim factory relay <factory> --item <id> --role <role> -- claude …",
    );
  const own = args.slice(0, split);
  const [command, ...commandArgs] = args.slice(split + 1);
  const ref = positionals(own)[0];
  const item = flag(own, "--item");
  const role = flag(own, "--role");
  if (!item || !role) throw new Error("--item and --role are required");
  const content = flag(own, "--content") ?? "full";
  if (content !== "full" && content !== "none")
    throw new Error("--content is full (the default) or none");
  // Each problem with kim once: stderr is the session's too.
  const said = new Set<string>();
  const kim: RelayKim = {
    async resolve() {
      const factory = await factoryRef(ref);
      const key = await encryption.factoryKey(factory);
      return {
        factory,
        key: key && {
          seal: (text) => seal(key, text),
          open: (text) => openSealed(key, text),
          sealBytes: (bytes) => sealBytes(key, bytes),
        },
      };
    },
    async socket(path) {
      const token = await accessToken();
      // Node's WebSocket takes headers, unlike a browser's.
      return new WebSocket(`${defaultBase.replace(/^http/, "ws")}${path}`, {
        headers: token ? { authorization: `Bearer ${token}` } : {},
      } as unknown as string[]) as unknown as RelaySocket;
    },
    async upload(path, bytes) {
      const response = await authorizedFetch(path, {
        method: "PUT",
        body: bytes as Uint8Array<ArrayBuffer>,
        headers: { "content-type": "application/octet-stream" },
      });
      if (!response.ok) throw await apiError(response);
    },
  };
  const { code, signal } = await runRelay({
    factoryRef: ref ?? "this-repo",
    item,
    role,
    title: flag(own, "--title") ?? null,
    content,
    command: command!,
    args: commandArgs,
    stdin: process.stdin,
    stdout: process.stdout,
    spoolDir: join(envPaths("keep-it-moving").config, "factory-sessions"),
    kim,
    forwardSignals: true,
    log: (message) => {
      if (said.has(message)) return;
      said.add(message);
      process.stderr.write(`${message}\n`);
    },
  });
  if (signal) {
    process.removeAllListeners(signal);
    process.kill(process.pid, signal);
  }
  process.exit(code ?? 1);
}

const fileDir = (file: string) =>
  file === "-" ? process.cwd() : dirname(resolve(file));

async function readJsonFile(file: string): Promise<unknown> {
  if (file === "-") {
    let text = "";
    for await (const chunk of process.stdin) text += chunk;
    return JSON.parse(text);
  }
  return JSON.parse(readFileSync(file, "utf8"));
}

/**
 * Uploads every `file` a state or gate names (a walkthrough part's video,
 * a mockup option), relative to its JSON, and puts the blob in its place.
 * One `missing` request asks which of them the factory lacks.
 */
async function withUploads(
  id: string,
  value: unknown,
  base: string,
): Promise<unknown> {
  const named: Array<{ file: string; type?: string | undefined }> = [];
  const visit = (item: unknown) => {
    if (Array.isArray(item)) return item.forEach(visit);
    if (!item || typeof item !== "object") return;
    const entries = item as Record<string, unknown>;
    for (const [key, child] of Object.entries(entries))
      if (key !== "file") visit(child);
    if (typeof entries.file === "string")
      named.push({
        file: resolve(base, entries.file),
        type:
          typeof entries.contentType === "string"
            ? entries.contentType
            : undefined,
      });
  };
  visit(value);
  const uploaded = await uploadFactoryFiles(id, named);
  let next = 0;
  const replace = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(replace);
    if (!item || typeof item !== "object") return item;
    const entries = item as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(entries))
      if (key !== "file") out[key] = replace(child);
    if (typeof entries.file !== "string") return out;
    const { blob, contentType } = uploaded[next++]!;
    return { ...out, blob, contentType };
  };
  return replace(value);
}

/** A file's blob id, by its path, as last hashed: kept while its size and time stay. */
interface HashCache {
  [file: string]: {
    size: number;
    mtimeMs: number;
    kid: string | null;
    blob: string;
  };
}
const HASH_CACHE_ENTRIES = 5_000;
const hashCacheFile = () =>
  join(envPaths("keep-it-moving").config, "factory-file-hashes.json");
function readHashCache(): HashCache {
  try {
    return JSON.parse(readFileSync(hashCacheFile(), "utf8")) as HashCache;
  } catch {
    return {};
  }
}
function writeHashCache(cache: HashCache) {
  const names = Object.keys(cache);
  const kept: HashCache = {};
  for (const name of names.slice(-HASH_CACHE_ENTRIES))
    kept[name] = cache[name]!;
  try {
    const file = hashCacheFile();
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file, JSON.stringify(kept), { mode: 0o600 });
  } catch {
    /* only a cache */
  }
}

/**
 * Files into the factory's storage, sealed with its key when it has one.
 * Their ids are hashes of the files (cached by size and time), so one
 * `missing` request finds those already there, and those aren't sent.
 */
async function uploadFactoryFiles(
  id: string,
  named: Array<{ file: string; type?: string | undefined }>,
): Promise<
  Array<{ blob: string; contentType: string; size: number; uploaded: boolean }>
> {
  if (!named.length) return [];
  const key = await encryption.factoryKey(id);
  const kid = key?.kid ?? null;
  const cache = readHashCache();
  let cacheChanged = false;
  const files = [];
  for (const { file, type } of named) {
    const contentType =
      type ??
      MEDIA_BY_EXTENSION[file.slice(file.lastIndexOf(".")).toLowerCase()];
    if (
      !contentType ||
      !(BLOB_TYPES as readonly string[]).includes(contentType)
    )
      throw new Error(
        `${file}: a factory takes ${Object.keys(MEDIA_BY_EXTENSION).join(", ")} files`,
      );
    const { size, mtimeMs } = statSync(file);
    if (size > FACTORY_FILE_MAX)
      throw new Error(
        `${file} is ${(size / 1024 / 1024).toFixed(1)} MB; a factory takes files up to 25 MB`,
      );
    const cached = cache[file];
    let blob: string;
    if (
      cached &&
      cached.size === size &&
      cached.mtimeMs === mtimeMs &&
      cached.kid === kid
    )
      blob = cached.blob;
    else {
      blob = await blobId(new Uint8Array(readFileSync(file)), key);
      delete cache[file];
      cache[file] = { size, mtimeMs, kid, blob };
      cacheChanged = true;
    }
    files.push({ file, contentType, size, blob });
  }
  if (cacheChanged) writeHashCache(cache);

  const path = `/api/sessions/factories/${encodeURIComponent(id)}/blobs`;
  const ids = [...new Set(files.map((file) => file.blob))];
  const missing = new Set<string>();
  for (let start = 0; start < ids.length; start += 1_000) {
    const answer = (await rawApi(`${path}/missing`, {
      method: "POST",
      body: JSON.stringify({ ids: ids.slice(start, start + 1_000) }),
    })) as { missing: string[] };
    for (const blob of answer.missing) missing.add(blob);
  }
  const sent = new Set<string>();
  for (const { file, contentType, blob } of files) {
    if (!missing.has(blob) || sent.has(blob)) continue;
    const bytes = new Uint8Array(readFileSync(file));
    // Changed since it was hashed: its id would no longer be its hash.
    if ((await blobId(bytes, key)) !== blob) {
      delete cache[file];
      writeHashCache(cache);
      throw new Error(`${file} changed while it was being uploaded; try again`);
    }
    await uploadFactoryFile(
      `${path}/${blob}`,
      key ? await sealBytes(key, bytes) : bytes,
      contentType,
    );
    sent.add(blob);
  }
  return files.map(({ blob, contentType, size }) => ({
    blob,
    contentType,
    size: size + (key ? SEALED_BLOB_OVERHEAD : 0),
    uploaded: missing.has(blob),
  }));
}

/** Refusals another try wouldn't change. */
const FINAL_UPLOAD_STATUS = new Set([401, 402, 403, 404, 411, 413, 415]);

/** One file's bytes; an upload cut off (or failed on the way) is sent once more. */
async function uploadFactoryFile(
  path: string,
  body: Uint8Array,
  contentType: string,
): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    let response: Response;
    try {
      response = await authorizedFetch(path, {
        method: "PUT",
        body: body as Uint8Array<ArrayBuffer>,
        headers: { "content-type": contentType },
      });
    } catch (error) {
      if (attempt < 2) continue;
      throw error;
    }
    if (response.ok) return;
    if (attempt < 2 && !FINAL_UPLOAD_STATUS.has(response.status)) {
      await response.body?.cancel().catch(() => undefined);
      continue;
    }
    throw await apiError(response);
  }
}

/**
 * The engine's events, once there are any: the owner's decisions, ranking
 * and line control, and GitHub's. `--ack` first acknowledges what the last
 * wait returned; until then it comes again.
 */
async function factoryWait(id: string, path: string, args: string[]) {
  const deadline =
    Date.now() + Number(flag(args, "--timeout") ?? FACTORY_WAIT_MS);
  const ack = flag(args, "--ack");
  if (ack !== undefined && !/^\d+$/.test(ack))
    throw new Error("--ack takes the cursor the last wait returned");
  let result: unknown;
  await watchSocket(
    `${path}/socket`,
    () => ({
      timeout: String(Math.max(0, deadline - Date.now())),
      ...(ack !== undefined ? { ack } : {}),
    }),
    (message) => {
      if (message.type !== "events") return;
      const { cursor, events } = message;
      result = { factory: id, cursor, events };
      return "done";
    },
  );
  return encryption.open(result);
}

/**
 * The factory's GitHub webhook: a new address and secret (the old ones
 * stop working), registered on the repo with \`gh\` when asked; or removed.
 */
async function factoryWebhook(id: string, path: string, args: string[]) {
  if (args.includes("--remove"))
    return api(`${path}/webhook`, { method: "DELETE" });
  const hook = (await api(`${path}/webhook`, { method: "POST" })) as {
    hookId: string;
    previous?: string | null;
    url: string;
    secret: string;
    events: string[];
  };
  if (!args.includes("--register")) return hook;
  let repo = flag(args, "--repo");
  if (!repo) {
    const { project } = (await api(path)) as {
      project: { key: string } | null;
    };
    const match = /^github\.com\/([^/]+\/[^/]+)$/.exec(project?.key ?? "");
    if (!match)
      throw new Error("Name the GitHub repo with --repo <owner/repo>");
    repo = match[1]!;
  }
  // The repo's hook to the previous address, if any, takes the new address,
  // secret and events: registering again updates it rather than adding one.
  const gh = (ghArgs: string[], input?: unknown) =>
    JSON.parse(
      execFileSync("gh", ["api", ...ghArgs], {
        input: input === undefined ? undefined : JSON.stringify(input),
        encoding: "utf8",
      }) || "null",
    ) as unknown;
  const previousUrl = hook.previous
    ? `${hook.url.slice(0, -hook.hookId.length)}${hook.previous}`
    : null;
  const existing = previousUrl
    ? (
        (gh([`repos/${repo}/hooks?per_page=100`]) ?? []) as Array<{
          id?: number;
          config?: { url?: string };
        }>
      ).find((known) => known.config?.url === previousUrl)
    : undefined;
  const settings = {
    active: true,
    events: hook.events,
    config: {
      url: hook.url,
      secret: hook.secret,
      content_type: "json",
      insecure_ssl: "0",
    },
  };
  const registered = (
    existing?.id
      ? gh(
          [`repos/${repo}/hooks/${existing.id}`, "-X", "PATCH", "--input", "-"],
          settings,
        )
      : gh([`repos/${repo}/hooks`, "-X", "POST", "--input", "-"], {
          name: "web",
          ...settings,
        })
  ) as { id?: number };
  return { ...hook, registered: { repo, hookId: registered.id ?? null } };
}

async function projectCommand(action: string | undefined) {
  if (action === "list") return output(await api("/api/sessions/projects"));
  throw new Error(`Unknown project action: ${action ?? ""}`);
}

async function stageCommand(action: string | undefined, args: string[]) {
  if (action !== "open" && action !== "close")
    throw new Error(`Unknown stage action: ${action ?? ""}`);
  return output(
    await api(`/api/sessions/${positional(args, 0)}/stage/visibility`, {
      method: "POST",
      body: JSON.stringify({ visible: action === "open" }),
    }),
  );
}

/**
 * `chat list <session>` prints the interview's chat; `chat reply <session>
 * --text "…" | --file <path|-> [--to <message>]` answers the user in it.
 */
async function chatCommand(action: string | undefined, args: string[]) {
  const sessionId = positional(args, 0);
  if (action === "list")
    return output(await api(`/api/sessions/${sessionId}/chat`));
  if (action !== "reply")
    throw new Error(`Unknown chat action: ${action ?? ""}`);
  const file = flag(args, "--file");
  let text = flag(args, "--text");
  if (file === "-") {
    text = "";
    for await (const chunk of process.stdin) text += chunk;
  } else if (file) text = readFileSync(file, "utf8");
  if (!text?.trim())
    throw new Error('--text "…" or --file <path|-> is required');
  const replyTo = flag(args, "--to");
  return output(
    await api(`/api/sessions/${sessionId}/chat`, {
      method: "POST",
      body: JSON.stringify({ text, ...(replyTo ? { replyTo } : {}) }),
    }),
  );
}

/** An interview sent to the user, by its token or its page's URL. */
function interviewRef(value: string): string {
  const token = /\/s\/([A-Za-z0-9_-]{32})(?:[/?#]|$)/.exec(value)?.[1] ?? value;
  return encodeURIComponent(token);
}

/**
 * `inbox`: interviews other people sent to the user, as the user's own
 * agent works on them. It reads, drafts and chats; it never changes the
 * interview itself.
 */
async function inboxCommand(action: string | undefined, args: string[]) {
  if (action === undefined || action === "list")
    return output(await api("/api/sessions/inbox"));
  if (action === "wait") return inboxWait(args);
  const interview = interviewRef(positional(args, 0));
  const base = `/api/sessions/inbox/${interview}`;
  if (action === "show") {
    const view = (await api(base)) as {
      artifacts: Array<{ id: string; format: string; content?: string }>;
    };
    // What isn't inline is a command away.
    for (const artifact of view.artifacts)
      if (artifact.content === undefined)
        Object.assign(artifact, {
          fetch: `kim inbox artifact ${interview} ${artifact.id} --out <file>`,
          ...(artifact.format === "html"
            ? { screenshot: `kim inbox screenshot ${interview} ${artifact.id}` }
            : {}),
        });
    return output(view);
  }
  if (action === "artifact") {
    const artifact = (await encryption.inboxArtifact(
      await api(`${base}/artifacts/${encodeURIComponent(positional(args, 1))}`),
    )) as { content: string };
    const out = flag(args, "--out");
    if (!out) return output(artifact);
    writeFileSync(out, artifact.content);
    return output({ ...artifact, content: undefined, file: resolve(out) });
  }
  if (action === "screenshot") return inboxScreenshot(interview, args);
  if (action === "chat") {
    const text = positionals(args).slice(1).join(" ");
    if (!text.trim())
      throw new Error("Give the message: kim inbox chat <interview> <text>");
    const question = flag(args, "--question");
    return output(
      await api(`${base}/chat`, {
        method: "POST",
        body: JSON.stringify({ text, ...(question ? { question } : {}) }),
      }),
    );
  }
  throw new Error(`Unknown inbox action: ${action}`);
}

/**
 * Reviewing a running app: `kim review start` runs a detached kim that
 * starts the dev server (with --run), a proxy in front of it, and the
 * review's page on that proxy. All of it stays on this machine. The state
 * file says where it is and holds the agent's token; the data file holds
 * the pins, and outlives the review.
 */
interface ReviewState {
  reviewId: string;
  title: string;
  /** Stopped: not served now, and `kim review resume` carries it on. */
  status: "starting" | "ready" | "failed" | "stopped";
  /** The detached kim serving the review. */
  pid: number;
  /** A dev server kim started with --run, which it stops too. */
  serverPid: number | null;
  command: string | null;
  /** The dev server's URL: as given, or as the server printed it. */
  target: string | null;
  /** The URL `--url` gave, which a resumed review goes back to. */
  given: string | null;
  /** The review's page. */
  url: string | null;
  /** The app through the proxy, with the picker. */
  app: string | null;
  port: number | null;
  /** What the agent's requests to the review carry. */
  token: string;
  /** Routes the agent asked the user to look at; the first is where the page starts. */
  routes: string[];
  /** Carried on from an earlier run, on the port it had if it's free. */
  resumed?: boolean;
  interview: { title: string; url: string } | null;
  agent: string | null;
  cwd: string;
  timeoutMs: number;
  log: string;
  startedAt: string;
  error?: string;
  /** How a dev server kim started ended, if it has. */
  serverExited?: string;
}

const reviewFile = (id: string) => configFile(join("reviews", `${id}.json`));
const reviewData = (id: string) =>
  configFile(join("reviews", `${id}.data.json`));
const reviewLog = (id: string) => configFile(join("reviews", `${id}.log`));

/** A review's id from the arguments: it names files, so it must look like one. */
function reviewRef(args: string[]): string {
  const id = positional(args, 0);
  if (!isReviewId(id))
    throw new Error(
      `${id} isn't a review's id (rv_…). \`kim review status\` lists the ones running.`,
    );
  return id;
}

function readReview(id: string): ReviewState | null {
  try {
    return JSON.parse(readFileSync(reviewFile(id), "utf8")) as ReviewState;
  } catch {
    return null;
  }
}

function writeReview(state: ReviewState) {
  const file = reviewFile(state.reviewId);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  renameSync(temp, file);
}

function alive(pid: number | null | undefined): boolean {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Stops a process and, where it leads one, its group (a shell's children). */
function killTree(pid: number, signal: NodeJS.Signals) {
  try {
    if (process.platform !== "win32") process.kill(-pid, signal);
    else process.kill(pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
      // Already gone.
    }
  }
}

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Where a review keeps the screenshots taken when pins are placed. */
const shotsFolder = () => dirname(configFile(join("reviews", "shots", "x")));

/** The review, if it is being served now. */
function servedReview(id: string): ReviewState | null {
  const state = readReview(id);
  return state?.status === "ready" && state.port && alive(state.pid)
    ? state
    : null;
}

function runningReview(id: string): ReviewState {
  const state = servedReview(id);
  if (!state)
    throw new Error(
      `Review ${id} isn't running. Start one with \`kim review start --run "<dev command>"\`.`,
    );
  return state;
}

/** A request to a running review, as its agent. */
async function reviewFetch(
  state: ReviewState,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  return fetch(`http://127.0.0.1:${state.port}/__kim/api/agent/${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${state.token}`,
      ...(init.body ? { "content-type": "application/json" } : {}),
    },
  });
}

async function reviewApi(
  state: ReviewState,
  path: string,
  body?: unknown,
): Promise<unknown> {
  const response = await reviewFetch(
    state,
    path,
    body === undefined ? {} : { method: "POST", body: JSON.stringify(body) },
  );
  const value = (await response.json().catch(() => ({}))) as {
    error?: string;
  };
  if (!response.ok)
    throw new Error(value.error ?? `The review answered ${response.status}.`);
  return value;
}

/**
 * `pin seen|fixed <session> <pin>…`: where comments pinned to an
 * interview's mockups are in the loop. `<pin>` is its number or its
 * message's id. (A review's pins are `kim review seen|fixed`.)
 */
async function pinCommand(action: string | undefined, args: string[]) {
  const id = positional(args, 0);
  if (action === "list") {
    const session = (await api(`/api/sessions/${id}`)) as {
      chat: Array<{
        id: string;
        text: string;
        pin: Record<string, unknown> | null;
      }>;
    };
    return output({
      pins: session.chat
        .filter((message) => message.pin)
        .map((message) => ({
          ...message.pin,
          messageId: message.id,
          comment: message.text,
        })),
    });
  }
  if (action !== "seen" && action !== "fixed")
    throw new Error(
      `Unknown pin action: ${action ?? ""} (seen, fixed or list)`,
    );
  const pins = positionals(args).slice(1);
  if (!pins.length) throw new Error("Name a pin: its number or message id.");
  const changed: unknown[] = [];
  for (const pin of pins)
    changed.push(
      await api(`/api/sessions/${id}/pins/${encodeURIComponent(pin)}/state`, {
        method: "POST",
        body: JSON.stringify({ state: action }),
      }),
    );
  return output({ pins: changed });
}

async function reviewCommand(action: string | undefined, args: string[]) {
  if (action === "start") return reviewStart(args);
  if (action === "resume") return reviewResume(args);
  if (action === "status") {
    const folder = dirname(reviewFile("x"));
    const ids = positionals(args)[0]
      ? [reviewRef(args)]
      : existsSync(folder)
        ? readdirSync(folder)
            .filter((name) => /^rv_[a-z0-9]{12}\.json$/.test(name))
            .map((name) => name.slice(0, -".json".length))
        : [];
    return output({
      reviews: ids
        .map(readReview)
        .filter((state): state is ReviewState => state !== null)
        // Stopped ones too when asked for, or named.
        .filter(
          (state) =>
            alive(state.pid) ||
            args.includes("--all") ||
            Boolean(positionals(args)[0]),
        )
        .map((state) => ({
          ...state,
          // The agent's, not for printing.
          token: undefined,
          running: alive(state.pid),
        })),
    });
  }
  const id = reviewRef(args);
  if (action === "stop") {
    const pins = await reviewPins(id).catch(() => null);
    const stopped = await stopReview(id);
    forgetBinding(id);
    return output({
      reviewId: id,
      ...(stopped ?? {
        stopped: false,
        reason: "This review isn't running.",
      }),
      ...(pins
        ? {
            pins: pins.pins.length,
            notClosed: pins.pins
              .filter((pin) => pin.state !== "closed")
              .map((pin) => pin.n),
          }
        : {}),
    });
  }
  if (action === "pins") return output(await reviewPins(id));
  if (action === "wait") return reviewWait(id, args);
  if (action === "seen" || action === "fixed") {
    const state = runningReview(id);
    const pins = positionals(args).slice(1);
    if (!pins.length) throw new Error("Name a pin by its number.");
    const reply = flag(args, "--reply");
    const changed: unknown[] = [];
    for (const pin of pins) {
      const n = Number(pin.replace(/^#/, ""));
      if (!Number.isInteger(n) || n < 1)
        throw new Error(`A pin is named by its number: ${pin}`);
      if (reply) await reviewApi(state, "messages", { text: reply, pin: n });
      changed.push(
        await reviewApi(state, `pins/${n}/state`, { state: action }),
      );
    }
    return output({ reviewId: id, pins: changed });
  }
  if (action === "reply") {
    const state = runningReview(id);
    const text = positionals(args).slice(1).join(" ");
    if (!text) throw new Error("Say something: kim review reply <id> <text>");
    const pin = flag(args, "--pin");
    return output(
      await reviewApi(state, "messages", {
        text,
        ...(pin ? { pin: Number(pin.replace(/^#/, "")) } : {}),
      }),
    );
  }
  throw new Error(
    `Unknown review action: ${action ?? ""} (start, resume, wait, pins, seen, fixed, reply, stop or status)`,
  );
}

/** Every pin of a review: from the review while it runs, else from what it left. */
async function reviewPins(id: string): Promise<{
  reviewId: string;
  status: string;
  running: boolean;
  pins: AgentPin[];
}> {
  const state = servedReview(id);
  if (state) {
    const live = (await reviewApi(state, "pins")) as {
      status: string;
      pins: AgentPin[];
    };
    return {
      reviewId: id,
      status: live.status,
      running: true,
      pins: live.pins,
    };
  }
  if (!existsSync(reviewData(id)))
    throw new Error(`No review ${id} on this machine.`);
  const store = new ReviewStore(reviewData(id), { id, title: "" });
  return {
    reviewId: id,
    status: store.status,
    running: false,
    pins: store.agentPins(),
  };
}

/**
 * `review wait <id> [--timeout S]`: prints what the user did since the
 * agent last looked, once there is something, as the hooks would hand it
 * over. An empty batch says the time ran out.
 */
async function reviewWait(id: string, args: string[]) {
  const seconds = Number(flag(args, "--timeout") ?? 600);
  if (!Number.isFinite(seconds) || seconds < 0)
    throw new Error("--timeout is in seconds.");
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    const state = runningReview(id);
    const left = Math.max(0, deadline - Date.now());
    const batch = (await reviewApi(
      state,
      `wait?timeout=${Math.min(50_000, left)}`,
    )) as Batch;
    if (batch.events?.length || left <= 50_000) return output(batch);
  }
}

/** What to call the agent running this command, when its environment says. */
const reviewAgentName = () =>
  process.env.CLAUDE_CODE_SESSION_ID
    ? "Claude"
    : process.env.CODEX_THREAD_ID
      ? "Codex"
      : null;

/**
 * `review start --url <url> | --run "<command>"`: starts the detached kim
 * that serves the review, and prints the review's page once it answers, or
 * why it couldn't.
 */
async function reviewStart(args: string[]) {
  const target = flag(args, "--url");
  const command = flag(args, "--run");
  if (!target && !command)
    throw new Error('Pass --url <dev server URL>, or --run "<command>".');
  if (target && !/^https?:\/\//i.test(target))
    throw new Error(`--url needs an http or https URL: ${target}`);
  const timeout = Number(flag(args, "--timeout") ?? 120);
  if (!Number.isFinite(timeout) || timeout <= 0)
    throw new Error("--timeout is in seconds and must be positive.");
  const port = flag(args, "--port");
  if (port !== undefined && !/^\d{2,5}$/.test(port))
    throw new Error(`--port needs a port number: ${port}`);
  const routes = flags(args, "--route");
  for (const route of routes)
    if (!route.startsWith("/"))
      throw new Error(
        `A route is a path on the app, starting with /: ${route}`,
      );
  const cwd = resolve(flag(args, "--cwd") ?? process.cwd());
  const from = flag(args, "--interview");
  let interview: ReviewState["interview"] = null;
  if (from) {
    const session = (await api(`/api/sessions/${from}`)) as {
      title?: string;
      url?: string;
    };
    if (session.url)
      interview = { title: session.title ?? "the interview", url: session.url };
  }

  const id = newReviewId();
  return launchReview({
    reviewId: id,
    title: flag(args, "--title") ?? interview?.title ?? basename(cwd),
    status: "starting",
    pid: 0,
    serverPid: null,
    command: command ?? null,
    target: target ?? null,
    given: target ?? null,
    url: null,
    app: null,
    port: port ? Number(port) : null,
    token: randomBytes(24).toString("hex"),
    routes,
    interview,
    agent: reviewAgentName(),
    cwd,
    timeoutMs: timeout * 1000,
    log: reviewLog(id),
    startedAt: new Date().toISOString(),
  });
}

/**
 * `review resume <review> [--run "<command>" | --url <url>]`: serves a
 * stopped review again, with its pins as they were, the way it was started
 * unless told otherwise, and on the port it had when that's free, so the
 * page the user has open carries on. A finished review is open again.
 */
async function reviewResume(args: string[]) {
  const id = reviewRef(args);
  const running = servedReview(id);
  if (running)
    return output({
      reviewId: id,
      url: running.url,
      app: running.app,
      resumed: false,
      reason: "This review is already running.",
    });
  if (!existsSync(reviewData(id)))
    throw new Error(`No review ${id} on this machine.`);
  const before = readReview(id);
  const command = flag(args, "--run") ?? null;
  const url = flag(args, "--url") ?? null;
  if (url && !/^https?:\/\//i.test(url))
    throw new Error(`--url needs an http or https URL: ${url}`);
  if (!before && !command && !url)
    throw new Error(
      'kim no longer knows how this review was started. Pass --run "<command>" or --url <dev server URL>.',
    );
  const timeout = flag(args, "--timeout");
  if (timeout !== undefined && !(Number(timeout) > 0))
    throw new Error("--timeout is in seconds and must be positive.");
  const cwd = resolve(flag(args, "--cwd") ?? before?.cwd ?? process.cwd());
  // Either flag replaces how it was started; neither keeps it.
  const given = command || url ? url : (before?.given ?? null);
  return launchReview({
    reviewId: id,
    title: before?.title ?? basename(cwd),
    status: "starting",
    pid: 0,
    serverPid: null,
    command: command || url ? command : (before?.command ?? null),
    target: given,
    given,
    url: null,
    app: null,
    port: before?.port ?? null,
    resumed: true,
    token: randomBytes(24).toString("hex"),
    routes: before?.routes ?? [],
    interview: before?.interview ?? null,
    agent: reviewAgentName() ?? before?.agent ?? null,
    cwd,
    timeoutMs: timeout
      ? Number(timeout) * 1000
      : (before?.timeoutMs ?? 120_000),
    log: reviewLog(id),
    startedAt: new Date().toISOString(),
  });
}

/** Starts the detached kim that serves a review, and prints where once it answers. */
async function launchReview(initial: ReviewState) {
  const id = initial.reviewId;
  const { log, cwd } = initial;
  writeReview(initial);
  const fd = openSync(log, initial.resumed ? "a" : "w", 0o600);
  let pid: number | undefined;
  try {
    const child = spawn(
      process.execPath,
      [
        ...process.execArgv,
        fileURLToPath(import.meta.url),
        "review",
        "__daemon",
        id,
      ],
      { cwd, detached: true, stdio: ["ignore", fd, fd], windowsHide: true },
    );
    pid = child.pid;
    child.unref();
  } finally {
    closeSync(fd);
  }

  const deadline = Date.now() + initial.timeoutMs + 10_000;
  while (Date.now() < deadline) {
    await pause(200);
    const state = readReview(id);
    if (state?.status === "ready") {
      bindToAgentSession(id);
      return output({
        reviewId: id,
        url: state.url,
        app: state.app,
        target: state.target,
        command: state.command,
        serverPid: state.serverPid,
        ...(initial.resumed ? { resumed: true } : {}),
        log,
      });
    }
    if (state?.status === "failed") {
      // A resumed review that couldn't start is still there to resume.
      if (initial.resumed) writeReview(stoppedReview(state));
      else rmSync(reviewFile(id), { force: true });
      throw new Error(
        `${state.error ?? "The review couldn't start."} ${logTail(log)}`,
      );
    }
    if (!alive(state?.pid || pid)) break;
  }
  await stopReview(id);
  throw new Error(`The review didn't start. ${logTail(log)}`);
}

function logTail(log: string): string {
  try {
    const lines = readFileSync(log, "utf8").trimEnd().split("\n").slice(-15);
    return lines.length && lines[0]
      ? `Last lines of ${log}:\n${lines.join("\n")}`
      : `Log: ${log}`;
  } catch {
    return `Log: ${log}`;
  }
}

/**
 * Stops serving a review, and a dev server it started, if it is running. A
 * server it only attached to keeps running, and the review's pins stay in
 * its data file.
 */
/** A review's state once nothing serves it: what `review resume` starts from. */
const stoppedReview = (state: ReviewState): ReviewState => ({
  ...state,
  status: "stopped",
  pid: 0,
  serverPid: null,
  url: null,
  app: null,
  target: state.given,
});

async function stopReview(id: string): Promise<{
  stopped: true;
  serverStopped: boolean;
  /** Where the review's pins are kept. */
  data: string;
} | null> {
  const state = readReview(id);
  if (!state || state.status === "stopped") return null;
  if (alive(state.pid)) {
    process.kill(state.pid, "SIGTERM");
    for (let i = 0; i < 50 && alive(state.pid); i++) await pause(100);
    if (alive(state.pid)) process.kill(state.pid, "SIGKILL");
  }
  // The detached kim stops its server, unless it died first.
  if (alive(state.serverPid)) killTree(state.serverPid!, "SIGTERM");
  writeReview(stoppedReview(state));
  return {
    stopped: true,
    serverStopped: Boolean(state.serverPid),
    data: reviewData(id),
  };
}

/** After the user finishes a review, how long its page stays up for the agent to stop it. */
const REVIEW_LINGER_MS = 30 * 60_000;

/** The detached kim: starts the dev server if asked, then the proxy with the review on it. */
async function reviewDaemon(args: string[]) {
  const id = reviewRef(args);
  const state = readReview(id);
  if (!state) throw new Error(`No review ${id} to serve.`);
  const { command } = state;
  const deadline = Date.now() + state.timeoutMs;
  state.pid = process.pid;
  writeReview(state);
  const say = (text: string) =>
    process.stdout.write(`[kim ${new Date().toISOString()}] ${text}\n`);
  const store = new ReviewStore(reviewData(id), { id, title: state.title });

  // The user reviews again what they had finished.
  store.reopen();
  let files: string[] | null = null;
  /** The repo's files, from the folder the review started in, to place a source by. */
  const trackedFiles = () => {
    if (!files)
      try {
        files = execFileSync("git", ["ls-files"], {
          cwd: state.cwd,
          encoding: "utf8",
          maxBuffer: 64 * 1024 * 1024,
          stdio: ["ignore", "pipe", "ignore"],
        })
          .split("\n")
          .filter(Boolean);
      } catch {
        files = [];
      }
    return files;
  };

  let server: ReturnType<typeof spawn> | null = null;
  let proxy: Awaited<ReturnType<typeof startReviewProxy>> | null = null;
  let ending = false;
  // One screenshot at a time, each in its own headless browser; a burst
  // beyond a few is dropped rather than queued for minutes.
  let shooting = Promise.resolve();
  let queued = 0;
  const takeShot = (request: ShotRequest, cookie: string | null) => {
    if (!proxy || queued >= 3) return;
    const folder = shotsFolder();
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const file = join(folder, `${request.id}.png`);
    queued++;
    shooting = shooting.then(async () => {
      // React 19 says where an element is written in the compiled module:
      // the dev server's source map says where in the source.
      if (request.source && state.target) {
        const target = state.target;
        const mapped = await mapSource(
          request.source,
          (path) =>
            fetch(new URL(path, target), { signal: AbortSignal.timeout(5_000) })
              .then((response) => (response.ok ? response.text() : null))
              .catch(() => null),
          state.cwd,
        ).catch(() => null);
        if (mapped)
          store.resolveShot(request.id, {
            source: locateSource(
              mapped,
              (path) => existsSync(join(state.cwd, path)),
              trackedFiles,
            ),
            compiledSource: request.source,
          });
      }
      try {
        const png = await renderLiveShot({
          url: proxy!.origin + request.route,
          cookie,
          width: request.width,
          height: request.height,
          scrollX: request.scrollX,
          scrollY: request.scrollY,
          x: request.x,
          y: request.y,
        });
        writeFileSync(file, png, { mode: 0o600 });
        store.resolveShot(request.id, { screenshot: file });
        say(`Screenshot ${request.id} of ${request.route}`);
      } catch (error) {
        store.resolveShot(request.id, {
          screenshotError: (error as Error).message,
        });
        say(`Screenshot ${request.id} failed: ${(error as Error).message}`);
      } finally {
        queued--;
      }
    });
  };
  const stopServer = async () => {
    if (!server?.pid || server.exitCode !== null || server.signalCode) return;
    killTree(server.pid, "SIGTERM");
    for (let i = 0; i < 30 && alive(server.pid); i++) await pause(100);
    if (alive(server.pid)) killTree(server.pid, "SIGKILL");
  };
  const end = async (reason: string) => {
    if (ending) return;
    ending = true;
    say(`Stopping: ${reason}`);
    await proxy?.close().catch(() => undefined);
    await stopServer();
    if (readReview(id)?.pid === process.pid) writeReview(stoppedReview(state));
    process.exit(0);
  };
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const)
    process.on(signal, () => void end(signal));

  try {
    let url = state.target;
    if (command) {
      say(`Starting the dev server: ${command}`);
      const child = spawn(command, {
        shell: true,
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
        // Plain output, and no browser tab of its own.
        env: {
          ...process.env,
          FORCE_COLOR: "0",
          NO_COLOR: "1",
          BROWSER: "none",
        },
      });
      server = child;
      state.serverPid = child.pid ?? null;
      writeReview(state);
      let seen = "";
      const printed = new Promise<string>((resolveUrl, reject) => {
        const read = (chunk: Buffer) => {
          process.stdout.write(chunk);
          seen = (seen + chunk.toString("utf8")).slice(-16_384);
          const found = serverUrlIn(seen);
          if (found) resolveUrl(found);
        };
        child.stdout!.on("data", read);
        child.stderr!.on("data", read);
        child.once("exit", (code, signal) =>
          reject(
            new Error(
              `The dev server exited (${signal ?? `code ${code}`}) before it was ready.`,
            ),
          ),
        );
      });
      printed.catch(() => undefined);
      child.on("exit", (code, signal) => {
        if (ending) return;
        state.serverExited = signal ?? `code ${code}`;
        writeReview(state);
        say(
          `The dev server exited (${state.serverExited}); the review stays up.`,
        );
      });
      if (!url)
        url = await Promise.race([
          printed,
          pause(state.timeoutMs).then(() => {
            throw new Error(
              `The dev server printed no localhost URL within ${state.timeoutMs / 1000}s. Pass --url with it.`,
            );
          }),
        ]);
    }
    const target = new URL(url!);
    say(`Waiting for ${target.href} to answer`);
    for (;;) {
      if (server && (server.exitCode !== null || server.signalCode))
        throw new Error("The dev server exited before it answered.");
      const answered = await fetch(target, {
        redirect: "manual",
        signal: AbortSignal.timeout(5_000),
      }).then(
        () => true,
        () => false,
      );
      if (answered) break;
      if (Date.now() > deadline)
        throw new Error(`Nothing answered at ${target.href}.`);
      await pause(300);
    }
    const start = state.routes[0] ?? target.pathname + target.search;
    const serve = (port: number | undefined) =>
      startReviewProxy({
        target,
        port,
        script: `${COMMENTS_SOURCE}(window, ${JSON.stringify({ live: true, ...PIN_COLOURS })});`,
        onShot: (request, cookie) => takeShot(request, cookie),
        local: createReviewHandler({
          store,
          token: state.token,
          info: () => ({
            start,
            routes: state.routes,
            target: target.href,
            command,
            serverExited: state.serverExited ?? null,
            interview: state.interview,
            agent: state.agent,
          }),
        }),
      });
    // A resumed review asks for the port it had, so the page the user has
    // open carries on; when something else took it, any port will do.
    proxy = await serve(state.port ?? undefined).catch((error: unknown) => {
      if (!state.resumed || !state.port) throw error;
      return serve(undefined);
    });
    Object.assign(state, {
      status: "ready",
      target: target.href,
      app: proxy.url,
      url: proxy.origin + REVIEW_PATH,
      port: Number(new URL(proxy.origin).port),
    });
    writeReview(state);
    say(`Reviewing ${target.href} at ${state.url}`);
  } catch (error) {
    state.status = "failed";
    state.error = (error as Error).message;
    writeReview(state);
    say(state.error);
    ending = true;
    await stopServer();
    process.exit(1);
  }

  // A finished review waits for its agent to stop it, but not for ever.
  let linger: NodeJS.Timeout | undefined;
  store.onChange(() => {
    if (store.status === "finished")
      linger ??= setTimeout(
        () => void end("the review was finished"),
        REVIEW_LINGER_MS,
      );
  });
}

/**
 * `draft <interview> <question> [answer…]`: a draft answer the user
 * reviews and sends in the browser, or with --send their answer now.
 * The question is its id or number; choices take --option, repeated, and
 * the form's "Other, or add a note" is --note.
 */
async function draftCommand(args: string[]) {
  const interview = interviewRef(positional(args, 0));
  const question = encodeURIComponent(positional(args, 1));
  const path = `/api/sessions/inbox/${interview}/questions/${question}`;
  if (args.includes("--clear"))
    return output(await api(`${path}/draft`, { method: "DELETE" }));
  const answer = positionals(args).slice(2).join(" ");
  const options = flags(args, "--option");
  const note = flag(args, "--note");
  const body = JSON.stringify({
    ...(answer ? { answer } : {}),
    ...(options.length ? { options } : {}),
    ...(note !== undefined ? { note } : {}),
    ...(args.includes("--skip") ? { skipped: true } : {}),
  });
  return output(
    args.includes("--send")
      ? await api(`${path}/answer`, { method: "POST", body })
      : await api(`${path}/draft`, { method: "PUT", body }),
  );
}

/**
 * Renders an html or svg artifact, as its frame shows it, to a PNG in a
 * browser on this machine (see render.ts); the service only hands over the
 * page. With no browser here, it saves the page for the agent's own
 * browser tool, or for reading.
 */
/** What a screenshot needs of an artifact, from either side of an interview. */
interface Shootable {
  id: string;
  title: string;
  format: string;
  revision: number;
  frame: { width: number; height: number | null };
  content: string;
}

/**
 * Draws an html or svg artifact in a local browser at its frame's width
 * (a design with its viewer, as its frame shows it) and saves the PNG.
 */
async function screenshotArtifact(
  artifact: Shootable,
  args: string[],
  readHint: string,
) {
  if (artifact.format !== "html" && artifact.format !== "svg")
    throw new Error(
      `"${artifact.title}" is ${artifact.format}, not a page; ${readHint}`,
    );
  const width = Number(flag(args, "--width") ?? artifact.frame.width);
  if (!Number.isInteger(width) || width < 100 || width > 4_000)
    throw new Error("--width is a number of pixels, such as 1280, 834 or 390");
  const fullPage = args.includes("--full-page");
  const name = `${artifact.id.replace(/[^A-Za-z0-9_-]+/g, "-")}-r${artifact.revision}-${width}${fullPage ? "-full" : ""}`;
  const folder = join(tmpdir(), "kim-screenshots");
  const design = artifact.content.includes(DESIGN_VIEWER_PATH);
  let shot: { png: Buffer; height: number };
  try {
    shot = await renderScreenshot({
      format: artifact.format,
      content: artifact.content,
      width,
      height: artifact.frame.height ?? 800,
      fullPage,
      ...(design ? { files: viewerFiles(defaultBase) } : {}),
    });
  } catch (error) {
    if (!(error instanceof NoBrowser)) throw error;
    if (design)
      throw new Error(
        `${error.message}. A design needs one to draw; read its source instead.`,
      );
    const page = join(folder, `${name}.${artifact.format}`);
    mkdirSync(folder, { recursive: true });
    writeFileSync(page, artifact.content);
    throw new Error(
      `${error.message}. The page is saved at ${page}: open it at ${width}px wide with your own browser tool to see it, or read it.`,
    );
  }
  const out = resolve(flag(args, "--out") ?? join(folder, `${name}.png`));
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, shot.png);
  return output({
    file: out,
    width,
    height: shot.height,
    revision: artifact.revision,
  });
}

async function inboxScreenshot(interview: string, args: string[]) {
  const id = positional(args, 1);
  const artifact = (await encryption.inboxArtifact(
    await api(
      `/api/sessions/inbox/${interview}/artifacts/${encodeURIComponent(id)}`,
    ),
  )) as Omit<Shootable, "id">;
  return screenshotArtifact(
    { ...artifact, id },
    args,
    "read it with kim inbox artifact",
  );
}

/**
 * `inbox wait [<interview>]`: blocks until something new arrives in an
 * interview sent to the user (or any of them): a question, the sender's
 * agent's reply, a workspace change, or a newly sent interview. What it
 * prints counts as delivered, so the next wait brings only what is newer.
 */
async function inboxWait(args: string[]) {
  const only = positionals(args)[0];
  const interview = only ? interviewRef(only) : null;
  const idle = Number(flag(args, "--idle") ?? 2_000);
  const timeout = Number(flag(args, "--timeout") ?? 600_000);
  const take = async (): Promise<InboxNews[]> =>
    interview
      ? [
          (await api(`/api/sessions/inbox/${interview}/take`, {
            method: "POST",
          })) as InboxNews,
        ].filter((news) => news.news)
      : (
          (await api("/api/sessions/inbox/take", { method: "POST" })) as {
            interviews: InboxNews[];
          }
        ).interviews;
  let found: InboxNews[] = [];
  // One take at a time, and none once something was found: a take marks
  // what it returns delivered.
  let taking: Promise<"done" | undefined> = Promise.resolve(undefined);
  const check = (settle: number) => {
    taking = taking.then(async (done) => {
      if (done || found.length) return "done";
      if (settle) await new Promise((wake) => setTimeout(wake, settle));
      if (found.length) return "done";
      found = await take();
      return found.length ? "done" : undefined;
    });
    return taking;
  };
  const signal = AbortSignal.timeout(timeout);
  await watchSocket(
    "/api/sessions/inbox/socket",
    () => ({}),
    (message) => {
      if (message.type !== "changed") return;
      if (interview && message.interview !== decodeURIComponent(interview))
        return;
      return check(idle);
    },
    // Anything that came while nothing waited is news at once.
    { onOpen: () => check(0), signal },
  );
  output(
    found.length ? { interviews: found } : { interviews: [], timedOut: true },
  );
}

async function attach(args: string[]) {
  const id = positional(args, 0);
  process.stdout.on("error", () => process.exit(0));
  // Lines are opened in order: each waits for the one before it.
  let printed = Promise.resolve();
  await watchInterview(
    id,
    () => ({ mode: "attach" }),
    (message, line) => {
      printed = printed.then(async () => {
        const opened = await encryption.open(message).catch(() => message);
        process.stdout.write(
          `${opened === message ? line : JSON.stringify(opened)}\n`,
        );
      });
      // The interview ends this watch; a newer watcher took over.
      return message.type === "replaced" ? "done" : undefined;
    },
  );
}

async function eventsNext(args: string[]) {
  const id = positional(args, 0);
  const timeout = flag(args, "--timeout") ?? "25000";
  let result: unknown;
  await watchInterview(
    id,
    () => ({ mode: "next", timeout }),
    (message) => {
      if (message.type !== "next") return;
      result = message.result;
      return "done";
    },
  );
  output(await encryption.open(result));
}

async function waitForBatch(args: string[]) {
  output(await nextBatch(positional(args, 0), args));
}

/** One batch of answers for an interview. */
async function nextBatch(id: string, args: string[]): Promise<unknown> {
  const idle = flag(args, "--idle") ?? "15000";
  const deadline = Date.now() + Number(flag(args, "--timeout") ?? 600_000);
  let batch: unknown;
  await watchInterview(
    id,
    // A reconnect asks only for what is left of the wait.
    () => ({
      mode: "wait",
      idle,
      timeout: String(Math.max(0, deadline - Date.now())),
    }),
    (message) => {
      if (message.type !== "batch") return;
      batch = message.batch;
      return "done";
    },
  );
  return encryption.open(batch);
}

/** How often the CLI pings an idle socket, so proxies keep it open. */
const PING_MS = 30_000;
/** A socket that hears nothing, not even a pong, for this long is gone. */
const SILENT_MS = 75_000;
const RECONNECT_MAX_MS = 30_000;

interface WatchMessage {
  type: string;
  message?: string;
  [key: string]: unknown;
}

/**
 * Watches an interview over a WebSocket, which costs the server nothing
 * while the user is away; the HTTP long-polls older CLIs use kept it busy.
 * `onMessage` returns "done" once it has what it came for. A dropped
 * connection reconnects with backoff, asking `query` again; a refusal
 * (signed out, deleted, not allowed) or a newer watcher ends it with an error.
 */
const watchInterview = (
  id: string,
  query: () => Record<string, string>,
  onMessage: (message: WatchMessage, line: string) => "done" | undefined,
) =>
  watchSocket(
    `/api/sessions/${encodeURIComponent(id)}/socket`,
    query,
    onMessage,
  );

type Watched = "done" | undefined;

/**
 * The socket behind `watchInterview` and `inbox wait`. `onOpen` runs on
 * each connection; either it or `onMessage` may finish the watch, now or
 * once a promise settles. An aborted `signal` ends it quietly.
 */
async function watchSocket(
  path: string,
  query: () => Record<string, string>,
  onMessage: (
    message: WatchMessage,
    line: string,
  ) => Watched | Promise<Watched>,
  extra: {
    onOpen?: () => Watched | Promise<Watched>;
    signal?: AbortSignal;
  } = {},
): Promise<void> {
  const { signal } = extra;
  for (let attempt = 0; ; attempt++) {
    if (signal?.aborted) return;
    const token = await accessToken();
    const ended = await new Promise<"done" | "dropped" | Error>((resolve) => {
      const url = `${defaultBase.replace(/^http/, "ws")}${path}?${new URLSearchParams(query())}`;
      // Node's WebSocket takes headers, unlike a browser's.
      const socket = new WebSocket(url, {
        headers: token ? { authorization: `Bearer ${token}` } : {},
      } as unknown as string[]);
      let heard = Date.now();
      let finished: "done" | Error | null = null;
      const pinger = setInterval(() => {
        if (Date.now() - heard > SILENT_MS) socket.close();
        else if (socket.readyState === WebSocket.OPEN) socket.send("ping");
      }, PING_MS);
      const settle = (result: Watched | Promise<Watched>) =>
        void Promise.resolve(result).then(
          (value) => {
            if (value !== "done" || finished) return;
            finished = "done";
            socket.close();
          },
          (error: unknown) => {
            if (finished) return;
            finished =
              error instanceof Error ? error : new Error(String(error));
            socket.close();
          },
        );
      const abort = () => {
        finished ??= "done";
        socket.close();
      };
      signal?.addEventListener("abort", abort, { once: true });
      socket.onopen = () => {
        attempt = 0;
        if (extra.onOpen) settle(extra.onOpen());
      };
      socket.onmessage = (event) => {
        heard = Date.now();
        const line = String(event.data);
        if (line === "pong") return;
        const message = JSON.parse(line) as WatchMessage;
        if (message.type === "replaced" && !finished)
          finished = new Error(message.message ?? "Replaced");
        if (message.type === "deleted")
          finished = new Error(message.message ?? "Session not found");
        const result = onMessage(message, line);
        if (result === "done") finished = "done";
        else if (result && !finished) settle(result);
        if (finished) socket.close();
      };
      let opened = false;
      socket.addEventListener("open", () => (opened = true));
      const stop = () => {
        clearInterval(pinger);
        signal?.removeEventListener("abort", abort);
      };
      // Node 22 reports a refused upgrade (a 404, the Free plan's limit) as an
      // error and never fires close, so the wait would hang: treat it as a drop,
      // which asks the route over HTTP why. Later Nodes fire close as well; the
      // promise settles once.
      socket.onerror = () => {
        if (opened) return;
        stop();
        resolve(finished ?? "dropped");
      };
      socket.onclose = (event) => {
        stop();
        if (finished) return resolve(finished);
        if (event.code === 4404) return resolve(new Error("Session not found"));
        resolve("dropped");
      };
    });
    if (ended === "done") return;
    if (ended instanceof Error) throw ended;
    // A refused upgrade only says it failed: ask the same route over HTTP
    // why, such as the Free plan's limit. 426 means it would take a socket.
    const probe = await authorizedFetch(
      `${path}?${new URLSearchParams(query())}`,
    ).catch(() => null);
    if (
      probe &&
      !probe.ok &&
      probe.status !== 426 &&
      probe.status !== 429 &&
      probe.status < 500
    )
      throw await apiError(probe);
    const backoff = Math.min(RECONNECT_MAX_MS, 1_000 * 2 ** attempt);
    await new Promise((resolve) =>
      setTimeout(resolve, backoff / 2 + Math.random() * (backoff / 2)),
    );
  }
}

/**
 * `ask`: `session create`, `question add` and `wait` in one command, for a
 * quick question. Prints the batch with the interview's id and URL.
 */
async function ask(args: string[]) {
  const questions =
    (await jsonInput(args)) ??
    (flag(args, "--prompt") ? questionFromFlags(args) : null);
  if (!questions)
    throw new Error("--json <questions|-> or --prompt is required");
  const session = (await api("/api/sessions", {
    method: "POST",
    body: JSON.stringify({
      title: flag(args, "--title") ?? "Request",
      origin: detectOrigin(args),
    }),
  })) as { id: string; url: string };
  bindToAgentSession(session.id);
  await api(`/api/sessions/${session.id}/questions`, {
    method: "POST",
    body: JSON.stringify(questions),
  });
  process.stderr.write(`${session.url}\n`);
  const batch = (await nextBatch(session.id, args)) as object;
  output({ interviewId: session.id, url: session.url, ...batch });
}

/** A value as one POSIX shell word. */
const shellQuote = (value: string) =>
  /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;

/** A request to the service, through end-to-end encryption (see sealedApi.ts). */
const api = (path: string, init?: RequestInit): Promise<unknown> =>
  encryption.api(path, init);

/** A request as the service sees it: sealed fields stay sealed. */
async function rawApi(path: string, init?: RequestInit): Promise<unknown> {
  const response = await authorizedFetch(path, init);
  if (!response.ok) throw await apiError(response);
  return response.json();
}

/**
 * The account's private key, which opens encrypted interviews: from the
 * environment in a cloud session, else as `kim login` stored it.
 */
const storedContentKey = () =>
  process.env.KEEP_IT_MOVING_CONTENT_KEY?.trim() ||
  readCredentials()[defaultBase]?.contentKey ||
  null;

const encryption = new Encryption(rawApi, storedContentKey);

/**
 * A refusal from the service. A plan limit (402, code "plan_limit") keeps
 * the rest of its body, such as the live interviews and the upgrade URL,
 * and prints it beside the error.
 */
class ApiError extends Error {
  constructor(
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}
async function apiError(response: Response): Promise<ApiError> {
  if (response.status === 401)
    return new ApiError("Not signed in. Run `kim login` in a terminal.");
  const value = (await response
    .json()
    .catch(() => ({ error: response.statusText }))) as {
    error?: string;
    code?: string;
  };
  const { error, ...details } = value;
  return new ApiError(
    error ?? `HTTP ${response.status}`,
    value.code === "plan_limit" ? details : {},
  );
}

/** A request with the stored access token, refreshed when it is about to expire or is refused. */
async function authorizedFetch(
  path: string,
  init?: RequestInit,
): Promise<Response> {
  const send = (token: string | null) =>
    fetch(`${defaultBase}${path}`, {
      ...init,
      headers: {
        ...(init?.body ? { "content-type": "application/json" } : {}),
        ...(init?.headers as Record<string, string> | undefined),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
    });
  const token = await accessToken();
  const response = await send(token);
  if (response.status !== 401) return response;
  const refreshed = await accessToken(token);
  return refreshed ? send(refreshed) : response;
}

interface Credentials {
  clientId: string;
  accessToken: string;
  refreshToken: string | null;
  expiresAt: number;
  /** The account's encryption key (PKCS #8, base64url), from `kim login`. */
  contentKey?: string;
}

const credentialsFile = () => configFile("credentials.json");

/**
 * A file in the CLI's config folder. The folder was "interviewer" before the
 * rename; a file still only there is copied across on first use.
 */
function configFile(name: string): string {
  const file = join(envPaths("keep-it-moving").config, name);
  const old = join(envPaths("interviewer").config, name);
  if (!existsSync(file) && existsSync(old))
    try {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      copyFileSync(old, file);
      chmodSync(file, 0o600);
    } catch {
      return old;
    }
  return file;
}

/** Sign-ins by service URL, so a local Worker and the deployed one can coexist. */
function readCredentials(): Record<string, Credentials> {
  try {
    return JSON.parse(readFileSync(credentialsFile(), "utf8")) as Record<
      string,
      Credentials
    >;
  } catch {
    return {};
  }
}

function writeCredentials(credentials: Credentials | null): void {
  const all = readCredentials();
  if (credentials) all[defaultBase] = credentials;
  else delete all[defaultBase];
  const file = credentialsFile();
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  // Write then rename, so a concurrent reader never sees half a file.
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(all, null, 2)}\n`, {
    mode: 0o600,
  });
  chmodSync(temporary, 0o600);
  renameSync(temporary, file);
}

/**
 * Agent keys, for a cloud environment or anywhere the browser sign-in can't
 * run: create one per project's cloud environment and store it there as
 * KEEP_IT_MOVING_TOKEN. Managing keys needs a signed-in CLI, not a key.
 */
async function keyCommand(action: string | undefined, args: string[]) {
  if (action === "create") {
    const name = positional(args, 0);
    const created = (await api("/api/sessions/kim/keys", {
      method: "POST",
      body: JSON.stringify({ name }),
    })) as { key: string };
    output(created);
    process.stderr.write(
      `\nShown once. Store it as KEEP_IT_MOVING_TOKEN in the cloud environment, then revoke it with \`kim key revoke ${name}\`.\n`,
    );
    return;
  }
  if (action === "list") return output(await api("/api/sessions/kim/keys"));
  if (action === "revoke")
    return output(
      await api(
        `/api/sessions/kim/keys/${encodeURIComponent(positional(args, 0))}`,
        { method: "DELETE" },
      ),
    );
  throw new Error(`Unknown key action: ${action ?? ""}`);
}

/**
 * The CLI as an npm-installable tarball, behind the agent API so the
 * environment's key fetches it and nothing extra is public.
 */
const cliPackageUrl = () => `${defaultBase}/api/sessions/kim/cli.tgz`;

/**
 * `cloud setup`: what a project's claude.ai cloud environment needs, ready
 * to paste. It creates the environment's agent key, so it needs a signed-in
 * CLI; an existing key is never shown, since keys can't be read back.
 */
async function cloudCommand(action: string | undefined, args: string[]) {
  if (action !== "setup")
    throw new Error(`Unknown cloud action: ${action ?? ""}`);
  const wanted = flag(args, "--project") ?? repoOrigin().projectKey;
  if (!wanted)
    throw new Error("Not in a git repository; pass --project <key or name>");
  const projects = (await api("/api/sessions/projects")) as Array<{
    key: string;
    name: string;
  }>;
  const known = projects.find(
    (project) =>
      project.key === wanted ||
      project.name.toLowerCase() === wanted.toLowerCase(),
  );
  const project = {
    key: known?.key ?? wanted,
    name: known?.name ?? projectName(wanted),
  };
  const keyName = flag(args, "--key-name") ?? `${project.name} cloud`;
  const { keys } = (await api("/api/sessions/kim/keys")) as {
    keys: Array<{ name: string; revokedAt: string | null }>;
  };
  if (keys.some((key) => key.name === keyName && !key.revokedAt))
    throw new Error(
      `A live key is already named "${keyName}", and keys can't be shown again. ` +
        `Revoke it first (\`kim key revoke ${shellQuote(keyName)}\`) or pass --key-name <another name>.`,
    );
  const { key } = (await api("/api/sessions/kim/keys", {
    method: "POST",
    body: JSON.stringify({ name: keyName }),
  })) as { key: string };
  const host = new URL(defaultBase).host;
  // Encrypted interviews open with the account's key: the environment needs it too.
  const contentKey = (
    (await rawApi("/api/sessions/kim/account")) as { publicKey: unknown }
  ).publicKey
    ? storedContentKey()
    : null;
  const environment = [
    `KEEP_IT_MOVING_TOKEN=${key}`,
    ...(contentKey ? [`KEEP_IT_MOVING_CONTENT_KEY=${contentKey}`] : []),
    // Another deployment (such as wrangler dev) has to be named too.
    ...(defaultBase === "https://keep-it-moving.zerobsai.com"
      ? []
      : [`KEEP_IT_MOVING_URL=${defaultBase}`]),
  ].join("\n");
  const setupScript = [
    "#!/bin/bash",
    "# Keep it moving. Nothing here can stop the session from starting.",
    "# The key is the environment's KEEP_IT_MOVING_TOKEN variable.",
    `curl -fsS -H "Authorization: Bearer \${KEEP_IT_MOVING_TOKEN:-$INTERVIEWER_TOKEN}" -o /tmp/kim-cli.tgz ${cliPackageUrl()} && npm install -g /tmp/kim-cli.tgz || true`,
    "exit 0",
  ].join("\n");
  if (args.includes("--json"))
    return output({
      project,
      keyName,
      network: { level: "Custom", allow: [host], keepDefaultPackages: true },
      environment,
      setupScript,
    });
  process.stdout.write(
    `Cloud environment for ${project.name} (${project.key})
Edit the project's environment at claude.ai/code and set these three things.

1. Network access
   Level: Custom
   Allowed domains: ${host}
   Keep the default list of package registries included.

2. Environment variables (anyone using the environment can read them)

${environment}

3. Setup script

${setupScript}

The key "${keyName}" is shown only here. Revoke it with:
  kim key revoke ${shellQuote(keyName)}
`,
  );
}

/**
 * The stored access token, refreshed when it is about to expire or the
 * server refused it (`rejected`). Agents run several CLI processes at once,
 * and each refresh rotates the refresh token, so refreshes take a lock and
 * reuse a token another process has just fetched; otherwise a process could
 * save a refresh token the server had already replaced, signing the CLI out.
 */
/** The installed package: dist/ (or src/) sits in it beside skills/ and build.json. */
const packageRoot = () => fileURLToPath(new URL("..", import.meta.url));
const skillPaths = (): SkillPaths => ({
  home: homedir(),
  source: join(packageRoot(), "skills", "interviewer"),
  choiceFile: configFile("skill.json"),
});

/**
 * `skill install` copies the bundled skills to ~/.agents/skills and links
 * them into the chosen agents' skills folders: picked from a checklist in a
 * terminal, else `--agents claude,codex` or `--all` (every agent found
 * here), else the agents chosen
 * last time, else Claude Code. `skill uninstall` removes only what it made;
 * `skill refresh` brings the copy up to date, as every run does.
 */
async function skillCommand(action: string | undefined, args: string[]) {
  const paths = skillPaths();
  if (action === "install") {
    const agents = await chooseAgents(args, paths);
    if (!agents) throw new Error("Cancelled");
    const result = installSkill(paths, agents, args.includes("--force"));
    const hookAgents = agents.filter(isHookAgent);
    // --no-hooks opts out, as `hooks uninstall` does; --hooks opts back in.
    if (args.includes("--no-hooks") || args.includes("--hooks"))
      setHooksOptOut(hooksStateFile(), hookAgents, args.includes("--no-hooks"));
    const hooks = refreshHooks(hookAgents, paths.home, hooksStateFile(), {
      force: true,
    });
    noteHooks(hooks);
    output({ ...result, hooks });
    if (result.skipped.length || hooks.some((hook) => "error" in hook))
      process.exitCode = 1;
    return;
  }
  if (action === "uninstall") return output(uninstallSkill(paths));
  if (action === "agents") {
    const present = installedAgents(paths.home);
    return output({
      agents: SKILL_AGENTS.map((agent) => ({
        id: agent.id,
        name: agent.name,
        skills: `~/${skillsFolder(agent)}`,
        found: present.includes(agent.id),
      })),
    });
  }
  if (action === "refresh")
    return output({
      canonical: canonicalSkill(paths.home),
      refreshed: refreshSkill(paths),
      hooks: refreshChosenHooks(paths),
    });
  throw new Error(`Unknown skill action: ${action ?? ""}`);
}

async function chooseAgents(
  args: string[],
  paths: SkillPaths,
): Promise<AgentId[] | null> {
  const present = installedAgents(paths.home);
  // Every agent found here, not every one known: no folders for absent ones.
  if (args.includes("--all"))
    return present.length ? present : (["claude"] as AgentId[]);
  const list = flag(args, "--agents");
  if (list) return parseAgents(list);
  const remembered = rememberedAgents(paths.choiceFile);
  if (process.stdin.isTTY && process.stderr.isTTY) {
    const preselected =
      remembered ?? (present.length ? present : (["claude"] as AgentId[]));
    // The ones on this machine first.
    const agents = [
      ...SKILL_AGENTS.filter((agent) => present.includes(agent.id)),
      ...SKILL_AGENTS.filter((agent) => !present.includes(agent.id)),
    ];
    return checkbox(
      "Install kim's skills (interviewer, live-review) for which agents?",
      agents.map((agent) => ({
        value: agent.id,
        label: `${agent.name} (~/${skillsFolder(agent)})`,
        checked: preselected.includes(agent.id),
      })),
    );
  }
  if (remembered) return remembered;
  process.stderr.write(
    "Installing for Claude Code only. Run `kim skill install` in a terminal to choose, or pass --agents claude,codex,cursor (see `kim skill agents`) or --all for every agent found here.\n",
  );
  return ["claude"];
}

/** Where kim records the hooks it installed, and the agents opted out. */
const hooksStateFile = () => configFile("hooks-install.json");

/**
 * Keeps the hooks current for the agents chosen for the skill that have
 * them (Claude Code, Codex), unless opted out, as the skill copy is kept
 * current. Never throws.
 */
function refreshChosenHooks(paths: SkillPaths) {
  try {
    const agents = (rememberedAgents(paths.choiceFile) ?? []).filter(
      isHookAgent,
    );
    return refreshHooks(agents, paths.home, hooksStateFile());
  } catch {
    return [];
  }
}

/** In a terminal, says which hooks `skill install` installed, and how to opt out. */
function noteHooks(hooks: HookRefreshResult[]) {
  if (!process.stderr.isTTY) return;
  const names = (filter: (hook: HookRefreshResult) => boolean) =>
    hooks
      .filter(filter)
      .map((hook) => HOOK_AGENTS.find((agent) => agent.id === hook.agent)!.name)
      .join(" and ");
  const installed = names((hook) => "events" in hook);
  if (installed)
    process.stderr.write(
      `Hooks installed for ${installed}, so answers reach it while it works (kim hooks uninstall to opt out).\n`,
    );
  const optedOut = names((hook) => "optedOut" in hook);
  if (optedOut)
    process.stderr.write(
      `No hooks for ${optedOut}: you opted out (kim hooks install to opt back in).\n`,
    );
}

/**
 * `hooks install` adds `kim hook` to the agents' hooks (Claude Code's
 * settings.json, Codex's hooks.json): --agents claude,codex, else those
 * found here, else Claude Code. `hooks uninstall` removes only those
 * entries; `hooks status` says which events have them.
 */
async function hooksCommand(action: string | undefined, args: string[]) {
  const home = homedir();
  if (action === "install") {
    const list = flag(args, "--agents");
    const agents = list
      ? parseAgents(list).filter(isHookAgent)
      : HOOK_AGENTS.filter((agent) =>
          existsSync(dirname(agent.file(home, process.env))),
        ).map((agent) => agent.id);
    if (list && !agents.length)
      throw new Error("Only Claude Code and Codex have hooks kim can use");
    const chosen: HookAgentId[] = agents.length ? agents : ["claude"];
    setHooksOptOut(hooksStateFile(), chosen, false);
    const hooks = refreshHooks(chosen, home, hooksStateFile(), {
      force: true,
    });
    output({ hooks });
    if (hooks.some((hook) => "error" in hook)) process.exitCode = 1;
    return;
  }
  if (action === "uninstall") {
    const hooks = HOOK_AGENTS.map((agent) => uninstallHooks(agent.id, home));
    // So the runs that keep the hooks current don't put them back.
    setHooksOptOut(
      hooksStateFile(),
      HOOK_AGENTS.map((agent) => agent.id),
      true,
    );
    forgetInstalledHooks(
      hooksStateFile(),
      hooks.map((hook) => hook.file),
    );
    return output({ hooks });
  }
  if (action === "status")
    return output({
      hooks: HOOK_AGENTS.map((agent) => hooksStatus(agent.id, home)),
    });
  throw new Error(`Unknown hooks action: ${action ?? ""}`);
}

/** The whole budget a hook has, network included. */
const HOOK_BUDGET_MS = 2_000;
const TAKE_TIMEOUT_MS = 1_500;

/**
 * `hook <event>`: reads the agent's hook payload on stdin and prints the
 * hook's JSON response, the answers as context or `{}`. Whatever happens it
 * prints something, exits 0, and is done within the budget.
 */
async function hookCommand(argument: string | undefined) {
  if (argument === "stop")
    return stopHookCommand(process.argv.includes("--hold"));
  if (argument === "session-end") return sessionEndHookCommand();
  let response: Record<string, unknown> = {};
  try {
    const event = hookEventFor(argument ?? "");
    if (event) {
      let sessionId = "";
      const ran = await Promise.race([
        (async () => {
          const payload = JSON.parse(
            (await readStdin()).trim() || "{}",
          ) as HookPayload;
          // A subagent's hook hands nothing over: what it printed would go
          // to the subagent, so answers held for the session wait for the
          // parent's own hook.
          sessionId = payload.agent_id ? "" : (payload.session_id ?? "");
          // The user took the turn: a background Stop hook still waiting
          // gives up, so this turn's own hooks bring the answers in.
          if (event === "UserPromptSubmit" && sessionId)
            disarmWaiter(waitersDir(), sessionId);
          return runHook(event, payload, {
            stateFile: configFile("hooks.json"),
            take: (id, binding) =>
              binding.inbox
                ? takeInbox(id)
                : isReviewId(id)
                  ? takeReview(id)
                  : takeAnswers(id),
            heldDir: heldDir(),
          });
        })().catch(() => ({})),
        new Promise<Record<string, unknown>>((resolve) =>
          setTimeout(() => resolve({}), HOOK_BUDGET_MS),
        ),
      ]);
      // What goes to the agent is what is held for its session: this hook's
      // own answers, and any an earlier hook took but could not hand over (a
      // background waiter that was replaced, a hook that ran out of time).
      // Answers still on their way when the budget ran out stay held.
      const held = sessionId ? takeHeld(heldDir(), sessionId) : [];
      response = held.length
        ? {
            hookSpecificOutput: {
              hookEventName: event,
              additionalContext: held.join("\n\n"),
            },
          }
        : sessionId
          ? {}
          : ran;
    }
  } catch {
    // The agent's work matters more than the answers.
  }
  try {
    checkForUpdateFromHook();
  } catch {
    // Likewise.
  }
  process.stdout.write(`${JSON.stringify(response)}\n`, () => process.exit(0));
}

const waitersDir = () => configFile("waiters");
/** Answers taken for an agent session and not yet handed to it. */
const heldDir = () => configFile("held");
/** The background waiter wakes the model this long before its hook's timeout. */
const STOP_WAIT_MARGIN_MS = 15 * 60_000;
/** Codex's hold hands back this long before its hook's timeout. */
const STOP_HOLD_MARGIN_MS = 2 * 60_000;
/** How often a background waiter checks it's still the session's newest. */
const WAITER_CHECK_MS = 2_000;

/**
 * `kim hook stop`: the agent is ending its turn. While the session's
 * interview is live it waits for the user: in Claude Code in the
 * background (asyncRewake), waking the model with the answers on stderr
 * and exit code 2; in Codex (`--hold`) by holding the stop and handing the
 * answers back as `decision: block`. Anything going wrong lets it stop.
 */
async function stopHookCommand(hold: boolean) {
  let text: string | null = null;
  try {
    const payload = JSON.parse(
      (await readStdin()).trim() || "{}",
    ) as HookPayload;
    const sessionId = payload.session_id ?? "";
    const stateFile = configFile("hooks.json");
    if (waitedBindings(readBindings(stateFile), sessionId).length) {
      const controller = new AbortController();
      // Answers another hook took and could not hand over end the wait:
      // this waiter hands them to the agent.
      const handover = new AbortController();
      if (answersHeld(heldDir(), sessionId)) handover.abort();
      let checker: NodeJS.Timeout | undefined;
      if (!hold) {
        const token = armWaiter(waitersDir(), sessionId);
        checker = setInterval(() => {
          if (!waiterArmed(waitersDir(), sessionId, token)) controller.abort();
          else if (answersHeld(heldDir(), sessionId)) handover.abort();
        }, WAITER_CHECK_MS);
      }
      try {
        const result = await runStop(payload, {
          stateFile,
          waitMs: hold
            ? STOP_HOLD_TIMEOUT_S * 1000 - STOP_HOLD_MARGIN_MS
            : STOP_WAIT_TIMEOUT_S * 1000 - STOP_WAIT_MARGIN_MS,
          wait: (id, deadline, gathered) =>
            stopWait(
              id,
              deadline,
              AbortSignal.any([controller.signal, handover.signal, gathered]),
            ),
        });
        if (controller.signal.aborted) {
          // Given up for a newer waiter or the user's own prompt: say
          // nothing. But answers that came with the wait are delivered as
          // far as the service knows, so they are held for the session's
          // next hook rather than dropped.
          if (result?.answered) holdAnswers(heldDir(), sessionId, result.text);
          text = null;
        } else {
          const held = takeHeld(heldDir(), sessionId);
          text =
            [
              ...held,
              // "Still waiting" says nothing new beside held answers.
              ...(result && (result.answered || !held.length)
                ? [result.text]
                : []),
            ].join("\n\n") || null;
        }
      } finally {
        clearInterval(checker);
      }
    }
  } catch {
    text = null;
  }
  if (hold) {
    const response = text ? { decision: "block", reason: text } : {};
    process.stdout.write(`${JSON.stringify(response)}\n`, () =>
      process.exit(0),
    );
    return;
  }
  if (!text) return process.exit(0);
  process.stderr.write(`${text}\n`, () => process.exit(2));
}

/** One batch for the Stop hook, as `kim wait` gets it, or why there's none. */
async function stopWait(
  id: string,
  deadline: number,
  signal: AbortSignal,
): Promise<StopWaitOutcome> {
  if (isReviewId(id)) return stopWaitReview(id, deadline, signal);
  let batch: unknown;
  try {
    await watchSocket(
      `/api/sessions/${encodeURIComponent(id)}/socket`,
      () => ({
        mode: "wait",
        idle: "15000",
        timeout: String(Math.max(0, deadline - Date.now())),
      }),
      (message) => {
        if (message.type !== "batch") return;
        batch = message.batch;
        return "done";
      },
      { signal },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/replaced/i.test(message)) return "replaced";
    if (/not found/i.test(message)) return "gone";
    throw error;
  }
  // A batch that came is delivered, so it goes to the agent even when
  // the wait was cut short.
  if (!batch) return signal.aborted ? "replaced" : null;
  // Delivered now, so a batch that won't open still goes to the agent.
  const opened = await encryption.open(batch).catch(() => batch);
  return { batch: opened as StopWaitBatch };
}
type StopWaitBatch = Extract<StopWaitOutcome, { batch: unknown }>["batch"];

/**
 * `kim hook session-end`: the agent session closed. Its waiter gives up,
 * and the interview's page shows the agent away at once; the interview
 * stays open for the next session.
 */
async function sessionEndHookCommand() {
  try {
    const payload = JSON.parse(
      (await readStdin()).trim() || "{}",
    ) as HookPayload;
    const sessionId = payload.session_id ?? "";
    disarmWaiter(waitersDir(), sessionId);
    const file = configFile("hooks.json");
    const bindings = readBindings(file);
    endSession(file, sessionId);
    await Promise.all(
      liveBindings(bindings, sessionId)
        // A review is on this machine: its page sees the agent stop asking.
        .filter((binding) => !isReviewId(binding.interviewId))
        .map((binding) =>
          authorizedFetch(
            `/api/sessions/${encodeURIComponent(binding.interviewId)}/away`,
            { method: "POST", signal: AbortSignal.timeout(TAKE_TIMEOUT_MS) },
          ).catch(() => null),
        ),
    );
  } catch {
    // Closing the session matters more.
  }
  process.stdout.write("{}\n", () => process.exit(0));
}

/**
 * Links the agent session running this command to an interview it started
 * or resumed. Claude Code and Codex (CODEX_THREAD_ID) both name the session
 * with the id their hooks get as `session_id`.
 */
function bindToAgentSession(id: string) {
  const sessionId =
    process.env.CLAUDE_CODE_SESSION_ID || process.env.CODEX_THREAD_ID;
  if (!sessionId) return;
  try {
    bindSession(configFile("hooks.json"), sessionId, id, process.cwd());
  } catch {
    // The hooks can still bind it from a later command.
  }
}

/**
 * An interview with a wake target comes back by the wake, so the Stop hook
 * leaves it alone; without one it waits on it again.
 */
function markWokenBinding(id: string, woken: boolean) {
  const sessionId =
    process.env.CLAUDE_CODE_SESSION_ID || process.env.CODEX_THREAD_ID;
  try {
    markWoken(
      configFile("hooks.json"),
      id,
      woken,
      sessionId ? { sessionId, cwd: process.cwd() } : undefined,
    );
  } catch {
    // The wake still works; the Stop hook may wait on it too.
  }
}

/** Forgets a stopped or deleted interview, however its id was passed. */
function forgetBinding(id: string) {
  try {
    unbindInterview(configFile("hooks.json"), id);
  } catch {
    // A stale binding finds out from the service.
  }
}

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return "";
  let text = "";
  for await (const chunk of process.stdin) text += chunk;
  return text;
}

/** The answers the user has given since the last delivery, without waiting. */
async function takeAnswers(id: string): Promise<TakeOutcome> {
  const response = await authorizedFetch(
    `/api/sessions/${encodeURIComponent(id)}/take`,
    { method: "POST", signal: AbortSignal.timeout(TAKE_TIMEOUT_MS) },
  );
  if (response.status === 404) return "gone";
  if (!response.ok) return null;
  return encryption.open((await response.json()) as TakeOutcome);
}

/** What the user did in a review since its agent last looked, without waiting. */
async function takeReview(id: string): Promise<TakeOutcome> {
  const state = servedReview(id);
  if (!state) return "gone";
  const response = await reviewFetch(state, "take", {
    method: "POST",
    body: "{}",
    signal: AbortSignal.timeout(TAKE_TIMEOUT_MS),
  });
  if (!response.ok) return null;
  return { batch: (await response.json()) as Batch };
}

/** A review's batch for the Stop hook: asks again until something comes. */
async function stopWaitReview(
  id: string,
  deadline: number,
  signal: AbortSignal,
): Promise<StopWaitOutcome> {
  while (!signal.aborted) {
    const state = servedReview(id);
    if (!state) return "gone";
    const left = deadline - Date.now();
    if (left <= 0) return null;
    let batch: Batch;
    try {
      const response = await reviewFetch(
        state,
        `wait?timeout=${Math.min(50_000, left)}`,
        { signal },
      );
      if (!response.ok) return null;
      batch = (await response.json()) as Batch;
    } catch {
      // Cut short, or the review went away: the next turn of the loop says which.
      if (signal.aborted) break;
      await pause(500);
      continue;
    }
    if (batch.events?.length) return { batch };
    // Finished, and the agent has everything: nothing more will come.
    if (batch.status === "finished") return "gone";
  }
  return "replaced";
}

/** What changed in an interview sent to the user since its agent last looked. */
async function takeInbox(token: string): Promise<TakeOutcome> {
  const response = await authorizedFetch(
    `/api/sessions/inbox/${encodeURIComponent(token)}/take`,
    { method: "POST", signal: AbortSignal.timeout(TAKE_TIMEOUT_MS) },
  );
  // Unassigned or deleted: it is no longer the agent's to follow.
  if (response.status === 403 || response.status === 404) return "gone";
  if (!response.ok) return null;
  return {
    news: await encryption.open({
      ...((await response.json()) as InboxNews),
      id: decodeURIComponent(token),
    }),
  };
}

/** Starts kim updating itself, detached, with its output in update.log. */
function startBackgroundUpdate(args: string[]): string {
  const log = configFile("update.log");
  mkdirSync(dirname(log), { recursive: true });
  const fd = openSync(log, "a");
  try {
    spawn(
      process.execPath,
      [fileURLToPath(import.meta.url), "update", "--background", ...args],
      { detached: true, stdio: ["ignore", fd, fd], windowsHide: true },
    ).unref();
  } finally {
    closeSync(fd);
  }
  return log;
}

/**
 * A hook can't wait on the update check, so when one is due it stamps it
 * and leaves the check, and any update, to a detached kim.
 */
function checkForUpdateFromHook() {
  if (!readBuild(join(packageRoot(), "build.json"))) return;
  const stateFile = configFile("update-check.json");
  if (!updateDue(stateFile)) return;
  writeUpdateState(stateFile, { checkedAt: Date.now() });
  startBackgroundUpdate(["--check"]);
}

/**
 * `update --background`, detached from whoever started it: with --check,
 * asks the site for the latest build first; with --build, updates to the
 * build already found. Holds a lock so only one runs, and on failure leaves
 * the usual hint for the next command.
 */
async function backgroundUpdate(args: string[]) {
  const stateFile = configFile("update-check.json");
  const current = readBuild(join(packageRoot(), "build.json"));
  if (!current) return;
  const build = flag(args, "--build");
  const latest = args.includes("--check")
    ? await checkForUpdate({
        base: defaultBase,
        current,
        stateFile,
        force: true,
      })
    : build
      ? { version: current.version, build }
      : null;
  const decision = decideUpdate({
    latest,
    blocked: autoUpdateBlocked(packageRoot()),
    state: readUpdateState(stateFile),
    locked: false,
  });
  if (decision === "hint") return writeUpdateState(stateFile, { hint: true });
  if (decision !== "auto" || !latest) return;
  const lock = configFile("update.lock");
  if (!acquireUpdateLock(lock)) return;
  process.stderr.write(
    `${new Date().toISOString()} updating kim to build ${latest.build}\n`,
  );
  try {
    update();
    writeUpdateState(stateFile, { failedBuild: undefined, hint: undefined });
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    writeUpdateState(stateFile, { failedBuild: latest.build, hint: true });
  } finally {
    rmSync(lock, { force: true });
  }
}

/** Reinstalls the CLI from the site, then refreshes the skill with the new one. */
function update() {
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  // npm's output goes to stderr, keeping stdout for the JSON result.
  const installed = spawnSync(
    npm,
    ["install", "-g", `${defaultBase}/cli.tgz`],
    { stdio: ["inherit", 2, 2], shell: process.platform === "win32" },
  );
  if (installed.status !== 0)
    throw new Error(`npm install -g ${defaultBase}/cli.tgz failed`);
  const refreshed = spawnSync("kim", ["skill", "refresh"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", 2],
    shell: process.platform === "win32",
  });
  let skill: unknown = null;
  try {
    skill = JSON.parse(refreshed.stdout);
  } catch {
    // An older kim on PATH; the next run refreshes the skill anyway.
  }
  output({ updated: true, skill });
}

/**
 * What every run does first: refresh an installed skill copy that's out of
 * date, and the hooks of the agents chosen for it; and every six hours look
 * for a newer CLI, updating to it in the background (or, where kim mustn't
 * update itself, hinting on stderr).
 * None of it writes to stdout, holds up the command, or fails it.
 */
function housekeeping(group: string | undefined) {
  if (group !== "skill" && group !== "update") {
    try {
      refreshSkill(skillPaths());
    } catch {
      // The command matters more than the skill copy.
    }
    // `hooks` commands install or remove them themselves.
    if (group !== "hooks") refreshChosenHooks(skillPaths());
  }
  const current = readBuild(join(packageRoot(), "build.json"));
  if (!current || group === "update") return;
  const stateFile = configFile("update-check.json");
  // Owed by a check a hook started, or an update that failed.
  const { hint, failedBuild } = readUpdateState(stateFile);
  if (hint) {
    writeUpdateState(stateFile, { hint: undefined });
    process.stderr.write(
      `${UPDATE_HINT}${failedBuild ? ` (updating automatically failed; see ${configFile("update.log")})` : ""}\n`,
    );
  }
  void checkForUpdate({ base: defaultBase, current, stateFile }).then(
    (latest) => {
      const decision = decideUpdate({
        latest,
        blocked: autoUpdateBlocked(packageRoot()),
        state: readUpdateState(stateFile),
        locked: updateLocked(configFile("update.lock")),
      });
      if (decision === "hint")
        process.stderr.write(
          `${belowMinimum(current, latest) ? TOO_OLD_HINT : UPDATE_HINT}\n`,
        );
      if (decision === "auto" && latest)
        process.stderr.write(
          `kim: updating in the background (log: ${startBackgroundUpdate(["--build", latest.build])})\n`,
        );
    },
  );
}

async function accessToken(rejected?: string | null): Promise<string | null> {
  const token = setting("TOKEN");
  if (token) return token;
  const usable = (stored: Credentials | undefined) =>
    stored &&
    stored.accessToken !== rejected &&
    stored.expiresAt - Date.now() > 60_000;
  const before = readCredentials()[defaultBase];
  if (!before) return null;
  if (usable(before)) return before.accessToken;
  return withRefreshLock(async () => {
    const stored = readCredentials()[defaultBase];
    if (!stored) return null;
    if (usable(stored)) return stored.accessToken;
    if (!stored.refreshToken) return null;
    const response = await fetch(`${defaultBase}/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: stored.refreshToken,
        client_id: stored.clientId,
      }),
    });
    if (!response.ok) return null;
    const tokens = (await response.json()) as TokenResponse;
    writeCredentials(credentialsFrom(stored.clientId, tokens, stored));
    return tokens.access_token;
  });
}

/** How long a refresh lock is honoured before it counts as left by a dead process. */
const REFRESH_LOCK_STALE_MS = 30_000;

/** Runs `fn` while holding a lock directory beside the credentials. */
async function withRefreshLock<T>(fn: () => Promise<T>): Promise<T> {
  const lock = `${credentialsFile()}.lock`;
  mkdirSync(dirname(lock), { recursive: true, mode: 0o700 });
  const deadline = Date.now() + REFRESH_LOCK_STALE_MS;
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch {
      let age = 0;
      try {
        age = Date.now() - statSync(lock).mtimeMs;
      } catch {
        continue;
      }
      if (age > REFRESH_LOCK_STALE_MS || Date.now() > deadline)
        rmSync(lock, { recursive: true, force: true });
      else await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  try {
    return await fn();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
}

function credentialsFrom(
  clientId: string,
  tokens: TokenResponse,
  previous?: Credentials,
): Credentials {
  return {
    clientId,
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token ?? previous?.refreshToken ?? null,
    expiresAt: Date.now() + (tokens.expires_in ?? 3600) * 1000,
    ...(previous?.contentKey ? { contentKey: previous.contentKey } : {}),
  };
}

/**
 * Signs in through the browser: Google sign-in on the Worker, then
 * OAuth (authorization code with PKCE) back to a one-off loopback callback.
 */
async function login() {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const state = randomBytes(16).toString("base64url");
  // The encryption key comes back from the browser wrapped to this one-off
  // key, straight to this loopback server: never through the service.
  const handoff = await newAccountKey();
  const handoffState = randomBytes(16).toString("base64url");
  let finish!: (result: { code?: string; error?: string }) => void;
  const result = new Promise<{ code?: string; error?: string }>((resolve) => {
    finish = resolve;
  });
  let keyArrived!: (wrapped: string | null) => void;
  const keyResult = new Promise<string | null>((resolve) => {
    keyArrived = resolve;
  });
  const page = (status: number, text: string) =>
    `<!doctype html><meta charset="utf-8"><title>kim</title><p style="font:16px system-ui;margin:3rem">${text}</p>`;
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/key") {
      const ok = url.searchParams.get("state") === handoffState;
      response
        .writeHead(ok ? 200 : 400, { "content-type": "text/html" })
        .end(
          page(
            ok ? 200 : 400,
            ok
              ? "Signed in. You can close this tab."
              : "That didn't come from this sign-in. Check the terminal.",
          ),
        );
      if (ok) keyArrived(url.searchParams.get("w"));
      return;
    }
    if (url.pathname !== "/callback") {
      response.writeHead(404).end();
      return;
    }
    const code = url.searchParams.get("code");
    const ok = url.searchParams.get("state") === state && code !== null;
    if (ok) {
      // On to the page that hands over the encryption key; what follows
      // the # never reaches a server.
      const next = new URL(`${defaultBase}/cli-key`);
      next.hash = new URLSearchParams({
        port: String(port),
        state: handoffState,
        pub: `${handoff.publicKey.x}.${handoff.publicKey.y}`,
      }).toString();
      response.writeHead(302, { location: next.toString() }).end();
    } else
      response
        .writeHead(400, { "content-type": "text/html" })
        .end(page(400, "Sign-in failed. Check the terminal."));
    finish(
      ok
        ? { code }
        : {
            error:
              url.searchParams.get("error_description") ??
              url.searchParams.get("error") ??
              "State mismatch",
          },
    );
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  const port = (server.address() as { port: number }).port;
  const redirectUri = `http://127.0.0.1:${port}/callback`;
  try {
    const registration = await fetch(`${defaultBase}/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "Keep it moving CLI",
        redirect_uris: [redirectUri],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      }),
    });
    if (!registration.ok)
      throw new Error(
        `Client registration failed: ${await registration.text()}`,
      );
    const { client_id: clientId } = (await registration.json()) as {
      client_id: string;
    };
    const authorizeUrl = new URL(`${defaultBase}/authorize`);
    authorizeUrl.search = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: "interviews",
      state,
      code_challenge: challenge,
      code_challenge_method: "S256",
    }).toString();
    process.stderr.write(
      `Opening your browser to sign in. If it doesn't open, visit:\n${authorizeUrl}\n`,
    );
    openBrowser(authorizeUrl.toString());
    const timeout = setTimeout(
      () => finish({ error: "Timed out waiting for sign-in" }),
      300_000,
    );
    const { code, error } = await result;
    clearTimeout(timeout);
    if (!code) throw new Error(error ?? "Sign-in failed");
    const response = await fetch(`${defaultBase}/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        client_id: clientId,
        code_verifier: verifier,
      }),
    });
    if (!response.ok)
      throw new Error(`Token exchange failed: ${await response.text()}`);
    const credentials = credentialsFrom(
      clientId,
      (await response.json()) as TokenResponse,
    );
    writeCredentials(credentials);
    process.stderr.write(
      "Signed in. Finish in your browser to give kim your encryption key (unlock, or set it up), or choose Not now there. Ctrl-C is safe: you stay signed in.\n",
    );
    process.stderr.write(
      `If the browser asks, check it shows this code: ${await handoffCode(handoff.publicKey)}\n`,
    );
    const keyTimeout = setTimeout(() => keyArrived(null), 600_000);
    const wrapped = await keyResult;
    clearTimeout(keyTimeout);
    const { publicKey, fingerprint } = (await rawApi(
      "/api/sessions/kim/account",
    )) as { publicKey: unknown; fingerprint?: string };
    let encryptionState: "on" | "off" | "not given" = publicKey
      ? "not given"
      : "off";
    if (wrapped) {
      const account = await importAccountKey(
        await unwrapWith(handoff.privateKey, wrapped),
      );
      if (account.fingerprint !== fingerprint)
        throw new Error(
          "The browser handed over a key that isn't this account's; run kim login again",
        );
      writeCredentials({
        ...credentials,
        contentKey: encodeContentKey(account),
      });
      encryptionState = "on";
    }
    return output({
      ok: true,
      url: defaultBase,
      encryption: encryptionState,
      ...(encryptionState === "not given"
        ? {
            note: "Your account encrypts interviews, and this CLI didn't get your key, so it can't open them. Run kim login again and unlock in the browser.",
          }
        : {}),
    });
  } finally {
    server.close();
  }
}

function openBrowser(url: string): void {
  const command =
    process.platform === "darwin"
      ? "open"
      : process.platform === "win32"
        ? "explorer"
        : "xdg-open";
  try {
    spawn(command, [url], { stdio: "ignore", detached: true }).unref();
  } catch {
    /* the URL is printed */
  }
}

async function logout() {
  writeCredentials(null);
  return output({ ok: true, url: defaultBase });
}

async function whoami() {
  const stored = readCredentials()[defaultBase];
  const signedIn = (await authorizedFetch("/api/sessions")).ok;
  const account = signedIn
    ? ((await rawApi("/api/sessions/kim/account").catch(() => null)) as {
        fingerprint?: string;
      } | null)
    : null;
  const mine = await encryption.accountKey().catch(() => null);
  return output({
    url: defaultBase,
    signedIn,
    ...(account
      ? {
          encryption: account.fingerprint
            ? mine?.fingerprint === account.fingerprint
              ? "on"
              : "on, but this CLI doesn't have your key (run kim login)"
            : "off",
        }
      : {}),
    ...(stored
      ? { tokenExpiresAt: new Date(stored.expiresAt).toISOString() }
      : {}),
  });
}

async function jsonInput(args: string[]): Promise<unknown | null> {
  const inline = flag(args, "--json");
  if (inline && inline !== "-") return JSON.parse(inline);
  if (inline === "-" || args.includes("--stdin")) {
    let text = "";
    for await (const chunk of process.stdin) text += chunk;
    return JSON.parse(text);
  }
  return null;
}
function questionFromFlags(args: string[]): Record<string, unknown> {
  const prompt = flag(args, "--prompt");
  if (!prompt) throw new Error("--prompt or --json is required");
  const result: Record<string, unknown> = {
    prompt,
    type: flag(args, "--type") ?? "text",
  };
  const recommendation = flag(args, "--recommendation");
  if (recommendation) result.recommendation = recommendation;
  const options = flags(args, "--option");
  if (options.length) result.options = options;
  const artifact = flag(args, "--artifact");
  if (artifact) result.artifactId = artifact;
  const defaults = flags(args, "--default");
  if (defaults.length)
    result.default = defaults.length === 1 ? defaults[0] : defaults;
  const sets = flags(args, "--set");
  if (sets.length) result.optionValues = optionValuesFromFlags(sets);
  const control = flag(args, "--bind");
  if (control) result.control = control;
  const unit = flag(args, "--unit");
  if (unit !== undefined) result.unit = unit;
  for (const key of ["min", "max", "step", "position"]) {
    const value = flag(args, `--${key}`);
    if (value !== undefined) result[key] = Number(value);
  }
  return result;
}
/**
 * `--set '<option>=<control>=<value>'`, repeated: what choosing an option
 * sets in the question's artifact, e.g. `--set 'Serif=--font-display=Fraunces'`.
 */
function optionValuesFromFlags(
  sets: string[],
): Record<string, Record<string, string>> {
  const result: Record<string, Record<string, string>> = {};
  for (const set of sets) {
    const match = /^(.+?)=((?:--|@|#)[\w-]+)=(.*)$/s.exec(set);
    if (!match)
      throw new Error(
        `--set takes <option>=<control>=<value>, e.g. 'Serif=--font-display=Fraunces'; got "${set}"`,
      );
    const [, option, control, value] = match;
    (result[option!] ??= {})[control!] = value!;
  }
  return result;
}

/** Flags that take no value, so the next argument stays positional. */
const BOOLEAN_FLAGS = new Set([
  "--all",
  "--embed",
  "--new",
  "--revoke",
  "--show",
  "--stdin",
  "--open-stage",
  "--clear",
  "--force",
  "--hooks",
  "--no-hooks",
  "--background",
  "--check",
  "--skip",
  "--send",
  "--full-page",
  "--register",
  "--remove",
]);

// A session token's shape. Tokens issued before they stopped starting with "-"
// may start with one or two, so an argument shaped like one is a value.
const SESSION_TOKEN = /^[A-Za-z0-9_-]{32}$/;

// Whether an argument is a flag (and not a session token).
function isFlag(arg: string | undefined): boolean {
  return !!arg?.startsWith("--") && !SESSION_TOKEN.test(arg);
}

/** The arguments that aren't flags or their values. */
function positionals(args: string[]): string[] {
  const values: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (isFlag(args[i])) {
      if (!BOOLEAN_FLAGS.has(args[i]!)) i++;
      continue;
    }
    values.push(args[i]!);
  }
  return values;
}
function positional(args: string[], index: number): string {
  const value = positionals(args)[index];
  if (!value) throw new Error(`Missing positional argument ${index + 1}`);
  return value;
}
function flag(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}
function flags(args: string[], name: string): string[] {
  const out: string[] = [];
  args.forEach((arg, index) => {
    if (arg === name && args[index + 1]) out.push(args[index + 1]!);
  });
  return out;
}
function output(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}
function printHelp(): void {
  process.stdout.write(
    `kim — Keep it moving: interviews with your agents (${defaultBase})
(\`interviewer\` is the same command.)

Commands:
  login | logout | whoami   sign in through the browser (Google, then OAuth)
  session create --title <text> [--open-stage] [--agent-session <your session title>] [--project <name>] [--assign <email>]
    the workspace column starts closed unless --open-stage; the project comes from the git remote
  session assign <session> <email> | --clear
    someone else answers it: they sign in with Google as that email at the url; answers come back to you
  session create … --embed [--multica <issue> [--multica-workspace <id>]] [--webhook <url>]
    an embed link (/e/…) that opens it without sign-in, for a frame in another app;
    --multica posts it on the issue as you (Multica connected in your account menu;
    the workspace defaults to MULTICA_WORKSPACE_ID) and, when you answer or chat with
    no agent waiting, replies under it to wake the issue's agent, at most every 2 min.
    --webhook POSTs {interviewId, url, activity, answers, at}, signed in
    X-Kim-Signature (sha256=HMAC of the body with the secret printed once)
  session embed <id> [--new | --revoke]   whether it has an embed link and what it wakes;
    --new replaces the link, --revoke removes it. Encrypted interviews can't be embedded
  session wake <id> --webhook <url> | --multica <issue> [--comment <id>] | --remove <target>
  session list [--all]|show <id>|stop <id>|resume <id>
  session delete <id> [<id>...] | --stopped   delete interviews, or every stopped one; prints what went
  project list   the projects interviews are labelled with
  question add <session> --prompt <text> [--type <type>] [--option <text>] [--default <text>] [--recommendation <text>] [--artifact <id>]
  types: text, single-choice, multiple-choice, yes-no, number; repeat --option/--default
    controls in the --artifact (html): choosing an option sets values, the page applies them live
    [--set '<option>=<control>=<value>']   repeatable; controls are --css-var, @attr (data-kim-attr), #slot (data-kim-text)
    [--bind <--css-var> --unit px --min N --max N]   a number question's slider; [--bind <#slot>] a text question
  question add|update <session> [question] --json '<object>'  (use --json - for stdin)
  question delete|focus|reorder <session> <question> [--position N]
  ask --title <text> --json <questions|-> | --prompt <text> … [--idle MS] [--timeout MS]
    a quick question: session create, question add and wait in one; prints the batch with its interviewId
  wait <session> [--idle MS] [--timeout MS]   one batch of answers once the user pauses
    the user's chat messages wake it too and arrive in \`messages\`
  chat list <session>   the interview's chat with the user
  chat reply <session> --text "…" | --file <path|-> [--to <message>]   answer the user in the chat (Markdown)
  attach <session>
  events next <session> [--timeout MS]
  plan <session> --file <path|-> | --content <md> [--show]   create or replace the plan document
  artifact add <session> --file <path|-> [--kind document|diagram|mockup] [--title T] [--description D] [--show]
    diagrams: SVG, or HTML; for software, prefer a design
  artifact update <session> <artifact> [--file|--content] [--title] [--description] [--show]
    designs: .dbml (data-model), .d2 (architecture; name.data-flow.d2), .mmd (sequence, state), OpenAPI .yaml (api);
    [--type T] [--keep|--no-keep] [--repo-path .kim/… --base <file> [--base-commit SHA]] compares it with a repo copy
  artifact show <session> <artifact|none>   choose what the workspace shows
  artifact screenshot <session> <artifact> [--width N] [--full-page] [--out <file.png>]
    draws a mockup, diagram or design in a local Chrome, Edge or Chromium as the user sees it
  artifact delete <session> <artifact>
  stage open|close <session>   show or hide the workspace column

Reviewing a running app (on this machine; nothing leaves it, and no sign-in is needed):
  review start --run "<command>" | --url <dev server URL> [--title T] [--route <path>]… [--interview <session>]
      [--port N] [--timeout S] [--cwd <dir>]
    serves the app with the review's page beside it and prints the page's \`url\` for the user to open: there they
    click through the app at desktop, tablet and phone widths and pin comments to it. It runs detached until
    \`review stop\`, which also stops a server it started. --route names pages to look at; the first is where it opens
  review wait <review> [--timeout S]   what the user did since you last looked: new and reopened \`pins\` (each with
    its route, element, React component and source line, and a screenshot's path), \`closed\` ones, and \`messages\`
  review pins <review>   every pin, with its state and thread
  review seen <review> <pin>…   you picked these pins up
  review fixed <review> <pin>… [--reply <text>]   the change is in, and what you changed; the user closes or reopens it
  review reply <review> [--pin <n>] <text>   a message on a pin, or about the whole review
  review stop <review>   its pins are kept, and \`review resume\` carries it on
  review resume <review> [--run "<command>" | --url <url>]   serves a stopped (or finished) review again, as it was started
  review status [<review>] [--all]   the reviews running; --all adds the stopped ones
Comments pinned to an interview's mockups:
  pin seen|fixed <session> <pin>…   move pinned comments on: seen when you pick one up, fixed when it's done;
    only the user closes or reopens one (a reopened pin comes back in a batch's \`pins\`)
  pin list <session>   every pinned comment, with its state

The repo's .kim/ folder (designs, mockups, design system, plans; run these inside the repo):
  design list   what .kim/ holds, to pull what the conversation needs
  design pull <session> <.kim/ file>… [--keep] [--show] [--title T]   a copy, compared with the repo as it changes
  design keep|drop <session> <artifact>   write it to .kim/ when the interview stops, or not (a badge shows it)
  design write <session> [--dry-run]   write what's kept now; \`session stop\` does this first (--no-write skips)
    a file that changed since the copy is a conflict: nothing is written, and the three versions are saved
  design rebase <session> <artifact> --file <merged>   after merging a conflict: the merge, against the repo as it is now

Interviews sent to you (someone assigned you one; your agent drafts, you send):
  inbox   the interviews sent to you (or a linked account) still open: url, sender, open and drafted counts
  inbox show <interview>   its questions with answers, drafts and threads, the chat, and the workspace
  inbox artifact <interview> <artifact> [--out <file>]   the artifact as its frame serves it
  inbox screenshot <interview> <artifact> [--width N] [--full-page] [--out <file.png>]
    renders an html or svg artifact in Chrome, Edge or Chromium on this machine
    (KIM_BROWSER picks one); saves the PNG and prints its path
  inbox chat <interview> [--question <question>] <text>   message the sender's agent, as you
  inbox wait [<interview>] [--timeout MS]   blocks until a new question, reply, workspace change or interview
  draft <interview> <question> [answer…] [--option <label>]… [--note <text>] [--skip] [--send] | --clear
    a draft answer the user reviews and sends at the url; --send answers now (only when the user said to)
    <interview> is its id or url; <question> its id or number

A software factory (an engine on your machine moves work through stations; you watch it and
answer its gates at the factory's url). <factory> is its id, its project's name or key, or left
out in the project's repo. docs/factory.md has the state's JSON schema and the events:
  factory create [--title T] [--project <name>]   the project's factory (made once; asking again returns it)
  factory list | show [<factory>]   the factories; one whole, with the owner's inputs
  factory push [<factory>] --file <state.json|->   the engine's whole state: stations, line, measures,
    items, stages and gates. A \`file\` in a gate (a video, a mockup) is uploaded and becomes its \`blob\`
  factory gate [<factory>] --file <gate.json|->   add or replace one gate (video, mockup or decision) in the
    last state (and notify)
  factory upload [<factory>] <file>…   upload files (up to 25 MB each); prints each one's blob id
  factory ranking [<factory>]   the stages in the order to work them: the owner's ranking, then yours
  factory wait [<factory>] [--ack <cursor>] [--timeout MS]   blocks until there are events: gate.decided,
    ranking.changed, line.stopped, line.running, deploy.requested, fix.requested and github.*; prints {cursor, events}. Events come
    again until acknowledged: pass the cursor as --ack on the next wait, or \`factory ack\`
  factory ack [<factory>] <cursor>   acknowledge every event up to the cursor
  factory chat [<factory>] --type wake [--item <id>] --text <text> | --text-file <file>
    the engine wakes the factory's coordinator through the chat, with what to look at
  factory stop [<factory>] --reason <text> | run [<factory>]   stop or restart the line, as the owner
  factory relay [<factory>] --item <id> --role <role> [--title T] [--content none] -- <command> <args…>
    run an agent session (Claude Code in stream-json mode, as Orca starts it) through kim: the
    stream passes through untouched both ways; kim hears it start, need an approval, stop and
    end, keeps a transcript snapshot at every stop, and streams it live while you have the
    session open, where you can approve, deny or reply. --content none sends no words
  factory webhook [<factory>] [--register [--repo owner/repo]] | --remove
    a new GitHub webhook address and secret for CI, PR and push events (the old ones stop working);
    --register adds it to the repo with \`gh api\`
  factory delete <factory>   the factory, its events and its files

Cloud sessions (claude.ai/code):
  key create <name> | list | revoke <id|name>   agent keys for cloud environments (KEEP_IT_MOVING_TOKEN)
  cloud setup [--project <key>] [--key-name <name>] [--json]
    creates the project's agent key and prints its cloud environment's network
    access, environment variables and setup script, ready to paste

Setup:
  skill install [--agents claude,codex,cursor | --all] [--force] [--hooks | --no-hooks]
    copy kim's skills (interviewer, live-review) to ~/.agents/skills and link them into each agent's
    skills folder; asks which agents in a terminal, and remembers the choice.
    --all means every agent found on this machine. It never replaces a link
    or folder it didn't make unless --force. For Claude Code and Codex it
    also installs the hooks, and every run keeps them current, unless
    --no-hooks or \`kim hooks uninstall\` opted out
  skill agents      the agents it can link into, their ids and skills folders
  skill uninstall   remove the links and copy skill install made
  skill refresh     bring the skill copy and hooks up to date (every run does this)
  hooks install [--agents claude,codex] | uninstall | status
    agent hooks that bring answers into the agent's context while it works:
    Claude Code's settings.json (CLAUDE_CONFIG_DIR) and Codex's hooks.json
    (CODEX_HOME) run \`kim hook <event>\`; only those entries are ever changed.
    uninstall opts out, so runs stop reinstalling them; install opts back in
  hook session-start|user-prompt-submit|post-tool-use   what the hooks run
  update   reinstall kim from this site, then refresh the skill. kim does this
    itself in the background when it finds a newer build (checked every six
    hours), unless KEEP_IT_MOVING_NO_AUTO_UPDATE=1 or it is a development link

KEEP_IT_MOVING_URL points at another deployment, such as wrangler dev.
`,
  );
}

main(process.argv.slice(2)).catch((error: unknown) => {
  process.stderr.write(
    `${JSON.stringify({
      error: error instanceof Error ? error.message : String(error),
      ...(error instanceof ApiError || error instanceof DesignCheckError
        ? error.details
        : {}),
    })}\n`,
  );
  process.exitCode = 1;
});
