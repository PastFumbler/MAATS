// The plane filter in the window (docs/ARCHITECTURE.md, "Plane filters"): the
// real page in headless Edge against the real engine with the fake fleet. The
// made-up planes carry made-up facts (airline from the callsign, type code,
// country of the made-up address, kind); the fixed ones are BRL204 (Borealis
// Air, A20N, airliner, no country) and QXTBB (no airline, GLF6, business jet).
// Every count is read from the page's own fleet, never written in here.
//
// Every fact, the families, the airlines' names, the saved setting and the
// search's `plane_facts` come from the real engine (`--source fake`). STAGED,
// and marked so where it is done: in h, 10,000 made-up planes sent to the page
// as one message, with the time one change of the filter takes and the frame
// times printed.
//
//   cd window && node --test ../tests/window/planefilters.test.mjs
//
// Screenshots go to tests/artifacts/planefilters/. Every name and number is made up.

import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  freePort, frameTimes, launchBrowser, mapSettled, openPage, shot, sleep, startTestEngine, stopEngine, TEST_HOME,
} from "./harness.mjs";
import { slidesSettled } from "./harness.mjs";

const FOLDER = "planefilters";
const VIEWPORT = { width: 1366, height: 768 };
const JET = "p:000b01", BIZ = "p:000b02";

let home, port, engine, browser, page, context, external, errors;
/** Every object the page was told about, as the engine sent it, by id. */
const items = new Map();
/** Plane ITEMs the engine sent without the four facts (there must be none). */
let shortPlaneItems = 0;
let routed = null;

/** STAGED: a message handed to the page as if the engine had sent it. Only in h. */
function stage(message) {
  routed.send(typeof message === "string" ? message : JSON.stringify(message));
}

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
          // (Four facts, and since "Plane shapes" the shape after them: 17 positions.)
          if (item[1] === 1 && item.length !== 17) shortPlaneItems++;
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
const fmt = new Intl.NumberFormat("en");
const planeFilterNow = () => page.evaluate(() => window.__maats.bus.latest("plane-filter:set") ?? null);
const filtered = (ids = []) => page.evaluate((ids) => {
  const { fleet } = window.__maats;
  const state = fleet.planesFiltered();
  return { held: state.held, shown: state.shown, size: fleet.size().planes, drawn: ids.map((id) => state.isShown(id)) };
}, ids);

async function until(happened, complaint, ms = 10000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, typeof complaint === "function" ? await complaint() : complaint);
    await sleep(50);
  }
}

const nothingLeftThisPc = () => assert.deepEqual(external, [], "the page asked for something outside this machine");
const noErrors = () => assert.deepEqual(errors, [], "the page reported errors");

async function setLayer(layer, on) {
  const button = `#toolbar-left [data-layer="${layer}"]`;
  if (((await attr(button, "aria-pressed")) === "true") !== on) await page.click(button);
  await page.waitForFunction(([button, on]) => document.querySelector(button).getAttribute("aria-pressed") === String(on),
    [button, on]);
}

async function planesLoaded() {
  await page.waitForFunction(() => window.__maats.fleet.size().planes > 1400, null, { timeout: 20000 });
}

/** Opens the panel on its Planes side with the Planes Filter button, and brings a tab to the front. */
async function openPlanes(choice) {
  if ((await attr("#ship-filter", "data-open")) !== "true" || (await attr("#ship-filter", "data-side")) !== "planes") {
    await page.click("#plane-filter-open");
  }
  await page.waitForSelector('#ship-filter[data-side="planes"]', { state: "visible" });
  if (choice) await page.click(`#plane-filter-tabs [data-choice="${choice}"]`);
}

async function closePanel() {
  if ((await attr("#ship-filter", "data-open")) === "true") await page.click("#ship-filter-close");
  await page.waitForSelector("#ship-filter", { state: "hidden" });
}

async function setPlaneFilter(filter) {
  await page.evaluate((filter) => window.__maats.bus.emit("plane-filter:set", filter), filter);
}

async function clearPlaneFilter() {
  await setPlaneFilter({});
  await page.evaluate(() => window.__maats.bus.emit("settings:set", { plane_filter: {} }));
}

/** The rows of the list on show. */
const panelRows = () => page.$$eval("#ship-filter-list > li", (lis) => lis.map((li) => ({
  cls: li.className, value: li.dataset.value ?? null, group: li.dataset.group ?? null,
  name: li.querySelector(".filter-name")?.textContent ?? "",
  count: Number((li.querySelector(".filter-count")?.textContent ?? "").replace(/[^\d]/g, "")),
  on: li.querySelector("input")?.checked ?? false, mixed: li.querySelector("input")?.indeterminate ?? false,
  hidden: li.hidden,
})));

/**
 * The counts the map side gives the panel, asked for afresh, beside a recount
 * of the page's own planes made in the same moment (from the ids the engine sent).
 */
