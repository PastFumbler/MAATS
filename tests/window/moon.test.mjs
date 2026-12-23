// The Moon in true depth and its close-up in the window (docs/ARCHITECTURE.md,
// "The Moon" and "Looking at the Moon"): the real page in headless Edge
// against the real engine with --source fake, in a scratch data folder of its
// own (a COPY of the test pack's fonts, symbols and small street map). Nothing
// is written to tests/data, and the folder is deleted at the end.
//
// The sky's time is the test's: window.__maats.sky.clock(ms) stands in for the
// real clock (a made-up moment, 16 December 2026 at 12:00 UTC, the Moon near
// its first quarter), so where the Moon is, and how it is lit, is known; the
// probe window.__maats.moon() says where it is drawn and how strongly. Staged
// inside the test, each marked where it is used: POST /api/open is answered
// (204) so that no browser tab opens; a ship chosen is the bus's
// "fleet:select" and a search result the bus's "search:go", as the search box
// sends them; less motion is asked for with Playwright's emulateMedia; and a PC
// without WebGL2 is a page whose Moon canvas gets no WebGL2 context.
//
//   cd window && node --test --test-concurrency=1 --test-timeout=600000 ../tests/window/moon.test.mjs
//
// Screenshots go to tests/artifacts/moon/.

import assert from "node:assert/strict";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  freePort, goTo, launchBrowser, mapSettled, openPage, shot, sleep, startTestEngine, stopEngine, TEST_HOME,
} from "./harness.mjs";

const FOLDER = "moon";
const VIEWPORT = { width: 1366, height: 768 };
/** A made-up moment: 16 December 2026, 12:00 UTC (the Moon a little before its first quarter). */
const MOMENT = Date.parse("2026-12-16T12:00:00Z");

let port, home, engine, browser, page, external, errors, items;

async function prepare(p) {
  // Staged: the engine would open a tab in the PC's browser.
  await p.route((url) => url.pathname === "/api/open", (route) => route.fulfill({ status: 204 }));
  await p.addInitScript(() => {
    window.__policy = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      window.__policy.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
  });
}

// ---------------------------------------------------------------- helpers

const text = async (selector) => ((await page.textContent(selector)) ?? "").replace(/\s+/g, " ").trim();
const attr = (selector, name) => page.getAttribute(selector, name);
const moon = () => page.evaluate(() => window.__maats.moon());
const sky = () => page.evaluate(() => window.__maats.sky.probe());
const camera = () => page.evaluate(() => {
  const { map } = window.__maats;
  return { lon: map.getCenter().lng, lat: map.getCenter().lat, zoom: map.getZoom(), bearing: map.getBearing() };
});
/** The pointer off the map (on the left toolbar's empty foot): it touches nothing of the map. */
const pointerAway = () => page.mouse.move(30, 690);
const nextFrames = () => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));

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

/** The map's box on the page. */
const mapBox = () => page.locator("#map").boundingBox();

/** The map looking at a point `east`, `north` degrees from the point under the Moon, at a zoom; the Moon at full strength. */
async function nearMoon(east, north, zoom) {
  const { lon, lat } = await moon();
  await goTo(page, lon + east, lat + north, zoom);
  await pointerAway();
  await until(async () => (await moon()).opacity === (await moon()).target, async () => `the Moon did not settle: ${JSON.stringify(await moon())}`, 5000);
}

/** The Moon at rest in front of the earth, over its disc, off the middle (in front at world zoom). */
async function moonInFront() {
  await nearMoon(-6, 3, 1.6);
  const seen = await moon();
  assert.equal(seen.inFront, true, JSON.stringify(seen));
  assert.equal(seen.opacity, 1, JSON.stringify(seen));
  return seen;
}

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
const pixel = (picture, x, y) => {
  const at = 4 * (Math.round(y) * picture.width + Math.round(x));
  return picture.data.slice(at, at + 3);
};
const difference = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
const moonHidden = (hidden) => page.evaluate((hidden) => { document.getElementById("moon").style.visibility = hidden ? "hidden" : ""; }, hidden);

/** Clicks the Moon (in front, at rest) and waits until the close-up has flown in. */
async function openCloseUp() {
  const seen = await moonInFront();
  const box = await mapBox();
  await page.mouse.click(box.x + seen.x, box.y + seen.y);
  await until(async () => (await moon()).mode === "inspect", "the close-up did not open", 3000);
  await page.waitForFunction(() => !window.__maats.map.isMoving(), null, { timeout: 5000 });
  await nextFrames();
  return seen;
}

/** Closes the close-up with Esc (if open) and waits for the flight back. */
async function closeCloseUp() {
  if ((await moon()).mode === "inspect") await page.keyboard.press("Escape");
  await until(async () => (await moon()).mode === "sky", "the close-up did not close", 3000);
  await page.waitForFunction(() => !window.__maats.map.isMoving(), null, { timeout: 5000 });
  await pointerAway();
}

/** The map's handlers, on or off. */
const handlers = () => page.evaluate(() => {
  const { map } = window.__maats;
  return Object.fromEntries(["dragPan", "scrollZoom", "boxZoom", "dragRotate", "keyboard", "doubleClickZoom", "touchZoomRotate"]
    .map((name) => [name, map[name].isEnabled()]));
});

/** The zoom the close-up flies to (the camera 0.608 earth radii beyond the Moon for this map's height). */
const closeUpZoom = () => page.evaluate(() => {
  const { map } = window.__maats;
  const { lat } = window.__maats.moon();
  const height = map.getContainer().clientHeight;
  const focal = 0.5 / Math.tan(map.getVerticalFieldOfView() * Math.PI / 360) * height;
  const gap = 0.1 / Math.sin(Math.atan(0.5 * height / 2 / focal));
  return Math.log2(focal / (2.5 + gap - 1) * 2 * Math.PI * Math.cos(lat * Math.PI / 180) / 512);
});

