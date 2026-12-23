// News on the map (docs/ARCHITECTURE.md, "News on the map: what shows when,
// topics, read pins"): the real page in headless Edge against the real
// engine with the made-up news (--source fake) and its made-up crowd of pins
// (POST /api/test/news {"crowd": n}). Nothing is staged: what the page shows
// is what the engine said.
//
//   - zoomed out only the most breaking pins show, never touching; zooming
//     in reveals more; nothing pops while the map sits still;
//   - topics are tick boxes that filter the list AND the map, remembered
//     after a reload, the same in the Settings panel;
//   - "Show on map" while a ship is tracked: the camera lets go, the map
//     flies there and marks the spot, and "Center on" brings the ship back;
//   - an item opened and closed is read: its circle stops pulsing, also
//     after a reload, also with reduced motion, on every look;
//   - what it costs in frames.
//
// A data folder of its own (a COPY of the test map pack, deleted
// afterwards), so that the settings.json and news-read.json it makes land
// nowhere else. Every headline is made up. Screenshots go to
// tests/artifacts/newsmap/.
//
//   cd window && npm run test:window

import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  frameTimes, freePort, launchBrowser, mapSettled, openPage, pictureFacts, shot, sleep, startTestEngine, stopEngine,
  TEST_HOME, tinyPacks,
} from "./harness.mjs";

const FOLDER = "newsmap";
const VIEWPORT = { width: 1366, height: 768 };
const WORLD = { center: [10, 25], zoom: 1.6 };
const CROWD = 150;

const P = (n) => `n:fake-press:0000000000a${n}`;
const A = (n) => `n:fake-alerts:0000000000b${n}`;
const C = (n) => `n:fake-chokepoints:0000000000c${n}`;
const PILOT = "s:200000003";
/** A ring at full size is 42 px across: kept circles stand at least this far apart further out than zoom 6. */
const SPACING = 44;

let home, port, origin, engine, browser, page, external, errors;

const save = (name, locator) => shot(page, FOLDER, name, locator);
const text = async (selector, on = page) => (await on.textContent(selector)).replace(/\s+/g, " ").trim();
const attr = (selector, name, on = page) => on.getAttribute(selector, name);
const spots = (on = page) => on.evaluate(() => window.__maats.news.spots());
const detail = (on = page) => on.evaluate(() => window.__maats.news.detail());
const moving = (on = page) => on.evaluate(() => window.__maats.news.moving());
const pins = (on = page) => on.evaluate(() => window.__maats.news.pins());
const tracked = () => page.evaluate(() => ({ id: window.__maats.fleet.selectedId, following: window.__maats.fleet.following }));
const view = () => page.evaluate(() => {
  const { map } = window.__maats;
  return { lon: map.getCenter().lng, lat: map.getCenter().lat, zoom: map.getZoom() };
});

/** Waits for something, and gives up after `ms`. */
async function until(happened, complaint, ms = 10000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, complaint);
    await sleep(50);
  }
}

