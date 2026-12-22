// Watched areas, part 1 (docs/ARCHITECTURE.md, "Watched areas (part 1)"): the real page in headless Edge against the
// real engine with --source fake, whose made-up news names made-up places of the made-up place list.
//
//   a. with News off the block is not there, and nothing is asked about areas;
//   b. News on: the block in the News tab, empty, with "Draw an area" and "Show my areas on the map" on;
//   c. a box drawn on the flat map by Rotterdam: the map's drag is off while drawing, the name is asked in the
//      block, the area is listed and drawn on the map (outline, fill and name);
//   d. its items: none new at first; an item arriving now is new ("While you were away"); while the engine says it is
//      still looking, "Mark as seen" waits and the block asks again by itself; the item opens in the item view, and
//      back from it the keyboard is on its row in the block, the list below not scrolled;
//   e. Mark as seen; f. Rename (an empty name is refused in the block); g. Redraw with a box;
//   h. freehand across the 180 degree line (Fiji), filled on both sides of the line;
//   i. freehand on the globe (Bohemia), and the Fiji fill on both sides of the line on the globe;
//   j. Escape and Cancel stop a drawing, and the name box's Escape and Cancel; the keyboard back on "Draw an area";
//   k. Show on map fits the map to an area across the 180 degree line;
//   l. the switch "Show my areas on the map"; the block stands above Busiest places too;
//   m. Remove (asks once inside the row, by keyboard, the question said with its buttons); areas.json holds no
//      headline;
//   n. News off hides the block and the outlines, and stops a drawing; on again, they are back;
//   o. no page-policy violation, nothing left this PC, every request the page's own and never cached, no error.
//
// A data folder of its own (a COPY of the test map pack, deleted afterwards). Every headline and place here is made
// up. Screenshots go to tests/artifacts/watchedareas/.
//
//   cd window && node --test --test-concurrency=1 --test-timeout=600000 ../tests/window/watchedareas.test.mjs

import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  freePort, goTo, launchBrowser, mapSettled, openPage, shot, sleep, slidesSettled, startTestEngine, stopEngine,
  TEST_HOME,
} from "./harness.mjs";

const FOLDER = "watchedareas";
const VIEWPORT = { width: 1366, height: 768 };
const NEWS = '#toolbar-left [data-layer="news"]';
const P = (n) => `n:fake-press:0000000000a${n}`;

let port, home, engine, browser, page, external, errors;
/** Every request of the watched areas' routes: method, path, its page header, its body. */
const asked = [];
/** Each answer's Cache-Control. */
const caching = [];