// ---------------------------------------------------------------- the tests

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  home = mkdtempSync(join(tmpdir(), "maats-moon-"));
  mkdirSync(join(home, "packs"));
  cpSync(join(TEST_HOME, "packs", "assets"), join(home, "packs", "assets"), { recursive: true });
  copyFileSync(join(TEST_HOME, "packs", "world-z5.pmtiles"), join(home, "packs", "world-z5.pmtiles"));
  port = await freePort();
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  ({ page, external, errors, items } = await openPage(browser, port, VIEWPORT, prepare));
  await page.evaluate((ms) => window.__maats.sky.clock(ms), MOMENT);
  await globe(true);
  // Its pictures come from the engine (the colours and the relief) before anything is looked at.
  await page.waitForFunction(() => window.__maats.moon().texture !== "none" && window.__maats.moon().relief, null, { timeout: 20000 });
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  if (home) rmSync(home, { recursive: true, force: true });
});

test("a: in front of the earth's disc the Moon is drawn over it, with its surface; looking at the opposite point it is hidden", async () => {
  // Its canvas: in MapLibre's top left corner just after deck.gl's box (over the ships, under every panel), no pointer.
  const place = await page.evaluate(() => {
    const canvas = document.getElementById("moon");
    return {
      corner: canvas.parentElement.classList.contains("maplibregl-ctrl-top-left"),
      afterDeck: Boolean(canvas.previousElementSibling?.querySelector("canvas")),
      pointer: getComputedStyle(canvas).pointerEvents, hidden: canvas.getAttribute("aria-hidden"), tab: canvas.tabIndex,
    };
  });
  assert.deepEqual(place, { corner: true, afterDeck: true, pointer: "none", hidden: "true", tab: -1 });
  const seen = await moonInFront();
  assert.equal(seen.webgl, true);
  assert.equal(seen.drawn, true);
  assert.equal(seen.pointable, true);
  assert.ok(seen.texture === "2k" || seen.texture === "4k", seen.texture);
  const disc = (await sky()).disc;
  const box = await mapBox();
  assert.ok(Math.hypot(seen.x - box.width / 2, seen.y - box.height / 2) < disc - seen.r,
    `the Moon at ${seen.x}, ${seen.y} (radius ${seen.r}) is not over the disc (${disc})`);
  assert.ok(seen.r > 20 && seen.r < 60, `its radius ${seen.r}`);
  // Pixels: over the earth's dark blue, a lit grey surface (with the Moon's canvas hidden, the earth again).
  const withMoon = await mapPixels();
  await moonHidden(true);
  const without = await mapPixels();
  await moonHidden(false);
  let changed = 0, bright = 0, total = 0, colours = new Set();
  for (let y = Math.round(seen.y - seen.r * 0.9); y <= seen.y + seen.r * 0.9; y++) {
    for (let x = Math.round(seen.x - seen.r * 0.9); x <= seen.x + seen.r * 0.9; x++) {
      if (Math.hypot(x - seen.x, y - seen.y) > seen.r * 0.9) continue;
      total++;
      const [r, g, b] = pixel(withMoon, x, y);
      if (difference([r, g, b], pixel(without, x, y)) > 30) changed++;
      if (Math.min(r, g, b) > 110 && Math.max(r, g, b) - Math.min(r, g, b) < 40) bright++;
      colours.add(`${r >> 3},${g >> 3},${b >> 3}`);
    }
  }
  assert.ok(changed > total * 0.95, `${changed} of ${total} pixels of the Moon differ from the earth behind it`);
  assert.ok(bright > total * 0.2, `only ${bright} of ${total} pixels are a lit grey`);
  // A surface, not a flat disc: many shades.
  assert.ok(colours.size > 40, `only ${colours.size} shades on the Moon`);
  await shot(page, FOLDER, "a-in-front");
  // Looking at the point opposite it: behind the earth, not drawn, not to be pointed at.
  await nearMoon(180, 0, 1.6);
  const { lat } = await moon();
  await nearMoon(180, -2 * lat, 1.6);
  const behind = await moon();
  assert.equal(behind.inFront, false);
  assert.equal(behind.drawn, false);
  assert.equal(behind.pointable, false);
  await shot(page, FOLDER, "a-behind");
  assert.deepEqual(errors, []);
});

test("b: half hidden behind the earth's edge: the earth inside its disc, the Moon outside it, and that crescent has the card", async () => {
  // Turned away until the Moon's middle sits on the edge of the earth's disc, behind it.
  const box = await mapBox();
  let best = null;
  for (let east = 95; east <= 150; east += 1) {
    const { lon, lat } = await moon();
    await page.evaluate(([lon, lat]) => window.__maats.map.jumpTo({ center: [lon, lat], zoom: 1.6 }), [lon - east, lat]);
    await nextFrames();
    const seen = await moon();
    const disc = (await sky()).disc;
    const away = Math.hypot(seen.x - box.width / 2, seen.y - box.height / 2) - disc;
    if (!seen.inFront && (best === null || Math.abs(away) < Math.abs(best.away))) best = { east, away };
  }
  assert.ok(best && Math.abs(best.away) < 3, JSON.stringify(best));
  await nearMoon(-best.east, 0, 1.6);
  const seen = await moon();
  const disc = (await sky()).disc;
  assert.equal(seen.inFront, false);
  assert.equal(seen.drawn, true);
  // Along the line from the middle of the ball through the Moon's middle: just inside the disc the earth, just outside
  // the Moon.
  const dx = (seen.x - box.width / 2), dy = (seen.y - box.height / 2);
  const length = Math.hypot(dx, dy);
  const at = (from) => [box.width / 2 + dx / length * from, box.height / 2 + dy / length * from];
  const withMoon = await mapPixels();
  await moonHidden(true);
  const without = await mapPixels();
  await moonHidden(false);
  const inside = difference(pixel(withMoon, ...at(disc - 4)), pixel(without, ...at(disc - 4)));
  const outside = difference(pixel(withMoon, ...at(disc + 4)), pixel(without, ...at(disc + 4)));
  assert.ok(inside < 12, `the Moon shows ${inside} inside the earth's disc`);
  assert.ok(outside > 30, `the Moon shows only ${outside} outside the earth's disc`);
  await shot(page, FOLDER, "b-half-hidden");
  // The crescent that shows has the card, with "Click to look closer"; the earth beside it has none.
  const [cx, cy] = at(disc + Math.min(8, seen.r * 0.5));
  await page.mouse.move(box.x + cx, box.y + cy);
  await until(() => page.isVisible("#hover-card"), "no card over the Moon's crescent", 3000);
  assert.equal(await text("#hover-card .card-name"), "The Moon");
  assert.equal(await text("#hover-card .card-more"), "Click to look closer");
  const [ex, ey] = at(disc - 10);
  await page.mouse.move(box.x + ex, box.y + ey);
  await until(async () => (await page.evaluate(() => window.__maats.bus.latest("sky:hover"))) === null, "the card stayed on the earth", 3000);
  await pointerAway();
});

