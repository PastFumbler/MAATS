// Countries on the map (docs/ARCHITECTURE.md, "Countries"): the real page in
// headless Edge against the real engine with --source fake, whose made-up
// country shapes (engine/data/fake_countries.json: rough boxes in Natural
// Earth's own form) stand in for the place lists' Natural Earth file.
//
//   - off at the start: the switch in Settings, Display says Off, nothing is
//     in the map's style; a plain click asks for the shapes once, for the
//     place bar (stage R1), and still draws nothing;
//   - on (the switch, then the key Y): the outlines in the map's own style,
//     above the night side and under the borders and names, on two looks and
//     on the globe, in each look's own colours;
//   - pointing at a country lights it up; a click chooses it (its fill, its
//     edge and its name, said to a screen reader); Esc lets it go; a
//     double-click, quick or slow, zooms and chooses nothing; a click on the
//     sea or on the chosen country changes nothing;
//   - a click on a made-up ship lying over a country chooses the ship, never
//     the country, and lets a chosen country go; a click on a country still
//     waiting is forgotten when a ship is clicked or Esc pressed; the 180
//     degree line (Russia and Fiji on both sides);
//   - beside the ball nothing is found; the frame times, with and without;
//   - a country's card: its flag, its made-up description and facts with the
//     credit the licence asks for (the article and the licence opened by the
//     engine, the credits panel), its ships and planes, its news with "Show
//     on map" and "More", a place with no article, one whose article could
//     not be read, a small window (1000 by 560), Esc;
//   - the key Y, said on the map's line; remembered over a reload; "No map installed" draws them too; without
//     the place lists the switch says why and nothing breaks;
//   - no page-policy violation, nothing left this PC, no page error.
//
// Data folders of their own (a COPY of the test map pack, deleted
// afterwards). Every shape and place here is made up. Screenshots go to
// tests/artifacts/countries/.
//
//   cd window && node --test --test-concurrency=1 ../tests/window/countries.test.mjs

import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  frameTimes, freePort, goTo, launchBrowser, LOOK_KEYS, mapSettled, openPage, pictureFacts, shot, sleep, startEngine,
  startTestEngine, stopEngine, TEST_HOME, tinyPacks,
} from "./harness.mjs";

const FOLDER = "countries";
const VIEWPORT = { width: 1366, height: 768 };
const SWITCH = "#settings-countries-switch";
const MAP = "#map";
const TEST_DATA_WORDS = "Test data: made up by Planeteer - MAATS, from nobody.";

let port, home, engine, browser, page, context, external, errors, items;
const asked = { countries: 0 };

async function prepare(p) {
  await p.addInitScript(() => {
    window.__policy = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      window.__policy.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
  });
  p.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/countries") asked.countries++;
  });
}

// ---------------------------------------------------------------- helpers

const text = async (selector, on = page) => ((await on.textContent(selector)) ?? "").replace(/\s+/g, " ").trim();
const attr = (selector, name, on = page) => on.getAttribute(selector, name);
const probe = (on = page) => on.evaluate(() => window.__maats.countries.probe());
const engineState = (on = page) => on.evaluate(async () => (await (await fetch("/api/state")).json()));
const chosenOnBus = (on = page) => on.evaluate(() => window.__maats.bus.latest("country:select") ?? null);
const pointerAway = (on = page) => on.mouse.move(VIEWPORT.width - 340, VIEWPORT.height - 40);

async function until(happened, complaint, ms = 15000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, typeof complaint === "function" ? await complaint() : complaint);
    await sleep(50);
  }
}

/** Where a point of the earth is on the page (null when it is not on the map: beside the ball, or off screen). */
const onPage = (lon, lat, on = page) => on.evaluate(([lon, lat]) => {
  const { map } = window.__maats;
  const corner = map.getContainer().getBoundingClientRect();
  const here = map.project([lon, lat]);
  if (here.x < 0 || here.y < 0 || here.x > corner.width || here.y > corner.height) return null;
  return { x: corner.left + here.x, y: corner.top + here.y, mapX: here.x, mapY: here.y };
}, [lon, lat]);

/** The country the page finds at a point of the earth, as the pointer would. */
const keyThere = (lon, lat, on = page) => on.evaluate(([lon, lat]) => {
  const { map, countries } = window.__maats;
  const here = map.project([lon, lat]);
  return countries.keyAt(here.x, here.y);
}, [lon, lat]);

async function openDisplay(on = page) {
  if (!(await on.isVisible("#settings-panel"))) await on.click("#settings-open");
  await on.click("#settings-tab-display");
}

async function closeSettings(on = page) {
  if (await on.isVisible("#settings-panel")) await on.click("#settings-close");
  await until(async () => !(await on.isVisible("#settings-panel")), "Settings did not close");
}

/** Countries on or off with its switch in Settings, Display, saved in the engine. */
async function countriesSwitch(on) {
  await openDisplay();
  if ((await attr(SWITCH, "aria-checked")) !== String(on)) await page.click(SWITCH);
  await until(async () => (await engineState()).settings.countries === on, `Countries was not saved ${on ? "on" : "off"}`);
  assert.equal(await attr(SWITCH, "aria-checked"), String(on));
  await closeSettings();
  await pointerAway();
}

/** Waits until the outlines are in the map's style with the made-up shapes. */
async function drawn(on = page) {
  await until(async () => {
    const seen = await probe(on);
    return seen.on && seen.state === "fake" && seen.order.line >= 0 && seen.sources.outlines === seen.count;
  }, async () => `the outlines were not drawn: ${JSON.stringify(await probe(on))}`);
}

async function layer(key, id, on) {
  if ((await engineState()).layers[id] === on) return;
  await pointerAway();
  await page.keyboard.press(key);
  await until(async () => (await engineState()).layers[id] === on, `${id} did not go ${on ? "on" : "off"}`);
}

