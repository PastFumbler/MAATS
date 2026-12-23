// Places in the search box: the real page in headless Edge against the real
// engine with --source fake and its made-up place list (docs/ARCHITECTURE.md,
// "Place search"). The made-up list holds the towns Testhaven and Harjuvik,
// their ports (NLQTH, FIQHV), the airports Harjuvik Testfield (QHX, QQHV) and
// Testhaven (QTX, QQTH), the Gulf of Testland and the Strait of Quellsund, and
// boxes for Finland, the Netherlands and Greece.
//
// A few answers are STAGED here because the engine with this list never gives
// them (each is marked "staged"): a ship named exactly like a town, an
// answer without place lists, and a place name holding markup.
//
//   cd window && npm run test:window
//
// Screenshots go to tests/artifacts/placesearch/. The data folder is the
// test's own (a copy of the test map pack), so nothing is left in tests/data.

import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  ARTIFACTS, freePort, launchBrowser, mapSettled, openPage, pictureFacts, shot, sleep, startTestEngine, stopEngine, TEST_HOME,
} from "./harness.mjs";
import { slidesSettled } from "./harness.mjs";

const FOLDER = "placesearch";
const VIEWPORT = { width: 1366, height: 768 };
const START = { center: [10, 25], zoom: 1.6 };
const PILOT = "s:200000003";          // TESTWAVE PILOT, moored at Helsinki

let home, port, engine, browser, page, external, errors;
/** Every GET /api/search the page made. */
const asked = [];
/** staged: q -> a function that answers in the engine's place. */
const instead = new Map();

const save = (name, locator) => shot(page, FOLDER, name, locator);
const text = async (selector) => (await page.textContent(selector)).replace(/\s+/g, " ").trim();
const attr = (selector, name) => page.getAttribute(selector, name);
const visible = async (selector) => { await slidesSettled(page); return page.isVisible(selector); };
const shown = () => page.evaluate(() => window.__maats.places.shown());
const view = () => page.evaluate(() => ({ zoom: window.__maats.map.getZoom(), ...window.__maats.map.getCenter() }));
const tracked = () => page.evaluate(() => ({ id: window.__maats.fleet.selectedId, following: window.__maats.fleet.following }));

/** The list as shown, every line: options with their facts, headings and notes. */
const lines = () => page.$$eval("#search-results > li", (lis) => lis.map((li) => ({
  cls: li.className, id: li.id || null, role: li.getAttribute("role"), dataId: li.dataset.id ?? null,
  kind: li.dataset.kind ?? null, selected: li.getAttribute("aria-selected"),
  name: li.querySelector(".search-name")?.textContent ?? null,
  facts: li.querySelector(".search-facts")?.textContent ?? null,
  bold: [...li.querySelectorAll(".search-facts b")].map((b) => b.textContent),
  where: li.querySelector(".search-where")?.textContent ?? null,
  words: li.textContent.replace(/\s+/g, " ").trim(),
})));

async function until(happened, complaint, ms = 10000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, complaint);
    await sleep(50);
  }
}

function nothingLeftThisPc() {
  assert.deepEqual(external, [], "the page asked for something outside this machine");
}

/** Opens the box with "/", types a text as a person would, and waits for the answer to it. */
async function search(words) {
  if ((await attr("#search", "data-open")) !== "true") await page.keyboard.press("/");
  await page.fill("#search-input", "");
  const answered = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === "/api/search" && url.searchParams.get("q") === words.trim() && !url.searchParams.has("remote");
  }, { timeout: 10000 });
  await page.keyboard.type(words, { delay: 25 });
  await answered;
  await sleep(150);
}

async function closeBox() {
  if ((await attr("#search", "data-open")) === "true") {
    await page.focus("#search-input");
    await page.keyboard.press("Escape");
  }
  await page.waitForSelector('#search[data-open="false"]', { state: "attached" });
}

/** Waits until the map has flown to the place on show and it pings. */
async function landed(label) {
  await page.waitForFunction((label) => {
    const on = window.__maats.places.shown();
    return on?.landed === true && on.label === label;
  }, label, { timeout: 8000 });
}

