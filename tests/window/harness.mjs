// Shared by everything in tests/window: starts the real engine as a child
// process, opens its page in headless Edge, and watches that nothing the page
// asks for leaves this machine.

import { spawn, spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const TEST_HOME = join(ROOT, "tests", "data");
export const ARTIFACTS = join(ROOT, "tests", "artifacts");
export const PYTHON = join(ROOT, ".venv", "Scripts", "python.exe");

// Playwright is installed once, with the window's other development tools.
const require = createRequire(join(ROOT, "window", "package.json"));
export const { chromium } = require("playwright");

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Each look's key (window/src/maplibrarylogic.ts STYLE_KEYS): 3 and 4 are no look's since the Dark, Light and
 * Neon looks were taken out in 0.3.26.
 */
export const LOOK_KEYS = { ops: "1", satellite: "2", terrain: "5", seabed: "6" };

/**
 * Writes tiny made-up packs (tests/helpers/tinypacks.py) into `folder`: specs such as "terrain-z7:terrain:7" or
 * "satellite-z10:satellite:10". Throws when the helper fails.
 */
export function tinyPacks(folder, ...specs) {
  const made = spawnSync(PYTHON, [join(ROOT, "tests", "helpers", "tinypacks.py"), folder, ...specs], { encoding: "utf8" });
  if (made.status !== 0) throw new Error(`tinypacks.py failed: ${made.stderr}`);
}

export function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

/**
 * Starts "python run.py" with the given arguments and waits for `ready` to
 * appear in its output. `home` is the data folder; null leaves MAATS_HOME
 * unset, so the engine uses the real one.
 */
export async function startEngine(args, { home, ready }) {
  const env = { ...process.env, PYTHONUNBUFFERED: "1" };
  if (home === null) delete env.MAATS_HOME;
  else env.MAATS_HOME = home;
  const child = spawn(PYTHON, ["run.py", ...args], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`the engine did not start:\n${output}`)), 20000);
    const read = (chunk) => {
      output += chunk;
      if (!output.includes(ready)) return;
      clearTimeout(timer);
      resolve();
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.once("exit", (code) => reject(new Error(`the engine stopped with code ${code}:\n${output}`)));
  });
  return child;
}

/** Ends one engine, and only that one, and waits until it is gone. */
export async function stopEngine(child) {
  if (child.exitCode !== null) return;
  const gone = new Promise((resolve) => child.once("exit", resolve));
  // python.exe in a virtual environment is a small launcher that starts the
  // real interpreter: /T takes the whole tree of this one process id.
  spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  await gone;
}

/** The engine for the tests: the fake fleet, a fixed token, the test data folder. */
export function startTestEngine(port, home = TEST_HOME) {
  return startEngine(
    ["--no-window", "--source", "fake", "--port", String(port), "--token", "test", "--seed", "1"],
    { home, ready: "MAATS engine running" });
}

/**
 * Headless Edge, unable to look up any host name: even a request the tests
 * failed to notice could not leave the machine.
 */
export function launchBrowser() {
  return chromium.launch({
    channel: "msedge",
    headless: true,
    // On a PC with two graphics chips, the faster one: Edge 159.0.4402.72 (December 2026) began to pick the
    // power-saving chip when headless, and the timing tests (fromspace l) measured that chip instead.
    args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1", "--enable-gpu",
      "--ignore-gpu-blocklist", "--use-angle=d3d11", "--force_high_performance_gpu"],
  });
}

/**
 * Opens the page and waits for the first map style. Returns the page and the
 * lists the tests check: requests to anywhere but the engine, errors, and
 * what the engine has reported. `prepare`, if given, is called with the page
 * before it loads anything.
 */
export async function openPage(browser, port, viewport, prepare) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  const page = await context.newPage();
  await prepare?.(page);
  const origin = `http://127.0.0.1:${port}/`;
  const external = [];
  const errors = [];
  /** The last report of every object the engine has told the page about, by id. */
  const items = new Map();
  const local = (url) => url.startsWith(origin) || url.startsWith(`ws://127.0.0.1:${port}/`)
    || url.startsWith("data:") || url.startsWith("blob:");
  context.on("request", (request) => { if (!local(request.url())) external.push(request.url()); });
  page.on("websocket", (socket) => {
    if (!local(socket.url())) external.push(socket.url());
    socket.on("framereceived", ({ payload }) => {
      const message = JSON.parse(payload);
      if (message.t === "upd") for (const item of message.items) items.set(item[0], item);
      if (message.t === "gone") for (const id of message.ids) items.delete(id);
    });
  });
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  page.on("response", (response) => {
    if (response.status() >= 400) errors.push(`${response.status()} for ${response.url()}`);
  });
  await page.goto(`${origin}?token=test`);
  await page.evaluate(() => window.__maats.ready);
  return { page, context, external, errors, items };
}

/**
 * Waits until no panel is sliding in or out (window/src/ui/slide.ts sets data-slide to "in" or "out" while
 * one moves, "open" or "closed" once it rests): what is on show is then where it stays.
 */
export async function slidesSettled(page) {
  await page.waitForFunction(() => !document.querySelector('[data-slide="in"], [data-slide="out"]'), null, { timeout: 5000 });
}

