// Disease outbreaks (docs/ARCHITECTURE.md, "Disease outbreaks"): the real
// page in headless Edge against the real engine with --source fake, whose 8
// made-up notices (engine/hazards/fake.py, in the shape of the CDC's travel
// health notices) put 7 symbols on 6 made-up countries' places, and leave a
// worldwide, a regional and an unplaced notice in the list only:
//
//   - a symbol at each country a notice names, its plate in the colour of the
//     agency's own level; the hover card says the agency's level;
//   - the Outbreaks button under the Hazards switch (greyed while Hazards is
//     off) opens the list: every notice, newest first or by level, the order
//     kept over a reload; the agency's words for its levels; who says so;
//   - a row of a notice on the map opens its card at its first country and
//     the map flies there; a row in the list only has no "Show on map";
//   - "Open CDC's page" goes through the engine (whose fake notes the address
//     and opens nothing); the page never holds an address;
//   - unticking the kind hides the symbols, never the list; "Serious and up"
//     never hides them; the source switched off empties both;
//   - a feed's words with markup in them are shown as words;
//   - no page-policy violation, nothing left this PC, no error.
//
// The made-up UK reports are switched off in its settings, so that this file
// sees the CDC's alone; tests/window/outbreaks2.test.mjs has the agencies
// together. A data folder of its own (a COPY of the test map pack, deleted afterwards).
// Every notice, place and address here is made up. Screenshots go to
// tests/artifacts/outbreaks/.
//
//   cd window && npm run test:window

import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  freePort, goTo, launchBrowser, mapSettled, openPage, shot, sleep, startTestEngine, stopEngine, TEST_HOME,
} from "./harness.mjs";
import { slidesSettled } from "./harness.mjs";

const FOLDER = "outbreaks";
const VIEWPORT = { width: 1366, height: 768 };
const SWITCH = '#toolbar-left [data-layer="hazards"]';
const N = (own) => `h:fake-outbreaks:${own}`;
/** The made-up notices, newest first, and by level (engine/hazards/fake.py). */
const NEWEST = ["example-fever-greece", "sample-flu-fiji", "made-up-pox-europe", "test-cough-tonga",
  "example-rash-australia", "global-example-disease", "sample-fever-africa", "example-chills-atlantis"];
const BY_LEVEL = ["example-fever-greece", "sample-flu-fiji", "made-up-pox-europe", "test-cough-tonga",
  "sample-fever-africa", "example-rash-australia", "global-example-disease", "example-chills-atlantis"];
const SYMBOLS = { "example-fever-greece.GR": 4, "sample-flu-fiji.FJ": 3, "made-up-pox-europe.FI": 2,
  "made-up-pox-europe.NO": 2, "made-up-pox-europe.CZ": 2, "test-cough-tonga.TO": 2, "example-rash-australia.AU": 1 };
const LIST_ONLY = ["global-example-disease", "sample-fever-africa", "example-chills-atlantis"];
/** The plates' colours (palette.ts): the CDC's level 1 blue-grey, 2 yellow, 3 orange, 4 red. */
const COLOURS = { 1: [150, 184, 214], 2: [255, 221, 87], 3: [255, 140, 46], 4: [255, 72, 72] };

let port, home, engine, browser, page, external, errors;
const asked = { open: [] };

async function prepare(p) {
  await p.addInitScript(() => {
    window.__policy = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      window.__policy.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
  });
  p.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/open") asked.open.push(request.postDataJSON());
  });
}

// ---------------------------------------------------------------- helpers

