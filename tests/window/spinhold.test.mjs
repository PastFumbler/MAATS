// The globe held still under the pointer (docs/ARCHITECTURE.md, "Sky and spin", "Held under the pointer"): the
// real page in headless Edge against the real engine with --source fake, in a scratch data folder of its own (a
// COPY of the test pack's fonts, symbols and small street map). Nothing is written to tests/data, and the folder is
// deleted at the end.
//
// Spin is set going by real flings, as in sky.test.mjs: the mouse pressed, moved with a pause of 16 ms between moves
// and let go while moving. Staged inside the test, each marked where it is used: the slow speed reached at once by
// the engine's "window minimised" sent on the page's bus as net.ts would, then a key (Shift) that wakes it; hovers
// and ring menus of made-up markers sent on the page's bus as the map's layers would send them (real ones under the
// real mouse too: a hazard's symbol in a, i and l, a group's marker and a ship in j); a finger's pointer move is a PointerEvent of the test's own; and the
// states Spin tells the bus are noted in the page (window.__spins). The sky's clock is the test's (a made-up moment),
// so that the Moon and the Sun stand where they always stand here.
//
//   cd window && npm run test:window
//
// Screenshots go to tests/artifacts/spinhold/.

import assert from "node:assert/strict";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  freePort, goTo, launchBrowser, mapSettled, openPage, shot, sleep, startTestEngine, stopEngine, TEST_HOME,
} from "./harness.mjs";

const FOLDER = "spinhold";
const VIEWPORT = { width: 1366, height: 768 };
/** A made-up moment for the sky (8 December 2026, 00:00 UTC), as sky.test.mjs has it. */
const MOMENT = Date.parse("2026-12-08T00:00:00Z");
/** The grace after the last hold (spinlogic.ts HOLD_GRACE_MS) and the fling's own hand (HOLD_AFTER_FLING_MS). */
const GRACE_MS = 400;
const AFTER_FLING_MS = 500;

let port, home, engine, browser, page, external, errors, items;
/** A made-up ship the engine told of (for a made-up "fleet:hover"). */
let ship;

async function prepare(p) {
  await p.addInitScript(() => {
    window.__policy = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      window.__policy.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
  });
}

// ---------------------------------------------------------------- helpers

const attr = (selector, name) => page.getAttribute(selector, name);
const spin = () => page.evaluate(() => window.__maats.spin());
const centre = () => page.evaluate(() => {
  const { map } = window.__maats;
  return { lon: map.getCenter().lng, lat: map.getCenter().lat, zoom: map.getZoom() };
});
/** The pointer off the map (on the left toolbar's empty foot): it touches nothing of the map. */
const pointerAway = () => page.mouse.move(30, 690);
/** Sends a made-up event on the page's bus, as the map's layers would. */
const emit = (event, payload) => page.evaluate(([event, payload]) => window.__maats.bus.emit(event, payload), [event, payload]);

async function until(happened, complaint, ms = 20000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, typeof complaint === "function" ? await complaint() : complaint);
    await sleep(25);
  }
}

async function state(wanted, complaint, ms = 20000) {
  await until(async () => (await spin()).state === wanted, async () => `${complaint}: ${JSON.stringify(await spin())}`, ms);
}

async function globe(on) {
  if ((await attr("#globe-toggle", "aria-pressed")) !== String(on)) await page.click("#globe-toggle");
  await until(async () => (await page.evaluate(() => window.__maats.globe().projection)) === (on ? "globe" : "mercator"),
    "the projection did not change");
  await pointerAway();
  await mapSettled(page);
}

