// Cameras close together: groups and their ring menu (docs/ARCHITECTURE.md,
// "Cameras", "Cameras close together: groups"). The real page in headless
// Edge against the real engine with the fake fleet, in a data folder of the
// test's own; the camera routes are answered by a stand-in written here, with
// made-up cameras (no picture of a real camera, nothing leaves this PC):
//
//   - the engine is never told that Cameras is on (the stand-in keeps that
//     switch to itself), so it contacts nobody;
//   - pictures are data: addresses drawn here.
//
//   cd window && npm run test:window
//
// Every step saves a screenshot to tests/artifacts/camgroups/.

import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  frameTimes, freePort, goTo, launchBrowser, mapSettled, openPage, pictureFacts, shot, sleep, startTestEngine,
  stopEngine, TEST_HOME, tinyPacks,
} from "./harness.mjs";

const FOLDER = "camgroups";
const VIEWPORT = { width: 1600, height: 900 };
/** Where the made-up cameras are (near Helsinki; every position is made up). */
const PLACE = [24.94, 60.17];
const ZOOM = 13;

// ---------------------------------------------------------------- the made-up cameras

/** The position `dx`, `dy` map pixels (at `zoom`) from PLACE: the map's own measure, 512 px wide at zoom 0. */
function offset(dx, dy, zoom = ZOOM) {
  const size = 512 * 2 ** zoom;
  const x0 = ((PLACE[0] + 180) / 360) * size;
  const y0 = (0.5 - Math.log(Math.tan(Math.PI / 4 + (PLACE[1] * Math.PI) / 360)) / (2 * Math.PI)) * size;
  const lon = ((x0 + dx) / size) * 360 - 180;
  const lat = (180 / Math.PI) * Math.atan(Math.sinh(Math.PI - (2 * Math.PI * (y0 + dy)) / size));
  return [lat, lon];
}

const svg = (words) => "data:image/svg+xml," + encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#1f4a3a"/>`
  + `<text x="320" y="190" font-size="34" text-anchor="middle" fill="#fff" font-family="sans-serif">${words}</text></svg>`);

/**
 * A made-up camera `dx`, `dy` pixels from PLACE. `named: false` leaves the
 * name out of its marker (the ring then asks for it, as the hover card does).
 */
function camera(n, dx, dy, mode, kind, name, { named = true, source = "fi" } = {}) {
  const [lat, lon] = offset(dx, dy);
  return {
    id: `c:${source}:${n}`, name, mode, kind, lat, lon, named,
    url: mode === "youtube" ? "abcDEF12_-x" : mode === "link" ? "https://example.org/made-up-camera" : svg(name),
    still_url: mode === "hls" ? svg(`Still of ${name}`) : null, refresh_s: mode === "image" ? 60 : null,
    direction: null, source: "Made-up cameras", credit: "Made up for the tests", credit_link: "https://example.org/",
    licence: "none: made up", page: null,
  };
}

/** Five cameras within 9 px of each other: one group. */
const HARBOUR = [
  camera(1, -200, 0, "youtube", "port", "Harbour live stream"),
  camera(2, -194, 3, "image", "port", "South Harbour, Katajanokka ferry terminal west quay"),
  camera(3, -205, 4, "hls", "road", "Mannerheimintie at Kaivokatu"),
  camera(4, -197, -7, "link", "city", "Market square webcam"),
  camera(5, -208, -3, "image", "weather", "Weather mast on the pier", { named: false }),
];
/** One camera alone: it behaves exactly as it always did. */
const LONE = camera(6, 150, 0, "image", "road", "Lone road camera");
/** Three views from one mast, alone: one marker with a stack, as before. */
const MAST = [7, 8, 9].map((n) => camera(n, 0, 150, "image", "road", "Mast camera"));
/** A mast of three and a camera beside it: a group of two spots, four cameras. */
const QUAY = [
  ...[10, 11, 12].map((n) => camera(n, 250, 120, "image", "port", "Quay mast")),
  camera(13, 262, 120, "image", "port", "Quay camera"),
];
/** Twelve cameras within 15 px: seven in the ring and "+5 more". */
const CROWD = Array.from({ length: 12 }, (_, i) => camera(20 + i, -150 + (i % 4) * 4, -180 + Math.floor(i / 4) * 4,
  i % 3 === 0 ? "link" : "image", i % 2 ? "city" : "road", `Crowd camera ${i + 1}`));
const ALL = [...HARBOUR, LONE, ...MAST, ...QUAY, ...CROWD];

function makeStandIn() {
  const stub = {
    layers: { cameras: false },
    cameras: [...ALL],
    asked: { cameras: 0, camera: [] },
    lastStatus: null,
    socket: null,
    sources() {
      const state = stub.layers.cameras ? "live" : "off";
      return [{
        id: "fi", label: "Made-up cameras", kind: "cameras", state, detail: "", count: state === "live" ? stub.cameras.length : 0,
        age: state === "off" ? null : 60, credit: "Made up for the tests", link: "https://example.org/",
        credit_detail: "Made up for the tests", licence: "none: made up", default_on: true, enabled: true, error: null,
      }];
    },
    status(real) {
      return {
        ...real, layers: { ...real.layers, ...stub.layers },
        sources: [...real.sources.filter((source) => source.kind !== "cameras"), ...stub.sources()],
      };
    },
    pushStatus() {
      if (stub.lastStatus) stub.socket?.send(JSON.stringify({ t: "status", ...stub.status(stub.lastStatus) }));
    },
  };
  stub.install = async (page) => {
    await page.routeWebSocket(/\/ws$/, (socket) => {
      const server = socket.connectToServer();
      stub.socket = socket;
      server.onMessage((text) => {
        const message = JSON.parse(text);
        if (message.t !== "status") return socket.send(text);
        stub.lastStatus = { layers: message.layers, sources: message.sources };
        socket.send(JSON.stringify({ t: "status", ...stub.status(stub.lastStatus) }));
      });
      socket.onMessage((text) => server.send(text));
    });
    await page.route(/\/api\/state$/, async (route) => {
      const real = await (await route.fetch()).json();
      stub.lastStatus = { layers: real.layers, sources: real.sources };
      await route.fulfill({ json: { ...real, ...stub.status(real) } });
    });
    await page.route(/\/api\/layers$/, async (route) => {
      // Cameras stays here; the engine is only told about the rest.
      const { cameras, ...rest } = route.request().postDataJSON();
      if (cameras !== undefined) stub.layers.cameras = cameras;
      const real = await (await route.fetch({ postData: JSON.stringify(rest) })).json();
      await route.fulfill({ json: { ...real, ...stub.layers } });
      stub.pushStatus();
    });
    await page.route(/\/api\/cameras\?/, async (route) => {
      const query = new URL(route.request().url()).searchParams;
      const [west, south, east, north] = query.get("bbox").split(",").map(Number);
      stub.asked.cameras++;
      const inside = stub.layers.cameras && Number(query.get("zoom")) >= 9
        ? stub.cameras.filter((one) => one.lat >= south && one.lat <= north && one.lon >= west && one.lon <= east) : [];
      await route.fulfill({
        json: {
          cameras: inside.map((one) => (one.named ? [one.id, one.lat, one.lon, one.mode, one.kind, one.name]
            : [one.id, one.lat, one.lon, one.mode, one.kind])),
          more: false, min_zoom: 9,
        },
      });
    });
    await page.route(/\/api\/camera\/[^/]+$/, async (route) => {
      const id = decodeURIComponent(route.request().url().split("/").pop());
      stub.asked.camera.push(id);
      const found = stub.cameras.find((one) => one.id === id);
      if (!found) return route.fulfill({ status: 404, json: { error: "unknown camera" } });
      const { named: _named, ...record } = found;
      await route.fulfill({ json: { ...record, same_place: [] } });
    });
    await page.route(/\/api\/open$/, (route) => route.fulfill({ status: 204 }));
  };
  return stub;
}

