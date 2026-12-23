// Busiest places in the news (docs/ARCHITECTURE.md, "Busiest places in the news"): the real page in
// headless Edge against the real engine with --source fake, whose made-up news names made-up countries of
// the made-up outlines and made-up waters of the built-in list.
//
//   - the switch "Newest / Busiest places" in the News tab; the list of the busiest places in the
//     engine's order, with counts, the colour of each place's most serious story, its newest headline
//     and its age; ten shown and "More places" for the rest;
//   - a place chosen: its news in the list (with why) and its circles on the map, the map goes there and
//     shows its name; "Back to busiest places" returns with the keyboard on that place;
//   - the topics: unticking one counts again; a story arriving now moves a place to the top by itself;
//   - the layer off and on: the list starts on Newest again; the keyboard alone does it all;
//   - no page-policy violation, nothing left this PC, no error.
//
// The map's rings ("Busy places on the map") ask the same route on their own: switched off here, so that every ask
// counted is the view's (tests/window/busymap.test.mjs tests the rings).
//
// A data folder of its own (a COPY of the test map pack, deleted afterwards). Every headline and place
// here is made up. Screenshots go to tests/artifacts/busiest/.
//
//   cd window && node --test --test-concurrency=1 --test-timeout=600000 ../tests/window/busiest.test.mjs

import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  freePort, goTo, launchBrowser, openPage, shot, sleep, slidesSettled, startTestEngine, stopEngine, TEST_HOME,
} from "./harness.mjs";

const FOLDER = "busiest";
const VIEWPORT = { width: 1366, height: 768 };
const NEWS = '#toolbar-left [data-layer="news"]';
const E = (n) => `n:fake-press:0000000000e${n}`;
/** The made-up view with every topic ticked: key, name shown, count, colour (the most serious story). */
const VIEW = [
  ["GR", "Greece", "3 stories", "2"],
  ["FR", "France", "2 stories", "2"],
  ["NL", "Netherlands", "2 stories", "1"],
  ["NO", "Norway", "2 stories", "0"],
  ["w:south-china-sea", "South China Sea", "1 story", "3"],
  ["w:bay-of-biscay", "Bay of Biscay", "1 story", "2"],
  ["w:kiel-canal", "Kiel Canal", "1 story", "2"],
  ["w:sea-off-malta-approximate-area", "Sea off Malta", "1 story", "2"],
  ["w:singapore-strait", "Singapore Strait", "1 story", "1"],
  ["FI", "Finland", "1 story", "1"],
  ["w:rhine", "Rhine", "1 story", "1"],
  ["ZA", "South Africa", "1 story", "0"],
];

let port, home, engine, browser, page, external, errors;
/** The addresses of the engine's busiest routes the page asked, in order. */
const asked = [];

async function prepare(p) {
  await p.addInitScript(() => {
    window.__policy = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      window.__policy.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
  });
  p.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/news/busiest")) asked.push(decodeURIComponent(path));
  });
}

// ---------------------------------------------------------------- helpers

const text = async (selector) => ((await page.textContent(selector)) ?? "").replace(/\s+/g, " ").trim();
const attr = (selector, name) => page.getAttribute(selector, name);
const hidden = async (selector) => { await slidesSettled(page); return page.isHidden(selector); };
const engineState = () => page.evaluate(async () => (await (await fetch("/api/state")).json()));
const pointerAway = () => page.mouse.move(30, 700);
const places = () => page.$$eval("#newspanel-busiest-list .busy-row", (rows) => rows.map((row) => [
  row.dataset.place, row.querySelector(".busy-name").textContent, row.querySelector(".busy-count").textContent,
  row.dataset.severity]));
const keys = async () => (await places()).map(([key]) => key);
const rowIds = () => page.$$eval("#newspanel-list .news-row", (rows) => rows.map((row) => row.dataset.news));
const areaProbe = () => page.evaluate(() => window.__maats.news.area());
const focusedPlace = () => page.evaluate(() => document.activeElement?.dataset?.place ?? null);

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