const text = async (selector) => ((await page.textContent(selector)) ?? "").replace(/\s+/g, " ").trim();
const attr = (selector, name) => page.getAttribute(selector, name);
const hidden = async (selector) => { await slidesSettled(page); return page.isHidden(selector); };
const probe = (what) => page.evaluate((what) => window.__maats.hazards[what](), what);
const spots = () => probe("spots");
const spotOf = async (id) => (await spots()).find((spot) => spot.id === id) ?? null;
const outbreakSpots = async () => (await spots()).filter((spot) => spot.kind === "outbreak");
const engineState = () => page.evaluate(async () => (await (await fetch("/api/state")).json()));
const notices = () => page.evaluate(() => window.__maats.bus.latest("hazards")?.outbreaks ?? []);
const rows = () => page.$$eval("#outbreaks-list .outbreak-row", (all) => all.map((row) => ({
  id: row.dataset.id, placed: row.dataset.placed, level: row.querySelector(".outbreak-chip").dataset.level,
  chip: row.querySelector(".outbreak-chip").textContent, tip: row.querySelector(".outbreak-chip").dataset.tip,
  title: row.querySelector(".outbreak-row-title").textContent, where: row.querySelector(".outbreak-row-where").textContent,
})));
const rowIds = async () => (await rows()).map((row) => row.id.split(":")[2]);
const pointerAway = () => page.mouse.move(30, 700);

async function until(happened, complaint, ms = 15000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, typeof complaint === "function" ? await complaint() : complaint);
    await sleep(50);
  }
}

async function hazardsOn() {
  if ((await attr(SWITCH, "aria-pressed")) !== "true") {
    await pointerAway();
    await page.keyboard.press("z");
  }
  await until(async () => (await notices()).length === 8 && (await probe("hazards")).length >= 23,
    "the made-up outbreaks did not come");
}

/** The Outbreaks list open (through the button under the Hazards switch). */
async function openList() {
  if ((await attr("#details", "data-form")) !== "outbreaks" || (await hidden("#outbreaks-list"))) {
    await page.click("#outbreaks-open");
  }
  await until(async () => (await attr("#details", "data-form")) === "outbreaks" && !(await hidden("#outbreaks-list")),
    "the Outbreaks list did not open");
}

/** Settings open on its Hazards tab, the filters unfolded. */
async function filters() {
  const open = !(await hidden("#settings-panel")) && (await attr("#settings-tab-hazards", "aria-selected")) === "true";
  if (!open) await page.click("#hazard-filter-open");
  await page.waitForSelector("#hazard-filters", { state: "visible" });
}

async function closeSettings() {
  if (!(await hidden("#settings-panel"))) await page.click("#settings-close");
}

/** How many pixels in a box round (x, y) are near each level's colour (the browser reads the PNG). */
const coloursNear = (png, x, y, half) => page.evaluate(async ([base64, x, y, half, colours]) => {
  const image = new Image();
  image.src = `data:image/png;base64,${base64}`;
  await image.decode();
  const canvas = new OffscreenCanvas(image.width, image.height);
  const context = canvas.getContext("2d");
  context.drawImage(image, 0, 0);
  const box = context.getImageData(Math.round(x - half), Math.round(y - half), 2 * half + 1, 2 * half + 1).data;
  const counts = Object.fromEntries(Object.keys(colours).map((level) => [level, 0]));
  for (let k = 0; k < box.length; k += 4) {
    for (const [level, [r, g, b]] of Object.entries(colours)) {
      if (Math.abs(box[k] - r) + Math.abs(box[k + 1] - g) + Math.abs(box[k + 2] - b) < 40) counts[level]++;
    }
  }
  return counts;
}, [png.toString("base64"), x, y, half, COLOURS]);

function nothingLeftThisPc() {
  assert.deepEqual(external, [], "the page asked for something outside this machine");
}

// ---------------------------------------------------------------- the tests

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  home = mkdtempSync(join(tmpdir(), "maats-outbreaks-"));
  cpSync(join(TEST_HOME, "packs"), join(home, "packs"), { recursive: true });
  writeFileSync(join(home, "settings.json"), JSON.stringify({ hazards_off: ["fake-thp"] }), "utf-8");
  port = await freePort();
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  ({ page, external, errors } = await openPage(browser, port, VIEWPORT, prepare));
  await goTo(page, 0, 20, 1.3);
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  if (home) rmSync(home, { recursive: true, force: true });
});

