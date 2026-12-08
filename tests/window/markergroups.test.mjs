// Hazards and news close together: groups (docs/ARCHITECTURE.md, "Hazards
// and news close together: groups"). The real page in headless Edge against
// the real engine with the fake fleet, in a data folder of the test's own.
// The hazards, the news and the cameras are answered by a stand-in written
// here, with made-up items on made-up spots (every title, place and position
// is made up; nothing leaves this PC):
//
//   - the engine is never told that News, Hazards or Cameras is on (the
//     stand-in keeps those switches to itself), so it contacts nobody;
//   - whatever "news" or "hazards" message the engine sends anyway is held
//     back, and the stand-in sends its own (THE ENGINE TELLS LATE, see
//     news.test.mjs: a late message of the engine's must never put other
//     circles over the made-up ones);
//   - the tests wait on what the page says it draws (markerGroups.groups(),
//     news.choiceAt()), never on fixed sleeps alone.
//
//   cd window && npm run test:window
//
// Every step saves a screenshot to tests/artifacts/markergroups/.

import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  freePort, frameTimes, goTo, launchBrowser, mapSettled, openPage, pictureFacts, shot, sleep, startTestEngine, stopEngine,
  TEST_HOME,
} from "./harness.mjs";

const FOLDER = "markergroups";
const VIEWPORT = { width: 1600, height: 900 };
/** A made-up spot in the Caribbean (18.2 N, 66.4 W). */
const PLACE = [-66.4, 18.2];
const ZOOM = 7;
/** The severities' colours (palette.ts, NEWS_COLOURS): minor, serious, severe. */
const COLOURS = { 1: [255, 221, 87], 2: [255, 140, 46], 3: [255, 72, 72] };

// ---------------------------------------------------------------- the made-up hazards and news

/** The position `dx`, `dy` map pixels (at `zoom`) from PLACE: the map's own measure, 512 px wide at zoom 0. */
function offset(dx, dy, zoom = ZOOM) {
  const size = 512 * 2 ** zoom;
  const x0 = ((PLACE[0] + 180) / 360) * size;
  const y0 = (0.5 - Math.log(Math.tan(Math.PI / 4 + (PLACE[1] * Math.PI) / 360)) / (2 * Math.PI)) * size;
  const lon = ((x0 + dx) / size) * 360 - 180;
  const lat = (180 / Math.PI) * Math.atan(Math.sinh(Math.PI - (2 * Math.PI * (y0 + dy)) / size));
  return [lat, lon];
}

const HOUR = 3600;
const NOW = Math.floor(Date.now() / 1000);

/** A made-up hazard `dx`, `dy` pixels from PLACE. */
function hazard(own, kind, severity, title, dx, dy, { zoom = ZOOM, place = null, age = 1 } = {}) {
  const [lat, lon] = offset(dx, dy, zoom);
  return {
    id: `h:test-hazards:${own}`, kind, source_id: "test-hazards", title, severity, lat, lon, time: NOW - age * HOUR,
    until: null, place, facts: [["Made up", "for the tests"]], site: null, credit: "Made-up hazards", credit_link: null,
    area: null, track: null, alert: false,
  };
}

/** A made-up news item `dx`, `dy` pixels from PLACE: a circle on the map (or, `sinking`, a sinking marker). */
function news(n, kind, severity, title, tags, symbol, dx, dy, { zoom = ZOOM, age = 1, sinking = false } = {}) {
  const [lat, lon] = offset(dx, dy, zoom);
  return {
    id: `n:test-${kind === "alert" ? "alerts" : "press"}:${n.toString(16).padStart(12, "0")}`, kind, title,
    source: "Made-up news", source_id: `test-${kind === "alert" ? "alerts" : "press"}`, also: [], published: NOW - age * HOUR,
    data_date: null, tags, severity, lat, lon, place: "A made-up place", located: "headline", ping: true,
    link_site: null, text: kind === "alert" ? "This is made-up test data." : null, credit: "Made-up news", credit_link: null,
    sinking, placement: sinking ? "headline" : null, ship_id: null, ship_name: null, ship_ts: null, read: false,
    symbol, storm_name: null,
  };
}

/** The group of the screenshot: an earthquake and the news of it on one spot, a flood beside it, a port circle of two items. */
const QUAKE = hazard("quake-1", "earthquake", 3, "M 6.9 earthquake by a made-up island", 0, 0, { place: "Off a made-up coast" });
const QUAKE_NEWS = news(0xa1, "alert", 2, "Earthquake of magnitude 6.9 felt across the made-up islands", ["weather"], "earthquake", 1, 1);
const FLOOD = hazard("flood-1", "flood", 1, "Floods on the made-up river", 15, 0, { age: 3 });
const PORT_NEWS = [
  news(0xa2, "press", 1, "Made-up port closes ahead of the storm", ["port"], "port", 0, 20),
  news(0xa3, "press", 1, "Made-up ferries cancelled for a second day", ["port"], "port", 1, 21, { age: 2 }),
];
/** Alone: drawn exactly as before. */
const LONE_FIRE = hazard("fire-1", "wildfire", 2, "Wildfire on a made-up hill", 220, 0);
const LONE_NEWS = news(0xa4, "press", 1, "Dock workers walk out at a made-up harbour", ["strike"], "strike", -220, 0);
/** A sinking ship and a news circle beside it. */
const SINKING = news(0xd1, "press", 2, "Made-up tug sinks off the island", ["sinking", "accident"], "sinking", -220, 160, { sinking: true });
const BESIDE_SINKING = news(0xa5, "press", 1, "Made-up tanker runs aground", ["accident"], "collision", -210, 160);
/** Ten hazards within 12 px: seven in the ring and "+3 more". */
const KINDS = ["earthquake", "volcano", "flood", "wildfire", "storm"];
const CROWD = Array.from({ length: 10 }, (_, i) => hazard(`crowd-${i + 1}`, KINDS[i % 5], 1 + (i % 2),
  `Made-up ${KINDS[i % 5]} number ${i + 1}`, (i % 4) * 4, 200 + Math.floor(i / 4) * 4, { age: i + 1 }));

const ALL_HAZARDS = [QUAKE, FLOOD, LONE_FIRE, ...CROWD];
const ALL_NEWS = [QUAKE_NEWS, ...PORT_NEWS, LONE_NEWS, SINKING, BESIDE_SINKING];

const pinOf = (row) => [row.id, row.lat, row.lon, row.severity, row.kind, row.title, row.tags, row.read, row.symbol, null];
const sinkOf = (row) => [row.id, row.lat, row.lon, row.severity, row.kind, row.title, row.placement, null, row.tags, row.read];

