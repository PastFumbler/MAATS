// Tracking and looking around (docs/ARCHITECTURE.md, "Tracking and looking
// around"), on the real page in headless Edge against the real engine with
// the fake fleet.
//
// First every hand move of the map while something is tracked: the ones that
// slide or turn the map let go of it and the map stays where it was put; the
// zooms keep tracking and zoom round the tracked object, so that nothing jumps
// back afterwards ("snap" in the names below: each of these was tried against
// the window as it was before, see the section). Then a click that just misses
// a ship over a news circle, and the button "Center" on the tracking strip that
// takes the map back: its words and tip, where it stands at three window sizes,
// click, T, Esc, when it goes, and the ship's destination, which uses the same button.
//
//   cd window && npm run test:window
//
// Screenshots go to tests/artifacts/freelook/. Every name and position is made up.

import assert from "node:assert/strict";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  frameTimes, freePort, launchBrowser, mapSettled, openPage, shot, sleep, startTestEngine, stopEngine, TEST_HOME,
} from "./harness.mjs";
import { slidesSettled } from "./harness.mjs";

const FOLDER = "freelook";
const VIEWPORT = { width: 1366, height: 768 };
/** Moored, so that it stays still while the camera is measured; and a second fixed ship. */
const PILOT = "s:200000003", SILVER = "s:200000001";
const PILOT_NAME = "TESTWAVE PILOT", SILVER_NAME = "SILVER TESTWAVE";
/** The most a still object may be drawn away from the middle while the map zooms round it, in pixels. */
const STILL_PIXELS = 12;

let port, engine, browser, page, external, errors, items;
const extraPages = [];

const save = (name, locator, on = page) => shot(on, FOLDER, name, locator);
const text = async (selector, on = page) => (await on.textContent(selector)).replace(/\s+/g, " ").trim();
const visible = async (selector, on = page) => { await slidesSettled(on); return on.isVisible(selector); };
const tracked = (on = page) => on.evaluate(() => ({ id: window.__maats.fleet.selectedId, following: window.__maats.fleet.following }));
const zoomNow = (on = page) => on.evaluate(() => window.__maats.map.getZoom());

async function until(happened, complaint, ms = 10000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, complaint);
    await sleep(50);
  }
}

/** How far the object is drawn from the middle of the map, in pixels. */
const offMiddle = (id, on = page) => on.evaluate((id) => {
  const { map, fleet } = window.__maats;
  const at = map.project(fleet.positionOf(id));
  const box = map.getContainer();
  return Math.hypot(at.x - box.clientWidth / 2, at.y - box.clientHeight / 2);
}, id);

/**
 * Watches an object for `ms` milliseconds, frame by frame: the farthest it was
 * drawn from the middle of the map, whether the camera let go of it at any
 * moment, and how far it is at the end. Started before a gesture, awaited after it.
 */
const watchMiddle = (id, ms, on = page) => on.evaluate(([id, ms]) => new Promise((resolve) => {
  const { map, fleet } = window.__maats;
  const box = map.getContainer();
  let worst = 0, lost = false, last = 0;
  const started = performance.now();
  const frame = () => {
    const position = fleet.positionOf(id);
    if (position) {
      const at = map.project(position);
      last = Math.hypot(at.x - box.clientWidth / 2, at.y - box.clientHeight / 2);
      worst = Math.max(worst, last);
    }
    if (!fleet.following) lost = true;
    if (performance.now() - started < ms) requestAnimationFrame(frame);
    else resolve({ worst, lost, last });
  };
  requestAnimationFrame(frame);
}), [id, ms]);

/** A point of the map (page pixels) about (dx, dy) from its middle with no ship or plane within 25 pixels. */
const emptySpot = (dx, dy, on = page) => on.evaluate(([dx, dy, ids]) => {
  const { map, fleet } = window.__maats;
  const box = map.getContainer();
  const corner = box.getBoundingClientRect();
  const tries = [[dx, dy], [-dx, dy], [dx, -dy], [-dx, -dy], [dx * 0.6, dy * 1.5], [-dx * 0.6, -dy * 1.5],
    [dx * 1.3, dy * 0.4], [-dx * 1.3, -dy * 0.4]];
  for (const [ox, oy] of tries) {
    const x = box.clientWidth / 2 + ox, y = box.clientHeight / 2 + oy;
    const near = ids.some((id) => {
      const position = fleet.positionOf(id);
      if (!position) return false;
      const at = map.project(position);
      return Math.hypot(at.x - x, at.y - y) < 25;
    });
    if (!near) return { x: corner.left + x, y: corner.top + y };
  }
  return null;
}, [dx, dy, [...items.keys()]]);

async function layersOn(on, ...layers) {
  for (const layer of layers) {
    const button = `#toolbar-left [data-layer="${layer}"]`;
    if ((await on.getAttribute(button, "aria-pressed")) !== "true") await on.click(button);
  }
  await on.waitForFunction((layers) => layers.every((layer) =>
    document.querySelector(`#toolbar-left [data-layer="${layer}"]`).getAttribute("aria-pressed") === "true"), layers);
}

