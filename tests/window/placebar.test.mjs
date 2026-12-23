// The place bar and the map's own buttons (docs/research/ui-overhaul/DESIGN.md 5.1 and 5.3; stage R1, step 4), on
// the real page in headless Edge against the real engine with `--source fake`, whose made-up country shapes
// (engine/data/fake_countries.json: rough boxes) stand in for the place lists.
//
// - A plain click on bare map (Country outlines off) names the place at the bottom middle: "France, 46.50 N
//   2.35 E", with Country card, Weather here, News here (with News on) and a cross. The FIRST click of a fresh
//   page names the country (the shapes are fetched once, nothing drawn, Settings still says off). The next click
//   on bare map only puts the bar away; a click on its ring is a click on bare map; a double-click zooms and
//   names nothing; the sea is "At sea".
// - Country card opens the country's card and draws its outline alone. Weather here shows a line of the weather
//   there; with Weather off it switches Weather on and says so at once (ahead of a note of the feeds), with Undo.
// - A found place stays (no fading) and its bar has Remove; its cross, a bare click and one Esc take the place
//   off the map too. Esc puts the bar away before it stops the tracking.
// - With outlines on a click chooses the country as before and shows no bar, but still puts away a bar on show
//   and a found place's pin; with outlines on but the shapes refused, a bare click still shows the bar.
// - Short of room the bar stays one line: News here, then Weather here, then the position go behind More.
// - The map's own buttons: Zoom in and out by one step, following on while tracking; North up greyed while north
//   is up, working after a turn, its needle turning with the map; the scale's words change with the zoom.
//
//   cd window && node --test --test-concurrency=1 --test-timeout=600000 ../tests/window/placebar.test.mjs
//
// Screenshots go to tests/artifacts/placebar/. Every place, name and position is made up.

import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  freePort, goTo, launchBrowser, mapSettled, openPage, shot, sleep, slidesSettled, startTestEngine, stopEngine, TEST_HOME,
} from "./harness.mjs";

const FOLDER = "placebar";
const VIEWPORT = { width: 1366, height: 768 };
/** Moored, so that it stays still (as tracking.test.mjs). */
const PILOT = "s:200000003";
/** A made-up place found, as the find box sends it. */
const FOUND = { lat: 60.17, lon: 24.94, label: "Testharbour, Finland", sure: true, zoom: 6 };
/** Well inside the made-up France (-5..8 E, 42..51 N), and the Atlantic west of it. */
const FRANCE = [2.35, 46.5];
const SEA = [-25, 45];

let port, home, engine, browser, page, external, errors;
const asked = { countries: 0 };

const text = async (selector) => ((await page.textContent(selector)) ?? "").replace(/\s+/g, " ").trim();
const visible = async (selector) => { await slidesSettled(page); return page.isVisible(selector); };
const bar = () => page.evaluate(() => window.__maats.placeBar.now());
const picked = () => page.evaluate(() => window.__maats.bus.latest("place:picked") ?? null);
const shown = () => page.evaluate(() => window.__maats.places.shown());
const notes = () => page.evaluate(() => window.__maats.slots.notes());
const countries = () => page.evaluate(() => window.__maats.countries.probe());
const engineState = () => page.evaluate(async () => (await fetch("/api/state")).json());
const tracked = () => page.evaluate(() => ({ id: window.__maats.fleet.selectedId, following: window.__maats.fleet.following }));
const pointerAway = () => page.mouse.move(VIEWPORT.width / 2, VIEWPORT.height - 20);

async function until(happened, complaint, ms = 10000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, typeof complaint === "function" ? await complaint() : complaint);
    await sleep(50);
  }
}

function nothingLeftThisPc() {
  assert.deepEqual(external, [], "the page asked for something outside this machine");
}

/** Switches layers as the toolbars do, and waits for the engine's word. */
async function layers(change) {
  await page.evaluate((change) => window.__maats.bus.emit("layers:set", change), change);
  await until(async () => {
    const now = (await engineState()).layers;
    return Object.entries(change).every(([id, on]) => now[id] === on);
  }, `the layers did not become ${JSON.stringify(change)}`, 15000);
}