/** Made-up cameras for the cameras' own ring: two within a few pixels at zoom 9. */
function camera(n, dx, dy, name) {
  const [lat, lon] = offset(dx, dy, 9);
  return { id: `c:fi:${n}`, lat, lon, mode: "image", kind: "port", name };
}

function makeStandIn() {
  const stub = {
    layers: { cameras: false, news: false, hazards: false },
    hazards: [...ALL_HAZARDS],
    news: [...ALL_NEWS],
    cameras: [],
    rev: 1,
    lastStatus: null,
    socket: null,
    status(real) {
      return { ...real, layers: { ...real.layers, ...stub.layers } };
    },
    pushStatus() {
      if (stub.lastStatus) stub.socket?.send(JSON.stringify({ t: "status", ...stub.status(stub.lastStatus) }));
    },
    /** The made-up lists, as the engine would send them. */
    push() {
      stub.rev++;
      if (stub.layers.news) {
        const pins = stub.news.filter((row) => !row.sinking);
        stub.socket?.send(JSON.stringify({
          t: "news", rev: stub.rev, total: stub.news.length, pins: pins.map(pinOf), oil: null, alerts: [],
          sinkings: stub.news.filter((row) => row.sinking).map(sinkOf),
        }));
      }
      if (stub.layers.hazards) stub.socket?.send(JSON.stringify({ t: "hazards", rev: stub.rev, hazards: stub.hazards, alerts: [] }));
    },
  };
  stub.install = async (page) => {
    await page.routeWebSocket(/\/ws$/, (socket) => {
      const server = socket.connectToServer();
      stub.socket = socket;
      server.onMessage((text) => {
        const message = JSON.parse(text);
        // The engine's own news and hazards are held back: the made-up ones stand instead.
        if (message.t === "news" || message.t === "hazards") return;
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
      // News, Hazards and Cameras stay here; the engine is only told about the rest.
      const { cameras, news: newsOn, hazards: hazardsOn, ...rest } = route.request().postDataJSON();
      if (cameras !== undefined) stub.layers.cameras = cameras;
      if (newsOn !== undefined) stub.layers.news = newsOn;
      if (hazardsOn !== undefined) stub.layers.hazards = hazardsOn;
      const real = await (await route.fetch({ postData: JSON.stringify(rest) })).json();
      await route.fulfill({ json: { ...real, ...stub.layers } });
      stub.pushStatus();
      setTimeout(() => stub.push(), 150);
    });
    await page.route(/\/api\/hazards$/, (route) => route.fulfill({
      json: { on: stub.layers.hazards, rev: stub.rev, hazards: stub.layers.hazards ? stub.hazards : [], alerts: [] },
    }));
    await page.route(/\/api\/news$/, (route) => route.fulfill({
      json: { on: stub.layers.news, rev: stub.rev, total: stub.news.length, items: stub.layers.news ? stub.news : [], tags: [], oil: null },
    }));
    await page.route(/\/api\/news\/read$/, (route) => route.fulfill({ json: { read: route.request().postDataJSON().ids ?? [] } }));
    await page.route(/\/api\/news\/n(:|%3A)[^/]+$/i, (route) => {
      const id = decodeURIComponent(route.request().url().split("/").pop());
      const found = stub.news.find((row) => row.id === id);
      return found ? route.fulfill({ json: found }) : route.fulfill({ status: 404, json: { error: "unknown item" } });
    });
    await page.route(/\/api\/cameras\?/, async (route) => {
      const query = new URL(route.request().url()).searchParams;
      const [west, south, east, north] = query.get("bbox").split(",").map(Number);
      const inside = stub.layers.cameras && Number(query.get("zoom")) >= 9
        ? stub.cameras.filter((one) => one.lat >= south && one.lat <= north && one.lon >= west && one.lon <= east) : [];
      await route.fulfill({ json: { cameras: inside.map((one) => [one.id, one.lat, one.lon, one.mode, one.kind, one.name]), more: false, min_zoom: 9 } });
    });
    await page.route(/\/api\/open$/, (route) => route.fulfill({ status: 204 }));
  };
  return stub;
}

// ---------------------------------------------------------------- helpers

let port, engine, browser, page, external, errors, stub, home;

const save = (name, locator) => shot(page, FOLDER, name, locator);
/** The markers drawn (one per group), with where each is on the page, once the map rests. */
async function groups() {
  await page.waitForFunction(() => {
    const { map } = window.__maats;
    return Math.abs(map.getCanvas().clientWidth - map.getContainer().clientWidth) < 1 && !map.isMoving();
  });
  return page.evaluate(() => window.__maats.markerGroups.groups());
}
const groupWith = async (key) => (await groups()).find((group) => group.keys.includes(key));
const hazardKey = (one) => `hazard|${one.id}`;
const newsKey = (one) => `news|${one.id}`;
const ringOpen = () => page.evaluate(() => !document.getElementById("marker-ring").hidden);
const waitRing = (open, timeout = 30000) => page.waitForFunction((open) => !document.getElementById("marker-ring").hidden === open,
  open, { timeout });
const ringKeys = () => page.locator("#marker-ring .ring-item[data-marker]").evaluateAll((all) => all.map((one) => one.dataset.marker));
const button = (key) => page.locator(`#marker-ring [data-marker="${key}"]`);

/** Waits until the groups hold what `check` wants (the news is chosen 150 ms after the map rests: it may change once more). */
async function until(check, what, timeout = 15000) {
  const started = Date.now();
  for (;;) {
    if (await check()) return;
    if (Date.now() - started > timeout) throw new Error(`timed out: ${what}`);
    await sleep(150);
  }
}

/** The pointer onto a group's marker, coming from a little way off. */
async function pointAtGroup(key) {
  const group = await groupWith(key);
  assert.ok(group, `${key} is not on the map`);
  await page.mouse.move(group.x - 60, group.y + 60);
  await page.mouse.move(group.x, group.y, { steps: 5 });
  return group;
}

async function openRing(key) {
  const group = await pointAtGroup(key);
  await waitRing(true);
  // (Its buttons fade in over a tenth of a second: the pictures are taken once they have.)
  await sleep(180);
  return group;
}

async function closeRing() {
  if (await ringOpen()) await page.keyboard.press("Escape");
  await waitRing(false);
}

/** How many pixels in a box round (x, y) are near each severity's colour. */
const coloursNear = (png, x, y, half) => page.evaluate(async ([base64, x, y, half, colours]) => {
  const image = new Image();
  image.src = `data:image/png;base64,${base64}`;
  await image.decode();
  const canvas = new OffscreenCanvas(image.width, image.height);
  const context = canvas.getContext("2d");
  context.drawImage(image, 0, 0);
  const box = context.getImageData(Math.round(x - half), Math.round(y - half), 2 * half + 1, 2 * half + 1).data;
  const counts = { 1: 0, 2: 0, 3: 0 };
  for (let k = 0; k < box.length; k += 4) {
    for (const [severity, [r, g, b]] of Object.entries(colours)) {
      if (Math.abs(box[k] - r) + Math.abs(box[k + 1] - g) + Math.abs(box[k + 2] - b) < 40) counts[severity]++;
    }
  }
  return counts;
}, [png.toString("base64"), x, y, half, COLOURS]);

/**
 * The badge round (x, y), the middle of its number: the light pixels of its rim
 * (between `inner` and `outer` pixels away) above, below, left and right of
 * the number, and the dark pixels of its disc beside the number.
 */
const badgeAround = (png, x, y, inner, outer) => page.evaluate(async ([base64, x, y, inner, outer]) => {
  const image = new Image();
  image.src = `data:image/png;base64,${base64}`;
  await image.decode();
  const canvas = new OffscreenCanvas(image.width, image.height);
  const context = canvas.getContext("2d");
  context.drawImage(image, 0, 0);
  const half = Math.ceil(outer) + 1;
  const left = Math.round(x - half), top = Math.round(y - half);
  const box = context.getImageData(left, top, 2 * half + 1, 2 * half + 1).data;
  const rim = { up: 0, down: 0, left: 0, right: 0 };
  let dark = 0;
  for (let row = 0; row <= 2 * half; row++) {
    for (let col = 0; col <= 2 * half; col++) {
      const k = 4 * (row * (2 * half + 1) + col);
      const dx = left + col + 0.5 - x, dy = top + row + 0.5 - y;
      const d = Math.hypot(dx, dy);
      const light = box[k] > 150 && box[k + 1] > 150 && box[k + 2] > 150;
      if (light && d >= inner && d <= outer) {
        if (Math.abs(dy) >= Math.abs(dx)) rim[dy < 0 ? "up" : "down"]++;
        else rim[dx < 0 ? "left" : "right"]++;
      }
      // Beside the number (not over it): the disc's dark fill.
      if (Math.abs(dx) >= inner - 2.5 && Math.abs(dx) <= inner - 1 && Math.abs(dy) <= 1.5
        && box[k] + box[k + 1] + box[k + 2] < 140) dark++;
    }
  }
  return { rim, dark };
}, [png.toString("base64"), x, y, inner, outer]);

/** The made-up lists in place (or others), and the map at PLACE once they are drawn. */
async function withItems(hazards, items, zoom = ZOOM) {
  stub.hazards = hazards;
  stub.news = items;
  stub.push();
  await goTo(page, PLACE[0], PLACE[1], zoom);
  const pins = items.filter((row) => !row.sinking).length;
  await page.waitForFunction(([h, n]) => window.__maats.hazards.hazards().length === h && window.__maats.news.pins().length === n,
    [hazards.length, pins], { timeout: 15000 });
  // The news is chosen 150 ms after the map rests.
  await sleep(400);
}

/** Esc until the side panel is closed (the news item, the News tab, a hazard's card). */
async function closePanels() {
  for (let i = 0; i < 5 && await page.isVisible("#details"); i++) {
    await page.keyboard.press("Escape");
    await sleep(150);
  }
  assert.ok(!(await page.isVisible("#details")), "the side panel did not close");
}

function nothingLeftThisPc() {
  assert.deepEqual(external, [], "the page asked for something outside this machine");
}

async function layer(name, on) {
  const button = `#toolbar-left [data-layer="${name}"]`;
  if ((await page.getAttribute(button, "aria-pressed")) !== String(on)) await page.click(button);
  await page.waitForFunction(([button, on]) => document.querySelector(button).getAttribute("aria-pressed") === String(on), [button, on]);
}

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  // A data folder of the test's own: the map pack is COPIED (never linked), so deleting it touches nothing else.
  home = mkdtempSync(join(tmpdir(), "maats-markergroups-"));
  cpSync(join(TEST_HOME, "packs"), join(home, "packs"), { recursive: true });
  port = await freePort();
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  stub = makeStandIn();
  ({ page, external, errors } = await openPage(browser, port, VIEWPORT, async (p) => {
    await p.addInitScript(() => {
      window.__policy = [];
      document.addEventListener("securitypolicyviolation", (event) => {
        window.__policy.push(`${event.violatedDirective} ${event.blockedURI}`);
      });
    });
    await stub.install(p);
  }));
  await layer("hazards", true);
  await layer("news", true);
  await withItems(ALL_HAZARDS, ALL_NEWS);
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  if (home) rmSync(home, { recursive: true, force: true });
});