async function middle() {
  const box = await page.locator("#map").boundingBox();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** A fling (as sky.test.mjs's): pressed beside the middle, moved `dx` pixels `moves` times, let go while moving. */
async function fling(dx, moves = 8, beforeRelease = null) {
  const { x, y } = await middle();
  const fromX = x - dx * moves / 2;
  await page.mouse.move(fromX, y);
  await page.mouse.down();
  for (let i = 1; i <= moves; i++) {
    await page.mouse.move(fromX + dx * i, y);
    await sleep(16);
  }
  if (beforeRelease) await beforeRelease();
  await page.mouse.up();
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

/**
 * The globe turning at the slow speed, from wherever it is: a fling to the right (the ground turns east), then
 * staged: the engine's "window minimised" (paused; it goes on at the slow speed) and a key that moves nothing
 * (Shift: someone is at the PC), so that no test waits ten seconds for the fling to slow down. The pointer ends off
 * the map, and the fling's own hand (HOLD_AFTER_FLING_MS) is over: a hover from now on holds.
 */
async function turning() {
  if ((await spin()).state === "turning") return;
  await pointerAway();
  await fling(30);
  await state("flung", "the fling did not set it going", 3000);
  await pointerAway();
  await page.evaluate(() => window.__maats.bus.emit("window:minimised", { at: performance.now() }));
  await state("hidden", "it was not paused");
  await page.keyboard.press("Shift");
  await state("turning", "it did not go on at the slow speed", 3000);
  await sleep(AFTER_FLING_MS);
}

/** Notes, in the page, each state Spin tells the bus, and when (performance.now()). */
const record = () => page.evaluate(() => {
  window.__spins = [];
  window.__spinsOff?.();
  window.__spinsOff = window.__maats.bus.on("spin:shown", ({ state }) => window.__spins.push({ state, at: performance.now() }));
});

/** A made-up value of each source of a hover card (and a group's marker), as the map's layers send them. */
function madeUp(event, at, id) {
  switch (event) {
    case "fleet:hover": return { id: ship[0], x: at.x, y: at.y, item: ship };
    case "camera:hover": return { id: `cam-${id}`, x: at.x, y: at.y, kind: "traffic", mode: "still", name: "A made-up camera", count: 1 };
    case "news:hover": return { id: `news-${id}`, x: at.x, y: at.y, title: "A made-up headline", severity: 1, kind: "press",
      count: 1, sinking: false, symbol: "news", storm: null };
    case "race:hover": return { key: `race-${id}`, ids: [], x: at.x, y: at.y };
    case "hazard:hover": return { id: `hazard-${id}`, x: at.x, y: at.y };
    case "infra:hover": return { id: `port-${id}`, kind: "port", name: "A made-up port", code: null, x: at.x, y: at.y };
    case "space:hover": return { id: `ash-${id}`, x: at.x, y: at.y };
    case "world:hover": return { id: `world-${id}`, x: at.x, y: at.y, tip: "Made-up words\nMade-up", name: "Somewhere" };
    case "busy:hover": return { key: `busy-${id}`, x: at.x, y: at.y, name: "Somewhere", words: "3 stories in the last 24 hours." };
    case "sky:hover": return { body: "moon", x: at.x, y: at.y, lat: 0, lon: 0, km: 384400 };
    case "group:hover": return { kind: "marker", key: `group-${id}` };
    default: throw new Error(event);
  }
}

/** What each source sends when the pointer leaves (a group's kind says so of its own groups only). */
const left = (event) => (event === "group:hover" ? { kind: "marker", key: null } : null);

/** A hazard's symbol drawn on its own on the near side of the ball, well inside the map (where it is now), or null. */
const loneHazard = () => page.evaluate(() => {
  const m = window.__maats;
  const box = m.map.getContainer().getBoundingClientRect();
  const all = m.hazards.spots().filter((spot) => spot.x > box.left + 80 && spot.y > box.top + 80
    && spot.x < box.right - 80 && spot.y < box.bottom - 80 && m.nearSide(spot.lon, spot.lat));
  return all.find((one) => one.group === null && all.every((other) => other === one
    || Math.hypot(other.x - one.x, other.y - one.y) > 40)) ?? null;
});
/** Where that hazard's symbol is now (the globe turns). */
const hazardNow = (id) => page.evaluate((id) => window.__maats.hazards.spots().find((spot) => spot.id === id) ?? null, id);

/** The mouse onto a point, as a hand would come (deck.gl tells of a hover when the pointer moves). */
async function onto(at) {
  await page.mouse.move(at.x - 30, at.y - 30);
  await page.mouse.move(at.x, at.y, { steps: 4 });
}

/** A made-up group of two hazards, as markergroups.ts tells of one. */
function madeUpGroup(at) {
  const entry = (n) => ({
    key: `h:made-up-${n}`, id: `made-up-${n}`, kind: "hazard", severity: 2, symbol: "earthquake",
    title: `A made-up earthquake ${n}`, what: "Earthquake", place: null, count: 1, mates: [],
  });
  return { key: "made-up-group", x: at.x, y: at.y, count: 2, chosen: false, items: [entry(1), entry(2)] };
}

// ---------------------------------------------------------------- the tests

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  home = mkdtempSync(join(tmpdir(), "maats-spinhold-"));
  mkdirSync(join(home, "packs"));
  cpSync(join(TEST_HOME, "packs", "assets"), join(home, "packs", "assets"), { recursive: true });
  copyFileSync(join(TEST_HOME, "packs", "world-z5.pmtiles"), join(home, "packs", "world-z5.pmtiles"));
  port = await freePort();
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  ({ page, external, errors, items } = await openPage(browser, port, VIEWPORT, prepare));
  await page.evaluate((ms) => window.__maats.sky.clock(ms), MOMENT);
  // Ships on (S) for one made-up ship to hover over (made-up "fleet:hover"), then off again.
  await page.keyboard.press("s");
  await until(async () => items.size > 0, "the engine told of no ship");
  ship = [...items.values()][0];
  await page.keyboard.press("s");
  await until(async () => (await attr('#toolbar-left [data-layer="ships"]', "aria-pressed")) === "false", "Ships did not go off");
  await pointerAway();
  await globe(true);
  await goTo(page, 10, 20, 1.6);
  await mapSettled(page);
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  if (home) rmSync(home, { recursive: true, force: true });
});

test("a: the mouse on a hazard's symbol holds the turning globe still, its card up; moved away, it goes on after a moment", async () => {
  // Hazards on (Z); ships and planes off, so that the symbol is the only thing under the pointer.
  await page.keyboard.press("z");
  await until(() => page.evaluate(() => window.__maats.hazards.hazards().length > 0), "the hazards did not come");
  for (const [key, id] of [["s", "ships"], ["p", "planes"]]) {
    if ((await attr(`#toolbar-left [data-layer="${id}"]`, "aria-pressed")) === "true") await page.keyboard.press(key);
  }
  await turning();
  const before = await spin();
  assert.equal(before.held, false);
  // A symbol drawn on its own on the near side of the ball, well inside the map (where it is now: the globe turns).
  const lone = await page.evaluate(() => {
    const m = window.__maats;
    const box = m.map.getContainer().getBoundingClientRect();
    const all = m.hazards.spots().filter((spot) => spot.x > box.left + 80 && spot.y > box.top + 80
      && spot.x < box.right - 80 && spot.y < box.bottom - 80 && m.nearSide(spot.lon, spot.lat));
    return all.find((one) => one.group === null && all.every((other) => other === one
      || Math.hypot(other.x - one.x, other.y - one.y) > 40)) ?? null;
  });
  assert.ok(lone, "no hazard symbol stands alone on the near side");
  // Onto it, as a hand would come (deck.gl tells of a hover when the pointer moves).
  const at = await page.evaluate((id) => window.__maats.hazards.spots().find((spot) => spot.id === id), lone.id);
  await page.mouse.move(at.x - 30, at.y - 30);
  await page.mouse.move(at.x, at.y, { steps: 4 });
  const onAt = Date.now();
  await state("held", "the mouse on a hazard did not hold it", 2000);
  const heldAfter = Date.now() - onAt;
  assert.ok(heldAfter < 300, `held ${heldAfter} ms after the mouse came onto it`);
  assert.equal(await page.isVisible("#hover-card"), true, "no card");
  const heldProbe = await spin();
  assert.equal(heldProbe.held, true);
  assert.equal(heldProbe.holds.hover, true);
  assert.equal(heldProbe.speed, 0);
  assert.equal(heldProbe.way, before.way, "the way was forgotten");
  // Still: no step, the middle where it was, for a second.
  const first = await centre();
  await sleep(1000);
  const later = await spin();
  const last = await centre();
  assert.equal(later.state, "held");
  assert.equal(later.steps, heldProbe.steps, "it stepped while held");
  assert.deepEqual(last, first, "the map moved while held");
  assert.equal(await page.isVisible("#hover-card"), true, "the card went");
  await shot(page, FOLDER, "a-held-under-the-mouse");
  // Off it, to space beside the ball (a corner of the map: no marker there, nor the Moon or the Sun).
  const box = await page.locator("#map").boundingBox();
  let away = null;
  for (const spot of [[box.x + 50, box.y + 50], [box.x + box.width - 60, box.y + 50], [box.x + 50, box.y + box.height - 60],
    [box.x + box.width - 60, box.y + box.height - 60]]) {
    await page.mouse.move(spot[0], spot[1], { steps: 3 });
    if (!(await page.isVisible("#hover-card"))) {
      away = spot;
      break;
    }
  }
  assert.ok(away, "no corner of the map without a card");
  const offAt = Date.now();
  await sleep(150);
  assert.equal((await spin()).state, "held", "it went on before the grace was over");
  await state("turning", "it did not go on once the mouse left the symbol", 1000);
  const goneAfter = Date.now() - offAt;
  const on = await spin();
  assert.equal(on.way, before.way, "it went on the other way");
  assert.equal(on.speed, before.speed, "it went on faster than the slow speed");
  assert.equal(on.held, false);
  const moved = await centre();
  await sleep(500);
  assert.notDeepEqual(await centre(), moved, "it does not turn");
  console.log(`held ${heldAfter} ms after the mouse came onto the symbol; went on ${goneAfter} ms after it left; `
    + `the slow speed ${on.speed} pixels a second, ${on.way}`);
  await pointerAway();
});

test("b: markers close together: from one to the next within the grace it never goes on in between", async () => {
  await turning();
  await record();
  // Staged: the pointer on hazard A, off it, and 200 ms later on news item B (as the layers tell it), then off.
  const lastOff = await page.evaluate(async ([a, b]) => {
    const { bus } = window.__maats;
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    bus.emit("hazard:hover", a);
    await wait(150);
    bus.emit("hazard:hover", null);
    await wait(200);
    bus.emit("news:hover", b);
    await wait(150);
    bus.emit("news:hover", null);
    return performance.now();
  }, [madeUp("hazard:hover", { x: 600, y: 300 }, "a"), madeUp("news:hover", { x: 620, y: 310 }, "b")]);
  await state("turning", "it did not go on after the last marker", 2000);
  const spins = await page.evaluate(() => window.__spins);
  const firstHeld = spins.findIndex((one) => one.state === "held");
  assert.ok(firstHeld >= 0, `never held: ${JSON.stringify(spins)}`);
  const between = spins.slice(firstHeld + 1).filter((one) => one.state !== "held" && one.at < lastOff + GRACE_MS - 20);
  assert.deepEqual(between, [], `it went on between the markers: ${JSON.stringify(spins)}`);
  const on = spins.find((one, index) => index > firstHeld && one.state === "turning");
  assert.ok(on.at - lastOff >= GRACE_MS - 20, `went on ${Math.round(on.at - lastOff)} ms after the last marker`);
  assert.equal(spins.filter((one) => one.state === "held").length, 1, `held more than once: ${JSON.stringify(spins)}`);
  console.log(`two markers 200 ms apart: held once, went on ${Math.round(on.at - lastOff)} ms after the last`);
});

test("c: it never starts a globe that is still, nor one on the flat map", async () => {
  await turning();
  // A press on the map stops it (as ever): still until the next fling.
  const { x, y } = await middle();
  await page.mouse.click(x + 300, y - 250);
  await state("still", "a click did not stop it", 2000);
  await pointerAway();
  const still = await spin();
  // A hover, and a ring menu, come and go: nothing starts.
  await emit("hazard:hover", madeUp("hazard:hover", { x: 600, y: 300 }, "c"));
  assert.equal((await spin()).state, "still");
  assert.equal((await spin()).held, false);
  await emit("hazard:hover", null);
  await emit("marker:group", { ...madeUpGroup({ x: 600, y: 300 }), via: "hover" });
  assert.equal((await spin()).state, "still");
  await emit("marker:group", null);
  // A real one too: the mouse over the hazards of the middle of the map and away.
  await page.mouse.move(x - 100, y - 60, { steps: 6 });
  await page.mouse.move(x + 100, y + 60, { steps: 6 });
  await pointerAway();
  await sleep(GRACE_MS + 300);
  const after = await spin();
  assert.equal(after.state, "still");
  assert.equal(after.steps, still.steps, "it stepped");
  assert.equal(after.flings, still.flings);
  // The flat map: "flat" throughout.
  await globe(false);
  assert.equal((await spin()).state, "flat");
  await emit("fleet:hover", madeUp("fleet:hover", { x: 600, y: 300 }, "c"));
  assert.equal((await spin()).state, "flat");
  await emit("fleet:hover", null);
  await sleep(GRACE_MS + 100);
  assert.equal((await spin()).state, "flat");
  await globe(true);
  await goTo(page, 10, 20, 1.6);
  await mapSettled(page);
  assert.equal((await spin()).state, "still");
});

test("d: every source of a hover card holds it, and a group's marker; bare map does not", async () => {
  const events = ["fleet:hover", "camera:hover", "news:hover", "race:hover", "hazard:hover", "infra:hover",
    "space:hover", "world:hover", "busy:hover", "sky:hover", "group:hover"];
  await turning();
  for (const event of events) {
    assert.equal((await spin()).state, "turning", `not turning before ${event}`);
    await emit(event, madeUp(event, { x: 640, y: 320 }, "d"));
    const held = await spin();
    assert.equal(held.state, "held", `${event} did not hold it`);
    await emit(event, left(event));
    assert.equal((await spin()).state, "held", `${event}: it went on before the grace`);
    await state("turning", `${event}: it did not go on`, 2000);
  }
  // A group of cameras and a group of markers each have their say: the pointer from a camera group straight onto a
  // marker group, the camera layer's "left" told last, still holds it.
  await emit("group:hover", { kind: "camera", key: "cameras-d" });
  await emit("group:hover", { kind: "marker", key: "markers-d" });
  await emit("group:hover", { kind: "camera", key: null });
  await sleep(GRACE_MS + 300);
  let probe = await spin();
  assert.equal(probe.state, "held", "the camera group's leaving let go of the marker group");
  assert.equal(probe.holds.hover, true);
  await emit("group:hover", { kind: "marker", key: null });
  await state("turning", "it did not go on once the pointer left the marker group", 2000);
  // The mouse resting on bare map (on the ball, the ocean or land with nothing on it) leaves it turning: a few
  // points are tried, from the ball's middle outwards, until one has nothing under the pointer for 1.5 s (a marker
  // the globe turns in under a resting mouse holds it, test m); on it, it turned all the while.
  const { x, y } = await middle();
  let bare = null;
  const tried = [];
  for (const [dx, dy] of [[0, 5], [-120, -60], [120, 60], [-120, 80], [120, -80], [0, -140], [0, 140], [-220, 0], [220, 0]]) {
    await page.mouse.move(x + dx, y + dy, { steps: 2 });
    await sleep(300);
    const first = await spin();
    if (first.holds.hover || first.state !== "turning") {
      tried.push(`${dx},${dy}: ${first.state} at once`);
      await pointerAway();
      await state("turning", "it did not go on", 2000);
      continue;
    }
    let clear = true;
    const until15 = Date.now() + 1500;
    while (Date.now() < until15) {
      probe = await spin();
      if (probe.holds.hover || probe.state !== "turning") {
        clear = false;
        break;
      }
      await sleep(50);
    }
    if (clear && (await spin()).steps > first.steps) {
      bare = [dx, dy];
      break;
    }
    tried.push(`${dx},${dy}: something came under it`);
    await pointerAway();
    await state("turning", "it did not go on", 2000);
  }
  assert.ok(bare, `no bare map found under the pointer: ${tried.join("; ")}`);
  console.log(`the pointer resting on bare map at ${bare.join(", ")} from the middle: turning all the while`
    + `${tried.length ? ` (tried first: ${tried.join("; ")})` : ""}`);
  await pointerAway();
  await state("turning", "it did not go on", 2000);
});

test("e: the keyboard on a group's marker holds it, and its ring menu open; Esc closes the ring and it goes on", async () => {
  await turning();
  // Staged: a group of two hazards in view, as markergroups.ts tells of one; its keyboard stop is made.
  const focused = await page.evaluate((group) => {
    const { bus } = window.__maats;
    bus.emit("marker:groups", { groups: [group] });
    const stop = document.querySelector("#marker-group-keys .marker-group-key");
    stop?.focus();
    return stop !== null && document.activeElement === stop;
  }, madeUpGroup({ x: 640, y: 330 }));
  assert.ok(focused, "no keyboard stop for the group");
  let probe = await spin();
  assert.equal(probe.state, "held", "the keyboard on the marker did not hold it");
  assert.equal(probe.holds.focus, true);
  // Enter on it: its ring menu opens, the keyboard in it. Held while it is open.
  await page.keyboard.press("Enter");
  await until(() => page.evaluate(() => window.__maats.bus.latest("marker:group")?.via === "key"), "Enter did not open the ring");
  probe = await spin();
  assert.equal(probe.state, "held");
  assert.equal(probe.holds.ring, true);
  await sleep(GRACE_MS + 200);
  assert.equal((await spin()).state, "held", "it went on with the ring menu open");
  // Esc: the ring closes, the keyboard back on the marker: still held. (Staged: the group told of again, as the
  // layer tells of the groups in view now and then: the made-up one is in no layer's list.)
  await emit("marker:groups", { groups: [madeUpGroup({ x: 640, y: 330 })] });
  await page.keyboard.press("Escape");
  await until(() => page.evaluate(() => window.__maats.bus.latest("marker:group") === null), "Esc did not close the ring");
  await sleep(GRACE_MS + 200);
  assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("marker-group-key")), true,
    "the keyboard did not go back to the marker");
  probe = await spin();
  assert.equal(probe.state, "held", "it went on with the keyboard on the marker");
  assert.equal(probe.holds.ring, false);
  // The keyboard elsewhere: it goes on after the grace.
  await page.evaluate(() => document.getElementById("globe-toggle").focus());
  assert.equal((await spin()).state, "held");
  await state("turning", "it did not go on once the keyboard left the marker", 2000);
  // A ring menu opened by the mouse (no keyboard in it) holds it too, until Esc closes it.
  await page.evaluate(() => document.activeElement?.blur());
  await emit("marker:group", { ...madeUpGroup({ x: 640, y: 330 }), via: "hover" });
  assert.equal((await spin()).state, "held", "the ring menu did not hold it");
  await sleep(GRACE_MS + 200);
  assert.equal((await spin()).state, "held", "it went on with the ring menu open");
  await page.keyboard.press("Escape");
  await until(() => page.evaluate(() => window.__maats.bus.latest("marker:group") === null), "Esc did not close the ring");
  await state("turning", "it did not go on once the ring closed", 2000);
  await page.evaluate(() => window.__maats.bus.emit("marker:groups", { groups: [] }));
});

