// A ship's destination in the window: the Destination row of the details
// panel and the shared map action "place:show" (docs/ARCHITECTURE.md,
// "Places and ship destinations"), on the real page in headless Edge against
// the real engine with the fake fleet and its made-up place list.
//
// The fixed made-up ships of `--source fake` carry fixed made-up texts:
// SILVER TESTWAVE "ESTRO", NORTHERN TESTER "SG QSM", TESTWAVE PILOT
// "FI QHV > FI QKO" and ST. TEST-ÉCLAIR "FOR ORDERS".
//
// The engine's own readings are used throughout: an answer of GET /api/object
// with no `destination`, or a GET /api/state with no `places`, fails the run.
// A few answers are changed on purpose, each marked "staged" where it is
// used, for cases the made-up list cannot give: a country-only reading, an
// answer of the wrong shape, markup in the words, a place too far away to show
// with the ship, and a distance that changes at every refresh.
//
//   cd window && npm run test:window
//
// Screenshots go to tests/artifacts/destinations/. Every name, code and
// position is made up.

import assert from "node:assert/strict";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  frameTimes, freePort, launchBrowser, mapSettled, openPage, shot, sleep, startTestEngine, stopEngine, TEST_HOME,
} from "./harness.mjs";
import { slidesSettled } from "./harness.mjs";

const FOLDER = "destinations";
const VIEWPORT = { width: 1366, height: 768 };
const SILVER = "s:200000001", NORTHERN = "s:200000002", PILOT = "s:200000003", ECLAIR = "s:200000004";
const KOSKELA = { lat: 60.45, lon: 26.95 };

let port, engine, browser, page, external, errors, items;
/** staged on purpose: id -> a function that gives the `destination` in the engine's place (it is handed the engine's record). */
const instead = new Map();
/** Answers in which the engine sent no `destination` or no `places` (there must be none). */
const missing = [];

const save = (name, locator) => shot(page, FOLDER, name, locator);
const text = async (selector) => (await page.textContent(selector)).replace(/\s+/g, " ").trim();
const visible = async (selector) => { await slidesSettled(page); return page.isVisible(selector); };
const shown = () => page.evaluate(() => window.__maats.places.shown());
const tracked = () => page.evaluate(() => ({ id: window.__maats.fleet.selectedId, following: window.__maats.fleet.following }));

async function until(happened, complaint, ms = 10000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, complaint);
    await sleep(50);
  }
}

// ---------------------------------------------------------------- staged readings (on purpose only)

const RAD = Math.PI / 180;
function km(lat1, lon1, lat2, lon2) {
  const h = Math.sin((lat2 - lat1) * RAD / 2) ** 2
    + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin((lon2 - lon1) * RAD / 2) ** 2;
  return 2 * 6371.0088 * Math.asin(Math.sqrt(h));
}

/** Readings of the made-up list, in the engine's shape, for the staged answers below. */
const READ = {
  "FI QKO": { conf: "sure", label: "FIQKO - Koskela, Finland", code: "FIQKO", name: "Koskela", place: "Port of Koskela",
    region: null, country: "Finland", cc: "FI", kind: "port", id: "q:9000104", lat: 60.45, lon: 26.95 },
  // A place the made-up list does not hold: far enough from Finland that the two cannot be shown together.
  "NZ QFR": { conf: "sure", label: "NZQFR - Farhaven, New Zealand", code: "NZQFR", name: "Farhaven", place: null,
    region: null, country: "New Zealand", cc: "NZ", kind: "port", id: "q:9000999", lat: -50, lon: -175 },
};

/** A staged destination going to READ[part], with km and hours for where the ship is. */
function destinationFor(part, record) {
  const to = { text: part, ...READ[part] };
  const far = Math.round(km(record.lat, record.lon, to.lat, to.lon) * 10) / 10;
  return {
    raw: part, to, from: null, km: far,
    hours: record.speed_kn >= 1 ? Math.round(far / (record.speed_kn * 1.852) * 10) / 10 : null,
    lists: "fake",
  };
}

