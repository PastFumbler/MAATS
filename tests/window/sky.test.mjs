// The globe's sky and Spin in the window (docs/ARCHITECTURE.md, "Sky and
// spin"): the real page in headless Edge against the real engine with
// --source fake, in a scratch data folder of its own (a COPY of the test
// pack's fonts, symbols and small street map, and the made-up terrain pack of
// tests/helpers/tinypacks.py, for a light look). Nothing is written to
// tests/data, and the folder is deleted at the end.
//
// Spin is set going by real flings: the mouse pressed, moved with a pause of
// 16 ms between moves (about 35 ms apart with Playwright's own time) and let
// go while moving. The sky's time is the test's: window.__maats.sky.clock(ms) stands in for
// the real clock (a made-up moment, 8 December 2026 at 00:00 UTC), so where
// the stars, the Moon and the Sun are is known. Staged inside the test, each marked
// where it is used: POST /api/open is answered (204) so that no browser tab
// opens; the engine's "window minimised" is sent on the page's bus as net.ts
// would; a plane chosen is the bus's "fleet:select", as the Ports panel sends
// it; less motion is asked for with Playwright's emulateMedia; the page
// hidden is a stand-in document.hidden with its "visibilitychange"; a busy
// moment at the release and a slow PC are a listener or a frame of the
// test's own that keeps the page busy (marked); and the views the page sends
// the engine are noted (window.__views) on their way out, unchanged.
//
//   cd window && npm run test:window
//
// Screenshots go to tests/artifacts/sky/.

import assert from "node:assert/strict";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  findLoneObject, freePort, frameTimes, goTo, launchBrowser, mapSettled, openPage, shot, sleep, startTestEngine,
  stopEngine, TEST_HOME, tinyPacks, whereOnScreen,
} from "./harness.mjs";

const FOLDER = "sky";
const VIEWPORT = { width: 1366, height: 768 };
/**
 * A made-up moment: 8 December 2026, 00:00 UTC. The Moon is then overhead near 25.9 S, 164.8 E (JPL Horizons), the
 * Sun near 22.69 S, 177.92 E (NOAA's solar calculator).
 */
const MOMENT = Date.parse("2026-12-08T00:00:00Z");

let port, home, engine, browser, page, external, errors, items;

async function prepare(p) {
  // Staged: the engine would open a tab in the PC's browser.
  await p.route((url) => url.pathname === "/api/open", (route) => route.fulfill({ status: 204 }));
  await p.addInitScript(() => {
    window.__policy = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      window.__policy.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
    // Staged: every view the page tells the engine is noted on its way out (and sent as it was).
    window.__views = [];
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function (data) {
      try {
        const message = JSON.parse(data);
        if (message.t === "view") window.__views.push({ at: performance.now(), center: message.center });
      } catch { /* not JSON: not a view */ }
      return send.call(this, data);
    };
  });
}

// ---------------------------------------------------------------- helpers

const text = async (selector) => ((await page.textContent(selector)) ?? "").replace(/\s+/g, " ").trim();
const attr = (selector, name) => page.getAttribute(selector, name);
const spin = () => page.evaluate(() => window.__maats.spin());
const sky = () => page.evaluate(() => window.__maats.sky.probe());
const engineState = () => page.evaluate(async () => (await (await fetch("/api/state")).json()));
const centre = () => page.evaluate(() => {
  const { map } = window.__maats;
  return { lon: map.getCenter().lng, lat: map.getCenter().lat, zoom: map.getZoom() };
});
/** The pointer off the map (on the left toolbar's empty foot): it touches nothing of the map. */
const pointerAway = () => page.mouse.move(30, 690);
/** Degrees from one longitude to the next, the short way (west is negative). */
const lonStep = (from, to) => ((((to - from) % 360) + 540) % 360) - 180;

async function until(happened, complaint, ms = 20000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, typeof complaint === "function" ? await complaint() : complaint);
    await sleep(50);
  }
}

async function globe(on) {
  if ((await attr("#globe-toggle", "aria-pressed")) !== String(on)) await page.click("#globe-toggle");
  await until(async () => (await page.evaluate(() => window.__maats.globe().projection)) === (on ? "globe" : "mercator"),
    "the projection did not change");
  await pointerAway();
  await mapSettled(page);
}

async function openDisplay() {
  if (!(await page.isVisible("#settings-panel"))) await page.click("#settings-open");
  await page.click("#settings-tab-display");
}

async function closeSettings() {
  if (await page.isVisible("#settings-panel")) await page.click("#settings-close");
  await until(async () => !(await page.isVisible("#settings-panel")), "Settings did not close");
}

async function state(wanted, complaint, ms = 20000) {
  await until(async () => (await spin()).state === wanted, async () => `${complaint}: ${JSON.stringify(await spin())}`, ms);
}

