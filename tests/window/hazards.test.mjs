// Natural hazards on the map (docs/ARCHITECTURE.md, "Natural hazards"): the
// real page in headless Edge against the real engine with --source fake, whose
// made-up hazards (engine/hazards/fake.py) are of every kind, some by the 180
// degree line, with warnings' outlines in Alabama, Texas and across the 180
// degree line in the Aleutians, and 7 symbols of made-up disease outbreaks
// (their list and card: outbreaks.test.mjs).
//
//   - the eighth switch, under Races, key Z, off at the start, nothing asked;
//     the left toolbar still fits at 1000 x 560; on and off remembered;
//   - a symbol per kind, coloured by severity, drawn where the map puts it;
//     the zoom rule of the news pins; the warnings' outlines under the
//     symbols, the place names and the borders, over the weather colours;
//   - the hover card, the card in the side panel, "Show on map" and the
//     source's page (the engine's fake notes the address and opens nothing);
//   - the flat map across the 180 degree line, and the globe (nothing drawn
//     or picked through the ball);
//   - a big new hazard flashes on the alert banner once, and never when the
//     alerts are switched off;
//   - each source's switch in Settings;
//   - the frame times: at most 2 ms more with Hazards on, at rest and panning;
//   - no page-policy violation, nothing left this PC.
//
// A data folder of its own (a COPY of the test map pack, deleted afterwards).
// Every hazard, place and address here is made up. Screenshots go to
// tests/artifacts/hazards/.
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
import { slidesSettled } from "./harness.mjs";

const FOLDER = "hazards";
const VIEWPORT = { width: 1366, height: 768 };
const BUTTON = '#toolbar-left [data-layer="hazards"]';
const H = (own) => `h:fake-hazards:${own}`;
const KINDS = ["earthquake", "tornado", "flood", "storm", "wildfire", "volcano", "ice", "outbreak"];
/** 16 natural hazards and 8 outbreak symbols: the CDC's 7 and a made-up UK report's own (engine/hazards/fake.py). */
const HELD = 24;
/** The severities' colours (palette.ts, NEWS_COLOURS): minor, serious, severe. */
const COLOURS = { 1: [255, 221, 87], 2: [255, 140, 46], 3: [255, 72, 72] };

let port, home, engine, browser, page, external, errors;
const asked = { hazards: 0, open: [] };

async function prepare(p) {
  await p.addInitScript(() => {
    window.__policy = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      window.__policy.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
  });
  p.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/hazards") asked.hazards++;
    if (url.pathname === "/api/open") asked.open.push(request.postDataJSON());
  });
}

// ---------------------------------------------------------------- helpers

const text = async (selector) => ((await page.textContent(selector)) ?? "").replace(/\s+/g, " ").trim();
const attr = (selector, name) => page.getAttribute(selector, name);
const hidden = async (selector) => { await slidesSettled(page); return page.isHidden(selector); };
const probe = (what) => page.evaluate((what) => window.__maats.hazards[what](), what);
const spots = () => probe("spots");
const spotOf = async (id) => (await spots()).find((spot) => spot.id === id);
const engineState = () => page.evaluate(async () => (await (await fetch("/api/state")).json()));
const pointerAway = () => page.mouse.move(30, 700);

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

async function hazardsOn() {
  if ((await attr(BUTTON, "aria-pressed")) !== "true") {
    await pointerAway();
    await page.keyboard.press("z");
  }
  await until(async () => (await probe("hazards")).length > 0, "the hazards did not come");
}

async function hazardsOff() {
  if ((await attr(BUTTON, "aria-pressed")) === "true") {
    await pointerAway();
    await page.keyboard.press("z");
  }
  await until(async () => (await probe("hazards")).length === 0, "the hazards did not go");
}

async function layer(key, id, on) {
  if ((await engineState()).layers[id] === on) return;
  await pointerAway();
  await page.keyboard.press(key);
  await until(async () => (await engineState()).layers[id] === on, `${id} did not go ${on ? "on" : "off"}`);
}

async function globe(on) {
  if ((await attr("#globe-toggle", "aria-pressed")) !== String(on)) await page.click("#globe-toggle");
  await until(async () => (await page.evaluate(() => window.__maats.globe().projection)) === (on ? "globe" : "mercator"),
    "the projection did not change");
  await pointerAway();
  await mapSettled(page);
}

/**
 * Each symbol that stands alone, picked where the probe says it is drawn; and on the ball, nothing
 * behind it picked (as globe.test.mjs checks the news circles and race markers).
 */