test("f: a drag stops it as ever (nothing goes on after); the fling's own hand holds nothing", async () => {
  await turning();
  await emit("hazard:hover", madeUp("hazard:hover", { x: 640, y: 330 }, "f"));
  assert.equal((await spin()).state, "held");
  // Pressed and dragged slowly (no fling): stopped, and still a second after the grace.
  const { x, y } = await middle();
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 40, y, { steps: 5 });
  await sleep(250);
  await page.mouse.up();
  await state("still", "the drag did not stop it", 2000);
  await emit("hazard:hover", null);
  await pointerAway();
  await sleep(GRACE_MS + 1000);
  assert.equal((await spin()).state, "still", "it went on after a drag");
  assert.equal((await spin()).held, false);

  // A fling let go with a marker under the pointer (staged: its hover told just before the release), a moment later
  // another (within HOLD_AFTER_FLING_MS): it keeps turning. A marker after that holds it.
  await fling(30, 8, () => emit("hazard:hover", madeUp("hazard:hover", { x: 640, y: 330 }, "f-under")));
  assert.equal((await spin()).state, "flung", "a marker under the fling's release held it");
  await emit("hazard:hover", madeUp("hazard:hover", { x: 642, y: 330 }, "f-under"));
  await emit("hazard:hover", null);
  await emit("news:hover", madeUp("news:hover", { x: 650, y: 330 }, "f-next"));
  assert.equal((await spin()).state, "flung", "a marker the fling's hand came onto held it");
  await sleep(AFTER_FLING_MS + 100);
  assert.equal((await spin()).state, "flung", "the fling's own marker held it later");
  await emit("news:hover", null);
  await emit("hazard:hover", madeUp("hazard:hover", { x: 660, y: 330 }, "f-later"));
  assert.equal((await spin()).state, "held", "a marker after the fling did not hold it");
  await emit("hazard:hover", null);
  // The hold lets it go on at the slow speed.
  await state("turning", "it did not go on", 2000);
  await pointerAway();
});