/** The engine, asked the way the page asks it (signed in with the test cookie). */
async function engineAsk(method, path, body) {
  const reply = await fetch(`${origin}${path.slice(1)}`, {
    method, headers: { Cookie: "maats=test", "Content-Type": "application/json", Origin: origin.slice(0, -1) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  assert.ok(reply.ok, `${method} ${path} answered ${reply.status}`);
  return reply.status === 204 ? null : reply.json();
}

/** Jumps the map and waits until it is drawn and the pins have been chosen for the new view. */
async function goTo(on, lon, lat, zoom) {
  await on.evaluate(([lon, lat, zoom]) => window.__maats.map.jumpTo({ center: [lon, lat], zoom, bearing: 0, pitch: 0 }),
    [lon, lat, zoom]);
  await mapSettled(on);
}

/** The circles drawn inside the map's own rectangle. */
async function inSight(on = page) {
  return on.evaluate(() => {
    const box = window.__maats.map.getContainer().getBoundingClientRect();
    return window.__maats.news.spots().filter((spot) => spot.x >= box.left && spot.x <= box.right
      && spot.y >= box.top && spot.y <= box.bottom);
  });
}

/** Pairs of circles in sight whose moving rings would touch (closer than a ring's full width). */
function touching(drawn) {
  let pairs = 0;
  for (let i = 0; i < drawn.length; i++) {
    for (let j = i + 1; j < drawn.length; j++) {
      if (Math.hypot(drawn[i].x - drawn[j].x, drawn[i].y - drawn[j].y) < 42) pairs++;
    }
  }
  return pairs;
}

async function layersOn(...layers) {
  for (const layer of layers) {
    const button = `#toolbar-left [data-layer="${layer}"]`;
    if ((await attr(button, "aria-pressed")) !== "true") await page.click(button);
  }
  await page.waitForFunction((layers) => layers.every((layer) =>
    document.querySelector(`#toolbar-left [data-layer="${layer}"]`).getAttribute("aria-pressed") === "true"), layers);
}

async function layersOff(...layers) {
  for (const layer of layers) {
    const button = `#toolbar-left [data-layer="${layer}"]`;
    if ((await attr(button, "aria-pressed")) === "true") await page.click(button);
  }
}

/** Opens an item from the list and waits until its view is in front. */
async function openItem(id) {
  await page.click(`#newspanel-list .news-row[data-news="${id}"]`);
  await page.waitForSelector(`#newspanel-item[data-news="${id}"]`, { state: "visible" });
}

/** Back to the list. */
async function backToList() {
  await page.click("#newsitem-back");
  await page.waitForSelector("#newspanel-item", { state: "hidden" });
}

/** The News tab in front with its list. */
async function newsInFront() {
  if ((await attr("#details", "data-tab")) !== "news" || await page.isHidden("#details")) {
    if (await page.isVisible("#dock-handle")) await page.click("#dock-handle");
    else await page.click("#tab-news");
  }
  await page.waitForSelector("#newspanel-list .news-row", { state: "visible" });
}

function nothingLeftThisPc() {
  assert.deepEqual(external, [], "the page asked for something outside this machine");
}

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  // A data folder of the tests' own: the map pack is COPIED (never linked), so deleting it touches nothing else.
  home = mkdtempSync(join(tmpdir(), "maats-newsmap-"));
  cpSync(join(TEST_HOME, "packs"), join(home, "packs"), { recursive: true });
  // The made-up satellite and terrain maps (tests/helpers/tinypacks.py): a dark photo ground and a light one.
  tinyPacks(join(home, "packs"), "satellite-z10:satellite:10", "terrain-z7:terrain:7");
  port = await freePort();
  origin = `http://127.0.0.1:${port}/`;
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  ({ page, external, errors } = await openPage(browser, port, VIEWPORT));
  await goTo(page, ...WORLD.center, WORLD.zoom);
  errors.length = 0;
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  if (home) rmSync(home, { recursive: true, force: true });
});

// ---------------------------------------------------------------- 1. what shows at which zoom

test("a: zoomed out only the most breaking pins show, never touching; nothing pops while the map sits still", async () => {
  await page.keyboard.press("n");
  await page.waitForSelector("#newspanel-list .news-row");
  // The made-up news alone: seven circles, all of them show at world view (fewer than the budget).
  await until(async () => (await spots()).length === 7, "the seven made-up circles are not on the map");
  await save("a-seven");
  const ids = await engineAsk("POST", "/api/test/news", { crowd: CROWD });
  assert.equal(ids.ids.length, CROWD);
  await until(async () => (await pins()).length === CROWD + 7, "the crowd did not reach the map", 12000);
  await mapSettled(page);

  const world = await detail();
  assert.equal(world.budget, 10);
  assert.ok(world.thinned > 100, `only ${world.thinned} pins were thinned at world view`);
  const drawn = await inSight();
  assert.ok(drawn.length >= 6 && drawn.length <= 10, `${drawn.length} circles at world view`);
  // The most breaking: the severe ones (there are more severe pins than room).
  assert.ok(drawn.every((spot) => spot.severity === 3), `a milder circle showed at world view: ${drawn.map((s) => s.severity)}`);
  assert.equal(touching(drawn), 0, "two rings touch at world view");
  await save("a-world-crowd");

  // The map sits still: the same circles, again and again.
  const first = JSON.stringify((await spots()).map((spot) => spot.ids));
  for (let i = 0; i < 5; i++) {
    await sleep(400);
    assert.equal(JSON.stringify((await spots()).map((spot) => spot.ids)), first, "a pin popped while the map sat still");
  }
  nothingLeftThisPc();
});

test("b: zooming in reveals more; from zoom 6 every pin shows", async () => {
  const world = await spots();
  const shown = new Set(world.flatMap((spot) => spot.ids));
  // A crowd pin left out at world view...
  const hiddenPin = (await pins()).find((pin) => pin[0].startsWith("n:fake-press:0000000c") && !shown.has(pin[0])
    && Math.abs(pin[1]) < 60);
  assert.ok(hiddenPin, "every pin showed at world view");
  // ... comes when the map zooms in on it.
  const seen = [];
  for (const zoom of [2.6, 3.6, 4.6, 6]) {
    await goTo(page, hiddenPin[2], hiddenPin[1], zoom);
    const facts = await detail();
    const drawn = await inSight();
    seen.push({ zoom, budget: facts.budget, inView: facts.inView, shown: facts.shown, thinned: facts.thinned,
      circles: drawn.length, touching: touching(drawn) });
    if (zoom < 6) {
      assert.ok(drawn.length <= facts.budget, `${drawn.length} circles at zoom ${zoom} (budget ${facts.budget})`);
      assert.equal(touching(drawn), 0, `two rings touch at zoom ${zoom}`);
    }
  }
  console.log("level of detail, 1366 by 768, around one crowd pin:", JSON.stringify(seen));
  assert.ok((await spots()).some((spot) => spot.ids.includes(hiddenPin[0])), "the pin did not come when zoomed in");
  const full = await detail();
  assert.ok(full.budget === Infinity || full.budget === null, "from zoom 6 there is no budget");
  assert.equal(full.thinned, 0);
  // Further in, a larger share of the pins in view shows; from zoom 6 none is thinned.
  assert.ok(seen[0].thinned > 0 && seen.at(-1).thinned === 0);
  await save("b-zoom-6");
  await goTo(page, ...WORLD.center, WORLD.zoom);
});

test("c: measured at 1366 by 768 and 1920 by 1080: circles at world view and further in, and rings that would touch", async () => {
  const lines = [];
  for (const viewport of [VIEWPORT, { width: 1920, height: 1080 }]) {
    const other = viewport === VIEWPORT ? page : (await openPage(browser, port, viewport)).page;
    if (other !== page) {
      await other.waitForFunction(() => window.__maats.news.pins().length > 100, null, { timeout: 15000 });
      // The other window opens with the panel shut: the same map, a wider view.
    }
    const facts = [];
    for (const [lon, lat, zoom] of [[10, 25, other === page ? 1.6 : 2.1], [20, 20, 3], [20, 20, 4], [20, 20, 5], [20, 20, 6]]) {
      await goTo(other, lon, lat, zoom);
      const drawn = await inSight(other);
      const all = await other.evaluate(() => window.__maats.news.pins().length);
      facts.push(`zoom ${zoom}: ${drawn.length} circles of ${all} pins, ${touching(drawn)} touching`);
      if (zoom < 6) assert.equal(touching(drawn), 0, `rings touch at ${viewport.width} by ${viewport.height}, zoom ${zoom}`);
    }
    await shot(other, FOLDER, `c-${viewport.width}`);
    lines.push(`${viewport.width} by ${viewport.height}: ${facts.join("; ")}`);
    if (other !== page) await other.context().close();
  }
  console.log(`news on the map, with ${CROWD} made-up crowd pins and the 7 of the made-up news:\n  ${lines.join("\n  ")}`);
  await goTo(page, ...WORLD.center, WORLD.zoom);
});

// ---------------------------------------------------------------- 2. topics

test("d: topics are tick boxes, all ticked at first; they filter the list AND the map", async () => {
  await newsInFront();
  assert.equal(await text("#newspanel-topics-open"), "Topics: all");
  await page.click("#newspanel-topics-open");
  const boxes = await page.$$eval("#newspanel-filters input[data-tag]", (all) => all.map((box) => [box.dataset.tag, box.checked]));
  assert.equal(boxes.length, 12);
  assert.ok(boxes.every(([, on]) => on));
  const tagsOf = new Map((await pins()).map((pin) => [pin[0], pin[6]]));

  // None: nothing in the list, nothing on the map (the sinking markers included).
  await page.click('#newspanel-filters [data-topics="none"]');
  await until(async () => (await spots()).length === 0, "circles stayed with no topic ticked");
  assert.equal(await page.evaluate(() => window.__maats.news.sinkings().length), 0);
  assert.equal(await page.locator("#newspanel-list .news-row").count(), 0);
  // Strikes alone: only items tagged strike, in the list and on the map.
  await page.check('#newspanel-filters input[data-tag="strike"]');
  await until(async () => (await spots()).length > 0, "no strike on the map");
  const strikes = await spots();
  assert.ok(strikes.every((spot) => spot.ids.every((id) => tagsOf.get(id).includes("strike"))), "a circle of another topic");
  const rows = await page.$$eval("#newspanel-list .news-row .news-tags", (all) => all.map((tags) => tags.textContent));
  assert.ok(rows.length > 0 && rows.every((words) => /Strike/i.test(words)));
  await save("d-strikes-only");
  // Conflict and security (wars) too: more on the map.
  await page.check('#newspanel-filters input[data-tag="security"]');
  await until(async () => (await spots()).some((spot) => spot.ids.some((id) => tagsOf.get(id).includes("security"))),
    "ticking Conflict and security added nothing");
  assert.equal(await text("#newspanel-topics-words"), "Topics: 2 of 12");
  await page.click('#newspanel-filters [data-topics="all"]');
  await until(async () => (await page.evaluate(() => window.__maats.news.sinkings().length)) === 4, "the sinking markers did not come back");
  nothingLeftThisPc();
});

test("e: the topics are remembered after a reload, and the Settings panel shows the same", async () => {
  await page.uncheck('#newspanel-filters input[data-tag="oil"]');
  await page.uncheck('#newspanel-filters input[data-tag="trade"]');
  assert.equal(await text("#newspanel-topics-words"), "Topics: 10 of 12");
  // Saved half a second after the last tick.
  await until(async () => JSON.stringify((await engineAsk("GET", "/api/state")).settings.news_topics_off) === '["oil","trade"]',
    "the topics were not saved");
  assert.deepEqual(JSON.parse(readFileSync(join(home, "settings.json"), "utf8")).news_topics_off, ["oil", "trade"]);
  await page.reload();
  await page.evaluate(() => window.__maats.ready);
  await newsInFront();
  assert.equal(await text("#newspanel-topics-words"), "Topics: 10 of 12");
  const listed = await page.$$eval("#newspanel-list .news-row", (all) => all.map((row) => row.dataset.news));
  assert.ok(!listed.includes(P(2)) && !listed.includes(P(5)), "a trade or oil headline is listed");
  // The Settings panel's News tab: the same state, apart from the sources.
  await page.keyboard.press(",");
  await page.click("#settings-tab-news");
  const inSettings = await page.$$eval("#settings-news-topics input[data-tag]", (all) =>
    all.filter((box) => !box.checked).map((box) => box.dataset.tag));
  assert.deepEqual(inSettings, ["oil", "trade"]);
  const order = await page.$$eval("#settings-news h3", (all) => all.map((head) => head.textContent));
  assert.ok(order.indexOf("Topics shown in the list and on the map") < order.indexOf("Sources"));
  await save("e-settings-topics", page.locator("#settings-panel"));
  // A tick there is the same setting: the News tab follows.
  await page.check('#settings-news-topics input[data-tag="oil"]');
  await until(async () => (await text("#newspanel-topics-words")) === "Topics: 11 of 12", "the News tab did not follow");
  await page.click('#settings-news-topics [data-topics="all"]');
  await page.click("#settings-close");
  await until(async () => JSON.stringify((await engineAsk("GET", "/api/state")).settings.news_topics_off) === "[]",
    "all ticked was not saved");
});

// ---------------------------------------------------------------- 3. "Show on map"

test("f: Show on map while a ship is tracked: the camera lets go, the map flies there, Center brings the ship back", async () => {
  await layersOn("ships");
  await page.waitForFunction(() => window.__maats.fleet.size().ships > 2000, null, { timeout: 20000 });
  await page.evaluate((id) => {
    const { map, fleet, bus } = window.__maats;
    map.jumpTo({ center: fleet.positionOf(id), zoom: 9, bearing: 0, pitch: 0 });
    bus.emit("fleet:select", { id });
  }, PILOT);
  await page.waitForFunction((id) => window.__maats.fleet.selectedId === id && window.__maats.fleet.following, PILOT);
  await mapSettled(page);
  await page.click("#tab-news");
  await page.waitForSelector("#newspanel-list .news-row", { state: "visible" });
  // Every row with a position has the button beside it (not inside it); one without has none.
  assert.equal(await page.locator(`.news-locate[data-locate="${A(2)}"]`).count(), 1);
  assert.equal(await page.locator(`.news-locate[data-locate="${P(2)}"]`).count(), 0);
  assert.equal(await page.locator(".news-row .news-locate").count(), 0);
  assert.equal(await attr(`.news-locate[data-locate="${A(2)}"]`, "aria-label"),
    "Show on map: Earthquake of magnitude 6.4 east of Honshu");

  await page.click(`.news-locate[data-locate="${A(2)}"]`);
  // The camera lets go at once; the ship stays selected.
  await until(async () => !(await tracked()).following, "the camera did not let go");
  assert.equal((await tracked()).id, PILOT);
  await page.waitForFunction(() => {
    const { map } = window.__maats;
    return Math.abs(map.getCenter().lng - 142.4) < 0.05 && Math.abs(map.getCenter().lat - 38.3) < 0.05 && !map.isMoving();
  }, null, { timeout: 8000 });
  const there = await view();
  assert.ok(there.zoom >= 6 && there.zoom <= 8, `shown at zoom ${there.zoom}`);
  await until(async () => (await page.evaluate(() => window.__maats.news.marked()))?.until != null, "the spot is not marked");
  assert.equal((await page.evaluate(() => window.__maats.news.marked())).id, A(2));
  assert.ok((await spots()).some((spot) => spot.ids.includes(A(2))), "the item's circle is not drawn there");
  // The list stays where it was, and nothing else changed.
  assert.ok(await page.isVisible("#newspanel-listview"));
  await page.waitForSelector("#map-center", { state: "visible" });
  await mapSettled(page);
  await save("f-shown-on-map");
  // The marking goes after six seconds.
  await until(async () => (await page.evaluate(() => window.__maats.news.marked())) === null, "the marking stayed", 9000);

  // In the item view too: shown for an item with a position, not for one without.
  await openItem(P(2));
  assert.ok(await page.isHidden("#newsitem-locate"));
  await backToList();
  await openItem(A(1));
  assert.ok(await page.isVisible("#newsitem-locate"));
  assert.equal(await text("#newsitem-locate"), "Show on map");
  await page.click("#newsitem-locate");
  await page.waitForFunction(() => {
    const { map } = window.__maats;
    return Math.abs(map.getCenter().lng - 116) < 0.05 && Math.abs(map.getCenter().lat - 18.5) < 0.05 && !map.isMoving();
  }, null, { timeout: 8000 });
  await save("f-item-shown-on-map");
  await backToList();

  // Center (its tip "Center on NAME") brings the tracked ship back, at the zoom it had, and follows it again.
  assert.equal(await text("#map-center"), "Center");
  assert.match(await page.getAttribute("#map-center", "data-tip"), /^Center on /);
  await page.click("#map-center");
  await page.waitForFunction(() => window.__maats.fleet.following, null, { timeout: 8000 });
  await page.waitForFunction(() => !window.__maats.map.isMoving());
  const back = await page.evaluate((id) => {
    const { map, fleet } = window.__maats;
    const at = map.project(fleet.positionOf(id));
    const box = map.getContainer().getBoundingClientRect();
    return { dx: at.x - box.width / 2, dy: at.y - box.height / 2, zoom: map.getZoom() };
  }, PILOT);
  assert.ok(Math.hypot(back.dx, back.dy) < 40, `the ship is ${Math.round(Math.hypot(back.dx, back.dy))} px from the middle`);
  assert.ok(Math.abs(back.zoom - 9) < 0.05, `back at zoom ${back.zoom}`);
  await save("f-centred-again");
  await page.evaluate(() => window.__maats.bus.emit("fleet:select", null));
  await layersOff("ships");
  nothingLeftThisPc();
});

// ---------------------------------------------------------------- 4. read pins

test("g: an item opened and closed is read: its circle stops pulsing, and stays read after a reload", async () => {
  await newsInFront();
  await goTo(page, -6.5, 36.0, 6);
  const before = (await spots()).find((spot) => spot.ids.includes(A(3)));
  assert.equal(before.read, false);
  const movingBefore = await moving();
  const shotBefore = await save("g-unread");
  await openItem(A(3));
  // Still unread while its view is open.
  assert.equal((await spots()).find((spot) => spot.ids.includes(A(3))).read, false);
  await backToList();
  await until(async () => (await spots()).find((spot) => spot.ids.includes(A(3)))?.read === true, "the circle did not stop");
  // At most twenty rings move, all of them round unread circles.
  const unreadNow = (await spots()).filter((spot) => !spot.read).length;
  assert.equal(await moving(), Math.min(20, unreadNow));
  assert.ok(movingBefore === Math.min(20, unreadNow + 1));
  assert.equal(await attr(`.news-row[data-news="${A(3)}"]`, "data-read"), "true");
  assert.equal(await page.locator(`.news-row[data-news="${A(3)}"] .news-pin.is-read`).count(), 1);
  // The engine agrees in its next message, and keeps it in the data folder: ids, severities and times only.
  await until(async () => (await pins()).find((pin) => pin[0] === A(3))?.[7] === true, "the engine did not mark it", 9000);
  const kept = JSON.parse(readFileSync(join(home, "news-read.json"), "utf8"));
  assert.deepEqual(kept.read[A(3)].slice(0, 1), [1]);
  await mapSettled(page);
  const shotAfter = await save("g-read");
  assert.ok((await pictureFacts(page, shotBefore, shotAfter)).changed > 0, "nothing changed on the map");

  // Another way to close: Esc, and choosing another item.
  await openItem(A(2));
  await page.keyboard.press("Escape");
  await until(async () => (await pins()).find((pin) => pin[0] === A(2))?.[7] === true, "Esc did not make it read", 9000);

  // After a reload the engine says so.
  await page.reload();
  await page.evaluate(() => window.__maats.ready);
  await goTo(page, -6.5, 36.0, 6);
  await until(async () => (await spots()).find((spot) => spot.ids.includes(A(3)))?.read === true, "read was forgotten on reload");
  await save("g-read-after-reload");
  nothingLeftThisPc();
});

test("h: with reduced motion a read circle has no ring and an unread one keeps its still ring", async () => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await sleep(100);
  assert.equal(await moving(), 0);
  const drawn = await spots();
  const unread = drawn.filter((spot) => !spot.read).length;
  assert.ok(unread > 0 && drawn.some((spot) => spot.read));
  assert.equal(await page.evaluate(() => window.__maats.news.stillRings()), unread);
  const first = await save("h-reduced-motion", page.locator("#map"));
  await sleep(700);
  const later = await page.locator("#map").screenshot();
  // Nothing moves: the circles and the sinking markers stand still (the ships are off).
  assert.ok((await pictureFacts(page, first, later)).changed < 0.001, "something on the map still moves");
  await page.emulateMedia({ reducedMotion: "no-preference" });
});

