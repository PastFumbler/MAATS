// The right-click menu (docs/research/ui-overhaul/DESIGN.md 7.1 to 7.3; stage R1, step 5), on the real page in
// headless Edge against the real engine with `--source fake`, whose made-up country shapes
// (engine/data/fake_countries.json: rough boxes) stand in for the place lists.
//
// - A right-click on bare map opens a short menu: its title names the place ("France, 46.50 N 2.35 E"), then
//   Country card, Weather here, Copy the position, a line, "Country outlines: off". Copy the position puts
//   "46.5000, 2.3500" on the clipboard and says "Position copied" ("Could not copy." when the clipboard refuses). The
//   outlines entry switches them, and then says "on". The browser's own menu never shows, except in a text box.
// - The keyboard goes into the menu; the arrows and Tab stay inside; Esc closes it and gives the keyboard back.
// - A right-drag turns the map and opens no menu. The Menu key and Shift+F10 on the map open EXACTLY one menu
//   each (MapLibre passes the browser's event on as well: it never sees a keyboard's).
// - A ship: Track tracks it; the tracked one: Stop tracking, with the Undo note. A ship 4 px beside a news circle
//   gives the ship's menu, as a left click picks the ship. The Moon in front of a ship: no menu of the ship.
// - A camera: "Camera: NAME", Open its card opens its card. A group of cameras: no menu. Opening the menu hides the hover
//   card and closes a group's ring menu; with a ring opened under the menu, one Esc closes the menu, the ring stays.
// - The place bar's More opens the menu of the place on the bar.
//
//   cd window && node --test --test-concurrency=1 --test-timeout=600000 ../tests/window/contextmenu.test.mjs
//
// Screenshots go to tests/artifacts/contextmenu/. Every name and position is made up.

import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";

import {
  findLoneObject, freePort, goTo, launchBrowser, mapSettled, openPage, shot, sleep, slidesSettled, startTestEngine,
  stopEngine, TEST_HOME, whereOnScreen,
} from "./harness.mjs";

const FOLDER = "contextmenu";
const VIEWPORT = { width: 1366, height: 768 };
/** Moored, so that it stays still under the pointer (as tracking.test.mjs). */
const PILOT = "s:200000003";
const PILOT_NAME = "TESTWAVE PILOT";
/** Well inside the made-up France (-5..8 E, 42..51 N). */
const FRANCE = [2.35, 46.5];
/** A port of the made-up fleet, with eight made-up cameras round it 3 km off (engine/cameras/fake.py). */
const ROTTERDAM = [4.05, 51.95];

let port, home, engine, browser, page, external, errors, items;

const visible = async (selector) => { await slidesSettled(page); return page.isVisible(selector); };
const menu = () => page.evaluate(() => window.__maats.contextMenu.now());
const opens = () => page.evaluate(() => window.__maats.contextMenu.opens());
const notes = () => page.evaluate(() => window.__maats.slots.notes());
const bar = () => page.evaluate(() => window.__maats.placeBar.now());
const engineState = () => page.evaluate(async () => (await fetch("/api/state")).json());
const tracked = () => page.evaluate(() => window.__maats.fleet.selectedId);
const words = (now) => now.entries.map((entry) => entry.words);
/** A group's ring menu open (its box has no size of its own: its buttons stand round it). */
const ringOpen = () => page.evaluate(() => !document.getElementById("camera-ring").hidden);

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

/** Switches layers as the toolbars do, and waits for the engine's word. */
async function layers(change) {
  await page.evaluate((change) => window.__maats.bus.emit("layers:set", change), change);
  await until(async () => {
    const now = (await engineState()).layers;
    return Object.entries(change).every(([id, on]) => now[id] === on);
  }, `the layers did not become ${JSON.stringify(change)}`, 15000);
}

/** Where a point of the earth is on the page. */
const onPage = (lon, lat) => page.evaluate(([lon, lat]) => {
  const { map } = window.__maats;
  const corner = map.getContainer().getBoundingClientRect();
  const here = map.project([lon, lat]);
  return { x: corner.left + here.x, y: corner.top + here.y };
}, [lon, lat]);

/** A right-click at a point of the page; waits for the menu when `wanted`. */
async function rightClick(at, wanted = true) {
  await page.mouse.move(at.x, at.y);
  await page.mouse.click(at.x, at.y, { button: "right" });
  if (wanted) await until(async () => (await menu()).open, async () => `no menu opened: ${JSON.stringify(await menu())}`, 6000);
}