test("a: the Outbreaks button under Hazards, greyed while Hazards is off; a symbol at each country, in its level's colour", async () => {
  assert.ok(await page.isDisabled("#outbreaks-open"));
  assert.equal(await attr("#outbreaks-open", "data-tip"), "Switch on Hazards to see the disease outbreak notices");
  assert.equal(await text("#outbreaks-open"), "Outbreaks");
  assert.equal(await page.evaluate(() => document.getElementById("outbreaks-open").parentElement.id), "hazard-tools");
  assert.equal((await engineState()).settings.outbreak_sort, "newest");
  await hazardsOn();
  await until(async () => !(await page.isDisabled("#outbreaks-open")), "the Outbreaks button stayed greyed");
  assert.match(await attr("#outbreaks-open", "data-tip"), /disease outbreak notices/);
  // The symbols: one per country a notice names, each with its notice, the agency and the agency's own level.
  const held = (await probe("hazards")).filter((hazard) => hazard.kind === "outbreak");
  assert.deepEqual(Object.fromEntries(held.map((hazard) => [hazard.id.split(":")[2], hazard.level])), SYMBOLS);
  assert.ok(held.every((hazard) => hazard.agency === "cdc" && hazard.notice === N(hazard.id.split(":")[2].split(".")[0])));
  assert.ok(held.every((hazard) => !("link" in hazard)), "an address reached the page");
  // None for the worldwide, the regional or the unplaced notice.
  for (const own of LIST_ONLY) assert.ok(!held.some((hazard) => hazard.notice === N(own)), own);
  await goTo(page, 20, 20, 1.3);
  await pointerAway();
  await until(async () => (await outbreakSpots()).length >= 4, "the outbreak symbols are not drawn at the world's zoom");
  for (const spot of await outbreakSpots()) assert.equal(spot.tone, SYMBOLS[spot.id.split(":")[2]], spot.id);
  await shot(page, FOLDER, "a-world", page.locator("#map"));
  // The plates' colours, close in: Greece's level 4 red, Australia's level 1 blue-grey, Fiji's level 3 orange.
  for (const [own, level] of [["example-fever-greece.GR", 4], ["example-rash-australia.AU", 1], ["sample-flu-fiji.FJ", 3]]) {
    const where = held.find((hazard) => hazard.id === N(own));
    await goTo(page, where.lon, where.lat, 5);
    await pointerAway();
    await mapSettled(page);
    const spot = await spotOf(N(own));
    assert.ok(spot, `${own} is not drawn`);
    const corner = await page.locator("#map").boundingBox();
    const png = await page.locator("#map").screenshot();
    const counts = await coloursNear(png, spot.x - corner.x, spot.y - corner.y, 12);
    const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
    assert.equal(Number(best[0]), level, `${own}: the colours near it are ${JSON.stringify(counts)}`);
    await shot(page, FOLDER, `a-plate-${own}`, page.locator("#map"));
  }
  // The hover card: what it is and the agency's level, never "severe" or "minor".
  const where = held.find((hazard) => hazard.id === N("example-fever-greece.GR"));
  await goTo(page, where.lon, where.lat, 5);
  const spot = await spotOf(N("example-fever-greece.GR"));
  assert.ok(spot, "Greece's symbol is not drawn");
  await page.mouse.move(spot.x - 5, spot.y - 5);
  await page.mouse.move(spot.x, spot.y);
  await page.waitForSelector("#hover-card:not([hidden])");
  assert.match(await text("#hover-card"), /Disease outbreak, CDC level 4/);
  assert.doesNotMatch(await text("#hover-card"), /severe|minor|serious/i);
  await shot(page, FOLDER, "a-hover");
  await pointerAway();
  nothingLeftThisPc();
});