test("i: a read circle stays visible on every look", async () => {
  await goTo(page, 116, 18.5, 6);
  const spot = (await spots()).find((one) => one.ids.includes(A(1)));
  assert.equal(spot.read, true);
  const facts = [];
  for (const [key, style] of [["1", "ops"], ["2", "satellite"], ["5", "terrain"]]) {
    await page.keyboard.press(key);
    await page.waitForFunction((style) => document.querySelector(`#toolbar-right [data-style="${style}"]`)
      .getAttribute("aria-pressed") === "true", style);
    await mapSettled(page);
    const at = (await spots()).find((one) => one.ids.includes(A(1)));
    const dot = await page.screenshot({ clip: { x: at.x - 9, y: at.y - 9, width: 18, height: 18 } });
    const beside = await page.screenshot({ clip: { x: at.x - 9 + 70, y: at.y - 9 + 70, width: 18, height: 18 } });
    const differs = (await pictureFacts(page, dot, beside)).changed;
    facts.push(`${style} ${(differs * 100).toFixed(0)} %`);
    assert.ok(differs > 0.2, `the read dot hardly shows on ${style}: ${differs}`);
    await save(`i-read-on-${style}`, page.locator("#map"));
  }
  console.log(`a read circle against the map beside it (share of pixels that differ): ${facts.join(", ")}`);
  await page.keyboard.press("1");
  await mapSettled(page);
});

