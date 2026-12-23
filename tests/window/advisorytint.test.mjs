// Travel advice on the map and the country card (docs/ARCHITECTURE.md, "On
// the map and the country card"): the real page in headless Edge against the
// real engine with --source fake, whose made-up travel advice
// (engine/advisories/fake.py) and made-up country shapes
// (engine/data/fake_countries.json) show every state: Russia at the top step,
// Finland at step 3, France, South Africa and Czechia at step 2, Czechia with a
// higher made-up part (stripes), Norway and Australia at step 1, and the
// Netherlands, Greece and the rest with no advice at all.
//
//   - Map colours off at the start; switched on from Settings with Travel
//     advice and Country outlines off, both come on, in that order, and stay;
//   - the colours per step, the stripes for the part, none for no advice,
//     limited to countries with an outline, set again only when they change;
//   - the legend and the government choice; the looks, day and night, the
//     globe, a weather map; markers still clicked first;
//   - the country card's Travel advice in each state (off, none, parts,
//     notices, pages opened by the engine, Show in Travel advice);
//   - remembered over a reload; switched off; small windows; frame times;
//   - no page-policy violation, nothing left this PC, no page error.
//
// A data folder of its own (a COPY of the test map pack, deleted afterwards).
// Every country's advice and shape here is made up. Screenshots go to
// tests/artifacts/advisorytint/.
//
//   cd window && node --test --test-concurrency=1 ../tests/window/advisorytint.test.mjs

import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  frameTimes, freePort, goTo, launchBrowser, LOOK_KEYS, mapSettled, openPage, pictureFacts, shot, sleep, slidesSettled,
  startTestEngine, stopEngine, TEST_HOME, tinyPacks,
} from "./harness.mjs";

const FOLDER = "advisorytint";
const VIEWPORT = { width: 1366, height: 768 };
const TINT = "#settings-advisories-tint-switch";
const BUTTON = "#advisories-tint";
const COUNTRIES = "#settings-countries-switch";
const MAP = "#map";
const COLOURS = { CZ: 2, FI: 3, FR: 2, RU: 4, ZA: 2 };
const DARK = { 2: "#ffdd57", 3: "#ff8c2e", 4: "#ff4848" };
const LIGHT = { 2: "#e0b400", 3: "#e86a00", 4: "#d62828" };
const OPACITY = { ops: [0.30, 0.75], satellite: [0.38, 0.85], terrain: [0.38, 0.80], seabed: [0.38, 0.80] };

let port, home, engine, browser, page, external, errors, items;
const asked = { advisories: 0, open: [] };

async function prepare(p) {
  await p.addInitScript(() => {
    window.__policy = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      window.__policy.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
  });
  p.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/advisories") asked.advisories++;
    if (url.pathname === "/api/open") asked.open.push(request.postDataJSON());
  });
}

// ---------------------------------------------------------------- helpers

const text = async (selector) => ((await page.textContent(selector)) ?? "").replace(/\s+/g, " ").trim();
const attr = (selector, name) => page.getAttribute(selector, name);
const tint = () => page.evaluate(() => window.__maats.countries.probe().tint);
const probe = () => page.evaluate(() => window.__maats.countries.probe());
const engineState = () => page.evaluate(async () => (await (await fetch("/api/state")).json()));
const busState = () => page.evaluate(() => window.__maats.bus.latest("state"));
const pointerAway = () => page.mouse.move(VIEWPORT.width - 340, VIEWPORT.height - 40);

async function until(happened, complaint, ms = 15000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, typeof complaint === "function" ? await complaint() : complaint);
    await sleep(50);
  }
}

async function openDisplay() {
  if (!(await page.isVisible("#settings-panel"))) await page.click("#settings-open");
  await page.click("#settings-tab-display");
}

async function closeSettings() {
  if (await page.isVisible("#settings-panel")) await page.click("#settings-close");
  await until(async () => !(await page.isVisible("#settings-panel")), "Settings did not close");
}

/** Travel advice on or off with the key V. */
async function advice(on) {
  if ((await engineState()).layers.advisories === on) return;
  await pointerAway();
  await page.locator("body").focus();
  await page.keyboard.press("v");
  await until(async () => (await engineState()).layers.advisories === on, `Travel advice did not go ${on ? "on" : "off"}`);
  if (on) {
    await until(async () => (await page.evaluate(() => window.__maats.bus.latest("advisories")?.rows.length ?? 0)) === 19,
      "the made-up advice did not come");
  }
  await slidesSettled(page);
}

async function layer(key, id, on) {
  if ((await engineState()).layers[id] === on) return;
  await pointerAway();
  await page.locator("body").focus();
  await page.keyboard.press(key);
  await until(async () => (await engineState()).layers[id] === on, `${id} did not go ${on ? "on" : "off"}`);
}

/** Country outlines on or off with their switch in Settings, Display. */
async function outlines(on) {
  await openDisplay();
  if ((await attr(COUNTRIES, "aria-checked")) !== String(on)) await page.click(COUNTRIES);
  await until(async () => (await engineState()).settings.countries === on, `Country outlines were not saved ${on}`);
  await closeSettings();
}

