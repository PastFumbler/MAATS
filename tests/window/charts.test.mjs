// The chart of a market figure's past in the window: the real page in
// headless Edge against the real engine with the fake fleet. What these tests
// say is what the WINDOW does with the contract in docs/ARCHITECTURE.md,
// "Markets", "History and the chart": the Chart button beside the source line
// of a pinned card, the panel it opens, the four ranges cut from one answer,
// the crosshair under the pointer and the keyboard, the summary, the credit,
// loading and trouble in plain words, Esc and the focus, every size.
//
// Every history answer is the ENGINE'S OWN (`--source fake`: made-up series
// ending on the fake figures, `jet` the one shown in part), and slow and
// failing answers come from its test route POST /api/test/markets-history.
// `before` checks that the engine has the route (409 while the layer is off)
// and stops if it does not. The page's asks are only watched, to count them.
//
// Staged, and marked "staged" where it is used:
//
//   - answers the engine never gives (markup in names, a link that is not
//     https, points that are no points, another figure's answer), each made by
//     spoiling one of the engine's own answers: the window must not trust the
//     engine blindly;
//   - "as a click would": a card pinned by sending the ribbon's own bus event,
//     to look at the button of all ten figures without chasing each through
//     the ticker.
//
//   cd window && npm run test:window
//
// Every step saves a screenshot to tests/artifacts/charts/.

import assert from "node:assert/strict";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  frameTimes, freePort, launchBrowser, mapSettled, openPage, shot, sleep, startTestEngine, stopEngine, TEST_HOME,
} from "./harness.mjs";
import { slidesSettled } from "./harness.mjs";

const FOLDER = "charts";
const VIEWPORT = { width: 1366, height: 768 };
const IDS = ["brent", "wti", "natgas", "diesel", "jet", "usd-eur", "usd-gbp", "usd-jpy", "usd-cny", "usd-index"];
const UP = "▲", DOWN = "▼";
const RANGE_DAYS = { "1m": 31, "3m": 92, "1y": 366, "5y": 1827 };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAY_MS = 86400000;
const FAILED = "Test markets: the history could not be fetched (made-up failure).";

const dayNumber = (day) => Math.round(Date.parse(`${day}T00:00:00Z`) / DAY_MS);
const dayOf = (n) => new Date(n * DAY_MS).toISOString().slice(0, 10);
/** "24 Nov 2026", as the chart writes a day. */
const dayWords = (day) => `${Number(day.slice(8))} ${MONTHS[Number(day.slice(5, 7)) - 1]} ${day.slice(0, 4)}`;

// ---------------------------------------------------------------- watching the page's asks for history

function makeStage() {
  const stage = {
    /** Every history the page asked for, as "brent?range=5y". */
    asked: [],
    /** staged: answers the engine never gives, by figure. */
    hostile: new Map(),
    port: 0,
  };
  stage.install = async (page) => {
    await page.route(/\/api\/markets\/history\//, async (route) => {
      const url = new URL(route.request().url());
      const id = decodeURIComponent(url.pathname.split("/").pop());
      stage.asked.push(`${id}?${url.searchParams}`);
      const odd = stage.hostile.get(id);
      if (odd) return route.fulfill({ json: odd });                       // staged
      return route.continue();                                            // the engine's own answer
    });
  };
  /** The engine's test mode for history answers: normal, slow or fail. */
  stage.setMode = async (page, mode) => {
    const reply = await page.request.post(`http://127.0.0.1:${stage.port}/api/test/markets-history`, { data: { mode } });
    assert.equal(reply.status(), 200, `the engine refused the test mode ${mode}`);
  };
  /** The engine's own five years of a figure, asked past the page (not counted as the page's ask). */
  stage.engineAnswer = async (page, id) => {
    const reply = await page.request.get(`http://127.0.0.1:${stage.port}/api/markets/history/${id}?range=5y`);
    assert.equal(reply.status(), 200, `the engine did not answer the history of ${id}`);
    return reply.json();
  };
  return stage;
}

// ---------------------------------------------------------------- helpers

let port, engine, browser, page, external, errors, stage;

/** A screenshot, once the panel's short fade has ended (found in review: some were taken half see-through). */
const save = async (name, locator) => {
  await page.evaluate(() => Promise.all((document.getElementById("market-chart")?.getAnimations() ?? []).map((one) => one.finished)));
  return shot(page, FOLDER, name, locator);
};
const text = async (selector) => (await page.textContent(selector)).replace(/\s+/g, " ").trim();
const attr = (selector, name) => page.getAttribute(selector, name);
const visible = async (selector) => { await slidesSettled(page); return page.isVisible(selector); };
const hidden = async (selector) => { await slidesSettled(page); return page.isHidden(selector); };
const rectOf = (selector) => page.locator(selector).first().evaluate((node) => {
  const box = node.getBoundingClientRect();
  return { left: box.left, top: box.top, right: box.right, bottom: box.bottom, width: box.width, height: box.height };
});
const figures = () => page.evaluate(() => window.__maats.markets.figures());
const figureOf = async (id) => (await figures()).find((one) => one.id === id);
const moving = () => page.evaluate(() => window.__maats.markets.moving());
const chart = () => page.evaluate(() => window.__maats.markets.chart());
const focused = () => page.evaluate(() => {
  const at = document.activeElement;
  return at ? (at.id || (at.dataset.figure ? `figure:${at.dataset.figure}` : at.dataset.range ? `range:${at.dataset.range}` : at.tagName)) : null;
});
const view = () => page.evaluate(() => {
  const { map } = window.__maats;
  return [map.getCenter().lng, map.getCenter().lat, map.getZoom()].map((n) => Number(n.toFixed(6)));
});
const own = (id) => `#markets-track li:not([data-copy]) > button.market[data-figure="${id}"]`;
/** The page's errors, less the ones a test caused on purpose (the made-up failures answer 502). */
const realErrors = () => errors.filter((line) => !/\b502\b/.test(line));

async function until(happened, complaint, ms = 10000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, complaint);
    await sleep(50);
  }
}

async function listen() {
  await page.evaluate(() => {
    window.__heard = [];
    if (window.__listening) return;
    window.__listening = true;
    for (const event of ["fleet:select", "camera:select", "news:select", "market:select", "market:chart", "credits:open", "layers:set"]) {
      window.__maats.bus.on(event, (payload) => window.__heard.push([event, payload]));
    }
  });
}
const heard = () => page.evaluate(() => window.__heard);

/** Puts the pointer on a figure, as markets.test.mjs does: the ticker stops under the pointer first. */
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
    return all.length ? { push: Math.round(all[0].getBoundingClientRect().left - room.left - 60) } : null;
  }, id);
  let at = await find();
  if (at && "push" in at) {
    await page.mouse.wheel(0, at.push);
    await until(async () => { at = await find(); return at !== null && !("push" in at); }, `the wheel did not bring ${id} into sight`);
  }
  assert.ok(at, `the figure ${id} is not on the ribbon`);
  await page.mouse.move(at.x - 3, at.y);
  await page.mouse.move(at.x, at.y);
  return at;
}

