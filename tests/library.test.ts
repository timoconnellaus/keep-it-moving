import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  changedFolders,
  pictureKey,
  scanLibrary,
  syncLibrary,
  type SyncApi,
} from "../src/librarySync.js";
import type { renderPictures } from "../src/render.js";
import {
  folderOfGroup,
  groupOf,
  groupOfFolder,
  isLibraryPath,
  pageMeta,
  type LibraryView,
} from "../src/shared/library.js";
import { layoutLibrary, matches } from "../src/web/libraryLayout.js";
import { hubHarness } from "./helpers/harness.js";

const sha = (text: string | Uint8Array) =>
  createHash("sha256").update(text).digest("hex");
const b64 = (text: string) => Buffer.from(text).toString("base64");
const origin = { projectKey: "github.com/acme/shop", branch: "main" };

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0))
    rmSync(folder, { recursive: true, force: true });
});
/** A repo folder with these files under .kim/. */
function repo(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "kim-library-"));
  folders.push(root);
  const write = (path: string, content: string) => {
    const file = join(root, ".kim", path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  };
  for (const [path, content] of Object.entries(files)) write(path, content);
  return { root, write };
}

/** The CLI's requests, sent to a hub, and what was sent. */
function client() {
  const harness = hubHarness();
  const calls: Array<{ path: string; body: unknown }> = [];
  const api: SyncApi = async (path, body) => {
    calls.push({ path, body });
    const response = await harness.app.inject({
      method: "POST",
      url: path,
      payload: body,
    });
    if (response.statusCode >= 400) throw new Error(response.json().error);
    return response.json();
  };
  /** Stands in for the browser: a picture per page, naming what it drew. */
  const drawn: string[] = [];
  const draw: typeof renderPictures = async (jobs, _files, done) => {
    for (const job of jobs) {
      drawn.push(job.path);
      await done(job, {
        jpeg: Buffer.from(`picture of ${job.path} #${drawn.length}`),
        w: Math.min(800, job.width),
        h: 500,
        missing: [],
      });
    }
  };
  const sent = () =>
    calls
      .filter((call) => call.path.endsWith("/files"))
      .flatMap((call) => (call.body as { files: unknown[] }).files).length;
  return { harness, api, draw, drawn, calls, sent };
}

describe("what a library holds", () => {
  it("takes pages and what they link, under mockups and design-system", () => {
    expect(isLibraryPath("mockups/gym/book a class.html")).toBe(true);
    expect(isLibraryPath("design-system/tokens.css")).toBe(true);
    expect(isLibraryPath("plans/2026-01-01-x.md")).toBe(false);
    expect(isLibraryPath("mockups/../secrets.html")).toBe(false);
    expect(isLibraryPath("mockups/.hidden.html")).toBe(false);
    expect(isLibraryPath("mockups/run.sh")).toBe(false);
  });

  it("reads a page's title and frame from the page", () => {
    expect(
      pageMeta("mockups/a.html", "<title>Book a class &amp; pay</title>"),
    ).toEqual({ title: "Book a class & pay", w: 1280, h: 800 });
    expect(pageMeta("mockups/gym/member-phone/book.html", "<p>")).toEqual({
      title: "Book",
      w: 390,
      h: 844,
    });
    expect(
      pageMeta(
        "mockups/a.html",
        '<meta name="kim-frame" content="tablet"><title>Phone list</title>',
      ),
    ).toMatchObject({ w: 834, h: 1112 });
    expect(
      pageMeta("mockups/a.html", '<meta name="kim-frame" content="1920x1080">'),
    ).toMatchObject({ w: 1920, h: 1080 });
  });

  it("puts a page in its folder's row", () => {
    expect(groupOf("mockups/a.html")).toEqual({
      id: "mockups",
      title: "Mockups",
    });
    expect(groupOf("mockups/gym/member-phone/book.html").title).toBe(
      "Gym / Member phone",
    );
    expect(groupOf("design-system/components.html").id).toBe("design-system");
  });
});

describe("a link to a folder", () => {
  it("names a folder by its path under mockups, and back", () => {
    const { id } = groupOf("mockups/gym/programs-changes/bank.html");
    expect(folderOfGroup(id)).toBe("gym/programs-changes");
    expect(groupOfFolder("gym/programs-changes")).toBe(id);
    expect(groupOfFolder("/gym/programs-changes/")).toBe(id);
    expect(groupOfFolder("design-system")).toBe("design-system");
  });

  it("links each folder of the pages sent once, in order", () => {
    const links = changedFolders("https://kim.test/library/p1?branch=main", [
      "mockups/trade/jobs/a.html",
      "mockups/gym/b.html",
      "mockups/gym/c.html",
      "mockups/gym/shared.css",
    ]);
    expect(links.map((link) => link.url)).toEqual([
      "https://kim.test/library/p1?branch=main&folder=gym",
      "https://kim.test/library/p1?branch=main&folder=trade%2Fjobs",
    ]);
  });
});