async function globe(on) {
  if ((await attr("#globe-toggle", "aria-pressed")) !== String(on)) await page.click("#globe-toggle");
  await until(async () => (await page.evaluate(() => window.__maats.globe().projection)) === (on ? "globe" : "mercator"),
    "the projection did not change");
  await pointerAway();
  await mapSettled(page);
}

async function look(key, style) {
  await pointerAway();
  await page.keyboard.press(key);
  await until(async () => (await page.evaluate(() => window.__maats.bus.latest("map:look")?.style)) === style,
    `the look did not become ${style}`);
  await mapSettled(page);
}

/** Points at a place, and waits until the page has lit up that country (or none). */
async function pointAt(lon, lat, key) {
  const at = await onPage(lon, lat);
  assert.ok(at, `${lon}, ${lat} is not on the map`);
  await page.mouse.move(at.x - 3, at.y - 3);
  await page.mouse.move(at.x, at.y);
  await until(async () => (await probe()).hovered === key,
    async () => `pointing at ${lon}, ${lat} did not light up ${key}: ${JSON.stringify(await probe())}`);
  return at;
}

/** Clicks a place, and waits until the chosen country is the one wanted (or stays as it was). */
async function clickAt(lon, lat) {
  const at = await onPage(lon, lat);
  assert.ok(at, `${lon}, ${lat} is not on the map`);
  await page.mouse.move(at.x, at.y);
  await page.mouse.click(at.x, at.y);
  return at;
}

function nothingLeftThisPc() {
  assert.deepEqual(external, [], "the page asked for something outside this machine");
}

// ---------------------------------------------------------------- the tests

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  home = mkdtempSync(join(tmpdir(), "maats-countries-"));
  cpSync(join(TEST_HOME, "packs"), join(home, "packs"), { recursive: true });
  // The made-up satellite and terrain maps (tests/helpers/tinypacks.py): the other looks of test g.
  tinyPacks(join(home, "packs"), "satellite-z10:satellite:10", "terrain-z7:terrain:7");
  port = await freePort();
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  ({ page, context, external, errors, items } = await openPage(browser, port, VIEWPORT, prepare));
  await goTo(page, 20, 30, 2);
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  if (home) rmSync(home, { recursive: true, force: true });
});

test("a: off at the start: the switch in Settings, Display says Off; nothing is asked or drawn", async () => {
  await openDisplay();
  assert.equal(await text("#settings-countries-label"), "Countries");
  assert.equal(await text("#settings-countries-name"), "Country outlines");
  assert.equal(await attr(SWITCH, "aria-checked"), "false");
  assert.equal(await text(`${SWITCH} .switch-word`), "Off");
  assert.equal(await attr(SWITCH, "aria-keyshortcuts"), "Y");
  assert.match(await text("#settings-countries-words"), /outline.*Point at a country.*click.*Esc.*Key Y/);
  assert.equal(await text("#settings-countries-state"), "");
  assert.ok(await page.isHidden("#settings-countries-get"));
  await shot(page, FOLDER, "a-settings-off", page.locator("#settings-panel"));
  await closeSettings();
  assert.equal((await engineState()).settings.countries, false);
  await sleep(500);
  const seen = await probe();
  assert.equal(seen.on, false);
  assert.equal(seen.state, "off");
  assert.deepEqual([seen.order.fill, seen.order.line, seen.order.chosen], [-1, -1, -1]);
  assert.deepEqual(seen.sources, { outlines: -1, marks: -1 });
  assert.equal(asked.countries, 0, "the shapes were asked for while the switch was off");
  // Pointing at a country does nothing while off; a plain click names the place in the place bar (stage R1): the
  // shapes are asked for once for it, tested at that one point, and nothing is chosen or drawn.
  await page.mouse.move(683, 400);
  await sleep(300);
  assert.equal((await probe()).tests, 0, "the pointer was tested while the switch was off");
  await page.mouse.click(683, 400);
  await page.waitForFunction(() => window.__maats.placeBar.now().shown, null, { timeout: 6000 });
  const after = await probe();
  assert.equal(after.tests, 1, "the click's point was not tested once");
  assert.equal(after.state, "off", "Settings no longer says off");
  assert.deepEqual(after.sources, { outlines: -1, marks: -1 }, "something was drawn while off");
  assert.equal(asked.countries, 1, "the shapes were not asked for once for the click");
  assert.equal(await chosenOnBus(), null);
  assert.equal(await text("#settings-countries-state"), "");
  await page.click("#place-bar-close");
  await page.waitForFunction(() => !window.__maats.placeBar.now().shown);
  nothingLeftThisPc();
});

test("b: on: the outlines in the map's own style, above the night side, under the borders and names; the line says how many", async () => {
  // Day and night on, to see where the outlines lie against the night side.
  await pointerAway();
  await page.keyboard.press("d");
  await countriesSwitch(true);
  await drawn();
  assert.equal(asked.countries, 1);
  const seen = await probe();
  assert.equal(seen.count, 18);
  assert.equal(seen.sources.marks, 0);
  assert.ok(seen.order.fill < seen.order.line && seen.order.line < seen.order.chosen, JSON.stringify(seen.order));
  assert.ok(seen.order.chosen < seen.order.firstBorder && seen.order.chosen < seen.order.firstName, JSON.stringify(seen.order));
  assert.ok(seen.order.wx >= 0 && seen.order.wx < seen.order.fill, `the night side is not under the countries: ${JSON.stringify(seen.order)}`);
  await openDisplay();
  assert.equal(await text("#settings-countries-state"), "18 made-up countries (test data).");
  assert.ok(await page.isHidden("#settings-countries-get"));
  await closeSettings();
  await page.keyboard.press("d");
  await goTo(page, 20, 30, 2);
  await pointerAway();
  await shot(page, FOLDER, "b-ops-outlines");
  nothingLeftThisPc();
});

