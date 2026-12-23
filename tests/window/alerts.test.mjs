// News alerts and sinking ships in the window: the real page in headless
// Edge against the real engine with `--source fake` (docs/ARCHITECTURE.md,
// "Alerts" and "Sinking ships"). New items are made to ARRIVE with the
// engine's test-only route POST /api/test/news, which exists only with the
// fake source; its items are made up ("Test warning 1: dock workers walk out
// at the Port of Antwerp" and the like), as are the five sinking items d1 to
// d5 the fake news always holds.
//
// Nothing is staged here but one news message in k2 (marked "staged"): everything
// else the page shows is what the engine said.
//
//   cd window && npm run test:window
//
// Screenshots go to tests/artifacts/alerts/.

import assert from "node:assert/strict";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  freePort, frameTimes, launchBrowser, mapSettled, openPage, pictureFacts, shot, sleep, startTestEngine, stopEngine,
  TEST_HOME,
} from "./harness.mjs";
import { slidesSettled } from "./harness.mjs";

const FOLDER = "alerts";
const VIEWPORT = { width: 1366, height: 768 };
/** Europe and the Mediterranean: three of the sinking markers and several news circles. */
const EUROPE = { center: [14, 45], zoom: 3.4 };
const SINKING_RGB = "rgb(214, 36, 150)";
const D = (n) => (n === 5 ? `n:fake-alerts:0000000000d${n}` : `n:fake-press:0000000000d${n}`);

let port, engine, browser, page, external, errors;

const save = (name, locator) => shot(page, FOLDER, name, locator);
const text = async (selector) => (await page.textContent(selector)).replace(/\s+/g, " ").trim();
const attr = (selector, name) => page.getAttribute(selector, name);
const visible = async (selector) => { await slidesSettled(page); return page.isVisible(selector); };
const hidden = async (selector) => { await slidesSettled(page); return page.isHidden(selector); };
const tab = () => attr("#details", "data-tab");
const tracked = () => page.evaluate(() => ({ id: window.__maats.fleet.selectedId, following: window.__maats.fleet.following }));
const view = () => page.evaluate(() => {
  const { map } = window.__maats;
  return { lon: map.getCenter().lng, lat: map.getCenter().lat, zoom: map.getZoom() };
});
const sinkings = () => page.evaluate(() => window.__maats.news.sinkings());
/** The animations running on the banner right now. */
const flashing = (selector = "#alerts") => page.evaluate((selector) => document.getAnimations()
  .filter((one) => one.effect?.target === document.querySelector(selector) && one.playState === "running").length, selector);

async function until(happened, complaint, ms = 12000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, complaint);
    await sleep(100);
  }
}

function nothingLeftThisPc() {
  assert.deepEqual(external, [], "the page asked for something outside this machine");
}

/** Makes made-up items ARRIVE at the engine now; gives their ids. */
async function arrive(...kinds) {
  const answer = await page.evaluate(async (kinds) => {
    const reply = await fetch("/api/test/news", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ add: kinds }),
    });
    return { status: reply.status, body: await reply.json() };
  }, kinds);
  assert.equal(answer.status, 200, `POST /api/test/news answered ${answer.status}`);
  return answer.body.ids;
}

/** Waits for the "news" message that carries these alerts. */
const alertsArrived = (ids) => until(() => page.evaluate((ids) => {
  const held = (window.__maats.bus.latest("news")?.alerts ?? []).map((alert) => alert[0]);
  return ids.every((id) => held.includes(id));
}, ids), "the engine never sent the new alerts");

/** Puts the News side of the panel away, so that a badge has somewhere to show. */
async function panelAway() {
  if (await visible("#newspanel-close")) await page.click("#newspanel-close");
  if (await visible("#details-stop")) await page.click("#details-stop");
  await page.waitForSelector("#details", { state: "hidden" });
}

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  rmSync(join(TEST_HOME, "settings.json"), { force: true });
  // Which items were read is kept by the engine between starts: these tests begin with none read.
  rmSync(join(TEST_HOME, "news-read.json"), { force: true });
  port = await freePort();
  engine = await startTestEngine(port);
  browser = await launchBrowser();
  ({ page, external, errors } = await openPage(browser, port, VIEWPORT));
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  // The read marks this file made stay out of the shared test data folder.
  rmSync(join(TEST_HOME, "news-read.json"), { force: true });
});