/** Waits until the map colours are drawn with what the made-up advice gives (or not drawn). */
async function tintDrawn(drawn = true) {
  await until(async () => {
    const seen = await tint();
    return seen.drawn === drawn && seen.wanted === drawn && (!drawn || Object.keys(seen.colours).length > 0);
  }, async () => `the map colours were not ${drawn ? "drawn" : "taken away"}: ${JSON.stringify(await tint())}`);
}

async function look(key, style) {
  await pointerAway();
  await page.locator("body").focus();
  await page.keyboard.press(key);
  await until(async () => (await page.evaluate(() => window.__maats.bus.latest("map:look")?.style)) === style,
    `the look did not become ${style}`);
  await mapSettled(page);
}

/** The colour the map's own paint property gives a key (the match expression read as the map holds it). */
const paintOf = (key) => page.evaluate((key) => {
  const { map } = window.__maats;
  const colour = map.getPaintProperty("countries-tint", "fill-color");
  if (!Array.isArray(colour)) return null;
  for (let at = 2; at < colour.length - 1; at += 2) if (colour[at] === key) return String(colour[at + 1]).toLowerCase();
  return null;
}, key);

/** Where a point of the earth is on the page. */
const onPage = (lon, lat) => page.evaluate(([lon, lat]) => {
  const { map } = window.__maats;
  const corner = map.getContainer().getBoundingClientRect();
  const here = map.project([lon, lat]);
  return { x: corner.left + here.x, y: corner.top + here.y };
}, [lon, lat]);

/** Opens a country's card from the bus (as a click on it would). */
async function card(key, name) {
  await page.evaluate(([key, name]) => window.__maats.bus.emit("country:select", { key, cc: key.startsWith("A3:") ? null : key,
    name }), [key, name]);
  await until(async () => (await attr("#details", "data-form")) === "country", `${name}'s card did not open`);
  // (The engine's card may call it by another name: Czechia's is "Czech Republic".)
  await until(async () => (await text("#country-title")) !== "" && (await page.evaluate(
    () => window.__maats.bus.latest("country:select")?.key)) === key, `${name}'s card did not show`);
  await until(async () => (await text("#country-advice-words")) !== "" || (await adviceLines()).length > 0,
    `${name}'s card said nothing about travel advice`);
}

const adviceLines = () => page.$$eval("#country-advice > li", (all) => all.map((one) => ({
  gov: one.dataset.gov, words: one.querySelector(".country-advice-words")?.textContent ?? "",
  date: one.querySelector(".country-advice-date")?.textContent ?? null, open: one.querySelector(".country-advice-page") !== null,
  parts: one.querySelector(".country-advice-parts")?.textContent ?? null, reading: one.dataset.reading === "true" })));

/** The map colours switched with the panel's button (the panel must be open). */
async function pressButton(on) {
  if ((await attr(BUTTON, "aria-pressed")) === String(on)) return;
  await page.click(BUTTON);
  await until(async () => (await engineState()).settings.advisories_tint_on === on, `Map colours were not saved ${on}`);
}

function nothingLeftThisPc() {
  assert.deepEqual(external, [], "the page asked for something outside this machine");
}

// ---------------------------------------------------------------- the tests

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  home = mkdtempSync(join(tmpdir(), "maats-advisorytint-"));
  cpSync(join(TEST_HOME, "packs"), join(home, "packs"), { recursive: true });
  // The made-up satellite, terrain and seabed maps (tests/helpers/tinypacks.py): the other looks of tests d and l.
  tinyPacks(join(home, "packs"), "satellite-z10:satellite:10", "terrain-z7:terrain:7", "seabed-z7:seabed:4");
  port = await freePort();
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  ({ page, external, errors, items } = await openPage(browser, port, VIEWPORT, prepare));
  await goTo(page, 20, 50, 2.5);
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  if (home) rmSync(home, { recursive: true, force: true });
});

test("a: Map colours are off at the start: both switches off, nothing in the map, no legend", async () => {
  assert.equal((await engineState()).settings.advisories_tint_on, false);
  await openDisplay();
  assert.equal(await text("#settings-advisories-tint-name"), "Map colours");
  assert.equal(await attr(TINT, "aria-checked"), "false");
  assert.equal(await text(`${TINT} .switch-word`), "Off");
  assert.match(await text("#settings-advisories-tint-words"), /highest whole-country level.*Stripes.*not a military alert or threat level/);
  assert.equal(await text("#settings-advisories-tint-state"), "");
  await closeSettings();
  await advice(true);
  assert.equal(await attr(BUTTON, "aria-pressed"), "false");
  assert.equal(await text(BUTTON), "Map colours");
  assert.equal(await attr(BUTTON, "aria-label"), "Map colours: colour the countries on the map by travel advice");
  assert.ok(await page.isHidden("#advisories-legend"));
  const seen = await tint();
  assert.equal(seen.wanted, false);
  assert.equal(seen.drawn, false);
  assert.deepEqual(seen.order, { tint: -1, stripes: -1 });
  assert.equal(await page.evaluate(() => Boolean(window.__maats.map.getSource("countries-areas"))), false);
  await advice(false);
  nothingLeftThisPc();
});