// ---------------------------------------------------------------- the page

async function layersOn(...layers) {
  for (const layer of layers) {
    const button = `#toolbar-left [data-layer="${layer}"]`;
    if ((await page.getAttribute(button, "aria-pressed")) !== "true") await page.click(button);
  }
  await page.waitForFunction((layers) => layers.every((layer) =>
    document.querySelector(`#toolbar-left [data-layer="${layer}"]`).getAttribute("aria-pressed") === "true"), layers);
}

/** Selects a ship as a click on it would, close in, and waits for its details. */
async function track(id, zoom = 7) {
  // Chosen afresh, so that its record (and its destination) is asked for now.
  if ((await tracked()).id !== null) await stopTracking();
  await page.evaluate(([id, zoom]) => {
    const { map, fleet, bus } = window.__maats;
    map.jumpTo({ center: fleet.positionOf(id), zoom });
    bus.emit("fleet:select", { id });
  }, [id, zoom]);
  await page.waitForFunction((id) => document.getElementById("details-title").textContent !== ""
    && window.__maats.fleet.selectedId === id && document.querySelector("#details-fields dd") !== null, id);
  // The record is in: the row is drawn from it.
  await sleep(300);
}

async function stopTracking() {
  await page.evaluate(() => window.__maats.bus.emit("fleet:select", null));
  await page.waitForFunction(() => window.__maats.fleet.selectedId === null);
}

/** The Destination pair as a person sees it. */
const destinationPair = () => page.evaluate(() => {
  const dts = [...document.querySelectorAll("#details-fields dt")];
  const dt = dts.find((one) => one.textContent === "Destination");
  if (!dt) return null;
  const dd = dt.nextElementSibling;
  const go = dd.querySelector("button#details-dest");
  const words = dd.querySelector("#details-dest");
  return {
    button: go !== null, conf: words?.dataset.conf ?? null,
    words: words?.textContent.replace(/\s+/g, " ").trim() ?? null,
    probably: words?.querySelector(".dest-probably")?.textContent ?? null,
    note: dd.querySelector(".dest-note")?.textContent ?? null,
    raw: dd.querySelector("#details-dest-raw")?.textContent ?? null,
    from: dd.querySelector("#details-dest-from")?.textContent.replace(/\s+/g, " ").trim() ?? null,
    aria: go?.getAttribute("aria-label") ?? null,
    all: dd.innerText.replace(/\s+/g, " ").trim(),
  };
});

/** Where a [lon, lat] is on the page, in pixels. */
const onPage = (lon, lat) => page.evaluate(([lon, lat]) => {
  const { map } = window.__maats;
  const corner = map.getContainer().getBoundingClientRect();
  const at = map.project([lon, lat]);
  return { x: corner.left + at.x, y: corner.top + at.y, inside: at.x >= 0 && at.y >= 0
    && at.x <= map.getContainer().clientWidth && at.y <= map.getContainer().clientHeight };
}, [lon, lat]);

/** How many pixels of a small square round a page point are white or light grey (above `least` in every channel, not tinted). */
async function lightPixels(x, y, half = 9, least = 235) {
  const png = await page.screenshot({ clip: { x: x - half, y: y - half, width: 2 * half, height: 2 * half } });
  return page.evaluate(async ([base64, least]) => {
    const image = new Image();
    image.src = `data:image/png;base64,${base64}`;
    await image.decode();
    const canvas = new OffscreenCanvas(image.width, image.height);
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    const data = context.getImageData(0, 0, image.width, image.height).data;
    let light = 0;
    for (let i = 0; i < data.length; i += 4) {
      const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
      // (A tint rules out the light blue of a fast ferry, say.)
      if (r > least && g > least && b > least && Math.max(r, g, b) - Math.min(r, g, b) < 40) light++;
    }
    return light;
  }, [png.toString("base64"), least]);
}

