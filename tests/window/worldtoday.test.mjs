// World today from Wikipedia (docs/ARCHITECTURE.md, "World today from Wikipedia"): the real page in headless
// Edge against the real engine with --source fake, whose made-up World today names made-up towns of the
// built-in place list, made-up countries of the made-up outlines and a made-up stretch of water.
//
//   - the second group under the busiest places, and the way down to it under their heading: today's groups in
//     Wikipedia's order with counts, each event's topic path, words, outlets, place chips and "On Wikipedia";
//     Yesterday; "More" folds a long sentence open;
//   - a chip flies the map and names the place; the markers on the map for located events only (none for an
//     event naming only countries, or places far apart), one per place; a marker clicked takes the keyboard to its
//     row; an event's words clicked ease the map to its marker when it is out of sight;
//   - "On Wikipedia", a topic and the credit's buttons ask the engine to open the right page (noted, never opened);
//   - "On the map" off and on; the source switched off in Settings; a changed copy arriving; the layer off and
//     on; the keyboard alone;
//   - no page-policy violation, nothing left this PC, no error.
//
// A data folder of its own (a COPY of the test map pack, deleted afterwards). Every event, place and outlet here is
// made up. Screenshots go to tests/artifacts/worldtoday/.
//
//   cd window && node --test --test-concurrency=1 --test-timeout=600000 ../tests/window/worldtoday.test.mjs

import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  freePort, goTo, launchBrowser, mapSettled, openPage, shot, sleep, slidesSettled, startTestEngine, stopEngine,
  TEST_HOME,
} from "./harness.mjs";

const FOLDER = "worldtoday";
const VIEWPORT = { width: 1366, height: 768 };
const NEWS = '#toolbar-left [data-layer="news"]';
const TODAY_GROUPS = ["Armed conflicts and attacks (2)", "Disasters and accidents (2)", "Business and economy (1)"];
const YESTERDAY_GROUPS = ["Science and technology (2)", "Sports (1)"];

let port, home, engine, browser, page, external, errors;
/** The addresses of the engine's World today route the page asked, in order; and what it asked to open. */
const asked = [];
const opened = [];

async function prepare(p) {
  await p.addInitScript(() => {
    window.__policy = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      window.__policy.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
  });
  p.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path === "/api/news/world") asked.push(path);
    if (path === "/api/open") opened.push(request.postDataJSON());
  });
}

// ---------------------------------------------------------------- helpers

const text = async (selector) => ((await page.textContent(selector)) ?? "").replace(/\s+/g, " ").trim();
const attr = (selector, name) => page.getAttribute(selector, name);
const hidden = async (selector) => { await slidesSettled(page); return page.isHidden(selector); };
const engineState = () => page.evaluate(async () => (await (await fetch("/api/state")).json()));
const pointerAway = () => page.mouse.move(30, 700);
const groups = () => page.$$eval("#newspanel-world-list .world-group", (heads) => heads.map((head) => head.textContent));
const days = () => page.$$eval("#newspanel-world-days button", (buttons) => buttons.map((button) =>
  [button.textContent, button.getAttribute("aria-pressed")]));