test("b: on from Settings with Travel advice and Country outlines off: both come on and stay; the order; the legend", async () => {
  const state = await engineState();
  assert.equal(state.layers.advisories, false);
  assert.equal(state.settings.countries, false);
  // Day and night on, to see the colours lie above the night side.
  await pointerAway();
  await page.locator("body").focus();
  await page.keyboard.press("d");
  await openDisplay();
  await page.click(TINT);
  await until(async () => {
    const now = await busState();
    return now.settings.advisories_tint_on && now.settings.countries && now.layers.advisories;
  }, "the switch did not bring Travel advice and Country outlines on");
  // For two seconds, nothing flicks back off (one save after the other, never two at once).
  const started = Date.now();
  while (Date.now() - started < 2000) {
    const now = await busState();
    assert.ok(now.settings.advisories_tint_on && now.settings.countries && now.layers.advisories,
      `a switch flicked off: ${JSON.stringify([now.settings.advisories_tint_on, now.settings.countries, now.layers.advisories])}`);
    assert.equal(await attr(TINT, "aria-checked"), "true");
    await sleep(100);
  }
  const saved = await engineState();
  assert.equal(saved.settings.advisories_on, true);
  assert.equal(saved.settings.countries, true);
  assert.equal(saved.settings.advisories_tint_on, true);
  assert.equal(await text("#style-said"), "Map colours on. Travel advice and Country outlines were switched on for them.");
  await closeSettings();
  await tintDrawn();
  // Where they lie: above the night side, under the countries' own fill and lines, under the borders and names.
  const order = await page.evaluate(() => {
    const { map } = window.__maats;
    const ids = map.getLayersOrder();
    return {
      wx: ids.reduce((last, id, at) => (/^(wxmap$|daynight-)/.test(id) ? at : last), -1),
      tint: ids.indexOf("countries-tint"), stripes: ids.indexOf("countries-tint-stripes"),
      fill: ids.indexOf("countries-fill"), line: ids.indexOf("countries-line"), chosen: ids.indexOf("countries-chosen"),
      first: ids.findIndex((id) => /^boundaries/.test(id) || map.getLayer(id)?.type === "symbol"),
    };
  });
  assert.ok(order.wx >= 0 && order.wx < order.tint && order.tint < order.stripes && order.stripes < order.fill
    && order.fill < order.line && order.line < order.chosen && order.chosen < order.first, JSON.stringify(order));
  // The legend: its title, the four steps, the stripes, what it is not; the three governments followed.
  await until(() => page.isVisible("#advisories-legend"), "the legend did not show");
  assert.equal(await text("#advisories-legend-title"), "Government travel advice");
  assert.deepEqual(await page.$$eval("#advisories-legend-steps li", (all) => all.map((one) => one.textContent.trim())),
    ["No colour: usual care, or no advice published", "Take extra care", "Reconsider travel, or essential travel only",
      "Do not travel"]);
  assert.equal(await text("#advisories-legend-stripes-words"), "Stripes: higher for part of the country — see the country card.");
  assert.equal(await text("#advisories-legend-not"), "Not a military alert or threat level.");
  assert.match(await attr('#advisories-legend-steps li[data-step="3"]', "data-tip"),
    /US: Level 3: Reconsider Travel\. Canada: Avoid non-essential travel\. UK: Advises against all but essential travel to the whole country\./);
  assert.doesNotMatch(await attr('#advisories-legend-steps li[data-step="2"]', "data-tip"), /UK:/);
  assert.deepEqual(await page.$$eval(".advisories-legend-gov", (all) => all.map((one) => [one.textContent, one.getAttribute("aria-pressed")])),
    [["US", "true"], ["Canada", "true"], ["UK", "true"]]);
  assert.equal(await attr(BUTTON, "aria-pressed"), "true");
  assert.equal(await attr(TINT, "aria-checked"), "true");
  await page.keyboard.press("d");
  await shot(page, FOLDER, "b-tint-on");
  nothingLeftThisPc();
});

test("c: one colour per step, only for countries with an outline; set again only when the colours change", async () => {
  await tintDrawn();
  let seen = await tint();
  assert.deepEqual(seen.colours, COLOURS);
  assert.equal(seen.set, "dark");
  for (const [key, step] of Object.entries(COLOURS)) assert.equal(await paintOf(key), DARK[step], key);
  // Advice with no made-up outline: in none of them.
  for (const key of ["EG", "KE", "PE", "YE", "PS", "BR", "IN", "MX", "CN", "TH"]) {
    assert.ok(!(key in seen.colours) && !(key in seen.stripes), key);
  }
  await openDisplay();
  await until(async () => (await text("#settings-advisories-tint-state")) === "5 countries coloured, 1 with stripes.",
    async () => `the line says ${await text("#settings-advisories-tint-state")}`);
  await closeSettings();
  // Finland with the colours, and without.
  await goTo(page, 26, 64, 4);
  await pointerAway();
  await sleep(400);
  const on = await shot(page, FOLDER, "c-finland-on", page.locator(MAP));
  await pressButton(false);
  await tintDrawn(false);
  await sleep(400);
  const off = await shot(page, FOLDER, "c-finland-off", page.locator(MAP));
  assert.ok((await pictureFacts(page, on, off)).changed > 0.05, "the colour of Finland is not seen");
  await pressButton(true);
  await tintDrawn();
  // At rest, through status messages and a pan, and a message with a new rev but the same levels: not set again.
  const rebuilt = (await tint()).rebuilt;
  await page.evaluate(() => window.__maats.map.panBy([200, 80], { duration: 600 }));
  await sleep(3000);
  await page.evaluate(() => {
    const { bus } = window.__maats;
    const brief = bus.latest("advisories");
    bus.emit("advisories", { ...brief, rev: brief.rev + 1 });
  });
  await sleep(500);
  seen = await tint();
  assert.equal(seen.rebuilt, rebuilt, "the colours were set again though nothing changed");
  assert.deepEqual(seen.colours, COLOURS);
  nothingLeftThisPc();
});