describe("scanning .kim/", () => {
  it("lists the library's files and leaves the rest", () => {
    const { root } = repo({
      "mockups/a.html": "<p>a",
      "mockups/shared/app.css": "p{}",
      "mockups/notes.md": "not a library file",
      "mockups/.DS_Store": "x",
      "design-system/tokens.css": ":root{}",
      "plans/2026-01-01-plan.md": "# plan",
    });
    expect(scanLibrary(root).files.map((file) => file.path)).toEqual([
      "mockups/a.html",
      "mockups/shared/app.css",
      "design-system/tokens.css",
    ]);
  });

  it("skips a file too big to hold, and says so", () => {
    const { root } = repo({
      "mockups/a.html": "<p>a",
      "mockups/huge.png": "x".repeat(1_400_001),
    });
    const scan = scanLibrary(root);
    expect(scan.files.map((file) => file.path)).toEqual(["mockups/a.html"]);
    expect(scan.skipped[0]).toMatchObject({ path: "mockups/huge.png" });
  });

  it("keys a picture by the page and the files pages share", () => {
    const page = { path: "mockups/a.html", hash: "a".repeat(64), size: 1 };
    const other = { path: "mockups/b.html", hash: "b".repeat(64), size: 1 };
    const css = { path: "mockups/app.css", hash: "c".repeat(64), size: 1 };
    const frame = { w: 1280, h: 800 };
    const key = pictureKey(page, frame, [page, other, css]);
    // Another page changing doesn't redraw this one.
    expect(
      pictureKey(page, frame, [page, { ...other, hash: "d".repeat(64) }, css]),
    ).toBe(key);
    // A shared file changing does, and so does the frame.
    expect(
      pictureKey(page, frame, [page, other, { ...css, hash: "e".repeat(64) }]),
    ).not.toBe(key);
    expect(pictureKey(page, { w: 390, h: 844 }, [page, other, css])).not.toBe(
      key,
    );
  });
});

describe("syncing", () => {
  const files = {
    "mockups/gym/book.html": "<title>Book a class</title><p>book",
    "mockups/gym/pay.html": "<title>Pay</title><p>pay",
    "mockups/shared/app.css": "p{color:red}",
  };
  const sync = (
    root: string,
    { api, draw }: ReturnType<typeof client>,
    branch = "main",
  ) =>
    syncLibrary({
      root,
      origin: { ...origin, branch },
      commit: "abc123",
      api,
      pictures: true,
      draw,
    });

  it("sends everything the first time, and nothing when nothing changed", async () => {
    const { root } = repo(files);
    const kim = client();
    const first = await sync(root, kim);
    expect(first).toMatchObject({ files: 3, pages: 2, sent: 3, drawn: 2 });
    expect(first.url).toMatch(/\/library\/[^?]+\?branch=main$/);
    // Three files and two pictures.
    expect(kim.sent()).toBe(5);

    const second = await sync(root, kim);
    expect(second).toMatchObject({ sent: 0, drawn: 0, undrawn: [] });
    expect(kim.sent()).toBe(5);
  });

  it("sends and redraws only the page that changed", async () => {
    const { root, write } = repo(files);
    const kim = client();
    await sync(root, kim);
    write("mockups/gym/pay.html", "<title>Pay</title><p>pay now");
    const result = await sync(root, kim);
    expect(result).toMatchObject({ sent: 1, drawn: 1 });
    expect(kim.drawn.slice(2)).toEqual(["mockups/gym/pay.html"]);
    // A link that opens the library on the folder that changed.
    expect(result.folders).toEqual([
      {
        folder: "gym",
        title: "Gym",
        url: `${result.url}&folder=gym`,
      },
    ]);
  });

  it("links no folder when no page changed", async () => {
    const { root, write } = repo(files);
    const kim = client();
    await sync(root, kim);
    write("mockups/shared/app.css", "p{color:blue}");
    expect((await sync(root, kim)).folders).toBeUndefined();
  });

  it("redraws every page when a file they share changes", async () => {
    const { root, write } = repo(files);
    const kim = client();
    await sync(root, kim);
    write("mockups/shared/app.css", "p{color:blue}");
    expect(await sync(root, kim)).toMatchObject({ sent: 1, drawn: 2 });
  });

  it("drops a deleted page from the library", async () => {
    const { root } = repo(files);
    const kim = client();
    await sync(root, kim);
    rmSync(join(root, ".kim/mockups/gym/pay.html"));
    const result = await sync(root, kim);
    expect(result).toMatchObject({ files: 2, pages: 1, sent: 0, drawn: 0 });
    const view = await libraryView(kim, result.url);
    expect(view.pages.map((page) => page.path)).toEqual([
      "mockups/gym/book.html",
    ]);
  });

  it("keeps the pictures for a new branch of the same files", async () => {
    const { root } = repo(files);
    const kim = client();
    await sync(root, kim);
    const result = await sync(root, kim, "feature/pay");
    expect(result).toMatchObject({ sent: 0, drawn: 0 });
    const view = await libraryView(kim, result.url);
    expect(view.branch).toBe("feature/pay");
    expect(view.branches.map((each) => each.branch).sort()).toEqual([
      "feature/pay",
      "main",
    ]);
    expect(view.pages.every((page) => page.picture)).toBe(true);
  });

  it("shows the pages without pictures when asked not to draw", async () => {
    const { root } = repo(files);
    const kim = client();
    const result = await syncLibrary({
      root,
      origin,
      commit: null,
      api: kim.api,
      pictures: false,
      draw: kim.draw,
    });
    expect(result.drawn).toBe(0);
    expect(result.undrawn).toHaveLength(2);
    const view = await libraryView(kim, result.url);
    expect(view.pages.map((page) => page.picture)).toEqual([null, null]);
  });
});

