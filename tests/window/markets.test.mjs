// The markets ribbon and the credits panel in the window: the real page in
// headless Edge against the real engine with the fake fleet. What these tests
// say is what the WINDOW does with the contract in docs/ARCHITECTURE.md,
// "Markets" and "The credits panel": the sixth switch, the ribbon along the
// bottom with its ticker, the card of a figure, and the panel with every
// credit in full.
//
// WHERE THE FIGURES COME FROM HERE. `--source fake` gives ten fixed made-up
// figures, and those are what the page shows in most of these tests: nothing
// of them is staged, and the first test fails if the engine does not answer
// the markets itself.
//
// A few things are STAGED, because the fake engine cannot do them. Each is
// marked "staged" where it is used:
//
//   - POST /api/open is noted and answered here and never reaches the engine,
//     which would otherwise open a tab in this PC's own browser; window.open
//     is replaced by a recorder for the same reason;
//   - which camera sources have cameras in view (the made-up engine has no cameras to show at world zoom);
//   - figures that change, that fit the ribbon without a ticker, that are of
//     another year, and ones the engine never sends (markup in a name, an
//     address that is not https, a value that is no number): the window must
//     not trust the engine blindly;
//   - status entries as the real sources would give them (credits, links,
//     a source that fails), in place of the fake's, to see the credits panel
//     and the strip with words in them. Every name and address in them is
//     made up, under example.org.
//
//   cd window && npm run test:window
//
// Every step saves a screenshot to tests/artifacts/markets/.

import assert from "node:assert/strict";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  findLoneObject, frameTimes, freePort, launchBrowser, mapSettled, openPage, shot, sleep, startTestEngine,
  stopEngine, TEST_HOME, whereOnScreen,
} from "./harness.mjs";
import { slidesSettled } from "./harness.mjs";

const FOLDER = "markets";
/** The smallest window MAATS is meant for: the ribbon must be readable in it. */
const VIEWPORT = { width: 1366, height: 768 };
const IDS = ["brent", "wti", "natgas", "diesel", "jet", "usd-eur", "usd-gbp", "usd-jpy", "usd-cny", "usd-index"];
const UP = "▲", DOWN = "▼";

const DAY_MS = 86400000;
const dayBack = (days) => new Date(Date.now() - days * DAY_MS).toISOString().slice(0, 10);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September",
  "October", "November", "December"];
/** "24 Nov" as the ribbon writes a day of this year, and "24 November 2026" as the card does. */
const shortDay = (date) => `${Number(date.slice(8))} ${MONTHS[Number(date.slice(5, 7)) - 1]}`;
const longDay = (date) => `${Number(date.slice(8))} ${MONTHS_LONG[Number(date.slice(5, 7)) - 1]} ${date.slice(0, 4)}`;

/** staged: one made-up figure in the contract's shape. */
function figure(id, more = {}) {
  return {
    id, short: id, name: `Made-up figure ${id}`, group: "energy", value: 10, unit: "USD/bbl", decimals: 2,
    previous: 9.5, previous_date: dayBack(2), change: 0.5, change_pct: 5.26, date: dayBack(1), age_days: 1, age: "new",
    credit: "Source: Example Agency", credit_link: "https://prices.example.org/figure", source: "Example Agency",
    source_id: "example-prices", note: null, ...more,
  };
}

/** staged: status entries as real sources would give them. Every name and address is made up. */
const entry = (id, label, kind, more = {}) => ({
  id, label, kind, state: "live", detail: "", count: 3, age: 60, credit: label, link: `https://${id}.example.org/`,
  credit_detail: `${label}: the full wording its terms ask for.`, ...more,
});
const STAGED_SOURCES = [
  entry("example-ais", "Example AIS", "ships", { credit_detail: "Ship positions: Example AIS, with data from others." }),
  entry("example-adsb", "Example ADS-B", "planes"),
  entry("example-roads", "Example road cameras", "cameras", { licence: "CC BY 4.0", enabled: true }),
  entry("example-harbour", "Example harbour cameras", "cameras", { licence: "Example terms", enabled: true }),
  entry("example-unused", "Example unused cameras", "cameras", { state: "off", enabled: false }),
  entry("example-meteo", "Weather data by Example-Meteo", "weather"),
  entry("example-alerts", "Example alerts", "news"),
  entry("press-example-daily", "Example Shipping Daily", "news", { link: "https://daily.example.com/" }),
  entry("press-example-quiet", "Example Quiet Weekly", "news", { count: 0 }),
  entry("example-prices", "Example energy prices", "markets", { credit: "Example Agency", count: 5,
    credit_detail: "Source: Example Agency, oil, gas and fuel spot prices." }),
  entry("example-rates", "Example exchange rates", "markets", { credit: "Example Bank", count: 4,
    credit_detail: "Exchange rates: Example Bank, recalculated per US dollar by Planeteer - MAATS." }),
  entry("example-index", "Example dollar index", "markets", { credit: "Example Board", count: 0, state: "error",
    detail: "The Example Board did not answer. Trying again in 15 minutes." }),
];

function makeStage() {
  const stage = {
    /** What the page asked for. */
    asked: { markets: [], layers: [], open: [] },
    /** The last report of every ship and plane the engine sent, by id. */
    objects: new Map(),
    /** The last "markets" message and status the engine itself sent. */
    lastMarkets: null,
    lastStatus: null,
    socket: null,
    /** staged: status entries in place of the engine's, or null for the engine's own. */
    sources: null,
    /** staged: layers said to be on besides the engine's own (so that their credits have something to say). */
    layers: {},
    /** staged: while true the engine's own "markets" messages are kept from the page (staged figures are on show). */
    holding: false,

    status(real) {
      if (!stage.sources) return real;
      return { layers: { ...real.layers, ...stage.layers }, sources: stage.sources };
    },
    send(message) {
      stage.socket?.send(JSON.stringify(message));
    },
    /** staged: makes the page see these status entries, now and with every status that follows. */
    async setSources(sources, layers = {}) {
      stage.sources = sources;
      stage.layers = layers;
      if (stage.lastStatus) stage.send({ t: "status", ...stage.status(stage.lastStatus) });
    },
    /** staged: makes the page see these figures, as if the engine's had changed. */
    figures(figures, rev) {
      stage.holding = true;
      stage.send({ t: "markets", rev, figures });
    },
    /** Back to what the engine really holds. */
    restore() {
      stage.holding = false;
      if (stage.lastMarkets) stage.send({ ...stage.lastMarkets, rev: stage.lastMarkets.rev + 900 });
    },
  };

  stage.install = async (page) => {
    await page.routeWebSocket(/\/ws$/, (socket) => {
      const server = socket.connectToServer();
      stage.socket = socket;
      server.onMessage((text) => {
        const message = JSON.parse(text);
        if (message.t === "upd") for (const item of message.items) stage.objects.set(item[0], item);
        if (message.t === "gone") for (const id of message.ids) stage.objects.delete(id);
        if (message.t === "markets") {
          stage.lastMarkets = message;
          if (stage.holding) return;
        }
        if (message.t !== "status") return socket.send(text);
        stage.lastStatus = { layers: message.layers, sources: message.sources };
        socket.send(JSON.stringify({ t: "status", ...stage.status(stage.lastStatus) }));
      });
      socket.onMessage((text) => server.send(text));
    });
    await page.route(/\/api\/state$/, async (route) => {
      const real = await (await route.fetch()).json();
      stage.lastStatus = { layers: real.layers, sources: real.sources };
      await route.fulfill({ json: { ...real, ...stage.status(real) } });
    });
    await page.route(/\/api\/layers$/, async (route) => {
      stage.asked.layers.push(route.request().postDataJSON());
      await route.continue();
    });
    await page.route(/\/api\/markets$/, async (route) => {
      stage.asked.markets.push(Date.now());
      await route.continue();
    });
    // staged, always: nothing may open a tab in this PC's browser.
    await page.route(/\/api\/open$/, async (route) => {
      stage.asked.open.push(route.request().postDataJSON());
      await route.fulfill({ status: 204 });
    });
    await page.addInitScript(() => {
      window.__openedByPage = [];
      window.open = (...what) => { window.__openedByPage.push(what); return null; };
      // What the bus carried, for the tests that say "this touched nothing".
      window.__heard = [];
    });
  };
  return stage;
}

// ---------------------------------------------------------------- the tests

let port, engine, browser, page, external, errors, stage;

const save = (name, locator) => shot(page, FOLDER, name, locator);
const text = async (selector) => (await page.textContent(selector)).replace(/\s+/g, " ").trim();
const attr = (selector, name) => page.getAttribute(selector, name);
const visible = async (selector) => { await slidesSettled(page); return page.isVisible(selector); };
const hidden = async (selector) => { await slidesSettled(page); return page.isHidden(selector); };
const rectOf = (selector) => page.locator(selector).first().evaluate((node) => {
  const box = node.getBoundingClientRect();
  return { left: box.left, top: box.top, right: box.right, bottom: box.bottom, width: box.width, height: box.height };
});
const figures = () => page.evaluate(() => window.__maats.markets.figures());
const moving = () => page.evaluate(() => window.__maats.markets.moving());
const ribbon = (name) => attr("#markets", `data-${name}`);
const own = (id) => `#markets-track li:not([data-copy]) > button.market[data-figure="${id}"]`;
const ownIds = () => page.$$eval("#markets-track li:not([data-copy]) > button.market", (all) => all.map((one) => one.dataset.figure));
const tracked = () => page.evaluate(() => ({ id: window.__maats.fleet.selectedId, following: window.__maats.fleet.following }));
const view = () => page.evaluate(() => {
  const { map } = window.__maats;
  return [map.getCenter().lng, map.getCenter().lat, map.getZoom()].map((n) => Number(n.toFixed(6)));
});
const dock = () => page.evaluate(() => {
  const panel = document.getElementById("details");
  return { hidden: panel.hidden, tab: panel.dataset.tab, form: panel.dataset.form };
});
/** How far the list has moved, in pixels: read from the browser's own animation, not worked out by the page. */
const trackLeft = () => page.evaluate(() => document.getElementById("markets-track").getBoundingClientRect().left);

const roundWidth = () => page.evaluate(() => Number(document.getElementById("markets-track").dataset.round));

async function until(happened, complaint) {
  const deadline = Date.now() + 10000;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, complaint);
    await sleep(50);
  }
}

/** Starts listening to the bus events that would mean something was disturbed. */
async function listen() {
  await page.evaluate(() => {
    window.__heard = [];
    if (window.__listening) return;
    window.__listening = true;
    for (const event of ["fleet:select", "camera:select", "news:select", "market:select", "layers:set"]) {
      window.__maats.bus.on(event, (payload) => window.__heard.push([event, payload]));
    }
  });
}
const heard = () => page.evaluate(() => window.__heard);

/**
 * Puts the pointer on a figure. The ticker moves, so the pointer first comes
 * to rest on the ribbon's own sign (which stops it), then goes to the figure,
 * or to its copy if that is the one in sight.
 */