async function layersOn(...layers) {
  for (const layer of layers) {
    const button = `#toolbar-left [data-layer="${layer}"]`;
    if ((await attr(button, "aria-pressed")) !== "true") await page.click(button);
  }
  await page.waitForFunction((layers) => layers.every((layer) =>
    document.querySelector(`#toolbar-left [data-layer="${layer}"]`).getAttribute("aria-pressed") === "true"), layers);
}

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  // A data folder of the test's own: the map pack is COPIED (never linked), so deleting it touches nothing else.
  home = mkdtempSync(join(tmpdir(), "maats-placesearch-"));
  cpSync(join(TEST_HOME, "packs"), join(home, "packs"), { recursive: true });
  port = await freePort();
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  ({ page, external, errors } = await openPage(browser, port, VIEWPORT, async (p) => {
    await p.route(/\/api\/search\?/, async (route) => {
      const url = new URL(route.request().url());
      const q = url.searchParams.get("q");
      asked.push(q);
      const stand = instead.get(q);
      if (stand) return stand(route);
      return route.continue();
    });
  }));
  const places = await page.evaluate(async () => (await (await fetch("/api/state")).json()).places);
  assert.equal(places?.lists, "fake", "the engine has no made-up place lists");
  await page.evaluate((start) => window.__maats.map.jumpTo(start), START);
  await mapSettled(page);
  errors.length = 0;
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  if (home) rmSync(home, { recursive: true, force: true });
});

test("a: the box says it finds places too; a town's name lists the places under their heading, with no layer on", async () => {
  assert.match(await attr("#search-open", "data-tip"), /name, call sign, IMO, MMSI, registration or ICAO address, or a place or a position$/);
  assert.equal(await attr("#search-input", "placeholder"), "Ship, plane, place or position");
  assert.equal(await attr("#search-input", "aria-label"), "Find a ship, plane, place or position");
  assert.equal(await attr("#search-results", "aria-label"), "Search results");
  asked.length = 0;
  await search("Testhaven");
  assert.deepEqual(asked, ["Testhaven"], "asked more than once for one burst of typing");
  const shownLines = await lines();
  assert.deepEqual(shownLines.map((line) => [line.cls, line.dataId]), [
    ["search-head", null], ["search-place", "q:9000101"], ["search-place", "g:9000001"], ["search-place", "a:QQTH"]]);
  assert.equal(shownLines[0].words, "Places");
  assert.equal(shownLines[0].role, "presentation");
  const [, harbour, town, airport] = shownLines;
  assert.deepEqual([harbour.id, town.id, airport.id], ["search-r-0", "search-r-1", "search-r-2"]);
  assert.deepEqual([harbour.name, harbour.facts], ["Port of Testhaven", "Port · Netherlands · NLQTH"]);
  assert.deepEqual([town.name, town.facts, town.kind], ["Testhaven", "Town · Netherlands · NLQTH", "town"]);
  assert.deepEqual([airport.name, airport.facts], ["Testhaven Airport", "Airport · Netherlands · QTX · QQTH"]);
  assert.equal(await text("#search-status"), "Ships and planes are switched off: switch them on to search them",
    "the places are found with every layer off, and the line still says why no ship is");
  await save("a-town-places");
  await closeBox();
  nothingLeftThisPc();
});

test("b: Down, Up and Enter choose a town: the box closes, the map flies to town zoom and pings it", async () => {
  await search("Testhaven");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  assert.equal(await attr("#search-input", "aria-activedescendant"), "search-r-1", "the heading is not a row the keys stop on");
  assert.equal(await attr("#search-r-1", "aria-selected"), "true");
  await page.keyboard.press("Enter");
  await page.waitForSelector('#search[data-open="false"]', { state: "attached" });
  assert.notEqual(await page.evaluate(() => document.activeElement?.id), "search-input");
  await landed("Testhaven, Netherlands");
  const on = await shown();
  assert.deepEqual([on.lat, on.lon, on.sure, on.from, on.line, on.bbox, on.zoom], [51.92, 4.3, true, null, false, null, 11]);
  assert.ok(on.pinging, "the place does not ping");
  const where = await view();
  assert.ok(Math.abs(where.zoom - 11) < 0.05, `a town is shown at zoom ${where.zoom}, not 11`);
  assert.ok(Math.abs(where.lat - 51.92) < 0.01 && Math.abs(where.lng - 4.3) < 0.01, "the map is not at the town");
  await mapSettled(page);
  await save("b-town-shown");
  nothingLeftThisPc();
});