/** Runs the menu's entry with these words, by a click on it. */
async function choose(entryWords) {
  const entry = page.locator("#context-menu .menu-item", { hasText: entryWords }).first();
  await entry.click();
  await until(async () => !(await menu()).open, "the menu stayed after a pick", 3000);
}

async function closeMenu() {
  if ((await menu()).open) await page.click("#context-menu-close");
  await until(async () => !(await menu()).open, "the menu stayed open", 3000);
}

/** Tracks the ship as a click on it would, and waits until the camera follows it. */
async function track(id = PILOT, zoom = 8) {
  await page.evaluate(([id, zoom]) => {
    const { map, fleet, bus } = window.__maats;
    map.jumpTo({ center: fleet.positionOf(id), zoom, bearing: 0, pitch: 0 });
    bus.emit("fleet:select", { id });
  }, [id, zoom]);
  await page.waitForFunction((id) => window.__maats.fleet.selectedId === id && window.__maats.fleet.following, id);
  await page.waitForFunction(() => !window.__maats.map.isMoving());
  await slidesSettled(page);
}

async function letGo() {
  await page.evaluate(() => window.__maats.bus.emit("fleet:select", null));
  await page.waitForFunction(() => window.__maats.fleet.selectedId === null);
  await slidesSettled(page);
}

/** Puts the place bar away, whatever a test left. */
async function noBar() {
  await page.evaluate(() => {
    const { bus } = window.__maats;
    if (bus.latest("place:picked")) bus.emit("place:picked", null);
    if (bus.latest("place:show")) bus.emit("place:show", null);
  });
}

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  // A data folder of its own: the layers and settings set here stay out of the shared one.
  home = mkdtempSync(join(tmpdir(), "maats-contextmenu-"));
  cpSync(join(TEST_HOME, "packs"), join(home, "packs"), { recursive: true });
  port = await freePort();
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  ({ page, external, errors, items } = await openPage(browser, port, VIEWPORT));
  await layers({ ships: true });
  await page.waitForFunction(() => window.__maats.fleet.size().ships > 2900, null, { timeout: 20000 });
  // The clipboard, stood in for: what was copied is kept, and it can be told to refuse.
  await page.evaluate(() => {
    window.__copied = [];
    window.__refuse = false;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (words) => { if (window.__refuse) throw new Error("refused"); window.__copied.push(words); } },
    });
    // Every native "contextmenu" event, seen first (capture) and as it ended (whether the browser's menu was stopped).
    window.__menus = [];
    window.addEventListener("contextmenu", (event) => {
      const seen = {
        on: event.target instanceof Element ? event.target.id || event.target.className || event.target.tagName : "?",
        button: event.button, buttons: event.buttons, pointerType: event.pointerType ?? null, kind: event.constructor.name,
        prevented: null,
      };
      window.__menus.push(seen);
      setTimeout(() => { seen.prevented = event.defaultPrevented; }, 0);
    }, { capture: true });
  });
  errors.length = 0;
});

beforeEach(async () => {
  // A test that failed may have left its menu open (over the point the next one right-clicks).
  if (page && (await menu()).open) await page.click("#context-menu-close");
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  if (home) rmSync(home, { recursive: true, force: true });
});

