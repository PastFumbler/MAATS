// Races on the map (docs/ARCHITECTURE.md, "Races"): the real page in headless
// Edge against the real engine with the fake fleet, in the Asia/Tokyo time
// zone, so that every time the page shows is seen turned into the PC's own.
//
//   - the seventh switch, directly under Markets, key R, off at the start;
//   - one chequered flag per track and weekend (nine made-up races, eight
//     markers: two series share one track), faded, bright, pulsing green or
//     ticked by state, the green ring still with reduced motion;
//   - the hover card, and the race form in the details panel: session times
//     in Tokyo time with the zone named, the status badge, the Watch button
//     (only where a series streams for free, greyed out off the race weekend),
//     and where the dates come from;
//   - the credits group and the bottom strip's light; the map's note when no
//     race falls in the 30 days; everything gone when the layer goes off;
//   - every map look (Operations, Satellite, Terrain) at 1920x1080 and 1366x768, and a 1000 px window.
//
// The engine answers everything itself: the layer switch, GET /api/races, the
// "races" message, the status entry "fake-races" and the made-up races of
// `--source fake` (docs/ARCHITECTURE.md, "Races"), and the "empty" test route.
// The test only listens in (what the page asked for, and the socket, to send
// one late message in j). One thing never reaches the engine, as in every
// window test: POST /api/open is answered here (204 for the two weekend races
// with a stream, as the engine's fake answers; 404 for the others), so that
// no tab can ever open in this PC's browser. tests/engine/test_races_api.py
// checks the engine's own answers to it.
//
// A data folder of its own (a COPY of the test map pack, deleted afterwards).
// Every race, track and address here is made up. Screenshots go to
// tests/artifacts/races/.
//
//   cd window && npm run test:window

import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  freePort, launchBrowser, LOOK_KEYS, mapSettled, shot, sleep, slidesSettled, startTestEngine, stopEngine, TEST_HOME,
  tinyPacks,
} from "./harness.mjs";

const FOLDER = "races";
const ZONE = "Asia/Tokyo";
const VIEWPORT = { width: 1366, height: 768 };
const WORLD = { center: [20, 25], zoom: 1.4 };
const HOUR = 3600, DAY = 86400;
// The looks the markers are seen on (tiny made-up satellite and terrain maps join the street map).
const STYLES = ["ops", "satellite", "terrain"];

/** About when the engine started (its made-up races count from that moment). */
const T0 = Math.floor(Date.now() / 1000);
const R = (own) => `r:fake-races:${own}`;

/** "Sat 19 Dec" and "14:00" as the page must write them: in Tokyo time. */
const tokyoDay = (seconds) => new Intl.DateTimeFormat("en-GB", { timeZone: ZONE, weekday: "short", day: "numeric", month: "short" })
  .format(new Date(seconds * 1000)).replace(",", "");
