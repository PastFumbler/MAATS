// Favourites, part 1 in the window (docs/ARCHITECTURE.md, "Favourites (part 1)"): the real page in headless Edge
// against the real engine with the fake fleet, in a data folder of its own (made here and deleted at the end; the
// shared tests\data never gets a favourites file). The star in the details panel and the * key, the hover card's
// star, the Favourites list (J, its states, "Out of range" and its click, its rows' buttons, removing one from the
// keyboard), the keyboard's focus kept on the star and in the list, a plane hidden at its owner's request (refused;
// and one starred, then hidden, that loses its time and place everywhere), Clear in Settings, Data (pressed twice;
// the open list follows at once), Esc, and the left toolbar still fitting with the list's button beside the Planes
// Filter.
//
//   cd window && node --test --test-concurrency=1 --test-timeout=600000 ../tests/window/favourites.test.mjs
//
// Screenshots go to tests/artifacts/favourites/. Every ship and plane is the fake fleet's: made up.

import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  findLoneObject, freePort, launchBrowser, mapSettled, openPage, shot, sleep, slidesSettled, startTestEngine, stopEngine,
  TEST_HOME, whereOnScreen,
} from "./harness.mjs";

const FOLDER = "favourites";
const VIEWPORT = { width: 1366, height: 768 };
const JET = "p:000b01";           // a fixed made-up plane, never hidden by itself
const PRIVATE = "p:000b1d";       // the made-up plane always hidden at its owner's request
const HIDDEN_WORDS = "Hidden at its owner's request: it cannot be a favourite";
const AWAY_TIP = "Not among what the app receives now. Planes are received only round the area on screen.";
const focusedId = () => page.evaluate(() => document.activeElement?.id ?? "");
const focusInside = (selector) => page.evaluate((selector) => document.querySelector(selector).contains(document.activeElement), selector);

let home, port, engine, browser, page, context, external, errors, items;
let shipId = null;

const attr = (selector, name) => page.getAttribute(selector, name);
const text = async (selector) => (await page.textContent(selector)).replace(/\s+/g, " ").trim();
const nothingLeftThisPc = () => assert.deepEqual(external, [], "the page asked for something outside this machine");
const noErrors = () => assert.deepEqual(errors, [], "the page reported errors");

async function until(happened, complaint, ms = 15000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, typeof complaint === "function" ? await complaint() : complaint);
    await sleep(100);
  }
}

async function setLayer(layer, on) {
  const button = `#toolbar-left [data-layer="${layer}"]`;
  if (((await attr(button, "aria-pressed")) === "true") !== on) await page.click(button);
  await page.waitForFunction(([button, on]) => document.querySelector(button).getAttribute("aria-pressed") === String(on),
    [button, on]);
}

/** The made-up engine's test route (--source fake only). */
function testRoute(body) {
  return page.evaluate(async (body) => {
    const reply = await fetch("/api/test/favourites", {
      method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    return reply.json();
  }, body);
}

/** Tracks one object as a click on it would, close in, and waits for its details and its star's state. */
async function track(id, zoom = 9) {
  await page.evaluate(([id, zoom]) => {
    const { map, fleet, bus } = window.__maats;
    map.jumpTo({ center: fleet.positionOf(id), zoom });
    bus.emit("fleet:select", { id });
  }, [id, zoom]);
  await page.waitForFunction((id) => window.__maats.fleet.selectedId === id
    && document.querySelector("#details-fields dd") !== null, id, { timeout: 15000 });
  await sleep(400);
}

async function stopTracking() {
  await page.evaluate(() => window.__maats.bus.emit("fleet:select", null));
}

/** Hovers an object and returns whether its card says "In your Favourites". */
async function hoverStar(id) {
  await mapSettled(page);
  for (let attempt = 0; attempt < 4; attempt++) {
    const at = await whereOnScreen(page, items, id);
    await page.mouse.move(at.x - 70, at.y - 70);
    await page.mouse.move(at.x, at.y, { steps: 6 });
    try {
      await page.waitForFunction((id) => window.__maats.bus.latest("fleet:hover")?.id === id, id, { timeout: 1500 });
      const shown = await page.isVisible("#hover-card .card-star");
      await page.mouse.move(5, 300);
      return shown;
    } catch {
      // It moved under the pointer: once more.
    }
  }
  throw new Error(`the hover card never showed ${id}`);
}

const row = (id) => `#favourites-list li[data-fav="${id}"]`;

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  // A data folder of its own (the map pack copied in): the favourites file is made here, never in tests\data.
  home = mkdtempSync(join(tmpdir(), "maats-favourites-"));
  cpSync(join(TEST_HOME, "packs"), join(home, "packs"), { recursive: true });
  port = await freePort();
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  ({ page, context, external, errors, items } = await openPage(browser, port, VIEWPORT));
  await page.evaluate(() => window.__maats.map.jumpTo({ center: [10, 40], zoom: 2 }));
  await mapSettled(page);
  errors.length = 0;
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  // (The engine's file may stay locked for a few seconds after it ends: tried again until it goes.)
  for (let attempt = 0; home && attempt < 80; attempt++) {
    try {
      rmSync(home, { recursive: true, force: true });
      break;
    } catch {
      await sleep(250);
    }
  }
});