async function layersOff(on, ...layers) {
  for (const layer of layers) {
    const button = `#toolbar-left [data-layer="${layer}"]`;
    if ((await on.getAttribute(button, "aria-pressed")) === "true") await on.click(button);
  }
}

/** Tracks an object as a click on it would, close in, north up, and waits until the camera follows it. */
async function track(id, zoom = 7, on = page) {
  if ((await tracked(on)).id !== null) await stopTracking(on);
  await on.evaluate(([id, zoom]) => {
    const { map, fleet, bus } = window.__maats;
    map.jumpTo({ center: fleet.positionOf(id), zoom, bearing: 0, pitch: 0 });
    bus.emit("fleet:select", { id });
  }, [id, zoom]);
  await on.waitForFunction((id) => window.__maats.fleet.selectedId === id && window.__maats.fleet.following, id);
  await on.waitForFunction(() => !window.__maats.map.isMoving());
  await sleep(300);
}

async function stopTracking(on = page) {
  await on.evaluate(() => window.__maats.bus.emit("fleet:select", null));
  await on.waitForFunction(() => window.__maats.fleet.selectedId === null);
}

/** A drag of the map with the mouse, from a point without ships. */
async function drag(dx, dy, on = page) {
  const from = await emptySpot(-120, 60, on);
  await on.mouse.move(from.x, from.y);
  await on.mouse.down();
  await on.mouse.move(from.x + dx, from.y + dy, { steps: 10 });
  // A rest before letting go: no glide afterwards, the map is exactly where it was put.
  await sleep(300);
  await on.mouse.up();
  await on.waitForFunction(() => !window.__maats.map.isMoving());
}

/** The button's box, the map's box and the boxes of what must never be covered, in page pixels. */
const boxes = (on = page) => on.evaluate(() => {
  const box = (selector) => {
    const found = document.querySelector(selector);
    if (!found || found.hidden || getComputedStyle(found).display === "none") return null;
    const r = found.getBoundingClientRect();
    return r.width === 0 || r.height === 0 ? null : { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
  };
  return {
    button: box("#map-center"), map: box("#map"),
    strip: box("#tracking"),
    others: Object.fromEntries(["#strip-bottom", "#markets", "#toolbar-left", "#toolbar-right", "#alerts",
      "#strip-top", "#slot-notes", "#slot-alert", "#source-notes", "#ship-filter-note", "#dock-handle"].map((selector) => [selector, box(selector)])),
  };
});

const overlap = (a, b) => a && b && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/**
 * The button stands on the tracking strip's second line, at the top of the side panel (CHANGED in stage R1: it
 * stood at the bottom middle of the map), off the map and covering nothing named in boxes().
 */
async function placedWell(on, where) {
  const { button, map, strip, others } = await boxes(on);
  assert.ok(button, `${where}: no button`);
  assert.ok(strip, `${where}: no tracking strip`);
  assert.ok(button.left >= strip.left && button.right <= strip.right + 0.5 && button.top >= strip.top + strip.height / 3
    && button.bottom <= strip.bottom + 0.5, `${where}: the button is not on the strip: ${JSON.stringify({ button, strip })}`);
  assert.ok(button.left >= map.right - 0.5, `${where}: the button stands over the map: ${JSON.stringify({ button, map })}`);
  assert.ok(button.height >= 32 - 0.5, `${where}: the button is ${button.height} px high`);
  for (const [selector, other] of Object.entries(others)) {
    assert.ok(!overlap(button, other), `${where}: the button covers ${selector}`);
  }
  return { button, map };
}

function nothingLeftThisPc() {
  assert.deepEqual(external, [], "the page asked for something outside this machine");
}

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  rmSync(join(TEST_HOME, "settings.json"), { force: true });
  port = await freePort();
  engine = await startTestEngine(port);
  browser = await launchBrowser();
  ({ page, external, errors, items } = await openPage(browser, port, VIEWPORT));
  await layersOn(page, "ships");
  await page.waitForFunction(() => window.__maats.fleet.size().ships > 2900, null, { timeout: 20000 });
  errors.length = 0;
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
});

// ---------------------------------------------------------------- hand moves while tracking

test("snap a: the mouse wheel zooms round the tracked object and keeps tracking; nothing jumps back", async () => {
  await track(PILOT, 7);
  const spot = await emptySpot(260, 140);
  await page.mouse.move(spot.x, spot.y);
  const before = await zoomNow();
  const watching = watchMiddle(PILOT, 2500);
  await page.mouse.wheel(0, -300);
  const seen = await watching;
  const zoom = await zoomNow();
  assert.ok(zoom > before + 0.3, `the wheel did not zoom in: ${before} -> ${zoom}`);
  assert.equal(seen.lost, false, "the wheel let go of the tracked ship");
  assert.ok(seen.worst < STILL_PIXELS, `the ship was drawn ${seen.worst.toFixed(0)} px from the middle: the map jumped back`);
  // Out again, the same.
  const out = watchMiddle(PILOT, 2500);
  await page.mouse.wheel(0, 300);
  const seenOut = await out;
  assert.ok(!seenOut.lost && seenOut.worst < STILL_PIXELS, `zooming out: ${JSON.stringify(seenOut)}`);
  assert.deepEqual(await tracked(), { id: PILOT, following: true });
});

