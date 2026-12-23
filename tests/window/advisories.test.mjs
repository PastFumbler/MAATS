// Travel advice (docs/ARCHITECTURE.md, "Travel advice"): the real page in
// headless Edge against the real engine with --source fake, whose made-up
// travel advice (engine/advisories/fake.py) comes in three columns shaped like
// the US State Department's, Global Affairs Canada's and the UK's FCDO's.
//
//   - off at the start, nothing asked; no switch in the left toolbar (it
//     must still fit): the key V, and a switch in Settings, Display;
//   - one row per country, each government's level on a line of its own, in
//     its own words, with its date and its own page; never a combined number;
//     the UK's line with the parts it names;
//   - sorting and filtering, each government on its own scale, kept in the
//     setting `advisory_view`; the find box; Esc folds the panel;
//   - a country's page opens through the engine (the fake notes it, opens nothing);
//   - nothing flashes on the first answer; a rise to the top level between two
//     answers flashes the alert banner once, and choosing it shows the country;
//   - the credits panel and the bottom strip name the sources as travel advice;
//   - each country's group "For ships and planes": made-up counts of official
//     notices (EASA-, FAA-, NGA- and UKMTO-shaped), apart from the governments'
//     lines, never in the head line or the filters, with their pages opened
//     through the engine; a country with none shows nothing extra;
//   - no page-policy violation, nothing left this PC.
//
// A data folder of its own (a COPY of the test map pack, deleted afterwards).
// Every country's advice here is made up. Screenshots go to tests/artifacts/advisories/.
//
//   cd window && npm run test:window

import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  freePort, goTo, launchBrowser, openPage, shot, sleep, startTestEngine, stopEngine, TEST_HOME,
} from "./harness.mjs";
import { slidesSettled } from "./harness.mjs";

const FOLDER = "advisories";
const VIEWPORT = { width: 1366, height: 768 };
/** The made-up countries (engine/advisories/fake.py). */
const COUNTRIES = 19;

let port, home, engine, browser, page, external, errors;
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
const hidden = async (selector) => { await slidesSettled(page); return page.isHidden(selector); };
const engineState = () => page.evaluate(async () => (await (await fetch("/api/state")).json()));
const pointerAway = () => page.mouse.move(30, 700);
const rowKeys = () => page.$$eval("#advisories-rows > li", (all) => all.map((one) => one.dataset.key));

async function until(happened, complaint, ms = 15000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, typeof complaint === "function" ? await complaint() : complaint);
    await sleep(50);
  }
}

/** The engine's own routes, asked the way the page asks them. */
const ask = (method, path, body) => page.evaluate(async ([method, path, body]) => {
  const reply = await fetch(path, { method, headers: { "Content-Type": "application/json" },
    body: body === null ? undefined : JSON.stringify(body) });
  return { status: reply.status, body: reply.status === 204 ? null : await reply.json() };
}, [method, path, body ?? null]);

/** Travel advice on or off with the key V, and the page told so. */
async function advice(on) {
  if ((await engineState()).layers.advisories === on) return;
  await pointerAway();
  await page.locator("body").focus();
  await page.keyboard.press("v");
  await until(async () => (await engineState()).layers.advisories === on, `Travel advice did not go ${on ? "on" : "off"}`);
  if (on) await until(async () => (await rowKeys()).length === COUNTRIES, "the made-up advice did not come");
  else await until(() => hidden("#advisories"), "the panel did not go");
}

/** What the page holds of the alerts (for a test that fails). */
const whatAlerts = () => page.evaluate(() => {
  const { bus } = window.__maats;
  return `no banner: ${JSON.stringify({ alerts: bus.latest("advisories")?.alerts, rev: bus.latest("advisories")?.rev,
    link: bus.latest("net:link"), layers: bus.latest("state")?.layers, alerts_on: bus.latest("state")?.settings.news_alerts })}`;
});

function nothingLeftThisPc() {
  assert.deepEqual(external, [], "the page asked for something outside this machine");
}