/** The middle of the map's box on the page. */
async function middle() {
  const box = await page.locator("#map").boundingBox();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/**
 * A fling: the pointer pressed beside the middle of the map, moved `dx`, `dy` pixels `moves` times with a pause of
 * 16 ms between, and let go while still moving (dx < 0: to the left, so the ground turns west). 24 pixels a move
 * starts it at a few hundred to 1,400 pixels a second, by how quickly Playwright's moves come on this PC.
 */
async function fling(dx, dy = 0, moves = 10) {
  const { x, y } = await middle();
  const fromX = x - dx * moves / 2, fromY = y - dy * moves / 2;
  await page.mouse.move(fromX, fromY);
  await page.mouse.down();
  for (let i = 1; i <= moves; i++) {
    await page.mouse.move(fromX + dx * i, fromY + dy * i);
    await sleep(16);
  }
  await page.mouse.up();
  // MapLibre ends the drag ("dragend", where Spin looks at the fling) in its next frame.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

/**
 * Notes, in the page, the middle of the map every frame, where it was when MapLibre ended the drag ("dragend") and
 * when, and whether a glide of MapLibre's own was under way just after that (MapLibre starts it in the same frame;
 * a timer of 0 ms comes once that frame is over).
 */
const watchMiddle = () => page.evaluate(() => {
  const { map } = window.__maats;
  const watch = window.__watch = { middles: [], releasedAt: null, released: null, glide: null, on: true };
  const frame = () => {
    if (!watch.on) return;
    const here = map.getCenter();
    watch.middles.push({ at: performance.now(), lng: here.lng, lat: here.lat });
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  map.once("dragend", () => {
    const here = map.getCenter();
    watch.releasedAt = performance.now();
    watch.released = { lng: here.lng, lat: here.lat };
    setTimeout(() => { watch.glide = map.isMoving(); }, 0);
  });
});

const stopWatching = () => page.evaluate(async () => {
  const watch = window.__watch;
  const deadline = performance.now() + 3000;
  while (watch.glide === null && performance.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
  watch.on = false;
  return { middles: watch.middles, releasedAt: watch.releasedAt, released: watch.released, glide: watch.glide };
});

/** How far the middle of the map moves over a time, in degrees of longitude (west negative), and its latitude and zoom. */
async function drift(ms) {
  const first = await centre();
  await sleep(ms);
  const last = await centre();
  return { lon: lonStep(first.lon, last.lon), lat: last.lat - first.lat, zoom: last.zoom - first.zoom };
}

/** The sky's canvas and the Moon's hidden (or shown again): the map's own pixels. */
const skyHidden = (hidden) => page.evaluate((hidden) => {
  for (const id of ["sky", "moon"]) document.getElementById(id).style.visibility = hidden ? "hidden" : "";
}, hidden);

/** The map's pixels as a picture (RGBA rows), worked out in the page from a screenshot of #map. */
async function mapPixels() {
  const png = await page.locator("#map").screenshot();
  return page.evaluate(async (base64) => {
    const image = new Image();
    image.src = `data:image/png;base64,${base64}`;
    await image.decode();
    const canvas = new OffscreenCanvas(image.width, image.height);
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    return { width: image.width, height: image.height, data: [...context.getImageData(0, 0, image.width, image.height).data] };
  }, png.toString("base64"));
}

const brightness = (data, at) => (data[at] + data[at + 1] + data[at + 2]) / 3;

/**
 * Where a star stands on the screen, worked out here on its own (not the page's sums): its J2000 place
 * brought to the date with Meeus's low-precision precession, sidereal time by the IAU 1982 formula, and a
 * pinhole camera looking at the earth's centre through the middle of the map, as MapLibre's globe does.
 */
function starOnScreen(raJ2000, decJ2000, ms, view) {
  const rad = Math.PI / 180;
  const days = (ms - Date.UTC(2000, 0, 1, 12)) / 86400000;
  const years = days / 365.25;
  const ra = raJ2000 + (3.075 + 1.336 * Math.sin(raJ2000 * rad) * Math.tan(decJ2000 * rad)) * years * 15 / 3600;
  const dec = decJ2000 + 20.04 * Math.cos(raJ2000 * rad) * years / 3600;
  const sidereal = (280.46061837 + 360.98564736629 * days) % 360;
  // The star's direction in the earth's frame: over longitude ra - sidereal.
  const lon = (ra - sidereal) * rad, lat = dec * rad;
  const s = [Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat)];
  const lc = view.lon * rad, pc = view.lat * rad;
  const c = [Math.cos(pc) * Math.cos(lc), Math.cos(pc) * Math.sin(lc), Math.sin(pc)];
  const east = [-Math.sin(lc), Math.cos(lc), 0];
  const north = [-Math.sin(pc) * Math.cos(lc), -Math.sin(pc) * Math.sin(lc), Math.cos(pc)];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const focal = view.height / 2 / Math.tan(view.fov / 2 * rad);
  const depth = -dot(s, c);
  return { x: view.width / 2 + focal * dot(s, east) / depth, y: view.height / 2 - focal * dot(s, north) / depth };
}

// ---------------------------------------------------------------- the tests

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  home = mkdtempSync(join(tmpdir(), "maats-sky-"));
  mkdirSync(join(home, "packs"));
  cpSync(join(TEST_HOME, "packs", "assets"), join(home, "packs", "assets"), { recursive: true });
  copyFileSync(join(TEST_HOME, "packs", "world-z5.pmtiles"), join(home, "packs", "world-z5.pmtiles"));
  tinyPacks(join(home, "packs"), "terrain-z7:terrain:7");
  port = await freePort();
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  ({ page, external, errors, items } = await openPage(browser, port, VIEWPORT, prepare));
  await page.evaluate((ms) => window.__maats.sky.clock(ms), MOMENT);
  await pointerAway();
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  if (home) rmSync(home, { recursive: true, force: true });
});

test("a: no Spin switch in Settings; on the globe it is still at first and listens cheaply; the old setting changes nothing", async () => {
  // The page opens on the flat map: no fling can start it there.
  const first = await spin();
  assert.equal(first.state, "flat");
  assert.equal(first.listening, true);
  assert.equal(first.steps, 0);
  assert.equal(first.flings, 0);
  assert.equal(first.speed, 0);
  await openDisplay();
  assert.equal(await page.locator("#settings-spin, #settings-globe, #settings-globe-label, #settings-spin-words").count(), 0);
  assert.doesNotMatch(await text("#settings-display"), /Spin the globe/);
  await shot(page, FOLDER, "a-settings-display", page.locator("#settings-panel"));
  await closeSettings();
  // On the globe, left alone: the map stays where it is.
  await globe(true);
  await goTo(page, 10, 25, 1.6);
  assert.equal((await spin()).state, "still");
  assert.equal((await drift(1500)).lon, 0);
  // The engine still keeps the old setting (old settings files load), but the window does not read it.
  const saved = await page.evaluate(async () => (await fetch("/api/settings", {
    method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ globe_spin: true }),
  })).status);
  assert.equal(saved, 200);
  await until(async () => (await engineState()).settings.globe_spin === true, "the old setting was not kept");
  assert.equal((await drift(1500)).lon, 0, "the old setting set it turning");
  assert.equal((await spin()).state, "still");
  await page.evaluate(() => fetch("/api/settings", {
    method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ globe_spin: false }),
  }));
  assert.equal((await spin()).steps, 0);
});

test("b: a fling sets it turning the fling's way, fast at first, then slower down to the slow speed; MapLibre's glide does not also run", async () => {
  // Moved here just before (the engine has just heard of this view: its next, while it turns, is 15 seconds off).
  await goTo(page, 12, 25, 1.6);
  await goTo(page, 10, 25, 1.6);
  await until(async () => Math.abs((await page.evaluate(() => window.__views.at(-1)?.center[0] ?? 0)) - 10) < 1e-6,
    "the view was not sent", 3000);
  // A fast fling to the left (the pointer moves left, a little down too): the ground turns west, from the speed it
  // was let go at, at most MapLibre's own 1,400 pixels a second.
  const before = await spin();
  await watchMiddle();
  await fling(-60, 10, 5);
  const flung = await spin();
  assert.equal(flung.state, "flung", `not flung: ${JSON.stringify(flung)}`);
  assert.ok(flung.speed >= 250 && flung.speed <= 1400, `let go at ${flung.speed} pixels a second`);
  assert.equal(flung.way, "west");
  assert.equal(flung.flings, before.flings + 1);
  await sleep(1000);
  const watched = await stopWatching();
  // MapLibre's own glide after the drag did not run: it is ended at the release, before a frame of it.
  assert.equal(watched.glide, false, "MapLibre's glide ran after the fling");
  // After the release the latitude stays where the drag left it (the glide would carry the drag's downward part on),
  // and the longitude moves one way only, a little every frame, never by more than the fastest speed allows.
  const after = watched.middles.filter((middle) => middle.at > watched.releasedAt);
  assert.ok(after.length > 20, `only ${after.length} frames in a second`);
  const most = 1400 / (512 * 2 ** (await centre()).zoom / 360) * 0.1 + 1e-6;
  let moved = 0, still = 0, turned = 0;
  for (let i = 0; i < after.length; i++) {
    assert.ok(Math.abs(after[i].lat - watched.released.lat) < 1e-6,
      `the latitude moved after the release: ${after[i].lat} from ${watched.released.lat}`);
    const step = lonStep(i === 0 ? watched.released.lng : after[i - 1].lng, after[i].lng);
    assert.ok(step >= 0, `it moved back east by ${step} degrees in a frame`);
    assert.ok(step <= most, `a step of ${step} degrees in a frame`);
    turned += step;
    if (step > 0) moved++; else still++;
  }
  assert.ok(moved >= after.length * 0.6, `it moved in ${moved} frames of ${after.length}`);
  // (Added up frame by frame: a fast fling turns it more than half way round in a second.)
  assert.ok(turned > 20, `it turned only ${turned} degrees in the first second`);
  // Slower and slower: the speed now is under that just after the release, and over the slow speed.
  const later = await spin();
  assert.equal(later.state, "flung");
  assert.ok(later.speed < flung.speed && later.speed > 10, `the speed went from ${flung.speed} to ${later.speed}`);
  console.log(`a fling: ${flung.speed} pixels a second at the release, ${later.speed} a second later; `
    + `${turned.toFixed(1)} degrees in that second (${moved} frames moved, ${still} not)`);
  // The frames while it turns fast (recorded; the PC draws them easily).
  const frames = await frameTimes(page, 2);
  console.log(`frames while it turns fast at 1366 x 768, zoom 1.6: ${JSON.stringify(frames)}`);
  assert.ok(frames.median < 34, `the median frame took ${frames.median} ms`);
  await shot(page, FOLDER, "b-flung");
  // Down to the slow speed (about 12 seconds from the fastest), still westward: about 1.5 degrees a second at world zoom.
  await state("turning", "it did not slow down to the slow speed", 20000);
  // Slowed down, the engine hears of the view at once (at the usual pace), not up to 15 seconds later.
  const settledAt = await page.evaluate(() => performance.now());
  await until(async () => {
    const told = await page.evaluate((after) => window.__views.filter((view) => view.at >= after - 300), settledAt);
    const here = await centre();
    return told.some((view) => Math.abs(lonStep(view.center[0], here.lon)) < 3);
  }, "the view where the fling slowed down did not reach the engine", 1500);
  // (The drag's up and down part moved the latitude, and MapLibre keeps the ball's size by changing the zoom with it.)
  const slowly = await spin();
  const slowSpeed = 1.5 * 512 * 2 ** (await centre()).zoom / 360;
  assert.ok(Math.abs(slowly.speed - slowSpeed) < 0.11, `the slow speed is ${slowly.speed} pixels a second, not ${slowSpeed}`);
  assert.equal(slowly.way, "west");
  const moving = await drift(2000);
  assert.ok(moving.lon > 1.5 && moving.lon < 4.5, `the middle moved ${moving.lon} degrees in 2 seconds`);
  assert.ok(Math.abs(moving.lat) < 1e-6 && Math.abs(moving.zoom) < 1e-9, `it moved more than sideways: ${JSON.stringify(moving)}`);
  await shot(page, FOLDER, "b-turning");
});