test("snap b: the arrow keys slide the map away and let go; the map stays where it was put", async () => {
  await track(PILOT, 7);
  await page.focus(".maplibregl-canvas");
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press("ArrowRight");
    await sleep(150);
  }
  await page.waitForFunction(() => !window.__maats.map.isMoving());
  await sleep(500);
  assert.deepEqual(await tracked(), { id: PILOT, following: false }, "the arrow keys did not let go");
  const away = await offMiddle(PILOT);
  assert.ok(away > 150, `the map did not slide: the ship is ${away.toFixed(0)} px from the middle`);
  await sleep(1200);
  assert.ok(Math.abs((await offMiddle(PILOT)) - away) < 3, "the map went back to the ship by itself");
  // Shift and an arrow key turns the map: a hand move as well.
  await track(PILOT, 7);
  await page.focus(".maplibregl-canvas");
  await page.keyboard.press("Shift+ArrowRight");
  await page.waitForFunction(() => !window.__maats.map.isMoving());
  assert.equal((await tracked()).following, false, "Shift and an arrow key did not let go");
});

test("snap c: + and - zoom round the tracked object and keep tracking", async () => {
  await track(PILOT, 7);
  await page.focus(".maplibregl-canvas");
  const watching = watchMiddle(PILOT, 1500);
  await page.keyboard.press("Equal");
  const seen = await watching;
  assert.ok(Math.abs((await zoomNow()) - 8) < 0.05, `+ zoomed to ${await zoomNow()}`);
  assert.ok(!seen.lost && seen.worst < STILL_PIXELS, `+: ${JSON.stringify(seen)}`);
  const out = watchMiddle(PILOT, 1500);
  await page.keyboard.press("Minus");
  const seenOut = await out;
  assert.ok(Math.abs((await zoomNow()) - 7) < 0.05, `- zoomed to ${await zoomNow()}`);
  assert.ok(!seenOut.lost && seenOut.worst < STILL_PIXELS, `-: ${JSON.stringify(seenOut)}`);
});

test("snap d: a double-click zooms in round the tracked object (not the pointer) and keeps tracking", async () => {
  await track(PILOT, 7);
  const spot = await emptySpot(240, -130);
  const watching = watchMiddle(PILOT, 1800);
  await page.mouse.dblclick(spot.x, spot.y);
  const seen = await watching;
  assert.ok(Math.abs((await zoomNow()) - 8) < 0.1, `a double-click zoomed to ${await zoomNow()}`);
  assert.equal(seen.lost, false, "a double-click let go");
  assert.ok(seen.worst < STILL_PIXELS, `the ship was drawn ${seen.worst.toFixed(0)} px from the middle: the map jumped back`);
  // Shift and a double-click zooms out, the same way.
  const out = watchMiddle(PILOT, 1800);
  await page.keyboard.down("Shift");
  await page.mouse.dblclick(spot.x, spot.y);
  await page.keyboard.up("Shift");
  const seenOut = await out;
  assert.ok(Math.abs((await zoomNow()) - 7) < 0.1, `Shift and a double-click zoomed to ${await zoomNow()}`);
  assert.ok(!seenOut.lost && seenOut.worst < STILL_PIXELS, `out: ${JSON.stringify(seenOut)}`);
});

test("snap e: a drag lets go, and the map stays where it was put", async () => {
  await track(PILOT, 7);
  await drag(200, 80);
  assert.deepEqual(await tracked(), { id: PILOT, following: false });
  const away = await offMiddle(PILOT);
  assert.ok(away > 150, `${away}`);
  await sleep(1200);
  assert.ok(Math.abs((await offMiddle(PILOT)) - away) < 3, "the map went back to the ship by itself");
});

test("snap f: turning the map with the right button lets go", async () => {
  await track(PILOT, 7);
  const spot = await emptySpot(150, 80);
  const opens = await page.evaluate(() => window.__maats.contextMenu.opens());
  await page.mouse.move(spot.x, spot.y);
  await page.mouse.down({ button: "right" });
  await page.mouse.move(spot.x + 90, spot.y, { steps: 10 });
  await page.mouse.up({ button: "right" });
  await page.waitForFunction(() => !window.__maats.map.isMoving());
  assert.ok(Math.abs(await page.evaluate(() => window.__maats.map.getBearing())) > 2, "the map did not turn");
  assert.equal((await tracked()).following, false, "turning the map did not let go");
  // A turn is no right-click: no menu (DESIGN.md 7.1 rule 3).
  await sleep(300);
  assert.equal(await page.evaluate(() => window.__maats.contextMenu.opens()), opens, "the right-drag turn opened the right-click menu");
  await page.evaluate(() => window.__maats.map.jumpTo({ bearing: 0 }));
});

