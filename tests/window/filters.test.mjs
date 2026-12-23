// The ship filter in the window (docs/ARCHITECTURE.md, "Ship filters"): the
// real page in headless Edge against the real engine with the fake fleet. The
// made-up ships carry made-up facts (flag, AIS type, AIS class, registry); the
// four fixed ones are SILVER TESTWAVE (Malta, 70, A, registered in Malta),
// NORTHERN TESTER (Norway, 80, A, registry not known), TESTWAVE PILOT
// (Finland, 50, B) and ST. TEST-ÉCLAIR (Greece, 60, A, registered in Cyprus).
// Every count is read from the page's own fleet, never written in here.
//
// Every fact, the type tree, the saved setting and the search's `ship_facts`
// come from the real engine (`--source fake`). The test checks that every
// ship ITEM the page gets has the four facts (16 positions). STAGED, and
// marked so where it is done: in i, made-up reports handed to the page's
// websocket whose facts change (the engine's made-up ships never change
// theirs); in j, one made-up news alert; in h, 20,000 made-up ships sent to
// the page as one message, with the frame times, the time one change of the
// filter takes, the reading of the message and the page's memory printed.
//
//   cd window && npm run test:window
//
// Screenshots go to tests/artifacts/filters/. Every name and number is made up.

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  findLoneObject, freePort, frameTimes, goTo, launchBrowser, mapSettled, openPage, shot, sleep, startTestEngine,
  stopEngine, TEST_HOME, whereOnScreen,
} from "./harness.mjs";
import { slidesSettled } from "./harness.mjs";

const FOLDER = "filters";
const VIEWPORT = { width: 1366, height: 768 };
const SILVER = "s:200000001", NORTHERN = "s:200000002", PILOT = "s:200000003", ECLAIR = "s:200000004";

let port, engine, browser, page, context, external, errors;
/** Every object the page was told about, as the engine sent it, by id. */
const items = new Map();
/** Ship ITEMs the engine sent without the four facts (there must be none). */
let shortShipItems = 0;
/** The page's side of its websocket: what is sent here reaches the page as if from the engine. */
let routed = null;

/**
 * STAGED: a message handed to the page as if the engine had sent it, through
 * the page's own reading of messages. Used only for made-up ships whose facts
 * change (the engine's own made-up ships never change theirs) and for the
 * 20,000 ships of the last test.
 */
function stage(message) {
  const text = typeof message === "string" ? message : JSON.stringify(message);
  routed.send(text);
}

// ---------------------------------------------------------------- measuring

/**
 * Installed before the page's own code: times every frame's work (all the
 * requestAnimationFrame callbacks of one frame: the fleet, the map, deck.gl).
 * Not staging: a measuring tape. It records only while asked to.
 */
function timeFrames() {
  const original = window.requestAnimationFrame.bind(window);
  const tape = { on: false, time: -1, sum: 0, costs: [] };
  window.__frameTape = tape;
  window.requestAnimationFrame = (callback) => original((time) => {
    if (time !== tape.time) {
      if (tape.on && tape.time >= 0) tape.costs.push(tape.sum);
      tape.time = time;
      tape.sum = 0;
    }
    const started = performance.now();
    try {
      callback(time);
    } finally {
      tape.sum += performance.now() - started;
    }
  });
}

async function prepare(p) {
  await p.addInitScript(timeFrames);
  // Listens only: every message goes on to the page unchanged.
  await p.routeWebSocket(/\/ws$/, (ws) => {
    routed = ws;
    const server = ws.connectToServer();
    ws.onMessage((message) => server.send(message));
    server.onMessage((message) => {
      const data = JSON.parse(message);
      if (data.t === "upd") {
        for (const item of data.items) {
          if (item[1] === 0 && item.length !== 16) shortShipItems++;
          items.set(item[0], item);
        }
      } else if (data.t === "gone") {
        for (const id of data.ids) items.delete(id);
      }
      ws.send(message);
    });
  });
}

// ---------------------------------------------------------------- helpers

const save = (name, locator) => shot(page, FOLDER, name, locator);
const attr = (selector, name) => page.getAttribute(selector, name);
const visible = async (selector) => { await slidesSettled(page); return page.isVisible(selector); };
const text = async (selector) => (await page.textContent(selector)).replace(/\s+/g, " ").trim();
const number = (words) => Number(words.replace(/[^\d]/g, ""));
const filterNow = () => page.evaluate(() => window.__maats.bus.latest("ship-filter:set") ?? null);
const filtered = (ids = []) => page.evaluate((ids) => {
  const { fleet } = window.__maats;
  const state = fleet.filtered();
  return { held: state.held, shown: state.shown, size: fleet.size().ships, drawn: ids.map((id) => state.isShown(id)) };
}, ids);

async function until(happened, complaint, ms = 10000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, typeof complaint === "function" ? await complaint() : complaint);
    await sleep(50);
  }
}

function nothingLeftThisPc() {
  assert.deepEqual(external, [], "the page asked for something outside this machine");
}

function noErrors() {
  assert.deepEqual(errors, [], "the page reported errors");
}

async function layersOn(...layers) {
  for (const layer of layers) {
    const button = `#toolbar-left [data-layer="${layer}"]`;
    if ((await attr(button, "aria-pressed")) !== "true") await page.click(button);
  }
  await page.waitForFunction((layers) => layers.every((layer) =>
    document.querySelector(`#toolbar-left [data-layer="${layer}"]`).getAttribute("aria-pressed") === "true"), layers);
}

async function setLayer(layer, on) {
  const button = `#toolbar-left [data-layer="${layer}"]`;
  if (((await attr(button, "aria-pressed")) === "true") !== on) await page.click(button);
  await page.waitForFunction(([button, on]) => document.querySelector(button).getAttribute("aria-pressed") === String(on),
    [button, on]);
}

/** Opens the panel with a click (if closed) and brings a tab to the front. */
async function openPanel(choice) {
  if ((await attr("#ship-filter", "data-open")) !== "true") await page.click("#ship-filter-open");
  await page.waitForSelector("#ship-filter", { state: "visible" });
  if (choice) await page.click(`#ship-filter-tabs [data-choice="${choice}"]`);
}

async function closePanel() {
  if ((await attr("#ship-filter", "data-open")) === "true") await page.click("#ship-filter-close");
  await page.waitForSelector("#ship-filter", { state: "hidden" });
}

/** A filter set straight on the bus (what the panel sends), and the map's judging waited for. */
async function setFilter(filter) {
  await page.evaluate((filter) => window.__maats.bus.emit("ship-filter:set", filter), filter);
}

async function clearFilter() {
  await setFilter({});
  await page.evaluate(() => window.__maats.bus.emit("settings:set", { ship_filter: {} }));
}

/** The rows of the list on show: words, count, ticked, mixed, hidden. */
const panelRows = () => page.$$eval("#ship-filter-list > li", (lis) => lis.map((li) => ({
  cls: li.className, value: li.dataset.value ?? null, group: li.dataset.group ?? null,
  name: li.querySelector(".filter-name")?.textContent ?? "",
  count: Number((li.querySelector(".filter-count")?.textContent ?? "").replace(/[^\d]/g, "")),
  on: li.querySelector("input")?.checked ?? false, mixed: li.querySelector("input")?.indeterminate ?? false,
  hidden: li.hidden,
})));

/**
 * The counts the map side gives the panel, asked for afresh, beside a count of
 * the page's fleet made in the same moment from every ship it holds.
 */
