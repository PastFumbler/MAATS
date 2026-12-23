// The Settings panel in the window (docs/ARCHITECTURE.md, "Settings panel"):
// the real page in headless Edge against the real engine with --source fake,
// in a scratch data folder of its own (a copy of the test map pack), so that
// the keys.json and settings.json the engine writes land nowhere else. The
// folder is deleted at the end.
//
// Every key here is MADE UP. With --source fake the engine contacts no
// service: its made-up tester accepts a key containing "accept", gives no
// answer to one containing "silent", and refuses any other. No key box is
// ever photographed with text in it.
//
// The panel's routes are the engine's own: nothing of them is played by the
// test. Only POST /api/open with {"folder": ...} or {"link": ...} is answered
// by the test (204) and not passed to the engine, because the engine would
// open a real Explorer window or browser tab on this PC; the body the page
// sent is checked. The engine's own handling of those two forms is tested in
// tests/engine/test_settings_panel.py.
//
//   cd window && npm run test:window
//
// Screenshots go to tests/artifacts/settings/.

import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  freePort, launchBrowser, LOOK_KEYS, mapSettled, openPage, shot, sleep, startTestEngine, stopEngine, TEST_HOME, tinyPacks,
} from "./harness.mjs";
import { slidesSettled } from "./harness.mjs";

const FOLDER = "settings";
const VIEWPORT = { width: 1366, height: 768 };
const SILVER = "s:200000001";

// Made-up keys, one per thing to try. None of them is anybody's key.
const WINDY_TESTED = "made-up-accept-windy-key-0001-wxyz";
const OW_REFUSED = "made-up-refused-openwaters-token-0002";
const OW_TOO_SOON = "made-up-silent-openwaters-token-0003";
const OW_SILENT = "made-up-silent-openwaters-token-0004";
const OW_ACCEPTED = "made-up-accept-openwaters-token-0005";
const WINDY_SAVED = "made-up-accept-windy-key-0006-abcd";
const WINDY_SHORT = "accept-short-07";
const MADE_UP = [WINDY_TESTED, OW_REFUSED, OW_TOO_SOON, OW_SILENT, OW_ACCEPTED, WINDY_SAVED, WINDY_SHORT];

let port, origin, home, engine, browser, page, context, external, errors;
/** Every console message of the page, of any kind. */
const consoleLines = [];
/** Every answer of the engine's HTTP routes to the page, as text. */
const answers = [];
/** Websocket messages that held a made-up key (there must be none). */
let keyInMessages = 0;
/** The panel's requests: method, path, whether X-MAATS-Page and the Origin came with them. */
const panelRequests = [];
/** The bodies of POST /api/open the page sent (answered by the test). */
const opened = [];

/** Answers POST /api/open for the data folder and the fixed links (always: nothing opens on this PC). */
async function answerOpen(route, request) {
  const body = JSON.parse(request.postData() || "{}");
  if ("folder" in body || "link" in body) {
    opened.push({ body, page: request.headers()["x-maats-page"] ?? null });
    return route.fulfill({ status: 204 });
  }
  return route.continue();
}

async function prepare(p) {
  p.on("console", (message) => consoleLines.push(message.text()));
  p.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (!/^\/api\/(keys|storage|places)/.test(path)) return;
    panelRequests.push({ method: request.method(), path, page: request.headers()["x-maats-page"] ?? null,
      origin: request.headers().origin ?? null });
  });
  p.on("response", async (response) => {
    if (!new URL(response.url()).pathname.startsWith("/api/")) return;
    try {
      answers.push(await response.text());
    } catch {
      // A body that is gone (the page reloaded): nothing to read.
    }
  });
  p.on("websocket", (socket) => socket.on("framereceived", ({ payload }) => {
    const text = String(payload);
    if (MADE_UP.some((key) => text.includes(key))) keyInMessages++;
  }));
  await p.route((url) => url.pathname === "/api/open", answerOpen);
}

// ---------------------------------------------------------------- helpers

const attr = (selector, name) => page.getAttribute(selector, name);
const visible = async (selector) => { await slidesSettled(page); return page.isVisible(selector); };
const text = async (selector) => ((await page.textContent(selector)) ?? "").replace(/\s+/g, " ").trim();
const isOpen = async () => (await attr("#settings-panel", "data-open")) === "true";
const focused = () => page.evaluate(() => document.activeElement?.id || document.activeElement?.className || null);
const row = (name) => `#settings-key-list li[data-key="${name}"]`;
const state = () => page.evaluate(async () => (await (await fetch("/api/state")).json()));

async function until(happened, complaint, ms = 10000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, typeof complaint === "function" ? await complaint() : complaint);
    await sleep(50);
  }
}

async function setLayer(layer, on) {
  const button = `#toolbar-left [data-layer="${layer}"]`;
  // While Settings is open the toolbar lies under its dim: the layer's key, which works then too.
  const press = async () => {
    if (await isOpen()) await page.keyboard.press((await attr(button, "data-keys")).toLowerCase());
    else await page.click(button);
  };
  if (((await attr(button, "aria-pressed")) === "true") !== on) await press();
  await page.waitForFunction(([button, on]) => document.querySelector(button).getAttribute("aria-pressed") === String(on),
    [button, on]);
}

/** Opens the panel with the gear (if closed) and brings a tab to the front. */
async function openAt(section) {
  if (!(await isOpen())) await page.click("#settings-open");
  await page.waitForSelector("#settings-panel", { state: "visible" });
  if (section) await page.click(`#settings-tab-${section}`);
  await page.waitForSelector(`#settings-${section ?? "display"}`, { state: "visible" });
}

async function closePanel() {
  if (await isOpen()) await page.click("#settings-close");
  await page.waitForSelector("#settings-panel", { state: "hidden" });
}

/** Waits for a key row's line to say something other than the "…ing" of a request on its way. */
async function keySaid(name, complaint) {
  const said = `${row(name)} .key-said`;
  await until(async () => {
    const words = await text(said);
    return words !== "" && !/^(Testing|Saving|Removing|Asking Open Waters first)$/.test(words);
  }, complaint ?? `${name}: the engine never answered`, 15000);
  return text(said);
}

/** No made-up key in the page's DOM, its inputs, its storage, its console, the engine's answers or messages. */
async function noKeyAnywhere() {
  const seen = await page.evaluate(() => ({
    html: document.documentElement.outerHTML,
    // (Text boxes only: a tick box, such as a news topic's, holds the word "on" whatever is ticked, and a
    // slider, such as the weather map card's, always holds a number.)
    values: [...document.querySelectorAll("input:not([type=checkbox]):not([type=range])")].map((input) => input.value),
    stored: JSON.stringify({ ...sessionStorage, ...localStorage }),
  }));
  for (const key of MADE_UP) {
    assert.ok(!seen.html.includes(key), `a made-up key is in the page: ${key.slice(0, 12)}…`);
    assert.ok(!seen.stored.includes(key), "a made-up key is in the page's storage");
    assert.ok(!consoleLines.some((line) => line.includes(key)), "a made-up key went to the console");
    assert.ok(!answers.some((answer) => answer.includes(key)), "an answer of the engine held a made-up key");
  }
  assert.ok(seen.values.every((value) => value === ""), "an input still holds text");
  assert.equal(keyInMessages, 0, "a websocket message held a made-up key");
}

/** The errors the page reported, without the refusals these tests ask for on purpose. */
function unexpectedErrors() {
  return errors.filter((error) => !/^(400|403|409|429) for http:\/\/127\.0\.0\.1:\d+\/api\/(keys|storage|places)/.test(error)
    && !/Failed to load resource: the server responded with a status of (400|403|409|429)/.test(error));
}

// ---------------------------------------------------------------- the tests

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  // A data folder of the tests' own: the map pack is COPIED (never linked), so deleting it touches nothing else.
  home = mkdtempSync(join(tmpdir(), "maats-settings-"));
  cpSync(join(TEST_HOME, "packs"), join(home, "packs"), { recursive: true });
  // The made-up satellite map, so that the Satellite look can be chosen here (tests/helpers/tinypacks.py).
  tinyPacks(join(home, "packs"), "satellite-z10:satellite:10");
  port = await freePort();
  origin = `http://127.0.0.1:${port}/`;
  engine = await startTestEngine(port, home);
  // The panel's routes must be the engine's own (no stand-in is left in this test).
  const probe = await fetch(`${origin}api/keys`, { headers: { Cookie: "maats=test", "X-MAATS-Page": "1" } });
  assert.equal(probe.status, 200, `the engine does not answer GET /api/keys (${probe.status})`);
  browser = await launchBrowser();
  ({ page, context, external, errors } = await openPage(browser, port, VIEWPORT, prepare));
  await page.evaluate(() => window.__maats.map.jumpTo({ center: [10, 50], zoom: 4 }));
  await mapSettled(page);
  errors.length = 0;
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  if (home) rmSync(home, { recursive: true, force: true });
});