test("c: pointing lights a country up; a click chooses it, with its name; Esc lets it go", async () => {
  await goTo(page, 134, -25, 3);
  const before = await shot(page, FOLDER, "c-before", page.locator(MAP));
  await pointAt(134, -25, "AU");
  // The one lit up is in the small source; nothing chosen yet.
  assert.equal((await probe()).sources.marks, 1);
  await sleep(300);
  const lit = await shot(page, FOLDER, "c-hover-australia", page.locator(MAP));
  assert.ok((await pictureFacts(page, lit, before)).changed > 0.05, "pointing did not light the country up");
  // Off it, over the sea: nothing lit up.
  await pointAt(100, -30, null);
  assert.equal((await probe()).sources.marks, 0);
  // A click chooses it, after a short wait for a double-click.
  await clickAt(134, -25);
  await until(async () => (await probe()).chosen?.key === "AU", "the click did not choose Australia");
  assert.deepEqual(await chosenOnBus(), { key: "AU", cc: "AU", name: "Australia" });
  // Said to a screen reader (the line is out of sight).
  assert.equal(await text("#country-heard"), "Australia chosen. Esc lets it go.");
  // Its card opens in the details panel beside the map (the map grows narrower): the name stays on its point.
  await until(async () => (await attr("#details", "data-form")) === "country", "Australia's card did not open");
  await mapSettled(page);
  let seen = await probe();
  assert.equal(seen.name.text, "Australia");
  const label = await onPage(134, -25);
  assert.ok(Math.abs(seen.name.x - label.mapX) < 1 && Math.abs(seen.name.y - label.mapY) < 1,
    `${JSON.stringify(seen.name)} ${JSON.stringify(label)}`);
  // Its fill and its edge, and the one under the pointer (the same one) not twice.
  assert.equal(seen.sources.marks, 2);
  await sleep(300);
  await shot(page, FOLDER, "c-chosen-australia", page.locator(MAP));
  // The chosen one again, and the sea, change nothing.
  await clickAt(134, -25);
  await clickAt(100, -30);
  await sleep(600);
  assert.equal((await probe()).chosen?.key, "AU");
  // Pointing at another country lights it up beside the chosen one.
  await goTo(page, 24, -28, 4);
  await pointAt(29, -29.5, "LS");
  assert.equal((await probe()).sources.marks, 3);
  // The country in the hole of another is itself, the land round it the other.
  await pointAt(20, -30, "ZA");
  // Esc lets the chosen one go; the map stays where it is.
  const centre = await page.evaluate(() => window.__maats.map.getCenter().toArray());
  await pointerAway();
  await page.keyboard.press("Escape");
  await until(async () => (await probe()).chosen === null, "Esc did not let the country go");
  assert.equal(await chosenOnBus(), null);
  assert.equal(await text("#country-heard"), "Australia let go.");
  seen = await probe();
  assert.equal(seen.name, null);
  assert.deepEqual(await page.evaluate(() => window.__maats.map.getCenter().toArray()), centre);
  nothingLeftThisPc();
});

test("d: a double-click, quick or slow, zooms and chooses nothing; a click on another country chooses that one", async () => {
  // The start card stands in the Alert slot at the top middle of the map, over Finland: put away by its cross.
  if (await page.isVisible("#start-close")) await page.click("#start-close");
  await page.waitForSelector("#start-hint", { state: "hidden" });
  await goTo(page, 20, 55, 3.5);
  const at = await onPage(26, 64);
  const zoom = await page.evaluate(() => window.__maats.map.getZoom());
  await page.mouse.move(at.x, at.y);
  await page.mouse.dblclick(at.x, at.y);
  await sleep(900);
  assert.ok((await page.evaluate(() => window.__maats.map.getZoom())) > zoom + 0.5, "the double-click did not zoom");
  assert.equal((await probe()).chosen, null, "the double-click chose a country");
  // A slow double-click (Windows allows half a second between its clicks): the first click has chosen Finland by
  // the time the second comes; the double-click zooms and takes that back.
  await goTo(page, 20, 55, 3.5);
  const slow = await onPage(26, 64);
  const zoomSlow = await page.evaluate(() => window.__maats.map.getZoom());
  await page.mouse.move(slow.x, slow.y);
  await page.mouse.click(slow.x, slow.y);
  await until(async () => (await probe()).chosen?.key === "FI", "the first click of the slow double-click chose nothing");
  // (The second press only, as the second of a pair: mouse.click with a count of 2 would press twice.)
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.up({ clickCount: 2 });
  await sleep(900);
  assert.ok((await page.evaluate(() => window.__maats.map.getZoom())) > zoomSlow + 0.5, "the slow double-click did not zoom");
  assert.equal((await probe()).chosen, null, "the slow double-click left a country chosen");
  assert.equal(await chosenOnBus(), null);
  await goTo(page, 20, 55, 3.5);
  await clickAt(26, 64);
  await until(async () => (await probe()).chosen?.key === "FI", "the click did not choose Finland");
  // Its card opens beside the map, which grows narrower: the next click waits for the map to settle.
  await until(async () => (await attr("#details", "data-form")) === "country", "Finland's card did not open");
  await mapSettled(page);
  await clickAt(9, 61);
  await until(async () => (await probe()).chosen?.key === "NO", "the click did not choose Norway");
  // Norway's ISO_A2 is -99 in Natural Earth: its code is right all the same.
  assert.deepEqual(await chosenOnBus(), { key: "NO", cc: "NO", name: "Norway" });
  await goTo(page, 46, 9.5, 4);
  await clickAt(46, 9.5);
  await until(async () => (await probe()).chosen?.key === "A3:SOL", "the click did not choose the place with no code");
  assert.deepEqual(await chosenOnBus(), { key: "A3:SOL", cc: null, name: "Somaliland" });
  await pointerAway();
  await page.keyboard.press("Escape");
  await until(async () => (await probe()).chosen === null, "Esc did not let the country go");
});