const alignment = () => page.evaluate(() => {
  const m = window.__maats;
  const corner = m.map.getContainer().getBoundingClientRect();
  const width = m.map.getCanvas().clientWidth, height = m.map.getCanvas().clientHeight;
  const ball = m.globe().projection === "globe";
  const all = m.hazards.spots().map((spot) => ({ spot, x: spot.x - corner.left, y: spot.y - corner.top,
    near: m.nearSide(spot.lon, spot.lat) }))
    .filter((one) => one.x > 14 && one.y > 14 && one.x < width - 14 && one.y < height - 14);
  const near = all.filter((one) => one.near);
  const lone = near.filter((one) => all.every((other) => other === one || Math.hypot(other.x - one.x, other.y - one.y) > 30));
  const pick = (x, y, radius) => m.fleet.overlay.pickObject({ x, y, radius, layerIds: ["hazard-halo", "hazard-plates"] })?.object ?? null;
  const misses = lone.filter((one) => pick(one.x, one.y, 2)?.id !== one.spot.id).map((one) => [one.spot.id, one.x, one.y]);
  const far = ball ? all.filter((one) => !one.near) : [];
  const farPicked = far.filter((one) => pick(one.x, one.y, 1)?.id === one.spot.id).map((one) => one.spot.id);
  return { spots: all.length, lone: lone.map((one) => one.spot.id), misses, far: far.length, farPicked };
});

/** How many pixels in a box round (x, y) are near each severity's colour (the browser reads the PNG). */
const coloursNear = (png, x, y, half) => page.evaluate(async ([base64, x, y, half, colours]) => {
  const image = new Image();
  image.src = `data:image/png;base64,${base64}`;
  await image.decode();
  const canvas = new OffscreenCanvas(image.width, image.height);
  const context = canvas.getContext("2d");
  context.drawImage(image, 0, 0);
  const box = context.getImageData(Math.round(x - half), Math.round(y - half), 2 * half + 1, 2 * half + 1).data;
  // (And "red": any reddish pixel, as a thin line blended into the map is.)
  const counts = { 1: 0, 2: 0, 3: 0, red: 0 };
  for (let k = 0; k < box.length; k += 4) {
    if (box[k] > 120 && box[k] > box[k + 1] + 50 && box[k] > box[k + 2] + 50) counts.red++;
    for (const [severity, [r, g, b]] of Object.entries(colours)) {
      if (Math.abs(box[k] - r) + Math.abs(box[k + 1] - g) + Math.abs(box[k + 2] - b) < 40) counts[severity]++;
    }
  }
  return counts;
}, [png.toString("base64"), x, y, half, COLOURS]);

/** Hovers a hazard's symbol (close in, so that it stands alone) and waits for the hover card. */
async function pointAt(id, zoom = 6) {
  const where = (await probe("hazards")).find((hazard) => hazard.id === id);
  assert.ok(where, `${id} is not held`);
  await goTo(page, where.lon, where.lat, zoom);
  const spot = await spotOf(id);
  assert.ok(spot, `${id} is not drawn at zoom ${zoom}`);
  await page.mouse.move(spot.x - 5, spot.y - 5);
  await page.mouse.move(spot.x, spot.y);
  await page.waitForSelector("#hover-card:not([hidden])");
  return spot;
}

/** Points the engine's made-up hazards a new strong earthquake (POST /api/test/hazards). */
async function arrive() {
  const reply = await ask("POST", "/api/test/hazards", { arrive: true });
  assert.equal(reply.status, 200, JSON.stringify(reply));
  return reply.body.id;
}

/** The switch "Flash a banner when serious news arrives" in Settings, News: on or off, and saved. */
async function newsAlerts(on) {
  await page.click("#settings-open");
  await page.click("#settings-tab-news");
  if ((await attr("#settings-news-alerts", "aria-checked")) !== String(on)) await page.click("#settings-news-alerts");
  await until(async () => (await engineState()).settings.news_alerts === on, "news_alerts was not saved");
  await until(() => page.evaluate((on) => window.__maats.bus.latest("state").settings.news_alerts === on, on),
    "the page did not take the setting");
  await page.click("#settings-close");
}

