// The outline of a race's track (docs/ARCHITECTURE.md, "Races", "Track
// outlines"): the real page in headless Edge against the real engine with
// `--source fake`, whose made-up races have made-up track shapes.
//
//   - nothing is asked about a track until a flag is clicked;
//   - a click on a flag with a shape: the map flies to fit the whole track
//     (zoom 11 to 15, clear of the details panel), the outline is drawn (a
//     start/finish mark where the data gives one, thinner extra pieces), and
//     the race form says so in one line;
//   - Esc, another flag, a ship chosen, the layer off: the outline goes;
//   - no shape, a rally, or a download that failed: the map does not move,
//     the form says so plainly, nothing is drawn;
//   - while a ship is tracked: the camera lets go, and "Center on" brings it back;
//   - a track across the 180 degree line, and every map look (Operations, Satellite, Terrain).
//
// The engine answers everything itself, but two things: POST /api/open is
// answered here (as in every window test, so that no tab can open on this
// PC), and two answers of GET /api/races/<id>/track are staged here (one
// "failed", one late), as said at those tests. A data folder of its own (a
// COPY of the test map pack, deleted afterwards). Every race and track here
// is made up. Screenshots go to tests/artifacts/tracks/.
//
//   cd window && npm run test:window

import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  freePort, launchBrowser, LOOK_KEYS, mapSettled, shot, sleep, startTestEngine, stopEngine, TEST_HOME, tinyPacks,
} from "./harness.mjs";

const FOLDER = "tracks";
const VIEWPORT = { width: 1366, height: 768 };
const WORLD = { center: [20, 25], zoom: 1.4 };
// The looks the outline is seen on (tiny made-up satellite and terrain maps join the street map). At the track's
// zoom the Satellite look has faded into its light street map, so its tone there is light.
const STYLES = ["ops", "satellite", "terrain"];
const R = (own) => `r:fake-races:${own}`;
const PILOT = "s:200000003";
const TRACK_ROUTE = /\/api\/races\/[^/]+\/track$/;
/** The ring colour of each tone (palette.ts): the outline is drawn in it. */
const INK = { dark: [255, 184, 77], light: [150, 78, 0] };

let home, port, engine, browser, page, context;
let external = [], errors = [], asked = [], staged = new Map();

const save = (name, locator) => shot(page, FOLDER, name, locator);
const text = async (selector) => (await page.textContent(selector)).replace(/\s+/g, " ").trim();
const attr = (selector, name) => page.getAttribute(selector, name);
const spots = () => page.evaluate(() => window.__maats.races.spots());
const spotOf = async (id) => (await spots()).find((spot) => spot.ids.includes(id));
const shown = () => page.evaluate(() => window.__maats.tracks.shown());
const view = () => page.evaluate(() => {
  const { map } = window.__maats;
  return { lon: map.getCenter().lng, lat: map.getCenter().lat, zoom: map.getZoom() };
});
const BUTTON = '#toolbar-left [data-layer="races"]';

async function until(happened, complaint, ms = 10000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, complaint);
    await sleep(50);
  }
}

async function openPage(viewport) {
  context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  page = await context.newPage();
  const origin = `http://127.0.0.1:${port}/`;
  external = [];
  errors = [];
  const local = (url) => url.startsWith(origin) || url.startsWith(`ws://127.0.0.1:${port}/`)
    || url.startsWith("data:") || url.startsWith("blob:");
  context.on("request", (request) => { if (!local(request.url())) external.push(request.url()); });
  page.on("websocket", (socket) => { if (!local(socket.url())) external.push(socket.url()); });
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  // Never the engine's: nothing may open a tab in this PC's browser.
  await page.route(/\/api\/open$/, (route) => route.fulfill({ status: 404, json: { error: "not in this test" } }));
  // The engine's own answer, only listened to, but for the answers a test stages (by race id).
  await page.route(TRACK_ROUTE, async (route) => {
    const id = decodeURIComponent(route.request().url().split("/api/races/")[1].split("/track")[0]);
    asked.push(id);
    const stage = staged.get(id);
    try {
      if (!stage) return await route.continue();
      if (stage.delay) await sleep(stage.delay);
      return await (stage.answer ? route.fulfill({ json: stage.answer }) : route.continue());
    } catch {
      // The page gave the question up meanwhile (a newer flag was clicked): nothing to answer.
    }
  });
  await page.goto(`${origin}?token=test`);
  await page.evaluate(() => window.__maats.ready);
  await goTo(...WORLD.center, WORLD.zoom);
}