const recount = () => page.evaluate((ids) => {
  const { bus, fleet } = window.__maats;
  const open = document.getElementById("ship-filter").dataset.open === "true";
  bus.emit("ship-filter:panel", { open: true });
  const given = bus.latest("plane-filter:counts");
  if (!open) bus.emit("ship-filter:panel", { open: false });
  const band = (alt) => (typeof alt !== "number" ? null : alt === 0 ? "ground" : alt < 10000 ? "low" : alt <= 30000 ? "mid" : "high");
  const counted = { held: 0, airline: {}, type: {}, country: {}, kind: {}, altitude: {} };
  const add = (table, key) => { table[key] = (table[key] ?? 0) + 1; };
  for (const id of ids) {
    const item = fleet.itemOf(id);
    if (!item || item[1] !== 1) continue;
    counted.held++;
    add(counted.airline, JSON.stringify(item[12]));
    add(counted.type, JSON.stringify(item[13]));
    add(counted.country, JSON.stringify(item[14]));
    add(counted.kind, JSON.stringify(item[15]));
    add(counted.altitude, JSON.stringify(band(item[11])));
  }
  const table = (pairs) => Object.fromEntries(pairs.filter(([, n]) => n > 0).map(([value, n]) => [JSON.stringify(value), n]));
  return {
    given: { held: given.held, shown: given.shown, airline: table(given.airline), type: table(given.type),
      country: table(given.country), kind: table(given.kind), altitude: table(given.altitude) },
    counted,
  };
}, [...items.keys()].filter((id) => id.startsWith("p:")));

/** The planes of the page's fleet that pass, worked out here from what the page holds. */
const expectedShown = (judge) => page.evaluate(([ids, source]) => {
  // eslint-disable-next-line no-new-func
  const passes = new Function("facts", `return (${source})(facts);`);
  let shown = 0;
  for (const id of ids) {
    const item = window.__maats.fleet.itemOf(id);
    if (item && item[1] === 1 && passes([...item.slice(12, 16), item[11]])) shown++;
  }
  return shown;
}, [[...items.keys()].filter((id) => id.startsWith("p:")), judge.toString()]);

// ---------------------------------------------------------------- the tests

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  // A data folder of its own (the map pack copied in), so the shared tests\data\settings.json is never touched.
  home = mkdtempSync(join(tmpdir(), "maats-planefilters-"));
  cpSync(join(TEST_HOME, "packs"), join(home, "packs"), { recursive: true });
  port = await freePort();
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  ({ page, context, external, errors } = await openPage(browser, port, VIEWPORT, prepare));
  await page.evaluate(() => window.__maats.map.jumpTo({ center: [10, 30], zoom: 1.6 }));
  await mapSettled(page);
  errors.length = 0;
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  if (home) rmSync(home, { recursive: true, force: true });
});