test("e: a click on a made-up ship lying over a country chooses the ship, never the country, and lets a chosen one go", async () => {
  await layer("s", "ships", true);
  await until(async () => [...items.values()].filter((item) => item[1] === 0).length > 100, "the made-up ships did not come");
  // A ship inside a made-up country that stands alone (Finland's box holds the made-up fleet's Helsinki).
  let ship = null;
  for (const item of items.values()) {
    if (item[1] !== 0 || item[4] > 1 || item[2] < 59.9 || item[2] > 60.4 || item[3] < 21 || item[3] > 27.4) continue;
    await goTo(page, item[3], item[2], 9);
    const lone = await page.evaluate((id) => {
      const { map, fleet, countries } = window.__maats;
      const here = map.project(fleet.positionOf(id));
      // (Nothing else of the overlay within 40 pixels: the click can only mean this ship.)
      const others = fleet.overlay.pickObjects({ x: here.x - 40, y: here.y - 40, width: 80, height: 80 });
      return { key: countries.keyAt(here.x, here.y), others: others.length };
    }, item[0]);
    if (lone.key === "FI" && lone.others <= 1) {
      ship = item[0];
      break;
    }
  }
  assert.ok(ship, "no made-up ship stands alone inside a made-up country");
  const at = await page.evaluate((id) => {
    const { map, fleet } = window.__maats;
    const corner = map.getContainer().getBoundingClientRect();
    const here = map.project(fleet.positionOf(id));
    return { x: corner.left + here.x, y: corner.top + here.y };
  }, ship);
  // The pointer on the ship: its card, and no country lit up.
  await page.mouse.move(at.x - 3, at.y - 3);
  await page.mouse.move(at.x, at.y);
  await until(async () => (await page.evaluate(() => window.__maats.bus.latest("fleet:hover")?.id ?? null)) === ship,
    "the ship's hover card did not come");
  assert.equal((await probe()).hovered, null, "a country lit up under a ship");
  await page.mouse.click(at.x, at.y);
  await until(async () => (await page.evaluate(() => window.__maats.bus.latest("fleet:select")?.id ?? null)) === ship,
    "the click did not choose the ship");
  await sleep(700);
  assert.equal((await probe()).chosen, null, "the click on the ship chose the country too");
  await shot(page, FOLDER, "e-ship-wins");
  // Bare Finland near the ship (nothing of the overlay within 20 pixels), where a click chooses the country.
  const bare = async () => page.evaluate((id) => {
    const { map, fleet, countries } = window.__maats;
    const corner = map.getContainer().getBoundingClientRect();
    const ship = map.project(fleet.positionOf(id));
    for (const [dx, dy] of [[0, -120], [120, -120], [-120, -120], [0, -200], [160, 0], [-160, 0]]) {
      const x = ship.x + dx, y = ship.y + dy;
      if (countries.keyAt(x, y) !== "FI") continue;
      if (fleet.overlay.pickObjects({ x: x - 20, y: y - 20, width: 40, height: 40 }).length > 0) continue;
      return { x: corner.left + x, y: corner.top + y };
    }
    return null;
  }, ship);
  const shipNow = async () => page.evaluate((id) => {
    const { map, fleet } = window.__maats;
    const corner = map.getContainer().getBoundingClientRect();
    const here = map.project(fleet.positionOf(id));
    return { x: corner.left + here.x, y: corner.top + here.y };
  }, ship);
  // A country chosen, then the ship clicked: the country is let go (one thing at a time).
  let spot = await bare();
  assert.ok(spot, "no bare Finland near the ship");
  await page.mouse.click(spot.x, spot.y);
  await until(async () => (await probe()).chosen?.key === "FI", "the click on bare Finland did not choose it");
  let on = await shipNow();
  await page.mouse.click(on.x, on.y);
  await until(async () => (await probe()).chosen === null, "choosing the ship did not let the country go");
  assert.equal(await page.evaluate(() => window.__maats.bus.latest("fleet:select")?.id ?? null), ship);
  // A click on the country, and the ship clicked before it is chosen: the country's click is forgotten.
  spot = await bare();
  on = await shipNow();
  await page.mouse.click(spot.x, spot.y);
  await page.mouse.click(on.x, on.y);
  await sleep(700);
  assert.equal((await probe()).chosen, null, "a click on the country waiting chose it after the ship's click");
  // The same with Esc.
  spot = await bare();
  await page.mouse.click(spot.x, spot.y);
  await page.keyboard.press("Escape");
  await sleep(700);
  assert.equal((await probe()).chosen, null, "a click on the country waiting chose it after Esc");
  // Let the ship go again (Esc: the tracking), and the ships off.
  await pointerAway();
  await page.evaluate(() => window.__maats.bus.emit("fleet:select", null));
  await layer("s", "ships", false);
});

