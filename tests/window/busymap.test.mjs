// Busy places on the map (docs/ARCHITECTURE.md, "Busy places on the map"): the real page in headless Edge against the
// real engine with --source fake, whose made-up news names made-up countries of the made-up outlines and made-up
// waters of the built-in list.
//
//   a. News on: a soft ring at each of the ten busiest places, busiest first; only the count tags can be pointed at;
//   b. the rings' sizes as the ring layers draw them follow the counts (equal counts, equal rings);
//   c. the pointer on Greece's tag: the hover card says its name, count and how serious its most serious story is,
//      never a headline;
//   d. with the news side closed, a click on Greece's tag brings the News tab with Greece's news on the map and in
//      the list, by way of Busiest places; "Back to busiest places" puts the keyboard on Greece's row;
//   e. a right-click on the tag names it ("On the map: Greece"), and Open its card opens its news;
//   e2. a tag clicked, then the Details tab chosen before the place's news comes: nothing is closed or moved;
//   e3. Back after a tag's click, with an older list without the place on show: the keyboard goes on to its row
//      when the fresh list comes;
//   f. Watch on Greece's row: the Watched areas block asks its name with Greece's box, Enter saves it; areas.json
//      holds no headline; Watch on a sea says that only the waters near its point are watched;
//   f2. the keyboard stays on a Watch button, and on a row's button, when the list is rebuilt;
//   f3. Watch while an area is being named or drawn is refused, and what was named or drawn is kept;
//   f4. Watch at the 20 areas the app keeps is refused, and no naming step opens;
//   f5. Watch on a place that reaches a pole says why in the view's line, and offers nothing;
//   g. the switch in Settings, News: off takes the rings away and stops the asks; on brings them back;
//   g2. news changes in a row: the map asks the engine at most once every 15 seconds;
//   h. closer in than zoom 7 only the tags are drawn;
//   i. News off and on: no rings, then the rings again;
//   j. no page-policy violation, nothing left this PC, no error.
//
// A data folder of its own (a COPY of the test map pack, deleted afterwards). Every headline and place here is made
// up. Screenshots go to tests/artifacts/busymap/.
//
//   cd window && node --test --test-concurrency=1 --test-timeout=600000 ../tests/window/busymap.test.mjs

import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  freePort, goTo, launchBrowser, mapSettled, openPage, shot, sleep, slidesSettled, startTestEngine, stopEngine,
  TEST_HOME,
} from "./harness.mjs";

const FOLDER = "busymap";
const VIEWPORT = { width: 1366, height: 768 };
const NEWS = '#toolbar-left [data-layer="news"]';
const E = (n) => `n:fake-press:0000000000e${n}`;
/** The ten busiest places of the made-up news with every topic ticked, and their counts. */
const TEN = [["GR", 3], ["FR", 2], ["NL", 2], ["NO", 2], ["w:south-china-sea", 1], ["w:bay-of-biscay", 1],
  ["w:kiel-canal", 1], ["w:sea-off-malta-approximate-area", 1], ["w:singapore-strait", 1], ["FI", 1]];
const GREECE_BOX = [19.4, 37.9, 26.5, 41.7];
const HEADLINE = /ferry crews|Example Shipping Daily/i;

let port, home, engine, browser, page, external, errors;
/** The addresses of the engine's busiest routes the page asked, in order. */
const asked = [];

async function prepare(p) {
  await p.addInitScript(() => {
    window.__policy = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      window.__policy.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
  });
  p.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/news/busiest")) asked.push(decodeURIComponent(path));
  });
}

// ---------------------------------------------------------------- helpers

const text = async (selector) => ((await page.textContent(selector)) ?? "").replace(/\s+/g, " ").trim();
const attr = (selector, name) => page.getAttribute(selector, name);
const hidden = async (selector) => { await slidesSettled(page); return page.isHidden(selector); };
const engineState = () => page.evaluate(async () => (await (await fetch("/api/state")).json()));
const engineGet = (path) => page.evaluate(async (path) => {
  const reply = await fetch(path, { headers: { "X-MAATS-Page": "1" }, cache: "no-store" });
  return { status: reply.status, body: await reply.json().catch(() => null) };
}, path);
const pointerAway = () => page.mouse.move(30, 700);
const probe = () => page.evaluate(() => window.__maats.busyMap());
const deckIds = () => page.evaluate(() => window.__maats.fleet.overlay._deck.props.layers.map((layer) => layer.id));
const rowIds = () => page.$$eval("#newspanel-list .news-row", (rows) => rows.map((row) => row.dataset.news));
const focused = () => page.evaluate(() => ({ place: document.activeElement?.dataset?.place ?? null,
  watch: document.activeElement?.dataset?.watch ?? null, id: document.activeElement?.id ?? "" }));