async function pointAt(id) {
  const label = await rectOf(".markets-label");
  await page.mouse.move(label.left + label.width / 2, label.top + label.height / 2);
  await until(async () => !(await moving()), "the ticker did not stop under the pointer");
  const find = () => page.evaluate((id) => {
    const room = document.getElementById("markets-view").getBoundingClientRect();
    const all = [...document.querySelectorAll(`#markets-track button.market[data-figure="${id}"]`)];
    for (const button of all) {
      const box = button.getBoundingClientRect();
      const left = Math.max(box.left, room.left + 30), right = Math.min(box.right, room.right - 30);
      if (right - left > 20) return { x: (left + right) / 2, y: box.top + box.height / 2 };
    }
    // Out of sight: how far the wheel must push the figures to bring it to the left end.
    return all.length ? { push: Math.round(all[0].getBoundingClientRect().left - room.left - 60) } : null;
  }, id);
  let at = await find();
  if (at && "push" in at) {
    // Half the round is out of sight at any moment. The wheel over the held ribbon brings the figure, as a user would.
    await page.mouse.wheel(0, at.push);
    await until(async () => { at = await find(); return at !== null && !("push" in at); }, `the wheel did not bring ${id} into sight`);
  }
  assert.ok(at, `the figure ${id} is not on the ribbon`);
  await page.mouse.move(at.x - 3, at.y);
  await page.mouse.move(at.x, at.y);
  return at;
}

async function pointAway() {
  await page.mouse.move(600, 300);
}

/**
 * staged: says which camera sources have cameras on the map, in place of the
 * camera layer (which, out at world zoom with the made-up engine, has none and
 * says so again with every status). null gives the word back to the layer.
 */
async function camerasInView(told) {
  await page.evaluate((told) => {
    const { bus } = window.__maats;
    window.__busEmit ??= bus.emit;
    if (told === null) {
      bus.emit = window.__busEmit;
      bus.emit("cameras:shown", { count: 0, more: false, sources: [] });
      return;
    }
    bus.emit = (event, payload) => window.__busEmit.call(bus, event, event === "cameras:shown" ? told : payload);
    bus.emit("cameras:shown", told);
  }, told);
}

function nothingLeftThisPc() {
  assert.deepEqual(external, [], "the page asked for something outside this machine");
}

async function openCredits() {
  await page.click("#credits-button");
  await page.waitForSelector('#credits-panel[data-open="true"]', { state: "visible" });
  await slidesSettled(page);
}
const groupNames = () => page.$$eval("#credits-list section.credits-group", (all) => all.map((one) => one.dataset.group));
const groupLines = (name) => page.$$eval(`#credits-list section[data-group="${name}"] li`, (all) => all.map((line) => ({
  cls: line.className, source: line.dataset.source ?? null, inview: line.dataset.inview ?? null,
  words: line.querySelector(".credit-words")?.textContent ?? line.textContent,
  licence: line.querySelector(".credit-licence")?.textContent ?? null,
  link: line.querySelector("a.credit-link") ? [line.querySelector("a.credit-link").textContent,
    line.querySelector("a.credit-link").getAttribute("href"), line.querySelector("a.credit-link").target,
    line.querySelector("a.credit-link").rel] : null,
})));

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  rmSync(join(TEST_HOME, "settings.json"), { force: true });
  port = await freePort();
  engine = await startTestEngine(port);
  browser = await launchBrowser();
  stage = makeStage();
  ({ page, external, errors } = await openPage(browser, port, VIEWPORT, stage.install));
  // These tests are about the window WITH the real engine: they must not pass
  // quietly if the engine's markets ever go missing.
  assert.ok("markets" in stage.lastStatus.layers, "the engine does not answer the markets: /api/state has no \"markets\" layer");
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
});

test("a: Markets is a sixth switch, off at the start; the ribbon takes no room and nothing is asked for", async () => {
  await mapSettled(page);
  const button = '#toolbar-left [data-layer="markets"]';
  assert.equal(await attr(button, "aria-pressed"), "false");
  assert.equal(await text(`${button} .tool-value`), "");
  assert.equal(await attr(button, "data-keys"), "M");
  assert.equal(await attr(button, "data-tip"), "Show or hide oil prices and the dollar, in a ribbon at the bottom");
  // Eleven switches that look alike (Races, Hazards, Travel advice, Ports and Airports came after it): same size, an icon each.
  const boxes = await page.evaluate(() => [...document.querySelectorAll("#toolbar-left .tool")].map((tool) => {
    const box = tool.getBoundingClientRect();
    return [Math.round(box.width), Math.round(box.height), tool.querySelectorAll("svg.icon use").length];
  }));
  assert.equal(boxes.length, 11);
  assert.ok(boxes.every((box) => String(box) === String(boxes[0])), `the switches differ: ${JSON.stringify(boxes)}`);
  assert.equal(await page.locator("#i-markets").count(), 1);

  // Hidden, the ribbon takes no room: the map reaches down to the bottom strip.
  assert.ok(await hidden("#markets"));
  assert.ok(await hidden("#market-card"));
  const map = await rectOf("#map"), strip = await rectOf("#strip-bottom");
  assert.ok(Math.abs(map.bottom - strip.top) < 0.6, `the map ends at ${map.bottom}, the strip begins at ${strip.top}`);
  assert.deepEqual(await figures(), []);
  assert.equal(await moving(), false);
  // One light for all markets sources, off.
  assert.equal(await page.locator('#sources li[data-source="markets"]').count(), 1);
  assert.equal(await attr('#sources li[data-source="markets"]', "data-state"), "off");
  assert.match(await attr('#sources li[data-source="markets"]', "data-tip"), /not in use while Markets is off/);
  // The Credits button is always there; its panel is closed.
  assert.ok(await visible("#credits-button"));
  assert.equal(await text("#credits-button"), "Credits");
  assert.equal(await attr("#credits-button", "aria-expanded"), "false");
  assert.equal(await attr("#credits-button", "aria-controls"), "credits-panel");
  assert.equal(await attr("#credits-button", "data-tip"), "Who the data on show comes from");
  assert.ok(await hidden("#credits-panel"));
  assert.equal(await attr("#credits-panel", "data-open"), "false");
  await sleep(600);
  assert.deepEqual(stage.asked.markets, [], "the figures were asked for before the layer was switched on");
  await save("a-off");
  nothingLeftThisPc();
});

test("b: the key M brings the ribbon with ten figures, each with its date; the map gives it its line and nothing jumps", async () => {
  const mapBefore = await rectOf("#map"), stripBefore = await rectOf("#strip-bottom");
  const leftBar = await rectOf("#toolbar-left");
  await page.keyboard.press("m");
  await page.waitForFunction(() => window.__maats.markets.figures().length === 10);
  assert.deepEqual(stage.asked.layers.at(-1), { markets: true });
  assert.equal(await attr('#toolbar-left [data-layer="markets"]', "aria-pressed"), "true");
  await until(async () => (await text('#toolbar-left [data-layer="markets"] .tool-value')) === "10", "the switch never said 10");
  assert.ok(await visible("#markets"));
  assert.equal(await attr("#markets", "role"), "region");
  assert.equal(await attr("#markets", "aria-label"), "Market figures");
  assert.ok(await hidden("#markets-empty"));
  assert.ok(await hidden("#start-hint"));

  // The ribbon is one line, the full width of the window, directly above the bottom strip.
  const band = await rectOf("#markets"), map = await rectOf("#map"), strip = await rectOf("#strip-bottom");
  assert.equal(band.left, 0);
  assert.equal(band.width, VIEWPORT.width);
  assert.ok(band.height > 20 && band.height < 34, `the ribbon is ${band.height} px high`);
  assert.ok(Math.abs(band.bottom - strip.top) < 0.6 && Math.abs(map.bottom - band.top) < 0.6);
  // Nothing else moved: the strip and the top of the map stand where they stood; the map gave up exactly the ribbon's line.
  assert.deepEqual([strip.top, strip.height, map.top, map.left, map.width],
    [stripBefore.top, stripBefore.height, mapBefore.top, mapBefore.left, mapBefore.width]);
  assert.ok(Math.abs(mapBefore.height - map.height - band.height) < 0.6);
  assert.deepEqual(await rectOf("#toolbar-left").then((box) => [box.top, box.left, box.width]),
    [leftBar.top, leftBar.left, leftBar.width]);
  // The map itself took the new height (no stale strip of old picture under it).
  await page.waitForFunction(() => Math.abs(window.__maats.map.getCanvas().getBoundingClientRect().height
    - document.getElementById("map").getBoundingClientRect().height) < 1);

  // The ten figures of the contract, in its fixed order, energy first.
  assert.deepEqual(await ownIds(), IDS);
  const shown = await page.$$eval("#markets-track li:not([data-copy]) > button.market", (all) => all.map((one) => ({
    id: one.dataset.figure, group: one.dataset.group, dir: one.dataset.dir, age: one.dataset.age,
    name: one.querySelector(".market-name").textContent, value: one.querySelector(".market-value").textContent,
    unit: one.querySelector(".market-unit").textContent, unitShown: !one.querySelector(".market-unit").hidden,
    change: one.querySelector(".market-change").textContent, date: one.querySelector(".market-date").textContent,
    day: one.querySelector(".market-date").dateTime, label: one.getAttribute("aria-label"),
  })));
  const held = await figures();
  const by = Object.fromEntries(shown.map((one) => [one.id, one]));
  assert.deepEqual(shown.map((one) => [one.name, one.value, one.unit, one.dir]), [
    ["Brent", "80.25", "USD/bbl", "up"], ["WTI", "76.10", "USD/bbl", "down"], ["Nat gas", "3.30", "USD/MMBtu", "flat"],
    ["Diesel", "2.450", "USD/gal", "up"], ["Jet fuel", "2.200", "USD/gal", "none"], ["USD/EUR", "0.9200", "EUR", "up"],
    ["USD/GBP", "0.7800", "GBP", "down"], ["USD/JPY", "150.25", "JPY", "up"], ["USD/CNY", "7.1000", "CNY", "up"],
    ["USD index", "120.50", "index", "down"],
  ]);
  // Up and down are said by an arrow and a sign, never by colour alone.
  assert.equal(by.brent.change, `${UP}+0.35 (+0.44 %)`);
  assert.equal(by.wti.change, `${DOWN}-0.90 (-1.17 %)`);
  // A figure that did not move says so in a word ("= 0.00" read as one more figure).
  assert.equal(by.natgas.change, "=unchanged");
  assert.equal(by.jet.change, "");
  assert.equal(by["usd-gbp"].change, `${DOWN}-0.0025 (-0.32 %)`);
  // The unit stands beside the figure, except where the name already says it.
  assert.deepEqual(shown.map((one) => one.unitShown), [true, true, true, true, true, false, false, false, false, false]);
  // EVERY figure carries the day it is for, as the engine gave it; none is shown as live.
  for (const one of held) {
    assert.equal(by[one.id].day, one.date);
    assert.equal(by[one.id].date, shortDay(one.date), `${one.id} shows the wrong day`);
    assert.equal(by[one.id].age, one.age);
    assert.match(by[one.id].label, new RegExp(`figure of ${Number(one.date.slice(8))} [A-Z][a-z]+`));
  }
  assert.deepEqual(shown.map((one) => one.age), ["days", "days", "days", "days", "days", "new", "new", "new", "new", "old"]);
  assert.equal(by.brent.label, `Brent, 80.25 US dollars a barrel, up 0.35 since the day before, figure of ${longDay(held[0].date).replace(/ \d{4}$/, "")}`);
  assert.match(by["usd-index"].label, /older than usual$/);
  // The date's colour says how old: quiet for a daily figure, plain for one days old, lit for one later than usual.
  const colour = (id, part) => page.locator(`${own(id)} ${part}`).evaluate((node) => getComputedStyle(node).color);
  const dateNew = await colour("usd-eur", ".market-date"), dateDays = await colour("brent", ".market-date");
  const dateOld = await colour("usd-index", ".market-date");
  assert.notEqual(dateNew, dateDays);
  assert.notEqual(dateOld, dateDays);
  assert.equal(dateDays, await colour("brent", ".market-name"));
  assert.notEqual(await colour("usd-index", ".market-value"), await colour("brent", ".market-value"), "an old figure is not dimmed");
  assert.notEqual(await colour("brent", ".market-change"), await colour("wti", ".market-change"), "up and down share a colour");

  // The strip: ONE light for the markets, and the made-up data is called made-up.
  assert.equal(await attr('#sources li[data-source="markets"]', "data-state"), "live");
  assert.match(await attr('#sources li[data-source="markets"]', "data-tip"),
    /^10 market figures from 1 of 1 source: Test markets\. None of these figures is live/);
  assert.equal(await page.locator('#sources li[data-source="fake-markets"]').count(), 0);
  assert.ok(await visible("#credits .credit-test"));
  // Whose figures these are stays in sight at the right end of the ribbon, and does not move.
  assert.equal(await text("#markets-sources"), "Sources: Test markets");
  const sourcesBox = await rectOf("#markets-sources");
  assert.ok(sourcesBox.right <= VIEWPORT.width && sourcesBox.width > 60);
  await save("b-ribbon");
  await save("b-ribbon-only", page.locator("#markets"));
  nothingLeftThisPc();
});