test("f: the 180 degree line: Russia and Fiji on both sides, Kiribati's islands apart; drawn and found on each side", async () => {
  await goTo(page, 180, 66, 3.5);
  assert.equal(await keyThere(179.5, 66), "RU");
  assert.equal(await keyThere(180.5, 66), "RU");
  assert.equal(await keyThere(191, 66), null);
  await pointAt(180.5, 66, "RU");
  await clickAt(178, 66);
  await until(async () => (await probe()).chosen?.key === "RU", "Russia was not chosen across the line");
  await sleep(300);
  await shot(page, FOLDER, "f-russia-across-the-line", page.locator(MAP));
  await goTo(page, 180, -17.5, 5);
  assert.equal(await keyThere(178, -17.5), "FJ");
  assert.equal(await keyThere(181, -17), "FJ");
  await pointAt(181, -17, "FJ");
  await goTo(page, -170, 1.5, 3);
  // (West of the line in this view: the same island, one world to the west.)
  assert.equal(await keyThere(173 - 360, 1.45), "KI");
  assert.equal(await keyThere(-157.4, 1.9), "KI");
  assert.equal(await keyThere(-165, 1.9), null);
  await pointerAway();
  await page.keyboard.press("Escape");
  await until(async () => (await probe()).chosen === null, "Esc did not let Russia go");
});

test("g: another look and the globe: drawn in the look's own colours, found on the ball, nothing beside it", async () => {
  await goTo(page, 134, -25, 3);
  const ops = await probe();
  await clickAt(134, -25);
  await until(async () => (await probe()).chosen?.key === "AU", "Australia was not chosen");
  // The Terrain look (a light one): the style is built again with the outlines and the chosen country in it.
  await look(LOOK_KEYS.terrain, "terrain");
  await drawn();
  let seen = await probe();
  assert.notEqual(seen.lineColour, ops.lineColour, "the outlines kept the dark look's colour on the light one");
  assert.equal(seen.chosen?.key, "AU");
  assert.equal(seen.sources.marks, 2);
  assert.ok(seen.order.chosen < seen.order.firstBorder && seen.order.chosen < seen.order.firstName, JSON.stringify(seen.order));
  await pointAt(140, -30, "AU");
  await pointerAway();
  await sleep(300);
  await shot(page, FOLDER, "g-terrain-chosen", page.locator(MAP));
  await look(LOOK_KEYS.satellite, "satellite");
  await drawn();
  seen = await probe();
  assert.equal(seen.chosen?.key, "AU");
  assert.ok(seen.order.chosen < seen.order.firstBorder && seen.order.chosen < seen.order.firstName, JSON.stringify(seen.order));
  await shot(page, FOLDER, "g-satellite", page.locator(MAP));
  await look(LOOK_KEYS.ops, "ops");
  // The globe: the same layers on the ball; a point on it is found, a point beside it is not.
  await globe(true);
  await goTo(page, 134, -25, 1.6);
  await drawn();
  seen = await probe();
  assert.equal(seen.chosen?.key, "AU");
  assert.equal(await keyThere(134, -25), "AU");
  assert.equal(await page.evaluate(() => window.__maats.countries.keyAt(4, 4)), null, "a country was found beside the ball");
  await pointAt(134, -25, "AU");
  await pointerAway();
  await sleep(300);
  await shot(page, FOLDER, "g-globe", page.locator(MAP));
  await globe(false);
  await pointerAway();
  await page.keyboard.press("Escape");
  await until(async () => (await probe()).chosen === null, "Esc did not let Australia go");
});

test("h: the frame times with the made-up fleet: the same with and without Countries, at rest and panning", async () => {
  await layer("s", "ships", true);
  await layer("p", "planes", true);
  await until(async () => {
    const c = await page.evaluate(() => window.__maats.bus.latest("fleet:counts"));
    return (c?.ships ?? 0) > 2500 && (c?.planes ?? 0) > 1000;
  }, "the made-up fleet is not all there", 30000);
  const pan = () => page.evaluate(() => {
    const { map } = window.__maats;
    map.panBy([300, 120], { duration: 1800 });
    setTimeout(() => map.panBy([-300, -120], { duration: 1800 }), 1850);
  });
  const measureOnce = async (moving, withCountries) => {
    await goTo(page, 15, 52, 4);
    if (withCountries) {
      // A chosen country and one lit up under a pointer that rests on bare map.
      await page.evaluate(() => window.__maats.bus.emit("country:select", { key: "CZ", cc: "CZ", name: "Czechia" }));
      const at = await onPage(-1, 46);
      await page.mouse.move(at.x, at.y);
    } else {
      await pointerAway();
    }
    await sleep(500);
    if (moving) await pan();
    return frameTimes(page, 3.4);
  };
  const better = (one, other) => (!one || other.median < one.median ? other : one);
  let stillWithout, panWithout, stillWith, panWith;
  for (let round = 0; round < 2; round++) {
    await countriesSwitch(false);
    stillWithout = better(stillWithout, await measureOnce(false, false));
    panWithout = better(panWithout, await measureOnce(true, false));
    await countriesSwitch(true);
    await drawn();
    stillWith = better(stillWith, await measureOnce(false, true));
    panWith = better(panWith, await measureOnce(true, true));
  }
  const said = (one) => `median ${one.median.toFixed(1)} ms, 99th ${one.p99.toFixed(1)} ms`;
  const seen = await probe();
  console.log(`frames: at rest without ${said(stillWithout)}, with ${said(stillWith)}; `
    + `panning without ${said(panWithout)}, with ${said(panWith)}; `
    + `${seen.tests} pointer tests, ${(seen.testMs / Math.max(1, seen.tests)).toFixed(3)} ms each`);
  for (const [name, withIt, without] of [["at rest", stillWith, stillWithout], ["panning", panWith, panWithout]]) {
    assert.ok(withIt.median <= without.median + 2,
      `${name}: Countries cost frames: ${withIt.median.toFixed(1)} ms against ${without.median.toFixed(1)} ms`);
  }
  assert.ok(seen.testMs / Math.max(1, seen.tests) < 1, `a pointer test took ${seen.testMs / seen.tests} ms`);
  await pointerAway();
  await page.evaluate(() => window.__maats.bus.emit("country:select", null));
  await layer("s", "ships", false);
  await layer("p", "planes", false);
});

