// News for an area (docs/ARCHITECTURE.md, "News for an area"): the real page in
// headless Edge against the real engine with --source fake, whose made-up news
// names made-up places of the made-up place list in two areas: by the 180
// degree line (Fiji and Tonga, the town Navutoka) and inland (the Brodsko
// Uplands and the town Brodvice, in Czechia).
//
//   - the button "Look for news in this area": only with the News layer on and
//     from zoom 4; nothing is asked of the engine before it is pressed;
//   - pressed on the flat map across the 180 degree line, inland, and on the
//     globe: the News tab lists that area's items with why, the map shows
//     their circles, the line says what was looked for;
//   - the way back ("Back to all news"), closing the news side, and the layer
//     switched off: the area's list and circles go;
//   - a late answer: "Back to all news" or closing the news side while a
//     search is on its way drops its answer; the button keeps the keyboard
//     while it is busy;
//   - the frame times over the made-up fleet: at most 2 ms more with the
//     area's circles than with the usual ones;
//   - no page-policy violation, nothing left this PC, no error.
//
// A data folder of its own (a COPY of the test map pack, deleted afterwards).
// Every headline and place here is made up. Screenshots go to tests/artifacts/areanews/.
//
//   cd window && npm run test:window

import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  frameTimes, freePort, goTo, launchBrowser, mapSettled, openPage, shot, sleep, startTestEngine, stopEngine, TEST_HOME,
} from "./harness.mjs";
import { slidesSettled } from "./harness.mjs";

const FOLDER = "areanews";
const VIEWPORT = { width: 1366, height: 768 };
const NEWS = '#toolbar-left [data-layer="news"]';
const P = (n) => `n:fake-press:0000000000a${n}`;
/** By the 180 degree line, newest first. */
const FIJI = [P(8), P(9)];
/** Inland, newest first. */
const BOHEMIA = [P("a"), P("b")];
/** Every item of the made-up news (docs/ARCHITECTURE.md, "--source fake"). */
const TOTAL = 32;

let port, home, engine, browser, page, external, errors;
/** The bodies of POST /api/news/area the page sent. */
const asked = [];

async function prepare(p) {
  await p.addInitScript(() => {
    window.__policy = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      window.__policy.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
  });
  p.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/news/area") asked.push(request.postDataJSON());
  });
}

// ---------------------------------------------------------------- helpers

const text = async (selector) => ((await page.textContent(selector)) ?? "").replace(/\s+/g, " ").trim();
const attr = (selector, name) => page.getAttribute(selector, name);
const hidden = async (selector) => { await slidesSettled(page); return page.isHidden(selector); };
const engineState = () => page.evaluate(async () => (await (await fetch("/api/state")).json()));
const pointerAway = () => page.mouse.move(30, 700);
const rowIds = () => page.$$eval("#newspanel-list .news-row", (rows) => rows.map((row) => row.dataset.news));
const areaProbe = () => page.evaluate(() => window.__maats.news.area());
const spotIds = () => page.evaluate(() => window.__maats.news.spots().flatMap((spot) => spot.ids));
const areaOnBus = () => page.evaluate(() => {
  const area = window.__maats.bus.latest("news:area");
  return area ? { bbox: area.bbox, keywords: area.keywords.map((one) => one.name), ids: area.rows.map((one) => one.row.id),
    pins: area.pins.map((pin) => pin[0]) } : null;
});

async function until(happened, complaint, ms = 15000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, typeof complaint === "function" ? await complaint() : complaint);
    await sleep(50);
  }
}

async function newsLayer(on) {
  if ((await attr(NEWS, "aria-pressed")) !== String(on)) {
    await pointerAway();
    await page.keyboard.press("n");
  }
  await until(async () => (await engineState()).layers.news === on, `the News layer did not go ${on ? "on" : "off"}`);
  await until(async () => (await attr(NEWS, "aria-pressed")) === String(on), "the switch did not follow");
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

/** Presses the button and waits for the area's list. */
async function lookHere(ids) {
  const before = asked.length;
  await until(async () => !(await hidden("#area-news")), "the button is not there to press");
  await page.click("#area-news");
  await until(async () => asked.length === before + 1, "the page did not ask the engine");
  await until(async () => !(await hidden("#newspanel-area")), "the area's list did not come");
  await until(async () => JSON.stringify(await rowIds()) === JSON.stringify(ids),
    async () => `the area's list shows ${JSON.stringify(await rowIds())}, not ${JSON.stringify(ids)}`);
  return asked[asked.length - 1];
}

// ---------------------------------------------------------------- the tests

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  home = mkdtempSync(join(tmpdir(), "maats-areanews-"));
  cpSync(join(TEST_HOME, "packs"), join(home, "packs"), { recursive: true });
  port = await freePort();
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  ({ page, external, errors } = await openPage(browser, port, VIEWPORT, prepare));
  await goTo(page, 10, 25, 1.6);
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  if (home) rmSync(home, { recursive: true, force: true });
});

