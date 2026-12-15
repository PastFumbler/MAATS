// The weather under the pointer (docs/ARCHITECTURE.md, "Weather under the pointer"): the real page in headless Edge
// against the real engine with --source fake, in a scratch data folder of its own (a COPY of the test pack's fonts,
// symbols and small street map). The engine's made-up weather is worked out from the place; nothing is fetched from
// Open-Meteo or anywhere else, and nothing is written to tests/data. The folder is deleted at the end. Every place
// pointed at is made up (open sea, mostly).
//
//   cd window && npm run build && node --test --test-concurrency=1 --test-timeout=600000 ../tests/window/wxcursor.test.mjs
//
// Screenshots go to tests/artifacts/wxcursor/.

import assert from "node:assert/strict";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  findLoneObject, freePort, goTo, launchBrowser, mapSettled, openPage, shot, sleep, startTestEngine, stopEngine, TEST_HOME,
  whereOnScreen,
} from "./harness.mjs";

const FOLDER = "wxcursor";
const VIEWPORT = { width: 1366, height: 768 };
const SEA = [-150, 10, 4];                 // the open Pacific, zoom 4

let port, home, engine, browser, page, context, external, errors, items;
/** Every request the page made to GET /api/weather/at. */
const asked = [];

async function prepare(p) {
  await p.route((url) => url.pathname === "/api/open", (route) => route.fulfill({ status: 204 }));
  p.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/weather/at") asked.push(request.url());
  });
}

// ---------------------------------------------------------------- helpers

const probe = () => page.evaluate(() => window.__maats.wxHere());
const shown = () => page.isVisible("#wx-here");
/** The words on the card as seen (innerText: what is hidden inside it is left out). */
const cardText = async () => ((await page.innerText("#wx-here")) ?? "").replace(/\s+/g, " ").trim();
const weatherOn = () => page.evaluate(() => window.__maats.bus.latest("state")?.layers.weather === true);

async function until(happened, complaint, ms = 20000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, typeof complaint === "function" ? await complaint() : complaint);
    await sleep(50);
  }
}

/** A point of the page over the map (page pixels), `dx`, `dy` from the map's middle; checked to be bare map. */
async function spot(dx, dy) {
  const at = await page.evaluate(([dx, dy]) => {
    const box = window.__maats.map.getContainer().getBoundingClientRect();
    const x = Math.round(box.left + box.width / 2 + dx), y = Math.round(box.top + box.height / 2 + dy);
    const under = document.elementFromPoint(x, y);
    return { x, y, under: under?.tagName ?? null };
  }, [dx, dy]);
  assert.equal(at.under, "CANVAS", `(${at.x}, ${at.y}) is not over the map`);
  return at;
}

/** Brings the mouse to a point the way a hand does: a few steps from a little way off. */
async function moveTo({ x, y }) {
  await page.mouse.move(x - 12, y - 6);
  await page.mouse.move(x, y, { steps: 4 });
}

/** Moves the mouse to a point and leaves it there until the card shows (or `ms` passes). */
async function restAt(at, ms = 3000) {
  await moveTo(at);
  const deadline = Date.now() + ms;
  while (Date.now() < deadline && !(await shown())) await sleep(50);
  return shown();
}

/** The card's box and the pointer: near it, never under it, inside the window. */
async function checkPlace(at) {
  const box = await page.locator("#wx-here").boundingBox();
  assert.ok(box, "the card has no box");
  const under = at.x >= box.x && at.x <= box.x + box.width && at.y >= box.y && at.y <= box.y + box.height;
  assert.ok(!under, `the card lies under the pointer: ${JSON.stringify({ box, at })}`);
  const gap = Math.max(box.x - at.x, at.x - (box.x + box.width), box.y - at.y, at.y - (box.y + box.height));
  assert.ok(gap <= 40, `the card is ${gap} px from the pointer`);
  const viewport = page.viewportSize();
  assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport.width && box.y + box.height <= viewport.height,
    `the card is cut by the window's edge: ${JSON.stringify(box)}`);
  assert.ok(box.width <= 260 && box.height <= 260, `the card is not small: ${JSON.stringify(box)}`);
  return box;
}