async function showsView(expected, ms = 15000) {
  await until(async () => JSON.stringify(await keys()) === JSON.stringify(expected),
    async () => `the busiest places are ${JSON.stringify(await keys())}, not ${JSON.stringify(expected)}`, ms);
}

async function busiestView() {
  if ((await attr("#newspanel-view-busiest", "aria-pressed")) !== "true") await page.click("#newspanel-view-busiest");
  await until(async () => !(await hidden("#newspanel-busiest")), "the busiest places did not show");
}

// ---------------------------------------------------------------- the tests

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  home = mkdtempSync(join(tmpdir(), "maats-busiest-"));
  cpSync(join(TEST_HOME, "packs"), join(home, "packs"), { recursive: true });
  port = await freePort();
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  ({ page, external, errors } = await openPage(browser, port, VIEWPORT, prepare));
  await page.evaluate(() => window.__maats.bus.emit("settings:set", { busy_on_map: false }));
  await until(async () => (await engineState()).settings.busy_on_map === false, "the rings were not switched off");
  await goTo(page, 10, 25, 1.6);
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  if (home) rmSync(home, { recursive: true, force: true });
});

test("a: the News tab starts on Newest; nothing is counted before Busiest places is chosen", async () => {
  await newsLayer(true);
  await until(async () => (await attr("#tab-news", "aria-selected")) === "true", "the News tab is not in front");
  assert.equal(await attr("#newspanel-view-newest", "aria-pressed"), "true");
  assert.equal(await attr("#newspanel-view-busiest", "aria-pressed"), "false");
  assert.equal(await attr("#newspanel-views", "aria-label"), "What the News list shows");
  assert.equal(await hidden("#newspanel-busiest"), true);
  assert.equal(await hidden("#newspanel-onmap"), false);
  await until(async () => (await rowIds()).length === 32, async () => `the newest list shows ${(await rowIds()).length} rows`);
  assert.equal(asked.length, 0, "the page asked for the busiest places unasked");
});