test("c: a country is fitted on the screen as its box; a sea too; a strait without a box at a strait's zoom", async () => {
  await search("Finland");
  const [head, country] = await lines();
  assert.equal(head.words, "Places");
  assert.deepEqual([country.dataId, country.name, country.facts, country.where], ["c:FI", "Finland", "Country", "Shows the whole country"]);
  await page.keyboard.press("Enter");
  await landed("Finland");
  const on = await shown();
  assert.deepEqual(on.bbox, [20.6, 59.8, 31.6, 70.1]);
  const fitted = await page.evaluate(() => {
    const bounds = window.__maats.map.getBounds();
    return { west: bounds.getWest(), south: bounds.getSouth(), east: bounds.getEast(), north: bounds.getNorth(),
      zoom: window.__maats.map.getZoom() };
  });
  assert.ok(fitted.west <= 20.6 && fitted.east >= 31.6 && fitted.south <= 59.8 && fitted.north >= 70.1,
    `the whole of Finland is not in sight: ${JSON.stringify(fitted)}`);
  assert.ok(fitted.zoom > 3 && fitted.zoom < 6, `Finland is fitted at zoom ${fitted.zoom}`);
  await mapSettled(page);
  await save("c-country-box");

  await search("gulf");
  const gulf = (await lines()).find((line) => line.dataId === "n:9000301");
  assert.deepEqual([gulf.name, gulf.facts, gulf.where], ["Gulf of Testland", "Gulf", "Shows the whole sea area"]);
  await page.keyboard.press("Enter");
  await landed("Gulf of Testland");
  assert.deepEqual((await shown()).bbox, [22.5, 59.2, 30.3, 60.8]);

  await search("quellsund");
  const strait = (await lines()).find((line) => line.dataId === "n:9000302");
  assert.deepEqual([strait.facts, strait.where], ["Strait", null]);
  await page.keyboard.press("Enter");
  await landed("Strait of Quellsund");
  assert.ok(Math.abs((await view()).zoom - 7) < 0.05, "a strait without a box is shown at zoom 7");
  nothingLeftThisPc();
});

test("d: codes first: a port code, an airport's IATA and ICAO codes, each flown to at zoom 12", async () => {
  await search("nl qth");
  let first = (await lines())[1];
  assert.deepEqual([first.dataId, first.name, first.facts, first.bold], [
    "q:9000101", "Port of Testhaven", "Port · Testhaven, Netherlands · NLQTH", ["NLQTH"]]);
  await page.keyboard.press("Enter");
  await landed("Port of Testhaven, Netherlands");
  assert.ok(Math.abs((await view()).zoom - 12) < 0.05, "a port is shown at zoom 12");
  await mapSettled(page);
  await save("d-port-code");

  await search("qhx");
  first = (await lines())[1];
  assert.deepEqual([first.dataId, first.facts, first.bold], ["a:QQHV", "Airport · Finland · QHX · QQHV", ["QHX"]]);
  await search("QQHV");
  first = (await lines())[1];
  assert.deepEqual([first.dataId, first.bold], ["a:QQHV", ["QQHV"]]);
  await page.click("#search-r-0");
  await landed("Harjuvik Testfield Airport, Finland");
  assert.ok(Math.abs((await view()).zoom - 12) < 0.05, "an airport is shown at zoom 12");
  nothingLeftThisPc();
});

test("e: a typed position is one row, read before anything else; traps are no position", async () => {
  await layersOn("ships", "planes");
  await page.waitForFunction(() => window.__maats.fleet.size().ships > 2900, null, { timeout: 20000 });
  await search("60°10'N 24°56'E");
  const shownLines = await lines();
  assert.equal(shownLines.length, 1, "a position is all the answer");
  assert.deepEqual([shownLines[0].cls, shownLines[0].id, shownLines[0].name, shownLines[0].facts], [
    "search-position", "search-r-0", "60.17 N, 24.93 E", "Typed position · near Harjuvik, Finland"]);
  assert.equal(await text("#search-status"), "");
  await save("e-position");
  await page.keyboard.press("Enter");
  await landed("60.17 N, 24.93 E");
  assert.ok(Math.abs((await view()).zoom - 10) < 0.05, "a typed position is shown at zoom 10");
  await mapSettled(page);
  await save("e-position-shown");
  // Not positions: they are searched as ever (a ship's number finds the ship).
  await search("51.5, -0.1");
  assert.equal((await lines())[0].cls, "search-position");
  await search("200000003");
  assert.deepEqual((await lines()).map((line) => line.cls), ["search-result"]);
  await search("1-2");
  assert.ok((await lines()).every((line) => line.cls !== "search-position"));
  await closeBox();
  nothingLeftThisPc();
});