test("snap g: Shift and a drag (zoom into a box) lets go", async () => {
  await track(PILOT, 7);
  const spot = await emptySpot(150, 80);
  await page.keyboard.down("Shift");
  await page.mouse.move(spot.x, spot.y);
  await page.mouse.down();
  await page.mouse.move(spot.x + 120, spot.y + 80, { steps: 8 });
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await page.waitForFunction(() => !window.__maats.map.isMoving());
  await sleep(300);
  assert.equal((await tracked()).following, false, "zooming into a box did not let go");
  assert.ok((await offMiddle(PILOT)) > 60, "the map did not go to the box");
});

test("snap h: fingers: one slides the map and lets go; two pinched apart zoom round the tracked object", async () => {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  const touch = (type, points) => cdp.send("Input.dispatchTouchEvent",
    { type, touchPoints: points.map(([x, y], id) => ({ x, y, id, radiusX: 2, radiusY: 2, force: 1 })) });
  try {
    await track(PILOT, 7);
    const spot = await emptySpot(-150, 60);
    await touch("touchStart", [[spot.x, spot.y]]);
    for (let step = 1; step <= 10; step++) {
      await touch("touchMove", [[spot.x + step * 18, spot.y + step * 6]]);
      await sleep(16);
    }
    await touch("touchEnd", []);
    await page.waitForFunction(() => !window.__maats.map.isMoving());
    assert.equal((await tracked()).following, false, "a finger sliding the map did not let go");
    assert.ok((await offMiddle(PILOT)) > 100, "the finger did not slide the map");

    // A pinch round a point well away from the middle, the fingers moving apart evenly (they do not slide).
    await track(PILOT, 7);
    const at = await emptySpot(200, 100);
    const zoomBefore = await zoomNow();
    const watching = watchMiddle(PILOT, 2500);
    await touch("touchStart", [[at.x - 30, at.y], [at.x + 30, at.y]]);
    for (let step = 1; step <= 12; step++) {
      await touch("touchMove", [[at.x - 30 - step * 8, at.y], [at.x + 30 + step * 8, at.y]]);
      await sleep(16);
    }
    await touch("touchEnd", []);
    const seen = await watching;
    assert.ok((await zoomNow()) > zoomBefore + 0.3, "the pinch did not zoom");
    assert.equal(seen.lost, false, "the pinch let go");
    assert.ok(seen.worst < STILL_PIXELS, `the ship was drawn ${seen.worst.toFixed(0)} px from the middle: the map jumped back`);
  } finally {
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false });
    await cdp.detach();
  }
});

// ---------------------------------------------------------------- a click that just misses