test("c: a click, the wheel, a key that moves the map, a flight or a new drag stops it, and it stays still", async () => {
  await goTo(page, 10, 25, 1.6);
  const { x, y } = await middle();
  await fling(-24);
  assert.equal((await spin()).state, "flung");

  // A click: stopped at the press, and it stays still.
  await page.mouse.move(x, y);
  await page.mouse.down();
  assert.equal((await spin()).state, "still");
  await page.mouse.up();
  await pointerAway();
  assert.equal((await drift(2500)).lon, 0, "it turned after a click");
  assert.equal((await spin()).way, null);

  // A fling to the right turns the ground east (as the earth turns); the wheel stops it.
  await fling(24);
  assert.equal((await spin()).state, "flung");
  assert.equal((await spin()).way, "east");
  await sleep(300);
  await page.mouse.move(x, y);
  await page.mouse.wheel(0, -200);
  assert.equal((await spin()).state, "still");
  await mapSettled(page);
  assert.equal((await drift(1500)).lon, 0, "it turned after the wheel");
  await goTo(page, 10, 25, 1.6);

  // A key that moves the map (its arrows slide it).
  await fling(-24);
  assert.equal((await spin()).state, "flung");
  await page.focus(".maplibregl-canvas");
  await page.keyboard.press("ArrowRight");
  await until(async () => (await spin()).state === "still", "the arrow key did not stop it", 2000);
  await mapSettled(page);
  assert.equal((await drift(1500)).lon, 0, "it turned after the key");

  // A flight, as the panels make one (News "Show on map", a hazard, a search): the flight wins and is not cut.
  await fling(-24);
  assert.equal((await spin()).state, "flung");
  await page.evaluate(() => window.__maats.map.flyTo({ center: [100, 10], zoom: 1.8, duration: 1500 }));
  await until(async () => (await spin()).state === "still", "a flight did not stop it", 2000);
  await mapSettled(page);
  const landed = await centre();
  assert.ok(Math.abs(landed.lon - 100) < 0.5 && Math.abs(landed.zoom - 1.8) < 1e-6, `the flight was cut: ${JSON.stringify(landed)}`);
  assert.equal((await drift(1500)).lon, 0, "it turned after the flight");
  await goTo(page, 10, 25, 1.6);

  // A new drag stops it at the press; let go slowly, it stays still and MapLibre's own small glide comes as usual.
  await fling(-24);
  assert.equal((await spin()).state, "flung");
  const flings = (await spin()).flings;
  await watchMiddle();
  await page.mouse.move(x, y);
  await page.mouse.down();
  assert.equal((await spin()).state, "still");
  for (let i = 1; i <= 12; i++) {
    await page.mouse.move(x - 3 * i, y);
    await sleep(16);
  }
  await page.mouse.up();
  const slow = await stopWatching();
  assert.equal(slow.glide, true, "MapLibre's own glide did not come after a slow drag");
  await mapSettled(page);
  assert.equal((await spin()).state, "still");
  assert.equal((await spin()).flings, flings, "a slow drag set it going");
  assert.equal((await drift(1500)).lon, 0, "it turned after a slow drag");
  // A drag held still before it is let go: no fling either.
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) {
    await page.mouse.move(x - 24 * i, y);
    await sleep(16);
  }
  await sleep(300);
  await page.mouse.up();
  await pointerAway();
  await mapSettled(page);
  assert.equal((await spin()).state, "still");
  assert.equal((await spin()).flings, flings, "a drag held still before the release set it going");
});

test("d: a ship or plane selected stops it; a fling with one selected (the drag lets the camera go) sets it going", async () => {
  await pointerAway();
  await page.keyboard.press("p");
  await until(async () => (await engineState()).layers.planes === true, "planes did not come on");
  await until(async () => items.size > 50, "no planes reported");
  await goTo(page, 10, 25, 1.6);
  await fling(-24);
  assert.equal((await spin()).state, "flung");
  // Chosen as the Ports panel chooses a ship at its berth (the bus's "fleet:select"): stopped at once.
  const id = [...items.values()].find((item) => item[1] === 1)[0];
  const now = await page.evaluate((id) => {
    window.__maats.bus.emit("fleet:select", { id });
    return window.__maats.spin().state;
  }, id);
  assert.equal(now, "still");
  await sleep(500);
  assert.equal((await spin()).state, "still");
  // A fling: the drag lets go of the followed plane (it stays selected, as after any drag), and the fling counts.
  await page.evaluate(() => window.__maats.map.jumpTo({ center: [10, 25], zoom: 1.6 }));
  const flings = (await spin()).flings;
  await fling(-24);
  assert.equal((await spin()).state, "flung", `a fling with a plane selected: ${JSON.stringify(await spin())}`);
  assert.equal((await spin()).flings, flings + 1);
  assert.equal(await page.evaluate(() => window.__maats.bus.latest("fleet:select")?.id), id, "the plane was let go of");
  assert.equal(await page.evaluate(() => window.__maats.fleet.following), false);
  // The plane let go of: it turns on; a click stops it.
  await page.evaluate(() => window.__maats.bus.emit("fleet:select", null));
  assert.equal((await spin()).state, "flung");
  const { x, y } = await middle();
  await page.mouse.click(x, y);
  assert.equal((await spin()).state, "still");
  await mapSettled(page);
  assert.equal((await drift(1500)).lon, 0);
  await pointerAway();
  await page.keyboard.press("p");
  await until(async () => (await engineState()).layers.planes === false, "planes did not go off");
});