test("a: the gear stands at the foot of the right toolbar; it, the comma, Ctrl+comma and the close button open and close the panel", async () => {
  const placed = await page.evaluate(() => {
    const gear = document.getElementById("settings-open");
    const bar = document.getElementById("toolbar-right");
    const later = bar.querySelector(".later").getBoundingClientRect();
    const box = gear.getBoundingClientRect();
    return { last: bar.lastElementChild === gear, below: box.top >= later.bottom - 0.5,
      foot: bar.getBoundingClientRect().bottom - box.bottom, fits: bar.scrollHeight <= bar.clientHeight };
  });
  assert.ok(placed.last, "the gear is not the last thing in the right toolbar");
  assert.ok(placed.below, "the gear is not under the \"4 more later\" line");
  assert.ok(placed.foot < 16, `the gear stands ${placed.foot} px above the toolbar's foot`);
  assert.ok(placed.fits, "the right toolbar no longer fits");
  assert.equal(await text("#settings-open"), "Settings");
  assert.equal(await attr("#settings-open", "aria-controls"), "settings-panel");
  assert.equal(await attr("#settings-open", "aria-keyshortcuts"), ", Control+,");
  assert.equal(await attr("#settings-open", "data-keys"), ",");
  assert.match(await attr("#settings-open", "data-tip"), /your own keys/);
  assert.equal(await attr("#settings-panel", "role"), "dialog");
  assert.equal(await attr("#settings-panel", "aria-modal"), "true");
  assert.equal(await text("#settings-title"), "Settings");
  assert.ok(!(await visible("#settings-panel")));

  // The gear, with the mouse: open, Display in front, the keyboard on the window itself (no box drawn round it,
  // nothing in it chosen). The gear is under the dim now (it cannot be clicked): the comma closes it, and the
  // keyboard goes back to the gear.
  await page.click("#settings-open");
  assert.ok(await visible("#settings-panel"));
  assert.equal(await attr("#settings-open", "aria-expanded"), "true");
  assert.equal(await attr("#settings-tab-display", "aria-selected"), "true");
  assert.equal(await focused(), "settings-panel", "a click did not put the keyboard on the window");
  assert.equal(await page.evaluate(() => document.activeElement.matches(":focus-visible")), false, "a box round the window");
  assert.equal(await page.evaluate(() => {
    const gear = document.getElementById("settings-open").getBoundingClientRect();
    return document.elementFromPoint(gear.left + gear.width / 2, gear.top + gear.height / 2)?.id;
  }), "settings-backdrop", "the gear can be clicked under the window");
  await page.keyboard.press(",");
  assert.ok(!(await visible("#settings-panel")));
  assert.equal(await attr("#settings-open", "aria-expanded"), "false");
  assert.equal(await focused(), "settings-open");
  // Opened and closed with the mouse (the cross): the keyboard back on the gear too.
  await page.click("#settings-open");
  assert.ok(await visible("#settings-panel"));
  await page.click("#settings-close");
  assert.ok(!(await visible("#settings-panel")));
  assert.equal(await focused(), "settings-open", "a mouse close lost the keyboard");
  await page.evaluate(() => document.activeElement?.blur());

  // The comma: open with the keyboard on the tab in front, and closed again, the keyboard back on the gear.
  await page.keyboard.press(",");
  assert.ok(await visible("#settings-panel"));
  assert.equal(await focused(), "settings-tab-display");
  await page.keyboard.press(",");
  assert.ok(!(await visible("#settings-panel")));
  assert.equal(await focused(), "settings-open");

  // Ctrl+comma, the same.
  await page.keyboard.press("Control+Comma");
  assert.ok(await visible("#settings-panel"));
  await page.keyboard.press("Control+Comma");
  assert.ok(!(await visible("#settings-panel")));

  // From a text box Ctrl+comma only opens it: typed in the search box, the panel opens.
  await page.keyboard.press("/");
  await page.keyboard.type("TEST");
  await page.keyboard.press("Control+Comma");
  assert.ok(await visible("#settings-panel"), "Ctrl+, in the search box did not open the panel");
  // And inside the panel, in a key box with text in it, it never closes it (the text stays).
  await page.click("#settings-tab-keys");
  await page.fill("#key-input-windy_webcams", WINDY_TESTED);
  await page.focus("#key-input-windy_webcams");
  await page.keyboard.press("Control+Comma");
  await sleep(150);
  assert.ok(await visible("#settings-panel"), "Ctrl+, in a key box closed the panel");
  assert.equal(await page.inputValue("#key-input-windy_webcams"), WINDY_TESTED);
  // A comma typed there is a comma, not a shortcut.
  await page.keyboard.press(",");
  assert.ok(await visible("#settings-panel"));
  assert.equal(await page.inputValue("#key-input-windy_webcams"), `${WINDY_TESTED},`);

  // Esc: the key box first (emptied, the panel stays), then the panel; the keyboard goes back to the gear.
  await page.keyboard.press("Escape");
  assert.equal(await page.inputValue("#key-input-windy_webcams"), "");
  assert.ok(await visible("#settings-panel"), "Esc in a key box with text closed the panel");
  await page.keyboard.press("Escape");
  assert.ok(!(await visible("#settings-panel")));
  // The tab in front is remembered while the page lives.
  await page.click("#settings-open");
  assert.equal(await attr("#settings-tab-keys", "aria-selected"), "true");
  assert.equal(await page.inputValue("#key-input-windy_webcams"), "", "a key box kept its text over a close");
  // The close button.
  await page.click("#settings-close");
  assert.ok(!(await visible("#settings-panel")));
  // The find list opened above is still open: Esc in the box puts it away.
  for (let i = 0; i < 3 && (await attr("#search", "data-open")) === "true"; i++) {
    await page.focus("#search-input");
    await page.keyboard.press("Escape");
  }
  assert.notEqual(await attr("#search", "data-open"), "true");
  assert.deepEqual(external, []);
});

test("b: the tabs, in their order, with the arrow keys; a click outside closes it; the map does not move under it", async () => {
  await openAt("display");
  assert.deepEqual(await page.$$eval("#settings-tabs [role=tab]", (tabs) => tabs.map((tab) => [tab.textContent.trim(),
    tab.dataset.section, tab.getAttribute("aria-controls")])), [
    ["Display", "display", "settings-display"], ["Ships", "ships", "settings-ships"], ["News", "news", "settings-news"],
    ["Hazards", "hazards", "settings-hazards"], ["Cameras", "cameras", "settings-cameras"], ["Your keys", "keys", "settings-keys"], ["Data", "data", "settings-data"],
    ["About", "about", "settings-about"]]);
  await page.focus("#settings-tab-display");
  await page.keyboard.press("ArrowRight");
  assert.equal(await focused(), "settings-tab-ships");
  assert.ok(await visible("#settings-ships"));
  assert.ok(!(await visible("#settings-display")), "two tabs shown at once");
  await page.keyboard.press("End");
  assert.equal(await focused(), "settings-tab-about");
  await page.keyboard.press("ArrowRight");
  assert.equal(await focused(), "settings-tab-display", "the arrows go round");
  await page.keyboard.press("ArrowLeft");
  assert.equal(await focused(), "settings-tab-about");
  await page.keyboard.press("Home");
  assert.equal(await focused(), "settings-tab-display");
  assert.equal(await page.$$eval("#settings-panel [role=tabpanel]:not([hidden])", (bodies) => bodies.length), 1);

  // The map is under the dim: the wheel and a drag there move nothing (its middle and zoom stay).
  const map = await page.evaluate(() => {
    const box = document.getElementById("map").getBoundingClientRect();
    const x = box.left + 30, y = box.top + box.height / 2;
    return { x, y, under: document.elementFromPoint(x, y)?.id };
  });
  assert.equal(map.under, "settings-backdrop", "the map is not under the dim");
  const camera = () => page.evaluate(() => ({ center: window.__maats.map.getCenter().toArray(), zoom: window.__maats.map.getZoom() }));
  const before = await camera();
  await page.mouse.move(map.x, map.y);
  await page.mouse.wheel(0, -400);
  await page.mouse.wheel(0, 300);
  await page.mouse.move(map.x, map.y + 40);
  await page.mouse.down();
  await page.mouse.move(map.x + 10, map.y + 120, { steps: 6 });
  await page.mouse.up();
  await sleep(400);
  assert.ok(!(await isOpen()), "a click on the dim (pressed and let go there) did not close the panel");
  assert.deepEqual(await camera(), before, "the map moved under the panel");
  assert.equal(await focused(), "settings-open", "the keyboard did not go back to the gear that opened the panel");
  // A press inside the window, dragged out onto the dim and let go there, does not close it.
  await page.click("#settings-open");
  assert.ok(await visible("#settings-panel"));
  const title = await page.locator("#settings-title").boundingBox();
  await page.mouse.move(title.x + 10, title.y + title.height / 2);
  await page.mouse.down();
  await page.mouse.move(map.x, map.y, { steps: 6 });
  await page.mouse.up();
  await sleep(200);
  assert.ok(await isOpen(), "a press inside let go outside closed the panel");
  assert.deepEqual(await camera(), before, "the map moved under the panel");
  // A plain click on the dim closes it; the keyboard goes back to the gear that opened it.
  await page.mouse.click(map.x, map.y);
  assert.ok(!(await visible("#settings-panel")), "a click outside did not close the panel");
  assert.equal(await focused(), "settings-open");
  assert.deepEqual(await camera(), before, "the click outside moved the map");
  await page.evaluate(() => document.activeElement?.blur());
});