test("a: the button shows only with the News layer on and from zoom 4; nothing is asked before it is pressed", async () => {
  assert.equal(await hidden("#area-news"), true);
  await goTo(page, 179.5, -18, 5);
  assert.equal(await hidden("#area-news"), true, "the button shows with the News layer off");
  await newsLayer(true);
  await until(async () => !(await hidden("#area-news")), "the button did not show at zoom 5");
  assert.equal(await text("#area-news"), "Look for news in this area");
  // Its place (ui/slots.ts; tests/window/layout.test.mjs holds every case): in the middle of the map, on the top
  // line, or on the second line (36 px lower at the 13 px unit) while a note in the Notes slot reaches the middle;
  // never over a slot's box.
  const placed = await page.evaluate(() => {
    const box = (id) => {
      const node = document.getElementById(id);
      return node.checkVisibility() ? node.getBoundingClientRect().toJSON() : null;
    };
    return { button: box("area-news"), map: box("map"), notes: box("slot-notes"), alert: box("slot-alert"),
      scale: parseFloat(getComputedStyle(document.documentElement).fontSize) / 13 };
  });
  const down = placed.button.top - placed.map.top;
  assert.equal(placed.alert, null, "something stands in the Alert slot");
  assert.ok(Math.abs((placed.button.left + placed.button.right) / 2 - (placed.map.left + placed.map.right) / 2) <= 1.5,
    `the button is off the middle of the map: ${JSON.stringify(placed)}`);
  const reaches = placed.notes !== null && placed.notes.right + 8 * placed.scale > placed.button.left;
  assert.ok(Math.abs(down - (reaches ? 8 + 36 : 8) * placed.scale) <= 1.5,
    `the button is ${down} px under the map's top with the notes ${reaches ? "reaching" : "clear of"} it: ${JSON.stringify(placed)}`);
  await goTo(page, 179.5, -18, 3.9);
  await until(() => hidden("#area-news"), "the button stayed at zoom 3.9");
  await goTo(page, 179.5, -18, 4);
  await until(async () => !(await hidden("#area-news")), "the button did not show at zoom 4");
  await goTo(page, 10, 25, 1.6);
  await until(() => hidden("#area-news"), "the button stayed at the world's zoom");
  assert.equal(asked.length, 0, "the page asked for an area's news unasked");
  assert.equal((await areaProbe()).active, false);
  await shot(page, FOLDER, "a-world", page.locator("#map"));
});