test("c: ten figures do not fit at 1366: the ribbon runs as a ticker, one animation the browser runs by itself", async () => {
  await pointAway();
  assert.equal(await ribbon("ticker"), "true");
  await until(moving, "the ticker is not moving");
  assert.equal(await ribbon("moving"), "true");
  // The list is followed by ONE copy of itself, for the eye only.
  const copies = await page.$$eval("#markets-track li[data-copy]", (all) => all.map((item) => [
    item.getAttribute("aria-hidden"), item.firstElementChild.tabIndex, item.firstElementChild.dataset.figure]));
  assert.deepEqual(copies.map((copy) => copy[2]), IDS);
  assert.ok(copies.every((copy) => copy[0] === "true" && copy[1] === -1));
  assert.equal(await page.locator("#markets-track li").count(), 20);

  // One CSS animation of the transform, running; a round is exactly from a figure to its copy.
  const facts = await page.evaluate(() => {
    const track = document.getElementById("markets-track");
    const [first, copy] = track.querySelectorAll('button[data-figure="brent"]');
    const animations = track.getAnimations();
    const timing = animations[0]?.effect.getComputedTiming();
    return {
      animations: animations.length, name: animations[0]?.animationName, state: animations[0]?.playState,
      seconds: timing ? timing.duration / 1000 : 0, forever: timing?.iterations === Infinity,
      round: copy.getBoundingClientRect().left - first.getBoundingClientRect().left,
      shift: getComputedStyle(track).getPropertyValue("--ticker-shift").trim(),
      others: document.getAnimations().filter((one) => one.playState === "running").length,
      room: document.getElementById("markets-view").clientWidth,
      overflow: getComputedStyle(document.getElementById("markets-view")).overflowX,
    };
  });
  assert.equal(facts.animations, 1);
  assert.equal(facts.name, "ticker");
  assert.equal(facts.state, "running");
  assert.ok(facts.forever);
  assert.match(facts.shift, /^-[\d.]+px$/);
  assert.ok(Math.abs(parseFloat(facts.shift) + facts.round) < 0.01, `a round is ${facts.round} px, the animation goes ${facts.shift}`);
  assert.ok(facts.round > facts.room, "the figures fit after all");
  // About 40 px a second.
  const speed = facts.round / facts.seconds;
  assert.ok(Math.abs(speed - 40) < 0.5, `the ticker goes ${speed.toFixed(1)} px a second`);
  assert.equal(facts.overflow, "clip");
  // It really moves, to the left, at that pace (measured on the page, over two seconds).
  const startLeft = await trackLeft(), started = Date.now();
  await sleep(2000);
  const went = startLeft - (await trackLeft()), seconds = (Date.now() - started) / 1000;
  const wrapped = went < 0 ? went + facts.round : went;
  assert.ok(Math.abs(wrapped / seconds - 40) < 8, `it moved ${wrapped.toFixed(0)} px in ${seconds.toFixed(2)} s`);

  // The whole list passes: after a round's worth of time every figure has been in sight. (Checked by sum, not by waiting:
  // a figure and its copy are never further apart than one round, and the room is narrower than a round.)
  // No page script runs per frame for it: nothing of the ribbon is written to while it moves.
  const writes = await page.evaluate(() => new Promise((resolve) => {
    let seen = 0;
    const watcher = new MutationObserver((list) => { seen += list.length; });
    watcher.observe(document.getElementById("markets"), { attributes: true, childList: true, subtree: true, characterData: true });
    setTimeout(() => { watcher.disconnect(); resolve(seen); }, 2500);
  }));
  assert.equal(writes, 0, "the page wrote to the ribbon while the ticker ran");
  await save("c-ticker");
  nothingLeftThisPc();
});

test("d: pointing at a figure stops the ticker and shows its card; leaving takes it away and the ticker goes on", async () => {
  await listen();
  await pointAt("diesel");
  await page.waitForSelector("#market-card", { state: "visible" });
  assert.equal(await moving(), false);
  assert.equal(await ribbon("ticker"), "true");
  assert.equal(await attr("#market-card", "data-figure"), "diesel");
  assert.equal(await attr("#market-card", "data-pinned"), "false");
  const held = Object.fromEntries((await figures()).map((one) => [one.id, one]));
  assert.equal(await text("#market-card-name"), "Diesel, New York Harbor ultra-low-sulfur No 2, spot price");
  assert.equal(await text("#market-card-value"), "2.450 USD/gal");
  // The day in full, and how long ago that is: a weekly figure is days old and says so.
  assert.equal(await text("#market-card-date"), `Figure of ${longDay(held.diesel.date)}, ${held.diesel.age_days} days ago`);
  assert.equal(await text("#market-card-previous"), `Before: 2.410 on ${longDay(held.diesel.previous_date)}`);
  assert.equal(await text("#market-card-note"), "This is made-up test data.");
  assert.equal(await text("#market-card-credit"), "Test markets (made-up data)");
  assert.equal(await page.locator("#market-card a").count(), 0, "the made-up figure has no link");
  // The card stands on the ribbon, over its figure, inside the window, and does not take the pointer.
  const card = await rectOf("#market-card"), band = await rectOf("#markets");
  assert.ok(Math.abs(card.bottom - band.top) <= 1, `the card ends at ${card.bottom}, the ribbon begins at ${band.top}`);
  assert.ok(card.left >= 0 && card.right <= VIEWPORT.width);
  assert.equal(await page.locator("#market-card").evaluate((node) => getComputedStyle(node).pointerEvents), "none");
  await save("d-card");

  // Stopped means stopped: the list does not creep under the pointer.
  const left = await trackLeft();
  await sleep(700);
  assert.equal(await trackLeft(), left);

  // The wheel over the held ribbon pushes the figures along, both ways, by what it was turned; the map is not zoomed.
  const mapView = await view();
  await page.mouse.wheel(0, 300);
  await until(async () => Math.abs((await trackLeft()) - (left - 300)) < 1 || Math.abs((await trackLeft()) - (left - 300 + await roundWidth())) < 1,
    "the wheel did not push the held ticker");
  await page.mouse.wheel(0, -300);
  await until(async () => Math.abs((await trackLeft()) - left) < 1, "the wheel did not push the ticker back");
  assert.equal(await moving(), false);
  assert.deepEqual(await view(), mapView, "the wheel over the ribbon moved the map");

  // Another figure: its card. One with no earlier figure and no note says so.
  await pointAt("jet");
  await page.waitForSelector('#market-card[data-figure="jet"]', { state: "visible" });
  assert.equal(await text("#market-card-previous"), "No earlier figure");
  assert.ok(await hidden("#market-card-note"));
  // One later than its source usually runs says that too.
  await pointAt("usd-index");
  await page.waitForSelector('#market-card[data-figure="usd-index"]', { state: "visible" });
  assert.match(await text("#market-card-date"), /, 1[0-9] days ago\. Later than this source usually runs$/);
  assert.equal(await text("#market-card-value"), "120.50 index");
  await save("d-card-old-figure");

  const stoodAt = await trackLeft(), round = await roundWidth();
  await pointAway();
  await page.waitForSelector("#market-card", { state: "hidden" });
  await until(moving, "the ticker did not go on after the pointer left");
  // It goes on from where it stood, not from the start.
  const gone = (((stoodAt - (await trackLeft())) % round) + round) % round;
  assert.ok(gone < 400, `the ticker jumped ${gone.toFixed(0)} px when it went on`);
  assert.deepEqual(await heard(), [], "pointing at figures sent something on the bus");
  nothingLeftThisPc();
});

test("e: a click pins the card; Esc, a click elsewhere or a second click puts it away, and nothing else is touched", async () => {
  await listen();
  const before = await view();
  const at = await pointAt("brent");
  await page.mouse.click(at.x, at.y);
  await page.waitForSelector('#market-card[data-pinned="true"]', { state: "visible" });
  assert.equal(await attr("#market-card", "data-figure"), "brent");
  assert.deepEqual(await heard(), [["market:select", { id: "brent" }]]);
  assert.equal(await page.locator('#markets-track button.market[aria-pressed="true"][data-figure="brent"]').count(), 2);
  assert.equal(await page.locator('#markets-track button.market[aria-pressed="true"]').count(), 2);
  // Pinned, the card stays when the pointer leaves, and the ticker waits.
  await pointAway();
  await sleep(400);
  assert.ok(await visible("#market-card"));
  assert.equal(await moving(), false);
  assert.equal(await page.locator("#market-card").evaluate((node) => getComputedStyle(node).pointerEvents), "auto");
  await save("e-pinned");

  // Esc puts it away, and only that.
  await page.keyboard.press("Escape");
  await page.waitForSelector("#market-card", { state: "hidden" });
  assert.deepEqual((await heard()).at(-1), ["market:select", null]);
  await until(moving, "the ticker did not go on after Esc");
  assert.ok(await visible("#markets"), "Esc switched the ribbon off");

  // A click elsewhere (on the map) puts it away too.
  const again = await pointAt("wti");
  await page.mouse.click(again.x, again.y);
  await page.waitForSelector('#market-card[data-pinned="true"][data-figure="wti"]', { state: "visible" });
  // (Pointing at another figure while one is pinned leaves the pinned card on show.)
  await pointAt("natgas");
  await sleep(200);
  assert.equal(await attr("#market-card", "data-figure"), "wti");
  await page.mouse.click(600, 300);
  await page.waitForSelector("#market-card", { state: "hidden" });

  // A second click on the same figure.
  const third = await pointAt("usd-jpy");
  await page.mouse.click(third.x, third.y);
  await page.waitForSelector('#market-card[data-pinned="true"][data-figure="usd-jpy"]', { state: "visible" });
  await page.mouse.click(third.x, third.y);
  await page.waitForFunction(() => document.getElementById("market-card").dataset.pinned === "false");
  // (The pointer is still on the figure: its card is on show again, but not pinned.)
  assert.deepEqual((await heard()).map(([event, payload]) => [event, payload?.id ?? null]), [
    ["market:select", "brent"], ["market:select", null], ["market:select", "wti"], ["market:select", null],
    ["market:select", "usd-jpy"], ["market:select", null],
  ]);
  await pointAway();
  await until(moving, "a click left the ticker stopped after the pointer had gone");
  // None of it moved the map, tracked anything or opened the docked panel.
  assert.deepEqual(await view(), before);
  assert.deepEqual(await tracked(), { id: null, following: false });
  assert.ok((await dock()).hidden);
  nothingLeftThisPc();
});

