// Words on a screen that came from the machine, not from a person: keys, ids, raw dates and
// numbers, empty values and catch-all errors. The factory's screen checks (factory-checks.ts) run
// this over every scene's visible text, because a screen should show people's words
// (.factory/roles/builder.md). Pure, so it is tested directly (tests/machinery-text.test.ts).

export type MachineryFinding = { rule: string; text: string };

// Words that look like code but are ordinary product names.
const ALLOWED = new Set([
  "iPhone",
  "iPad",
  "iOS",
  "macOS",
  "eBay",
  "YouTube",
  "LinkedIn",
  "WhatsApp",
  "GitHub",
  "JavaScript",
  "TypeScript",
]);

const RULES: {
  rule: string;
  re: RegExp;
  keep?: (m: RegExpExecArray) => boolean;
}[] = [
  { rule: "a key in snake_case", re: /\b[a-z][a-z0-9]*_[a-z0-9_]+\b/g },
  {
    rule: "a key in camelCase",
    re: /\b[a-z]+[A-Z][a-zA-Z]*\b/g,
    keep: (m) => !ALLOWED.has(m[0]),
  },
  {
    rule: "an id",
    re: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
  },
  { rule: "an id", re: /\b[a-z]{2,6}_[0-9A-Za-z]{10,}/g },
  {
    rule: "a raw date",
    re: /\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?Z?)?\b/g,
  },
  { rule: "JSON", re: /[{[]\s*"[^"\n]{1,40}"\s*:/g },
  {
    rule: "an empty value",
    re: /\b(?:undefined|NaN|null)\b|\[object Object\]/g,
  },
  {
    rule: "minutes that read better as hours or days",
    re: /\b(\d{3,})\s*(?:min|mins|minutes)\b/gi,
    keep: (m) => Number(m[1]) >= 120 && Number(m[1]) % 60 === 0,
  },
  {
    rule: "a weekday as a number",
    re: /\b(?:weekday|day of (?:the )?week)\s*[:=]?\s*[0-6]\b/gi,
  },
  {
    rule: "a field name with a technical suffix",
    re: /\((?:name|id|key|code|ref)\)/gi,
  },
  { rule: "a placeholder name", re: /\((?:untitled|no name|unnamed)\)/gi },
  {
    rule: "a catch-all error",
    re: /something went wrong|an error occurred|unknown error/gi,
  },
];

export function machineryText(text: string): MachineryFinding[] {
  const found: MachineryFinding[] = [];
  const seen = new Set<string>();
  for (const { rule, re, keep } of RULES) {
    for (const m of text.matchAll(re)) {
      if (keep && !keep(m)) continue;
      const key = `${rule}:${m[0]}`;
      if (seen.has(key)) continue;
      seen.add(key);
      found.push({ rule, text: m[0] });
    }
  }
  return found;
}