test("b: the list: every notice, newest first, the agency's levels in its words, who says so", async () => {
  await goTo(page, 20, 20, 1.3);
  await openList();
  assert.equal(await attr("#outbreaks-open", "aria-expanded"), "true");
  assert.equal(await text("#outbreaks-title"), "Disease outbreaks");
  assert.equal(await text("#outbreaks-summary"), "8 notices, 5 on the map");
  assert.equal(await attr("#outbreaks-sort-newest", "aria-checked"), "true");
  assert.deepEqual(await rowIds(), NEWEST);
  const listed = await rows();
  const greece = listed[0];
  assert.equal(greece.title, "Example Fever in parts of Greece");
  assert.equal(greece.chip, "Level 4");
  assert.equal(greece.level, "4");
  assert.equal(greece.tip, "CDC level 4: Avoid All Travel");
  assert.equal(greece.placed, "true");
  const world = listed.find((row) => row.id === N("global-example-disease"));
  assert.equal(world.placed, "false");
  assert.match(world.where, /^Worldwide: CDC names 4 countries · \d{1,2} [A-Z][a-z]{2} \d{4}$/);
  assert.match(listed.find((row) => row.id === N("sample-fever-africa")).where, /^Africa: CDC names 3 countries/);
  assert.match(listed.find((row) => row.id === N("example-chills-atlantis")).where, /^Atlantis \(not on the map\)/);
  assert.equal(listed.find((row) => row.id === N("example-rash-australia")).level, "1");
  // The levels in the agency's own words, highest first; who says so; the note.
  assert.deepEqual(await page.$$eval("#outbreaks-legend li", (all) => all.map((one) => one.textContent.replace(/\s+/g, " ").trim())), [
    "Level 4 CDC: Avoid All Travel", "Level 3 CDC: Reconsider Nonessential Travel",
    "Level 2 CDC: Practice Enhanced Precautions", "Level 1 CDC: Practice Usual Precautions",
  ]);
  assert.equal(await text("#outbreaks-credit"), "Source: Made-up outbreaks");
  assert.match(await text("#outbreaks-note"), /^Shown for awareness only\./);
  // No made-up severity, no case count, no death rate anywhere in it.
  assert.doesNotMatch(await text("#outbreaks-form"), /severe|serious|minor|cases:|deaths:|death rate/i);
  await shot(page, FOLDER, "b-list", page.locator("#details"));
  nothingLeftThisPc();
});

test("c: by level, then newest again; the order is saved and kept over a reload", async () => {
  await openList();
  await page.click("#outbreaks-sort-level");
  await until(async () => JSON.stringify(await rowIds()) === JSON.stringify(BY_LEVEL),
    async () => `not by level: ${(await rowIds()).join(" ")}`);
  assert.equal(await attr("#outbreaks-sort-level", "aria-checked"), "true");
  assert.equal(await attr("#outbreaks-sort-newest", "aria-checked"), "false");
  await until(async () => (await engineState()).settings.outbreak_sort === "level", "the order was not saved");
  await shot(page, FOLDER, "c-by-level", page.locator("#details"));
  await page.reload();
  await page.evaluate(() => window.__maats.ready);
  await until(async () => (await attr(SWITCH, "aria-pressed")) === "true" && (await notices()).length === 8,
    "Hazards did not come back on");
  await openList();
  await until(async () => JSON.stringify(await rowIds()) === JSON.stringify(BY_LEVEL), "the order was not kept");
  assert.equal(await attr("#outbreaks-sort-level", "aria-checked"), "true");
  // The arrow keys move the choice, as in any group of radio buttons.
  await page.focus("#outbreaks-sort-level");
  await page.keyboard.press("ArrowLeft");
  await until(async () => JSON.stringify(await rowIds()) === JSON.stringify(NEWEST), "Left did not choose Newest");
  await until(async () => (await engineState()).settings.outbreak_sort === "newest", "Newest was not saved");
  nothingLeftThisPc();
});