test("near miss: a click 4 px off a ship, inside a news circle's wide pick area, picks the ship", async () => {
  await stopTracking();
  await layersOn(page, "news");
  await page.waitForFunction(() => window.__maats.news.spots().length > 0, null, { timeout: 15000 });
  // A ship and a news circle that can be brought 13 px apart (the ships still dots), with the most room round the
  // ship: no other ship within 14 px of it, no other circle within 40 px.
  const pick = await page.evaluate((ids) => {
    const { map, fleet, news } = window.__maats;
    const zoom = map.getZoom();
    const spots = news.spots();
    const ships = ids.filter((id) => id.startsWith("s:")).map((id) => [id, fleet.positionOf(id)]).filter(([, p]) => p);
    const pixels = (a, b) => { const p = map.project(a), q = map.project(b); return Math.hypot(p.x - q.x, p.y - q.y); };
    let best = null;
    for (const spot of spots) {
      for (const [id, p] of ships) {
        const d = pixels(p, [spot.lon, spot.lat]);
        if (d === 0) continue;
        const target = zoom + Math.log2(13 / d);
        if (target < 3 || target > 8.3) continue;
        const k = 2 ** (target - zoom);
        let room = Infinity;
        for (const [other, q] of ships) if (other !== id) room = Math.min(room, pixels(p, q) * k);
        // (A sinking marker counts too: one that close would gather the circle into a group of hazards and news.)
        const crowded = room < 14 || [...spots, ...news.sinkings()].some((other) => other !== spot && pixels(p, [other.lon, other.lat]) * k < 40);
        if (!crowded && (!best || room > best.room)) best = { id, zoom: target, room, spot: [spot.lon, spot.lat] };
      }
    }
    return best;
  }, [...items.keys()]);
  assert.ok(pick, "no ship stands alone beside a news circle");
  await page.evaluate(({ id, zoom }) => window.__maats.map.jumpTo({ center: window.__maats.fleet.positionOf(id), zoom }), pick);
  await mapSettled(page);
  const where = await page.evaluate(({ id }) => {
    const { map, fleet, news } = window.__maats;
    const corner = map.getContainer().getBoundingClientRect();
    const ship = map.project(fleet.positionOf(id));
    const spot = news.spots().map((one) => ({ ...one, d: Math.hypot(one.x - corner.left - ship.x, one.y - corner.top - ship.y) }))
      .sort((a, b) => a.d - b.d)[0];
    const sx = corner.left + ship.x, sy = corner.top + ship.y;
    const ux = (spot.x - sx) / spot.d, uy = (spot.y - sy) / spot.d;
    return { ship: [sx, sy], spot: [spot.x, spot.y], d: spot.d, click: [sx + 4 * ux, sy + 4 * uy] };
  }, pick);
  assert.ok(where.d > 10 && where.d < 16, `the ship is ${where.d} px from the circle`);
  await page.mouse.move(where.click[0], where.click[1]);
  // The card under the pointer is the ship's too, and it stays (checked again a second later).
  await page.waitForFunction((id) => window.__maats.bus.latest("fleet:hover")?.id === id, pick.id, { timeout: 3000 });
  await sleep(1000);
  assert.equal(await page.evaluate(() => window.__maats.bus.latest("fleet:hover")?.id ?? null), pick.id, "the ship's card went");
  assert.equal(await page.evaluate(() => window.__maats.bus.latest("news:hover") ?? null), null, "a news card shows too");
  await save("near-miss-before-click");
  await page.mouse.click(where.click[0], where.click[1]);
  await sleep(400);
  const selected = await page.evaluate(() => ({ ship: window.__maats.fleet.selectedId, news: window.__maats.bus.latest("news:select")?.id ?? null }));
  assert.equal(selected.ship, pick.id, `the click picked ${JSON.stringify(selected)}, not the ship 4 px away`);
  await save("near-miss-ship-picked");
  // A click on the circle's halo, 9 px from its middle, with no ship or plane within 10 px, still opens the news.
  await stopTracking();
  await page.waitForFunction(() => !window.__maats.map.isMoving());
  await sleep(300);
  const now = await page.evaluate(([id, ids]) => {
    const { map, fleet, news } = window.__maats;
    const corner = map.getContainer().getBoundingClientRect();
    const at = map.project(fleet.positionOf(id));
    const ship = [corner.left + at.x, corner.top + at.y];
    const spot = news.spots().map((one) => ({ ...one, d: Math.hypot(one.x - ship[0], one.y - ship[1]) })).sort((a, b) => a.d - b.d)[0];
    const drawn = ids.map((other) => fleet.positionOf(other)).filter(Boolean).map((p) => map.project(p))
      .map((p) => [corner.left + p.x, corner.top + p.y]);
    for (let turn = 0; turn < 24; turn++) {
      const x = spot.x + 9 * Math.cos(turn * Math.PI / 12), y = spot.y + 9 * Math.sin(turn * Math.PI / 12);
      if (drawn.every(([px, py]) => Math.hypot(px - x, py - y) > 10)) return { x, y };
    }
    return null;
  }, [pick.id, [...items.keys()]]);
  assert.ok(now, "no free point on the circle's halo");
  await page.mouse.click(now.x, now.y);
  await sleep(600);
  const after = await page.evaluate(() => ({ ship: window.__maats.fleet.selectedId, news: window.__maats.bus.latest("news:select")?.id ?? null }));
  assert.ok(after.ship === null && after.news !== null, `a click on the circle, away from the ship: ${JSON.stringify({ after, now })}`);
  await layersOff(page, "news");
  await page.mouse.move(5, 5);
});

// ---------------------------------------------------------------- the way back

test("button a: letting go shows Center on the tracking strip, its tip 'Center on <name>'; following hides it", async () => {
  await track(PILOT, 7);
  assert.ok(!(await visible("#map-center")), "the button shows while the camera follows");
  await drag(200, 80);
  await page.waitForSelector("#map-center", { state: "visible" });
  assert.equal(await text("#map-center"), "Center");
  assert.equal(await page.getAttribute("#map-center", "data-tip"), `Center on ${PILOT_NAME}`);
  assert.equal(await page.getAttribute("#map-center", "aria-label"), `Center the map on ${PILOT_NAME} and follow it again`);
  assert.equal(await page.getAttribute("#map-center", "aria-keyshortcuts"), "T Escape");
  assert.equal(await page.locator("#map-center kbd, #details-stop kbd").count(), 0, "a key is printed on the button");
  // While it shows, Esc is its key, not Stop's.
  assert.equal(await page.getAttribute("#details-stop", "aria-keyshortcuts"), null);
  assert.equal(await page.$("#details-back"), null, "the old 'Back to the ship' button is still there");
  await placedWell(page, "1366 by 768, details docked");
  await save("a-button-1366");
  await save("a-button-close", page.locator("#map-center"));
});