// ---------------------------------------------------------------- the tests

test("a: a hazard and the news of it on one spot are one marker with a count; the others are drawn as before", async () => {
  await until(async () => (await groupWith(hazardKey(QUAKE)))?.keys.length === 4, "the quake's group did not form");
  const drawn = await groups();
  const quake = drawn.find((group) => group.keys.includes(hazardKey(QUAKE)));
  // The most serious is drawn for the group, the rest best first; every item counts (the port circle holds two).
  assert.equal(quake.key, hazardKey(QUAKE));
  assert.deepEqual(quake.keys, [hazardKey(QUAKE), newsKey(QUAKE_NEWS), hazardKey(FLOOD), newsKey(PORT_NEWS[0])]);
  assert.deepEqual(quake.kinds, ["hazard", "news", "hazard", "news"]);
  assert.equal(quake.count, 5);
  // A sinking ship and a circle beside it: one group, the sinking ship drawn.
  const sinking = drawn.find((group) => group.keys.includes(`sinking|${SINKING.id}`));
  assert.deepEqual(sinking.keys, [`sinking|${SINKING.id}`, newsKey(BESIDE_SINKING)]);
  // An unread circle or sinking marker in a group pulses round the group's marker, as alone (the sinking marker's ring
  // first); a group of hazards only has none.
  assert.equal(quake.ring, "news");
  assert.equal(sinking.ring, "sinking");
  assert.equal(drawn.find((group) => group.keys.includes(hazardKey(CROWD[0]))).ring, null);
  assert.deepEqual(await page.evaluate(() => window.__maats.fleet.overlay._deck.layerManager.getLayers()
    .filter((one) => one.id === "marker-group-rings" || one.id === "marker-group-sink-rings")
    .map((one) => [one.id, one.props.data.map((group) => group.key)])),
  [["marker-group-rings", [quake.key]], ["marker-group-sink-rings", [sinking.key]]]);
  // Alone, they stay alone: a marker each.
  assert.deepEqual(drawn.find((group) => group.keys.includes(hazardKey(LONE_FIRE))).keys, [hazardKey(LONE_FIRE)]);
  assert.deepEqual(drawn.find((group) => group.keys.includes(newsKey(LONE_NEWS))).keys, [newsKey(LONE_NEWS)]);
  assert.equal(drawn.find((group) => group.keys.includes(hazardKey(CROWD[0]))).count, 10);
  // No two markers drawn lie closer than 24 px.
  for (let i = 0; i < drawn.length; i++) {
    for (let j = i + 1; j < drawn.length; j++) {
      assert.ok(Math.hypot(drawn[i].x - drawn[j].x, drawn[i].y - drawn[j].y) >= 24, `${drawn[i].key} and ${drawn[j].key} lie closer than 24 px`);
    }
  }
  // The layers say which of theirs a group stands for, and leave those out.
  const spots = await page.evaluate(() => ({ hazards: window.__maats.hazards.spots(), news: window.__maats.news.spots() }));
  assert.equal(spots.hazards.find((one) => one.id === QUAKE.id).group, quake.key);
  assert.equal(spots.hazards.find((one) => one.id === FLOOD.id).group, quake.key);
  assert.equal(spots.hazards.find((one) => one.id === LONE_FIRE.id).group, null);
  assert.equal(spots.news.find((one) => one.id === QUAKE_NEWS.id).group, quake.key);
  assert.deepEqual(spots.news.find((one) => one.id === PORT_NEWS[0].id).ids, [PORT_NEWS[0].id, PORT_NEWS[1].id]);
  const picked = await page.evaluate(([x, y]) => {
    const m = window.__maats;
    const corner = m.map.getContainer().getBoundingClientRect();
    const at = { x: x - corner.left, y: y - corner.top };
    return {
      own: m.fleet.overlay.pickObject({ ...at, radius: 4, layerIds: ["hazard-halo", "hazard-plates", "news-halo", "news-dots"] })?.layer.id ?? null,
      group: m.fleet.overlay.pickObject({ ...at, radius: 2, layerIds: ["marker-group-halo", "marker-group-badge"] })?.object?.key ?? null,
    };
  }, [quake.x, quake.y]);
  assert.equal(picked.own, null, "a symbol of the group is still drawn on its own");
  assert.equal(picked.group, quake.key);
  // The most serious, drawn: its severity's colour at the marker; the badge beside it.
  const png = await page.screenshot();
  const near = await coloursNear(png, quake.x, quake.y, 9);
  assert.ok(near[3] > 20, `the group's marker is not the severe colour: ${JSON.stringify(near)}`);
  const patch = await page.screenshot({ clip: { x: quake.x + 2, y: quake.y - 16, width: 14, height: 14 } });
  assert.ok((await pictureFacts(page, patch)).colours > 6, "no badge beside the group");
  // The number sits in the middle of its disc, at the marker's upper right, as on a camera group: the light rim
  // all round the number, and the dark disc on either side of it.
  const badge = await page.evaluate(() => {
    const layers = window.__maats.fleet.overlay._deck.layerManager.getLayers();
    const count = layers.find((one) => one.id === "marker-group-count");
    return { offset: count.props.getPixelOffset, size: count.props.getSize };
  });
  const scale = badge.size / 10;
  // The badge of "5": 16 px, its disc 26/64 of that across the middle, its rim 31.5/64.
  const around = await badgeAround(png, quake.x + badge.offset[0], quake.y + badge.offset[1], 16 * 26 / 64 * scale - 0.5,
    16 * 31.5 / 64 * scale + 1);
  assert.ok(Object.values(around.rim).every((n) => n >= 2), `the badge's rim is not round its number: ${JSON.stringify(around)}`);
  assert.ok(around.dark >= 2, `the badge's dark disc is not under its number: ${JSON.stringify(around)}`);
  // Alone, a news circle is drawn as before, in its own colour, and is picked as before.
  const lone = drawn.find((group) => group.keys.includes(newsKey(LONE_NEWS)));
  assert.ok((await coloursNear(png, lone.x, lone.y, 7))[1] > 10, "the lone news circle is not drawn");
  await save("a-group-with-count", page.locator("#map"));
  nothingLeftThisPc();
});