const rows = () => page.$$eval("#newspanel-world-list .world-row", (all) => all.map((row) => ({
  id: row.dataset.id,
  topics: row.querySelector(".world-topics")?.textContent ?? "",
  topicButtons: [...row.querySelectorAll(".world-topic")].map((one) => one.textContent),
  text: row.querySelector(".world-text").textContent,
  cited: row.querySelector(".world-cited")?.textContent ?? "",
  chips: [...row.querySelectorAll(".world-chip")].map((one) => one.textContent),
})));
const rowOf = async (start) => (await rows()).find((row) => row.text.startsWith(start));
const marks = () => page.evaluate(() => window.__maats.world().marks);
const focusedRow = () => page.evaluate(() => document.activeElement?.closest?.(".world-row")?.dataset.id ?? null);
const centre = () => page.evaluate(() => {
  const { map } = window.__maats;
  const at = map.getCenter();
  return { lon: at.lng, lat: at.lat, zoom: map.getZoom() };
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

async function busiestView() {
  if ((await attr("#newspanel-view-busiest", "aria-pressed")) !== "true") await page.click("#newspanel-view-busiest");
  await until(async () => !(await hidden("#newspanel-world-group")), "World today did not show");
}

async function showsGroups(expected, ms = 15000) {
  await until(async () => JSON.stringify(await groups()) === JSON.stringify(expected),
    async () => `World today shows ${JSON.stringify(await groups())}, not ${JSON.stringify(expected)}`, ms);
}

/** Where a marker is drawn, in page pixels. */
const markerOnPage = (id) => page.evaluate((id) => {
  const { map } = window.__maats;
  const mark = window.__maats.world().marks.find((one) => one.id === id);
  if (!mark) return null;
  const here = map.project([mark.lon, mark.lat]);
  const box = map.getCanvas().getBoundingClientRect();
  return { x: box.left + here.x, y: box.top + here.y };
}, id);

// ---------------------------------------------------------------- the tests

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  home = mkdtempSync(join(tmpdir(), "maats-worldtoday-"));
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

test("a: nothing is asked and nothing is drawn before Busiest places is chosen", async () => {
  await newsLayer(true);
  await until(async () => (await attr("#tab-news", "aria-selected")) === "true", "the News tab is not in front");
  assert.equal(await attr("#newspanel-view-busiest", "data-tip"),
    "The World briefing, the places with the most stories in the last 24 hours, and World today from Wikipedia");
  assert.equal(await hidden("#newspanel-world-group"), true);
  await sleep(500);
  assert.equal(asked.length, 0, "the page asked for World today unasked");
  assert.deepEqual(await marks(), []);
});

test("b: today's groups in Wikipedia's order, each event as written, the credit under it", async () => {
  await busiestView();
  assert.equal(await text("#newspanel-world-head"), "World today, from Wikipedia");
  assert.equal(await text("#newspanel-world-note"), "Short world events from Wikipedia's Current events page, "
    + "grouped as Wikipedia groups them. Wikipedia's days are UTC days. Not counted in the busiest places.");
  await showsGroups(TODAY_GROUPS);
  // The way down to it stands under the busiest places' heading, and leads there.
  assert.equal(await hidden("#newspanel-busiest-jump"), false);
  assert.equal(await text("#newspanel-busiest-jump"), "World today from Wikipedia (5) ↓");
  await shot(page, FOLDER, "b-way-down");
  await page.click("#newspanel-busiest-jump");
  await until(() => page.evaluate(() => {
    const scroller = document.getElementById("newspanel-busiest");
    const head = document.getElementById("newspanel-world-head").getBoundingClientRect();
    const box = scroller.getBoundingClientRect();
    return scroller.scrollTop > 0 && head.top >= box.top - 1 && head.top < box.top + 60;
  }), "the way down did not bring World today into view");
  assert.equal(await page.evaluate(() => document.activeElement?.id), "newspanel-world-head");
  await page.evaluate(() => { document.getElementById("newspanel-busiest").scrollTop = 0; });
  // The busiest places stand above it, as before.
  const order = await page.evaluate(() => {
    const busiest = document.getElementById("newspanel-busiest-group");
    const world = document.getElementById("newspanel-world-group");
    return busiest.compareDocumentPosition(world) & Node.DOCUMENT_POSITION_FOLLOWING;
  });
  assert.ok(order, "World today is not under the busiest places");
  assert.deepEqual(await days(), [["Today", "true"], ["Yesterday", "false"]]);
  assert.equal(await attr("#newspanel-world-days", "role"), "group");
  assert.equal(await hidden("#newspanel-world-empty"), true);
  const brodvice = await rowOf("Truck convoys");
  assert.match(brodvice.id, /^wt:[0-9]{8}:[0-9a-f]{12}$/);
  assert.equal(brodvice.topics.replace(/\s+/g, " ").trim(), "Testland border dispute › Brodsko Uplands protests");
  assert.deepEqual(brodvice.topicButtons, ["Testland border dispute"]);
  assert.equal(brodvice.cited, "Cited: Example Wire");
  assert.deepEqual(brodvice.chips, ["Czech Republic", "Brodvice"]);
  assert.deepEqual((await rowOf("Ferry services")).chips.length >= 2, true);
  assert.equal((await rowOf("Ferry services")).cited, "Cited: Example Daily, Example Wire");
  assert.deepEqual((await rowOf("The Netherlands")).chips, ["Netherlands"]);
  assert.deepEqual((await rowOf("A made-up patrol boat")).chips, ["Gulf of Guinea"]);
  assert.equal((await page.$$("#newspanel-world-list .world-page")).length, 5);
  assert.equal(await hidden("#newspanel-world-foot"), false);
  assert.equal(await text("#newspanel-world-credit"), "Text from Wikipedia's Current events, by Wikipedia's "
    + "contributors, under CC BY-SA 4.0. Shown as written, except that very long entries are shortened (…) and the "
    + "outlets cited are listed apart; volunteers keep it up and it may change during the day.");
  assert.ok(!/https?:\/\//.test(await page.textContent("#newspanel")), "an address is on the page");
  assert.equal(asked.length >= 1, true);
  await page.evaluate(() => document.getElementById("newspanel-world-group").scrollIntoView());
  await shot(page, FOLDER, "b-today-1366");
  await page.setViewportSize({ width: 1920, height: 1080 });
  await sleep(400);
  await shot(page, FOLDER, "b-today-1920");
  await page.setViewportSize(VIEWPORT);
  await sleep(400);
});

test("c: markers for located events only, under the news circles; a click takes the keyboard to its row", async () => {
  // Brodvice (a town), the Gulf of Guinea (water) and Kalimera (a town): not the Netherlands (a country only),
  // nor the ferries between Fiji and Tonga (too far apart).
  await until(async () => (await marks()).length === 3, async () => `${(await marks()).length} markers are drawn`);
  const drawn = await marks();
  const names = drawn.map((mark) => mark.name).sort();
  assert.deepEqual(names, ["Brodvice", "Gulf of Guinea", "Kalimera"]);
  const ids = (await rows()).map((row) => row.id);
  for (const mark of drawn) assert.ok(ids.includes(mark.id), `the marker ${mark.id} has no row`);
  const gulf = drawn.find((mark) => mark.name === "Gulf of Guinea");
  await goTo(page, gulf.lon, gulf.lat, 4);
  const at = await markerOnPage(gulf.id);
  await page.mouse.move(at.x, at.y);
  await until(async () => (await page.evaluate(() => window.__maats.world().hovered)) === gulf.id,
    "the pointer over the marker found nothing");
  await until(async () => !(await page.isHidden("#hover-card")), "no hover card");
  assert.match(await text("#hover-card .card-name"), /^A made-up patrol boat is reported missing/);
  assert.equal(await text("#hover-card .card-kind"), "Wikipedia, today. Gulf of Guinea");
  await shot(page, FOLDER, "c-marker");
  await page.mouse.click(at.x, at.y);
  await until(async () => (await focusedRow()) === gulf.id, "the click did not take the keyboard to the row");
  assert.ok(await page.$eval(`#newspanel-world-list .world-row[data-id="${gulf.id}"]`,
    (row) => row.classList.contains("is-marked")), "the row is not outlined");
  await until(async () => !(await page.$eval(`#newspanel-world-list .world-row[data-id="${gulf.id}"]`,
    (row) => row.classList.contains("is-marked"))), "the outline did not go", 4000);
  await pointerAway();
});

test("d: a chip flies the map there and names the place; leaving the view puts the name away", async () => {
  await page.click('#newspanel-world-list .world-row:has(.world-text:text-matches("^Truck convoys")) .world-chip:text("Brodvice")');
  await until(async () => (await page.evaluate(() => window.__maats.places.shown()))?.label === "Brodvice",
    "the chip did not show Brodvice on the map");
  assert.equal(await attr('.world-chip:text("Brodvice")', "aria-label"), "Show Brodvice on the map");
  await mapSettled(page);
  await shot(page, FOLDER, "d-chip");
  await page.click("#newspanel-view-newest");
  await until(async () => (await page.evaluate(() => window.__maats.places.shown())) === null,
    "the place's name stayed on the map");
  await until(async () => (await marks()).length === 0, "the markers stayed with the view left");
  await busiestView();
  await until(async () => (await marks()).length === 3, "the markers did not come back");
});

test("d2: an event's words ease the map to its marker when it is out of sight; one without a marker moves nothing", async () => {
  await goTo(page, -100, 40, 3);
  await mapSettled(page);
  await page.click('#newspanel-world-list .world-row:has(.world-text:text-matches("^Truck convoys")) .world-text');
  await until(async () => {
    const at = await centre();
    return Math.abs(at.lon - 15.27) < 0.05 && Math.abs(at.lat - 49.95) < 0.05;
  }, async () => `the map did not ease to Brodvice: ${JSON.stringify(await centre())}`);
  assert.ok(Math.abs((await centre()).zoom - 3) < 0.01, "the zoom changed");
  await goTo(page, -100, 40, 3);
  await mapSettled(page);
  await page.click('#newspanel-world-list .world-row:has(.world-text:text-matches("^The Netherlands")) .world-text');
  await sleep(1200);
  const still = await centre();
  assert.ok(Math.abs(still.lon + 100) < 0.05 && Math.abs(still.lat - 40) < 0.05, "an event with no marker moved the map");
  await goTo(page, 10, 25, 1.6);
  await mapSettled(page);
});

test("e: Yesterday, More, and the pages the engine is asked to open", async () => {
  await page.click('#newspanel-world-days button:text("Yesterday")');
  await showsGroups(YESTERDAY_GROUPS);
  assert.deepEqual(await days(), [["Today", "false"], ["Yesterday", "true"]]);
  await until(async () => (await marks()).length === 1, "yesterday's one marker is not drawn");
  assert.equal((await marks())[0].name, "Testhaven");
  assert.deepEqual((await rowOf("A made-up test satellite")).chips, []);
  // A long sentence folds to three lines with "More" (the panel made narrow for it).
  await page.evaluate(() => { document.querySelector(".world-row .world-text").style.width = "60px"; });
  await page.evaluate(() => window.dispatchEvent(new Event("resize")));
  const more = "#newspanel-world-list .world-row:first-of-type .world-more";
  await until(async () => !(await page.isHidden(more)), "no More under a long sentence");
  await page.click(more);
  assert.equal(await attr(more, "aria-expanded"), "true");
  assert.equal(await text(more), "Less");
  await page.click(more);
  assert.equal(await attr(more, "aria-expanded"), "false");
  // "On Wikipedia" opens yesterday's page; the credit's buttons the portal and the licence; a topic its article.
  const before = opened.length;
  await page.click("#newspanel-world-list .world-row:first-of-type .world-page");
  await until(async () => (await text("#newspanel-world-said")) === "Opened in your browser.", "the day's page was not opened");
  const day = await attr("#newspanel-world-list .world-row:first-of-type .world-page", "data-day");
  assert.deepEqual(opened[before], { world: `page:${day}` });
  await page.click("#newspanel-world-portal");
  await page.click("#newspanel-world-licence");
  await until(() => opened.length === before + 3, "the credit's pages were not asked for");
  assert.deepEqual(opened.slice(before + 1), [{ world: "portal" }, { world: "licence" }]);
  await page.click('#newspanel-world-days button:text("Today")');
  await showsGroups(TODAY_GROUPS);
  const brodvice = await rowOf("Truck convoys");
  await page.click(`#newspanel-world-list .world-row[data-id="${brodvice.id}"] .world-topic`);
  await until(() => opened.length === before + 4, "the topic's article was not asked for");
  assert.deepEqual(opened[before + 3], { world: `${brodvice.id}/topic:0` });
});

test("f: On the map off and on", async () => {
  assert.equal(await attr("#newspanel-world-map", "aria-pressed"), "true");
  await page.click("#newspanel-world-map");
  assert.equal(await attr("#newspanel-world-map", "aria-pressed"), "false");
  await until(async () => (await marks()).length === 0, "the markers stayed with On the map off");
  await page.click("#newspanel-world-map");
  await until(async () => (await marks()).length === 3, "the markers did not come back");
});

test("g: a changed copy arrives: the list follows, the keyboard keeps its row", async () => {
  const brodvice = await rowOf("Truck convoys");
  await page.focus(`#newspanel-world-list .world-row[data-id="${brodvice.id}"] .world-page`);
  const answer = await page.evaluate(async () => (await fetch("/api/test/news", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ world: "next" }),
  })).json());
  assert.ok(answer);
  await showsGroups(["Armed conflicts and attacks (2)", "Disasters and accidents (3)", "Business and economy (1)"]);
  assert.ok(await rowOf("Floods cut the road between Kalimera and the coast, Greece, leaving forty"));
  assert.ok(await rowOf("A made-up landslide"));
  assert.equal(await focusedRow(), brodvice.id);
  // The flood and the landslide are both at Kalimera: one marker for the two, leading to both rows.
  await until(async () => (await marks()).length === 3, async () => `${(await marks()).length} markers after the change`);
  const kalimera = (await marks()).find((mark) => mark.name === "Kalimera");
  assert.equal(kalimera.ids.length, 2);
  const flood = await rowOf("Floods cut the road between Kalimera");
  const slide = await rowOf("A made-up landslide");
  assert.deepEqual(kalimera.ids, [flood.id, slide.id]);
  await goTo(page, kalimera.lon, kalimera.lat, 4);
  const at = await markerOnPage(kalimera.id);
  await page.mouse.move(at.x, at.y);
  await until(async () => !(await page.isHidden("#hover-card")), "no hover card over Kalimera");
  assert.match(await text("#hover-card .card-name"), /^2 events at Kalimera: Floods cut the road/);
  await page.mouse.click(at.x, at.y);
  await until(async () => (await focusedRow()) === flood.id, "the click did not take the keyboard to the first row");
  const outlined = await page.$$eval("#newspanel-world-list .world-row.is-marked", (all) => all.map((row) => row.dataset.id));
  assert.deepEqual(outlined.sort(), [flood.id, slide.id].sort());
  await pointerAway();
  await goTo(page, 10, 25, 1.6);
});