test("f: choosing a place lets go of the tracked ship, which stays selected; Center on brings it back and the place goes", async () => {
  await search("testwave pilot");
  await page.keyboard.press("Enter");
  await until(async () => (await tracked()).id === PILOT && (await tracked()).following, "TESTWAVE PILOT was never tracked", 8000);
  await mapSettled(page);
  const before = await view();
  await search("Gulf of Testland");
  const gulf = await lines();
  assert.deepEqual(gulf.map((line) => line.cls).slice(0, 2), ["search-head", "search-place"]);
  await page.keyboard.press("Enter");
  await landed("Gulf of Testland");
  assert.deepEqual(await tracked(), { id: PILOT, following: false }, "the ship must stay selected and be let go");
  assert.ok(await visible("#map-center"), "the Center button is not offered");
  assert.equal(await text("#map-center"), "Center");
  assert.equal(await page.getAttribute("#map-center", "data-tip"), "Center on TESTWAVE PILOT");
  assert.ok(await visible("#details"), "the ship's details went away");
  await mapSettled(page);
  await save("f-let-go");
  await page.click("#map-center");
  await until(async () => (await tracked()).following, "Center on did not follow the ship again", 6000);
  await until(async () => (await shown()) === null, "the place stayed on show after Center on", 4000);
  const back = await view();
  assert.ok(Math.abs(back.zoom - before.zoom) < 0.1, `back at zoom ${back.zoom}, not the ${before.zoom} it had`);
  await page.keyboard.press("Escape");   // stop tracking
  await until(async () => (await tracked()).id === null, "Esc did not let go");
  nothingLeftThisPc();
});

test("g: a ship named exactly like a town comes first; a ship only starting so comes after; nothing is buried", async () => {
  // staged: the engine's made-up fleet has no ship named after a made-up town.
  const ship = (id, name, group) => ({
    id, kind: 0, cls: 1, name, match: "name", group, imo: null, mmsi: id.slice(2), callsign: null, flag: null,
    registration: null, hex: null, type: null, operator: null, lat: 51.9, lon: 4.1, ts: Date.now() / 1000,
    near: null, near_km: null, from: "held",
  });
  const answerOf = async (route, results) => {
    const real = await (await route.fetch()).json();
    return route.fulfill({ json: { ...real, results } });
  };
  instead.set("Testhaven", (route) => answerOf(route, [ship("s:299999991", "TESTHAVEN", 1)]));
  await search("Testhaven");
  assert.deepEqual((await lines()).map((line) => line.cls === "search-head" ? line.words : line.dataId), [
    "Ships and planes", "s:299999991", "Places", "q:9000101", "g:9000001", "a:QQTH"]);
  await save("g-exact-ship-first");
  const many = Array.from({ length: 8 }, (_, n) => ship(`s:29999990${n}`, `TESTHAVEN EXPRESS ${n}`, 2));
  instead.set("Testhaven", (route) => answerOf(route, many));
  await search("Testhaven");
  const order = (await lines()).map((line) => line.cls === "search-head" ? line.words : line.dataId);
  assert.deepEqual(order, ["Places", "q:9000101", "g:9000001", "a:QQTH", "Ships and planes", ...many.map((one) => one.id)],
    "an exact place before ships that only start with it");
  // The keys walk every option in the order shown, headings skipped.
  await page.keyboard.press("ArrowUp");
  assert.equal(await attr("#search-input", "aria-activedescendant"), "search-r-10");
  instead.set("Test", (route) => answerOf(route, many));
  await search("Test");
  const partly = (await lines()).map((line) => line.cls === "search-head" ? line.words : line.dataId);
  assert.deepEqual(partly.slice(0, 7), ["Ships and planes", ...many.slice(0, 5).map((one) => one.id), "Places"],
    "ships first when no place is exact, five of them, then the places");
  assert.equal(partly.at(-4), "More ships and planes");
  instead.delete("Testhaven");
  instead.delete("Test");
  await closeBox();
});