/** Pins a figure's card with a click, as a user would. */
async function pin(id) {
  const at = await pointAt(id);
  await page.mouse.click(at.x, at.y);
  await page.waitForSelector(`#market-card[data-pinned="true"][data-figure="${id}"]`, { state: "visible" });
}

/** Opens the chart of a pinned figure with a click on its Chart button, and waits until it is drawn. */
async function openChart(id, { wait = true } = {}) {
  await page.click("#market-card-chart");
  await page.waitForSelector(`#market-chart[data-figure="${id}"]`, { state: "visible" });
  if (wait) await page.waitForSelector('#market-chart[data-state="ready"] path.chart-line');
  // It slides up into place (ui/slide.ts): measured where it rests.
  await slidesSettled(page);
}

async function closeEverything() {
  for (let presses = 0; presses < 4; presses++) {
    if (await hidden("#market-chart") && await page.evaluate(() => document.getElementById("market-card").dataset.pinned !== "true")) break;
    await page.keyboard.press("Escape");
  }
  await page.evaluate(() => document.activeElement?.blur());
  await page.mouse.move(600, 300);
}

/** What the plot shows, read from the SVG itself. */
const drawing = () => page.evaluate(() => {
  const plot = document.getElementById("market-chart-plot");
  const box = plot.getBoundingClientRect();
  const path = plot.querySelector("path.chart-line")?.getAttribute("d") ?? "";
  return {
    width: box.width, height: box.height, viewBox: plot.getAttribute("viewBox"),
    moves: (path.match(/M/g) ?? []).length, lines: (path.match(/L/g) ?? []).length,
    grid: plot.querySelectorAll("g.chart-grid line").length,
    yLabels: [...plot.querySelectorAll("text.chart-axis-y")].map((one) => one.textContent),
    xLabels: [...plot.querySelectorAll("text.chart-axis-x")].map((one) => one.textContent),
    xBoxes: [...plot.querySelectorAll("text.chart-axis-x, text.chart-axis-y")].map((one) => {
      const at = one.getBoundingClientRect();
      return [at.left, at.right, at.top, at.bottom];
    }),
    cross: plot.querySelector("g.chart-cross")?.getAttribute("visibility") ?? null,
    label: plot.getAttribute("aria-label"), now: plot.getAttribute("aria-valuenow"), max: plot.getAttribute("aria-valuemax"),
    valuetext: plot.getAttribute("aria-valuetext"),
  };
});

/** The change over a range as the chart must say it, worked out here from the points shown. */
function changeExpected(points, decimals) {
  const round = (value, places) => Math.round(value * 10 ** places) / 10 ** places;
  const first = points[0][1], last = points.at(-1)[1];
  const change = round(round(last, decimals) - round(first, decimals), decimals);
  const pct = round(((last - first) / first) * 100, 2);
  const signed = (value, places) => (Number(Math.abs(value).toFixed(places)) === 0 ? Math.abs(value).toFixed(places)
    : `${value > 0 ? "+" : "-"}${Math.abs(value).toFixed(places)}`);
  const since = dayWords(points[0][0]);
  if (change === 0) return { dir: "flat", words: `=unchanged since ${since}` };
  return { dir: change > 0 ? "up" : "down", words: `${change > 0 ? UP : DOWN}${signed(change, decimals)} (${signed(pct, 2)} %) since ${since}` };
}

function nothingLeftThisPc() {
  assert.deepEqual(external, [], "the page asked for something outside this machine");
}

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  rmSync(join(TEST_HOME, "settings.json"), { force: true });
  port = await freePort();
  engine = await startTestEngine(port);
  browser = await launchBrowser();
  stage = makeStage();
  stage.port = port;
  ({ page, external, errors } = await openPage(browser, port, VIEWPORT, stage.install));
  // The engine answers the history itself: while the layer is off its contract answers 409.
  const probe = await page.request.get(`http://127.0.0.1:${port}/api/markets/history/brent?range=5y`);
  assert.equal(probe.status(), 409, "the engine has no history route (GET /api/markets/history/<id>)");
  assert.deepEqual(await probe.json(), { error: "the Markets layer is off" });
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
});

// ---------------------------------------------------------------- the tests

test("a: every pinned card has a Chart button beside its source line; nothing is asked for until it is pressed", async () => {
  await mapSettled(page);
  await page.keyboard.press("m");
  await page.waitForFunction(() => window.__maats.markets.figures().length === 10);
  // Nothing is fetched when the layer comes on.
  await sleep(800);
  assert.deepEqual(stage.asked, [], "a history was asked for before any chart was opened");
  assert.equal(await chart(), null);
  assert.ok(await hidden("#market-chart"));

  await pin("brent");
  const button = "#market-card-chart";
  assert.ok(await visible(button));
  assert.equal(await text(button), "Chart");
  assert.equal(await page.locator(`${button} svg use[href="#i-chart"]`).count(), 1);
  assert.equal(await page.locator("#i-chart").count(), 1);
  assert.deepEqual(await Promise.all(["aria-haspopup", "aria-controls", "aria-expanded", "aria-label", "data-tip"].map((name) => attr(button, name))),
    ["dialog", "market-chart", "false", "Chart of Brent over time", "Show how this figure moved: 1 month to 5 years"]);
  assert.equal(await page.evaluate(() => document.getElementById("market-card-chart").tagName), "BUTTON");
  // The credit line is still the card's own, word for word; the button is not part of it.
  assert.equal(await text("#market-card-credit"), "Test markets (made-up data)");
  // Beside the source, on its line, at the right, inside the card.
  const place = await page.evaluate(() => {
    const credit = document.getElementById("market-card-credit");
    const range = document.createRange();
    range.selectNodeContents(credit);
    const firstLine = range.getClientRects()[0];
    const box = (node) => node.getBoundingClientRect();
    const chartButton = document.getElementById("market-card-chart");
    const card = document.getElementById("market-card");
    return {
      line: [firstLine.top, firstLine.bottom], button: [box(chartButton).left, box(chartButton).right, box(chartButton).top, box(chartButton).bottom],
      credit: [box(credit).left, box(credit).right], card: [box(card).left, box(card).right, box(card).bottom],
      buttonText: getComputedStyle(chartButton).fontSize, creditText: getComputedStyle(credit).fontSize,
    };
  });
  const middle = (place.button[2] + place.button[3]) / 2, lineMiddle = (place.line[0] + place.line[1]) / 2;
  assert.ok(Math.abs(middle - lineMiddle) < 6, `the button stands ${middle - lineMiddle} px off the source's first line`);
  assert.ok(place.button[0] >= place.credit[1] - 0.5, "the button lies over the source");
  assert.ok(place.button[1] <= place.card[1] - 4 && place.button[3] <= place.card[2], "the button sticks out of the card");
  assert.equal(place.buttonText, place.creditText, "the button is not in the card's small type");
  await save("a-card-with-chart-button", page.locator("#market-card"));
  await save("a-card-on-ribbon");

  // Every figure the ribbon shows has it, with its own name.
  for (const id of IDS) {
    // staged, as a click would: the ribbon's own event pins the card.
    await page.evaluate((id) => window.__maats.bus.emit("market:select", { id }), id);
    await page.waitForSelector(`#market-card[data-pinned="true"][data-figure="${id}"]`, { state: "visible" });
    const figure = await figureOf(id);
    assert.ok(await visible(button), `${id} has no Chart button`);
    assert.equal(await attr(button, "aria-label"), `Chart of ${figure.short} over time`);
    const inCard = await page.evaluate(() => {
      const card = document.getElementById("market-card").getBoundingClientRect();
      const one = document.getElementById("market-card-chart").getBoundingClientRect();
      return one.left >= card.left && one.right <= card.right && one.top >= card.top && one.bottom <= card.bottom;
    });
    assert.ok(inCard, `${id}: the button is not wholly inside the card`);
  }
  await page.evaluate(() => window.__maats.bus.emit("market:select", null));
  await sleep(300);
  assert.deepEqual(stage.asked, [], "pinning cards asked for a history");
  nothingLeftThisPc();
});

