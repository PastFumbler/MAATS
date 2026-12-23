// The tracking strip and the card's cross (docs/research/ui-overhaul/DESIGN.md 4.2; stage R1, step 3), on the real
// page in headless Edge against the real engine with `--source fake`.
//
// The strip stands over the top of the side panel whenever it is open: "Nothing tracked" over "Click a ship or a
// plane to track it", or "Tracking NAME" over "Following" or "Not following", with Center (while the map has let
// go) and Stop. Stop, or Esc in its turn, says "Stopped tracking NAME." with Undo for 8 seconds, ahead of any note
// of the feeds. The cross at the head of the panel closes the card on show and never stops the tracking. (Zooming
// with the map's own buttons while tracking is step 4's: tests/window/placebar.test.mjs.)
//
//   cd window && npm run test:window
//
// Screenshots go to tests/artifacts/tracking/. Every name and position is made up.

import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  findLoneObject, freePort, launchBrowser, openPage, shot, sleep, slidesSettled, startTestEngine, stopEngine, TEST_HOME,
  whereOnScreen,
} from "./harness.mjs";

const FOLDER = "tracking";
const VIEWPORT = { width: 1366, height: 768 };
/** Moored, so that it stays still under the pointer. */
const PILOT = "s:200000003";
const PILOT_NAME = "TESTWAVE PILOT";
/** The Stop note's key in the Notes slot (ui/slots.ts names the app's own notes "own:<id>"). */
const STOPPED = "own:stopped";
/** A country's card: one the cross closes that needs nothing from outside this PC. */
const COUNTRY = { key: "FJ", cc: "FJ", name: "Fiji" };

let port, home, engine, browser, page, external, errors, items;

const text = async (selector) => ((await page.textContent(selector)) ?? "").replace(/\s+/g, " ").trim();
const visible = async (selector) => { await slidesSettled(page); return page.isVisible(selector); };
const strip = () => page.evaluate(() => window.__maats.tracking.now());
const notes = () => page.evaluate(() => window.__maats.slots.notes());
const tracked = () => page.evaluate(() => ({ id: window.__maats.fleet.selectedId, following: window.__maats.fleet.following }));
const engineState = () => page.evaluate(async () => (await fetch("/api/state")).json());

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

/** Country outlines on or off (Y, as the Settings switch): a country's card needs them on. */
async function outlines(on) {
  if ((await engineState()).settings.countries === on) return;
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  await page.keyboard.press("y");
  await until(async () => (await engineState()).settings.countries === on, `Country outlines did not go ${on ? "on" : "off"}`);
}

/** Tracks the ship as a click on it would, and waits until the camera follows it and the panel rests. */
async function track(id = PILOT, zoom = 8) {
  await page.evaluate(([id, zoom]) => {
    const { map, fleet, bus } = window.__maats;
    map.jumpTo({ center: fleet.positionOf(id), zoom, bearing: 0, pitch: 0 });
    bus.emit("fleet:select", { id });
  }, [id, zoom]);
  await page.waitForFunction((id) => window.__maats.fleet.selectedId === id && window.__maats.fleet.following, id);
  await page.waitForFunction(() => !window.__maats.map.isMoving());
  await slidesSettled(page);
  await sleep(200);
}

async function letGo() {
  await page.evaluate(() => window.__maats.bus.emit("fleet:select", null));
  await page.waitForFunction(() => window.__maats.fleet.selectedId === null);
  await slidesSettled(page);
}

/** A drag of the map with the mouse from a point well away from the ship: the camera lets go. */
async function drag(dx, dy) {
  const map = await page.locator("#map").boundingBox();
  const from = { x: map.x + map.width * 0.3, y: map.y + map.height * 0.7 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + dx, from.y + dy, { steps: 10 });
  await sleep(300);
  await page.mouse.up();
  await page.waitForFunction(() => !window.__maats.map.isMoving());
}

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  // A data folder of its own: the layers set here stay out of the shared one.
  home = mkdtempSync(join(tmpdir(), "maats-tracking-"));
  cpSync(join(TEST_HOME, "packs"), join(home, "packs"), { recursive: true });
  port = await freePort();
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  ({ page, external, errors, items } = await openPage(browser, port, VIEWPORT));
  await layers({ ships: true });
  await page.waitForFunction(() => window.__maats.fleet.size().ships > 2900, null, { timeout: 20000 });
  errors.length = 0;
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  if (home) rmSync(home, { recursive: true, force: true });
});

