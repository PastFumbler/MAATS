// Builds the page into window/dist, the folder the engine serves.
//   node build.mjs            development build (readable, with a source map)
//   node build.mjs --release  minified
//   node build.mjs --tests    bundles src/**/*.test.ts and runs them with "node --test"

import { build } from "esbuild";
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, "src");
const dist = join(here, "dist");
// Outside the project: "node --test" refuses to run files under node_modules.
const testsOut = join(tmpdir(), "maats-window-tests");

async function buildPage(release) {
  await rm(dist, { recursive: true, force: true });
  await mkdir(dist, { recursive: true });
  await build({
    entryPoints: [join(src, "main.ts")],
    outfile: join(dist, "app.js"),
    bundle: true,
    format: "esm",
    target: "es2022",
    sourcemap: true,
    minify: release,
    // map.ts puts MapLibre's stylesheet into the page itself.
    loader: { ".css": "text" },
    logLevel: "info",
  });
  // MapLibre starts its tile worker from a file of its own; map.ts points at
  // it, next to app.js. It is renamed to .js so that it is served as
  // JavaScript whatever the server makes of .mjs.
  await copyFile(join(here, "node_modules", "maplibre-gl", "dist", "maplibre-gl-worker.mjs"),
    join(dist, "map-worker.js"));
  // The Terrain look's contour worker: a file of its own next to app.js, so
  // that the page policy's worker-src 'self' covers it (never a blob: worker).
  await build({
    entryPoints: [join(src, "contourworker.ts")],
    outfile: join(dist, "contour-worker.js"),
    bundle: true,
    format: "iife",
    target: "es2022",
    sourcemap: true,
    minify: release,
    logLevel: "warning",
  });
  await copyFile(join(here, "index.html"), join(dist, "index.html"));
  await copyFile(join(here, "styles.css"), join(dist, "styles.css"));
}

async function runTests() {
  await rm(testsOut, { recursive: true, force: true });
  const files = (await readdir(src, { recursive: true })).filter((name) => name.endsWith(".test.ts"));
  await build({
    entryPoints: files.map((name) => join(src, name)),
    outdir: testsOut,
    outExtension: { ".js": ".mjs" },
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node24",
    logLevel: "warning",
  });
  // (Tests in folders, such as src/styles/, land in folders of their own.)
  const built = (await readdir(testsOut, { recursive: true })).filter((name) => name.endsWith(".test.mjs"))
    .map((name) => join(testsOut, name));
  const run = spawnSync(process.execPath, ["--test", ...built], { stdio: "inherit" });
  process.exitCode = run.status ?? 1;
}

if (process.argv.includes("--tests")) await runTests();
else await buildPage(process.argv.includes("--release"));