test("b: resting on a group opens the ring: a sign and a short title for each, no hover card; passing over opens nothing", async () => {
  const quake = await groupWith(hazardKey(QUAKE));
  // Swept across the marker on the way elsewhere: no ring.
  await page.mouse.move(quake.x - 110, quake.y + 8);
  await page.mouse.move(quake.x + 110, quake.y + 8, { steps: 8 });
  await sleep(500);
  assert.equal(await ringOpen(), false, "passing over the group opened its ring");
  await openRing(hazardKey(QUAKE));
  assert.ok(await page.isHidden("#hover-card"), "the hover card showed over a group");
  assert.deepEqual(await ringKeys(), [hazardKey(QUAKE), newsKey(QUAKE_NEWS), hazardKey(FLOOD), newsKey(PORT_NEWS[0])]);
  assert.equal(await page.getAttribute("#marker-ring", "role"), "menu");
  assert.equal(await page.getAttribute("#marker-ring", "aria-label"), "5 hazards and news items close together: choose one");
  // The title, shortened; whole in the tooltip and the screen reader's words, with what it is and how serious.
  const quakeButton = button(hazardKey(QUAKE));
  assert.equal(await quakeButton.locator(".ring-label").textContent(), "M 6.9 earthquake by…");
  assert.equal(await quakeButton.getAttribute("aria-label"), "M 6.9 earthquake by a made-up island. Earthquake, severe, Off a made-up coast");
  assert.equal(await quakeButton.getAttribute("data-tip"), await quakeButton.getAttribute("aria-label"));
  assert.equal(await button(newsKey(PORT_NEWS[0])).getAttribute("aria-label"),
    "Made-up port closes ahead of the storm. Port. Press headline, notice, 2 items here");
  assert.equal(await button(newsKey(PORT_NEWS[0])).locator(".ring-views").textContent(), "2");
  assert.equal(await page.locator("#marker-ring [title]").count(), 0, "no browser tooltips in the ring");
  // The signs, as on the map: the hazard's diamond in red, the news circle's disc in orange.
  const looks = await page.evaluate(() => [...document.querySelectorAll("#marker-ring .ring-item[data-marker]")].map((item) => {
    const sign = item.querySelector(".hazard-sign .hazard-sign-plate, .news-sign");
    return getComputedStyle(sign).color;
  }));
  assert.deepEqual(looks, ["rgb(255, 72, 72)", "rgb(255, 140, 46)", "rgb(255, 221, 87)", "rgb(255, 221, 87)"]);
  await save("b-ring-open");
  await sleep(600);
  assert.ok(await ringOpen(), "the ring closed with the pointer on its marker");
  nothingLeftThisPc();
});