test("c: Display: a map style and the units from the panel, in step with the toolbar; saved at once", async () => {
  await openAt("display");
  assert.deepEqual(await page.$$eval("#settings-style [role=radio]", (buttons) => buttons.map((one) => one.dataset.style)),
    ["ops", "satellite", "terrain", "seabed"]);
  // Terrain and Seabed are listed, but need their maps (tests/window/terrain.test.mjs, seabed.test.mjs); the made-up
  // satellite map is installed here (tests/window/satellite.test.mjs has the look without it).
  assert.ok(await page.isDisabled('#settings-style [data-style="terrain"]'));
  assert.ok(await page.isDisabled('#settings-style [data-style="seabed"]'));
  assert.ok(!(await page.isDisabled('#settings-style [data-style="satellite"]')));
  assert.ok(!(await visible("#settings-style-satellite")), "Satellite says where to get it, but it is installed");
  assert.equal(await attr("#settings-style", "role"), "radiogroup");
  assert.ok(!(await visible("#settings-style-none")), "a map is installed");
  await page.click('#settings-style [data-style="satellite"]');
  await page.waitForFunction(() => document.querySelector('#toolbar-right [data-style="satellite"]').getAttribute("aria-pressed") === "true");
  assert.equal(await attr('#settings-style [data-style="satellite"]', "aria-checked"), "true");
  await until(async () => (await text("#settings-style-said")) === "Saved", "the style was never said to be saved");
  assert.equal((await state()).settings.map_style, "satellite");
  // The toolbar's own choice (the key 1) shows here too.
  await page.focus("#settings-tab-display");
  await page.keyboard.press(LOOK_KEYS.ops);
  await page.waitForFunction(() => document.querySelector('#settings-style [data-style="ops"]').getAttribute("aria-checked") === "true");
  assert.equal(await attr('#settings-style [data-style="satellite"]', "aria-checked"), "false");
  await until(async () => (await state()).settings.map_style === "ops", "the toolbar's choice was not saved");
  // "Saved" goes after two seconds.
  await sleep(2300);
  assert.equal(await text("#settings-style-said"), "");

  // Units: three choices, and the honest note.
  assert.deepEqual(await page.$$eval("#settings-units [role=radio]", (buttons) => buttons.map((one) => one.textContent.trim())),
    ["Metric (km/h, °C)", "Nautical (knots, °C)", "Imperial (mph, °F)"]);
  assert.equal(await text("#settings-units-note"),
    "For now this changes only the weather readout in the top strip and the weather maps' legend. Speeds of ships and planes are always in knots.");
  await page.click('#settings-units [data-units="nautical"]');
  await until(async () => (await text("#settings-units-said")) === "Saved", "the units were never said to be saved");
  assert.equal((await state()).settings.units, "nautical");
  assert.equal(await attr('#settings-units [data-units="nautical"]', "aria-checked"), "true");
  await page.click('#settings-units [data-units="metric"]');
  await until(async () => (await state()).settings.units === "metric", "metric was not saved");
  await page.click('#settings-style [data-style="ops"]');
  await until(async () => (await state()).settings.map_style === "ops", "ops was not saved");
  await closePanel();
});

test("d: Ships: the filter's state in words, and the button that hands over to the ship filter; never two sheets at once", async () => {
  await setLayer("ships", false);
  await openAt("ships");
  assert.equal(await text("#settings-filter-state"), "Ships are off. No filter is set.");
  assert.ok(await page.isDisabled("#settings-filter-open"));
  assert.equal(await attr("#settings-filter-open", "data-tip"), "Switch on Ships to filter them");

  await setLayer("ships", true);
  await page.waitForFunction(() => window.__maats.fleet.size().ships > 2900, null, { timeout: 20000 });
  await until(async () => (await text("#settings-filter-state")) === "Off: every ship is shown",
    async () => `the Ships tab says "${await text("#settings-filter-state")}"`);
  assert.ok(!(await page.isDisabled("#settings-filter-open")));
  // A filter set as the filter panel sets it (staged on the bus; nothing is saved).
  await page.evaluate(() => window.__maats.bus.emit("ship-filter:set", { class: { only: ["A"] }, flag: { except: ["Malta"] } }));
  await until(async () => /^On \(Flag, AIS class\): showing [\d,. ]+ of [\d,. ]+ ships$/.test(await text("#settings-filter-state")),
    async () => `the Ships tab says "${await text("#settings-filter-state")}"`);

  // The hand-over: Settings closes, the ship filter opens.
  await page.click("#settings-filter-open");
  await page.waitForSelector("#ship-filter", { state: "visible" });
  assert.ok(!(await isOpen()), "Settings stayed open under the ship filter");
  // Opening Settings closes the ship filter; F (the filter) closes Settings.
  await page.click("#settings-open");
  await page.waitForSelector("#ship-filter", { state: "hidden" });
  assert.ok(await isOpen());
  await page.focus("#settings-open");
  await page.keyboard.press("f");
  await page.waitForSelector("#ship-filter", { state: "visible" });
  assert.ok(!(await isOpen()), "F left Settings open beside the ship filter");
  // Esc: the ship filter goes first.
  await page.keyboard.press("Escape");
  await page.waitForSelector("#ship-filter", { state: "hidden" });
  // The credits panel and Settings never stand together either.
  await page.click("#credits-button");
  await page.waitForSelector("#credits-panel", { state: "visible" });
  await page.click("#settings-open");
  await page.waitForSelector("#credits-panel", { state: "hidden" });
  assert.ok(await isOpen());
  await page.evaluate(() => window.__maats.bus.emit("ship-filter:set", {}));

  // Esc with a ship tracked: the panel goes first, the tracking stays; the next Esc lets go of the ship.
  await page.evaluate((id) => window.__maats.bus.emit("fleet:select", { id }), SILVER);
  await page.waitForSelector("#details", { state: "visible" });
  await until(async () => (await text("#details-title")) !== "", "the details never showed the ship");
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press("Escape");
  assert.ok(!(await isOpen()), "Esc did not close the panel");
  assert.equal(await page.evaluate(() => window.__maats.fleet.selectedId), SILVER, "Esc let go of the ship before the panel");
  await page.keyboard.press("Escape");
  await until(async () => (await page.evaluate(() => window.__maats.fleet.selectedId)) === null, "the second Esc kept the ship");
});

