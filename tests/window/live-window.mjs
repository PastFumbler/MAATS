// Opens the real application window with the REAL feeds for under a minute
// and takes pictures of it: the world with ships, a busy strait with both
// layers, a tracked plane and a tracked ship with their details. Then closes it.
//
// Not a test and never run by the tests: it contacts adsb.fi, Open Waters and
// Digitraffic, and it shows a window on the screen. The pictures hold real
// positions, so they go to tests/artifacts/live/ (git-ignored) and stay there.
//
//   cd window && npm run live-window

import { spawn } from "node:child_process";

import { chromium, PYTHON, ROOT, shot, sleep, stopEngine } from "./harness.mjs";

const DEBUG_PORT = 9333;
const FOLDER = "live";
// The Strait of Dover: the busiest strait there is, under busy airways.
const STRAIT = { center: [1.45, 51.0], zoom: 8.6 };
// Helsinki and Tallinn: two ship feeds know these waters, and names show from zoom 9.
const GULF = { center: [24.85, 59.85], zoom: 9.2 };

const started = Date.now();
const elapsed = () => `${((Date.now() - started) / 1000).toFixed(1)} s`;
// --no-tour, --no-whats-new: the real data folder is used, and its one first-open tour and its What's new
// notes are not to be used up here.
const app = spawn(PYTHON, ["run.py", "--debug-port", String(DEBUG_PORT), "--no-tour", "--no-whats-new"],
  { cwd: ROOT, stdio: "ignore" });
// Whatever happens, the window does not stay open.
const guard = setTimeout(() => void stopEngine(app), 57000);

let browser;
try {
  while (!browser) {
    if (Date.now() - started > 20000) throw new Error("the window's debugging port never answered");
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
  const sources = () => page.evaluate(() => window.__maats.bus.latest("state").sources
    .map((s) => `${s.id} ${s.state} ${s.count}${s.detail ? ` "${s.detail}"` : ""}`).join(" | "));
  const settled = () => page.waitForFunction(() => {
    const { map } = window.__maats;
    return map.loaded() && map.areTilesLoaded() && !map.isMoving();
  }, null, { timeout: 15000 }).catch(() => console.log("  (the map was still drawing)"));
  const save = async (name) => {
    await shot(page, FOLDER, name);
    console.log(`${elapsed()}: ${name}.png  ${JSON.stringify(await page.evaluate(() => window.__maats.fleet.size()))}  ${await sources()}`);
  };
  /** A moving, named object of one kind near the middle of the view; its id. */
  const pick = (kind) => page.evaluate((kind) => {
    const { map, fleet, bus } = window.__maats;
    const centre = map.getCenter();
    const bounds = map.getBounds();
    let best = null;
    // The page keeps no list of ids for outsiders, so ask the engine's picture
    // through what the fleet can tell: try the labelled objects in view.
    for (const id of window.__seen ?? []) {
      const item = fleet.itemOf(id);
      if (!item || item[1] !== kind || item[9] === null || item[10] === null) continue;
      if (item[4] < (kind === 1 ? 150 : 6) || item[5] === null) continue;
      if (kind === 1 && item[8] !== 1) continue;
      if (!bounds.contains([item[3], item[2]])) continue;
      const far = Math.hypot(item[3] - centre.lng, item[2] - centre.lat);
      if (!best || far < best.far) best = { id, far, item };
    }
    if (best) bus.emit("fleet:select", { id: best.id });
    return best;
  }, kind);

  // Remember every id the engine mentions, so that one can be picked later.
  await page.evaluate(() => {
    window.__seen = new Set();
    const { fleet } = window.__maats;
    const update = fleet.update.bind(fleet);
    fleet.update = (items) => { for (const item of items) window.__seen.add(item[0]); update(items); };
  });

  // How often the top strip's "Latest" line is given something to say.
  await page.evaluate(() => {
    window.__news = [];
    window.__maats.bus.on("fleet:news", (news) => window.__news.push(`${news.what} ${news.name ?? news.id}`));
  });

  // 1. The world, ships on.
  await page.keyboard.press("s");
  await page.waitForFunction(() => window.__maats.fleet.size().ships > 5000, null, { timeout: 15000 })
    .catch(() => console.log("  (fewer than 5,000 ships after 15 s)"));
  await sleep(1500);
  await save("world-ships");

  // 2. A busy strait, both layers.
  await page.evaluate((view) => window.__maats.map.jumpTo(view), STRAIT);
  await page.keyboard.press("p");
  await settled();
  await page.waitForFunction(() => window.__maats.bus.latest("state").sources
    .some((s) => s.id === "openwaters" && s.state === "live" && s.detail === ""), null, { timeout: 12000 })
    .catch(() => console.log("  (the close view of ships had not arrived)"));
  await page.waitForFunction(() => window.__maats.bus.latest("fleet:counts")?.planesInView > 0, null, { timeout: 8000 })
    .catch(() => console.log("  (no plane in view)"));
  await sleep(2500);
  await save("strait-both-layers");

  // 3. A tracked plane, 4. a tracked ship, each with its details.
  for (const [kind, name, rows] of [[1, "tracked-plane", 12], [0, "tracked-ship", 10]]) {
    const picked = await pick(kind);
    if (!picked) {
      console.log(`${elapsed()}: nothing suitable to track for ${name}`);
      continue;
    }
    console.log(`${elapsed()}: tracking ${JSON.stringify(picked.item)}`);
    await page.waitForFunction((rows) => document.querySelectorAll("#details-fields dt").length >= rows, rows,
      { timeout: 9000 }).catch(() => console.log("  (the details were short or late)"));
    await sleep(2500);       // the camera, the trail and a second look by the panel
    await settled();
    await save(name);
    console.log(`  panel: ${await page.evaluate(() => [document.getElementById("details-title").textContent,
      document.getElementById("details-kind").textContent,
      document.querySelectorAll("#details-fields dt").length + " rows",
      "trail " + window.__maats.fleet.trailPoints].join(" | "))}`);
    await page.keyboard.press("Escape");
  }

  // 5. Waters two ship feeds share, close enough for names.
  await page.evaluate((view) => window.__maats.map.jumpTo(view), GULF);
  await settled();
  await page.waitForFunction(() => window.__maats.bus.latest("state").sources
    .some((s) => s.id === "openwaters" && s.state === "live" && s.detail === ""), null, { timeout: 10000 })
    .catch(() => console.log("  (the close view of ships had not arrived)"));
  await sleep(3000);
  await save("gulf-of-finland-names");
  const news = await page.evaluate(() => window.__news);
  console.log(`${elapsed()}: the "Latest" line was given ${news.length} items: ${news.slice(0, 8).join("; ")}`);
} finally {
  clearTimeout(guard);
  // Dropping the connection ends this script's hold on the window, not the window.
  await browser?.close().catch(() => {});
  await stopEngine(app);
}
console.log(`window closed after ${elapsed()}`);
