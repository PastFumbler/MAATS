// Live race standings in the race form (docs/ARCHITECTURE.md, "Live race
// standings"): the real page in headless Edge against the real engine with
// --source fake, whose made-up timing gives the made-up F1 race on now a live
// table that changes every 5 seconds, and the made-up E-Prix that finished a
// day ago a final result. Every other made-up race is of a series with no
// timing that may be shown.
//
//   a. the live table for the race on now: 20 rows, its heading, lap and age,
//      and it changes as the engine's table changes;
//   b. the final result of the finished race, the cars that are out marked;
//   c. "No live timing that may be shown here." for a series without a source;
//   d. compact in the side panel: at 1000 px no cell and no table runs out
//      sideways, a long name, team or reason (the made-up data has a 48-letter
//      name) is cut or wrapped, and what is cut shows whole in its tooltip;
//   e. the layer switched off: the form, the tables and the questions go, and
//      a late message brings nothing back;
//   f. the frame times over the made-up fleet are the same with the live table
//      open as without it;
//   g. no page-policy violation, nothing left this PC, no error.
//
// The engine answers everything itself; only POST /api/open is answered here
// (as in every window test), so that no tab can ever open on this PC. A data
// folder of its own (a COPY of the test map pack, deleted afterwards). Every
// race, driver and team here is made up. Screenshots go to
// tests/artifacts/racestandings/.
//
//   cd window && npm run test:window

import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  frameTimes, freePort, goTo, launchBrowser, mapSettled, openPage, shot, sleep, startTestEngine, stopEngine, TEST_HOME,
} from "./harness.mjs";

const FOLDER = "racestandings";
const VIEWPORT = { width: 1366, height: 768 };
const BUTTON = '#toolbar-left [data-layer="races"]';
const R = (own) => `r:fake-races:${own}`;
const SECTION = (id) => `#race-list section.race[data-race="${id}"]`;
const TIMING = (id) => `${SECTION(id)} .race-timing`;
const NO_TIMING = "No live timing that may be shown here.";

let port, home, engine, browser, page, context, external, errors;
/** The "standings" messages the engine sent the page, and the socket to send it one late. */
const heard = { standings: [], socket: null };

async function prepare(p) {
  await p.addInitScript(() => {
    window.__policy = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      window.__policy.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
  });
  // Never the engine's: nothing may open a tab in this PC's browser.
  await p.route(/\/api\/open$/, (route) => route.fulfill({ status: 404, json: { error: "not in this test" } }));
  // Everything else is the engine's own answer, only listened to.
  await p.routeWebSocket(/\/ws$/, (socket) => {
    const server = socket.connectToServer();
    heard.socket = socket;
    server.onMessage((text) => {
      if (typeof text === "string" && text.startsWith('{"t":"standings"')) heard.standings.push(JSON.parse(text));
      socket.send(text);
    });
    socket.onMessage((text) => server.send(text));
  });
}

// ---------------------------------------------------------------- helpers

const text = async (selector) => ((await page.textContent(selector)) ?? "").replace(/\s+/g, " ").trim();
const attr = (selector, name) => page.getAttribute(selector, name);
const engineState = () => page.evaluate(async () => (await (await fetch("/api/state")).json()));
const engineStandings = () => page.evaluate(async () => (await (await fetch("/api/races/standings")).json()));
const held = () => page.evaluate(() => window.__maats.bus.latest("races:standings") ?? null);
const spots = () => page.evaluate(() => window.__maats.races.spots());
const spotOf = async (id) => (await spots()).find((spot) => spot.ids.includes(id));
const pointerAway = () => page.mouse.move(30, 700);
const rowsOf = (id) => page.$$eval(`${TIMING(id)} tbody tr`, (all) => all.map((tr) =>
  [...tr.querySelectorAll("td")].map((td) => td.textContent)));

async function until(happened, complaint, ms = 15000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, typeof complaint === "function" ? await complaint() : complaint);
    await sleep(50);
  }
}

async function layer(key, id, on) {
  if ((await engineState()).layers[id] === on) return;
  await pointerAway();
  await page.keyboard.press(key);
  await until(async () => (await engineState()).layers[id] === on, `${id} did not go ${on ? "on" : "off"}`);
}

async function racesOn() {
  await layer("r", "races", true);
  await until(async () => (await spots()).length === 8, "the race markers did not come");
}