// ---------------------------------------------------------------- helpers

let port, engine, browser, page, external, errors, stub, home;

const save = (name, locator) => shot(page, FOLDER, name, locator);
/**
 * The markers drawn, with where each is on the page. First the map must have
 * taken its new size (the details panel opening or closing changes it a frame later).
 */
async function groups() {
  await page.waitForFunction(() => {
    const { map } = window.__maats;
    return Math.abs(map.getCanvas().clientWidth - map.getContainer().clientWidth) < 1 && !map.isMoving();
  });
  return page.evaluate(() => window.__maats.cameras.groups());
}
const groupWith = async (id) => (await groups()).find((group) => group.ids.includes(id));
// (The ring itself has no size, only its buttons: whether it is open is said by its "hidden".)
const ringOpen = () => page.evaluate(() => !document.getElementById("camera-ring").hidden);
const waitRing = (open, timeout = 30000) => page.waitForFunction((open) => !document.getElementById("camera-ring").hidden === open,
  open, { timeout });
const ringIds = () => page.locator("#camera-ring .ring-item[data-camera]").evaluateAll((all) => all.map((one) => one.dataset.camera));
const rectOf = (selector) => page.locator(selector).evaluate((node) => {
  const box = node.getBoundingClientRect();
  return { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
});

/** Everything the ring shows (buttons and their words), as one box. */
const ringBox = () => page.evaluate(() => {
  const parts = [...document.querySelectorAll("#camera-ring .ring-disc, #camera-ring .ring-label")].map((node) => node.getBoundingClientRect());
  return {
    left: Math.min(...parts.map((box) => box.left)), top: Math.min(...parts.map((box) => box.top)),
    right: Math.max(...parts.map((box) => box.right)), bottom: Math.max(...parts.map((box) => box.bottom)),
  };
});
const inside = (inner, outer) => inner.left >= outer.left - 0.5 && inner.right <= outer.right + 0.5
  && inner.top >= outer.top - 0.5 && inner.bottom <= outer.bottom + 0.5;
const apart = (a, b) => a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;

/** The pointer onto a group's marker, coming from a little way off. */
async function pointAtGroup(id) {
  const group = await groupWith(id);
  assert.ok(group, `${id} is not on the map`);
  await page.mouse.move(group.x - 60, group.y + 60);
  await page.mouse.move(group.x, group.y, { steps: 5 });
  return group;
}

async function openRing(id) {
  const group = await pointAtGroup(id);
  await waitRing(true);
  // (Its buttons fade in over a tenth of a second: the pictures are taken once they have.)
  await sleep(180);
  return group;
}

async function closeRing() {
  if (await ringOpen()) await page.keyboard.press("Escape");
  await waitRing(false);
}

/** Puts the made-up cameras in place (or others) and has the page ask afresh. */
async function withCameras(list, zoom = ZOOM) {
  stub.cameras = list;
  await goTo(page, PLACE[0] + 3, PLACE[1], zoom);
  await goTo(page, PLACE[0], PLACE[1], zoom);
  await page.waitForFunction((count) => window.__maats.cameras.list().length === count, list.length, { timeout: 15000 });
  await sleep(300);
}

function nothingLeftThisPc() {
  assert.deepEqual(external, [], "the page asked for something outside this machine");
}

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  // A data folder of the test's own: the map pack is COPIED (never linked), so deleting it touches nothing else.
  home = mkdtempSync(join(tmpdir(), "maats-camgroups-"));
  cpSync(join(TEST_HOME, "packs"), join(home, "packs"), { recursive: true });
  // The made-up satellite and terrain maps (tests/helpers/tinypacks.py): a dark photo ground and a light one.
  tinyPacks(join(home, "packs"), "satellite-z10:satellite:10", "terrain-z7:terrain:7");
  port = await freePort();
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  stub = makeStandIn();
  ({ page, external, errors } = await openPage(browser, port, VIEWPORT, stub.install));
  await page.keyboard.press("c");
  await page.waitForFunction(() => document.querySelector('#toolbar-left [data-layer="cameras"]').getAttribute("aria-pressed") === "true");
  await withCameras(ALL);
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  if (home) rmSync(home, { recursive: true, force: true });
});

// ---------------------------------------------------------------- the tests

test("a: cameras too close to pick are one marker with a count; the others are drawn as before", async () => {
  const drawn = await groups();
  const harbour = drawn.find((group) => group.ids.includes("c:fi:1"));
  assert.deepEqual([...harbour.ids].sort(), HARBOUR.map((one) => one.id).sort());
  assert.equal(harbour.count, 5);
  // The stream is drawn for the group: the camera MAATS can show most of itself.
  assert.equal(harbour.key, "c:fi:1");
  // Alone, and a mast alone, stay as they were: a marker each, the mast one spot of three.
  assert.deepEqual(drawn.find((group) => group.ids.includes(LONE.id)).spots, [[LONE.id]]);
  assert.deepEqual(drawn.find((group) => group.ids.includes("c:fi:7")).spots, [["c:fi:7", "c:fi:8", "c:fi:9"]]);
  // A mast and its neighbour: two spots, four cameras.
  const quay = drawn.find((group) => group.ids.includes("c:fi:13"));
  assert.deepEqual(quay.spots, [["c:fi:10", "c:fi:11", "c:fi:12"], ["c:fi:13"]]);
  assert.equal(quay.count, 4);
  assert.equal(drawn.find((group) => group.ids.includes("c:fi:20")).count, 12);
  // Every camera is in exactly one marker, and no two markers lie closer than 24 px.
  assert.equal(drawn.reduce((sum, group) => sum + group.count, 0), ALL.length);
  for (let i = 0; i < drawn.length; i++) {
    for (let j = i + 1; j < drawn.length; j++) {
      assert.ok(Math.hypot(drawn[i].x - drawn[j].x, drawn[i].y - drawn[j].y) >= 24,
        `${drawn[i].key} and ${drawn[j].key} lie closer than 24 px`);
    }
  }
  // The badge is really drawn: a dark disc with white digits at the marker's upper right.
  const patch = await page.screenshot({ clip: { x: harbour.x + 2, y: harbour.y - 16, width: 14, height: 14 } });
  const facts = await pictureFacts(page, patch);
  assert.ok(facts.colours > 6, `no badge beside the group: ${facts.colours} colours`);
  // The camera count in the toolbar still counts cameras, not markers.
  await page.waitForFunction((n) => document.querySelector('#toolbar-left [data-layer="cameras"] .tool-value').textContent === String(n), ALL.length);
  await save("a-groups-with-counts", page.locator("#map"));
  nothingLeftThisPc();
});