/** Clicks the destination and waits until the flight has ended and the place pings. */
async function showDestination() {
  await page.click("#details-dest");
  await page.waitForFunction(() => window.__maats.places.shown()?.landed === true, null, { timeout: 8000 });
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
  ({ page, external, errors, items } = await openPage(browser, port, VIEWPORT, async (p) => {
    await p.route(/\/api\/object\//, async (route) => {
      const response = await route.fetch();
      if (!response.ok()) return route.fulfill({ response });
      const record = await response.json();
      if (!("destination" in record)) missing.push(`no destination for ${record.id}`);
      const stand = instead.get(record.id);
      if (stand) record.destination = stand(record);          // staged on purpose (see the test)
      return route.fulfill({ response, json: record });
    });
  }));
  // The engine's own place lists: the made-up ones of --source fake.
  const places = await page.evaluate(async () => (await (await fetch("/api/state")).json()).places);
  assert.equal(places?.lists, "fake", "GET /api/state carries no made-up place lists");
  await layersOn("ships");
  await page.waitForFunction(() => window.__maats.fleet.size().ships > 2900, null, { timeout: 20000 });
  errors.length = 0;
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
});

// ---------------------------------------------------------------- the row

test("a: the four fixed ships' rows read plainly, the text as sent always in sight", async () => {
  await track(PILOT);
  assert.deepEqual(await destinationPair(), {
    button: true, conf: "sure", words: "FIQKO - Koskela, Finland", probably: null, note: null,
    raw: 'as sent: "FI QHV > FI QKO"', from: "from FIQHV - Harjuvik, Finland",
    aria: "Show Koskela, Finland on the map",
    all: 'FIQKO - Koskela, Finland as sent: "FI QHV > FI QKO" from FIQHV - Harjuvik, Finland',
  });
  await save("a-testwave-pilot", page.locator("#details"));

  await track(SILVER);
  const silver = await destinationPair();
  assert.deepEqual([silver.button, silver.conf, silver.words, silver.probably, silver.raw, silver.from, silver.aria],
    [true, "probably", "probably Estro, Spain", "probably", 'as sent: "ESTRO"', null, "Show Estro, Spain on the map (probably)"]);
  // "probably" is set apart: italic, muted, and not underlined with the link.
  const look = await page.evaluate(() => {
    const mark = document.querySelector("#details-dest .dest-probably");
    const words = getComputedStyle(document.getElementById("details-dest"));
    const style = getComputedStyle(mark);
    return { italic: style.fontStyle, colour: style.color, wordsColour: words.color, display: style.display };
  });
  assert.equal(look.italic, "italic");
  assert.notEqual(look.colour, look.wordsColour, "'probably' is the same colour as the place");
  assert.equal(look.display, "inline-block");
  await save("a-silver-testwave-probably", page.locator("#details"));

  await track(NORTHERN);
  const northern = await destinationPair();
  assert.deepEqual([northern.button, northern.conf, northern.words, northern.raw],
    [true, "sure", "SGQSM - Port Sandmere, Singapore", 'as sent: "SG QSM"']);

  // Not a place: the raw text alone, exactly as the row always showed it; no button, no "as sent".
  await track(ECLAIR);
  const eclair = await destinationPair();
  assert.deepEqual([eclair.button, eclair.words, eclair.raw, eclair.all], [false, null, null, "FOR ORDERS"]);
  await save("a-st-test-eclair-unread", page.locator("#details"));
  await stopTracking();
});