/** Country outlines on or off (Y, as the Settings switch). */
async function outlines(on) {
  if ((await engineState()).settings.countries === on) return;
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  await page.keyboard.press("y");
  await until(async () => (await engineState()).settings.countries === on, `Country outlines did not go ${on ? "on" : "off"}`);
}

/** Where a point of the earth is on the page. */
const onPage = (lon, lat) => page.evaluate(([lon, lat]) => {
  const { map } = window.__maats;
  const corner = map.getContainer().getBoundingClientRect();
  const here = map.project([lon, lat]);
  return { x: corner.left + here.x, y: corner.top + here.y };
}, [lon, lat]);

/** A plain click on bare map at a point of the earth. */
async function clickAt([lon, lat]) {
  const at = await onPage(lon, lat);
  await page.mouse.move(at.x, at.y);
  await page.mouse.click(at.x, at.y);
  return at;
}

/** Waits for the bar to show and name a place (or a found place). */
async function barShows(complaint = "the place bar did not show") {
  await until(async () => (await bar()).shown, async () => `${complaint}: ${JSON.stringify(await bar())}`, 6000);
  return bar();
}

async function barGone(complaint = "the place bar stayed") {
  await until(async () => !(await bar()).shown, async () => `${complaint}: ${JSON.stringify(await bar())}`, 6000);
}

/** Tracks the ship as a click on it would, and waits until the camera follows it. */
async function track(id = PILOT, zoom = 8) {
  await page.evaluate(([id, zoom]) => {
    const { map, fleet, bus } = window.__maats;
    map.jumpTo({ center: fleet.positionOf(id), zoom, bearing: 0, pitch: 0 });
    bus.emit("fleet:select", { id });
  }, [id, zoom]);
  await page.waitForFunction((id) => window.__maats.fleet.selectedId === id && window.__maats.fleet.following, id);
  await page.waitForFunction(() => !window.__maats.map.isMoving());
  await slidesSettled(page);
}

async function letGo() {
  await page.evaluate(() => window.__maats.bus.emit("fleet:select", null));
  await page.waitForFunction(() => window.__maats.fleet.selectedId === null);
  await slidesSettled(page);
}

/** Shows a found place as the find box does, and waits until the map has flown there. */
async function find() {
  await page.evaluate((show) => window.__maats.bus.emit("place:show", show), FOUND);
  await until(async () => (await shown())?.landed === true, "the found place did not land", 8000);
  await page.waitForFunction(() => !window.__maats.map.isMoving());
}

/** Puts every place away, whatever a test left. */
async function clean() {
  await page.evaluate(() => {
    const { bus } = window.__maats;
    if (bus.latest("place:picked")) bus.emit("place:picked", null);
    if (bus.latest("place:show")) bus.emit("place:show", null);
    if (bus.latest("country:select")) bus.emit("country:select", null);
  });
  await slidesSettled(page);
}

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  // A data folder of its own: the layers and settings set here stay out of the shared one.
  home = mkdtempSync(join(tmpdir(), "maats-placebar-"));
  cpSync(join(TEST_HOME, "packs"), join(home, "packs"), { recursive: true });
  port = await freePort();
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  ({ page, external, errors } = await openPage(browser, port, VIEWPORT, (p) => p.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/countries") asked.countries++;
  })));
  await goTo(page, 0, 45, 4);
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  if (home) rmSync(home, { recursive: true, force: true });
});