// ---------------------------------------------------------------- the tests

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  // A data folder of the tests' own: the map pack is COPIED (never linked), so deleting it touches nothing else.
  home = mkdtempSync(join(tmpdir(), "maats-advisories-"));
  cpSync(join(TEST_HOME, "packs"), join(home, "packs"), { recursive: true });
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

/** The left toolbar's Travel advice switch. */
const SWITCH = '#toolbar-left [data-layer="advisories"]';

test("a: off at the start, nothing asked; a switch in the left toolbar under Hazards, the key V and a switch in Settings", async () => {
  const state = await engineState();
  assert.equal(state.layers.advisories, false);
  assert.equal(state.settings.advisories_on, false);
  assert.ok(await hidden("#advisories"));
  assert.equal(asked.advisories, 0);
  // The left toolbar's switch, with the other information layers: under Hazards, over Ports and Airports.
  const order = await page.$$eval("#toolbar-left .tool", (all) => all.map((one) => one.dataset.layer));
  assert.deepEqual(order,
    ["ships", "planes", "cameras", "weather", "news", "markets", "races", "hazards", "advisories", "ports", "airports"]);
  assert.equal(await attr(SWITCH, "aria-pressed"), "false");
  assert.equal(await text(`${SWITCH} .tool-value`), "", "a switch that is off says nothing under its name");
  assert.equal(await attr(SWITCH, "data-keys"), "V");
  assert.equal(await attr(SWITCH, "aria-keyshortcuts"), "V");
  assert.match(await attr(SWITCH, "data-tip"), /travel advice/i);
  assert.equal(await page.locator(`${SWITCH} svg.icon use[href="#i-advice"]`).count(), 1);
  // (The start card names no layer and no key any more: it says the map is empty and offers four buttons.)
  assert.equal(await text("#start-words"), "Nothing is on the map yet.");
  // The panel itself is not in a toolbar.
  assert.equal(await page.locator("#toolbar-left #advisories, #toolbar-right #advisories").count(), 0);
  // The switch in Settings, Display.
  await page.click("#settings-open");
  await page.click("#settings-tab-display");
  assert.equal(await attr("#settings-advisories-switch", "aria-checked"), "false");
  assert.equal(await attr("#settings-advisories-switch", "aria-keyshortcuts"), "V");
  assert.match(await text("#settings-advisories-state"), /Off\. Press V/);
  assert.match(await text("#settings-advisories-words"), /not military alert states/);
  await page.click("#settings-advisories-switch");
  await until(async () => (await engineState()).layers.advisories === true, "the Settings switch did not switch it on");
  await until(async () => (await rowKeys()).length === COUNTRIES, "the made-up advice did not come");
  assert.equal(await attr("#settings-advisories-switch", "aria-checked"), "true");
  await until(async () => /19 countries/.test(await text("#settings-advisories-state")), "Settings did not say how many");
  // The left toolbar's switch is the same layer: it went on with it, and counts the countries.
  assert.equal(await attr(SWITCH, "aria-pressed"), "true");
  await until(async () => (await text(`${SWITCH} .tool-value`)) === String(COUNTRIES), "the switch did not count the countries");
  await page.click("#settings-close");
  // Remembered as a setting, so the next start shows it again.
  await until(async () => (await engineState()).settings.advisories_on === true, "advisories_on was not saved");
  await advice(false);
  assert.equal((await engineState()).settings.advisories_on, false);
  nothingLeftThisPc();
});

