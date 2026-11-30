import { z } from "zod";
import { literalLineBreaks } from "./text.js";

export { literalLineBreaks };
import { CONTROL_PATTERN, UNIT_PATTERN } from "./bindings.js";
import { isPublicKey, isSealed, type PublicKey } from "./crypto.js";
import { isLiveUrl, LIVE_URL_HINT } from "./live.js";

export const questionTypes = [
  "text",
  "single-choice",
  "multiple-choice",
  "yes-no",
  "number",
] as const;
export const QuestionTypeSchema = z.enum(questionTypes);
export type QuestionType = z.infer<typeof QuestionTypeSchema>;

export const SessionInputSchema = z.object({
  title: z.string().trim().min(1).max(200).default("Untitled interview"),
  /**
   * Whether the workspace column starts open. Closed by default, since the
   * user may follow the plan elsewhere, such as a Markdown file or a design.
   */
  stageVisible: z.boolean().default(false),
  /** Where the interview runs; the CLI detects it from git and the environment. */
  origin: z
    .object({
      /** Normalized git remote, e.g. github.com/owner/repo, or local/<folder>. */
      projectKey: z.string().trim().min(1).max(300).optional(),
      /** Name for a project this key creates. */
      projectName: z.string().trim().min(1).max(100).optional(),
      /** An existing project's name or key, chosen by the agent; wins over projectKey. */
      project: z.string().trim().min(1).max(300).optional(),
      branch: z.string().trim().min(1).max(300).optional(),
      worktree: z.string().trim().min(1).max(300).optional(),
      agent: z.string().trim().min(1).max(100).optional(),
      agentSession: z.string().trim().min(1).max(200).optional(),
      location: z.enum(["local", "cloud"]).optional(),
    })
    .default({}),
});

const ControlSchema = z
  .string()
  .trim()
  .regex(
    CONTROL_PATTERN,
    "a control is --variable, @attribute or #text-slot, e.g. --accent, @nav, #headline",
  );

const DefaultValueSchema = z.union([
  z.string().trim().min(1).max(10_000),
  z.number().finite().transform(String),
  z.boolean().transform((value) => (value ? "Yes" : "No")),
]);

const questionFields = {
  type: QuestionTypeSchema,
  prompt: z.string().trim().min(1).max(10_000).transform(literalLineBreaks),
  recommendation: z
    .string()
    .max(20_000)
    .transform(literalLineBreaks)
    .nullable(),
  /** The recommended answer: one option (or several for multiple-choice), a number, or suggested text. */
  default: z
    .union([DefaultValueSchema, z.array(DefaultValueSchema).min(1).max(100)])
    .transform((value) => (Array.isArray(value) ? value : [value]))
    .nullable(),
  options: z.array(z.string().trim().min(1).max(1_000)).max(100),
  /** The workspace artifact this question is about; focusing the question shows it. */
  artifactId: z.string().uuid().nullable(),
  /** Option label → artifact id, for choices between visuals such as mockups. */
  optionArtifacts: z.record(z.string(), z.string().uuid()),
  /**
   * Option label → the controls it sets inside the html artifact named by
   * artifactId, such as `{ "Serif": { "--font-display": "Fraunces" } }`.
   */
  optionValues: z.record(
    z.string(),
    z.record(ControlSchema, z.string().trim().min(1).max(500)),
  ),
  /** The one control a number (a CSS variable) or text (a text slot) answer sets. */
  control: ControlSchema.nullable(),
  /** Appended to a number answer, e.g. px. */
  unit: z
    .string()
    .trim()
    .regex(UNIT_PATTERN, "unit must be a CSS unit such as px, rem or %")
    .nullable(),
  min: z.number().finite().nullable(),
  max: z.number().finite().nullable(),
  step: z.number().finite().positive().nullable(),
  position: z.number().int().nonnegative(),
};

export const QuestionInputSchema = z
  .object(questionFields)
  .partial()
  .extend({
    type: questionFields.type.default("text"),
    prompt: questionFields.prompt,
    options: questionFields.options.default([]),
  });
export type QuestionInput = z.input<typeof QuestionInputSchema>;