test("c: picking in the ring opens the card as a click on that symbol alone does; the group is marked", async () => {
  const group = await groupWith(hazardKey(QUAKE));
  const before = await page.screenshot({ clip: { x: group.x - 22, y: group.y - 22, width: 44, height: 44 } });
  const target = await button(hazardKey(QUAKE)).locator(".ring-disc").boundingBox();
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 12 });
  assert.ok(await ringOpen(), "the ring closed on the way to a button");
  await page.mouse.click(target.x + target.width / 2, target.y + target.height / 2);
  await page.waitForFunction((title) => document.getElementById("hazard-title")?.textContent === title, QUAKE.title);
  assert.deepEqual(await page.evaluate(() => window.__maats.bus.latest("hazard:select")), { id: QUAKE.id, from: "map" });
  await waitRing(false);
  // The group holding the hazard open is marked: the white ring round its marker, and the keyboard stop says so.
  await page.mouse.move(10, 450);
  await sleep(400);
  const marked = await page.screenshot({ clip: { x: group.x - 22, y: group.y - 22, width: 44, height: 44 } });
  const { changed } = await pictureFacts(page, marked, before);
  assert.ok(changed > 0.04, `the group does not look marked (${(changed * 100).toFixed(1)} % changed)`);
  await page.waitForFunction((key) => window.__maats.bus.latest("marker:groups")?.groups.find((one) => one.key === key)?.chosen === true, group.key);
  await save("c-group-marked", page.locator("#map"));
  await openRing(hazardKey(QUAKE));
  assert.equal(await button(hazardKey(QUAKE)).getAttribute("aria-current"), "true");
  assert.equal(await page.locator('#marker-ring [aria-current="true"]').count(), 1);
  // A news circle of two: the news item opens, the other of its circle goes along.
  await button(newsKey(PORT_NEWS[0])).click();
  await page.waitForFunction((title) => document.getElementById("newsitem-title")?.textContent === title, PORT_NEWS[0].title);
  assert.deepEqual(await page.evaluate(() => window.__maats.bus.latest("news:select")),
    { id: PORT_NEWS[0].id, from: "map", mates: [PORT_NEWS[1].id] });
  await waitRing(false);
  await save("c-news-item-open");
  await page.mouse.move(10, 450);
  await closePanels();
  // A hazard open on its card and a news item open in the panel, each in a group of its own: both groups are marked.
  const crowd = await groupWith(hazardKey(CROWD[0]));
  const sinkingGroup = await groupWith(newsKey(BESIDE_SINKING));
  await page.evaluate(([hazard, item]) => {
    window.__maats.bus.emit("hazard:select", { id: hazard, from: "map" });
    window.__maats.bus.emit("news:select", { id: item, from: "map", mates: [] });
  }, [CROWD[0].id, BESIDE_SINKING.id]);
  await page.waitForFunction((keys) => {
    const chosen = window.__maats.bus.latest("marker:groups")?.groups.filter((one) => one.chosen).map((one) => one.key) ?? [];
    return chosen.length === 2 && keys.every((key) => chosen.includes(key));
  }, [crowd.key, sinkingGroup.key]);
  await page.waitForFunction((keys) => {
    const ring = window.__maats.fleet.overlay._deck.layerManager.getLayers().find((one) => one.id === "marker-group-chosen");
    return ring?.props.data.length === 2 && keys.every((key) => ring.props.data.some((group) => group.key === key));
  }, [crowd.key, sinkingGroup.key]);
  await save("c-two-groups-marked", page.locator("#map"));
  await closePanels();
  await page.evaluate(() => {
    if (window.__maats.bus.latest("hazard:select")) window.__maats.bus.emit("hazard:select", null);
    if (window.__maats.bus.latest("news:select")) window.__maats.bus.emit("news:select", null);
  });
  await page.waitForFunction(() => !window.__maats.fleet.overlay._deck.layerManager.getLayers().some((one) => one.id === "marker-group-chosen"));
  nothingLeftThisPc();
});

test("c2: what a feed puts right in a group's markers shows at once: the other items of a circle, a title", async () => {
  await page.mouse.move(10, 450);
  // The port circle keeps two items, but the second is another; the earthquake's title is put right.
  const other = news(0xa6, "press", 1, "Made-up pilots stop work at the port", ["port"], "port", 1, 21, { age: 2 });
  const righted = { ...QUAKE, title: "M 7.0 earthquake by a made-up island" };
  stub.hazards = [righted, FLOOD, LONE_FIRE, ...CROWD];
  stub.news = [QUAKE_NEWS, PORT_NEWS[0], other, LONE_NEWS, SINKING, BESIDE_SINKING];
  stub.push();
  await until(async () => (await groupWith(hazardKey(QUAKE)))?.ids.includes(other.id), "the circle's new item did not reach its group");
  assert.ok(!(await groupWith(hazardKey(QUAKE))).ids.includes(PORT_NEWS[1].id), "the circle's old item stayed in its group");
  await openRing(hazardKey(QUAKE));
  assert.match(await button(hazardKey(QUAKE)).getAttribute("aria-label"), /^M 7\.0 earthquake by a made-up island\. /);
  await button(newsKey(PORT_NEWS[0])).click();
  await page.waitForFunction((id) => window.__maats.bus.latest("news:select")?.id === id, PORT_NEWS[0].id);
  assert.deepEqual(await page.evaluate(() => window.__maats.bus.latest("news:select")),
    { id: PORT_NEWS[0].id, from: "map", mates: [other.id] });
  // The new item, open in the panel, marks its group.
  await page.mouse.move(10, 450);
  await page.waitForFunction((key) => window.__maats.bus.latest("marker:groups")?.groups.find((one) => one.key === key)?.chosen === true,
    hazardKey(QUAKE));
  await closePanels();
  await withItems(ALL_HAZARDS, ALL_NEWS);
  await until(async () => (await groupWith(hazardKey(QUAKE)))?.ids.includes(PORT_NEWS[1].id), "the circle did not come back");
  nothingLeftThisPc();
});