const tokyoTime = (seconds) => new Intl.DateTimeFormat("en-GB", { timeZone: ZONE, hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
  .format(new Date(seconds * 1000));

// ---------------------------------------------------------------- listening in

function makeListener() {
  const heard = {
    asked: { races: 0, layers: [], open: [] },
    /** The page's websocket (to send it one late message in j) and the last "races" message the engine sent. */
    socket: null, lastRaces: null, lastStatus: null,
    send(message) { heard.socket?.send(JSON.stringify(message)); },
  };

  heard.install = async (page) => {
    // Never the engine's: nothing may open a tab in this PC's browser. Answered as the engine's fake answers.
    await page.route(/\/api\/open$/, async (route) => {
      const body = route.request().postDataJSON();
      heard.asked.open.push(body);
      const offered = [R("weekend-gt"), R("weekend-imsa")].includes(body.race);
      await route.fulfill(offered ? { status: 204 } : { status: 404, json: { error: "there is no stream to open for this race now" } });
    });
    // Everything else is the engine's own answer, only listened to.
    await page.routeWebSocket(/\/ws$/, (socket) => {
      const server = socket.connectToServer();
      heard.socket = socket;
      server.onMessage((text) => {
        // (Kept only while it holds races: the message of switching off has none.)
        if (typeof text === "string" && text.startsWith('{"t":"races"') && !text.includes('"races":[]')) heard.lastRaces = text;
        socket.send(text);
      });
      socket.onMessage((text) => server.send(text));
    });
    await page.route(/\/api\/state$/, async (route) => {
      const real = await (await route.fetch()).json();
      heard.lastStatus = { layers: real.layers, sources: real.sources };
      await route.fulfill({ json: real });
    });
    await page.route(/\/api\/layers$/, async (route) => {
      heard.asked.layers.push(route.request().postDataJSON());
      await route.continue();
    });
    await page.route(/\/api\/races$/, async (route) => {
      heard.asked.races += 1;
      await route.continue();
    });
  };
  return heard;
}

/** The engine's test route, asked the way the page asks it (signed in with the test cookie). */
async function engineAsk(method, path, body) {
  const origin = `http://127.0.0.1:${port}`;
  const reply = await fetch(`${origin}${path}`, {
    method, headers: { Cookie: "maats=test", "Content-Type": "application/json", Origin: origin },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  assert.ok(reply.ok, `${method} ${path} answered ${reply.status}`);
  return reply.status === 204 ? null : reply.json();
}

/** POST /api/test/races {"empty": ...}: the engine's fake takes every race away (keeping `next`), or brings them back. */
async function emptyRaces(empty) {
  await engineAsk("POST", "/api/test/races", { empty });
}

// ---------------------------------------------------------------- the page

let home, port, engine, browser, heard;
/** The page in use, and what it was seen doing. */
let page, context, external, errors;

const save = (name, locator) => shot(page, FOLDER, name, locator);
const text = async (selector) => (await page.textContent(selector)).replace(/\s+/g, " ").trim();
const attr = (selector, name) => page.getAttribute(selector, name);
const spots = () => page.evaluate(() => window.__maats.races.spots());
const spotOf = async (id) => (await spots()).find((spot) => spot.ids.includes(id));
/** One race as the page holds it (checked), for the times the page must show. */
const raceOf = async (id) => (await page.evaluate(() => window.__maats.races.races())).find((race) => race.id === id);
const BUTTON = '#toolbar-left [data-layer="races"]';

async function until(happened, complaint, ms = 10000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, complaint);
    await sleep(50);
  }
}

/** Opens the page in Tokyo time (as harness.openPage, plus the time zone and the motion setting). */
async function openTokyoPage(viewport, reducedMotion = "no-preference") {
  context = await browser.newContext({ viewport, deviceScaleFactor: 1, timezoneId: ZONE, reducedMotion });
  page = await context.newPage();
  await heard.install(page);
  const origin = `http://127.0.0.1:${port}/`;
  external = [];
  errors = [];
  const local = (url) => url.startsWith(origin) || url.startsWith(`ws://127.0.0.1:${port}/`)
    || url.startsWith("data:") || url.startsWith("blob:");
  context.on("request", (request) => { if (!local(request.url())) external.push(request.url()); });
  page.on("websocket", (socket) => { if (!local(socket.url())) external.push(socket.url()); });
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  await page.goto(`${origin}?token=test`);
  await page.evaluate(() => window.__maats.ready);
  await page.evaluate(([lon, lat, zoom]) => window.__maats.map.jumpTo({ center: [lon, lat], zoom }), [...WORLD.center, WORLD.zoom]);
  await mapSettled(page);
}

async function goTo(lon, lat, zoom) {
  await page.evaluate(([lon, lat, zoom]) => window.__maats.map.jumpTo({ center: [lon, lat], zoom, bearing: 0, pitch: 0 }), [lon, lat, zoom]);
  await mapSettled(page);
}

async function racesOn() {
  if ((await attr(BUTTON, "aria-pressed")) !== "true") await page.keyboard.press("r");
  await page.waitForFunction(() => window.__maats.races.races().length > 0 || window.__maats.races.note() !== null);
}

async function racesOff() {
  if ((await attr(BUTTON, "aria-pressed")) === "true") await page.keyboard.press("r");
  await page.waitForFunction(() => window.__maats.races.races().length === 0);
}

/** Points at a race's marker, close in so that it stands alone, and waits for the card. */
async function pointAt(id) {
  const where = await spotOf(id);
  assert.ok(where, `${id} has no marker`);
  await goTo(where.lon, where.lat, 6);
  const spot = await spotOf(id);
  await page.mouse.move(spot.x - 4, spot.y - 4);
  await page.mouse.move(spot.x, spot.y);
  await page.waitForSelector("#hover-card:not([hidden])");
  return spot;
}

async function openRace(id) {
  const spot = await pointAt(id);
  await page.mouse.click(spot.x, spot.y);
  await page.waitForSelector(`#race-list section.race[data-race="${id}"]`, { state: "visible" });
}

function nothingLeftThisPc() {
  assert.deepEqual(external, [], "the page asked for something outside this machine");
}

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  // A data folder of the tests' own: the map pack is COPIED (never linked), so deleting it touches nothing else.
  home = mkdtempSync(join(tmpdir(), "maats-races-"));
  cpSync(join(TEST_HOME, "packs"), join(home, "packs"), { recursive: true });
  tinyPacks(join(home, "packs"), "satellite-z10:satellite:10", "terrain-z7:terrain:7");
  port = await freePort();
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  heard = makeListener();
  await openTokyoPage(VIEWPORT);
  // The engine itself answers the races.
  assert.ok("races" in heard.lastStatus.layers, "the engine does not answer the races: /api/state has no \"races\" layer");
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  if (home) rmSync(home, { recursive: true, force: true });
});