test("g: a finger has no hover: a touch screen's leaves it turning", async () => {
  await turning();
  await pointerAway();
  // Staged: a finger's move over the map (a PointerEvent of the test's own).
  await page.evaluate(() => {
    const canvas = window.__maats.map.getCanvas();
    const box = canvas.getBoundingClientRect();
    canvas.dispatchEvent(new PointerEvent("pointermove", { pointerType: "touch", bubbles: true, cancelable: true,
      clientX: box.left + 40, clientY: box.top + 40, isPrimary: true, pointerId: 7 }));
  });
  await emit("fleet:hover", madeUp("fleet:hover", { x: 640, y: 330 }, "g"));
  await sleep(300);
  assert.equal((await spin()).state, "turning", "a finger's hover held it");
  assert.equal((await spin()).held, false);
  await emit("fleet:hover", null);
  // The mouse again: a hover holds.
  await page.mouse.move(60, 60);
  const { x, y } = await middle();
  await page.mouse.move(x - 500, y - 250);
  await emit("hazard:hover", madeUp("hazard:hover", { x: 640, y: 330 }, "g-mouse"));
  assert.equal((await spin()).state, "held", "the mouse's hover did not hold it");
  await emit("hazard:hover", null);
  await pointerAway();
  await state("turning", "it did not go on", 2000);
});