async function libraryView(
  kim: ReturnType<typeof client>,
  url: string,
): Promise<LibraryView> {
  const { pathname, search } = new URL(url);
  const response = await kim.harness.app.inject({
    method: "GET",
    url: `/api/browser${pathname}${search}`,
  });
  expect(response.statusCode).toBe(200);
  return response.json();
}

describe("the library's routes", () => {
  const page = "<title>Book</title><link rel=stylesheet href=app.css><p>hi";
  const css = "p{color:red}";
  async function seeded() {
    const harness = hubHarness();
    const post = (url: string, payload: unknown) =>
      harness.app.inject({ method: "POST", url, payload });
    const plan = (
      await post("/api/sessions/library/plan", {
        origin,
        hashes: [sha(page), sha(css)],
      })
    ).json();
    await post("/api/sessions/library/files", {
      files: [
        { hash: sha(page), body: b64(page) },
        { hash: sha(css), body: b64(css) },
      ],
    });
    const commit = (
      await post("/api/sessions/library/commit", {
        origin,
        entries: [
          {
            path: "mockups/book.html",
            hash: sha(page),
            size: page.length,
            page: { title: "Book", w: 1280, h: 800, picture: null },
          },
          { path: "mockups/app.css", hash: sha(css), size: css.length },
        ],
      })
    ).json();
    return { harness, post, plan, commit };
  }

  it("says which files it lacks, then has them", async () => {
    const { post, plan } = await seeded();
    expect(plan.created).toBe(true);
    expect(plan.missing.sort()).toEqual([sha(page), sha(css)].sort());
    const again = (
      await post("/api/sessions/library/plan", {
        origin,
        hashes: [sha(page), sha("new")],
      })
    ).json();
    expect(again.created).toBe(false);
    expect(again.token).toBe(plan.token);
    expect(again.missing).toEqual([sha("new")]);
    expect(again.previous).toHaveLength(2);
  });

  it("refuses a file that isn't what its hash says", async () => {
    const { post } = await seeded();
    const response = await post("/api/sessions/library/files", {
      files: [{ hash: sha("one"), body: b64("two") }],
    });
    expect(response.statusCode).toBe(400);
  });

  it("refuses a sync that names a file it wasn't sent", async () => {
    const { post } = await seeded();
    const response = await post("/api/sessions/library/commit", {
      origin,
      entries: [{ path: "mockups/x.css", hash: sha("never sent"), size: 3 }],
    });
    expect(response.statusCode).toBe(409);
    expect(response.json().missing).toEqual([sha("never sent")]);
  });

  it("serves a page framed and sandboxed, and what it links beside it", async () => {
    const { harness, plan, commit } = await seeded();
    const base = `/lf/${plan.token}/${commit.syncId}`;
    const framed = await harness.app.inject({
      method: "GET",
      url: `${base}/mockups/book.html`,
      headers: { "sec-fetch-dest": "iframe" },
    });
    expect(framed.statusCode).toBe(200);
    // The stored page, with the script that answers Copy picture ahead of it.
    expect(framed.body.endsWith(page)).toBe(true);
    expect(framed.body).toContain("kim-shot");
    expect(framed.headers["content-security-policy"]).toContain(
      "sandbox allow-scripts",
    );
    const style = await harness.app.inject({
      method: "GET",
      url: `${base}/mockups/app.css`,
    });
    expect(style.body).toBe(css);
    expect(style.headers["content-type"]).toContain("text/css");
    expect(style.headers["access-control-allow-origin"]).toBe("*");
  });

  it("never serves a page as a tab of its own, or under another token or sync", async () => {
    const { harness, plan, commit } = await seeded();
    const get = (url: string, dest = "iframe") =>
      harness.app.inject({
        method: "GET",
        url,
        headers: { "sec-fetch-dest": dest },
      });
    const path = "mockups/book.html";
    expect(
      (await get(`/lf/${plan.token}/${commit.syncId}/${path}`, "document"))
        .statusCode,
    ).toBe(403);
    expect(
      (await get(`/lf/${"x".repeat(32)}/${commit.syncId}/${path}`)).statusCode,
    ).toBe(404);
    expect(
      (await get(`/lf/${plan.token}/an-older-sync/${path}`)).statusCode,
    ).toBe(404);
    expect(
      (await get(`/lf/${plan.token}/${commit.syncId}/mockups/none.html`))
        .statusCode,
    ).toBe(404);
  });

  it("lists libraries and takes a branch out", async () => {
    const { harness, post } = await seeded();
    const list = (
      await harness.app.inject({ method: "GET", url: "/api/browser/library" })
    ).json();
    expect(list.libraries).toHaveLength(1);
    expect(list.libraries[0].project.name).toBe("Shop");
    expect(list.libraries[0].branches[0]).toMatchObject({
      branch: "main",
      pages: 1,
    });
    expect(
      (await post("/api/sessions/library/remove", { origin })).json(),
    ).toEqual({ removed: true });
    const after = (
      await harness.app.inject({ method: "GET", url: "/api/browser/library" })
    ).json();
    expect(after.libraries).toEqual([]);
  });

  it("keeps the library out of an agent key's reach", async () => {
    const { harness } = await seeded();
    const response = await harness.app.inject({
      method: "POST",
      url: "/api/sessions/library/plan",
      payload: { origin, hashes: [] },
      headers: { "x-kim-via-key": "1" },
    });
    expect(response.statusCode).toBe(403);
  });
});