test("h: without the place lists the status line says so plainly; place words are never markup", async () => {
  // staged: an engine without place lists (the made-up one always has them).
  instead.set("Testhaven", async (route) => {
    const real = await (await route.fetch()).json();
    return route.fulfill({ json: { ...real, places: [], place_lists: "none" } });
  });
  await search("Testhaven");
  // REVIEWED: the sentence was a line of the list (role="presentation"), never read by a screen
  // reader, and the box said "expanded" with no option. It is the status line's now (role="status").
  assert.deepEqual(await lines(), []);
  assert.ok(!(await visible("#search-results")));
  assert.equal(await attr("#search-input", "aria-expanded"), "false");
  assert.equal(await attr("#search-status", "role"), "status");
  assert.equal(await text("#search-status"), 'Nothing transmitting now matches "Testhaven". Only ships and planes '
    + "sending their position now can be found. Places are not searched: the place lists are not downloaded. "
    + "Get them in Settings > Data, Download place lists. Typed positions such as 51.5, -0.1 work without them.");
  await save("h-no-lists");
  await page.keyboard.press("Enter");                         // nothing to choose
  assert.equal(await attr("#search", "data-open"), "true", "Enter with nothing to choose closed the list");
  instead.delete("Testhaven");
  // With the lists, nothing found names places too (REVIEWED: it said only ships and planes can be found).
  await search("zzqqx");
  assert.equal(await text("#search-status"),
    'No ship, plane or place matches "zzqqx". Ships and planes are found only while they send their position.');
  await search("91.5, 181.5");
  assert.match(await text("#search-status"), /A position reads like 51\.5, -0\.1 \(latitude up to 90, longitude up to 180\)$/);
  // staged: lists built before airport codes were kept (the made-up list always has them).
  instead.set("qtx", async (route) => {
    const real = await (await route.fetch()).json();
    return route.fulfill({ json: { ...real, places: [], place_lists: "full", places_old: true } });
  });
  await search("qtx");
  assert.match(await text("#search-status"), /Airport codes such as LAX need newer place lists: Settings > Data, Update place lists$/);
  instead.delete("qtx");
  // staged: a place found by another name of its own (the made-up list has none).
  instead.set("brightwater", (route) => route.fulfill({
    json: {
      q: "brightwater", key: "BRIGHTWATER", now: Date.now() / 1000, short: false, ships: "on", planes: "on", more: false,
      remote: null, results: [], position: null, place_lists: "fake", places_old: false,
      places: [
        { id: "g:9000001", kind: "town", what: "Town", name: "Testhaven", town: null, region: null, country: "Netherlands",
          cc: "NL", codes: [], match: "name", group: 1, also: null, lat: 51.92, lon: 4.3, bbox: null, zoom: 11 },
        { id: "g:9000003", kind: "town", what: "Town", name: "Koskela", town: null, region: null, country: "Finland",
          cc: "FI", codes: [], match: "other", group: 1, also: "Brightwater", lat: 60.47, lon: 26.92, bbox: null, zoom: 11 },
      ],
    },
  }));
  await search("brightwater");
  const other = await lines();
  assert.deepEqual([other[2].name, other[2].facts, other[2].bold], ["Koskela", "Town · Finland · also called Brightwater",
    ["also called Brightwater"]]);
  assert.deepEqual(await page.$$eval("#search-results .search-name", (names) => names.map((one) => one.classList.contains("is-match"))),
    [true, false], "another name is never painted as the row's own");
  // Each option is described by its section's heading.
  assert.equal(await attr("#search-r-1", "aria-describedby"), await attr("#search-results > li.search-head", "id"));
  assert.equal(await page.textContent(`#${await attr("#search-r-1", "aria-describedby")}`), "Places");
  instead.delete("brightwater");
  // staged: a place name holding markup.
  instead.set("hostile", (route) => route.fulfill({
    json: {
      q: "hostile", key: "HOSTILE", now: Date.now() / 1000, short: false, ships: "on", planes: "on", more: false,
      remote: null, results: [], position: null, place_lists: "fake", places_old: false,
      places: [
        { id: "g:1", kind: "town", what: "<b>Town</b>", name: '<img src=x onerror="window.__hacked=1">Hostile', town: null,
          region: null, country: "<i>Land</i>", cc: "NL", codes: ["<x>"], match: "name", group: 1, lat: 1, lon: 1, bbox: null, zoom: 11 },
        { id: "javascript:alert(1)", kind: "town", name: "Bad", lat: 1, lon: 1 },
        { id: "g:2", kind: "town", name: "Nowhere", lat: 100, lon: 1 },
      ],
    },
  }));
  await search("hostile");
  const hostile = await lines();
  assert.deepEqual(hostile.map((line) => line.cls), ["search-head", "search-place"], "malformed places were shown");
  assert.equal(hostile[1].name, '<img src=x onerror="window.__hacked=1">Hostile');
  assert.equal(hostile[1].facts, "<b>Town</b> · <i>Land</i>");
  assert.equal(await page.locator("#search-results :is(img, script, i)").count(), 0);
  assert.equal(await page.evaluate(() => window.__hacked), undefined);
  instead.delete("hostile");
  await closeBox();
  nothingLeftThisPc();
});