test("a2: the left toolbar's switch and the key V: one layer, one panel, the Settings switch with them; the toolbar fits", async () => {
  await advice(false);
  await page.click(SWITCH);
  await until(async () => (await engineState()).layers.advisories === true, "the left switch did not switch it on");
  await page.waitForSelector("#advisories", { state: "visible" });
  await until(async () => (await text(`${SWITCH} .tool-value`)) === String(COUNTRIES), "the switch did not count the countries");
  assert.equal(await attr(SWITCH, "aria-pressed"), "true");
  assert.equal(await attr("#settings-advisories-switch", "aria-checked"), "true");
  // Its name for screen readers is the whole one, whatever its look in the compact steps ("Advice").
  assert.match(await page.locator(SWITCH).evaluate((node) => node.textContent.replace(/\s+/g, " ")), /Travel advice/);
  assert.equal(await page.getByRole("button", { name: /^Travel advice/ }).count(), 1);
  await shot(page, FOLDER, "a2-switch-on", page.locator("#toolbar-left"));
  // The key V puts it off again: the switch, the panel and the Settings switch with it.
  await pointerAway();
  await page.locator("body").focus();
  await page.keyboard.press("v");
  await until(async () => (await engineState()).layers.advisories === false, "the key V did not switch it off");
  await until(async () => (await attr(SWITCH, "aria-pressed")) === "false", "the switch did not follow the key V");
  assert.equal(await text(`${SWITCH} .tool-value`), "");
  await page.waitForSelector("#advisories", { state: "hidden" });
  assert.equal(await attr("#settings-advisories-switch", "aria-checked"), "false");
  // And V again on: the switch follows.
  await page.keyboard.press("v");
  await until(async () => (await attr(SWITCH, "aria-pressed")) === "true", "the switch did not follow the key V");
  // Eleven switches that look alike, the whole toolbar in sight, at 1000 x 560 and 1920 x 1080.
  try {
    for (const size of [{ width: 1000, height: 560 }, { width: 1920, height: 1080 }]) {
      await page.setViewportSize(size);
      await sleep(300);
      const seen = await page.evaluate(() => {
        const bar = document.getElementById("toolbar-left");
        const boxes = [...bar.querySelectorAll(".tool")].map((tool) => tool.getBoundingClientRect())
          .map((box) => `${Math.round(box.width)}x${Math.round(box.height)}`);
        return { fits: bar.scrollHeight <= bar.clientHeight, alike: new Set(boxes).size === 1, boxes };
      });
      assert.ok(seen.fits && seen.alike, `the left toolbar at ${size.width} x ${size.height}: ${JSON.stringify(seen)}`);
      await shot(page, FOLDER, `a2-toolbar-${size.width}x${size.height}`, page.locator("#toolbar-left"));
    }
  } finally {
    await page.setViewportSize(VIEWPORT);
  }
  await advice(false);
  nothingLeftThisPc();
});