test("d: a row on the map opens its card at its first country and the map flies there; a row in the list only has no Show on map", async () => {
  await goTo(page, -60, 0, 2);
  await openList();
  await page.click(`#outbreaks-list [data-id="${N("made-up-pox-europe")}"]`);
  await page.waitForSelector("#hazard-title", { state: "visible" });
  assert.equal(await attr("#details", "data-form"), "hazard");
  assert.equal(await text("#hazard-label"), "Disease outbreak");
  assert.equal(await text("#hazard-title"), "Made-up Pox in Finland, Norway, and Czechia");
  assert.equal(await text("#hazard-kind"), "Disease outbreak, CDC level 2");
  assert.equal(await page.getAttribute("#hazard-sign svg", "data-kind"), "outbreak");
  assert.equal(await attr("#hazard-sign", "data-level"), "2");
  const first = (await probe("hazards")).find((hazard) => hazard.id === N("made-up-pox-europe.FI"));
  assert.equal(await text("#hazard-place"), first.place);
  const facts = await text("#hazard-facts");
  assert.match(facts, /CDC level ?Level 2: Practice Enhanced Precautions/);
  assert.match(facts, /Posted or updated ?\d{1,2} [A-Z][a-z]{2} \d{4}, (today|1 day ago|\d+ days ago)/);
  assert.match(facts, /What CDC says ?Made-up pox is spreading in three countries\./);
  assert.match(facts, /Also in/);
  assert.doesNotMatch(facts, /How serious/);
  assert.equal(await text("#hazard-open-text"), "Open CDC's page");
  assert.ok(!(await hidden("#hazard-locate")));
  assert.ok(!(await hidden("#hazard-outbreaks")));
  assert.match(await text("#hazard-note"), /^Shown for awareness only\./);
  await until(async () => (await probe("marked"))?.id === first.id, "the symbol is not marked");
  await until(async () => {
    const centre = await page.evaluate(() => window.__maats.map.getCenter());
    return Math.abs(centre.lng - first.lon) < 0.5 && Math.abs(centre.lat - first.lat) < 0.5;
  }, "the map did not fly to the first country");
  await mapSettled(page);
  await shot(page, FOLDER, "d-card-on-map");
  // "Open CDC's page": the ENGINE opens it (its fake notes the address and opens nothing).
  await page.click("#hazard-open");
  await until(async () => (await text("#hazard-notice")) === "Opened in your browser.", "the page was not opened");
  assert.deepEqual(asked.open.at(-1), { hazard: first.id });
  // "See all outbreaks": back to the list, on that row.
  await page.click("#hazard-outbreaks");
  await until(async () => (await attr("#details", "data-form")) === "outbreaks", "See all outbreaks did not open the list");
  // A worldwide notice: its card in the list only, no "Show on map"; its page opened by its notice's id.
  await page.click(`#outbreaks-list [data-id="${N("global-example-disease")}"]`);
  await until(async () => (await text("#hazard-title")) === "Global Example Disease", "the worldwide notice's card did not open");
  assert.equal(await text("#hazard-kind"), "Disease outbreak, worldwide");
  assert.ok(await hidden("#hazard-locate"), "a notice in the list only has Show on map");
  assert.ok(await hidden("#hazard-place"));
  assert.match(await text("#hazard-facts"), /Countries CDC names ?Finland; Kosovo; Taiwan; United Kingdom/);
  assert.notEqual((await probe("marked"))?.id, N("global-example-disease"), "a notice in the list only was marked");
  await page.click("#hazard-open");
  await until(async () => asked.open.at(-1)?.hazard === N("global-example-disease"), "the notice's page was not asked for");
  await until(async () => (await text("#hazard-notice")) === "Opened in your browser.", "the notice's page was not opened");
  await shot(page, FOLDER, "d-card-list-only", page.locator("#details"));
  // Esc closes the card.
  await pointerAway();
  await page.keyboard.press("Escape");
  await until(async () => hidden("#hazard-title"), "Esc did not close the card");
  // The keyboard: Enter on the button opens the list with the keyboard on the order chosen; Esc closes it.
  await page.focus("#outbreaks-open");
  await page.keyboard.press("Enter");
  await until(() => page.evaluate(() => document.activeElement?.id === "outbreaks-sort-newest"),
    "the keyboard did not go to the list");
  // Enter on a row: its card, with the keyboard on "See all outbreaks", the way back to the list.
  await page.focus(`#outbreaks-list [data-id="${N("global-example-disease")}"]`);
  await page.keyboard.press("Enter");
  await until(async () => (await text("#hazard-title")) === "Global Example Disease", "Enter on a row did not open its card");
  await until(() => page.evaluate(() => document.activeElement?.id === "hazard-outbreaks"),
    "the keyboard was lost when the card opened");
  await page.keyboard.press("Enter");
  await until(async () => (await attr("#details", "data-form")) === "outbreaks", "Enter on See all outbreaks did not open the list");
  await page.keyboard.press("Escape");
  await until(async () => (await attr("#outbreaks-open", "aria-expanded")) === "false", "Esc did not close the list");
  nothingLeftThisPc();
});