test("b: Chart opens a panel over the map: one ask for five years, 1Y shown, a clean line, the same credit as the card", async () => {
  await pin("brent");
  await listen();
  const before = await view();
  await openChart("brent");
  const figure = await figureOf("brent");
  assert.deepEqual(stage.asked, ["brent?range=5y"], "not exactly one ask, for five years");
  assert.deepEqual(await heard(), [["market:chart", { id: "brent" }]]);
  assert.equal(await attr("#market-card-chart", "aria-expanded"), "true");
  assert.equal(await attr("#market-card", "data-pinned"), "true", "the card was put away");
  assert.equal(await moving(), false, "the ticker runs while the chart is open");
  // The panel: a dialog, centred over the map, larger than the card.
  assert.deepEqual(await Promise.all(["role", "aria-modal", "aria-labelledby", "data-range"].map((name) => attr("#market-chart", name))),
    ["dialog", "false", "market-chart-title", "1y"]);
  assert.equal(await attr("#market-chart", "data-state"), "ready");
  const panel = await rectOf("#market-chart"), map = await rectOf("#map"), card = await rectOf("#market-card");
  assert.ok(Math.abs((panel.left + panel.right) / 2 - (map.left + map.right) / 2) < 2, "not centred across the map");
  assert.ok(Math.abs((panel.top + panel.bottom) / 2 - (map.top + map.bottom) / 2) < 2, "not centred down the map");
  assert.ok(panel.width > card.width * 2 && panel.height > card.height * 2);
  assert.ok(panel.left >= map.left + 8 && panel.right <= map.right - 8 && panel.top >= map.top + 8 && panel.bottom <= map.bottom - 8);
  // The keyboard is on the range on show.
  assert.equal(await focused(), "range:1y");
  // Title and unit as the card says them.
  assert.equal(await text("#market-chart-title"), figure.name);
  assert.equal(await text("#market-chart-unit"), "USD/bbl");
  assert.deepEqual(await page.$$eval("button.chart-range", (all) => all.map((one) => [one.dataset.range, one.textContent, one.getAttribute("aria-pressed"), one.disabled])),
    [["1m", "1M", "false", false], ["3m", "3M", "false", false], ["1y", "1Y", "true", false], ["5y", "5Y", "false", false]]);
  assert.equal(await attr("#market-chart-ranges", "role"), "group");
  assert.equal(await attr("#market-chart-ranges", "aria-label"), "Range");

  // A year of points, ending exactly on the figure of the ribbon, for the same day.
  const shown = await chart();
  assert.equal(shown.id, "brent");
  assert.equal(shown.range, "1y");
  assert.equal(shown.state, "ready");
  assert.deepEqual(shown.points.at(-1), [figure.date, figure.value]);
  assert.deepEqual(shown.points.at(-2), [figure.previous_date, figure.previous]);
  assert.ok(shown.points.length >= 250 && shown.points.length <= 367, `${shown.points.length} points in a year`);
  assert.ok(dayNumber(shown.points[0][0]) >= dayNumber(figure.date) - 366);
  // The drawing: one line, light gridlines at round values, a few dates.
  const drawn = await drawing();
  assert.equal(drawn.moves, 1);
  assert.equal(drawn.lines, shown.points.length - 1, "a year of points was thinned");
  assert.ok(drawn.grid >= 3 && drawn.grid <= 6, `${drawn.grid} gridlines`);
  assert.equal(drawn.yLabels.length, drawn.grid);
  assert.ok(drawn.yLabels.every((label) => /^\d+(\.\d{1,2})?$/.test(label)), `labels with too many places: ${drawn.yLabels}`);
  assert.ok(drawn.xLabels.length >= 3 && drawn.xLabels.length <= 6, `${drawn.xLabels.length} dates`);
  assert.ok(drawn.xLabels.every((label) => /^[A-Z][a-z]{2} \d{4}$/.test(label)), `1Y dates: ${drawn.xLabels}`);
  assert.equal(drawn.cross, "hidden");
  assert.equal(drawn.viewBox, `0 0 ${Math.round(drawn.width)} ${Math.round(drawn.height)}`);
  assert.equal(drawn.label, `Brent from ${dayWords(shown.points[0][0])} to ${dayWords(figure.date)}`);
  assert.deepEqual([await attr("#market-chart-plot", "role"), await attr("#market-chart-plot", "tabindex"), drawn.max, drawn.now],
    ["slider", "0", String(shown.points.length - 1), String(shown.points.length - 1)]);
  // The readout: the last day and value.
  assert.equal(await text("#market-chart-readout"), `${dayWords(figure.date)}: 80.25 USD/bbl`);
  assert.equal(drawn.valuetext, `${dayWords(figure.date)}: 80.25 USD/bbl`);
  // The summary: last, the change coloured as the ribbon colours it, with arrow and sign, high and low.
  assert.equal(await text('#market-chart-summary dd[data-key="last"]'), `80.25 USD/bbl ${dayWords(figure.date)}`);
  const expected = changeExpected(shown.points, 2);
  assert.equal(await text('#market-chart-summary dd[data-key="change"]'), expected.words);
  assert.equal(await attr('#market-chart-summary dd[data-key="change"]', "data-dir"), expected.dir);
  const colour = (selector) => page.locator(selector).evaluate((node) => getComputedStyle(node).color);
  if (expected.dir !== "flat") {
    const ribbonUp = await colour(`${own("brent")} .market-change`), ribbonDown = await colour(`${own("wti")} .market-change`);
    assert.equal(await colour('#market-chart-summary dd[data-key="change"]'), expected.dir === "up" ? ribbonUp : ribbonDown);
  }
  const values = shown.points.map(([, value]) => value);
  const high = Math.max(...values), low = Math.min(...values);
  const highDay = shown.points.find(([, value]) => value === high)[0], lowDay = shown.points.find(([, value]) => value === low)[0];
  assert.equal(await text('#market-chart-summary dd[data-key="high"]'), `${high.toFixed(2)} ${dayWords(highDay)}`);
  assert.equal(await text('#market-chart-summary dd[data-key="low"]'), `${low.toFixed(2)} ${dayWords(lowDay)}`);
  // The same credit as the card, and the status gone.
  assert.equal(await text("#market-chart-credit"), await text("#market-card-credit"));
  assert.ok(await hidden("#market-chart-status"));
  assert.ok(await hidden("#market-chart-note"), "a full year says nothing more");
  await save("b-chart-1y");
  await save("b-chart-1y-panel", page.locator("#market-chart"));
  // Nothing else was touched.
  assert.deepEqual(await view(), before);
  assert.deepEqual((await heard()).map(([event]) => event), ["market:chart"]);
  nothingLeftThisPc();
});