/** Clicks a race's marker, close in so that it stands alone, and waits for its section. */
async function openRace(id) {
  const where = await spotOf(id);
  assert.ok(where, `${id} has no marker`);
  await goTo(page, where.lon, where.lat, 6);
  const spot = await spotOf(id);
  await page.mouse.move(spot.x - 4, spot.y - 4);
  await page.mouse.move(spot.x, spot.y);
  await page.mouse.click(spot.x, spot.y);
  await page.waitForSelector(SECTION(id), { state: "visible" });
}

function nothingLeftThisPc() {
  assert.deepEqual(external, [], "the page asked for something outside this machine");
}

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  home = mkdtempSync(join(tmpdir(), "maats-racestandings-"));
  cpSync(join(TEST_HOME, "packs"), join(home, "packs"), { recursive: true });
  port = await freePort();
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  ({ page, context, external, errors } = await openPage(browser, port, VIEWPORT, prepare));
  await mapSettled(page);
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  if (home) rmSync(home, { recursive: true, force: true });
});

// ---------------------------------------------------------------- the tests

test("a: the race on now shows its live table, and the table follows the engine's", async () => {
  assert.equal(await held(), null, "standings arrived before the layer was switched on");
  await racesOn();
  await openRace(R("now-gp"));
  const box = TIMING(R("now-gp"));
  await page.waitForSelector(`${box}[data-kind="live"] table.race-standings`);
  assert.equal(await attr(box, "data-timing"), "live");
  assert.equal(await text(`${box} .timing-label`), "Live standings");
  assert.match(await text(`${box} .timing-session`), /^Race, lap \d+$/);
  assert.deepEqual(await page.$$eval(`${box} thead th`, (all) => all.map((th) => th.textContent)),
    ["Pos", "No.", "Driver", "Gap", "Laps"]);
  const first = await rowsOf(R("now-gp"));
  assert.equal(first.length, 20);
  assert.deepEqual(first.map((row) => row[0]), Array.from({ length: 20 }, (_, n) => String(n + 1)));
  assert.equal(first[0][3], "Leader");
  assert.match(first[0][2], /^Test Driver [A-V]Test Team \w+$/);
  assert.deepEqual(first.slice(-2).map((row) => row[3]), ["+1 Lap", "+1 Lap"]);
  // What the page shows is what the engine holds (checked on the way).
  const engineTable = (await engineStandings()).standings.find((one) => one.race === R("now-gp"));
  assert.equal(engineTable.kind, "live");
  assert.match(await text(`${box} .timing-stamp`), /^Updated (just now|\d+ s ago)$/);
  assert.match(await text(`${box} .timing-foot`), /Test standings \(made-up data\)$/);
  await shot(page, FOLDER, "a-live");
  // The made-up table changes every 5 seconds: so does the page's, without the form being built again.
  const section = await page.$(SECTION(R("now-gp")));
  await until(async () => JSON.stringify(await rowsOf(R("now-gp"))) !== JSON.stringify(first),
    "the live table did not change", 15000);
  assert.ok(await section.isVisible(), "the race's section was built again");
  // And its age is put right as the seconds go by.
  const stamp = await text(`${box} .timing-stamp`);
  await until(async () => (await text(`${box} .timing-stamp`)) !== stamp, "the table's age did not move", 8000);
  assert.ok(heard.standings.length >= 2, "the engine sent no standings message");
  nothingLeftThisPc();
});

test("b: the finished race shows its final result, the cars that are out marked", async () => {
  await openRace(R("done-fe"));
  const box = TIMING(R("done-fe"));
  await page.waitForSelector(`${box}[data-kind="final"] table.race-standings`);
  assert.equal(await text(`${box} .timing-label`), "Final result");
  assert.equal(await text(`${box} .timing-session`), "Race, 36 laps");
  const rows = await rowsOf(R("done-fe"));
  assert.equal(rows.length, 22);
  assert.equal(rows[0][3], "45:12.345");
  assert.deepEqual(rows.slice(-2).map((row) => row[3]), ["Retired", "Suspension failure"]);
  assert.deepEqual(await page.$$eval(`${box} tbody tr[data-out="true"]`, (all) => all.map((tr) => tr.dataset.pos)),
    ["21", "22"]);
  assert.match(await text(`${box} .timing-stamp`), /^Updated /);
  await shot(page, FOLDER, "b-final", page.locator("#details"));
  nothingLeftThisPc();
});

