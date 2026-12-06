// A walkthrough starts on its first scene (shrinkVideos, videoCut): each folder's videos are cut at
// the earliest `start` among its scene files, when that is half a second or more.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { shrinkVideos, videoCut } from "./scenarios.mjs";

const ffmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const noFfmpeg = ffmpeg ? false : "ffmpeg is not installed";

// A recording of `seconds`: one colour, then another from `switchAt` seconds on.
function webm(path, seconds, switchAt = seconds) {
  const parts = [];
  const filter = [];
  if (switchAt > 0) {
    parts.push("-f", "lavfi", "-i", `color=c=red:s=320x240:r=10:d=${switchAt}`);
    filter.push("[0:v]");
  }
  if (seconds - switchAt > 0) {
    parts.push(
      "-f",
      "lavfi",
      "-i",
      `color=c=blue:s=320x240:r=10:d=${seconds - switchAt}`,
    );
    filter.push(`[${filter.length}:v]`);
  }
  const r = spawnSync(
    "ffmpeg",
    [
      "-y",
      "-loglevel",
      "error",
      ...parts,
      "-filter_complex",
      `${filter.join("")}concat=n=${filter.length}:v=1:a=0[v]`,
      "-map",
      "[v]",
      "-c:v",
      "libvpx-vp9",
      "-deadline",
      "realtime",
      path,
    ],
    { encoding: "utf8" },
  );
  assert.equal(r.status, 0, r.stderr);
}

function duration(path) {
  const r = spawnSync(
    "ffprobe",
    ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path],
    { encoding: "utf8" },
  );
  return Number(r.stdout);
}

// The colour of the first frame: [r, g, b].
function firstFrame(path) {
  const r = spawnSync(
    "ffmpeg",
    [
      "-loglevel",
      "error",
      "-i",
      path,
      "-frames:v",
      "1",
      "-vf",
      "scale=1:1",
      "-f",
      "rawvideo",
      "-pix_fmt",
      "rgb24",
      "-",
    ],
    { maxBuffer: 1 << 20 },
  );
  return [...r.stdout];
}

const scene = (folder, n, fields) =>
  writeFileSync(
    join(folder, `scene-0${n}-390.json`),
    JSON.stringify({
      example: "e",
      width: 390,
      ...fields,
      findings: [],
      known: [],
    }),
  );

function tmp() {
  return mkdtempSync(join(tmpdir(), "video-cut-"));
}

test("the cut is the earliest numeric start among a folder's scene files", () => {
  const dir = tmp();
  try {
    scene(dir, 1, { start: 4.2 });
    scene(dir, 2, { start: 2.75 });
    scene(dir, 3, { start: "1" });
    scene(dir, 4, {});
    writeFileSync(join(dir, "scene-05-390.json"), "not json");
    assert.equal(videoCut(dir), 2.75);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("there is no cut without a scene file, a numeric start, or one of half a second", () => {
  const dir = tmp();
  try {
    assert.equal(videoCut(dir), 0);
    scene(dir, 1, {});
    assert.equal(videoCut(dir), 0);
    scene(dir, 2, { start: 0.49 });
    scene(dir, 3, { start: 3 });
    assert.equal(videoCut(dir), 0);
    assert.equal(videoCut(join(dir, "missing")), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test(
  "a walkthrough starts on its first scene's screen, each width by its own scene files",
  { skip: noFfmpeg },
  () => {
    const dir = tmp();
    try {
      const desktop = join(dir, "journey-desktop");
      const phone = join(dir, "journey-phone");
      mkdirSync(desktop);
      mkdirSync(phone);
      // Desktop: 3 s of sign-in (red), then the first scene (blue).
      webm(join(desktop, "video.webm"), 8, 3);
      scene(desktop, 1, { start: 3 });
      scene(desktop, 2, { start: 5.5 });
      // Phone: 1.5 s of loading, then the scene.
      webm(join(phone, "video.webm"), 6, 1.5);
      scene(phone, 1, { start: 1.5 });
      shrinkVideos(dir, join(dir, "log.txt"));

      for (const [folder, total, cut] of [
        [desktop, 8, 3],
        [phone, 6, 1.5],
      ]) {
        const mp4 = join(folder, "video.mp4");
        assert.ok(existsSync(mp4));
        assert.ok(!existsSync(join(folder, "video.webm")));
        assert.ok(Math.abs(duration(mp4) - (total - cut)) <= 0.5);
        const [r, , b] = firstFrame(mp4);
        assert.ok(b > 150 && r < 100, `first frame is the scene's: ${r},${b}`);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test(
  "a walkthrough without a scene start, or one under half a second, is kept whole",
  { skip: noFfmpeg },
  () => {
    const dir = tmp();
    try {
      const none = join(dir, "a-desktop");
      const early = join(dir, "b-desktop");
      mkdirSync(none);
      mkdirSync(early);
      webm(join(none, "video.webm"), 4, 1);
      webm(join(early, "video.webm"), 4, 1);
      scene(early, 1, { start: 0.3 });
      shrinkVideos(dir);
      for (const folder of [none, early]) {
        const mp4 = join(folder, "video.mp4");
        assert.ok(Math.abs(duration(mp4) - 4) <= 0.5);
        const [r, , b] = firstFrame(mp4);
        assert.ok(
          r > 150 && b < 100,
          `first frame is the recording's: ${r},${b}`,
        );
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test(
  "every video in a folder is cut, and one under 2 seconds after the cut is dropped",
  { skip: noFfmpeg },
  () => {
    const dir = tmp();
    try {
      const folder = join(dir, "journey-phone");
      mkdirSync(folder);
      webm(join(folder, "video.webm"), 6, 2);
      webm(join(folder, "video-1.webm"), 3.5, 2);
      scene(folder, 1, { start: 2 });
      shrinkVideos(dir);
      assert.ok(Math.abs(duration(join(folder, "video.mp4")) - 4) <= 0.5);
      assert.ok(!existsSync(join(folder, "video-1.mp4")));
      assert.ok(!existsSync(join(folder, "video-1.webm")));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test("without ffmpeg the recordings are left as they are, with a line in the log", () => {
  const dir = tmp();
  const path = process.env.PATH;
  try {
    const folder = join(dir, "journey-desktop");
    mkdirSync(folder);
    writeFileSync(join(folder, "video.webm"), "x");
    scene(folder, 1, { start: 3 });
    process.env.PATH = join(dir, "nowhere");
    shrinkVideos(dir, join(dir, "log.txt"));
    assert.ok(existsSync(join(folder, "video.webm")));
    assert.match(readFileSync(join(dir, "log.txt"), "utf8"), /video\.webm/);
  } finally {
    process.env.PATH = path;
    rmSync(dir, { recursive: true, force: true });
  }
});