test("a: with the panel closed there is no strip; with it open and nothing tracked it asks for a click", async () => {
  assert.equal((await tracked()).id, null);
  assert.ok(!(await visible("#tracking")), "the strip shows with the panel closed");
  await layers({ news: true });
  try {
    if (await visible("#dock-handle")) await page.click("#dock-handle");
    await page.waitForSelector("#details", { state: "visible" });
    await slidesSettled(page);
    await page.waitForSelector("#tracking", { state: "visible" });
    const now = await strip();
    assert.deepEqual({ state: now.state, label: now.label, name: now.name, words: now.words, stop: now.stop, center: now.center },
      { state: "none", label: "Nothing tracked", name: "", words: "Click a ship or a plane to track it", stop: false, center: false });
    assert.equal(await text("#tracking .line-1"), "Nothing tracked");
    assert.ok(!(await visible("#details-stop")) && !(await visible("#map-center")), "Stop or Center shows with nothing tracked");
    // The News tab has its own cross (until R3a): the card's cross is not shown.
    assert.equal(await page.getAttribute("#details", "data-tab"), "news");
    assert.ok(!(await visible("#dock-close")), "the card's cross shows on the News tab");
    await shot(page, FOLDER, "a-nothing-tracked", page.locator("#tracking"));
  } finally {
    await layers({ news: false });
    await page.waitForSelector("#details", { state: "hidden" });
    await slidesSettled(page);
  }
  assert.ok(!(await visible("#tracking")), "the strip stayed after the panel closed");
  assert.deepEqual(errors, []);
  nothingLeftThisPc();
});

test("b: a click on a ship tracks it: 'Tracking NAME', 'Following', Stop shown, Center not", async () => {
  // A ship standing alone, so that the click can only mean that one.
  const id = await findLoneObject(page, items, 0, 8);
  const name = items.get(id)[9];
  await page.waitForFunction(() => !window.__maats.map.isMoving());
  const at = await whereOnScreen(page, items, id);
  await page.mouse.click(at.x, at.y);
  await page.waitForFunction((id) => window.__maats.fleet.selectedId === id, id, { timeout: 5000 });
  await page.waitForSelector("#tracking", { state: "visible" });
  await until(async () => (await strip()).name === name, async () => `the strip says ${JSON.stringify(await strip())}, not ${name}`);
  const now = await strip();
  assert.equal(now.state, "following");
  assert.equal(now.label, "Tracking");
  assert.equal(now.words, "Following");
  assert.ok(now.stop && !now.center, `Stop ${now.stop}, Center ${now.center}`);
  assert.equal(await text("#tracking .line-1"), `Tracking ${name}`);
  assert.equal(await page.getAttribute("#tracking-icon", "href"), "#i-ship");
  // Stop reads "Stop", says what it does in full, and prints no key; Esc is still its key.
  assert.equal(await text("#details-stop"), "Stop");
  assert.equal(await page.getAttribute("#details-stop", "aria-label"), "Stop tracking");
  assert.equal(await page.getAttribute("#details-stop", "aria-keyshortcuts"), "Escape");
  assert.equal(await page.locator("#tracking kbd").count(), 0, "the strip prints a key");
  // The ship's own card: Stop stands just above it, so there is no cross.
  assert.equal(await page.getAttribute("#details", "data-form"), "object");
  assert.ok(!(await visible("#dock-close")), "the cross shows on the tracked ship's own card");
  await shot(page, FOLDER, "b-following", page.locator("#tracking"));
  await shot(page, FOLDER, "b-following-window");
  await letGo();
  assert.deepEqual(errors, []);
});

test("c: a drag lets go: 'Not following', Center shown with its tip; Center follows again", async () => {
  await track();
  await drag(220, -60);
  await page.waitForSelector("#map-center", { state: "visible" });
  const now = await strip();
  assert.equal(now.state, "free");
  assert.equal(now.words, "Not following");
  assert.ok(now.center && now.stop);
  assert.equal(await text("#map-center"), "Center");
  assert.equal(await page.getAttribute("#map-center", "data-tip"), `Center on ${PILOT_NAME}`);
  assert.equal(await page.getAttribute("#map-center", "aria-label"), `Center the map on ${PILOT_NAME} and follow it again`);
  assert.equal(await page.getAttribute("#map-center", "aria-keyshortcuts"), "T Escape");
  // While Center shows, Esc is its key, not Stop's.
  assert.equal(await page.getAttribute("#details-stop", "aria-keyshortcuts"), null);
  // Both buttons in the strip, on its second line, 32 px high at the unit, Center left of Stop.
  const box = await page.locator("#tracking").boundingBox();
  const center = await page.locator("#map-center").boundingBox();
  const stop = await page.locator("#details-stop").boundingBox();
  for (const [name, button] of [["Center", center], ["Stop", stop]]) {
    assert.ok(button.x >= box.x && button.x + button.width <= box.x + box.width + 0.5
      && button.y >= box.y + box.height / 3 && button.y + button.height <= box.y + box.height + 0.5,
      `${name} is not on the strip's second line: ${JSON.stringify([button, box])}`);
    assert.ok(button.height >= 32 - 0.5, `${name} is ${button.height} px high`);
  }
  assert.ok(center.x + center.width <= stop.x, "Center is not left of Stop");
  await shot(page, FOLDER, "c-not-following", page.locator("#tracking"));

  await page.click("#map-center");
  await page.waitForFunction(() => window.__maats.fleet.following, null, { timeout: 4000 });
  await until(async () => (await strip()).state === "following", "the strip did not say 'Following' again");
  assert.ok(!(await visible("#map-center")), "Center stayed after the map followed again");
  assert.equal(await page.getAttribute("#details-stop", "aria-keyshortcuts"), "Escape");
  assert.deepEqual(errors, []);
});