async function switchWeather(on) {
  if ((await weatherOn()) === on) return;
  await page.keyboard.press("w");
  await until(async () => (await weatherOn()) === on, `Weather did not go ${on ? "on" : "off"}`);
}

/** The user's units, as the Settings panel sets them (the page's own copy of the state; nothing is saved). */
async function setUnits(units) {
  await page.evaluate((units) => {
    const { bus } = window.__maats;
    const state = bus.latest("state");
    bus.emit("state", { ...state, settings: { ...state.settings, units } });
  }, units);
}

// ---------------------------------------------------------------- the tests

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  home = mkdtempSync(join(tmpdir(), "maats-wxcursor-"));
  mkdirSync(join(home, "packs"));
  cpSync(join(TEST_HOME, "packs", "assets"), join(home, "packs", "assets"), { recursive: true });
  copyFileSync(join(TEST_HOME, "packs", "world-z5.pmtiles"), join(home, "packs", "world-z5.pmtiles"));
  port = await freePort();
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  ({ page, context, external, errors, items } = await openPage(browser, port, VIEWPORT, prepare));
  await goTo(page, ...SEA);
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  if (home) rmSync(home, { recursive: true, force: true });
});

test("a: with Weather off, a resting mouse asks nothing and shows nothing", async () => {
  assert.equal(await weatherOn(), false);
  await moveTo(await spot(-150, -60));
  await sleep(1500);
  assert.ok(!(await shown()));
  assert.equal(asked.length, 0);
  assert.equal((await probe()).phase, "idle");
});

test("b: with Weather on, nothing is asked while the mouse moves; at rest one request and a small card", async () => {
  await switchWeather(true);
  const start = await spot(-250, -60);
  await page.mouse.move(start.x, start.y);
  for (let step = 1; step <= 20; step++) {
    await page.mouse.move(start.x + step * 5, start.y);
    await sleep(100);
  }
  assert.equal(asked.length, 0, "the weather was asked while the mouse moved");
  assert.ok(!(await shown()));
  const at = { x: start.x + 100, y: start.y };
  const started = Date.now();
  await until(shown, "no card after the mouse rested", 3000);
  assert.ok(Date.now() - started >= 500, "the card came before the mouse had rested");
  assert.equal(asked.length, 1);
  assert.match(asked[0], /\/api\/weather\/at\?lat=-?\d+\.\d{4}&lon=-?\d+\.\d{4}$/);
  const words = await cardText();
  for (const part of ["°C", "Weather here, now", "Feels like", "Wind from", "°, ", "Gusts", "Rain chance", "Humidity",
    "Local time", "UTC", "Read just now, for about 5 km around, test weather"]) {
    assert.ok(words.includes(part), `the card lacks "${part}": ${words}`);
  }
  const now = await probe();
  assert.equal(now.phase, "shown");
  assert.equal(now.last.state, "ok");
  assert.equal(now.last.kept, false);
  // Near the pointer, not under it, small and inside the window.
  await checkPlace(at);
  assert.equal(await page.getAttribute("#wx-here", "role"), "tooltip");
  assert.equal(await page.getAttribute("#wx-here", "aria-hidden"), "false");
  // A tremble of a pixel or two keeps it.
  await page.mouse.move(at.x + 2, at.y + 1);
  await sleep(200);
  assert.ok(await shown());
  await shot(page, FOLDER, "b-flat-card", page.locator("#wx-here"));
  await shot(page, FOLDER, "b-flat-window");
});

test("c: moving on takes the card away at once, and asks nothing until the mouse rests again", async () => {
  const before = asked.length;
  const at = await spot(-150, -60);
  await page.mouse.move(at.x + 30, at.y + 10);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve())));
  assert.ok(!(await shown()), "the card stayed after the mouse moved on");
  assert.equal((await probe()).phase, "resting");
  await page.mouse.move(at.x + 60, at.y + 10);
  await sleep(300);
  assert.equal(asked.length, before);
  await page.mouse.move(at.x + 90, at.y + 10);
  await sleep(300);
  assert.equal(asked.length, before);
  await page.mouse.move(at.x + 120, at.y + 10);
  assert.ok(await restAt({ x: at.x + 120, y: at.y + 10 }));
  assert.equal(asked.length, before + 1);
});