test("a: the Filter button under the Planes switch opens the panel on its Planes side", async () => {
  // It shares one row with the Favourites button ("Favourites (part 1)"), straight under the Planes switch.
  assert.deepEqual(await page.evaluate(() => {
    const button = document.getElementById("plane-filter-open");
    const row = button.parentElement;
    return [row.previousElementSibling.dataset.layer, row.nextElementSibling.dataset.layer, row.id,
      button.nextElementSibling.id, row.parentElement.id];
  }), ["planes", "cameras", "plane-tools", "favourites-open", "toolbar-left"]);
  // The ship filter's button still stands straight under the Ships switch, before the Planes switch.
  assert.equal(await page.evaluate(() => document.getElementById("ship-filter-open").nextElementSibling.dataset.layer), "planes");
  assert.equal(await attr("#plane-filter-open", "aria-controls"), "ship-filter");
  assert.equal(await text("#plane-filter-open"), "Filter");
  // Planes off: disabled, and F does nothing (Ships is off too).
  await setLayer("ships", false);
  await setLayer("planes", false);
  assert.equal(await page.isDisabled("#plane-filter-open"), true);
  assert.equal(await attr("#plane-filter-open", "data-tip"), "Switch on Planes to filter them");
  await page.keyboard.press("f");
  await sleep(200);
  assert.ok(!(await visible("#ship-filter")), "F opened the panel with Ships and Planes off");

  await setLayer("planes", true);
  await planesLoaded();
  assert.equal(await page.isDisabled("#plane-filter-open"), false);
  assert.equal(await attr("#plane-filter-open", "data-tip"), "Choose which planes to show: airline, type, country, kind, altitude");
  // The engine itself gives every plane its four facts, the families and the made-up airlines' names.
  assert.equal(shortPlaneItems, 0, `${shortPlaneItems} plane items came without the four facts`);
  assert.deepEqual(items.get(JET)?.slice(12, 16), ["BRL", "A20N", null, "airliner"], "BRL204's facts");
  assert.deepEqual(items.get(BIZ)?.slice(12, 16), [null, "GLF6", null, "business"], "QXTBB's facts");
  const state = await page.evaluate(async () => (await (await fetch("/api/state")).json()));
  assert.deepEqual(state.plane_types.map((family) => family.id),
    ["narrow", "wide", "regional", "business", "light", "helicopter", "military", "gliders", "other", "none"]);
  assert.equal(state.plane_airlines.BRL, "Borealis Air");
  assert.equal(state.plane_airlines.BAW, undefined, "a real airline's name for made-up planes");

  // F, with Ships off and Planes on, opens the Planes side with the keyboard in it; F closes it.
  await page.keyboard.press("f");
  await page.waitForSelector("#ship-filter", { state: "visible" });
  assert.equal(await attr("#ship-filter", "data-side"), "planes");
  assert.equal(await attr("#ship-filter", "aria-label"), "Plane filter");
  assert.equal(await text("#ship-filter header h2"), "Plane filter");
  assert.equal(await text("#ship-filter header p"), "Shows only the planes you tick. The search still finds every plane.");
  assert.equal(await attr("#ship-filter-close", "aria-label"), "Close the plane filter");
  assert.equal(await page.evaluate(() => document.activeElement?.id), "plane-filter-tab-airline");
  assert.equal(await attr("#plane-filter-open", "aria-expanded"), "true");
  assert.equal(await attr("#ship-filter-open", "aria-expanded"), "false");
  assert.ok(await visible("#plane-filter-tabs") && !(await visible("#ship-filter-tabs")));
  assert.deepEqual(await page.$$eval("#plane-filter-tabs [role=tab]", (tabs) => tabs.map((tab) => tab.textContent.trim())),
    ["Airline", "Type", "Country", "Kind", "Altitude"]);
  // The side switch: Ships is off, so its side cannot be chosen.
  assert.equal(await attr("#filter-side-planes", "aria-selected"), "true");
  assert.equal(await page.isDisabled("#filter-side-ships"), true);
  await page.keyboard.press("ArrowRight");
  assert.equal(await page.evaluate(() => document.activeElement?.id), "plane-filter-tab-type");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("f");
  await page.waitForSelector("#ship-filter", { state: "hidden" });

  // With Ships on too: the Ships button opens the Ships side; the side switch turns it to Planes.
  await setLayer("ships", true);
  await page.waitForFunction(() => window.__maats.fleet.size().ships > 2900, null, { timeout: 20000 });
  await page.click("#ship-filter-open");
  await page.waitForSelector('#ship-filter[data-side="ships"]', { state: "visible" });
  assert.equal(await text("#ship-filter header h2"), "Ship filter");
  assert.equal(await page.isDisabled("#filter-side-planes"), false);
  await page.click("#filter-side-planes");
  await page.waitForSelector('#ship-filter[data-side="planes"]');
  assert.equal(await text("#ship-filter header h2"), "Plane filter");
  assert.equal(await attr("#ship-filter-open", "aria-expanded"), "false");
  assert.equal(await attr("#plane-filter-open", "aria-expanded"), "true");
  // The Ships button brings the Ships side back; a second press closes the panel.
  await page.click("#ship-filter-open");
  await page.waitForSelector('#ship-filter[data-side="ships"]');
  await page.click("#ship-filter-open");
  await page.waitForSelector("#ship-filter", { state: "hidden" });
  // Planes switched off while its side is in front: the panel closes.
  await openPlanes();
  await setLayer("planes", false);
  await page.waitForSelector("#ship-filter", { state: "hidden" });
  await setLayer("planes", true);
  await planesLoaded();
  nothingLeftThisPc();
  noErrors();
});

test("b: every tab's counts are the page's own planes, value by value", async () => {
  await openPlanes("airline");
  await sleep(300);
  for (const choice of ["airline", "type", "country", "kind", "altitude"]) {
    await page.click(`#plane-filter-tabs [data-choice="${choice}"]`);
    // The counts and the recount in the same moment (the planes climb: their bands change).
    const { given, counted } = await recount();
    assert.equal(given.held, counted.held, "planes held");
    assert.deepEqual(given[choice], counted[choice], `the counts of ${choice}`);
    await sleep(1200);   // the panel's own rows follow the counts within about a second
    const rows = await panelRows();
    const { given: now } = await recount();
    if (choice === "type") {
      // One row per family that some plane has, its count the sum of its codes.
      const groups = rows.filter((row) => row.cls.includes("filter-group") && !row.hidden);
      const total = groups.reduce((sum, row) => sum + row.count, 0);
      assert.equal(total, now.held, "the families' counts add up to every plane held");
      assert.ok(groups.some((row) => row.name === "Airliners, narrow-body"));
      assert.ok(groups.some((row) => row.name === "Business jets"));
    } else {
      const shownRows = rows.filter((row) => !row.hidden);
      const total = shownRows.reduce((sum, row) => sum + row.count, 0);
      assert.equal(total, now.held, `the rows of ${choice} add up to every plane held`);
    }
    await save(`b-${choice}`, page.locator("#ship-filter"));
  }
  // The words of the rows.
  await page.click('#plane-filter-tabs [data-choice="airline"]');
  const airlines = await panelRows();
  assert.ok(airlines.some((row) => row.name === "Borealis Air (BRL)"));
  assert.equal(airlines.at(-1).name, "Private or unknown", "Private or unknown last");
  assert.match(await text("#ship-filter-coverage"), /^Known for [\d,]+ of [\d,]+ planes\. From the first three letters/);
  await page.click('#plane-filter-tabs [data-choice="kind"]');
  assert.deepEqual((await panelRows()).map((row) => row.name), ["Airliner", "Cargo airline", "Business jet",
    "Light aircraft", "Helicopter", "Military", "Glider, balloon or drone", "Other", "Not known"]);
  await page.click('#plane-filter-tabs [data-choice="altitude"]');
  assert.deepEqual((await panelRows()).map((row) => row.name), ["On the ground", "Below 10,000 ft", "10,000 to 30,000 ft",
    "Above 30,000 ft", "Altitude not known"]);
  await page.click('#plane-filter-tabs [data-choice="country"]');
  assert.match(await text("#ship-filter-coverage"), /The country that gave the plane its radio address/);
  assert.equal(await text("#ship-filter-summary"), `Showing every plane: ${fmt.format((await filtered()).held)}`);
  noErrors();
});