async function prepare(p) {
  await p.addInitScript(() => {
    window.__policy = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      window.__policy.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
  });
  p.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (!path.startsWith("/api/areas")) return;
    let body = null;
    try {
      body = request.postDataJSON();
    } catch {
      body = request.postData();
    }
    asked.push({ method: request.method(), path, page: request.headers()["x-maats-page"] ?? null, body });
  });
  p.on("response", (response) => {
    if (new URL(response.url()).pathname.startsWith("/api/areas")) caching.push(response.headers()["cache-control"] ?? "");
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
const probe = () => page.evaluate(() => window.__maats.watchedAreas());
const rowOf = (name) => `#newspanel-watch-list .news-watch-area:has(.news-watch-name:text-is("${name}"))`;
const writes = (method) => asked.filter((one) => one.method === method);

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

async function globe(on) {
  if ((await attr("#globe-toggle", "aria-pressed")) !== String(on)) await page.click("#globe-toggle");
  await until(async () => (await page.evaluate(() => window.__maats.globe().projection)) === (on ? "globe" : "mercator"),
    "the projection did not change");
  await pointerAway();
  await mapSettled(page);
}

/** Where a point of the earth is on the page (longitudes as given: 181 is the copy east of the 180 degree line). */
const px = (lon, lat) => page.evaluate(([lon, lat]) => {
  const { map } = window.__maats;
  const at = map.project([lon, lat]);
  const box = map.getContainer().getBoundingClientRect();
  return { x: box.left + at.x, y: box.top + at.y };
}, [lon, lat]);

/** The map's layers drawn at a point of the earth. */
const layersAt = (lon, lat) => page.evaluate(([lon, lat]) => {
  const { map } = window.__maats;
  return map.queryRenderedFeatures(map.project([lon, lat])).map((feature) => feature.layer.id);
}, [lon, lat]);

const centre = () => page.evaluate(() => {
  const at = window.__maats.map.getCenter();
  return [at.lng, at.lat];
});

/** Presses at the first point, moves through the others, lets go. */
async function drag(points, steps = 4) {
  await page.mouse.move(points[0].x, points[0].y);
  await page.mouse.down();
  for (const point of points.slice(1)) await page.mouse.move(point.x, point.y, { steps });
  await page.mouse.up();
}

/** A loop round (lon, lat) with radii in degrees, slightly past its start (as a hand draws one). */
async function loop(lon, lat, wide, tall, count = 40) {
  const points = [];
  for (let i = 0; i <= count + 2; i++) {
    const angle = (i / count) * 2 * Math.PI;
    const stretch = i > count ? 1.06 : 1;
    points.push(await px(lon + wide * stretch * Math.cos(angle), lat + tall * stretch * Math.sin(angle)));
  }
  return points;
}

async function startDrawing(kind) {
  await page.click("#newspanel-watch-draw");
  await until(async () => !(await hidden("#newspanel-watch-choose")), "the two choices did not show");
  await page.click(kind === "box" ? "#newspanel-watch-box" : "#newspanel-watch-free");
  await until(async () => (await probe()).draw.drawing === kind, "the map is not drawing");
}

async function nameIt(name) {
  await until(async () => !(await hidden("#newspanel-watch-name-form")), "the name was not asked");
  assert.equal(await page.evaluate(() => document.activeElement?.id), "newspanel-watch-name");
  await page.keyboard.type(name);
  const before = writes("POST").length;
  await page.keyboard.press("Enter");
  await until(async () => writes("POST").length === before + 1, "the area was not sent");
  await until(async () => (await page.locator(rowOf(name)).count()) === 1, `${name} is not listed`);
  // After Save the keyboard is on the new area's row.
  await until(() => page.evaluate((name) => {
    const active = document.activeElement;
    return active instanceof HTMLElement && active.dataset.act === "open"
      && active.closest(".news-watch-area")?.querySelector(".news-watch-name")?.textContent === name;
  }, name), "the keyboard is not on the new row after Save");
  return writes("POST").at(-1).body;
}

async function openRow(name) {
  const open = `${rowOf(name)} .news-watch-open`;
  if ((await attr(open, "aria-expanded")) !== "true") await page.click(open);
  await until(async () => (await page.locator(`${rowOf(name)} .news-watch-kept`).count()) === 1, "its items did not come");
}

const itemIds = (name, list) => page.$$eval(`${rowOf(name)} .news-watch-${list} .news-row`,
  (rows) => rows.map((row) => row.dataset.news));

async function areaNamed(name) {
  return (await engineGet("/api/areas")).body.areas.find((area) => area.name === name);
}

// ---------------------------------------------------------------- the tests

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  home = mkdtempSync(join(tmpdir(), "maats-watchedareas-"));
  cpSync(join(TEST_HOME, "packs"), join(home, "packs"), { recursive: true });
  port = await freePort();
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  ({ page, external, errors } = await openPage(browser, port, VIEWPORT, prepare));
  await goTo(page, 10, 25, 1.6);
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  if (home) {
    for (let tries = 0; tries < 80; tries++) {
      try {
        rmSync(home, { recursive: true, force: true });
        break;
      } catch {
        await sleep(250);
      }
    }
  }
});