const freshCounts = () => page.evaluate((ids) => {
  const { bus, fleet } = window.__maats;
  // (The map side counts at once when the panel opens; it is told so, and told again if the panel is closed.)
  const open = document.getElementById("ship-filter").dataset.open === "true";
  bus.emit("ship-filter:panel", { open: true });
  const given = bus.latest("ship-filter:counts");
  if (!open) bus.emit("ship-filter:panel", { open: false });
  const recount = { held: 0, flag: {}, type: {}, ais_class: {}, registry: {} };
  const add = (table, key) => { table[key] = (table[key] ?? 0) + 1; };
  for (const id of ids) {
    const item = fleet.itemOf(id);
    if (!item || item[1] !== 0) continue;
    recount.held++;
    add(recount.flag, JSON.stringify(item[12]));
    add(recount.type, JSON.stringify(item[13]));
    add(recount.ais_class, JSON.stringify(item[14]));
    add(recount.registry, JSON.stringify(item[15]));
  }
  const table = (pairs) => Object.fromEntries(pairs.filter(([, n]) => n > 0).map(([value, n]) => [JSON.stringify(value), n]));
  return {
    given: { held: given.held, shown: given.shown, flag: table(given.flag), type: table(given.type),
      ais_class: table(given.ais_class), registry: table(given.registry) },
    recount,
  };
}, [...items.keys()].filter((id) => id.startsWith("s:")));

/**
 * The ships of the page's fleet that pass a filter, worked out here from what
 * the page holds. `judge(facts, extra)` runs in the page: it sees only `extra`.
 */
const expectedShown = (judge, extra = null) => page.evaluate(([ids, source, extra]) => {
  // eslint-disable-next-line no-new-func
  const passes = new Function("facts", "extra", `return (${source})(facts, extra);`);
  let shown = 0;
  for (const id of ids) {
    const item = window.__maats.fleet.itemOf(id);
    if (item && item[1] === 0 && passes(item.slice(12, 16), extra)) shown++;
  }
  return shown;
}, [[...items.keys()].filter((id) => id.startsWith("s:")), judge.toString(), extra]);

/** Where the panel, the map, the details panel and the toolbars are, and what fits. */
const layout = () => page.evaluate(() => {
  const box = (id) => {
    const node = document.getElementById(id);
    return node && !node.hidden ? node.getBoundingClientRect().toJSON() : null;
  };
  const bar = document.getElementById("toolbar-left");
  const strip = document.getElementById("strip-top");
  const list = document.getElementById("ship-filter-list");
  return {
    panel: box("ship-filter"), map: box("map"), details: box("details"), button: box("ship-filter-open"),
    toolbar: bar.getBoundingClientRect().toJSON(), toolbarFits: bar.scrollHeight <= bar.clientHeight,
    stripFits: strip.scrollWidth <= strip.clientWidth, note: box("ship-filter-note"), slot: box("slot-notes"),
    listScrolls: list.scrollHeight > list.clientHeight,
    later: document.querySelector("#toolbar-left .later").getBoundingClientRect().toJSON(),
  };
});

// ---------------------------------------------------------------- the tests

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  rmSync(join(TEST_HOME, "settings.json"), { force: true });
  port = await freePort();
  engine = await startTestEngine(port);
  browser = await launchBrowser();
  ({ page, context, external, errors } = await openPage(browser, port, VIEWPORT, prepare));
  await page.evaluate(() => window.__maats.map.jumpTo({ center: [10, 30], zoom: 1.6 }));
  await mapSettled(page);
  errors.length = 0;
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  rmSync(join(TEST_HOME, "settings.json"), { force: true });
});

test("a: the Filter button sits under the Ships switch, off while Ships is off; F, the button and Esc open and close the panel", async () => {
  // Where it stands, and what it says.
  assert.deepEqual(await page.evaluate(() => {
    const button = document.getElementById("ship-filter-open");
    return [button.previousElementSibling.dataset.layer, button.nextElementSibling.dataset.layer, button.parentElement.id];
  }), ["ships", "planes", "toolbar-left"]);
  assert.equal(await attr("#ship-filter-open", "aria-controls"), "ship-filter");
  assert.equal(await attr("#ship-filter-open", "aria-keyshortcuts"), "F");
  assert.equal(await attr("#ship-filter-open", "data-keys"), "F");
  assert.equal(await text("#ship-filter-open"), "Filter");
  // Ships off: disabled, and F does nothing.
  await setLayer("ships", false);
  assert.equal(await page.isDisabled("#ship-filter-open"), true);
  assert.equal(await attr("#ship-filter-open", "data-tip"), "Switch on Ships to filter them");
  await page.keyboard.press("f");
  await sleep(200);
  assert.ok(!(await visible("#ship-filter")), "F opened the panel with Ships off");

  await layersOn("ships");
  await page.waitForFunction(() => window.__maats.fleet.size().ships > 2900, null, { timeout: 20000 });
  assert.equal(await page.isDisabled("#ship-filter-open"), false);
  assert.equal(await attr("#ship-filter-open", "data-tip"), "Choose which ships to show: flag, type, registered in, AIS class");
  // The engine itself gives every ship its four facts and the type tree (nothing is staged here).
  assert.equal(shortShipItems, 0, `${shortShipItems} ship items came without the four facts`);
  assert.ok([...items.values()].some((item) => item[1] === 0 && item[15] !== null), "no made-up ship has a registry");
  const tree = await page.evaluate(async () => (await (await fetch("/api/state")).json()).ship_types);
  assert.deepEqual(tree.map((group) => group.id),
    ["cargo", "tanker", "passenger", "fishing", "tug", "pleasure", "highspeed", "military", "other", "none"]);
  assert.deepEqual(items.get(ECLAIR)?.slice(12, 16), ["Greece", 60, "A", "Cyprus"], "ST. TEST-ÉCLAIR's facts");
  assert.deepEqual(items.get(PILOT)?.slice(12, 16), ["Finland", 50, "B", null], "TESTWAVE PILOT's facts");

  // F opens it with the keyboard in it, on the tab in front; F closes it again.
  await page.keyboard.press("f");
  await page.waitForSelector("#ship-filter", { state: "visible" });
  assert.equal(await attr("#ship-filter", "data-open"), "true");
  assert.equal(await attr("#ship-filter", "role"), "dialog");
  assert.equal(await attr("#ship-filter", "aria-label"), "Ship filter");
  assert.equal(await attr("#ship-filter-open", "aria-expanded"), "true");
  assert.equal(await page.evaluate(() => document.activeElement?.id), "ship-filter-tab-flag");
  assert.equal(await text("#ship-filter header h2"), "Ship filter");
  assert.equal(await text("#ship-filter header p"), "Shows only the ships you tick. The search still finds every ship.");
  assert.deepEqual(await page.$$eval("#ship-filter-tabs [role=tab]", (tabs) => tabs.map((tab) => tab.textContent.trim())),
    ["Flag", "Type", "Registered in", "AIS class"]);
  // Tab goes through the tabs, the find box, All, None, the boxes, Clear and, last, the cross.
  assert.deepEqual(await page.$$eval("#ship-filter button:not([role=tab]), #ship-filter input[type=search]",
    (parts) => parts.map((part) => part.id)), ["ship-filter-find", "ship-filter-all", "ship-filter-none", "ship-filter-clear",
    "ship-filter-close"]);
  // Left and Right move between the tabs.
  await page.keyboard.press("ArrowRight");
  assert.equal(await page.evaluate(() => document.activeElement?.id), "ship-filter-tab-type");
  assert.equal(await attr("#ship-filter-tab-type", "aria-selected"), "true");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  assert.equal(await page.evaluate(() => document.activeElement?.id), "ship-filter-tab-class");
  await page.keyboard.press("ArrowRight");
  assert.equal(await attr("#ship-filter-tab-flag", "aria-selected"), "true");
  await page.keyboard.press("f");
  await page.waitForSelector("#ship-filter", { state: "hidden" });
  assert.equal(await attr("#ship-filter-open", "aria-expanded"), "false");

  // The button opens it (a click: the keyboard is not put in it), a second press closes it.
  await page.click("#ship-filter-open");
  await page.waitForSelector("#ship-filter", { state: "visible" });
  assert.notEqual(await page.evaluate(() => document.activeElement?.closest("#ship-filter")?.id), "ship-filter");
  await page.click("#ship-filter-open");
  await page.waitForSelector("#ship-filter", { state: "hidden" });
  // A click on the map does NOT close it: the user pans and watches.
  await page.click("#ship-filter-open");
  const map = await page.locator("#map").boundingBox();
  await page.mouse.click(map.x + map.width * 0.7, map.y + map.height * 0.6);
  await sleep(200);
  assert.ok(await visible("#ship-filter"), "a click on the map closed the panel");
  // (The click may have landed on a ship: let it go again.)
  await page.evaluate(() => window.__maats.bus.emit("fleet:select", null));
  // Esc closes it, whatever is in the find box, in one press, and never stops the tracking.
  await page.fill("#ship-filter-find", "gre");
  await page.focus("#ship-filter-find");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#ship-filter", { state: "hidden" });
  // Opened by the keyboard on the button, closed by Esc: the keyboard goes back to the button.
  await page.focus("#ship-filter-open");
  await page.keyboard.press("Enter");
  await page.waitForSelector("#ship-filter", { state: "visible" });
  assert.equal(await page.evaluate(() => document.activeElement?.id), "ship-filter-tab-flag");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#ship-filter", { state: "hidden" });
  assert.equal(await page.evaluate(() => document.activeElement?.id), "ship-filter-open");
  // Switching Ships off closes it.
  await openPanel();
  await setLayer("ships", false);
  await page.waitForSelector("#ship-filter", { state: "hidden" });
  await layersOn("ships");
  await page.waitForFunction(() => window.__maats.fleet.size().ships > 2900, null, { timeout: 20000 });
  nothingLeftThisPc();
  noErrors();
});