test("c: ticks filter the map at once; the counters, the switch, the readout and the line follow", async () => {
  await openPlanes("airline");
  // Untick Borealis Air: every plane but BRL's.
  const brl = page.locator('#ship-filter-list li[data-value="\\"BRL\\""] input');
  await brl.uncheck();
  await until(async () => JSON.stringify(await planeFilterNow()) === JSON.stringify({ airline: { except: ["BRL"] } }),
    async () => `the filter is ${JSON.stringify(await planeFilterNow())}`);
  const expected = await expectedShown((facts) => facts[0] !== "BRL");
  const state = await filtered([JET, BIZ]);
  assert.equal(state.shown, expected, "the planes drawn are those that pass");
  assert.deepEqual(state.drawn, [false, true], "BRL204 hidden, QXTBB shown");
  await until(async () => (await page.evaluate(() => window.__maats.bus.latest("fleet:counts").planes)) === expected,
    "the Planes count is not the planes that pass");
  assert.equal(await text("#toolbar-left [data-layer=planes] .tool-value"), fmt.format(expected));
  assert.equal(await text('#strip-top .readout[data-layer="planes"] .unit'), "filtered");
  assert.match(await attr('#strip-top output[data-count="planes"]', "data-tip"), /of [\d,]+ planes held pass your filter$/);
  assert.equal(await text("#ship-filter-summary"), `Showing ${fmt.format(expected)} of ${fmt.format(state.held)} planes`);
  assert.equal(await attr("#filter-side-planes", "data-active"), "true");
  assert.equal(await attr("#plane-filter-tab-airline", "data-active"), "true");
  assert.equal(await text("#plane-filter-open"), "Filter on");
  // The line over the map shows when the panel closes.
  await closePanel();
  await page.waitForSelector("#plane-filter-note", { state: "visible" });
  assert.equal(await text("#plane-filter-note-open"), `Filtered: ${fmt.format(expected)} of ${fmt.format(state.held)} planes`);
  await save("c-line", page.locator("#map"));

  // Kind: None, then Cargo airline: only Pelican Global's planes (a made-up cargo airline).
  await openPlanes("kind");
  await page.click("#ship-filter-none");
  await page.locator('#ship-filter-list li[data-value="\\"cargo\\""] input').check();
  await until(async () => JSON.stringify((await planeFilterNow()).kind) === JSON.stringify({ only: ["cargo"] }),
    async () => `the filter is ${JSON.stringify(await planeFilterNow())}`);
  const cargo = await expectedShown((facts) => facts[0] !== "BRL" && facts[3] === "cargo");
  assert.ok(cargo > 0);
  assert.equal((await filtered()).shown, cargo);
  assert.equal(await expectedShown((facts) => facts[3] === "cargo" && facts[0] !== "PLC"), 0, "cargo is PLC alone");

  // Type: untick the family of business jets; its codes never seen go too (except with every code of it).
  await page.click("#ship-filter-clear");
  await until(async () => JSON.stringify(await planeFilterNow()) === "{}", "Clear did not clear");
  await page.click('#plane-filter-tabs [data-choice="type"]');
  await page.locator('#ship-filter-list li.filter-group[data-group="business"] input').uncheck();
  await until(async () => "except" in ((await planeFilterNow()).type ?? {}), "no type rule");
  const rule = (await planeFilterNow()).type.except;
  const families = await page.evaluate(async () => (await (await fetch("/api/state")).json()).plane_types);
  const business = families.find((family) => family.id === "business").codes;
  assert.deepEqual([...rule].sort(), [...business].sort(), "every code of the family, seen or not");
  assert.equal((await filtered([BIZ])).drawn[0], false, "QXTBB, a GLF6, is hidden");
  // Its detailed rows: the family opens, a code's box ticks it back alone.
  await page.click('#ship-filter-list li.filter-group[data-group="business"] .filter-expand');
  const glf6 = page.locator('#ship-filter-list li.filter-sub[data-value="[\\"GLF6\\"]"] input');
  await glf6.check();
  await until(async () => !(await planeFilterNow()).type.except.includes("GLF6"), "GLF6 not ticked back");
  assert.equal(await page.locator('#ship-filter-list li.filter-group[data-group="business"] input').evaluate((box) => box.indeterminate), true);
  assert.equal((await filtered([BIZ])).drawn[0], true);
  await save("c-type", page.locator("#ship-filter"));

  // Altitude: untick "Above 30,000 ft".
  await page.click("#ship-filter-clear");
  await page.click('#plane-filter-tabs [data-choice="altitude"]');
  await page.locator('#ship-filter-list li[data-value="\\"high\\""] input').uncheck();
  await until(async () => JSON.stringify(await planeFilterNow()) === JSON.stringify({ altitude: { except: ["high"] } }),
    "the altitude rule");
  const low = await page.evaluate(() => window.__maats.fleet.planesFiltered().shown);
  const high = await expectedShown((facts) => facts[4] !== null && facts[4] > 30000);
  assert.ok(Math.abs(low - ((await filtered()).held - high)) <= 3, "the planes above 30,000 ft are hidden (a few climb meanwhile)");

  // The find box of Airline: "pelican" finds one row; None there unticks only it.
  await page.click("#ship-filter-clear");
  await page.click('#plane-filter-tabs [data-choice="airline"]');
  await page.fill("#ship-filter-find", "pelican");
  const found = (await panelRows()).filter((row) => !row.hidden);
  assert.deepEqual(found.map((row) => row.name), ["Pelican Global (PLC)"]);
  await page.click("#ship-filter-none");
  await until(async () => JSON.stringify(await planeFilterNow()) === JSON.stringify({ airline: { except: ["PLC"] } }),
    async () => `the filter is ${JSON.stringify(await planeFilterNow())}`);
  await page.fill("#ship-filter-find", "zzzz");
  assert.equal(await text("#ship-filter-nothing"), 'No airline holds "zzzz"');
  await page.fill("#ship-filter-find", "");
  await closePanel();
  // Clear on the line over the map: every plane again, saved at once.
  await page.click("#plane-filter-note-clear");
  await page.waitForSelector("#plane-filter-note", { state: "hidden" });
  assert.deepEqual(await planeFilterNow(), {});
  await until(async () => JSON.stringify((await page.evaluate(async () =>
    (await (await fetch("/api/state")).json()).settings.plane_filter))) === "{}", "Clear was not saved");
  assert.equal(await text('#strip-top .readout[data-layer="planes"] .unit'), "known");
  noErrors();
});