test("d: what the hazard filter or the news topics hide leaves the group; a layer switched off takes its part away", async () => {
  await page.mouse.move(10, 450);
  // The floods unticked: the flood leaves the group.
  await page.evaluate(() => window.__maats.bus.emit("hazard-filter:set", { kindsOff: ["flood"], minSeverity: 1 }));
  await until(async () => !(await groupWith(hazardKey(QUAKE))).keys.includes(hazardKey(FLOOD)), "the flood stayed in the group");
  assert.equal((await groupWith(hazardKey(QUAKE))).count, 4);
  // The port topic unticked too: the port circle leaves it.
  await page.evaluate(() => window.__maats.bus.emit("news:topics", { off: ["port"] }));
  await until(async () => (await groupWith(hazardKey(QUAKE))).keys.length === 2, "the port circle stayed in the group");
  // Weather unticked as well: the quake stands alone, a plain symbol once more, with its hover card.
  await page.evaluate(() => window.__maats.bus.emit("news:topics", { off: ["port", "weather"] }));
  await until(async () => (await groupWith(hazardKey(QUAKE))).keys.length === 1, "a group of one stayed a group");
  const alone = await groupWith(hazardKey(QUAKE));
  await page.mouse.move(alone.x - 30, alone.y - 30);
  await page.mouse.move(alone.x, alone.y, { steps: 4 });
  await page.waitForFunction((title) => document.querySelector("#hover-card .card-name")?.textContent === title, QUAKE.title);
  assert.equal(await ringOpen(), false);
  await save("d-filtered-alone", page.locator("#map"));
  await page.mouse.move(10, 450);
  await page.evaluate(() => {
    window.__maats.bus.emit("news:topics", { off: [] });
    window.__maats.bus.emit("hazard-filter:set", { kindsOff: [], minSeverity: 1 });
  });
  await until(async () => (await groupWith(hazardKey(QUAKE)))?.count === 5, "the group did not come back");
  // The ring open, Hazards switched off: the ring closes, and the news of the quake stands alone.
  await openRing(hazardKey(QUAKE));
  await page.mouse.move(10, 450);
  await layer("hazards", false);
  await waitRing(false, 5000);
  await until(async () => (await groupWith(newsKey(QUAKE_NEWS)))?.keys.length === 2, "the news did not regroup without the hazards");
  assert.deepEqual((await groupWith(newsKey(QUAKE_NEWS))).keys, [newsKey(QUAKE_NEWS), newsKey(PORT_NEWS[0])]);
  // News off as well: no group at all.
  await layer("news", false);
  await until(async () => (await groups()).length === 0, "groups stayed with both layers off");
  await layer("hazards", true);
  await layer("news", true);
  await withItems(ALL_HAZARDS, ALL_NEWS);
  await until(async () => (await groupWith(hazardKey(QUAKE)))?.count === 5, "the group did not come back");
  nothingLeftThisPc();
});

test("e: more than eight: seven in the ring and \"+3 more\", a short list to pick from", async () => {
  await openRing(hazardKey(CROWD[0]));
  assert.equal(await page.locator("#marker-ring .ring-item").count(), 8);
  const extra = page.locator("#marker-ring .ring-more");
  assert.equal((await extra.locator(".ring-disc").textContent()).trim(), "+3");
  assert.equal(await extra.getAttribute("aria-label"), "3 more hazards here");
  await extra.click();
  await page.waitForSelector("#marker-ring-more:not([hidden])");
  const rows = page.locator("#marker-ring-more .ring-row");
  assert.equal(await rows.count(), 3);
  const all = [...await ringKeys(), ...await rows.evaluateAll((list) => list.map((row) => row.dataset.marker))];
  assert.deepEqual([...all].sort(), CROWD.map(hazardKey).sort());
  await save("e-more-list");
  const key = await rows.nth(1).getAttribute("data-marker");
  await rows.nth(1).click();
  await page.waitForFunction((id) => window.__maats.bus.latest("hazard:select")?.id === id, key.slice("hazard|".length));
  await waitRing(false);
  await closePanels();
  nothingLeftThisPc();
});

test("f: the keyboard: Tab from the map to a group, Enter opens, arrows go round, Enter picks; Esc closes the ring before the card", async () => {
  await page.mouse.move(10, 450);
  await page.waitForFunction(() => document.querySelectorAll("#marker-group-keys .marker-group-key").length >= 3);
  const stops = await page.locator("#marker-group-keys .marker-group-key").evaluateAll((all) => all.map((stop) => ({
    group: stop.dataset.group, label: stop.getAttribute("aria-label"), popup: stop.getAttribute("aria-haspopup"),
  })));
  // One stop for each group in view (none for a marker alone), named for a screen reader.
  const crowd = (await groupWith(hazardKey(CROWD[0]))).key;
  assert.deepEqual(stops.map((stop) => stop.group).sort(), [hazardKey(QUAKE), crowd, `sinking|${SINKING.id}`].sort());
  assert.ok(stops.every((stop) => /^\d+ [a-z ]+ close together: choose one$/.test(stop.label) && stop.popup === "menu"), JSON.stringify(stops));
  await page.focus("#map canvas.maplibregl-canvas");
  await page.keyboard.press("Tab");
  const first = await page.evaluate(() => document.activeElement?.dataset.group ?? null);
  assert.equal(first, stops[0].group, "Tab from the map does not land on the first group");
  // In reading order: the quake's group (the top row) first, then the sinking ship, then the crowd.
  assert.deepEqual(stops.map((stop) => stop.group), [hazardKey(QUAKE), `sinking|${SINKING.id}`, crowd]);
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.group), `sinking|${SINKING.id}`);
  await page.keyboard.press("Shift+Tab");
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.group), hazardKey(QUAKE));
  await save("f-keyboard-on-a-group", page.locator("#map"));
  await page.keyboard.press("Enter");
  await waitRing(true);
  const keys = await ringKeys();
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.marker), keys[0]);
  await page.keyboard.press("ArrowRight");
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.marker), keys[1]);
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.marker), keys[keys.length - 1], "round from the first to the last");
  // Esc: back to the group's stop.
  await page.keyboard.press("Escape");
  await waitRing(false);
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.group), hazardKey(QUAKE));
  // Enter, Enter: the first is picked, the keyboard back on its group.
  await page.keyboard.press("Enter");
  await waitRing(true);
  await page.keyboard.press("Enter");
  await page.waitForFunction((id) => window.__maats.bus.latest("hazard:select")?.id === id, QUAKE.id);
  await waitRing(false);
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.group), hazardKey(QUAKE));
  await page.waitForFunction((key) => /item open among them/.test(document.querySelector(`#marker-group-keys [data-group="${CSS.escape(key)}"]`)?.getAttribute("aria-label") ?? ""), hazardKey(QUAKE));
  // With the card open and the ring open, Esc closes the ring first, then the card.
  await page.keyboard.press("Enter");
  await waitRing(true);
  await page.keyboard.press("Escape");
  await waitRing(false);
  assert.ok(await page.isVisible("#details"), "Esc closed the card before the ring");
  assert.equal(await page.textContent("#hazard-title"), QUAKE.title);
  await closePanels();
  nothingLeftThisPc();
});