test("a: the star in a ship's details, the * key, and the hover card's star", async () => {
  // The list's button shares the Planes Filter row, and is there with every layer off.
  assert.equal(await page.evaluate(() => document.getElementById("favourites-open").parentElement.id), "plane-tools");
  assert.equal(await page.isDisabled("#favourites-open"), false);
  assert.equal(await attr("#favourites-open", "aria-keyshortcuts"), "J");
  assert.ok(!existsSync(join(home, "favourites")), "a favourites folder was made before any star");
  await setLayer("ships", true);
  await page.waitForFunction(() => window.__maats.fleet.size().ships > 2500, null, { timeout: 20000 });
  shipId = await findLoneObject(page, items, 0, 9);
  await track(shipId);
  assert.equal(await attr("#details-star", "aria-pressed"), "false");
  assert.equal(await page.isDisabled("#details-star"), false);
  assert.match(await attr("#details-star", "aria-label"), /^Add to Favourites/);
  await page.keyboard.press("NumpadMultiply");
  await until(async () => (await attr("#details-star", "aria-pressed")) === "true", "the * key did not star the ship");
  assert.match(await attr("#details-star", "aria-label"), /^In your Favourites/);
  await until(async () => (await page.evaluate(() => window.__maats.favourites.starred())).includes(shipId),
    "the websocket never said the ship is starred");
  // From the keyboard the star keeps the focus while its press is on its way, and after.
  await page.focus("#details-star");
  await page.keyboard.press("Enter");
  await until(async () => (await attr("#details-star", "aria-pressed")) === "false", "Enter did not take the star off");
  assert.equal(await focusedId(), "details-star", "the star lost the keyboard's focus");
  await page.keyboard.press("Space");
  await until(async () => (await attr("#details-star", "aria-pressed")) === "true", "Space did not star the ship again");
  assert.equal(await focusedId(), "details-star", "the star lost the keyboard's focus");
  assert.equal(await attr("#details-star", "aria-disabled"), "false");
  await shot(page, FOLDER, "a-starred", page.locator("#details"));
  assert.equal(await hoverStar(shipId), true, "the hover card of a starred ship shows no star");
  nothingLeftThisPc();
  noErrors();
});