/** What the page holds of the alerts (for a test that fails). */
const whatAlerts = () => page.evaluate(() => {
  const { bus } = window.__maats;
  return `no banner: ${JSON.stringify({ alerts: bus.latest("hazards")?.alerts, rev: bus.latest("hazards")?.rev,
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
  home = mkdtempSync(join(tmpdir(), "maats-hazards-"));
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

test("a: Hazards is an eighth switch under Races, key Z, off at the start; nothing is asked; the toolbar fits at 1000 x 560", async () => {
  const order = await page.$$eval("#toolbar-left .tool", (all) => all.map((one) => one.dataset.layer));
  assert.deepEqual(order, ["ships", "planes", "cameras", "weather", "news", "markets", "races", "hazards", "advisories", "ports", "airports"]);
  assert.equal(await attr(BUTTON, "aria-pressed"), "false");
  assert.equal(await text(`${BUTTON} .tool-value`), "");
  assert.equal(await text(`${BUTTON} .tool-label`), "Hazards");
  assert.equal(await attr(BUTTON, "data-keys"), "Z");
  assert.equal(await attr(BUTTON, "aria-keyshortcuts"), "Z");
  assert.match(await attr(BUTTON, "data-tip"), /earthquakes/i);
  assert.equal(await page.locator("#i-hazards").count(), 1);
  // (The start card names no layer and no key any more: it says the map is empty and offers four buttons.)
  assert.equal(await text("#start-words"), "Nothing is on the map yet.");
  assert.equal((await engineState()).layers.hazards, false);
  assert.equal((await engineState()).settings.hazards_on, false);
  // Eight switches that look alike, Hazards right under Races.
  const boxes = await page.$$eval("#toolbar-left .tool", (all) => all.map((tool) => {
    const box = tool.getBoundingClientRect();
    return [Math.round(box.width), Math.round(box.height), Math.round(box.top), Math.round(box.bottom)];
  }));
  assert.ok(boxes.every((box) => box[0] === boxes[0][0] && box[1] === boxes[0][1]), `the switches differ: ${JSON.stringify(boxes)}`);
  assert.ok(Math.abs(boxes[7][2] - boxes[6][3]) <= 1, "Hazards is not directly under Races");
  try {
    for (const size of [{ width: 1000, height: 560 }, { width: 1280, height: 720 }, VIEWPORT, { width: 1920, height: 1080 }]) {
      await page.setViewportSize(size);
      await sleep(300);
      const fits = await page.evaluate(() => {
        const bar = document.getElementById("toolbar-left");
        const edge = bar.getBoundingClientRect();
        const last = bar.querySelector('[data-layer="hazards"]').getBoundingClientRect();
        const later = bar.querySelector(".later").getBoundingClientRect();
        return { fits: bar.scrollHeight <= bar.clientHeight, button: last.bottom <= edge.bottom + 0.5 && last.height > 0,
          later: later.bottom <= edge.bottom + 0.5 };
      });
      assert.ok(fits.fits && fits.button && fits.later, `the left toolbar does not fit at ${size.width} x ${size.height}: ${JSON.stringify(fits)}`);
      await shot(page, FOLDER, `a-toolbar-${size.width}x${size.height}`, page.locator("#toolbar-left"));
    }
  } finally {
    await page.setViewportSize(VIEWPORT);
  }
  // One light in the bottom strip, off.
  assert.equal(await attr('#sources li[data-source="hazards"]', "data-state"), "off");
  assert.match(await attr('#sources li[data-source="hazards"]', "data-tip"), /not in use while Hazards is off/);
  await sleep(500);
  assert.equal(asked.hazards, 0, "the hazards were asked for before the layer was switched on");
  assert.deepEqual(await spots(), []);
  assert.equal(await probe("tracks"), 0);
  assert.equal((await probe("areas"))?.features ?? 0, 0);
  nothingLeftThisPc();
});

test("b: Z brings the made-up hazards, every kind with its own symbol; switched on is remembered over a new start of the page", async () => {
  await hazardsOn();
  assert.equal(await attr(BUTTON, "aria-pressed"), "true");
  await until(async () => (await engineState()).settings.hazards_on === true, "on was not saved");
  // The sources answer one at a time: the page's own ask may come between the natural hazards and the outbreaks,
  // and the next "hazards" message then waits out its 5 seconds (HAZARDS_PUSH_SECONDS). Wait for all of them.
  await until(async () => (await probe("hazards")).length === HELD,
    async () => `${(await probe("hazards")).length} hazards came, not ${HELD}`);
  const held = await probe("hazards");
  assert.equal(held.length, HELD);
  assert.deepEqual([...new Set(held.map((hazard) => hazard.kind))].sort(), [...KINDS].sort());
  // None of them carries an address: the engine keeps those.
  assert.ok(held.every((hazard) => !("link" in hazard)), "an address reached the page");
  await until(async () => /^\d+$/.test(await text(`${BUTTON} .tool-value`)), "the switch does not count the hazards");
  assert.equal(await text(`${BUTTON} .tool-value`), String(HELD));
  await until(async () => (await attr('#sources li[data-source="hazards"]', "data-state")) === "live", "the hazards light is not lit");
  assert.match(await text('#sources li[data-source="hazards"]'), /24 from 3 of 3 sources/);
  // The symbols' atlas is painted once.
  await goTo(page, 0, 20, 1.3);
  assert.equal(await probe("atlasDraws"), 1);
  await shot(page, FOLDER, "b-world");
  // The same symbols on the page as on the map: the hover card's sign is the kind's.
  const drawn = await spots();
  assert.ok(drawn.length >= 8, `only ${drawn.length} symbols at the world's zoom`);
  // Remembered: the page opened again switches it on by itself. The layer is first put off behind its back (as a
  // new start of the engine would have it), so that only the remembered setting can bring it back.
  assert.equal((await ask("POST", "/api/layers", { hazards: false })).status, 200);
  await page.reload();
  await page.evaluate(() => window.__maats.ready);
  await until(async () => (await attr(BUTTON, "aria-pressed")) === "true" && (await probe("hazards")).length === HELD,
    "Hazards was not remembered");
  assert.equal((await engineState()).layers.hazards, true);
  await mapSettled(page);
  // Z switches it off, and that is remembered too.
  await hazardsOff();
  await until(async () => (await engineState()).settings.hazards_on === false, "off was not saved");
  assert.deepEqual(await spots(), []);
  await page.reload();
  await page.evaluate(() => window.__maats.ready);
  await mapSettled(page);
  await sleep(800);
  assert.equal(await attr(BUTTON, "aria-pressed"), "false");
  assert.equal((await engineState()).layers.hazards, false);
  await hazardsOn();
  nothingLeftThisPc();
});

