import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  saveWordsCheck,
  wordsChecks,
  wordsPath,
  wordsRefusal,
  wordsState,
} from "../src/wording.js";

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0))
    rmSync(folder, { recursive: true, force: true });
});

const MOCKUP = "mockups/gym/goal.html";
function repo(html = "<title>Goal</title><button>Add a goal</button>") {
  const root = mkdtempSync(join(tmpdir(), "kim-words-"));
  folders.push(root);
  mkdirSync(join(root, ".kim/mockups/gym"), { recursive: true });
  writeFileSync(join(root, ".kim", MOCKUP), html);
  return root;
}

describe("a mockup's wording check", () => {
  it("is never done until it is written down, then holds for the file as it is", () => {
    const root = repo();
    expect(wordsState(root, MOCKUP).state).toBe("never");
    saveWordsCheck(
      root,
      MOCKUP,
      "Something else, not on the list → Something else",
    );
    const { state, last } = wordsState(root, MOCKUP);
    expect(state).toBe("checked");
    expect(last?.note).toContain("Something else");
    expect(last?.unchanged).toBeUndefined();
    expect(wordsPath(MOCKUP)).toBe("words/gym/goal.json");
  });

  it("goes stale when the mockup is edited, and a skip is written down as one", () => {
    const root = repo();
    saveWordsCheck(root, MOCKUP, "Nothing to change");
    writeFileSync(
      join(root, ".kim", MOCKUP),
      "<title>Goal</title><button style='margin:4px'>Add a goal</button>",
    );
    expect(wordsState(root, MOCKUP).state).toBe("stale");
    saveWordsCheck(root, MOCKUP, "Only the button's margin changed", true);
    expect(wordsState(root, MOCKUP).state).toBe("checked");
    expect(wordsChecks(root, MOCKUP).map((each) => each.unchanged)).toEqual([
      undefined,
      true,
    ]);
  });

  it("says how to do the check when it refuses", () => {
    expect(wordsRefusal(MOCKUP, "never")).toContain("no wording check");
    const stale = wordsRefusal(MOCKUP, "stale");
    expect(stale).toContain("changed since");
    expect(stale).toContain("ux-writing");
    expect(stale).toContain("kim words .kim/mockups/gym/goal.html --note");
    expect(stale).toContain("--unchanged");
  });
});

describe("the CLI", () => {
  const kim = (root: string, ...args: string[]) => {
    try {
      return {
        out: execFileSync(
          "npx",
          ["tsx", join(process.cwd(), "src/cli.ts"), ...args],
          {
            cwd: root,
            encoding: "utf8",
            stdio: ["ignore", "pipe", "pipe"],
            env: { ...process.env, KEEP_IT_MOVING_NO_AUTO_UPDATE: "1" },
          },
        ),
        failed: false,
      };
    } catch (error) {
      const { stdout, stderr } = error as { stdout: string; stderr: string };
      return { out: `${stdout}${stderr}`, failed: true };
    }
  };

  it("kim record refuses an unchecked mockup, and kim words lets it through", () => {
    const root = repo();
    execFileSync("git", ["init", "-q"], { cwd: root });
    const refused = kim(root, "record", `.kim/${MOCKUP}`);
    expect(refused.failed).toBe(true);
    expect(refused.out).toContain("no wording check");
    expect(refused.out).toContain("kim words");

    const noted = kim(
      root,
      "words",
      `.kim/${MOCKUP}`,
      "--note",
      "Read every word; nothing to change",
    );
    expect(JSON.parse(noted.out)).toMatchObject({
      wording: "checked",
      file: ".kim/words/gym/goal.json",
    });
    expect(
      JSON.parse(readFileSync(join(root, ".kim/words/gym/goal.json"), "utf8"))
        .checks,
    ).toHaveLength(1);

    // Past the gate: what stops it now is that there is nothing to record.
    const through = kim(root, "record", `.kim/${MOCKUP}`);
    expect(through.out).toContain("has no flows yet");

    writeFileSync(
      join(root, ".kim", MOCKUP),
      "<title>Goal</title><button>Add goal</button>",
    );
    expect(kim(root, "record", `.kim/${MOCKUP}`).out).toContain(
      "changed since its wording was checked",
    );
    expect(JSON.parse(kim(root, "words", `.kim/${MOCKUP}`).out).wording).toBe(
      "stale",
    );
  }, 60_000);
});