test("b: J opens the list: the ship is live, its positions are kept, then Ships off, and a row's button", async () => {
  await page.keyboard.press("j");
  await page.waitForSelector("#favourites", { state: "visible" });
  await slidesSettled(page);
  assert.equal(await attr("#favourites-open", "aria-expanded"), "true");
  await page.waitForSelector(row(shipId));
  assert.equal(await attr(row(shipId), "data-state"), "live");
  assert.match(await text(`${row(shipId)} .fav-state`), /^Live/);
  assert.match(await text("#favourites-count"), /^1 of 200$/);
  await testRoute({ flush: true });
  await until(async () => /^\d[\d,]* positions? since \d+ \w{3}$/.test(await text(`${row(shipId)} .fav-kept`).catch(() => "")),
    async () => `no positions kept: ${await text(row(shipId))}`);
  await shot(page, FOLDER, "b-live", page.locator("#favourites"));
  await stopTracking();
  // Out of range (the made-up ship taken out of the picture by the test route): when and where it was last seen.
  await testRoute({ drop: shipId });
  await until(async () => (await attr(row(shipId), "data-state")) === "away", "the row did not say Out of range");
  assert.match(await text(`${row(shipId)} .fav-state`), /^Out of range · last seen /);
  assert.equal(await attr(`${row(shipId)} .fav-go`, "data-tip"), AWAY_TIP);
  await shot(page, FOLDER, "b-away", page.locator("#favourites"));
  await page.click(`${row(shipId)} .fav-go`);
  const away = await page.evaluate(() => window.__maats.bus.latest("place:show"));
  assert.ok(away && away.sure === true && away.zoom === 8 && /, last seen /.test(away.label), JSON.stringify(away));
  await page.evaluate(() => window.__maats.bus.emit("place:show", null));
  await testRoute({ back: shipId });
  await setLayer("ships", false);
  await until(async () => (await attr(row(shipId), "data-state")) === "off", "the row did not say Ships are off");
  assert.match(await text(`${row(shipId)} .fav-state`), /^Ships are off · last seen /);
  await page.click(`${row(shipId)} .fav-go`);
  const shown = await page.evaluate(() => window.__maats.bus.latest("place:show"));
  assert.ok(shown && shown.sure === true && shown.zoom === 8 && /, last seen /.test(shown.label), JSON.stringify(shown));
  await page.evaluate(() => window.__maats.bus.emit("place:show", null));
  // Removed from its row with the keyboard: gone, with its positions, and the focus stays in the list.
  assert.equal(await attr(`${row(shipId)} .fav-unstar`, "aria-pressed"), null, "the cross is a toggle button");
  assert.match(await attr(`${row(shipId)} .fav-unstar`, "aria-label"), /^Remove .* its recorded positions are deleted$/);
  await page.focus(`${row(shipId)} .fav-unstar`);
  await page.keyboard.press("Enter");
  await until(async () => (await page.$(row(shipId))) === null, "the row stayed after removing it");
  assert.equal(await page.isVisible("#favourites-empty"), true);
  assert.ok(await focusInside("#favourites"), `the focus left the list: ${await focusedId()}`);
  assert.equal(await focusedId(), "favourites-close");
  nothingLeftThisPc();
  noErrors();
});

test("c: a plane hidden at its owner's request cannot be starred", async () => {
  await setLayer("planes", true);
  await page.waitForFunction((id) => window.__maats.fleet.positionOf(id) !== null, PRIVATE, { timeout: 20000 });
  await track(PRIVATE, 12);
  await until(async () => (await text("#details-star-said").catch(() => "")) === HIDDEN_WORDS,
    "the star did not say the plane is hidden");
  assert.equal(await page.isDisabled("#details-star"), true);
  assert.equal(await attr("#details-star", "aria-pressed"), "false");
  await page.keyboard.press("NumpadMultiply");
  await sleep(500);
  assert.equal(await attr("#details-star", "aria-pressed"), "false");
  await shot(page, FOLDER, "c-refused", page.locator("#details"));
  await stopTracking();
  noErrors();
});