test("a: with News off the block is not there, and nothing is asked about areas", async () => {
  await sleep(500);
  assert.equal(await hidden("#newspanel-watch"), true);
  assert.equal(asked.length, 0);
  assert.equal((await probe()).on, false);
});

test("b: News on: the block in the News tab, empty and small, its switch on but waiting for an area", async () => {
  await newsLayer(true);
  await until(async () => (await attr("#tab-news", "aria-selected")) === "true", "the News tab is not in front");
  await until(async () => !(await hidden("#newspanel-watch")), "the block did not show");
  assert.equal(await text("#newspanel-watch-head"), "Watched areas");
  assert.equal(await text("#newspanel-watch-note"), "Keep an eye on the news of places you draw.");
  assert.equal(await text("#newspanel-watch-draw"), "Draw an area");
  assert.match(await attr("#newspanel-watch-draw", "data-tip"), /in the news it already has\.$/);
  await until(() => asked.some((one) => one.method === "GET" && one.path === "/api/areas"), "the areas were not asked for");
  // The top line is a live region, always in the page and empty while nothing is new.
  assert.equal(await attr("#newspanel-watch-away", "role"), "status");
  assert.equal(await page.getAttribute("#newspanel-watch-away", "hidden"), null);
  assert.equal(await text("#newspanel-watch-away"), "");
  // With no area the switch has nothing to show: it waits (on) for the first one.
  assert.equal(await hidden("#newspanel-watch-tools"), true);
  assert.equal(await attr("#newspanel-watch-onmap", "aria-pressed"), "true");
  assert.equal(await page.locator("#newspanel-watch-list > li").count(), 0);
  // Small above the list, so that the list keeps its room in the smallest window: the heading and
  // "Draw an area" share one line.
  const facts = await page.evaluate(() => ({
    height: document.getElementById("newspanel-watch").getBoundingClientRect().height,
    head: document.getElementById("newspanel-watch-head").getBoundingClientRect().top,
    draw: document.getElementById("newspanel-watch-draw").getBoundingClientRect().top,
  }));
  assert.ok(facts.height <= 70, `the empty block is ${facts.height} px high`);
  assert.ok(Math.abs(facts.head - facts.draw) < 12, "the heading and the button are not on one line");
  await shot(page, FOLDER, "b-empty", page.locator("#newspanel"));
});

test("c: a box on the flat map: the map holds still, the name is asked, the area is listed and drawn", async () => {
  await goTo(page, 4.5, 51.8, 7);
  const before = await centre();
  await startDrawing("box");
  assert.equal(await text("#newspanel-watch-hint"),
    "Drag on the map from one corner of the area to the other. Press Escape to stop.");
  assert.equal(await attr("#map", "data-drawing"), "box");
  // The keyboard is on Cancel, and what to do is said with it.
  assert.equal(await page.evaluate(() => document.activeElement?.id), "newspanel-watch-stop");
  assert.equal(await attr("#newspanel-watch-stop", "aria-describedby"), "newspanel-watch-hint");
  assert.equal(await page.evaluate(() => window.__maats.map.dragPan.isEnabled()), false);
  await drag([await px(3.6, 52.4), await px(4.5, 51.7), await px(5.4, 51.1)]);
  await until(async () => !(await hidden("#newspanel-watch-name-form")), "the name was not asked");
  assert.equal(await page.evaluate(() => window.__maats.map.dragPan.isEnabled()), true);
  assert.equal(await attr("#map", "data-drawing"), null);
  const after = await centre();
  assert.ok(Math.abs(after[0] - before[0]) < 1e-6 && Math.abs(after[1] - before[1]) < 1e-6, "the map moved");
  const body = await nameIt("Rotterdam port");
  assert.deepEqual(Object.keys(body).sort(), ["name", "shape"]);
  assert.deepEqual(Object.keys(body.shape), ["box"]);
  const [west, south, east, north] = body.shape.box;
  assert.ok(west < east && south < north && Math.abs(west - 3.6) < 0.05 && Math.abs(north - 52.4) < 0.05,
    JSON.stringify(body.shape.box));
  assert.equal(await text(`${rowOf("Rotterdam port")} .news-watch-count`), "No new items");
  assert.equal(await text("#newspanel-watch-said"), "Now watching Rotterdam port.");
  await until(async () => (await probe()).style.fill, "the outline is not in the map's style");
  const drawn = await probe();
  assert.deepEqual(drawn.areas.map((area) => area.name), ["Rotterdam port"]);
  assert.ok(drawn.style.line && drawn.style.source);
  await mapSettled(page);
  assert.ok((await layersAt(4.5, 51.8)).includes("watched-areas-fill"));
  assert.ok(!(await layersAt(6.5, 51.8)).includes("watched-areas-fill"));
  await shot(page, FOLDER, "c-rotterdam");
});