test("d: stripes for the part of a country; the images come back after a change of look", async () => {
  let seen = await tint();
  assert.deepEqual(seen.stripes, { CZ: 3 });
  assert.equal(seen.images, true);
  assert.ok(await page.evaluate(() => ["2", "3", "4"].every((step) => window.__maats.map.hasImage(`countries-stripes-${step}`))));
  assert.equal(await page.evaluate(() => {
    const pattern = window.__maats.map.getPaintProperty("countries-tint-stripes", "fill-pattern");
    return Array.isArray(pattern) ? pattern[3] : pattern;
  }), "countries-stripes-3");
  await goTo(page, 15.5, 49.8, 5.5);
  await pointerAway();
  await sleep(400);
  await shot(page, FOLDER, "d-czechia-stripes", page.locator(MAP));
  await look(LOOK_KEYS.satellite, "satellite");
  await until(async () => {
    const now = await tint();
    return now.drawn && now.images && now.set === "light" && now.stripes.CZ === 3;
  }, async () => `the stripes did not come back on Satellite: ${JSON.stringify(await tint())}`);
  assert.equal(await paintOf("FI"), LIGHT[3]);
  await sleep(400);
  await shot(page, FOLDER, "d-czechia-satellite", page.locator(MAP));
  await look(LOOK_KEYS.ops, "ops");
  await until(async () => (await tint()).set === "dark" && (await paintOf("FI")) === DARK[3], "the dark colours did not come back");
  seen = await tint();
  assert.equal(seen.images, true);
  nothingLeftThisPc();
});

test("e: no colour where no government advises, or only at the lowest step", async () => {
  const seen = await tint();
  for (const key of ["NL", "GR", "US", "FJ", "A3:SOL", "TW", "XK", "NO", "AU", "LS", "AQ"]) {
    assert.ok(!(key in seen.colours) && !(key in seen.stripes), key);
  }
});

test("f: the governments the colours follow: left out one at a time, the last one stays", async () => {
  await advice(true);
  const start = (await tint()).rebuilt;
  await page.click('.advisories-legend-gov[data-gov="us"]');
  await until(async () => JSON.stringify((await engineState()).settings.advisories_tint_off) === '["us"]', "US was not left out");
  await until(async () => !("CZ" in (await tint()).stripes), "Czechia kept its US stripes");
  assert.equal((await tint()).rebuilt, start + 1);
  await page.click('.advisories-legend-gov[data-gov="ca"]');
  await until(async () => [...(await engineState()).settings.advisories_tint_off].sort().join() === "ca,us", "Canada was not left out");
  await until(async () => !("FI" in (await tint()).colours), "Finland kept its colour with only the UK followed");
  const seen = await tint();
  assert.deepEqual(seen.colours, { RU: 4 });
  assert.deepEqual(seen.stripes, {});
  assert.equal(seen.rebuilt, start + 2);
  assert.equal(await attr('.advisories-legend-gov[data-gov="uk"]', "aria-disabled"), "true");
  assert.equal(await attr('.advisories-legend-gov[data-gov="uk"]', "data-tip"), "At least one government colours the map");
  // (Pressed all the same: aria-disabled, so the click lands and must change nothing.)
  await page.click('.advisories-legend-gov[data-gov="uk"]', { force: true });
  await sleep(600);
  assert.equal([...(await engineState()).settings.advisories_tint_off].sort().join(), "ca,us", "the last government was left out");
  await shot(page, FOLDER, "f-uk-only", page.locator("#advisories"));
  await page.click('.advisories-legend-gov[data-gov="us"]');
  await page.click('.advisories-legend-gov[data-gov="ca"]');
  await until(async () => (await engineState()).settings.advisories_tint_off.length === 0, "the governments did not come back");
  await until(async () => JSON.stringify((await tint()).colours) === JSON.stringify(COLOURS), "the colours did not come back");
  nothingLeftThisPc();
});

