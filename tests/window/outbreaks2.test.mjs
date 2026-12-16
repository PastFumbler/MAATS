// Disease outbreaks from three agencies (docs/ARCHITECTURE.md, "Disease
// outbreaks", "More agencies"): the real page in headless Edge against the
// real engine with --source fake, whose made-up notices come in the shape of
// the CDC's travel health notices, the UK TravelHealthPro outbreak reports and
// WHO's Disease Outbreak News (engine/hazards/fake.py):
//
//   - the made-up WHO source is off at the start, its note in Settings says
//     why; the made-up UK reports are on;
//   - the same disease in the same country is ONE symbol, led by the agency
//     that gives levels (Greece: the CDC's red plate), its card listing "Also
//     reported by" each other agency in its own words, a button for each
//     agency's own page (the engine's fake notes the address and opens
//     nothing); a UK report alone is a grey plate with a "Report" chip;
//   - the list: the reports folded under the row that leads them, the legend
//     and the credits of each agency, by level the CDC's levels first;
//   - WHO switched on: its report joins Greece's, with the address it cites
//     and what its extracts are for;
//   - a country's card: its Disease outbreaks, the notices that only name it,
//     "Turn on Hazards" with Hazards off;
//   - the UK switched off: its reports go everywhere;
//   - a feed's words with markup in them are shown as words;
//   - no page-policy violation, nothing left this PC, no error.
//
// A data folder of its own (a COPY of the test map pack, deleted afterwards).
// Every notice, place and address here is made up. Screenshots go to
// tests/artifacts/outbreaks2/.
//
//   cd window && node --test --test-concurrency=1 ../tests/window/outbreaks2.test.mjs

import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  freePort, goTo, launchBrowser, mapSettled, openPage, shot, sleep, slidesSettled, startTestEngine, stopEngine, TEST_HOME,
} from "./harness.mjs";

const FOLDER = "outbreaks2";
const VIEWPORT = { width: 1366, height: 768 };
const SWITCH = '#toolbar-left [data-layer="hazards"]';
const CDC = (own) => `h:fake-outbreaks:${own}`;
const UK = (own) => `h:fake-thp:${own}`;
const WHO = (own) => `h:fake-who:${own}`;
const GREECE = CDC("example-fever-greece.GR");
const UK_GREECE = UK("example-fever-in-greece");
const WHO_GREECE = WHO("2026-don901");
const CITE = "https://hazards.example/emergencies/disease-outbreak-news/item/2026-DON901";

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
const engineState = () => page.evaluate(async () => (await (await fetch("/api/state")).json()));
const notices = () => page.evaluate(() => window.__maats.bus.latest("hazards")?.outbreaks ?? []);
const symbols = async () => (await probe("hazards")).filter((hazard) => hazard.kind === "outbreak");
const rows = () => page.$$eval("#outbreaks-list .outbreak-row", (all) => all.map((row) => ({
  id: row.dataset.id, agency: row.dataset.agency, also: row.dataset.also ?? "", placed: row.dataset.placed,
  level: row.querySelector(".outbreak-chip").dataset.level, chip: row.querySelector(".outbreak-chip").textContent,
  name: row.querySelector(".outbreak-row-agency").textContent, title: row.querySelector(".outbreak-row-title").textContent,
  alsoWords: row.querySelector(".outbreak-row-also")?.textContent ?? null,
})));
const pointerAway = () => page.mouse.move(30, 700);
const lines = (selector) => page.$$eval(selector, (all) => all.map((one) => one.textContent.replace(/\s+/g, " ").trim()));

async function until(happened, complaint, ms = 15000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, typeof complaint === "function" ? await complaint() : complaint);
    await sleep(50);
  }
}

async function hazardsOn(count) {
  if ((await attr(SWITCH, "aria-pressed")) !== "true") {
    await pointerAway();
    await page.keyboard.press("z");
  }
  await until(async () => (await notices()).length === count, async () => `not ${count} notices: ${(await notices()).length}`);
}

async function openList() {
  if ((await attr("#details", "data-form")) !== "outbreaks" || (await hidden("#outbreaks-list"))) {
    await page.click("#outbreaks-open");
  }
  await until(async () => (await attr("#details", "data-form")) === "outbreaks" && !(await hidden("#outbreaks-list")),
    "the Outbreaks list did not open");
}