test("h: the pointer leaving the map lets go of every hover, even one no layer took back", async () => {
  await turning();
  const { x, y } = await middle();
  await page.mouse.move(x - 500, y - 250);
  // Staged: a card whose layer never says it is gone.
  await emit("hazard:hover", madeUp("hazard:hover", { x: 640, y: 330 }, "h"));
  assert.equal((await spin()).state, "held");
  await sleep(GRACE_MS + 200);
  assert.equal((await spin()).state, "held", "it went on with the hover still told");
  const leftAt = Date.now();
  await pointerAway();
  await state("turning", "it did not go on once the pointer left the map", 2000);
  const after = Date.now() - leftAt;
  assert.ok(after >= GRACE_MS - 50, `went on ${after} ms after the pointer left`);
  await emit("hazard:hover", null);
});

test("i: Settings open leaves it turning, dimmed underneath, even opened with the mouse resting on a marker", async () => {
  await turning();
  await page.keyboard.press(",");
  await until(() => page.isVisible("#settings-panel"), "Settings did not open");
  const first = (await spin()).steps;
  await sleep(600);
  const open = await spin();
  assert.equal(open.state, "turning", "Settings stopped it");
  assert.ok(open.steps > first, "it did not turn under Settings");
  await shot(page, FOLDER, "i-settings-over-the-turning-globe");
  await page.keyboard.press("Escape");
  await until(async () => !(await page.isVisible("#settings-panel")), "Settings did not close");
  // The mouse resting on a hazard holds it; Settings opened with the keyboard (the mouse not moved): the dim comes
  // between, and it goes on after the grace.
  await turning();
  const lone = await loneHazard();
  assert.ok(lone, "no hazard symbol stands alone on the near side");
  await onto(await hazardNow(lone.id));
  await state("held", "the mouse on a hazard did not hold it", 2000);
  const openedAt = Date.now();
  await page.keyboard.press(",");
  await until(() => page.isVisible("#settings-panel"), "Settings did not open");
  await state("turning", "it stayed held under Settings", GRACE_MS + 1000);
  const after = await spin();
  assert.equal(after.holds.hover, false);
  console.log(`Settings opened over a held globe: went on ${Date.now() - openedAt} ms later`);
  await page.keyboard.press("Escape");
  await until(async () => !(await page.isVisible("#settings-panel")), "Settings did not close");
  await pointerAway();
});