test("d: a square already read is shown from memory; the engine remembers too, across a reload", async () => {
  const first = await spot(-150, -60);         // where the mouse rested in test b
  const before = asked.length;
  // Back to the square of test b: no request at all.
  const recalled = (await probe()).recalled;
  await page.mouse.move(first.x + 400, first.y + 150);
  assert.ok(await restAt(first), "no card back at the first spot");
  assert.equal(asked.length, before, "a square already read was asked again");
  assert.equal((await probe()).recalled, recalled + 1);
  // Another square: one request.
  const other = await spot(150, 100);
  assert.ok(await restAt(other));
  assert.equal(asked.length, before + 1);
  const cell = (await probe()).cell;
  // A new page: the window's memory is gone, the engine's is not.
  await page.reload();
  await page.evaluate(() => window.__maats.ready);
  await goTo(page, ...SEA);
  await until(weatherOn, "Weather is not on after the reload");
  assert.ok(await restAt(other));
  assert.equal(asked.length, before + 2);
  const now = await probe();
  assert.equal(now.cell, cell);
  assert.equal(now.last.kept, true, "the engine asked again within 15 minutes");
});

test("e: over a ship its own card shows, never the weather", async () => {
  await page.keyboard.press("s");
  await until(async () => [...items.values()].some((item) => item[1] === 0), "no ships came", 30000);
  const id = await findLoneObject(page, items, 0, 6);
  await mapSettled(page);
  const before = asked.length;
  const where = await whereOnScreen(page, items, id);
  await page.mouse.move(where.x - 40, where.y - 40);
  await sleep(100);
  await page.mouse.move(where.x, where.y, { steps: 4 });
  await until(() => page.isVisible("#hover-card"), "the ship's card did not show");
  await sleep(1500);
  assert.ok(!(await shown()), "the weather card showed over a ship");
  assert.equal(asked.length, before, "the weather was asked over a ship");
  await page.keyboard.press("s");
  await page.waitForFunction(() => window.__maats.fleet.size().ships === 0);
  await goTo(page, ...SEA);
});

test("e2: while a ship is tracked the map follows it, and the card still comes; Esc takes the card alone", async () => {
  await page.keyboard.press("s");
  await until(async () => [...items.values()].some((item) => item[1] === 0), "no ships came", 30000);
  const id = await findLoneObject(page, items, 0, 6);
  await mapSettled(page);
  const where = await whereOnScreen(page, items, id);
  await page.mouse.move(where.x - 40, where.y - 40);
  await sleep(100);
  await page.mouse.move(where.x, where.y, { steps: 4 });
  await page.mouse.click(where.x, where.y);
  await page.waitForSelector("#details", { state: "visible" });
  await until(() => page.evaluate(() => window.__maats.fleet.following === true), "the ship is not followed");
  await mapSettled(page);
  // Bare map well away from the ship (the middle of the map while it is followed).
  const at = await spot(-200, -120);
  await page.evaluate(() => {
    window.__wxMoves = 0;
    window.__maats.map.on("move", () => { window.__wxMoves++; });
  });
  assert.ok(await restAt(at, 4000), JSON.stringify({ probe: await probe(), moves: await page.evaluate(() => window.__wxMoves) }));
  await sleep(1500);
  assert.ok(await shown(), "the card went while the map followed the ship within the same square");
  assert.ok(await page.evaluate(() => window.__wxMoves) > 0, "the map did not move while the ship was followed");
  await checkPlace(at);
  // One Esc: the card goes, the details panel stays open and the ship is still followed.
  await page.keyboard.press("Escape");
  assert.ok(!(await shown()), "Esc did not take the card away");
  await sleep(300);
  assert.ok(await page.isVisible("#details"), "the same Esc closed the details panel too");
  assert.equal(await page.evaluate(() => window.__maats.fleet.following), true);
  // With no card on show, Esc goes on to the panel as before.
  for (let tries = 0; tries < 3 && (await page.isVisible("#details")); tries++) {
    await page.keyboard.press("Escape");
    await sleep(300);
  }
  await page.waitForSelector("#details", { state: "hidden" });
  await page.keyboard.press("s");
  await page.waitForFunction(() => window.__maats.fleet.size().ships === 0);
  await goTo(page, ...SEA);
});