async function openSettingsHazards() {
  if ((await hidden("#settings-panel")) || (await attr("#settings-tab-hazards", "aria-selected")) !== "true") {
    if (await hidden("#settings-panel")) await page.click("#settings-open");
    await page.click("#settings-tab-hazards");
  }
  await page.waitForSelector('#settings-hazards-list li[data-source="fake-who"]');
}

async function closeSettings() {
  if (!(await hidden("#settings-panel"))) await page.click("#settings-close");
}

/** Flips a hazard source's switch in Settings, Hazards. */
async function flip(id) {
  await openSettingsHazards();
  await page.click(`#settings-hazards-list li[data-source="${id}"] [role=switch]`);
}

/** The card of a row of the list (the row's notice, at its first country). */
async function cardOf(id, title) {
  await openList();
  await page.click(`#outbreaks-list [data-id="${id}"]`);
  await until(async () => (await text("#hazard-title")) === title, `the card of ${id} did not open`);
}

/** Opens a country's card from the bus (as a click on it would). */
async function countryCard(key, name) {
  await page.evaluate(([key, name]) => window.__maats.bus.emit("country:select", { key, cc: key, name }), [key, name]);
  await until(async () => (await attr("#details", "data-form")) === "country", `${name}'s card did not open`);
  await until(async () => (await text("#country-title")) !== "", `${name}'s card did not show`);
}

const countryLines = () => page.$$eval("#country-outbreaks > li", (all) => all.map((one) => ({
  symbol: one.dataset.symbol, level: one.dataset.level,
  disease: one.querySelector(".country-outbreak-disease")?.textContent ?? "",
  words: one.querySelector(".country-outbreak-words")?.textContent ?? "",
  also: one.querySelector(".country-outbreak-also")?.textContent.replace(/\s+/g, " ").trim() ?? null,
})));

function nothingLeftThisPc() {
  assert.deepEqual(external, [], "the page asked for something outside this machine");
}

// ---------------------------------------------------------------- the tests

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  home = mkdtempSync(join(tmpdir(), "maats-outbreaks2-"));
  cpSync(join(TEST_HOME, "packs"), join(home, "packs"), { recursive: true });
  // The Countries switch on, for the countries' cards (the made-up outlines of engine/data/fake_countries.json).
  writeFileSync(join(home, "settings.json"), JSON.stringify({ countries: true }), "utf-8");
  port = await freePort();
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  ({ page, external, errors } = await openPage(browser, port, VIEWPORT, prepare));
  await goTo(page, 20, 40, 2.5);
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  if (home) rmSync(home, { recursive: true, force: true });
});

test("a: Settings: the made-up WHO news off at the start with its note, the made-up UK reports on", async () => {
  const state = await engineState();
  assert.deepEqual(state.settings.hazards_opt_in, []);
  const who = state.sources.find((source) => source.id === "fake-who");
  assert.equal(who.opt_in, true);
  assert.equal(who.enabled, false);
  assert.equal(state.sources.find((source) => source.id === "fake-thp").enabled, true);
  await openSettingsHazards();
  const whoRow = '#settings-hazards-list li[data-source="fake-who"]';
  const ukRow = '#settings-hazards-list li[data-source="fake-thp"]';
  assert.equal(await attr(whoRow, "data-opt-in"), "true");
  assert.equal(await attr(`${whoRow} [role=switch]`, "aria-checked"), "false");
  assert.match(await text(whoRow), /Test outbreak news \(WHO shape\)/);
  assert.match(await text(whoRow), /Off at start\. WHO allows extracts of its pages for research or private study only/);
  assert.equal(await attr(`${ukRow} [role=switch]`, "aria-checked"), "true");
  assert.match(await text(ukRow), /Test outbreak reports \(UK shape\)/);
  assert.doesNotMatch(await text(ukRow), /Off at start/);
  await shot(page, FOLDER, "a-settings", page.locator("#settings-panel"));
  await closeSettings();
  await hazardsOn(13);
  assert.ok(!(await notices()).some((notice) => notice.agency === "who"), "the WHO source was asked while off");
  nothingLeftThisPc();
});