// Built from the raw fields so omitted keys stay undefined rather than taking creation defaults.
export const QuestionPatchSchema = z.object(questionFields).partial().extend({
  id: z.string().uuid().optional(),
});

export const artifactKinds = [
  "plan",
  "document",
  "diagram",
  "mockup",
  "design",
  "tokens",
  // A running app, framed from its dev server through `kim review serve`.
  "live",
] as const;
export type ArtifactKind = (typeof artifactKinds)[number];

/**
 * Content can be a whole HTML mockup. A Durable Object's SQLite row holds
 * at most 2 MB, so content and source together must stay under that, in
 * UTF-8 bytes; the store checks the pair.
 */
export const ARTIFACT_MAX_BYTES = 1_900_000;

export { designTypes, type DesignType } from "./designs.js";
import { designTypes, type DesignType } from "./designs.js";

/**
 * Where an artifact came from in the repo: its path under .kim/, the
 * commit it was copied at, and its content then, which the workspace
 * compares it with.
 */
export const RepoOriginSchema = z.object({
  path: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .refine(
      (path) => !path.startsWith("/") && !path.split("/").includes(".."),
      {
        message: "path must be relative to the repo, inside it",
      },
    ),
  baseCommit: z.string().trim().max(100).nullable().default(null),
  baseContent: z.string().max(ARTIFACT_MAX_BYTES).nullable().default(null),
  /** Encrypted interviews: the base's keyed hash, compared with the content's. */
  baseTag: z
    .string()
    .regex(/^[A-Za-z0-9_-]{43}$/)
    .optional(),
});
export type RepoOrigin = z.output<typeof RepoOriginSchema>;

const artifactFields = {
  title: z.string().trim().min(1).max(200),
  content: z.string().max(ARTIFACT_MAX_BYTES),
  /** A summary of what the artifact shows, e.g. a mockup's layout. */
  description: z.string().trim().max(5_000).nullable(),
  /** What a rendered artifact was built from; kim no longer sets it. */
  source: z.string().max(ARTIFACT_MAX_BYTES).nullable(),
  /** Put the artifact on screen as part of this change. */
  show: z.boolean(),
  /** A design's type; required for a design, refused for anything else. */
  designType: z.enum(designTypes).nullable(),
  /** The repo file it was pulled from; null for one made in the interview. */
  repo: RepoOriginSchema.nullable(),
  /**
   * Write it to the repo when the interview stops. The agent decides; the
   * workspace shows it as a badge.
   */
  keep: z.boolean(),
};

export const ArtifactInputSchema = z
  .object(artifactFields)
  .partial()
  .extend({
    kind: z.enum(artifactKinds),
    title: artifactFields.title,
    content: artifactFields.content,
    show: artifactFields.show.default(false),
  })
  .refine((input) => (input.kind === "design") === Boolean(input.designType), {
    message: "A design needs designType, and only a design has one",
    path: ["designType"],
  })
  .refine((input) => input.kind !== "live" || isLiveUrl(input.content), {
    message: LIVE_URL_HINT,
    path: ["content"],
  });
export const ArtifactPatchSchema = z
  .object(artifactFields)
  .omit({ designType: true })
  .partial();

export const AnswerInputSchema = z
  .object({
    answer: z.string().max(100_000).default(""),
    skipped: z.boolean().default(false),
  })
  .refine((value) => value.skipped || value.answer.trim().length > 0, {
    message: "An answer is required unless the question is skipped",
    path: ["answer"],
  });

const coordinate = z.number().finite().min(-1_000_000).max(1_000_000);
const fraction = z.number().finite().min(0).max(1);

/**
 * A comment pinned to a point on an artifact: the element under it, as
 * the artifact's own script described it, and where it is, in the
 * document's pixels at the width it was shown at.
 */