test("g: zooming in splits the groups when the map comes to rest, never while it moves", async () => {
  await page.mouse.move(10, 450);
  await goTo(page, PLACE[0], PLACE[1], ZOOM);
  const before = await groups();
  await page.evaluate((zoom) => { window.__maats.map.easeTo({ zoom, duration: 1600 }); }, ZOOM + 2.2);
  await sleep(700);
  assert.ok(await page.evaluate(() => window.__maats.map.isMoving()));
  assert.deepEqual(await page.evaluate(() => window.__maats.markerGroups.groups().map((group) => group.keys)),
    before.map((group) => group.keys), "the groups changed while the map moved");
  await mapSettled(page);
  await until(async () => (await groups()).filter((group) => group.keys.some((key) => [hazardKey(QUAKE), hazardKey(FLOOD),
    newsKey(PORT_NEWS[0])].includes(key))).length === 3, "the quake's group did not split");
  // The earthquake and the news of it still share their spot.
  assert.deepEqual((await groupWith(hazardKey(QUAKE))).keys, [hazardKey(QUAKE), newsKey(QUAKE_NEWS)]);
  await save("g-zoomed-in-split", page.locator("#map"));
  // Further in still, the flood is picked with a click on its own symbol, as ever.
  const flood = await groupWith(hazardKey(FLOOD));
  await page.mouse.click(flood.x, flood.y);
  await page.waitForFunction((title) => document.getElementById("hazard-title")?.textContent === title, FLOOD.title);
  await closePanels();
  await goTo(page, PLACE[0], PLACE[1], ZOOM);
  nothingLeftThisPc();
});

test("h: on the globe a group facing the viewer is drawn and has a stop; behind the ball, nothing", async () => {
  await page.mouse.move(10, 450);
  await page.keyboard.press("g");
  await page.waitForFunction(() => window.__maats.globe().projection === "globe");
  await goTo(page, PLACE[0], PLACE[1], 4);
  await goTo(page, PLACE[0], PLACE[1], ZOOM);
  await until(async () => (await groupWith(hazardKey(QUAKE)))?.count === 5, "no group on the globe");
  await page.waitForFunction((key) => !!document.querySelector(`#marker-group-keys [data-group="${CSS.escape(key)}"]`), hazardKey(QUAKE));
  await save("h-globe-group", page.locator("#map"));
  // The ball turning to its other side, slowly and at one zoom (a zoom would gather the news circles anew, and
  // the groups with them): the groups stay those of the last rest until it rests again, so the quake's group is
  // still held when its spot has gone behind the ball. Drawn there, it must not be picked.
  await goTo(page, PLACE[0], PLACE[1], 2.5);
  await until(async () => (await groupWith(hazardKey(QUAKE)))?.keys.length > 1, "no group on the globe at zoom 2.5");
  await page.evaluate(([lon, lat]) => { window.__maats.map.easeTo({ center: [lon, lat], duration: 4000 }); },
    [PLACE[0] + 180, -PLACE[1]]);
  await page.waitForFunction(([lon, lat]) => !window.__maats.nearSide(lon, lat), [QUAKE.lon, QUAKE.lat], { timeout: 10000 });
  const behind = await page.evaluate((key) => {
    const m = window.__maats;
    const group = m.markerGroups.groups().find((one) => one.keys.includes(key));
    const corner = m.map.getContainer().getBoundingClientRect();
    const hit = group && m.fleet.overlay.pickObject({ x: group.x - corner.left, y: group.y - corner.top, radius: 4,
      layerIds: ["marker-group-halo", "marker-group-badge"] });
    return { moving: m.map.isMoving(), held: !!group && group.keys.length > 1, picked: hit?.object?.key ?? null,
      stops: document.querySelectorAll("#marker-group-keys .marker-group-key").length };
  }, hazardKey(QUAKE));
  assert.ok(behind.moving && behind.held, `the check came too late: ${JSON.stringify(behind)}`);
  assert.equal(behind.picked, null, "a group behind the ball was picked");
  assert.equal(behind.stops, 0, "a stop stayed while the ball turned");
  await mapSettled(page);
  // At rest on the other side: no group of the far side, and no stop.
  await until(async () => !(await groupWith(hazardKey(QUAKE))), "a group behind the ball stayed after the rest");
  assert.equal(await page.evaluate(() => document.querySelectorAll("#marker-group-keys .marker-group-key").length), 0);
  await page.keyboard.press("g");
  await page.waitForFunction(() => window.__maats.globe().projection !== "globe");
  await goTo(page, PLACE[0], PLACE[1], ZOOM);
  nothingLeftThisPc();
});