test("b: one symbol for Greece, the CDC's red plate standing for the UK's report; the UK's own report a grey plate", async () => {
  const held = await symbols();
  const greece = held.filter((hazard) => hazard.id.endsWith(".GR"));
  assert.deepEqual(greece.map((hazard) => [hazard.id, hazard.agency, hazard.level, hazard.also]),
    [[GREECE, "cdc", 4, [UK_GREECE]]]);
  const norway = held.find((hazard) => hazard.id === CDC("made-up-pox-europe.NO"));
  assert.deepEqual(norway.also, [UK("made-up-pox-in-norway")]);
  const netherlands = held.find((hazard) => hazard.id.endsWith(".NL"));
  assert.equal(netherlands.agency, "uk-thp");
  assert.equal(netherlands.level, null);
  assert.deepEqual(netherlands.also, []);
  // The UK report that is too old, and the place not on the map, never make a symbol.
  assert.ok(!held.some((hazard) => hazard.agency === "uk-thp" && !hazard.id.endsWith(".NL")), JSON.stringify(held.map((h) => h.id)));
  // Greece's plate in the CDC's level 4 colour; the Netherlands' grey.
  const where = greece[0];
  await goTo(page, where.lon, where.lat, 5);
  await pointerAway();
  await mapSettled(page);
  const spot = await spotOf(GREECE);
  assert.ok(spot, "Greece's symbol is not drawn");
  assert.equal(spot.tone, 4);
  await page.mouse.move(spot.x - 5, spot.y - 5);
  await page.mouse.move(spot.x, spot.y);
  await page.waitForSelector("#hover-card:not([hidden])");
  assert.match(await text("#hover-card"), /Disease outbreak, CDC level 4 \+ 1 more agency/);
  await shot(page, FOLDER, "b-hover-greece");
  await pointerAway();
  await goTo(page, netherlands.lon, netherlands.lat, 5);
  await mapSettled(page);
  const grey = await spotOf(netherlands.id);
  assert.ok(grey, "the Netherlands' symbol is not drawn");
  assert.equal(grey.tone, 0);
  await page.mouse.move(grey.x - 5, grey.y - 5);
  await page.mouse.move(grey.x, grey.y);
  await page.waitForSelector("#hover-card:not([hidden])");
  assert.match(await text("#hover-card"), /Disease outbreak, TravelHealthPro \(UK\) report/);
  assert.doesNotMatch(await text("#hover-card"), /level/i);
  await shot(page, FOLDER, "b-hover-netherlands");
  await pointerAway();
  nothingLeftThisPc();
});

test("c: the list: the UK's reports folded under the row that leads them, each agency's legend and credit, by level", async () => {
  await goTo(page, 20, 30, 1.3);
  await openList();
  const listed = await rows();
  // Eight CDC notices, and the UK's two that lead nothing of the CDC's (the Netherlands, Atlantis).
  assert.equal(listed.filter((row) => row.agency === "cdc").length, 8);
  assert.deepEqual(listed.filter((row) => row.agency === "uk-thp").map((row) => row.id).sort(),
    [UK("example-cough-in-atlantis"), UK("test-rash-in-netherlands")]);
  assert.match(await text("#outbreaks-summary"), /^10 outbreaks from 2 agencies, \d+ on the map$/);
  const greece = listed.find((row) => row.id === CDC("example-fever-greece"));
  assert.equal(greece.also, UK_GREECE);
  assert.equal(greece.alsoWords, "Also reported by TravelHealthPro (UK)");
  assert.equal(greece.name, "CDC");
  assert.equal(greece.title, "Example Fever in parts of Greece");
  assert.equal(listed.find((row) => row.id === CDC("made-up-pox-europe")).also, UK("made-up-pox-in-norway"));
  assert.equal(listed.find((row) => row.id === CDC("sample-flu-fiji")).also, UK("sample-flu-in-fiji"));
  const dutch = listed.find((row) => row.id === UK("test-rash-in-netherlands"));
  assert.equal(dutch.chip, "Report");
  assert.equal(dutch.level, "0");
  assert.equal(dutch.name, "TravelHealthPro (UK)");
  assert.equal(dutch.placed, "true");
  assert.equal(dutch.alsoWords, null);
  const legend = await lines("#outbreaks-legend li");
  assert.equal(legend[0], "Level 4 CDC: Avoid All Travel");
  assert.equal(legend.at(-1), "Report TravelHealthPro (UK) gives no levels: its reports are grey.");
  const credit = await text("#outbreaks-credit");
  assert.match(credit, /^Sources: /);
  assert.match(credit, /Made-up outbreaks/);
  assert.match(credit, /Made-up reports/);
  assert.doesNotMatch(await text("#outbreaks-form"), /severe|serious|minor|cases:|deaths:|death rate/i);
  await shot(page, FOLDER, "c-list", page.locator("#details"));
  // By level: the CDC's levels first, highest first; then the reports that have none.
  await page.click("#outbreaks-sort-level");
  await until(async () => (await rows())[0]?.id === CDC("example-fever-greece"), "not by level");
  const byLevel = await rows();
  const firstReport = byLevel.findIndex((row) => row.agency !== "cdc");
  assert.equal(firstReport, 8);
  assert.ok(byLevel.slice(firstReport).every((row) => row.level === "0"), JSON.stringify(byLevel));
  const levels = byLevel.slice(0, 8).map((row) => Number(row.level));
  assert.deepEqual(levels, [...levels].sort((a, b) => b - a));
  await shot(page, FOLDER, "c-by-level", page.locator("#details"));
  await page.click("#outbreaks-sort-newest");
  await until(async () => (await engineState()).settings.outbreak_sort === "newest", "Newest was not saved");
  nothingLeftThisPc();
});