const menu = () => page.evaluate(() => window.__maats.contextMenu.now());
const pageAsk = (method, path, body) => page.evaluate(async ([method, path, body]) => {
  const headers = { "X-MAATS-Page": "1" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const reply = await fetch(path, { method, headers, cache: "no-store",
    body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: reply.status, body: await reply.json().catch(() => null) };
}, [method, path, body]);
/** A made-up change of the news (a new `rev`): the busiest view and the rings ask again. */
const newsChanged = () => page.evaluate(() => {
  const { bus } = window.__maats;
  const now = bus.latest("news");
  bus.emit("news", { ...now, rev: now.rev + 1 });
});
const BUSIEST = "**/api/news/busiest";
const OFFER_BUSY = "Finish the area you are drawing or naming first.";
const watchOf = (key) => `#newspanel-busiest-list [data-watch="${key}"]`;

async function until(happened, complaint, ms = 15000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, typeof complaint === "function" ? await complaint() : complaint);
    await sleep(50);
  }
}

async function newsLayer(on) {
  if ((await attr(NEWS, "aria-pressed")) !== String(on)) {
    await pointerAway();
    await page.keyboard.press("n");
  }
  await until(async () => (await engineState()).layers.news === on, `the News layer did not go ${on ? "on" : "off"}`);
  await until(async () => (await attr(NEWS, "aria-pressed")) === String(on), "the switch did not follow");
}

async function ringsAre(expected, ms = 15000) {
  await until(async () => JSON.stringify((await probe()).rings.map((ring) => [ring.key, ring.count]))
    === JSON.stringify(expected), async () => `the rings are ${JSON.stringify((await probe()).rings.map((ring) => ring.key))}`, ms);
}

/**
 * Where a place's count tag can be pointed at, in page pixels: just above its ring, where the overlay picks the tag
 * (and what a click there would mean is that tag, as the right-click menu finds it).
 */
async function tagAt(key) {
  const found = await page.evaluate((key) => {
    const { map, fleet, busyMap } = window.__maats;
    const now = busyMap();
    const ring = now.rings.find((one) => one.key === key);
    if (!ring) return null;
    const corner = map.getContainer().getBoundingClientRect();
    const here = map.project([ring.lon, ring.lat]);
    const bottom = here.y - ring.radius - 3 * now.scale;
    for (let up = 2; up <= 16 * now.scale; up += 1) {
      const y = bottom - up;
      const picked = fleet.pickAt(here.x, y).target;
      if (picked.kind === "thing" && picked.layerId.startsWith("busy-counts")) {
        return { x: corner.left + here.x, y: corner.top + y, name: picked.name ?? null };
      }
    }
    return null;
  }, key);
  assert.ok(found, `${key}'s tag cannot be pointed at`);
  return found;
}

// ---------------------------------------------------------------- the tests

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  home = mkdtempSync(join(tmpdir(), "maats-busymap-"));
  cpSync(join(TEST_HOME, "packs"), join(home, "packs"), { recursive: true });
  port = await freePort();
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  ({ page, external, errors } = await openPage(browser, port, VIEWPORT, prepare));
  await goTo(page, 15, 45, 2.6);
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  if (home) rmSync(home, { recursive: true, force: true });
});

