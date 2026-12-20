// Favourites, part 2 in the window (docs/ARCHITECTURE.md, "Favourites (part 2)"): the real page in headless Edge
// against the real engine with the fake fleet, in a data folder of its own (made here and deleted at the end). A
// starred ship taken out of the picture, made-up positions seeded through the fake-only test route (a voyage
// between two of the fake place list's ports), its trips in the Favourites list (newest first, places named),
// "Show track" drawing it on the map with date labels, a trip pressed showing only that part, CSV and GPX through
// the made-up Save box (refused first without the app's own window), and a plane hidden at its owner's request:
// no trips, no track, no file. Closing takes the track away.
//
//   cd window && node --test --test-concurrency=1 --test-timeout=600000 ../tests/window/favouritetrips.test.mjs
//
// Screenshots go to tests/artifacts/favouritetrips/. Every ship, plane and place is made up.

import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { freePort, launchBrowser, mapSettled, openPage, shot, sleep, startTestEngine, stopEngine, TEST_HOME } from "./harness.mjs";

const FOLDER = "favouritetrips";
const VIEWPORT = { width: 1366, height: 768 };
const JET = "p:000b01";               // a fixed made-up plane, never hidden by itself
const H = 3600;
const TESTHAVEN = [51.95, 4.05];       // the fake place list's "Port of Testhaven"
const HARJUVIK = [60.16, 24.96];       // and "Harjuvik Harbour"
const TESTHAVEN_AIRPORT = [51.96, 4.44];
const HARJUVIK_AIRPORT = [60.32, 24.96];

let home, port, engine, browser, page, external, errors, items;
let shipId = null;
const T0 = Math.floor(Date.now() / 1000) - 10 * 86400;

const text = async (selector) => (await page.textContent(selector)).replace(/\s+/g, " ").trim();
const attr = (selector, name) => page.getAttribute(selector, name);
const row = (id) => `#favourites-list li[data-fav="${id}"]`;
const shown = () => page.evaluate(() => window.__maats.favouriteTrack.shown());
/** The page's errors, but for the refusals these tests ask for on purpose. */
const unexpectedErrors = () => errors.filter((error) =>
  !/^409 for http:\/\/127\.0\.0\.1:\d+\/api\/favourites\/[^/]+\/export$/.test(error)
  && !/Failed to load resource: the server responded with a status of 409/.test(error));

async function until(happened, complaint, ms = 15000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, typeof complaint === "function" ? await complaint() : complaint);
    await sleep(100);
  }
}