test("d: Greece's card lists the UK's report under Also reported by, with a button for the UK's own page", async () => {
  await cardOf(CDC("example-fever-greece"), "Example Fever in parts of Greece");
  assert.equal(await text("#hazard-kind"), "Disease outbreak, CDC level 4");
  assert.ok(!(await hidden("#hazard-also")), "no Also reported by");
  const facts = await text("#hazard-also-facts");
  assert.match(facts, /TravelHealthPro \(UK\)/);
  assert.doesNotMatch(facts, /level \d/i, "a level was made up for the UK");
  assert.deepEqual(await lines("#hazard-also-pages button"), ["Open TravelHealthPro (UK)'s page"]);
  await shot(page, FOLDER, "d-card-greece", page.locator("#details"));
  await page.click(`#hazard-also-pages [data-id="${UK_GREECE}"]`);
  await until(async () => asked.open.at(-1)?.hazard === UK_GREECE, "the UK's page was not asked for");
  await until(async () => (await text("#hazard-notice")) === "Opened in your browser.", "the UK's page was not opened");
  // The CDC's own page, from the card's own button, as before.
  await page.click("#hazard-open");
  await until(async () => asked.open.at(-1)?.hazard === GREECE, "the CDC's page was not asked for");
  // The grey report alone: no Also reported by, no level.
  await cardOf(UK("test-rash-in-netherlands"), "Test Rash in Netherlands");
  assert.equal(await text("#hazard-kind"), "Disease outbreak, TravelHealthPro (UK) report");
  assert.ok(await hidden("#hazard-also"));
  assert.equal(await attr("#hazard-sign", "data-level"), "0");
  assert.equal(await text("#hazard-open-text"), "Open TravelHealthPro (UK)'s page");
  await shot(page, FOLDER, "d-card-netherlands", page.locator("#details"));
  nothingLeftThisPc();
});