test("b: every count in the panel is the page's own, and they add up to the ships held", async () => {
  await openPanel("flag");
  const { given, recount } = await freshCounts();
  assert.equal(given.held, recount.held, "the panel's 'held' is not the number of ships the page holds");
  assert.deepEqual(given.flag, recount.flag);
  assert.deepEqual(given.type, recount.type);
  assert.deepEqual(given.ais_class, recount.ais_class);
  assert.deepEqual(given.registry, recount.registry);
  const held = given.held;

  // Flag: one row per flag, most first, every ship in exactly one row.
  await sleep(100);
  let rows = await panelRows();
  assert.ok(rows.length >= 15, `only ${rows.length} flags listed`);
  assert.equal(rows.reduce((total, row) => total + row.count, 0), held, "the flag counts do not add up");
  for (const row of rows) assert.equal(row.count, given.flag[row.value], `the count of ${row.name}`);
  assert.ok(rows.every((row, i) => i === 0 || row.value === "null" || rows[i - 1].count >= row.count), "not most first");
  assert.ok(rows.every((row) => row.on), "with no filter every box is ticked");
  // A few made-up small craft have no flag (as live, an MMSI that names no country): their row is last.
  assert.equal(rows.at(-1).name, "Unknown flag");
  assert.equal(rows.at(-1).value, "null");
  const fmtB = new Intl.NumberFormat("en-US");
  assert.equal(await text("#ship-filter-coverage"),
    `Known for ${fmtB.format(held - rows.at(-1).count)} of ${fmtB.format(held)} ships`);
  assert.equal(await attr("#ship-filter-find", "placeholder"), "Find a flag");
  assert.equal(await text("#ship-filter-summary"), `Showing every ship: ${new Intl.NumberFormat("en-US").format(held)}`);
  assert.equal(await page.isDisabled("#ship-filter-clear"), true);
  await save("b-flag");

  // Type: the groups, then a group's detailed types.
  await page.click('#ship-filter-tabs [data-choice="type"]');
  assert.equal(await visible("#ship-filter-find"), false, "no find box on Type");
  rows = await panelRows();
  const groups = rows.filter((row) => row.cls.includes("filter-group") && !row.hidden);
  assert.equal(groups.reduce((total, row) => total + row.count, 0), held, "the type groups do not add up");
  for (const name of ["Cargo", "Tanker", "Passenger", "Fishing", "Tug or service", "Pleasure", "High-speed",
    "Military or law enforcement", "Other", "Not reported"]) {
    assert.ok(groups.some((row) => row.name === name), `no group "${name}"`);
  }
  assert.ok(rows.filter((row) => row.cls.includes("filter-sub")).every((row) => row.hidden), "detailed types shown folded");
  await page.click('#ship-filter-list li[data-group="cargo"].filter-group .filter-expand');
  assert.equal(await attr('#ship-filter-list li[data-group="cargo"].filter-group .filter-expand', "aria-expanded"), "true");
  rows = await panelRows();
  const cargo = rows.find((row) => row.group === "cargo" && row.cls.includes("filter-group"));
  const kinds = rows.filter((row) => row.group === "cargo" && row.cls.includes("filter-sub") && !row.hidden);
  assert.ok(kinds.length >= 2, "the cargo group has no detailed types on show");
  assert.equal(kinds.reduce((total, row) => total + row.count, 0), cargo.count, "the detailed types do not add up to their group");
  const notReported = groups.find((row) => row.name === "Not reported").count;
  assert.equal(await text("#ship-filter-coverage"), `Known for ${new Intl.NumberFormat("en-US").format(held - notReported)} of ${new Intl.NumberFormat("en-US").format(held)} ships`);
  await save("b-type");

  // Registered in: "Not known" last, always, and the coverage line says where it comes from.
  await page.click('#ship-filter-tabs [data-choice="registry"]');
  rows = await panelRows();
  assert.equal(rows.at(-1).name, "Not known");
  assert.equal(rows.at(-1).value, "null");
  assert.equal(rows.reduce((total, row) => total + row.count, 0), held);
  assert.equal(await attr("#ship-filter-find", "placeholder"), "Find a registry");
  const known = held - rows.at(-1).count;
  assert.equal(await text("#ship-filter-coverage"),
    `Known for ${new Intl.NumberFormat("en-US").format(known)} of ${new Intl.NumberFormat("en-US").format(held)} ships. `
    + "Only ships whose details you opened. Never guessed from the flag.");
  assert.ok(rows.some((row) => row.name === "Cyprus"), "no ship registered in Cyprus (ST. TEST-ÉCLAIR is)");
  await save("b-registry");

  // AIS class: the three rows, in that order.
  await page.click('#ship-filter-tabs [data-choice="class"]');
  rows = await panelRows();
  assert.deepEqual(rows.map((row) => row.name), ["A (ships)", "B (small craft)", "Not known"]);
  assert.equal(rows.reduce((total, row) => total + row.count, 0), held);
  assert.ok(rows[0].count > 0 && rows[1].count > 0, "the made-up fleet has both classes");
  await save("b-class");
  await closePanel();
  noErrors();
});