test("b: a country only (staged): the words and why it cannot be shown; no button", async () => {
  const country = { text: "FI QHV", conf: "sure", label: "FIQHV - Finland", code: "FIQHV", name: null, place: null,
    region: null, country: "Finland", cc: "FI", kind: "country", id: "c:FI", lat: null, lon: null };
  instead.set(ECLAIR, () => ({ raw: "FI QHV", to: country, from: null, km: null, hours: null, lists: "none" }));
  await track(ECLAIR);
  let pair = await destinationPair();
  assert.deepEqual([pair.button, pair.words, pair.note, pair.raw],
    [false, "FIQHV - Finland", "town not known: the place lists are not downloaded", 'as sent: "FI QHV"']);
  await save("b-country-only-no-lists", page.locator("#details"));
  // With the lists, the code is simply not in them.
  instead.set(ECLAIR, () => ({ raw: "DE QZZ", to: { ...country, text: "DE QZZ", label: "DEQZZ - Germany", cc: "DE", country: "Germany" },
    from: null, km: null, hours: null, lists: "full" }));
  await page.waitForFunction(() => document.getElementById("details-dest")?.textContent.includes("DEQZZ"), null, { timeout: 5000 });
  pair = await destinationPair();
  assert.deepEqual([pair.button, pair.note], [false, "not in the place lists"]);
  // A destination of the wrong shape: the row as it always was.
  instead.set(ECLAIR, () => ({ raw: 42, to: "Somewhere" }));
  await page.waitForFunction(() => document.getElementById("details-dest") === null, null, { timeout: 5000 });
  pair = await destinationPair();
  assert.equal(pair.all, "FOR ORDERS");
  // Words that look like markup stay words.
  instead.set(ECLAIR, () => ({ raw: "<b>X</b>", to: { ...READ["FI QKO"], text: "<b>X</b>", label: "<img src=x onerror=alert(1)>" },
    from: null, km: 3, hours: null, lists: "fake" }));
  await page.waitForFunction(() => document.querySelector("button#details-dest") !== null, null, { timeout: 5000 });
  assert.equal(await text("#details-dest"), "<img src=x onerror=alert(1)>");
  assert.equal(await page.$$eval("#details-fields img, #details-fields b", (found) => found.length), 0);
  instead.delete(ECLAIR);
  await stopTracking();
});

// ---------------------------------------------------------------- the click

test("c: a click shows the place: following stops, both on the map, a white ping, a dashed line that is no route", async () => {
  await track(PILOT, 6);
  await until(async () => (await tracked()).following, "the ship is not followed");
  const zoomBefore = await page.evaluate(() => window.__maats.map.getZoom());
  const ship = await page.evaluate((id) => window.__maats.fleet.positionOf(id), PILOT);
  const lineSpot = { lon: ship[0] + (KOSKELA.lon - ship[0]) * 0.3, lat: ship[1] + (KOSKELA.lat - ship[1]) * 0.3 };

  await page.click("#details-dest");
  // At once: the camera lets go; the ship stays selected and its panel open.
  assert.deepEqual(await tracked(), { id: PILOT, following: false });
  await page.waitForFunction(() => window.__maats.places.shown()?.landed === true, null, { timeout: 8000 });
  await sleep(400);
  const now = await shown();
  assert.deepEqual([now.lat, now.lon, now.label, now.sure, now.line, now.pinging, now.alone, now.from],
    [KOSKELA.lat, KOSKELA.lon, "Koskela, Finland", true, true, true, false, PILOT]);
  assert.ok(now.km > 105 && now.km < 125, `km ${now.km}`);
  assert.equal(now.hours, null, "a moored ship has no time to go");
  assert.equal(now.words.split("\n").length, 2, "a moored ship has no time to go");
  assert.match(now.words, /^11\d km in a straight line\nnot the sea route$/);
  assert.deepEqual(await tracked(), { id: PILOT, following: false });
  assert.ok(await visible("#details"), "the details panel closed");
  // Both are in the picture, with room round them.
  const placeAt = await onPage(KOSKELA.lon, KOSKELA.lat);
  const shipAt = await onPage(...ship);
  assert.ok(placeAt.inside && shipAt.inside, "the ship and the place are not both in view");
  // And the place's name, written to its right, is not cut off by the edge of the map.
  const mapRight = await page.evaluate(() => window.__maats.map.getContainer().getBoundingClientRect().right);
  assert.ok(placeAt.x + 14 + 16 * 7 <= mapRight, `the name runs off the map: the place at ${placeAt.x}, the edge at ${mapRight}`);
  const zoom = await page.evaluate(() => window.__maats.map.getZoom());
  assert.ok(zoom <= 11 && zoom > zoomBefore, `zoom ${zoom}`);
  await save("c-pinging");
  // The ping and the dot are white.
  assert.ok(await lightPixels(placeAt.x, placeAt.y) >= 12, "no white dot at the place");
  // The way back is Center on the tracking strip (CHANGED, "Tracking and looking around": it was "Back to the
  // ship" in the panel's foot, then "Center on NAME" at the foot of the map); Esc is its key, and Stop gives it up.
  assert.equal(await page.$("#details-back"), null);
  assert.ok(await visible("#map-center"));
  assert.equal(await text("#map-center"), "Center");
  assert.equal(await page.getAttribute("#map-center", "data-tip"), "Center on TESTWAVE PILOT");
  assert.equal(await page.locator("#tracking kbd").count(), 0, "the tracking strip prints a key");
  assert.equal(await page.getAttribute("#map-center", "aria-keyshortcuts"), "T Escape");
  assert.equal(await page.getAttribute("#details-stop", "aria-keyshortcuts"), null);
  assert.ok(await visible("#details-stop"));

  // After about six seconds the ping is over; a steady dot, the label and the line stay.
  await page.waitForFunction(() => window.__maats.places.shown()?.pinging === false, null, { timeout: 8000 });
  const after = await shown();
  assert.deepEqual([after.line, after.pinging, after.landed], [true, false, true]);
  await sleep(200);
  assert.ok(await lightPixels(placeAt.x, placeAt.y) >= 12, "the dot did not stay");
  const spot = await onPage(lineSpot.lon, lineSpot.lat);
  assert.ok(await lightPixels(spot.x, spot.y, 16, 150) > 0, "no dashed line between the ship and the place");
  await save("c-after-the-ping");
  nothingLeftThisPc();
});