async function goTo(lon, lat, zoom) {
  await page.evaluate(([lon, lat, zoom]) => window.__maats.map.jumpTo({ center: [lon, lat], zoom, bearing: 0, pitch: 0 }), [lon, lat, zoom]);
  await mapSettled(page);
}

async function racesOn() {
  if ((await attr(BUTTON, "aria-pressed")) !== "true") await page.keyboard.press("r");
  await until(async () => (await spots()).length === 8, "the eight race markers did not come");
}

/** Points at a race's marker, close in so that it stands alone, and clicks it. */
async function clickFlag(id) {
  const where = await spotOf(id);
  assert.ok(where, `${id} has no marker`);
  await goTo(where.lon, where.lat, 6);
  const spot = await spotOf(id);
  await page.mouse.move(spot.x - 4, spot.y - 4);
  await page.mouse.move(spot.x, spot.y);
  await page.waitForSelector("#hover-card:not([hidden])");
  await page.mouse.click(spot.x, spot.y);
  await page.waitForSelector(`#race-list section.race[data-race="${id}"]`, { state: "visible" });
}

/** Waits until the track asked for has its answer, and the map has come to rest. */
async function answered(state) {
  await until(async () => (await shown())?.state === state, `the track did not come as "${state}"`);
  await page.waitForFunction(() => !window.__maats.map.isMoving(), null, { timeout: 8000 });
  await mapSettled(page);
}

/** How many pixels of the map are of the outline's colour (the ring colour of the map's tone). */
async function outlinePixels() {
  // The pointer off the map first: the hover ring round a marker is of the same colour.
  await page.mouse.move(0, 0);
  await page.waitForSelector("#hover-card", { state: "hidden" });
  await sleep(150);
  const tone = await page.evaluate(() => window.__maats.map.getContainer().dataset.tone || "dark");
  const box = await page.locator("#map").boundingBox();
  const png = await page.screenshot({ clip: { x: box.x, y: box.y, width: box.width, height: box.height } });
  return page.evaluate(async ([base64, ink]) => {
    const image = new Image();
    image.src = `data:image/png;base64,${base64}`;
    await image.decode();
    const canvas = new OffscreenCanvas(image.width, image.height);
    const context2d = canvas.getContext("2d");
    context2d.drawImage(image, 0, 0);
    const data = context2d.getImageData(0, 0, image.width, image.height).data;
    let count = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (Math.abs(data[i] - ink[0]) + Math.abs(data[i + 1] - ink[1]) + Math.abs(data[i + 2] - ink[2]) < 40) count++;
    }
    return count;
  }, [png.toString("base64"), INK[tone]]);
}

/** Where the outline's box lies on the page, and where the map and the details panel are. */
function boxOnPage() {
  return page.evaluate(() => {
    const { map, tracks } = window.__maats;
    const [west, south, east, north] = tracks.shown().bbox;
    const corner = map.getContainer().getBoundingClientRect();
    const a = map.project([west, north]), b = map.project([east, south]);
    const panel = document.getElementById("details").getBoundingClientRect();
    return { left: corner.left + a.x, top: corner.top + a.y, right: corner.left + b.x, bottom: corner.top + b.y,
      mapLeft: corner.left, mapTop: corner.top, mapBottom: corner.bottom, panelLeft: panel.left, panelShown: !document.getElementById("details").hidden };
  });
}

