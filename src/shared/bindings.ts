import { choicesFor, parseAnswer } from "./answers.js";
import type { QuestionView } from "./schema.js";

/**
 * A named value inside an html artifact that an answer can set, written
 * with a sigil for its kind:
 * - `--accent`: a CSS custom property, set on :root
 * - `@nav`: the `data-kim-nav` attribute on the root element, for CSS
 *   such as `[data-kim-nav="top"] .sidebar { display: none }`
 * - `#headline`: the text of every `data-kim-text="headline"` element
 */
export type Control = string;
/** Control → value, such as `{ "--font-display": "Fraunces, serif" }`. */
export type ControlValues = Record<Control, string>;
export type ControlKind = "variable" | "attribute" | "text";

export const CONTROL_PATTERN = /^(--[A-Za-z_][\w-]*|@[a-z][a-z0-9-]*|#[\w-]+)$/;
/** CSS units a number binding may append, or none. */
export const UNIT_PATTERN = /^(%|[a-z]{1,5})?$/;

export function controlKind(control: Control): ControlKind {
  if (control.startsWith("--")) return "variable";
  if (control.startsWith("@")) return "attribute";
  return "text";
}

/** The attribute an `@name` control sets. */
export const attributeName = (control: Control) =>
  `data-kim-${control.slice(1)}`;

const escapeRegExp = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Whether the artifact names a control, so an answer to it shows: a
 * variable it defines or reads with var(), an attribute its markup or CSS
 * mentions, or an element marked as the text slot.
 */
export function declaresControl(html: string, control: Control): boolean {
  const name = escapeRegExp(control.slice(control.startsWith("--") ? 2 : 1));
  switch (controlKind(control)) {
    case "variable":
      return new RegExp(`--${name}\\s*:|var\\(\\s*--${name}\\s*[,)]`).test(
        html,
      );
    case "attribute":
      return new RegExp(`data-kim-${name}(?![\\w-])`).test(html);
    case "text":
      return new RegExp(
        `data-kim-text\\s*=\\s*(["']?)${name}\\1(?![\\w-])`,
      ).test(html);
  }
}

export const missingControls = (html: string, controls: Control[]) =>
  controls.filter((control) => !declaresControl(html, control));

/** The page's markup, without the text of its styles and scripts. */
const markupOf = (html: string) =>
  html.replace(/<(style|script)\b[\s\S]*?<\/\1\s*>/gi, "");

/**
 * The element other than `<html>` that carries an `@name` control's
 * attribute, as its tag name, or null. Answers set the attribute on the
 * root only, so a default written on `<body>` or a wrapper stays as it is
 * and its styles apply beside the answer's.
 */
export function misplacedAttribute(
  html: string,
  control: Control,
): string | null {
  if (controlKind(control) !== "attribute") return null;
  const name = escapeRegExp(control.slice(1));
  const carrier = new RegExp(
    `<([a-zA-Z][\\w-]*)\\b[^>]*\\sdata-kim-${name}\\s*=`,
    "g",
  );
  for (const match of markupOf(html).matchAll(carrier)) {
    const tag = match[1]!.toLowerCase();
    if (tag !== "html") return tag;
  }
  return null;
}

/**
 * Values of an `@name` control that nothing in the page answers: no
 * selector names them, and no script reads the attribute. One such value
 * is the page as it stands; two or more would look the same, so those are
 * returned.
 */
export function unansweredValues(
  html: string,
  control: Control,
  values: string[],
): string[] {
  if (controlKind(control) !== "attribute") return [];
  const name = escapeRegExp(control.slice(1));
  const camel = control
    .slice(1)
    .replace(/-([a-z0-9])/g, (_match, letter: string) => letter.toUpperCase());
  const read = new RegExp(
    `\\[\\s*data-kim-${name}\\s*\\]|["'\`]data-kim-${name}["'\`]|dataset\\.kim${camel[0]!.toUpperCase()}${escapeRegExp(camel.slice(1))}(?![\\w])`,
  );
  if (read.test(html)) return [];
  // The default on <html> names a value without answering it: with no rule
  // of its own, that value is the page as it stands.
  const rules = html.replace(/<html\b[^>]*>/i, "");
  const unanswered = [...new Set(values)].filter(
    (value) =>
      !new RegExp(
        `data-kim-${name}\\s*[~|^$*]?=\\s*["']?${escapeRegExp(value)}["']?(?![\\w-])`,
      ).test(rules),
  );
  return unanswered.length > 1 ? unanswered : [];
}

/** Options of a choice that set exactly the same values, in pairs. */
export function sameValueOptions(
  optionValues: Record<string, ControlValues>,
): Array<[string, string]> {
  const seen = new Map<string, string>();
  const pairs: Array<[string, string]> = [];
  for (const [label, values] of Object.entries(optionValues)) {
    const entries = Object.entries(values).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    if (!entries.length) continue;
    const key = JSON.stringify(entries);
    const first = seen.get(key);
    if (first === undefined) seen.set(key, label);
    else pairs.push([first, label]);
  }
  return pairs;
}

/** Every control a question's binding sets. */
export function boundControls(question: {
  optionValues: Record<string, ControlValues>;
  control: Control | null;
}): Control[] {
  const controls = new Set<Control>(
    Object.values(question.optionValues).flatMap(Object.keys),
  );
  if (question.control) controls.add(question.control);
  return [...controls];
}

export const isBound = (question: QuestionView) =>
  question.artifactId !== null && boundControls(question).length > 0;

const LEADING_NUMBER = /^\s*(-?(?:\d+\.?\d*|\.\d+))/;

/**
 * The values an answer sets in its question's artifact: the chosen options'
 * values merged in option order, a number with its unit, or the text.
 * Null when the answer sets nothing, such as a skip or a bare note.
 */
export function answerValues(
  question: QuestionView,
  text: string,
): ControlValues | null {
  if (!question.artifactId) return null;
  const choices = choicesFor(question);
  if (choices.length) {
    const { selected } = parseAnswer(
      choices,
      question.type === "multiple-choice",
      text,
    );
    const values = Object.assign(
      {},
      ...selected.map((option) => question.optionValues[option] ?? {}),
    ) as ControlValues;
    return Object.keys(values).length ? values : null;
  }
  if (!question.control) return null;
  if (question.type === "number") {
    const number = LEADING_NUMBER.exec(text)?.[1];
    return number === undefined
      ? null
      : { [question.control]: `${Number(number)}${question.unit ?? ""}` };
  }
  return text.trim() ? { [question.control]: text.trim() } : null;
}

/** What a saved answer applies; skipped and unanswered questions apply nothing. */
export function savedValues(question: QuestionView): ControlValues | null {
  return question.answer && !question.answer.skipped
    ? answerValues(question, question.answer.text)
    : null;
}

/**
 * The state of an artifact: each bound question's values in question
 * order, so a later question wins a shared control. A question in
 * `previews` contributes its unsaved values instead of its answer's.
 */
export function artifactValues(
  questions: QuestionView[],
  artifactId: string,
  previews: Record<string, ControlValues | null> = {},
): ControlValues {
  const values: ControlValues = {};
  for (const question of questions)
    if (question.artifactId === artifactId)
      Object.assign(values, previews[question.id] ?? savedValues(question));
  return values;
}

/**
 * The states a bound question can put its artifact in, to draw and
 * compare: each option of a choice by itself, or a number's two ends. A
 * text question has none worth comparing.
 */
export function questionStates(
  question: QuestionView,
): Array<{ label: string; values: ControlValues }> {
  const choices = choicesFor(question);
  if (choices.length)
    return choices.map((label) => ({
      label,
      values: question.optionValues[label] ?? {},
    }));
  if (
    question.type === "number" &&
    question.control &&
    question.min != null &&
    question.max != null
  )
    return [question.min, question.max].map((end) => ({
      label: String(end),
      values: { [question.control!]: `${end}${question.unit ?? ""}` },
    }));
  return [];
}

/**
 * What the pictures of a question's states say: states that came out the
 * same picture, which the user can't tell apart. `same` compares two
 * pictures.
 */
export function sameLookingStates<Picture>(
  states: Array<{ label: string; picture: Picture }>,
  same: (a: Picture, b: Picture) => boolean,
): string[][] {
  const groups: Array<{ picture: Picture; labels: string[] }> = [];
  for (const { label, picture } of states) {
    const group = groups.find((known) => same(known.picture, picture));
    if (group) group.labels.push(label);
    else groups.push({ picture, labels: [label] });
  }
  return groups
    .filter((group) => group.labels.length > 1)
    .map((group) => group.labels);
}

/**
 * The choice between artifacts that a bound question's artifact is one
 * option of, if any: its answers preview on that one artifact, whichever
 * the user picks there.
 */
export function splitChoice(
  questions: QuestionView[],
  question: QuestionView,
): QuestionView | null {
  if (!isBound(question)) return null;
  return (
    questions.find(
      (other) =>
        other.id !== question.id &&
        new Set(Object.values(other.optionArtifacts)).size > 1 &&
        Object.values(other.optionArtifacts).includes(question.artifactId!),
    ) ?? null
  );
}