test("b: one row per country; each government's level on its own line, in its own words; never one number", async () => {
  await advice(true);
  assert.ok(!(await hidden("#advisories")));
  assert.match(await text("#advisories-what"), /Government travel advice for travellers, not military alert states/);
  assert.equal(await text("#advisories-summary"),
    "19 countries · US: 3 at Level 4 · Canada: 2 at Avoid all travel · UK: 2 against all travel to the whole country");
  // By name at the start.
  const keys = await rowKeys();
  assert.equal(keys[0], "AU");
  assert.equal(keys.at(-1), "YE");
  const russia = '#advisories-rows li[data-key="RU"]';
  assert.equal(await text(`${russia} .advisory-name`), "Russia");
  assert.equal(await attr(russia, "data-top"), "true");
  assert.equal(await text(`${russia} .advisory-line[data-gov="us"] .advisory-words`), "Level 4: Do Not Travel");
  assert.equal(await text(`${russia} .advisory-line[data-gov="ca"] .advisory-words`), "Avoid all travel");
  assert.match(await text(`${russia} .advisory-line[data-gov="us"] .advisory-date`), /^Updated \d{1,2} [A-Z][a-z]{2} \d{4}$/);
  assert.equal(await text(`${russia} .advisory-line[data-gov="uk"] .advisory-words`),
    "Advises against all travel to the whole country");
  assert.equal(await attr(`${russia} .advisory-line[data-gov="uk"]`, "data-level"), "4");
  assert.equal(await page.locator(`${russia} .advisory-page`).count(), 3);
  // Egypt: two governments, two levels, side by side and each its own.
  const egypt = '#advisories-rows li[data-key="EG"]';
  assert.equal(await attr(`${egypt} .advisory-line[data-gov="us"]`, "data-level"), "3");
  assert.equal(await attr(`${egypt} .advisory-line[data-gov="ca"]`, "data-level"), "2");
  // The UK's line: its own step (against travel to parts), its own words, and the parts it names.
  assert.equal(await attr(`${egypt} .advisory-line[data-gov="uk"]`, "data-level"), "2");
  assert.equal(await text(`${egypt} .advisory-line[data-gov="uk"] .advisory-words`),
    "Advises against all travel to parts, and all but essential travel to other parts");
  assert.deepEqual(await page.$$eval(`${egypt} .advisory-line[data-gov="uk"] .advisory-parts li`,
    (all) => all.map((one) => one.textContent)),
  ["Made-up border area: Advises against all travel", "Made-up desert: Advises against all but essential travel"]);
  assert.deepEqual(await page.$$eval(`${egypt} .advisory-line`, (all) => all.map((one) => one.dataset.gov)),
    ["us", "ca", "uk"]);
  // A country one government says nothing about says so; nothing is made up in its place.
  assert.match(await text('#advisories-rows li[data-key="PS"] .advisory-line[data-gov="ca"]'), /No advice published/);
  assert.equal(await page.locator('#advisories-rows li[data-key="PS"] .advisory-line[data-gov="ca"] .advisory-page').count(), 0);
  // Nothing anywhere that adds two governments up.
  const all = await text("#advisories");
  assert.doesNotMatch(all.replace("not military alert states", "").replace("Not a military alert or threat level.", ""), /score|combined|average|tension|defcon|military/i);
  assert.match(await text("#advisories-credit"), /Made-up travel advice/);
  await shot(page, FOLDER, "b-panel", page.locator("#advisories"));
  nothingLeftThisPc();
});

test("c: sorting and filtering, each government on its own scale, kept in advisory_view", async () => {
  await advice(true);
  await page.selectOption("#advisories-sort", "us");
  await until(async () => (await engineState()).settings.advisory_view.sort === "us", "the sort was not saved");
  assert.deepEqual((await rowKeys()).slice(0, 3), ["PS", "RU", "YE"]);
  await page.selectOption("#advisories-sort", "ca");
  await until(async () => (await engineState()).settings.advisory_view.sort === "ca", "the sort was not saved");
  assert.deepEqual((await rowKeys()).slice(0, 2), ["RU", "YE"]);
  // Palestine: Canada's column says nothing, so it goes last on Canada's scale.
  assert.equal((await rowKeys()).at(-1), "PS");
  // The UK's own scale: its two "against all travel to the whole country" first, then Peru (the whole
  // country, all but essential), then the countries with parts.
  await page.selectOption("#advisories-sort", "uk");
  await until(async () => (await engineState()).settings.advisory_view.sort === "uk", "the UK sort was not saved");
  assert.deepEqual((await rowKeys()).slice(0, 7), ["RU", "YE", "PE", "EG", "KE", "PS", "TH"]);
  await page.selectOption("#advisories-sort", "changed");
  assert.equal((await rowKeys())[0], "MX");
  // The filters: the US's own level 4, then Canada's own "Avoid all travel".
  assert.equal(await page.locator("#advisories-min-us option").count(), 4);
  assert.match(await text('#advisories-min-ca option[value="3"]'), /Avoid non-essential travel or higher/);
  assert.equal(await page.locator("#advisories-min-uk option").count(), 4);
  assert.match(await text('#advisories-min-uk option[value="2"]'), /Advises against travel to parts or higher/);
  assert.match(await attr("#advisories-min-uk", "aria-label"), /^UK: show only countries at this level of its own scale/);
  await page.selectOption("#advisories-min-us", "4");
  await until(async () => (await engineState()).settings.advisory_view.min?.us === 4, "the filter was not saved");
  assert.deepEqual((await rowKeys()).sort(), ["PS", "RU", "YE"]);
  assert.match(await text("#advisories-summary"), /^3 of 19 countries/);
  await page.selectOption("#advisories-min-ca", "4");
  assert.deepEqual((await rowKeys()).sort(), ["RU", "YE"]);
  // The UK's filter alone: its own least step, judged on its own column only.
  await page.selectOption("#advisories-min-us", "1");
  await page.selectOption("#advisories-min-ca", "1");
  await page.selectOption("#advisories-min-uk", "3");
  await until(async () => (await engineState()).settings.advisory_view.min?.uk === 3, "the UK filter was not saved");
  assert.deepEqual((await rowKeys()).sort(), ["PE", "RU", "YE"]);
  await page.selectOption("#advisories-min-uk", "2");
  assert.deepEqual((await rowKeys()).sort(), ["EG", "KE", "PE", "PS", "RU", "TH", "YE"]);
  // Back to all, by name.
  await page.selectOption("#advisories-min-uk", "1");
  await page.selectOption("#advisories-sort", "name");
  await until(async () => JSON.stringify((await engineState()).settings.advisory_view) === JSON.stringify({ sort: "name" }),
    "the view was not saved back");
  assert.equal((await rowKeys()).length, COUNTRIES);
  // The engine refuses a view it cannot read.
  assert.equal((await ask("PUT", "/api/settings", { advisory_view: { sort: "tension" } })).status, 400);
  errors.splice(0);
  nothingLeftThisPc();
});