test("a: switching News on floods nobody; the sinking ships have a marker of their own", async () => {
  await page.evaluate((at) => window.__maats.map.jumpTo(at), EUROPE);
  await mapSettled(page);
  await page.keyboard.press("n");
  await page.waitForSelector("#newspanel-list .news-row");
  // What is there when the layer goes on never flashes, however serious: wait past the engine's next message.
  await sleep(6500);
  assert.ok(await hidden("#alerts"), "an item that was already there raised a banner");
  assert.ok(await hidden("#tab-news-alert"));
  assert.equal(await page.evaluate(() => window.__maats.bus.latest("news").alerts.length), 0);

  // Four sinking markers (d4 has no position): never merged with the circles, slower rings of their own.
  const drawn = await sinkings();
  assert.deepEqual(drawn.map((one) => one.id).sort(), [D(1), D(2), D(3), D(5)].sort());
  const placement = Object.fromEntries(drawn.map((one) => [one.id, one.placement]));
  assert.deepEqual(placement, { [D(1)]: "headline", [D(2)]: "headline", [D(3)]: "area", [D(5)]: "source" },
    "the placements are not those of the contract (Ships is off: d1 stands in the Bay of Biscay)");
  const circles = await page.evaluate(() => window.__maats.news.spots().flatMap((spot) => spot.ids));
  assert.ok(drawn.every((one) => !circles.includes(one.id)), "a sinking is drawn as a news circle too");
  assert.equal(await page.evaluate(() => window.__maats.news.sinkingMoving()), 4);
  const first = await save("a-sinking-markers", page.locator("#map"));
  await sleep(900);
  const later = await page.locator("#map").screenshot();
  assert.ok((await pictureFacts(page, first, later)).changed > 0, "the sinking rings do not move");

  // Its card says what it is and how its place was found; a click opens it in the News tab.
  const kiel = drawn.find((one) => one.id === D(2));
  await page.mouse.move(kiel.x - 40, kiel.y - 40);
  await page.mouse.move(kiel.x, kiel.y, { steps: 4 });
  await page.waitForSelector("#hover-card", { state: "visible" });
  assert.equal(await text("#hover-card .card-name"), "Tug capsizes and sinks in the Kiel Canal");
  assert.equal(await text("#hover-card .card-kind"), "Sinking ship. Place named in the headline");
  assert.equal(await page.locator("#hover-card .card-head > svg > use").getAttribute("href"), "#i-sinking");
  await save("a-sinking-hover");
  await page.mouse.click(kiel.x, kiel.y);
  await page.waitForSelector(`#newspanel-item[data-news="${D(2)}"]`, { state: "visible" });
  assert.equal(await attr("#newspanel-item", "data-sinking"), "true");
  assert.match(await text("#newsitem-kind"), /^Sinking ship\. Press headline$/);
  assert.match(await text("#newsitem-place"), /^Place named in the headline: Kiel Canal/);
  assert.ok(await hidden("#newsitem-ship"), "a headline placement has no ship to track");
  assert.equal((await tracked()).id, null);
  await page.mouse.move(kiel.x + 200, kiel.y + 150);
  await save("a-sinking-item", page.locator("#details"));
  await page.keyboard.press("Escape");
  await page.waitForSelector("#newspanel-item", { state: "hidden" });
  nothingLeftThisPc();
});