test("i: the key Y; remembered over a reload; off takes everything away", async () => {
  await pointerAway();
  await page.keyboard.press("y");
  await until(async () => (await engineState()).settings.countries === false, "Y did not switch Countries off");
  await until(async () => (await probe()).order.line < 0, "the outlines stayed after Y");
  // The switch is out of sight: the map's line says what Y did (role status: a screen reader hears it too).
  assert.equal(await text("#style-said"), "Country outlines off.");
  await page.keyboard.press("y");
  await until(async () => (await engineState()).settings.countries === true, "Y did not switch Countries on");
  assert.equal(await text("#style-said"), "Country outlines on. Key Y switches them off.");
  await drawn();
  // A reload: the switch is remembered, the shapes asked once more, drawn again.
  await page.reload();
  await page.evaluate(() => window.__maats.ready);
  await drawn();
  await openDisplay();
  assert.equal(await attr(SWITCH, "aria-checked"), "true");
  await closeSettings();
  // Chosen, then off: let go, and nothing left in the map's style.
  await goTo(page, 15, 52, 4);
  await clickAt(15.3, 49.8);
  await until(async () => (await probe()).chosen?.key === "CZ", "Czechia was not chosen");
  await countriesSwitch(false);
  await until(async () => (await probe()).order.line < 0, "the outlines stayed");
  const seen = await probe();
  assert.equal(seen.chosen, null);
  assert.equal(await chosenOnBus(), null);
  assert.deepEqual(seen.sources, { outlines: -1, marks: -1 });
  assert.equal(seen.name, null);
  nothingLeftThisPc();
});