test("e: News and Cameras: every source with its switch, taking effect at once in the engine", async () => {
  await setLayer("news", true);
  await openAt("news");
  // The made-up sources of --source fake, in their groups, whether the layer is on or off.
  await page.waitForSelector('#settings-news-list li[data-source="fake-press"]');
  assert.deepEqual(await page.$$eval("#settings-news-list section", (groups) => groups.map((group) =>
    [group.querySelector("h4").textContent, [...group.querySelectorAll("li")].map((li) => li.dataset.source)])), [
    ["Trade press", ["fake-press"]], ["US trucking", ["fake-trucking", "fake-diesel"]],
    ["Official alerts", ["fake-alerts"]], ["Chokepoints", ["fake-chokepoints"]], ["Oil price", ["fake-oil"]],
    ["World today", ["fake-world"]]]);
  assert.match(await text('#settings-news-list section[data-group="press"] .group-note'), /only the headline and a link/);
  const press = '#settings-news-list li[data-source="fake-press"]';
  assert.equal(await attr(`${press} [role=switch]`, "aria-checked"), "true");
  await page.click(`${press} [role=switch]`);
  await until(async () => (await text(`${press} .setting-said`)) === "Saved", "the news switch was never said to be saved");
  assert.ok((await state()).settings.news_off.includes("fake-press"), "news_off does not name the source switched off");
  assert.equal(await attr(`${press} [role=switch]`, "aria-checked"), "false");
  await page.click(`${press} [role=switch]`);
  await until(async () => !(await state()).settings.news_off.includes("fake-press"), "the source was not switched on again");
  // A news alert arriving while the window is open waits under the dim, out of reach; once Settings closes, its
  // close button is in reach.
  const made = await page.evaluate(async () => {
    const reply = await fetch("/api/test/news", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ add: ["serious"] }) });
    return reply.status;
  });
  assert.equal(made, 200, "the engine's test route for news did not answer");
  await page.waitForSelector("#alerts", { state: "visible", timeout: 15000 });
  await sleep(400);
  const reach = () => page.evaluate(() => {
    const close = document.getElementById("alert-close").getBoundingClientRect();
    const top = document.elementFromPoint(close.left + close.width / 2, close.top + close.height / 2);
    if (document.getElementById("alert-close").contains(top)) return "close";
    const over = top?.id === "settings-backdrop" || document.getElementById("settings-panel").contains(top);
    return over ? "under Settings" : top?.id ?? null;
  });
  assert.equal(await reach(), "under Settings", "the alert banner stands over the window or the dim");
  assert.ok(await isOpen(), "the alert closed Settings");
  await shot(page, FOLDER, "alert-under-the-window");
  await page.keyboard.press("Escape");
  assert.ok(!(await visible("#settings-panel")));
  assert.equal(await reach(), "close", "the banner's close button cannot be reached once Settings closed");
  await page.click("#alert-close");
  await page.waitForSelector("#alerts", { state: "hidden" });
  await openAt("news");
  // With the layer off the sources are still listed, and the switch still works; the lights rest, and a line says why.
  await setLayer("news", false);
  await page.waitForSelector("#settings-news-layer", { state: "visible" });
  assert.ok(!(await visible('#settings-news-list li[data-source="fake-press"] .setting-light')));
  await sleep(300);
  assert.equal(await page.$$eval("#settings-news-list li", (rows) => rows.length), 7);
  // The alerts switch is the News tab's bell.
  assert.equal(await attr("#settings-news-alerts", "aria-checked"), "true");
  await page.click("#settings-news-alerts");
  await until(async () => (await state()).settings.news_alerts === false, "news_alerts was not saved");
  assert.equal(await attr("#settings-news-alerts", "aria-checked"), "false");
  await page.click("#settings-news-alerts");
  await until(async () => (await state()).settings.news_alerts === true, "news_alerts was not switched on again");

  // An opt-in source (4 December 2026): the made-up news has none, so one real id is staged on the bus as
  // the live engine lists it. The settings are the engine's own, from a file saved before news_on was used:
  // its row starts off; its switch saves news_on (not news_off), and the real engine takes it.
  const stageOptIn = () => page.evaluate(() => {
    const bus = window.__maats.bus;
    const now = bus.latest("state");
    bus.emit("state", { ...now, sources: [...now.sources.filter((one) => one.id !== "press-pancanal"), {
      id: "press-pancanal", label: "Panama Canal Authority", kind: "news", state: "off", detail: "", count: 0, age: null,
      credit: "Panama Canal Authority", link: "https://pancanal.com/", credit_detail: "", enabled: false, opt_in: true,
    }] });
  });
  const pancanal = '#settings-news-list li[data-source="press-pancanal"]';
  assert.deepEqual((await state()).settings.news_on, []);
  await stageOptIn();
  await page.waitForSelector(pancanal);
  assert.equal(await attr(`${pancanal} [role=switch]`, "aria-checked"), "false", "an opt-in source started on");
  assert.match(await text(`${pancanal} .setting-note`), /^Off at first: its terms allow personal use only\./);
  assert.match(await text('#settings-news-list section[data-group="press"] .group-note'),
    /the Panama Canal Authority allow personal use only\. The Panama Canal Authority starts off/);
  await shot(page, FOLDER, "news-opt-in-off");
  const offBefore = (await state()).settings.news_off;
  await page.click(`${pancanal} [role=switch]`);
  await until(async () => JSON.stringify((await state()).settings.news_on) === '["press-pancanal"]',
    "switching the opt-in source on did not save news_on");
  assert.deepEqual((await state()).settings.news_off, offBefore, "the opt-in switch changed news_off");
  // The engine's next state leaves the staged row out; staged again, it shows what the engine saved.
  await until(async () => (await page.locator(pancanal).count()) === 0 || (await attr(`${pancanal} [role=switch]`, "aria-checked")) === "true",
    "the switch did not follow");
  await stageOptIn();
  await page.waitForSelector(pancanal);
  assert.equal(await attr(`${pancanal} [role=switch]`, "aria-checked"), "true");
  await page.click(`${pancanal} [role=switch]`);
  await until(async () => JSON.stringify((await state()).settings.news_on) === "[]", "switching it off did not empty news_on");
  assert.deepEqual((await state()).settings.news_off, offBefore, "switched off, it was put in news_off");
  await page.evaluate(() => {
    const now = window.__maats.bus.latest("state");
    window.__maats.bus.emit("state", { ...now, sources: now.sources.filter((one) => one.id !== "press-pancanal") });
  });
  await until(async () => (await page.locator(pancanal).count()) === 0, "the staged row stayed");

  await page.click("#settings-tab-cameras");
  assert.match(await text("#settings-cameras"), /zoom 9 or closer/);
  const cameras = '#settings-camera-list li[data-source="fake-cameras"]';
  await page.waitForSelector(cameras);
  assert.equal(await attr(`${cameras} [role=switch]`, "aria-checked"), "true");
  assert.equal(await page.$$eval('#settings-camera-list li[data-source="windy"]', (rows) => rows.length), 0,
    "a Windy row with no Windy key");
  await page.click(`${cameras} [role=switch]`);
  await until(async () => ((await state()).settings.cameras_off ?? []).includes("fake-cameras"), "cameras_off was not saved");
  await until(async () => (await text(`${cameras} .setting-said`)) === "Saved", "the camera switch was never said to be saved");
  await page.click(`${cameras} [role=switch]`);
  await until(async () => !((await state()).settings.cameras_off ?? []).includes("fake-cameras"), "the camera source stayed off");
  // The one-time note on YouTube's player can be read here at any time (livecams.test.mjs tests agreeing and asking again).
  assert.equal((await state()).settings.youtube_note_ok, false);
  assert.match(await text("#settings-youtube-state"), /^Before the first live stream plays, a short note/);
  assert.ok(await page.isHidden("#settings-youtube-ask"), "asking again offered before anything was agreed");
  assert.ok(await page.isHidden("#settings-youtube-note"));
  await page.click("#settings-youtube-show");
  assert.ok(await page.isVisible("#settings-youtube-note"));
  assert.equal(await attr("#settings-youtube-show", "aria-expanded"), "true");
  assert.equal(await text("#settings-youtube-show"), "Hide the note");
  assert.match(await text("#settings-youtube-note"), /The player is YouTube's own\. YouTube sees which stream you watch/);
  assert.doesNotMatch(await text("#settings-youtube-note"), /cookie-free/i);
  assert.deepEqual(await page.$$eval("#settings-youtube-note a", (links) => links.map((a) => [a.href, a.target, a.rel])), [
    ["https://policies.google.com/privacy", "_blank", "noopener noreferrer"],
    ["https://www.youtube.com/t/terms", "_blank", "noopener noreferrer"],
  ]);
  await shot(page, FOLDER, "cameras-youtube-note", page.locator("#settings-panel"));
  await page.click("#settings-youtube-show");
  assert.ok(await page.isHidden("#settings-youtube-note"));
  assert.equal(await attr("#settings-youtube-show", "aria-expanded"), "false");
  await closePanel();
  assert.deepEqual(unexpectedErrors(), []);
});