// ---------------------------------------------------------------- what it costs

test("j: the cost in frames, with the fake ships and planes and the crowd", async () => {
  await goTo(page, ...WORLD.center, WORLD.zoom);
  await layersOn("ships", "planes");
  await page.waitForFunction(() => window.__maats.fleet.size().planes > 100, null, { timeout: 20000 });
  await sleep(1500);
  const withNews = await frameTimes(page, 4);
  const size = await page.evaluate(() => window.__maats.fleet.size());
  const circles = (await inSight()).length;
  console.log("  (what showed:", JSON.stringify(await detail()), ")");
  await layersOff("news");
  await until(async () => (await spots()).length === 0, "the circles did not go");
  await sleep(500);
  const without = await frameTimes(page, 4);
  await layersOn("news");
  const line = (name, f) => `${name}: median ${f.median.toFixed(1)} ms, 99th percentile ${f.p99.toFixed(1)} ms, `
    + `worst ${f.worst.toFixed(1)} ms over ${f.frames} frames`;
  console.log(`frames at world view with ${size.ships} ships, ${size.planes} planes, 1366 by 768:`);
  console.log(line("  without the news", without));
  console.log(line(`  with the news on (${CROWD + 7} pins held, ${circles} circles drawn)`, withNews));
  assert.ok(withNews.median <= without.median + 4,
    `the news costs frames: ${withNews.median.toFixed(1)} ms against ${without.median.toFixed(1)} ms`);
  await layersOff("ships", "planes");
});