test("j: a country's card: its flag, description, facts and credit, its ships and planes, its news with Show on map; Esc; a small window", async () => {
  await countriesSwitch(true);
  await drawn();
  await layer("s", "ships", true);
  await layer("p", "planes", true);
  await layer("n", "news", true);
  const opened = [];
  const onOpen = (request) => {
    if (new URL(request.url()).pathname === "/api/open") opened.push(request.postDataJSON());
  };
  page.on("request", onOpen);
  // Fiji, chosen on the map: its card opens in the details panel.
  await goTo(page, 180, -17.5, 5);
  await clickAt(178, -17.5);
  await until(async () => (await probe()).chosen?.key === "FJ", "Fiji was not chosen");
  await until(async () => (await attr("#details", "data-form")) === "country", "the country's card did not open");
  assert.equal(await text("#country-title"), "Fiji");
  // Its description is read the first time (made up here): "being read", then the words.
  await until(async () => (await page.locator("#country-description p").count()) === 2, "the description did not come");
  assert.equal(await text("#country-short"), "Made-up country of the test data");
  assert.match(await text("#country-description p >> nth=0"), /^Fiji is a made-up country of Planeteer - MAATS's test data/);
  assert.ok(await page.isHidden("#country-state"));
  // The flag, a picture of the page's own files.
  await until(() => page.isVisible("#country-flag"), "the flag did not show");
  assert.equal(await attr("#country-flag", "src"), "/assets/flags/fj.svg");
  assert.equal(await attr("#country-flag", "alt"), "Flag of Fiji");
  assert.ok(await page.evaluate(() => document.getElementById("country-flag").naturalWidth > 0), "the flag did not load");
  assert.ok(await page.evaluate(() => document.getElementById("country-icon").classList.contains("is-off")));
  // The key facts, the population with its year.
  const facts = await page.evaluate(() => [...document.querySelectorAll("#country-facts dt")].map((term) =>
    [term.textContent, term.nextElementSibling?.textContent]));
  assert.deepEqual(facts, [["Capital", "Testville of Fiji"], ["Population", "1,234,567 (2026 estimate)"],
    ["Currency", "Test crown (TST)"], ["Official languages", "Testish, Sampleese"]]);
  // Made-up words are credited as test data, never to Wikipedia: no article or licence button.
  assert.equal(await text("#country-credit"), TEST_DATA_WORDS);
  assert.ok(await page.isHidden("#country-actions"), "made-up words offered a Wikipedia article");
  // The same in the credits panel, with the flags (not clicked: a click leaves this PC).
  const countryCredits = () => page.evaluate(() => [...document.querySelectorAll('#credits-list section[data-group="countries"] li')]
    .map((line) => ({ source: line.dataset.source, words: line.textContent.replace(/\s+/g, " ").trim(),
      links: [...line.querySelectorAll("a")].map((link) => link.href) })));
  await page.click("#credits-button");
  await until(() => page.isVisible('#credits-list section[data-group="countries"]'), "the credits list no Countries group");
  const credits = await countryCredits();
  assert.deepEqual(credits.map((line) => line.source), ["fake-countries", "flag-icons"]);
  assert.deepEqual([credits[0].words, credits[0].links], [TEST_DATA_WORDS, []]);
  assert.match(credits[1].words, /flag-icons.*Panayiotis Lipiridis.*MIT/);
  await page.click("#credits-close");
  // Ships flagged there and planes registered there, among those held: the engine's own numbers.
  const card = await page.evaluate(async () => (await (await fetch("/api/country/FJ")).json()));
  const { ships, planes } = card.counts;
  assert.ok(ships.on && planes.on && ships.held > 0 && planes.held > 0, JSON.stringify(card.counts));
  await until(async () => (await text("#country-ships"))
    === `Ships: ${ships.count} of the ${ships.held.toLocaleString("en-GB")} ships held fly its flag.`,
  async () => `ships: ${await text("#country-ships")} / ${JSON.stringify(ships)}`);
  // The planes against the engine's own numbers too (asked again each time: the made-up planes come and go).
  let planesNow = planes;
  await until(async () => {
    planesNow = (await page.evaluate(async () => (await (await fetch("/api/country/FJ")).json()))).counts.planes;
    return (await text("#country-planes")) === `Planes: ${planesNow.count.toLocaleString("en-GB")} of the `
      + `${planesNow.held.toLocaleString("en-GB")} ${planesNow.held === 1 ? "plane" : "planes"} held are registered here.`;
  }, async () => `planes: ${await text("#country-planes")} / ${JSON.stringify(planesNow)}`, 25_000);
  // Its news: the made-up headline that names Fiji, with Show on map beside it.
  await until(async () => (await page.locator("#country-news li").count()) > 0, "no news on the card");
  assert.match(await text("#country-news-words"),
    /^(1 news item held names this country or lies in it\.|[\d,]+ news items held name this country or lie in it, newest first\.)$/);
  assert.match(await text("#country-news li >> nth=0"), /Ferry services between Fiji and Tonga.*Example Freight Wire.*names it/);
  assert.equal(await attr("#country-news li >> nth=0 >> .news-locate", "aria-label"),
    "Show on map: Ferry services between Fiji and Tonga cut back after engine failures");
  assert.ok(await page.isHidden("#country-more"));
  await goTo(page, 20, 40, 3);
  await page.click("#country-news li >> nth=0 >> .news-locate");
  await until(async () => (await page.evaluate(() => window.__maats.bus.latest("news:locate")))?.lat === card.label[1],
    "Show on map did not show the item");
  await until(async () => {
    const [lon, lat] = await page.evaluate(() => window.__maats.map.getCenter().toArray());
    return Math.abs(lat - card.label[1]) < 0.5 && Math.abs(((lon - card.label[0] + 540) % 360) - 180) < 0.5;
  }, "the map did not fly to the item");
  await shot(page, FOLDER, "j-card-fiji");
  // A few rows, then "More" (made-up rows for a made-up answer: the engine's are checked above). Its words are given
  // here as if read from Wikipedia (made up all the same), for the credit and the two buttons of a real article.
  await page.route("**/api/country/TO", (route) => route.fulfill({ contentType: "application/json", body: JSON.stringify({
    ...card, key: "TO", cc: "TO", name: "Tonga", flag: null,
    about: { ...card.about, title: "Tonga (test)", link: "wikipedia", made_up: false },
    news: { on: true, count: 12, rows: Array.from({ length: 8 }, (_, n) => [`n:fake-press:${String(n + 1).padStart(12, "0")}`,
      `Made-up headline ${n + 1} from Tonga`, "Example Shipping Daily", Date.now() / 1000 - (n + 1) * 600, -21.2, -175.2, "in"]) },
  }) }));
  await page.evaluate(() => window.__maats.bus.emit("country:select", { key: "TO", cc: "TO", name: "Tonga" }));
  await until(async () => (await page.locator("#country-news li").count()) === 5, "not the first five rows");
  assert.equal(await text("#country-more"), "More (3)");
  assert.equal(await text("#country-news-words"), "12 news items held name this country or lie in it, newest first.");
  assert.ok(await page.isHidden("#country-flag"), "a flag was shown where none was named");
  assert.ok(!(await page.evaluate(() => document.getElementById("country-icon").classList.contains("is-off"))));
  // The credit the licence asks for, and the article and the licence one button away (the engine opens them).
  assert.equal(await text("#country-credit"), 'From the Wikipedia article "Tonga (test)" by its contributors, read '
    + "1 December 2026 (shortened, footnotes left out). Licence: CC BY-SA 4.0.");
  await page.click("#country-wikipedia");
  await until(async () => (await text("#country-notice")) === "Opened in your browser.", "the article was not opened");
  await page.click("#country-licence");
  await until(() => opened.length === 2, "the licence was not opened");
  assert.deepEqual(opened, [{ country: "wikipedia:TO" }, { country: "licence" }]);
  await page.click("#credits-button");
  await until(async () => (await countryCredits())[0]?.source === "wikipedia", "the credits panel did not name the article");
  const article = (await countryCredits())[0];
  assert.match(article.words, /^Tonga: description and facts from the Wikipedia article "Tonga \(test\)" by its contributors/);
  assert.deepEqual(article.links, ["https://creativecommons.org/licenses/by-sa/4.0/", "https://en.wikipedia.org/wiki/Tonga_(test)"]);
  await page.click("#credits-close");
  await page.focus("#country-more");
  await page.keyboard.press("Enter");
  await until(async () => (await page.locator("#country-news li").count()) === 8, "More did not show the rest");
  assert.ok(await page.isHidden("#country-more"));
  assert.equal(await page.evaluate(() => document.activeElement?.closest("li")
    ?.querySelector(".near-name")?.textContent), "Made-up headline 6 from Tonga");
  await page.unroute("**/api/country/TO");
  // A place with no article and no code of its own; a country whose article could not be read.
  await page.evaluate(() => window.__maats.bus.emit("country:select", { key: "A3:SOL", cc: null, name: "Somaliland" }));
  await until(async () => (await text("#country-state")) === "Wikipedia has no article for this place.",
    async () => `Somaliland: ${await text("#country-state")}`);
  assert.equal(await text("#country-ships"), "Ships: no flag of its own to count.");
  assert.ok(await page.isHidden("#country-flag") && await page.isHidden("#country-actions") && await page.isHidden("#country-credit"));
  await page.evaluate(() => window.__maats.bus.emit("country:select", { key: "AQ", cc: "AQ", name: "Antarctica" }));
  await until(async () => (await text("#country-state")).startsWith("No description yet:"), "Antarctica's state was not said");
  assert.equal(await text("#country-state"),
    "No description yet: Wikipedia could not be reached (made up for the test). It is read once, then kept on this PC.");
  assert.equal(await page.locator("#country-description p").count(), 0);
  // A small window: the card fits, its body scrolls, the close button stays in sight.
  await page.evaluate(() => window.__maats.bus.emit("country:select", { key: "FJ", cc: "FJ", name: "Fiji" }));
  await until(async () => (await page.locator("#country-description p").count()) === 2, "Fiji's card did not come back");
  await page.setViewportSize({ width: 1000, height: 560 });
  await sleep(400);
  const box = await page.locator("#country-close").boundingBox();
  assert.ok(box && box.y + box.height <= 560 && box.x + box.width <= 1000, JSON.stringify(box));
  const form = await page.locator("#country-form").boundingBox();
  assert.ok(form && form.height > 120 && form.y >= 0, JSON.stringify(form));
  assert.ok(await page.isVisible("#country-title") && await page.isVisible("#country-flag"));
  assert.ok(await page.evaluate(() => {
    const body = document.getElementById("country-form");
    return body.scrollWidth <= body.clientWidth + 1;
  }), "the card is wider than its panel");
  await shot(page, FOLDER, "j-card-small-window");
  await page.setViewportSize(VIEWPORT);
  await sleep(300);
  // Esc closes the card and lets the country go; the credits panel no longer names it.
  await pointerAway();
  await page.keyboard.press("Escape");
  await until(async () => (await attr("#details", "data-form")) !== "country", "Esc did not close the card");
  assert.equal(await chosenOnBus(), null);
  assert.equal(await page.evaluate(() => window.__maats.bus.latest("country:credit")), null);
  page.off("request", onOpen);
  await layer("n", "news", false);
  await layer("p", "planes", false);
  await layer("s", "ships", false);
  nothingLeftThisPc();
});

test("k: no page-policy violation, nothing left this PC, and the page reported no error", async () => {
  await mapSettled(page);
  assert.deepEqual(await page.evaluate(() => window.__policy), []);
  assert.deepEqual(errors.filter((error) => /Content Security Policy|Refused to/i.test(error)), []);
  assert.deepEqual(external, []);
  assert.deepEqual(errors.filter((error) => !/^404 for .*\/api\/photo/.test(error)), []);
});

test("l: with no map installed the outlines are the only borders; without the place lists the built-in outlines are drawn", async () => {
  // No map pack: the "No map installed" look, made-up shapes.
  const bare = mkdtempSync(join(tmpdir(), "maats-countries-bare-"));
  const atPort = await freePort();
  const second = await startTestEngine(atPort, bare);
  try {
    const opened = await openPage(browser, atPort, VIEWPORT);
    const other = opened.page;
    await other.evaluate(() => fetch("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ countries: true }) }));
    await other.reload();
    await other.evaluate(() => window.__maats.ready);
    await drawn(other);
    const seen = await probe(other);
    assert.equal(await other.evaluate(() => window.__maats.map.getContainer().dataset.look), "none");
    assert.ok(seen.order.line >= 0 && seen.order.firstBorder < 0);
    await other.evaluate(() => window.__maats.map.jumpTo({ center: [134, -25], zoom: 3 }));
    await mapSettled(other);
    assert.equal(await keyThere(134, -25, other), "AU");
    await shot(other, FOLDER, "l-no-map");
    assert.deepEqual(opened.external, []);
    assert.deepEqual(opened.errors, []);
    await opened.context.close();
  } finally {
    await stopEngine(second);
    rmSync(bare, { recursive: true, force: true });
  }
  // No place lists (--source none, no lists in the folder): the app's own copy of Natural Earth's outlines is
  // drawn straight away (a friend's report: switched on after install, nothing showed), and no download is asked for.
  const empty = mkdtempSync(join(tmpdir(), "maats-countries-none-"));
  cpSync(join(TEST_HOME, "packs"), join(empty, "packs"), { recursive: true });
  const thirdPort = await freePort();
  const third = await startEngine(["--no-window", "--source", "none", "--port", String(thirdPort), "--token", "test"],
    { home: empty, ready: "MAATS engine running" });
  try {
    const opened = await openPage(browser, thirdPort, VIEWPORT);
    const other = opened.page;
    await openDisplay(other);
    await other.click(SWITCH);
    await until(async () => (await engineState(other)).settings.countries === true, "Countries was not saved on");
    await until(async () => (await probe(other)).state === "full", async () => JSON.stringify(await probe(other)));
    assert.equal(await text("#settings-countries-state", other),
      "240 countries and territories, from Natural Earth (public domain).");
    assert.ok(!(await other.isVisible("#settings-countries-get")));
    await shot(other, FOLDER, "l-no-lists", other.locator("#settings-panel"));
    await closeSettings(other);
    await until(async () => {
      const seen = await probe(other);
      return seen.on && seen.state === "full" && seen.count === 240 && seen.order.line >= 0 && seen.sources.outlines > 0;
    }, async () => `the built-in outlines were not drawn: ${JSON.stringify(await probe(other))}`);
    await other.evaluate(() => window.__maats.map.jumpTo({ center: [134, -25], zoom: 3 }));
    await mapSettled(other);
    assert.equal(await keyThere(134, -25, other), "AU");
    await other.evaluate(() => window.__maats.map.jumpTo({ center: [2.5, 46.5], zoom: 4 }));
    await mapSettled(other);
    assert.equal(await keyThere(2.5, 46.5, other), "FR");
    await shot(other, FOLDER, "l-no-lists-map");
    assert.deepEqual(opened.external, []);
    assert.deepEqual(opened.errors, []);
    await opened.context.close();
  } finally {
    await stopEngine(third);
    rmSync(empty, { recursive: true, force: true });
  }
});