test("c2: a status message that arrives before the save is answered does not undo the sort or the filter", async () => {
  await advice(true);
  // Hold the save of the view until the test lets it go.
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  let caught = 0;
  await page.route("**/api/settings", async (route) => {
    if (route.request().method() === "PUT" && "advisory_view" in (route.request().postDataJSON() ?? {})) {
      caught++;
      await held;
    }
    await route.continue();
  });
  try {
    await page.selectOption("#advisories-sort", "us");
    await page.selectOption("#advisories-min-us", "4");
    await until(async () => caught === 1, "the view was never saved");
    // Meanwhile the engine sends a status message (another layer switched): its state still holds the old view.
    assert.equal((await ask("POST", "/api/layers", { ports: true })).status, 200);
    await until(() => page.evaluate(() => window.__maats.bus.latest("state").layers.ports === true),
      "the status message did not come");
    assert.notEqual(await page.evaluate(() => window.__maats.bus.latest("state").settings.advisory_view.sort), "us");
    await sleep(300);
    assert.equal(await page.inputValue("#advisories-sort"), "us");
    assert.equal(await page.inputValue("#advisories-min-us"), "4");
    assert.deepEqual((await rowKeys()).sort(), ["PS", "RU", "YE"]);
    release();
    await until(async () => JSON.stringify((await engineState()).settings.advisory_view)
      === JSON.stringify({ sort: "us", min: { us: 4 } }), "the view was not saved");
    await sleep(300);
    assert.equal(await page.inputValue("#advisories-sort"), "us");
    assert.deepEqual((await rowKeys()).sort(), ["PS", "RU", "YE"]);
  } finally {
    release();
    await page.unrouteAll({ behavior: "wait" });
  }
  await ask("POST", "/api/layers", { ports: false });
  await page.selectOption("#advisories-min-us", "1");
  await page.selectOption("#advisories-sort", "name");
  await until(async () => (await engineState()).settings.advisory_view.sort === "name"
    && !(await engineState()).settings.advisory_view.min, "the view was not saved back");
  nothingLeftThisPc();
});