test("c: each symbol is drawn where the map puts it, in its severity's colour", async () => {
  await goTo(page, 0, 20, 1.3);
  await pointerAway();
  const facts = await alignment();
  assert.ok(facts.lone.length >= 6, `only ${facts.lone.length} symbols stand alone: ${JSON.stringify(facts)}`);
  assert.deepEqual(facts.misses, [], "symbols not drawn where the map puts them");
  // A severe one red, a serious one orange, a minor one yellow (close in, each alone).
  for (const [id, severity] of [[H("quake-1"), 3], [H("volcano-1"), 2], [H("quake-4"), 1]]) {
    const where = (await probe("hazards")).find((hazard) => hazard.id === id);
    await goTo(page, where.lon, where.lat, 5);
    const spot = await spotOf(id);
    assert.equal(spot.severity, severity);
    const corner = await page.locator("#map").boundingBox();
    const png = await page.locator("#map").screenshot();
    const counts = await coloursNear(png, spot.x - corner.x, spot.y - corner.y, 14);
    const best = Object.entries(counts).filter(([key]) => key !== "red").sort((a, b) => b[1] - a[1])[0];
    assert.equal(Number(best[0]), severity, `${id}: the colours near it are ${JSON.stringify(counts)}`);
    assert.ok(best[1] > 40, `${id}: only ${best[1]} pixels of its colour`);
    await shot(page, FOLDER, `c-${id.split(":")[2]}`, page.locator("#map"));
  }
  nothingLeftThisPc();
});

test("d: the zoom rule of the news pins: far out, crowded symbols are thinned (the severe kept); close in, every one shows", async () => {
  // California: a minor earthquake (quake-3) and a severe wildfire (fire-1) some 400 km apart.
  await goTo(page, -110, 35, 0.6);
  const far = await probe("detail");
  const farIds = (await spots()).map((spot) => spot.id);
  assert.ok(far.shown < far.inView, `nothing thinned far out: ${JSON.stringify(far)}`);
  assert.ok(farIds.includes(H("fire-1")), "the severe wildfire was thinned");
  assert.ok(farIds.includes(H("tornado-1")), "the tornado warning was thinned");
  await goTo(page, -119.5, 37.8, 6);
  const close = await probe("detail");
  const closeIds = (await spots()).map((spot) => spot.id);
  assert.equal(close.thinned, 0, JSON.stringify(close));
  assert.ok(closeIds.includes(H("quake-3")) && closeIds.includes(H("fire-1")), closeIds.join(" "));
  await shot(page, FOLDER, "d-california-close", page.locator("#map"));
});