test("h2: with nothing tracked, Esc puts a place from the search away and the map stays", async () => {
  // REVIEWED: with no "Center on" button nothing could take the place's dot and label off the map.
  await page.keyboard.press("Escape");
  assert.equal((await tracked()).id, null, "something is still tracked");
  await search("Testhaven");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await landed("Port of Testhaven, Netherlands");
  const there = await view();
  await page.keyboard.press("Escape");
  await until(async () => (await shown()) === null, "Esc left the place on the map", 3000);
  const after = await view();
  assert.ok(Math.abs(after.zoom - there.zoom) < 0.01 && Math.abs(after.lat - there.lat) < 0.001, "the map moved");
  assert.equal((await tracked()).id, null);
  nothingLeftThisPc();
});

test("i: a place search is quick", async () => {
  const times = await page.evaluate(async () => {
    const out = [];
    for (const q of ["te", "ha", "testhaven", "nlqth", "qhx", "finland", "gulf", "60.17, 24.94", "harjuvik", "ko"]) {
      const started = performance.now();
      await (await fetch(`/api/search?q=${encodeURIComponent(q)}`)).json();
      out.push(performance.now() - started);
    }
    return out.sort((a, b) => a - b);
  });
  console.log(`place search round trips with the fake fleet held: median ${times[5].toFixed(1)} ms, slowest ${times.at(-1).toFixed(1)} ms`);
  assert.ok(times[5] < 250, `a search takes ${times[5].toFixed(0)} ms`);
});

// ---------------------------------------------------------------- the place goes by itself; its name's letters

/** Shows a place as the search box does (no ship of its own) and waits until it pings. */
async function showPlace(label, lat = 51.92, lon = 4.3, zoom = 11) {
  await page.evaluate((show) => window.__maats.bus.emit("place:show", show), { lat, lon, label, sure: true, zoom });
  await landed(label);
}

/** The deck.gl layers drawn now, by id. */
const drawnLayers = () => page.evaluate(() =>
  window.__maats.fleet.overlay._deck.layerManager.getLayers().map((layer) => layer.id));

test("j: a place from the search pings and then stays (no fading); its place bar's Remove takes it away", async () => {
  // The owner (4 December 2026): "after searching for djibouti, the ping on the map wont go away". Since stage R1
  // the place stays until its place bar is put away (DESIGN.md 5.1: "A found place no longer vanishes by itself"):
  // Remove, the bar's cross, Esc or a click on bare map.
  await search("Testhaven");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await landed("Testhaven, Netherlands");
  let on = await shown();
  assert.ok(on.pinging);
  assert.equal(on.opacity, 1);
  // Its bar: the name, the position, Remove; no Country card.
  await page.waitForFunction(() => window.__maats.placeBar.now().shown);
  const bar = await page.evaluate(() => window.__maats.placeBar.now());
  assert.deepEqual({ kind: bar.kind, name: bar.name, remove: bar.remove, country: bar.country },
    { kind: "found", name: "Testhaven, Netherlands", remove: true, country: false });
  await sleep(15000);
  on = await shown();
  assert.ok(on && !on.pinging && on.opacity === 1, "the dot and name must stay fully there after the ping");
  assert.ok((await drawnLayers()).includes("place-dot"));
  await mapSettled(page);
  await save("j-place-stays");
  // Where it once faded (about 26 s after landing) and went, it stays.
  await sleep(15000);
  on = await shown();
  assert.ok(on && on.opacity === 1, "the place faded or went by itself");
  assert.ok(await page.isVisible("#place-bar"), "the place bar went by itself");
  await page.click("#place-bar-remove");
  await until(async () => (await shown()) === null, "Remove left the place on show", 2000);
  assert.equal(await page.evaluate(() => window.__maats.bus.latest("place:show")), null, "put away for everyone, as Esc would");
  assert.ok(!(await page.isVisible("#place-bar")), "the place bar stayed after Remove");
  // The map draws what is left on its next frame (fleet.ts, step): it may lag the put-away by a frame or two.
  await until(async () => !(await drawnLayers()).some((id) => id.startsWith("place-")), "something of the place is still drawn", 1000);
  nothingLeftThisPc();
});