test("c: zooming in through the Moon in steps: it fades out before the camera reaches it, and nothing goes wrong", async () => {
  const { lon, lat } = await moon();
  const height = (await mapBox()).height;
  // The camera passes the Moon's middle (2.5 earth radii out) at this zoom.
  const passes = await page.evaluate(([lat, height]) => {
    const focal = 0.5 / Math.tan(window.__maats.map.getVerticalFieldOfView() * Math.PI / 360) * height;
    return Math.log2(focal / 1.5 * 2 * Math.PI * Math.cos(lat * Math.PI / 180) / 512);
  }, [lat, height]);
  const seen = [];
  for (let zoom = 1.6; zoom <= passes + 0.6; zoom += 0.1) {
    await page.evaluate(([lon, lat, zoom]) => window.__maats.map.jumpTo({ center: [lon, lat], zoom }), [lon, lat, zoom]);
    await nextFrames();
    const probe = await moon();
    seen.push({ zoom, target: probe.fade ? probe.fade.opacity : 0, near: probe.fade?.near ?? 0, drawn: probe.drawn, r: probe.r });
  }
  console.log(seen.map((step) => `${step.zoom.toFixed(1)}: ${step.target.toFixed(2)}${step.drawn ? "" : " (not drawn)"}`).join(", "));
  // Full strength at world zoom, gone (it would hide the middle) well before the camera gets there, and never back.
  assert.equal(seen[0].target, 1);
  const gone = seen.findIndex((step) => step.target === 0);
  assert.ok(gone > 0 && seen[gone].zoom < passes - 0.2, `gone at ${seen[gone]?.zoom}, the camera passes at ${passes}`);
  assert.ok(seen.slice(gone).every((step) => step.target === 0), "it came back on the way in");
  // Past it: nothing drawn.
  assert.equal(seen[seen.length - 1].drawn, false);
  assert.deepEqual(errors, []);
});