test("b: pointing at a group opens the ring: a button and a name for each camera, no hover card", async () => {
  const group = await openRing("c:fi:1");
  assert.ok(await page.isHidden("#hover-card"), "the hover card showed over a group");
  // Best first, clockwise from the top: the stream, the pictures, live video, the link.
  assert.deepEqual(await ringIds(), ["c:fi:1", "c:fi:2", "c:fi:5", "c:fi:3", "c:fi:4"]);
  assert.equal(await page.getAttribute("#camera-ring", "role"), "menu");
  assert.equal(await page.getAttribute("#camera-ring", "aria-label"), "5 cameras close together: choose one");
  // A long name is shortened at a word; the whole of it is the page's tooltip (data-tip, never the
  // browser's own title, which could be drawn over a playing player) and the screen-reader name.
  const long = page.locator('#camera-ring [data-camera="c:fi:2"]');
  assert.equal(await long.locator(".ring-label").textContent(), "South Harbour…");
  assert.equal(await long.getAttribute("aria-label"), "South Harbour, Katajanokka ferry terminal west quay. Port camera, still picture");
  assert.equal(await long.getAttribute("data-tip"), await long.getAttribute("aria-label"));
  assert.equal(await page.locator("#camera-ring [title]").count(), 0, "no browser tooltips in the ring");
  assert.equal(await long.getAttribute("role"), "menuitem");
  // A marker without a name: its name is asked for, and comes in.
  await page.waitForFunction(() => document.querySelector('#camera-ring [data-camera="c:fi:5"] .ring-label')?.textContent === "Weather mast on the…");
  assert.ok(stub.asked.camera.includes("c:fi:5"));
  // The glyph of each in the colour of its kind, as on the map.
  const look = await page.locator('#camera-ring [data-camera="c:fi:3"] .ring-disc').evaluate((disc) => ({
    colour: getComputedStyle(disc).color, glyph: disc.querySelector("use").getAttribute("href"),
  }));
  assert.deepEqual(look, { colour: "rgb(164, 226, 92)", glyph: "#i-cam-video" });
  // A stream that plays live here is crimson whatever its kind, and says "live" in words.
  const live = page.locator('#camera-ring [data-camera="c:fi:1"]');
  assert.equal(await live.locator(".ring-disc").evaluate((disc) => getComputedStyle(disc).color), "rgb(184, 14, 60)");
  assert.equal(await live.getAttribute("data-live"), "true");
  assert.equal(await live.getAttribute("aria-label"), "Harbour live stream. Port camera, live stream");
  // Iowa-like live video that cannot play here keeps its kind's colour, and is not called live.
  assert.doesNotMatch(await page.getAttribute('#camera-ring [data-camera="c:fi:3"]', "aria-label"), /live/i);
  // Round its marker, in the open: the whole ring, its middle on the marker, inside the map.
  assert.equal(await page.getAttribute("#camera-ring", "data-shape"), "ring");
  const discs = await page.locator("#camera-ring .ring-disc").evaluateAll((all) => all.map((disc) => {
    const box = disc.getBoundingClientRect();
    return { x: box.left + box.width / 2, y: box.top + box.height / 2, size: box.width };
  }));
  const middle = discs.reduce((sum, disc) => ({ x: sum.x + disc.x / discs.length, y: sum.y + disc.y / discs.length }), { x: 0, y: 0 });
  assert.ok(Math.hypot(middle.x - group.x, middle.y - group.y) < 12, "the ring is not round its marker");
  for (const disc of discs) assert.ok(Math.hypot(disc.x - group.x, disc.y - group.y) > disc.size, "a button lies on the marker");
  assert.ok(inside(await ringBox(), await rectOf("#map")));
  await save("b-ring-open");
  // The pointer may rest on the marker as long as it likes.
  await sleep(800);
  assert.ok(await ringOpen());
  nothingLeftThisPc();
});

test("c: picking a camera in the ring opens it as a click on a single camera does; the group is marked", async () => {
  const centre = await page.evaluate(() => window.__maats.map.getCenter().toArray());
  const group = await groupWith("c:fi:1");
  const before = await page.screenshot({ clip: { x: group.x - 20, y: group.y - 20, width: 40, height: 40 } });
  // From the marker to a button, through the gap between them: the ring stays.
  const target = await page.locator('#camera-ring [data-camera="c:fi:3"] .ring-disc').boundingBox();
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 12 });
  assert.ok(await ringOpen(), "the ring closed on the way to a button");
  await page.mouse.click(target.x + target.width / 2, target.y + target.height / 2);
  await page.waitForFunction(() => document.getElementById("camera-title").textContent === "Mannerheimintie at Kaivokatu");
  assert.deepEqual(await page.evaluate(() => window.__maats.bus.latest("camera:select")), { id: "c:fi:3" });
  await waitRing(false);
  assert.equal(await page.getAttribute("#details", "data-form"), "camera");
  // A camera is looked at, not tracked: the map has not moved.
  assert.deepEqual(await page.evaluate(() => window.__maats.map.getCenter().toArray()), centre);

  // The group holding the camera on show is marked: the ring of the camera on show is drawn round it.
  await page.mouse.move(10, 450);
  await page.waitForFunction(() => window.__maats.bus.latest("camera:groups")?.groups.length > 0);
  const moved = await groupWith("c:fi:1");
  const marked = await page.screenshot({ clip: { x: moved.x - 20, y: moved.y - 20, width: 40, height: 40 } });
  const changed = (await pictureFacts(page, marked, before)).changed;
  assert.ok(changed > 0.05, `the group does not look marked (${(changed * 100).toFixed(1)} % changed)`);
  const told = await page.evaluate(() => window.__maats.bus.latest("camera:groups").groups);
  assert.equal(told.find((one) => one.key === "c:fi:1").chosen, true);
  assert.ok(told.filter((one) => one.key !== "c:fi:1").every((one) => !one.chosen));
  await save("c-group-marked", page.locator("#map"));
  // In the ring the camera on show is marked too.
  await openRing("c:fi:1");
  assert.equal(await page.getAttribute('#camera-ring [data-camera="c:fi:3"]', "aria-current"), "true");
  assert.equal(await page.locator('#camera-ring [aria-current="true"]').count(), 1);
  await save("c-ring-marks-the-camera-on-show");
  await closeRing();
  await page.keyboard.press("Escape");
  await page.waitForSelector("#details", { state: "hidden" });
  nothingLeftThisPc();
});