test("k: a click on the map puts a found place away at once; going to the find box leaves it, and Esc after it puts it away", async () => {
  await showPlace("Testhaven, Netherlands");
  // A click on the map (an empty corner of the sea, away from every ship).
  const box = await page.locator("#map").boundingBox();
  await page.evaluate(() => window.__maats.map.jumpTo({ center: [3.2, 52.6], zoom: 11 }));
  await page.mouse.click(box.x + 40, box.y + box.height - 60);
  await until(async () => (await shown()) === null, "a click on the map left the place on show", 2000);
  if ((await tracked()).id !== null) await page.keyboard.press("Escape");
  // The find box is always open: going to it with "/" changes nothing on the map.
  await showPlace("Testhaven, Netherlands");
  await page.keyboard.press("/");
  await page.waitForSelector('#search[data-open="true"]', { state: "attached" });
  await sleep(300);
  assert.notEqual(await shown(), null, "going to the find box put the place away");
  // One Esc closes the list and gives the keyboard back; the next one puts the place away.
  await closeBox();
  assert.notEqual(await page.evaluate(() => document.activeElement?.id), "search-input");
  await page.keyboard.press("Escape");
  await until(async () => (await shown()) === null, "Esc after the find box left the place on show", 2000);
  nothingLeftThisPc();
});

/**
 * Every letter of the name on show, read back from deck.gl's picture of
 * letters: each has its own room (no two rooms overlap), holds that letter and
 * only it (its ink as wide, as tall and about as large as the browser draws
 * it), and is placed where the font puts it (or, for a letter reaching back
 * left of the pen, at the pen). Returns the problems found.
 */
const letterProblems = () => page.evaluate(() => {
  const layer = window.__maats.fleet.overlay._deck.layerManager.getLayers().find((one) => one.id === "place-label");
  if (!layer) return ["no place-label layer"];
  const manager = layer.state.fontAtlasManager;
  const { mapping, atlas, props } = manager;
  const problems = [];
  const frames = Object.entries(mapping);
  for (let i = 0; i < frames.length; i++) {
    for (let j = i + 1; j < frames.length; j++) {
      const [ca, a] = frames[i], [cb, b] = frames[j];
      if (a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height) {
        problems.push(`the rooms of "${ca}" and "${cb}" overlap`);
      }
    }
  }
  const atlasPixels = atlas.data.getContext("2d").getImageData(0, 0, atlas.width, atlas.height).data;
  const inked = (pixels, width, x0, y0, w, h, threshold) => {
    let count = 0, left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
    for (let y = y0; y < y0 + h; y++) {
      for (let x = x0; x < x0 + w; x++) {
        if (pixels[4 * (y * width + x) + 3] < threshold) continue;
        count++;
        left = Math.min(left, x - x0); right = Math.max(right, x - x0 + 1);
        top = Math.min(top, y - y0); bottom = Math.max(bottom, y - y0 + 1);
      }
    }
    return { count, left, width: right - left, height: bottom - top };
  };
  const reference = document.createElement("canvas");
  const size = props.fontSize * 2;
  reference.width = reference.height = size;
  const context = reference.getContext("2d", { willReadFrequently: true });
  context.font = `${props.fontWeight} ${props.fontSize}px ${props.fontFamily}`;
  context.textBaseline = "alphabetic";
  const label = layer.props.getText();
  let pen = 0;
  for (const char of Array.from(label)) {
    if (char === "\n") { pen = 0; continue; }
    const frame = mapping[char];
    if (!frame) { problems.push(`"${char}" is missing`); continue; }
    if (char.trim() !== "") {
      // The browser's own drawing of the letter.
      context.clearRect(0, 0, size, size);
      context.fillText(char, size / 4, size * 0.7);
      // (tiny-sdf puts the edge where a pixel is about 22 % covered, gamma-corrected: so is it counted here.)
      const native = inked(context.getImageData(0, 0, size, size).data, size, 0, 0, size, size, 56);
      const metrics = context.measureText(char);
      const own = inked(atlasPixels, atlas.width, frame.x, frame.y, frame.width, frame.height, 192);
      if (Math.abs(own.width - native.width) > 3 || Math.abs(own.height - native.height) > 3
        || Math.abs(own.count / native.count - 1) > 0.15) {
        problems.push(`"${char}" in the picture is ${own.width}x${own.height} (${own.count} px), drawn alone ${native.width}x${native.height} (${native.count} px)`);
      }
      // Where its ink stands, from the pen (as deck.gl places it), against where the font puts it.
      const inkAt = pen + frame.anchorX - frame.width / 2 + own.left;
      const fontAt = -metrics.actualBoundingBoxLeft;
      const wanted = fontAt >= 0 ? pen + fontAt : pen;
      if (Math.abs(inkAt - wanted) > 2.5) problems.push(`"${char}" stands ${(inkAt - pen).toFixed(1)} px from the pen, not ${(wanted - pen).toFixed(1)}`);
    }
    pen += frame.advance;
  }
  return problems;
});