test("c: a series with no timing that may be shown says so, and has no table", async () => {
  await openRace(R("now-gp"));
  // The F2 race shares the F1 race's marker: the same form, its own line.
  const f2 = TIMING(R("now-f2"));
  assert.equal(await attr(f2, "data-timing"), "none");
  assert.equal(await text(`${f2} .race-notiming`), NO_TIMING);
  assert.equal(await page.locator(`${f2} table`).count(), 0);
  for (const own of ["weekend-gt", "upcoming-nascar", "upcoming-wrc"]) {
    await openRace(R(own));
    assert.equal(await text(`${TIMING(R(own))} .race-notiming`), NO_TIMING, own);
    assert.equal(await page.locator(`${TIMING(R(own))} table`).count(), 0, own);
  }
  // A cancelled race has nothing to time: no line at all.
  await openRace(R("upcoming-cancel"));
  assert.equal(await page.locator(`${TIMING(R("upcoming-cancel"))} *`).count(), 0);
  await shot(page, FOLDER, "c-none", page.locator("#details"));
  nothingLeftThisPc();
});

const LONG_NAME = "Test Driver Christabel Wolfeschlegel-Steinhausen";
const LONG_TEAM = "Test Team Blue Endurance Motorsport Works Racing";
const LONG_REASON = "Suspension failure";

test("d: compact in the side panel: at 1000 px nothing runs out sideways, and what is cut shows whole in its tooltip", async () => {
  await page.setViewportSize({ width: 1000, height: 768 });
  assert.equal(LONG_NAME.length, 48);
  for (const own of ["now-gp", "done-fe"]) {
    await openRace(R(own));
    const box = TIMING(R(own));
    await page.waitForSelector(`${box} table.race-standings`);
    const sizes = await page.evaluate((selector) => {
      const form = document.getElementById("race-form");
      const table = document.querySelector(`${selector} .race-standings`);
      const cutShort = (one) => one.scrollWidth > one.clientWidth + 1;
      return {
        scroll: form.scrollWidth, client: form.clientWidth, table: table.getBoundingClientRect().width,
        list: document.getElementById("race-list").getBoundingClientRect().width,
        row: table.querySelector("tbody tr").getBoundingClientRect().height,
        page: document.documentElement.scrollWidth, width: innerWidth,
        // Every cell keeps its words inside it: none runs out of its own box.
        wide: [...table.querySelectorAll("td")].filter(cutShort).map((td) => `${td.className}: ${td.textContent}`),
        // Every name, team or gap cut short carries its whole words in its tooltip.
        cut: [...table.querySelectorAll(".st-name, .st-team, .st-gap")].filter(cutShort)
          .map((one) => [one.className, one.textContent, one.dataset.tip ?? null]),
        words: [...table.querySelectorAll(".st-name, .st-team, .st-gap")].map((one) => one.textContent),
        reason: [...table.querySelectorAll(".st-gap")].filter((gap) => gap.dataset.reason === "true")
          .map((gap) => [gap.textContent, getComputedStyle(gap).whiteSpace]),
      };
    }, box);
    const said = JSON.stringify(sizes);
    assert.ok(sizes.scroll <= sizes.client + 1, `the race form runs out sideways: ${said}`);
    assert.ok(sizes.table <= sizes.list + 1, `the table is wider than its list: ${said}`);
    assert.ok(sizes.page <= sizes.width, `the page scrolls sideways: ${said}`);
    assert.ok(sizes.row <= 40, `a row is ${sizes.row} px high`);
    assert.deepEqual(sizes.wide, [], `a cell runs out of its box: ${said}`);
    // The made-up data's long name and team are there, and cut short at this width...
    assert.ok(sizes.words.includes(LONG_NAME) && sizes.words.includes(LONG_TEAM), said);
    assert.ok(sizes.cut.some(([, words]) => words === LONG_NAME), `the long name is not cut: ${said}`);
    // ...each with its whole words in its tooltip.
    for (const [kind, words, tip] of sizes.cut) assert.equal(tip, words, kind);
    if (own === "done-fe") {
      // Why a car is out takes a second line rather than being cut.
      assert.deepEqual(sizes.reason, [["Retired", "normal"], [LONG_REASON, "normal"]]);
      assert.ok(!sizes.cut.some(([, words]) => words === LONG_REASON), `the reason is cut: ${said}`);
    }
  }
  // The pointer on the long name shows it whole in the app's own tooltip; on a name not cut, nothing.
  const name = page.locator(`${TIMING(R("done-fe"))} .st-name`, { hasText: LONG_NAME });
  await name.hover();
  await page.waitForSelector("#tooltip:not([hidden])");
  assert.equal(await text("#tooltip"), LONG_NAME);
  await page.locator(`${TIMING(R("done-fe"))} tbody tr[data-pos="1"] .st-pos`).hover();
  await page.locator(`${TIMING(R("done-fe"))} tbody tr[data-pos="1"] .st-name`).hover();
  await sleep(600);
  assert.equal(await page.isVisible("#tooltip"), false, "a name shown whole has a tooltip");
  await shot(page, FOLDER, "d-1000", page.locator("#details"));
  await pointerAway();
  await page.setViewportSize(VIEWPORT);
  nothingLeftThisPc();
});