test("g: over a coloured country, a ship is still clicked first; bare land chooses the country", async () => {
  await layer("s", "ships", true);
  await until(async () => [...items.values()].filter((item) => item[1] === 0).length > 100, "the made-up ships did not come");
  let ship = null;
  for (const item of items.values()) {
    if (item[1] !== 0 || item[4] > 1 || item[2] < 59.9 || item[2] > 60.4 || item[3] < 21 || item[3] > 27.4) continue;
    await goTo(page, item[3], item[2], 9);
    const lone = await page.evaluate((id) => {
      const { map, fleet, countries } = window.__maats;
      const here = map.project(fleet.positionOf(id));
      const others = fleet.overlay.pickObjects({ x: here.x - 40, y: here.y - 40, width: 80, height: 80 });
      return { key: countries.keyAt(here.x, here.y), others: others.length };
    }, item[0]);
    if (lone.key === "FI" && lone.others <= 1) {
      ship = item[0];
      break;
    }
  }
  assert.ok(ship, "no made-up ship stands alone inside Finland");
  assert.equal((await tint()).colours.FI, 3);
  const shipAt = () => page.evaluate((id) => {
    const { map, fleet } = window.__maats;
    const corner = map.getContainer().getBoundingClientRect();
    const here = map.project(fleet.positionOf(id));
    return { x: corner.left + here.x, y: corner.top + here.y };
  }, ship);
  let at = await shipAt();
  await page.mouse.move(at.x - 3, at.y - 3);
  await page.mouse.move(at.x, at.y);
  await until(async () => (await page.evaluate(() => window.__maats.bus.latest("fleet:hover")?.id ?? null)) === ship,
    "the ship's hover card did not come over a coloured country");
  assert.equal((await probe()).hovered, null, "a country lit up under the ship");
  await page.mouse.click(at.x, at.y);
  await until(async () => (await page.evaluate(() => window.__maats.bus.latest("fleet:select")?.id ?? null)) === ship,
    "the click did not choose the ship");
  await sleep(700);
  assert.equal((await probe()).chosen, null, "the click on the ship chose the country");
  // Bare Finland near the ship.
  at = await shipAt();
  const bare = await page.evaluate((id) => {
    const { map, fleet, countries } = window.__maats;
    const corner = map.getContainer().getBoundingClientRect();
    const here = map.project(fleet.positionOf(id));
    for (const [dx, dy] of [[0, -120], [-120, -120], [-160, 0], [0, 120], [-120, 120], [120, -120], [0, -200], [160, 0]]) {
      const x = here.x + dx, y = here.y + dy;
      if (countries.keyAt(x, y) !== "FI") continue;
      if (fleet.overlay.pickObjects({ x: x - 20, y: y - 20, width: 40, height: 40 }).length > 0) continue;
      // Not under a panel over the map (the Travel advice panel is open beside it).
      if (!document.elementFromPoint(corner.left + x, corner.top + y)?.closest("#map")) continue;
      return { x: corner.left + x, y: corner.top + y };
    }
    return null;
  }, ship);
  assert.ok(bare, "no bare Finland near the ship");
  await page.mouse.click(bare.x, bare.y);
  await until(async () => (await probe()).chosen?.key === "FI", "the click on coloured Finland did not choose it");
  await until(async () => (await attr("#details", "data-form")) === "country", "Finland's card did not open");
  await pointerAway();
  await page.evaluate(() => window.__maats.bus.emit("fleet:select", null));
  await layer("s", "ships", false);
  await page.keyboard.press("Escape");
  nothingLeftThisPc();
});

test("h: the card with Travel advice off says so, asks nothing, and turns it on", async () => {
  await advice(false);
  await until(async () => (await page.evaluate(() => window.__maats.bus.latest("advisories")?.rev)) === 0, "the advice stayed");
  const askedBefore = asked.advisories;
  await card("FI", "Finland");
  await until(async () => (await text("#country-advice-words")) === "Travel advice is off.", "the card did not say it is off");
  assert.ok(await page.isVisible("#country-advice-on"));
  assert.equal(await text("#country-advice-on"), "Turn on Travel advice");
  assert.equal((await adviceLines()).length, 0);
  assert.ok(await page.isHidden("#country-advice-show"));
  assert.equal(await text("#country-advice-note"), "Government travel advice for travellers, not military alert states.");
  await sleep(1500);
  assert.equal(asked.advisories, askedBefore, "the travel advice was asked for while off");
  assert.equal(await page.evaluate(() => window.__maats.bus.latest("advisories").rows.length), 0);
  // Map colours stay on, but nothing is drawn while Travel advice is off; the Settings line says why.
  await tintDrawn(false);
  await openDisplay();
  assert.equal(await text("#settings-advisories-tint-state"), "Shown while Travel advice is on.");
  await closeSettings();
  await page.focus("#country-advice-on");
  await page.keyboard.press("Enter");
  await until(async () => (await engineState()).layers.advisories === true, "the button did not turn Travel advice on");
  await until(async () => (await adviceLines()).length === 3, "the lines did not come");
  const lines = await adviceLines();
  assert.deepEqual(lines.map((line) => [line.gov, line.words]), [["us", "Level 3: Reconsider Travel"],
    ["ca", "Avoid non-essential travel"], ["uk", "No advice against travel"]]);
  for (const line of lines) {
    assert.match(line.date, /^Updated \d{1,2} \w{3} \d{4}$/);
    assert.equal(line.open, true);
  }
  assert.ok(await page.isHidden("#country-advice-words"));
  assert.ok(await page.isHidden("#country-advice-on"));
  assert.ok(await page.isVisible("#country-advice-show"));
  // The keyboard is not lost when the button hides itself.
  assert.notEqual(await page.evaluate(() => document.activeElement?.tagName), "BODY");
  // The colours come back with the layer, without pressing their switch.
  await tintDrawn();
  await shot(page, FOLDER, "h-card-finland");
  nothingLeftThisPc();
});

test("i: the card where no government advises; a place with no letters of its own", async () => {
  await card("NL", "Netherlands");
  await until(async () => (await text("#country-advice-words")) === "No travel advice published for this country.",
    async () => `the Netherlands: ${await text("#country-advice-words")}`);
  assert.equal((await adviceLines()).length, 0);
  assert.ok(await page.isHidden("#country-advice-show"));
  assert.ok(await page.isHidden("#country-advice-on"));
  await card("A3:SOL", "Somaliland");
  await until(async () => (await text("#country-advice-words"))
    === "Governments publish no travel advice under this place's own name.", async () => `Somaliland: ${await text("#country-advice-words")}`);
  assert.equal((await adviceLines()).length, 0);
});