test("j: the real mouse on a group's marker holds it (no card), and on a ship (its card up)", async () => {
  await turning();
  // A group of hazards on the near side, well inside the map and away from other markers (Z is on since test a).
  const group = await page.evaluate(() => {
    const m = window.__maats;
    const box = m.map.getContainer().getBoundingClientRect();
    const all = m.markerGroups.groups();
    return all.find((one) => one.keys.length > 1 && one.x > box.left + 100 && one.y > box.top + 100
      && one.x < box.right - 100 && one.y < box.bottom - 100 && m.nearSide(one.lon, one.lat)
      && all.every((other) => other === one || Math.hypot(other.x - one.x, other.y - one.y) > 40)) ?? null;
  });
  assert.ok(group, "no group of markers stands alone on the near side");
  const groupAt = await page.evaluate((key) => window.__maats.markerGroups.groups().find((one) => one.key === key) ?? null,
    group.key);
  await onto(groupAt ?? group);
  await state("held", "the mouse on a group's marker did not hold it", 2000);
  let probe = await spin();
  assert.equal(probe.holds.hover, true);
  assert.deepEqual(await page.evaluate(() => window.__maats.bus.latest("group:hover")), { kind: "marker", key: group.key });
  assert.equal(await page.isVisible("#hover-card"), false, "a card over a group");
  // Away (its ring, if it opened after the rest, closed with Esc): it goes on.
  await pointerAway();
  if (await page.evaluate(() => window.__maats.bus.latest("marker:group") !== null)) await page.keyboard.press("Escape");
  await state("turning", "it did not go on once the mouse left the group", GRACE_MS + 2000);

  // Ships on (S): the mouse on a real ship holds it, its card up. (The made-up ships lie in crowds by the ports: the
  // one with the fewest things drawn round it is taken.)
  await page.keyboard.press("s");
  await until(async () => (await attr('#toolbar-left [data-layer="ships"]', "aria-pressed")) === "true", "Ships did not come on");
  let shipAt = null;
  await until(async () => {
    // (The engine tells of the ships again once Ships is on: the list grows.)
    const shipIds = [...items.values()].filter((item) => item[1] === 0).map((item) => item[0]);
    shipAt = await page.evaluate((ids) => {
      const { map, fleet, nearSide } = window.__maats;
      const box = map.getContainer().getBoundingClientRect();
      let best = null;
      for (const id of ids) {
        const at = fleet.positionOf(id);
        if (!at || !nearSide(at[0], at[1])) continue;
        const here = map.project(at);
        if (here.x < 120 || here.y < 120 || here.x > box.width - 120 || here.y > box.height - 120) continue;
        const round = fleet.overlay.pickObjects({ x: here.x - 25, y: here.y - 25, width: 50, height: 50 }).length;
        if (best === null || round < best.round) best = { id, round };
      }
      return best;
    }, shipIds);
    return shipAt !== null;
  }, "no ship on the near side", 15000);
  assert.equal((await spin()).state, "turning", "Ships on stopped it");
  const shipNow = await page.evaluate(({ id }) => {
    const { map, fleet } = window.__maats;
    const box = map.getContainer().getBoundingClientRect();
    const here = map.project(fleet.positionOf(id));
    return { x: box.left + here.x, y: box.top + here.y };
  }, shipAt);
  await onto(shipNow);
  await state("held", "the mouse on a ship did not hold it", 2000);
  probe = await spin();
  assert.equal(probe.holds.hover, true);
  assert.match(await page.evaluate(() => window.__maats.bus.latest("fleet:hover")?.id ?? ""), /^s:/, "not over a ship");
  assert.equal(await page.isVisible("#hover-card"), true, "no card over the ship");
  await shot(page, FOLDER, "j-held-under-a-ship");
  await pointerAway();
  await state("turning", "it did not go on once the mouse left the ship", GRACE_MS + 2000);
  await page.keyboard.press("s");
  await until(async () => (await attr('#toolbar-left [data-layer="ships"]', "aria-pressed")) === "false", "Ships did not go off");
});