test("button b: a click flies back calmly at the zoom the map had, follows again, and the button goes", async () => {
  // Looking around: further out, then the button.
  await page.mouse.move(700, 400);
  await page.mouse.wheel(0, 400);
  await page.waitForFunction(() => !window.__maats.map.isMoving());
  await sleep(600);
  assert.ok((await zoomNow()) < 6.6, "the wheel did not zoom out");
  assert.equal((await tracked()).following, false, "a zoom after letting go caught the ship again");
  const started = Date.now();
  await page.click("#map-center");
  assert.ok(!(await visible("#map-center")), "the button stayed during the flight");
  await page.waitForFunction(() => window.__maats.fleet.following, null, { timeout: 4000 });
  const took = Date.now() - started;
  assert.ok(took > 500 && took < 2500, `the flight took ${took} ms`);
  assert.ok(Math.abs((await zoomNow()) - 7) < 0.05, `back at zoom ${await zoomNow()}, not 7`);
  assert.ok((await offMiddle(PILOT)) < 3, "the ship is not in the middle");
  const seen = await watchMiddle(PILOT, 1200);
  assert.ok(!seen.lost && seen.worst < 3, `not followed after the flight: ${JSON.stringify(seen)}`);
  assert.ok(!(await visible("#map-center")));
  assert.ok(await visible("#details-stop"), "Stop went while the ship is still tracked");
  assert.equal(await page.getAttribute("#details-stop", "aria-keyshortcuts"), "Escape");
});

test("button c: T does the same; Esc does the same, and only the next Esc stops the tracking", async () => {
  await drag(-180, 60);
  await page.waitForSelector("#map-center", { state: "visible" });
  await page.keyboard.press("t");
  await page.waitForFunction(() => window.__maats.fleet.following, null, { timeout: 4000 });
  assert.ok(!(await visible("#map-center")));
  // T with nothing to bring back does nothing at all.
  await page.keyboard.press("t");
  await sleep(200);
  assert.deepEqual(await tracked(), { id: PILOT, following: true });

  await drag(160, -90);
  await page.waitForSelector("#map-center", { state: "visible" });
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => window.__maats.fleet.following, null, { timeout: 4000 });
  assert.equal((await tracked()).id, PILOT, "Esc stopped the tracking instead of bringing the ship back");
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => window.__maats.fleet.selectedId === null);
  assert.ok(!(await visible("#map-center")));
});

test("button d: it goes when the object is let go of, chosen again on the map, or another one is chosen", async () => {
  await track(PILOT, 7);
  await drag(200, 80);
  await page.waitForSelector("#map-center", { state: "visible" });
  await page.click("#details-stop");
  await page.waitForSelector("#map-center", { state: "hidden" });

  // Brought back near the middle by hand: it still does not follow by itself, the button stays.
  await track(PILOT, 7);
  await drag(200, 80);
  await drag(-200, -80);
  await sleep(500);
  assert.ok((await offMiddle(PILOT)) < 30, "the drag back did not bring the ship near the middle");
  assert.equal((await tracked()).following, false);
  assert.ok(await visible("#map-center"), "the button went when the ship came near the middle");

  // Clicked again on the map: followed again, the button goes.
  await drag(150, 0);
  const ship = await page.evaluate((id) => {
    const { map, fleet } = window.__maats;
    const corner = map.getContainer().getBoundingClientRect();
    const at = map.project(fleet.positionOf(id));
    return { x: corner.left + at.x, y: corner.top + at.y };
  }, PILOT);
  await page.mouse.click(ship.x, ship.y);
  await page.waitForFunction(() => window.__maats.fleet.following, null, { timeout: 3000 });
  await page.waitForSelector("#map-center", { state: "hidden" });

  // Another ship chosen: it is followed, no button.
  await drag(200, 80);
  await page.waitForSelector("#map-center", { state: "visible" });
  await page.evaluate((id) => window.__maats.bus.emit("fleet:select", { id }), SILVER);
  await page.waitForSelector("#map-center", { state: "hidden" });
  assert.deepEqual(await tracked(), { id: SILVER, following: true });
  await stopTracking();
});

