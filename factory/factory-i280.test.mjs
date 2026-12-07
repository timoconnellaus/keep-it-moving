// Item i280: a walkthrough's video starts at its first scene, not at the sign-in and loading
// before it. shrinkVideos cuts each recording to the earliest scene start recorded in the scene
// files beside it (scene-<n>-<width>.json, { start: seconds since the page's recording began }).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { shrinkVideos } from "./scenarios.mjs";

const hasFfmpeg =
  spawnSync("ffmpeg", ["-version"]).status === 0 &&
  spawnSync("ffprobe", ["-version"]).status === 0;
const needsFfmpeg = { skip: hasFfmpeg ? false : "ffmpeg is not installed" };

// A recording as Playwright leaves one: a VP8 webm, `black` seconds of a blank page, then
// `white` seconds of the first screen.
function record(dir, black, white) {
  mkdirSync(dir, { recursive: true });
  const parts = [];
  const inputs = [];
  if (black > 0) {
    inputs.push("-f", "lavfi", "-i", `color=c=black:s=320x240:r=10:d=${black}`);
    parts.push(`[${parts.length}:v]`);
  }
  inputs.push("-f", "lavfi", "-i", `color=c=white:s=320x240:r=10:d=${white}`);
  parts.push(`[${parts.length}:v]`);
  const r = spawnSync(
    "ffmpeg",
    [
      "-y",
      "-loglevel",
      "error",
      ...inputs,
      "-filter_complex",
      `${parts.join("")}concat=n=${parts.length}:v=1:a=0[v]`,
      "-map",
      "[v]",
      "-c:v",
      "libvpx",
      "-b:v",
      "200k",
      join(dir, "video.webm"),
    ],
    { encoding: "utf8" },
  );
  assert.equal(r.status, 0, `making the test recording: ${r.stderr}`);
}

function sceneFile(dir, n, width, start) {
  writeFileSync(
    join(dir, `scene-${String(n).padStart(2, "0")}-${width}.json`),
    JSON.stringify(
      { example: `Scene ${n}`, width, start, findings: [], known: [] },
      null,
      2,
    ),
  );
}

function duration(file) {
  const r = spawnSync(
    "ffprobe",
    ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file],
    { encoding: "utf8" },
  );
  return Number(r.stdout);
}

// How bright the video's first frame is, 0 (black) to 255 (white).
function firstFrame(file) {
  const r = spawnSync(
    "ffmpeg",
    [
      "-loglevel",
      "error",
      "-i",
      file,
      "-frames:v",
      "1",
      "-vf",
      "scale=1:1,format=gray",
      "-f",
      "rawvideo",
      "-",
    ],
    { maxBuffer: 1 << 20 },
  );
  assert.equal(r.status, 0, `reading the first frame: ${r.stderr}`);
  return r.stdout[0];
}

const home = () => mkdtempSync(join(tmpdir(), "factory-i280-"));

test(
  "Given a recording whose first scene starts 10 seconds in, when the walkthrough is made, then the video starts at that scene's screen, within half a second",
  needsFfmpeg,
  () => {
    const dir = join(home(), "journey-desktop");
    record(dir, 10, 5);
    sceneFile(dir, 1, 1280, 10);
    sceneFile(dir, 2, 1280, 12.5);
    shrinkVideos(dir, join(dir, "log.txt"));
    const mp4 = join(dir, "video.mp4");
    assert.ok(existsSync(mp4), "the walkthrough's video is made");
    assert.ok(
      !existsSync(join(dir, "video.webm")),
      "the recording is replaced",
    );
    const d = duration(mp4);
    assert.ok(
      Math.abs(d - 5) <= 0.5,
      `the video runs from the first scene to the end: 5 seconds, not ${d}`,
    );
    assert.ok(
      firstFrame(mp4) > 200,
      "the video opens on the first scene's screen, not the blank page before it",
    );
  },
);

test(
  "Given a recording whose first scene starts in the first half second, when the walkthrough is made, then nothing is cut",
  needsFfmpeg,
  () => {
    const dir = join(home(), "journey-desktop");
    record(dir, 0, 8);
    sceneFile(dir, 1, 1280, 0.45);
    shrinkVideos(dir, join(dir, "log.txt"));
    const mp4 = join(dir, "video.mp4");
    assert.ok(existsSync(mp4), "the walkthrough's video is made");
    const d = duration(mp4);
    assert.ok(d >= 7.85, `the whole recording is kept: 8 seconds, not ${d}`);
  },
);

test(
  "Given a test that records at both widths, when both are made, then each width's video starts at its own first scene",
  needsFfmpeg,
  () => {
    const root = home();
    const desktop = join(root, "journey-desktop");
    const phone = join(root, "journey-phone");
    record(desktop, 10, 5);
    sceneFile(desktop, 1, 1280, 10);
    record(phone, 4, 6);
    sceneFile(phone, 1, 390, 4);
    shrinkVideos(root, join(root, "log.txt"));
    const wide = join(desktop, "video.mp4");
    const narrow = join(phone, "video.mp4");
    assert.ok(existsSync(wide) && existsSync(narrow), "both videos are made");
    const dw = duration(wide);
    const dn = duration(narrow);
    assert.ok(
      Math.abs(dw - 5) <= 0.5,
      `the desktop video is cut at 10s: ${dw}`,
    );
    assert.ok(Math.abs(dn - 6) <= 0.5, `the phone video is cut at 4s: ${dn}`);
    assert.ok(
      firstFrame(wide) > 200,
      "the desktop video opens on its first scene",
    );
    assert.ok(
      firstFrame(narrow) > 200,
      "the phone video opens on its first scene",
    );
  },
);

test(
  "Given a recording with no scene file, when the walkthrough is made, then it is converted as today, without a cut",
  needsFfmpeg,
  () => {
    const dir = join(home(), "journey-desktop");
    record(dir, 3, 5);
    shrinkVideos(dir, join(dir, "log.txt"));
    const mp4 = join(dir, "video.mp4");
    assert.ok(existsSync(mp4), "the recording is converted");
    assert.ok(
      !existsSync(join(dir, "video.webm")),
      "the recording is replaced",
    );
    const d = duration(mp4);
    assert.ok(
      Math.abs(d - 8) <= 0.3,
      `the whole recording is kept: 8 seconds, not ${d}`,
    );
    assert.ok(firstFrame(mp4) < 50, "it opens where the recording opened");
  },
);

test("Given ffmpeg is not installed, when the walkthrough is made, then the recordings stay as they are, as today", () => {
  const dir = join(home(), "journey-desktop");
  mkdirSync(dir, { recursive: true });
  const webm = join(dir, "video.webm");
  writeFileSync(webm, "a recording");
  sceneFile(dir, 1, 1280, 10);
  const empty = mkdtempSync(join(tmpdir(), "factory-i280-nopath-"));
  const path = process.env.PATH;
  process.env.PATH = empty;
  try {
    shrinkVideos(dir, join(dir, "log.txt"));
  } finally {
    process.env.PATH = path;
  }
  assert.ok(existsSync(webm), "the recording is left as it was");
  assert.deepEqual(
    readdirSync(dir).filter((f) => f.endsWith(".mp4")),
    [],
    "no video is made",
  );
});