test("d: Center flies back to the zoom it had and follows again; the ship never stopped being tracked", async () => {
  const zoomBefore = 6;
  await page.click("#map-center");
  assert.equal(await shown(), null);
  assert.ok(!(await visible("#map-center")));
  assert.ok(await visible("#details-stop"));
  assert.equal(await page.getAttribute("#details-stop", "aria-keyshortcuts"), "Escape");
  await until(async () => (await tracked()).following, "the camera did not follow the ship again", 5000);
  await page.waitForFunction(() => !window.__maats.map.isMoving());
  const zoom = await page.evaluate(() => window.__maats.map.getZoom());
  assert.ok(Math.abs(zoom - zoomBefore) < 0.05, `back at zoom ${zoom}, not ${zoomBefore}`);
  await sleep(800);
  const ship = await page.evaluate((id) => window.__maats.fleet.positionOf(id), PILOT);
  const centre = await page.evaluate(() => window.__maats.map.getCenter().toArray());
  assert.ok(Math.abs(centre[0] - ship[0]) < 0.05 && Math.abs(centre[1] - ship[1]) < 0.05, "the map is not on the ship");
  assert.deepEqual(await tracked(), { id: PILOT, following: true });
});

test("e: Esc puts the place away first (after the credits panel), and only the next Esc stops the tracking", async () => {
  await showDestination();
  // The credits panel is one step of the order before it.
  await page.click("#credits-button");
  await page.waitForSelector("#credits-panel", { state: "visible" });
  await page.keyboard.press("Escape");
  await page.waitForSelector("#credits-panel", { state: "hidden" });
  assert.notEqual(await shown(), null, "Esc put the place away before the credits panel");
  await page.keyboard.press("Escape");
  assert.equal(await shown(), null);
  await until(async () => (await tracked()).following, "Esc did not take the map back to the ship", 5000);
  assert.equal((await tracked()).id, PILOT);
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => window.__maats.fleet.selectedId === null);
});