test("c: ticks take effect on the map at once; the note, the counters and the button follow; choices combine", async () => {
  await openPanel("flag");
  // "None", then Greece: only Greek ships.
  await page.click("#ship-filter-none");
  assert.deepEqual(await filterNow(), { flag: { only: [] } }, "None with an empty find box is 'only nothing'");
  let state = await filtered([ECLAIR]);
  assert.equal(state.shown, 0);
  assert.equal(await attr("#ship-filter-tab-flag", "data-active"), "true");
  await page.click('#ship-filter-list li[data-value="\\"Greece\\""] input');
  assert.deepEqual(await filterNow(), { flag: { only: ["Greece"] } });
  const greek = await expectedShown((facts) => facts[0] === "Greece");
  state = await filtered([ECLAIR, SILVER, NORTHERN]);
  assert.equal(state.shown, greek);
  assert.ok(greek > 20, `only ${greek} Greek ships`);
  assert.deepEqual(state.drawn, [true, false, false], "ST. TEST-ÉCLAIR shown, SILVER TESTWAVE and NORTHERN TESTER not");
  assert.equal(await text("#ship-filter-open"), "Filter on");
  assert.equal(await attr("#ship-filter-open", "data-active"), "true");
  assert.equal(await page.isDisabled("#ship-filter-clear"), false);
  const fmt = new Intl.NumberFormat("en-US");
  await until(async () => (await text("#ship-filter-summary")) === `Showing ${fmt.format(greek)} of ${fmt.format(state.held)} ships`,
    async () => `the summary says "${await text("#ship-filter-summary")}"`);
  // The counters count only the ships that pass.
  await until(async () => number(await text('output[data-count="ships"]')) === greek, "the Ships counter is not the filtered count");
  assert.equal(await text('#strip-top .readout[data-layer="ships"] output[data-count="ships"] + .unit'), "filtered");
  assert.equal(await attr('output[data-count="ships"]', "data-tip"),
    `${fmt.format(greek)} of ${fmt.format(state.held)} ships held pass your filter`);
  assert.equal(number(await text('#toolbar-left [data-layer="ships"] .tool-value')), greek);
  // While the panel is open the note is not shown; closed, it is.
  assert.equal(await visible("#ship-filter-note"), false);
  await save("c-greece-open");
  await closePanel();
  assert.equal(await text("#ship-filter-note-open"), `Filtered: ${fmt.format(greek)} of ${fmt.format(state.held)} ships`);
  assert.equal(await attr("#ship-filter-note", "role"), "status");
  await save("c-greece-note");

  // Combined with Registered in "Cyprus": ST. TEST-ÉCLAIR still.
  await openPanel("registry");
  await page.click("#ship-filter-none");
  await page.click('#ship-filter-list li[data-value="\\"Cyprus\\""] input');
  assert.deepEqual(await filterNow(), { flag: { only: ["Greece"] }, registry: { only: ["Cyprus"] } });
  state = await filtered([ECLAIR]);
  assert.equal(state.shown, await expectedShown((facts) => facts[0] === "Greece" && facts[3] === "Cyprus"));
  assert.deepEqual(state.drawn, [true]);
  // Both tabs carry the dot; the others do not.
  assert.deepEqual(await page.$$eval("#ship-filter-tabs [role=tab]", (tabs) => tabs.map((tab) => tab.dataset.active)),
    ["true", "false", "true", "false"]);
  await save("c-greece-cyprus");

  // Registered in "Not known" alone keeps NORTHERN TESTER (never guessed from its flag).
  await page.click("#ship-filter-clear");
  assert.deepEqual(await filterNow(), {});
  await page.click('#ship-filter-tabs [data-choice="registry"]');
  await page.click("#ship-filter-none");
  await page.click('#ship-filter-list li[data-value="null"] input');
  assert.deepEqual(await filterNow(), { registry: { only: [null] } });
  state = await filtered([NORTHERN, SILVER]);
  assert.deepEqual(state.drawn, [true, false]);
  assert.equal(state.shown, await expectedShown((facts) => facts[3] === null));

  // AIS class B keeps TESTWAVE PILOT; so does the group "Tug or service".
  await page.click("#ship-filter-clear");
  await page.click('#ship-filter-tabs [data-choice="class"]');
  await page.click('#ship-filter-list li[data-value="\\"A\\""] input');
  await page.click('#ship-filter-list li[data-value="null"] input');
  // Unticked from everything: written as "except" (one more untick never changes the kind).
  assert.deepEqual(await filterNow(), { class: { except: ["A", null] } });
  state = await filtered([PILOT, SILVER]);
  assert.deepEqual(state.drawn, [true, false]);
  assert.equal(state.shown, await expectedShown((facts) => facts[2] === "B"));
  await page.click("#ship-filter-clear");
  await page.click('#ship-filter-tabs [data-choice="type"]');
  await page.click("#ship-filter-none");
  await page.click('#ship-filter-list li[data-group="tug"].filter-group input');
  const tugNumbers = await page.evaluate(() => window.__maats.bus.latest("state").ship_types.find((group) => group.id === "tug")
    .kinds.flatMap((kind) => kind.numbers));
  assert.deepEqual([...(await filterNow()).type.only].sort((a, b) => a - b), [...tugNumbers].sort((a, b) => a - b));
  state = await filtered([PILOT, SILVER]);
  assert.deepEqual(state.drawn, [true, false]);
  assert.equal(state.shown, await expectedShown((facts, numbers) => numbers.includes(facts[1]), tugNumbers));
  // One detailed type out of the group: the group's box is mixed, and the rule stays "only" (it started from None).
  await page.click('#ship-filter-list li[data-group="tug"].filter-group .filter-expand');
  const firstKind = page.locator('#ship-filter-list li.filter-sub[data-group="tug"]:not([hidden]) input').first();
  await firstKind.click();
  const tugRow = (await panelRows()).find((row) => row.group === "tug" && row.cls.includes("filter-group"));
  assert.equal(tugRow.mixed, true, "the group's box is not mixed with one of its types unticked");
  // "Everything but pleasure craft": All, then untick the group: written as except, which lets in a new type.
  await page.click("#ship-filter-all");
  assert.deepEqual(await filterNow(), {});
  await page.click('#ship-filter-list li[data-group="pleasure"].filter-group input');
  assert.deepEqual([...(await filterNow()).type.except].sort((a, b) => a - b), [36, 37]);
  assert.equal((await filtered()).shown, await expectedShown((facts) => facts[1] !== 36 && facts[1] !== 37));
  await save("c-no-pleasure");

  // The find box on Flag: the rows narrow; "All" then ticks only the rows on show.
  await page.click("#ship-filter-clear");
  await page.click('#ship-filter-tabs [data-choice="flag"]');
  await page.fill("#ship-filter-find", "  united ");
  let rows = (await panelRows()).filter((row) => !row.hidden);
  assert.deepEqual(rows.map((row) => row.name).sort(), ["United Kingdom", "United States"]);
  await page.click("#ship-filter-none");
  assert.deepEqual((await filterNow()).flag.except.sort(), ["United Kingdom", "United States"]);
  await page.fill("#ship-filter-find", "Žzq");   // no flag holds it, accents or not
  assert.equal(await text("#ship-filter-nothing"), 'No flag holds "Žzq"');
  assert.equal((await panelRows()).filter((row) => !row.hidden).length, 0);
  // Accents and case do not matter: "GRÉE" finds Greece.
  await page.fill("#ship-filter-find", "GRÉE");
  assert.equal(await visible("#ship-filter-nothing"), false);
  rows = (await panelRows()).filter((row) => !row.hidden);
  assert.deepEqual(rows.map((row) => row.name), ["Greece"]);
  await page.fill("#ship-filter-find", "");
  assert.equal((await panelRows()).filter((row) => row.hidden).length, 0);
  // The find box is kept per tab while the panel is open.
  await page.fill("#ship-filter-find", "malt");
  await page.click('#ship-filter-tabs [data-choice="class"]');
  await page.click('#ship-filter-tabs [data-choice="flag"]');
  assert.equal(await page.inputValue("#ship-filter-find"), "malt");
  await page.fill("#ship-filter-find", "");
  await page.click("#ship-filter-clear");
  // F closes it from a box too (a box takes no typing).
  await page.focus("#ship-filter-list li input");
  await page.keyboard.press("f");
  await page.waitForSelector("#ship-filter", { state: "hidden" });
  assert.equal(await visible("#ship-filter-note"), false, "the note stays with no filter");
  assert.equal(await text('#strip-top .readout[data-layer="ships"] output[data-count="ships"] + .unit'), "known");
  noErrors();
});