test("d: its items: what arrives now is new; it opens in the item view; back, the keyboard is on its row", async () => {
  await openRow("Rotterdam port");
  assert.equal(await text(`${rowOf("Rotterdam port")} .news-watch-none-new`), "Nothing new since you last looked.");
  assert.ok((await itemIds("Rotterdam port", "earlier")).includes(P(1)));
  const added = await page.evaluate(async () => (await (await fetch("/api/test/news", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ add: ["notice"] }),
  })).json()).ids[0]);
  await until(async () => (await text(`${rowOf("Rotterdam port")} .news-watch-count`)) === "1 new item",
    async () => `the row says ${await text(`${rowOf("Rotterdam port")} .news-watch-count`)}`, 20000);
  assert.equal(await text("#newspanel-watch-away"), "While you were away: 1 new item in 1 area.");
  await until(async () => (await itemIds("Rotterdam port", "new")).includes(added), "the new item is not listed");
  assert.equal(await page.locator(`${rowOf("Rotterdam port")} .news-watch-seen`).count(), 1);
  // While the engine says it is still looking, "Mark as seen" waits and the block asks again by itself.
  const areaPath = `/api/areas/${encodeURIComponent((await areaNamed("Rotterdam port")).id)}`;
  let forced = 0;
  const still = async (route) => {
    const response = await route.fetch();
    forced++;
    await route.fulfill({ response, json: { ...(await response.json()), looking: true } });
  };
  const thatArea = (url) => url.pathname === areaPath;
  await page.route(thatArea, still);
  await page.click(`${rowOf("Rotterdam port")} .news-watch-open`);
  await page.click(`${rowOf("Rotterdam port")} .news-watch-open`);
  await until(async () => (await page.locator(`${rowOf("Rotterdam port")} .news-watch-looking`).count()) === 1,
    "it does not say it is still looking");
  assert.equal(await text(`${rowOf("Rotterdam port")} .news-watch-looking`), "Still looking for news in this area.");
  assert.equal(await page.locator(`${rowOf("Rotterdam port")} .news-watch-seen`).count(), 0);
  assert.ok((await itemIds("Rotterdam port", "new")).includes(added));
  const askedBefore = asked.filter((one) => one.path === areaPath).length;
  await until(() => asked.filter((one) => one.path === areaPath).length > askedBefore, "the block did not ask again");
  await page.unroute(thatArea, still);
  await until(async () => (await page.locator(`${rowOf("Rotterdam port")} .news-watch-seen`).count()) === 1,
    "Mark as seen did not come back", 10000);
  assert.equal(await page.locator(`${rowOf("Rotterdam port")} .news-watch-looking`).count(), 0);
  assert.ok(forced >= 2, String(forced));
  const listTop = await page.evaluate(() => document.getElementById("newspanel-list").scrollTop);
  const title = await text(`${rowOf("Rotterdam port")} .news-watch-new [data-news="${added}"] .news-title`);
  assert.match(title, /^Test notice \d+: fog delays pilot boarding at the Port of Rotterdam$/);
  await page.click(`${rowOf("Rotterdam port")} .news-watch-new [data-news="${added}"]`);
  await until(async () => !(await hidden("#newspanel-item")), "the item view did not open");
  await until(async () => (await text("#newsitem-title")) === title, "the item view shows another item");
  assert.equal(await page.evaluate(() => document.activeElement?.id), "newsitem-back");
  await page.click("#newsitem-back");
  await until(async () => !(await hidden("#newspanel-watch")), "the block did not come back");
  await until(async () => page.evaluate((id) => document.activeElement?.dataset?.news === id
    && document.getElementById("newspanel-watch").contains(document.activeElement), added),
  "the keyboard is not on the item's row in the block");
  assert.equal(await page.evaluate(() => document.getElementById("newspanel-list").scrollTop), listTop);
  assert.equal(await attr(`${rowOf("Rotterdam port")} .news-watch-open`, "aria-expanded"), "true");
  await shot(page, FOLDER, "d-new", page.locator("#newspanel"));
});

