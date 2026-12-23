import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  addCorrection,
  comparedState,
  comparisonRefusal,
  designList,
  entries,
  parseRules,
  saveComparison,
  setCorrection,
} from "../src/compared.js";
import { saveWordsCheck } from "../src/wording.js";

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0))
    rmSync(folder, { recursive: true, force: true });
});
const temporary = () => {
  const folder = mkdtempSync(join(tmpdir(), "kim-compared-"));
  folders.push(folder);
  return folder;
};

const MOCKUP = "mockups/gym/goal.html";
const RULES = `# Rules

## 1. Never lose a correction

Put it on the list.

## 2. Draw the whole job

Start empty.

## Taste

Icons.
`;
const CORRECTION = {
  given: "2026-12-22 13:10",
  product: "gym",
  wrong: "Consent was a tick box",
  lesson: "Ask for consent with Yes and No, neither chosen",
  status: "open" as const,
};
const git = (cwd: string, ...args: string[]) =>
  execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
const write = (root: string, path: string, text: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
const commit = (root: string, message = "x") => {
  git(root, "add", "-A");
  git(root, "commit", "-qm", message);
};

function project(withList = true) {
  const root = temporary();
  git(root, "init", "-q", "-b", "main");
  write(root, `.kim/${MOCKUP}`, "<title>Goal</title><button>Add</button>");
  if (withList) {
    write(root, ".kim/design-rules/rules.md", RULES);
    write(
      root,
      ".kim/design-rules/corrections/consent.json",
      JSON.stringify(CORRECTION),
    );
  }
  return root;
}
const listOf = (root: string) => {
  const { list } = designList(root);
  if (!list) throw new Error("no list");
  return list;
};
const ANSWERS = {
  "rule-1": { met: "Compared with the one correction on the list so far" },
  "rule-2": { met: "Starts with no goal and ends on the saved goal" },
  consent: { "not for this": "This page never asks anyone for consent" },
};

describe("a mockup's comparison", { timeout: 30_000 }, () => {
  it("asks for every rule and correction, and holds the mockup until each has an answer", () => {
    const root = project();
    const list = listOf(root);
    expect(entries(list).map((entry) => entry.key)).toEqual([
      "rule-1",
      "rule-2",
      "consent",
    ]);
    expect(comparedState(root, MOCKUP, list).state).toBe("never");
    expect(comparisonRefusal(root, MOCKUP)).toContain("(3 entries)");
    const { consent, ...rest } = ANSWERS;
    expect(() => saveComparison(root, MOCKUP, list, rest)).toThrow(
      "1 still needs an answer: consent",
    );
    expect(saveComparison(root, MOCKUP, list, { ...rest, consent }).state).toBe(
      "compared",
    );
    expect(comparisonRefusal(root, MOCKUP)).toBeNull();
  });

  it("refuses a bare yes, one answer for everything, and the entry said back", () => {
    const root = project();
    const list = listOf(root);
    const all = (how: string) =>
      Object.fromEntries(
        Object.keys(ANSWERS).map((key) => [key, { met: how }]),
      );
    expect(() => saveComparison(root, MOCKUP, list, all("yes"))).toThrow(
      "doesn't say how the mockup meets it",
    );
    expect(() =>
      saveComparison(
        root,
        MOCKUP,
        list,
        all("The mockup meets this one in full"),
      ),
    ).toThrow("one answer given for all of them");
    // Naming the entry makes an answer no more its own.
    expect(() =>
      saveComparison(
        root,
        MOCKUP,
        list,
        Object.fromEntries(
          Object.keys(ANSWERS).map((key) => [
            key,
            { met: `Yes the mockup meets ${key.replace("-", " ")}` },
          ]),
        ),
      ),
    ).toThrow("one answer given for all of them");
    expect(() =>
      saveComparison(root, MOCKUP, list, {
        ...ANSWERS,
        consent: { met: `Yes it meets this: ${CORRECTION.lesson}` },
        "rule-2": {
          met: "Yes it meets this: draw the whole job",
        },
      }),
    ).toThrow("one answer given for all of them");
    expect(() =>
      saveComparison(root, MOCKUP, list, {
        ...ANSWERS,
        consent: { "not for this": "Does not apply to this mockup" },
      }),
    ).toThrow("doesn't say why it doesn't apply");
    expect(() =>
      saveComparison(root, MOCKUP, list, {
        ...ANSWERS,
        consent: { met: CORRECTION.lesson },
      }),
    ).toThrow("the entry itself");
    expect(() =>
      saveComparison(root, MOCKUP, list, { ...ANSWERS, "rule-1": true }),
    ).toThrow("Answers are");
    expect(() =>
      saveComparison(root, MOCKUP, list, { ...ANSWERS, nothing: { met: "x" } }),
    ).toThrow("Not on the list: nothing");
    expect(existsSync(join(root, ".kim/compared"))).toBe(false);
  });

  it("goes stale on an edit: compared again in full, or carried over with a reason", () => {
    const root = project();
    const list = listOf(root);
    expect(() =>
      saveComparison(root, MOCKUP, list, undefined, "only a margin moved"),
    ).toThrow("never compared");
    saveComparison(root, MOCKUP, list, ANSWERS);
    write(root, `.kim/${MOCKUP}`, "<title>Goal</title><button>New</button>");
    expect(comparedState(root, MOCKUP, list)).toMatchObject({
      state: "changed",
      missing: [{ key: "rule-1" }, { key: "rule-2" }, { key: "consent" }],
    });
    expect(comparisonRefusal(root, MOCKUP)).toContain("--unchanged");
    expect(() =>
      saveComparison(root, MOCKUP, list, { "rule-1": ANSWERS["rule-1"] }),
    ).toThrow("2 still need an answer");
    expect(
      saveComparison(root, MOCKUP, list, undefined, "only a margin moved")
        .state,
    ).toBe("compared");
    const { checks } = JSON.parse(
      readFileSync(join(root, ".kim/compared/gym/goal.json"), "utf8"),
    );
    expect(
      checks.map((each: { unchanged?: string }) => each.unchanged),
    ).toEqual([undefined, "only a margin moved"]);
  });

  it("asks only for a correction added later, or one reworded, and not for a change of status", () => {
    const root = project();
    saveComparison(root, MOCKUP, listOf(root), ANSWERS);
    const id = addCorrection(root, {
      ...CORRECTION,
      lesson: "First name and last name are two boxes",
    });
    const list = listOf(root);
    const now = comparedState(root, MOCKUP, list);
    expect(now.state).toBe("new entries");
    expect(now.missing.map((entry) => entry.key)).toEqual([id]);
    expect(comparisonRefusal(root, MOCKUP)).toContain("1 entry was added");
    // An unchanged edit carries the old answers, and still asks for the new one.
    write(root, `.kim/${MOCKUP}`, "<title>Goal</title><b>Add</b>");
    expect(
      saveComparison(root, MOCKUP, list, undefined, "a bold label only")
        .missing,
    ).toHaveLength(1);
    expect(
      saveComparison(root, MOCKUP, list, {
        [id]: { departs: "The list this came from has only one name" },
      }),
    ).toMatchObject({ state: "compared", departs: [{ key: id }] });
    setCorrection(root, id, { status: "done", where: "the goal page" });
    expect(comparedState(root, MOCKUP, listOf(root)).state).toBe("compared");
    setCorrection(root, "consent", { lesson: "Ask for consent out loud" });
    expect(
      comparedState(root, MOCKUP, listOf(root)).missing.map((each) => each.key),
    ).toEqual(["consent"]);
  });

  it("leaves out one that another check covers, and reads only numbered rules", () => {
    const root = project();
    write(
      root,
      ".kim/design-rules/corrections/words.json",
      JSON.stringify({ ...CORRECTION, coveredBy: "kim words" }),
    );
    expect(entries(listOf(root))).toHaveLength(3);
    expect(parseRules(RULES).map((rule) => rule.ask)).toEqual([
      "Never lose a correction",
      "Draw the whole job",
    ]);
  });

  it("asks nothing of a project with no list, and holds when the list can't be read", () => {
    const without = project(false);
    expect(designList(without)).toEqual({ list: null });
    expect(comparisonRefusal(without, MOCKUP)).toBeNull();
    const broken = project();
    write(broken, ".kim/design-rules/corrections/bad.json", "{");
    expect(comparisonRefusal(broken, MOCKUP)).toMatch(
      /held back.*can't be read \(in this checkout: corrections\/bad\.json isn't JSON\)/,
    );
  });
});