// ---------------------------------------------------------------- found in review

test("k: the topics hide the alerts of the banner too: with none ticked, nothing is on the map", async () => {
  await goTo(page, ...WORLD.center, WORLD.zoom);
  const { ids } = await engineAsk("POST", "/api/test/news", { add: ["severe", "serious", "sinking-area"] });
  const [severe, serious, sinkingArea] = ids;
  await until(async () => page.evaluate((ids) => {
    const alerts = (window.__maats.bus.latest("news")?.alerts ?? []).map((alert) => alert[0]);
    return ids.every((id) => alerts.includes(id));
  }, ids), "the three arrivals are not in the banner");
  // At world view they show whatever the zoom limit (they are in the banner).
  await until(async () => {
    const drawn = (await spots()).flatMap((spot) => spot.ids);
    const sinks = (await page.evaluate(() => window.__maats.news.sinkings())).flatMap((spot) => spot.ids);
    return drawn.includes(severe) && drawn.includes(serious) && sinks.includes(sinkingArea);
  }, "the banner's alerts are not on the map");
  await newsInFront();
  if (await page.isHidden("#newspanel-filters")) await page.click("#newspanel-topics-open");
  await page.click('#newspanel-filters [data-topics="none"]');
  await until(async () => (await spots()).length === 0, "circles of the banner stayed with no topic ticked");
  assert.equal(await page.evaluate(() => window.__maats.news.sinkings().length), 0, "a sinking marker of the banner stayed");
  assert.equal(await page.locator("#newspanel-list .news-row").count(), 0);
  await save("k-none-with-alerts");
  // Port alone: the dock strike (strike, port) shows; the cyclone (weather) does not, banner or not.
  await page.check('#newspanel-filters input[data-tag="port"]');
  await until(async () => (await spots()).some((spot) => spot.ids.includes(serious)), "the port alert is not on the map");
  assert.ok(!(await spots()).some((spot) => spot.ids.includes(severe)), "the weather alert showed with only Port ticked");
  await page.click('#newspanel-filters [data-topics="all"]');
  await until(async () => (await spots()).some((spot) => spot.ids.includes(severe)), "the weather alert did not come back");
  nothingLeftThisPc();
});