test("b: Busiest places: the engine's order, counts, colours, the newest headline, ten and More", async () => {
  await busiestView();
  assert.equal(await attr("#newspanel-view-busiest", "aria-pressed"), "true");
  assert.equal(await attr("#newspanel-view-newest", "aria-pressed"), "false");
  await showsView(VIEW.slice(0, 10).map(([key]) => key));
  assert.deepEqual(await places(), VIEW.slice(0, 10));
  assert.equal(await text("#newspanel-busiest-head"), "Busiest places, last 24 hours");
  assert.match(await text("#newspanel-busiest-note"), /A story told by several publishers counts once/);
  // The newest list, its "Most serious on the map" and "On the map only" do not apply here; the topics do.
  assert.equal(await hidden("#newspanel-list"), true);
  assert.equal(await hidden("#newspanel-empty"), true);
  assert.equal(await hidden("#newspanel-onmap"), true);
  assert.equal(await hidden("#newspanel-topics-open"), false);
  assert.equal(await hidden("#newspanel-alerts"), false);
  // Greece: its newest headline and its age (kept current by the panel's age timer).
  const greece = '#newspanel-busiest-list [data-place="GR"]';
  assert.equal(await text(`${greece} .busy-headline`), "Greece: ferry crews strike for a second day, island sailings cancelled");
  assert.equal(await text(`${greece} .news-age`), "9 h");
  assert.equal(await attr(greece, "aria-label"), "Greece: 3 stories in the last 24 hours (3 from the press), "
    + "most serious a warning. Newest: Greece: ferry crews strike for a second day, island sailings cancelled, 9 h ago.");
  // The colours are the news colours of notice, warning and severe; nothing for information.
  const dots = await page.$$eval("#newspanel-busiest-list .busy-row", (rows) => rows.map((row) =>
    [row.dataset.severity, getComputedStyle(row.querySelector(".busy-dot")).backgroundColor]));
  const colours = await page.evaluate(() => ["--news-1", "--news-2", "--news-3"].map((name) => {
    const probe = document.createElement("span");
    probe.style.color = `var(${name})`;
    document.body.append(probe);
    const colour = getComputedStyle(probe).color;
    probe.remove();
    return colour;
  }));
  for (const [severity, colour] of dots) {
    if (severity === "0") assert.equal(colour, "rgba(0, 0, 0, 0)");
    else assert.equal(colour, colours[Number(severity) - 1], `severity ${severity}`);
  }
  assert.doesNotMatch(await text("#newspanel-busiest"), /HIGH|ELEVATED/);
  assert.equal(await text("#newspanel-busiest-more"), "More places (2)");
  assert.equal(await text("#newspanel-busiest-foot"), "From 21 stories of the last 24 hours; 7 name no country or named sea.");
  // No address anywhere on the page.
  assert.ok(!/https?:\/\//.test(await page.textContent("#newspanel")), "an address is on the page");
  assert.deepEqual(asked, ["/api/news/busiest"]);
  await shot(page, FOLDER, "b-busiest-1366");
  await page.setViewportSize({ width: 1920, height: 1080 });
  await sleep(300);
  await shot(page, FOLDER, "b-busiest-1920");
  await page.setViewportSize(VIEWPORT);
  // "More places": the rest, with the keyboard on the first of them.
  await page.click("#newspanel-busiest-more");
  await showsView(VIEW.map(([key]) => key));
  assert.equal(await hidden("#newspanel-busiest-more"), true);
  assert.equal(await focusedPlace(), "w:rhine");
});

test("c: a place chosen: its news with why, its circles, and the map goes there with its name", async () => {
  await page.click('#newspanel-busiest-list [data-place="GR"]');
  await until(async () => !(await hidden("#newspanel-area")), "the place's news did not come");
  await until(async () => JSON.stringify(await rowIds()) === JSON.stringify([E(1), E(2), E(3)]),
    async () => `the place's list shows ${JSON.stringify(await rowIds())}`);
  assert.ok(asked.includes("/api/news/busiest/GR"));
  assert.equal(await text("#newspanel-title"), "News for Greece");
  assert.equal(await text("#newspanel-area-count"), "3 stories for Greece in the last 24 hours");
  assert.match(await text("#newspanel-area-words"), /that name Greece or lie in it/);
  assert.equal(await text("#newspanel-area-back"), "Back to busiest places");
  assert.deepEqual(await page.$$eval("#newspanel-list .news-why", (all) => all.map((one) => one.textContent)),
    ["Names Greece", "Names Greece", "Names Greece"]);
  assert.equal(await hidden("#newspanel-busiest"), true);
  assert.equal(await hidden("#newspanel-views"), true);
  // The map: the place's circles instead of the usual ones, and the place's name where it flew.
  assert.deepEqual(await areaProbe(), { active: true, pins: 3 });
  await until(async () => (await page.evaluate(() => window.__maats.places.shown()))?.label === "Greece",
    "the map does not show the place's name");
  const shown = await page.evaluate(() => window.__maats.places.shown());
  assert.deepEqual([shown.lat, shown.lon, shown.bbox], [39.5, 22, [19.4, 37.9, 26.5, 41.7]]);
  await sleep(1800);
  await shot(page, FOLDER, "c-greece");
  // The Netherlands: one story lies in it, one names it.
  await page.click("#newspanel-area-back");
  await until(async () => !(await hidden("#newspanel-busiest")), "the busiest places did not come back");
  await page.click('#newspanel-busiest-list [data-place="NL"]');
  await until(async () => (await text("#newspanel-title")) === "News for the Netherlands",
    "the Netherlands' news did not come");
  assert.deepEqual(await page.$$eval("#newspanel-list .news-why", (all) => all.map((one) => one.textContent)),
    ["Lies in the Netherlands", "Names the Netherlands"]);
  // An item opened from it: its way back says where it leads.
  await page.click(`#newspanel-list [data-news="${E(6)}"]`);
  await until(async () => !(await hidden("#newspanel-item")), "the item did not open");
  assert.equal(await text("#newsitem-back span"), "Back to news for the Netherlands");
  await page.click("#newsitem-back");
  await until(async () => (await hidden("#newspanel-item")) && (await text("#newspanel-title")) === "News for the Netherlands",
    "the way back did not lead to the Netherlands' news");
});

test("d: the way back: the busiest places again, the keyboard on the place's row", async () => {
  await page.focus("#newspanel-area-back");
  await page.keyboard.press("Enter");
  await until(async () => !(await hidden("#newspanel-busiest")), "the busiest places did not come back");
  assert.equal(await hidden("#newspanel-area"), true);
  assert.equal(await text("#newspanel-title"), "What affects cargo");
  assert.deepEqual(await areaProbe(), { active: false, pins: 0 });
  assert.equal(await focusedPlace(), "NL");
  assert.equal(await attr("#newspanel-view-busiest", "aria-pressed"), "true");
  // The place's name goes from the map with its news (the map stays where it is).
  await until(async () => (await page.evaluate(() => window.__maats.places.shown())) === null,
    "the place's name is still on the map");
});

test("e: the topics count again: weather unticked, then ticked again", async () => {
  await page.click("#newspanel-topics-open");
  await page.click('#newspanel-filters input[data-tag="weather"]');
  // The storm in the South China Sea, Finland's ice and the Netherlands' low water are weather only.
  await showsView(["GR", "FR", "NO", "w:bay-of-biscay", "w:kiel-canal", "w:sea-off-malta-approximate-area", "NL",
    "w:singapore-strait", "ZA"]);
  assert.equal(await text('#newspanel-busiest-list [data-place="NL"] .busy-count'), "1 story");
  assert.equal(await hidden("#newspanel-busiest-more"), true);
  await shot(page, FOLDER, "e-no-weather");
  await page.click('#newspanel-filters input[data-tag="weather"]');
  // ("More places" was pressed in b: every place stays shown until the view is left.)
  await showsView(VIEW.map(([key]) => key));
  await page.click("#newspanel-topics-open");
});

test("f: a story arriving now moves its place up by itself", async () => {
  const answer = await page.evaluate(async () => (await fetch("/api/test/news", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ add: ["serious"] }),
  })).json());
  assert.equal(answer.ids.length, 1);
  // Antwerp lies in the made-up Netherlands: as many stories as Greece, a warning too, and newer.
  await until(async () => (await keys())[0] === "NL", async () => `the first place is ${(await keys())[0]}`, 8000);
  assert.deepEqual((await places())[0], ["NL", "Netherlands", "3 stories", "2"]);
  assert.equal(await text('#newspanel-busiest-list [data-place="NL"] .news-age'), "now");
  assert.equal((await keys())[1], "GR");
});