describe("the list a branch is held to", { timeout: 30_000 }, () => {
  /** A repo whose default branch gained the list after `old` was cut. */
  function clones() {
    const origin = project(false);
    commit(origin);
    const old = temporary();
    git(tmpdir(), "clone", "-q", origin, old);
    git(old, "checkout", "-q", "-b", "old");
    write(origin, ".kim/design-rules/rules.md", RULES);
    write(
      origin,
      ".kim/design-rules/corrections/consent.json",
      JSON.stringify(CORRECTION),
    );
    commit(origin);
    return { origin, old };
  }

  it("is the default branch's as it is now, for a branch cut before it existed", () => {
    const { origin, old } = clones();
    expect(existsSync(join(old, ".kim/design-rules"))).toBe(false);
    expect(entries(listOf(old))).toHaveLength(3);
    // One merged since is fetched, not missed.
    write(
      origin,
      ".kim/design-rules/corrections/names.json",
      JSON.stringify({ ...CORRECTION, lesson: "Two boxes for a name" }),
    );
    commit(origin);
    expect(entries(listOf(old)).map((entry) => entry.key)).toContain("names");
    // And it can be compared there, in a file of its own.
    saveComparison(old, MOCKUP, listOf(old), {
      ...ANSWERS,
      names: { "not for this": "There is no person's name on this page" },
    });
    expect(comparisonRefusal(old, MOCKUP)).toBeNull();
  });

  it("is found from a clone of one branch, and under the default branch's new name", () => {
    const { origin, old } = clones();
    git(old, "push", "-q", "origin", "old");
    const one = temporary();
    git(tmpdir(), "clone", "-q", "--single-branch", "-b", "old", origin, one);
    expect(entries(listOf(one))).toHaveLength(3);
    git(origin, "branch", "-m", "main", "trunk");
    expect(entries(listOf(old))).toHaveLength(3);
  });

  it("drops the branch's own copy once the default branch has had it, however it got there", () => {
    const { origin, old } = clones();
    git(old, "pull", "-q", "origin", "main");
    const id = addCorrection(old, { ...CORRECTION, lesson: "Mine alone" });
    commit(old);
    const file = `.kim/design-rules/corrections/${id}.json`;
    write(origin, file, readFileSync(join(old, file), "utf8"));
    commit(origin);
    write(
      origin,
      file,
      JSON.stringify({ ...CORRECTION, lesson: "Mine, reworded" }),
    );
    commit(origin);
    const now = listOf(old);
    expect(now.own).toEqual([]);
    expect(entries(now).find((entry) => entry.key === id)?.ask).toBe(
      "Mine, reworded",
    );
    rmSync(join(origin, file));
    commit(origin);
    expect(entries(listOf(old))).toHaveLength(3);
  });

  it("keeps the default branch's wording when the branch changed only a status, whatever the id's letters", () => {
    const { origin, old } = clones();
    const id = addCorrection(origin, {
      ...CORRECTION,
      lesson: "Café names keep their accents",
    });
    commit(origin);
    git(old, "pull", "-q", "origin", "main");
    setCorrection(old, "consent", { status: "done" });
    setCorrection(origin, "consent", { lesson: "Reworded" });
    setCorrection(origin, id, { lesson: "Reworded too" });
    commit(origin);
    expect(listOf(old).own).toEqual([]);
    rmSync(join(origin, ".kim/design-rules"), { recursive: true });
    commit(origin);
    expect(designList(old).list).toBeNull();
  });

  it("isn't held up by a mistake since fixed, and says whose copy has one", () => {
    const { origin, old } = clones();
    write(origin, ".kim/design-rules/corrections/bad.json", "{");
    commit(origin);
    git(old, "pull", "-q", "origin", "main");
    expect(designList(old).error).toBe(
      "on origin/main: corrections/bad.json isn't JSON",
    );
    write(
      origin,
      ".kim/design-rules/corrections/bad.json",
      JSON.stringify({ ...CORRECTION, lesson: "Fixed" }),
    );
    commit(origin);
    expect(designList(old).error).toBe(
      "in this checkout: corrections/bad.json isn't JSON",
    );
    git(old, "pull", "-q", "origin", "main");
    expect(entries(listOf(old))).toHaveLength(4);
  });

  it("adds what the branch adds, and takes the default branch's wording of what it is only behind on", () => {
    const { origin, old } = clones();
    git(old, "pull", "-q", "origin", "main");
    const mine = addCorrection(old, { ...CORRECTION, lesson: "Mine alone" });
    write(
      origin,
      ".kim/design-rules/corrections/consent.json",
      JSON.stringify({ ...CORRECTION, lesson: "Reworded", status: "done" }),
    );
    commit(origin);
    const { corrections } = designList(old) as Extract<
      ReturnType<typeof designList>,
      { corrections: unknown }
    >;
    expect(corrections.get("consent")).toMatchObject({ status: "done" });
    const list = listOf(old);
    expect(list.own.map((entry) => entry.key)).toEqual([mine]);
    expect(entries(list).find((entry) => entry.key === "consent")?.ask).toBe(
      "Reworded",
    );
  });

  it("is the one last seen when the default branch can't be fetched", () => {
    const { origin, old } = clones();
    git(old, "fetch", "-q");
    rmSync(origin, { recursive: true });
    expect(listOf(old).notFetched).toBe(true);
    expect(comparisonRefusal(old, MOCKUP)).toContain("held back");
  });
});