test("d: Stop lets go and says so with Undo for 8 seconds; Undo tracks it again", async () => {
  await track();
  await page.click("#details-stop");
  await page.waitForFunction(() => window.__maats.fleet.selectedId === null);
  await until(async () => (await notes()).now?.id === STOPPED, async () => `no Stop note: ${JSON.stringify(await notes())}`, 3000);
  assert.equal((await notes()).now.words, `Stopped tracking ${PILOT_NAME}.`);
  assert.equal(await text("#slot-note-words"), `Stopped tracking ${PILOT_NAME}.`);
  assert.ok(await visible("#slot-note-do"));
  assert.equal(await text("#slot-note-do"), "Undo");
  assert.ok(!(await visible("#tracking")), "the strip stayed with the panel closed");
  await shot(page, FOLDER, "d-stopped-note", page.locator("#slot-notes"));
  await page.click("#slot-note-do");
  // The pointer off the Notes slot: a note under it is held there.
  await page.mouse.move(VIEWPORT.width * 0.3, VIEWPORT.height * 0.7);
  await page.waitForFunction((id) => window.__maats.fleet.selectedId === id, PILOT, { timeout: 4000 });
  await page.waitForSelector("#tracking", { state: "visible" });
  await until(async () => (await strip()).name === PILOT_NAME, "the strip did not name the ship again after Undo");
  await until(async () => (await notes()).now?.id !== STOPPED, "the Stop note stayed after Undo", 3000);
  // Stop pressed with the keyboard: the keyboard goes to the map, not to the page.
  await page.focus("#details-stop");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => window.__maats.fleet.selectedId === null);
  await until(() => page.evaluate(() => document.activeElement?.classList.contains("maplibregl-canvas")),
    "the keyboard did not go to the map after Stop", 2000);
  await slidesSettled(page);
  assert.deepEqual(errors, []);
});

test("e: the Stop note shows at once even while a note of the feeds shows ('Zoom in to see cameras')", async () => {
  // The Stop note of d has had its 8 seconds first.
  await until(async () => (await notes()).now?.kind !== "own", "the note of d stayed", 12000);
  await track(PILOT, 4);
  await layers({ cameras: true });
  try {
    await until(async () => (await notes()).now?.kind === "feed", async () => `no note of the feeds: ${JSON.stringify(await notes())}`, 8000);
    assert.match((await notes()).now.words, /Zoom in to see cameras/);
    await page.click("#details-stop");
    await until(async () => (await notes()).now?.id === STOPPED, async () => `the Stop note waits: ${JSON.stringify(await notes())}`, 1000);
    const said = await notes();
    assert.equal(said.now.kind, "own");
    assert.equal(said.now.words, `Stopped tracking ${PILOT_NAME}.`);
    assert.ok(said.waiting.length >= 1, "the note of the feeds was dropped, not kept waiting");
    await shot(page, FOLDER, "e-stop-before-feeds", page.locator("#slot-notes"));
  } finally {
    await layers({ cameras: false });
    if ((await tracked()).id !== null) await letGo();
  }
  assert.deepEqual(errors, []);
});

test("f: Esc does what Stop does: lets go and leaves the note with Undo", async () => {
  await track();
  // The keyboard on the page, in no box.
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => window.__maats.fleet.selectedId === null);
  await until(async () => (await notes()).now?.id === STOPPED, "Esc left no Stop note", 3000);
  assert.equal((await notes()).now.words, `Stopped tracking ${PILOT_NAME}.`);
  assert.equal(await text("#slot-note-do"), "Undo");
  assert.deepEqual(errors, []);
});