test("a: News on: a ring at each of the ten busiest places, busiest first; only the tags can be pointed at", async () => {
  assert.equal((await probe()).on, false);
  assert.deepEqual((await probe()).rings, []);
  assert.equal(asked.length, 0, "the busiest places were asked while News was off");
  await newsLayer(true);
  await ringsAre(TEN);
  const now = await probe();
  assert.equal(now.on, true);
  assert.equal(now.rings[0].name, "Greece");
  assert.equal(now.rings.find((ring) => ring.key === "w:sea-off-malta-approximate-area").name, "Sea off Malta");
  assert.ok(asked.every((path) => path === "/api/news/busiest"), `asked ${JSON.stringify(asked)}`);
  await mapSettled(page);
  const ids = await deckIds();
  for (const id of ["busy-glow", "busy-rings", "busy-counts"]) assert.ok(ids.includes(id), `no ${id} layer`);
  // Under the news circles: drawn before them.
  if (ids.includes("news-dots")) assert.ok(ids.indexOf("busy-counts") < ids.indexOf("news-dots"));
  const pickable = await page.evaluate(() => Object.fromEntries(window.__maats.fleet.overlay._deck.props.layers
    .filter((layer) => layer.id.startsWith("busy-")).map((layer) => [layer.id, layer.props.pickable])));
  assert.deepEqual(pickable, { "busy-glow": false, "busy-rings": false, "busy-counts": true });
  // No headline on the map's side: the tags are counts, the names are the places'.
  const words = await page.evaluate(() => JSON.stringify(window.__maats.busyMap()));
  assert.doesNotMatch(words, HEADLINE);
  await pointerAway();
  await shot(page, FOLDER, "a-rings");
});

test("b: the rings' sizes, as the ring layers draw them, follow the counts", async () => {
  await mapSettled(page);
  const { rings, scale } = await probe();
  // What the busy-rings and busy-glow layers draw: their own radius of each of their rows.
  const drawn = await page.evaluate(() => {
    const layers = window.__maats.fleet.overlay._deck.props.layers;
    const ringLayer = layers.find((layer) => layer.id === "busy-rings");
    const glowLayer = layers.find((layer) => layer.id === "busy-glow");
    return ringLayer.props.data.map((row) => ({ key: row.place.key, count: row.place.count,
      radius: ringLayer.props.getRadius(row), glow: glowLayer.props.getRadius(row) }));
  });
  assert.equal(drawn.length, TEN.length);
  drawn.sort((a, b) => b.count - a.count);
  assert.equal(drawn[0].key, "GR");
  assert.equal(drawn[0].radius, 44 * scale);
  for (let i = 1; i < drawn.length; i++) {
    const [before, now] = [drawn[i - 1], drawn[i]];
    if (before.count === now.count) assert.equal(now.radius, before.radius, `${now.key} and ${before.key}`);
    else assert.ok(now.radius < before.radius, `${now.key} is not smaller than ${before.key}`);
  }
  assert.ok(drawn.every((row) => row.radius >= 14 * scale && row.glow === row.radius + 5 * scale));
  // The probe tells what is drawn.
  for (const row of drawn) assert.equal(rings.find((ring) => ring.key === row.key).radius, row.radius, row.key);
});

test("c: the pointer on Greece's tag: its name, count and how serious, never a headline", async () => {
  await goTo(page, 22, 39, 4);
  const at = await tagAt("GR");
  assert.equal(at.name, "Greece");
  await page.mouse.move(at.x, at.y);
  await until(async () => (await probe()).hovered === "GR", "the pointer over the tag found nothing");
  await until(async () => !(await page.isHidden("#hover-card")), "no hover card");
  assert.equal(await text("#hover-card .card-name"), "Greece");
  assert.equal(await text("#hover-card .card-kind"), "3 stories in the last 24 hours, most serious a warning.");
  assert.doesNotMatch(await text("#hover-card"), HEADLINE);
  assert.match(await text("#hover-card"), /Click for its news/);
  await shot(page, FOLDER, "c-hover");
  await pointerAway();
  await until(async () => (await probe()).hovered === null, "the hover stayed");
  await until(async () => await page.isHidden("#hover-card"), "the hover card stayed");
});