test("a: on bare map: the place in the title, its entries, Copy the position, the outlines switch; no place bar", async () => {
  await goTo(page, FRANCE[0], FRANCE[1], 5);
  await mapSettled(page);
  const before = await opens();
  await rightClick(await onPage(...FRANCE));
  const now = await menu();
  assert.equal(await opens(), before + 1);
  assert.match(now.title, /^France, 46\.\d\d N 2\.\d\d E$/);
  assert.deepEqual(words(now), ["Country card", "Weather here", "Copy the position", "Country outlines: off"]);
  assert.equal(await page.locator("#context-menu .menu-line").count(), 1, "no line before the map's entries");
  // Inside the window, at the pointer, 240 to 280 px wide, each entry 32 px high, the keyboard in it.
  const at = await onPage(...FRANCE);
  assert.ok(Math.abs(now.left - at.x) <= 2 && Math.abs(now.top - at.y) <= 2, `the menu stands at ${now.left}, ${now.top}, not at the pointer`);
  assert.ok(now.width >= 240 - 1 && now.width <= 280 + 1, `the menu is ${now.width} px wide`);
  const heights = await page.$$eval("#context-menu .menu-item, #context-menu-close", (nodes) => nodes.map((node) => node.getBoundingClientRect().height));
  assert.ok(heights.every((height) => Math.abs(height - 32) <= 1), `entries are ${heights} px high`);
  assert.ok(now.focusInside, "the keyboard is not in the menu");
  assert.equal(await page.locator("#context-menu kbd").count(), 0, "the menu prints a key");
  await shot(page, FOLDER, "a-bare-map");
  // The browser's own menu was stopped; and a right-click opens no place bar (only a left click does).
  await until(() => page.evaluate(() => window.__menus.at(-1)?.prevented === true), "the browser's own menu was not stopped", 2000);
  await sleep(500);
  assert.equal((await bar()).shown, false, "a right-click showed the place bar");

  await choose("Copy the position");
  // The point under the pointer, four decimals (the pointer stands on a whole pixel: a few hundredths off).
  const copied = await page.evaluate(() => window.__copied);
  assert.equal(copied.length, 1);
  assert.match(copied[0], /^-?\d+\.\d{4}, -?\d+\.\d{4}$/);
  const [lat, lon] = copied[0].split(", ").map(Number);
  assert.ok(Math.abs(lat - FRANCE[1]) < 0.1 && Math.abs(lon - FRANCE[0]) < 0.1, `copied ${copied[0]}`);
  await until(async () => (await notes()).now?.words === "Position copied", async () => `no "Position copied" note: ${JSON.stringify(await notes())}`, 3000);

  // The outlines switch: on, and the next menu says so; then off again.
  await rightClick(await onPage(...FRANCE));
  await choose("Country outlines: off");
  await until(async () => (await engineState()).settings.countries === true, "Country outlines did not go on");
  await sleep(400);
  await rightClick(await onPage(...FRANCE));
  assert.ok(words(await menu()).includes("Country outlines: on"), JSON.stringify(await menu()));
  await choose("Country outlines: on");
  await until(async () => (await engineState()).settings.countries === false, "Country outlines did not go off");
  assert.deepEqual(errors, []);
});

test("b: Country card and Weather here from the menu; the place bar's More opens the menu of its place", async () => {
  await noBar();
  await rightClick(await onPage(...FRANCE));
  await choose("Country card");
  await page.waitForFunction(() => document.getElementById("details").dataset.form === "country", null, { timeout: 5000 });
  await page.evaluate(() => window.__maats.bus.emit("country:select", null));
  await slidesSettled(page);
  await rightClick(await onPage(...FRANCE));
  await choose("Weather here");
  // The place bar for that point, with the weather as its line (Weather was off: it is switched on, with Undo).
  const shown = await until(async () => (await bar()).shown, async () => `no place bar: ${JSON.stringify(await bar())}`, 5000)
    .then(bar);
  assert.equal(shown.name, "France");
  // (Shown at once, or next after an own note already showing, such as "Position copied" of a.)
  await until(async () => {
    const said = await notes();
    return said.now?.words === "Weather switched on to show it." || said.waiting.includes("own:weather-on");
  }, async () => JSON.stringify(await notes()), 3000);
  await until(async () => (await bar()).line !== null, "the bar shows no weather line", 20000);
  // More: the same menu, for the bar's place, above the button.
  await page.click("#place-bar-more");
  await until(async () => (await menu()).open, "More opened no menu", 3000);
  const now = await menu();
  assert.match(now.title, /^France, /);
  assert.ok(words(now).includes("Copy the position"));
  const more = await page.locator("#place-bar-more").boundingBox();
  assert.ok(now.top + now.height <= more.y + 0.5, `the menu ${JSON.stringify(now)} is not above More ${JSON.stringify(more)}`);
  assert.equal(await page.getAttribute("#place-bar-more", "aria-expanded"), "true");
  await shot(page, FOLDER, "b-more");
  await page.click("#place-bar-more");
  await until(async () => !(await menu()).open, "a second press of More left the menu open", 3000);
  assert.equal(await page.getAttribute("#place-bar-more", "aria-expanded"), "false");
  await noBar();
  await layers({ weather: false });
  assert.deepEqual(errors, []);
});