test("c: the ranges are cut from the one answer: 1M, 3M, 5Y and back, with their own dates, and nothing more is asked", async () => {
  const figure = await figureOf("brent");
  const asked = stage.asked.length;
  const seen = {};
  for (const [range, pattern] of [["1m", /^\d{1,2} [A-Z][a-z]{2}$/], ["3m", /^\d{1,2} [A-Z][a-z]{2}$/], ["5y", /^\d{4}$/], ["1y", /^[A-Z][a-z]{2} \d{4}$/]]) {
    await page.click(`button.chart-range[data-range="${range}"]`);
    await until(async () => (await chart()).range === range, `${range} did not show`);
    const shown = await chart();
    seen[range] = shown.points.length;
    assert.equal(await attr(`button.chart-range[data-range="${range}"]`, "aria-pressed"), "true");
    assert.equal(await page.locator('button.chart-range[aria-pressed="true"]').count(), 1);
    assert.deepEqual(shown.points.at(-1), [figure.date, figure.value], `${range} does not end on the figure`);
    assert.ok(dayNumber(shown.points[0][0]) >= dayNumber(figure.date) - RANGE_DAYS[range], `${range} reaches too far back`);
    assert.ok(dayNumber(shown.points[0][0]) <= dayNumber(figure.date) - RANGE_DAYS[range] + 5, `${range} does not reach back far enough`);
    const drawn = await drawing();
    assert.ok(drawn.xLabels.length >= 3 && drawn.xLabels.length <= 6, `${range}: ${drawn.xLabels}`);
    assert.ok(drawn.xLabels.every((label) => pattern.test(label)), `${range} dates: ${drawn.xLabels}`);
    // Never more than two points per pixel column.
    assert.ok(drawn.lines + 1 <= 2 * drawn.width + 2, `${range}: ${drawn.lines + 1} points on ${drawn.width} px`);
    assert.equal(await text('#market-chart-summary dd[data-key="change"]'), changeExpected(shown.points, 2).words);
    assert.ok(await hidden("#market-chart-note"));
    await save(`c-chart-${range}`, page.locator("#market-chart"));
  }
  assert.ok(seen["1m"] < seen["3m"] && seen["3m"] < seen["1y"] && seen["1y"] < seen["5y"], JSON.stringify(seen));
  // Five years of days are thinned to the plot's width, and still end on the figure.
  await page.click('button.chart-range[data-range="5y"]');
  await until(async () => (await chart()).range === "5y", "5Y did not show");
  const five = await drawing();
  assert.ok(five.lines + 1 < seen["5y"], "five years of points were not thinned");
  await page.click('button.chart-range[data-range="1y"]');
  await until(async () => (await chart()).range === "1y", "1Y did not show");
  assert.equal(stage.asked.length, asked, "switching ranges asked the engine again");
  nothingLeftThisPc();
});

test("d: the crosshair follows the pointer to the nearest day, and the keyboard walks it; leaving puts it away", async () => {
  const shown = await chart();
  const figure = await figureOf("brent");
  const plot = await rectOf("#market-chart-plot");
  const words = (index) => `${dayWords(shown.points[index][0])}: ${shown.points[index][1].toFixed(2)} USD/bbl`;
  // The middle of the plot.
  await page.mouse.move(plot.left + plot.width / 2, plot.top + plot.height / 2);
  await until(async () => (await drawing()).cross === "visible", "the crosshair did not come out under the pointer");
  const middle = await drawing();
  const at = Number(middle.now);
  assert.ok(at > shown.points.length * 0.3 && at < shown.points.length * 0.8, `the pointer in the middle is on point ${at}`);
  assert.equal(await text("#market-chart-readout"), words(at));
  assert.equal(middle.valuetext, words(at));
  // The line and the dot are on that day's point.
  const dot = await page.evaluate(() => {
    const circle = document.querySelector("g.chart-cross circle"), line = document.querySelector("g.chart-cross line");
    return { x: Number(circle.getAttribute("cx")), lineX: Number(line.getAttribute("x1")) };
  });
  assert.equal(dot.x, dot.lineX);
  assert.ok(Math.abs(plot.left + dot.x - (plot.left + plot.width / 2)) < 4, "the crosshair is not under the pointer");
  await save("d-crosshair-middle", page.locator("#market-chart"));
  // The ends: the first and the last day.
  await page.mouse.move(plot.left + 2, plot.top + plot.height / 2);
  await until(async () => (await drawing()).now === "0", "the left end is not the first day");
  assert.equal(await text("#market-chart-readout"), words(0));
  await page.mouse.move(plot.right - 2, plot.top + plot.height / 2);
  await until(async () => (await drawing()).now === String(shown.points.length - 1), "the right end is not the last day");
  // Leaving the plot puts it away; the readout is the last day again.
  await page.mouse.move(plot.left + plot.width / 2, plot.bottom + 60);
  await until(async () => (await drawing()).cross === "hidden", "the crosshair stayed when the pointer left");
  assert.equal(await text("#market-chart-readout"), `${dayWords(figure.date)}: 80.25 USD/bbl`);

  // The keyboard: Tab reaches the plot; the keys walk the crosshair.
  await page.focus('button.chart-range[data-range="1y"]');
  for (let presses = 0; presses < 8 && (await focused()) !== "market-chart-plot"; presses++) await page.keyboard.press("Tab");
  assert.equal(await focused(), "market-chart-plot", "Tab does not reach the plot");
  await until(async () => (await drawing()).cross === "visible", "the crosshair did not come out for the keyboard");
  const last = shown.points.length - 1, tenth = Math.max(1, Math.round(shown.points.length / 10));
  for (const [key, index] of [["Home", 0], ["ArrowRight", 1], ["PageUp", 1 + tenth], ["ArrowLeft", tenth], ["End", last], ["PageDown", last - tenth]]) {
    await page.keyboard.press(key);
    const now = await drawing();
    assert.equal(now.now, String(index), `${key} put the crosshair on ${now.now}, not ${index}`);
    assert.equal(now.valuetext, words(index));
    assert.equal(await text("#market-chart-readout"), words(index));
  }
  await save("d-crosshair-keyboard", page.locator("#market-chart"));
  // Nothing of it asked the engine or sent anything on the bus.
  assert.deepEqual(stage.asked, ["brent?range=5y"]);
  nothingLeftThisPc();
});

