import { watch } from "node:fs";
import { cp, mkdir, rm } from "node:fs/promises";
import path from "node:path";

import pkg from "../package.json";

const ROOT = path.resolve(import.meta.dir, "..");
const SRC_DIR = path.join(ROOT, "src");
const PUBLIC_DIR = path.join(ROOT, "public");
const OUTPUT_ROOT = path.join(ROOT, ".output");
const OUT_DIR = path.join(OUTPUT_ROOT, "chrome-mv3");

const args = new Set(Bun.argv.slice(2));
const isWatch = args.has("--watch");
const shouldZip = args.has("--zip");

const manifest = {
  manifest_version: 3,
  name: "Snappy",
  description: "Take screen shot of video and also record the current tab to bypass soft DRM",
  version: pkg.version,
  icons: {
    16: "icons/record-128.png",
    32: "icons/record-128.png",
    48: "icons/record-128.png",
    128: "icons/record-128.png",
  },
  permissions: ["storage", "activeTab", "contextMenus", "tabCapture", "offscreen", "scripting"],
  action: {
    default_icon: "icons/record-128.png",
    default_title: "Start video capture",
  },
  commands: {
    "trigger-action": {
      suggested_key: {
        default: "Alt+Shift+S",
        mac: "Alt+Shift+S",
      },
      description: "Trigger screenshot or start/stop recording",
    },
  },
  background: {
    service_worker: "background.js",
  },
};

function assertBuildSucceeded(result: Awaited<ReturnType<typeof Bun.build>>, label: string) {
  if (result.success) return;
  console.error(`Build failed for ${label}:`);
  for (const log of result.logs) {
    console.error(log);
  }
  throw new Error(`Build failed for ${label}`);
}

async function build() {
  const startedAt = performance.now();
  await rm(OUT_DIR, { recursive: true, force: true });
  await mkdir(OUT_DIR, { recursive: true });

  const [bgResult, offscreenResult] = await Promise.all([
    Bun.build({
      entrypoints: [path.join(SRC_DIR, "entrypoints/background.ts")],
      outdir: OUT_DIR,
      naming: "background.js",
      target: "browser",
      format: "iife",
      minify: !isWatch,
    }),
    Bun.build({
      entrypoints: [path.join(SRC_DIR, "entrypoints/offscreen/offscreen.ts")],
      outdir: OUT_DIR,
      naming: "offscreen.js",
      target: "browser",
      format: "esm",
      minify: !isWatch,
    }),
  ]);

  assertBuildSucceeded(bgResult, "background");
  assertBuildSucceeded(offscreenResult, "offscreen");

  const offscreenHtml = await Bun.file(
    path.join(SRC_DIR, "entrypoints/offscreen/index.html"),
  ).text();
  await Bun.write(
    path.join(OUT_DIR, "offscreen.html"),
    offscreenHtml.replace("./offscreen.ts", "./offscreen.js"),
  );

  await cp(PUBLIC_DIR, OUT_DIR, { recursive: true });
  await Bun.write(path.join(OUT_DIR, "manifest.json"), JSON.stringify(manifest));

  const elapsed = (performance.now() - startedAt).toFixed(1);
  console.log(`Built chrome-mv3 in ${elapsed}ms -> ${path.relative(ROOT, OUT_DIR)}`);
}

async function createZip() {
  const zipPath = path.join(OUTPUT_ROOT, `${pkg.name}-${pkg.version}-chrome.zip`);
  await rm(zipPath, { force: true });

  const proc = Bun.spawn(["zip", "-r", "-q", zipPath, "."], {
    cwd: OUT_DIR,
    stdout: "inherit",
    stderr: "inherit",
  });
  const exitCode = await proc.exited;
  if (exitCode !== 0) {
    throw new Error(`zip exited with code ${exitCode}`);
  }
  console.log(`Created archive -> ${path.relative(ROOT, zipPath)}`);
}

await build();

if (shouldZip) {
  await createZip();
}

if (isWatch) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let pending = false;

  const runRebuild = async () => {
    if (running) {
      pending = true;
      return;
    }
    running = true;
    try {
      await build();
    } catch (err) {
      console.error(err);
    } finally {
      running = false;
      if (pending) {
        pending = false;
        scheduleRebuild();
      }
    }
  };

  const scheduleRebuild = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      void runRebuild();
    }, 100);
  };

  console.log("Watching src/ and public/ for changes...");
  const watchers = [
    watch(SRC_DIR, { recursive: true }, scheduleRebuild),
    watch(PUBLIC_DIR, { recursive: true }, scheduleRebuild),
  ];

  const closeWatchers = () => {
    for (const watcher of watchers) {
      watcher.close();
    }
    process.exit(0);
  };

  process.on("SIGINT", closeWatchers);
  process.on("SIGTERM", closeWatchers);
}