test("f: the keyboard reaches every figure: the ticker waits, the figure comes into sight, Enter pins, Esc lets go", async () => {
  await pointAway();
  await until(moving, "the ticker is not moving");
  // From the Markets switch, Tab leads on through the page into the ribbon; here the first figure is focused directly, as Tab would.
  await page.focus('#toolbar-left [data-layer="markets"]');
  await page.keyboard.press("Tab");   // the Races switch (then Hazards, Ports, Airports and the "1 more later" line)
  for (let presses = 0; presses < 40; presses++) {
    if (await page.evaluate(() => document.activeElement?.matches?.("#markets-track button.market") ?? false)) break;
    await page.keyboard.press("Tab");
  }
  assert.equal(await page.evaluate(() => document.activeElement.dataset.figure), "brent", "Tab did not reach the first figure");
  assert.equal(await moving(), false, "the ticker runs on under the keyboard");
  await page.waitForSelector('#market-card[data-figure="brent"]', { state: "visible" });
  const inSight = (id) => page.evaluate((id) => {
    const room = document.getElementById("markets-view").getBoundingClientRect();
    const box = document.querySelector(`#markets-track li:not([data-copy]) > button[data-figure="${id}"]`).getBoundingClientRect();
    const twin = document.querySelector(`#markets-track li[data-copy] > button[data-figure="${id}"]`).getBoundingClientRect();
    const whole = (one) => one.left >= room.left - 0.5 && one.right <= room.right + 0.5;
    return whole(box) || whole(twin);
  }, id);
  assert.ok(await inSight("brent"), "the focused figure is not wholly in sight");
  // Tab and the arrow keys walk along the figures; each is brought into sight, the last ones too.
  for (const id of IDS.slice(1)) {
    await page.keyboard.press(id === "natgas" ? "Tab" : "ArrowRight");
    assert.equal(await page.evaluate(() => document.activeElement.dataset.figure), id);
    assert.ok(await inSight(id), `${id} is not wholly in sight under the keyboard`);
    assert.equal(await attr("#market-card", "data-figure"), id);
  }
  await save("f-keyboard-last-figure");
  await page.keyboard.press("ArrowLeft");
  assert.equal(await page.evaluate(() => document.activeElement.dataset.figure), "usd-cny");
  assert.equal(await page.locator("#markets-track li[data-copy] button:focus").count(), 0);

  // Enter pins; Esc puts the card away and leaves the keyboard where it was.
  await listen();
  await page.keyboard.press("Enter");
  await page.waitForSelector('#market-card[data-pinned="true"][data-figure="usd-cny"]', { state: "visible" });
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.getElementById("market-card").dataset.pinned === "false");
  assert.deepEqual((await heard()).map(([event, payload]) => [event, payload?.id ?? null]),
    [["market:select", "usd-cny"], ["market:select", null]]);
  assert.equal(await page.evaluate(() => document.activeElement.dataset.figure), "usd-cny");
  // On to the "Sources" line, still inside the ribbon: the ticker still waits. Then out of it: it goes on.
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement.dataset.figure), "usd-index");
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement.id), "markets-sources");
  assert.equal(await moving(), false);
  await page.keyboard.press("Tab");
  await until(moving, "the ticker did not go on when the keyboard left the ribbon");
  await page.waitForSelector("#market-card", { state: "hidden" });
  await page.evaluate(() => document.activeElement.blur());
  nothingLeftThisPc();
});

test("g: with less motion asked for nothing moves and there is no copy; the wheel and the keyboard push the figures sideways", async () => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.waitForFunction(() => document.getElementById("markets").dataset.ticker === "false");
  assert.equal(await moving(), false);
  assert.equal(await page.locator("#markets-track li[data-copy]").count(), 0);
  assert.deepEqual(await ownIds(), IDS);
  assert.equal(await page.evaluate(() => document.getElementById("markets-track").getAnimations().length), 0);
  const left = await trackLeft();
  await sleep(600);
  assert.equal(await trackLeft(), left, "something moves although less motion was asked for");
  await save("g-reduced-motion");
  // Not everything is in sight; the wheel brings the rest.
  const room = await rectOf("#markets-view");
  assert.ok((await rectOf(own("usd-index"))).left > room.right, "ten figures fit at 1366 after all");
  await page.mouse.move(room.left + 200, room.top + room.height / 2);
  await page.mouse.wheel(0, 900);
  await until(async () => (await page.evaluate(() => document.getElementById("markets-view").scrollLeft)) >= 600,
    "the wheel did not push the figures sideways");
  assert.ok((await rectOf(own("brent"))).right < room.left + 1);
  // The wheel over the ribbon did not zoom or move the map.
  await page.mouse.wheel(0, 5000);
  await sleep(200);
  const last = await rectOf(own("usd-index"));
  assert.ok(last.left >= room.left - 0.5 && last.right <= room.right + 0.5, "the last figure cannot be brought into sight");
  await save("g-reduced-motion-pushed");
  // The keyboard: the focused figure is brought into sight.
  await page.focus(own("brent"));
  await page.keyboard.press("ArrowRight");
  const second = await rectOf(own("wti"));
  assert.ok(second.left >= room.left - 0.5 && second.right <= room.right + 0.5);
  await page.evaluate(() => document.activeElement.blur());
  await pointAway();

  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.waitForFunction(() => document.getElementById("markets").dataset.ticker === "true");
  await until(moving, "the ticker did not start again");
  assert.equal(await page.locator("#markets-track li[data-copy]").count(), 10);
  assert.equal(await page.evaluate(() => document.getElementById("markets-view").scrollLeft), 0);
  nothingLeftThisPc();
});

test("h: readable at 1600, 1366 and 1000 px wide; the map and its controls are not covered; the strips still fit", async () => {
  for (const [width, height] of [[1600, 900], [1366, 768], [1000, 560]]) {
    await page.setViewportSize({ width, height });
    await sleep(500);
    await pointAway();
    assert.equal(await ribbon("ticker"), "true", `ten figures fit at ${width} px`);
    const seen = await page.evaluate(() => {
      const box = (selector) => document.querySelector(selector).getBoundingClientRect();
      const size = (selector) => parseFloat(getComputedStyle(document.querySelector(selector)).fontSize);
      const band = box("#markets"), map = box("#map"), strip = box("#strip-bottom"), room = box("#markets-view");
      const top = (node) => {
        const at = node.getBoundingClientRect();
        return node.contains(document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2));
      };
      const bars = ["#toolbar-left", "#toolbar-right"].map((id) => document.querySelector(id));
      const figures = [...document.querySelectorAll("#markets-track button.market")]
        .filter((one) => one.getBoundingClientRect().left >= room.left && one.getBoundingClientRect().right <= room.right);
      return {
        bandInside: band.left === 0 && band.right === window.innerWidth && Math.abs(band.bottom - strip.top) < 0.6,
        mapClear: Math.abs(map.bottom - band.top) < 0.6,
        barsEnd: bars.map((bar) => Math.abs(bar.getBoundingClientRect().bottom - band.top) < 0.6),
        barsFit: bars.map((bar) => bar.scrollHeight <= bar.clientHeight),
        // (A look whose map is not installed, such as Terrain, has a hidden button: not covered, just not there.)
        tools: [...document.querySelectorAll(".toolbar .tool:not([hidden])")].every((tool) => top(tool)),
        sizes: [size(".market-name"), size(".market-value"), size(".market-change"), size(".market-date"), size(".market-unit")],
        oneLine: figures.every((one) => one.getBoundingClientRect().height <= band.height + 0.5),
        whole: figures.length,
        dates: figures.every((one) => {
          const date = one.querySelector(".market-date").getBoundingClientRect();
          return date.width > 20 && date.height > 8;
        }),
        sources: (() => {
          const at = box("#markets-sources");
          return at.width > 60 && at.right <= window.innerWidth && top(document.getElementById("markets-sources"))
            && document.getElementById("markets-sources").scrollWidth <= document.getElementById("markets-sources").clientWidth;
        })(),
        // The bottom strip: the credit that must stay in sight, the Credits button, and six lights that keep their shape.
        kept: [...document.querySelectorAll("#credits-kept > *")].map((credit) => {
          const at = credit.getBoundingClientRect();
          return [credit.textContent, at.width > 0 && at.left >= 0 && at.right <= window.innerWidth && top(credit)];
        }),
        button: (() => {
          const at = box("#credits-button");
          return at.width > 30 && at.right <= window.innerWidth + 0.5 && top(document.getElementById("credits-button"));
        })(),
        // (Where even the short names do not fit, the lights of what is off go: styles.css, step 5.)
        lights: [...document.querySelectorAll("#sources li")].filter((li) => getComputedStyle(li).display !== "none")
          .map((li) => li.getBoundingClientRect())
          .every((li, index, all) => li.width >= 30 && (index === 0 || li.left >= all[index - 1].right - 0.5)),
        lightsEnd: [...document.querySelectorAll("#sources li")].filter((li) => getComputedStyle(li).display !== "none")
          .at(-1).getBoundingClientRect().right
          <= box("#credits-kept").left + 0.5,
        // The badge is in sight whole, or not at all: never cut in half.
        badge: (() => {
          const badge = document.querySelector("#credits .credit-test").getBoundingClientRect();
          const place = box("#credits");
          const whole = badge.left >= place.left - 0.5 && badge.right <= place.right + 0.5 && badge.bottom <= place.bottom + 0.5;
          const gone = badge.top >= place.bottom - 0.5 || place.width === 0;
          return whole ? "whole" : gone ? "gone" : "cut";
        })(),
      };
    });
    await save(`h-width-${width}`);
    await save(`h-width-${width}-bottom`, page.locator("#markets"));
    assert.ok(seen.bandInside, `the ribbon is not the full width directly above the strip at ${width} px`);
    assert.ok(seen.mapClear, `the ribbon lies over the map at ${width} px`);
    assert.deepEqual(seen.barsEnd, [true, true], `the ribbon lies over a toolbar at ${width} px`);
    assert.deepEqual(seen.barsFit, [true, true], `a toolbar does not fit at ${width} x ${height} with the ribbon on`);
    assert.ok(seen.tools, `a switch or a map style is covered at ${width} px`);
    assert.ok(seen.sizes.slice(0, 4).every((px) => px >= 10.5) && seen.sizes[4] >= 9.5,
      `the figures are too small to read at ${width} px: ${seen.sizes}`);
    assert.ok(seen.oneLine, `a figure takes more than the ribbon's one line at ${width} px`);
    assert.ok(seen.whole >= 2, `only ${seen.whole} whole figures are in sight at ${width} px`);
    assert.ok(seen.dates, `a figure in sight has no date at ${width} px`);
    assert.ok(seen.sources, `"Sources" is not wholly in sight at ${width} px`);
    assert.deepEqual(seen.kept, [["Map: © OpenStreetMap contributors, Protomaps", true]]);
    assert.ok(seen.button, `the Credits button is not in sight at ${width} px`);
    assert.ok(seen.lights, `the source lights are squeezed away at ${width} px`);
    assert.ok(seen.lightsEnd, `the source lights run into the credits at ${width} px`);
    assert.notEqual(seen.badge, "cut", `the "Test data" badge is cut in half at ${width} px`);
    if (width >= 1366) assert.equal(seen.badge, "whole", `the "Test data" badge is not shown at ${width} px`);
    // A card at the narrowest width still stands inside the window.
    if (width === 1000) {
      await pointAt("usd-eur");
      await page.waitForSelector("#market-card", { state: "visible" });
      const card = await rectOf("#market-card");
      assert.ok(card.left >= 0 && card.right <= width && card.top >= 0);
      await save("h-width-1000-card");
      await pointAway();
    }
  }
  await page.setViewportSize(VIEWPORT);
  await sleep(400);
  nothingLeftThisPc();
});