test("d: a single camera and a mast alone behave exactly as before", async () => {
  await page.mouse.move(10, 450);
  const lone = await groupWith(LONE.id);
  await page.mouse.move(lone.x - 40, lone.y - 40);
  await page.mouse.move(lone.x, lone.y, { steps: 4 });
  await page.waitForSelector("#hover-card:not([hidden])");
  await page.waitForFunction(() => document.querySelector("#hover-card .card-name").textContent === "Lone road camera");
  assert.equal(await page.textContent("#hover-card .card-foot"), "Click to view");
  assert.ok(!(await ringOpen()));
  await page.mouse.click(lone.x, lone.y);
  await page.waitForFunction(() => document.getElementById("camera-title").textContent === "Lone road camera");
  assert.ok(!(await ringOpen()));
  const mast = await groupWith("c:fi:7");
  await page.mouse.move(mast.x - 40, mast.y - 40);
  await page.mouse.move(mast.x, mast.y, { steps: 4 });
  await page.waitForFunction(() => document.querySelector("#hover-card .card-foot")?.textContent === "3 cameras here. Click to view them");
  assert.ok(!(await ringOpen()));
  await page.keyboard.press("Escape");
  await page.waitForSelector("#details", { state: "hidden" });
  nothingLeftThisPc();
});

test("e: a mast in a group is one button that says how many views it has", async () => {
  await openRing("c:fi:13");
  assert.deepEqual(await ringIds(), ["c:fi:10", "c:fi:13"]);
  assert.equal(await page.locator('#camera-ring [data-camera="c:fi:10"] .ring-views').textContent(), "3");
  assert.equal(await page.locator('#camera-ring [data-camera="c:fi:13"] .ring-views').count(), 0);
  assert.equal(await page.getAttribute('#camera-ring [data-camera="c:fi:10"]', "aria-label"), "Quay mast. Port camera, still picture, 3 views here");
  await page.click('#camera-ring [data-camera="c:fi:10"]');
  await page.waitForFunction(() => document.getElementById("camera-title").textContent === "Quay mast");
  assert.deepEqual(await page.evaluate(() => window.__maats.bus.latest("camera:select")), { id: "c:fi:10" });
  await page.keyboard.press("Escape");
  await page.waitForSelector("#details", { state: "hidden" });
});