test("e: Esc closes the chart and gives the keyboard back to the Chart button; the cross, the button and a press elsewhere close it too", async () => {
  await listen();
  // Esc from inside the chart: the chart only; the card stays pinned; the keyboard is back on the button.
  await page.keyboard.press("Escape");
  await page.waitForSelector("#market-chart", { state: "hidden" });
  assert.equal(await chart(), null);
  assert.equal(await focused(), "market-card-chart");
  assert.equal(await attr("#market-card", "data-pinned"), "true");
  assert.equal(await attr("#market-card-chart", "aria-expanded"), "false");
  // Esc again: the card, and the keyboard goes back to its figure.
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.getElementById("market-card").dataset.pinned !== "true");
  assert.equal(await focused(), "figure:brent");
  assert.deepEqual((await heard()).map(([event, payload]) => [event, payload?.id ?? null]),
    [["market:chart", null], ["market:select", null]]);
  await page.evaluate(() => document.activeElement.blur());

  // Opened again: held, so nothing is asked.
  await pin("brent");
  await openChart("brent");
  assert.deepEqual(stage.asked, ["brent?range=5y"], "the history held was asked for again");
  // The cross.
  await page.click("#market-chart-close");
  await page.waitForSelector("#market-chart", { state: "hidden" });
  assert.equal(await focused(), "market-card-chart");
  // A second press of the button.
  await openChart("brent");
  await page.click("#market-card-chart");
  await page.waitForSelector("#market-chart", { state: "hidden" });
  assert.equal(await attr("#market-card-chart", "aria-expanded"), "false");
  assert.equal(await attr("#market-card", "data-pinned"), "true");
  // A press inside the panel is not "elsewhere": the card stays.
  await openChart("brent");
  const title = await rectOf("#market-chart-title");
  await page.mouse.click(title.left + 5, title.top + 5);
  await sleep(200);
  assert.ok(await visible("#market-chart"));
  assert.equal(await attr("#market-card", "data-pinned"), "true");
  // A press on the map: the chart and the card go, nothing else happens.
  await listen();
  const before = await view();
  const map = await rectOf("#map");
  await page.mouse.click(map.left + 20, map.top + 20);
  await page.waitForSelector("#market-chart", { state: "hidden" });
  await page.waitForSelector("#market-card", { state: "hidden" });
  assert.deepEqual((await heard()).map(([event, payload]) => [event, payload?.id ?? null]).sort(),
    [["market:chart", null], ["market:select", null]]);
  assert.deepEqual(await view(), before);
  assert.deepEqual(await page.evaluate(() => ({ id: window.__maats.fleet.selectedId, following: window.__maats.fleet.following })),
    { id: null, following: false });
  assert.ok(await hidden("#details"));
  assert.deepEqual(stage.asked, ["brent?range=5y"]);
  nothingLeftThisPc();
});

test("f: the keyboard reaches the button: Tab from a pinned figure into the card, on into the chart, and out to the next figure", async () => {
  await page.mouse.move(600, 300);
  await until(moving, "the ticker is not moving");
  await page.focus('#toolbar-left [data-layer="markets"]');
  for (let presses = 0; presses < 40; presses++) {
    if (await page.evaluate(() => document.activeElement?.matches?.("#markets-track button.market") ?? false)) break;
    await page.keyboard.press("Tab");
  }
  assert.equal(await focused(), "figure:brent");
  await page.keyboard.press("Enter");
  await page.waitForSelector('#market-card[data-pinned="true"][data-figure="brent"]', { state: "visible" });
  // Tab: into the card (the made-up figure has no link: straight to the button).
  await page.keyboard.press("Tab");
  assert.equal(await focused(), "market-card-chart");
  assert.equal(await moving(), false, "the ticker runs with the keyboard in the card");
  assert.ok(await visible("#market-card"));
  await save("f-keyboard-on-chart-button", page.locator("#market-card"));
  // Shift+Tab: back to the figure. Tab, Tab: through the button to the next figure.
  await page.keyboard.press("Shift+Tab");
  assert.equal(await focused(), "figure:brent");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  assert.equal(await focused(), "figure:wti");
  assert.equal(await attr("#market-card", "data-figure"), "brent", "the pinned card did not stay");
  // Shift+Tab from the next figure goes back to the pinned one (the page's own order), Tab into its card again.
  await page.keyboard.press("Shift+Tab");
  assert.equal(await focused(), "figure:brent");
  await page.keyboard.press("Tab");
  assert.equal(await focused(), "market-card-chart");
  // Enter on the button opens the chart, with the keyboard on the range on show.
  await page.keyboard.press("Enter");
  await page.waitForSelector('#market-chart[data-state="ready"] path.chart-line');
  assert.equal(await focused(), "range:1y");
  // From the button, with the chart open, Tab goes on into the chart (it follows the card in the page).
  await page.focus("#market-card-chart");
  await page.keyboard.press("Tab");
  assert.equal(await focused(), "range:1m");
  // Esc, Esc: the chart, then the card; the keyboard ends on the figure.
  await page.keyboard.press("Escape");
  assert.equal(await focused(), "market-card-chart");
  await page.keyboard.press("Escape");
  assert.equal(await focused(), "figure:brent");
  await closeEverything();
  nothingLeftThisPc();
});