test("d: while the globe moves (a drag, Spin) a Moon over the earth fades to a quarter, and comes back 0.6 s after it rests", async () => {
  const seen = await moonInFront();
  const box = await mapBox();
  // A slow drag that brings the Moon towards the disc's middle (held still before it is let go: no fling).
  const from = { x: box.x + box.width / 2 + 160, y: box.y + box.height / 2 + 80 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  let least = 1, during = null;
  try {
    for (let step = 1; step <= 10; step++) {
      await page.mouse.move(from.x - step * 3, from.y);
      await sleep(40);
      const probe = await moon();
      least = Math.min(least, probe.opacity);
      if (during === null || probe.fade.moving < during.fade.moving) during = probe;
    }
    // Wholly over the disc it is a quarter; partly over it, between a quarter and one.
    assert.ok(during.fade.moving < 0.5 && during.target <= during.fade.moving, `while dragged: ${JSON.stringify(during)}`);
    assert.ok(least < 0.6, `it only faded to ${least}`);
    await sleep(300);
  } finally {
    await page.mouse.up();
  }
  const released = Date.now();
  await sleep(250);
  assert.ok((await moon()).target < 1, "back before the globe had rested 0.6 s");
  await until(async () => (await moon()).opacity === 1, "it did not come back", 3000);
  assert.ok(Date.now() - released >= 600, `back after ${Date.now() - released} ms`);
  await shot(page, FOLDER, "d-back-after-drag");

  // Spin: a fling sets the globe turning; once it turns at its slow speed, the sky's time is moved on until the
  // Moon stands over the middle of the window (the sky's time is no move of the map: Spin goes on). While it turns,
  // the Moon over the disc is faded the same way. (The map at the Moon's latitude: it stays there as it turns.)
  await nearMoon(0, 0, 1.6);
  const middle = { x: box.x + box.width / 2 - 120, y: box.y + box.height / 2 + 150 };
  await page.mouse.move(middle.x + 120, middle.y);
  await page.mouse.down();
  try {
    for (let step = 1; step <= 10; step++) {
      await page.mouse.move(middle.x + 120 - step * 24, middle.y);
      await sleep(16);
    }
  } finally {
    await page.mouse.up();
  }
  // Since 0.3.39 the Moon under a resting pointer holds Spin (it has a hover card), and the Moon is brought to the
  // middle below: the pointer goes to a corner of the window first, off the globe.
  await page.mouse.move(box.x + 8, box.y + 8);
  await until(async () => ["flung", "turning"].includes((await page.evaluate(() => window.__maats.spin())).state), "Spin did not start", 3000);
  await until(async () => (await page.evaluate(() => window.__maats.spin())).state === "turning", "Spin did not slow down", 20000);
  let faded = false, last = null;
  for (let look = 0; look < 20 && !faded; look++) {
    if (look % 5 === 0) {
      // The point under the Moon moves west about 14.49 degrees an hour: the hours that bring it to the middle.
      const [{ lon }, { lon: middleLon }, { ms }] = [await moon(), await camera(), await sky()];
      const hours = ((((lon - middleLon) % 360) + 540) % 360 - 180) / 14.49;
      await page.evaluate((ms) => window.__maats.sky.clock(ms), ms + hours * 3_600_000);
    }
    await sleep(60);
    const probe = await moon();
    const disc = (await sky()).disc;
    last = { probe, disc };
    const over = Math.hypot(probe.x - box.width / 2, probe.y - box.height / 2) < disc - probe.r;
    if (probe.inFront && over && probe.drawn) {
      assert.ok(Math.abs(probe.fade.moving - 0.25) < 0.01, `while Spin turns: ${JSON.stringify(probe)}`);
      faded = probe.opacity < 0.5;
    }
  }
  assert.ok(faded, `never faded over the disc while Spin turned: ${JSON.stringify(last)}`);
  // Stopped (a click on space, off the Moon): back once it rests.
  await page.mouse.click(box.x + 8, box.y + box.height - 8);
  await until(async () => (await page.evaluate(() => window.__maats.spin())).state === "still", "Spin did not stop", 3000);
  await until(async () => {
    const probe = await moon();
    return probe.fade.moving === 1;
  }, "the moving fade stayed after Spin stopped", 3000);
  await page.evaluate((ms) => window.__maats.sky.clock(ms), MOMENT);
  await pointerAway();
});

/** Ships on; a ship in the window that lies well inside the Moon in front (the sky's time moved on until one does). */
async function shipUnderMoon() {
  if ((await page.evaluate(() => window.__maats.fleet.size().ships)) === 0) {
    await page.keyboard.press("s");
    await page.waitForFunction(() => window.__maats.fleet.size().ships > 1000, null, { timeout: 20000 });
  }
  for (let hour = 0; hour < 72; hour++) {
    await page.evaluate((ms) => window.__maats.sky.clock(ms), MOMENT + hour * 3_600_000);
    const { lon, lat } = await moon();
    await page.evaluate(([lon, lat]) => window.__maats.map.jumpTo({ center: [lon, lat], zoom: 1.6 }), [lon, lat]);
    await nextFrames();
    const found = await page.evaluate((ids) => {
      const { map, fleet } = window.__maats;
      const seen = window.__maats.moon();
      let best = null;
      for (const id of ids) {
        const where = fleet.positionOf(id);
        if (!where) continue;
        const at = map.project(where);
        const away = Math.hypot(at.x - seen.x, at.y - seen.y);
        if (away < seen.r * 0.5 && (best === null || away < best.away)) best = { id, away, x: at.x, y: at.y };
      }
      return best;
    }, [...items.keys()].filter((id) => items.get(id)[1] === 0));
    if (found) {
      await mapSettled(page);
      await until(async () => (await moon()).opacity === 1, "the Moon did not come to full strength", 5000);
      return found;
    }
  }
  throw new Error("no ship under the Moon in 72 hours of sky");
}

test("e: the card over a Moon in front says \"Click to look closer\"; a ship under it has no card", async () => {
  const ship = await shipUnderMoon();
  const box = await mapBox();
  const seen = await moon();
  assert.equal(seen.inFront, true);
  // The ship's own place on the map, where the Moon lies over it.
  await page.mouse.move(box.x + ship.x - 3, box.y + ship.y - 3);
  await page.mouse.move(box.x + ship.x, box.y + ship.y, { steps: 3 });
  await until(() => page.isVisible("#hover-card"), "no card over the Moon", 3000);
  assert.equal(await text("#hover-card .card-name"), "The Moon");
  assert.match(await text("#hover-card .card-kind"), /^The Moon is overhead at /);
  assert.equal(await text("#hover-card .card-foot"), "Drawn much nearer than it is, so that it fits on the screen");
  assert.equal(await text("#hover-card .card-more"), "Click to look closer");
  assert.equal(await page.evaluate(() => window.__maats.bus.latest("fleet:hover") ?? null), null);
  assert.equal(await page.evaluate(() => getComputedStyle(window.__maats.map.getCanvas()).cursor), "pointer");
  await shot(page, FOLDER, "e-card");
  await pointerAway();
  await until(async () => !(await page.isVisible("#hover-card")), "the card stayed", 3000);
});

test("f: a click opens the close-up: the Moon in the middle, half the window high; the ship under it is not chosen; no double-click zoom", async () => {
  const ship = await shipUnderMoon();
  const box = await mapBox();
  const before = await camera();
  await page.mouse.click(box.x + ship.x, box.y + ship.y);
  await until(async () => (await moon()).mode === "inspect", "the close-up did not open", 3000);
  await page.waitForFunction(() => !window.__maats.map.isMoving(), null, { timeout: 5000 });
  await nextFrames();
  const seen = await moon();
  assert.ok(Math.abs(seen.x - box.width / 2) < 2 && Math.abs(seen.y - box.height / 2) < 2, `the Moon at ${seen.x}, ${seen.y}`);
  assert.ok(Math.abs(seen.r * 2 / box.height - 0.5) < 0.02, `the Moon is ${seen.r * 2 / box.height} of the height`);
  assert.equal(seen.opacity, 1);
  const now = await camera();
  assert.ok(Math.abs(now.zoom - (await closeUpZoom())) < 0.01, `zoom ${now.zoom}`);
  assert.ok(Math.abs(now.lat - seen.lat) < 1e-6 && Math.abs(now.lon - seen.lon) < 1e-6, JSON.stringify(now));
  assert.equal(now.bearing, 0);
  assert.equal(await page.evaluate(() => window.__maats.bus.latest("fleet:select") ?? null), null);
  assert.equal(await page.evaluate(() => window.__maats.fleet.selectedId), null);
  // The note, its words and its two buttons; the map's own handlers off, the Moon's canvas takes the pointer.
  assert.equal(await page.isVisible("#moon-note"), true);
  assert.equal(await text("#moon-note-words"),
    "The Moon (far side, which never faces Earth) · Drag to turn · Scroll to zoom");
  // The bar has the Alert slot, at the top middle of the map; the way back is its button, and no key is printed.
  const bar = await page.evaluate(() => {
    const box = (id) => document.getElementById(id).getBoundingClientRect().toJSON();
    return { note: box("moon-note"), map: box("map"), holder: document.getElementById("moon-note").parentElement.id,
      shows: window.__maats.slots.alert().shows, keys: document.querySelectorAll("#moon-note kbd").length,
      scale: parseFloat(getComputedStyle(document.documentElement).fontSize) / 13 };
  });
  assert.equal(bar.holder, "slot-alert");
  assert.equal(bar.shows, "moon-note");
  assert.ok(Math.abs((bar.note.left + bar.note.right) / 2 - (bar.map.left + bar.map.right) / 2) <= 1.5
    && Math.abs(bar.note.top - bar.map.top - 8 * bar.scale) <= 1.5, `the Moon's bar is not at the top middle: ${JSON.stringify(bar)}`);
  assert.equal(bar.keys, 0, "the Moon's bar prints a key");
  assert.equal(await text("#moon-near-side"), "Turn to the side we see from Earth");
  assert.equal(await text("#moon-back"), "Back to Earth");
  assert.ok(Object.values(await handlers()).every((on) => on === false), JSON.stringify(await handlers()));
  assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById("moon")).pointerEvents), "auto");
  assert.equal(await page.isVisible("#hover-card"), false);
  await shot(page, FOLDER, "f-close-up");
  await closeCloseUp();
  const back = await camera();
  assert.ok(Math.abs(back.lon - before.lon) < 1e-6 && Math.abs(back.lat - before.lat) < 1e-6
    && Math.abs(back.zoom - before.zoom) < 1e-6, `back at ${JSON.stringify(back)}, was ${JSON.stringify(before)}`);
  // A double-click on the Moon: the close-up, and no zoom of the map's own on top of it.
  await mapSettled(page);
  await until(async () => (await moon()).opacity === 1, "the Moon did not come back", 5000);
  const again = await moon();
  await page.mouse.dblclick(box.x + again.x, box.y + again.y);
  await until(async () => (await moon()).mode === "inspect", "the close-up did not open on a double-click", 3000);
  await page.waitForFunction(() => !window.__maats.map.isMoving(), null, { timeout: 5000 });
  await sleep(400);
  assert.ok(Math.abs((await camera()).zoom - (await closeUpZoom())) < 0.01, `zoom ${(await camera()).zoom} after a double-click`);
  assert.equal(await page.evaluate(() => window.__maats.fleet.selectedId), null);
  await closeCloseUp();
});