test("e: the window minimised pauses it; seen or used again, it goes on at the slow speed", async () => {
  await goTo(page, 10, 25, 1.6);
  await fling(-24);
  assert.equal((await spin()).state, "flung");
  // Staged: the engine's word that the native window was minimised, as net.ts hands it on.
  await page.evaluate(() => window.__maats.bus.emit("window:minimised", { at: performance.now() }));
  assert.equal((await spin()).state, "hidden");
  assert.equal((await drift(1500)).lon, 0, "it turned while the window was minimised");
  assert.equal((await spin()).state, "hidden");
  // The window comes back (it gets the focus): it goes on at once, at the slow speed, the same way.
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await state("turning", "it did not go on once the window was back", 2000);
  const back = await spin();
  assert.equal(back.way, "west");
  assert.ok(back.speed > 6 && back.speed < 7, `back at ${back.speed} pixels a second`);
  const moving = await drift(1500);
  assert.ok(moving.lon > 1 && moving.lon < 3.5, `the middle moved ${moving.lon} degrees in 1.5 seconds`);
  // Minimised again, then the pointer moved over the map: someone is back, and it turns again at once.
  await page.evaluate(() => window.__maats.bus.emit("window:minimised", { at: performance.now() }));
  assert.equal((await spin()).state, "hidden");
  const box = await page.locator("#map").boundingBox();
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.3, { steps: 4 });
  await state("turning", "the pointer over the map did not bring it back", 2000);
  await pointerAway();
});

test("f: when Windows asks for less motion it never turns, and a fling does not set it going", async () => {
  assert.equal((await spin()).state, "turning");
  await page.emulateMedia({ reducedMotion: "reduce" });
  try {
    await state("reduced-motion", "less motion did not stop it", 3000);
    assert.equal((await drift(1500)).lon, 0, "it turned with less motion asked for");
    const flings = (await spin()).flings;
    await fling(-24);
    await mapSettled(page);
    assert.equal((await spin()).state, "reduced-motion");
    assert.equal((await spin()).flings, flings);
    assert.equal((await drift(1500)).lon, 0, "a fling set it turning with less motion asked for");
  } finally {
    await page.emulateMedia({ reducedMotion: "no-preference" });
  }
  // No longer asked: still, until the next fling.
  await state("still", "it was not still once less motion was no longer asked for", 3000);
  assert.equal((await drift(1500)).lon, 0);
});
test("g: the stars: only on the globe, behind the earth (never over its disc), at their true places", async () => {
  // The flat map: no sky at all.
  await globe(false);
  await goTo(page, 10, 25, 1.6);
  let seen = await sky();
  assert.equal(seen.drawn, false);
  assert.equal(await page.evaluate(() => document.getElementById("sky").hidden), true);
  // The ball, zoomed out: the sky is drawn, first in #map (under the map's canvas and deck.gl's).
  await globe(true);
  await goTo(page, 10, 25, 1.6);
  seen = await sky();
  assert.equal(seen.drawn, true);
  assert.equal(seen.testClock, true);
  assert.equal(seen.ms, Date.parse("2026-12-08T00:00:00Z"));
  // Round the ball at world zoom about a twentieth of the sky is in sight: some tens of stars, never the whole list.
  assert.ok(seen.stars > 30 && seen.stars < 400, `${seen.stars} stars drawn`);
  const order = await page.evaluate(() => {
    const map = document.getElementById("map");
    const sky = document.getElementById("sky");
    const kids = [...map.children];
    const style = getComputedStyle(sky);
    return {
      first: kids[0] === sky, beforeMap: kids.indexOf(sky) < kids.indexOf(map.querySelector(".maplibregl-canvas-container")),
      pointer: style.pointerEvents, hidden: sky.getAttribute("aria-hidden"),
    };
  });
  assert.deepEqual(order, { first: true, beforeMap: true, pointer: "none", hidden: "true" });

  // Pixels: with the sky and without it, the ball's disc is the same to the pixel; round it, stars.
  await pointerAway();
  await mapSettled(page);
  const withSky = await mapPixels();
  await skyHidden(true);
  const without = await mapPixels();
  await skyHidden(false);
  const disc = (await sky()).disc;
  let inside = 0, insideChanged = 0, outsideBright = 0;
  for (let y = 0; y < withSky.height; y++) {
    for (let x = 0; x < withSky.width; x++) {
      const at = 4 * (y * withSky.width + x);
      const away = Math.hypot(x + 0.5 - withSky.width / 2, y + 0.5 - withSky.height / 2);
      const differs = Math.abs(withSky.data[at] - without.data[at]) + Math.abs(withSky.data[at + 1] - without.data[at + 1])
        + Math.abs(withSky.data[at + 2] - without.data[at + 2]) > 6;
      if (away < disc - 2) {
        inside++;
        if (differs) insideChanged++;
      } else if (away > disc + 25 && differs && brightness(withSky.data, at) > 60) {
        outsideBright++;
      }
    }
  }
  assert.ok(inside > 100_000, `the disc has ${inside} pixels`);
  assert.equal(insideChanged, 0, `${insideChanged} pixels of the earth's disc changed with the sky`);
  assert.ok(outsideBright > 40, `only ${outsideBright} star pixels round the ball`);
  // The sky's own canvas (which the map's ball covers): nothing drawn on the disc, but the flat Moon (drawn here only without WebGL2) when it is behind the earth.
  const canvas = await page.evaluate(({ disc, moon }) => {
    const sky = document.getElementById("sky");
    const ratio = sky.width / sky.clientWidth;
    const { data } = sky.getContext("2d").getImageData(0, 0, sky.width, sky.height);
    let inside = 0, painted = 0, outside = 0;
    for (let y = 0; y < sky.height; y++) {
      for (let x = 0; x < sky.width; x++) {
        if (data[4 * (y * sky.width + x) + 3] === 0) continue;
        const cssX = (x + 0.5) / ratio, cssY = (y + 0.5) / ratio;
        if (moon && Math.hypot(cssX - moon.x, cssY - moon.y) <= moon.r + 2) continue;
        if (Math.hypot(cssX - sky.clientWidth / 2, cssY - sky.clientHeight / 2) < disc - 2) painted++;
        else outside++;
      }
    }
    for (let y = 0; y < sky.height; y++) {
      for (let x = 0; x < sky.width; x++) {
        if (Math.hypot((x + 0.5) / ratio - sky.clientWidth / 2, (y + 0.5) / ratio - sky.clientHeight / 2) < disc - 2) inside++;
      }
    }
    return { inside, painted, outside };
  }, { disc, moon: (await sky()).moon });
  assert.ok(canvas.inside > 100_000 && canvas.outside > 40, JSON.stringify(canvas));
  assert.equal(canvas.painted, 0, `${canvas.painted} pixels of the sky drawn on the earth's disc`);
  await shot(page, FOLDER, "g-stars-ops");

  // The disc is MapLibre's ball: the farthest a point of the equator lands from the middle (its own projection), and
  // where the ball's pixels end on the middle row, looking at a point of the equator.
  await goTo(page, 10, 0, 1.6);
  await pointerAway();
  await mapSettled(page);
  const edge = await page.evaluate(() => {
    const { map } = window.__maats;
    const middle = map.getCanvas().clientWidth / 2;
    let far = 0;
    for (let east = 0; east <= 100; east += 0.01) far = Math.max(far, map.project([10 + east, 0]).x - middle);
    return far;
  });
  const ballDisc = (await sky()).disc;
  assert.ok(Math.abs(edge - ballDisc) < 1, `the sky's disc is ${ballDisc} pixels, MapLibre's ball ${edge}`);
  await skyHidden(true);
  const bare = await mapPixels();
  await skyHidden(false);
  const row = Math.floor(bare.height / 2);
  // From well inside the ball outward: its edge is the sharpest step down in brightness (the sea to the air's faint glow).
  let ballEnds = 0, step = 0;
  for (let x = Math.floor(bare.width / 2 + ballDisc - 40); x < bare.width / 2 + ballDisc + 40; x++) {
    const down = brightness(bare.data, 4 * (row * bare.width + x - 1)) - brightness(bare.data, 4 * (row * bare.width + x));
    if (down > step) [ballEnds, step] = [x, down];
  }
  console.log(`the ball's edge on the middle row: ${ballEnds - bare.width / 2} pixels from the middle; the sky's disc ${ballDisc}`);
  assert.ok(Math.abs(ballEnds - bare.width / 2 - ballDisc) < 2,
    `the ball's pixels end ${ballEnds - bare.width / 2} pixels from the middle, the sky's disc is ${ballDisc}`);

  // Sirius where it truly is: just beside the ball, worked out here on its own.
  const sirius = { ra: 101.287, dec: -16.716 };
  // The view looks through the earth at a point of the sky 22 degrees west of Sirius. Seen through the earth, east
  // and west are the far side's turned round: Sirius stands to the left of the ball.
  const days = (MOMENT - Date.UTC(2000, 0, 1, 12)) / 86400000;
  const subLon = ((sirius.ra - (280.46061837 + 360.98564736629 * days)) % 360 + 540) % 360 - 180;
  const view = { lon: ((subLon + 180 - 22) % 360 + 540) % 360 - 180, lat: -sirius.dec };
  await goTo(page, view.lon, view.lat, 1.6);
  await pointerAway();
  const fov = await page.evaluate(() => window.__maats.map.getVerticalFieldOfView());
  const box = await page.locator("#map").boundingBox();
  const expected = starOnScreen(sirius.ra, sirius.dec, MOMENT, { ...view, width: box.width, height: box.height, fov });
  const picture = await mapPixels();
  let best = { at: null, light: 0 };
  for (let y = Math.round(expected.y) - 8; y <= Math.round(expected.y) + 8; y++) {
    for (let x = Math.round(expected.x) - 8; x <= Math.round(expected.x) + 8; x++) {
      const light = brightness(picture.data, 4 * (y * picture.width + x));
      if (light > best.light) best = { at: [x, y], light };
    }
  }
  assert.ok(expected.x < box.width / 2 - (await sky()).disc && expected.x > 0, `Sirius is expected at ${JSON.stringify(expected)}`);
  assert.ok(best.light > 180, `no bright star near ${JSON.stringify(expected)}: the brightest pixel there is ${JSON.stringify(best)}`);
  assert.ok(Math.hypot(best.at[0] + 0.5 - expected.x, best.at[1] + 0.5 - expected.y) < 4,
    `Sirius is drawn at ${best.at}, expected at ${expected.x.toFixed(1)}, ${expected.y.toFixed(1)}`);
  await shot(page, FOLDER, "g-sirius");

  // Subtle on a light look (Terrain) too, and gone when zoomed in far enough that the ball fills the window.
  await page.click('#toolbar-right button[data-style="terrain"]');
  await until(async () => (await page.evaluate(() => window.__maats.bus.latest("map:look")))?.style === "terrain", "Terrain was not drawn");
  await goTo(page, 10, 25, 1.6);
  await pointerAway();
  assert.equal((await sky()).drawn, true);
  await shot(page, FOLDER, "g-stars-terrain");
  await page.click('#toolbar-right button[data-style="ops"]');
  await goTo(page, 10, 25, 6);
  assert.equal((await sky()).drawn, false);
  assert.equal(await page.evaluate(() => document.getElementById("sky").hidden), true);
});