test("f: a drag does not put the place away; another selection does, and nothing flies back", async () => {
  await track(PILOT, 6);
  await showDestination();
  const box = await page.evaluate(() => {
    const rect = window.__maats.map.getContainer().getBoundingClientRect();
    return { x: rect.left + rect.width / 3, y: rect.top + rect.height / 2 };
  });
  await page.mouse.move(box.x, box.y);
  await page.mouse.down();
  await page.mouse.move(box.x + 120, box.y + 40, { steps: 8 });
  await page.mouse.up();
  await sleep(300);
  assert.notEqual(await shown(), null, "a drag put the place away");
  assert.ok(await visible("#map-center"));
  // Another ship: the place goes, and the map follows the new one (not back to the old).
  await page.evaluate((id) => window.__maats.bus.emit("fleet:select", { id }), SILVER);
  assert.equal(await shown(), null);
  await page.waitForSelector("#map-center", { state: "hidden" });
  assert.deepEqual(await tracked(), { id: SILVER, following: true });
  // The same ship clicked again with its place on show: the place goes, the camera follows it.
  await page.waitForSelector("button#details-dest");
  await showDestination();
  await page.evaluate((id) => window.__maats.bus.emit("fleet:select", { id }), SILVER);
  assert.equal(await shown(), null);
  assert.deepEqual(await tracked(), { id: SILVER, following: true });
  await stopTracking();
});

test("g: SILVER TESTWAVE: 'probably' on the map too, and both shown though a thousand kilometres apart", async () => {
  await track(SILVER, 6);
  await showDestination();
  const now = await shown();
  assert.deepEqual([now.label, now.sure, now.alone, now.line], ["Estro, Spain", false, false, true]);
  assert.ok(now.km > 1000 && now.km < 1150, `km ${now.km}`);
  assert.match(now.words, /^1,0\d\d km in a straight line\nnot the sea route$/);
  const ship = await page.evaluate((id) => window.__maats.fleet.positionOf(id), SILVER);
  assert.ok((await onPage(-5.44, 36.14)).inside && (await onPage(...ship)).inside);
  await page.waitForFunction(() => window.__maats.places.shown()?.pinging === false, null, { timeout: 8000 });
  await save("g-probably-estro");
  // (On a light ground the white is edged in dark, the words stand on their dark box: the test data folder has no
  // picture map, so the light ground is checked in tracks.test.mjs and newsicons.test.mjs.)
  await page.keyboard.press("Escape");
  await stopTracking();
});

test("h: too far apart to fit (staged): the place alone, with the line's words under its name", async () => {
  instead.set(PILOT, (record) => destinationFor("NZ QFR", record));
  await track(PILOT, 6);
  await page.waitForFunction(() => document.getElementById("details-dest")?.textContent.includes("NZQFR"), null, { timeout: 5000 });
  await showDestination();
  const now = await shown();
  assert.deepEqual([now.label, now.alone, now.line], ["Farhaven, New Zealand", true, true]);
  const zoom = await page.evaluate(() => window.__maats.map.getZoom());
  assert.ok(Math.abs(zoom - 10) < 0.05, `alone at zoom ${zoom}, not 10`);
  assert.ok((await onPage(-175, -50)).inside);
  await save("h-alone");
  // Back to the ship, across half the world.
  await page.click("#map-center");
  await until(async () => (await tracked()).following, "the camera did not follow the ship again", 5000);
  instead.delete(PILOT);
  await stopTracking();
});

test("i: a moving ship: a rough time to go, said to be a straight line", async () => {
  // The engine's own reading of a moving ship's destination (the made-up fleet sails to Testhaven, among others).
  const id = await page.evaluate(async (ids) => {
    for (const id of ids) {
      const record = await (await fetch(`/api/object/${encodeURIComponent(id)}`)).json();
      const to = record.destination?.to;
      if (to && to.conf && to.lat !== null && record.destination.hours !== null && record.speed_kn >= 3) return id;
    }
    return null;
  }, [...items.values()].filter((item) => item[1] === 0 && item[4] >= 5).slice(0, 120).map((item) => item[0]));
  assert.notEqual(id, null, "the engine names no moving ship's destination with a point");
  await track(id, 6);
  await page.waitForSelector("button#details-dest");
  await showDestination();
  const now = await shown();
  assert.equal(typeof now.hours, "number");
  assert.match(now.words, /km in a straight line\nnot the sea route\nabout .+ at \d+\.\d kn \(rough, straight line\)$/);
  await page.waitForFunction(() => window.__maats.places.shown()?.pinging === false, null, { timeout: 8000 });
  await save("i-moving-ship-rough-time");
  await page.keyboard.press("Escape");
  await stopTracking();
});