test("g: a figure with only weeks of history: 3M in part says so, 1Y and 5Y cannot be chosen and say why; the range chosen is kept", async () => {
  await pin("jet");
  await openChart("jet");
  const figure = await figureOf("jet");
  assert.ok(stage.asked.includes("jet?range=5y"));
  const shown = await chart();
  // 1Y was asked for: the widest narrower range there is, is shown.
  assert.equal(shown.range, "3m");
  assert.deepEqual(shown.points.at(-1), [figure.date, figure.value]);
  assert.ok(shown.points.length >= 20 && shown.points.length <= 41, `${shown.points.length} points`);
  const first = dayWords(shown.points[0][0]);
  const ranges = await page.$$eval("button.chart-range", (all) => all.map((one) => [one.dataset.range, one.disabled, one.title, one.getAttribute("aria-pressed")]));
  assert.deepEqual(ranges, [
    ["1m", false, "", "false"], ["3m", false, "", "true"],
    ["1y", true, `No figures before ${first}`, "false"], ["5y", true, `No figures before ${first}`, "false"],
  ]);
  assert.equal(await focused(), "range:3m");
  assert.ok(await visible("#market-chart-note"));
  const note = await text("#market-chart-note");
  assert.match(note, new RegExp(`^Figures from ${first} only\\.`));
  assert.match(note, /Made-up history: only the last 40 days\.$/);
  await save("g-partial-history", page.locator("#market-chart"));
  // A disabled range does nothing.
  await page.locator('button.chart-range[data-range="5y"]').dispatchEvent("click");
  await sleep(100);
  assert.equal((await chart()).range, "3m");
  // 1M is full: no note but the source's own.
  await page.click('button.chart-range[data-range="1m"]');
  await until(async () => (await chart()).range === "1m", "1M did not show");
  assert.ok(!(await text("#market-chart-note")).startsWith("Figures from"));
  // The range chosen is kept for the next figure.
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.evaluate(() => document.activeElement?.blur());
  await pin("usd-eur");
  await openChart("usd-eur");
  assert.equal((await chart()).range, "1m");
  assert.equal(await text("#market-chart-unit"), "EUR");
  // Four places for a rate, as on the card.
  assert.match(await text("#market-chart-readout"), /: 0\.9200 EUR$/);
  await page.click('button.chart-range[data-range="1y"]');
  await until(async () => (await chart()).range === "1y", "1Y did not show");
  await save("g-rate-1y", page.locator("#market-chart"));
  await closeEverything();
  nothingLeftThisPc();
});

test("h: while the engine fetches the chart says so; when it fails it says why in its words and offers to try again", async () => {
  await stage.setMode(page, "slow");
  await pin("wti");
  const asked = stage.asked.length;
  await openChart("wti", { wait: false });
  // Loading, in plain words, with the keyboard already on the range buttons.
  assert.equal(await attr("#market-chart", "data-state"), "loading");
  assert.equal((await chart()).state, "loading");
  assert.ok(await visible("#market-chart-status"));
  assert.equal(await attr("#market-chart-status", "role"), "status");
  assert.equal(await text("#market-chart-status-text"), "Fetching the history of WTI");
  assert.ok(await hidden("#market-chart-retry"));
  assert.equal(await page.locator("#market-chart-plot path.chart-line").count(), 0);
  assert.equal(await focused(), "range:1y");
  assert.equal(await text("#market-chart-credit"), await text("#market-card-credit"));
  await save("h-loading", page.locator("#market-chart"));
  // A range pressed while waiting is the one shown when the answer comes.
  await page.click('button.chart-range[data-range="3m"]');
  await page.waitForSelector('#market-chart[data-state="ready"] path.chart-line', { timeout: 15000 });
  assert.equal((await chart()).range, "3m");
  assert.ok(await hidden("#market-chart-status"));
  assert.equal(stage.asked.length, asked + 1);
  await page.click('button.chart-range[data-range="1y"]');
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");

  // Failing: the engine's own sentence, and "Try again".
  await stage.setMode(page, "fail");
  await page.evaluate(() => document.activeElement?.blur());
  await pin("natgas");
  await openChart("natgas", { wait: false });
  await page.waitForSelector('#market-chart[data-state="error"]');
  assert.equal((await chart()).state, "error");
  assert.equal(await text("#market-chart-status-text"), FAILED);
  assert.ok(await visible("#market-chart-retry"));
  assert.equal(await text("#market-chart-retry"), "Try again");
  await save("h-failed", page.locator("#market-chart"));
  // A failed answer is not held: trying again asks once more, and now it works.
  await stage.setMode(page, "normal");
  const before = stage.asked.length;
  await page.click("#market-chart-retry");
  await page.waitForSelector('#market-chart[data-state="ready"] path.chart-line');
  assert.equal(stage.asked.length, before + 1);
  assert.equal(await focused(), "range:1y");
  assert.equal(await text('#market-chart-summary dd[data-key="last"]'), `3.30 USD/MMBtu ${dayWords((await figureOf("natgas")).date)}`);
  await closeEverything();
  nothingLeftThisPc();
});