test("d: a starred plane that becomes hidden shows no time and no place, anywhere", async () => {
  await track(JET, 11);
  await page.click("#details-star");
  await until(async () => (await attr("#details-star", "aria-pressed")) === "true", "the plane was not starred");
  await until(async () => (await page.evaluate(() => window.__maats.favourites.starred())).includes(JET), "no star message");
  assert.equal(await hoverStar(JET), true, "the hover card of the starred plane shows no star");
  await testRoute({ hide: JET });
  await until(async () => (await attr(row(JET), "data-state").catch(() => null)) === "hidden", "the row did not turn hidden");
  const words = await text(row(JET));
  assert.match(words, /Hidden at its owner's request · nothing about it is recorded/);
  assert.doesNotMatch(words, /ago|near|°|position|Live|seen/, words);
  const listed = await page.evaluate((id) => window.__maats.favourites.list().items.find((one) => one.id === id), JET);
  assert.deepEqual([listed.lat, listed.lon, listed.seen, listed.near, listed.since, listed.kept], [null, null, null, null, null, 0]);
  assert.equal(await page.isDisabled(`${row(JET)} .fav-go`), true);
  await until(async () => !(await page.evaluate(() => window.__maats.favourites.starred())).includes(JET), "still starred");
  assert.equal(await hoverStar(JET), false, "the hover card of a hidden plane shows a star");
  await shot(page, FOLDER, "d-hidden", page.locator("#favourites"));
  await testRoute({ show: JET });
  await until(async () => (await attr(row(JET), "data-state")) === "live", "the row did not come back live");
  await stopTracking();
  nothingLeftThisPc();
  noErrors();
});

test("e: Clear in Settings, Data: the positions go, the favourites stay; Esc closes the list", async () => {
  await testRoute({ flush: true });
  await page.click("#favourites-settings");
  const clear = '#settings-caches li[data-part="favourites"] .part-clear';
  await page.waitForSelector(clear, { state: "visible" });
  // Opened at the favourites' row, in sight inside the window, even the first time the Data tab opens (its list
  // comes from the engine a moment after the tab).
  const inSight = () => page.evaluate(() => {
    const row = document.querySelector('#settings-caches li[data-part="favourites"]').getBoundingClientRect();
    const panel = document.getElementById("settings-panel").getBoundingClientRect();
    return row.top >= panel.top && row.bottom <= panel.bottom;
  });
  await until(inSight, "the favourites' row was not scrolled into sight", 3000);
  assert.equal(await page.isDisabled(clear), false);
  assert.equal(await attr(clear, "data-tip"), "Delete every position recorded for your favourites. They stay in your Favourites.");
  const keptNow = async () => (await page.evaluate((id) => window.__maats.favourites.list().items.find((one) => one.id === id), JET)).kept;
  await until(async () => (await keptNow()) > 0, "no position of the plane in the list before Clear");
  // Pressed once: it only asks for a second press; nothing is cleared.
  await page.click(clear);
  assert.equal(await text(clear), "Press again");
  assert.match(await text('#settings-caches li[data-part="favourites"] .setting-said'), /^Press Clear again within 5 seconds/);
  await sleep(300);
  const before = await page.evaluate(async () => (await (await fetch("/api/favourites", { headers: { "X-MAATS-Page": "1" } })).json()));
  assert.ok(before.items[0].kept > 0, "the first press cleared");
  const revBefore = await page.evaluate(() => window.__maats.favourites.list().rev);
  await page.click(clear);
  await until(async () => /^Cleared\. Your favourites stay/.test(
    await text('#settings-caches li[data-part="favourites"] .setting-said')), "no Cleared words");
  assert.equal(await text(clear), "Clear");
  // The list open beside it follows at once (Clear changes the websocket's rev), not at its next 5-second ask. (The
  // plane is live, so a new first position may be kept at once.)
  await until(async () => (await page.evaluate(() => window.__maats.favourites.list().rev)) > revBefore
    && (await keptNow()) <= 1, "the open list kept the old counts after Clear", 2500);
  const listed = await page.evaluate(async () => (await (await fetch("/api/favourites", { headers: { "X-MAATS-Page": "1" } })).json()));
  assert.deepEqual(listed.items.map((one) => one.id), [JET]);
  await shot(page, FOLDER, "e-cleared", page.locator("#settings-panel"));
  // With the keyboard in Settings, Esc closes Settings first; then, the keyboard elsewhere, the list.
  await page.focus(clear);
  await page.keyboard.press("Escape");
  await until(async () => (await attr("#settings-panel", "data-open")) === "false", "Esc did not close Settings first");
  await page.evaluate(() => document.activeElement?.blur());
  assert.equal(await page.evaluate(() => window.__maats.favourites.open()), true);
  await page.keyboard.press("Escape");
  await until(async () => !(await page.evaluate(() => window.__maats.favourites.open())), "Esc did not close the list");
  await slidesSettled(page);
  assert.equal(await page.isVisible("#favourites"), false);
  // The ship filter and the list share one spot: opening one closes the other.
  await page.keyboard.press("j");
  await page.click("#plane-filter-open");
  await until(async () => !(await page.evaluate(() => window.__maats.favourites.open())), "the filter left the list open");
  await page.keyboard.press("j");
  await until(async () => (await attr("#ship-filter", "data-open")) === "false", "the list left the filter open");
  await page.keyboard.press("j");
  nothingLeftThisPc();
  noErrors();
});

test("f: the left toolbar still fits, Filter beside the star, the later line in sight", async () => {
  try {
    for (const size of [{ width: 1000, height: 560 }, VIEWPORT]) {
      await page.setViewportSize(size);
      await sleep(400);
      const seen = await page.evaluate(() => {
        const bar = document.getElementById("toolbar-left");
        const edge = bar.getBoundingClientRect();
        const later = bar.querySelector(".later").getBoundingClientRect();
        const button = document.querySelector("#plane-filter-open");
        const words = document.querySelector("#plane-filter-open-text").getBoundingClientRect();
        const star = document.querySelector("#favourites-open").getBoundingClientRect();
        return { fits: bar.scrollHeight <= bar.clientHeight, later: later.bottom <= edge.bottom + 0.5 && later.height > 0,
          scroll: button.scrollWidth, client: button.clientWidth, words: words.right, star: star.left, starWidth: star.width,
          sameRow: Math.abs(star.top - button.getBoundingClientRect().top) <= 1 };
      });
      assert.ok(seen.fits && seen.later, `the left toolbar does not fit at ${size.width} x ${size.height}: ${JSON.stringify(seen)}`);
      assert.ok(seen.scroll <= seen.client && seen.words <= seen.star && seen.starWidth > 0 && seen.sameRow,
        `"Filter" does not fit beside the star at ${size.width} x ${size.height}: ${JSON.stringify(seen)}`);
      await shot(page, FOLDER, `f-toolbar-${size.width}x${size.height}`, page.locator("#toolbar-left"));
    }
  } finally {
    await page.setViewportSize(VIEWPORT);
  }
  nothingLeftThisPc();
  noErrors();
});

test("g: the find list's star adds a ship to Favourites, or takes it out, without choosing the row", async () => {
  const id = "s:200000001";
  const star = `.search-result[data-id="${id}"] .search-star`;
  const starred = () => page.evaluate((id) => window.__maats.bus.latest("favourites")?.starred.includes(id) ?? false, id);
  try {
    await setLayer("ships", true);
    await page.waitForFunction(() => window.__maats.fleet.size().ships > 2900);
    await stopTracking();
    assert.equal(await starred(), false, "the ship is starred already");
    await page.click("#search-input");
    await page.fill("#search-input", "1111117");
    await page.waitForSelector(star);
    assert.equal(await attr(star, "aria-pressed"), "false");
    assert.equal(await attr(star, "aria-label"), "Add SILVER TESTWAVE to Favourites");
    const size = await page.locator(star).boundingBox();
    assert.ok(size.height >= 28 && size.width >= 28, `the star is ${size.width} x ${size.height} px`);
    await shot(page, FOLDER, "g-search-star");
    // A click stars it; the list stays open and the row is not chosen.
    await page.click(star);
    await until(starred, "the star in the find list did not star the ship");
    await page.waitForSelector(`${star}[aria-pressed="true"]`);
    assert.equal(await attr(star, "aria-label"), "Remove SILVER TESTWAVE from Favourites");
    assert.equal(await attr("#search", "data-open"), "true", "the star closed the list");
    assert.equal(await page.evaluate(() => window.__maats.fleet.selectedId), null, "the star chose the row");
    await shot(page, FOLDER, "g-search-star-on");
    // Again: it is taken out.
    await page.click(star);
    await until(async () => !(await starred()), "the star in the find list did not take the ship out");
    await page.waitForSelector(`${star}[aria-pressed="false"]`);
  } finally {
    if ((await attr("#search", "data-open")) === "true") {
      await page.focus("#search-input");
      await page.keyboard.press("Escape");
    }
    await page.fill("#search-input", "");
    await page.evaluate(() => document.activeElement?.blur());
  }
  nothingLeftThisPc();
  noErrors();
});