test("d: a click on the tag: the News tab with Greece's news; Back puts the keyboard on Greece's row", async () => {
  // The news side closed, on the newest news.
  await page.click("#newspanel-close");
  await until(async () => (await attr("#tab-news", "aria-selected")) !== "true" || (await hidden("#newspanel")),
    "the news side did not close");
  assert.equal(await attr("#newspanel-view-newest", "aria-pressed"), "true");
  const at = await tagAt("GR");
  await page.mouse.click(at.x, at.y);
  await until(async () => (await text("#newspanel-title")) === "News for Greece", "Greece's news did not come");
  assert.equal(await attr("#tab-news", "aria-selected"), "true");
  assert.equal(await attr("#newspanel-view-busiest", "aria-pressed"), "true");
  await until(async () => JSON.stringify(await rowIds()) === JSON.stringify([E(1), E(2), E(3)]),
    async () => `Greece's list shows ${JSON.stringify(await rowIds())}`);
  assert.ok(asked.includes("/api/news/busiest/GR"));
  assert.equal(await text("#newspanel-area-back"), "Back to busiest places");
  assert.deepEqual(await page.evaluate(() => window.__maats.news.area()), { active: true, pins: 3 });
  await until(async () => (await page.evaluate(() => window.__maats.places.shown()))?.label === "Greece",
    "the map does not show Greece's name");
  const shown = await page.evaluate(() => window.__maats.places.shown());
  assert.deepEqual(shown.bbox, GREECE_BOX);
  assert.equal((await probe()).chosen, "GR");
  await mapSettled(page);
  await shot(page, FOLDER, "d-greece");
  // The way back: the busiest places (asked for the first time now), the keyboard on Greece's row.
  await page.focus("#newspanel-area-back");
  await page.keyboard.press("Enter");
  await until(async () => !(await hidden("#newspanel-busiest")), "the busiest places did not come");
  await until(async () => (await focused()).place === "GR", async () => `the keyboard is on ${JSON.stringify(await focused())}`);
  assert.equal((await probe()).chosen, null);
});

test("e: a right-click on the tag names it, and Open its card opens its news", async () => {
  await until(async () => (await page.evaluate(() => window.__maats.places.shown())) === null, "Greece's name stayed");
  await mapSettled(page);
  const at = await tagAt("GR");
  await page.mouse.move(at.x, at.y);
  await page.mouse.click(at.x, at.y, { button: "right" });
  await until(async () => (await menu()).open, async () => `no menu opened: ${JSON.stringify(await menu())}`, 6000);
  assert.equal((await menu()).title, "On the map: Greece");
  await page.locator("#context-menu .menu-item", { hasText: "Open its card" }).first().click();
  await until(async () => (await text("#newspanel-title")) === "News for Greece", "Open its card did not open Greece's news");
  await page.click("#newspanel-area-back");
  await until(async () => !(await hidden("#newspanel-busiest")), "the busiest places did not come back");
});

test("e2: a tag clicked, then the Details tab chosen before the place's news comes: nothing is closed or moved", async () => {
  await goTo(page, 22, 39, 4);
  await mapSettled(page);
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const route = "**/api/news/busiest/GR";
  await page.route(route, async (one) => { await held; await one.continue(); });
  try {
    const before = asked.filter((path) => path === "/api/news/busiest/GR").length;
    const answered = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/news/busiest/GR");
    const at = await tagAt("GR");
    await page.mouse.click(at.x, at.y);
    await until(() => asked.filter((path) => path === "/api/news/busiest/GR").length > before, "Greece's news was not asked for");
    // The user moves on while the engine counts.
    await page.click("#tab-details");
    await until(async () => (await attr("#tab-details", "aria-selected")) === "true", "the Details tab did not come");
    release();
    await answered;
    await sleep(600);
    assert.equal(await attr("#tab-details", "aria-selected"), "true", "the News tab came back");
    assert.notEqual(await text("#newspanel-title"), "News for Greece");
    assert.equal((await probe()).chosen, null);
    assert.equal(await page.evaluate(() => window.__maats.places.shown()), null, "the map went to Greece");
  } finally {
    release();
    await page.unroute(route);
  }
  await page.click("#tab-news");
  await until(async () => !(await hidden("#newspanel-busiest")), "the busiest places did not come back");
});

test("e3: Back after a tag's click, an older list without the place on show: its row once the fresh list comes", async () => {
  const KEY = "w:singapore-strait";
  // The view's list without the Singapore Strait (made up from the engine's own answer); the rings keep it.
  const real = (await engineGet("/api/news/busiest")).body;
  assert.ok(real.places.some((place) => place.key === KEY));
  const without = { ...real, places: real.places.filter((place) => place.key !== KEY) };
  await page.route(BUSIEST, (route) => route.fulfill({ status: 200, contentType: "application/json",
    body: JSON.stringify(without) }));
  await page.click("#newspanel-view-newest");
  await page.click("#newspanel-view-busiest");
  await until(async () => (await page.$(`#newspanel-busiest-list [data-place="${KEY}"]`)) === null
    && (await page.$('#newspanel-busiest-list [data-place="GR"]')) !== null, "the older list did not come");
  await page.unroute(BUSIEST);
  // The rings ask again, and have it.
  await page.evaluate(() => window.__maats.bus.emit("busy:stale", { key: "GR" }));
  await ringsAre(TEN);
  await goTo(page, 106, 4, 4);
  await mapSettled(page);
  const at = await tagAt(KEY);
  await page.mouse.click(at.x, at.y);
  await until(async () => (await text("#newspanel-title")) === "News for Singapore Strait",
    async () => `the title is ${await text("#newspanel-title")}`);
  // The older list is still the view's: Back shows it and asks again.
  assert.equal(await page.$(`#newspanel-busiest-list [data-place="${KEY}"]`), null);
  await page.focus("#newspanel-area-back");
  await page.keyboard.press("Enter");
  await until(async () => !(await hidden("#newspanel-busiest")), "the busiest places did not come");
  await until(async () => (await focused()).place === KEY, async () => `the keyboard is on ${JSON.stringify(await focused())}`);
  await goTo(page, 15, 45, 2.6);
});