test("i: beside a camera group: one ring at a time, and a camera over the marker wins the pointer", async () => {
  await page.mouse.move(10, 450);
  const near = (n, dx, dy) => news(n, "alert", 3, `Made-up alert number ${n}`, ["security"], "security", dx, dy, { zoom: 9 });
  const here = [hazard("near-1", "volcano", 3, "Made-up volcano erupts", 300, 300, { zoom: 9 }), hazard("near-2", "earthquake", 2, "Made-up earthquake", 303, 302, { zoom: 9 })];
  const said = [near(0xb1, 304, 296)];
  stub.cameras = [camera(1, 360, 300, "Made-up harbour camera"), camera(2, 363, 302, "Made-up quay camera"),
    camera(3, 300, 300, "Made-up camera on the volcano")];
  await layer("cameras", true);
  await withItems([...ALL_HAZARDS, ...here], [...ALL_NEWS, ...said], 9);
  await goTo(page, PLACE[0], PLACE[1], 9);
  await page.waitForFunction(() => window.__maats.cameras.list().length === 3, null, { timeout: 15000 });
  await until(async () => (await groupWith(hazardKey(here[0])))?.count === 3, "the volcano's group did not form");
  // A camera over the group's marker: the pointer on the camera gets the camera (its card), not the ring.
  // (A little off the middle: the lens of a camera glyph is a hole.)
  const volcano = await groupWith(hazardKey(here[0]));
  await page.mouse.move(volcano.x - 40, volcano.y - 40);
  await page.mouse.move(volcano.x + 4, volcano.y + 1, { steps: 4 });
  await page.waitForFunction(() => document.querySelector("#hover-card .card-name")?.textContent === "Made-up camera on the volcano");
  await sleep(300);
  assert.equal(await ringOpen(), false);
  // The camera moved away: the ring of the group opens; then the cameras' ring closes it.
  stub.cameras = stub.cameras.slice(0, 2);
  await goTo(page, PLACE[0] + 1, PLACE[1], 9);
  await goTo(page, PLACE[0], PLACE[1], 9);
  await page.waitForFunction(() => window.__maats.cameras.list().length === 2, null, { timeout: 15000 });
  await page.mouse.move(10, 450);
  await page.mouse.click((await groupWith(hazardKey(here[0]))).x, (await groupWith(hazardKey(here[0]))).y);
  await waitRing(true);
  const cameraGroup = (await page.evaluate(() => window.__maats.cameras.groups())).find((group) => group.ids.includes("c:fi:1"));
  await page.mouse.click(cameraGroup.x, cameraGroup.y);
  await page.waitForFunction(() => !document.getElementById("camera-ring").hidden);
  await waitRing(false);
  assert.equal(await page.evaluate(() => window.__maats.bus.latest("marker:group")), null);
  await save("i-camera-ring-beside");
  // And back: the marker ring closes the cameras'.
  await page.mouse.click((await groupWith(hazardKey(here[0]))).x, (await groupWith(hazardKey(here[0]))).y);
  await waitRing(true);
  await page.waitForFunction(() => document.getElementById("camera-ring").hidden);
  await closeRing();
  await page.mouse.move(10, 450);
  await layer("cameras", false);
  await withItems(ALL_HAZARDS, ALL_NEWS);
  nothingLeftThisPc();
});

test("j: 600 hazards and 200 news, many on one spot: the groups are quick and cost no frames", async () => {
  await page.mouse.move(10, 450);
  const hazards = [], items = [];
  for (let i = 0; i < 600; i++) {
    const stacked = i % 4 === 0;
    hazards.push(hazard(`many-${i}`, KINDS[i % 5], 1 + (i % 3), `Made-up hazard ${i + 1}`,
      stacked ? 40 : ((i * 389) % 1300) - 650, stacked ? 40 : ((i * 211) % 760) - 380, { age: (i % 48) + 1 }));
  }
  for (let i = 0; i < 200; i++) {
    const stacked = i % 3 === 0;
    items.push(news(0x1000 + i, "press", 1 + (i % 3), `Made-up headline ${i + 1}`, ["port"], "port",
      stacked ? 42 : ((i * 167) % 1300) - 650, stacked ? 41 : ((i * 97) % 760) - 380, { age: (i % 24) + 1 }));
  }
  await withItems(hazards, items);
  await until(async () => (await groups()).some((group) => group.count >= 150), "the crowd on one spot is no group");
  const grouping = await page.evaluate(() => window.__maats.markerGroups.groupingMs());
  assert.ok(grouping < 30, `gathering took ${grouping.toFixed(1)} ms`);
  await sleep(500);
  const withGroups = await frameTimes(page, 4);
  await page.evaluate(() => { window.__maats.map.panBy([300, 120], { duration: 3000 }); });
  const moving = await frameTimes(page, 2.5);
  await mapSettled(page);
  await layer("hazards", false);
  await layer("news", false);
  await sleep(500);
  const without = await frameTimes(page, 4);
  // The globe turned by small jumps, as Spin and the camera following a ship turn it: each jump is a whole
  // move of its own, and the groups must not be worked out again at every one.
  const turn = (on) => page.evaluate((on) => {
    clearInterval(window.__turning);
    if (on) {
      window.__turning = setInterval(() => {
        const { map } = window.__maats;
        map.jumpTo({ center: [map.getCenter().lng + 0.05, map.getCenter().lat] });
      }, 33);
    }
  }, on);
  await page.keyboard.press("g");
  await page.waitForFunction(() => window.__maats.globe().projection === "globe");
  await goTo(page, PLACE[0], PLACE[1], 4);
  await turn(true);
  const globeWithout = await frameTimes(page, 3);
  await turn(false);
  await layer("hazards", true);
  await layer("news", true);
  await page.waitForFunction(() => window.__maats.hazards.hazards().length === 600 && window.__maats.news.pins().length === 200,
    null, { timeout: 15000 });
  await goTo(page, PLACE[0], PLACE[1], 4);
  await until(async () => (await groups()).some((group) => group.count >= 150), "the crowd on one spot is no group on the globe");
  const before = await page.evaluate(() => window.__maats.markerGroups.groupingCount());
  await turn(true);
  const globeWith = await frameTimes(page, 3);
  await turn(false);
  const regrouped = await page.evaluate(() => window.__maats.markerGroups.groupingCount()) - before;
  const line = (name, f) => `${name}: median ${f.median.toFixed(1)} ms, 99th percentile ${f.p99.toFixed(1)} ms over ${f.frames} frames`;
  console.log(`600 made-up hazards and 200 news, 1600 by 900: gathered in ${grouping.toFixed(1)} ms`);
  console.log(line("  Hazards and News off", without));
  console.log(line("  with the groups, at rest", withGroups));
  console.log(line("  with the groups, the map moving", moving));
  console.log(line("  on the globe turned by small jumps, Hazards and News off", globeWithout));
  console.log(line(`  on the globe turned by small jumps, with the groups (gathered ${regrouped} times in 3 s)`, globeWith));
  assert.ok(withGroups.median <= without.median + 2, `the groups cost frames at rest: ${withGroups.median.toFixed(1)} ms`);
  assert.ok(moving.median <= without.median + 2, `the groups cost frames while the map moves: ${moving.median.toFixed(1)} ms`);
  assert.ok(globeWith.median <= globeWithout.median + 2, `the groups cost frames while the globe turns: ${globeWith.median.toFixed(1)} ms`);
  // About once a second while it keeps turning, never at every jump (some 90 in 3 s).
  assert.ok(regrouped >= 1 && regrouped <= 6, `the groups were gathered ${regrouped} times in 3 s of turning`);
  await mapSettled(page);
  await page.keyboard.press("g");
  await page.waitForFunction(() => window.__maats.globe().projection !== "globe");
  await withItems(ALL_HAZARDS, ALL_NEWS);
  nothingLeftThisPc();
});

test("z: no page errors, no page-policy violation, nothing left this PC", async () => {
  assert.deepEqual(errors, []);
  assert.deepEqual(await page.evaluate(() => window.__policy), []);
  nothingLeftThisPc();
});