test("d: the find box; Esc empties it, then folds the panel (the layer stays on)", async () => {
  await advice(true);
  await page.fill("#advisories-find", "nor");
  await until(async () => JSON.stringify(await rowKeys()) === JSON.stringify(["NO"]), "the find box did not find Norway");
  await page.keyboard.press("Escape");
  await until(async () => (await rowKeys()).length === COUNTRIES, "Esc did not empty the find box");
  assert.equal(await page.inputValue("#advisories-find"), "");
  await page.keyboard.press("Escape");
  await until(() => hidden("#advisories-body"), "Esc did not fold the panel");
  assert.equal(await attr("#advisories", "data-folded"), "true");
  assert.equal(await attr("#advisories-fold", "aria-expanded"), "false");
  assert.equal((await engineState()).layers.advisories, true);
  await page.click("#advisories-fold");
  assert.ok(!(await hidden("#advisories-body")));
  nothingLeftThisPc();
});

test("e: a country's own page opens through the engine, never from the page", async () => {
  await advice(true);
  asked.open.length = 0;
  const reply = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/open");
  await page.click('#advisories-rows li[data-key="RU"] .advisory-page[data-gov="ca"]');
  assert.equal((await reply).status(), 204);
  assert.deepEqual(asked.open, [{ advisory: "ca:RU" }]);
  // Nothing the engine does not hold, and nothing while the layer is off.
  assert.equal((await ask("POST", "/api/open", { advisory: "ca:PS" })).status, 404);
  assert.equal((await ask("POST", "/api/open", { advisory: "us:https://example.com" })).status, 404);
  errors.splice(0);
  nothingLeftThisPc();
});

test("f: nothing flashes on the first answer; a rise to the top level flashes once and shows the country", async () => {
  await advice(true);
  await sleep(1000);
  assert.ok(await hidden("#alerts"), "advice that was there already raised a banner");
  // A filter that hides Egypt (Canada's column says "high degree of caution"); then folded: the alert
  // still unfolds the panel on the country, letting the filter go.
  await page.selectOption("#advisories-min-ca", "4");
  await until(async () => !(await rowKeys()).includes("EG"), "the filter did not hide Egypt");
  await page.click("#advisories-fold");
  assert.ok(await hidden("#advisories-body"));
  const rise = await ask("POST", "/api/test/advisories", { rise: true });
  assert.equal(rise.status, 200, JSON.stringify(rise));
  assert.deepEqual(rise.body, { key: "EG", gov: "us" });
  await until(async () => !(await hidden("#alerts")), whatAlerts, 12000);
  assert.equal(await attr("#alerts", "data-count"), "1");
  assert.equal(await attr("#alerts", "data-severity"), "3");
  assert.match(await attr("#alert-open", "data-news"), /^a:us:EG:\d+$/);
  assert.equal(await page.locator("#alert-glyph-use").getAttribute("href"), "#i-advice");
  assert.equal(await text("#alert-title"), "Egypt: US travel advice is now Level 4: Do Not Travel");
  assert.match(await attr("#alert-open", "aria-label"), /Travel advice panel/);
  // Travel advice is not news: the News tab does not count it.
  assert.ok(await hidden("#tab-news-alert"));
  await shot(page, FOLDER, "f-banner", page.locator("#alerts"));
  await page.click("#alert-open");
  await until(async () => (await attr('#advisories-rows li[data-key="EG"]', "data-lit")) === "true",
    "the alert did not show the country");
  assert.ok(!(await hidden("#advisories-body")));
  assert.ok(await hidden("#alerts"));
  assert.equal(await page.inputValue("#advisories-min-ca"), "1");
  // Still lit once the filter's save has gone and come back as a state.
  await until(async () => !(await engineState()).settings.advisory_view.min, "the filter's release was not saved");
  await sleep(800);
  assert.equal(await attr('#advisories-rows li[data-key="EG"]', "data-lit"), "true");
  assert.equal(await attr('#advisories-rows li[data-key="EG"] .advisory-line[data-gov="us"]', "data-level"), "4");
  // Canada's column is its own: the US's rise does not touch it.
  assert.equal(await attr('#advisories-rows li[data-key="EG"] .advisory-line[data-gov="ca"]', "data-level"), "2");
  await shot(page, FOLDER, "f-lit", page.locator("#advisories"));
  // Off and on again: the earlier rise never flashes anew.
  await advice(false);
  await advice(true);
  await sleep(1500);
  assert.ok(await hidden("#alerts"), "the earlier rise flashed again");
  // The test route needs the layer on.
  await advice(false);
  assert.equal((await ask("POST", "/api/test/advisories", { rise: true })).status, 409);
  errors.splice(0);
  nothingLeftThisPc();
});