test("b: the Sinking topic comes first; the most serious block names the sinkings first; rows carry the colour", async () => {
  await page.click("#newspanel-topics-open");
  const boxes = await page.$$eval("#newspanel-filters input[data-tag]", (all) => all.map((box) => box.dataset.tag));
  assert.equal(boxes[0], "sinking");
  assert.equal(await text('#newspanel-filters label[data-tag="sinking"]'), "Sinking 5");
  const top = await page.$$eval(".news-top-row", (rows) => rows.map((row) => [row.dataset.top, row.dataset.sinking]));
  assert.deepEqual(top.slice(0, 3), [[D(1), "true"], [D(5), "true"], [D(2), "true"]]);
  assert.equal(top.length, 5);
  assert.equal(await page.locator(".news-top-row[data-sinking=\"true\"] .news-pin use").first().getAttribute("href"), "#i-sinking");
  assert.equal(await page.locator(".news-top-row[data-sinking=\"true\"] .news-pin").first()
    .evaluate((node) => getComputedStyle(node).color), SINKING_RGB);
  // Sinking alone.
  await page.click('#newspanel-filters [data-topics="none"]');
  await page.check('#newspanel-filters input[data-tag="sinking"]');
  await until(async () => (await page.locator("#newspanel-list .news-row").count()) === 5, "the Sinking topic did not filter");
  const rows = await page.$$eval("#newspanel-list .news-row", (all) => all.map((row) => [row.dataset.sinking,
    getComputedStyle(row).borderLeftColor]));
  assert.ok(rows.every(([sinking, edge]) => sinking === "true" && edge === "rgb(214, 36, 150)"));
  await save("b-sinking-chip", page.locator("#details"));
  // The one without a place says so.
  await page.click(`#newspanel-list .news-row[data-news="${D(4)}"]`);
  await page.waitForSelector(`#newspanel-item[data-news="${D(4)}"]`, { state: "visible" });
  assert.equal(await text("#newsitem-place"), "In the list only: no position could be found");
  await page.click("#newsitem-back");
  await page.click('#newspanel-filters [data-topics="all"]');
  await page.click("#newspanel-topics-open");
  // The switch for the alerts stands beside "On the map only", on.
  assert.equal(await attr("#newspanel-alerts", "aria-pressed"), "true");
  assert.equal(await text("#newspanel-alerts"), "Alerts");
});

test("c: a serious item that ARRIVES flashes a banner, three times, then stays quiet; it takes nothing", async () => {
  await panelAway();
  await page.evaluate((at) => window.__maats.map.jumpTo(at), { center: [-40, 10], zoom: 2 });
  await mapSettled(page);
  await page.focus('#toolbar-left [data-layer="markets"]');
  const before = { view: await view(), tracked: await tracked(), tab: await tab() };
  const [id] = await arrive("serious");
  await page.waitForSelector("#alerts", { state: "visible", timeout: 12000 });
  assert.equal(await attr("#alerts", "data-severity"), "2");
  assert.equal(await attr("#alerts", "data-sinking"), "false");
  assert.equal(await attr("#alerts", "data-count"), "1");
  assert.equal(await attr("#alerts", "data-flash"), "true");
  assert.ok(await flashing() > 0, "the banner does not flash");
  assert.match(await text("#alert-title"), /^Test warning \d+: dock workers walk out at the Port of Antwerp$/);
  assert.equal(await text("#alert-meta"), "Example Shipping Daily · now");
  assert.equal(await page.locator("#alert-glyph-use").getAttribute("href"), "#i-ping");
  assert.equal(await attr("#alert-open", "data-news"), id);
  assert.equal(await attr("#alerts", "aria-live"), "polite");
  await sleep(500);
  await save("c-banner-flashing");
  // The News handle counts it, in the warning's colour, and flashes with it.
  assert.equal(await text("#dock-handle-alert"), "1");
  assert.equal(await attr("#dock-handle", "data-alert"), "true");
  assert.equal(await attr("#dock-handle", "data-alert-severity"), "2");
  // About three seconds, then it stops.
  await sleep(3200);
  assert.equal(await attr("#alerts", "data-flash"), "false");
  assert.equal(await flashing(), 0, "the banner flashes on and on");
  assert.ok(await visible("#alerts"), "the banner went with the flashing");
  await save("c-banner-quiet");
  await save("c-banner-quiet-close", page.locator("#alerts"));
  // Nothing was taken: the keyboard, the map, the tab, the tracking.
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.layer), "markets");
  assert.deepEqual(await view(), before.view);
  assert.deepEqual(await tracked(), before.tracked);
  assert.equal(await tab(), before.tab);
  assert.ok(await hidden("#details"), "the banner opened the panel");
  // Where it stands: in the Alert slot at the top of the map, where the slot's rule puts it (ui/slots.ts,
  // window.__maats.slots.alert()). At 1366 wide with the side panel closed and no note beside it that is the
  // top line, in the middle of what the News handle at the map's top right leaves free (until stage R3a puts the
  // handle in the rail); in a narrow map with notes it would be the second line, 36 px lower.
  const at = await page.evaluate(() => {
    const box = (id) => document.getElementById(id).getBoundingClientRect().toJSON();
    return {
      banner: box("alerts"), map: box("map"), strip: box("strip-top"), holder: document.getElementById("alerts").parentElement.id,
      handle: document.getElementById("dock-handle").hidden ? null : box("dock-handle"),
      scale: parseFloat(getComputedStyle(document.documentElement).fontSize) / 13, said: window.__maats.slots.alert(),
    };
  });
  assert.equal(at.holder, "slot-alert");
  assert.equal(at.said.shows, "alerts");
  assert.equal(at.said.line, "top", JSON.stringify(at.said));
  assert.ok(Math.abs(at.banner.top - at.map.top - at.said.top) <= 1 && Math.abs(at.banner.left - at.map.left - at.said.left) <= 1
    && Math.abs(at.banner.width - at.said.width) <= 1, `the banner stands at ${JSON.stringify(at.banner)}, the slot says ${JSON.stringify(at.said)}`);
  assert.ok(at.banner.top >= at.strip.bottom && at.banner.top - at.map.top <= (8 + 36) * at.scale + 1);
  assert.ok(at.banner.left >= at.map.left && at.banner.right <= at.map.right);
  assert.ok(at.handle, "the News handle is not in sight with News on and the side panel closed");
  assert.ok(at.banner.right <= at.handle.left - 8 * at.scale + 0.5, `the banner (to ${at.banner.right}) runs onto the News handle (from ${at.handle.left})`);
  const reserve = Math.ceil(at.handle.width + 8 * at.scale);
  assert.ok(Math.abs((at.banner.left + at.banner.right) / 2 - (at.map.left + at.map.right - reserve) / 2) <= 1.5,
    `the banner is off the middle of the free top line: ${JSON.stringify([at.banner, at.handle, at.map])}`);
  nothingLeftThisPc();
});