test("h: the Moon: a sphere in its true direction (its surface drawn on the Moon's own canvas); its card says where it is overhead", async () => {
  // The Moon at the made-up moment: overhead near 25.85 S, 164.67 E. Looking at the equator 90 degrees west of
  // that point, the Moon stands to the east (right) of the ball, below the middle (it is south of the equator).
  await globe(true);
  await goTo(page, 164.67 - 90, 0, 1.6);
  await pointerAway();
  const box = await page.locator("#map").boundingBox();
  const seen = await sky();
  assert.ok(seen.moon, "no Moon drawn");
  assert.equal(seen.moon.pointable, true);
  assert.ok(seen.moon.x > box.width / 2 + seen.disc && seen.moon.y > box.height / 2,
    `the Moon is drawn at ${JSON.stringify(seen.moon)}`);
  assert.ok(seen.moon.r > 12 && seen.moon.r < 40, `its radius ${seen.moon.r}`);
  // Where it is overhead, against JPL Horizons (25.88 S, 164.75 E) within 0.4 degree; its true distance.
  assert.ok(Math.abs(seen.moon.lat + 25.88) < 0.4 && Math.abs(seen.moon.lon - 164.75) < 0.4, JSON.stringify(seen.moon));
  assert.ok(seen.moon.km > 356_000 && seen.moon.km < 407_000);
  // Drawn grey: brighter than space round it, its colours nearly equal (the surface's own greys and browns).
  await until(async () => (await page.evaluate(() => window.__maats.moon())).opacity === 1, "the Moon did not come to full strength", 5000);
  const picture = await mapPixels();
  const at = 4 * (Math.round(seen.moon.y) * picture.width + Math.round(seen.moon.x));
  const [r, g, b] = picture.data.slice(at, at + 3);
  assert.ok(Math.max(r, g, b) - Math.min(r, g, b) < 25 && Math.max(r, g, b) > 35, `the Moon is not grey: ${r}, ${g}, ${b}`);
  // The card: the pointer onto the Moon.
  await page.mouse.move(box.x + seen.moon.x, box.y + seen.moon.y);
  await until(() => page.isVisible("#hover-card"), "no card over the Moon", 3000);
  assert.equal(await text("#hover-card .card-name"), "The Moon");
  assert.equal(await text("#hover-card .card-kind"), "The Moon is overhead at 25.85 S, 164.67 E");
  assert.match(await text("#hover-card .pairs"), /^Distance ?\d{3},\d00 km$/);
  assert.equal(await text("#hover-card .card-foot"), "Drawn much nearer than it is, so that it fits on the screen");
  assert.equal(await text("#hover-card .card-more"), "Click to look closer");
  await shot(page, FOLDER, "h-moon-card");
  // Off the Moon, the card goes.
  await pointerAway();
  await until(async () => !(await page.isVisible("#hover-card")), "the card stayed", 3000);
  // A click opens its close-up (tests/window/moon.test.mjs has the rest); Esc goes back.
  await page.mouse.click(box.x + seen.moon.x, box.y + seen.moon.y);
  await until(async () => (await page.evaluate(() => window.__maats.moon())).mode === "inspect", "a click on the Moon did not open its close-up", 3000);
  await page.waitForFunction(() => !window.__maats.map.isMoving(), null, { timeout: 5000 });
  await page.keyboard.press("Escape");
  await until(async () => (await page.evaluate(() => window.__maats.moon())).mode === "sky", "Esc did not close the close-up", 3000);
  await page.waitForFunction(() => !window.__maats.map.isMoving(), null, { timeout: 5000 });
  await pointerAway();
  // Behind the ball it cannot be pointed at: looking straight at the point opposite it, it is hidden in the middle.
  await goTo(page, 164.67 - 180, 25.85, 1.6);
  const behind = await sky();
  assert.ok(behind.moon === null || behind.moon.pointable === false, JSON.stringify(behind.moon));
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await sleep(300);
  assert.equal(await page.evaluate(() => window.__maats.bus.latest("sky:hover")), null);
  await pointerAway();
});