test("d: a plane the filter hides is shown while it is tracked, not counted, and the details say so", async () => {
  await setPlaneFilter({ airline: { except: ["BRL"] } });
  assert.equal((await filtered([JET])).drawn[0], false);
  await page.evaluate((id) => window.__maats.bus.emit("fleet:select", { id }), JET);
  await page.waitForFunction((id) => window.__maats.bus.latest("fleet:counts").hiddenTracked === id, JET, { timeout: 5000 });
  assert.equal((await filtered([JET])).drawn[0], true, "the tracked plane is drawn");
  await page.waitForSelector("#details-filtered", { state: "visible" });
  assert.equal(await text("#details-filtered"), "Hidden by your plane filter: shown while you track it.");
  // Not counted among those that pass.
  const expected = await expectedShown((facts) => facts[0] !== "BRL");
  assert.equal((await filtered()).shown, expected);
  await save("d-tracked", page.locator("#details"));
  // Let go: hidden again.
  await page.evaluate(() => window.__maats.bus.emit("fleet:select", null));
  await page.waitForFunction((id) => !window.__maats.fleet.planesFiltered().isShown(id), JET, { timeout: 5000 });
  assert.equal(await page.evaluate(() => window.__maats.bus.latest("fleet:counts").hiddenTracked), null);
  noErrors();
});