test("i: figures that fit stand still, energy first; a changed figure shows at once; what is no figure is never shown", async () => {
  // staged: three figures, as if the engine held only these.
  const few = [
    figure("brent", { short: "Brent", value: 81.8, previous: 81.2, change: 0.6, change_pct: 0.74 }),
    figure("natgas", { short: "Nat gas", unit: "USD/MMBtu", value: 3.3, previous: 3.28, change: 0.02, change_pct: 0.61 }),
    figure("usd-eur", { short: "USD/EUR", group: "currency", unit: "EUR", decimals: 4, value: 0.9268, previous: 0.9271,
      change: -0.0003, change_pct: -0.03 }),
  ];
  stage.figures(few, 50);
  await until(async () => (await figures()).length === 3, "the staged figures did not arrive");
  assert.equal(await ribbon("ticker"), "false");
  assert.equal(await moving(), false);
  assert.equal(await page.locator("#markets-track li[data-copy]").count(), 0);
  assert.deepEqual(await ownIds(), ["brent", "natgas", "usd-eur"]);
  assert.equal(await page.evaluate(() => document.getElementById("markets-track").getAnimations().length), 0);
  // Standing at the left, the energy group first, a small gap before the dollar.
  const room = await rectOf("#markets-view"), first = await rectOf(own("brent")), last = await rectOf(own("usd-eur"));
  const middle = await rectOf(own("natgas"));
  assert.ok(Math.abs(first.left - room.left) < 2);
  assert.ok(last.right < room.right);
  assert.ok(last.left - middle.right > middle.left - first.right + 6, "there is no gap between the two groups");
  assert.equal(await page.locator('#markets-track li[data-gap="true"]').count(), 1);
  // The switch and the light count what is held.
  assert.equal(await text('#toolbar-left [data-layer="markets"] .tool-value'), "3");
  assert.match(await attr('#sources li[data-source="markets"]', "data-tip"), /^3 market figures/);
  // A real figure has its credit as a link, https only, opened outside the window.
  const at = await pointAt("brent");
  await page.mouse.click(at.x, at.y);
  await page.waitForSelector('#market-card[data-pinned="true"]', { state: "visible" });
  const link = page.locator("#market-card-credit a");
  assert.equal(await link.textContent(), "Source: Example Agency");
  assert.deepEqual([await link.getAttribute("href"), await link.getAttribute("target"), await link.getAttribute("rel")],
    ["https://prices.example.org/figure", "_blank", "noopener noreferrer"]);
  await save("i-three-figures-standing-still");

  // staged: the figure changes while its card is pinned; the card and the ribbon follow at once.
  stage.figures([{ ...few[0], value: 82.4, previous: 81.8, change: 0.6, change_pct: 0.73, date: dayBack(0), age_days: 0 }, ...few.slice(1)], 51);
  await until(async () => (await text(`${own("brent")} .market-value`)) === "82.40", "the changed figure did not show");
  assert.equal(await text("#market-card-value"), "82.40 USD/bbl");
  assert.equal(await attr("#market-card", "data-pinned"), "true");
  // staged: the pinned figure goes missing; its card goes with it. (The pointer leaves first: left
  // where it was, the next figure would slide under it and rightly show its own card.)
  await pointAway();
  await listen();
  stage.figures(few.slice(1), 52);
  await page.waitForSelector("#market-card", { state: "hidden" });
  assert.deepEqual(await heard(), [["market:select", null]]);

  // staged: answers the engine never gives. Markup stays words; an address that is not https is no link; what is
  // not a figure is left out; a day of another year shows its year.
  const lastYear = `${new Date().getUTCFullYear() - 1}-12-30`;
  stage.figures([
    figure("markup", { short: "<b>Oil</b>", name: "<img src=x onerror=alert(1)>Oil", credit: "<a href='https://bad.example.org'>click</a>",
      credit_link: "javascript:alert(1)", note: "<script>alert(2)</script>" }),
    figure("plain-http", { short: "Plain", credit_link: "http://prices.example.org/" }),
    figure("old-year", { short: "Last year", date: lastYear, age_days: 340, age: "old", previous: null }),
    figure("BAD ID"), figure("no-value", { value: "ninety" }), figure("no-date", { date: "yesterday" }),
    figure("no-age", { age: "live" }), figure("nan", { value: null }), "not a figure", null,
    figure("odd-places", { short: "Places", decimals: 9, value: 1.23456 }),
  ], 53);
  await until(async () => (await figures()).length === 4, "the hostile figures were not sorted out");
  assert.deepEqual(await ownIds(), ["markup", "plain-http", "old-year", "odd-places"]);
  assert.equal(await text(`${own("markup")} .market-name`), "<b>Oil</b>");
  assert.equal(await page.locator("#markets b, #markets img, #markets script, #markets a").count(), 0);
  assert.equal(await text(`${own("old-year")} .market-date`), `30 Dec ${lastYear.slice(0, 4)}`);
  assert.equal(await text(`${own("odd-places")} .market-value`), "1.23");
  const marked = await pointAt("markup");
  await page.mouse.click(marked.x, marked.y);
  await page.waitForSelector('#market-card[data-pinned="true"][data-figure="markup"]', { state: "visible" });
  assert.equal(await text("#market-card-name"), "<img src=x onerror=alert(1)>Oil");
  assert.equal(await text("#market-card-note"), "<script>alert(2)</script>");
  assert.equal(await text("#market-card-credit"), "<a href='https://bad.example.org'>click</a>");
  assert.equal(await page.locator("#market-card a, #market-card img, #market-card script").count(), 0);
  await save("i-hostile-figures");
  await page.keyboard.press("Escape");
  const plain = await pointAt("plain-http");
  await page.waitForSelector('#market-card[data-figure="plain-http"]', { state: "visible" });
  assert.equal(await page.locator("#market-card a").count(), 0);
  assert.ok(plain);
  await pointAway();

  // staged: no figures at all, with nothing still on its way.
  stage.figures([], 54);
  await page.waitForSelector("#markets-empty", { state: "visible" });
  assert.equal(await text("#markets-empty"), "No market figures at the moment");
  assert.ok(await hidden("#markets-sources"));
  assert.equal(await moving(), false);
  await save("i-no-figures");

  stage.restore();
  await until(async () => (await figures()).length === 10, "the engine's own figures did not come back");
  await until(moving, "the ticker did not start again");
  assert.deepEqual(errors, []);
  nothingLeftThisPc();
});

test("j: the credits panel lists every credit for what is on, in full, by layer; made-up data says so", async () => {
  await listen();
  const before = await view();
  await openCredits();
  assert.equal(await attr("#credits-panel", "role"), "dialog");
  assert.equal(await attr("#credits-panel", "aria-label"), "Planeteer - MAATS credits");
  assert.equal(await text("#credits-panel header h2"), "Planeteer - MAATS credits");
  assert.equal(await attr("#credits-panel", "aria-modal"), null);
  assert.equal(await attr("#credits-button", "aria-expanded"), "true");
  // Only the map and the markets are on show: two groups, in the fixed order.
  assert.deepEqual(await groupNames(), ["map", "markets"]);
  assert.deepEqual(await page.$$eval("#credits-list h3", (all) => all.map((one) => one.textContent)), ["Map", "Markets"]);
  assert.deepEqual(await groupLines("map"), [
    { cls: "credit-line", source: "openstreetmap", inview: null, words: "© OpenStreetMap contributors", licence: null,
      link: ["openstreetmap.org/copyright", "https://www.openstreetmap.org/copyright", "_blank", "noopener noreferrer"] },
    { cls: "credit-line", source: "protomaps", inview: null, words: "Protomaps", licence: null,
      link: ["protomaps.com", "https://protomaps.com/", "_blank", "noopener noreferrer"] },
  ]);
  assert.deepEqual(await groupLines("markets"), [
    { cls: "credit-line", source: "fake-markets", inview: null, words: "Test data: made up by Planeteer - MAATS, from nobody.", licence: null, link: null },
  ]);
  // It stands on the ribbon, at the right end of the map, no taller than the map, at most 30rem wide.
  const panel = await rectOf("#credits-panel"), map = await rectOf("#map"), band = await rectOf("#markets");
  const rem = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize));
  assert.ok(Math.abs(panel.bottom - band.top) < 1, `the panel ends at ${panel.bottom}, the ribbon begins at ${band.top}`);
  assert.ok(Math.abs(panel.right - map.right) < 1.5 && panel.left >= map.left);
  assert.ok(panel.top >= map.top - 0.5 && panel.width <= 30 * rem + 1);
  // The strip keeps what it must keep, and its other credits are gone from it.
  assert.equal(await text("#credits-kept"), "Map: © OpenStreetMap contributors, Protomaps");
  assert.equal(await text("#credits"), "Test data");
  assert.equal(await page.locator("#credits a, #credits .credit-group, #credits .credit-more").count(), 0);
  await save("j-credits-made-up");

  // Ships and planes on: their groups come, between the map and the markets, while the panel is open.
  await page.keyboard.press("s");
  await page.keyboard.press("p");
  await until(async () => String(await groupNames()) === "map,ships,planes,markets,places", "the panel did not follow the layers");
  assert.equal((await groupLines("ships"))[0].words, "Test data: made up by Planeteer - MAATS, from nobody.");
  assert.equal(await attr("#credits-panel", "data-open"), "true", "a layer switch closed the panel");
  await page.waitForFunction(() => window.__maats.fleet.size().ships === 3000 && window.__maats.fleet.size().planes === 1500);

  // It closes with its button, with Esc, with a click outside, and with a second press of "Credits".
  await page.click("#credits-close");
  await page.waitForSelector("#credits-panel", { state: "hidden" });
  assert.equal(await attr("#credits-button", "aria-expanded"), "false");
  assert.equal(await page.locator("#credits-list > *").count(), 0, "the panel is kept built while it is closed");
  await openCredits();
  await page.keyboard.press("Escape");
  await page.waitForSelector("#credits-panel", { state: "hidden" });
  await openCredits();
  await page.mouse.click(40, 15);   // the top strip: anywhere outside the panel will do
  await page.waitForSelector("#credits-panel", { state: "hidden" });
  await openCredits();
  await page.click("#credits-button");
  await page.waitForSelector("#credits-panel", { state: "hidden" });
  // By the keyboard: Enter on the button opens it and takes the keyboard in; Esc gives it back to the button.
  await page.focus("#credits-button");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Enter");
  await page.waitForSelector('#credits-panel[data-open="true"]', { state: "visible" });
  await slidesSettled(page);
  assert.equal(await page.evaluate(() => document.activeElement.id), "credits-close");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  assert.ok(await page.evaluate(() => document.activeElement.matches("#credits-list a.credit-link")));
  await page.keyboard.press("Escape");
  await page.waitForSelector("#credits-panel", { state: "hidden" });
  assert.equal(await page.evaluate(() => document.activeElement.id), "credits-button");
  await page.evaluate(() => document.activeElement.blur());

  // None of it tracked anything, opened the docked panel, moved the map or touched a card.
  assert.deepEqual((await heard()).filter(([event]) => event !== "layers:set"), []);
  assert.deepEqual(await view(), before);
  assert.ok((await dock()).hidden);
  nothingLeftThisPc();
});