test("j: the keyboard stays on the destination through the panel's refreshes, and Enter shows it", async () => {
  // staged: the engine's own reading, with words that change at every refresh, so that the row is drawn anew each
  // time. (A new distance alone no longer redraws it: see test o.)
  let turn = 0;
  instead.set(PILOT, (record) => ({ ...record.destination, km: 100 + (turn % 7),
    to: { ...record.destination.to, label: ++turn % 2 ? "FIQKO - Koskela, Finland" : "FIQKO - Koskela (port), Finland" } }));
  await track(PILOT, 6);
  await page.focus("#details-dest");
  const before = await page.$eval("#details-fields", (list) => list.dataset.rows);
  await sleep(3600);   // the panel asks for the record again every three seconds
  assert.notEqual(await page.$eval("#details-fields", (list) => list.dataset.rows), before, "the row was not drawn anew");
  assert.equal(await page.evaluate(() => document.activeElement?.id), "details-dest");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => window.__maats.places.shown()?.landed === true, null, { timeout: 8000 });
  // Back with the keyboard (Center on the tracking strip): the button goes, and the keyboard returns to the destination.
  await page.focus("#map-center");
  await page.keyboard.press("Enter");
  assert.equal(await shown(), null);
  assert.equal(await page.evaluate(() => document.activeElement?.id), "details-dest");
  await until(async () => (await tracked()).following, "the camera did not follow the ship again", 5000);
  instead.delete(PILOT);
  await stopTracking();
});
test("k: reduced motion: a jump, and one still ring for the six seconds", async () => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await track(PILOT, 6);
  const started = Date.now();
  await showDestination();
  assert.ok(Date.now() - started < 1400, "the map flew instead of jumping");
  const now = await shown();
  assert.deepEqual([now.pinging, now.line], [true, true]);
  await save("k-reduced-motion");
  await page.keyboard.press("Escape");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await stopTracking();
});

test("l: the credits panel names the place lists while the Ships layer is on", async () => {
  await page.click("#credits-button");
  await page.waitForSelector('#credits-list section[data-group="places"]');
  const places = await page.evaluate(() => {
    const section = document.querySelector('#credits-list section[data-group="places"]');
    return { heading: section.querySelector("h3").textContent,
      lines: [...section.querySelectorAll("li.credit-line")].map((li) => [li.dataset.source, li.textContent]),
      last: section === section.parentElement.lastElementChild };
  });
  assert.deepEqual(places, { heading: "Places", lines: [["fake-places", "Test data: made up by Planeteer - MAATS, from nobody."]], last: true });
  await save("l-credits-places", page.locator("#credits-panel"));
  await page.keyboard.press("Escape");
  await page.waitForSelector("#credits-panel", { state: "hidden" });
});

test("m: the frame rate is the same with a place on show among 3,000 ships", async () => {
  await track(PILOT, 6);
  // With reduced motion the map jumps: the view is the same in both measurements.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await showDestination();
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const view = await page.evaluate(() => ({ center: window.__maats.map.getCenter().toArray(), zoom: window.__maats.map.getZoom() }));
  const pinging = await frameTimes(page, 4);
  await page.keyboard.press("Escape");
  await stopTracking();
  await page.evaluate((view) => window.__maats.map.jumpTo(view), view);
  await mapSettled(page);
  const without = await frameTimes(page, 4);
  const line = (name, f) => `${name}: median ${f.median.toFixed(1)} ms, 99th percentile ${f.p99.toFixed(1)} ms over ${f.frames} frames`;
  console.log("frames in the same view, 1366 by 768:");
  console.log(line("  no place on show", without));
  console.log(line("  a place pinging, with its line", pinging));
  assert.ok(pinging.median <= without.median + 3, `the place costs frames: ${pinging.median.toFixed(1)} ms against ${without.median.toFixed(1)} ms`);
});
// ---------------------------------------------------------------- added by the fixer