test("g: the keyboard alone: a place, its news, back, and Esc", async () => {
  await page.focus('#newspanel-busiest-list [data-place="GR"]');
  await page.keyboard.press("Enter");
  await until(async () => (await text("#newspanel-title")) === "News for Greece", "Enter did not open Greece's news");
  // Tab goes on into the place's list; Shift+Tab back to the way back.
  await page.focus("#newspanel-area-back");
  await page.keyboard.press("Enter");
  await until(async () => (await focusedPlace()) === "GR", "the keyboard is not on Greece's row");
  await page.keyboard.press("Tab");
  assert.notEqual(await focusedPlace(), "GR");
  await page.keyboard.press("Shift+Tab");
  assert.equal(await focusedPlace(), "GR");
  // Esc from the list closes the news side, as from the newest news.
  await page.keyboard.press("Escape");
  await until(async () => (await attr("#tab-news", "aria-selected")) !== "true" || (await hidden("#newspanel")),
    "Esc did not close the news side");
});

test("h: the layer off and on: back on Newest; nothing left the PC, no error", async () => {
  await newsLayer(false);
  await newsLayer(true);
  await until(async () => (await attr("#tab-news", "aria-selected")) === "true", "the News tab is not in front");
  assert.equal(await attr("#newspanel-view-newest", "aria-pressed"), "true");
  assert.equal(await hidden("#newspanel-busiest"), true);
  await until(async () => (await rowIds()).length === 33, async () => `the newest list shows ${(await rowIds()).length} rows`);
  assert.deepEqual(await page.evaluate(() => window.__policy), []);
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
});
