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
import { syncLibrary, type SyncApi } from "../src/librarySync.js";
import { findFfmpeg, recordFlow, recordingSize } from "../src/recorder.js";
import {
  flowHash,
  listRecordings,
  saveFlow,
  sha256,
  videoPath,
} from "../src/recordings.js";
import { findBrowser } from "../src/render.js";
import {
  libraryRecordingUrl,
  type LibraryView,
} from "../src/shared/library.js";
import { FlowSchema, type Flow } from "../src/shared/recordings.js";
import { hubHarness } from "./helpers/harness.js";

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0))
    rmSync(folder, { recursive: true, force: true });
});
function repo(page: string) {
  const root = mkdtempSync(join(tmpdir(), "kim-recordings-"));
  folders.push(root);
  const file = join(root, ".kim", MOCKUP);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, page);
  return { root, file };
}
const MOCKUP = "mockups/gym/classes.html";
const flow: Flow = {
  name: "Add a class, twice",
  description: "Adds one class at two times.",
  steps: [{ click: "Add class" }],
};
/** A flow as it is once its video is made. */
const made = (root: string, page: string): Flow => ({
  ...flow,
  video: {
    seconds: 12.4,
    w: 1920,
    h: 1080,
    recordedAt: "2026-12-18T00:00:00.000Z",
    flow: flowHash(flow),
    files: { [MOCKUP]: sha256(readFileSync(page)) },
  },
});

describe("a mockup's recordings", () => {
  it("are kept under its own path, with the videos out of git", () => {
    const { root } = repo("<p>1");
    const id = saveFlow(root, MOCKUP, flow);
    expect(id).toBe("add-a-class-twice");
    expect(videoPath(root, MOCKUP, id)).toBe(
      join(root, ".kim/recordings/gym/classes/add-a-class-twice.mp4"),
    );
    expect(readFileSync(join(root, ".kim/recordings/.gitignore"), "utf8")).toBe(
      "*.mp4\n",
    );
    expect(listRecordings(root, MOCKUP)).toEqual([
      { id, flow, file: null, stale: false },
    ]);
    expect(listRecordings(root, "mockups/gym/other.html")).toEqual([]);
  });

  it("are out of date once the mockup or the flow changes, not its words", () => {
    const { root, file } = repo("<p>1");
    const id = saveFlow(root, MOCKUP, made(root, file));
    writeFileSync(videoPath(root, MOCKUP, id), "video");
    const now = () => listRecordings(root, MOCKUP)[0]!;
    expect(now()).toMatchObject({ stale: false });
    expect(now().file).toBe(videoPath(root, MOCKUP, id));

    saveFlow(root, MOCKUP, { ...made(root, file), description: "Reworded" });
    expect(now().stale).toBe(false);
    saveFlow(root, MOCKUP, {
      ...made(root, file),
      steps: [{ click: "Add a class" }],
    });
    expect(now().stale).toBe(true);

    saveFlow(root, MOCKUP, made(root, file));
    writeFileSync(file, "<p>2");
    expect(now().stale).toBe(true);
  });

  it("refuses a step that isn't one", () => {
    for (const step of [{ clik: "Save" }, { click: "Save", nht: 2 }, {}])
      expect(FlowSchema.safeParse({ ...flow, steps: [step] }).success).toBe(
        false,
      );
  });

  it("are laid out at a TV's shape on desktop, and a device's own otherwise", () => {
    expect(recordingSize(undefined, { w: 1280, h: 800 })).toEqual({
      w: 1280,
      h: 720,
    });
    expect(recordingSize(undefined, { w: 390, h: 844 })).toEqual({
      w: 390,
      h: 844,
    });
    expect(recordingSize("tablet", { w: 1280, h: 800 }).w).toBe(834);
    expect(recordingSize("1600x900", { w: 390, h: 844 }).h).toBe(900);
  });
});