test("n: a two-way text (staged): the end the ship heads for, said so; or 'between' the two, with nothing to click", async () => {
  const end = (part, more) => ({ text: part, ...READ["FI QKO"], ...more });
  const harjuvik = { label: "FIQHV - Harjuvik, Finland", code: "FIQHV", name: "Harjuvik", place: "Harjuvik Harbour",
    id: "q:9000103", lat: 60.16, lon: 24.96 };
  instead.set(PILOT, (record) => ({ ...destinationFor("FI QKO", record), raw: "FIQHV<>FIQKO",
    to: end("FIQKO", { conf: "probably" }), from: end("FIQHV", { conf: "probably", ...harjuvik }), two_way: "course" }));
  await track(PILOT, 6);
  await page.waitForFunction(() => document.querySelector("#details-dest-raw")?.textContent.includes("<>"), null, { timeout: 5000 });
  let pair = await destinationPair();
  assert.deepEqual([pair.button, pair.words, pair.note, pair.from],
    [true, "probably FIQKO - Koskela, Finland", "a two-way route: the end the ship is heading for",
      "from probably FIQHV - Harjuvik, Finland"]);
  await save("n-two-way-heading", page.locator("#details"));
  instead.set(PILOT, (record) => ({ ...destinationFor("FI QKO", record), raw: "FIQHV<>FIQKO", km: null, hours: null,
    to: end("FIQKO", { conf: "probably" }), from: end("FIQHV", { conf: "probably", ...harjuvik }), two_way: "unsure" }));
  await page.waitForFunction(() => document.querySelector("button#details-dest") === null, null, { timeout: 5000 });
  pair = await destinationPair();
  assert.deepEqual([pair.button, pair.words, pair.note, pair.raw, pair.from],
    [false, "probably between FIQHV - Harjuvik, Finland and FIQKO - Koskela, Finland",
      "a two-way route: which way the ship is going is not clear", 'as sent: "FIQHV<>FIQKO"', null]);
  await save("n-two-way-between", page.locator("#details"));
  instead.delete(PILOT);
  await stopTracking();
});

test("o: the tooltip goes with the click, and does not come back while the place is on show or after Esc", async () => {
  // staged: a distance that changes at every refresh, as a moving ship's does.
  instead.set(PILOT, (record) => ({ ...record.destination, km: 100 + Math.round(Math.random() * 100) / 10 }));
  await track(PILOT, 6);
  const tip = () => page.isVisible("#tooltip");
  await page.hover("#details-dest");
  await until(tip, "no tooltip on the destination", 3000);
  await page.click("#details-dest");
  await page.waitForFunction(() => window.__maats.places.shown()?.landed === true, null, { timeout: 8000 });
  assert.ok(!(await tip()), "the tooltip stayed after the click");
  await sleep(3600);                                   // a refresh, with a new distance, under the resting pointer
  assert.ok(!(await tip()), "the tooltip came back while the place was on show");
  await save("o-no-tooltip-on-show", page.locator("#details"));
  await page.keyboard.press("Escape");
  await sleep(3600);
  assert.ok(!(await tip()), "the tooltip came back after Esc");
  instead.delete(PILOT);
  await page.mouse.move(5, 5);
  await stopTracking();
});

test("z: nothing left this PC, nothing went wrong, and every answer carried the engine's own destination", async () => {
  nothingLeftThisPc();
  assert.deepEqual(missing, []);
  // (The fake photo service has one picture that is missing on purpose: a ship's photo is not what is tested here.)
  assert.deepEqual(errors.filter((line) => !/photo-sample\/missing|Failed to load resource/.test(line)), []);
});