test("j: the card names the parts of a country; a long list is cut, More shows it whole", async () => {
  await card("CZ", "Czechia");
  await until(async () => (await adviceLines()).length === 3, "Czechia's lines did not come");
  const us = (await adviceLines())[0];
  // The whole country's level first (as the map colours it), with a note that a part is higher.
  assert.equal(us.words, "Level 2: Exercise Increased Caution (higher for part of the country: see Parts)");
  assert.match(us.parts, /^Parts: Made-up mountains: Level 3: Reconsider Travel; Czechia: Level 2: Exercise Increased Caution/);
  assert.equal(await page.locator("#country-advice .country-advice-more").count(), 0);
  // A long list (as a message would bring it): cut on a word with "…", and More shows it whole.
  const kept = await page.evaluate(() => {
    const { bus } = window.__maats;
    const brief = bus.latest("advisories");
    const parts = Array.from({ length: 8 }, (_, n) => [`The made-up district number ${n + 1} of the long names`, 3,
      "Level 3: Reconsider Travel"]);
    const rows = brief.rows.map((row) => (row.key !== "CZ" ? row
      : { ...row, advice: { ...row.advice, us: { ...row.advice.us, parts } } }));
    bus.emit("advisories", { ...brief, rows, rev: brief.rev + 1 });
    return brief;
  });
  await until(async () => (await page.locator("#country-advice .country-advice-more").count()) === 1, "the long list was not cut");
  const cut = (await adviceLines())[0].parts;
  assert.match(cut, /…\s*More$/);
  assert.ok(cut.length < 160, cut);
  await page.focus("#country-advice .country-advice-more");
  await page.keyboard.press("Enter");
  await until(async () => (await attr("#country-advice .country-advice-more", "aria-expanded")) === "true", "More did not unfold");
  assert.match((await adviceLines())[0].parts, /district number 8 of the long names: Level 3: Reconsider Travel Less$/);
  assert.equal(await text("#country-advice .country-advice-more"), "Less");
  await shot(page, FOLDER, "j-card-czechia-parts");
  await page.evaluate((brief) => window.__maats.bus.emit("advisories", { ...brief, rev: brief.rev + 2 }), kept);
  nothingLeftThisPc();
});

test("k: the card's notices and pages open through the engine; Show in Travel advice lights the row", async () => {
  await card("RU", "Russia");
  await until(async () => (await adviceLines()).length === 3, "Russia's lines did not come");
  await until(() => page.isVisible("#country-advice-notices"), "no notices on Russia's card");
  assert.equal(await text("#country-advice-notices .country-advice-head"), "For ships and planes");
  assert.equal(await text("#country-advice-notices .country-advice-note"), "Counts of official notices, not a measure of danger.");
  const notices = await page.$$eval("#country-advice-notices li", (all) => all.map((one) => one.querySelector("span").textContent));
  assert.deepEqual(notices, ["EASA: 2 conflict-zone bulletins for airlines", "FAA: US flight prohibition (NOTAM A9002/26)"]);
  asked.open.splice(0);
  await page.click('#country-advice li[data-gov="us"] .country-advice-page');
  await until(async () => (await text("#country-notice")) === "Opened in your browser.", "the US page was not opened");
  await page.click('#country-advice-notices li[data-kind="easa"] .country-advice-notice-page');
  await until(() => asked.open.length === 2, "the EASA page was not opened");
  assert.deepEqual(asked.open, [{ advisory: "us:RU" }, { advisory: "easa:RU" }]);
  // No address anywhere in the card: the engine keeps them.
  assert.equal(await page.evaluate(() => {
    const form = document.getElementById("country-form");
    const all = [form, ...form.querySelectorAll("*")];
    return all.some((one) => [...one.attributes].some((a) => a.value.includes("advice.example"))
      || one.textContent.includes("advice.example"));
  }), false);
  // Show in Travel advice, by keyboard, unfolds the folded panel and lights the row.
  if ((await attr("#advisories-fold", "aria-expanded")) === "true") await page.click("#advisories-fold");
  assert.equal(await attr("#advisories-fold", "aria-expanded"), "false");
  await page.focus("#country-advice-show");
  await page.keyboard.press("Enter");
  await until(async () => (await attr("#advisories-fold", "aria-expanded")) === "true", "the panel did not unfold");
  await until(async () => (await attr('#advisories-rows li[data-key="RU"]', "data-lit")) === "true", "Russia's row was not lit");
  await shot(page, FOLDER, "k-card-russia");
  nothingLeftThisPc();
});