test("e: the search finds a hidden plane and says so; choosing it tracks and shows it", async () => {
  await setPlaneFilter({ airline: { except: ["BRL"] } });
  await page.keyboard.press("/");
  await page.waitForSelector("#search-input", { state: "visible" });
  await page.fill("#search-input", "QXTB");
  await page.waitForSelector(`.search-result[data-id="${BIZ}"]`, { timeout: 10000 });
  assert.equal(await attr(`.search-result[data-id="${BIZ}"]`, "data-hidden"), null);
  await page.fill("#search-input", "BRL204");
  await page.waitForSelector(`.search-result[data-id="${JET}"]`, { timeout: 10000 });
  assert.equal(await attr(`.search-result[data-id="${JET}"]`, "data-hidden"), "true");
  assert.equal(await text(`.search-result[data-id="${JET}"] .search-hidden`), "hidden by your filter");
  await save("e-search", page.locator("#search"));
  // A change of the filter changes the mark at once.
  await setPlaneFilter({});
  await page.waitForFunction((id) => document.querySelector(`.search-result[data-id="${id}"]`)?.dataset.hidden === undefined,
    JET, { timeout: 5000 });
  await setPlaneFilter({ airline: { except: ["BRL"] } });
  await page.waitForFunction((id) => document.querySelector(`.search-result[data-id="${id}"]`)?.dataset.hidden === "true",
    JET, { timeout: 5000 });
  await page.click(`.search-result[data-id="${JET}"]`);
  await page.waitForFunction((id) => window.__maats.fleet.selectedId === id, JET, { timeout: 10000 });
  assert.equal((await filtered([JET])).drawn[0], true);
  await page.evaluate(() => window.__maats.bus.emit("fleet:select", null));
  await page.keyboard.press("Escape");
  await clearPlaneFilter();
  noErrors();
});

test("f: the filter is saved, remembered after a reload, and both lines stand one under the other", async () => {
  await clearPlaneFilter();
  await openPlanes("kind");
  await page.locator('#ship-filter-list li[data-value="\\"business\\""] input').uncheck();
  // Saved half a second after the last tick; reloaded at once after it is ticked, it still is.
  await page.reload();
  await page.evaluate(() => window.__maats.ready);
  await until(async () => JSON.stringify(await page.evaluate(async () =>
    (await (await fetch("/api/state")).json()).settings.plane_filter)) === JSON.stringify({ kind: { except: ["business"] } }),
  "the tick was not saved on leaving");
  assert.deepEqual(await planeFilterNow(), { kind: { except: ["business"] } }, "the filter is in force after the reload");
  // Layers start off after a reload: the button is greyed but already says so.
  assert.equal(await text("#plane-filter-open"), "Filter on");
  await setLayer("ships", true);
  await setLayer("planes", true);
  await planesLoaded();
  assert.equal((await filtered([BIZ])).drawn[0], false, "the business jet is judged as it arrives");
  // A ship filter too: two chips on the Notes slot's one line, the planes' after the ships'. (A passing note
  // folds the chips away for up to 8 seconds: the waits below cover it.)
  await page.evaluate(() => window.__maats.bus.emit("ship-filter:set", { class: { only: ["A"] } }));
  await page.waitForSelector("#ship-filter-note", { state: "visible", timeout: 40000 });
  await page.waitForSelector("#plane-filter-note", { state: "visible", timeout: 40000 });
  const boxes = await page.evaluate(() => {
    const box = (id) => document.getElementById(id).getBoundingClientRect().toJSON();
    return { ship: box("ship-filter-note"), plane: box("plane-filter-note"), map: box("map"), slot: box("slot-notes") };
  });
  assert.ok(Math.abs(boxes.plane.top - boxes.ship.top) <= 1 && boxes.plane.left >= boxes.ship.right,
    `the two chips are not side by side on one line: ${JSON.stringify(boxes)}`);
  assert.ok(boxes.plane.bottom <= boxes.map.bottom && boxes.ship.top >= boxes.map.top);
  assert.ok(boxes.plane.right <= boxes.slot.right + 0.5 && boxes.slot.right <= boxes.map.right, "a chip runs out of the Notes slot");
  await save("f-two-lines", page.locator("#map"));
  // The toolbar still shows every switch at this size.
  assert.ok(await page.evaluate(() => {
    const bar = document.getElementById("toolbar-left");
    return bar.scrollHeight <= bar.clientHeight;
  }), "the toolbar overflows with the second Filter button");
  await page.evaluate(() => window.__maats.bus.emit("ship-filter:set", {}));
  await page.evaluate(() => window.__maats.bus.emit("settings:set", { ship_filter: {} }));
  await clearPlaneFilter();
  await page.waitForSelector("#plane-filter-note", { state: "hidden" });
  noErrors();
});

test("g: the panel fits at 1000 px wide and on a low window", async () => {
  for (const size of [{ width: 1000, height: 700 }, { width: 1920, height: 1080 }]) {
    await page.setViewportSize(size);
    await openPlanes("type");
    const layout = await page.evaluate(() => {
      const box = (id) => document.getElementById(id).getBoundingClientRect().toJSON();
      const tabs = [...document.querySelectorAll("#plane-filter-tabs [role=tab]")];
      return { panel: box("ship-filter"), map: box("map"), cut: tabs.filter((tab) => tab.scrollWidth > tab.clientWidth + 1).length };
    });
    assert.ok(layout.panel.bottom <= layout.map.bottom + 1 && layout.panel.right <= layout.map.right + 1, "the panel leaves the map");
    assert.equal(layout.cut, 0, "a tab's words are cut");
    await save(`g-${size.width}`, page.locator("#ship-filter"));
    await closePanel();
  }
  await page.setViewportSize(VIEWPORT);
  noErrors();
});