export const PinInputSchema = z.object({
  artifactId: z.string().uuid(),
  /** The element's data-name, else a short description such as `button "Pay"`. */
  element: z.string().trim().min(1).max(300),
  /** A CSS selector that finds the element again, when it has no data-name. */
  selector: z.string().trim().min(1).max(1_000).nullable().default(null),
  x: coordinate,
  y: coordinate,
  /** Where in the element's box the pin sits, so it follows the element. */
  fx: fraction,
  fy: fraction,
  /** The document's width when the pin was placed. */
  width: z.number().finite().positive().max(10_000),
  // A pin on a running app (a live frame) says more, since the page changes:
  /** The page's path, query and hash, as the app routes them. */
  route: z.string().trim().min(1).max(2_000).nullable().optional(),
  /** The React components it is in, innermost first (`PayButton < Checkout`). */
  component: z.string().trim().min(1).max(300).nullable().optional(),
  /** Where in the source the element is written, `src/Pay.tsx:42`, when the dev build says. */
  source: z.string().trim().min(1).max(1_000).nullable().optional(),
  /** The screenshot `kim review serve` took when the pin was placed, on the agent's machine. */
  shot: z
    .string()
    .regex(/^[a-z0-9]{16,40}$/)
    .nullable()
    .optional(),
});
export type PinInput = z.input<typeof PinInputSchema>;
/**
 * Where a pinned comment is in the review loop: the agent marks it seen
 * when it picks it up and fixed when the change is in; only the user
 * closes it, or reopens it.
 */
export const pinStates = ["open", "seen", "fixed", "closed"] as const;
export type PinState = (typeof pinStates)[number];
/** Who may move a pin to each state. */
export const PIN_STATES_BY: Record<"agent" | "user", readonly PinState[]> = {
  agent: ["seen", "fixed"],
  user: ["open", "closed"],
};
export const PinStateInputSchema = z.object({ state: z.enum(pinStates) });

/** A pin as stored: numbered in the order pins were sent. */
export type PinView = z.output<typeof PinInputSchema> & {
  n: number;
  /** Open until the agent or the user moves it on. */
  state?: PinState;
};

/** Where the user put an artifact's frame on the canvas. */
export const FramePositionSchema = z.object({ x: coordinate, y: coordinate });
export type FramePosition = z.output<typeof FramePositionSchema>;

/** A message in an interview's chat: a clarification, or a direction for the agent. */
export const ChatInputSchema = z.object({
  text: z.string().trim().min(1).max(20_000),
  /** The user's message is about this question. */
  questionId: z.string().uuid().nullable().optional(),
  /** The user's message is about this spot on an artifact. */
  pin: PinInputSchema.nullable().optional(),
  /** The agent's reply answers this message. */
  replyTo: z.string().uuid().nullable().optional(),
});

export type ChatAuthor = "user" | "agent";
/** One message in an interview's single chat thread. */
export interface ChatMessageView {
  id: string;
  author: ChatAuthor;
  /** Markdown. */
  text: string;
  questionId: string | null;
  replyTo: string | null;
  /** A user's message reached the agent, as an answer does. */
  delivered: boolean;
  /** When it reached the agent ("read"); null until then. */
  deliveredAt: string | null;
  createdAt: string;
  /** The assignee who wrote it; null for the owner and the agent. */
  authorEmail: string | null;
  /** A user's comment on a spot in an artifact. */
  pin: PinView | null;
}

export type SessionStatus = "active" | "stopped";
export interface AnswerView {
  text: string;
  skipped: boolean;
  revision: number;
  delivered: boolean;
  /** When this revision reached the agent ("read"); null until then. */
  deliveredAt: string | null;
  updatedAt: string;
  /** The assignee who answered; null when the owner did. */
  answeredBy: string | null;
}
export interface QuestionView {
  id: string;
  type: QuestionType;
  prompt: string;
  recommendation: string | null;
  /** Recommended answer values; several only for multiple-choice. */
  default: string[] | null;
  options: string[];
  min: number | null;
  max: number | null;
  step: number | null;
  position: number;
  artifactId: string | null;
  optionArtifacts: Record<string, string>;
  /** Option label → control values it sets in the artifact (see bindings.ts). */
  optionValues: Record<string, Record<string, string>>;
  control: string | null;
  unit: string | null;
  answer: AnswerView | null;
}
/**
 * A plan, document, diagram (HTML or SVG), or HTML mockup shown
 * beside the questions. Agent-facing responses omit `content`.
 */