test("f: Your keys: made-up keys saved, tested, refused, replaced and removed; the box empty after every answer; no key anywhere", async () => {
  await openAt("keys");
  await until(async () => (await text(`${row("windy_webcams")} .key-state`)) === "Not set", "the keys were never asked for");
  assert.deepEqual(await page.$$eval("#settings-key-list > li", (rows) => rows.map((li) => li.dataset.key)),
    ["windy_webcams", "openwaters_token", "maats_server", "windy_map_forecast"]);
  assert.equal(await text(`${row("windy_webcams")} h4`), "Windy webcams key");
  assert.equal(await text(`${row("windy_webcams")} .key-adds`), "Tens of thousands more cameras, from zoom 9.");
  assert.equal(await text(`${row("openwaters_token")} .key-save`), "Test and save");
  assert.equal(await text(`${row("windy_map_forecast")} h4`), "Windy map forecast key (not used yet)");
  assert.equal(await page.$$eval(`${row("windy_map_forecast")} input, ${row("windy_map_forecast")} .key-test`, (all) => all.length), 0,
    "the forecast key can be typed in or tested");
  // The boxes: password boxes, outside any form, that the browser is asked not to fill or check.
  const box = await page.$eval("#key-input-windy_webcams", (input) => ({ type: input.type, auto: input.autocomplete,
    spell: input.spellcheck, max: input.maxLength, place: input.placeholder, form: input.closest("form") }));
  assert.deepEqual(box, { type: "password", auto: "off", spell: false, max: 1024, place: "Paste a new key", form: null });
  assert.equal(await page.getAttribute("#key-input-openwaters_token", "placeholder"), "Paste a new token");
  assert.ok(await page.isDisabled(`${row("windy_webcams")} .key-save`), "Save with an empty box");
  assert.ok(await page.isDisabled(`${row("windy_webcams")} .key-test`), "Test with an empty box and no key");
  await shot(page, FOLDER, "keys-empty", page.locator("#settings-panel"));

  // Show and Hide, for checking what was pasted; emptied, the box hides its text again.
  await page.fill("#key-input-windy_webcams", WINDY_TESTED);
  await page.click(`${row("windy_webcams")} .key-show`);
  assert.equal(await page.getAttribute("#key-input-windy_webcams", "type"), "text");
  assert.equal(await text(`${row("windy_webcams")} .key-show`), "Hide");
  await page.click(`${row("windy_webcams")} .key-show`);
  assert.equal(await page.getAttribute("#key-input-windy_webcams", "type"), "password");
  await page.click(`${row("windy_webcams")} .key-show`);
  await page.fill("#key-input-windy_webcams", "");
  assert.equal(await page.getAttribute("#key-input-windy_webcams", "type"), "password");

  // Test, accepted: one question, nothing saved, the box emptied.
  await page.fill("#key-input-windy_webcams", WINDY_TESTED);
  await page.click(`${row("windy_webcams")} .key-test`);
  assert.equal(await keySaid("windy_webcams"), "Windy accepted this key.");
  assert.equal(await page.inputValue("#key-input-windy_webcams"), "");
  assert.match(await text(`${row("windy_webcams")} .key-state`), /^Not set · accepted \d\d:\d\d$/);

  // Test and save of a refused Open Waters token: not saved.
  await page.fill("#key-input-openwaters_token", OW_REFUSED);
  await page.click(`${row("openwaters_token")} .key-save`);
  assert.equal(await keySaid("openwaters_token"), "Not saved: Open Waters refused this token. If it is right, too many "
    + "connections may be open: close any other copy of Planeteer - MAATS and try again in a minute. Ships carry on as before.");
  const owTested = Date.now();
  assert.equal(await page.inputValue("#key-input-openwaters_token"), "");
  assert.match(await text(`${row("openwaters_token")} .key-state`), /^Not set · refused \d\d:\d\d$/);
  assert.equal(await page.getAttribute(`${row("openwaters_token")} .key-said`, "class"), "key-said is-refused");
  // Too soon: Test AND Test and save wait their 30 s (saving asks Open Waters too), with a countdown in
  // view; nothing is sent, so the box keeps what was pasted until the wait is over or it is emptied.
  await page.fill("#key-input-openwaters_token", OW_TOO_SOON);
  assert.ok(await page.isDisabled(`${row("openwaters_token")} .key-test`), "Test is not resting after a test");
  assert.ok(await page.isDisabled(`${row("openwaters_token")} .key-save`), "Test and save is not resting after a test");
  assert.match(await text(`${row("openwaters_token")} .key-wait`),
    /^Open Waters is asked once every 30 seconds: you can test or save again in \d+ s\.$/);
  const countdown = Number((await text(`${row("openwaters_token")} .key-wait`)).match(/in (\d+) s/)[1]);
  await until(async () => Number(((await text(`${row("openwaters_token")} .key-wait`)).match(/in (\d+) s/) ?? [])[1]) < countdown,
    "the countdown does not move", 3000);
  await page.press("#key-input-openwaters_token", "Enter");           // Enter is held back too
  await sleep(300);
  assert.equal(await page.inputValue("#key-input-openwaters_token"), OW_TOO_SOON);
  await page.fill("#key-input-openwaters_token", "");
  // A Windy key is saved without a test: its Save never waits.
  await page.fill("#key-input-windy_webcams", "x");
  assert.ok(!(await page.isDisabled(`${row("windy_webcams")} .key-save`)), "Windy's Save waits for a test");
  await page.fill("#key-input-windy_webcams", "");

  // Save of a first Windy key: the sentence, then the page reloads once, and Settings opens again at Your keys,
  // with the map where it was.
  await page.evaluate(() => window.__maats.map.jumpTo({ center: [-5.35, 36.1], zoom: 10 }));
  await sleep(600);                                                     // the view is announced a few times a second
  await page.fill("#key-input-windy_webcams", WINDY_SAVED);
  const reloaded = page.waitForEvent("load", { timeout: 20000 });
  await page.click(`${row("windy_webcams")} .key-save`);
  assert.equal(await keySaid("windy_webcams"), "Saved. The window reloads once to let Windy's pictures in.");
  assert.equal(await page.inputValue("#key-input-windy_webcams"), "");
  await reloaded;
  await page.evaluate(() => window.__maats.ready);
  await page.waitForSelector("#settings-panel", { state: "visible" });
  assert.equal(await attr("#settings-tab-keys", "aria-selected"), "true");
  assert.equal(await text(`${row("windy_webcams")} .key-said`),
    "Windy webcams key saved. Windy's cameras show from zoom 9 while Cameras is on.");
  await until(async () => (await text(`${row("windy_webcams")} .key-state`)) === "Set · ends abcd",
    async () => `the Windy row says "${await text(`${row("windy_webcams")} .key-state`)}"`);
  assert.ok(await visible(`${row("windy_webcams")} .key-remove`));
  const view = await page.evaluate(() => {
    const centre = window.__maats.map.getCenter();
    return { lon: centre.lng, lat: centre.lat, zoom: window.__maats.map.getZoom() };
  });
  assert.ok(Math.abs(view.lon + 5.35) < 0.01 && Math.abs(view.lat - 36.1) < 0.01 && Math.abs(view.zoom - 10) < 0.01,
    `the map did not come back where it was: ${JSON.stringify(view)}`);
  // The notes that asked for this are gone: another reload leaves Settings closed and the map at its start.
  assert.equal(await page.evaluate(() => sessionStorage.length), 0);
  await page.evaluate(() => window.__maats.map.jumpTo({ center: [10, 50], zoom: 4 }));
  // With an empty box, Test is for the key saved (not pressed here).
  assert.ok(!(await page.isDisabled(`${row("windy_webcams")} .key-test`)), "the saved key cannot be tested");
  await shot(page, FOLDER, "keys-windy-set", page.locator("#settings-panel"));

  // Replaced by a short key: no reload, and no end shown.
  await page.fill("#key-input-windy_webcams", WINDY_SHORT);
  await page.press("#key-input-windy_webcams", "Enter");
  assert.equal(await keySaid("windy_webcams"), "Saved. Windy's cameras use the new key from now on.");
  assert.equal(await text(`${row("windy_webcams")} .key-state`), "Set");
  assert.equal(await page.inputValue("#key-input-windy_webcams"), "");

  // A token Open Waters does not answer for: not saved.
  await sleep(Math.max(0, owTested + 31_000 - Date.now()));
  await page.fill("#key-input-openwaters_token", OW_SILENT);
  await page.waitForFunction(() => !document.querySelector('#settings-key-list li[data-key="openwaters_token"] .key-test').disabled,
    null, { timeout: 5000 });
  await page.click(`${row("openwaters_token")} .key-test`);
  assert.equal(await keySaid("openwaters_token"), "Open Waters did not answer. Try again later.");
  const owSilent = Date.now();
  assert.match(await text(`${row("openwaters_token")} .key-state`), /^Not set · no answer \d\d:\d\d$/);
  assert.equal(await page.inputValue("#key-input-openwaters_token"), "");

  // Remove asks in the row, never in a browser dialog: Keep keeps it.
  let dialogs = 0;
  page.on("dialog", (dialog) => { dialogs++; void dialog.dismiss(); });
  await page.click(`${row("windy_webcams")} .key-remove`);
  assert.equal(await text(`${row("windy_webcams")} .key-confirm > span`), "Remove the Windy webcams key from this PC?");
  await page.click(`${row("windy_webcams")} .key-remove-no`);
  assert.ok(!(await visible(`${row("windy_webcams")} .key-confirm`)));
  assert.equal(await text(`${row("windy_webcams")} .key-state`), "Set");
  await page.click(`${row("windy_webcams")} .key-remove`);
  await page.click(`${row("windy_webcams")} .key-remove-yes`);
  assert.equal(await keySaid("windy_webcams"), "Removed from this PC. Windy's cameras are gone.");
  assert.equal(await text(`${row("windy_webcams")} .key-state`), "Not set");
  assert.ok(!(await visible(`${row("windy_webcams")} .key-remove`)));
  assert.equal(dialogs, 0, "the browser's own dialog was used");

  // An Open Waters token the Test button had accepted is saved at once, without another 30 s wait.
  await sleep(Math.max(0, owSilent + 31_000 - Date.now()));
  await page.fill("#key-input-openwaters_token", OW_ACCEPTED);
  await page.waitForFunction(() => !document.querySelector('#settings-key-list li[data-key="openwaters_token"] .key-test').disabled,
    null, { timeout: 5000 });
  await page.click(`${row("openwaters_token")} .key-test`);
  assert.equal(await keySaid("openwaters_token"), "Open Waters accepted this token.");
  assert.equal(await page.inputValue("#key-input-openwaters_token"), "");
  assert.match(await text(`${row("openwaters_token")} .key-wait`),
    /^To save this token, paste it again and press Test and save\. Another test in \d+ s\.$/);
  await page.fill("#key-input-openwaters_token", OW_ACCEPTED);
  assert.ok(!(await page.isDisabled(`${row("openwaters_token")} .key-save`)), "Test and save waits after an accepted test");
  await page.click(`${row("openwaters_token")} .key-save`);
  assert.match(await keySaid("openwaters_token"), /^Open Waters accepted the token\. Saved\./);
  assert.match(await text(`${row("openwaters_token")} .key-state`), /^Set · ends 0005 · accepted \d\d:\d\d$/);
  assert.equal(await page.inputValue("#key-input-openwaters_token"), "");
  await page.click(`${row("openwaters_token")} .key-remove`);
  await page.click(`${row("openwaters_token")} .key-remove-yes`);
  assert.match(await keySaid("openwaters_token"), /^Removed from this PC\./);

  // "Get a free key" asks the engine to open its fixed address (answered here: nothing opens).
  await page.click(`${row("windy_webcams")} .key-get`);
  await until(async () => opened.some((one) => one.body.link === "windy-keys"), "the page did not ask for windy-keys");
  await page.click(`${row("openwaters_token")} .key-get`);
  await until(async () => opened.some((one) => one.body.link === "openwaters-token"), "the page did not ask for openwaters-token");

  // Every request of the panel came with the page's header, and every write with the engine's own Origin.
  assert.ok(panelRequests.length > 10);
  for (const request of panelRequests) {
    assert.equal(request.page, "1", `${request.method} ${request.path} without X-MAATS-Page`);
    if (request.method !== "GET") assert.equal(request.origin, origin.replace(/\/$/, ""), `${request.method} ${request.path}: Origin`);
  }
  await closePanel();
  await noKeyAnywhere();
  // Nothing of a key in settings.json; and keys.json, written by the engine, holds none of them any more.
  const settingsFile = join(home, "settings.json");
  if (existsSync(settingsFile)) {
    const saved = readFileSync(settingsFile, "utf8");
    for (const key of MADE_UP) assert.ok(!saved.includes(key), "a made-up key is in settings.json");
  }
  const keys = JSON.parse(readFileSync(join(home, "keys.json"), "utf8"));
  assert.equal(keys.windy_webcams, undefined);
  assert.equal(keys.openwaters_token, undefined);
  assert.deepEqual(unexpectedErrors(), []);
  assert.deepEqual(external, []);
});