test("c: the keyboard: the arrows and Tab stay inside; Esc closes it and gives the keyboard back to the map", async () => {
  await page.focus("#map canvas.maplibregl-canvas");
  await rightClick(await onPage(...FRANCE));
  const first = await page.evaluate(() => document.activeElement?.textContent);
  assert.equal(first, "Country card");
  await page.keyboard.press("ArrowDown");
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Weather here");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  assert.equal(await page.evaluate(() => document.activeElement?.id), "context-menu-close", "ArrowUp from the first entry does not go round to the cross");
  for (let presses = 0; presses < 7; presses++) {
    await page.keyboard.press("Tab");
    assert.ok((await menu()).focusInside, "Tab left the menu");
  }
  await page.keyboard.press("Escape");
  await until(async () => !(await menu()).open, "Esc left the menu open", 2000);
  assert.ok(await page.evaluate(() => document.activeElement?.classList.contains("maplibregl-canvas")),
    "the keyboard did not go back to the map");
  // Enter runs the entry that has the keyboard.
  await rightClick(await onPage(...FRANCE));
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.evaluate(() => { window.__copied.length = 0; });
  await page.keyboard.press("Enter");
  await until(() => page.evaluate(() => window.__copied.length === 1), "Enter did not run Copy the position", 3000);
  assert.ok(!(await menu()).open);
  assert.deepEqual(errors, []);
});

test("d: a right-drag turns the map and opens no menu; the Menu key and Shift+F10 open exactly one each", async () => {
  await goTo(page, FRANCE[0], FRANCE[1], 5);
  await mapSettled(page);
  const map = await page.locator("#map").boundingBox();
  const from = { x: map.x + map.width * 0.4, y: map.y + map.height * 0.6 };
  const before = await opens();
  await page.mouse.move(from.x, from.y);
  await page.mouse.down({ button: "right" });
  await page.mouse.move(from.x + 90, from.y, { steps: 10 });
  await page.mouse.up({ button: "right" });
  await page.waitForFunction(() => !window.__maats.map.isMoving());
  assert.ok(Math.abs(await page.evaluate(() => window.__maats.map.getBearing())) > 2, "the right-drag did not turn the map");
  await sleep(400);
  assert.equal(await opens(), before, "the right-drag opened a menu");
  assert.ok(!(await menu()).open);
  // Turned: the bare map's menu offers North up, which turns it back.
  await rightClick(await onPage(...FRANCE));
  assert.equal(words(await menu()).at(-1), "North up");
  await choose("North up");
  await page.waitForFunction(() => Math.abs(window.__maats.map.getBearing()) < 0.01 && !window.__maats.map.isMoving(), null, { timeout: 5000 });

  // A plain click on the map first (MapLibre's own passing-on is live after a mousedown), then the keys.
  await page.mouse.click(map.x + map.width * 0.6, map.y + map.height * 0.5);
  await sleep(500);
  await noBar();
  assert.ok(await page.evaluate(() => document.activeElement?.classList.contains("maplibregl-canvas")), "the map has no keyboard");
  for (const key of ["Shift+F10", "ContextMenu"]) {
    const count = await opens();
    const seen = await page.evaluate(() => window.__menus.length);
    await page.keyboard.press(key);
    await until(async () => (await menu()).open, `${key} opened no menu`, 5000);
    await sleep(500);
    assert.equal(await opens(), count + 1, `${key} opened ${(await opens()) - count} menus`);
    // What Edge sends for a key (menupick.ts says so): a PointerEvent with button -1 and no buttons, never the
    // mouse's right button (2).
    const sent = await page.evaluate((seen) => window.__menus.slice(seen), seen);
    assert.equal(sent.length, 1, `${key}: ${JSON.stringify(sent)}`);
    assert.notEqual(sent[0].button, 2, `${key}: ${JSON.stringify(sent)}`);
    assert.equal(sent[0].buttons, 0, `${key}: ${JSON.stringify(sent)}`);
    assert.equal(sent[0].prevented, true, `${key}: the browser's own menu was not stopped`);
    console.log(`${key} sends ${JSON.stringify(sent[0])}`);
    // Nothing tracked: at the map's middle; the keyboard is in the menu.
    const now = await menu();
    assert.ok(Math.abs(now.left - (map.x + map.width / 2)) <= 2 && Math.abs(now.top - (map.y + map.height / 2)) <= 2,
      `${key}: the menu stands at ${now.left}, ${now.top}, not at the map's middle`);
    assert.ok(now.focusInside);
    await page.keyboard.press("Escape");
    await until(async () => !(await menu()).open, "Esc left the menu open", 2000);
    assert.ok(await page.evaluate(() => document.activeElement?.classList.contains("maplibregl-canvas")));
  }
  // In a text box the browser's own menu is left alone (Cut, Copy, Paste).
  await page.click("#search-input", { button: "right" });
  await until(() => page.evaluate(() => window.__menus.at(-1)?.prevented === false), "the text box's own menu was stopped", 2000);
  assert.ok(!(await menu()).open, "a right-click in the find box opened the menu");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  assert.deepEqual(errors, []);
});