test("e: the warnings' outlines: thin lines with a light fill, under the symbols, the place names and the borders", async () => {
  await goTo(page, -86.8, 33.5, 6.5);
  await until(async () => ((await probe("areas"))?.features ?? 0) >= 3, "the outlines were not given to the map");
  const areas = await probe("areas");
  assert.ok(areas.source && areas.fillLayer && areas.lineLayer, JSON.stringify(areas));
  assert.ok(areas.fill >= 0 && areas.line === areas.fill + 1, JSON.stringify(areas));
  if (areas.firstName >= 0) assert.ok(areas.line < areas.firstName, `an outline over the place names: ${JSON.stringify(areas)}`);
  if (areas.firstBorder >= 0) assert.ok(areas.line < areas.firstBorder, `an outline over the borders: ${JSON.stringify(areas)}`);
  await mapSettled(page);
  const tornado = await spotOf(H("tornado-1"));
  const drawn = await page.evaluate(([x, y]) => {
    const { map } = window.__maats;
    const corner = map.getContainer().getBoundingClientRect();
    const at = [x - corner.left, y - corner.top];
    return {
      fill: map.queryRenderedFeatures(at, { layers: ["hazard-areas-fill"] }).map((f) => f.properties.id),
      line: map.queryRenderedFeatures([[at[0] - 200, at[1] - 200], [at[0] + 200, at[1] + 200]], { layers: ["hazard-areas-line"] })
        .map((f) => f.properties.id),
      lineWidth: map.getPaintProperty("hazard-areas-line", "line-width"),
      fillOpacity: map.getPaintProperty("hazard-areas-fill", "fill-opacity"),
    };
  }, [tornado.x, tornado.y]);
  assert.ok(drawn.fill.includes(H("tornado-1")), `no fill inside the tornado warning: ${JSON.stringify(drawn)}`);
  assert.ok(drawn.line.includes(H("tornado-1")), `no outline round the tornado warning: ${JSON.stringify(drawn)}`);
  assert.ok(Number(drawn.fillOpacity) <= 0.25, `the fill is not light: ${drawn.fillOpacity}`);
  // The symbol stands over its outline: the pointer finds the warning, not the map.
  const facts = await alignment();
  assert.deepEqual(facts.misses, []);
  await shot(page, FOLDER, "e-alabama-warning", page.locator("#map"));
  // The flash flood warning in Texas: its own outline.
  await goTo(page, -95.4, 29.8, 7);
  const texas = await page.evaluate(() => window.__maats.map.queryRenderedFeatures({ layers: ["hazard-areas-line"] })
    .map((f) => f.properties.id));
  assert.ok(texas.includes(H("flood-2")), texas.join(" "));
  await shot(page, FOLDER, "e-texas-warning", page.locator("#map"));
  // With a weather map on, the outlines lie over its colours.
  await page.click('#toolbar-right button[data-wxmap="rain"]');
  await until(async () => ((await probe("areas"))?.wx ?? -1) >= 0, "the rain map was not drawn");
  const over = await probe("areas");
  assert.ok(over.wx < over.fill, `the outlines lie under the weather colours: ${JSON.stringify(over)}`);
  await page.click('#toolbar-right button[data-wxmap="rain"]');
  await until(async () => ((await probe("areas"))?.wx ?? -1) === -1, "the rain map stayed");
  await pointerAway();
  nothingLeftThisPc();
});