test("g: the credits panel and the bottom strip name the sources as travel advice", async () => {
  // Off: the light says the sources are not in use, and the credits have no Travel advice group.
  const light = '#sources li[data-source="advisories"]';
  await until(async () => (await page.locator(light).count()) === 1, "no Travel advice light");
  assert.match(await attr(light, "data-tip"), /not in use while Travel advice is off/);
  await advice(true);
  // The three governments' made-up columns and the made-up notices for ships and planes.
  await until(async () => /19 countries from 4 of 4/.test(await text(light)), async () => `the light says ${await text(light)}`);
  assert.match(await attr(light, "data-tip"), /not military alert states/);
  await page.click("#credits-button");
  const group = '#credits-list section[data-group="advisories"]';
  await until(() => page.isVisible(group), "the credits list no Travel advice group");
  assert.match(await text(group), /Travel advice/);
  // The made-up sources are credited as test data, as every --source fake source is.
  assert.match(await text(group), /Test data/);
  await page.keyboard.press("Escape");
  await advice(false);
  nothingLeftThisPc();
});

test("g2: each country's group for ships and planes: counts of official notices, apart, with their own pages", async () => {
  await advice(true);
  const yemen = '#advisories-rows li[data-key="YE"]';
  await until(async () => (await page.locator(`${yemen} .advisory-notice`).count()) === 4,
    "Yemen's notices did not come");
  // The group comes after the three governments' lines, never inside one.
  assert.deepEqual(await page.$$eval(`${yemen} > *`, (all) => all.map((one) => one.className)),
    ["advisory-name", "advisory-line", "advisory-line", "advisory-line", "advisory-notices"]);
  assert.equal(await text(`${yemen} .advisory-notices-head`), "For ships and planes");
  assert.deepEqual(await page.$$eval(`${yemen} .advisory-notice`, (all) => all.map((one) => [one.dataset.kind,
    one.querySelector(".advisory-notice-words").textContent])), [
    ["easa", "EASA: 1 conflict-zone bulletin for airlines"],
    ["faa", "FAA: US flight prohibition (SFAR 901) and 1 security notice"],
    ["nga", "Navigational warnings (NGA): 3 within 200 NM"],
    ["ukmto", "UKMTO: 2 reports in 30 days within 200 NM"],
  ]);
  // NGA's has no page (nothing of NGA's is opened); the others open through the engine.
  assert.deepEqual(await page.$$eval(`${yemen} .advisory-notice-page`, (all) => all.map((one) => one.dataset.kind)),
    ["easa", "faa", "ukmto"]);
  // A country with none shows nothing extra.
  assert.equal(await page.locator('#advisories-rows li[data-key="FR"] .advisory-notices').count(), 0);
  // What the panel says about them: one line above the rows (counts, not a measure of danger); folded out under
  // it, how far, the FAA's areas, and that the data is made up. Folded at first, so that the list keeps its room.
  assert.equal(await text("#advisories-notices-line"),
    "For ships and planes: Counts of official notices, not a measure of danger.");
  assert.equal(await attr("#advisories-notices", "open"), null);
  assert.ok(await hidden("#advisories-notices-more"));
  await page.click("#advisories-notices-line");
  await until(async () => !(await hidden("#advisories-notices-more")), "the notes did not fold out");
  const said = await text("#advisories-notices-more");
  assert.match(said, /within 200 NM of the country's land/);
  assert.match(said, /areas that are no single country: Made-up Gulf/);
  assert.match(said, /made up \(test data\)/);
  await page.click("#advisories-notices-line");
  await until(() => hidden("#advisories-notices-more"), "the notes did not fold back");
  assert.match(await text("#advisories-credit"), /For ships and planes: EASA, FAA, NGA, UKMTO\./);
  // Never in the head line, never a level, never a filter: the head line counts the governments' tops only (the
  // made-up rise of test f included), and the US filter lets through exactly the rows at the US's Level 4.
  const usTop = (await page.$$eval('#advisories-rows .advisory-line[data-gov="us"][data-level="4"]',
    (all) => all.map((one) => one.closest("li").dataset.key))).sort();
  assert.equal(await text("#advisories-summary"), `19 countries · US: ${usTop.length} at Level 4 · Canada: 2 at Avoid all `
    + "travel · UK: 2 against all travel to the whole country");
  assert.equal(await attr(`${yemen} .advisory-notices`, "data-level"), null);
  assert.doesNotMatch(await text(`${yemen} .advisory-notices`), /score|combined|average|tension|level|defcon/i);
  await page.selectOption("#advisories-min-us", "4");
  await until(async () => JSON.stringify((await rowKeys()).sort()) === JSON.stringify(usTop),
    async () => `the US filter showed ${await rowKeys()}, not ${usTop}`);
  await page.selectOption("#advisories-min-us", "1");
  await until(async () => (await rowKeys()).length === COUNTRIES, "the filter did not let go");
  // A notice's page opens through the engine (the fake notes it and opens nothing).
  asked.open.length = 0;
  const reply = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/open");
  await page.click(`${yemen} .advisory-notice-page[data-kind="ukmto"]`);
  assert.equal((await reply).status(), 204);
  assert.deepEqual(asked.open, [{ advisory: "ukmto:YE" }]);
  assert.equal((await ask("POST", "/api/open", { advisory: "nga:YE" })).status, 404);
  assert.equal((await ask("POST", "/api/open", { advisory: "easa:FR" })).status, 404);
  await page.locator(yemen).scrollIntoViewIfNeeded();
  await shot(page, FOLDER, "g2-notices", page.locator("#advisories"));
  // Nothing new flashes the banner for them.
  assert.ok(await hidden("#alerts"));
  await until(async () => (await engineState()).settings.advisory_view.min === undefined, "the filter was not saved back");
  errors.splice(0);
  nothingLeftThisPc();
});

test("g3: on a short window the list keeps its room, the notes folded out or not", async () => {
  await advice(true);
  const height = (selector) => page.$eval(selector, (one) => one.getBoundingClientRect().height);
  try {
    for (const size of [{ width: 800, height: 500 }, { width: 420, height: 700 }]) {
      await page.setViewportSize(size);
      await until(async () => (await height("#advisories-rows")) > 0, "the list is gone");
      // One line above the rows, never a paragraph.
      assert.ok((await height("#advisories-notices")) <= 24, `the notes take ${await height("#advisories-notices")} px`);
      assert.ok((await height("#advisories-rows")) >= 110, `the list has ${await height("#advisories-rows")} px left`);
      // Folded out, they scroll in a few lines of their own and the list still shows a country.
      await page.click("#advisories-notices-line");
      await until(async () => !(await hidden("#advisories-notices-more")), "the notes did not fold out");
      assert.ok((await height("#advisories-notices-more")) <= 90, `the notes take ${await height("#advisories-notices-more")} px`);
      assert.ok((await height("#advisories-rows")) >= 40, `the list has ${await height("#advisories-rows")} px left`);
      await page.click("#advisories-notices-line");
      await until(() => hidden("#advisories-notices-more"), "the notes did not fold back");
    }
  } finally {
    await page.setViewportSize(VIEWPORT);
  }
  assert.deepEqual(errors, []);
  nothingLeftThisPc();
});

test("h: no page-policy violation, no error, nothing left this PC", async () => {
  assert.deepEqual(await page.evaluate(() => window.__policy), []);
  assert.deepEqual(errors.filter((error) => /Content Security Policy|Refused to/i.test(error)), []);
  assert.deepEqual(errors, []);
  nothingLeftThisPc();
});