test("g: in the close-up a drag turns the Moon, not the map; the wheel brings it nearer and farther, from 0.2 to 1.5", async () => {
  await openCloseUp();
  const box = await mapBox();
  const before = await camera();
  const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(middle.x, middle.y);
  await page.mouse.down();
  for (let step = 1; step <= 10; step++) await page.mouse.move(middle.x + step * 10, middle.y + step * 3);
  await page.mouse.up();
  await nextFrames();
  const turned = await moon();
  assert.ok(turned.turn > 15, `turned ${turned.turn} degrees`);
  assert.equal(turned.mode, "inspect", "a drag closed the close-up");
  assert.deepEqual(await camera(), before);
  // No turning on after the drag.
  await sleep(300);
  assert.equal((await moon()).turn, turned.turn);
  await shot(page, FOLDER, "g-turned");
  // The wheel: nearer, down to 0.2 earth radii, and farther, up to 1.5 (the map's zoom follows).
  for (let step = 0; step < 12; step++) await page.mouse.wheel(0, -400);
  await until(async () => (await moon()).gap === 0.2, async () => `the gap is ${(await moon()).gap}`, 3000);
  const nearest = await moon();
  assert.ok(nearest.r > box.height * 0.75, `the Moon's radius ${nearest.r} at the nearest`);
  await shot(page, FOLDER, "g-nearest");
  for (let step = 0; step < 16; step++) await page.mouse.wheel(0, 400);
  await until(async () => (await moon()).gap === 1.5, async () => `the gap is ${(await moon()).gap}`, 3000);
  const farthest = await moon();
  assert.ok(farthest.r < box.height * 0.15, `the Moon's radius ${farthest.r} at the farthest`);
  assert.ok(Math.abs(farthest.x - box.width / 2) < 2 && Math.abs(farthest.y - box.height / 2) < 2, JSON.stringify(farthest));
  assert.equal(farthest.mode, "inspect");
  // "Turn to the side we see from Earth": the near side comes round, and the words say so.
  await page.click("#moon-near-side");
  await until(async () => (await moon()).nearSide === true, "the near side did not come round", 3000);
  await until(async () => (await text("#moon-note-words")).startsWith("The Moon (the side we see from Earth)"), "the words did not change", 3000);
  // Home undoes the turn.
  await page.mouse.move(middle.x, middle.y);
  await page.keyboard.press("Home");
  await until(async () => (await moon()).turn < 0.5, async () => `still turned ${(await moon()).turn}`, 3000);
  // The arrow keys turn it in steps.
  await page.keyboard.press("ArrowLeft");
  await nextFrames();
  assert.ok(Math.abs((await moon()).turn - 15) < 0.5, `an arrow turned it ${(await moon()).turn} degrees`);
  assert.deepEqual({ lon: (await camera()).lon, lat: (await camera()).lat }, { lon: before.lon, lat: before.lat });
  await closeCloseUp();
});