test("f: the hover card, then the card in the side panel: what, how serious, where, when, the facts and who says so", async () => {
  await pointAt(H("tornado-1"), 6.5);
  assert.match(await text("#hover-card"), /Tornado Warning/);
  assert.match(await text("#hover-card"), /Tornado warning, severe/);
  assert.ok((await attr("#hover-card", "class")).includes("is-hazard"));
  assert.equal(await attr("#hover-card", "data-severity"), "3");
  await shot(page, FOLDER, "f-hover-tornado");
  const spot = await spotOf(H("tornado-1"));
  await page.mouse.click(spot.x, spot.y);
  await page.waitForSelector("#hazard-title", { state: "visible" });
  assert.equal(await attr("#details", "data-form"), "hazard");
  assert.equal(await text("#hazard-title"), "Tornado Warning");
  assert.equal(await text("#hazard-kind"), "Tornado warning, severe");
  assert.equal(await text("#hazard-place"), "Jefferson, AL; Shelby, AL");
  assert.equal(await page.getAttribute("#hazard-sign svg", "data-kind"), "tornado");
  assert.equal(await attr("#hazard-sign", "data-severity"), "3");
  const facts = await text("#hazard-facts");
  assert.match(facts, /Issued/);
  assert.match(facts, /Ends in (1\.\d h|2 h|\d+ min)/);
  assert.match(facts, /Radar indicated/);
  assert.match(await text("#hazard-credit"), /^Source: Made-up hazards$/);
  assert.equal(await text("#hazard-open-text"), "Open on hazards.example");
  // The ring of the hazard on show is drawn over it.
  await shot(page, FOLDER, "f-card-tornado");
  // The source's page: the ENGINE opens it (the made-up hazards open nothing); the page never holds the address.
  await page.click("#hazard-open");
  await until(async () => (await text("#hazard-notice")) === "Opened in your browser.", "the page was not opened");
  assert.deepEqual(asked.open.at(-1), { hazard: H("tornado-1") });
  // Show on map: away first, then back, and the spot is marked.
  await goTo(page, 20, 40, 3);
  await page.click("#hazard-locate");
  await until(async () => (await probe("marked"))?.id === H("tornado-1"), "Show on map marked nothing");
  await until(async () => {
    const centre = await page.evaluate(() => window.__maats.map.getCenter());
    return Math.abs(centre.lng + 86.8) < 0.5 && Math.abs(centre.lat - 33.5) < 0.5;
  }, "the map did not go to the warning");
  await mapSettled(page);
  await shot(page, FOLDER, "f-show-on-map");
  // An earthquake's card: its magnitude and depth, "Happened".
  await pointAt(H("quake-1"), 5);
  await page.mouse.click((await spotOf(H("quake-1"))).x, (await spotOf(H("quake-1"))).y);
  await until(async () => (await text("#hazard-title")) === "M 7.2 earthquake", "the earthquake's card did not open");
  assert.match(await text("#hazard-facts"), /Happened.*Magnitude ?7\.2 \(mww\).*Depth ?24 km/);
  assert.equal(await text("#hazard-place"), "Off the east coast of Honshu");
  await shot(page, FOLDER, "f-card-quake");
  // A fact that looks like a web address (a feed's words, copied as they came) is shown as words, never as a link.
  const before = await page.evaluate(() => window.__maats.bus.latest("hazards"));
  await page.evaluate(([brief, id]) => window.__maats.bus.emit("hazards", { ...brief, hazards: brief.hazards.map((hazard) =>
    (hazard.id === id ? { ...hazard, facts: [...hazard.facts, ["Areas", "https://elsewhere.example/page"]] } : hazard)) }),
  [before, H("quake-1")]);
  await until(async () => (await text("#hazard-facts")).includes("https://elsewhere.example/page"), "the fact was not shown");
  assert.equal(await page.locator("#hazard-facts a").count(), 0, "a fact became a link");
  await page.evaluate((brief) => window.__maats.bus.emit("hazards", brief), before);
  // Esc closes the card.
  await pointerAway();
  await page.keyboard.press("Escape");
  await until(async () => hidden("#hazard-title"), "Esc did not close the card");
  nothingLeftThisPc();
});

test("g: the flat map across the 180 degree line: the symbols on both sides, the storm track and the outline unbroken", async () => {
  await goTo(page, 180, -10, 2.6);
  const near = (await spots()).filter((spot) => [H("quake-2"), H("storm-1")].includes(spot.id));
  assert.equal(near.length, 2, "the symbols by the 180 degree line are not both drawn");
  const corner = await page.locator("#map").boundingBox();
  for (const spot of near) {
    assert.ok(Math.abs(spot.x - corner.x - corner.width / 2) < 120, `${spot.id} is drawn far from the line: ${spot.x}`);
  }
  const facts = await alignment();
  assert.deepEqual(facts.misses, [], "symbols by the line not drawn where the map puts them");
  assert.ok(facts.lone.includes(H("storm-1")) || facts.lone.includes(H("quake-2")), JSON.stringify(facts));
  assert.ok(await probe("tracks") >= 1, "the storm's track is not drawn");
  await shot(page, FOLDER, "g-date-line", page.locator("#map"));
  // The severe storm's track crosses the line: drawn in red on both sides of it (two points on it, either side).
  await goTo(page, 180, 14, 5);
  const png = await page.locator("#map").screenshot();
  const track = [];
  for (const [lon, lat] of [[179.7, 14.106], [180.3, 14.369]]) {
    const at = await page.evaluate(([lon, lat]) => window.__maats.map.project([lon, lat]), [lon, lat]);
    track.push((await coloursNear(png, at.x, at.y, 4)).red);
  }
  assert.ok(track.every((n) => n >= 3), `the storm track is broken at the line: ${track.join(", ")} red pixels`);
  await shot(page, FOLDER, "g-date-line-track", page.locator("#map"));
  // The Aleutian flood warning spans the line: drawn on both sides of it.
  await goTo(page, 180, 52, 5.5);
  await mapSettled(page);
  const outline = await page.evaluate(() => {
    const { map } = window.__maats;
    return [179.5, 180.8].map((lon) => {
      const at = map.project([lon, 51.95]);
      return map.queryRenderedFeatures([at.x, at.y], { layers: ["hazard-areas-fill"] }).map((f) => f.properties.id);
    });
  });
  assert.ok(outline.every((ids) => ids.includes(H("flood-3"))), `the outline is broken at the line: ${JSON.stringify(outline)}`);
  await shot(page, FOLDER, "g-date-line-outline", page.locator("#map"));
  nothingLeftThisPc();
});