test("k: a ring item picked with the mouse leaves no hold behind; it goes on once the pointer is away", async () => {
  await turning();
  await page.evaluate(() => document.activeElement?.blur());
  // Staged: a made-up group in view and its ring opened by a rest of the pointer, as markergroups.ts would.
  const group = madeUpGroup({ x: 640, y: 330 });
  await emit("marker:groups", { groups: [group] });
  await emit("marker:group", { ...group, via: "hover" });
  assert.equal((await spin()).state, "held", "the ring menu did not hold it");
  const item = page.locator("#marker-ring .ring-item[data-marker]").first();
  await item.waitFor();
  await item.click();
  await until(() => page.evaluate(() => window.__maats.bus.latest("marker:group") === null), "the pick did not close the ring");
  await pointerAway();
  await state("turning", "a mouse pick left it held", GRACE_MS + 1000);
  const probe = await spin();
  assert.deepEqual(probe.holds, { hover: false, ring: false, focus: false });
  assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("marker-group-key") ?? false), false,
    "the mouse's pick put the keyboard on the group's stop");
  await emit("marker:groups", { groups: [] });
});

test("l: a marker the globe turns in under a mouse resting on the map holds it", async () => {
  await turning();
  // A lone hazard, and the way it goes across the page (measured over a second).
  const lone = await loneHazard();
  assert.ok(lone, "no hazard symbol stands alone on the near side");
  await sleep(1000);
  const then = await hazardNow(lone.id);
  const vx = then.x - lone.x;
  const vy = then.y - lone.y;
  const speed = Math.hypot(vx, vy);
  assert.ok(speed > 1, `the hazard hardly moves: ${speed.toFixed(2)} px a second`);
  let restedAt = null;
  let seconds = 0;
  for (const ahead of [30, 45, 60]) {
    // The mouse straight to a point ahead of it on its way (one move: it crosses nothing), then left alone.
    const now = await hazardNow(lone.id);
    seconds = ahead / speed;
    await page.mouse.move(now.x + vx * seconds, now.y + vy * seconds);
    await sleep(200);
    const probe = await spin();
    if (probe.state === "turning" && !probe.holds.hover) {
      restedAt = Date.now();
      break;
    }
    await pointerAway();
    await state("turning", "it did not go on", 2000);
  }
  assert.ok(restedAt, "something was under the pointer at once at every point tried");
  await state("held", "the hazard turned in under the resting mouse and did not hold it", seconds * 1000 + 4000);
  const held = await spin();
  assert.equal(held.holds.hover, true);
  assert.equal(await page.isVisible("#hover-card"), true, "no card");
  console.log(`a hazard ${(seconds * speed).toFixed(0)} px ahead at ${speed.toFixed(1)} px a second: held `
    + `${Date.now() - restedAt} ms after the mouse came to rest (about ${Math.round(seconds * 1000)} ms expected)`);
  await shot(page, FOLDER, "l-turned-in-under-the-mouse");
  await pointerAway();
  await state("turning", "it did not go on", GRACE_MS + 2000);
});

test("m: nothing left this PC; no page error, no policy violation", async () => {
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
  assert.deepEqual(await page.evaluate(() => window.__policy), []);
});