test("h: switched off in Settings: the group says so, nothing is drawn; on again", async () => {
  await page.evaluate(() => window.__maats.bus.emit("settings:set", { news_off: ["fake-world"] }));
  await until(async () => (await text("#newspanel-world-empty"))
    === "World today is switched off. Switch it on in Settings > Sources", async () =>
    `the group says "${await text("#newspanel-world-empty")}"`);
  assert.deepEqual(await groups(), []);
  assert.deepEqual(await marks(), []);
  assert.equal(await hidden("#newspanel-world-foot"), true);
  // Nothing to act on: no "On the map", no way down.
  assert.equal(await hidden("#newspanel-world-map"), true);
  assert.equal(await hidden("#newspanel-busiest-jump"), true);
  await shot(page, FOLDER, "h-switched-off");
  await page.evaluate(() => window.__maats.bus.emit("settings:set", { news_off: [] }));
  await showsGroups(["Armed conflicts and attacks (2)", "Disasters and accidents (3)", "Business and economy (1)"]);
});

test("i: the keyboard alone: a day, a chip, and back", async () => {
  await page.focus('#newspanel-world-days button:text("Yesterday")');
  await page.keyboard.press("Enter");
  await showsGroups(YESTERDAY_GROUPS);
  await page.focus('#newspanel-world-days button:text("Today")');
  await page.keyboard.press("Enter");
  await showsGroups(["Armed conflicts and attacks (2)", "Disasters and accidents (3)", "Business and economy (1)"]);
  await page.focus('.world-chip:text("Kalimera")');
  await page.keyboard.press("Enter");
  await until(async () => (await page.evaluate(() => window.__maats.places.shown()))?.label === "Kalimera",
    "Enter on the chip did not show Kalimera");
  await page.keyboard.press("Escape");
  // Esc closes the News side; the chip's place name goes with it (none is left on the map).
  await until(async () => (await page.evaluate(() => window.__maats.places.shown())) === null,
    "Esc did not put the name away");
});

test("j: the layer off and on: nothing kept, nothing drawn; nothing left the PC, no error", async () => {
  await newsLayer(false);
  await until(async () => (await marks()).length === 0, "the markers stayed with the layer off");
  await newsLayer(true);
  await until(async () => (await attr("#tab-news", "aria-selected")) === "true", "the News tab is not in front");
  assert.equal(await attr("#newspanel-view-newest", "aria-pressed"), "true");
  assert.equal(await hidden("#newspanel-world-group"), true);
  assert.deepEqual(await groups(), []);
  await busiestView();
  await until(async () => (await groups()).length === 3, "World today did not come back");
  assert.equal(await attr("#newspanel-world-map", "aria-pressed"), "true");
  assert.deepEqual(await page.evaluate(() => window.__policy), []);
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
});