test("f: more than eight: seven in the ring and \"+5 more\", a short list to pick from", async () => {
  await openRing("c:fi:20");
  const items = page.locator("#camera-ring .ring-item");
  assert.equal(await items.count(), 8);
  assert.equal(await page.locator("#camera-ring .ring-item[data-camera]").count(), 7);
  const extra = page.locator("#camera-ring .ring-more");
  assert.equal((await extra.locator(".ring-disc").textContent()).trim(), "+5");
  assert.equal(await extra.getAttribute("aria-label"), "5 more cameras here");
  assert.equal(await extra.getAttribute("data-tip"), "5 more cameras here");
  assert.equal(await extra.getAttribute("title"), null);
  assert.equal(await extra.getAttribute("aria-expanded"), "false");
  await extra.click();
  await page.waitForSelector("#camera-ring-more:not([hidden])");
  assert.equal(await extra.getAttribute("aria-expanded"), "true");
  const rows = page.locator("#camera-ring-more .ring-row");
  assert.equal(await rows.count(), 5);
  // Every camera of the group is in the ring or the list, once.
  const all = [...await ringIds(), ...await rows.evaluateAll((list) => list.map((row) => row.dataset.camera))];
  assert.deepEqual([...all].sort(), CROWD.map((one) => one.id).sort());
  // The list stays inside the map, and does not lie on the ring's buttons.
  const list = await rectOf("#camera-ring-more");
  assert.ok(inside(list, await rectOf("#map")));
  const discs = await page.locator("#camera-ring .ring-disc").evaluateAll((all) => all.map((disc) => {
    const box = disc.getBoundingClientRect();
    return { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
  }));
  assert.ok(discs.every((disc) => apart(disc, list)), "the list lies on the ring");
  assert.equal(await page.locator("#camera-ring-more").evaluate((node) => getComputedStyle(node).overflowY), "auto");
  await save("f-more-list");
  // The pointer may go into the list and pick there.
  const row = rows.nth(2);
  const id = await row.getAttribute("data-camera");
  const box = await row.boundingBox();
  await page.mouse.move(box.x + 20, box.y + box.height / 2, { steps: 10 });
  await sleep(500);
  assert.ok(await ringOpen(), "the ring closed while the pointer was in its list");
  await page.mouse.click(box.x + 20, box.y + box.height / 2);
  await page.waitForFunction((id) => window.__maats.bus.latest("camera:select")?.id === id, id);
  await page.waitForSelector("#camera-ring-more", { state: "hidden" });
  await waitRing(false);
  await page.keyboard.press("Escape");
  await page.waitForSelector("#details", { state: "hidden" });
  nothingLeftThisPc();
});

test("g: the ring closes on Esc, on the pointer leaving it (after a moment), on a press elsewhere and on a map move", async () => {
  // Esc.
  await openRing("c:fi:1");
  await page.keyboard.press("Escape");
  await waitRing(false);
  assert.equal(await page.evaluate(() => window.__maats.bus.latest("camera:group")), null);
  // The pointer away: not at once (a moment to reach a button), but soon.
  await page.mouse.move(10, 450);
  const group = await openRing("c:fi:1");
  const box = await ringBox();
  await page.mouse.move(box.right + 80, group.y, { steps: 3 });
  await sleep(120);
  assert.ok(await ringOpen(), "the ring closed with no moment's grace");
  await waitRing(false, 1500);
  // Back within the moment: it stays.
  await openRing("c:fi:1");
  await page.mouse.move(box.right + 80, group.y, { steps: 3 });
  await sleep(100);
  await page.mouse.move(group.x + 5, group.y, { steps: 3 });
  await sleep(700);
  assert.ok(await ringOpen(), "the ring closed although the pointer came back");
  // A click on the marker keeps it open, now until it is closed: the pointer may leave.
  await page.mouse.click(group.x, group.y);
  await page.mouse.move(box.right + 120, group.y + 100, { steps: 3 });
  await sleep(700);
  assert.ok(await ringOpen(), "a ring opened by a click closed when the pointer left");
  assert.equal(await page.getAttribute("#camera-ring", "data-via"), "click");
  // A press elsewhere closes it.
  await page.mouse.click(box.right + 120, group.y + 100);
  await waitRing(false);
  // A map move closes it: by hand, or the map moving under it (following a ship).
  await page.mouse.click(group.x, group.y);
  await waitRing(true);
  await page.evaluate(() => window.__maats.map.panBy([40, 0], { animate: false }));
  await waitRing(false);
  await mapSettled(page);
  const again = await groupWith("c:fi:1");
  await page.mouse.click(again.x, again.y);
  await waitRing(true);
  await page.mouse.move(again.x + 150, again.y + 150);
  await page.mouse.down();
  await page.mouse.move(again.x + 100, again.y + 120, { steps: 5 });
  await page.mouse.up();
  await waitRing(false);
  await goTo(page, PLACE[0], PLACE[1], ZOOM);
  assert.equal(await page.evaluate(() => window.__maats.bus.latest("camera:select")), null, "closing the ring chose a camera");
  nothingLeftThisPc();
});

test("h: at the edges the ring flips or moves to stay inside the map, clear of the Center button and the alert banner", async () => {
  await page.mouse.move(10, 450);
  const map = await rectOf("#map");
  // Near the right edge: a half ring opening to the left.
  let group = await groupWith("c:fi:1");
  await page.evaluate((dx) => window.__maats.map.panBy([dx, 0], { animate: false }), group.x - (map.right - 18));
  await mapSettled(page);
  group = await openRing("c:fi:1");
  assert.ok(group.x > map.right - 30);
  assert.notEqual(await page.getAttribute("#camera-ring", "data-shape"), "ring");
  assert.ok(inside(await ringBox(), map), "the ring sticks out of the map at the right edge");
  await save("h-right-edge");
  await closeRing();
  // In the top left corner.
  await page.mouse.move(700, 450);
  await page.evaluate(([x, y]) => window.__maats.map.panBy([x, y], { animate: false }),
    [group.x - (map.left + 16), group.y - (map.top + 16)]);
  await mapSettled(page);
  group = await openRing("c:fi:1");
  assert.ok(inside(await ringBox(), map), "the ring sticks out of the map in the corner");
  await save("h-top-left-corner");
  await closeRing();
  // Just above the button "Center on <name>" at the foot of the map.
  await page.mouse.move(700, 450);
  await page.evaluate(() => window.__maats.bus.emit("fleet:camera", { id: "s:made-up", name: "Made-up ship" }));
  await page.waitForSelector("#map-center:not([hidden])");
  const button = await rectOf("#map-center");
  await page.evaluate(([x, y]) => window.__maats.map.panBy([x, y], { animate: false }),
    [group.x - (button.left + button.right) / 2, group.y - (button.top - 14)]);
  await mapSettled(page);
  group = await openRing("c:fi:1");
  const box = await ringBox();
  assert.ok(apart(box, button), "the ring lies on the Center button");
  assert.ok(inside(box, map));
  await save("h-above-the-center-button");
  await closeRing();
  await page.evaluate(() => window.__maats.bus.emit("fleet:camera", null));
  // Under the alert banner at the top: the banner is shown as it is when an alert arrives.
  await page.mouse.move(700, 450);
  await page.evaluate(() => { document.getElementById("alerts").hidden = false; });
  const banner = await rectOf("#alerts");
  await page.evaluate(([x, y]) => window.__maats.map.panBy([x, y], { animate: false }),
    [group.x - (banner.left + banner.right) / 2, group.y - (banner.bottom + 12)]);
  await mapSettled(page);
  group = await openRing("c:fi:1");
  assert.ok(apart(await ringBox(), banner), "the ring lies under the alert banner");
  await save("h-under-the-alert-banner");
  await closeRing();
  await page.evaluate(() => { document.getElementById("alerts").hidden = true; });
  // With the details panel open the map is narrower: the ring stays on the map, not under the panel.
  await page.mouse.move(700, 450);
  await page.evaluate(() => window.__maats.bus.emit("camera:select", { id: "c:fi:6" }));
  await page.waitForSelector("#details:not([hidden])");
  await mapSettled(page);
  const narrower = await rectOf("#map");
  group = await groupWith("c:fi:1");
  await page.evaluate((dx) => window.__maats.map.panBy([dx, 0], { animate: false }), group.x - (narrower.right - 18));
  await mapSettled(page);
  await openRing("c:fi:1");
  assert.ok(inside(await ringBox(), narrower));
  assert.ok(apart(await ringBox(), await rectOf("#details")), "the ring lies under the details panel");
  await save("h-beside-the-details-panel");
  await closeRing();
  await page.keyboard.press("Escape");
  await page.waitForSelector("#details", { state: "hidden" });
  await goTo(page, PLACE[0], PLACE[1], ZOOM);
  nothingLeftThisPc();
});

test("i: the keyboard: Tab from the map to a group, Enter opens the ring, arrows go round, Enter picks, Esc goes back", async () => {
  await page.mouse.move(10, 450);
  await page.waitForFunction(() => document.querySelectorAll("#camera-group-keys .camera-group-key").length >= 3);
  const stops = await page.locator("#camera-group-keys .camera-group-key").evaluateAll((all) => all.map((stop) => ({
    group: stop.dataset.group, label: stop.getAttribute("aria-label"), popup: stop.getAttribute("aria-haspopup"),
  })));
  // One stop for each group in view (not for a camera alone or a mast alone), named for a screen reader.
  assert.deepEqual(stops.map((stop) => stop.group).sort(), ["c:fi:1", "c:fi:10", (await groupWith("c:fi:20")).key].sort());
  assert.ok(stops.every((stop) => /^\d+ cameras close together: choose one$/.test(stop.label) && stop.popup === "menu"));
  // In reading order: the crowd (top) first.
  assert.equal(stops[0].group, (await groupWith("c:fi:20")).key);

  await page.focus("#map canvas.maplibregl-canvas");
  await page.keyboard.press("Tab");
  const first = await page.evaluate(() => document.activeElement?.dataset.group ?? null);
  assert.equal(first, stops[0].group, "Tab from the map does not land on the first group");
  // The stop shows where it is: a focus ring over the marker.
  const stopBox = await page.locator(`#camera-group-keys [data-group="${first}"]`).boundingBox();
  const group = await groupWith("c:fi:20");
  assert.ok(Math.hypot(stopBox.x + stopBox.width / 2 - group.x, stopBox.y + stopBox.height / 2 - group.y) < 2);
  assert.equal(await page.locator(":focus").evaluate((node) => getComputedStyle(node).opacity), "1");
  await save("i-keyboard-on-a-group", page.locator("#map"));
  await page.keyboard.press("Tab");
  const second = await page.evaluate(() => document.activeElement?.dataset.group ?? null);
  assert.equal(second, stops[1].group);
  await page.keyboard.press("Shift+Tab");
  // Enter: the ring opens, the keyboard on its first button.
  await page.keyboard.press("Enter");
  await waitRing(true);
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.camera), (await ringIds())[0]);
  await page.keyboard.press("ArrowRight");
  const ids = await ringIds();
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.camera), ids[1]);
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("ring-more")), true, "round from the first to the last");
  // Enter on "+N more" opens the list, the keyboard in it; Esc goes back to the button, Esc again to the group.
  await page.keyboard.press("Enter");
  await page.waitForSelector("#camera-ring-more:not([hidden])");
  assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("ring-row")), true);
  await page.keyboard.press("ArrowDown");
  await save("i-keyboard-in-the-list");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#camera-ring-more", { state: "hidden" });
  assert.ok(await ringOpen());
  assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("ring-more")), true);
  await page.keyboard.press("Escape");
  await waitRing(false);
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.group), first);
  // Enter, an arrow, Enter: that camera is shown, and the keyboard is back on its group.
  await page.keyboard.press("Enter");
  await waitRing(true);
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  await page.waitForFunction((id) => window.__maats.bus.latest("camera:select")?.id === id, ids[1]);
  await waitRing(false);
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.group), first);
  // The stop says that the camera on show is in its group.
  await page.waitForFunction((key) => /camera on show/.test(document.querySelector(`#camera-group-keys [data-group="${key}"]`)?.getAttribute("aria-label") ?? ""), first);
  await page.keyboard.press("Escape");
  await page.waitForSelector("#details", { state: "hidden" });
  // Tab out of a ring the keyboard opened closes it.
  await page.focus(`#camera-group-keys [data-group="${first}"]`);
  await page.keyboard.press("Enter");
  await waitRing(true);
  for (let i = 0; i < 9; i++) await page.keyboard.press("Tab");
  await waitRing(false);
  nothingLeftThisPc();
});