test("d: a click on the banner opens the item in the News tab and takes the map there", async () => {
  const id = await attr("#alert-open", "data-news");
  const where = await page.evaluate((id) => window.__maats.bus.latest("news").alerts.find((one) => one[0] === id), id);
  await page.click("#alert-open");
  await page.waitForSelector(`#newspanel-item[data-news="${id}"]`, { state: "visible" });
  assert.equal(await tab(), "news");
  assert.ok(await hidden("#alerts"), "the banner stayed after its alert was opened");
  assert.ok(await hidden("#dock-handle-alert"));
  assert.equal(await attr("#tab-news", "data-alert"), "false");
  await page.waitForFunction(() => !window.__maats.map.isMoving());
  const now = await view();
  assert.ok(now.zoom >= 5 - 0.01, `the map is at zoom ${now.zoom}, not in to at least 5`);
  assert.ok(Math.abs(now.lat - where[8]) < 0.5 && Math.abs(now.lon - where[9]) < 0.5, "the map did not go to the item");
  assert.equal((await tracked()).id, null);
  await mapSettled(page);
  await save("d-opened-from-banner");
});

test("e: several at once share one banner that opens into a short list; Esc in the banner puts it away and does nothing else", async () => {
  await page.evaluate((at) => window.__maats.map.jumpTo(at), EUROPE);
  await page.click("#tab-details");
  const ids = await arrive("serious", "severe", "notice");
  await page.waitForFunction(() => document.getElementById("alerts").dataset.count === "2", null, { timeout: 12000 });
  // A notice does not alert; the red one sets the colour.
  assert.equal(await text("#alert-title"), "2 new alerts");
  assert.equal(await attr("#alerts", "data-severity"), "3");
  assert.ok(await hidden("#alert-meta"));
  assert.equal(await text("#tab-news-alert"), "2");
  assert.equal(await attr("#tab-news", "data-alert-severity"), "3");
  await save("e-two-alerts");
  await page.click("#alert-more");
  assert.equal(await attr("#alert-more", "aria-expanded"), "true");
  const listed = await page.$$eval("#alert-list .alert-row", (rows) => rows.map((row) => [row.dataset.news, row.dataset.severity]));
  assert.deepEqual(listed.map(([one]) => one).sort(), [ids[0], ids[1]].sort());
  assert.ok(!listed.some(([one]) => one === ids[2]), "a notice is in the alerts");
  await save("e-two-alerts-open");
  // A row opens its item; the other stays, alone now.
  await page.click(`#alert-list .alert-row[data-news="${ids[1]}"]`);
  await page.waitForSelector(`#newspanel-item[data-news="${ids[1]}"]`, { state: "visible" });
  assert.equal(await attr("#alerts", "data-count"), "1");
  assert.match(await text("#alert-title"), /^Test warning \d+: dock workers walk out at the Port of Antwerp$/);
  // Esc with the keyboard in the banner: the banner goes, the item stays open.
  await page.focus("#alert-close");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#alerts", { state: "hidden" });
  assert.ok(await visible("#newspanel-item"), "Esc in the banner also closed the news item");
  assert.equal(await tab(), "news");
  await page.keyboard.press("Escape");   // now the usual: back to the list
  await page.waitForSelector("#newspanel-item", { state: "hidden" });
  nothingLeftThisPc();
});