export interface ArtifactView {
  id: string;
  kind: ArtifactKind;
  title: string;
  /** How the stage renders it; html is served from its own sandboxed URL. */
  format: ArtifactFormat;
  /** Omitted for agents, who wrote it, and for html, which loads by URL. */
  content?: string;
  size: number;
  description: string | null;
  /** Omitted for agents. */
  source?: string | null;
  revision: number;
  updatedAt: string;
  /** Agent responses to an edit: bound questions whose controls it no longer declares. */
  warnings?: string[];
  /** A design's type. */
  designType?: DesignType;
  /** The repo file it came from, without its old content. */
  repo?: RepoView;
  /** It is written to the repo when the interview stops. */
  keep: boolean;
  /**
   * A mockup using the design system: the revision of the tokens it is
   * drawn with, so its frame reloads when they change.
   */
  tokensRevision?: number;
}
/** Where an artifact came from, as views show it. */
export interface RepoView {
  path: string;
  baseCommit: string | null;
  /** It was pulled from the repo, rather than made here to be written there. */
  pulled: boolean;
  /** It differs from the repo copy it was pulled from. */
  changed: boolean;
}
export const artifactFormats = [
  "markdown",
  "html",
  "svg",
  "text",
  // A page on this machine's dev server, framed by its URL (the content).
  "live",
] as const;
export type ArtifactFormat = (typeof artifactFormats)[number];
export type StageSource = "agent" | "user";
/** A codebase interviews belong to, with a colour that stays the same everywhere. */
export interface ProjectView {
  id: string;
  key: string;
  name: string;
  color: string;
}
/** Where an interview is running: the worktree and the agent session that started it. */
export interface OriginView {
  branch: string | null;
  worktree: string | null;
  agent: string | null;
  agentSession: string | null;
  location: "local" | "cloud" | null;
}
/** One interview in the switcher and on the home page. */
export interface SessionSummary {
  id: string;
  token: string;
  /** The interview key's id when it is end-to-end encrypted; null when not. */
  kid: string | null;
  /** An encrypted interview's grants, by the fingerprint each is wrapped to. */
  grants?: string[];
  title: string;
  status: SessionStatus;
  project: ProjectView | null;
  origin: OriginView;
  answered: number;
  total: number;
  /** Unanswered questions in an active interview: they wait on the user. */
  open: number;
  /** Who the interview is assigned to answer it; its open questions wait on them. */
  assignee: string | null;
  lastActivity: string;
  /** The agent's latest chat message, for the reply notification. */
  lastReply: { text: string; at: string } | null;
  /** The latest chat message is the user's (or assignee's): the agent owes a reply. */
  awaitingReply: boolean;
}
export interface SessionView {
  id: string;
  title: string;
  token: string;
  /** The interview key's id when it is end-to-end encrypted; null when not. */
  kid: string | null;
  /** An encrypted interview: whose keys hold a grant, by fingerprint. */
  grants?: string[];
  /** An encrypted interview: whether the assignee's key holds a grant yet. */
  assigneeKey?: boolean;
  status: SessionStatus;
  url: string;
  createdAt: string;
  updatedAt: string;
  focusedQuestionId: string | null;
  /** Every question in the focused group; the first is focusedQuestionId. */
  focusedQuestionIds: string[];
  questions: QuestionView[];
  /** The plan first, then other artifacts in the order they were added. */
  artifacts: ArtifactView[];
  /** The artifact someone put on screen; null means the default (see shownArtifact). */
  stage: { artifactId: string; source: StageSource } | null;
  /** Artifact id → where the user put its frame on the canvas; the rest lay themselves out. */
  positions: Record<string, FramePosition>;
  /** Whether the workspace column is open, and who last opened or closed it. */
  stageVisible: boolean;
  stageVisibilitySource: StageSource | null;
  project: ProjectView | null;
  origin: OriginView;
  /** The chat with the agent, oldest first. */
  chat: ChatMessageView[];
  /** Browser views only: whether an agent is waiting on this interview now. */
  agentWatching?: boolean;
  /**
   * Browser views only: when an agent's hook last asked for answers, which
   * shows it connected for a while (AGENT_PRESENT_MS) even between waits.
   */
  agentSeenAt?: string | null;
  /** Someone else answers this interview: the owner sends them the link. */
  assignee: string | null;
  /** The owner's name (or email) as the assignee sees it. */
  assignedBy: string | null;
  /** Browser views only: the viewer is the assignee, not the owner. */
  respondent?: boolean;
  /** The assignee's views only: their agent's drafts, by question id. */
  drafts?: Record<string, DraftView>;
}
/**
 * An answer the assignee's agent suggested, waiting for the assignee to
 * send it. Kept apart from answers: the owner and their agent never see it.
 */