test("a: the first click of a fresh page names the country; the next click on bare map (on its ring) only puts it away", async () => {
  assert.equal(asked.countries, 0, "the shapes were asked for before any click");
  assert.ok(!(await visible("#place-bar")), "the place bar shows at the start");
  await clickAt(FRANCE);
  const now = await barShows();
  assert.equal(now.kind, "picked");
  assert.equal(now.name, "France", "the first click of the session did not name the country");
  assert.match(now.position, /^\d+\.\d\d N \d+\.\d\d E$/);
  assert.equal(await text("#place-bar-words"), `France ${now.position}`);
  // A comma after the name, drawn by the page ("France, 48.86 N 2.35 E").
  assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById("place-bar-name"), "::after").content), '","');
  // One line at 1366 x 768: nothing behind More, as high as the design's 36 px (with its border).
  assert.deepEqual(now.behind, []);
  assert.ok((await page.locator("#place-bar").boundingBox()).height <= 40, "the place bar is more than one line");
  const point = await picked();
  assert.ok(Math.abs(point.lat - FRANCE[1]) < 0.5 && Math.abs(point.lon - FRANCE[0]) < 0.5, JSON.stringify(point));
  assert.deepEqual({ country: now.country, weather: now.weather, news: now.news, remove: now.remove },
    { country: true, weather: true, news: false, remove: false }, "the buttons of a country clicked with News off");
  // More opens the right-click menu of this place, over the bar; Esc closes it and leaves the bar.
  assert.ok(await visible("#place-bar-more"), "More is hidden now that the right-click menu exists");
  await page.click("#place-bar-more");
  await page.waitForFunction(() => !document.getElementById("context-menu").hidden);
  assert.match(await text("#context-menu-title"), /^France, \d+\.\d\d N \d+\.\d\d E$/);
  assert.equal(await page.getAttribute("#place-bar-more", "aria-expanded"), "true");
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.getElementById("context-menu").hidden);
  assert.ok((await bar()).shown, "Esc in the menu put the place bar away too");
  assert.equal(await page.getAttribute("#place-bar-more", "aria-expanded"), "false");
  // The shapes were fetched once and nothing was drawn; Settings still says off.
  assert.equal(asked.countries, 1);
  const seen = await countries();
  assert.equal(seen.state, "off");
  assert.deepEqual(seen.sources, { outlines: -1, marks: -1 });
  assert.equal((await engineState()).settings.countries, false);
  // No control under 28 px.
  const heights = await page.evaluate(() => [...document.querySelectorAll("#place-bar button")]
    .filter((button) => button.checkVisibility()).map((button) => button.getBoundingClientRect().height));
  assert.ok(heights.every((height) => height >= 28), `a place bar button is under 28 px: ${heights}`);
  await shot(page, FOLDER, "a-france");

  // The second click lands on the ring (the same point): a click on bare map, which only puts the bar away.
  await clickAt(FRANCE);
  await barGone("a click on the ring did not put the bar away");
  assert.equal(await picked(), null);
  await sleep(500);
  assert.ok(!(await bar()).shown, "the click that put the bar away named a new place too");
  // The next one names a place again.
  await clickAt([4, 48]);
  assert.equal((await barShows()).name, "France");
  assert.deepEqual(errors, []);
  await clean();
});

test("b: the sea is 'At sea'; a double-click zooms and names nothing", async () => {
  await goTo(page, -10, 45, 4);
  await clickAt(SEA);
  assert.equal((await barShows()).name, "At sea");
  assert.equal((await bar()).country, false, "a Country card on the sea");
  await clickAt(SEA);
  await barGone();
  const zoom = await page.evaluate(() => window.__maats.map.getZoom());
  const at = await onPage(...FRANCE);
  await page.mouse.dblclick(at.x, at.y);
  await page.waitForFunction((zoom) => window.__maats.map.getZoom() > zoom + 0.5 && !window.__maats.map.isMoving(), zoom);
  await sleep(600);
  assert.ok(!(await bar()).shown, "a double-click named a place");
  assert.equal(await picked(), null);
  assert.deepEqual(errors, []);
  await goTo(page, 0, 45, 4);
});

test("c: Country card opens the country's card and draws its outline alone; Esc closes the card, then the bar", async () => {
  await clickAt(FRANCE);
  await barShows();
  await page.click("#place-bar-country");
  await page.waitForFunction(() => document.getElementById("details").dataset.form === "country");
  await slidesSettled(page);
  await until(async () => (await countries()).chosen?.name === "France", "France was not chosen");
  await until(async () => {
    const { order } = await countries();
    return order.fill >= 0 && order.chosen >= 0 && order.line === -1;
  }, async () => `the chosen country was not drawn alone: ${JSON.stringify((await countries()).order)}`);
  assert.equal((await countries()).state, "off", "the outlines went on");
  await shot(page, FOLDER, "c-country-card");
  // Its links work with the outlines off too: the engine opens the licence and the article, as the card's buttons
  // ask (under --source fake: noted only, never opened).
  const opens = await page.evaluate(() => Promise.all([{ country: "licence" }, { country: "wikipedia:FR" }].map(async (body) =>
    (await fetch("/api/open", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).status)));
  assert.deepEqual(opens, [204, 204], "the card's links were refused with the outlines off");
  await pointerAway();
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => window.__maats.bus.latest("country:select") === null);
  assert.ok((await bar()).shown, "Esc took the bar before the country's card");
  await until(async () => (await countries()).order.chosen === -1, "the chosen outline stayed");
  await page.keyboard.press("Escape");
  await barGone("the second Esc did not put the bar away");
  assert.deepEqual(errors, []);
});