test("e: a ship: Track tracks it; the tracked one: Stop tracking, with the Undo note; with the keys, the menu at the ship", async () => {
  const id = await findLoneObject(page, items, 0, 8);
  const name = items.get(id)[9];
  await page.waitForFunction(() => !window.__maats.map.isMoving());
  await rightClick(await whereOnScreen(page, items, id));
  let now = await menu();
  assert.equal(now.title, `Ship: ${name}`);
  assert.deepEqual(words(now), ["Track", "Add to Favourites", "Copy its name", "Weather here", "Copy the position"]);
  assert.equal(await tracked(), null, "the right-click itself tracked the ship");
  await choose("Track");
  await page.waitForFunction((id) => window.__maats.fleet.selectedId === id, id, { timeout: 5000 });
  await letGo();

  await track(PILOT);
  await page.waitForTimeout(300);
  await rightClick(await whereOnScreen(page, items, PILOT));
  now = await menu();
  assert.equal(now.title, `Ship: ${PILOT_NAME}`);
  assert.deepEqual(words(now).slice(0, 2), ["Stop tracking", "Add to Favourites"]);
  assert.ok(!words(now).includes("Center"), "Center is offered while the camera follows");
  await shot(page, FOLDER, "e-tracked-ship");
  // Copy its name.
  await page.evaluate(() => { window.__copied.length = 0; });
  await choose("Copy its name");
  await until(() => page.evaluate((name) => window.__copied[0] === name, PILOT_NAME), "the name was not copied", 3000);
  // The keys while tracking: the menu opens at the tracked ship.
  await page.focus("#map canvas.maplibregl-canvas");
  await page.keyboard.press("Shift+F10");
  await until(async () => (await menu()).open, "Shift+F10 opened no menu", 5000);
  now = await menu();
  const ship = await whereOnScreen(page, items, PILOT);
  assert.equal(now.title, `Ship: ${PILOT_NAME}`, "the keys did not open the tracked ship's menu");
  assert.ok(Math.abs(now.left - ship.x) <= 3 && Math.abs(now.top - ship.y) <= 3, `the menu stands at ${now.left}, ${now.top}, not at the ship`);
  await choose("Stop tracking");
  await page.waitForFunction(() => window.__maats.fleet.selectedId === null);
  // (Shown at once, or next after the "Position copied" just said: own notes keep their order.)
  await until(async () => {
    const said = await notes();
    return said.now?.words === `Stopped tracking ${PILOT_NAME}.` || said.waiting.includes("own:stopped");
  }, async () => JSON.stringify(await notes()), 3000);
  await until(async () => (await notes()).now?.words === `Stopped tracking ${PILOT_NAME}.`, async () => JSON.stringify(await notes()), 10000);
  assert.ok(await visible("#slot-note-do"), "the Stop note has no Undo");
  await slidesSettled(page);
  assert.deepEqual(errors, []);
});