test("l: each look draws its own opacity and colour set; above the night side; on the globe; over a weather map", async () => {
  await page.keyboard.press("Escape");
  await goTo(page, 2.5, 46.7, 4.5);
  for (const [name, key] of [["ops", LOOK_KEYS.ops], ["satellite", LOOK_KEYS.satellite], ["terrain", LOOK_KEYS.terrain],
    ["seabed", LOOK_KEYS.seabed]]) {
    await look(key, name);
    await until(async () => {
      const now = await tint();
      return now.drawn && JSON.stringify(now.opacity) === JSON.stringify(OPACITY[name]);
    }, async () => `${name}: ${JSON.stringify(await tint())}`);
    const seen = await tint();
    assert.equal(seen.set, name === "ops" ? "dark" : "light");
    assert.equal(await paintOf("FR"), (name === "ops" ? DARK : LIGHT)[2]);
    await pointerAway();
    await sleep(500);
    const on = await shot(page, FOLDER, `l-france-${name}-on`, page.locator(MAP));
    await pressButton(false);
    await tintDrawn(false);
    await sleep(500);
    const off = await shot(page, FOLDER, `l-france-${name}-off`, page.locator(MAP));
    const changed = (await pictureFacts(page, on, off)).changed;
    assert.ok(changed > 0.03, `${name}: the yellow step is not seen (${changed})`);
    await pressButton(true);
    await tintDrawn();
  }
  await look(LOOK_KEYS.ops, "ops");
  // Day and night: the night side under the colours, which keep their opacity.
  await page.keyboard.press("d");
  await until(async () => page.evaluate(() => window.__maats.map.getLayersOrder().some((id) => id.startsWith("daynight-"))),
    "the night side did not come");
  let order = await page.evaluate(() => {
    const ids = window.__maats.map.getLayersOrder();
    return { night: ids.reduce((last, id, at) => (id.startsWith("daynight-") ? at : last), -1), tint: ids.indexOf("countries-tint") };
  });
  assert.ok(order.night < order.tint, JSON.stringify(order));
  assert.deepEqual((await tint()).opacity, OPACITY.ops);
  await page.keyboard.press("d");
  // The globe.
  await page.click("#globe-toggle");
  await until(async () => (await page.evaluate(() => window.__maats.globe().projection)) === "globe", "the globe did not come");
  await mapSettled(page);
  assert.equal((await tint()).drawn, true);
  await shot(page, FOLDER, "l-globe", page.locator(MAP));
  await page.click("#globe-toggle");
  await until(async () => (await page.evaluate(() => window.__maats.globe().projection)) === "mercator", "the flat map did not come back");
  // A weather map lies under the colours.
  await page.click('#toolbar-right button[data-wxmap="temperature"]');
  await until(async () => page.evaluate(() => window.__maats.map.getLayersOrder().includes("wxmap")), "the weather map did not come", 20000);
  order = await page.evaluate(() => {
    const ids = window.__maats.map.getLayersOrder();
    return { wx: ids.indexOf("wxmap"), tint: ids.indexOf("countries-tint") };
  });
  assert.ok(order.wx >= 0 && order.wx < order.tint, JSON.stringify(order));
  await page.click('#toolbar-right button[data-wxmap="temperature"]');
  await until(async () => !(await page.evaluate(() => window.__maats.map.getLayersOrder().includes("wxmap"))), "the weather map stayed");
  nothingLeftThisPc();
});

test("m: small windows: the legend, the switch and the rows fit; the card's section is reachable", async () => {
  await advice(true);
  if ((await attr("#advisories-fold", "aria-expanded")) === "false") await page.click("#advisories-fold");
  await tintDrawn();
  // (800 x 500 is under the smallest window the app opens, 1000 x 600; there the rows' 80 px became 76 when the top
  // and bottom bars grew 9 px in stage R1, DESIGN.md 9.5.)
  for (const [width, height, least] of [[1000, 560, 120], [800, 500, 72], [420, 700, 80]]) {
    await page.setViewportSize({ width, height });
    await sleep(500);
    await slidesSettled(page);
    const facts = await page.evaluate(() => {
      const box = (id) => document.getElementById(id).getBoundingClientRect();
      const legend = box("advisories-legend");
      const button = box("advisories-tint");
      const panel = box("advisories");
      const rows = box("advisories-rows");
      const word = document.querySelector(".advisories-legend-word").getBoundingClientRect();
      return { legend: [legend.top, legend.bottom, legend.left, legend.right], button: [button.top, button.bottom, button.left, button.right],
        panel: [panel.top, panel.bottom, panel.left, panel.right], rows: rows.height, word: word.width,
        tips: [...document.querySelectorAll("#advisories-legend-steps li")].every((one) => one.dataset.tip),
        // (The panel and its legend: the page as a whole is wider than 420 px, as before this round.)
        sideways: ["advisories", "advisories-legend"].some((id) => {
          const one = document.getElementById(id);
          return one.scrollWidth > one.clientWidth + 1;
        }),
        width: innerWidth, height: innerHeight };
    });
    const inside = ([top, bottom, left, right]) => top >= 0 && bottom <= facts.height && left >= 0 && right <= facts.width;
    assert.ok(inside(facts.legend) && inside(facts.button) && inside(facts.panel), `${width}x${height}: ${JSON.stringify(facts)}`);
    assert.ok(facts.rows >= least, `${width}x${height}: the rows have ${facts.rows} px`);
    assert.equal(facts.sideways, false, `${width}x${height}: the panel scrolls sideways`);
    assert.ok(facts.tips);
    if (height < 600) assert.ok(facts.word <= 1, `${width}x${height}: the step words still show`);
    await shot(page, FOLDER, `m-panel-${width}x${height}`);
  }
  for (const [width, height] of [[1000, 560], [1366, 768]]) {
    await page.setViewportSize({ width, height });
    await card("RU", "Russia");
    await until(async () => (await adviceLines()).length === 3, "Russia's lines did not come");
    await sleep(400);
    const facts = await page.evaluate(() => {
      const close = document.getElementById("country-close").getBoundingClientRect();
      const form = document.getElementById("country-form");
      document.getElementById("country-advice-show").scrollIntoView({ block: "nearest" });
      const show = document.getElementById("country-advice-show").getBoundingClientRect();
      const body = form.getBoundingClientRect();
      return { close: close.bottom <= innerHeight && close.right <= innerWidth, show: show.top >= body.top && show.bottom <= body.bottom + 1,
        sideways: form.scrollWidth > form.clientWidth + 1 };
    });
    assert.deepEqual(facts, { close: true, show: true, sideways: false }, `${width}x${height}`);
    await shot(page, FOLDER, `m-card-${width}x${height}`);
  }
  await page.setViewportSize(VIEWPORT);
  await page.keyboard.press("Escape");
  await sleep(300);
});