test("h: Esc goes back to the view it opened from, with the map's handlers as they were; following, the wheel still zooms round the middle", async () => {
  const handlersBefore = await handlers();
  const seen = await moonInFront();
  const before = await camera();
  await openCloseUp();
  await page.keyboard.press("Escape");
  await until(async () => (await moon()).mode === "sky", "Esc did not close the close-up", 3000);
  await page.waitForFunction(() => !window.__maats.map.isMoving(), null, { timeout: 5000 });
  const back = await camera();
  for (const key of ["lon", "lat", "zoom", "bearing"]) assert.ok(Math.abs(back[key] - before[key]) < 1e-6, `${key}: ${back[key]}, was ${before[key]}`);
  assert.deepEqual(await handlers(), handlersBefore);
  assert.equal(await page.isVisible("#moon-note"), false);
  // Following a ship: the Moon over it is clicked, Esc, and the camera follows it again; the wheel zooms round the middle.
  const ship = await shipUnderMoon();
  try {
    await page.evaluate((id) => window.__maats.bus.emit("fleet:select", { id }), ship.id);
    await until(() => page.evaluate(() => window.__maats.fleet.following), "the camera does not follow the ship", 5000);
    await page.waitForFunction(() => !window.__maats.map.isMoving(), null, { timeout: 8000 });
    await page.evaluate(() => window.__maats.map.jumpTo({ zoom: 1.6 }));
    await until(() => page.evaluate(() => window.__maats.map.scrollZoom._aroundCenter === true), "the wheel does not zoom round the middle", 3000);
    await followedWithMoon();
  } catch (error) {
    await page.evaluate(() => window.__maats.bus.emit("fleet:select", null));
    await page.evaluate((ms) => window.__maats.sky.clock(ms), MOMENT);
    throw error;
  }
  const box = await mapBox();
  const over = await moon();
  await page.mouse.click(box.x + over.x, box.y + over.y);
  await until(async () => (await moon()).mode === "inspect", "the close-up did not open while following", 3000);
  await sleep(1500);
  assert.equal((await moon()).mode, "inspect", "the following camera closed the close-up");
  await page.keyboard.press("Escape");
  await until(async () => (await moon()).mode === "sky", "Esc did not close it", 3000);
  await until(() => page.evaluate(() => window.__maats.fleet.following), "the camera does not follow the ship again", 5000);
  await until(() => page.evaluate(() => window.__maats.map.scrollZoom._aroundCenter === true), "the wheel lost its zoom round the middle", 3000);
  // Esc during the flight in, while following: back to the zoom it was at, following again, the wheel round the middle.
  await page.waitForFunction(() => !window.__maats.map.isMoving(), null, { timeout: 8000 });
  await followedWithMoon();
  const zoomBefore = (await camera()).zoom;
  const early = await moon();
  await page.mouse.click(box.x + early.x, box.y + early.y);
  await until(async () => (await moon()).mode === "inspect", "the close-up did not open while following (again)", 3000);
  await sleep(250);
  assert.equal(await page.evaluate(() => window.__maats.map.isMoving()), true, "the flight in was already over");
  await page.keyboard.press("Escape");
  await until(async () => (await moon()).mode === "sky", "Esc during the flight in did not close it", 3000);
  await until(() => page.evaluate(() => window.__maats.fleet.following), "the camera does not follow the ship after an early Esc", 5000);
  await page.waitForFunction(() => !window.__maats.map.isMoving(), null, { timeout: 8000 });
  await sleep(300);
  const zoomAfter = (await camera()).zoom;
  assert.ok(Math.abs(zoomAfter - zoomBefore) < 0.01, `zoom ${zoomAfter} after an early Esc, was ${zoomBefore}`);
  await until(() => page.evaluate(() => window.__maats.map.scrollZoom._aroundCenter === true), "the wheel lost its zoom round the middle after an early Esc", 3000);
  // Esc closed only the close-up: the ship is still chosen.
  assert.equal(await page.evaluate(() => window.__maats.fleet.selectedId), ship.id);
  await page.evaluate(() => window.__maats.bus.emit("fleet:select", null));
  await page.waitForFunction(() => !window.__maats.map.isMoving(), null, { timeout: 8000 });
  await page.evaluate((ms) => window.__maats.sky.clock(ms), MOMENT);
  void seen;
});

/**
 * The camera following a ship (it cannot be moved): the sky's time is moved on until the Moon stands where
 * moonInFront puts it, 6 degrees east of the middle, and can be pointed at.
 */
async function followedWithMoon() {
  for (let tries = 0; tries < 4; tries++) {
    const [{ lon }, { lon: middleLon }, { ms }] = [await moon(), await camera(), await sky()];
    // The point under the Moon moves west about 14.49 degrees an hour.
    const hours = ((((lon - (middleLon + 6)) % 360) + 540) % 360 - 180) / 14.49;
    await page.evaluate((ms) => window.__maats.sky.clock(ms), ms + hours * 3_600_000);
    await nextFrames();
    try {
      await until(async () => (await moon()).pointable, "", 1500);
      return;
    } catch { /* once more, nearer */ }
  }
  assert.fail(`the Moon cannot be pointed at over the followed ship: ${JSON.stringify(await moon())}`);
}