test("f: a ship 4 px beside a news circle gives the ship's menu; the Moon in front of a ship gives none", async () => {
  await layers({ news: true });
  await page.waitForFunction(() => window.__maats.news.spots().length > 0, null, { timeout: 15000 });
  // As freelook.test.mjs "near miss": a ship and a news circle 13 px apart, with room round the ship.
  const pick = await page.evaluate((ids) => {
    const { map, fleet, news } = window.__maats;
    const zoom = map.getZoom();
    const spots = news.spots();
    const ships = ids.filter((id) => id.startsWith("s:")).map((id) => [id, fleet.positionOf(id)]).filter(([, p]) => p);
    const pixels = (a, b) => { const p = map.project(a), q = map.project(b); return Math.hypot(p.x - q.x, p.y - q.y); };
    let best = null;
    for (const spot of spots) {
      for (const [id, p] of ships) {
        const d = pixels(p, [spot.lon, spot.lat]);
        if (d === 0) continue;
        const target = zoom + Math.log2(13 / d);
        if (target < 3 || target > 8.3) continue;
        const k = 2 ** (target - zoom);
        let room = Infinity;
        for (const [other, q] of ships) if (other !== id) room = Math.min(room, pixels(p, q) * k);
        const crowded = room < 14 || [...spots, ...news.sinkings()].some((other) => other !== spot && pixels(p, [other.lon, other.lat]) * k < 40);
        if (!crowded && (!best || room > best.room)) best = { id, zoom: target, room };
      }
    }
    return best;
  }, [...items.keys()]);
  assert.ok(pick, "no ship stands alone beside a news circle");
  await page.evaluate(({ id, zoom }) => window.__maats.map.jumpTo({ center: window.__maats.fleet.positionOf(id), zoom }), pick);
  await mapSettled(page);
  const where = await page.evaluate(({ id }) => {
    const { map, fleet, news } = window.__maats;
    const corner = map.getContainer().getBoundingClientRect();
    const ship = map.project(fleet.positionOf(id));
    const spot = news.spots().map((one) => ({ ...one, d: Math.hypot(one.x - corner.left - ship.x, one.y - corner.top - ship.y) }))
      .sort((a, b) => a.d - b.d)[0];
    const sx = corner.left + ship.x, sy = corner.top + ship.y;
    return { d: spot.d, x: sx + 4 * (spot.x - sx) / spot.d, y: sy + 4 * (spot.y - sy) / spot.d, ship: { x: sx, y: sy } };
  }, pick);
  assert.ok(where.d > 10 && where.d < 16, `the ship is ${where.d} px from the circle`);
  await rightClick(where);
  // (A nameless one by its number, as the tracking strip names it.)
  const name = items.get(pick.id)[9] ?? pick.id.slice(2).toUpperCase();
  assert.equal((await menu()).title, `Ship: ${name}`, "the news circle's halo won the right-click over the ship");
  await closeMenu();
  // The Moon in front (what moon.ts tells the fleet: fleet.setCover): nothing under it is meant, so no menu at all.
  const before = await opens();
  await page.evaluate(() => {
    const { fleet } = window.__maats;
    window.__cover = fleet.cover;
    fleet.setCover(() => true);
  });
  try {
    await rightClick(where.ship, false);
    await sleep(600);
    assert.equal(await opens(), before, "a right-click on the Moon in front of a ship opened a menu");
  } finally {
    await page.evaluate(() => window.__maats.fleet.setCover(window.__cover));
  }
  await layers({ news: false });
  assert.deepEqual(errors, []);
});