test("g: Data: the map pack, the place lists and their made-up download, the folder, and the camera lists' Clear", async () => {
  await setLayer("cameras", true);
  await openAt("data");
  await until(async () => (await page.$$eval("#settings-caches li", (rows) => rows.length)) >= 5, "the sizes never came");
  // The Map library (tested in full by maplib.test.mjs): the test pack is not one of its maps.
  await until(async () => (await page.$$eval("#maps-list li", (rows) => rows.length)) === 5, "the Map library never came");
  assert.match(await text("#maps-others"), /^world-z5 · zoom 0 to \d+ · \d[\d.]* MB · not from the library$/);
  assert.equal(await text("#settings-places-state"), "Made-up lists (test data)");
  assert.match(await text("#settings-places-about"), /^About 42 MB, once, from GeoNames/);
  assert.equal(await text("#settings-folder"), "the folder named by MAATS_HOME");
  assert.ok(!(await text("#settings-panel")).includes(home), "the data folder's full path is shown");
  assert.deepEqual(await page.$$eval("#settings-caches li", (rows) => rows.map((li) => li.dataset.part)),
    ["packs", "places", "camera-lists", "market-history", "weather-maps", "country-facts", "advisories", "favourites",
      "tools"]);
  assert.match(await text('#settings-caches li[data-part="packs"] .part-size'), /^\d[\d.]* (KB|MB|GB|bytes) · [\d,]+ files?$/);
  // Two parts can be cleared: the camera lists, and the favourites' recorded positions (never waiting for a layer).
  assert.deepEqual(await page.$$eval("#settings-caches .part-clear", (buttons) => buttons.map((one) => one.closest("li").dataset.part)),
    ["camera-lists", "favourites"]);
  assert.equal(await page.isDisabled('#settings-caches li[data-part="favourites"] .part-clear'), false);
  // Clear: not while Cameras is on (the button, and the engine).
  const clear = '#settings-caches li[data-part="camera-lists"] .part-clear';
  assert.ok(await page.isDisabled(clear));
  assert.equal(await attr(clear, "data-tip"), "Switch Cameras off first");
  const refused = await page.evaluate(async () => {
    const reply = await fetch("/api/storage/clear", { method: "POST", headers: { "Content-Type": "application/json",
      "X-MAATS-Page": "1" }, body: JSON.stringify({ what: "camera-lists" }) });
    return [reply.status, (await reply.json()).error];
  });
  assert.deepEqual(refused, [409, "Switch Cameras off first"]);
  await setLayer("cameras", false);
  await page.waitForFunction((selector) => !document.querySelector(selector).disabled, clear);
  await page.click(clear);
  await until(async () => /^Cleared\. Each list is fetched again/.test(await text('#settings-caches li[data-part="camera-lists"] .setting-said')),
    "the camera lists were never said to be cleared");
  assert.match(await text('#settings-caches li[data-part="camera-lists"] .part-size'), /^0 bytes · 0 files$/);

  // The made-up download: its progress, then its end; the button rests while it runs.
  assert.equal(await text("#settings-places-get"), "Update place lists");
  await page.click("#settings-places-get");
  await page.waitForSelector("#settings-places-progress", { state: "visible" });
  assert.equal(await text("#settings-places-get"), "Downloading…");
  assert.ok(await page.isDisabled("#settings-places-get"));
  const progress = await page.$eval("#settings-places-progress", (bar) => [bar.max, bar.value]);
  assert.equal(progress[0], 4);
  await shot(page, FOLDER, "data-downloading", page.locator("#settings-panel"));
  await until(async () => (await text("#settings-places-line")) === "Made-up lists: nothing was downloaded.",
    async () => `the download line says "${await text("#settings-places-line")}"`, 15000);
  assert.ok(!(await visible("#settings-places-progress")));
  assert.ok(!(await page.isDisabled("#settings-places-get")));

  // Open folder asks the engine (answered here: no Explorer window opens).
  await page.click("#settings-folder-open");
  await until(async () => opened.some((one) => one.body.folder === "data" && one.page === "1"), "the page did not ask for the folder");
  await until(async () => (await text("#settings-folder-said")) === "Opened in Explorer.", "the folder line never said so");
  await closePanel();
  assert.deepEqual(unexpectedErrors(), []);
});

test("h: About: the version, the licence, the credits and the project page", async () => {
  await openAt("about");
  assert.match(await text("#settings-version"), /^Planeteer - MAATS \d+\.\d+\.\d+/);
  assert.match(await text("#settings-about"), /Not for navigation\./);
  assert.equal(await text("#settings-licence"), "MIT licence. The data each service sends keeps its own terms: see the credits.");
  await page.click("#settings-project");
  await until(async () => opened.some((one) => one.body.link === "project"), "the page did not ask for the project page");
  await page.click("#settings-credits");
  await page.waitForSelector("#credits-panel", { state: "visible" });
  assert.ok(!(await isOpen()), "Settings stayed open under the credits");
  await page.click("#credits-close");
  await page.waitForSelector("#credits-panel", { state: "hidden" });
});

test("i: the window sits in the middle over everything at 1920 x 1080, 1366 x 768, 1000 x 700 and 1000 x 560, with the ribbon on and off; nothing is cut", async () => {
  const sizes = [[1920, 1080], [1366, 768], [1000, 700], [1000, 560]];
  const found = [];
  for (const [width, height] of sizes) {
    const view = await openPage(browser, port, { width, height }, async (p) => {
      await p.route((url) => url.pathname === "/api/open", answerOpen);
    });
    const p = view.page;
    // The ribbon's switch is under the dim while Settings is open: its key (M), which works then too.
    const ribbonTo = async (on) => {
      const markets = '#toolbar-left [data-layer="markets"]';
      if (((await p.getAttribute(markets, "aria-pressed")) === "true") === on) return;
      if (await p.isVisible("#settings-panel")) await p.keyboard.press("m");
      else await p.click(markets);
      await p.waitForFunction((on) => !document.getElementById("markets").hidden === on, on);
    };
    try {
      for (const ribbon of [false, true]) {
        await ribbonTo(ribbon);
        if (!(await p.isVisible("#settings-panel"))) await p.click("#settings-open");
        for (const section of ["display", "ships", "news", "hazards", "cameras", "keys", "data", "about"]) {
          await p.click(`#settings-tab-${section}`);
          await sleep(section === "keys" || section === "data" ? 400 : 120);
          await slidesSettled(p);
          const seen = await p.evaluate((section) => {
            const box = (node) => node.getBoundingClientRect();
            const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
            const element = document.getElementById("settings-panel");
            const panel = box(element);
            const body = document.getElementById(`settings-${section}`);
            const tabs = [...document.querySelectorAll("#settings-tabs [role=tab]")];
            const inside = box(body);
            // Everything on show in the tab: inside it sideways, and no word cut.
            const cut = [...body.querySelectorAll("*")].filter((node) => {
              if (node.closest("[hidden]") || node instanceof SVGElement) return false;
              const at = box(node);
              if (at.width === 0) return false;
              const out = at.right > inside.right + 0.5 || at.left < inside.left - 0.5;
              const clipped = node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).overflowX !== "visible";
              return out || clipped;
            }).map((node) => `${node.tagName}.${node.className}`);
            // What lies under the dim: the gear, the top strip, the strip or ribbon at the foot, the map, the left toolbar.
            const middleOf = (id) => {
              const at = box(document.getElementById(id));
              return [at.left + Math.min(12, at.width / 2), at.top + at.height / 2];
            };
            const gear = box(document.getElementById("settings-open"));
            const map = box(document.getElementById("map"));
            const foot = document.getElementById("markets").hidden ? "strip-bottom" : "markets";
            const points = {
              gear: [gear.left + gear.width / 2, gear.top + gear.height / 2],
              top: [6, box(document.getElementById("strip-top")).top + 4],
              foot: middleOf(foot),
              map: [map.left + 4, map.top + map.height / 2],
              left: middleOf("toolbar-left"),
            };
            const under = Object.fromEntries(Object.entries(points).map(([name, [x, y]]) => [name, document.elementFromPoint(x, y)?.id ?? null]));
            return {
              rem,
              left: panel.left, right: window.innerWidth - panel.right, top: panel.top, bottom: window.innerHeight - panel.bottom,
              width: panel.width, height: panel.height,
              wantWidth: Math.min(64 * rem, window.innerWidth - 4 * rem), wantHeight: Math.min(52 * rem, window.innerHeight - 4 * rem),
              under,
              panelScrolls: element.scrollHeight > element.clientHeight + 1,
              bodyInside: inside.bottom <= panel.bottom + 0.5 && inside.top >= panel.top - 0.5,
              bodyScrolls: body.scrollHeight > body.clientHeight + 1,
              tabsFit: tabs.every((tab) => tab.scrollWidth <= tab.clientWidth + 1)
                && document.getElementById("settings-tabs").scrollWidth <= document.getElementById("settings-tabs").clientWidth + 1,
              tabLines: new Set(tabs.map((tab) => Math.round(box(tab).top))).size,
              sideways: body.scrollWidth <= body.clientWidth + 1,
              cut,
              boxesEmpty: [...document.querySelectorAll(".key-input")].every((input) => input.value === ""),
            };
          }, section);
          const where = `${width} x ${height}, ribbon ${ribbon ? "on" : "off"}, ${section}`;
          const facts = JSON.stringify(seen);
          // In the middle: the same room left and right, above and below; at least 1.5rem all round.
          assert.ok(Math.abs(seen.left - seen.right) <= 1 && Math.abs(seen.top - seen.bottom) <= 1, `${where}: not in the middle ${facts}`);
          assert.ok(Math.min(seen.left, seen.right, seen.top, seen.bottom) >= 1.5 * seen.rem - 0.5, `${where}: too close to the edge ${facts}`);
          assert.ok(Math.abs(seen.width - seen.wantWidth) <= 1 && Math.abs(seen.height - seen.wantHeight) <= 1, `${where}: the wrong size ${facts}`);
          // Over everything: what lies around it is under the dim.
          assert.deepEqual(seen.under, { gear: "settings-backdrop", top: "settings-backdrop", foot: "settings-backdrop",
            map: "settings-backdrop", left: "settings-backdrop" }, `${where}: not under the dim`);
          // The window keeps its size; the tab in front scrolls inside it.
          assert.ok(!seen.panelScrolls && seen.bodyInside, `${where}: the tab runs out of the window ${facts}`);
          assert.ok(seen.tabsFit, `${where}: a tab is cut`);
          assert.equal(seen.tabLines, 1, `${where}: the tabs take ${seen.tabLines} lines`);
          assert.ok(seen.sideways, `${where}: the tab scrolls sideways`);
          assert.deepEqual(seen.cut, [], `${where}: cut or outside`);
          assert.ok(seen.boxesEmpty, "a key box holds text before a screenshot");
          if (section === "display") {
            found.push(`${width}x${height} ribbon ${ribbon ? "on" : "off"}: ${Math.round(seen.width)} x ${Math.round(seen.height)} px, `
              + `${Math.round(seen.left)} px left and right, ${Math.round(seen.top)} px above and below`);
          }
          if (["display", "keys", "data", "news"].includes(section)) {
            await shot(p, FOLDER, `${width}x${height}-ribbon-${ribbon ? "on" : "off"}-${section}`);
          }
        }
      }
      assert.deepEqual(view.external, []);
    } finally {
      // The ribbon goes off again for the other tests (the engine holds the layer).
      await ribbonTo(false).catch(() => { /* the page may be gone */ });
      await sleep(300);
      await view.context.close();
    }
  }
  console.log(`  the window: ${found.join("; ")}`);
});

