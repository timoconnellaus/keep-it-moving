#!/usr/bin/env node
// Puts the example factory (docs/factory/example-state.json) on a local Worker, to look at the factory's
// screens: it makes the files the example's gates name (short test recordings with ffmpeg, and plain HTML
// mockups), signs a kim in under a HOME of its own, and creates and pushes the factory through the CLI.
//
//   npm run build
//   npx wrangler dev --local --host localhost --port 8787 --var DEV_EMAIL:you@example.com --var PUBLIC_URL:http://localhost
//   node scripts/factory-example.mjs [http://localhost:8787] [--stopped]
//
// It prints the factory's address. Run it again to push the example afresh (times count back from now).
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = fileURLToPath(new URL("..", import.meta.url));

const args = process.argv.slice(2);
const base =
  args.find((arg) => /^https?:/.test(arg)) ?? "http://localhost:8787";
if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(base))
  throw new Error("This is for a local Worker: give a localhost address");
const home = join(tmpdir(), "kim-factory-example");
const dir = join(home, "composable-os");
mkdirSync(join(dir, "files"), { recursive: true });

const state = JSON.parse(
  readFileSync(join(REPO, "docs/factory/example-state.json"), "utf8"),
);

// The example's times, moved so its newest is two minutes ago.
const times = [];
JSON.stringify(
  state,
  (_, value) => (
    typeof value === "string" &&
      /^\d{4}-\d\d-\d\dT/.test(value) &&
      times.push(Date.parse(value)),
    value
  ),
);
const shift = Date.now() - 120_000 - Math.max(...times);
const moved = (value) =>
  typeof value === "string" && /^\d{4}-\d\d-\d\dT/.test(value)
    ? new Date(Date.parse(value) + shift).toISOString()
    : value;

/** A test recording: a moving pattern with a seconds counter, at the width's shape. */
function recording(name, width, seconds) {
  const file = join(dir, "files", `${name}.mp4`);
  if (existsSync(file)) return file;
  const size = width === "phone" ? "390x780" : "1280x752";
  try {
    execFileSync("ffmpeg", [
      "-y",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      `testsrc=size=${size}:rate=10:duration=${seconds}`,
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-crf",
      "34",
      "-movflags",
      "+faststart",
      file,
    ]);
  } catch (error) {
    throw new Error(
      `ffmpeg is needed to make the example's recordings (brew install ffmpeg): ${error.message}`,
    );
  }
  return file;
}