test("d: Weather here: with Weather off it switches it on at once (ahead of a feed note) with Undo; then a line of the weather", async () => {
  await layers({ weather: false, cameras: true });
  try {
    await until(async () => (await notes()).now?.kind === "feed", async () => `no note of the feeds: ${JSON.stringify(await notes())}`, 8000);
    assert.match((await notes()).now.words, /Zoom in to see cameras/);
    await clickAt(FRANCE);
    await barShows();
    await page.click("#place-bar-weather");
    await until(async () => (await notes()).now?.id === "own:weather-on", async () => `the note waits: ${JSON.stringify(await notes())}`, 1000);
    assert.equal((await notes()).now.words, "Weather switched on to show it.");
    assert.equal(await text("#slot-note-do"), "Undo");
    await until(async () => (await engineState()).layers.weather === true, "Weather did not go on");
    await until(async () => {
      const line = (await bar()).line;
      return line !== null && !/Reading/.test(line);
    }, async () => `no weather line: ${JSON.stringify(await bar())}`);
    assert.match((await bar()).line, /°|Weather here|Feels like|Wind/);
    await shot(page, FOLDER, "d-weather-here");
    // Undo switches it off again.
    await page.click("#slot-note-do");
    await until(async () => (await engineState()).layers.weather === false, "Undo did not switch Weather off");
    // Undo only ever switches Weather off: switched off meanwhile by hand, Undo leaves it off.
    await page.click("#place-bar-weather");
    await until(async () => (await notes()).now?.id === "own:weather-on", "no note the second time", 3000);
    // (The pointer rests on the note, which holds it while the layer is switched off by hand.)
    await page.hover("#slot-note-do");
    await until(async () => (await engineState()).layers.weather === true, "Weather did not go on the second time");
    await layers({ weather: false });
    assert.equal((await notes()).now?.id, "own:weather-on", "the note went before its Undo could be pressed");
    await page.click("#slot-note-do");
    await sleep(1500);
    assert.equal((await engineState()).layers.weather, false, "Undo switched Weather on again");
    // With Weather on, no note: the line at once.
    await layers({ weather: true });
    await page.click("#place-bar-close");
    await barGone("the cross did not put the bar away");
    await clickAt(FRANCE);
    await barShows();
    await page.click("#place-bar-weather");
    await until(async () => (await bar()).line !== null, "no weather line with Weather on");
    // News here: shown while News is on, greyed with its reason this far out (zoom 4 is the edge: zoom out first).
    await page.evaluate(() => window.__maats.map.jumpTo({ zoom: 3 }));
    await layers({ news: true });
    // Too far out it goes behind More, whose entry says why (DESIGN.md 5.1).
    await until(async () => (await bar()).news && (await bar()).newsGreyed && (await bar()).behind.includes("news"),
      async () => `News here: ${JSON.stringify(await bar())}`);
    assert.ok(!(await page.isVisible("#place-bar-news")), "News here stands greyed on the bar");
    assert.equal(await page.getAttribute("#place-bar-news", "aria-disabled"), "true");
    await page.click("#place-bar-more");
    await page.waitForFunction(() => !document.getElementById("context-menu").hidden);
    const entries = await page.evaluate(() => window.__maats.contextMenu.now().entries.map((entry) => entry.words));
    assert.ok(entries.includes("News here: zoom in first"), `More's menu: ${JSON.stringify(entries)}`);
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.getElementById("context-menu").hidden);
  } finally {
    await layers({ weather: false, cameras: false, news: false });
    await clean();
    await goTo(page, 0, 45, 4);
  }
  assert.deepEqual(errors, []);
});