test("g: a camera: Open its card; a group of cameras: no menu; the menu hides the hover card and closes a group's ring", async () => {
  // The made-up port's eight cameras stand 3 km round it, each alone at zoom 12; three more made up here, a few
  // pixels apart in its middle, make a group.
  const extra = [[0, 0], [0.0013, 0], [0, 0.002]].map(([dlat, dlon], n) =>
    [`c:test-group:${n}`, ROTTERDAM[1] + dlat, ROTTERDAM[0] + dlon, "image", "port", `Group camera ${n + 1}`]);
  await page.route(/\/api\/cameras\?/, async (route) => {
    const real = await (await route.fetch()).json();
    await route.fulfill({ json: { ...real, cameras: [...real.cameras, ...extra] } });
  });
  await layers({ ships: false, cameras: true });
  try {
    await goTo(page, ROTTERDAM[0], ROTTERDAM[1], 12);
    await page.waitForFunction(() => window.__maats.cameras.groups().some((group) => group.spots.length > 1), null, { timeout: 15000 });
    await mapSettled(page);
    const group = await page.evaluate(() => window.__maats.cameras.groups().find((one) => one.spots.length > 1));
    const before = await opens();
    await rightClick({ x: group.x, y: group.y }, false);
    await sleep(600);
    assert.equal(await opens(), before, "a right-click on a group of cameras opened a menu");
    // Its ring by a click; then a right-click on bare map: the menu, the ring closed, no hover card.
    await page.mouse.click(group.x, group.y);
    await page.waitForFunction(() => window.__maats.bus.latest("camera:group") !== null, null, { timeout: 5000 });
    await until(ringOpen, "the ring did not open", 5000);
    const ring = await page.evaluate(() => window.__maats.bus.latest("camera:group"));
    const map = await page.locator("#map").boundingBox();
    const bare = { x: map.x + map.width * 0.15, y: map.y + map.height * 0.8 };
    await rightClick(bare);
    assert.ok(!(await ringOpen()), "the ring stayed open under the menu");
    assert.ok(!(await page.isVisible("#hover-card")), "the hover card shows under the menu");
    // A ring opened under the open menu (as a click on its marker opens it): one Esc closes the menu, the ring
    // stays; the next Esc closes the ring.
    await page.evaluate((ring) => window.__maats.bus.emit("camera:group", { ...ring, via: "click" }), ring);
    await until(ringOpen, "the ring did not open", 5000);
    assert.ok((await menu()).open, "the ring closed the menu");
    await page.keyboard.press("Escape");
    await until(async () => !(await menu()).open, "Esc did not close the menu first", 2000);
    assert.ok(await ringOpen(), "one Esc closed the ring too");
    await page.keyboard.press("Escape");
    await until(async () => !(await ringOpen()), "the second Esc did not close the ring", 3000);

    // A camera alone: "Camera: NAME" (the name the hover card fetched), Open its card opens its card.
    const lone = await page.evaluate(() => {
      const map = document.getElementById("map").getBoundingClientRect();
      return window.__maats.cameras.groups().find((one) => one.spots.length === 1
        && one.x > map.left + 60 && one.x < map.right - 300 && one.y > map.top + 80 && one.y < map.bottom - 80);
    });
    assert.ok(lone, "no camera alone in sight");
    await page.mouse.move(lone.x, lone.y);
    await page.waitForSelector("#hover-card:not([hidden])");
    await page.waitForFunction(() => Boolean(window.__maats.bus.latest("camera:hover")?.name), null, { timeout: 5000 });
    const cameraName = await page.evaluate(() => window.__maats.bus.latest("camera:hover").name);
    await rightClick({ x: lone.x, y: lone.y });
    const now = await menu();
    const named = cameraName.replace(/\s+/g, " ").trim();
    assert.ok(named.length > 40 ? now.title.startsWith(`Camera: ${named.slice(0, 20)}`) : now.title === `Camera: ${named}`, now.title);
    assert.deepEqual(words(now), ["Open its card", "Weather here", "Copy the position"]);
    assert.ok(!(await page.isVisible("#hover-card")), "the hover card shows under the menu");
    await shot(page, FOLDER, "g-camera");
    await choose("Open its card");
    await page.waitForFunction((id) => document.getElementById("details").dataset.form === "camera"
      && window.__maats.bus.latest("camera:select")?.id === id, lone.ids[0], { timeout: 5000 });
    await page.evaluate(() => window.__maats.bus.emit("camera:select", null));
    await slidesSettled(page);
  } finally {
    await page.unroute(/\/api\/cameras\?/);
    await layers({ cameras: false, ships: true });
  }
  assert.deepEqual(errors, []);
});

test("h: a refusing clipboard says \"Could not copy.\"; the menu closes on the wheel and on a click outside", async () => {
  await goTo(page, FRANCE[0], FRANCE[1], 5);
  await mapSettled(page);
  await page.evaluate(() => { window.__refuse = true; });
  try {
    await rightClick(await onPage(...FRANCE));
    await choose("Copy the position");
    await until(async () => (await notes()).now?.words === "Could not copy.", async () => JSON.stringify(await notes()), 3000);
  } finally {
    await page.evaluate(() => { window.__refuse = false; });
  }
  await rightClick(await onPage(...FRANCE));
  // (The pointer off the menu, which opened at it.)
  await page.mouse.move(VIEWPORT.width * 0.3, VIEWPORT.height * 0.7);
  await page.mouse.wheel(0, 120);
  await until(async () => !(await menu()).open, "the wheel left the menu open", 2000);
  await mapSettled(page);
  await rightClick(await onPage(...FRANCE));
  // (On the wordmark, at the top left: nothing to press there.)
  await page.mouse.click(24, 16);
  await until(async () => !(await menu()).open, "a click outside left the menu open", 2000);
  assert.deepEqual(errors, []);
  nothingLeftThisPc();
});