test("d: a hidden ship is not drawn: no hover card, no click, not counted in view, never news", async () => {
  await clearFilter();
  // A lone, moving ship of some flag, centred; then a filter that hides that flag.
  const id = await findLoneObject(page, items, 0, 10, (item) => item[12] !== null && item[12] !== "Malta");
  const item = items.get(id);
  await setFilter({ flag: { except: [item[12]] } });
  await mapSettled(page);
  assert.deepEqual((await filtered([id])).drawn, [false]);
  const at = await whereOnScreen(page, items, id);
  await page.mouse.move(at.x - 30, at.y - 30);
  await sleep(250);
  await page.mouse.move(at.x, at.y);
  await sleep(600);
  assert.notEqual(await page.evaluate(() => window.__maats.bus.latest("fleet:hover")?.id ?? null), id, "a hidden ship took the pointer");
  await save("d-hidden-under-pointer");
  await page.mouse.click(at.x, at.y);
  await sleep(300);
  assert.notEqual(await page.evaluate(() => window.__maats.fleet.selectedId), id, "a hidden ship was clicked");
  // In view: only the shown are counted.
  await sleep(1100);
  const inView = await page.evaluate((ids) => {
    const { map, fleet, bus } = window.__maats;
    const bounds = map.getBounds();
    const state = fleet.filtered();
    let shown = 0;
    for (const one of ids) {
      const where = state.isShown(one) ? fleet.positionOf(one) : null;
      if (where && bounds.contains(where)) shown++;
    }
    return { shown, said: bus.latest("fleet:counts").shipsInView };
  }, [...items.keys()].filter((one) => one.startsWith("s:")));
  assert.ok(Math.abs(inView.shown - inView.said) <= 2, `in view: ${inView.said}, counted here: ${inView.shown}`);
  // Clear: the same ship takes the pointer at once.
  await clearFilter();
  await page.mouse.move(at.x - 30, at.y - 30);
  await sleep(250);
  const again = await whereOnScreen(page, items, id);
  await page.mouse.move(again.x, again.y);
  await page.waitForFunction((id) => window.__maats.bus.latest("fleet:hover")?.id === id, id, { timeout: 5000 });
  await page.mouse.move(5, 300);
  noErrors();
});

test("e: the search still finds a hidden ship and says so; choosing it tracks and shows it; Esc goes in order", async () => {
  await page.evaluate(() => window.__maats.map.jumpTo({ center: [10, 30], zoom: 1.6 }));
  await setFilter({ flag: { only: ["Finland"] } });
  await page.keyboard.press("/");
  await page.waitForSelector("#search-input", { state: "visible" });
  const answered = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/search"
    && new URL(response.url()).searchParams.get("q") === "silver testwave");
  await page.keyboard.type("silver testwave", { delay: 20 });
  const answer = await (await answered).json();
  // The engine's own answer carries the ship's facts (nothing staged).
  assert.deepEqual(answer.results.find((result) => result.id === SILVER)?.ship_facts, ["Malta", 70, "A", "Malta"]);
  await page.waitForSelector(".search-result");
  const row = page.locator('.search-result[data-id="s:200000001"]');
  assert.equal(await row.getAttribute("data-hidden"), "true");
  assert.equal(await row.locator(".search-hidden").textContent(), "hidden by your filter");
  // The mark stands after the facts line.
  assert.equal(await row.evaluate((li) => li.querySelector(".search-hidden").previousElementSibling.className), "search-facts");
  await save("e-search-hidden");
  // A ship that passes is not marked: TESTWAVE PILOT (Finland) when "testwave" is typed.
  await page.fill("#search-input", "");
  const second = page.waitForResponse((response) => new URL(response.url()).searchParams.get("q") === "testwave");
  await page.keyboard.type("testwave", { delay: 20 });
  await second;
  await page.waitForSelector('.search-result[data-id="s:200000003"]');
  assert.equal(await page.getAttribute('.search-result[data-id="s:200000003"]', "data-hidden"), null);
  assert.equal(await page.getAttribute('.search-result[data-id="s:200000001"]', "data-hidden"), "true");
  // Chosen: the map flies there and tracks it, and it is shown while tracked.
  await page.click('.search-result[data-id="s:200000001"]');
  await page.waitForFunction(() => window.__maats.fleet.selectedId === "s:200000001", null, { timeout: 10000 });
  await page.waitForSelector("#details-filtered", { state: "visible" });
  assert.equal(await text("#details-filtered"), "Hidden by your ship filter: shown while you track it.");
  assert.equal(await attr("#details-filtered", "role"), "status");
  const finnish = await expectedShown((facts) => facts[0] === "Finland");
  const state = await filtered([SILVER]);
  assert.deepEqual(state.drawn, [true], "the tracked ship is not drawn");
  assert.equal(state.shown, finnish, "the tracked ship is counted among those that pass");
  assert.equal(await page.evaluate(() => window.__maats.bus.latest("fleet:counts").hiddenTracked), SILVER);
  await mapSettled(page);
  await save("e-tracked-hidden");
  // Esc in order: with the panel open, Esc closes the panel and the tracking goes on.
  await openPanel();
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press("Escape");
  await page.waitForSelector("#ship-filter", { state: "hidden" });
  assert.equal(await page.evaluate(() => window.__maats.fleet.selectedId), SILVER, "Esc that closed the panel stopped the tracking");
  // The next Esc lets go of it: it disappears from the map, and the line goes.
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => window.__maats.fleet.selectedId === null);
  assert.deepEqual((await filtered([SILVER])).drawn, [false]);
  assert.equal(await visible("#details-filtered"), false);
  assert.equal(await page.evaluate(() => window.__maats.bus.latest("fleet:counts").hiddenTracked), null);
  // Esc in the find box closes its list first, then the panel.
  await openPanel();
  await page.keyboard.press("/");
  await page.waitForSelector('#search[data-open="true"]', { state: "attached" });
  await page.keyboard.press("Escape");
  await page.waitForSelector('#search[data-open="false"]', { state: "attached" });
  assert.ok(await visible("#ship-filter"), "Esc in the search box also closed the panel");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#ship-filter", { state: "hidden" });
  await clearFilter();
  nothingLeftThisPc();
  noErrors();
});