test("e: the kind unticked hides the symbols, never the list; Serious and up never hides them", async () => {
  await goTo(page, 20, 20, 1.3);
  await filters();
  await page.click('#hazard-filter-kinds input[data-kind="outbreak"]');
  await until(async () => (await outbreakSpots()).length === 0, "the outbreak symbols stayed");
  await closeSettings();
  await openList();
  assert.equal((await rows()).length, 8);
  assert.ok(!(await hidden("#outbreaks-filtered")), "the list does not say its symbols are hidden");
  await shot(page, FOLDER, "e-kind-off", page.locator("#details"));
  await filters();
  await page.click('#hazard-filter-kinds input[data-kind="outbreak"]');
  await page.click('#hazard-filter-severity [data-severity="2"]');
  await until(async () => (await outbreakSpots()).length >= 4, "Serious and up hid the outbreaks");
  assert.ok((await spots()).every((spot) => spot.kind === "outbreak" || spot.severity >= 2), "a minor hazard is drawn");
  await page.click('#hazard-filter-severity [data-severity="1"]');
  await until(async () => JSON.stringify((await engineState()).settings.hazard_filter) === "{}", "no filter was not saved");
  await closeSettings();
  await openList();
  assert.ok(await hidden("#outbreaks-filtered"));
  nothingLeftThisPc();
});

test("f: a feed's words with markup in them are shown as words", async () => {
  await openList();
  const brief = await page.evaluate(() => window.__maats.bus.latest("hazards"));
  await page.evaluate((brief) => window.__maats.bus.emit("hazards", { ...brief, outbreaks: brief.outbreaks.map((notice, n) =>
    (n === 0 ? { ...notice, title: "<b>Bold</b> <img src=x onerror=alert(1)> fever" } : notice)) }), brief);
  await until(async () => (await rows())[0]?.title === "<b>Bold</b> <img src=x onerror=alert(1)> fever", "the words were not shown");
  assert.equal(await page.locator("#outbreaks-list b, #outbreaks-list img").count(), 0, "markup was made into elements");
  await page.evaluate((brief) => window.__maats.bus.emit("hazards", brief), brief);
  nothingLeftThisPc();
});

test("g: the source switched off empties the list and the map; on again, they come back", async () => {
  await page.click("#settings-open");
  await page.click("#settings-tab-hazards");
  const row = '#settings-hazards-list li[data-source="fake-outbreaks"]';
  await page.waitForSelector(row);
  assert.match(await text(row), /Test outbreaks/);
  assert.match(await text(row), /8 held/);
  await page.click(`${row} [role=switch]`);
  await until(async () => (await engineState()).settings.hazards_off.includes("fake-outbreaks"), "the switch was not saved");
  await until(async () => (await notices()).length === 0 && (await probe("hazards")).every((one) => one.kind !== "outbreak"),
    "the outbreaks stayed", 15000);
  await closeSettings();
  await until(async () => page.isDisabled("#outbreaks-open"), "the Outbreaks button is not greyed");
  assert.match(await attr("#outbreaks-open", "data-tip"), /Switch on a source of disease outbreaks/);
  // The natural hazards stay.
  assert.equal((await probe("hazards")).length, 16);
  await page.click("#settings-open");
  await page.click("#settings-tab-hazards");
  await page.click(`${row} [role=switch]`);
  await until(async () => !(await engineState()).settings.hazards_off.includes("fake-outbreaks"), "the switch was not saved");
  await until(async () => (await notices()).length === 8, "the outbreaks did not come back", 15000);
  await closeSettings();
  // Hazards off: the list closes and the button greys.
  await openList();
  await pointerAway();
  await page.keyboard.press("z");
  await until(async () => (await attr("#outbreaks-open", "aria-expanded")) === "false" && page.isDisabled("#outbreaks-open"),
    "the list stayed open with Hazards off");
  assert.deepEqual(await outbreakSpots(), []);
  nothingLeftThisPc();
});

test("h: no page-policy violation, nothing left this PC, and the page reported no error", async () => {
  await mapSettled(page);
  assert.deepEqual(await page.evaluate(() => window.__policy), []);
  assert.deepEqual(errors.filter((error) => /Content Security Policy|Refused to/i.test(error)), []);
  assert.deepEqual(external, []);
  assert.deepEqual(errors.filter((error) => !/^404 for .*\/api\/photo/.test(error)), []);
});