test("i: in the close-up a click on the earth goes back; a click on space or on the Moon does nothing", async () => {
  await moonInFront();
  const before = await camera();
  await openCloseUp();
  const box = await mapBox();
  const seen = await moon();
  const disc = (await sky()).disc;
  // A right click on the earth: nothing (the main button only).
  const onEarthAt = { x: box.x + box.width / 2 + (seen.r + disc) / 2, y: box.y + box.height / 2 };
  const opens = await page.evaluate(() => window.__maats.contextMenu.opens());
  await page.mouse.click(onEarthAt.x, onEarthAt.y, { button: "right" });
  await sleep(300);
  assert.equal((await moon()).mode, "inspect", "a right click on the earth closed it");
  // No right-click menu in the close-up either.
  assert.equal(await page.evaluate(() => window.__maats.contextMenu.opens()), opens, "a right click in the close-up opened a menu");
  // Space: the map's top right corner (outside the earth's disc).
  assert.ok(Math.hypot(box.width / 2 - 6, box.height / 2 - 6) > disc + 10);
  await page.mouse.click(box.x + box.width - 6, box.y + 6);
  await sleep(300);
  assert.equal((await moon()).mode, "inspect", "a click on space closed it");
  // The Moon: nothing either.
  await page.mouse.click(box.x + seen.x + seen.r * 0.3, box.y + seen.y);
  await sleep(300);
  assert.equal((await moon()).mode, "inspect", "a click on the Moon closed it");
  // The earth beside the Moon: back.
  const onEarth = (seen.r + disc) / 2;
  assert.ok(onEarth > seen.r + 10 && onEarth < disc - 10, `the earth shows between ${seen.r} and ${disc}`);
  await page.mouse.click(box.x + box.width / 2 + onEarth, box.y + box.height / 2);
  await until(async () => (await moon()).mode === "sky", "a click on the earth did not close it", 3000);
  // The keyboard is back with the map (not left on the hidden close-up canvas).
  assert.equal(await page.evaluate(() => document.activeElement === window.__maats.map.getCanvas()), true,
    await page.evaluate(() => `the keyboard is on ${document.activeElement?.id || document.activeElement?.className}`));
  await page.waitForFunction(() => !window.__maats.map.isMoving(), null, { timeout: 5000 });
  const back = await camera();
  assert.ok(Math.abs(back.lon - before.lon) < 1e-6 && Math.abs(back.zoom - before.zoom) < 1e-6, JSON.stringify(back));
  // "Back to Earth" goes back too.
  await openCloseUp();
  await page.click("#moon-back");
  await until(async () => (await moon()).mode === "sky", "Back to Earth did not close it", 3000);
  await page.waitForFunction(() => !window.__maats.map.isMoving(), null, { timeout: 5000 });
  // A second click just after the one that opened it (as in a slow double-click) does not close it again.
  const again = await moonInFront();
  await page.mouse.click(box.x + again.x, box.y + again.y);
  await until(async () => (await moon()).mode === "inspect", "the close-up did not open (again)", 3000);
  await sleep(150);
  await page.mouse.click(onEarthAt.x, onEarthAt.y);
  await page.waitForFunction(() => !window.__maats.map.isMoving(), null, { timeout: 5000 });
  await sleep(200);
  assert.equal((await moon()).mode, "inspect", "a quick second click closed it");
  await closeCloseUp();
});

test("j: a search flight or a ship chosen closes the close-up where the map is going, without flying back", async () => {
  if ((await page.evaluate(() => window.__maats.fleet.size().ships)) === 0) await page.keyboard.press("s");
  await page.waitForFunction(() => window.__maats.fleet.size().ships > 1000, null, { timeout: 20000 });
  await openCloseUp();
  const ship = [...items.values()].find((item) => item[1] === 0 && item[9] !== null);
  // Staged: the search box's choice of a ship, as it sends it.
  await page.evaluate((item) => window.__maats.bus.emit("search:go", { id: item[0], kind: 0, lat: item[3], lon: item[2] }), ship);
  await until(async () => (await moon()).mode === "sky", "a search flight did not close the close-up", 3000);
  assert.equal((await handlers()).dragPan, true);
  await until(() => page.evaluate((id) => window.__maats.fleet.selectedId === id, ship[0]), "the search did not go on to the ship", 10000);
  // The map went on to the ship (zoom 10 for a ship), never back to the view the close-up opened from.
  assert.ok((await camera()).zoom > 9, `zoom ${(await camera()).zoom}`);
  await page.evaluate(() => window.__maats.bus.emit("fleet:select", null));
  await goTo(page, 0, 0, 1.6);
  // A ship chosen (the Ports panel and the search box send this): closed at once.
  await openCloseUp();
  const at = await camera();
  await page.evaluate((id) => window.__maats.bus.emit("fleet:select", { id }), ship[0]);
  assert.equal((await moon()).mode, "sky");
  assert.equal((await handlers()).scrollZoom, true);
  assert.equal(await page.isVisible("#moon-note"), false);
  await sleep(200);
  const after = await camera();
  assert.ok(Math.abs(after.zoom - at.zoom) < 2, "it flew back to the view before the close-up");
  await page.evaluate(() => window.__maats.bus.emit("fleet:select", null));
  await page.waitForFunction(() => !window.__maats.map.isMoving(), null, { timeout: 8000 });
  await page.keyboard.press("s");
  await page.waitForFunction(() => window.__maats.fleet.size().ships === 0, null, { timeout: 10000 });
  await page.evaluate((ms) => window.__maats.sky.clock(ms), MOMENT);
});