test("j: zooming in splits the groups when the map comes to rest, never while it moves", async () => {
  await page.mouse.move(10, 450);
  await goTo(page, PLACE[0], PLACE[1], ZOOM);
  const before = await groups();
  const harbourBefore = before.filter((group) => group.ids.some((id) => HARBOUR.some((one) => one.id === id)));
  assert.equal(harbourBefore.length, 1);
  // Under way: the groups of the last rest stay.
  await page.evaluate((zoom) => { window.__maats.map.easeTo({ zoom, duration: 1600 }); }, ZOOM + 2.2);
  await sleep(700);
  assert.ok(await page.evaluate(() => window.__maats.map.isMoving()));
  assert.deepEqual(await page.evaluate(() => window.__maats.cameras.groups().map((group) => group.ids)),
    before.map((group) => group.ids), "the groups changed while the map moved");
  await mapSettled(page);
  await page.waitForFunction(() => window.__maats.cameras.groups().filter((group) => group.ids.includes("c:fi:2") || group.ids.includes("c:fi:1")).length === 2);
  const after = await groups();
  const harbour = after.filter((group) => group.ids.some((id) => HARBOUR.some((one) => one.id === id)));
  assert.ok(harbour.length >= 3, `the harbour did not split: ${JSON.stringify(harbour.map((group) => group.ids))}`);
  for (let i = 0; i < after.length; i++) {
    for (let j = i + 1; j < after.length; j++) {
      assert.ok(Math.hypot(after[i].x - after[j].x, after[i].y - after[j].y) >= 24);
    }
  }
  await save("j-zoomed-in-split", page.locator("#map"));
  // Further in still, each camera of the harbour stands alone and is picked with a click.
  await goTo(page, PLACE[0], PLACE[1], ZOOM + 4);
  await page.waitForFunction(() => {
    const ids = ["c:fi:1", "c:fi:2", "c:fi:3", "c:fi:4", "c:fi:5"];
    return window.__maats.cameras.groups().filter((group) => group.ids.some((id) => ids.includes(id))).every((group) => group.ids.length === 1);
  });
  await goTo(page, PLACE[0], PLACE[1], ZOOM);
  nothingLeftThisPc();
});

test("k: the ring and the badges on every look", async () => {
  await page.mouse.move(10, 450);
  for (const [key, style] of [["1", "ops"], ["2", "satellite"], ["5", "terrain"]]) {
    await page.keyboard.press(key);
    await sleep(400);
    await mapSettled(page);
    const group = await groupWith("c:fi:1");
    const patch = await page.screenshot({ clip: { x: group.x + 2, y: group.y - 16, width: 14, height: 14 } });
    assert.ok((await pictureFacts(page, patch)).colours > 6, `no badge on the ${style} map`);
    await openRing("c:fi:1");
    // The buttons and their words stand on dark discs and pills: readable whatever the map below.
    const looks = await page.locator("#camera-ring .ring-item").first().evaluate((item) => ({
      disc: getComputedStyle(item.querySelector(".ring-disc")).backgroundColor,
      pill: getComputedStyle(item.querySelector(".ring-label")).backgroundColor,
      words: getComputedStyle(item.querySelector(".ring-label")).color,
    }));
    assert.match(looks.disc, /^rgba\(9, 14, 22, 0\.9\d*\)$/);
    assert.match(looks.pill, /^rgba\(9, 14, 22, 0\.9\)$/);
    assert.equal(looks.words, "rgb(213, 223, 234)");
    await save(`k-ring-${style}`, page.locator("#map"));
    await page.mouse.move(10, 450);
    await waitRing(false);
  }
  await page.keyboard.press("1");
  await sleep(400);
  await mapSettled(page);
  nothingLeftThisPc();
});

test("l: 2,000 made-up cameras, hundreds on one spot: the groups cost no frames", async () => {
  await page.mouse.move(10, 450);
  const crowd = [];
  for (let i = 0; i < 2000; i++) {
    const stacked = i % 5 === 0;           // 400 on one spot
    const tight = !stacked && i % 7 === 0; // about 230 within 30 px
    const dx = stacked ? 40 : tight ? 300 + (i % 30) - 15 : ((i * 389) % 1300) - 650;
    const dy = stacked ? 40 : tight ? -200 + ((i * 7) % 30) - 15 : ((i * 211) % 760) - 380;
    crowd.push(camera(1000 + i, dx, dy, ["image", "hls", "youtube", "link"][i % 4],
      ["road", "city", "port", "airport", "weather", "other"][i % 6], `Made-up camera ${i + 1}`));
  }
  await withCameras(crowd);
  const drawn = await groups();
  const grouping = await page.evaluate(() => window.__maats.cameras.groupingMs());
  assert.equal(drawn.reduce((sum, group) => sum + group.count, 0), 2000);
  assert.ok(drawn.some((group) => group.count >= 400), "the 400 on one spot are not one group");
  assert.ok(grouping < 50, `gathering 2,000 cameras took ${grouping.toFixed(1)} ms`);
  await sleep(500);
  const withCrowd = await frameTimes(page, 4);
  // Moving: the groups are not worked out per frame.
  await page.evaluate(() => { window.__maats.map.panBy([300, 120], { duration: 3000 }); });
  const moving = await frameTimes(page, 2.5);
  await mapSettled(page);
  // The ring of the big crowd opens at once, its list long but quick.
  const tight = drawn.find((group) => group.ids.includes(crowd.find((one, index) => index % 7 === 0 && index % 5 !== 0).id));
  const opened = await page.evaluate(() => performance.now());
  const after = await groupWith(tight.key);
  await page.mouse.move(after.x - 60, after.y + 60);
  await page.mouse.move(after.x, after.y, { steps: 5 });
  await waitRing(true);
  const openMs = (await page.evaluate(() => performance.now())) - opened;
  await page.click("#camera-ring .ring-more");
  await page.waitForSelector("#camera-ring-more:not([hidden])");
  const rows = await page.locator("#camera-ring-more .ring-row").count();
  assert.equal(rows, after.spots.length - 7, "the list does not hold the rest of the group");
  assert.ok(rows > 10, `the list has only ${rows} rows`);
  await save("l-2000-cameras-list");
  await closeRing();
  await page.mouse.move(10, 450);
  await page.keyboard.press("c");
  await page.waitForFunction(() => window.__maats.cameras.list().length === 0);
  await sleep(500);
  const without = await frameTimes(page, 4);
  await page.keyboard.press("c");
  const line = (name, f) => `${name}: median ${f.median.toFixed(1)} ms, 99th percentile ${f.p99.toFixed(1)} ms, `
    + `worst ${f.worst.toFixed(1)} ms over ${f.frames} frames`;
  console.log(`2,000 made-up cameras (${drawn.length} markers drawn), 1600 by 900: gathered in ${grouping.toFixed(1)} ms;`
    + ` the ring of ${tight.count} opened in ${openMs.toFixed(0)} ms (with the pointer's travel)`);
  console.log(line("  Cameras off", without));
  console.log(line("  2,000 cameras, at rest", withCrowd));
  console.log(line("  2,000 cameras, the map moving", moving));
  assert.ok(withCrowd.median <= without.median + 4,
    `the cameras cost frames: ${withCrowd.median.toFixed(1)} ms against ${without.median.toFixed(1)} ms`);
  assert.ok(moving.median <= without.median + 4,
    `the cameras cost frames while the map moves: ${moving.median.toFixed(1)} ms against ${without.median.toFixed(1)} ms`);
  await page.waitForFunction(() => document.querySelector('#toolbar-left [data-layer="cameras"]').getAttribute("aria-pressed") === "true");
  await withCameras(ALL);
  nothingLeftThisPc();
  assert.deepEqual(errors, []);
});