test("i: the Sun: a pale disc with a soft glow beside the ball when the view looks at the night side; its card", async () => {
  // The Sun at the made-up moment: overhead near 22.69 S, 177.92 E. The view looks through the earth at a point of
  // the sky 20 degrees west of the Sun (the middle of the map on the night side, near midnight): seen through the
  // earth, east and west are turned round, so the Sun stands to the left of the ball, clear of it.
  const sunLat = -22.69, sunLon = 177.92;
  const view = { lon: ((sunLon + 180 - 20) % 360 + 540) % 360 - 180, lat: -sunLat };
  await globe(true);
  await goTo(page, view.lon, view.lat, 1.6);
  await pointerAway();
  await mapSettled(page);
  const box = await page.locator("#map").boundingBox();
  const seen = await sky();
  assert.ok(seen.sun, "no Sun drawn");
  const sun = seen.sun;
  assert.equal(sun.clear, true);
  assert.ok(sun.x > sun.r && sun.x < box.width / 2 - seen.disc - sun.r && sun.y > sun.r && sun.y < box.height - sun.r,
    `the Sun is drawn at ${JSON.stringify(sun)}, the ball's disc ${seen.disc}`);
  // At the Moon's scale it is about 40 earth radii across at 973: about 50 pixels of radius at world zoom.
  assert.ok(sun.r > 35 && sun.r < 65, `its radius ${sun.r}`);
  assert.ok(Math.abs(sun.lat - sunLat) < 0.1 && Math.abs(sun.lon - sunLon) < 0.1, JSON.stringify(sun));
  assert.ok(sun.km > 147_000_000 && sun.km < 147_800_000, `its distance ${sun.km}`);
  // The Moon is then near the Sun in the sky (a day before new moon), so behind the ball here.
  assert.ok(seen.moon === null || seen.moon.inFront === false, JSON.stringify(seen.moon));

  // Pixels: bright pale yellow-white in the Sun; a soft glow round it; the ball's disc the same with and without it.
  const withSky = await mapPixels();
  await skyHidden(true);
  const without = await mapPixels();
  await skyHidden(false);
  const pixel = (picture, x, y) => {
    const at = 4 * (Math.round(y) * picture.width + Math.round(x));
    return picture.data.slice(at, at + 3);
  };
  for (const [dx, dy] of [[0, 0], [0.5, 0], [-0.5, 0], [0, 0.5], [0, -0.5]]) {
    const [r, g, b] = pixel(withSky, sun.x + dx * sun.r, sun.y + dy * sun.r);
    assert.ok(Math.min(r, g, b) > 195 && r >= g && g >= b && r - b >= 12 && r - b <= 70,
      `the Sun is not a pale yellow-white at ${dx}, ${dy} of its radius: ${r}, ${g}, ${b}`);
  }
  // Its glow, away from the ball: brighter than space without the sky, fainter than the Sun.
  const glowAt = [sun.x - 1.3 * sun.r, sun.y];
  const glow = brightness(pixel(withSky, ...glowAt), 0) - brightness(pixel(without, ...glowAt), 0);
  assert.ok(glow > 8 && glow < 150, `the glow at 1.3 radii adds ${glow} of brightness`);
  const beyond = [sun.x - (3 + 0.2) * sun.r, sun.y];
  const past = brightness(pixel(withSky, ...beyond), 0) - brightness(pixel(without, ...beyond), 0);
  assert.ok(past < 4, `the glow reaches past 3 radii (${past})`);
  let inside = 0, insideChanged = 0;
  for (let y = 0; y < withSky.height; y++) {
    for (let x = 0; x < withSky.width; x++) {
      if (Math.hypot(x + 0.5 - withSky.width / 2, y + 0.5 - withSky.height / 2) >= seen.disc - 2) continue;
      inside++;
      const at = 4 * (y * withSky.width + x);
      if (Math.abs(withSky.data[at] - without.data[at]) + Math.abs(withSky.data[at + 1] - without.data[at + 1])
        + Math.abs(withSky.data[at + 2] - without.data[at + 2]) > 6) insideChanged++;
    }
  }
  assert.ok(inside > 100_000, `the disc has ${inside} pixels`);
  assert.equal(insideChanged, 0, `${insideChanged} pixels of the earth's disc changed with the sky`);
  // The sky's own canvas: nothing of the Sun on the ball's disc (only the Moon may be there, behind the earth).
  const painted = await page.evaluate(({ disc, moon }) => {
    const sky = document.getElementById("sky");
    const ratio = sky.width / sky.clientWidth;
    const { data } = sky.getContext("2d").getImageData(0, 0, sky.width, sky.height);
    let painted = 0;
    for (let y = 0; y < sky.height; y++) {
      for (let x = 0; x < sky.width; x++) {
        if (data[4 * (y * sky.width + x) + 3] === 0) continue;
        const cssX = (x + 0.5) / ratio, cssY = (y + 0.5) / ratio;
        if (moon && Math.hypot(cssX - moon.x, cssY - moon.y) <= moon.r + 2) continue;
        if (Math.hypot(cssX - sky.clientWidth / 2, cssY - sky.clientHeight / 2) < disc - 2) painted++;
      }
    }
    return painted;
  }, { disc: seen.disc, moon: seen.moon });
  assert.equal(painted, 0, `${painted} pixels of the sky drawn on the earth's disc`);
  await shot(page, FOLDER, "i-sun-ops");

  // The card: the pointer onto the Sun.
  await page.mouse.move(box.x + sun.x, box.y + sun.y);
  await until(() => page.isVisible("#hover-card"), "no card over the Sun", 3000);
  assert.equal((await page.evaluate(() => window.__maats.bus.latest("sky:hover")))?.body, "sun");
  assert.equal(await text("#hover-card .card-name"), "The Sun");
  assert.equal(await text("#hover-card .card-kind"), "The Sun is overhead at 22.69 S, 177.92 E");
  assert.match(await text("#hover-card .pairs"), /^Distance ?147\.\d million km$/);
  assert.equal(await text("#hover-card .card-foot"), "Drawn much nearer than it is, at the Moon's scale");
  assert.equal(await page.evaluate(() => document.querySelector("#hover-card .card-head use")?.getAttribute("href")), "#i-sun");
  await shot(page, FOLDER, "i-sun-card");
  // On its glow but off its disc: no card.
  await page.mouse.move(box.x + sun.x - sun.r - 15, box.y + sun.y);
  await until(async () => !(await page.isVisible("#hover-card")), "the card stayed off the Sun", 3000);
  assert.equal(await page.evaluate(() => window.__maats.bus.latest("sky:hover")), null);
  // A click shows it too (a tap has no hover).
  await pointerAway();
  await page.mouse.click(box.x + sun.x, box.y + sun.y);
  await until(() => page.isVisible("#hover-card"), "a click on the Sun showed no card", 3000);
  assert.equal(await text("#hover-card .card-name"), "The Sun");
  await pointerAway();
  await until(async () => !(await page.isVisible("#hover-card")), "the card stayed", 3000);
  // On the ball's disc, on the Sun's side: the pointer is over the earth, never the Sun's.
  await page.mouse.move(box.x + box.width / 2 - seen.disc + 10, box.y + box.height / 2);
  await sleep(300);
  assert.equal(await page.evaluate(() => window.__maats.bus.latest("sky:hover")), null);
  await pointerAway();

  // On the Terrain look: the same Sun, its glow weaker.
  await page.click('#toolbar-right button[data-style="terrain"]');
  await until(async () => (await page.evaluate(() => window.__maats.bus.latest("map:look")))?.style === "terrain", "Terrain was not drawn");
  await pointerAway();
  await mapSettled(page);
  const light = await sky();
  assert.ok(light.sun && Math.abs(light.sun.x - sun.x) < 1, JSON.stringify(light.sun));
  const lightWith = await mapPixels();
  await skyHidden(true);
  const lightWithout = await mapPixels();
  await skyHidden(false);
  const lightGlow = brightness(pixel(lightWith, ...glowAt), 0) - brightness(pixel(lightWithout, ...glowAt), 0);
  console.log(`the glow at 1.3 radii adds ${glow} of brightness on Operations, ${lightGlow} on Terrain`);
  assert.ok(lightGlow > 0 && lightGlow < glow, `the glow on Terrain adds ${lightGlow}, on Operations ${glow}`);
  await shot(page, FOLDER, "i-sun-terrain");
  await page.click('#toolbar-right button[data-style="ops"]');
  await until(async () => (await page.evaluate(() => window.__maats.bus.latest("map:look")))?.style === "ops", "Operations was not drawn");

  // Behind the ball: looking straight at the point opposite the Sun, it is in the middle, hidden, not to be pointed at.
  await goTo(page, sunLon - 180, -sunLat, 1.6);
  const behind = await sky();
  assert.ok(behind.sun && behind.sun.clear === false, JSON.stringify(behind.sun));
  // Looking at the day side: the Sun is behind the camera, not drawn.
  await goTo(page, sunLon, sunLat, 1.6);
  assert.equal((await sky()).sun, null);
  // The flat map: no Sun.
  await globe(false);
  await goTo(page, view.lon, view.lat, 1.6);
  const flat = await sky();
  assert.equal(flat.drawn, false);
  assert.equal(flat.sun, null);
  await globe(true);
  assert.deepEqual(errors, []);
});