/** A mockup page: a wireframe of the option's layout, enough to tell the options apart. */
function mockup(name, option, index) {
  const file = join(dir, "files", `${name}.html`);
  const bar = (width, shade = "#dfe2e7") =>
    `<i style="display:block;height:12px;width:${width};border-radius:6px;background:${shade}"></i>`;
  const lines = [
    bar("90%"),
    bar("60%"),
    bar("80%"),
    bar("50%"),
    bar("85%"),
    bar("65%"),
  ].join("");
  const layouts = [
    `<div style="display:grid;grid-template-columns:1.7fr 1fr;gap:32px"><div class="stack">${lines}</div><div class="box stack">${bar("80%")}${bar("50%")}${bar("70%")}</div></div>`,
    `<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:16px"><div class="box tall"></div><div class="box tall"></div><div class="box tall"></div></div><div style="display:flex;gap:24px;border-bottom:1px solid #dfe2e7;padding-bottom:10px">${bar("90px", "#1b1d22")}${bar("90px")}${bar("90px")}${bar("90px")}</div><div class="stack">${lines}</div>`,
    `<div class="stack" style="border-left:3px solid #dfe2e7;padding-left:28px;margin-left:8px">${lines}${lines}</div>`,
  ];
  writeFileSync(
    file,
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${option.title}</title>
<style>body{margin:0;padding:40px 48px;font:16px/1.5 system-ui,sans-serif;color:#0e0f11;background:#fff}h1{margin:0;font-size:28px}.head{display:flex;justify-content:space-between;align-items:center;margin-bottom:28px}
.btn{padding:8px 16px;border-radius:8px;background:#1f6bff;color:#fff;font-weight:600}.stack{display:flex;flex-direction:column;gap:16px}.box{padding:16px;border:1px solid #dfe2e7;border-radius:10px}.tall{height:64px;background:#eef0f3}
main{display:flex;flex-direction:column;gap:28px}@media(max-width:600px){body{padding:20px}main>div{grid-template-columns:1fr!important}}</style>
<div class="head"><h1>${option.title}</h1><span class="btn">Add a visit</span></div><main>${layouts[index % layouts.length]}</main></html>`,
  );
  return file;
}

for (const gate of state.gates) {
  for (const part of gate.video?.parts ?? [])
    for (const video of part.videos) {
      video.file = recording(
        `${gate.id}-${part.id}-${video.width}`,
        video.width,
        video.seconds ?? part.seconds,
      );
      delete video.blob;
    }
  for (const round of gate.mockup?.rounds ?? [])
    round.options.forEach((option, index) => {
      option.file = mockup(
        `${gate.id}-${round.round}-${option.id}`,
        option,
        index,
      );
      delete option.blob;
    });
}
if (args.includes("--stopped"))
  state.line = {
    ...state.line,
    state: "stopped",
    working: 0,
    since: new Date().toISOString(),
    reason:
      "main is red: the release check failed on PR #701. It starts again when main is green.",
  };
const file = join(dir, "state.json");
writeFileSync(
  file,
  JSON.stringify(state, (_, value) => moved(value), 2),
);

// kim, signed in to the local Worker under a HOME of its own: your real login is left alone. DEV_EMAIL
// signs the browser's side in, so following the sign-in link is enough; the encryption key isn't handed
// over (the example is a plain factory), so the login is stopped once it has signed in.
const cli = join(REPO, "dist/cli.js");
const env = {
  ...process.env,
  HOME: home,
  USERPROFILE: home,
  XDG_CONFIG_HOME: join(home, ".config"),
  KEEP_IT_MOVING_URL: base,
  KEEP_IT_MOVING_NO_AUTO_UPDATE: "1",
  PATH: `${join(home, "bin")}:${process.env.PATH}`,
};
mkdirSync(join(home, "bin"), { recursive: true });
for (const name of ["open", "xdg-open"])
  writeFileSync(join(home, "bin", name), "#!/bin/sh\nexit 0\n", {
    mode: 0o755,
  });
const kimIn = (cwd, ...rest) =>
  execFileSync("node", [cli, ...rest], { env, cwd, encoding: "utf8" });
const signedIn = () => {
  try {
    return JSON.parse(kimIn(home, "whoami")).signedIn === true;
  } catch {
    return false;
  }
};
if (!signedIn()) {
  const login = spawn("node", [cli, "login"], {
    env,
    stdio: ["ignore", "ignore", "pipe"],
  });
  let said = "";
  login.stderr.on("data", (chunk) => (said += chunk));
  const until = async (pattern) => {
    for (let i = 0; i < 150 && !pattern.test(said); i++)
      await new Promise((r) => setTimeout(r, 100));
    return said.match(pattern)?.[0];
  };
  const link = await until(/http\S+\/authorize\S+/);
  if (!link) throw new Error(`kim login printed no sign-in link:\n${said}`);
  await fetch(link, { redirect: "follow" });
  const done = await until(/Signed in\./);
  login.kill();
  if (!done || !signedIn())
    throw new Error(
      `kim didn't sign in to ${base}. Is the Worker running with DEV_EMAIL set?\n${said}`,
    );
}
const factory = JSON.parse(
  kimIn(dir, "factory", "create", "--project", "Composable OS"),
);
const pushed = JSON.parse(
  kimIn(dir, "factory", "push", factory.id, "--file", file),
);
console.log(
  JSON.stringify(
    { factory: `${base}/f/${factory.id}`, pushed, state: file },
    null,
    2,
  ),
);