test("e: Mark as seen: nothing new, the item moves to Earlier", async () => {
  const looked = (await areaNamed("Rotterdam port")).last_looked;
  const added = (await itemIds("Rotterdam port", "new"))[0];
  await page.click(`${rowOf("Rotterdam port")} .news-watch-seen`);
  await until(async () => (await text(`${rowOf("Rotterdam port")} .news-watch-count`)) === "No new items", "still new");
  await until(async () => (await itemIds("Rotterdam port", "earlier")).includes(added), "not under Earlier");
  assert.equal(await text("#newspanel-watch-said"), "Marked as seen.");
  assert.equal(await text("#newspanel-watch-away"), "");
  assert.equal(await attr("#newspanel-watch-away", "role"), "status");
  assert.ok((await areaNamed("Rotterdam port")).last_looked > looked);
});

test("f: Rename, on the map too; an empty name is refused in the block", async () => {
  await page.click(`${rowOf("Rotterdam port")} .news-watch-rename`);
  const box = `${rowOf("Rotterdam port")} .news-watch-rename-box`;
  assert.equal(await page.inputValue(box), "Rotterdam port");
  await page.fill(box, "Rotterdam and Antwerp");
  await page.keyboard.press("Enter");
  await until(async () => (await page.locator(rowOf("Rotterdam and Antwerp")).count()) === 1, "not renamed");
  assert.equal(await text("#newspanel-watch-said"), "Renamed.");
  await until(async () => (await probe()).areas[0]?.name === "Rotterdam and Antwerp", "the map's label did not follow");
  const puts = writes("PUT").length;
  await page.click(`${rowOf("Rotterdam and Antwerp")} .news-watch-rename`);
  await page.fill(`${rowOf("Rotterdam and Antwerp")} .news-watch-rename-box`, "   ");
  await page.keyboard.press("Enter");
  assert.equal(await text("#newspanel-watch-said"), "Give the area a name.");
  assert.equal(await attr("#newspanel-watch-said", "role"), "status");
  assert.equal(writes("PUT").length, puts);
  await page.keyboard.press("Escape");
  await until(async () => (await page.locator(".news-watch-rename-box").count()) === 0, "the rename box stayed");
});

test("g: Redraw with a box round Antwerp only", async () => {
  const span = (await probe()).areas[0].span;
  await goTo(page, 4.3, 51.3, 8);
  await page.click(`${rowOf("Rotterdam and Antwerp")} .news-watch-redraw`);
  await until(async () => !(await hidden("#newspanel-watch-choose")), "the two choices did not show");
  assert.equal(await text("#newspanel-watch-choose-words"), "Draw the new shape for this area.");
  await page.click("#newspanel-watch-box");
  const puts = writes("PUT").length;
  await drag([await px(4.05, 51.45), await px(4.55, 51.1)]);
  await until(async () => writes("PUT").length === puts + 1, "the new shape was not sent");
  const body = writes("PUT").at(-1).body;
  assert.deepEqual(Object.keys(body), ["shape"]);
  assert.ok(body.shape.box);
  await until(async () => (await text("#newspanel-watch-said")) === "The area was redrawn.", "it did not say so");
  await until(async () => Math.abs((await probe()).areas[0].span - span) > 0.5, "the outline did not change");
});