test("f: a sinking ship always alerts, in its own colour; it stands at the ship, which can be tracked from the item", async () => {
  await page.keyboard.press("s");
  await page.waitForFunction(() => window.__maats.fleet.size().ships > 2900);
  // d1 names SILVER TESTWAVE: with Ships on it moves to the ship within fifteen seconds.
  await until(async () => (await sinkings()).find((one) => one.id === D(1))?.placement === "ship",
    "d1 did not move to the ship it names", 25000);
  const d1 = (await sinkings()).find((one) => one.id === D(1));
  assert.ok(Math.abs(d1.lat - 45.8) < 0.1 && Math.abs(d1.lon + 6.2) < 0.1);
  await panelAway();
  const [id] = await arrive("sinking-ship");
  await page.waitForSelector("#alerts", { state: "visible", timeout: 12000 });
  assert.equal(await attr("#alerts", "data-sinking"), "true");
  assert.equal(await page.locator("#alert-glyph-use").getAttribute("href"), "#i-sinking");
  assert.equal(await page.locator("#alerts").evaluate((node) => getComputedStyle(node).borderLeftColor), SINKING_RGB);
  assert.match(await text("#alert-title"), /^Test sinking \d+: 'Northern Tester' taking on water off Singapore$/);
  assert.equal(await attr("#dock-handle", "data-alert-sinking"), "true");
  await sleep(400);
  await save("f-sinking-banner");
  await until(async () => (await sinkings()).some((one) => one.id === id && one.placement === "ship"),
    "the new sinking is not at the ship", 25000);
  const marker = (await sinkings()).find((one) => one.id === id);
  assert.ok(Math.abs(marker.lat - 1.2) < 0.1 && Math.abs(marker.lon - 103.9) < 0.1);
  await page.click("#alert-open");
  await page.waitForSelector(`#newspanel-item[data-news="${id}"]`, { state: "visible" });
  assert.match(await text("#newsitem-place"), /^Position: last known position of NORTHERN TESTER, (just now|\d+ min old)/);
  await page.waitForSelector("#newsitem-ship", { state: "visible" });
  assert.equal(await text("#newsitem-ship-text"), "Track NORTHERN TESTER");
  await page.waitForFunction(() => !document.getElementById("newsitem-ship").disabled);
  await mapSettled(page);
  await save("f-sinking-item", page.locator("#details"));
  await page.click("#newsitem-ship");
  await until(async () => (await tracked()).id === "s:200000002", "Track did not track the ship", 8000);
  assert.equal(await tab(), "details");
  await mapSettled(page);
  await save("f-tracking-the-ship");

  // Something tracked: a new alert takes nothing from it, and the map stays with the ship.
  const [serious] = await arrive("serious");
  await page.waitForSelector("#alerts", { state: "visible", timeout: 12000 });
  assert.equal(await attr("#alert-open", "data-news"), serious);
  assert.deepEqual(await tracked(), { id: "s:200000002", following: true });
  assert.equal(await tab(), "details");
  await page.click("#alert-open");
  await page.waitForSelector(`#newspanel-item[data-news="${serious}"]`, { state: "visible" });
  await sleep(1200);
  assert.deepEqual(await tracked(), { id: "s:200000002", following: true }, "opening an alert took the tracking");
  const apart = await page.evaluate(() => {
    const { map, fleet } = window.__maats;
    const ship = map.project(fleet.positionOf("s:200000002")), middle = map.project(map.getCenter());
    return Math.hypot(ship.x - middle.x, ship.y - middle.y);
  });
  assert.ok(apart < 40, `the map left the ship it follows: ${apart.toFixed(0)} px`);
  await page.click("#tab-details");
  await page.click("#details-stop");
  // Ships off again: d1 keeps the ship's LAST known position.
  await page.keyboard.press("s");
  await page.waitForFunction(() => window.__maats.fleet.size().ships === 0);
  await sleep(1000);
  assert.equal((await sinkings()).find((one) => one.id === D(1))?.placement, "ship");
  nothingLeftThisPc();
});