test("k: with real-looking sources every credit is there in full with its link; cameras in view come first", async () => {
  // staged: status entries as real sources give them, and their layers said to be on.
  await stage.setSources(STAGED_SOURCES, { cameras: true, weather: true, news: true });
  await camerasInView({ count: 4, more: false, sources: ["example-harbour"] });
  await page.waitForFunction(() => document.querySelectorAll("#sources li").length === 6);
  await page.waitForFunction(() => document.getElementById("markets-sources").textContent === "Sources: Example Agency, Example Bank");
  await openCredits();
  await until(async () => (await groupNames()).length === 8, "the panel did not list the staged sources");
  // (Places: the place lists that read the ships' destinations, last, while the Ships layer is on.)
  assert.deepEqual(await groupNames(), ["map", "ships", "planes", "cameras", "weather", "news", "markets", "places"]);
  const link = (id) => [`${id}.example.org`, `https://${id}.example.org/`, "_blank", "noopener noreferrer"];
  const line = (source, words, more = {}) => ({ cls: "credit-line", source, inview: null, words, licence: null, link: link(source), ...more });
  assert.deepEqual(await groupLines("ships"), [line("example-ais", "Ship positions: Example AIS, with data from others.")]);
  assert.deepEqual(await groupLines("planes"), [line("example-adsb", "Example ADS-B: the full wording its terms ask for.")]);
  assert.deepEqual(await groupLines("cameras"), [
    { cls: "credit-head", source: null, inview: null, words: "In view now", licence: null, link: null },
    line("example-harbour", "Example harbour cameras", { inview: "true", licence: "Licence: Example terms" }),
    { cls: "credit-head", source: null, inview: null, words: "Other sources in use", licence: null, link: null },
    line("example-roads", "Example road cameras", { licence: "Licence: CC BY 4.0" }),
  ]);
  assert.deepEqual(await groupLines("weather"),
    [line("example-meteo", "Weather data by Example-Meteo: the full wording its terms ask for.")]);
  assert.deepEqual(await groupLines("news"), [
    line("example-alerts", "Example alerts: the full wording its terms ask for."),
    { cls: "credit-head", source: null, inview: null, words: "Headlines from:", licence: null, link: null },
    line("press-example-daily", "Example Shipping Daily",
      { link: ["daily.example.com", "https://daily.example.com/", "_blank", "noopener noreferrer"] }),
  ]);
  assert.deepEqual(await groupLines("markets"), [
    line("example-prices", "Source: Example Agency, oil, gas and fuel spot prices."),
    line("example-rates", "Exchange rates: Example Bank, recalculated per US dollar by Planeteer - MAATS."),
    line("example-index", "Example dollar index: the full wording its terms ask for."),
  ]);
  // Every link is an ordinary link out of the window, https only.
  const links = await page.$$eval("#credits-panel a", (all) => all.map((one) => [one.className, one.protocol, one.target]));
  assert.ok(links.length >= 12 && links.every((one) => String(one) === "credit-link,https:,_blank"), JSON.stringify(links));
  // What does not fit scrolls inside the panel; the panel is never taller than the map.
  const panel = await rectOf("#credits-panel"), map = await rectOf("#map");
  assert.ok(panel.top >= map.top - 0.5 && panel.bottom <= map.bottom + 0.5);
  await save("k-credits-full");

  // The strip: the kept credits in sight, one Markets light that says who is not answering, no line over the map for one of three.
  assert.deepEqual(await page.$$eval("#credits-kept > *", (all) => all.map((one) => one.textContent)),
    ["Map: © OpenStreetMap contributors, Protomaps", "Weather data by Example-Meteo"]);
  assert.equal(await text("#credits"), "", "the strip still carries credits of its own");
  const tip = await attr('#sources li[data-source="markets"]', "data-tip");
  assert.match(tip, /from 2 of 3 sources: Example energy prices, Example exchange rates, Example dollar index/);
  assert.match(tip, /Not answering just now: Example dollar index \(The Example Board did not answer\. Trying again in 15 minutes\)/);
  assert.equal(await attr('#sources li[data-source="markets"]', "data-state"), "live");
  assert.equal(await page.locator('#source-notes p[data-source="markets-failing"]').count(), 0);

  // The panel follows what is on show while it is open, and keeps its place: the cameras in view change.
  // staged: a low window, so that the panel has something to scroll.
  await page.setViewportSize({ width: 1366, height: 520 });
  await sleep(300);
  await page.locator("#credits-list").evaluate((list) => { list.scrollTop = 60; });
  await camerasInView({ count: 2, more: false, sources: ["example-roads", "example-harbour"] });
  await until(async () => (await groupLines("cameras")).length === 3, "the panel did not follow the cameras in view");
  assert.deepEqual((await groupLines("cameras")).map((one) => [one.words, one.inview]),
    [["In view now", null], ["Example road cameras", "true"], ["Example harbour cameras", "true"]]);
  assert.equal(await page.locator("#credits-list").evaluate((list) => list.scrollTop), 60);
  // A status message every second does not rebuild it: a link keeps the keyboard.
  await page.focus('#credits-list li[data-source="example-rates"] a');
  await sleep(2300);
  assert.ok(await page.evaluate(() => document.activeElement.matches('li[data-source="example-rates"] a')));
  await page.setViewportSize(VIEWPORT);
  await sleep(300);

  // staged: no markets source answers at all. That is said over the map, and the ribbon's light says error.
  await stage.setSources(STAGED_SOURCES.map((one) => (one.kind === "markets"
    ? { ...one, state: "error", count: 0, detail: "No answer. Trying again in 15 minutes." } : one)),
  { cameras: true, weather: true, news: true });
  await page.waitForSelector('#source-notes p[data-source="markets-failing"]');
  assert.equal(await text('#source-notes p[data-source="markets-failing"]'), "MarketsNo market source answered. Planeteer - MAATS keeps trying");
  assert.equal(await attr('#sources li[data-source="markets"]', "data-state"), "error");
  assert.equal(await page.locator('#source-notes p[data-source^="example-"]').count(), 0, "each markets source wrote its own line over the map");
  // staged: one of them is still on its first answer: the ribbon and the switch say it is fetching.
  stage.figures([], 60);
  await stage.setSources(STAGED_SOURCES.map((one) => (one.kind === "markets" ? { ...one, state: "connecting", count: 0 } : one)),
    { cameras: true, weather: true, news: true });
  await page.waitForFunction(() => document.getElementById("markets-empty").textContent === "Fetching the market figures");
  assert.ok(await visible("#markets-empty"));
  assert.equal(await text('#toolbar-left [data-layer="markets"] .tool-value'), "loading");
  await save("k-fetching");

  assert.equal(await attr("#credits-panel", "data-open"), "true", "status messages closed the panel");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#credits-panel", { state: "hidden" });
  await stage.setSources(null);
  stage.restore();
  await camerasInView(null);
  await until(async () => (await figures()).length === 10, "the engine's own figures did not come back");
  await page.waitForFunction(() => document.getElementById("markets-sources").textContent === "Sources: Test markets");
  nothingLeftThisPc();
});

// ---------------------------------------------------------------- what two reviews found

test("p: a card never comes up by itself: after a click and Esc, a new width or new figures leave the ticker running", async () => {
  await pointAway();
  await until(moving, "the ticker is not moving");
  // A click with the mouse pins the card and leaves no keyboard focus behind on the figure.
  const at = await pointAt("wti");
  await page.mouse.click(at.x, at.y);
  await page.waitForSelector('#market-card[data-pinned="true"][data-figure="wti"]', { state: "visible" });
  assert.equal(await page.evaluate(() => document.getElementById("markets").contains(document.activeElement)), false,
    "the clicked figure kept the focus");
  await pointAway();
  await page.keyboard.press("Escape");
  await page.waitForSelector("#market-card", { state: "hidden" });
  await until(moving, "the ticker did not go on after Esc");
  // The window is made wider, as maximising would: the list is built again. No card, and the ticker runs.
  const built = () => page.evaluate(() => document.getElementById("markets-track").dataset.round);
  const round = await built();
  await page.setViewportSize({ width: 1500, height: 768 });
  await until(async () => (await built()) !== round, "the list was not built again at the new width");
  await sleep(600);
  assert.ok(await hidden("#market-card"), "a card came up by itself when the window was made wider");
  assert.equal(await moving(), true, "the ticker stood still after the window was made wider");
  assert.equal(await page.locator("#markets-track button.market:focus").count(), 0);
  await save("p-wider-no-card");

  // Clicked twice (pinned, put away), then any key, then the width back: still nothing.
  const again = await pointAt("usd-jpy");
  await page.mouse.click(again.x, again.y);
  await page.waitForSelector('#market-card[data-pinned="true"]', { state: "visible" });
  await page.mouse.click(again.x, again.y);
  await page.waitForFunction(() => document.getElementById("market-card").dataset.pinned === "false");
  await pointAway();
  await page.keyboard.press("x");
  const wide = await built();
  await page.setViewportSize(VIEWPORT);
  await until(async () => (await built()) !== wide, "the list was not built again at the old width");
  await sleep(600);
  assert.ok(await hidden("#market-card"), "a card came up by itself after a key and a new width");
  assert.equal(await moving(), true);
  // No bright focus box rides along on a figure or stays on Credits after a click and a key.
  await openCredits();
  await page.keyboard.press("x");
  assert.equal(await page.locator("#credits-button:focus-visible, #markets-track button.market:focus-visible").count(), 0);
  await page.keyboard.press("Escape");
  await page.waitForSelector("#credits-panel", { state: "hidden" });

  // staged: new figures arrive (as they do when a source answers, and at midnight): again no card.
  stage.figures(IDS.map((id, n) => figure(id, { short: `Figure ${n}`, value: 20 + n })), 500);
  await page.waitForFunction(() => window.__maats.markets.figures()[0]?.value === 20);
  await sleep(500);
  assert.ok(await hidden("#market-card"));
  assert.equal(await moving(), true);
  stage.restore();
  await until(async () => (await figures())[0]?.value === 80.25, "the engine's own figures did not come back");

  // The keyboard's own place is kept: a figure reached with Tab still has its card after the list is built again.
  await page.focus(own("brent"));
  await page.keyboard.press("ArrowRight");
  await page.waitForSelector('#market-card[data-figure="wti"]', { state: "visible" });
  const before = await built();
  await page.setViewportSize({ width: 1400, height: 768 });
  await until(async () => (await built()) !== before, "the list was not built again");
  assert.equal(await page.evaluate(() => document.activeElement.dataset.figure), "wti");
  assert.ok(await visible("#market-card"));
  assert.equal(await moving(), false);
  await page.evaluate(() => document.activeElement.blur());
  await page.setViewportSize(VIEWPORT);
  await pointAway();
  await until(moving, "the ticker did not go on when the keyboard left");
  nothingLeftThisPc();
});