// ---------------------------------------------------------------- 1. the switch

test("a: Races is a seventh switch directly under Markets, key R, off at the start; nothing is asked for", async () => {
  const order = await page.$$eval("#toolbar-left .tool", (all) => all.map((one) => one.dataset.layer));
  assert.deepEqual(order, ["ships", "planes", "cameras", "weather", "news", "markets", "races", "hazards", "advisories", "ports",
    "airports"]);
  assert.equal(await attr(BUTTON, "aria-pressed"), "false");
  assert.equal(await text(`${BUTTON} .tool-value`), "", "an off switch says nothing under its name");
  assert.equal(await text(`${BUTTON} .tool-label`), "Races");
  assert.equal(await attr(BUTTON, "data-keys"), "R");
  assert.equal(await attr(BUTTON, "aria-keyshortcuts"), "R");
  assert.equal(await attr(BUTTON, "data-tip"), "Show or hide motor races around the world: F1, GT, NASCAR, rally and more");
  assert.equal(await page.locator("#i-races").count(), 1);
  // Seven switches that look alike, and Races right under Markets.
  const boxes = await page.$$eval("#toolbar-left .tool", (all) => all.map((tool) => {
    const box = tool.getBoundingClientRect();
    return [Math.round(box.width), Math.round(box.height), Math.round(box.top), Math.round(box.bottom)];
  }));
  assert.ok(boxes.every((box) => box[0] === boxes[0][0] && box[1] === boxes[0][1]), `the switches differ: ${JSON.stringify(boxes)}`);
  assert.ok(Math.abs(boxes[6][2] - boxes[5][3]) <= 1, "Races is not directly under Markets");
  // At 768 pixels high the whole switch is in sight without scrolling the toolbar.
  const bar = await page.locator("#toolbar-left").boundingBox();
  assert.ok(boxes[6][3] <= bar.y + bar.height, `the Races switch ends at ${boxes[6][3]}, the toolbar at ${bar.y + bar.height}`);
  // (The start card names no layer and no key any more: it says the map is empty and offers four buttons.)
  assert.equal(await text("#start-words"), "Nothing is on the map yet.");
  // One light in the bottom strip, off, saying what the times are.
  assert.equal(await attr('#sources li[data-source="races"]', "data-state"), "off");
  assert.match(await attr('#sources li[data-source="races"]', "data-tip"),
    /not in use while Races is off\. Race times are published schedules\. Standings show only where a series' timing may be shown\./);
  await sleep(500);
  assert.equal(heard.asked.races, 0, "the races were asked for before the layer was switched on");
  assert.deepEqual(await spots(), []);
  assert.equal(await page.evaluate(() => window.__maats.races.note()), null);
  assert.ok(await page.isHidden("#races-note"));
  await save("a-off");
  nothingLeftThisPc();
});

test("b: R brings eight markers for nine races; the two series of one track share one, tagged together", async () => {
  await page.keyboard.press("r");
  await until(async () => (await spots()).length === 8, "the eight markers did not come");
  assert.deepEqual(heard.asked.layers.at(-1), { races: true });
  assert.equal(await attr(BUTTON, "aria-pressed"), "true");
  await until(async () => (await text(`${BUTTON} .tool-value`)) === "1 now", "the switch never said 1 now");
  assert.equal((await page.evaluate(() => window.__maats.races.races())).length, 9);
  const all = await spots();
  const joined = all.find((spot) => spot.ids.length === 2);
  assert.deepEqual(joined.ids, [R("now-gp"), R("now-f2")]);
  assert.equal(joined.tag, "F1 · F2");
  assert.equal(joined.label, "F1 · F2 · NOW");
  assert.equal(joined.state, "now");
  const tags = Object.fromEntries(all.map((spot) => [spot.ids[0].split(":")[2], spot.tag]));
  assert.deepEqual(tags, {
    "now-gp": "F1 · F2", "weekend-gt": "GT3", "weekend-imsa": "IMSA", "upcoming-nascar": "NASCAR", "upcoming-wrc": "WRC",
    "done-fe": "FE", "upcoming-cancel": "WEC", dateline: "MotoGP",
  });
  // The marker near the 180 degree line stands where it is, not on the far side of the world.
  assert.ok(Math.abs((await spotOf(R("dateline"))).lon - 179.9) < 1e-6);
  // The light: answering, never "live".
  await until(async () => (await attr('#sources li[data-source="races"]', "data-state")) === "live", "the races light is not lit");
  assert.equal(await text('#sources li[data-source="races"] .source-state'), "answering");
  assert.ok(await page.isHidden("#start-hint"));
  assert.ok(await page.isHidden("#races-note"));
  await save("b-world");
  nothingLeftThisPc();
});

test("c: each state looks its own: faded upcoming, bright weekend, green pulse now, ticked and faded done", async () => {
  const look = async (id) => {
    const spot = await spotOf(id);
    return [spot.state, spot.opacity, spot.ring, spot.tick];
  };
  assert.deepEqual(await look(R("now-gp")), ["now", 1, "pulse", false]);
  assert.deepEqual(await look(R("weekend-gt")), ["weekend", 1, "still", false]);
  assert.deepEqual(await look(R("upcoming-nascar")), ["upcoming", 0.55, "none", false]);
  assert.deepEqual(await look(R("done-fe")), ["done", 0.45, "none", true]);
  assert.deepEqual(await look(R("upcoming-cancel")), ["upcoming", 0.55, "none", false]);
  // The green ring moves: one marker's, and the pixels round it change from one moment to the next.
  assert.equal(await page.evaluate(() => window.__maats.races.moving()), 1);
  assert.equal(await page.evaluate(() => window.__maats.races.stillGreen()), 0);
  const gp = await spotOf(R("now-gp"));
  await goTo(gp.lon, gp.lat, 5);
  const at = await spotOf(R("now-gp"));
  const clip = { x: at.x - 40, y: at.y - 40, width: 80, height: 80 };
  const first = await page.screenshot({ clip });
  await sleep(700);
  const second = await page.screenshot({ clip });
  assert.ok(!first.equals(second), "the green ring did not move");
  await save("c-now-close");
  // A bright weekend marker and a faded upcoming one, close in.
  const gt = await spotOf(R("weekend-gt"));
  await goTo(gt.lon, gt.lat, 5);
  await save("c-weekend-close");
  nothingLeftThisPc();
});

test("d: the hover card says the tag, the name and the state in Tokyo time; a shared marker one line per series", async () => {
  await pointAt(R("weekend-gt"));
  const gtFirst = (await raceOf(R("weekend-gt"))).sessions[0].start;
  assert.match(await text("#hover-card"), /Test GT Weekend/);
  assert.match(await text("#hover-card"), /GT3, Prova Circuit, Testland/);
  assert.match(await text("#hover-card"), new RegExp(`Next: Practice, ${tokyoDay(gtFirst)} ${tokyoTime(gtFirst)}`));
  assert.match(await text("#hover-card"), /Click for the race$/);
  await save("d-hover-gt");
  await pointAt(R("now-gp"));
  const card = await text("#hover-card");
  assert.match(card, /Test Grand Prix One/);
  const gpRace = (await raceOf(R("now-gp"))).sessions.at(-1);
  assert.equal(gpRace.name, "Race");
  assert.match(card, new RegExp(`Scheduled now: Race, started ${tokyoTime(gpRace.start)}`));
  assert.match(card, /F2 ?Test Feature Race One\. Next: Feature race/);
  assert.match(card, /Click for these races$/);
  assert.doesNotMatch(card, /live/i);
  await save("d-hover-joined");
  await pointAt(R("done-fe"));
  assert.match(await text("#hover-card"), new RegExp(`Finished ${tokyoDay((await raceOf(R("done-fe"))).end)}`));
  await pointAt(R("upcoming-nascar"));
  // (A typed event counts from 12 hours before its first day in UTC: 8 to 10 days, by the hour and the zone.)
  assert.match(await text("#hover-card"), /In (8|9|10) days, /);
  await page.mouse.move(5, 400);
  await page.waitForSelector("#hover-card", { state: "hidden" });
  nothingLeftThisPc();
});

test("e: a click opens the race form: sessions in Tokyo time with the zone named, the Watch button asks the engine", async () => {
  await page.evaluate(() => {
    window.__heard = [];
    for (const event of ["fleet:select", "camera:select", "news:select", "layers:set"]) {
      window.__maats.bus.on(event, (payload) => window.__heard.push([event, payload]));
    }
  });
  await openRace(R("weekend-gt"));
  // Its made-up track has an outline: the map flies to it (tests/window/tracks.test.mjs), then stays.
  await page.waitForFunction(() => window.__maats.tracks.shown()?.state === "found");
  await page.waitForFunction(() => !window.__maats.map.isMoving(), null, { timeout: 8000 });
  const before = await page.evaluate(() => window.__maats.map.getCenter().toArray());
  assert.equal(await attr("#details", "data-form"), "race");
  assert.ok(await page.isVisible("#race-form"));
  assert.ok(await page.isHidden("#camera-title"));
  assert.equal(await text("#race-title"), "Prova Circuit");
  assert.equal(await text("#race-kind"), "GT3, Testland");
  const section = `#race-list section.race[data-race="${R("weekend-gt")}"]`;
  assert.equal(await text(`${section} .race-series`), "GT3 GT World Challenge Europe");
  assert.equal(await text(`${section} .race-name`), "Test GT Weekend");
  assert.equal(await page.locator(`${section} .race-badge`).count(), 0);
  assert.equal(await text(`${section} .race-where`), "Prova Circuit, Testland");
  const rows = await page.$$eval(`${section} .race-sessions li`, (all) => all.map((li) =>
    [li.querySelector(".session-day").textContent, li.querySelector(".session-time").textContent,
      li.querySelector(".session-name").textContent, li.dataset.when]));
  const sessions = (await raceOf(R("weekend-gt"))).sessions;
  assert.deepEqual(sessions.map((one) => one.name), ["Practice", "Qualifying", "Race"]);
  assert.deepEqual(rows, sessions.map((one) => [tokyoDay(one.start), tokyoTime(one.start), one.name, "later"]));
  // Tokyo is nine hours ahead of UTC: the page did turn the times into the PC's own.
  assert.notEqual(rows[0][1], new Date(sessions[0].start * 1000).toISOString().slice(11, 16));
  assert.equal(await text(`${section} .race-zone`), "Times in your time zone (Asia/Tokyo)");
  // Its days (worked out from its session times) are the days of its first and last session in
  // Tokyo too, so that they agree with the rows ("Thu 3 to Fri 4 Dec"; a year only at New Year).
  const days = (await text(`${section} .race-days`)).replace(/ \d{4}/g, "");
  const firstDay = tokyoDay(sessions[0].start), lastDay = tokyoDay(sessions.at(-1).start);
  if (firstDay === lastDay) assert.equal(days, lastDay);
  else assert.ok(days.startsWith(firstDay.split(" ").slice(0, 2).join(" ")) && days.endsWith(` to ${lastDay}`), days);
  // (A real calendar's line adds "Last read 2 hours ago", a typed one "Checked 3 Dec 2026": src/raceslogic.test.ts.)
  assert.equal(await text(`${section} .race-source`), "Test races (made-up data)");
  // The Watch button: enabled on the race weekend, with the plain words under it.
  const watch = `${section} button[data-act="watch"]`;
  assert.equal(await text(watch), "Watch on YouTube");
  assert.equal(await page.isEnabled(watch), true);
  assert.equal(await text(`${section} .race-watch-note`),
    "Free stream on the series' YouTube channel (GT World). May be blocked in some countries. If nothing is live, the channel page opens.");
  await save("e-form-gt");
  await page.click(watch);
  await page.waitForSelector("#race-notice:not([hidden])");
  assert.equal(await text("#race-notice"), "Opened in your browser.");
  // Answered in the test (see the top). Only the race's id went out, never an address.
  assert.deepEqual(heard.asked.open, [{ race: R("weekend-gt") }]);
  // Nothing was tracked, let go or switched, and the map stayed where the outline's flight left it.
  assert.deepEqual(await page.evaluate(() => window.__heard), []);
  assert.deepEqual(await page.evaluate(() => window.__maats.map.getCenter().toArray()), before);
  // Esc closes the form at the camera's step.
  await page.keyboard.press("Escape");
  await page.waitForSelector("#race-form", { state: "hidden" });
  assert.equal(await page.evaluate(() => window.__maats.bus.latest("race:select")), null);
  nothingLeftThisPc();
});

test("f: the shared marker lists the series scheduled now first; IMSA names the country it is blocked in", async () => {
  await openRace(R("now-gp"));
  const ids = await page.$$eval("#race-list section.race", (all) => all.map((one) => one.dataset.race));
  assert.deepEqual(ids, [R("now-gp"), R("now-f2")]);
  const gp = `#race-list section.race[data-race="${R("now-gp")}"]`;
  assert.equal(await attr(gp, "data-state"), "now");
  const gpRace = (await raceOf(R("now-gp"))).sessions.at(-1);
  assert.match(await text(`${gp} .race-when`), new RegExp(`^Scheduled now: Race, started ${tokyoTime(gpRace.start)}$`));
  const when = await page.$$eval(`${gp} .race-sessions li`, (all) => all.map((li) => li.dataset.when));
  assert.deepEqual(when, ["past", "past", "past", "past", "now"]);
  assert.equal(await text(`${gp} .race-sessions li[data-when="now"] .session-now`), "now");
  // F1 has no free stream: no button.
  assert.equal(await page.locator(`${gp} button[data-act="watch"]`).count(), 0);
  await save("f-form-joined");

  await openRace(R("weekend-imsa"));
  const imsa = `#race-list section.race[data-race="${R("weekend-imsa")}"]`;
  assert.match(await text(`${imsa} .race-watch-note`), /May be blocked in some countries \(here: USA\)\./);
  assert.equal(await text(`${imsa} .race-source`), "Test races (made-up data)");
  // A typed row with its race's start shows that one session.
  assert.deepEqual(await page.$$eval(`${imsa} .race-sessions li .session-name`, (all) => all.map((one) => one.textContent)), ["Race"]);
  await page.click(`${imsa} button[data-act="watch"]`);
  await until(() => heard.asked.open.length === 2, "the IMSA stream was not asked for");
  assert.deepEqual(heard.asked.open.at(-1), { race: R("weekend-imsa") });
  nothingLeftThisPc();
});

test("g: no Watch button for NASCAR; the finished E-Prix's practice button is greyed out; cancelled, provisional and rally say so", async () => {
  await openRace(R("upcoming-nascar"));
  const nascar = `#race-list section.race[data-race="${R("upcoming-nascar")}"]`;
  assert.equal(await page.locator(`${nascar} button[data-act="watch"]`).count(), 0);
  assert.equal(await text(`${nascar} .race-notimes`), "Session times are not known to Planeteer - MAATS: see the series' own site.");
  assert.equal(await page.locator(`${nascar} .race-zone`).count(), 0);

  await openRace(R("done-fe"));
  const fe = `#race-list section.race[data-race="${R("done-fe")}"]`;
  const button = `${fe} button[data-act="watch"]`;
  assert.equal(await text(button), "Watch practice on YouTube");
  assert.equal(await page.isDisabled(button), true);
  assert.equal(await text(`${fe} .race-wait`), "The button works on the race weekend");
  assert.match(await text(`${fe} .race-watch-note`), /^Free practice stream on the series' YouTube channel \(Formula E\)\./);
  await save("g-form-done");
  const opens = heard.asked.open.length;
  await page.click(button, { force: true });
  await sleep(300);
  assert.equal(heard.asked.open.length, opens, "a greyed-out button asked for a stream");

  await openRace(R("upcoming-cancel"));
  const wec = `#race-list section.race[data-race="${R("upcoming-cancel")}"]`;
  assert.equal(await text(`${wec} .race-badge`), "Cancelled");
  assert.equal(await page.locator(`${wec} .race-name s`).count(), 1);

  await openRace(R("dateline"));
  assert.equal(await text(`#race-list section.race[data-race="${R("dateline")}"] .race-badge`), "Provisional");

  await openRace(R("upcoming-wrc"));
  assert.equal(await text(`#race-list section.race[data-race="${R("upcoming-wrc")}"] .race-rally`),
    "A rally: the stages are spread over the roads around this town.");
  await page.click("#race-close");
  await page.waitForSelector("#race-form", { state: "hidden" });
  nothingLeftThisPc();
});

test("h: the credits panel has a Races group after Markets with the Test data line", async () => {
  await page.click("#credits-button");
  await page.waitForSelector('#credits-panel[data-open="true"]', { state: "visible" });
  await slidesSettled(page);
  const groups = await page.$$eval("#credits-list section.credits-group", (all) => all.map((one) => one.dataset.group));
  assert.ok(groups.includes("races"), `no races group: ${groups}`);
  assert.equal(await text('#credits-list section[data-group="races"] h3'), "Races");
  assert.equal(await text('#credits-list section[data-group="races"] li'), "Test data: made up by Planeteer - MAATS, from nobody.");
  await save("h-credits", page.locator("#credits-panel"));
  await page.keyboard.press("Escape");
  await page.waitForSelector("#credits-panel", { state: "hidden" });
  nothingLeftThisPc();
});

test("i: with no race in the 30 days a note over the map names the next one; with them back it goes", async () => {
  await goTo(...WORLD.center, WORLD.zoom);
  // The engine's own test route: POST /api/test/races {"empty": true}.
  await emptyRaces(true);
  await until(async () => (await spots()).length === 0, "the markers did not go");
  await page.waitForSelector("#races-note:not([hidden])");
  const note = await text("#races-note");
  const next = await page.evaluate(() => window.__maats.bus.latest("races").next);
  assert.equal(next.name, "Test Season Opener");
  assert.ok(Math.abs(next.start - (T0 + 45 * DAY)) < 2 * HOUR, "the next race is not 45 days ahead");
  // It has session times, so the engine sends no `first_day` and the note names the day of its
  // first session in the PC's own zone (Tokyo). (A typed event's given day: src/raceslogic.test.ts.)
  assert.equal(next.first_day, null);
  assert.equal(note, `No race in the next 30 days. Next: Test Season Opener (F1), ${tokyoDay(next.start)}`);
  assert.equal(await page.evaluate(() => window.__maats.races.note()), note);
  assert.equal(await text(`${BUTTON} .tool-value`), "0");
  await save("i-note");
  await emptyRaces(false);
  await until(async () => (await spots()).length === 8, "the markers did not come back");
  assert.ok(await page.isHidden("#races-note"));
  nothingLeftThisPc();
});

test("j: switched off, the markers, the form and the note go at once", async () => {
  await openRace(R("weekend-gt"));
  await racesOff();
  assert.deepEqual(await spots(), []);
  await page.waitForSelector("#race-form", { state: "hidden" });
  assert.equal(await page.evaluate(() => window.__maats.bus.latest("race:select")), null);
  assert.ok(await page.isHidden("#races-note"));
  assert.equal(await text(`${BUTTON} .tool-value`), "", "an off switch says nothing under its name");
  // A message still on its way is dropped (the engine's last one with races, sent once more).
  assert.ok(heard.lastRaces, "no races message was heard from the engine");
  heard.send({ ...JSON.parse(heard.lastRaces), rev: 99 });
  await sleep(300);
  assert.deepEqual(await spots(), []);
  await goTo(...WORLD.center, WORLD.zoom);
  await save("j-off");
  nothingLeftThisPc();
  assert.deepEqual(errors.filter((error) => !/Failed to load resource/.test(error)), []);
});

test("k: with reduced motion the green ring stands still, doubled", async () => {
  await context.close();
  await openTokyoPage(VIEWPORT, "reduce");
  await racesOn();
  await until(async () => (await spots()).length === 8, "the markers did not come");
  assert.equal(await page.evaluate(() => window.__maats.races.moving()), 0);
  assert.equal(await page.evaluate(() => window.__maats.races.stillGreen()), 1);
  const gp = await spotOf(R("now-gp"));
  await goTo(gp.lon, gp.lat, 5);
  const at = await spotOf(R("now-gp"));
  const clip = { x: at.x - 40, y: at.y - 40, width: 80, height: 80 };
  const first = await page.screenshot({ clip });
  await sleep(700);
  const second = await page.screenshot({ clip });
  assert.ok(first.equals(second), "something moved with reduced motion");
  await save("k-still");
  nothingLeftThisPc();
});

test("l: every map look at 1920x1080 and 1366x768, and the form in a 1000 px window", async () => {
  for (const viewport of [{ width: 1920, height: 1080 }, { width: 1366, height: 768 }]) {
    await context.close();
    await openTokyoPage(viewport);
    await racesOn();
    await until(async () => (await spots()).length === 8, "the markers did not come");
    for (const style of STYLES) {
      await page.keyboard.press(LOOK_KEYS[style]);
      await page.waitForFunction((style) =>
        document.querySelector(`#toolbar-right [data-style="${style}"]`)?.getAttribute("aria-pressed") === "true", style);
      const gp = await spotOf(R("now-gp"));
      await goTo(gp.lon + 2, gp.lat - 4, 4);
      await save(`l-${style}-${viewport.width}x${viewport.height}`);
    }
    await page.keyboard.press("1");
  }
  // A narrow window: the form fits its panel and nothing in it runs out sideways.
  await context.close();
  await openTokyoPage({ width: 1000, height: 768 });
  await racesOn();
  await until(async () => (await spots()).length === 8, "the markers did not come");
  await openRace(R("now-gp"));
  const overflow = await page.evaluate(() => {
    const list = document.getElementById("race-form");
    return { scroll: list.scrollWidth, client: list.clientWidth, page: document.documentElement.scrollWidth, width: innerWidth };
  });
  assert.ok(overflow.scroll <= overflow.client + 1, `the race form runs out sideways: ${JSON.stringify(overflow)}`);
  assert.ok(overflow.page <= overflow.width, `the page scrolls sideways: ${JSON.stringify(overflow)}`);
  const bar = await page.locator("#toolbar-left").boundingBox();
  const races = await page.locator(BUTTON).boundingBox();
  assert.ok(races.y + races.height <= bar.y + bar.height, "the Races switch is out of sight at 1000x768");
  await save("l-form-1000x768");
  nothingLeftThisPc();
});