// ---------------------------------------------------------------- the edges, what stands over the map, and the pointer

const LONG = "The very long name of a made-up harbour camera that looks along the whole western breakwater";
/** Eight cameras with long names, within 8 px: the widest ring there is. */
const EIGHT = [
  camera(101, 0, 0, "youtube", "port", LONG),
  camera(102, 3, 2, "image", "port", "Madeupcameranamewithoutanyspacesatallwhichgoesonandon"),
  camera(103, -4, 3, "image", "city", "Made-up market square camera looking north"),
  camera(104, 5, -4, "hls", "road", "Made-up ring road camera at the north junction 1"),
  camera(105, -3, -5, "hls", "road", "Made-up ring road camera at the north junction 2"),
  camera(106, 6, 5, "image", "weather", "Made-up weather camera on the long pier"),
  camera(107, -6, -1, "link", "city", "Made-up old town camera on the hill"),
  camera(108, 1, 7, "image", "airport", "Quay"),
];
/** Thirty within 15 px: seven in the ring and "+23 more". */
const THIRTY = Array.from({ length: 30 }, (_, i) => camera(130 + i, 300 + (i % 6) * 3, 150 + Math.floor(i / 6) * 3,
  ["image", "hls", "youtube", "link"][i % 4], ["road", "city", "port", "airport", "weather", "other"][i % 6],
  `Crowd camera number ${i + 1} on the made-up quay`));
const LONE_TOO = camera(160, -300, 150, "image", "road", "Another lone road camera");

/** Puts a group's marker at (x, y) on the page. */
async function placeGroupAt(id, x, y) {
  await page.mouse.move(5, 5);
  await goTo(page, PLACE[0], PLACE[1], ZOOM);
  const group = await groupWith(id);
  await page.evaluate(([dx, dy]) => window.__maats.map.panBy([dx, dy], { animate: false }), [group.x - x, group.y - y]);
  await mapSettled(page);
  return groupWith(id);
}

const visibleRect = (selector) => page.evaluate((selector) => {
  const node = document.querySelector(selector);
  if (!node || node.hidden || node.getClientRects().length === 0) return null;
  const box = node.getBoundingClientRect();
  return { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
}, selector);

/** Whether a click on each button of the ring lands on that button (nothing over it, nothing off the window). */
const everyButtonReachable = () => page.evaluate(() => [...document.querySelectorAll("#camera-ring .ring-item")].every((item) => {
  const box = item.querySelector(".ring-disc").getBoundingClientRect();
  const x = box.left + box.width / 2, y = box.top + box.height / 2;
  if (x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight) return false;
  return item.contains(document.elementFromPoint(x, y));
}));

/** The ring opened on a group placed at (x, y): it must be small, inside the map, off everything over it, every button reachable. */
async function checkPlaced(id, x, y, name) {
  const group = await placeGroupAt(id, x, y);
  const map = await rectOf("#map");
  await page.mouse.move(group.x + (group.x < (map.left + map.right) / 2 ? 60 : -60), group.y + (group.y < (map.top + map.bottom) / 2 ? 60 : -60));
  await page.mouse.move(group.x, group.y, { steps: 5 });
  try {
    await waitRing(true, 5000);
  } catch (error) {
    await save(`m-did-not-open-${name.replace(/[^\w-]+/g, "-")}`);
    const under = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.id || document.elementFromPoint(x, y)?.className, [group.x, group.y]);
    throw new Error(`${name}: the ring did not open (at ${Math.round(group.x)},${Math.round(group.y)}, under the pointer: ${under})`, { cause: error });
  }
  await sleep(180);
  const box = await ringBox();
  const shape = await page.getAttribute("#camera-ring", "data-shape");
  const where = `${name} (${shape}, ring ${Math.round(box.left)},${Math.round(box.top)} to ${Math.round(box.right)},${Math.round(box.bottom)}, map to ${Math.round(map.right)},${Math.round(map.bottom)})`;
  assert.ok(inside(box, map), `${where}: the ring sticks out of the map`);
  assert.ok(box.bottom - box.top <= 440 && box.right - box.left <= 600, `${where}: the ring is not small`);
  for (const selector of ["#alerts", "#map-center", "#details", "#dock-handle"]) {
    const thing = await visibleRect(selector);
    if (thing) assert.ok(apart(box, thing) || (await page.evaluate(([selector]) => {
      // Only the buttons and their words count, not the empty room between them.
      const over = document.querySelector(selector).getBoundingClientRect();
      return [...document.querySelectorAll("#camera-ring .ring-disc, #camera-ring .ring-label")].every((part) => {
        const b = part.getBoundingClientRect();
        return b.right <= over.left || over.right <= b.left || b.bottom <= over.top || over.bottom <= b.top;
      });
    }, [selector])), `${where}: the ring lies on ${selector}`);
  }
  assert.ok(await everyButtonReachable(), `${where}: a button cannot be clicked`);
  return { group, box, map, where };
}

test("m: at every corner and edge, at small window sizes, and beside the banner, the Center button and the details panel, the ring stays small and reachable", async () => {
  await withCameras([...EIGHT, ...THIRTY, LONE_TOO]);
  try {
    await edgesAndPanels();
  } finally {
    await page.evaluate(() => { document.getElementById("alerts").hidden = true; });
    await page.evaluate(() => window.__maats.bus.emit("fleet:camera", null));
    await page.evaluate(() => window.__maats.bus.emit("camera:select", null));
    await page.setViewportSize(VIEWPORT);
    await mapSettled(page);
    await withCameras(ALL);
  }
  nothingLeftThisPc();
});