test("l: zoomed out, a mild item opened and closed stays on the map as a read dot until the map moves", async () => {
  await goTo(page, ...WORLD.center, WORLD.zoom);
  await newsInFront();
  const shown = new Set((await spots()).flatMap((spot) => spot.ids));
  // A mild crowd pin left out at world view, in sight (so that choosing it does not move the map).
  const mild = await page.evaluate((shown) => {
    const { map, news } = window.__maats;
    const box = map.getContainer().getBoundingClientRect();
    return news.pins().find((pin) => {
      if (!pin[0].startsWith("n:fake-press:0000000c") || pin[3] !== 1 || shown.includes(pin[0])) return false;
      const at = map.project([pin[2], pin[1]]);
      return at.x > 60 && at.x < box.width - 60 && at.y > 60 && at.y < box.height - 60;
    })?.[0] ?? null;
  }, [...shown]);
  assert.ok(mild, "no mild crowd pin left out in sight");
  await openItem(mild);
  await until(async () => (await spots()).some((spot) => spot.ids.includes(mild)), "the open item is not drawn");
  const centre = await view();
  await backToList();
  await until(async () => (await spots()).find((spot) => spot.ids.includes(mild))?.read === true,
    "the item closed did not stay as a read dot");
  // Still there while the map sits still...
  await sleep(600);
  assert.equal((await spots()).find((spot) => spot.ids.includes(mild))?.read, true, "the read dot went while the map sat still");
  await save("l-closed-read-dot");
  // ... and takes its chance like any other once the map has moved.
  await goTo(page, centre.lon + 3, centre.lat, centre.zoom);
  await until(async () => !(await spots()).some((spot) => spot.ids.includes(mild)), "the mild item stayed after a move");
  await goTo(page, ...WORLD.center, WORLD.zoom);
  nothingLeftThisPc();
});