test("f: a drag shows nothing, even held still with the button down; let go and still, the card comes", async () => {
  const at = await spot(-100, 80);
  await page.mouse.move(at.x, at.y);
  await sleep(100);
  await page.mouse.down();
  await page.mouse.move(at.x + 60, at.y + 20, { steps: 10 });
  const before = asked.length;
  await sleep(1500);
  assert.ok(!(await shown()), "a card showed during a drag");
  assert.equal(asked.length, before, "the weather was asked during a drag");
  await page.mouse.up();
  await mapSettled(page);
  // Still where the drag ended; a hand is never quite still.
  await page.mouse.move(at.x + 61, at.y + 20);
  await until(shown, "no card after the drag", 3000);
  assert.ok(asked.length <= before + 1);
  await goTo(page, ...SEA);
});

test("g: on the globe the card comes over the ball, never in space beside it", async () => {
  await page.mouse.move(5, 300);
  await page.keyboard.press("g");
  await until(async () => (await page.evaluate(() => window.__maats.globe().projection)) === "globe", "no globe");
  await goTo(page, SEA[0], SEA[1], 2.5);
  const ball = await spot(-60, -40);
  assert.ok(await restAt(ball), "no card over the ball");
  await checkPlace(ball);
  await shot(page, FOLDER, "g-globe-window");
  // Far out: a small ball in the middle, space all round it.
  await goTo(page, SEA[0], SEA[1], 0.3);
  const before = asked.length;
  const space = await spot(-560, -250);
  const onBall = await page.evaluate(([x, y]) => {
    const { map } = window.__maats;
    const box = map.getContainer().getBoundingClientRect();
    const at = map.unproject([x - box.left, y - box.top]);
    const back = map.project(at);
    return Math.hypot(back.x - (x - box.left), back.y - (y - box.top)) <= 2;
  }, [space.x, space.y]);
  assert.equal(onBall, false, "the corner chosen is on the ball");
  await moveTo(space);
  await sleep(1500);
  assert.ok(!(await shown()), "a card showed in space beside the ball");
  assert.equal(asked.length, before, "the weather was asked for space");
  await page.mouse.move(5, 300);
  await page.keyboard.press("g");
  await until(async () => (await page.evaluate(() => window.__maats.globe().projection)) === "mercator", "no flat map");
  await goTo(page, ...SEA);
});

test("h: the user's units: degrees F and miles an hour", async () => {
  await setUnits("imperial");
  assert.ok(await restAt(await spot(-200, 120)));
  const words = await cardText();
  assert.ok(words.includes("°F") && words.includes("mph") && !words.includes("°C"), words);
  await shot(page, FOLDER, "h-imperial-card", page.locator("#wx-here"));
  await setUnits("metric");
  await until(async () => (await cardText()).includes("°C"), "the card did not follow the units back");
});