test("f: Watch: Greece's box named and saved in Watched areas; a sea's waters near its point only", async () => {
  const watch = '#newspanel-busiest-list [data-watch="GR"]';
  assert.equal(await text(watch), "Watch");
  assert.equal(await attr(watch, "aria-label"), "Watch this area: Greece");
  assert.equal(await attr(watch, "data-tip"), "Watch this area");
  await page.focus(watch);
  await page.keyboard.press("Enter");
  await until(async () => (await attr("#newspanel-watch", "data-state")) === "naming", "the naming step did not come");
  assert.equal(await page.inputValue("#newspanel-watch-name"), "Greece");
  assert.equal((await focused()).id, "newspanel-watch-name");
  assert.equal(await text("#newspanel-watch-said"), "The area is the box round Greece, so news close by counts too.");
  await shot(page, FOLDER, "f-naming");
  await page.keyboard.press("Enter");
  await until(async () => (await engineGet("/api/areas")).body.areas.some((area) => area.name === "Greece"),
    "the area was not saved");
  const area = (await engineGet("/api/areas")).body.areas.find((one) => one.name === "Greece");
  assert.deepEqual(area.shape, { box: GREECE_BOX });
  await until(async () => (await text("#newspanel-watch-said")) === "Now watching Greece.", "it did not say so");
  await until(async () => (await page.evaluate(() => window.__maats.watchedAreas().areas.map((one) => one.name)))
    .includes("Greece"), "the area is not on the map");
  const kept = readFileSync(join(home, "areas.json"), "utf8");
  assert.doesNotMatch(kept, HEADLINE);
  assert.doesNotMatch(kept, /title|publisher/);
  // A sea: its point's waters only, said in the naming step. Escape leaves it unsaved.
  await page.click('#newspanel-busiest-list [data-watch="w:sea-off-malta-approximate-area"]');
  await until(async () => (await attr("#newspanel-watch", "data-state")) === "naming", "the naming step did not come");
  assert.equal(await page.inputValue("#newspanel-watch-name"), "Sea off Malta");
  assert.equal(await text("#newspanel-watch-said"),
    "Only the waters near its point are watched. To watch the whole sea, draw a larger area.");
  await page.keyboard.press("Escape");
  await until(async () => (await attr("#newspanel-watch", "data-state")) === "list", "Escape did not leave the naming step");
  assert.equal((await engineGet("/api/areas")).body.areas.length, 1);
});

test("f2: the keyboard stays on a Watch button, and on a row's button, when the list is rebuilt", async () => {
  let bump = 0;
  await page.route(BUSIEST, async (route) => {
    const reply = await route.fetch();
    const body = await reply.json();
    // One more story counted each time: the list says something new and is rebuilt.
    body.stories += bump;
    await route.fulfill({ response: reply, json: body });
  });
  try {
    for (const [selector, which] of [[watchOf("GR"), "watch"], ['#newspanel-busiest-list [data-place="FR"]', "place"]]) {
      await page.focus(selector);
      await page.evaluate(() => { for (const one of document.querySelectorAll("#newspanel-busiest-list button")) one.dataset.old = "1"; });
      bump++;
      await newsChanged();
      await until(async () => (await page.$("#newspanel-busiest-list [data-old]")) === null, "the list was not rebuilt");
      const now = await focused();
      assert.equal(now[which], which === "watch" ? "GR" : "FR", JSON.stringify(now));
      assert.equal(now[which === "watch" ? "place" : "watch"], null, JSON.stringify(now));
    }
  } finally {
    await page.unroute(BUSIEST);
  }
  await newsChanged();
});