test("k: with less motion asked for, the fades, the flight in and out and the half turn are instant", async () => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  try {
    const seen = await moonInFront();
    const box = await mapBox();
    // A drag: the fade is at once (the shown strength is the target at every look).
    const from = { x: box.x + box.width / 2 - 160, y: box.y + box.height / 2 + 80 };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 4, from.y);
    await page.mouse.move(from.x + 8, from.y);
    await nextFrames();
    const during = await moon();
    assert.equal(during.opacity, during.target);
    assert.ok(during.opacity < 0.3, JSON.stringify(during));
    await sleep(200);
    await page.mouse.up();
    await sleep(900);
    assert.equal((await moon()).opacity, 1);
    // The flight in: at once.
    const now = await moon();
    await page.mouse.click(box.x + now.x, box.y + now.y);
    await nextFrames();
    assert.equal((await moon()).mode, "inspect");
    assert.equal(await page.evaluate(() => window.__maats.map.isMoving()), false);
    assert.ok(Math.abs((await camera()).zoom - (await closeUpZoom())) < 0.01);
    // The half turn: at once.
    await page.click("#moon-near-side");
    await nextFrames();
    await nextFrames();
    assert.equal((await moon()).nearSide, true);
    assert.ok(Math.abs((await moon()).turn - 180) < 0.5, `turned ${(await moon()).turn}`);
    // The flight out: at once.
    await page.keyboard.press("Escape");
    await nextFrames();
    assert.equal(await page.evaluate(() => window.__maats.map.isMoving()), false);
    assert.equal((await moon()).mode, "sky");
    void seen;
  } finally {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await pointerAway();
  }
});

test("l: without WebGL2 the Moon is the flat grey one behind the earth, with its card and no close-up", async () => {
  // Staged: a PC without WebGL2 for the Moon (the map and deck.gl keep theirs).
  const { page: flat, context, errors: flatErrors } = await openPage(browser, port, VIEWPORT, async (p) => {
    await prepare(p);
    await p.addInitScript(() => {
      const getContext = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (kind, ...rest) {
        if (this.id === "moon" && kind === "webgl2") return null;
        return getContext.call(this, kind, ...rest);
      };
    });
  });
  try {
    await flat.evaluate((ms) => window.__maats.sky.clock(ms), MOMENT);
    if ((await flat.getAttribute("#globe-toggle", "aria-pressed")) !== "true") await flat.click("#globe-toggle");
    await flat.waitForFunction(() => window.__maats.globe().projection === "globe");
    const probe = await flat.evaluate(() => window.__maats.moon());
    assert.equal(probe.webgl, false);
    assert.equal(probe.texture, "none");
    // Beside the ball (90 degrees round): the flat Moon on the sky's canvas.
    await flat.evaluate(([lon, lat]) => window.__maats.map.jumpTo({ center: [lon, lat], zoom: 1.6 }), [probe.lon - 90, 0]);
    await mapSettled(flat);
    const skyMoon = (await flat.evaluate(() => window.__maats.sky.probe())).moon;
    assert.ok(skyMoon && skyMoon.pointable, JSON.stringify(skyMoon));
    const painted = await flat.evaluate((moon) => {
      const canvas = document.getElementById("sky");
      const ratio = canvas.width / canvas.clientWidth;
      const at = canvas.getContext("2d").getImageData(Math.round(moon.x * ratio), Math.round(moon.y * ratio), 1, 1).data;
      return at[3];
    }, skyMoon);
    assert.ok(painted > 200, `the sky's canvas has ${painted} of alpha in the Moon's middle`);
    assert.equal(await flat.evaluate(() => getComputedStyle(document.getElementById("moon")).display), "none");
    const box = await flat.locator("#map").boundingBox();
    await flat.mouse.move(box.x + skyMoon.x, box.y + skyMoon.y);
    await flat.waitForSelector("#hover-card:not([hidden])", { timeout: 3000 });
    assert.equal(((await flat.textContent("#hover-card .card-name")) ?? "").trim(), "The Moon");
    assert.equal(await flat.isVisible("#hover-card .card-more"), false);
    // A click shows the card (a tap has no hover), and no close-up opens.
    await flat.mouse.click(box.x + skyMoon.x, box.y + skyMoon.y);
    await sleep(500);
    assert.equal((await flat.evaluate(() => window.__maats.moon())).mode, "sky");
    assert.equal(await flat.isVisible("#moon-note"), false);
    assert.equal(await flat.isVisible("#hover-card"), true);
    // In front of the earth there is no Moon over the disc: the flat one lies behind it, as before.
    await flat.evaluate(([lon, lat]) => window.__maats.map.jumpTo({ center: [lon, lat], zoom: 1.6 }), [probe.lon, probe.lat]);
    await mapSettled(flat);
    assert.equal((await flat.evaluate(() => window.__maats.sky.probe())).moon?.pointable ?? false, false);
    assert.deepEqual(flatErrors, []);
  } finally {
    await context.close();
  }
});

test("m: nothing leaves this PC; the pictures are the engine's, served as image/webp; the credits name NASA's Moon", async () => {
  const served = await page.evaluate(async () => {
    const out = {};
    for (const name of ["moon-2k.webp", "moon-4k.webp", "moon-relief-2k.webp"]) {
      const reply = await fetch(`/assets/moon/${name}`);
      out[name] = { status: reply.status, type: reply.headers.get("content-type"), size: (await reply.arrayBuffer()).byteLength };
    }
    return out;
  });
  for (const [name, reply] of Object.entries(served)) {
    assert.equal(reply.status, 200, name);
    assert.equal(reply.type, "image/webp", name);
    assert.ok(reply.size > 50_000 && reply.size < 1_000_000, `${name}: ${reply.size} bytes`);
  }
  await page.click("#credits-button");
  await until(() => page.isVisible("#credits-panel"), "the credits did not open");
  const credits = await text("#credits-panel");
  assert.match(credits, /Moon surface: NASA's Scientific Visualization Studio, CGI Moon Kit \(LRO LROC WAC colour mosaic and LOLA elevation; NASA\/GSFC\/Arizona State University\)\./);
  assert.match(credits, /Public domain/);
  await shot(page, FOLDER, "m-credits");
  await page.keyboard.press("Escape");
  assert.deepEqual(await page.evaluate(() => window.__policy), []);
  assert.deepEqual(external, []);
  // The made-up ship chosen in j has no photo: the engine's sample answers 404, as in the other tests.
  assert.deepEqual(errors.filter((line) => !/photo-sample\/missing|Failed to load resource/.test(line)), []);
});