test("e: a found place stays (no fading) and its bar has Remove; cross, a bare click and one Esc take the place too", async () => {
  await find();
  const now = await barShows();
  assert.deepEqual({ kind: now.kind, name: now.name, country: now.country, remove: now.remove },
    { kind: "found", name: FOUND.label, country: false, remove: true });
  await shot(page, FOLDER, "e-found");
  // Once it faded after 27.5 seconds; now it stays.
  await sleep(30000);
  assert.ok((await shown()) !== null, "the found place went by itself");
  assert.equal((await shown()).opacity, 1);
  assert.ok((await bar()).shown);
  await page.click("#place-bar-remove");
  await barGone();
  assert.equal(await shown(), null, "Remove left the place on the map");

  await find();
  await barShows();
  await page.click("#place-bar-close");
  await barGone();
  assert.equal(await shown(), null, "the cross left the found place on the map");

  // A bare click takes it away, and only that; the next bare click names a place.
  await find();
  await barShows();
  const away = await page.evaluate(() => {
    const corner = window.__maats.map.getContainer().getBoundingClientRect();
    return { x: corner.left + corner.width * 0.3, y: corner.top + corner.height * 0.4 };
  });
  await page.mouse.click(away.x, away.y);
  await until(async () => (await shown()) === null, "a bare click left the found place on the map");
  await barGone();
  await sleep(500);
  assert.equal(await picked(), null, "the click that put the found place away named a place too");
  await page.mouse.click(away.x, away.y);
  assert.equal((await barShows()).kind, "picked");
  await clean();

  // One Esc: the bar and its pin.
  await find();
  await barShows();
  await pointerAway();
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  await page.keyboard.press("Escape");
  await barGone("Esc left the bar");
  assert.equal(await shown(), null, "Esc left the found place on the map");
  assert.deepEqual(errors, []);
  await goTo(page, 0, 45, 4);
});