test("i: waiting, paused and failed: one plain sentence instead of the weather", async () => {
  const answers = [];
  const weatherAt = (url) => url.pathname === "/api/weather/at";
  await page.route(weatherAt, async (route) => {
    const next = answers.shift() ?? { body: { state: "paused" } };
    if (next.delay) await sleep(next.delay);
    await route.fulfill({ json: next.body });
  });
  try {
    answers.push({ delay: 1500, body: { state: "paused" } });
    await moveTo(await spot(-300, 150));
    await until(async () => (await cardText()).includes("Reading the weather here…"), "no waiting words", 3000);
    await until(async () => (await cardText()).includes("paused for today"), "no words for a pause", 5000);
    assert.match(await cardText(), /^Weather here Weather here is paused for today to stay inside Open-Meteo's free daily limit\. The top strip may still show the area's weather\.$/);
    assert.equal((await probe()).phase, "message");
    await checkPlace(await spot(-300, 150));
    await shot(page, FOLDER, "i-paused-card", page.locator("#wx-here"));
    answers.push({ body: { state: "failed", retry_s: 120 } });
    assert.ok(await restAt(await spot(300, 150)));
    assert.match(await cardText(), /could not be read just now\. Trying again in 2 min\.$/);
    // "Trying again": with the pointer still there, the spot is asked again when the time is up. Only the hour's
    // share used up: back within the hour, not "for today".
    answers.push({ body: { state: "failed", retry_s: 1 } }, { body: { state: "paused", why: "hour" } });
    const retried = await spot(-300, -150);
    assert.ok(await restAt(retried));
    const before = asked.length;
    await until(async () => (await cardText()).includes("paused for a little while"), "the spot was not asked again", 5000);
    assert.equal(asked.length, before + 1);
    assert.match(await cardText(), /Weather here is paused for a little while to stay inside Open-Meteo's free limits\. The top strip may still show the area's weather\.$/);
    // "skipped" and "off" show nothing.
    answers.push({ body: { state: "skipped" } });
    await moveTo(await spot(300, -150));
    await sleep(1500);
    assert.ok(!(await shown()));
  } finally {
    await page.unroute(weatherAt);
  }
});

test("j: Weather off takes the card away at once, and nothing more is asked", async () => {
  const at = await spot(-150, 150);
  assert.ok(await restAt(at), JSON.stringify({ probe: await probe(), asked: asked.slice(-3), errors }));
  await switchWeather(false);
  assert.ok(!(await shown()), "the card stayed with Weather off");
  const before = asked.length;
  await moveTo(await spot(100, -100));
  await sleep(1500);
  assert.ok(!(await shown()));
  assert.equal(asked.length, before);
  assert.equal((await probe()).on, false);
});

test("k: a smaller window: the card stays small and inside the map", async () => {
  const small = await openPage(browser, port, { width: 1000, height: 560 });
  const other = small.page;
  try {
    await goTo(other, ...SEA);
    // (Weather is off since test j: the engine's switches are shared by every window.)
    await other.keyboard.press("w");
    await other.waitForFunction(() => window.__maats.bus.latest("state")?.layers.weather === true);
    // Near the bottom right corner of the map (bare map, clear of its buttons): the card must flip to stay inside.
    const at = await other.evaluate(() => {
      const box = window.__maats.map.getContainer().getBoundingClientRect();
      for (let dy = 40; dy < 200; dy += 10) {
        for (let dx = 40; dx < 300; dx += 10) {
          const x = Math.round(box.right - dx), y = Math.round(box.bottom - dy);
          if (document.elementFromPoint(x, y)?.tagName === "CANVAS") return { x, y };
        }
      }
      return null;
    });
    assert.ok(at, "no bare map near the bottom right corner");
    await other.mouse.move(at.x - 12, at.y - 6);
    await other.mouse.move(at.x, at.y, { steps: 4 });
    await other.waitForSelector("#wx-here", { state: "visible", timeout: 5000 });
    const box = await other.locator("#wx-here").boundingBox();
    const map = await other.evaluate(() => {
      const r = window.__maats.map.getContainer().getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    });
    assert.ok(box.x >= map.left - 1 && box.y >= map.top - 1 && box.x + box.width <= map.right + 1
      && box.y + box.height <= map.bottom + 1, `the card leaves the map: ${JSON.stringify({ box, map })}`);
    await shot(other, FOLDER, "k-small-window");
    await other.keyboard.press("w");
    assert.deepEqual(small.external, []);
    assert.deepEqual(small.errors, []);
  } finally {
    await small.context.close();
  }
  await page.bringToFront();
});

test("l: nothing left this PC, and no errors", async () => {
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
  void context;
});