test("button e: a hand move during the flight back stops it, the button comes back, and still knows the zoom", async () => {
  await track(PILOT, 7);
  await drag(250, 100);
  // Further out after letting go: the way back is to zoom 7, the zoom the map had when it let go.
  await page.mouse.move(700, 400);
  await page.mouse.wheel(0, 400);
  await page.waitForFunction(() => !window.__maats.map.isMoving());
  await sleep(600);
  assert.ok((await zoomNow()) < 6.6, "the wheel did not zoom out");

  // A drag during the flight back.
  await page.click("#map-center");
  await sleep(250);
  const from = await emptySpot(-100, 50);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 120, from.y, { steps: 6 });
  await page.mouse.up();
  await page.waitForFunction(() => !window.__maats.map.isMoving());
  await sleep(1500);
  assert.equal((await tracked()).following, false, "the flight back carried on after a drag");
  assert.ok(await visible("#map-center"), "the button did not come back");

  // An arrow key during the next flight back.
  await page.click("#map-center");
  await sleep(250);
  await page.focus(".maplibregl-canvas");
  await page.keyboard.press("ArrowLeft");
  await page.waitForFunction(() => !window.__maats.map.isMoving());
  await sleep(1500);
  assert.equal((await tracked()).following, false, "the flight back carried on after an arrow key");
  assert.ok(await visible("#map-center"), "the button did not come back after an arrow key");

  // Stopped twice halfway, the way back is still to the zoom of the first letting go.
  await page.click("#map-center");
  await page.waitForFunction(() => window.__maats.fleet.following, null, { timeout: 4000 });
  await page.waitForFunction(() => !window.__maats.map.isMoving());
  assert.ok(Math.abs((await zoomNow()) - 7) < 0.05, `back at zoom ${await zoomNow()}, not 7`);
  assert.ok((await offMiddle(PILOT)) < 3, "the ship is not in the middle");
  await stopTracking();
});

test("button j: a drag during a flight from the search box is kept: the object is chosen, not followed, and the button shows", async () => {
  // Another ship tracked first, so that the details panel is open already: when it opens it
  // narrows the map, and MapLibre drops a drag under way when the map changes size.
  await track(PILOT, 7);
  await page.evaluate(() => window.__maats.map.jumpTo({ center: [0, 30], zoom: 3, bearing: 0, pitch: 0 }));
  await page.waitForFunction(() => !window.__maats.map.isMoving());
  await page.evaluate((id) => {
    const [lon, lat] = window.__maats.fleet.positionOf(id);
    window.__maats.bus.emit("search:go", { id, kind: 0, lat, lon });
  }, SILVER);
  await sleep(200);
  await drag(250, 100);
  await until(async () => (await tracked()).id === SILVER, "the ship was not chosen after the flight", 6000);
  await sleep(1500);
  assert.deepEqual(await tracked(), { id: SILVER, following: false }, "the camera followed after the drag");
  const away = await offMiddle(SILVER);
  assert.ok(away > 40, `the map snapped back to the ship after the drag (${away.toFixed(0)} px from the middle, zoom ${(await zoomNow()).toFixed(2)})`);
  await page.waitForSelector("#map-center", { state: "visible" });
  assert.equal(await text("#map-center"), "Center");
  assert.equal(await page.getAttribute("#map-center", "data-tip"), `Center on ${SILVER_NAME}`);
  // The way back goes to the zoom the search flight was going to (10 for a ship).
  await page.click("#map-center");
  await page.waitForFunction(() => window.__maats.fleet.following, null, { timeout: 4000 });
  await page.waitForFunction(() => !window.__maats.map.isMoving());
  assert.ok(Math.abs((await zoomNow()) - 10) < 0.05, `back at zoom ${await zoomNow()}, not 10`);
  assert.ok((await offMiddle(SILVER)) < 3, "the ship is not in the middle");

  // Without a hand move the search box works as before: the object is chosen and followed.
  await stopTracking();
  await page.evaluate(() => window.__maats.map.jumpTo({ center: [0, 30], zoom: 3, bearing: 0, pitch: 0 }));
  await page.evaluate((id) => {
    const [lon, lat] = window.__maats.fleet.positionOf(id);
    window.__maats.bus.emit("search:go", { id, kind: 0, lat, lon });
  }, SILVER);
  await page.waitForFunction((id) => window.__maats.fleet.selectedId === id && window.__maats.fleet.following, SILVER, { timeout: 6000 });
  assert.ok(!(await visible("#map-center")), "the button shows after a search flight with no hand move");
  await stopTracking();
});

test("button f: the ship's destination uses the same button: Center flies back to the ship", async () => {
  await track(PILOT, 6);
  await page.waitForSelector("button#details-dest");
  await page.click("#details-dest");
  assert.deepEqual(await tracked(), { id: PILOT, following: false });
  await page.waitForSelector("#map-center", { state: "visible" });
  assert.equal(await page.getAttribute("#map-center", "data-tip"), `Center on ${PILOT_NAME}`);
  await page.waitForFunction(() => window.__maats.places.shown()?.landed === true, null, { timeout: 8000 });
  await placedWell(page, "destination on show");
  await save("f-destination");
  await page.click("#map-center");
  assert.equal(await page.evaluate(() => window.__maats.places.shown()), null, "the place stayed");
  await page.waitForFunction(() => window.__maats.fleet.following, null, { timeout: 5000 });
  await page.waitForFunction(() => !window.__maats.map.isMoving());
  assert.ok(Math.abs((await zoomNow()) - 6) < 0.05, `back at zoom ${await zoomNow()}, not 6`);
  // Esc as well, as before: the place goes, the map flies back; the next Esc stops the tracking.
  await page.click("#details-dest");
  await page.waitForFunction(() => window.__maats.places.shown()?.landed === true, null, { timeout: 8000 });
  await page.keyboard.press("Escape");
  assert.equal(await page.evaluate(() => window.__maats.places.shown()), null);
  await page.waitForFunction(() => window.__maats.fleet.following, null, { timeout: 5000 });
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => window.__maats.fleet.selectedId === null);
});