/** The engine's routes, as the page itself asks them. */
function ask(method, path, body) {
  return page.evaluate(async ([method, path, body]) => {
    const reply = await fetch(path, {
      method, credentials: "same-origin",
      headers: body === undefined ? { "X-MAATS-Page": "1" } : { "X-MAATS-Page": "1", "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: reply.status, body: await reply.json() };
  }, [method, path, body]);
}

/** The fake-only test route. */
const testRoute = (body) => ask("POST", "/api/test/favourites", body);

function line(t0, a, b, hours, step = 600, speed = 12) {
  const count = Math.round(hours * H / step);
  return Array.from({ length: count + 1 }, (_, k) => [t0 + k * step, a[0] + (b[0] - a[0]) * k / count,
    a[1] + (b[1] - a[1]) * k / count, speed, 45, null]);
}

function moored(t0, at, hours, step = 1800) {
  return Array.from({ length: Math.round(hours * H / step) + 1 }, (_, k) => [t0 + k * step, at[0] + 0.0004 * (k % 3),
    at[1], 0.1, null, null]);
}

/** 30 h in Testhaven, 60 h at sea, 72 h in Harjuvik (then nothing: the ship is out of the picture). */
function voyage() {
  const first = moored(T0, TESTHAVEN, 30);
  const leg = line(first.at(-1)[0] + 600, TESTHAVEN, HARJUVIK, 60);
  return [...first, ...leg, ...moored(leg.at(-1)[0] + 1800, HARJUVIK, 72)];
}

function flight(t0) {
  const ground = Array.from({ length: 8 }, (_, k) => [t0 + k * 60, ...TESTHAVEN_AIRPORT, 12, 60, 0]);
  const air = line(ground.at(-1)[0] + 60, TESTHAVEN_AIRPORT, HARJUVIK_AIRPORT, 2, 60, 430)
    .map((point, k) => [...point.slice(0, 5), Math.max(500, Math.round(36000 * Math.min(1, k / 20, (120 - k) / 20)))]);
  const landed = Array.from({ length: 8 }, (_, k) => [air.at(-1)[0] + 60 + k * 60, ...HARJUVIK_AIRPORT, 15, 200, 0]);
  return [...ground, ...air, ...landed];
}

async function openList() {
  if ((await attr("#favourites", "data-open")) !== "true") await page.click("#favourites-open");
  await page.waitForSelector("#favourites", { state: "visible" });
}

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  home = mkdtempSync(join(tmpdir(), "maats-favouritetrips-"));
  cpSync(join(TEST_HOME, "packs"), join(home, "packs"), { recursive: true });
  port = await freePort();
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  ({ page, external, errors, items } = await openPage(browser, port, VIEWPORT));
  await page.evaluate(() => window.__maats.map.jumpTo({ center: [10, 40], zoom: 2 }));
  await mapSettled(page);
  errors.length = 0;
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  for (let attempt = 0; home && attempt < 80; attempt++) {
    try {
      rmSync(home, { recursive: true, force: true });
      break;
    } catch {
      await sleep(250);
    }
  }
});

test("a: a ship's trips in the Favourites list: newest first, places named, in the list's own place", async () => {
  await page.click('#toolbar-left [data-layer="ships"]');
  await until(() => [...items.values()].some((item) => item[1] === 0 && item[9]), "no ship came");
  shipId = [...items.values()].find((item) => item[1] === 0 && item[9] && !item[0].includes("~"))[0];
  assert.equal((await ask("POST", "/api/favourites", { id: shipId })).status, 201);
  // Out of the picture from now on: only the made-up positions seeded here count (and the one kept at the star).
  assert.equal((await testRoute({ drop: shipId })).status, 200);
  await testRoute({ flush: true });
  const seeded = await testRoute({ seed: { id: shipId, points: voyage() } });
  assert.equal(seeded.status, 200);
  assert.ok(seeded.body.items.find((one) => one.id === shipId).kept >= voyage().length);
  await openList();
  await page.waitForSelector(`${row(shipId)} .fav-trips`);
  assert.match(await attr(`${row(shipId)} .fav-trips`, "aria-label"), /^Trips and track of /);
  // Three buttons a row: the row itself, its trips, its cross; the cross stays last.
  assert.deepEqual(await page.$$eval(`${row(shipId)} > button`, (buttons) => buttons.map((one) => one.className)),
    ["fav-go", "fav-trips", "fav-unstar"]);
  await page.click(`${row(shipId)} .fav-trips`);
  await page.waitForSelector("#favourite-trips", { state: "visible" });
  assert.equal(await page.isVisible("#favourites-list"), false, "the list stays in sight under its trips");
  assert.equal(await attr("#favourites", "data-view"), "trips");
  assert.equal(await page.evaluate(() => window.__maats.favourites.trips()), shipId);
  await page.waitForSelector("#favourite-trips-list li");
  const titles = await page.$$eval("#favourite-trips-list .trip-title", (nodes) => nodes.map((one) => one.textContent));
  // Newest first: the stay in Harjuvik, the voyage there, the stay in Testhaven (and, at the end of the list, none
  // older). The newest of all may be the hop from Harjuvik to where the ship was starred (made-up fleet).
  const at = titles.indexOf("Stay near Harjuvik Harbour");
  assert.ok(at >= 0, titles.join(" | "));
  assert.deepEqual(titles.slice(at, at + 3), ["Stay near Harjuvik Harbour",
    "Voyage: Port of Testhaven → Harjuvik Harbour", "Stay near Port of Testhaven"]);
  const detail = await page.$$eval("#favourite-trips-list .trip-detail", (nodes) => nodes.map((one) => one.textContent));
  assert.match(detail[at + 1], /^\d+ \w{3} \d\d:\d\d – \d+ \w{3} \d\d:\d\d · 2 d 12 h · 1,5\d\d km$/);
  assert.match(await text("#favourite-trips-said"), /^\d+ trips?, newest first\.$/);
  assert.equal(await page.evaluate(() => window.__maats.favouriteTrack.shown()), null, "no track before it is asked");
  await shot(page, FOLDER, "a-trips", page.locator("#favourites"));
  assert.deepEqual(unexpectedErrors(), []);
  assert.deepEqual(external, []);
});

test("b: Show track draws it on the map with date labels; a trip pressed shows only that part", async () => {
  await page.click("#favourite-track");
  await until(async () => (await shown())?.points > 0, "no track was drawn");
  const whole = await shown();
  assert.equal(whole.id, shipId);
  assert.equal(whole.part, null);
  assert.ok(whole.labels.length >= 3 && whole.labels.length <= 10, JSON.stringify(whole.labels));
  assert.ok(whole.labels.every((label) => /^\d{1,2} \w{3}( \d\d:\d\d)?$/.test(label)), JSON.stringify(whole.labels));
  assert.equal(await attr("#favourite-track", "aria-pressed"), "true");
  assert.equal(await text("#favourite-track"), "Hide track");
  assert.match(await text("#favourite-track-said"), /^Track: [\d,]+ positions, \d+ \w{3} – \d+ \w{3}\.$/);
  // The map flew to it: both ports of the voyage lie in sight.
  await mapSettled(page);
  assert.ok(await page.evaluate(([a, b]) => {
    const box = window.__maats.map.getBounds();
    return box.contains([a[1], a[0]]) && box.contains([b[1], b[0]]);
  }, [TESTHAVEN, HARJUVIK]), "the voyage is not in sight");
  await shot(page, FOLDER, "b-track", page.locator("#map"));
  // The voyage only.
  const voyageRow = '#favourite-trips-list li[data-kind="voyage"]';
  const rows = await page.$$eval("#favourite-trips-list li", (nodes) => nodes.map((one) => [one.dataset.kind, one.textContent]));
  const index = rows.findIndex(([kind, words]) => kind === "voyage" && words.includes("Port of Testhaven → Harjuvik"));
  const button = page.locator("#favourite-trips-list li .trip-go").nth(index);
  await button.click();
  await until(async () => (await shown())?.part !== null, "the trip's part was not shown");
  const part = await shown();
  assert.ok(part.points > 300 && part.points < whole.points, `${part.points} of ${whole.points}`);
  assert.equal(await button.getAttribute("aria-pressed"), "true");
  assert.match(await text("#favourite-track-said"), /^This trip: [\d,]+ positions/);
  await shot(page, FOLDER, "b-one-trip", page.locator("#map"));
  // Pressed again: the whole track.
  await button.click();
  await until(async () => (await shown())?.part === null, "the whole track did not come back");
  assert.equal(await button.getAttribute("aria-pressed"), "false");
  assert.ok(await page.$(voyageRow));
  assert.deepEqual(unexpectedErrors(), []);
  assert.deepEqual(external, []);
});

test("c: CSV and GPX through the made-up Save box (refused without the app's own window); the page sees no path", async () => {
  // --no-window: no Save box here.
  await page.click("#favourite-export-csv");
  await until(async () => (await attr("#favourite-export", "data-busy")) === "", "the export stayed busy");
  assert.equal(await text("#favourite-export-said"), "Export is only available in the app's own window.");
  assert.ok(await page.$eval("#favourite-export-said", (node) => node.classList.contains("is-refused")));
  assert.equal((await testRoute({ boxes: { save: "positions.csv" } })).status, 200);
  const answers = [];
  page.on("response", async (response) => {
    if (/\/api\/favourites\/[^/]+\/export$/.test(response.url())) answers.push(await response.text());
  });
  await page.click("#favourite-export-csv");
  await until(async () => /^Exported/.test(await text("#favourite-export-said")), "nothing was exported");
  assert.match(await text("#favourite-export-said"), /^Exported [\d,]+ positions\.$/);
  const csv = readFileSync(join(home, "test-boxes", "positions.csv"), "utf8").replace(/^\ufeff/, "").split("\r\n");
  // The title and credit lines are one cell each (quoted when they hold a comma).
  assert.match(csv[0], /^"# .*: positions recorded by Planeteer - MAATS on this PC, times in UTC, written [\dT:-]+Z"$/);
  assert.match(csv[1], /^"?# Credit: positions as received from /);
  assert.equal(csv[2], "time_utc,unix_time,lat,lon,speed_kn,course,alt_ft");
  assert.ok(csv.length > voyage().length);
  // Trips, as GPX: a waypoint per stay, a track per voyage, named with the places.
  await testRoute({ boxes: { save: "trips.gpx" } });
  await page.selectOption("#favourite-export-what", "trips");
  await page.click("#favourite-export-gpx");
  await until(async () => /trips?\.$/.test(await text("#favourite-export-said")), "the trips were not exported");
  const gpx = readFileSync(join(home, "test-boxes", "trips.gpx"), "utf8");
  assert.match(gpx, /<desc>Credit: positions as received from /);
  assert.match(gpx, /<wpt [^>]*><time>[^<]+Z<\/time><name>Stay near Port of Testhaven, 1 d 6 h<\/name><\/wpt>/);
  assert.match(gpx, /<name>Voyage Port of Testhaven to Harjuvik Harbour, 2 d 12 h<\/name>/);
  // Cancel.
  await testRoute({ boxes: { save: null } });
  await page.click("#favourite-export-gpx");
  await until(async () => (await text("#favourite-export-said")) === "Not exported: the Save box was closed.", "no Cancel");
  await until(() => answers.length === 3, "the answers were not seen");
  for (const answer of answers) {
    assert.ok(!answer.includes(home) && !answer.includes("test-boxes") && !answer.includes(".csv"), "an answer named a path");
  }
  await shot(page, FOLDER, "c-exported", page.locator("#favourites"));
  assert.deepEqual(unexpectedErrors(), []);
  assert.deepEqual(external, []);
});

test("c2: a slow answer still draws the track after the list was asked again meanwhile", async () => {
  if ((await attr("#favourite-track", "aria-pressed")) === "true") await page.click("#favourite-track");
  await until(async () => (await shown()) === null, "the track stayed");
  // Each path answer held back 6.5 s: the list is asked again every 5 s while it is open, which hands the view a
  // new row of the same favourite before the answer comes.
  const slow = /\/api\/favourites\/[^/]+\/path/;
  await page.route(slow, async (route) => {
    await sleep(6500);
    await route.continue();
  });
  try {
    await page.click("#favourite-track");
    await until(async () => (await shown())?.id === shipId, "the slow track was dropped", 20000);
    assert.equal((await shown()).part, null);
    // The same for a trip pressed.
    const index = (await page.$$eval("#favourite-trips-list li", (nodes) => nodes.map((one) => one.dataset.kind)))
      .indexOf("voyage");
    await page.locator("#favourite-trips-list li .trip-go").nth(index).click();
    await until(async () => (await shown())?.part !== null, "the slow trip was dropped", 20000);
  } finally {
    await page.unroute(slow);
  }
  assert.deepEqual(unexpectedErrors(), []);
});

test("d: back to the list from the keyboard, and closing the list takes the track away", async () => {
  if ((await attr("#favourite-track", "aria-pressed")) !== "true") await page.click("#favourite-track");
  await until(async () => (await shown()) !== null, "no track");
  await page.focus("#favourite-trips-back");
  await page.keyboard.press("Enter");
  await page.waitForSelector("#favourite-trips", { state: "hidden" });
  assert.equal(await shown(), null, "the track stayed on the map");
  assert.equal(await page.isVisible("#favourites-list"), true);
  assert.equal(await page.evaluate(() => document.activeElement?.closest("li")?.dataset.fav), shipId);
  assert.ok(await page.evaluate(() => document.activeElement?.classList.contains("fav-trips")));
  // Again, then the list closed (J): the track goes too.
  await page.keyboard.press("Enter");
  await page.waitForSelector("#favourite-trips", { state: "visible" });
  assert.equal(await page.evaluate(() => document.activeElement?.id), "favourite-trips-back");
  await page.click("#favourite-track");
  await until(async () => (await shown()) !== null, "no track");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#favourites", { state: "hidden" });
  assert.equal(await shown(), null, "the track stayed after the list closed");
  assert.equal(await page.evaluate(() => window.__maats.favourites.trips()), null);
  assert.deepEqual(unexpectedErrors(), []);
});

test("e: a plane hidden at its owner's request: no trips, no track, no file", async () => {
  await page.click('#toolbar-left [data-layer="planes"]');
  await page.evaluate(() => window.__maats.map.jumpTo({ center: [10, 50], zoom: 5 }));
  await until(() => items.has(JET), "the made-up jet never came", 30000);
  assert.equal((await ask("POST", "/api/favourites", { id: JET })).status, 201);
  await testRoute({ drop: JET });
  await testRoute({ seed: { id: JET, points: flight(T0) } });
  await openList();
  await page.click(`${row(JET)} .fav-trips`);
  await page.waitForSelector("#favourite-trips-list li");
  assert.match(await text("#favourite-trips-list .trip-title"), /^Flight: Testhaven Airport → Harjuvik Testfield Airport$/);
  assert.match(await text("#favourite-trips-list .trip-detail"), /up to 36,000 ft$/);
  await page.click("#favourite-track");
  await until(async () => (await shown())?.id === JET, "no track for the plane");
  // Now hidden at its owner's request (it is received again, and the feed says so).
  await testRoute({ back: JET });
  await testRoute({ hide: JET });
  await until(async () => (await text("#favourite-trips-said")).startsWith("Hidden at its owner's request"),
    "the trips did not say it is hidden", 20000);
  assert.equal(await shown(), null, "the hidden plane's track stayed on the map");
  assert.equal(await page.$$eval("#favourite-trips-list li", (nodes) => nodes.length), 0);
  assert.equal(await attr("#favourite-track", "aria-disabled"), "true");
  assert.equal(await attr("#favourite-export-csv", "aria-disabled"), "true");
  const trips = await ask("GET", `/api/favourites/${JET}/trips`);
  assert.deepEqual(trips.body, { id: JET, kind: "plane", hidden: true, total: 0, named: true, trips: [] });
  const path = await ask("GET", `/api/favourites/${JET}/path`);
  assert.deepEqual([path.body.hidden, path.body.points], [true, []]);
  await testRoute({ boxes: { save: "hidden.gpx" } });
  const refused = await ask("POST", `/api/favourites/${JET}/export`, { format: "gpx", what: "path" });
  assert.deepEqual([refused.status, refused.body.error], [409, "Hidden at its owner's request: nothing about it is recorded."]);
  assert.ok(!existsSync(join(home, "test-boxes", "hidden.gpx")));
  await page.click("#favourite-trips-back");
  assert.equal(await page.isDisabled(`${row(JET)} .fav-trips`), true);
  await shot(page, FOLDER, "e-hidden", page.locator("#favourites"));
  assert.deepEqual(unexpectedErrors(), []);
  assert.deepEqual(external, []);
});

test("f: Settings > Data > Clear takes the shown track and trips away", async () => {
  await openList();
  assert.equal((await testRoute({ seed: { id: shipId, points: voyage() } })).status, 200);
  await page.click(`${row(shipId)} .fav-trips`);
  await page.waitForSelector("#favourite-trips-list li");
  await page.click("#favourite-track");
  await until(async () => (await shown())?.id === shipId, "no track");
  // What Settings > Data > Clear asks for.
  assert.equal((await ask("POST", "/api/storage/clear", { what: "favourites" })).status, 200);
  await until(async () => (await shown()) === null, "the cleared track stayed on the map", 20000);
  await until(async () => (await text("#favourite-trips-said")) ===
    "No voyages or port stays worked out yet: there are not enough recorded positions.",
    async () => `the trips said: ${await text("#favourite-trips-said")}`, 20000);
  assert.equal(await page.$$eval("#favourite-trips-list li", (nodes) => nodes.length), 0);
  assert.equal(await attr("#favourite-track", "aria-pressed"), "false");
  assert.deepEqual(unexpectedErrors(), []);
  assert.deepEqual(external, []);
});