test("e: switched off, the form and every table go, the engine asks no more, a late message brings nothing back", async () => {
  await openRace(R("now-gp"));
  await page.waitForSelector(`${TIMING(R("now-gp"))} table.race-standings`);
  await layer("r", "races", false);
  await page.waitForSelector("#race-form", { state: "hidden" });
  await until(async () => (await held())?.rev === 0, "the tables were not cleared");
  assert.deepEqual((await held()).standings, []);
  assert.equal(await page.locator("#race-list .race-standings").count(), 0);
  assert.deepEqual(await engineStandings(), { on: false, rev: 0, standings: [] });
  assert.deepEqual(heard.standings.at(-1), { t: "standings", rev: 0, standings: [] });
  // The engine's polling stopped: no standings message comes while the layer is off.
  const count = heard.standings.length;
  await sleep(6500);
  assert.equal(heard.standings.length, count, "standings kept coming with the layer off");
  // A message still on its way is dropped.
  const late = heard.standings.findLast((message) => message.standings.length > 0);
  heard.socket.send(JSON.stringify({ ...late, rev: 999 }));
  await sleep(300);
  assert.deepEqual((await held()).standings, []);
  assert.equal(await text(`${BUTTON} .tool-value`), "", "an off switch says nothing under its name");
  nothingLeftThisPc();
});

test("f: the frame times over the made-up fleet are the same with the live table open as without it", async () => {
  await layer("s", "ships", true);
  await layer("p", "planes", true);
  await until(async () => {
    const counts = await page.evaluate(() => window.__maats.bus.latest("fleet:counts"));
    return (counts?.ships ?? 0) > 2500 && (counts?.planes ?? 0) > 1000;
  }, "the made-up fleet is not all there", 30000);
  await racesOn();
  const measure = async () => {
    await goTo(page, 9, 50, 5);
    await sleep(500);
    return frameTimes(page, 4);
  };
  const better = (one, other) => (!one || other.median < one.median ? other : one);
  let without, withTable;
  for (let round = 0; round < 2; round++) {
    if (await page.isVisible("#race-form")) await page.click("#race-close");
    await page.waitForSelector("#race-form", { state: "hidden" });
    without = better(without, await measure());
    await openRace(R("now-gp"));
    await page.waitForSelector(`${TIMING(R("now-gp"))}[data-kind="live"] table.race-standings`);
    withTable = better(withTable, await measure());
    assert.ok(await page.isVisible(`${TIMING(R("now-gp"))} table`), "the table was not open while measuring");
  }
  const said = (one) => `median ${one.median.toFixed(1)} ms, 99th ${one.p99.toFixed(1)} ms`;
  console.log(`frames: without the table ${said(without)}, with the live table ${said(withTable)}`);
  assert.ok(withTable.median <= without.median + 2,
    `the live table costs frames: ${withTable.median.toFixed(1)} ms against ${without.median.toFixed(1)} ms`);
  await shot(page, FOLDER, "f-fleet-and-table");
  await page.click("#race-close");
  await layer("s", "ships", false);
  await layer("p", "planes", false);
  await layer("r", "races", false);
});

test("g: no page-policy violation, nothing left this PC, no error", async () => {
  await mapSettled(page);
  assert.deepEqual(await page.evaluate(() => window.__policy), []);
  assert.deepEqual(errors.filter((error) => /Content Security Policy|Refused to/i.test(error)), []);
  assert.deepEqual(external, []);
  assert.deepEqual(errors.filter((error) => !/^404 for .*\/api\/(photo|open)/.test(error)), []);
  await context.close();
});