test("h: on the globe: drawn where the map puts them, nothing picked through the ball, the outlines on it too", async () => {
  await globe(true);
  try {
    let checked = 0, behind = 0;
    for (const [lon, lat, zoom] of [[180, 0, 1.6], [-100, 30, 1.8], [140, 40, 2.2], [0, -60, 1.6]]) {
      await goTo(page, lon, lat, zoom);
      await sleep(500);
      const facts = await alignment();
      checked += facts.lone.length;
      behind += facts.far;
      assert.deepEqual(facts.misses, [], `at ${lon},${lat}: not drawn where the map puts them`);
      assert.deepEqual(facts.farPicked, [], `at ${lon},${lat}: picked through the ball`);
      await shot(page, FOLDER, `h-globe-${lon}_${lat}`, page.locator("#map"));
    }
    console.log(`on the ball: ${checked} symbols checked, ${behind} behind it`);
    assert.ok(checked >= 6 && behind >= 3, `${checked} checked, ${behind} behind the ball`);
    // The outlines in Alabama on the ball.
    await goTo(page, -86.8, 33.5, 6);
    await mapSettled(page);
    const ids = await page.evaluate(() => window.__maats.map.queryRenderedFeatures({ layers: ["hazard-areas-line"] })
      .map((f) => f.properties.id));
    assert.ok(ids.includes(H("tornado-1")), ids.join(" "));
    await shot(page, FOLDER, "h-globe-alabama", page.locator("#map"));
  } finally {
    await globe(false);
  }
  nothingLeftThisPc();
});

test("i: a big new hazard flashes on the alert banner, once; its card opens from it; never with the alerts switched off", async () => {
  await goTo(page, 0, 20, 1.3);
  // The hazards there at the start never flash: they were there already.
  assert.ok(await hidden("#alerts"), "a hazard that was there already raised a banner");
  const first = await arrive();
  assert.equal(first, H("arrived-1"));
  await until(async () => !(await hidden("#alerts")), whatAlerts, 12000);
  assert.equal(await attr("#alerts", "data-count"), "1");
  assert.equal(await attr("#alerts", "data-severity"), "3");
  assert.equal(await attr("#alerts", "data-flash"), "true");
  assert.equal(await attr("#alert-open", "data-news"), first);
  assert.equal(await page.locator("#alert-glyph-use").getAttribute("href"), "#i-hazards");
  assert.match(await text("#alert-title"), /^M 7\.4 earthquake: Tonga Islands \(made up\)$/);
  await shot(page, FOLDER, "i-banner", page.locator("#alerts"));
  // A hazard's alert is not news: the News tab does not count it.
  assert.ok(await hidden("#tab-news-alert"));
  // Chosen, it opens the hazard's card and the map goes there.
  await page.click("#alert-open");
  await until(async () => (await text("#hazard-title")) === "M 7.4 earthquake", "the alert did not open the card");
  assert.ok(await hidden("#alerts"));
  await until(async () => Math.abs((await page.evaluate(() => window.__maats.map.getCenter().lng)) + 175) < 1,
    "the map did not go to the earthquake");
  await mapSettled(page);
  await shot(page, FOLDER, "i-card-from-alert");
  await pointerAway();
  await page.keyboard.press("Escape");
  // The alerts switched off (the switch under News in Settings): a new big hazard comes, and no banner.
  await newsAlerts(false);
  const second = await arrive();
  await until(async () => (await probe("hazards")).some((hazard) => hazard.id === second), "the second earthquake never came", 12000);
  await sleep(500);
  assert.ok(await hidden("#alerts"), "a banner with the alerts switched off");
  // On again: the next one flashes, alone; the earlier ones never again.
  await newsAlerts(true);
  const third = await arrive();
  await until(async () => !(await hidden("#alerts")), whatAlerts, 12000);
  assert.equal(await attr("#alerts", "data-count"), "1");
  assert.equal(await attr("#alert-open", "data-news"), third);
  await page.click("#alert-close");
  assert.ok(await hidden("#alerts"));
  // Switched off and on again, nothing flashes anew.
  const earlier = await page.evaluate(() => window.__maats.bus.latest("hazards").alerts);
  assert.ok([first, second, third].every((id) => earlier.some((alert) => alert[0] === id)), JSON.stringify(earlier));
  await hazardsOff();
  await hazardsOn();
  await sleep(1500);
  assert.ok(await hidden("#alerts"), "the earlier alerts flashed again");
  // Nor when one more message still lists the earlier alerts (the page remembers them across the switch).
  const latest = await page.evaluate(() => window.__maats.bus.latest("hazards"));
  await page.evaluate(([brief, alerts]) => window.__maats.bus.emit("hazards", { ...brief, alerts }), [latest, earlier]);
  await sleep(500);
  assert.ok(await hidden("#alerts"), "an earlier alert flashed again after the layer went off and on");
  await page.evaluate((brief) => window.__maats.bus.emit("hazards", brief), latest);
  nothingLeftThisPc();
});