test("i: nothing is cut at 1920x1080, 1366x768 or 1000 px wide; the plot gives up height first, the summary goes to two columns", async () => {
  await pin("brent");
  await openChart("brent");
  for (const [width, height] of [[1920, 1080], [1366, 768], [1000, 560]]) {
    await page.setViewportSize({ width, height });
    await until(async () => {
      const drawn = await drawing();
      return drawn.viewBox === `0 0 ${Math.round(drawn.width)} ${Math.round(drawn.height)}`;
    }, `the chart was not drawn again at ${width} px`);
    const seen = await page.evaluate(() => {
      const box = (node) => node.getBoundingClientRect();
      const panel = box(document.getElementById("market-chart")), map = box(document.getElementById("map"));
      const inside = (node) => {
        const at = box(node);
        return at.width > 0 && at.left >= panel.left - 0.5 && at.right <= panel.right + 0.5 && at.top >= panel.top - 0.5 && at.bottom <= panel.bottom + 0.5;
      };
      const parts = ["market-chart-title", "market-chart-unit", "market-chart-close", "market-chart-ranges", "market-chart-readout",
        "market-chart-plot", "market-chart-summary", "market-chart-credit"].map((id) => [id, inside(document.getElementById(id))]);
      const cells = [...document.querySelectorAll("#market-chart-summary dd")].map((dd) => inside(dd) && dd.scrollWidth <= dd.clientWidth + 1);
      const columns = new Set([...document.querySelectorAll("#market-chart-summary dd")].map((dd) => Math.round(box(dd).left))).size;
      const plot = box(document.getElementById("market-chart-plot"));
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
      const labels = [...document.querySelectorAll("#market-chart-plot text")].every((one) => {
        const at = box(one);
        return at.left >= plot.left - 0.5 && at.right <= plot.right + 0.5 && at.top >= plot.top - 0.5 && at.bottom <= plot.bottom + 0.5;
      });
      const textSize = parseFloat(getComputedStyle(document.querySelector("#market-chart-plot text.chart-axis-x")).fontSize);
      // "since 24 Nov 2025" on one line (found in review: the date was split in two).
      const sinceWhole = [...document.querySelectorAll('#market-chart-summary dd[data-key="change"] .chart-day')]
        .every((node) => node.getClientRects().length === 1);
      return {
        panel: [panel.left, panel.top, panel.right, panel.bottom], map: [map.left, map.top, map.right, map.bottom],
        parts, cells, columns, plotHeight: plot.height, rem, labels, textSize, sinceWhole,
        scroll: document.getElementById("market-chart").scrollHeight <= document.getElementById("market-chart").clientHeight + 1,
      };
    });
    await save(`i-size-${width}`);
    await save(`i-size-${width}-panel`, page.locator("#market-chart"));
    assert.ok(seen.panel[0] >= seen.map[0] && seen.panel[2] <= seen.map[2] && seen.panel[1] >= seen.map[1] && seen.panel[3] <= seen.map[3],
      `the panel is not inside the map at ${width} px: ${seen.panel} in ${seen.map}`);
    for (const [id, ok] of seen.parts) assert.ok(ok, `#${id} is cut at ${width} px`);
    assert.ok(seen.cells.every(Boolean), `a summary value is cut at ${width} px`);
    assert.ok(seen.scroll, `the panel overflows at ${width} px`);
    assert.ok(seen.plotHeight >= 8 * seen.rem - 0.5, `the plot is only ${seen.plotHeight} px high at ${width} px`);
    assert.ok(seen.labels, `an axis label sticks out of the plot at ${width} px`);
    assert.ok(seen.textSize >= 10, `the axis labels are ${seen.textSize} px at ${width} px`);
    assert.ok(seen.columns === 4 || seen.columns === 2, `the summary has ${seen.columns} columns at ${width} px`);
    assert.ok(seen.sinceWhole, `the "since" date of the change is split across two lines at ${width} px`);
  }
  // The card at the narrowest width: the button still beside the source, inside the card and the window.
  const card = await rectOf("#market-card"), button = await rectOf("#market-card-chart");
  assert.ok(card.left >= 0 && card.right <= 1000 && button.right <= card.right && button.left >= card.left);
  await page.setViewportSize(VIEWPORT);
  await sleep(300);
  // With the News tab docked beside the map, the chart centres over the narrower map and stays off the panel.
  await page.keyboard.press("n");
  await page.waitForSelector("#details", { state: "visible" });
  await until(async () => {
    const drawn = await drawing();
    return drawn.viewBox === `0 0 ${Math.round(drawn.width)} ${Math.round(drawn.height)}`;
  }, "the chart was not drawn again beside the docked panel");
  const docked = await rectOf("#details"), narrow = await rectOf("#map"), beside = await rectOf("#market-chart");
  assert.ok(beside.right <= docked.left + 0.5, "the chart lies over the docked panel");
  assert.ok(beside.left >= narrow.left && beside.right <= narrow.right);
  assert.ok(Math.abs((beside.left + beside.right) / 2 - (narrow.left + narrow.right) / 2) < 2, "not centred over the narrower map");
  assert.equal((await chart()).state, "ready");
  await save("i-beside-docked-panel");
  await page.keyboard.press("n");
  await page.waitForSelector("#details", { state: "hidden" });
  await closeEverything();
  nothingLeftThisPc();
});

test("j: with less motion asked for the panel just appears; otherwise one short slide; the line is never animated", async () => {
  await pin("brent");
  // One movement, the panels' slide in (ui/slide.ts, 240 ms), seen the moment it opens.
  await page.click("#market-card-chart");
  const moves = await page.evaluate(() => document.getElementById("market-chart").getAnimations().map((one) => one.effect.getComputedTiming().duration));
  assert.ok(moves.length === 1 && moves[0] >= 220 && moves[0] <= 280, `the panel moves for ${moves} ms`);
  await page.waitForSelector('#market-chart[data-state="ready"] path.chart-line');
  await slidesSettled(page);
  assert.equal(await page.evaluate(() => document.querySelector("#market-chart-plot path.chart-line").getAnimations().length), 0);
  await page.keyboard.press("Escape");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.click("#market-card-chart");
  await page.waitForSelector('#market-chart[data-state="ready"]');
  assert.equal(await page.evaluate(() => document.getElementById("market-chart").getAnimations().length), 0);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await closeEverything();
  nothingLeftThisPc();
});

test("k: answers the engine never gives are shown as plain words or not at all", async () => {
  const figure = await figureOf("usd-gbp");
  // staged: the engine's own answer spoiled with markup in the words, a link that is not https,
  // points that are no points, and some good ones.
  stage.hostile.set("usd-gbp", {
    ...(await stage.engineAnswer(page, "usd-gbp")),
    name: "<img src=x onerror=alert(1)>Pounds", credit: "<a href='https://bad.example.org'>click</a>",
    credit_link: "javascript:alert(1)", note: "<script>alert(2)</script>",
    points: [["2026-02-30", 0.7], ["yesterday", 0.7], [figure.date, "0.78"], [dayOf(dayNumber(figure.date) - 2), null],
      ...Array.from({ length: 30 }, (_, back) => [dayOf(dayNumber(figure.date) - 30 + back), 0.77 + back / 10000]),
      [figure.date, figure.value], { day: figure.date, value: 1 }, "nonsense"],
  });
  await pin("usd-gbp");
  await openChart("usd-gbp");
  assert.equal(await text("#market-chart-title"), "<img src=x onerror=alert(1)>Pounds");
  assert.equal(await text("#market-chart-credit"), "<a href='https://bad.example.org'>click</a>");
  assert.equal(await text("#market-chart-note"), "<script>alert(2)</script>");
  assert.equal(await page.locator("#market-chart a, #market-chart img, #market-chart script, #market-chart foreignObject").count(), 0);
  const shown = await chart();
  assert.equal(shown.points.length, 31);
  assert.ok(shown.points.every(([day, value]) => /^\d{4}-\d{2}-\d{2}$/.test(day) && typeof value === "number"));
  await save("k-hostile-answer", page.locator("#market-chart"));
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  // staged: another figure's answer (the engine's own, for usd-cny) is no answer.
  stage.hostile.set("usd-jpy", await stage.engineAnswer(page, "usd-cny"));
  await page.evaluate(() => document.activeElement?.blur());
  await pin("usd-jpy");
  await openChart("usd-jpy", { wait: false });
  await page.waitForSelector('#market-chart[data-state="error"]');
  assert.equal(await text("#market-chart-status-text"), "The engine's answer could not be used.");
  stage.hostile.clear();
  await closeEverything();
  nothingLeftThisPc();
});