/** A crop of the place's dot and name (for a person to look at). */
async function saveName(name) {
  const at = await page.evaluate(() => {
    const { map, places } = window.__maats;
    const on = places.shown();
    const corner = map.getContainer().getBoundingClientRect();
    const point = map.project([on.lon, on.lat]);
    return { x: corner.left + point.x, y: corner.top + point.y };
  });
  await page.screenshot({ path: join(ARTIFACTS, FOLDER, `${name}.png`), clip: { x: at.x - 10, y: at.y - 30, width: 420, height: 60 } });
}

/** Made-up names: every letter a to z and A to Z, the digits, common accents, and other scripts. */
const NAMES = [
  "Djibouti", "Abcdefghijklm nopqrstuvwxyz", "ABCDEFGHIJKLM NOPQRSTUVWXYZ", "Port 0123456789 jjj fj gy",
  "Ångström-Éclair Çaïque Ñoño", "Øresby Łódźka Şişli Žabčice Straße", "Αθήνα Τεστόπολη", "Тестоград Йошкин",
  "测试港 テスト港", "Ḩesto Ṭawrī Ẓabbiq",
];

test("l: every letter of a place's name is drawn from its own room, as the font draws it (REVIEWED: 'Djibouti' read 'D', a mark, a 'k')", async () => {
  await page.evaluate(() => window.__maats.map.jumpTo({ center: [3.2, 52.6], zoom: 9 }));
  await mapSettled(page);
  const all = [];
  for (const [index, name] of NAMES.entries()) {
    await showPlace(name, 52.6, 3.0, 9);
    const on = await shown();
    assert.equal(on.drawn, "letters", `${name} should be drawn letter by letter`);
    await sleep(200);
    all.push(...(await letterProblems()).map((problem) => `${name}: ${problem}`));
    await saveName(`l-name-${index}`);
  }
  assert.deepEqual(all, [], "letters drawn wrong");
  // Accents written as separate marks are joined to their letters first.
  await showPlace("Tésthaven", 52.6, 3.0, 9);
  await sleep(200);
  assert.equal(await page.evaluate(() =>
    window.__maats.fleet.overlay._deck.layerManager.getLayers().find((one) => one.id === "place-label").props.getText()),
  "Tésthaven");
  assert.deepEqual(await letterProblems(), []);
  nothingLeftThisPc();
});

test("m: writing whose letters join or run right to left is drawn by the browser as one picture", async () => {
  for (const [index, name] of ["جيبوتي", "חיפה טסט", "परीक्षा नगर"].entries()) {
    await showPlace(name, 52.6, 3.0, 9);
    assert.equal((await shown()).drawn, "picture", name);
    await until(async () => (await drawnLayers()).includes("place-label-picture"), `${name}: no picture drawn`, 3000);
    assert.ok(!(await drawnLayers()).includes("place-label"), `${name} is also drawn letter by letter`);
    await sleep(400);
    await saveName(`m-picture-${index}`);
  }
  // Drawn on the dark box: the crop is not empty.
  const png = await page.screenshot({ clip: await page.evaluate(() => {
    const { map, places } = window.__maats;
    const on = places.shown();
    const corner = map.getContainer().getBoundingClientRect();
    const point = map.project([on.lon, on.lat]);
    return { x: corner.left + point.x + 12, y: corner.top + point.y - 10, width: 60, height: 20 };
  }) });
  assert.ok((await pictureFacts(page, png)).colours > 20, "the picture of the name is not drawn");
  await page.keyboard.press("Escape");
  await until(async () => (await shown()) === null, "Esc left the place on show", 2000);
  nothingLeftThisPc();
});

test("z: nothing left this PC and the page reported no errors", async () => {
  nothingLeftThisPc();
  assert.deepEqual(errors, []);
});
