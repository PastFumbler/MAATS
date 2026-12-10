// Builds the page into window/dist, the folder the engine serves.
//   node build.mjs                        development build (readable, with source maps)
//   node build.mjs --release              the build that ships: minified, no source maps, and
//                                         the licences of the packages inside it in
//                                         THIRD-PARTY-LICENSES.txt
//   node build.mjs --release --out DIR    the same into DIR (a new or empty folder), for
//                                         tools/make_release.py; window/dist is left alone
//   node build.mjs --tests                bundles src/**/*.test.ts and runs them with "node --test"

import { build } from "esbuild";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, "src");
// Outside the project: "node --test" refuses to run files under node_modules.
const testsOut = join(tmpdir(), "maats-window-tests");
const LICENSES_FILE = "THIRD-PARTY-LICENSES.txt";
// Packages whose npm package carries no licence file of its own: their
// project's licence text, copied from the project's repository into licences/.
const LICENCE_TEXTS = [
  [/^@loaders\.gl\//, "loaders.gl.txt"],
  [/^@math\.gl\//, "math.gl.txt"],
  [/^@protomaps\/basemaps$/, "protomaps-basemaps.txt"],
  [/^pmtiles$/, "pmtiles.txt"],
];

// The countries' flags (a country's card, docs/ARCHITECTURE.md, "Countries"):
// the flag-icons package's 4 by 3 pictures, copied whole into dist/flags/ as
// <two letters>.svg. Only the plain two-letter ones, and Ascension Island
// (sh-ac.svg) as ac.svg: the engine names a flag only when its file is there.
const FLAGS_PACKAGE = "flag-icons";
const FLAGS_EXTRA = [["sh-ac.svg", "ac.svg"]];

/**
 * The flag-icons package's folder: in window/node_modules or the project's own (the folder above window/), never
 * further up, and only the version window/package.json pins. Else null, and why.
 */
async function flagsPackage() {
  const pinned = JSON.parse(await readFile(join(here, "package.json"), "utf8")).dependencies?.[FLAGS_PACKAGE];
  for (const folder of [here, dirname(here)]) {
    const found = join(folder, "node_modules", FLAGS_PACKAGE);
    if (!existsSync(join(found, "package.json"))) continue;
    const { version } = JSON.parse(await readFile(join(found, "package.json"), "utf8"));
    if (version !== pinned) return { folder: null, why: `${found} is version ${version}, not the ${pinned} pinned` };
    return { folder: found, why: "" };
  }
  return { folder: null, why: `the ${FLAGS_PACKAGE} package is missing` };
}

async function copyFlags(dist, release) {
  const { folder, why } = await flagsPackage();
  if (folder === null) {
    // The release must carry them; a development build goes on without (a card then shows no flag, and no error).
    if (release) throw new Error(`${why}: run "npm install"`);
    console.warn(`${why}: the countries' cards show no flags ("npm install" adds it)`);
    return null;
  }
  const from = join(folder, "flags", "4x3");
  const out = join(dist, "flags");
  await mkdir(out, { recursive: true });
  const names = (await readdir(from)).filter((name) => /^[a-z]{2}\.svg$/.test(name));
  for (const name of names) await copyFile(join(from, name), join(out, name));
  for (const [name, as] of FLAGS_EXTRA) {
    if (existsSync(join(from, name)) && !names.includes(as)) await copyFile(join(from, name), join(out, as));
  }
  return folder;
}

// The Moon's pictures (docs/ARCHITECTURE.md, "The Moon"): made by tools/make_moon.py from NASA's CGI Moon Kit
// (public domain), kept in textures/, copied into dist/moon/ and served at /assets/moon/<name>.webp.
async function copyMoon(dist) {
  const from = join(here, "textures");
  const out = join(dist, "moon");
  await mkdir(out, { recursive: true });
  const names = (await readdir(from)).filter((name) => /^moon-[a-z0-9-]+\.webp$/.test(name));
  if (!names.length) throw new Error("no Moon pictures in window/textures: run tools/make_moon.py");
  for (const name of names) await copyFile(join(from, name), join(out, name));
}

async function outputFolder() {
  const at = process.argv.indexOf("--out");
  if (at < 0) {
    const dist = join(here, "dist");
    await rm(dist, { recursive: true, force: true });
    await mkdir(dist, { recursive: true });
    return dist;
  }
  const folder = process.argv[at + 1];
  if (!folder) throw new Error("--out needs a folder");
  const out = resolve(folder);
  // Never empties a folder it was handed: only a new or empty one is used.
  await mkdir(out, { recursive: true });
  if ((await readdir(out)).length) throw new Error(`--out ${out} is not empty`);
  return out;
}

async function buildPage(release) {
  const dist = await outputFolder();
  const common = {
    bundle: true,
    target: "es2022",
    sourcemap: !release,
    minify: release,
    metafile: true,
    // In the release, the licence comments of the packages go to a file of
    // their own beside each script (app.js.LEGAL.txt), linked from it.
    ...(release ? { legalComments: "linked" } : {}),
  };
  const app = await build({
    ...common,
    entryPoints: [join(src, "main.ts")],
    outfile: join(dist, "app.js"),
    format: "esm",
    // map.ts puts MapLibre's stylesheet into the page itself.
    loader: { ".css": "text" },
    logLevel: "info",
  });
  // MapLibre starts its tile worker from a file of its own; map.ts points at
  // it, next to app.js. It is renamed to .js so that it is served as
  // JavaScript whatever the server makes of .mjs.
  const worker = join(here, "node_modules", "maplibre-gl", "dist", "maplibre-gl-worker.mjs");
  if (release) {
    // Its source map is not shipped, so the line pointing at one goes too.
    const text = await readFile(worker, "utf8");
    await writeFile(join(dist, "map-worker.js"), text.replace(/\n\/\/# sourceMappingURL=\S+\s*$/, "\n"));
  } else {
    await copyFile(worker, join(dist, "map-worker.js"));
  }
  // The Terrain look's contour worker: a file of its own next to app.js, so
  // that the page policy's worker-src 'self' covers it (never a blob: worker).
  const contours = await build({
    ...common,
    entryPoints: [join(src, "contourworker.ts")],
    outfile: join(dist, "contour-worker.js"),
    format: "iife",
    logLevel: "warning",
  });
  await copyFile(join(here, "index.html"), join(dist, "index.html"));
  await copyFile(join(here, "styles.css"), join(dist, "styles.css"));
  const flags = await copyFlags(dist, release);
  await copyMoon(dist);
  if (release) await writeLicenses(dist, [app.metafile, contours.metafile], flags ? [flags] : []);
}

// The packages whose code went into the page (from esbuild's list of the
// files it read), with each one's licence text, for THIRD-PARTY-LICENSES.txt.
// `copied`: the folders of packages whose files were copied whole (the flags).
async function writeLicenses(dist, metafiles, copied = []) {
  // Package folder -> its name. map-worker.js is copied whole from maplibre-gl, the flags from flag-icons.
  const packages = new Map([[join(here, "node_modules", "maplibre-gl"), "maplibre-gl"]]);
  for (const folder of copied) packages.set(folder, JSON.parse(await readFile(join(folder, "package.json"), "utf8")).name);
  for (const metafile of metafiles) {
    for (const input of Object.keys(metafile.inputs)) {
      // (esbuild names the files it read by their real place, which may be
      // outside window/ when node_modules is a link to another folder.)
      const parts = resolve(here, input).split(sep);
      // The package that holds the file: the one under the last node_modules on its path.
      const last = parts.lastIndexOf("node_modules");
      if (last < 0) continue;
      const name = parts[last + 1].startsWith("@") ? parts.slice(last + 1, last + 3) : [parts[last + 1]];
      packages.set(parts.slice(0, last + 1 + name.length).join(sep), name.join("/"));
    }
  }
  const byName = [...packages.entries()].sort((a, b) => a[1].localeCompare(b[1]) || a[0].localeCompare(b[0]));
  const seen = new Set();
  const sections = [];
  const missing = [];
  for (const [folder] of byName) {
    const meta = JSON.parse(await readFile(join(folder, "package.json"), "utf8"));
    if (seen.has(`${meta.name}@${meta.version}`)) continue;
    seen.add(`${meta.name}@${meta.version}`);
    const files = (await readdir(folder)).filter((name) => /^(licen[cs]e|copying|notice)/i.test(name)).sort();
    let text = "";
    for (const name of files) text += (await readFile(join(folder, name), "utf8")).trim() + "\n\n";
    const extra = LICENCE_TEXTS.find(([pattern]) => pattern.test(meta.name));
    if (!text && extra) text = (await readFile(join(here, "licences", extra[1]), "utf8")).trim() + "\n\n";
    if (!text) missing.push(`${meta.name} ${meta.version}`);
    sections.push(`${meta.name} ${meta.version} (${meta.license ?? "licence not named"})\n` +
      `${"-".repeat(72)}\n${text}`);
  }
  // Every package's licence text must go with the page: none may be left out.
  if (missing.length) {
    throw new Error(`no licence text for ${missing.join(", ")}: add the project's licence to window/licences/ ` +
      "and name it in LICENCE_TEXTS (build.mjs)");
  }
  // Data in the page's own code with a licence of its own: the globe's stars (src/hygstars.ts, CC BY-SA 4.0).
  const stars = (await readFile(join(here, "licences", "hyg-database.txt"), "utf8")).trim();
  sections.push(`HYG Database v4.4, the globe's stars (CC BY-SA 4.0)\n${"-".repeat(72)}\n${stars}\n\n`);
  // The pictures of the Moon's surface (dist/moon/, from NASA's CGI Moon Kit: public domain, credit asked).
  const moon = (await readFile(join(here, "licences", "nasa-moon.txt"), "utf8")).trim();
  sections.push(`NASA's Scientific Visualization Studio, CGI Moon Kit: the Moon's surface (public domain)\n${"-".repeat(72)}\n`
    + `${moon}\n\n`);
  const head = "The page of Planeteer - MAATS is built from these packages and this data, each under its own licence.\n\n";
  await writeFile(join(dist, LICENSES_FILE), head + sections.join("\n"));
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