test("g: every placement says which it is", async () => {
  await page.evaluate((at) => window.__maats.map.jumpTo(at), EUROPE);
  const ids = await arrive("sinking-place", "sinking-area", "sinking-list");
  await alertsArrived(ids);
  const words = {};
  for (const [index, id] of ids.entries()) {
    await page.evaluate((id) => window.__maats.bus.emit("news:select", { id, from: "list" }), id);
    await page.waitForSelector(`#newspanel-item[data-news="${id}"]`, { state: "visible" });
    await until(async () => (await text("#newsitem-title")).startsWith("Test sinking"), "the item never showed");
    words[index] = await text("#newsitem-place");
  }
  assert.match(words[0], /^Place named in the headline: Kiel Canal/);
  assert.match(words[1], /^Approximate sea area: Sea off Cyprus/);
  assert.equal(words[2], "In the list only: no position could be found");
  const drawn = (await sinkings()).flatMap((one) => one.ids);
  assert.ok(drawn.includes(ids[0]) && drawn.includes(ids[1]) && !drawn.includes(ids[2]));
  // They raised one banner of three, in the sinking colour.
  assert.equal(await attr("#alerts", "data-count"), "3");
  assert.equal(await attr("#alerts", "data-sinking"), "true");
  await page.click("#alert-close");
  await page.waitForSelector("#alerts", { state: "hidden" });
  await page.keyboard.press("Escape");
});

test("h: with alerts switched off nothing shows (a sinking neither), but the tab still counts", async () => {
  if (!(await visible("#newspanel-alerts"))) await page.click("#tab-news");
  await page.click("#newspanel-alerts");
  await until(async () => (await attr("#newspanel-alerts", "aria-pressed")) === "false", "the switch did not turn off");
  const saved = await page.evaluate(async () => (await (await fetch("/api/state")).json()).settings.news_alerts);
  assert.equal(saved, false, "the setting was not saved");
  await panelAway();
  const ids = await arrive("severe", "sinking-area");
  await alertsArrived(ids);
  await sleep(600);
  assert.ok(await hidden("#alerts"), "a banner showed with the alerts switched off");
  assert.equal(await text("#dock-handle-alert"), "2");
  assert.equal(await attr("#dock-handle", "data-flash"), "false", "the handle flashed with alerts off");
  await save("h-alerts-off");
  await page.click("#dock-handle");
  assert.ok(await hidden("#dock-handle-alert"));
  await page.click("#newspanel-alerts");
  await until(async () => (await attr("#newspanel-alerts", "aria-pressed")) === "true", "the switch did not turn on again");
});