test("j: the Settings tab: each source has its own switch; switched off, its hazards leave the map", async () => {
  await page.click("#settings-open");
  await page.click("#settings-tab-hazards");
  await page.waitForSelector('#settings-hazards-list li[data-source="fake-hazards"]');
  const row = '#settings-hazards-list li[data-source="fake-hazards"]';
  assert.match(await text(row), /Test hazards/);
  assert.match(await text("#settings-hazards"), /magnitude 6 or more/);
  await shot(page, FOLDER, "j-settings", page.locator("#settings-panel"));
  await page.click(`${row} [role=switch]`);
  await until(async () => (await engineState()).settings.hazards_off.includes("fake-hazards"), "the switch was not saved");
  const mine = async () => (await probe("hazards")).filter((hazard) => hazard.source_id === "fake-hazards").length;
  await until(async () => (await mine()) === 0, "the source's hazards stayed", 15000);
  // The other sources' (the made-up outbreaks and UK reports) stay.
  assert.equal((await probe("hazards")).length, 8);
  await page.click(`${row} [role=switch]`);
  await until(async () => (await engineState()).settings.hazards_off.length === 0, "the switch was not saved");
  await until(async () => (await mine()) > 0, "the source's hazards did not come back", 15000);
  await page.click("#settings-close");
  nothingLeftThisPc();
});

test("k: the frame times with Hazards on over the made-up fleet: at most 2 ms more than without, at rest and panning", async () => {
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
    await goTo(page, -100, 30, 3);
    await sleep(500);
    if (moving) await pan();
    return frameTimes(page, 3.4);
  };
  const better = (one, other) => (!one || other.median < one.median ? other : one);
  let stillWithout, panWithout, stillWith, panWith;
  for (let round = 0; round < 2; round++) {
    await hazardsOff();
    stillWithout = better(stillWithout, await measureOnce(false));
    panWithout = better(panWithout, await measureOnce(true));
    await hazardsOn();
    stillWith = better(stillWith, await measureOnce(false));
    panWith = better(panWith, await measureOnce(true));
  }
  const said = (one) => `median ${one.median.toFixed(1)} ms, 99th ${one.p99.toFixed(1)} ms`;
  console.log(`frames: at rest without Hazards ${said(stillWithout)}, with ${said(stillWith)}; `
    + `panning without ${said(panWithout)}, with ${said(panWith)}`);
  for (const [name, withIt, without] of [["at rest", stillWith, stillWithout], ["panning", panWith, panWithout]]) {
    assert.ok(withIt.median <= without.median + 2,
      `${name}: Hazards costs frames: ${withIt.median.toFixed(1)} ms against ${without.median.toFixed(1)} ms`);
  }
  await layer("s", "ships", false);
  await layer("p", "planes", false);
});

test("l: switched off, everything goes; no page-policy violation, nothing left this PC, and the page reported no error", async () => {
  await hazardsOff();
  assert.deepEqual(await spots(), []);
  assert.equal(await probe("tracks"), 0);
  await until(async () => ((await probe("areas"))?.features ?? 0) === 0, "the outlines stayed");
  // Gone from the map itself: its source and both its layers.
  const areas = await probe("areas");
  assert.ok(areas, "the map's style could not be read");
  assert.deepEqual([areas.source, areas.fillLayer, areas.lineLayer, areas.features], [false, false, false, 0],
    JSON.stringify(areas));
  assert.equal(await attr('#sources li[data-source="hazards"]', "data-state"), "off");
  await mapSettled(page);
  assert.deepEqual(await page.evaluate(() => window.__policy), []);
  assert.deepEqual(errors.filter((error) => /Content Security Policy|Refused to/i.test(error)), []);
  assert.deepEqual(external, []);
  assert.deepEqual(errors.filter((error) => !/^404 for .*\/api\/photo/.test(error)), []);
});