test("h: 10,000 made-up planes: a change of the filter is quick, and frames cost no more (printed)", async () => {
  await page.evaluate(() => window.__maats.map.jumpTo({ center: [10, 30], zoom: 2 }));
  await mapSettled(page);
  // 10,000 made-up planes over the world in view, sent to the page as one "upd" (STAGED).
  const airlines = ["BRL", "MDN", "AUP", "PLC", null];
  const codes = ["A320", "B738", "B789", "GLF6", "C172", "EC35", null];
  const kinds = ["airliner", "airliner", "airliner", "business", "light", "helicopter", null];
  const countries = ["Ireland", "United States", "Germany", "Japan", null];
  const sentAt = Date.now() / 1000;
  const made = [];
  let seed = 7;
  const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let i = 0; i < 10000; i++) {
    const c = i % codes.length;
    made.push([`p:f${i.toString(16).padStart(5, "0")}`, 1, -60 + random() * 130, -170 + random() * 340, 100 + random() * 400,
      random() * 360, sentAt, null, [1, 1, 1, 5, 2, 3, 0][c], `MADE${i}`, 35, Math.round(random() * 45000),
      airlines[i % airlines.length], codes[c], countries[i % countries.length], kinds[c]]);
  }
  const message = JSON.stringify({ t: "upd", now: sentAt, items: made });
  await page.evaluate(() => {
    const { fleet } = window.__maats;
    const update = fleet.update.bind(fleet);
    window.__bigUpdates = [];
    fleet.update = (list) => {
      const started = performance.now();
      update(list);
      if (list.length >= 5000) window.__bigUpdates.push(performance.now() - started);
    };
  });
  stage(message);
  await page.waitForFunction(() => window.__bigUpdates.length === 1, null, { timeout: 20000 });
  const held = await page.evaluate(() => window.__maats.fleet.size().planes);
  assert.ok(held >= 10000, `only ${held} planes held`);
  await sleep(1500);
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
  const noFilter = await frameTimes(page, 3);
  const noFilterBusy = await busy();
  await setPlaneFilter({ kind: { except: ["light", "helicopter"] }, altitude: { except: ["high"] } });
  const kept = (await filtered()).shown;
  await sleep(500);
  const withFilter = await frameTimes(page, 3);
  const withFilterBusy = await busy();
  // The same planes reported again a second later, every third one climbing above 30,000 ft:
  // each is judged in the one pass over the message.
  const climbed = made.map((item, i) => {
    const again = [...item];
    again[6] = sentAt + 1;
    if (i % 3 === 0) again[11] = 35000;
    return again;
  });
  stage({ t: "upd", now: sentAt + 1, items: climbed });
  await page.waitForFunction(() => window.__bigUpdates.length === 2, null, { timeout: 20000 });
  const [takeInMs, againMs] = await page.evaluate(() => window.__bigUpdates);
  await page.evaluate(() => { delete window.__maats.fleet.update; });
  const timeChanges = () => page.evaluate(() => {
    const { bus, fleet } = window.__maats;
    const filters = [{ airline: { only: ["BRL", "PLC"] } }, { type: { except: ["GLF6", "C172", null] } }, {},
      { country: { only: ["Ireland"] } }, { altitude: { only: ["ground", "low"] }, kind: { only: ["airliner"] } }];
    const whole = [], map = [];
    for (let i = 0; i < 10; i++) {
      const started = performance.now();
      bus.emit("plane-filter:set", filters[i % filters.length]);
      whole.push(performance.now() - started);
      map.push(fleet.planesFiltered().changeMs);
    }
    whole.sort((a, b) => a - b);
    map.sort((a, b) => a - b);
    return { held: fleet.size().planes, mapMedian: map[5], mapWorst: map[9], wholeMedian: whole[5], wholeWorst: whole[9] };
  });
  const changes = await timeChanges();
  await openPlanes("airline");
  await sleep(1200);
  const changesOpen = await timeChanges();
  await save("h-10000-panel");
  await closePanel();
  await clearPlaneFilter();
  const round = (value) => Math.round(value * 100) / 100;
  console.log(`10,000 made-up planes (${changes.held} held): one change of the plane filter on the map side `
    + `${round(changes.mapMedian)} ms (worst of 10: ${round(changes.mapWorst)} ms); with every listener `
    + `${round(changes.wholeMedian)} ms (worst ${round(changes.wholeWorst)} ms); the same with the panel open `
    + `${round(changesOpen.wholeMedian)} ms (worst ${round(changesOpen.wholeWorst)} ms)`);
  console.log(`the message of 10,000 planes: ${(message.length / 1e6).toFixed(2)} MB, taken in by the fleet in `
    + `${round(takeInMs)} ms; reported again with a third climbing into another band: ${round(againMs)} ms`);
  console.log(`frames, no filter: gap median ${round(noFilter.median)} ms; work per frame median ${round(noFilterBusy.median)} ms, `
    + `95 in 100 under ${round(noFilterBusy.p95)} ms`);
  console.log(`frames, filter keeping ${kept} planes: gap median ${round(withFilter.median)} ms; work per frame median `
    + `${round(withFilterBusy.median)} ms, 95 in 100 under ${round(withFilterBusy.p95)} ms`);
  assert.ok(changes.mapMedian < 10, `a change of the plane filter takes ${changes.mapMedian} ms on the map side`);
  assert.ok(changes.wholeMedian < 10, `a change of the plane filter takes ${changes.wholeMedian} ms in all`);
  assert.ok(changesOpen.wholeMedian < 15, `a change takes ${changesOpen.wholeMedian} ms with the panel open`);
  assert.ok(withFilterBusy.median <= noFilterBusy.median + 0.5, "a frame with a filter costs more than one without");
  await page.evaluate(() => {
    const ids = Array.from({ length: 10000 }, (_, i) => `p:f${i.toString(16).padStart(5, "0")}`);
    window.__maats.fleet.remove(ids);
  });
  nothingLeftThisPc();
  noErrors();
});