test("f: remembered after a reload; Clear on the note; a broken setting gives no filter", async () => {
  await openPanel("class");
  await page.click('#ship-filter-list li[data-value="\\"B\\""] input');
  assert.deepEqual(await filterNow(), { class: { except: ["B"] } });
  // Saved half a second after the last tick.
  await until(async () => JSON.stringify(await page.evaluate(async () => (await (await fetch("/api/state")).json()).settings.ship_filter))
    === JSON.stringify({ class: { except: ["B"] } }), "the filter was not saved", 5000);
  await closePanel();
  await page.reload();
  await page.evaluate(() => window.__maats.ready);
  await page.waitForFunction(() => JSON.stringify(window.__maats.bus.latest("ship-filter:set")) === '{"class":{"except":["B"]}}');
  await page.waitForFunction(() => window.__maats.fleet.size().ships > 2900, null, { timeout: 20000 });
  assert.equal(await text("#ship-filter-open"), "Filter on");
  await page.waitForSelector("#ship-filter-note", { state: "visible" });
  const state = await filtered([PILOT, SILVER]);
  assert.deepEqual(state.drawn, [false, true], "after a reload the filter is not in force");
  await save("f-after-reload");
  // Clear on the note: every ship again, saved at once, and the line goes.
  const saved = page.waitForRequest((request) => request.method() === "PUT" && request.url().endsWith("/api/settings"));
  await page.click("#ship-filter-note-clear");
  assert.deepEqual(JSON.parse((await saved).postData()), { ship_filter: {} });
  await page.waitForSelector("#ship-filter-note", { state: "hidden" });
  assert.equal((await filtered()).shown, (await filtered()).held);
  assert.equal(await text("#ship-filter-open"), "Filter");

  // A tick, and the page gone well within the half second: the waiting save is sent as the page goes.
  await openPanel("class");
  await page.click('#ship-filter-list li[data-value="\\"A\\""] input');
  assert.deepEqual(await filterNow(), { class: { except: ["A"] } });
  await page.reload();
  const savedOnLeave = () => page.evaluate(async () => JSON.stringify((await (await fetch("/api/state")).json()).settings.ship_filter));
  await until(async () => (await savedOnLeave()) === '{"class":{"except":["A"]}}',
    async () => `the tick made just before the page went was not saved: ${await savedOnLeave()}`, 5000);
  await page.evaluate(() => window.__maats.ready);
  await clearFilter();
  await until(async () => (await savedOnLeave()) === "{}", "the filter was not cleared", 5000);
  await page.waitForFunction(() => window.__maats.fleet.size().ships > 2900, null, { timeout: 20000 });

  // A broken ship_filter in settings.json: the window starts with no filter, and no error.
  const home = mkdtempSync(join(tmpdir(), "maats-filter-"));
  const brokenValue = { flag: { only: "Finland" }, class: { only: ["C"] } };
  writeFileSync(join(home, "settings.json"), JSON.stringify({ ship_filter: brokenValue }));
  const brokenPort = await freePort();
  const broken = await startTestEngine(brokenPort, home);
  try {
    // (No listening here: this second page's ships must not mix with the first page's.)
    const opened = await openPage(browser, brokenPort, { width: 1000, height: 560 }, (p) => p.addInitScript(timeFrames));
    const said = await opened.page.evaluate(async () => (await (await fetch("/api/state")).json()).settings.ship_filter);
    assert.deepEqual(said, {}, "the engine kept a broken ship_filter from settings.json");
    await opened.page.waitForFunction(() => JSON.stringify(window.__maats.bus.latest("ship-filter:set")) === "{}");
    assert.equal(await opened.page.textContent("#ship-filter-open-text"), "Filter");
    assert.deepEqual(opened.errors, []);
    assert.deepEqual(opened.external, []);
    await opened.context.close();
  } finally {
    await stopEngine(broken);
    rmSync(home, { recursive: true, force: true });
  }
  noErrors();
});

test("g: the panel fits beside the details at 1920 x 1080, 1366 x 768 and 1000 px wide; nothing is pushed out of sight", async () => {
  await page.evaluate(() => window.__maats.map.jumpTo({ center: [24.95, 60.15], zoom: 9 }));
  await page.evaluate((id) => window.__maats.bus.emit("fleet:select", { id }), PILOT);
  await setFilter({ flag: { except: ["Finland"] } });   // TESTWAVE PILOT is tracked though the filter would hide it
  await page.waitForSelector("#details-filtered", { state: "visible" });
  for (const [width, height] of [[1920, 1080], [1366, 768], [1000, 560]]) {
    await page.setViewportSize({ width, height });
    await sleep(500);
    await openPanel("flag");
    const seen = await layout();
    assert.ok(seen.panel, `no panel at ${width} px`);
    assert.ok(seen.panel.left >= seen.map.left - 0.5 && seen.panel.right <= seen.map.right + 0.5,
      `the panel leaves the map's width at ${width} px`);
    assert.ok(seen.panel.top >= seen.map.top - 0.5 && seen.panel.bottom <= seen.map.bottom + 0.5,
      `the panel is taller than the map at ${width} px`);
    assert.ok(seen.details && seen.panel.right <= seen.details.left + 0.5, `the panel covers the details panel at ${width} px`);
    assert.ok(seen.panel.width <= 22 * 17 + 1, "wider than 22rem");
    assert.ok(seen.toolbarFits, `the left toolbar does not fit at ${width} x ${height}`);
    assert.ok(seen.button.bottom <= seen.toolbar.bottom && seen.later.bottom <= seen.toolbar.bottom + 0.5,
      `the toolbar is cut at ${width} x ${height}`);
    assert.ok(seen.stripFits, `the top strip overflows at ${width} px with "filtered" in it`);
    // What does not fit scrolls inside the list, never past the map.
    if (seen.listScrolls) assert.ok(seen.panel.bottom <= seen.map.bottom + 0.5);
    await save(`g-panel-${width}`);
    // The tabs' words are not cut.
    const cut = await page.$$eval("#ship-filter-tabs [role=tab]", (tabs) => tabs.filter((tab) => tab.scrollWidth > tab.clientWidth + 1)
      .map((tab) => tab.textContent));
    assert.deepEqual(cut, [], `tab words cut at ${width} px`);
    await page.click('#ship-filter-tabs [data-choice="type"]');
    await save(`g-panel-type-${width}`);
    await closePanel();
    // The filter's chip stands in the Notes slot at the top left of the map, on its one line. (A passing note
    // folds the chips away for up to 8 seconds: wait for the chip.)
    await page.waitForSelector("#slot-notes #ship-filter-note", { state: "visible", timeout: 40000 });
    const note = await layout();
    assert.ok(note.note && note.note.right <= note.map.right && note.note.left >= note.map.left, `the note leaves the map at ${width} px`);
    assert.ok(note.slot && note.note.top >= note.slot.top - 0.5 && note.note.bottom <= note.slot.bottom + 0.5
      && note.slot.top - note.map.top < 12, `the chip is not on the Notes slot's line at ${width} px: ${JSON.stringify([note.note, note.slot])}`);
    await save(`g-note-${width}`);
  }
  await page.setViewportSize(VIEWPORT);
  await page.evaluate(() => window.__maats.bus.emit("fleet:select", null));
  await clearFilter();
  noErrors();
});

/** A made-up ship ITEM of 16 positions (staged: the engine never sends it). */
function madeShip(id, lat, lon, ts, [flag, type, aisClass, registry], name = "STAGED TESTBOAT") {
  return [id, 0, lat, lon, 0, 0, ts, 90, 6, name, 12, null, flag, type, aisClass, registry];
}

/** How many ships held the map side counts for each AIS class and registry (asked afresh). */
const panelCounts = () => page.evaluate(() => {
  const { bus } = window.__maats;
  const open = document.getElementById("ship-filter").dataset.open === "true";
  bus.emit("ship-filter:panel", { open: true });
  const given = bus.latest("ship-filter:counts");
  if (!open) bus.emit("ship-filter:panel", { open: false });
  return { held: given.held, shown: given.shown, cls: Object.fromEntries(given.ais_class.map(([v, n]) => [String(v), n])),
    registry: Object.fromEntries(given.registry.map(([v, n]) => [String(v), n])) };
});