describe("the library's canvas", () => {
  const item = (path: string, w = 1280, picture = false) => ({
    path,
    title: path,
    w,
    h: 800,
    picture: picture
      ? { hash: "a".repeat(64), w: 800, h: 1000, key: "b".repeat(64) }
      : null,
  });

  it("lays a row per folder, the design system last", () => {
    const { rows, frames } = layoutLibrary([
      item("design-system/components.html"),
      item("mockups/gym/b.html"),
      item("mockups/gym/a.html"),
      item("mockups/top.html"),
    ]);
    expect(rows.map((row) => row.title)).toEqual([
      "Mockups",
      "Gym",
      "Design system",
    ]);
    expect(rows[1]!.count).toBe(2);
    // Two desktop frames and the gap between them.
    expect(rows[1]!.w).toBe(2680);
    const gym = frames.filter((frame) => frame.page.path.includes("gym"));
    expect(gym.map((frame) => frame.page.path)).toEqual([
      "mockups/gym/a.html",
      "mockups/gym/b.html",
    ]);
    expect(gym[1]!.x).toBeGreaterThan(gym[0]!.x);
    expect(gym[0]!.y).toBe(rows[1]!.y);
  });

  it("shows a page as tall as its picture, and wraps a long row", () => {
    const { frames } = layoutLibrary([
      item("mockups/a.html", 1280, true),
      ...Array.from({ length: 12 }, (_, index) =>
        item(`mockups/many/${String(index).padStart(2, "0")}.html`),
      ),
    ]);
    expect(frames[0]!.h).toBe(1600);
    const many = frames.slice(1);
    // Four desktop frames to a line.
    expect(new Set(many.map((frame) => frame.y)).size).toBe(3);
    expect(many.every((frame) => frame.row === "mockups/many")).toBe(true);
  });

  it("lays hundreds of pages out wider than tall", () => {
    const { frames } = layoutLibrary(
      Array.from({ length: 600 }, (_, index) =>
        item(
          `mockups/area-${index % 6}/${String(index).padStart(3, "0")}.html`,
        ),
      ),
    );
    const right = Math.max(...frames.map((frame) => frame.x + frame.w));
    const bottom = Math.max(...frames.map((frame) => frame.y + frame.h));
    expect(right / bottom).toBeGreaterThan(1);
    expect(right / bottom).toBeLessThan(3);
    // No two frames share a place.
    const seen = new Set(frames.map((frame) => `${frame.x},${frame.y}`));
    expect(seen.size).toBe(600);
  });

  it("finds pages by every word typed", () => {
    const page = { ...item("mockups/gym/book.html"), title: "Book a class" };
    expect(matches(page, "gym class")).toBe(true);
    expect(matches(page, "class pay")).toBe(false);
    expect(matches(page, "")).toBe(true);
  });
});