test("j: News: the regional group, the new feeds that start off and why, the tsunami and EONET rows, and their credits", async () => {
  // The made-up news has none of the sources added on 10 December 2026, so they are staged on the bus as the
  // live engine lists them (as test e stages the Panama Canal Authority). The engine's next state leaves them
  // out, so each look stages them again and reads the sheet in the same breath.
  const tsunamiWords = "Tsunami messages: NOAA/NWS Pacific Tsunami Warning Center and National Tsunami Warning Center "
    + "(public domain). For what to do where you are, follow your local authorities.";
  const eonetWords = "Natural events in the News list: NASA's Earth Observatory Natural Event Tracker (EONET), read for "
    + "the whole world. A point far from the place its title names is left out. Planeteer - MAATS is not endorsed by NASA.";
  const STAGED = ["press-ukrinform", "press-bangkok-post", "press-aa", "usgs", "tsunami", "nhc", "eonet"];
  const staged = [
    { id: "press-ukrinform", label: "Ukrinform", state: "live", count: 3, credit: "Ukrinform",
      link: "https://www.ukrinform.net/", credit_detail: "", enabled: true, opt_in: false },
    { id: "press-bangkok-post", label: "Bangkok Post", state: "off", count: 0, credit: "Bangkok Post",
      link: "https://www.bangkokpost.com/", credit_detail: "", enabled: false, opt_in: true },
    { id: "press-aa", label: "Anadolu Agency", state: "off", count: 0, credit: "Anadolu Agency",
      link: "https://www.aa.com.tr/en", credit_detail: "", enabled: false, opt_in: true },
    { id: "usgs", label: "USGS earthquakes", state: "live", count: 2, credit: "USGS",
      link: "https://earthquake.usgs.gov/", credit_detail: "", enabled: true, opt_in: false },
    { id: "tsunami", label: "NOAA tsunami warning centres", state: "live", count: 2, credit: "NOAA/NWS",
      link: "https://www.tsunami.gov/", credit_detail: tsunamiWords, enabled: true, opt_in: false },
    { id: "nhc", label: "NOAA hurricane centre", state: "live", count: 2, credit: "NOAA/NHC",
      link: "https://www.nhc.noaa.gov/", credit_detail: "", enabled: true, opt_in: false },
    { id: "eonet", label: "NASA natural events (EONET)", state: "live", count: 2, credit: "NASA EONET",
      link: "https://eonet.gsfc.nasa.gov/", credit_detail: eonetWords, enabled: true, opt_in: false },
  ].map((one) => ({ kind: "news", detail: "", age: one.count ? 60 : null, ...one }));
  /**
   * Stages the rows, waits two frames for the page to draw them, and reads the sheet's news list ("sheet") or the
   * credits' news group ("credits"); "none" only stages. The readers live in the page (its policy allows no eval).
   */
  const look = (what) => page.evaluate(async ([rows, ids, what]) => {
    const bus = window.__maats.bus;
    const now = bus.latest("state");
    bus.emit("state", { ...now, sources: [...now.sources.filter((one) => !ids.includes(one.id)), ...rows] });
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    const words = (node) => (node?.textContent ?? "").replace(/\s+/g, " ").trim();
    if (what === "credits") return words(document.querySelector('#credits-list section[data-group="news"]'));
    if (what !== "sheet") return null;
    const one = (id) => document.querySelector(`#settings-news-list li[data-source="${id}"]`);
    const shown = ["press-bangkok-post", "press-aa", "press-ukrinform", "tsunami", "eonet"];
    return {
      groups: [...document.querySelectorAll("#settings-news-list section")].map((group) =>
        [group.dataset.group, group.querySelector("h4").textContent, [...group.querySelectorAll("li")].map((li) => li.dataset.source)]),
      regionalNote: words(document.querySelector('#settings-news-list section[data-group="regional"] .group-note')),
      notes: Object.fromEntries(shown.map((id) => [id, words(one(id)?.querySelector(".setting-note"))])),
      on: Object.fromEntries(shown.map((id) => [id, one(id)?.querySelector("[role=switch]")?.getAttribute("aria-checked") ?? null])),
    };
  }, [staged, STAGED, what]);
  const unstage = () => page.evaluate((ids) => {
    const now = window.__maats.bus.latest("state");
    window.__maats.bus.emit("state", { ...now, sources: now.sources.filter((one) => !ids.includes(one.id)) });
  }, STAGED);

  await setLayer("news", true);
  await openAt("news");
  await page.waitForSelector('#settings-news-list li[data-source="fake-press"]');
  let seen;
  await until(async () => {
    seen = await look("sheet");
    return seen.groups.some(([id]) => id === "regional") && seen.on.eonet !== null;
  }, "the staged rows were never drawn");
  // The regional group sits between the trade press and the official alerts, with its own note.
  assert.deepEqual(seen.groups.map(([, heading]) => heading),
    ["Trade press", "Regional and local news", "US trucking", "Official alerts", "Chokepoints", "Oil price",
      "World today"]);
  assert.deepEqual(seen.groups.find(([id]) => id === "regional")[2], ["press-ukrinform", "press-bangkok-post", "press-aa"]);
  assert.equal(seen.regionalNote, "General news from local and regional publishers, so that the Area button finds more. "
    + "Planeteer - MAATS shows only the headline and a link to the article. These headlines never set off the alert "
    + "banner, except for a ship sinking. Feeds whose terms allow personal use only or websites only, and a news agency with no "
    + "terms to be found, start off: switching them on is your choice.");
  // The feeds that start off say why; Ukrinform is on.
  assert.equal(seen.on["press-bangkok-post"], "false", "Bangkok Post started on");
  assert.equal(seen.on["press-aa"], "false", "AA started on");
  assert.equal(seen.on["press-ukrinform"], "true");
  assert.equal(seen.notes["press-bangkok-post"], "Off at first: its terms allow its feed on websites only. "
    + "International news and stories from AP, AFP and Reuters are left out where the feed shows them.");
  assert.equal(seen.notes["press-aa"], "Off at first: no terms of use could be found, and this news agency sells its news.");
  assert.match(seen.notes["press-ukrinform"], /^Its terms page was not checked; it asks for a link to its own site/);
  // The tsunami centres come after the earthquakes and NASA's events after the hurricane centre.
  assert.deepEqual(seen.groups.find(([id]) => id === "alerts")[2], ["usgs", "tsunami", "nhc", "eonet", "fake-alerts"]);
  assert.equal(seen.on.tsunami, "true");
  assert.equal(seen.on.eonet, "true");
  assert.match(seen.notes.tsunami, /^Messages from the two US tsunami warning centres, each at its earthquake\..*follow your local authorities\.$/);
  assert.match(seen.notes.eonet, /^Wildfires, storms, volcanoes and floods that NASA lists as going on.*A point far from the place its title names is left out\.$/);
  await shot(page, FOLDER, "news-regional-group", page.locator("#settings-panel"));

  // Switching Bangkok Post on saves news_on, not news_off; switching it off again empties news_on.
  const bangkok = '#settings-news-list li[data-source="press-bangkok-post"] [role=switch]';
  assert.deepEqual((await state()).settings.news_on, []);
  const offBefore = (await state()).settings.news_off;
  await look("none");
  await page.click(bangkok);
  await until(async () => JSON.stringify((await state()).settings.news_on) === '["press-bangkok-post"]',
    "switching Bangkok Post on did not save news_on");
  assert.deepEqual((await state()).settings.news_off, offBefore, "the opt-in switch changed news_off");
  await until(async () => (await look("sheet")).on["press-bangkok-post"] === "true", "the switch did not follow");
  await page.click(bangkok);
  await until(async () => JSON.stringify((await state()).settings.news_on) === "[]", "switching it off did not empty news_on");
  assert.deepEqual((await state()).settings.news_off, offBefore, "switched off, it was put in news_off");
  await closePanel();

  // The credits: Ukrinform among the publishers, and the tsunami and EONET sources with their full words.
  await page.click("#credits-button");
  await page.waitForSelector("#credits-panel", { state: "visible" });
  let credits = "";
  await until(async () => {
    credits = await look("credits");
    return credits.includes("Headlines from:");
  }, () => `the news credits say: ${credits}`);
  assert.match(credits, /Headlines from:.*Ukrinform/);
  assert.ok(credits.includes(tsunamiWords), "the tsunami credit is not in full");
  assert.ok(credits.includes(eonetWords), "the EONET credit is not in full");
  assert.ok(!credits.includes("Bangkok Post"), "a feed that is off is credited");
  await shot(page, FOLDER, "news-credits-10-december", page.locator("#credits-panel"));
  await page.click("#credits-close");
  await page.waitForSelector("#credits-panel", { state: "hidden" });
  await unstage();
  await until(async () => (await page.locator('#settings-news-list li[data-source="eonet"]').count()) === 0, "the staged rows stayed");
  assert.deepEqual(unexpectedErrors(), []);
});