test("i: a new report that changes a ship's facts moves it across the filter: map, hover card, counts; a registry that comes later lets it in", async () => {
  await clearFilter();
  // Two made-up small craft in an empty part of the world (no made-up ship goes there).
  await goTo(page, 10, 21, 7);
  const BOAT = "s:299000001", LATE = "s:299000002";
  let ts = Date.now() / 1000;
  const send = (...ships) => {
    for (const ship of ships) items.set(ship[0], ship);
    stage({ t: "upd", now: Date.now() / 1000, items: ships });
  };
  send(madeShip(BOAT, 21, 10, ts, ["Testland", 37, "B", null]));
  await page.waitForFunction((id) => window.__maats.fleet.itemOf(id) !== null, BOAT);

  // Only class B: the boat is shown, and takes the pointer.
  await setFilter({ class: { only: ["B"] } });
  let state = await filtered([BOAT]);
  assert.deepEqual(state.drawn, [true]);
  const before = await panelCounts();
  const at = await whereOnScreen(page, items, BOAT);
  assert.ok(at.nearest > 60, "the made-up boat is not alone");
  await page.mouse.move(at.x - 40, at.y - 40);
  await sleep(250);
  await page.mouse.move(at.x, at.y);
  await page.waitForFunction((id) => window.__maats.bus.latest("fleet:hover")?.id === id, BOAT, { timeout: 5000 });
  await save("i-boat-hovered");

  // Its next report says class A: it leaves the map, the card goes, the counts follow.
  ts += 1;
  send(madeShip(BOAT, 21, 10, ts, ["Testland", 37, "A", null]));
  await page.waitForFunction((id) => window.__maats.fleet.itemOf(id)?.[14] === "A", BOAT);
  state = await filtered([BOAT]);
  assert.deepEqual(state.drawn, [false], "a ship whose new report fails the filter is still drawn");
  assert.equal(state.held, before.held);
  assert.equal(state.shown, before.shown - 1);
  assert.equal(await page.evaluate(() => window.__maats.bus.latest("fleet:hover")), null, "the hover card stayed");
  let after = await panelCounts();
  assert.equal(after.cls.A, before.cls.A + 1);
  assert.equal(after.cls.B, before.cls.B - 1);
  await until(async () => (await page.evaluate(() => window.__maats.bus.latest("fleet:counts").ships)) === state.shown,
    "the Ships counter did not follow");
  await save("i-boat-turned-a");
  // And back to B: shown and counted again.
  ts += 1;
  send(madeShip(BOAT, 21, 10, ts, ["Testland", 37, "B", null]));
  await page.waitForFunction((id) => window.__maats.fleet.itemOf(id)?.[14] === "B", BOAT);
  state = await filtered([BOAT]);
  assert.deepEqual(state.drawn, [true]);
  assert.equal(state.shown, before.shown);

  // Registered in: unticking "Not known" from everything means "only the ships whose registry is known".
  await page.mouse.move(5, 300);
  await clearFilter();
  await openPanel("registry");
  await page.click('#ship-filter-list li[data-value="null"] input');
  assert.deepEqual(await filterNow(), { registry: { except: [null] } });
  send(madeShip(LATE, 21.3, 10.4, ts, ["Testland", 70, "A", null], "STAGED LATECOMER"));
  await page.waitForFunction((id) => window.__maats.fleet.itemOf(id) !== null, LATE);
  state = await filtered([LATE, BOAT]);
  assert.deepEqual(state.drawn, [false, false], "ships with no registry are shown");
  const shownBefore = state.shown;
  // Its details are opened (live: Open Waters' record brings the registry): the next report carries it.
  ts += 1;
  send(madeShip(LATE, 21.3, 10.4, ts, ["Testland", 70, "A", "Testmark Registry"], "STAGED LATECOMER"));
  await page.waitForFunction((id) => window.__maats.fleet.itemOf(id)?.[15] === "Testmark Registry", LATE);
  state = await filtered([LATE]);
  assert.deepEqual(state.drawn, [true], "a ship whose registry arrived later stays hidden");
  assert.equal(state.shown, shownBefore + 1);
  after = await panelCounts();
  assert.equal(after.registry["Testmark Registry"], 1);
  // Its row comes, ticked, with the counts (about once a second).
  await until(async () => (await panelRows()).some((row) => row.name === "Testmark Registry" && row.on && row.count === 1),
    async () => `no ticked row for the new registry: ${JSON.stringify((await panelRows()).slice(-3))}`);
  await save("i-registry-arrived");
  await closePanel();
  await clearFilter();
  stage({ t: "gone", ids: [BOAT, LATE] });
  items.delete(BOAT);
  items.delete(LATE);
  await page.waitForFunction(([a, b]) => window.__maats.fleet.itemOf(a) === null && window.__maats.fleet.itemOf(b) === null,
    [BOAT, LATE]);
  noErrors();
});

test("j: a news alert banner never lies over the filter's chip and its Clear", async () => {
  await page.evaluate(() => window.__maats.map.jumpTo({ center: [10, 30], zoom: 1.6 }));
  await setFilter({ class: { only: ["A"] } });
  await layersOn("news");
  // STAGED: one news message handed to the page's bus with a made-up alert (as alerts.test.mjs k2 does).
  await page.evaluate(() => {
    const { bus } = window.__maats;
    const brief = bus.latest("news");
    const now = Date.now() / 1000;
    bus.emit("news", { ...brief, alerts: [
      ["n:fake-press:00000000f0b1", 3, "press", "Staged severe: made-up storm TESTFOUR over a made-up sea",
        "Example Shipping Daily", now - 30, now, false, null, null],
      ...(brief?.alerts ?? [])] });
  });
  await page.waitForSelector("#alerts", { state: "visible" });
  const boxes = () => page.evaluate(() => {
    const box = (id) => document.getElementById(id).getBoundingClientRect().toJSON();
    const clear = box("ship-filter-note-clear");
    const hit = document.elementFromPoint(clear.left + clear.width / 2, clear.top + clear.height / 2);
    return { banner: box("alerts"), note: box("ship-filter-note"), map: box("map"),
      holders: [document.getElementById("ship-filter-note").parentElement.id, document.getElementById("alerts").parentElement.id],
      clearOnTop: hit?.closest("#ship-filter-note-clear") !== null,
      line: window.__maats.slots.alert()?.line ?? null };
  });
  // The chip is in the Notes slot at the top left, the banner in the Alert slot: the banner takes the free span
  // beside the chip on the top line, or the second line where there is none (ui/slots.ts; layout.test.mjs holds
  // the cases). (A passing note folds the chip away for up to 8 seconds: wait for the chip.)
  for (const [width, height] of [[1000, 720], [1366, 768], [1920, 1080]]) {
    await page.setViewportSize({ width, height });
    await sleep(400);
    await page.waitForSelector("#ship-filter-note", { state: "visible", timeout: 40000 });
    const seen = await boxes();
    assert.deepEqual(seen.holders, ["slot-notes", "slot-alert"]);
    const across = seen.banner.left < seen.note.right && seen.note.left < seen.banner.right;
    const level = seen.banner.top < seen.note.bottom - 0.5 && seen.note.top < seen.banner.bottom - 0.5;
    assert.ok(!(across && level), `the banner lies over the filter's chip at ${width} px: ${JSON.stringify(seen)}`);
    assert.ok(seen.clearOnTop, `the chip's Clear cannot be clicked at ${width} px`);
    assert.ok(seen.note.bottom <= seen.map.bottom && seen.note.top >= seen.map.top, `the chip left the map at ${width} px`);
    assert.ok(seen.banner.left >= seen.map.left && seen.banner.right <= seen.map.right + 0.5, `the banner left the map at ${width} px`);
    await save(`j-alert-and-note-${width}`);
  }
  // The banner goes: the chip is where it was (the banner finds its place beside the chip, not the other way round).
  await page.setViewportSize({ width: 1000, height: 720 });
  await sleep(400);
  await page.waitForSelector("#ship-filter-note", { state: "visible", timeout: 40000 });
  const withBanner = (await boxes()).note;
  await page.click("#alert-close");
  await page.waitForSelector("#alerts", { state: "hidden" });
  await sleep(400);
  const without = (await boxes()).note;
  assert.ok(Math.abs(without.top - withBanner.top) < 0.5 && Math.abs(without.left - withBanner.left) < 0.5,
    `the chip moved when the banner left: ${JSON.stringify([withBanner, without])}`);
  await page.setViewportSize(VIEWPORT);
  await setLayer("news", false);
  await clearFilter();
  noErrors();
});