test("f: the map's own buttons: zoom by one step, following on; North up greyed while north is up; the scale", async () => {
  // North is up: greyed, with its reason.
  assert.equal(await page.getAttribute("#north-up", "aria-disabled"), "true");
  assert.match(await page.getAttribute("#north-up", "data-tip"), /North is up already/);
  assert.equal(await page.getAttribute("#north-up", "aria-label"), "North up");
  const before = await page.evaluate(() => window.__maats.map.getZoom());
  /** The scale as drawn: its words, and its bar's length. */
  const scale = () => page.evaluate(() => ({
    words: document.getElementById("scale-words").textContent, px: document.getElementById("scale-bar").getBoundingClientRect().width,
  }));
  const scaleBefore = await scale();
  assert.match(scaleBefore.words, /^[\d,]+ (km|m)$/);
  assert.ok(scaleBefore.px > 20 && scaleBefore.px <= 120 * VIEWPORT.width / 1366 * 1.01 + 1, JSON.stringify(scaleBefore));
  await page.click("#zoom-in");
  await page.waitForFunction((zoom) => Math.abs(window.__maats.map.getZoom() - zoom - 1) < 0.01 && !window.__maats.map.isMoving(), before);
  // One step in: the same distance is twice as long, or a shorter round distance stands there.
  await until(async () => {
    const now = await scale();
    return now.words !== scaleBefore.words || Math.abs(now.px - 2 * scaleBefore.px) < 2;
  }, async () => `the scale did not follow the zoom: ${JSON.stringify([scaleBefore, await scale()])}`, 2000);
  await page.click("#zoom-out");
  await page.waitForFunction((zoom) => Math.abs(window.__maats.map.getZoom() - zoom) < 0.01 && !window.__maats.map.isMoving(), before);
  // A turned map: North up works, and its needle turns with the map.
  await page.evaluate(() => window.__maats.map.jumpTo({ bearing: 40 }));
  await until(async () => (await page.getAttribute("#north-up", "aria-disabled")) === null, "North up stayed greyed on a turned map");
  assert.equal(await page.evaluate(() => window.__maats.bus.latest("map:turned")), true);
  assert.match(await page.evaluate(() => document.querySelector("#north-up .icon").style.transform), /rotate\(-40/);
  await shot(page, FOLDER, "f-turned");
  await page.click("#north-up");
  await page.waitForFunction(() => Math.abs(window.__maats.map.getBearing()) < 0.01 && !window.__maats.map.isMoving());
  await until(async () => (await page.getAttribute("#north-up", "aria-disabled")) === "true", "North up was not greyed again");
  assert.equal(await page.evaluate(() => window.__maats.bus.latest("map:turned")), false);
  // At the map's limit Zoom in is greyed, with its reason.
  await page.evaluate(() => window.__maats.map.jumpTo({ zoom: window.__maats.map.getMaxZoom() }));
  await until(async () => (await page.getAttribute("#zoom-in", "aria-disabled")) === "true", "Zoom in was not greyed at the limit");
  assert.equal(await page.getAttribute("#zoom-in", "data-tip"), "Zoomed in as far as the map goes");
  await goTo(page, 0, 45, 4);
  assert.equal(await page.getAttribute("#zoom-in", "aria-disabled"), null);

  // Zooming while tracking keeps following.
  await layers({ ships: true });
  try {
    await page.waitForFunction(() => window.__maats.fleet.size().ships > 2900, null, { timeout: 20000 });
    await track();
    const zoom = await page.evaluate(() => window.__maats.map.getZoom());
    await page.click("#zoom-in");
    await page.waitForFunction((zoom) => Math.abs(window.__maats.map.getZoom() - zoom - 1) < 0.01, zoom);
    await sleep(400);
    assert.deepEqual(await tracked(), { id: PILOT, following: true }, "zooming with the button let go of the ship");
    await page.click("#zoom-out");
    await page.waitForFunction((zoom) => Math.abs(window.__maats.map.getZoom() - zoom) < 0.01, zoom);
    await sleep(400);
    assert.deepEqual(await tracked(), { id: PILOT, following: true });
    await shot(page, FOLDER, "f-tracking");

    // Esc puts a place bar away before it stops the tracking.
    const corner = await page.locator("#map").boundingBox();
    await page.mouse.click(corner.x + corner.width * 0.25, corner.y + corner.height * 0.3);
    await barShows("a bare click while tracking showed no bar");
    assert.equal((await tracked()).id, PILOT, "a bare click let go of the ship");
    await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
    await page.keyboard.press("Escape");
    await barGone("Esc did not put the bar away first");
    assert.equal((await tracked()).id, PILOT, "Esc stopped the tracking before it put the bar away");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => window.__maats.fleet.selectedId === null);
  } finally {
    if ((await tracked()).id !== null) await letGo();
    await layers({ ships: false });
    await goTo(page, 0, 45, 4);
  }
  assert.deepEqual(errors, []);
});

test("g: with outlines on a click chooses the country as before and shows no bar", async () => {
  await outlines(true);
  try {
    await until(async () => (await countries()).state === "fake", "the outlines did not come");
    await clickAt(FRANCE);
    await until(async () => (await countries()).chosen?.name === "France", "the click chose no country");
    await sleep(600);
    assert.ok(!(await bar()).shown, "a bar showed with the outlines on");
  } finally {
    await clean();
    await outlines(false);
  }
  assert.deepEqual(errors, []);
});

test("g2: with outlines on a bare click still puts away a found place (bar and pin), and a bar made by Weather here", async () => {
  await outlines(true);
  try {
    await until(async () => (await countries()).state === "fake", "the outlines did not come");
    await find();
    await barShows();
    // A click on the sea: the found place and its bar go.
    await clickAt(await page.evaluate(() => {
      const { map } = window.__maats;
      const c = map.getCenter();
      return [c.lng - 4, c.lat - 1.5];
    }));
    await until(async () => (await shown()) === null, "a bare click with the outlines on left the found place on the map");
    await barGone("a bare click with the outlines on left the found place's bar");
    // A click on a country: its card opens and the found place goes.
    await goTo(page, 0, 45, 4);
    await find();
    await barShows();
    await goTo(page, 0, 45, 4);
    await clickAt(FRANCE);
    await until(async () => (await countries()).chosen?.name === "France", "the click chose no country");
    await until(async () => (await shown()) === null, "a click on a country left the found place on the map");
    await barGone("a click on a country left the found place's bar");
    await page.evaluate(() => window.__maats.bus.emit("country:select", null));
    // (Choosing France took the map to it: back to the view where SEA is open sea in sight.)
    await goTo(page, 0, 45, 4);
    // A bar made by the menu's Weather here (the place bar of a point), put away by a bare click.
    await page.evaluate(() => window.__maats.bus.emit("place:picked",
      { lat: 46.5, lon: 2.35, country: { key: "FR", cc: "FR", name: "France" }, lists: true }));
    await barShows();
    await clickAt(SEA);
    await barGone("a bare click with the outlines on left the place bar");
  } finally {
    await clean();
    await outlines(false);
    await goTo(page, 0, 45, 4);
  }
  assert.deepEqual(errors, []);
});

