// Opens the real application window once, for a few seconds, and checks it
// through WebView2's debugging port: how long it took to open, that the page
// is there with the map and both toolbars, and a screenshot. Then closes it.
// Not part of the automated tests, because it shows a window on the screen.
//
//   cd window && npm run real-window

import assert from "node:assert/strict";
import { spawn } from "node:child_process";

import { chromium, PYTHON, ROOT, shot, sleep, stopEngine } from "./harness.mjs";

const DEBUG_PORT = 9333;
const started = Date.now();
const app = spawn(PYTHON, ["run.py", "--source", "fake", "--seed", "1", "--debug-port", String(DEBUG_PORT)],
  { cwd: ROOT, stdio: "ignore" });
// Whatever happens, the window does not stay open.
const guard = setTimeout(() => void stopEngine(app), 50000);

let browser;
try {
  while (!browser) {
    assert.ok(Date.now() - started < 20000, "the window's debugging port never answered");
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${DEBUG_PORT}`).catch(() => null);
    if (!browser) await sleep(50);
  }
  let page;
  while (!page) {
    page = browser.contexts().flatMap((context) => context.pages()).find((p) => p.url().startsWith("http://127.0.0.1"));
    if (!page) await sleep(50);
  }
  await page.waitForFunction(() => window.__maats !== undefined);
  await page.evaluate(() => window.__maats.ready);
  const readyNoticed = Date.now();
  const facts = await page.evaluate(() => {
    const seen = (id) => {
      const box = document.getElementById(id)?.getBoundingClientRect();
      return Boolean(box && box.width > 0 && box.height > 0);
    };
    const paint = performance.getEntriesByType("paint").find((entry) => entry.name === "first-contentful-paint");
    return {
      pageStarted: performance.timeOrigin,
      firstPaint: paint ? performance.timeOrigin + paint.startTime : null,
      toolbars: seen("toolbar-left") && seen("toolbar-right") && seen("strip-top") && seen("strip-bottom"),
      mapCanvas: Boolean(document.querySelector("#map canvas")),
      objects: window.__maats.fleet.size(),
      layers: window.__maats.bus.latest("state")?.layers,
      link: document.getElementById("link")?.dataset.link,
      size: [window.innerWidth, window.innerHeight],
      renderer: (() => {
        const gl = document.createElement("canvas").getContext("webgl2");
        const info = gl?.getExtension("WEBGL_debug_renderer_info");
        return info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : "unknown";
      })(),
    };
  });
  const seconds = (time) => ((time - started) / 1000).toFixed(2);
  console.log(`process start to page requested: ${seconds(facts.pageStarted)} s`);
  if (facts.firstPaint) console.log(`process start to first paint:    ${seconds(facts.firstPaint)} s`);
  console.log(`process start to map ready:      at most ${seconds(readyNoticed)} s (when this script saw it)`);
  console.log(JSON.stringify({ ...facts, pageStarted: undefined, firstPaint: undefined }));
  await shot(page, "real-window", "empty-start");
  assert.ok(facts.toolbars && facts.mapCanvas, "the page is missing its toolbars or its map");
  assert.deepEqual(facts.objects, { ships: 0, planes: 0 });

  // One look at it alive: both layers on.
  await page.keyboard.press("s");
  await page.keyboard.press("p");
  await page.waitForFunction(() => window.__maats.fleet.size().planes === 1500);
  await sleep(1500);
  await shot(page, "real-window", "both-layers-on");
} finally {
  clearTimeout(guard);
  // Dropping the connection ends this script's hold on the window, not the window.
  await browser?.close().catch(() => {});
  await stopEngine(app);
}
console.log(`window closed after ${((Date.now() - started) / 1000).toFixed(1)} s`);