test("h: freehand across the 180 degree line, filled on both sides of it", async () => {
  await goTo(page, 179.5, -18, 4.5);
  await startDrawing("freehand");
  assert.match(await text("#newspanel-watch-hint"), /^Hold the mouse button down and draw round the area/);
  await drag(await loop(180.5, -18, 5, 4), 2);
  const body = await nameIt("Fiji waters");
  assert.ok(Array.isArray(body.shape.ring) && body.shape.ring.length >= 4 && body.shape.ring.length <= 200,
    String(body.shape.ring?.length));
  assert.ok(body.shape.ring.every(([lon, lat]) => lon >= -180 && lon < 180 && lat >= -90 && lat <= 90));
  const area = await areaNamed("Fiji waters");
  assert.ok(area.bbox[0] > area.bbox[2], `the box does not span the 180 degree line: ${JSON.stringify(area.bbox)}`);
  const drawn = (await probe()).areas.find((one) => one.name === "Fiji waters");
  assert.ok(drawn.span < 180 && drawn.span > 8, String(drawn.span));
  await openRow("Fiji waters");
  const found = await itemIds("Fiji waters", "earlier");
  assert.ok(found.includes(P(8)) && found.includes(P(9)), JSON.stringify(found));
  await mapSettled(page);
  assert.ok((await layersAt(178.5, -18)).includes("watched-areas-fill"), "no fill west of the line");
  assert.ok((await layersAt(182, -18)).includes("watched-areas-fill"), "no fill east of the line");
  await shot(page, FOLDER, "h-fiji");
});

test("i: freehand on the globe; and on the globe the Fiji fill lies on both sides of the line", async () => {
  await globe(true);
  await goTo(page, 16, 49.8, 4.5);
  const before = await centre();
  await startDrawing("freehand");
  const points = await loop(15.3, 49.9, 2.2, 1.3);
  await page.mouse.move(points[0].x, points[0].y);
  await page.mouse.down();
  for (const point of points.slice(1, 10)) await page.mouse.move(point.x, point.y, { steps: 2 });
  const during = await probe();
  assert.ok(during.draw.stroke && during.draw.handlersOff && during.sketch > 1, JSON.stringify(during.draw));
  for (const point of points.slice(10)) await page.mouse.move(point.x, point.y, { steps: 2 });
  await page.mouse.up();
  await nameIt("Bohemia");
  const after = await centre();
  assert.ok(Math.abs(after[0] - before[0]) < 1e-6 && Math.abs(after[1] - before[1]) < 1e-6, "the globe moved");
  await openRow("Bohemia");
  const found = await itemIds("Bohemia", "earlier");
  assert.ok(found.includes(P("a")) && found.includes(P("b")), JSON.stringify(found));
  await shot(page, FOLDER, "i-globe");
  await goTo(page, 180, -18, 4);
  assert.ok((await layersAt(178.5, -18)).includes("watched-areas-fill"), "no fill west of the line on the globe");
  assert.ok((await layersAt(-178, -18)).includes("watched-areas-fill"), "no fill east of the line on the globe");
  await shot(page, FOLDER, "i-fiji-globe");
  await globe(false);
});