test("f3: Watch while an area is being named or drawn is refused; what was named or drawn is kept", async () => {
  const sea = "w:sea-off-malta-approximate-area";
  // Naming: the sea offered, a name of the user's own typed, then Greece's Watch.
  await page.click(watchOf(sea));
  await until(async () => (await attr("#newspanel-watch", "data-state")) === "naming", "the naming step did not come");
  await page.fill("#newspanel-watch-name", "My sea");
  await page.click(watchOf("GR"));
  await until(async () => (await text("#newspanel-watch-said")) === OFFER_BUSY, async () => `it says ${await text("#newspanel-watch-said")}`);
  assert.equal(await attr("#newspanel-watch", "data-state"), "naming");
  assert.equal(await page.inputValue("#newspanel-watch-name"), "My sea");
  await page.focus("#newspanel-watch-name");
  await page.keyboard.press("Enter");
  await until(async () => (await engineGet("/api/areas")).body.areas.some((area) => area.name === "My sea"),
    "the named area was not saved");
  const kept = (await engineGet("/api/areas")).body.areas.find((area) => area.name === "My sea");
  // The sea's own box round Malta, not Greece's.
  const [west, south, east, north] = kept.shape.box;
  assert.ok(west < 14.5 && 14.5 < east && south < 36 && 36 < north, JSON.stringify(kept.shape));
  assert.equal((await pageAsk("DELETE", `/api/areas/${encodeURIComponent(kept.id)}`)).status < 300, true);
  await until(async () => (await attr("#newspanel-watch", "data-state")) === "list", "the block did not go back to its list");
  // Drawing: Greece's Watch waits.
  await page.click("#newspanel-watch-draw");
  await until(async () => !(await hidden("#newspanel-watch-choose")), "the two choices did not show");
  await page.click("#newspanel-watch-box");
  await until(async () => (await attr("#newspanel-watch", "data-state")) === "drawing", "the drawing did not start");
  await page.click(watchOf("GR"));
  await until(async () => (await text("#newspanel-watch-said")) === OFFER_BUSY, async () => `it says ${await text("#newspanel-watch-said")}`);
  assert.equal(await attr("#newspanel-watch", "data-state"), "drawing");
  await page.click("#newspanel-watch-stop");
  await until(async () => (await attr("#newspanel-watch", "data-state")) === "list", "the drawing did not stop");
  assert.deepEqual((await engineGet("/api/areas")).body.areas.map((area) => area.name), ["Greece"]);
});

test("f4: Watch at the 20 areas the app keeps is refused, and no naming step opens", async () => {
  for (let i = 1; (await engineGet("/api/areas")).body.areas.length < 20; i++) {
    const reply = await pageAsk("POST", "/api/areas", { name: `Made-up area ${i}`, shape: { box: [i, -40, i + 0.5, -39.5] } });
    assert.equal(reply.status, 201);
  }
  try {
    // The block reads its list again when it is back in front.
    await page.click("#tab-details");
    await until(async () => (await attr("#tab-details", "aria-selected")) === "true", "the Details tab did not come");
    await page.click("#tab-news");
    await until(async () => (await page.$$("#newspanel-watch-list .news-watch-area")).length === 20,
      "the block does not list the 20 areas");
    await page.click(watchOf("FR"));
    await until(async () => (await text("#newspanel-watch-said"))
      === "You have 20 watched areas, the most the app keeps. Remove one to add another.",
    async () => `it says ${await text("#newspanel-watch-said")}`);
    assert.equal(await attr("#newspanel-watch", "data-state"), "list");
    assert.equal(await hidden("#newspanel-watch-name-form"), true);
  } finally {
    for (const area of (await engineGet("/api/areas")).body.areas) {
      if (area.name.startsWith("Made-up area")) await pageAsk("DELETE", `/api/areas/${encodeURIComponent(area.id)}`);
    }
  }
  assert.deepEqual((await engineGet("/api/areas")).body.areas.map((area) => area.name), ["Greece"]);
});