test("b: on the flat map across the 180 degree line: that area's items with why, its circles on the map", async () => {
  await goTo(page, 179.5, -18, 4.5);
  await shot(page, FOLDER, "b-button", page.locator("#map"));
  const body = await lookHere(FIJI);
  const [west, south, east, north] = body.bbox;
  assert.ok(west > east, `the box does not span the 180 degree line: ${JSON.stringify(body.bbox)}`);
  assert.ok(south < -18 && north > -18);
  assert.equal(await text("#newspanel-title"), "News for this area");
  assert.equal(await text("#newspanel-area-count"), "2 items for this area");
  assert.match(await text("#newspanel-area-words"), /^Looked for: Fiji, Tonga, Vatoa Passage, Navutoka/);
  const whys = await page.$$eval("#newspanel-list .news-why", (all) => all.map((one) => one.textContent));
  assert.deepEqual(whys, ["Names Navutoka", "Names Fiji and Tonga"]);
  // Headline, publisher and age only: no address anywhere on the page.
  const panel = await page.textContent("#newspanel");
  assert.ok(!/https?:\/\//.test(panel), "an address is on the page");
  assert.equal(await page.locator("#newspanel a[href*='example']").count(), 0);
  // No "Most serious on the map" over an area's items.
  assert.equal(await page.locator("#newspanel-list .news-top").count(), 0);
  // The map shows the area's circles instead of the usual ones.
  assert.deepEqual(await areaProbe(), { active: true, pins: 2 });
  await until(async () => {
    const ids = await spotIds();
    return FIJI.every((id) => ids.includes(id)) && ids.length === 2;
  }, async () => `the circles are ${JSON.stringify(await spotIds())}`);
  await shot(page, FOLDER, "b-fiji-flat");
  // "Show on map" beside a row takes the map to the item's circle.
  await page.click(`#newspanel-list .news-locate[data-locate="${P(9)}"]`);
  await until(async () => (await page.evaluate(() => window.__maats.news.marked()))?.id === P(9), "the circle was not marked");
});

test("c: inland: a region and a town of the place list find their news", async () => {
  await goTo(page, 16, 49.8, 6);
  const body = await lookHere(BOHEMIA);
  assert.ok(body.bbox[0] < 16 && body.bbox[2] > 16);
  assert.match(await text("#newspanel-area-words"), /Czech Republic, Brodsko Uplands/);
  const whys = await page.$$eval("#newspanel-list .news-why", (all) => all.map((one) => one.textContent));
  assert.deepEqual(whys, ["Names Brodvice", "Names Brodsko Uplands"]);
  assert.deepEqual((await areaOnBus()).pins, BOHEMIA);
  await shot(page, FOLDER, "c-inland");
});

test("d: on the globe the button works the same, by the 180 degree line too", async () => {
  await globe(true);
  try {
    // Back first: the answer waited for below is the globe's own, not test c's still on show.
    if (await areaOnBus()) await page.click("#newspanel-area-back");
    await until(async () => (await areaOnBus()) === null && (await hidden("#newspanel-area")), "the area's list stayed");
    await goTo(page, 179.5, -18, 4.5);
    await until(async () => !(await hidden("#area-news")), "the button did not show on the globe");
    const body = await lookHere(FIJI);
    const [west, south, east, north] = body.bbox;
    assert.ok(west > east, `the globe's box does not span the 180 degree line: ${JSON.stringify(body.bbox)}`);
    assert.ok(south < -18 && north > -18);
    assert.deepEqual((await areaOnBus()).bbox, body.bbox, "the area shown is not the globe's answer");
    await until(async () => {
      const ids = await spotIds();
      return FIJI.every((id) => ids.includes(id));
    }, async () => `the globe shows the circles ${JSON.stringify(await spotIds())}`);
    // Both circles stand on the side of the ball facing the viewer.
    const near = await page.evaluate(() => window.__maats.news.spots().every((spot) => window.__maats.nearSide(spot.lon, spot.lat)));
    assert.ok(near);
    await shot(page, FOLDER, "d-fiji-globe");
  } finally {
    await globe(false);
  }
});

test("e: the way back: all the news again, the usual circles", async () => {
  await goTo(page, 179.5, -18, 4.5);
  await lookHere(FIJI);
  await page.click("#newspanel-area-back");
  await until(async () => (await rowIds()).length === TOTAL, async () => `the list shows ${(await rowIds()).length} rows`);
  assert.equal(await hidden("#newspanel-area"), true);
  assert.equal(await text("#newspanel-title"), "What affects cargo");
  assert.equal(await areaOnBus(), null);
  assert.deepEqual(await areaProbe(), { active: false, pins: 0 });
  // The keyboard is not lost: it stands in the list.
  assert.ok(await page.evaluate(() => document.getElementById("newspanel-list").contains(document.activeElement)));
});

test("f: closing the news side, and the layer switched off, take the area's news away", async () => {
  await goTo(page, 16, 49.8, 6);
  await lookHere(BOHEMIA);
  await page.click("#newspanel-close");
  await until(async () => (await areaOnBus()) === null, "closing the news did not end the area's list");
  assert.equal((await areaProbe()).active, false);
  await page.click("#dock-handle");
  await until(async () => (await rowIds()).length === TOTAL, "the news did not come back whole");
  await lookHere(BOHEMIA);
  await newsLayer(false);
  await until(() => hidden("#area-news"), "the button stayed with the layer off");
  assert.equal(await areaOnBus(), null);
  assert.deepEqual(await areaProbe(), { active: false, pins: 0 });
  assert.deepEqual(await spotIds(), []);
  // On again: the usual news, no area.
  await newsLayer(true);
  await until(async () => (await rowIds()).length === TOTAL, "the news did not come back");
  assert.equal(await hidden("#newspanel-area"), true);
  assert.equal(await text("#newspanel-title"), "What affects cargo");
});

test("f2: a late answer does not bring back what was ended: Back, or the news side closed, during a search", async () => {
  const BUTTON = "#area-news";
  const WORDS = "Look for news in this area";
  const AREA = /\/api\/news\/area$/;
  // The engine's answers are held back for a while, so that there is time to end the area's news first.
  const slow = async (route) => {
    await sleep(1500);
    await route.continue();
  };
  // An area on show, then one more search, and "Back to all news" before its answer comes.
  await goTo(page, 179.5, -18, 4.5);
  await lookHere(FIJI);
  await page.route(AREA, slow);
  try {
    let answered = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/news/area");
    await page.click(BUTTON);
    await until(async () => (await attr(BUTTON, "aria-busy")) === "true", "the button did not say it is busy");
    // Busy, the button keeps the keyboard: aria-disabled, not disabled; its words are said aloud.
    assert.equal(await attr(BUTTON, "aria-disabled"), "true");
    assert.equal(await page.evaluate(() => document.getElementById("area-news").disabled), false);
    assert.equal(await page.evaluate(() => document.activeElement?.id), "area-news");
    assert.equal(await attr("#area-news-words", "aria-live"), "polite");
    assert.equal(await text("#area-news-words"), "Looking for news in this area");
    await page.click("#newspanel-area-back");
    await until(async () => (await areaOnBus()) === null, "Back did not end the area's list");
    // The button is itself again at once.
    assert.equal(await attr(BUTTON, "aria-busy"), null);
    assert.equal(await attr(BUTTON, "aria-disabled"), null);
    assert.equal(await text("#area-news-words"), WORDS);
    await answered;
    await sleep(400);
    assert.equal(await areaOnBus(), null, "the late answer brought the area back");
    assert.equal(await hidden("#newspanel-area"), true);
    assert.equal(await text("#newspanel-title"), "What affects cargo");
    assert.equal((await rowIds()).length, TOTAL);

    // A search, then the news side closed before its answer comes: it stays closed.
    answered = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/news/area");
    await page.click(BUTTON);
    await until(async () => (await attr(BUTTON, "aria-busy")) === "true", "the button did not say it is busy");
    await page.click("#newspanel-close");
    await until(() => hidden("#details"), "the news side did not close");
    assert.equal(await attr(BUTTON, "aria-busy"), null);
    assert.equal(await attr(BUTTON, "aria-disabled"), null);
    await answered;
    await sleep(400);
    assert.equal(await hidden("#details"), true, "the late answer opened the news side again");
    assert.equal(await areaOnBus(), null, "the late answer brought the area back");
    assert.deepEqual(await areaProbe(), { active: false, pins: 0 });
  } finally {
    await page.unroute(AREA, slow);
  }
  // The news side back, and the button works as before.
  await page.click("#dock-handle");
  await until(async () => (await rowIds()).length === TOTAL, "the news did not come back whole");
  await lookHere(FIJI);
  await page.click("#newspanel-area-back");
  await until(async () => (await areaOnBus()) === null, "the area's list stayed");
});

test("g: the frame times over the made-up fleet: at most 2 ms more with the area's circles, at rest and panning", async () => {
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
  const measureOnce = async (moving) => {
    await goTo(page, 16, 49.8, 6);
    await sleep(500);
    if (moving) await pan();
    return frameTimes(page, 3.4);
  };
  const better = (one, other) => (!one || other.median < one.median ? other : one);
  let stillWithout, panWithout, stillWith, panWith;
  for (let round = 0; round < 2; round++) {
    if (await areaOnBus()) await page.click("#newspanel-area-back");
    await until(async () => (await areaOnBus()) === null, "the area's list stayed");
    stillWithout = better(stillWithout, await measureOnce(false));
    panWithout = better(panWithout, await measureOnce(true));
    await goTo(page, 16, 49.8, 6);
    await lookHere(BOHEMIA);
    stillWith = better(stillWith, await measureOnce(false));
    panWith = better(panWith, await measureOnce(true));
  }
  const said = (one) => `median ${one.median.toFixed(1)} ms, 99th ${one.p99.toFixed(1)} ms`;
  console.log(`frames: at rest with the usual news ${said(stillWithout)}, with an area's ${said(stillWith)}; `
    + `panning with the usual ${said(panWithout)}, with an area's ${said(panWith)}`);
  for (const [name, withIt, without] of [["at rest", stillWith, stillWithout], ["panning", panWith, panWithout]]) {
    assert.ok(withIt.median <= without.median + 2,
      `${name}: an area's news costs frames: ${withIt.median.toFixed(1)} ms against ${without.median.toFixed(1)} ms`);
  }
  await page.click("#newspanel-area-back");
  await layer("s", "ships", false);
  await layer("p", "planes", false);
});

test("h: no page-policy violation, nothing left this PC, only the boxes asked for were sent, no error", async () => {
  // Every question was a box of four numbers, nothing else.
  assert.ok(asked.length >= 6);
  for (const body of asked) {
    assert.deepEqual(Object.keys(body), ["bbox"]);
    assert.ok(body.bbox.length === 4 && body.bbox.every(Number.isFinite));
  }
  await mapSettled(page);
  assert.deepEqual(await page.evaluate(() => window.__policy), []);
  assert.deepEqual(errors.filter((error) => /Content Security Policy|Refused to/i.test(error)), []);
  assert.deepEqual(external, []);
  assert.deepEqual(errors.filter((error) => !/^404 for .*\/api\/photo/.test(error)), []);
});