test("k: the keyboard stays inside; Esc from anywhere; keys that open a panel hand over; layer keys work underneath; over the details panel", async () => {
  await closePanel();
  await setLayer("ships", true);
  const inPanel = () => page.evaluate(() => document.getElementById("settings-panel").contains(document.activeElement));
  const lastStop = () => page.evaluate(() => {
    const stops = [...document.querySelectorAll('#settings-panel :is(button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"]))')]
      .filter((node) => node.tabIndex >= 0 && !node.disabled && node.checkVisibility() && !node.closest("[hidden], [inert]"));
    return stops.at(-1) === document.activeElement;
  });
  // Opened with the keyboard: Tab and Shift+Tab go round inside, never out.
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press(",");
  assert.ok(await visible("#settings-panel"));
  await page.click("#settings-tab-about");
  await page.focus("#settings-close");
  await page.keyboard.press("Shift+Tab");
  assert.ok(await inPanel(), "Shift+Tab on the first stop left the window");
  assert.ok(await lastStop(), "Shift+Tab on the first stop did not go to the last");
  await page.keyboard.press("Tab");
  assert.equal(await focused(), "settings-close", "Tab on the last stop did not go round to the first");
  let round = false;
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press("Tab");
    assert.ok(await inPanel(), `Tab ${i + 1} left the window`);
    if ((await focused()) === "settings-close") round = true;
  }
  assert.ok(round, "Tab never came round");
  // Something putting the keyboard outside: it comes back in.
  await page.focus("#settings-open");
  await until(inPanel, "the keyboard stayed outside the window", 2000);
  // Esc with the keyboard nowhere: it closes all the same.
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press("Escape");
  assert.ok(!(await visible("#settings-panel")), "Esc with the keyboard outside did not close it");
  assert.equal(await focused(), "settings-open");
  // Esc on a drop-down list (News, the summaries' model): it closes all the same.
  await page.keyboard.press(",");
  await page.click("#settings-tab-news");
  await page.focus("#settings-tldr-model");
  assert.equal(await focused(), "settings-tldr-model");
  await page.keyboard.press("Escape");
  assert.ok(!(await visible("#settings-panel")), "Esc on the model list did not close it");
  assert.equal(await focused(), "settings-open");

  // A layer key works underneath (the map changes under the window); the window stays.
  await page.keyboard.press(",");
  const ships = '#toolbar-left [data-layer="ships"]';
  await page.keyboard.press("s");
  await page.waitForFunction((ships) => document.querySelector(ships).getAttribute("aria-pressed") === "false", ships);
  assert.ok(await isOpen(), "a layer key closed it");
  await page.keyboard.press("s");
  await page.waitForFunction((ships) => document.querySelector(ships).getAttribute("aria-pressed") === "true", ships);
  // L brings the Map library forward, in the window.
  await page.keyboard.press("l");
  assert.equal(await attr("#settings-tab-data", "aria-selected"), "true");
  assert.equal(await focused(), "maps-head");
  assert.ok(await isOpen());
  // J: Settings makes way for the Favourites list; Esc closes that.
  await page.keyboard.press("j");
  await page.waitForSelector("#favourites", { state: "visible" });
  assert.ok(!(await isOpen()), "J left Settings over the Favourites list");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#favourites", { state: "hidden" });
  // "/": Settings makes way for the search box.
  await page.keyboard.press(",");
  assert.ok(await isOpen());
  await page.keyboard.press("/");
  await page.waitForSelector('#search[data-open="true"]', { state: "attached" });
  assert.ok(!(await isOpen()), "/ left Settings over the search box");
  assert.equal(await focused(), "search-input");
  await page.keyboard.press("Escape");
  await page.waitForSelector('#search[data-open="false"]', { state: "attached" });
  // Ctrl+F typed in a key box: nothing happens (the half-typed key stays); elsewhere in the window it hands over.
  await page.keyboard.press(",");
  await page.click("#settings-tab-keys");
  await page.fill("#key-input-windy_webcams", "made-up");
  await page.focus("#key-input-windy_webcams");
  await page.keyboard.press("Control+f");
  await sleep(150);
  assert.ok(await isOpen(), "Ctrl+F in a key box closed Settings");
  assert.equal(await page.inputValue("#key-input-windy_webcams"), "made-up");
  assert.notEqual(await attr("#search", "data-open"), "true");
  await page.keyboard.press("Escape");
  assert.equal(await page.inputValue("#key-input-windy_webcams"), "");
  await page.focus("#settings-tab-keys");
  await page.keyboard.press("Control+f");
  await page.waitForSelector('#search[data-open="true"]', { state: "attached" });
  assert.ok(!(await isOpen()), "Ctrl+F left Settings over the search box");
  await page.keyboard.press("Escape");
  await page.waitForSelector('#search[data-open="false"]', { state: "attached" });

  // Over the details panel and a pinned market card (they stay, dimmed, underneath).
  await page.evaluate((id) => window.__maats.bus.emit("fleet:select", { id }), SILVER);
  await page.waitForSelector("#details", { state: "visible" });
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press(",");
  assert.ok(await visible("#settings-panel"));
  const over = await page.evaluate(() => {
    const details = document.getElementById("details").getBoundingClientRect();
    const x = details.left + details.width / 2, y = details.top + details.height / 2;
    const top = document.elementFromPoint(x, y);
    const z = (id) => Number(getComputedStyle(document.getElementById(id)).zIndex);
    return { top: top?.id === "settings-backdrop" || document.getElementById("settings-panel").contains(top),
      card: z("market-card") < z("settings-backdrop") && z("settings-backdrop") < z("settings-panel"),
      tooltip: z("tooltip") > z("settings-panel") };
  });
  assert.deepEqual(over, { top: true, card: true, tooltip: true });
  assert.ok(await page.isVisible("#details"), "the details panel went");
  await shot(page, FOLDER, "k-over-the-details-panel");
  await page.keyboard.press("Escape");
  assert.ok(!(await visible("#settings-panel")));
  assert.equal(await page.evaluate(() => window.__maats.fleet.selectedId), SILVER, "Esc let go of the ship with Settings open");
  await page.keyboard.press("Escape");
  await until(async () => (await page.evaluate(() => window.__maats.fleet.selectedId)) === null, "the second Esc kept the ship");
  assert.deepEqual(external, []);
});