test("n: remembered over a reload, with a government left out", async () => {
  await page.click('.advisories-legend-gov[data-gov="uk"]');
  await until(async () => JSON.stringify((await engineState()).settings.advisories_tint_off) === '["uk"]', "UK was not left out");
  await page.reload();
  await page.evaluate(() => window.__maats.ready);
  await until(async () => (await page.evaluate(() => window.__maats.bus.latest("advisories")?.rows.length ?? 0)) === 19,
    "the advice did not come back", 20000);
  await tintDrawn();
  await until(() => page.isVisible("#advisories-legend"), "the legend did not come back");
  assert.equal(await attr('.advisories-legend-gov[data-gov="uk"]', "aria-pressed"), "false");
  assert.equal(await attr(BUTTON, "aria-pressed"), "true");
  const settings = (await engineState()).settings;
  assert.equal(settings.advisories_tint_on, true);
  assert.deepEqual(settings.advisories_tint_off, ["uk"]);
  await page.click('.advisories-legend-gov[data-gov="uk"]');
  await until(async () => (await engineState()).settings.advisories_tint_off.length === 0, "UK did not come back");
});

test("o: off takes the colours away and leaves the rest; they follow Travel advice and the outlines", async () => {
  await pressButton(false);
  await tintDrawn(false);
  assert.ok(await page.isHidden("#advisories-legend"));
  let now = await engineState();
  assert.equal(now.layers.advisories, true);
  assert.equal(now.settings.countries, true);
  assert.equal(await page.evaluate(() => Boolean(window.__maats.map.getSource("countries-areas"))), false);
  await pressButton(true);
  await tintDrawn();
  await advice(false);
  await tintDrawn(false);
  await openDisplay();
  assert.equal(await text("#settings-advisories-tint-state"), "Shown while Travel advice is on.");
  assert.equal(await attr(TINT, "aria-checked"), "true");
  await closeSettings();
  await advice(true);
  await tintDrawn();
  await outlines(false);
  await tintDrawn(false);
  await openDisplay();
  assert.equal(await text("#settings-advisories-tint-state"), "Shown while Country outlines are on.");
  await closeSettings();
  await outlines(true);
  await tintDrawn();
  now = await engineState();
  assert.equal(now.settings.advisories_tint_on, true);
  nothingLeftThisPc();
});

test("q: the frame times with the made-up fleet: the same with and without the colours, at rest and panning", async () => {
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
    await goTo(page, 15, 52, 4);
    await pointerAway();
    await sleep(500);
    if (moving) await pan();
    return frameTimes(page, 3.4);
  };
  const better = (one, other) => (!one || other.median < one.median ? other : one);
  let stillWithout, panWithout, stillWith, panWith;
  for (let round = 0; round < 2; round++) {
    await pressButton(false);
    await tintDrawn(false);
    stillWithout = better(stillWithout, await measureOnce(false));
    panWithout = better(panWithout, await measureOnce(true));
    await pressButton(true);
    await tintDrawn();
    stillWith = better(stillWith, await measureOnce(false));
    panWith = better(panWith, await measureOnce(true));
  }
  const said = (one) => `median ${one.median.toFixed(1)} ms, 99th ${one.p99.toFixed(1)} ms`;
  console.log(`frames: at rest without ${said(stillWithout)}, with ${said(stillWith)}; `
    + `panning without ${said(panWithout)}, with ${said(panWith)}`);
  for (const [name, withIt, without] of [["at rest", stillWith, stillWithout], ["panning", panWith, panWithout]]) {
    assert.ok(withIt.median <= without.median + 2,
      `${name}: the map colours cost frames: ${withIt.median.toFixed(1)} ms against ${without.median.toFixed(1)} ms`);
  }
  await layer("s", "ships", false);
  await layer("p", "planes", false);
});

test("p: no page-policy violation, nothing left this PC, and the page reported no error", async () => {
  await mapSettled(page);
  assert.deepEqual(await page.evaluate(() => window.__policy), []);
  assert.deepEqual(errors.filter((error) => /Content Security Policy|Refused to/i.test(error)), []);
  assert.deepEqual(external, []);
  assert.deepEqual(errors.filter((error) => !/^404 for .*\/api\/photo/.test(error)), []);
});