test("j: while it turns (the fast start too) the engine hears of the view only now and then; News and Hazards keep choosing what shows", async () => {
  await globe(true);
  // News and Hazards on (the made-up ones of --source fake): their pins and symbols are chosen for the view.
  await pointerAway();
  await page.keyboard.press("n");
  await until(async () => (await engineState()).layers.news === true, "News did not come on");
  await page.keyboard.press("z");
  await until(async () => (await engineState()).layers.hazards === true, "Hazards did not come on");
  await until(async () => (await page.evaluate(() => window.__maats.hazards.hazards())).length > 0, "no hazards came");
  await until(async () => (await page.evaluate(() => window.__maats.news.pins())).length > 0, "no news came");
  await goTo(page, 10, 25, 1.6);
  await fling(-24);
  await pointerAway();
  assert.equal((await spin()).state, "flung", `not flung: ${JSON.stringify(await spin())}`);

  // The views the engine hears of: one in 15 seconds at the most while it turns, fast at first (not two a second).
  const from = await page.evaluate(() => performance.now());
  const chosen = await page.evaluate(() => ({ news: window.__maats.news.choiceAt(), hazards: window.__maats.hazards.choiceAt() }));
  // While it turns fast, News and Hazards choose what shows four times a second (once a second at the slow speed),
  // so the side turning into view soon gets its pins and symbols.
  const choices = await page.evaluate(async () => {
    const seen = { news: new Set(), hazards: new Set() };
    const until = performance.now() + 1500;
    while (performance.now() < until) {
      seen.news.add(window.__maats.news.choiceAt());
      seen.hazards.add(window.__maats.hazards.choiceAt());
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    return { news: seen.news.size, hazards: seen.hazards.size, state: window.__maats.spin().state };
  });
  assert.equal(choices.state, "flung");
  assert.ok(choices.news >= 4 && choices.hazards >= 4, `chosen too seldom while it turned fast: ${JSON.stringify(choices)}`);
  await sleep(4500);
  assert.match((await spin()).state, /^(flung|turning)$/);
  const told = await page.evaluate((from) => window.__views.filter((view) => view.at > from).length, from);
  assert.ok(told <= 1, `the engine was told of ${told} views in 6 seconds of turning`);
  // News and Hazards chose again while it turned (once a second at the most), so the part turning into view gets its own.
  const again = await page.evaluate(() => ({ news: window.__maats.news.choiceAt(), hazards: window.__maats.hazards.choiceAt() }));
  assert.ok(again.news - chosen.news >= 1000 && again.hazards - chosen.hazards >= 1000,
    `not chosen again while it turned: ${JSON.stringify({ chosen, again })}`);

  // Stopped (here: the window minimised): the view where it stopped reaches the engine at once.
  const stoppedAt = await page.evaluate(() => {
    const before = performance.now();
    window.__maats.bus.emit("window:minimised", { at: before });
    return before;
  });
  assert.equal((await spin()).state, "hidden");
  const here = await centre();
  await until(async () => {
    const last = await page.evaluate((after) => window.__views.filter((view) => view.at >= after).at(-1), stoppedAt);
    return last !== undefined && Math.abs(lonStep(last.center[0], here.lon)) < 0.01;
  }, "the view where it stopped did not reach the engine", 3000);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await state("turning", "it did not go on once the window was back", 2000);
  await pointerAway();
  await page.keyboard.press("n");
  await until(async () => (await engineState()).layers.news === false, "News did not go off");
  await page.keyboard.press("z");
  await until(async () => (await engineState()).layers.hazards === false, "Hazards did not go off");
});

test("k: the flat map stops it; the page hidden pauses it; the pointer moving over the map leaves it turning", async () => {
  await goTo(page, 10, 25, 1.6);
  await fling(-24);
  assert.equal((await spin()).state, "flung");
  // The flat map: stopped; the ball again: still, until the next fling.
  await globe(false);
  await state("flat", "it did not stop on the flat map", 3000);
  assert.equal((await drift(1500)).lon, 0, "it turned on the flat map");
  // A fling on the flat map does nothing.
  const flings = (await spin()).flings;
  await fling(-24);
  await mapSettled(page);
  assert.equal((await spin()).state, "flat");
  assert.equal((await spin()).flings, flings);
  await globe(true);
  await goTo(page, 10, 25, 1.6);
  assert.equal((await spin()).state, "still");
  assert.equal((await drift(1500)).lon, 0, "it turned again back on the ball");
  // Zoomed in past where the ball turns flat: stopped too.
  await fling(24);
  assert.equal((await spin()).state, "flung");
  await page.evaluate(() => window.__maats.map.jumpTo({ zoom: 12.5 }));
  await until(async () => (await spin()).state === "flat", "zoomed in, it did not stop", 2000);
  await goTo(page, 10, 25, 1.6);
  assert.equal((await spin()).state, "still");

  // A fling to the right (the ground turns east), then the page hidden (a stand-in document.hidden and its event).
  await fling(24);
  assert.equal((await spin()).state, "flung");
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  try {
    assert.equal((await spin()).state, "hidden");
    assert.equal((await drift(1500)).lon, 0, "it turned while the page was hidden");
  } finally {
    await page.evaluate(() => {
      delete document.hidden;
      document.dispatchEvent(new Event("visibilitychange"));
    });
  }
  await state("turning", "it did not go on once the page was shown", 3000);

  // The pointer moved about over the map (space beside the ball, then across the ball) and a key that moves
  // nothing: it keeps turning (only a click, a drag or a zoom stops it).
  const box = await page.locator("#map").boundingBox();
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.2, { steps: 6 });
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5, { steps: 12 });
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.4, { steps: 12 });
  await page.keyboard.press("Shift");
  assert.equal((await spin()).state, "turning", "moving the pointer over the map stopped it");
  const before = await centre();
  for (let i = 0; i < 10; i++) {
    await page.mouse.move(box.x + box.width * (0.4 + 0.02 * i), box.y + box.height * (0.5 - 0.01 * i), { steps: 4 });
    await sleep(100);
  }
  assert.equal((await spin()).state, "turning", "moving the pointer over the map stopped it");
  const after = await centre();
  assert.ok(lonStep(before.lon, after.lon) < -1, `the middle moved ${lonStep(before.lon, after.lon)} degrees with the pointer moving over the map`);
  assert.ok(Math.abs(after.zoom - before.zoom) < 1e-9 && Math.abs(after.lat - before.lat) < 1e-6, "the pointer moved the map");
  // A click ends it.
  const { x, y } = await middle();
  await page.mouse.click(x, y);
  assert.equal((await spin()).state, "still");
  await pointerAway();
});