test("j: Escape and Cancel stop a drawing; nothing is sent", async () => {
  await goTo(page, 10, 45, 5);
  const posts = writes("POST").length;
  await startDrawing("box");
  const start = await px(9, 46), end = await px(11, 44);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 5 });
  await until(async () => (await probe()).sketch !== null, "no line is drawn");
  await page.keyboard.press("Escape");
  await until(async () => (await probe()).draw.drawing === null, "Escape did not stop it");
  await page.mouse.up();
  assert.equal(await text("#newspanel-watch-said"), "Drawing stopped.");
  assert.equal(await attr("#map", "data-drawing"), null);
  const now = await probe();
  assert.equal(now.sketch, null);
  assert.equal(now.draw.handlersOff, false);
  assert.equal(await hidden("#newspanel-watch-name-form"), true);
  await startDrawing("freehand");
  await page.click("#newspanel-watch-stop");
  await until(async () => (await probe()).draw.drawing === null, "Cancel did not stop it");
  assert.equal(await text("#newspanel-watch-said"), "Drawing stopped.");
  assert.equal(await page.evaluate(() => window.__maats.map.dragPan.isEnabled()), true);
  // Drawn whole, then the name box's Escape, and its Cancel: nothing sent, the keyboard back on "Draw an area".
  for (const how of ["Escape", "Cancel"]) {
    await startDrawing("box");
    await drag([await px(9, 46), await px(11, 44)]);
    await until(async () => !(await hidden("#newspanel-watch-name-form")), "the name was not asked");
    assert.equal(await page.evaluate(() => document.activeElement?.id), "newspanel-watch-name");
    if (how === "Escape") await page.keyboard.press("Escape");
    else await page.click("#newspanel-watch-name-cancel");
    await until(async () => await hidden("#newspanel-watch-name-form"), `the name box stayed after ${how}`);
    assert.equal(await page.evaluate(() => document.activeElement?.id), "newspanel-watch-draw", how);
  }
  assert.equal(writes("POST").length, posts);
});

test("k: Show on map fits the map to an area across the 180 degree line", async () => {
  await goTo(page, 0, 20, 3);
  await page.click(`${rowOf("Fiji waters")} .news-watch-show`);
  await sleep(300);
  await mapSettled(page);
  const [lon, lat] = await centre();
  const wrapped = ((lon + 540) % 360) - 180;
  assert.ok(Math.abs(Math.abs(wrapped) - 180) < 4 && Math.abs(lat + 18) < 3, `the map stands at ${lon}, ${lat}`);
  const zoom = await page.evaluate(() => window.__maats.map.getZoom());
  assert.ok(zoom > 3.5, String(zoom));
});

test("l: Show my areas on the map: off and on again; the block stands above Busiest places too", async () => {
  await page.click("#newspanel-watch-onmap");
  await until(async () => (await probe()).areas.length === 0, "the outlines stayed");
  assert.equal((await probe()).style.fill, false);
  await until(async () => (await engineState()).settings.areas_on_map === false, "the setting was not kept");
  assert.equal(await attr("#newspanel-watch-onmap", "aria-pressed"), "false");
  await page.click("#newspanel-watch-onmap");
  await until(async () => (await probe()).areas.length === 3, "the outlines did not come back");
  assert.equal((await engineState()).settings.areas_on_map, true);
  // In both views of the News tab: above Newest and above Busiest places.
  await page.click("#newspanel-view-busiest");
  await until(async () => !(await hidden("#newspanel-busiest")), "Busiest places did not show");
  assert.equal(await hidden("#newspanel-watch"), false);
  assert.equal(await page.locator("#newspanel-watch-list .news-watch-area").count(), 3);
  await page.click("#newspanel-view-newest");
  await until(async () => await hidden("#newspanel-busiest"), "Newest did not come back");
  assert.equal(await hidden("#newspanel-watch"), false);
});