test("e: the made-up WHO news switched on: its report joins Greece's, with the address it cites and its use", async () => {
  await flip("fake-who");
  await until(async () => JSON.stringify((await engineState()).settings.hazards_opt_in) === '["fake-who"]',
    "the WHO switch was not saved");
  assert.ok(!(await engineState()).settings.hazards_off.includes("fake-who"));
  await until(async () => (await notices()).length === 18, async () => `not 18 notices: ${(await notices()).length}`);
  await closeSettings();
  const greece = (await symbols()).find((hazard) => hazard.id === GREECE);
  assert.deepEqual(greece.also, [UK_GREECE, WHO_GREECE]);
  assert.ok(!(await notices()).some((notice) => notice.id === WHO("2026-don900")), "the older WHO report was not folded");
  await cardOf(CDC("example-fever-greece"), "Example Fever in parts of Greece");
  await until(async () => (await lines("#hazard-also-pages button")).length === 2, "WHO's page button did not come");
  const facts = await text("#hazard-also-facts");
  assert.match(facts, /TravelHealthPro \(UK\).*WHO/);
  assert.ok(facts.includes(`WHO, ${CITE}`), facts);
  assert.match(facts, /Extract for private study, from WHO's Disease Outbreak News/);
  assert.deepEqual(await lines("#hazard-also-pages button"), ["Open TravelHealthPro (UK)'s page", "Open WHO's page"]);
  // The card credits every agency whose words are on it, the lead's first.
  assert.equal(await text("#hazard-credit"), "Sources: Made-up outbreaks; Made-up reports; Made-up outbreak news");
  await shot(page, FOLDER, "e-card-greece-who", page.locator("#details"));
  await page.click(`#hazard-also-pages [data-id="${WHO_GREECE}"]`);
  await until(async () => asked.open.at(-1)?.hazard === WHO_GREECE, "WHO's page was not asked for");
  // The list: the legend and the credits of the three; WHO's worldwide news in the list only.
  await openList();
  assert.equal((await lines("#outbreaks-legend li")).at(-1),
    "Report TravelHealthPro (UK) and WHO give no levels: their reports are grey.");
  // In the agencies' order (CDC, the UK, WHO), whatever order the notices came in.
  assert.equal(await text("#outbreaks-credit"),
    "Sources: Made-up outbreaks; Made-up reports; Made-up outbreak news (extracts for private study)");
  const world = (await rows()).find((row) => row.id === WHO("2026-don903"));
  assert.equal(world.placed, "false");
  assert.equal(world.name, "WHO");
  assert.equal((await rows()).find((row) => row.id === CDC("example-fever-greece")).alsoWords,
    "Also reported by TravelHealthPro (UK), WHO");
  // WHO's terms: its article's address goes with its words, on the row it is folded under and on its own rows.
  assert.equal(await text(`#outbreaks-list [data-id="${CDC("example-fever-greece")}"] .outbreak-row-cite`), `Source: WHO, ${CITE}`);
  assert.equal(await text(`#outbreaks-list [data-id="${WHO("2026-don903")}"] .outbreak-row-cite`),
    "Source: WHO, https://hazards.example/emergencies/disease-outbreak-news/item/2026-DON903");
  assert.equal(await page.$(`#outbreaks-list [data-id="${UK("test-rash-in-netherlands")}"] .outbreak-row-cite`), null);
  // A yearly report is no outbreak: left out.
  assert.ok(!(await notices()).some((notice) => notice.id === WHO("2026-don906")), "the yearly report was shown");
  await shot(page, FOLDER, "e-list-three", page.locator("#details"));
  nothingLeftThisPc();
});

test("f: a country's card: its Disease outbreaks, the notices that only name it, Turn on Hazards", async () => {
  await countryCard("GR", "Greece");
  await until(async () => (await countryLines()).length === 1, "Greece's card has no outbreak line");
  const [line] = await countryLines();
  assert.equal(line.symbol, GREECE);
  assert.equal(line.level, "4");
  assert.equal(line.disease, "Example Fever");
  assert.match(line.words, /^CDC, level 4: Avoid All Travel, \d{1,2} [A-Z][a-z]{2} \d{4}$/);
  assert.match(line.also, /^Also reported by: TravelHealthPro \(UK\), \d{1,2} [A-Z][a-z]{2} \d{4}; WHO, /);
  assert.equal(await text("#country-outbreaks .country-outbreak-cite"), `Source: WHO, ${CITE}`);
  assert.match(await text("#country-outbreaks-note"), /each agency's own words/);
  await page.locator("#country-outbreaks").scrollIntoViewIfNeeded();
  await shot(page, FOLDER, "f-country-greece", page.locator("#details"));
  // "Open page": the lead's page, through the engine.
  await page.click(`#country-outbreaks .country-outbreak-page[data-id="${CDC("example-fever-greece")}"]`);
  await until(async () => asked.open.at(-1)?.hazard === CDC("example-fever-greece"), "the lead's page was not asked for");
  // Finland: the CDC's Made-up Pox on the map there, and the worldwide notice that names it.
  await countryCard("FI", "Finland");
  await until(async () => (await text("#country-outbreaks-named")).startsWith("Also named in: Global Example Disease (CDC, level 1)"),
    async () => `Finland's card says: ${await text("#country-outbreaks-named")}`);
  assert.deepEqual((await countryLines()).map((one) => one.symbol), [CDC("made-up-pox-europe.FI")]);
  await shot(page, FOLDER, "f-country-finland", page.locator("#details"));
  // "Show": the card of the symbol, the map there.
  await page.click(`#country-outbreaks .country-outbreak-show[data-id="${CDC("made-up-pox-europe.FI")}"]`);
  await until(async () => (await text("#hazard-title")) === "Made-up Pox in Finland, Norway, and Czechia",
    "Show did not open the symbol's card");
  // Hazards off: the card says so, and its button turns Hazards on again.
  await countryCard("GR", "Greece");
  await pointerAway();
  await page.keyboard.press("z");
  await until(async () => (await text("#country-outbreaks-words")) === "Hazards is off.", "the card did not say Hazards is off");
  assert.ok(!(await hidden("#country-outbreaks-on")));
  assert.ok(await hidden("#country-outbreaks"));
  await shot(page, FOLDER, "f-country-off", page.locator("#details"));
  await page.click("#country-outbreaks-on");
  await until(async () => (await attr(SWITCH, "aria-pressed")) === "true", "Turn on Hazards did not turn it on");
  await until(async () => (await countryLines()).length === 1, "Greece's outbreak did not come back");
  assert.ok(await hidden("#country-outbreaks-on"));
  await page.click("#country-close");
  nothingLeftThisPc();
});

test("g: the made-up UK reports switched off: they go from the map, the list and the cards", async () => {
  await flip("fake-thp");
  await until(async () => (await engineState()).settings.hazards_off.includes("fake-thp"), "the UK switch was not saved");
  await until(async () => !(await notices()).some((notice) => notice.agency === "uk-thp"), "the UK's reports stayed");
  await closeSettings();
  const held = await symbols();
  assert.ok(!held.some((hazard) => hazard.agency === "uk-thp"), "a UK symbol stayed");
  assert.deepEqual(held.find((hazard) => hazard.id === GREECE).also, [WHO_GREECE]);
  assert.deepEqual(held.find((hazard) => hazard.id === CDC("made-up-pox-europe.NO")).also, []);
  await openList();
  assert.ok(!(await rows()).some((row) => row.agency === "uk-thp" || row.also.includes("fake-thp")));
  assert.equal((await lines("#outbreaks-legend li")).at(-1), "Report WHO gives no levels: its reports are grey.");
  await cardOf(CDC("example-fever-greece"), "Example Fever in parts of Greece");
  assert.deepEqual(await lines("#hazard-also-pages button"), ["Open WHO's page"]);
  await flip("fake-thp");
  await until(async () => (await notices()).length === 18, "the UK's reports did not come back");
  await closeSettings();
  nothingLeftThisPc();
});

test("h: a feed's words with markup in them are shown as words, in the list, the card and the country's card", async () => {
  const brief = await page.evaluate(() => window.__maats.bus.latest("hazards"));
  const marked = "<b>Bold</b> <img src=x onerror=alert(1)> fever";
  await page.evaluate(([brief, marked, ids]) => window.__maats.bus.emit("hazards", { ...brief, outbreaks: brief.outbreaks.map(
    (notice) => (ids.includes(notice.id) ? { ...notice, title: marked, disease: marked, summary: marked } : notice)) }),
  [brief, marked, [CDC("example-fever-greece"), UK_GREECE]]);
  await openList();
  await until(async () => (await rows()).some((row) => row.title === marked), "the words were not shown in the list");
  await cardOf(CDC("example-fever-greece"), marked);
  assert.match(await text("#hazard-also-facts"), /<b>Bold<\/b>/);
  await countryCard("GR", "Greece");
  await until(async () => (await countryLines())[0]?.disease === marked, "the words were not shown on the country's card");
  assert.equal(await page.locator("#outbreaks-list b, #outbreaks-list img, #hazard-also b, #hazard-also img, "
    + "#country-outbreaks b, #country-outbreaks img").count(), 0, "markup was made into elements");
  await page.evaluate((brief) => window.__maats.bus.emit("hazards", brief), brief);
  await page.click("#country-close");
  nothingLeftThisPc();
});

test("i: no page-policy violation, nothing left this PC, and the page reported no error", async () => {
  await mapSettled(page);
  assert.deepEqual(await page.evaluate(() => window.__policy), []);
  assert.deepEqual(errors.filter((error) => /Content Security Policy|Refused to/i.test(error)), []);
  assert.deepEqual(external, []);
  assert.deepEqual(errors.filter((error) => !/^404 for .*\/api\/photo/.test(error)), []);
});