test("i: with reduced motion nothing flashes: a steady, thicker edge for those seconds; the sinking rings stand still", async () => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await panelAway();
  await arrive("severe");
  await page.waitForSelector("#alerts", { state: "visible", timeout: 12000 });
  assert.equal(await attr("#alerts", "data-flash"), "true");
  assert.equal(await flashing(), 0, "something flashes with reduced motion");
  assert.equal(await flashing("#dock-handle"), 0);
  const edge = await page.locator("#alerts").evaluate((node) => parseFloat(getComputedStyle(node).borderLeftWidth));
  assert.ok(edge >= 7, `the steady edge is ${edge} px`);
  await save("i-reduced-motion-banner");
  await page.click("#alert-close");
  assert.equal(await page.evaluate(() => window.__maats.news.sinkingMoving()), 0);
  await page.evaluate((at) => window.__maats.map.jumpTo(at), EUROPE);
  await mapSettled(page);
  const first = await page.locator("#map").screenshot();
  await sleep(900);
  const later = await page.locator("#map").screenshot();
  assert.equal((await pictureFacts(page, first, later)).changed, 0, "something on the map moves with reduced motion");
  await page.emulateMedia({ reducedMotion: "no-preference" });
});

test("j: the markers cost no frames to speak of", async () => {
  await page.evaluate((at) => window.__maats.map.jumpTo(at), EUROPE);
  await mapSettled(page);
  const withMarkers = await frameTimes(page, 4);
  console.log(`frames with ${(await sinkings()).length} sinking markers and the news circles: `
    + `median ${withMarkers.median.toFixed(1)} ms, 99th percentile ${withMarkers.p99.toFixed(1)} ms`);
  assert.ok(withMarkers.median <= 20, `the median frame took ${withMarkers.median.toFixed(1)} ms`);
});

test("k: a reload floods nobody either: the alerts already listed are only remembered", async () => {
  // Something arrives, so that the engine's list of alerts is not empty when the page comes back.
  const ids = await arrive("serious");
  await alertsArrived(ids);
  await page.reload();
  await page.evaluate(() => window.__maats.ready);
  await until(() => page.evaluate(() => (window.__maats.bus.latest("news")?.alerts ?? []).length > 0),
    "the engine's alerts did not come with the first message");
  await sleep(6000);
  assert.ok(await hidden("#alerts"), "a reload raised a banner for alerts that were already there");
  assert.ok(await hidden("#tab-news-alert"));
});

test("k2: a severe alert the engine stops listing (after its 10 minutes) stays until dismissed; a warning goes", async () => {
  // staged: one news message handed to the page's bus with two made-up alerts the engine never
  // listed, as if they had come ten minutes ago; the engine's next real message no longer has them.
  await page.evaluate(() => {
    const { bus } = window.__maats;
    const brief = bus.latest("news");
    const now = Date.now() / 1000;
    const made = (id, severity, title) => [id, severity, "press", title, "Example Shipping Daily", now - 60, now, false, null, null];
    bus.emit("news", { ...brief, alerts: [
      made("n:fake-press:00000000f0a1", 3, "Staged severe: made-up storm TESTTHREE"),
      made("n:fake-press:00000000f0a2", 2, "Staged warning: made-up strike at a made-up port"),
      ...brief.alerts] });
  });
  await page.waitForSelector("#alerts", { state: "visible" });
  assert.equal(await text("#alert-title"), "2 new alerts");
  const before = await page.evaluate(() => window.__maats.bus.latest("news"));
  await arrive("notice");      // not an alert, but the engine sends a new message for it
  await until(() => page.evaluate((rev) => window.__maats.bus.latest("news").rev !== rev, before.rev),
    "the engine sent no new news message");
  await sleep(300);
  assert.ok(await visible("#alerts"), "the severe alert left with the engine's list");
  assert.equal(await text("#alert-title"), "Staged severe: made-up storm TESTTHREE");
  assert.equal(await attr("#alerts", "data-severity"), "3");
  await page.click("#alert-close");
  await page.waitForSelector("#alerts", { state: "hidden" });
});

test("l: News off takes the markers, the banner and the badges away", async () => {
  await arrive("severe");
  await page.waitForSelector("#alerts", { state: "visible", timeout: 12000 });
  await page.keyboard.press("n");
  await page.waitForSelector("#alerts", { state: "hidden" });
  assert.deepEqual(await sinkings(), []);
  assert.ok(await hidden("#dock-handle"));
  assert.equal(await attr("#tab-news", "data-alert"), "false");
});

test("z: nothing left this PC and the page reported no errors", async () => {
  nothingLeftThisPc();
  assert.deepEqual(errors, []);
});