test("l: the frame rate is the same with the chart open over 4,500 ships and planes", async () => {
  await page.keyboard.press("s");
  await page.keyboard.press("p");
  await page.evaluate(() => window.__maats.map.jumpTo({ center: [10, 25], zoom: 1.6 }));
  await mapSettled(page);
  const size = await page.evaluate(() => window.__maats.fleet.size());
  assert.deepEqual(size, { ships: 3000, planes: 1500 });
  await page.emulateMedia({ reducedMotion: "reduce" });          // the ticker stands still in both measurements
  await page.waitForFunction(() => document.getElementById("markets").dataset.ticker === "false");
  const closed = await frameTimes(page, 5);
  await page.evaluate(() => window.__maats.bus.emit("market:select", { id: "brent" }));   // staged, as a click would
  await page.waitForSelector('#market-card[data-pinned="true"]');
  await page.click("#market-card-chart");
  await page.waitForSelector('#market-chart[data-state="ready"] path.chart-line');
  await page.click('button.chart-range[data-range="5y"]');
  const open = await frameTimes(page, 5);
  // And with the pointer moving over the plot all the while.
  const plot = await rectOf("#market-chart-plot");
  const sweeping = (async () => {
    for (let step = 0; step < 120; step++) {
      await page.mouse.move(plot.left + ((step * 13) % plot.width), plot.top + plot.height / 2);
      await sleep(16);
    }
  })();
  const pointing = await frameTimes(page, 2);
  await sweeping;
  await save("l-frames-chart-open");
  const line = (name, f) => `${name}: median ${f.median.toFixed(1)} ms, 99th percentile ${f.p99.toFixed(1)} ms, worst ${f.worst.toFixed(1)} ms over ${f.frames} frames`;
  console.log(`frames at world zoom with ${size.ships} ships and ${size.planes} planes, 1366 by 768:`);
  console.log(line("  chart closed", closed));
  console.log(line("  chart open (5Y)", open));
  console.log(line("  chart open, pointer moving over it", pointing));
  assert.ok(open.median <= 20, `with the chart open the median frame took ${open.median.toFixed(1)} ms`);
  assert.ok(open.median <= closed.median + 2, `the chart costs frames: ${open.median.toFixed(1)} ms against ${closed.median.toFixed(1)} ms`);
  assert.ok(pointing.median <= closed.median + 4, `the crosshair costs frames: ${pointing.median.toFixed(1)} ms`);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.click('button.chart-range[data-range="1y"]');
  await closeEverything();
  for (const key of ["s", "p"]) await page.keyboard.press(key);
  await page.waitForFunction(() => window.__maats.fleet.size().ships + window.__maats.fleet.size().planes === 0);
  nothingLeftThisPc();
});

test("n: a keyboard search that takes the map to a ship closes the chart, which would hide the ship (found in review)", async () => {
  await page.keyboard.press("s");
  await page.waitForFunction(() => window.__maats.fleet.size().ships > 0);
  await pin("brent");
  await openChart("brent");
  await page.keyboard.press("Control+f");
  await page.waitForSelector("#search-input", { state: "visible" });
  assert.ok(await visible("#market-chart"), "opening search alone closed the chart");
  const answered = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === "/api/search" && url.searchParams.get("q") === "1111117" && !url.searchParams.has("remote");
  }, { timeout: 10000 });
  await page.keyboard.type("1111117", { delay: 30 });
  await answered;
  await sleep(150);
  await page.keyboard.press("Enter");
  await page.waitForSelector("#market-chart", { state: "hidden" });
  await until(async () => (await page.evaluate(() => window.__maats.fleet.selectedId)) !== null, "the search did not choose the ship");
  assert.equal(await chart(), null);
  await save("n-search-closed-chart");
  await closeEverything();
  for (let presses = 0; presses < 3 && (await page.evaluate(() => window.__maats.fleet.selectedId)) !== null; presses++) {
    await page.keyboard.press("Escape");
  }
  await page.keyboard.press("s");
  await page.waitForFunction(() => window.__maats.fleet.size().ships === 0);
  nothingLeftThisPc();
});

test("o: an older copy (stale) is shown at once when the chart opens again, and the engine is asked again behind it; a full answer is not (found in review)", async () => {
  const asks = () => stage.asked.filter((one) => one.startsWith("diesel?")).length;
  // staged: the engine's own answer of diesel, marked as an older copy kept on this PC.
  stage.hostile.set("diesel", { ...(await stage.engineAnswer(page, "diesel")), stale: true, note: "Staged: an older copy." });
  await pin("diesel");
  await openChart("diesel");
  assert.equal(asks(), 1);
  assert.equal(await text("#market-chart-note"), "Staged: an older copy.");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#market-chart", { state: "hidden" });
  // Opened again: the copy held is on show at once, and the engine is asked again (the service, maybe, by then).
  stage.hostile.clear();
  await page.click("#market-card-chart");
  await page.waitForSelector('#market-chart[data-figure="diesel"]', { state: "visible" });
  assert.equal((await chart()).state, "ready", "the older copy was not shown at once");
  await until(async () => asks() === 2, "the engine was not asked again behind the older copy");
  // The engine's full answer replaces it in place (no note but its own; diesel has none).
  await until(async () => hidden("#market-chart-note"), "the full answer did not replace the older copy");
  assert.equal((await chart()).state, "ready");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#market-chart", { state: "hidden" });
  // A full answer held is not asked again.
  await openChart("diesel");
  await sleep(300);
  assert.equal(asks(), 2);
  await save("o-full-answer-after-older-copy", page.locator("#market-chart"));
  await closeEverything();
  nothingLeftThisPc();
});

test("p: opening Settings closes a chart, which would lie over the panel's edge (found in review)", async () => {
  await pin("brent");
  await openChart("brent");
  await page.keyboard.press("Control+Comma");
  await page.waitForSelector("#settings-panel", { state: "visible" });
  await page.waitForSelector("#market-chart", { state: "hidden" });
  assert.equal(await chart(), null);
  await page.keyboard.press("Escape");
  await page.waitForSelector("#settings-panel", { state: "hidden" });
  await closeEverything();
  nothingLeftThisPc();
});

test("m: Markets off closes the chart and drops what it held; on again, a chart asks once more", async () => {
  await pin("brent");
  await openChart("brent");
  const asked = stage.asked.filter((one) => one.startsWith("brent")).length;
  await listen();
  await page.keyboard.press("m");
  await page.waitForSelector("#markets", { state: "hidden" });
  await page.waitForSelector("#market-chart", { state: "hidden" });
  assert.equal(await chart(), null);
  assert.ok(await hidden("#market-card"));
  assert.ok((await heard()).some(([event, payload]) => event === "market:chart" && payload === null));
  await page.keyboard.press("m");
  await page.waitForFunction(() => window.__maats.markets.figures().length === 10);
  await pin("brent");
  await openChart("brent");
  assert.equal(stage.asked.filter((one) => one.startsWith("brent")).length, asked + 1, "the history was not asked for again after the layer was off");
  await closeEverything();
  await page.keyboard.press("m");
  await page.waitForSelector("#markets", { state: "hidden" });
  // Every ask was for five years: the ranges are cut in the window.
  assert.ok(stage.asked.every((one) => one.endsWith("?range=5y")), stage.asked.join());
  nothingLeftThisPc();
  assert.deepEqual(realErrors(), []);
});