test("m: Remove asks once inside the row, by keyboard too; areas.json holds no headline", async () => {
  const activeAct = () => page.evaluate(() => document.activeElement?.dataset?.act ?? null);
  await page.focus(`${rowOf("Bohemia")} .news-watch-remove`);
  await page.keyboard.press("Enter");
  await until(async () => (await page.locator(`${rowOf("Bohemia")} .news-watch-confirm`).count()) === 1, "no question");
  assert.equal(await text(`${rowOf("Bohemia")} .news-watch-confirm`), "Stop watching this area? Its list goes too.");
  assert.equal(await activeAct(), "no");
  // The question is the group's name, and said with both buttons; Yes says which area goes.
  const box = `${rowOf("Bohemia")} .news-watch-confirm-box`;
  const question = await attr(`${rowOf("Bohemia")} .news-watch-confirm`, "id");
  assert.ok(question?.startsWith("newspanel-watch-confirm-"), String(question));
  assert.equal(await attr(box, "role"), "group");
  assert.equal(await attr(box, "aria-labelledby"), question);
  assert.equal(await attr(`${rowOf("Bohemia")} .news-watch-no`, "aria-describedby"), question);
  assert.equal(await attr(`${rowOf("Bohemia")} .news-watch-yes`, "aria-describedby"), question);
  assert.equal(await attr(`${rowOf("Bohemia")} .news-watch-yes`, "aria-label"), "Yes, remove Bohemia");
  await page.keyboard.press("Enter");
  await until(async () => (await page.locator(`${rowOf("Bohemia")} .news-watch-confirm`).count()) === 0, "it still asks");
  assert.equal(await page.locator(rowOf("Bohemia")).count(), 1);
  assert.equal(await activeAct(), "remove");
  await page.keyboard.press("Enter");
  await until(async () => (await activeAct()) === "no", "the keyboard is not on Keep it");
  await page.keyboard.press("Shift+Tab");
  assert.equal(await activeAct(), "yes");
  await page.keyboard.press("Enter");
  await until(async () => (await page.locator(rowOf("Bohemia")).count()) === 0, "the row stayed");
  assert.equal(await text("#newspanel-watch-said"), "Stopped watching Bohemia.");
  await until(async () => (await page.evaluate(() => document.activeElement?.id)) === "newspanel-watch-draw",
    "the keyboard is not on Draw an area after Remove");
  await until(async () => (await probe()).areas.length === 2, "the outline stayed");
  const titles = await page.evaluate(async () => (await (await fetch("/api/news")).json()).items.map((item) => item.title));
  const file = readFileSync(join(home, "areas.json"), "utf-8");
  assert.ok(titles.length > 10);
  for (const title of titles) assert.ok(!file.includes(title), `a headline is in areas.json: ${title}`);
  assert.ok(!/"title"|"place"|"text"/.test(file));
});

test("n: News off hides the block and the outlines and stops a drawing; on again, they are back", async () => {
  await startDrawing("box");
  await newsLayer(false);
  await until(async () => (await probe()).draw.drawing === null, "the drawing did not stop");
  assert.equal(await page.evaluate(() => window.__maats.map.dragPan.isEnabled()), true);
  await until(async () => (await probe()).areas.length === 0, "the outlines stayed");
  assert.equal(await hidden("#newspanel-watch"), true);
  await newsLayer(true);
  await until(async () => (await probe()).areas.length === 2, "the outlines did not come back");
  await until(async () => !(await hidden("#newspanel-watch")), "the block did not come back");
  await until(async () => (await page.locator("#newspanel-watch-list .news-watch-area").count()) === 2, "the rows are not back");
});

test("o: no page-policy violation, nothing left this PC, the page's own requests never cached, no error", async () => {
  await mapSettled(page);
  assert.deepEqual(await page.evaluate(() => window.__policy), []);
  assert.deepEqual(errors.filter((error) => /Content Security Policy|Refused to/i.test(error)), []);
  assert.deepEqual(external, []);
  assert.deepEqual(errors.filter((error) => !/^404 for .*\/api\/photo/.test(error)), []);
  assert.ok(asked.length > 10);
  assert.ok(asked.every((one) => one.page === "1"), "a request went without the page's header");
  assert.ok(caching.length > 10 && caching.every((value) => value === "no-store"), JSON.stringify(caching));
  assert.equal(await page.evaluate(() => [...document.querySelectorAll("[id^='newspanel-watch']")]
    .filter((node) => !document.getElementById("newspanel-watch").contains(node) && node.id !== "newspanel-watch").length), 0);
});