test("q: with less motion asked for, two arrows say that there are more figures and bring every one of them", async () => {
  assert.ok(await hidden("#markets-back") && await hidden("#markets-on"), "the arrows show beside a running ticker");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.waitForFunction(() => document.getElementById("markets").dataset.ticker === "false");
  await page.waitForSelector("#markets-on", { state: "visible" });
  assert.ok(await visible("#markets-back"));
  assert.equal(await ribbon("more"), "true");
  // At the start there is nothing to the left: that arrow is greyed out, the other is not.
  assert.deepEqual([await page.isDisabled("#markets-back"), await page.isDisabled("#markets-on")], [true, false]);
  const wholeInSight = () => page.evaluate(() => {
    const room = document.getElementById("markets-view").getBoundingClientRect();
    return [...document.querySelectorAll("#markets-track button.market")].filter((one) => {
      const box = one.getBoundingClientRect();
      return box.left >= room.left - 0.5 && box.right <= room.right + 0.5;
    }).map((one) => one.dataset.figure);
  });
  const first = await wholeInSight();
  assert.equal(first[0], "brent");
  assert.ok(first.length < IDS.length, "ten figures fit at 1366 after all");
  await save("q-reduced-motion-arrows");
  // Each click brings the next figures, starting with the one that was cut off; every figure is seen whole.
  const seen = new Set(first);
  for (let clicks = 0; clicks < 8 && !(await page.isDisabled("#markets-on")); clicks++) {
    const next = IDS[IDS.indexOf((await wholeInSight()).at(-1)) + 1];
    await page.click("#markets-on");
    const now = await wholeInSight();
    // The step starts at the first figure that was cut off (at the end of the list, as far as the list goes).
    assert.ok(now.includes(next), `the step did not bring ${next} into sight`);
    assert.ok(now[0] === next || await page.isDisabled("#markets-on"), "the step did not start at the first figure that was out of sight");
    now.forEach((id) => seen.add(id));
  }
  assert.deepEqual([...seen], IDS, "the arrows did not bring every figure into sight");
  assert.deepEqual([await page.isDisabled("#markets-back"), await page.isDisabled("#markets-on")], [false, true]);
  await save("q-reduced-motion-last-figures");
  // Nothing moved by itself meanwhile, and the arrows opened or selected nothing.
  assert.equal(await moving(), false);
  assert.ok(await hidden("#market-card"));
  // And back again to the first figure.
  for (let clicks = 0; clicks < 8 && !(await page.isDisabled("#markets-back")); clicks++) await page.click("#markets-back");
  assert.equal((await wholeInSight())[0], "brent");
  assert.equal(await page.isDisabled("#markets-back"), true);
  // staged: figures that all fit need no arrows.
  stage.figures([figure("brent"), figure("wti")], 600);
  await page.waitForSelector("#markets-on", { state: "hidden" });
  assert.ok(await hidden("#markets-back"));
  stage.restore();
  await until(async () => (await figures()).length === 10, "the engine's own figures did not come back");
  await page.waitForSelector("#markets-on", { state: "visible" });
  await page.evaluate(() => document.activeElement?.blur?.());
  await pointAway();
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.waitForFunction(() => document.getElementById("markets").dataset.ticker === "true");
  await page.waitForSelector("#markets-on", { state: "hidden" });
  await until(moving, "the ticker did not start again");
  nothingLeftThisPc();
});

test("r: \"Sources\" puts a pinned card away, so that it does not lie over the credits it opens", async () => {
  const at = await pointAt("jet");
  await page.mouse.click(at.x, at.y);
  await page.waitForSelector('#market-card[data-pinned="true"][data-figure="jet"]', { state: "visible" });
  await page.click("#markets-sources");
  await page.waitForSelector('#credits-panel[data-open="true"]', { state: "visible" });
  await slidesSettled(page);
  await page.mouse.move(600, 200);
  await page.waitForSelector("#market-card", { state: "hidden" });
  // Nothing lies over the Markets credits now.
  const clear = await page.locator('#credits-list section[data-group="markets"] li').first().evaluate((line) => {
    const box = line.getBoundingClientRect();
    return line.contains(document.elementFromPoint(box.left + 20, box.top + box.height / 2));
  });
  assert.ok(clear, "something still lies over the Markets credits");
  await save("r-sources-no-card");
  // One Esc closes the panel, and there is no card left for a second one to close.
  await page.keyboard.press("Escape");
  await page.waitForSelector("#credits-panel", { state: "hidden" });
  assert.ok(await hidden("#market-card"));
  await pointAway();
  await until(moving, "the ticker did not go on");
  nothingLeftThisPc();
});

test("s: a long list of camera sources that are not on the map is folded, so the groups after it are near; a click opens it", async () => {
  // staged: twelve more camera sources in use, none of them on the map; a ship source that names another with its address.
  const more = Array.from({ length: 12 }, (_, n) => entry(`example-cam-${n}`, `Example cameras ${n}`, "cameras",
    { licence: "Example terms", enabled: true }));
  const sources = [...STAGED_SOURCES, ...more].map((one) => (one.id === "example-ais"
    ? { ...one, credit_detail: "Ship positions: Example AIS, with data from: Example Hub (https://hub.example.org)." } : one));
  await stage.setSources(sources, { cameras: true, weather: true, news: true });
  await camerasInView({ count: 4, more: false, sources: ["example-harbour"] });
  await page.waitForFunction(() => document.getElementById("markets-sources").textContent.startsWith("Sources: Example Agency"));
  await openCredits();
  await until(async () => (await groupNames()).length === 8, "the panel did not list the staged sources");
  const fold = '#credits-list section[data-group="cameras"] button.credit-fold';
  assert.equal(await text(fold), "Other sources in use(13)");
  assert.equal(await attr(fold, "aria-expanded"), "false");
  // The 13 are all in the panel, but out of sight; the one in view is shown.
  const shownLines = () => page.$$eval('#credits-list section[data-group="cameras"] li.credit-line',
    (all) => all.filter((line) => line.offsetParent !== null).map((line) => line.dataset.source));
  assert.equal(await page.locator('#credits-list section[data-group="cameras"] li.credit-line').count(), 14);
  assert.deepEqual(await shownLines(), ["example-harbour"]);
  // So Weather and News need no scrolling at 1366 by 768, and Markets begins in sight
  // (unfolded, thirteen more lines would stand before them).
  const inSight = await page.$$eval("#credits-list section.credits-group", (all) => {
    const room = document.getElementById("credits-list").getBoundingClientRect();
    return all.map((one) => [one.dataset.group, one.getBoundingClientRect().bottom <= room.bottom + 0.5,
      one.querySelector("h3").getBoundingClientRect().bottom <= room.bottom + 0.5]);
  });
  assert.deepEqual(inSight.filter(([, whole]) => whole).map(([name]) => name).slice(0, 6),
    ["map", "ships", "planes", "cameras", "weather", "news"]);
  assert.ok(inSight.find(([name]) => name === "markets")[2], "the Markets heading is out of sight even with the list folded");
  await save("s-credits-folded");
  // An address inside a credit is a link to it (and not a line of plain words).
  assert.deepEqual(await page.$$eval('#credits-list li[data-source="example-ais"] .credit-words a',
    (all) => all.map((one) => [one.textContent, one.getAttribute("href"), one.target, one.rel])),
  [["hub.example.org", "https://hub.example.org", "_blank", "noopener noreferrer"]]);
  assert.equal(await text('#credits-list li[data-source="example-ais"] .credit-words'),
    "Ship positions: Example AIS, with data from: Example Hub (hub.example.org).");
  // A click opens the list; it stays open while the panel follows the status messages; another click folds it.
  await page.click(fold);
  await until(async () => (await shownLines()).length === 14, "the folded list did not open");
  assert.equal(await attr(fold, "aria-expanded"), "true");
  assert.equal(await text(`${fold}`), "Other sources in use(13)");
  await sleep(1300);
  assert.equal((await shownLines()).length, 14, "a status message folded the list again");
  await save("s-credits-unfolded");
  await page.click(fold);
  await until(async () => (await shownLines()).length === 1, "the list did not fold again");
  // Closed and opened again, it is folded as at first.
  await page.click(fold);
  await page.keyboard.press("Escape");
  await page.waitForSelector("#credits-panel", { state: "hidden" });
  await openCredits();
  assert.deepEqual(await shownLines(), ["example-harbour"]);
  await page.keyboard.press("Escape");
  await page.waitForSelector("#credits-panel", { state: "hidden" });
  nothingLeftThisPc();
});

test("t: the lights give up figures and state words before any letter of a name, at every width; Markets says \"answering\"", async () => {
  // staged (still): real-looking sources with long names, every layer on.
  const lights = () => page.evaluate(() => {
    const sources = document.getElementById("sources");
    const shown = (node) => node !== null && getComputedStyle(node).display !== "none";
    return {
      fit: Number(sources.dataset.fit),
      overflow: sources.scrollWidth - sources.clientWidth,
      all: [...sources.children].map((light) => {
        const label = [...light.querySelectorAll(".source-label, .source-short")].find(shown);
        return {
          id: light.dataset.source, name: label.textContent, cut: label.scrollWidth > label.clientWidth + 0.5,
          state: shown(light.querySelector(".source-state")) ? light.querySelector(".source-state").textContent : null,
          detail: shown(light.querySelector(".source-detail")), tip: light.dataset.tip ?? "",
        };
      }),
    };
  });
  const seen = {};
  for (const width of [3200, 1920, 1700, 1366, 1100, 1000]) {
    await page.setViewportSize({ width, height: 768 });
    await sleep(400);
    const now = await lights();
    seen[width] = now;
    assert.equal(now.all.length, 6);
    // The rule: while any light still shows a figure or the word "live", no name is cut.
    const cut = now.all.filter((light) => light.cut).map((light) => light.id);
    const extras = now.all.filter((light) => light.detail || light.state === "live" || light.state === "answering");
    assert.ok(cut.length === 0 || (extras.length === 0 && now.fit >= 4),
      `at ${width} px the names ${cut} are cut while ${extras.map((light) => light.id)} still show extras (step ${now.fit})`);
    // The full name is always one hover away.
    assert.ok(now.all.every((light) => light.tip.length > 0));
    await save(`t-lights-${width}`, page.locator("#strip-bottom"));
  }
  // In a very wide window everything is said: names in full, state words and figures. (These staged
  // names and figures need about 1,900 px of lights beside 560 px of kept credits: more than 2,560 px has.)
  assert.equal(seen[3200].fit, 0);
  assert.deepEqual(seen[3200].all.map((light) => [light.id, light.name]), [
    ["example-ais", "Example AIS"], ["example-adsb", "Example ADS-B"], ["example-meteo", "Weather data by Example-Meteo"],
    ["cameras", "Cameras"], ["news", "News"], ["markets", "Markets"]]);
  assert.ok(seen[3200].all.every((light) => light.detail || light.id === "example-meteo"));
  // At full HD the figures have gone, and every name and state word is whole (a reviewer saw "Ope... LIVE" here).
  assert.ok(seen[1920].all.every((light) => !light.cut && light.state !== null), JSON.stringify(seen[1920]));
  // The Markets light does not say "live": no figure of it is of this moment.
  assert.equal(seen[3200].all.at(-1).state, "answering");
  assert.match(seen[3200].all.at(-1).tip, /None of these figures is live: each carries its date/);
  // Narrower, the steps come in their order, and a later width never shows more than an earlier one.
  const fits = [3200, 1920, 1700, 1366, 1100, 1000].map((width) => seen[width].fit);
  assert.deepEqual([...fits].sort((a, b) => a - b), fits, `the steps are out of order: ${fits}`);
  assert.ok(seen[1366].fit >= 1 && seen[1366].all.every((light) => !light.detail));
  // At the last step a long name gives way to what the source is for; the shared lights keep theirs.
  if (seen[1000].fit === 4) {
    assert.deepEqual(seen[1000].all.map((light) => light.name), ["Ships", "Planes", "Weather", "Cameras", "News", "Markets"]);
  }
  await page.setViewportSize(VIEWPORT);
  await sleep(300);
  await stage.setSources(null);
  stage.restore();
  await camerasInView(null);
  await until(async () => (await figures()).length === 10, "the engine's own figures did not come back");
  await page.waitForFunction(() => document.getElementById("markets-sources").textContent === "Sources: Test markets");
  await pointAway();
  await until(moving, "the ticker did not go on");
  nothingLeftThisPc();
});