describe("the CLI", () => {
  const kim = (root: string, args: string[], input = "") => {
    try {
      const out = execFileSync(
        "npx",
        ["tsx", join(process.cwd(), "src/cli.ts"), ...args],
        {
          cwd: root,
          encoding: "utf8",
          input,
          stdio: ["pipe", "pipe", "pipe"],
          env: { ...process.env, KEEP_IT_MOVING_NO_AUTO_UPDATE: "1" },
        },
      );
      return { out, failed: false };
    } catch (error) {
      const { stdout, stderr } = error as { stdout: string; stderr: string };
      return { out: `${stdout}${stderr}`, failed: true };
    }
  };

  it("kim record is held until kim compare is answered, and corrections are added and moved on", () => {
    const root = project();
    saveWordsCheck(root, MOCKUP, "Read every word; nothing to change");
    const page = `.kim/${MOCKUP}`;
    const held = kim(root, ["record", page]);
    expect(held.failed).toBe(true);
    expect(held.out).toContain("held back");
    expect(held.out).toContain(`kim compare ${page}`);

    const asked = JSON.parse(kim(root, ["compare", page]).out);
    expect(asked).toMatchObject({ comparison: "never" });
    expect(asked.toAnswer).toHaveLength(3);
    const done = JSON.parse(
      kim(root, ["compare", page, "--json", "-"], JSON.stringify(ANSWERS)).out,
    );
    expect(done).toMatchObject({
      comparison: "compared",
      file: ".kim/compared/gym/goal.json",
    });
    expect(kim(root, ["record", page]).out).toContain("has no flows yet");

    const { added } = JSON.parse(
      kim(root, [
        "correction",
        "add",
        "--product",
        "every",
        "--wrong",
        "One box for a name",
        "--lesson",
        "First and last name are two boxes",
        "--lost-once",
      ]).out,
    );
    expect(kim(root, ["record", page]).out).toContain("1 entry was added");
    kim(root, ["correction", "set", added, "--status", "not-checked"]);
    expect(
      JSON.parse(kim(root, ["corrections", "--status", "not-checked"]).out)
        .corrections,
    ).toMatchObject([{ id: added, status: "not checked", lostOnce: true }]);
    expect(
      JSON.parse(kim(root, ["corrections", "--for-tv", root]).out).list.own,
    ).toHaveLength(4);
  }, 90_000);
});