test("h: 20,000 made-up ships: a change of the filter is quick, and frames cost no more (printed)", async () => {
  await page.evaluate(() => window.__maats.map.jumpTo({ center: [10, 30], zoom: 2 }));
  await mapSettled(page);
  // 20,000 made-up ships, spread over the world in view, sent to the page as one "upd" of the
  // engine's (STAGED), so that the page's own reading of the message is timed with the rest.
  const flags = ["Finland", "Malta", "Greece", "Norway", "Panama", "Liberia", "Japan", null];
  const sentAt = Date.now() / 1000;
  const made = [];
  let seed = 1;
  const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let i = 0; i < 20000; i++) {
    const cls = Math.floor(random() * 8);
    made.push([`s:9${String(i).padStart(8, "0")}`, 0, -60 + random() * 130, -170 + random() * 340, random() * 20,
      random() * 360, sentAt, null, cls, `MADE UP ${i}`, 40 + random() * 200, null,
      flags[i % flags.length], [70, 80, 60, 30, 52, 37, 40, 0][cls], i % 7 ? "A" : "B", i % 3 ? null : "Malta"]);
  }
  const message = JSON.stringify({ t: "upd", now: sentAt, items: made });
  // The page's memory (its JavaScript heap, after a collection) before and after taking them in.
  const cdp = await context.newCDPSession(page);
  const heap = async () => {
    await cdp.send("HeapProfiler.collectGarbage");
    return (await cdp.send("Runtime.getHeapUsage")).usedSize;
  };
  const heapBefore = await heap();
  // The time the fleet takes to take in a big report (a measuring tape round its update; nothing changed).
  await page.evaluate(() => {
    const { fleet } = window.__maats;
    const update = fleet.update.bind(fleet);
    window.__bigUpdates = [];
    fleet.update = (list) => {
      const started = performance.now();
      update(list);
      if (list.length >= 10000) window.__bigUpdates.push(performance.now() - started);
    };
  });
  stage(message);
  await page.waitForFunction(() => window.__bigUpdates.length === 1, null, { timeout: 20000 });
  const added = await page.evaluate(() => window.__maats.fleet.size().ships);
  assert.ok(added >= 20000, `only ${added} ships held`);
  const parseMs = await page.evaluate((text) => {
    const started = performance.now();
    JSON.parse(text);
    return performance.now() - started;
  }, message);
  await sleep(1500);
  const heapAfter = await heap();
  // The work of each frame (every requestAnimationFrame callback of it), over a few seconds.
  const busy = () => page.evaluate((seconds) => new Promise((resolve) => {
    const tape = window.__frameTape;
    tape.costs = [];
    tape.on = true;
    setTimeout(() => {
      tape.on = false;
      const costs = [...tape.costs].sort((a, b) => a - b);
      const at = (share) => costs[Math.min(costs.length - 1, Math.floor(share * costs.length))];
      resolve({ frames: costs.length, median: at(0.5), p95: at(0.95) });
    }, seconds * 1000);
  }), 4);
  const noFilter = await frameTimes(page, 4);
  const noFilterBusy = await busy();
  // A filter that keeps about two thirds of them.
  await setFilter({ class: { only: ["A"] }, flag: { except: ["Japan", "Panama"] } });
  const kept = (await filtered()).shown;
  await sleep(500);
  const withFilter = await frameTimes(page, 4);
  const withFilterBusy = await busy();
  // The same 20,000 reported again a second later, half of them now of the other class: the
  // judging of each report with the filter set, in the one pass over the message's items.
  const flipped = made.map((item, i) => {
    const again = [...item];
    again[6] = sentAt + 1;
    if (i % 2 === 0) again[14] = item[14] === "A" ? "B" : "A";
    return again;
  });
  stage({ t: "upd", now: sentAt + 1, items: flipped });
  await page.waitForFunction(() => window.__bigUpdates.length === 2, null, { timeout: 20000 });
  const [takeInMs, againMs] = await page.evaluate(() => window.__bigUpdates);
  await page.evaluate(() => { delete window.__maats.fleet.update; });   // the tape comes off
  // One change of the filter, ten times: the map side alone, and everything that listens.
  const timeChanges = () => page.evaluate(() => {
    const { bus, fleet } = window.__maats;
    const filters = [{ flag: { only: ["Finland", "Malta"] } }, { type: { except: [37, 36, 0] } }, {},
      { class: { only: ["B"] } }, { registry: { only: ["Malta"] } }];
    const whole = [], map = [];
    for (let i = 0; i < 10; i++) {
      const started = performance.now();
      bus.emit("ship-filter:set", filters[i % filters.length]);
      whole.push(performance.now() - started);
      map.push(fleet.filtered().changeMs);
    }
    whole.sort((a, b) => a - b);
    map.sort((a, b) => a - b);
    return { held: fleet.size().ships, mapMedian: map[5], mapWorst: map[9], wholeMedian: whole[5], wholeWorst: whole[9] };
  });
  const changes = await timeChanges();   // the panel closed
  // The panel open on Flag while the counts come in: one count of every ship, about once a second.
  await openPanel("flag");
  await sleep(1200);
  const panelOpen = await frameTimes(page, 3);
  // A change with the panel open: the map side's counting pass and the panel's rows come with it.
  const changesOpen = await timeChanges();
  await save("h-20000-panel");
  await closePanel();
  await clearFilter();
  const round = (value) => Math.round(value * 100) / 100;
  console.log(`20,000 made-up ships (${changes.held} held): one change of the filter on the map side `
    + `${round(changes.mapMedian)} ms (worst of 10: ${round(changes.mapWorst)} ms); with every listener `
    + `${round(changes.wholeMedian)} ms (worst ${round(changes.wholeWorst)} ms); the same with the panel open `
    + `${round(changesOpen.wholeMedian)} ms (worst ${round(changesOpen.wholeWorst)} ms)`);
  console.log(`the message of 20,000 ships: ${(message.length / 1e6).toFixed(2)} MB, read (JSON.parse) in ${round(parseMs)} ms, `
    + `taken in by the fleet in ${round(takeInMs)} ms; reported again with half of them changing class: ${round(againMs)} ms; `
    + `the page's JavaScript memory ${(heapBefore / 1e6).toFixed(1)} MB before, ${(heapAfter / 1e6).toFixed(1)} MB after `
    + `(+${((heapAfter - heapBefore) / 1e6).toFixed(1)} MB)`);
  console.log(`frames, no filter: ${noFilter.frames} frames, gap median ${round(noFilter.median)} ms, 99 in 100 under `
    + `${round(noFilter.p99)} ms; work per frame median ${round(noFilterBusy.median)} ms, 95 in 100 under ${round(noFilterBusy.p95)} ms`);
  console.log(`frames, filter keeping ${kept} ships: ${withFilter.frames} frames, gap median ${round(withFilter.median)} ms, `
    + `99 in 100 under ${round(withFilter.p99)} ms; work per frame median ${round(withFilterBusy.median)} ms, `
    + `95 in 100 under ${round(withFilterBusy.p95)} ms`);
  console.log(`frames with the panel open and counting: gap median ${round(panelOpen.median)} ms, 99 in 100 under ${round(panelOpen.p99)} ms`);
  assert.ok(changes.mapMedian < 10, `a change of the filter takes ${changes.mapMedian} ms on the map side`);
  assert.ok(changes.wholeMedian < 10, `a change of the filter takes ${changes.wholeMedian} ms in all`);
  assert.ok(changesOpen.wholeMedian < 10, `a change of the filter takes ${changesOpen.wholeMedian} ms with the panel open`);
  assert.ok(withFilterBusy.median <= noFilterBusy.median + 0.5, "a frame with a filter costs more than one without");
  // The made-up ships go again.
  await page.evaluate(() => {
    const ids = Array.from({ length: 20000 }, (_, i) => `s:9${String(i).padStart(8, "0")}`);
    window.__maats.fleet.remove(ids);
  });
  noErrors();
});