/** Brings `selector` into sight when it is inside a pop-up that is closed (the Feeds pop-up), then waits for slides. */
export async function reveal(page, selector) {
  const button = await page.evaluate((selector) => {
    const popup = document.querySelector(selector)?.closest("#feeds-popup");
    return popup && popup.hidden ? "#feeds" : null;
  }, selector);
  if (button) await page.click(button);
  await slidesSettled(page);
}

/** Waits until the map has drawn everything it was asked to draw. */
export async function mapSettled(page) {
  await page.waitForFunction(() => {
    const { map } = window.__maats;
    return map.loaded() && map.areTilesLoaded() && !map.isMoving();
  }, null, { timeout: 30000 });
  // Labels fade in over 300 ms once their fonts are in.
  await sleep(700);
}

export async function goTo(page, lon, lat, zoom) {
  await page.evaluate(([lon, lat, zoom]) => window.__maats.map.jumpTo({ center: [lon, lat], zoom }),
    [lon, lat, zoom]);
  await mapSettled(page);
}

/**
 * Where an object is drawn, in page pixels, and how far away the nearest other
 * object is. `items` is the list openPage keeps.
 */
export function whereOnScreen(page, items, id) {
  return page.evaluate(([id, ids]) => {
    const { map, fleet } = window.__maats;
    const corner = map.getContainer().getBoundingClientRect();
    const here = map.project(fleet.positionOf(id));
    let nearest = Infinity;
    for (const other of ids) {
      const position = other === id ? null : fleet.positionOf(other);
      if (!position) continue;
      const there = map.project(position);
      nearest = Math.min(nearest, Math.hypot(there.x - here.x, there.y - here.y));
    }
    return { x: corner.left + here.x, y: corner.top + here.y, nearest };
  }, [id, [...items.keys()]]);
}

/**
 * Centres the map on a moving, named object that stands well clear of every
 * other one, so that the pointer can only mean that one, and returns its id.
 * `accept`, if given, says which objects will do.
 */
export async function findLoneObject(page, items, kind, zoom, accept = () => true) {
  for (const item of items.values()) {
    if (item[1] !== kind || item[4] < 5 || item[9] === null || !accept(item)) continue;
    await page.evaluate(([id, zoom]) => {
      const { map, fleet } = window.__maats;
      map.jumpTo({ center: fleet.positionOf(id), zoom });
    }, [item[0], zoom]);
    if ((await whereOnScreen(page, items, item[0])).nearest > 60) return item[0];
  }
  throw new Error("no object stands alone");
}

/** Saves a screenshot under tests/artifacts/<folder>/ and returns it as PNG bytes. */
export async function shot(page, folder, name, locator) {
  mkdirSync(join(ARTIFACTS, folder), { recursive: true });
  return (locator ?? page).screenshot({ path: join(ARTIFACTS, folder, `${name}.png`) });
}

/**
 * Figures about a PNG, worked out by the browser (Node has no PNG reader):
 * how many different colours it has and how bright it is on average (0..255).
 * With a second picture of the same size, also the share of pixels that differ.
 */
export function pictureFacts(page, png, otherPng) {
  return page.evaluate(async ([first, second]) => {
    const pixels = async (base64) => {
      const image = new Image();
      image.src = `data:image/png;base64,${base64}`;
      await image.decode();
      const canvas = new OffscreenCanvas(image.width, image.height);
      const context = canvas.getContext("2d");
      context.drawImage(image, 0, 0);
      return context.getImageData(0, 0, image.width, image.height).data;
    };
    const a = await pixels(first);
    const colours = new Set();
    let light = 0;
    for (let i = 0; i < a.length; i += 4) {
      colours.add((a[i] << 16) | (a[i + 1] << 8) | a[i + 2]);
      light += (a[i] + a[i + 1] + a[i + 2]) / 3;
    }
    const facts = { colours: colours.size, brightness: light / (a.length / 4), changed: null };
    if (second) {
      const b = await pixels(second);
      let changed = 0;
      for (let i = 0; i < a.length; i += 4) {
        if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 24) changed++;
      }
      facts.changed = changed / (a.length / 4);
    }
    return facts;
  }, [png.toString("base64"), otherPng?.toString("base64") ?? null]);
}

/** Frame times over a number of seconds, in milliseconds. */
export function frameTimes(page, seconds) {
  return page.evaluate((seconds) => new Promise((resolve, reject) => {
    const gaps = [];
    let last;
    const started = performance.now();
    // A page that stops drawing (a stalled browser under load) fails the test in seconds; it never waits all night.
    const limit = setTimeout(() => reject(new Error(
      `the page drew ${gaps.length} frames, then stopped: no frame for ${seconds + 20} s`)), (seconds + 20) * 1000);
    const frame = (time) => {
      if (last !== undefined) gaps.push(time - last);
      last = time;
      if (time - started < seconds * 1000) requestAnimationFrame(frame);
      else {
        gaps.sort((x, y) => x - y);
        const at = (share) => gaps[Math.min(gaps.length - 1, Math.floor(share * gaps.length))];
        clearTimeout(limit);
        resolve({ frames: gaps.length, median: at(0.5), p99: at(0.99), worst: gaps[gaps.length - 1] });
      }
    };
    requestAnimationFrame(frame);
  }), seconds);
}