test("m: the block of the most serious has Show on map too; a read sinking row's sign is paler", async () => {
  await newsInFront();
  const lines = await page.$$eval("#newspanel-list .news-top .news-top-line", (all) => all.map((line) => ({
    row: line.querySelector(".news-top-row")?.dataset.top, find: line.querySelector(".news-top-locate")?.dataset.locate,
  })));
  assert.ok(lines.length > 0 && lines.every((line) => line.row && line.row === line.find), JSON.stringify(lines));
  const id = lines[0].find;
  await page.click(`.news-top-locate[data-locate="${id}"]`);
  await until(async () => (await page.evaluate(() => window.__maats.news.marked()))?.id === id, "the spot is not marked");
  // The list stays, nothing opened.
  assert.ok(await page.isVisible("#newspanel-listview"));
  await save("m-top-show-on-map");
  // A sinking row read: its sign is paler, as its marker loses its ring.
  const sinking = await page.$$eval('#newspanel-list .news-row[data-sinking="true"]', (all) =>
    all.find((row) => row.dataset.read === "false" && row.querySelector(".news-pin"))?.dataset.news ?? null);
  assert.ok(sinking, "no unread sinking row on the map");
  const opacity = () => page.$eval(`.news-row[data-news="${sinking}"] .news-pin`, (sign) => Number(getComputedStyle(sign).opacity));
  assert.equal(await opacity(), 1);
  await openItem(sinking);
  await backToList();
  await until(async () => (await attr(`.news-row[data-news="${sinking}"]`, "data-read")) === "true", "the sinking row is not read");
  assert.ok((await opacity()) < 0.7, `a read sinking row's sign is as strong as an unread one (${await opacity()})`);
  nothingLeftThisPc();
});

test("z: nothing left this PC and the page reported no errors", () => {
  nothingLeftThisPc();
  assert.deepEqual(errors, []);
});