describe("recordings in the library", () => {
  it("go up with their page once, and are served as video", async () => {
    const { root, file } = repo("<title>Classes</title>");
    const id = saveFlow(root, MOCKUP, made(root, file));
    writeFileSync(videoPath(root, MOCKUP, id), "a video");
    const { app } = hubHarness();
    let uploads = 0;
    const api: SyncApi = async (path, body) => {
      if (path.endsWith("/files"))
        uploads += (body as { files: unknown[] }).files.length;
      const response = await app.inject({
        method: "POST",
        url: path,
        payload: body,
      });
      if (response.statusCode >= 400) throw new Error(response.body);
      return response.json();
    };
    const sync = () =>
      syncLibrary({
        root,
        origin: { projectKey: "github.com/acme/shop", branch: "main" },
        commit: null,
        api,
        pictures: false,
      });
    const view = async (url: string): Promise<LibraryView> => {
      const { pathname, search } = new URL(url);
      return (
        await app.inject({
          method: "GET",
          url: `/api/browser${pathname}${search}`,
        })
      ).json();
    };

    const first = await sync();
    expect(first).toMatchObject({ files: 1, recordings: 1 });
    expect(uploads).toBe(2);
    const library = await view(first.url);
    const [recording] = library.pages[0]!.recordings!;
    expect(recording).toMatchObject({ id, name: flow.name, seconds: 12.4 });
    expect(recording!.stale).toBeUndefined();
    const video = await app.inject({
      method: "GET",
      url: libraryRecordingUrl(library.token, recording!.hash),
    });
    expect(video.headers["content-type"]).toBe("video/mp4");
    expect(video.body).toBe("a video");

    // Nothing changed: nothing goes up. A new video does, and links its folder.
    await sync();
    expect(uploads).toBe(2);
    writeFileSync(videoPath(root, MOCKUP, id), "another take");
    expect((await sync()).folders).toMatchObject([{ folder: "gym" }]);
    expect(uploads).toBe(3);

    // The mockup moves on without it.
    writeFileSync(file, "<title>Classes</title><p>new");
    await sync();
    expect((await view(first.url)).pages[0]!.recordings![0]!.stale).toBe(true);
  });
});

describe("recording", () => {
  const page = `<!doctype html><title>Classes</title><style>body{margin:0;font:16px sans-serif}</style>
    <button id="under">Mobility</button><button id="add">Add class</button>
    <dialog><label>Name <input></label><label>Starts <input type="time"></label>
      <select aria-label="Stream"><option>None</option><option>Mobility</option></select>
      <button id="save">Add class</button></dialog><ul></ul>
    <script>
      const d = document.querySelector("dialog");
      add.onclick = () => d.showModal();
      save.onclick = () => { const [n, t] = d.querySelectorAll("input"); document.querySelector("ul").innerHTML += "<li>" + n.value + " " + t.value + " " + d.querySelector("select").value + "</li>"; d.close(); };
      under.onclick = () => document.title = "wrong";
    </script>`;
  const take = (root: string, steps: Flow["steps"]) =>
    recordFlow(
      { ...flow, steps },
      {
        page: MOCKUP,
        frame: { w: 1280, h: 800 },
        files: (path) =>
          path === MOCKUP
            ? { type: "text/html; charset=utf-8", body: Buffer.from(page) }
            : null,
        out: join(root, "out.mp4"),
        sheet: join(root, "sheet.png"),
      },
    );
  const able = () => {
    try {
      findBrowser();
      return findFfmpeg();
    } catch {
      return null;
    }
  };

  it("clicks, types and picks through a dialog, and makes a video of it", async (context) => {
    const ffmpeg = able();
    if (!ffmpeg) return context.skip("no browser or no ffmpeg here");
    const { root } = repo(page);
    const result = await take(root, [
      { click: "Add class", pause: 100 },
      { type: "Hips", into: "Name", pause: 100 },
      { type: "18:00", into: "Starts", pause: 100 },
      { select: "mobility", from: "Stream", pause: 100 },
      // The one behind the dialog can't be reached, so this is the dialog's own.
      { click: "Add class", pause: 100 },
      // Finds it only if every step before it did what it says.
      { wait: "Hips 18:00 Mobility" },
    ]);
    expect(result).toMatchObject({ w: 1920, h: 1080, files: [MOCKUP] });
    expect(result.seconds).toBeGreaterThan(4);
    expect(existsSync(result.sheet)).toBe(true);
    // Decodes from end to end.
    execFileSync(ffmpeg, [
      "-v",
      "error",
      "-xerror",
      "-i",
      join(root, "out.mp4"),
      "-f",
      "null",
      "-",
    ]);
  }, 90_000);

  it("says which step failed, and what was there instead", async (context) => {
    if (!able()) return context.skip("no browser or no ffmpeg here");
    const { root } = repo(page);
    await expect(
      take(root, [{ click: "Add class" }, { click: "Delete" }]),
    ).rejects.toThrow(
      /Step 2 .*can't find "Delete".*On screen: .*name.*A picture of it: /s,
    );
    expect(existsSync(join(root, "out.mp4"))).toBe(false);
  }, 90_000);
});