test("l: \"Sources\" on the ribbon opens the credits at Markets; the photo on show is credited; Esc goes one step at a time", async () => {
  // A ship is tracked: its details open, with its made-up photo.
  await page.evaluate(() => window.__maats.map.jumpTo({ center: [10, 25], zoom: 1.6 }));
  await mapSettled(page);
  const id = await findLoneObject(page, stage.objects, 0, 9);
  await sleep(300);
  const at = await whereOnScreen(page, stage.objects, id);
  await page.mouse.click(at.x, at.y);
  await page.waitForFunction(() => document.querySelectorAll("#details-fields dt").length > 0);
  await page.waitForFunction(() => ["found", "none", "failed"].includes(document.getElementById("details-photo").dataset.state));
  assert.deepEqual(await tracked(), { id, following: true });
  const photoCredit = await text("#details-photo-credit .photo-credit");
  const shownPhoto = await page.evaluate(() => window.__maats.bus.latest("photo:shown"));
  assert.equal(shownPhoto.id, id);
  assert.equal(shownPhoto.credit, photoCredit);

  // A card is pinned as well.
  const figureAt = await pointAt("brent");
  await page.mouse.click(figureAt.x, figureAt.y);
  await page.waitForSelector('#market-card[data-pinned="true"]', { state: "visible" });
  await listen();
  // (The map follows the ship, so where it looks is not compared here; test j did that.)
  const before = { dock: await dock(), tracked: await tracked() };

  // "Sources" opens the panel, scrolled to its Markets group. The pinned card is put away:
  // it would lie over the very credits this opens (the panel gives the same credit in full).
  // staged: a low window, so that the panel has to scroll to get there.
  await page.setViewportSize({ width: 1366, height: 430 });
  await sleep(300);
  await page.click("#markets-sources");
  await page.waitForSelector('#credits-panel[data-open="true"]', { state: "visible" });
  await slidesSettled(page);
  assert.deepEqual(await groupNames(), ["map", "ships", "planes", "photos", "markets", "places"]);
  const list = await rectOf("#credits-list"), markets = await rectOf('#credits-list section[data-group="markets"]');
  assert.ok(markets.top >= list.top - 1 && markets.bottom <= list.bottom + 1, "the Markets group is not in sight");
  assert.ok(await page.locator("#credits-list").evaluate((node) => node.scrollTop > 0 && node.scrollHeight > node.clientHeight),
    "the panel did not need to scroll: the test proves nothing");
  const panel = await rectOf("#credits-panel"), map = await rectOf("#map");
  assert.ok(panel.top >= map.top - 0.5, "the panel is taller than the map");
  await page.waitForSelector("#market-card", { state: "hidden" });
  await save("l-sources-opens-credits-low-window");
  await page.setViewportSize(VIEWPORT);
  await sleep(300);

  // The photo on show: its credit, its licence where it has one, and the way to its page through the ENGINE.
  const photo = (await groupLines("photos"))[0];
  assert.equal(photo.words, photoCredit);
  assert.equal(photo.link[0], "The photo's page at Test photos");
  assert.match(photo.link[1], /^https:\/\/photos\.maats\.invalid\//);
  await page.click('#credits-list section[data-group="photos"] a.credit-link');
  await until(() => stage.asked.open.length === 1, "the photo's page was not asked for through the engine");
  assert.deepEqual(stage.asked.open, [{ photo: id }]);
  assert.deepEqual(await page.evaluate(() => window.__openedByPage), [], "the page opened a window by itself");
  assert.equal(page.context().pages().length, 1, "a link opened a tab");

  // Opening, using and scrolling the panel disturbed nothing but the card that "Sources" put away.
  await page.locator("#credits-list").evaluate((node) => { node.scrollTop = 0; });
  assert.deepEqual(await heard(), [["market:select", null]]);
  assert.deepEqual({ dock: await dock(), tracked: await tracked() }, before);

  // A card pinned again (the click outside the panel closes it), then the panel opened with "Credits":
  // that button leaves the card alone, so both are on show.
  const pinAgain = await pointAt("brent");
  await page.mouse.click(pinAgain.x, pinAgain.y);
  await page.waitForSelector('#market-card[data-pinned="true"]', { state: "visible" });
  await page.waitForSelector("#credits-panel", { state: "hidden" });
  await openCredits();
  assert.equal(await attr("#market-card", "data-pinned"), "true");
  assert.deepEqual({ dock: await dock(), tracked: await tracked() }, before);
  assert.equal(await moving(), false);   // (the card is pinned: that, not the panel, is what holds the ticker)

  // Esc, one step per press: the credits panel, then the pinned card, then the tracking.
  await page.keyboard.press("Escape");
  await page.waitForSelector("#credits-panel", { state: "hidden" });
  assert.equal(await attr("#market-card", "data-pinned"), "true");
  assert.deepEqual(await tracked(), { id, following: true });
  await page.keyboard.press("Escape");
  await page.waitForSelector("#market-card", { state: "hidden" });
  assert.deepEqual(await tracked(), { id, following: true });
  assert.deepEqual(await dock(), before.dock);
  await page.keyboard.press("Escape");
  await page.waitForSelector("#details", { state: "hidden" });
  assert.equal((await tracked()).id, null);
  // With the tracking gone the photo is no longer on show, and no longer credited.
  assert.equal(await page.evaluate(() => window.__maats.bus.latest("photo:shown")), null);
  await pointAway();
  await until(moving, "the ticker did not go on");
  nothingLeftThisPc();
});

test("m: the frame rate is the same with the ticker moving (4,500 ships and planes on the map)", async () => {
  await page.evaluate(() => window.__maats.map.jumpTo({ center: [10, 25], zoom: 1.6 }));
  await mapSettled(page);
  const size = await page.evaluate(() => window.__maats.fleet.size());
  assert.deepEqual(size, { ships: 3000, planes: 1500 });
  await pointAway();
  await until(moving, "the ticker is not moving");
  const withTicker = await frameTimes(page, 5);
  await save("m-frames-ticker-moving");
  // The same picture with the ribbon standing still (less motion asked for)...
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.waitForFunction(() => document.getElementById("markets").dataset.ticker === "false");
  const still = await frameTimes(page, 5);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  // ... and with the ribbon off.
  await page.keyboard.press("m");
  await page.waitForSelector("#markets", { state: "hidden" });
  await sleep(400);
  const without = await frameTimes(page, 5);
  // And once more with it moving, so that a slow first measurement is not blamed on the ticker.
  await page.keyboard.press("m");
  await page.waitForFunction(() => window.__maats.markets.figures().length === 10);
  await until(moving, "the ticker did not start again");
  const again = await frameTimes(page, 5);
  const line = (name, f) => `${name}: median ${f.median.toFixed(1)} ms, 99th percentile ${f.p99.toFixed(1)} ms, `
    + `worst ${f.worst.toFixed(1)} ms over ${f.frames} frames`;
  console.log(`frames at world zoom with ${size.ships} ships and ${size.planes} planes, 1366 by 768:`);
  console.log(line("  ribbon off", without));
  console.log(line("  ribbon on, standing still", still));
  console.log(line("  ribbon on, ticker moving", withTicker));
  console.log(line("  ribbon on, ticker moving (second measurement)", again));
  const best = Math.min(withTicker.median, again.median);
  assert.ok(best <= 20, `with the ticker moving the median frame took ${best.toFixed(1)} ms`);
  assert.ok(best <= without.median + 2, `the ticker costs frames: ${best.toFixed(1)} ms against ${without.median.toFixed(1)} ms`);
  nothingLeftThisPc();
});

test("n: the ribbon's Brent and the News panel's are the same figure for the same day", async () => {
  await page.keyboard.press("n");
  await page.waitForSelector("#newspanel-oil", { state: "visible" });
  const brent = (await figures()).find((one) => one.id === "brent");
  const oil = await text("#newspanel-oil");
  assert.equal(await text(`${own("brent")} .market-value`), "80.25");
  assert.match(oil, new RegExp(`^Brent 80\\.25 USD a barrel, ${shortDay(brent.date)}`));
  assert.match(oil, /up 0\.35/);
  assert.equal(brent.previous, 79.9);
  // With the News tab open beside it the ribbon still runs the full width of the window, under the panel too.
  const band = await rectOf("#markets"), details = await rectOf("#details");
  assert.equal(band.width, VIEWPORT.width);
  assert.ok(Math.abs(details.bottom - band.top) < 0.6);
  // The credits panel stands at the right end of the map, beside the docked panel, not over it.
  const docked = await dock();
  assert.deepEqual([docked.hidden, docked.tab], [false, "news"]);
  await openCredits();
  const panel = await rectOf("#credits-panel");
  assert.ok(panel.right <= details.left + 1.5, "the credits panel lies over the docked panel");
  assert.deepEqual(await groupNames(), ["map", "ships", "planes", "news", "markets", "places"]);
  await save("n-news-and-markets");
  // Opening it left the News tab as it was.
  assert.deepEqual(await dock(), docked);
  await page.keyboard.press("Escape");
  await page.waitForSelector("#credits-panel", { state: "hidden" });
  assert.deepEqual(await dock(), docked, "Esc for the credits closed the news as well");
  await page.keyboard.press("n");
  await page.waitForSelector("#details", { state: "hidden" });
  nothingLeftThisPc();
});

test("o: Markets off takes the ribbon and everything of it away; the map has its line back; nothing more is asked", async () => {
  const at = await pointAt("wti");
  await page.mouse.click(at.x, at.y);
  await page.waitForSelector('#market-card[data-pinned="true"]', { state: "visible" });
  await listen();
  await page.keyboard.press("m");
  await page.waitForSelector("#markets", { state: "hidden" });
  assert.deepEqual(stage.asked.layers.at(-1), { markets: false });
  assert.ok(await hidden("#market-card"));
  assert.deepEqual((await heard()).filter(([event]) => event === "market:select"), [["market:select", null]]);
  assert.deepEqual(await figures(), []);
  assert.equal(await moving(), false);
  assert.equal(await page.locator("#markets-track li").count(), 0);
  assert.equal(await page.evaluate(() => document.getElementById("markets-track").getAnimations().length), 0);
  assert.equal(await text('#toolbar-left [data-layer="markets"] .tool-value'), "");
  assert.deepEqual(await page.evaluate(() => window.__maats.bus.latest("markets")), { rev: 0, figures: [] });
  const map = await rectOf("#map"), strip = await rectOf("#strip-bottom");
  assert.ok(Math.abs(map.bottom - strip.top) < 0.6, "the map did not get the ribbon's line back");
  await until(async () => (await attr('#sources li[data-source="markets"]', "data-state")) === "off", "the Markets light stayed on");
  // The credits follow: no Markets group while the layer is off.
  await openCredits();
  assert.deepEqual(await groupNames(), ["map", "ships", "planes", "places"]);
  // With the ribbon gone the panel stands on the bottom strip itself.
  assert.ok(Math.abs((await rectOf("#credits-panel")).bottom - strip.top) < 1);
  await save("o-markets-off");
  await page.keyboard.press("Escape");
  // staged: a "markets" message still on its way when the layer went off must not bring the ribbon's figures back.
  stage.send({ t: "markets", rev: 77, figures: [figure("late")] });
  await sleep(300);
  assert.deepEqual(await figures(), []);
  assert.ok(await hidden("#markets"));
  const asked = stage.asked.markets.length;
  await sleep(1500);
  assert.equal(stage.asked.markets.length, asked, "the figures were asked for while the layer was off");

  // On again: the figures are there at once, from the engine's own message.
  const pressed = Date.now();
  await page.keyboard.press("m");
  await page.waitForFunction(() => window.__maats.markets.figures().length === 10);
  assert.ok(Date.now() - pressed < 3000, `the figures took ${Date.now() - pressed} ms`);
  assert.deepEqual(await ownIds(), IDS);
  await page.keyboard.press("m");
  await page.waitForSelector("#markets", { state: "hidden" });
  for (const key of ["s", "p"]) await page.keyboard.press(key);
  await page.waitForFunction(() => window.__maats.fleet.size().ships + window.__maats.fleet.size().planes === 0);
  nothingLeftThisPc();
  assert.deepEqual(errors, []);
});