test("f5: Watch on a place that reaches a pole says why, and offers nothing", async () => {
  const pole = { key: "AQ", name: "Antarctica", kind: "country", count: 9, press: 9, official: 0, severity: 1,
    newest: null, lat: -80, lon: 0, bbox: [-180, -90, 180, -60.5] };
  await page.route(BUSIEST, async (route) => {
    const reply = await route.fetch();
    const body = await reply.json();
    if (body.on) body.places = [pole, ...body.places];
    await route.fulfill({ response: reply, json: body });
  });
  try {
    await newsChanged();
    await until(async () => (await page.$(watchOf("AQ"))) !== null, "the made-up place did not come");
    const saidBefore = await text("#newspanel-watch-said");
    await page.click(watchOf("AQ"));
    await until(async () => (await text("#newspanel-busiest-said"))
      === "Antarctica reaches a pole, so it cannot be watched as one area. Draw a part of it in Watched areas instead.",
    async () => `the view says ${await text("#newspanel-busiest-said")}`);
    assert.equal(await attr("#newspanel-watch", "data-state"), "list");
    assert.equal(await text("#newspanel-watch-said"), saidBefore);
  } finally {
    await page.unroute(BUSIEST);
  }
  await newsChanged();
  await until(async () => (await page.$(watchOf("AQ"))) === null, "the made-up place stayed");
  await ringsAre(TEN, 25000);
});

test("g: the switch in Settings, News: off takes the rings away and stops the asks; on brings them back", async () => {
  await pointerAway();
  await page.click("#settings-open");
  await page.waitForSelector("#settings-panel", { state: "visible" });
  await page.click("#settings-tab-news");
  await page.waitForSelector("#settings-busy-rings", { state: "visible" });
  assert.equal(await page.evaluate(() => document.getElementById("settings-busy-rings-row").previousElementSibling?.id),
    "settings-area-summaries-row");
  assert.equal(await text("#settings-busy-rings-label"), "Show the busiest places on the map");
  assert.equal(await text("#settings-busy-rings-note"),
    "Rings at the ten places with the most stories of the last 24 hours, while News is on.");
  assert.equal(await attr("#settings-busy-rings", "aria-checked"), "true");
  assert.equal((await engineState()).settings.busy_on_map, true);
  await page.click("#settings-busy-rings");
  await until(async () => (await engineState()).settings.busy_on_map === false, "Off was not saved");
  assert.equal(await attr("#settings-busy-rings", "aria-checked"), "false");
  await until(async () => (await probe()).on === false && (await probe()).rings.length === 0, "the rings stayed");
  await until(async () => !(await deckIds()).some((id) => id.startsWith("busy-")), "the ring layers stayed");
  const asks = (await probe()).asks;
  await sleep(1500);
  assert.equal((await probe()).asks, asks, "the map asked while the rings were off");
  await page.click("#settings-busy-rings");
  await until(async () => (await engineState()).settings.busy_on_map === true, "On was not saved");
  await ringsAre(TEN);
  await page.click("#settings-close");
  await page.waitForSelector("#settings-panel", { state: "hidden" });
});

test("g2: news changes in a row: the map asks the engine at most once every 15 seconds", async () => {
  await ringsAre(TEN);
  const before = (await probe()).asks;
  for (let i = 0; i < 5; i++) {
    await newsChanged();
    await sleep(400);
  }
  await sleep(1500);
  // One ask for the first change at most (none if the last ask was under 15 seconds ago), and perhaps the
  // minute's own ask; never one for each change.
  const grown = (await probe()).asks - before;
  assert.ok(grown <= 2, `the map asked ${grown} times for 5 changes in 3.5 seconds`);
});

test("h: closer in than zoom 7 only the tags are drawn", async () => {
  await goTo(page, 22, 39, 7.5);
  await until(async () => (await probe()).ringsDrawn === false, "the rings are still drawn at zoom 7.5");
  const ids = await deckIds();
  assert.ok(ids.includes("busy-counts") && !ids.includes("busy-rings") && !ids.includes("busy-glow"), JSON.stringify(ids));
  await goTo(page, 15, 45, 2.6);
  await until(async () => (await probe()).ringsDrawn === true, "the rings did not come back further out");
});

test("i: News off and on: no rings, then the rings again", async () => {
  await newsLayer(false);
  await until(async () => (await probe()).rings.length === 0 && (await probe()).on === false, "the rings stayed");
  await newsLayer(true);
  await ringsAre(TEN);
});

test("j: no page-policy violation, nothing left this PC, no error", async () => {
  assert.deepEqual(await page.evaluate(() => window.__policy), []);
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
});