function nothingLeftThisPc() {
  assert.deepEqual(external, [], "the page asked for something outside this machine");
}

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  home = mkdtempSync(join(tmpdir(), "maats-tracks-"));
  cpSync(join(TEST_HOME, "packs"), join(home, "packs"), { recursive: true });
  tinyPacks(join(home, "packs"), "satellite-z10:satellite:10", "terrain-z7:terrain:7");
  port = await freePort();
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  await openPage(VIEWPORT);
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  if (home) {
    // The made-up shapes are never written anywhere: the data folder holds only the copied pack.
    assert.ok(!existsSync(join(home, "races", "tracks")), "the made-up shapes were written to the data folder");
    rmSync(home, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- 1. a shape

test("a: nothing is asked about a track until a flag is clicked; then the map flies to the outline", async () => {
  await racesOn();
  await sleep(500);
  assert.deepEqual(asked, [], "a track was asked for before any flag was clicked");
  assert.equal(await shown(), null);
  const before = await outlinePixels();
  await clickFlag(R("now-gp"));
  // The two races of the marker share the one track: asked once, for the first.
  await answered("found");
  assert.deepEqual(asked, [R("now-gp")]);
  const track = await shown();
  assert.equal(track.id, R("now-gp"));
  assert.equal(track.source, "test");
  assert.equal(track.points, 97);
  assert.equal(track.pieces, 0);
  assert.equal(track.start, true);
  // The form says so in one line, at its top.
  assert.equal(await text("#race-track"), "Track outline on the map: a made-up test shape.");
  assert.equal(await attr("#race-track", "data-state"), "found");
  assert.ok(await page.isVisible("#race-track"));
  // The whole track in view, at zoom 11 to 15, clear of the details panel.
  const { zoom } = await view();
  assert.ok(zoom >= 11 && zoom <= 15, `shown at zoom ${zoom}`);
  const box = await boxOnPage();
  assert.ok(box.panelShown);
  assert.ok(box.left >= box.mapLeft && box.top >= box.mapTop && box.bottom <= box.mapBottom, JSON.stringify(box));
  assert.ok(box.right <= box.panelLeft, `the track runs under the details panel: ${JSON.stringify(box)}`);
  // Drawn: many pixels of the ring colour that were not there before.
  const after = await outlinePixels();
  assert.ok(after - before > 300, `the outline is not drawn (${before} then ${after} pixels)`);
  await save("a-f1-style-1366x768");
  nothingLeftThisPc();
});

test("b: other pieces are drawn thinner and said; Esc takes the outline away", async () => {
  await clickFlag(R("weekend-gt"));
  await answered("found");
  assert.deepEqual(asked.slice(-1), [R("weekend-gt")]);
  const track = await shown();
  assert.equal(track.pieces, 2);
  assert.equal(track.start, false);
  assert.equal(await text("#race-track"),
    "Track outline on the map: a made-up test shape. Thin lines: other parts of the track (pit lane, other layouts).");
  const drawn = await outlinePixels();
  assert.ok(drawn > 300);
  await save("b-extra-pieces");
  const atRest = await view();
  await page.keyboard.press("Escape");
  await page.waitForSelector("#race-form", { state: "hidden" });
  assert.equal(await shown(), null);
  assert.equal(await page.evaluate(() => window.__maats.bus.latest("race:track")), null);
  await mapSettled(page);
  const left = await outlinePixels();
  assert.ok(drawn - left > 300, `the outline stayed after Esc (${drawn} then ${left} pixels)`);
  // Putting it away moves nothing.
  const now = await view();
  assert.ok(Math.abs(now.lon - atRest.lon) < 1e-9 && Math.abs(now.zoom - atRest.zoom) < 1e-9);
  await save("b-esc");
  nothingLeftThisPc();
});

// ---------------------------------------------------------------- 2. no shape

test("c: no shape, a rally, a failed download: the map stays, the form says so plainly, nothing is drawn", async () => {
  for (const [own, state, words] of [
    ["weekend-imsa", "none", "No track outline available."],
    ["upcoming-wrc", "rally", "No track outline: a rally runs on many road stages around its base town."],
  ]) {
    await clickFlag(R(own));
    const before = await view();
    await until(async () => (await shown())?.state === state, `${own} did not answer "${state}"`);
    await sleep(400);
    assert.equal(await text("#race-track"), words);
    assert.equal(await attr("#race-track", "data-state"), state);
    assert.deepEqual(await view(), before, `the map moved for ${own}`);
    assert.ok((await outlinePixels()) < 50, `something was drawn for ${own}`);
  }
  await save("c-rally");
  // A download that failed (staged here: the made-up engine never fails).
  staged.set(R("upcoming-nascar"), { answer: { id: R("upcoming-nascar"), state: "failed", source: null, name: null,
    main: null, extra: [], start: null, bbox: null } });
  await clickFlag(R("upcoming-nascar"));
  await until(async () => (await shown())?.state === "failed", "the failed answer did not show");
  assert.equal(await text("#race-track"),
    "No track outline available just now: it could not be downloaded. Click the flag again later to try once more.");
  await save("c-failed");
  // A hostile answer (another race's, lines out of range) is read as failed or none, never drawn.
  staged.set(R("done-fe"), { answer: { id: R("done-fe"), state: "found", source: "osm", name: "<b>x</b>",
    main: [[9, 52], [9, 95]], extra: [[[500, 1], [1, 1]]], start: [9, 52], bbox: [0, 0, 1, 1] } });
  await clickFlag(R("done-fe"));
  await until(async () => (await shown())?.state === "none", "a hostile answer was not read as none");
  assert.equal(await text("#race-track"), "No track outline available.");
  staged.clear();
  await page.keyboard.press("Escape");
  await page.waitForSelector("#race-form", { state: "hidden" });
  nothingLeftThisPc();
});

// ---------------------------------------------------------------- 3. replaced and taken away

test("d: a late answer for a flag no longer chosen is ignored; another flag, a ship or the layer off take the outline away", async () => {
  // The answer for the GT track is held back 6 s here; the F1 flag is clicked meanwhile and wins.
  staged.set(R("weekend-gt"), { delay: 6000 });
  await clickFlag(R("weekend-gt"));
  assert.equal(await text("#race-track"), "Looking for the track outline…");
  assert.equal(await attr("#race-track", "data-state"), "loading");
  await save("d-loading");
  await clickFlag(R("now-gp"));
  await answered("found");
  const flown = await view();
  await sleep(6000);
  assert.equal((await shown()).id, R("now-gp"), "the late answer took over");
  assert.deepEqual(await view(), flown, "the late answer moved the map");
  assert.equal((await shown()).pieces, 0);
  staged.clear();
  // A ship chosen: the race form closes, and the outline with it.
  await page.evaluate(() => window.__maats.bus.emit("fleet:select", { id: "s:200000003" }));
  await until(async () => (await shown()) === null, "the outline stayed when a ship was chosen");
  await page.evaluate(() => window.__maats.bus.emit("fleet:select", null));
  // The layer switched off: the same.
  await clickFlag(R("now-gp"));
  await answered("found");
  const drawn = await outlinePixels();
  await page.keyboard.press("r");
  await until(async () => (await shown()) === null, "the outline stayed when the layer went off");
  await mapSettled(page);
  const left = await outlinePixels();
  assert.ok(drawn - left > 300, `the outline stayed when the layer went off (${drawn} then ${left} pixels)`);
  // Off, nothing is asked: the route answers 404 then (tests/engine/test_race_tracks.py).
  const count = asked.length;
  await sleep(300);
  assert.equal(asked.length, count);
  await racesOn();
  nothingLeftThisPc();
});

// ---------------------------------------------------------------- 4. while tracking

test("e: while a ship is tracked: the camera lets go, the map flies to the track, Center on brings the ship back", async () => {
  await page.click('#toolbar-left [data-layer="ships"]');
  await page.waitForFunction(() => window.__maats.fleet.size().ships > 1000, null, { timeout: 20000 });
  await page.evaluate((id) => {
    const { map, fleet, bus } = window.__maats;
    map.jumpTo({ center: fleet.positionOf(id), zoom: 9, bearing: 0, pitch: 0 });
    bus.emit("fleet:select", { id });
  }, PILOT);
  await page.waitForFunction((id) => window.__maats.fleet.selectedId === id && window.__maats.fleet.following, PILOT);
  await mapSettled(page);
  // A click on a flag sends this (the flag itself is far from the ship).
  await page.evaluate((ids) => window.__maats.bus.emit("race:select", { ids }), [R("now-gp"), R("now-f2")]);
  await answered("found");
  assert.equal(await page.evaluate(() => window.__maats.fleet.following), false, "the camera still follows the ship");
  assert.equal(await page.evaluate(() => window.__maats.fleet.selectedId), PILOT, "the ship is no longer selected");
  const there = await view();
  assert.ok(Math.abs(there.lat - 52.0) < 0.05 && Math.abs(there.lon - 9.0) < 0.1, `not at the track: ${JSON.stringify(there)}`);
  await page.waitForSelector("#map-center", { state: "visible" });
  assert.equal(await text("#map-center"), "Center");
  assert.match(await page.getAttribute("#map-center", "data-tip"), /^Center on /);
  await save("e-tracking-let-go");
  await page.click("#map-center");
  await page.waitForFunction(() => window.__maats.fleet.following, null, { timeout: 8000 });
  await page.waitForFunction(() => !window.__maats.map.isMoving(), null, { timeout: 8000 });
  const back = await view();
  assert.ok(Math.abs(back.zoom - 9) < 0.05, `back at zoom ${back.zoom}`);
  // The race form is still open, and its outline with it; Esc closes the form first.
  assert.equal((await shown())?.state, "found");
  await page.keyboard.press("Escape");
  await until(async () => (await shown()) === null, "Esc did not take the outline away");
  assert.equal(await page.evaluate(() => window.__maats.fleet.selectedId), PILOT);
  await page.evaluate(() => window.__maats.bus.emit("fleet:select", null));
  await page.click('#toolbar-left [data-layer="ships"]');
  await save("e-centred-again");
  nothingLeftThisPc();
});

// ---------------------------------------------------------------- 5. the 180 degree line, the styles

test("f: a track across the 180 degree line is drawn whole; the outline reads on every map look", async () => {
  await clickFlag(R("dateline"));
  await answered("found");
  const { lon, zoom } = await view();
  assert.ok(Math.abs(Math.abs(lon) - 180) < 0.05, `not at the 180 degree line: ${lon}`);
  assert.ok(zoom >= 11 && zoom <= 15);
  const box = await boxOnPage();
  assert.ok(box.right - box.left > 30 && box.right <= box.panelLeft, `the track is not whole in view: ${JSON.stringify(box)}`);
  assert.ok((await outlinePixels()) > 300, "the track across the line is not drawn");
  await save("f-dateline");
  await page.keyboard.press("Escape");

  for (const viewport of [{ width: 1920, height: 1080 }, VIEWPORT]) {
    await context.close();
    await openPage(viewport);
    await racesOn();
    for (const style of STYLES) {
      await page.keyboard.press(LOOK_KEYS[style]);
      await page.waitForFunction((style) =>
        document.querySelector(`#toolbar-right [data-style="${style}"]`)?.getAttribute("aria-pressed") === "true", style);
      await clickFlag(R("now-gp"));
      await answered("found");
      assert.ok((await outlinePixels()) > 300, `the outline does not read on the ${style} map`);
      await save(`f-${style}-${viewport.width}x${viewport.height}`);
      await page.keyboard.press("Escape");
      await page.waitForSelector("#race-form", { state: "hidden" });
    }
    await page.keyboard.press("1");
  }
  nothingLeftThisPc();
  assert.deepEqual(errors.filter((error) => !/Failed to load resource/.test(error)), []);
  // Screenshots only in the git-ignored folder.
  assert.ok(readdirSync(join(TEST_HOME, "..", "artifacts", FOLDER)).length >= 10);
});