export interface DraftView {
  text: string;
  skipped: boolean;
  /** The signed-in email whose agent wrote it: the assignee or a linked account. */
  draftedBy: string;
  updatedAt: string;
  /** The revision of the question's artifact when it was written. */
  artifactRevision: number | null;
}
export interface InterviewEvent {
  id: number;
  sessionId: string;
  type: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

const matchOption = (options: string[], value: string) =>
  options.find(
    (option) => option.trim().toLowerCase() === value.trim().toLowerCase(),
  );

/** Checks a default against its question's type and options, returning canonical option spellings. */
export function normalizeDefault(
  type: QuestionType,
  options: string[],
  values: string[] | null,
): string[] | null {
  if (!values) return null;
  if (type !== "multiple-choice" && values.length !== 1)
    throw new Error(`A ${type} question takes exactly one default value`);
  if (type === "text" || type === "number") return values;
  const choices = type === "yes-no" ? ["Yes", "No"] : options;
  const normalized = values.map((value) => {
    const match = matchOption(choices, value);
    if (!match)
      throw new Error(
        `Default "${value}" is not one of the options: ${choices.join(", ")}`,
      );
    return match;
  });
  return choices.filter((choice) => normalized.includes(choice));
}

/** A hook that asked this recently shows the agent connected. */
export const AGENT_PRESENT_MS = 5 * 60_000;

/** Whether the interview's page shows its agent connected. */
export const agentConnected = (
  session: Pick<SessionView, "agentWatching" | "agentSeenAt">,
  now = Date.now(),
): boolean =>
  Boolean(session.agentWatching) ||
  (session.agentSeenAt != null &&
    now - Date.parse(session.agentSeenAt) < AGENT_PRESENT_MS);

// ------------------------------------------------------------ encryption

/**
 * The longest envelope a field of `max` characters can seal to: up to 3
 * UTF-8 bytes a character, a flag byte, IV and tag, in base64url, and the
 * `kim1.<kid>.` prefix.
 */
export const sealedMax = (max: number) =>
  Math.ceil(((max * 3 + 1 + 12 + 16) * 4) / 3) + 17;

const ENCRYPT_HINT =
  "must be encrypted in this interview; update kim (`kim update`) and try again";

/** A field sealed under the interview's key (see crypto.ts). */
export const sealedText = (max: number) =>
  z
    .string()
    .max(sealedMax(max))
    .refine((value) => isSealed(value), ENCRYPT_HINT);

const sealedQuestionFields = {
  ...questionFields,
  prompt: sealedText(10_000),
  recommendation: sealedText(20_000).nullable(),
  default: z.array(sealedText(10_000)).min(1).max(100).nullable(),
  options: z.array(sealedText(1_000)).max(100),
  optionArtifacts: z.record(sealedText(1_000), z.string().uuid()),
  optionValues: z.record(
    sealedText(1_000),
    z.record(ControlSchema, sealedText(500)),
  ),
};

/** A question in an encrypted interview: its words sealed, its shape plain. */
export const SealedQuestionInputSchema = z
  .object(sealedQuestionFields)
  .partial()
  .extend({
    type: questionFields.type.default("text"),
    prompt: sealedQuestionFields.prompt,
    options: sealedQuestionFields.options.default([]),
  });
export const SealedQuestionPatchSchema = z
  .object(sealedQuestionFields)
  .partial()
  .extend({ id: z.string().uuid().optional() });

/** Content may compress below its own size; this bounds what one row takes. */
const sealedContent = z
  .string()
  .max(ARTIFACT_MAX_BYTES)
  .refine((value) => isSealed(value), ENCRYPT_HINT);

/** A keyed hash of sealed content, so equal content can be told apart from changed. */
const ContentTagSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

const sealedArtifactFields = {
  /** The client says how it renders: the service can't read it to tell. */
  format: z.enum(artifactFormats),
  title: sealedText(200),
  content: sealedContent,
  description: sealedText(5_000).nullable(),
  source: sealedContent.nullable(),
  show: z.boolean(),
  designType: z.enum(designTypes).nullable(),
  repo: z
    .object({
      path: sealedText(500),
      baseCommit: z.string().trim().max(100).nullable().default(null),
      baseContent: sealedContent.nullable().default(null),
      baseTag: ContentTagSchema.optional(),
    })
    .nullable(),
  keep: z.boolean(),
  /** The content's keyed hash, for comparing with the repo copy's. */
  contentTag: ContentTagSchema,
};
export const SealedArtifactInputSchema = z
  .object(sealedArtifactFields)
  .partial()
  .extend({
    kind: z.enum(artifactKinds),
    format: sealedArtifactFields.format,
    title: sealedArtifactFields.title,
    content: sealedArtifactFields.content,
    show: sealedArtifactFields.show.default(false),
  })
  .refine((input) => (input.kind === "design") === Boolean(input.designType), {
    message: "A design needs designType, and only a design has one",
    path: ["designType"],
  });
export const SealedArtifactPatchSchema = z
  .object(sealedArtifactFields)
  .omit({ designType: true })
  .partial();

export const SealedAnswerInputSchema = z
  .object({
    answer: z.union([z.literal(""), sealedText(100_000)]).default(""),
    skipped: z.boolean().default(false),
  })
  .refine((value) => value.skipped || value.answer !== "", {
    message: "An answer is required unless the question is skipped",
    path: ["answer"],
  });

export const SealedChatInputSchema = ChatInputSchema.extend({
  text: sealedText(20_000),
  pin: PinInputSchema.extend({
    element: sealedText(300),
    selector: sealedText(1_000).nullable().default(null),
    route: sealedText(2_000).nullable().optional(),
    component: sealedText(300).nullable().optional(),
    source: sealedText(1_000).nullable().optional(),
  })
    .nullable()
    .optional(),
});

/** An interview key wrapped to one member's public key. */
export const GrantSchema = z.object({
  /** The fingerprint of the public key it is wrapped to. */
  fp: z.string().regex(/^[A-Za-z0-9_-]{16}$/),
  wrapped: z
    .string()
    .regex(/^w1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/)
    .max(400),
  /** Whose key: the owner's (or an account linked to it), or the assignee's. */
  role: z.enum(["owner", "assignee"]).default("owner"),
});
export type Grant = z.output<typeof GrantSchema>;

export const KidSchema = z.string().regex(/^[A-Za-z0-9_-]{11}$/);

export const SealedSessionInputSchema = SessionInputSchema.extend({
  title: sealedText(200),
  origin: SessionInputSchema.shape.origin
    .unwrap()
    .extend({
      branch: sealedText(300).optional(),
      worktree: sealedText(300).optional(),
      agentSession: sealedText(200).optional(),
    })
    .default({}),
  encryption: z.object({
    kid: KidSchema,
    grants: z.array(GrantSchema).min(1).max(20),
  }),
});

export const PublicKeySchema = z.custom<PublicKey>(isPublicKey, {
  message: "Not a P-256 public key",
});

export const UnlockSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
  method: z.enum(["passkey", "recovery"]),
  credentialId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{8,1400}$/)
    .optional(),
  salt: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  wrapped: z.string().regex(/^[A-Za-z0-9_-]{100,400}$/),
  label: z.string().trim().max(100).optional(),
});

/** Setting up encryption: the public key, and how devices unlock the private key. */
export const AccountKeyInputSchema = z.object({
  publicKey: PublicKeySchema,
  unlocks: z.array(UnlockSchema).min(1).max(20),
});