test("button g: with reduced motion the way back is a jump", async () => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  try {
    await track(PILOT, 7);
    await drag(220, 60);
    const started = Date.now();
    await page.click("#map-center");
    await page.waitForFunction(() => window.__maats.fleet.following, null, { timeout: 3000 });
    assert.ok(Date.now() - started < 500, `the map flew for ${Date.now() - started} ms instead of jumping`);
    assert.ok((await offMiddle(PILOT)) < 3);
  } finally {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await stopTracking();
  }
});

test("button h: where it stands: 1000 wide, 1920 by 1080, with the alert banner and the markets ribbon", async () => {
  for (const viewport of [{ width: 1000, height: 700 }, { width: 1920, height: 1080 }]) {
    const opened = await openPage(browser, port, viewport);
    extraPages.push(opened);
    const other = opened.page;
    await layersOn(other, "ships");
    await other.waitForFunction(() => window.__maats.fleet.size().ships > 2900, null, { timeout: 20000 });
    await track(PILOT, 7, other);
    await drag(160, 60, other);
    await other.waitForSelector("#map-center", { state: "visible" });
    const where = `${viewport.width} by ${viewport.height}`;
    await placedWell(other, where);
    await save(`h-button-${viewport.width}`, undefined, other);
    // A long name is cut short in the tip; a screen reader hears it whole; the button keeps its place.
    const longName = "TESTWAVE NORTHERN STAR OF THE BALTIC EXPRESS";
    await other.evaluate(([id, name]) => {
      const { fleet } = window.__maats;
      const item = [...fleet.itemOf(id)];
      item[9] = name;
      item[6] += 1;
      fleet.update([item]);
    }, [PILOT, longName]);
    await other.waitForFunction(() => document.querySelector("#map-center")?.dataset.tip.includes("…"), null, { timeout: 3000 });
    assert.equal(await other.getAttribute("#map-center", "data-tip"), "Center on TESTWAVE NORTHERN STAR…");
    assert.equal(await text("#map-center", other), "Center");
    assert.equal(await other.getAttribute("#map-center", "aria-label"), `Center the map on ${longName} and follow it again`);
    await placedWell(other, `${where}, long name`);
    await save(`h-long-name-${viewport.width}`, undefined, other);
    assert.ok(opened.external.length === 0, `${where}: the page asked for something outside this machine`);
    await other.context().close();
  }
  // The alert banner and the markets ribbon, on the main page.
  await track(PILOT, 7);
  await layersOn(page, "news", "markets");
  const ids = await page.evaluate(async () => {
    const reply = await fetch("/api/test/news", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ add: ["serious"] }),
    });
    return (await reply.json()).ids;
  });
  assert.ok(ids?.length, "no alert was made");
  await page.waitForSelector("#alerts", { state: "visible", timeout: 15000 });
  await page.waitForSelector("#markets", { state: "visible", timeout: 15000 });
  await drag(160, 60);
  await page.waitForSelector("#map-center", { state: "visible" });
  await sleep(400);
  await placedWell(page, "alert banner and markets ribbon");
  await save("h-banner-and-ribbon");
  await page.click("#alert-close");
  await layersOff(page, "news", "markets");
  await stopTracking();
});

test("button i: the frame rate is the same while the button shows among 3,000 ships", async () => {
  await track(PILOT, 6);
  await drag(150, 40);
  await page.waitForSelector("#map-center", { state: "visible" });
  await mapSettled(page);
  const view = await page.evaluate(() => ({ center: window.__maats.map.getCenter().toArray(), zoom: window.__maats.map.getZoom() }));
  const showing = await frameTimes(page, 4);
  await stopTracking();
  await page.evaluate((view) => window.__maats.map.jumpTo(view), view);
  await mapSettled(page);
  const without = await frameTimes(page, 4);
  const line = (name, f) => `${name}: median ${f.median.toFixed(1)} ms, 99th percentile ${f.p99.toFixed(1)} ms over ${f.frames} frames`;
  console.log("frames in the same view, 1366 by 768:");
  console.log(line("  nothing tracked", without));
  console.log(line("  tracked, let go, the button showing", showing));
  assert.ok(showing.median <= without.median + 3, `the button costs frames: ${showing.median.toFixed(1)} ms against ${without.median.toFixed(1)} ms`);
});

test("z: nothing left this PC, and nothing went wrong", async () => {
  nothingLeftThisPc();
  for (const opened of extraPages) {
    assert.deepEqual(opened.errors, [], "an error on a page of another size");
  }
  // (The fake photo service has one picture that is missing on purpose: a ship's photo is not what is tested here.)
  assert.deepEqual(errors.filter((line) => !/photo-sample\/missing|Failed to load resource/.test(line)), []);
});