async function edgesAndPanels() {
  for (const size of [{ width: 1000, height: 700 }, { width: 1366, height: 768 }]) {
    await page.setViewportSize(size);
    await mapSettled(page);
    let map = await rectOf("#map");
    const m = 14;
    const spots = {
      TL: [map.left + m, map.top + m], T: [(map.left + map.right) / 2, map.top + m], TR: [map.right - m, map.top + m],
      R: [map.right - m, (map.top + map.bottom) / 2], BR: [map.right - m, map.bottom - m], B: [(map.left + map.right) / 2, map.bottom - m],
      BL: [map.left + m, map.bottom - m], L: [map.left + m, (map.top + map.bottom) / 2],
    };
    for (const [where, [x, y]] of Object.entries(spots)) {
      await checkPlaced("c:fi:101", x, y, `${size.width}x${size.height}, eight at ${where}`);
      if (where === "TR" || where === "BL") await save(`m-${size.width}-eight-${where}`);
      await closeRing();
    }
    for (const where of ["TL", "TR", "BR", "BL"]) {
      const [x, y] = spots[where];
      const { group, map: now } = await checkPlaced("c:fi:130", x, y, `${size.width}x${size.height}, thirty at ${where}`);
      // "+23 more": its list opens next to its button, inside the map, never on the group's own marker.
      await page.click("#camera-ring .ring-more", { timeout: 3000 });
      await page.waitForSelector("#camera-ring-more:not([hidden])");
      const list = await rectOf("#camera-ring-more");
      const button = await rectOf("#camera-ring .ring-more .ring-disc");
      assert.ok(inside(list, now), `${where}: the list sticks out of the map`);
      assert.ok(apart(list, { left: group.x - 12, top: group.y - 12, right: group.x + 12, bottom: group.y + 12 }), `${where}: the list covers the marker`);
      const gap = Math.max(list.left - button.right, button.left - list.right, list.top - button.bottom, button.top - list.bottom, 0);
      assert.ok(gap < 260, `${where}: the list is ${Math.round(gap)} px from its button`);
      if (where === "TL") await save(`m-${size.width}-thirty-${where}-list`);
      await closeRing();
    }
    // The details panel open, the Center button and the alert banner shown: the ring beside each of them.
    await page.evaluate(() => window.__maats.bus.emit("camera:select", { id: "c:fi:160" }));
    await page.waitForSelector("#details:not([hidden])");
    await page.evaluate(() => window.__maats.bus.emit("fleet:camera", { id: "s:made-up", name: "Made-up ship with a rather long name" }));
    await page.waitForSelector("#map-center:not([hidden])");
    await page.evaluate(() => { document.getElementById("alerts").hidden = false; });
    await mapSettled(page);
    map = await rectOf("#map");
    const banner = await rectOf("#alerts");
    const centre = await rectOf("#map-center");
    const handle = await visibleRect("#dock-handle");
    const places = {
      besideBanner: [banner.right + 20, banner.top + 10], underBanner: [(banner.left + banner.right) / 2, banner.bottom + 14],
      besideCenter: [centre.right + 18, (centre.top + centre.bottom) / 2], aboveCenter: [(centre.left + centre.right) / 2, centre.top - 14],
      byThePanel: [map.right - 12, (map.top + map.bottom) / 2],
      underHandle: handle ? [handle.left - 14, handle.bottom + 10] : [map.right - 40, map.top + 40],
    };
    for (const [where, [x, y0]] of Object.entries(places)) {
      // A marker under the banner (or anything else) cannot be pointed at: the place goes down until it can.
      const y = await page.evaluate(([x, y]) => {
        const map = document.getElementById("map");
        while (y < innerHeight - 20 && !map.contains(document.elementFromPoint(x, y))) y += 8;
        return y;
      }, [x, y0]);
      for (const id of ["c:fi:101", "c:fi:130"]) {
        await checkPlaced(id, x, y, `${size.width}x${size.height}, ${id === "c:fi:101" ? "eight" : "thirty"} ${where}`);
        if (id === "c:fi:101") await save(`m-${size.width}-${where}`);
        await closeRing();
      }
    }
    await page.evaluate(() => { document.getElementById("alerts").hidden = true; });
    await page.evaluate(() => window.__maats.bus.emit("fleet:camera", null));
    await page.keyboard.press("Escape");
    await page.waitForSelector("#details", { state: "hidden" });
  }
}

test("n: passing over a group opens nothing; the pointer holds the ring only on its marker, buttons, names and the way to them; the wheel zooms", async () => {
  await page.mouse.move(10, 450);
  await goTo(page, PLACE[0], PLACE[1], ZOOM);
  let group = await groupWith("c:fi:1");
  // Swept across the marker on the way elsewhere, then resting beyond it: no ring.
  await page.mouse.move(group.x - 110, group.y + 8);
  await page.mouse.move(group.x + 110, group.y + 8, { steps: 8 });
  await sleep(600);
  assert.equal(await ringOpen(), false, "passing over the group opened its ring");
  // Resting on it: the ring opens.
  await openRing("c:fi:1");
  // Held on a name, as long as it likes.
  const label = await visibleRect("#camera-ring .ring-item .ring-label");
  await page.mouse.move(label.right - 4, (label.top + label.bottom) / 2, { steps: 4 });
  await sleep(700);
  assert.ok(await ringOpen(), "the ring closed with the pointer on a name");
  // Inside the ring's outline, away from every button and name: it closes.
  const box = await ringBox();
  const empty = await page.evaluate(([box, x0, y0]) => {
    const parts = [...document.querySelectorAll("#camera-ring .ring-disc, #camera-ring .ring-label")].map((node) => node.getBoundingClientRect());
    for (let x = box.left; x <= box.right; x += 6) {
      for (let y = box.top; y <= box.bottom; y += 6) {
        if (Math.hypot(x - x0, y - y0) < 80) continue;
        if (parts.every((b) => x < b.left - 40 || x > b.right + 40 || y < b.top - 40 || y > b.bottom + 40)) return [x, y];
      }
    }
    return null;
  }, [box, group.x, group.y]);
  if (empty) {
    await page.mouse.move(empty[0], empty[1], { steps: 3 });
    await waitRing(false, 1500);
  }
  // The wheel over a button zooms the map, as anywhere else, and closes the ring.
  await page.mouse.move(10, 450);
  await goTo(page, PLACE[0], PLACE[1], ZOOM);
  group = await openRing("c:fi:1");
  const zoom = await page.evaluate(() => window.__maats.map.getZoom());
  const disc = await visibleRect("#camera-ring .ring-item .ring-disc");
  await page.mouse.move((disc.left + disc.right) / 2, (disc.top + disc.bottom) / 2, { steps: 3 });
  await page.mouse.wheel(0, -300);
  await waitRing(false, 3000);
  await page.waitForFunction((zoom) => window.__maats.map.getZoom() > zoom + 0.05, zoom, { timeout: 5000 });
  await mapSettled(page);
  await page.mouse.move(10, 450);
  await goTo(page, PLACE[0], PLACE[1], ZOOM);
  nothingLeftThisPc();
});

test("o: Shift+Tab out of a ring the keyboard opened, onto another group, closes it", async () => {
  await page.mouse.move(10, 450);
  await goTo(page, PLACE[0], PLACE[1], ZOOM);
  await page.waitForFunction(() => document.querySelectorAll("#camera-group-keys .camera-group-key").length >= 3);
  const first = await page.locator("#camera-group-keys .camera-group-key").first().getAttribute("data-group");
  await page.focus(`#camera-group-keys [data-group="${first}"]`);
  await page.keyboard.press("Enter");
  await waitRing(true);
  await page.keyboard.press("Shift+Tab");
  const now = await page.evaluate(() => document.activeElement?.dataset.group ?? null);
  assert.notEqual(now, first);
  await waitRing(false, 2000);
  nothingLeftThisPc();
  assert.deepEqual(errors, []);
});