test("i: a code of Other types that takes another's place gets a row of its own; Not reported has no +", async () => {
  await clearPlaneFilter();
  await page.evaluate(() => window.__maats.map.jumpTo({ center: [10, 30], zoom: 1.6 }));
  // One made-up plane with a type code no family holds (STAGED), then the same plane with another such code.
  const ODD = "p:f0dd01";
  const report = (code, at) => ({ t: "upd", now: at, items: [[ODD, 1, 20, 10, 300, 90, at, null, 1, "MADEODD", 35, 20000,
    "BRL", code, "Ireland", "airliner"]] });
  const otherRows = async () => (await panelRows()).filter((row) => row.group === "other" && row.cls.includes("filter-sub")
    && !row.hidden).map((row) => [row.name, row.count, row.value]);
  await openPlanes("type");
  stage(report("ZZZ1", Date.now() / 1000));
  await page.waitForSelector('#ship-filter-list li.filter-group[data-group="other"]', { state: "visible" });
  if ((await attr('#ship-filter-list li.filter-group[data-group="other"] .filter-expand', "aria-expanded")) !== "true") {
    await page.click('#ship-filter-list li.filter-group[data-group="other"] .filter-expand');
  }
  await until(async () => (await otherRows()).some(([name]) => name === "ZZZ1"), async () => JSON.stringify(await otherRows()));
  assert.deepEqual((await otherRows()).find(([name]) => name === "ZZZ1"), ["ZZZ1", 1, '["ZZZ1"]']);
  // The same plane now says ZZZ2: as many codes in "Other types" as before, but the row is ZZZ2's.
  stage(report("ZZZ2", Date.now() / 1000 + 1));
  await until(async () => (await otherRows()).some(([name]) => name === "ZZZ2"), async () => JSON.stringify(await otherRows()));
  const rows = await otherRows();
  assert.deepEqual(rows.find(([name]) => name === "ZZZ2"), ["ZZZ2", 1, '["ZZZ2"]']);
  assert.ok(!rows.some(([name, , value]) => name === "ZZZ1" || value === '["ZZZ1"]'), `ZZZ1 still listed: ${JSON.stringify(rows)}`);
  await save("i-other-swapped", page.locator("#ship-filter"));
  // Unticking that row writes ZZZ2, not the code that left.
  await page.locator('#ship-filter-list li.filter-sub[data-value="[\\"ZZZ2\\"]"] input').uncheck();
  await until(async () => (await planeFilterNow()).type?.except?.includes("ZZZ2"), async () => JSON.stringify(await planeFilterNow()));
  assert.ok(!(await planeFilterNow()).type.except.includes("ZZZ1"));
  assert.equal((await filtered([ODD])).drawn[0], false, "the plane of ZZZ2 is hidden");
  // "Not reported" (its one row would say the same) has no + to open; a gap keeps its count in line.
  await page.click("#ship-filter-clear");
  const none = '#ship-filter-list li.filter-group[data-group="none"]';
  await page.waitForSelector(none, { state: "visible" });
  assert.equal(await page.locator(`${none} .filter-expand`).count(), 0);
  assert.equal(await page.locator(`${none} .filter-expand-gap`).count(), 1);
  const right = (selector) => page.$eval(selector, (li) => li.querySelector(".filter-count").getBoundingClientRect().right);
  assert.ok(Math.abs((await right(none)) - (await right('#ship-filter-list li.filter-group[data-group="other"]'))) < 1,
    "the counts of Not reported and Other types are not in line");
  // The airlines' names of the made-up fleet are said to be made up, never credited to Wikidata.
  await page.click('#plane-filter-tabs [data-choice="airline"]');
  assert.match(await text("#ship-filter-coverage"), /From the first three letters of the callsign\. Names made up, like the planes\.$/);
  await closePanel();
  await page.evaluate((id) => window.__maats.fleet.remove([id]), ODD);
  await clearPlaneFilter();
  nothingLeftThisPc();
  noErrors();
});