test("g: the cross closes another card (a country's) and the ship stays tracked; the keyboard goes to the ship's card", async () => {
  await track();
  await outlines(true);
  try {
    await page.evaluate((country) => window.__maats.bus.emit("country:select", country), COUNTRY);
    await page.waitForFunction(() => document.getElementById("details").dataset.form === "country");
    await slidesSettled(page);
    assert.ok(await visible("#dock-close"), "no cross on the country's card");
    assert.equal(await page.getAttribute("#dock-close", "aria-label"), "Close this card");
    // The strip still names the ship, with Stop: the card on top changes nothing of the tracking.
    const now = await strip();
    assert.equal(now.name, PILOT_NAME);
    assert.ok(now.stop);
    // At the head of the panel, right under the strip, 32 px square, at the right.
    const box = await page.locator("#tracking").boundingBox();
    const details = await page.locator("#details").boundingBox();
    const cross = await page.locator("#dock-close").boundingBox();
    assert.ok(cross.y >= box.y + box.height - 0.5 && cross.y + cross.height <= box.y + box.height + 44 + 0.5,
      `the cross is not in the head row under the strip: ${JSON.stringify([cross, box])}`);
    assert.ok(details.x + details.width - (cross.x + cross.width) < 12, "the cross is not at the panel's right");
    assert.ok(cross.height >= 32 - 0.5 && cross.width >= 32 - 0.5, `the cross is ${cross.width} x ${cross.height}`);
    await shot(page, FOLDER, "g-card-cross", page.locator("#details"));
    const headOnCountry = await page.locator("#details .dock-head").boundingBox();
    await page.click("#dock-close");
    await page.waitForFunction(() => document.getElementById("details").dataset.form === "object");
    assert.equal(await page.evaluate(() => window.__maats.bus.latest("country:select")), null);
    assert.equal((await tracked()).id, PILOT, "the cross stopped the tracking");
    assert.ok(!(await visible("#dock-close")), "the cross stayed on the ship's own card");
    // The head row stays on the ship's own card, at the same place and height (DESIGN.md 4.1): no title moves.
    await slidesSettled(page);
    const headOnShip = await page.locator("#details .dock-head").boundingBox();
    assert.ok(headOnShip && Math.abs(headOnShip.y - headOnCountry.y) <= 0.5 && Math.abs(headOnShip.height - headOnCountry.height) <= 0.5,
      `the head row moved: ${JSON.stringify([headOnCountry, headOnShip])}`);

    // With the keyboard: the cross closes the card and the keyboard goes to the ship's card, not to the page.
    await page.evaluate((country) => window.__maats.bus.emit("country:select", country), COUNTRY);
    await page.waitForFunction(() => document.getElementById("details").dataset.form === "country");
    await slidesSettled(page);
    await page.focus("#dock-close");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.getElementById("details").dataset.form === "object");
    await until(() => page.evaluate(() => {
      const active = document.activeElement;
      return active !== null && active !== document.body && document.getElementById("details").contains(active);
    }), async () => `the keyboard went to ${await page.evaluate(() => document.activeElement?.id || document.activeElement?.className)}`, 2000);
    assert.equal((await tracked()).id, PILOT);
  } finally {
    await page.evaluate(() => window.__maats.bus.emit("country:select", null));
    await letGo();
    await outlines(false);
  }
  assert.deepEqual(errors, []);
});

test("h: with nothing tracked the cross closes the card and the panel; the keyboard goes to the map", async () => {
  await outlines(true);
  try {
    await page.evaluate((country) => window.__maats.bus.emit("country:select", country), COUNTRY);
    await page.waitForFunction(() => document.getElementById("details").dataset.form === "country");
    await slidesSettled(page);
    await page.waitForSelector("#tracking", { state: "visible" });
    assert.equal((await strip()).state, "none");
    assert.ok(!(await visible("#details-stop")), "Stop shows with nothing tracked");
    await page.focus("#dock-close");
    await page.keyboard.press("Enter");
    await page.waitForSelector("#details", { state: "hidden" });
    await until(() => page.evaluate(() => document.activeElement?.classList.contains("maplibregl-canvas")),
      "the keyboard did not go to the map", 2000);
    await slidesSettled(page);
    assert.ok(!(await visible("#tracking")), "the strip stayed with the panel closed");
  } finally {
    await page.evaluate(() => window.__maats.bus.emit("country:select", null));
    await outlines(false);
  }
  assert.deepEqual(errors, []);
  nothingLeftThisPc();
});