test("l: the map resized (the window resized or minimised, a panel opened) leaves it turning; the + key stops it; let go a little off north it turns back to north", async () => {
  await globe(true);
  await goTo(page, 10, 25, 1.6);
  await fling(-24);
  assert.equal((await spin()).state, "flung");
  // The window smaller, then back: MapLibre tells of a move, but the camera is where Spin put it.
  await page.setViewportSize({ width: 1100, height: 640 });
  await sleep(300);
  assert.equal((await spin()).state, "flung", "a smaller window stopped it");
  await page.setViewportSize(VIEWPORT);
  await sleep(300);
  assert.equal((await spin()).state, "flung", "a bigger window stopped it");
  // A side panel shown (the map narrower), then gone.
  const narrower = await page.evaluate(() => {
    const map = document.getElementById("map");
    const before = map.getBoundingClientRect().width;
    map.style.marginRight = "300px";
    return before;
  });
  await until(async () => (await page.evaluate(() => window.__maats.map.getCanvas().clientWidth)) < narrower - 200,
    "the map did not get narrower", 3000);
  await sleep(300);
  assert.equal((await spin()).state, "flung", "the map made narrower stopped it");
  await page.evaluate(() => { document.getElementById("map").style.marginRight = ""; });
  await sleep(300);
  // Minimised (the page made small as a minimised window may be), then back: it goes on, at the slow speed.
  await page.evaluate(() => window.__maats.bus.emit("window:minimised", { at: performance.now() }));
  assert.equal((await spin()).state, "hidden");
  await page.setViewportSize({ width: 400, height: 300 });
  await sleep(300);
  await page.setViewportSize(VIEWPORT);
  await sleep(300);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await state("turning", "it did not go on after the window was made small and back", 2000);
  const moving = await drift(1000);
  assert.ok(moving.lon > 0.5, `it moved only ${moving.lon} degrees after the resizes`);

  // The + key zooms (no wheel): stopped.
  await page.focus(".maplibregl-canvas");
  await page.keyboard.press("=");
  await until(async () => (await spin()).state === "still", "the + key did not stop it", 2000);
  await mapSettled(page);
  assert.equal((await drift(1500)).lon, 0, "it turned after the + key");

  // Let go 4 degrees off north: it eases back to north, as after any drag (MapLibre's bearingSnap is 7).
  await page.evaluate(() => window.__maats.map.jumpTo({ center: [10, 25], zoom: 1.6, bearing: 4 }));
  await fling(-24);
  assert.equal((await spin()).state, "flung");
  await sleep(600);
  assert.equal(await page.evaluate(() => window.__maats.map.getBearing()), 0, "not back to north after the fling");
  assert.equal((await spin()).state, "flung");
  // Turned well away from north, it keeps its turn.
  await page.mouse.click((await middle()).x, (await middle()).y);
  await page.evaluate(() => window.__maats.map.jumpTo({ center: [10, 25], zoom: 1.6, bearing: 30 }));
  await fling(-24);
  assert.equal((await spin()).state, "flung");
  await sleep(600);
  assert.ok(Math.abs((await page.evaluate(() => window.__maats.map.getBearing())) - 30) < 1e-9, "the turn changed");
  await page.mouse.click((await middle()).x, (await middle()).y);
  assert.equal((await spin()).state, "still");
  await page.evaluate(() => window.__maats.map.jumpTo({ bearing: 0 }));
  await pointerAway();
});

test("m: a fling is timed by the pointer, not by the frame: a busy moment at the release does not lose it", async () => {
  await globe(true);
  await goTo(page, 10, 25, 1.6);
  // Staged: the page kept busy for 250 ms just as the pointer comes up (as tiles coming in may), so MapLibre tells
  // of the release ("dragend") that much later.
  await page.evaluate(() => {
    const { map } = window.__maats;
    window.__busy = { upAt: null, dragEndAt: null };
    window.addEventListener("pointerup", (event) => {
      window.__busy.upAt = event.timeStamp;
      const until = performance.now() + 250;
      while (performance.now() < until) { /* busy */ }
    }, { capture: true, once: true });
    map.once("dragend", () => { window.__busy.dragEndAt = performance.now(); });
  });
  const flings = (await spin()).flings;
  await fling(-24);
  await until(async () => (await page.evaluate(() => window.__busy.dragEndAt)) !== null, "no dragend", 3000);
  const busy = await page.evaluate(() => window.__busy);
  assert.ok(busy.dragEndAt - busy.upAt > 200, `the release was told only ${busy.dragEndAt - busy.upAt} ms late`);
  const flung = await spin();
  assert.equal(flung.state, "flung", `the busy release lost the fling: ${JSON.stringify(flung)}`);
  assert.equal(flung.flings, flings + 1);
  await page.mouse.click((await middle()).x, (await middle()).y);
  assert.equal((await spin()).state, "still");
  await pointerAway();
});

test("n: a slow PC: the fast start is not judged; at the slow speed a slow map stops it for good, and the console says why", async () => {
  // A page of its own, opened afresh: the frames are judged once a page, the first 90 while it turns slowly.
  const main = page;
  const fresh = await openPage(browser, port, VIEWPORT, prepare);
  page = fresh.page;
  const said = [];
  const listen = (message) => { if (message.type() === "info") said.push(message.text()); };
  page.on("console", listen);
  // Staged: a frame of the test's own keeps every frame busy for 45 ms (a slow PC draws about 20 frames a second).
  const burn = (on) => page.evaluate((on) => {
    window.__burning = on;
    if (!on) return;
    const frame = () => {
      if (!window.__burning) return;
      const until = performance.now() + 45;
      while (performance.now() < until) { /* busy */ }
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }, on);
  try {
    await globe(true);
    await goTo(page, 10, 25, 1.6);
    await fling(-24);
    assert.equal((await spin()).state, "flung");
    // The fast start, slow frames and all (well over 90 of them): not judged.
    await burn(true);
    await sleep(6000);
    await burn(false);
    const fast = await spin();
    assert.equal(fast.slow, false, `judged slow in its fast start: ${JSON.stringify(fast)}`);
    assert.equal(fast.state, "flung");
    // At the slow speed (here: back from minimised), slow frames stop it for the rest of the page's life.
    await page.evaluate(() => window.__maats.bus.emit("window:minimised", { at: performance.now() }));
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await state("turning", "it did not go on at the slow speed", 2000);
    await burn(true);
    await state("slow", "slow frames at the slow speed did not stop it", 15000);
    await burn(false);
    assert.equal((await drift(1500)).lon, 0, "it turned on, judged slow");
    assert.ok(said.some((text) => /spin: stopped, the map was drawn too slowly/.test(text)), `the console said: ${JSON.stringify(said)}`);
    // No fling sets it going any more.
    const flings = (await spin()).flings;
    await fling(-24);
    await mapSettled(page);
    assert.equal((await spin()).state, "slow");
    assert.equal((await spin()).flings, flings);
    await globe(false);
    assert.deepEqual(fresh.errors, []);
  } finally {
    await burn(false);
    page.off("console", listen);
    await page.context().close();
    page = main;
  }
});

test("o: the credits name the stars and the Moon's surface while the globe is drawn; no page error, no policy violation, nothing leaves this PC", async () => {
  await page.click("#credits-button");
  await until(() => page.isVisible("#credits-panel"), "the credits did not open");
  const credits = await text("#credits-panel");
  assert.match(credits, /Stars: HYG Database v4\.4 by Astronexus\. Reduced to the stars of magnitude 4\.9 and brighter/);
  assert.match(credits, /CC BY-SA 4\.0/);
  assert.match(credits, /Moon surface: NASA's Scientific Visualization Studio, CGI Moon Kit/);
  await page.keyboard.press("Escape");
  await globe(false);
  assert.deepEqual(await page.evaluate(() => window.__policy), []);
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
});