test("g3: short of room (1000 x 560, News on) the bar stays one line: News here, then Weather here go behind More", async () => {
  await page.setViewportSize({ width: 1000, height: 560 });
  await layers({ news: true });
  try {
    await goTo(page, 0, 45, 5);
    await clickAt(FRANCE);
    const now = await barShows();
    const box = await page.locator("#place-bar").boundingBox();
    assert.ok(box.height <= 40, `the bar is ${box.height} px high: more than one line`);
    assert.ok(now.behind.length > 0 && now.behind[0] === "news", `behind More: ${JSON.stringify(now.behind)}`);
    for (const part of now.behind) {
      const id = { news: "#place-bar-news", weather: "#place-bar-weather", position: "#place-bar-position" }[part];
      assert.ok(!(await page.isVisible(id)), `${id} is behind More but in sight`);
    }
    // The card button, More and the cross never go.
    for (const id of ["#place-bar-country", "#place-bar-more", "#place-bar-close"]) assert.ok(await page.isVisible(id), `${id} went`);
    // More has what went behind it.
    await page.click("#place-bar-more");
    await page.waitForFunction(() => !document.getElementById("context-menu").hidden);
    const entries = await page.evaluate(() => window.__maats.contextMenu.now().entries.map((entry) => entry.words));
    if (now.behind.includes("weather")) assert.ok(entries.includes("Weather here"), JSON.stringify(entries));
    assert.ok(entries.some((words) => words.startsWith("News here")), JSON.stringify(entries));
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.getElementById("context-menu").hidden);
    await shot(page, FOLDER, "g3-short-of-room");
  } finally {
    await clean();
    await layers({ news: false });
    await page.setViewportSize(VIEWPORT);
    await goTo(page, 0, 45, 4);
  }
  assert.deepEqual(errors, []);
});

test("h: with outlines on but the shapes refused, a bare click still shows the bar (the position)", async () => {
  await outlines(true);
  const fresh = await openPage(browser, port, VIEWPORT, (p) => p.route("**/api/countries", (route) => route.fulfill({ status: 503 })));
  try {
    const other = fresh.page;
    await goTo(other, 0, 45, 4);
    await other.waitForFunction(() => window.__maats.countries.probe().state === "failed", null, { timeout: 10000 });
    const at = await other.evaluate(([lon, lat]) => {
      const { map } = window.__maats;
      const corner = map.getContainer().getBoundingClientRect();
      const here = map.project([lon, lat]);
      return { x: corner.left + here.x, y: corner.top + here.y };
    }, FRANCE);
    await other.mouse.click(at.x, at.y);
    await other.waitForFunction(() => window.__maats.placeBar.now().shown, null, { timeout: 6000 });
    const now = await other.evaluate(() => window.__maats.placeBar.now());
    assert.equal(now.name, "", "a name without the shapes");
    assert.match(now.position, /^\d+\.\d\d N \d+\.\d\d E$/);
    assert.equal(now.country, false);
    await shot(other, FOLDER, "h-no-shapes");
    assert.deepEqual(fresh.errors.filter((error) => !/^503 for .*\/api\/countries/.test(error)
      && !/Failed to load resource: the server responded with a status of 503/.test(error)), []);
    assert.deepEqual(fresh.external, []);
  } finally {
    await fresh.page.context().close();
    await outlines(false);
  }
});

test("i: nothing left this PC, and the page reported no error", async () => {
  await pointerAway();
  nothingLeftThisPc();
  assert.deepEqual(errors, []);
  await mapSettled(page);
});
