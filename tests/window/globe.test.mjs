// The globe in the window (docs/ARCHITECTURE.md, "Globe"): the real page in
// headless Edge against the real engine with --source fake, in a scratch data
// folder of its own: a COPY of the test pack's fonts, symbols and small street
// map (world-z5), and the made-up terrain pack of tests/helpers/tinypacks.py,
// so that all five looks can be drawn. Nothing is written to tests/data, and
// the folder is deleted at the end.
//
// Staged inside the test, each marked where it is used: POST /api/open is
// answered (204) so that no browser tab opens, and one ship's destination is
// put on the map through the bus (as the details panel would) for the line
// that runs behind the ball.
//
//   cd window && npm run test:window
//
// Screenshots go to tests/artifacts/globe/.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  freePort, frameTimes, goTo, launchBrowser, mapSettled, openPage, PYTHON, ROOT, shot, sleep, startTestEngine,
  stopEngine, TEST_HOME,
} from "./harness.mjs";

const FOLDER = "globe";
const VIEWPORT = { width: 1366, height: 768 };
const LOOKS = ["ops", "dark", "light", "neon", "terrain"];
/** The air at zoom 0 and the space round the ball, by look (globelogic.ts AIR, styles.css). */
const AIR = { ops: 0.45, dark: 0.4, light: 0.7, neon: 0.75, terrain: 0.6 };
const SPACE = { ops: "rgb(2, 5, 10)", dark: "rgb(8, 9, 11)", light: "rgb(12, 21, 36)", neon: "rgb(22, 8, 34)",
  terrain: "rgb(11, 21, 32)" };
const MOUNTAIN = [8, 46];

let port, home, engine, browser, page, external, errors;

async function prepare(p) {
  // Staged: the engine would open a tab in the PC's browser.
  await p.route((url) => url.pathname === "/api/open", (route) => route.fulfill({ status: 204 }));
  await p.addInitScript(() => {
    window.__policy = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      window.__policy.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
  });
}

// ---------------------------------------------------------------- helpers

const text = async (selector) => ((await page.textContent(selector)) ?? "").replace(/\s+/g, " ").trim();
const attr = (selector, name) => page.getAttribute(selector, name);
const probe = () => page.evaluate(() => window.__maats.globe());
const engineState = () => page.evaluate(async () => (await (await fetch("/api/state")).json()));
const look = () => page.evaluate(() => window.__maats.bus.latest("map:look"));
const drawnWx = () => page.evaluate(() => window.__maats.wxmaps());
const wx = () => page.evaluate(() => window.__maats.bus.latest("wxmaps"));
const counts = () => page.evaluate(() => window.__maats.bus.latest("fleet:counts"));

async function until(happened, complaint, ms = 20000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, typeof complaint === "function" ? await complaint() : complaint);
    await sleep(50);
  }
}

/** The pointer off the map (on the left toolbar's empty foot), so that no card or ring is in a picture. */
const pointerAway = () => page.mouse.move(30, 690);

async function globe(on) {
  if ((await attr("#globe-toggle", "aria-pressed")) !== String(on)) await page.click("#globe-toggle");
  await until(async () => (await probe()).projection === (on ? "globe" : "mercator"),
    async () => `the map is drawn ${JSON.stringify(await probe())}`);
  await pointerAway();
  await mapSettled(page);
}

async function layer(key, on) {
  const id = { s: "ships", p: "planes", n: "news", r: "races", c: "cameras" }[key];
  if ((await engineState()).layers[id] === on) return;
  await pointerAway();
  await page.keyboard.press(key);
  await until(async () => (await engineState()).layers[id] === on, `${id} did not go ${on ? "on" : "off"}`);
}

async function chooseLook(id) {
  await page.click(`#toolbar-right button[data-style="${id}"]`);
  await until(async () => (await look())?.style === id, async () => `the map draws ${JSON.stringify(await look())}`);
  await pointerAway();
  await mapSettled(page);
}

const SWITCH = (layer) => `#toolbar-right button[data-wxmap="${layer}"]`;
async function wxOn(layer) {
  if ((await attr(SWITCH(layer), "aria-pressed")) !== "true") await page.click(SWITCH(layer));
  await until(async () => ((now) => now?.layer === layer && now.loaded)(await drawnWx()),
    async () => `the ${layer} map is not drawn: ${JSON.stringify(await drawnWx())}`);
  await pointerAway();
  await mapSettled(page);
}
async function wxOff() {
  for (const layer of ["temperature", "rain"]) {
    if ((await attr(SWITCH(layer), "aria-pressed")) === "true") await page.click(SWITCH(layer));
  }
  await until(async () => (await drawnWx()) === null, "a weather map is still drawn");
}

/** The colours of a PNG (a picture of #map) at points in the map's own pixels. */
function coloursAt(png, points) {
  return page.evaluate(async ([base64, points]) => {
    const image = new Image();
    image.src = `data:image/png;base64,${base64}`;
    await image.decode();
    const canvas = new OffscreenCanvas(image.width, image.height);
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    const data = context.getImageData(0, 0, image.width, image.height).data;
    return points.map(([x, y]) => {
      const at = (Math.round(y) * image.width + Math.round(x)) * 4;
      return [data[at], data[at + 1], data[at + 2]];
    });
  }, [png.toString("base64"), points]);
}
const apart = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);

/** Where points are drawn by the map, in the map's own pixels; null for one off the window or behind the ball. */
const projected = (points) => page.evaluate((points) => {
  const { map, nearSide } = window.__maats;
  const width = map.getCanvas().clientWidth, height = map.getCanvas().clientHeight;
  return points.map(([lon, lat]) => {
    if (!nearSide(lon, lat)) return null;
    const at = map.project([lon, lat]);
    return at.x >= 2 && at.y >= 2 && at.x <= width - 3 && at.y <= height - 3 ? [at.x, at.y] : null;
  });
}, points);

/**
 * deck.gl's drawing against the map's: every ship and plane that stands alone
 * on the side of the ball facing the viewer is picked (deck.gl reads back what
 * it drew) at the spot map.project gives for it, within 3 pixels; and none
 * behind the ball is picked where map.project puts it.
 */
const fleetAlignment = () => page.evaluate(() => {
  const { map, fleet } = window.__maats;
  const width = map.getCanvas().clientWidth, height = map.getCanvas().clientHeight;
  // Within a degree and a half of the edge of the ball (under a pixel there) deck.gl's own test and the
  // near-side rule may part by a hair: only what is clearly in front or clearly behind is judged.
  const h = window.__maats.globe().horizon;
  const edge = Math.acos(Math.max(-1, h.cos)), margin = 1.5 * Math.PI / 180;
  const along = (lon, lat) => {
    const r = Math.PI / 180, c = Math.cos(lat * r);
    return Math.sin(lon * r) * c * h.x + Math.sin(lat * r) * h.y + Math.cos(lon * r) * c * h.z;
  };
  // The dots face the viewer (billboard), so they keep their size out to the edge of the ball and are
  // judged all the way to it; those within 15 degrees of the edge are all checked (`outer`).
  const nearSide = (lon, lat) => h.cos < -1 || along(lon, lat) >= Math.cos(Math.max(0, edge - margin));
  const behind = (lon, lat) => h.cos >= -1 && along(lon, lat) <= Math.cos(edge + margin);
  const outerBand = (lon, lat) => h.cos >= -1 && along(lon, lat) < Math.cos(Math.max(0, edge - 15 * Math.PI / 180));
  const near = [], far = [], band = [];
  for (const store of [fleet.ships, fleet.planes]) {
    for (let slot = 0; slot < store.shown; slot++) {
      const lon = store.cols.pos[2 * slot], lat = store.cols.pos[2 * slot + 1];
      const at = map.project([lon, lat]);
      if (at.x < 12 || at.y < 12 || at.x > width - 12 || at.y > height - 12) continue;
      // (One whose last report is old fades out, and a faint one is not picked: only those drawn in full count.)
      const faint = store.cols.colour[4 * slot + 3] < 200;
      const one = { id: store.idAt(slot), x: at.x, y: at.y, lon, lat, faint };
      if (nearSide(lon, lat)) near.push(one);
      else if (behind(lon, lat)) far.push(one);
      else band.push(one);
    }
  }
  const drawn = near.concat(band);
  const lone = near.filter((one) => !one.faint
    && drawn.every((other) => other === one || Math.hypot(other.x - one.x, other.y - one.y) > 9));
  const pick = (x, y, radius) => {
    const info = fleet.overlay.pickObject({ x, y, radius, layerIds: fleet.fleetLayerIds });
    return info ? fleet.idOf(info) : null;
  };
  const step = Math.max(1, Math.floor(lone.length / 40));
  const misses = [];
  let checked = 0, outer = 0;
  for (let k = 0; k < lone.length; k++) {
    const one = lone[k];
    const nearEdge = outerBand(one.lon, one.lat);
    if (k % step !== 0 && !nearEdge) continue;
    checked++;
    if (nearEdge) outer++;
    const got = pick(one.x, one.y, 3);
    if (got !== one.id) misses.push({ ...one, got, nearEdge, centre: map.getCenter().toArray(), zoom: map.getZoom() });
  }
  let farChecked = 0;
  const farPicked = [];
  for (const one of far.slice(0, 200)) {
    farChecked++;
    if (pick(one.x, one.y, 1) === one.id) farPicked.push(one);
  }
  return { near: near.length, lone: lone.length, checked, outer, misses, farChecked, farPicked,
    viewport: window.__maats.globe().viewport, zoom: map.getZoom() };
});

/** The same for the news circles, race markers and camera markers: each lone one picked where map.project puts it. */
const underlayAlignment = (kind) => page.evaluate((kind) => {
  const m = window.__maats;
  const corner = m.map.getContainer().getBoundingClientRect();
  const width = m.map.getCanvas().clientWidth, height = m.map.getCanvas().clientHeight;
  const spec = {
    // (A circle gathered into a group of hazards and news is drawn by the group's marker: only those alone are judged here.)
    news: { spots: () => m.news.spots().filter((spot) => spot.group === null), ids: ["news-dots", "news-halo"],
      matches: (spot, object) => object?.id === spot.id },
    races: { spots: () => m.races.spots(), ids: ["races-halo", "races-flags"], matches: (spot, object) => object?.key === spot.key },
    cameras: { spots: () => m.cameras.groups(), ids: ["cameras", "camera-group-badge"],
      matches: (spot, object) => object !== null && spot.ids.includes(object[0]) },
  }[kind];
  // (As for the fleet: only what is clearly in front of the edge of the ball, or clearly behind it, is judged.)
  const h = m.globe().horizon;
  const edge = Math.acos(Math.max(-1, h.cos)), margin = 1.5 * Math.PI / 180;
  const along = (lon, lat) => {
    const r = Math.PI / 180, c = Math.cos(lat * r);
    return Math.sin(lon * r) * c * h.x + Math.sin(lat * r) * h.y + Math.cos(lon * r) * c * h.z;
  };
  const side = (lon, lat) => (h.cos < -1 || along(lon, lat) >= Math.cos(Math.max(0, edge - margin)) ? "near"
    : along(lon, lat) <= Math.cos(edge + margin) ? "far" : "edge");
  const all = spec.spots().map((spot) => ({ spot, x: spot.x - corner.left - window.scrollX, y: spot.y - corner.top - window.scrollY,
    side: side(spot.lon, spot.lat) }))
    .filter((one) => one.x > 12 && one.y > 12 && one.x < width - 12 && one.y < height - 12);
  const near = all.filter((one) => one.side === "near");
  const drawn = all.filter((one) => one.side !== "far");
  const lone = near.filter((one) => drawn.every((other) => other === one || Math.hypot(other.x - one.x, other.y - one.y) > 24));
  const pick = (x, y, radius) => m.fleet.overlay.pickObject({ x, y, radius, layerIds: spec.ids })?.object ?? null;
  const misses = lone.filter((one) => !spec.matches(one.spot, pick(one.x, one.y, 2))).map((one) => [one.spot.lon, one.spot.lat, one.x, one.y]);
  const far = all.filter((one) => one.side === "far");
  const farPicked = far.filter((one) => spec.matches(one.spot, pick(one.x, one.y, 1))).length;
  return { spots: all.length, near: near.length, lone: lone.length, misses, far: far.length, farPicked };
}, kind);

/** Where the changes between two pictures of #map lie inside a box round (x, y): their middle and how many. */
const changedMiddle = (withIt, without, x, y, half) => page.evaluate(async ([a, b, x, y, half]) => {
  const read = async (base64) => {
    const image = new Image();
    image.src = `data:image/png;base64,${base64}`;
    await image.decode();
    const canvas = new OffscreenCanvas(image.width, image.height);
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    return { data: context.getImageData(0, 0, image.width, image.height).data, width: image.width };
  };
  const one = await read(a), two = await read(b);
  let n = 0, sx = 0, sy = 0;
  for (let py = Math.round(y - half); py <= Math.round(y + half); py++) {
    for (let px = Math.round(x - half); px <= Math.round(x + half); px++) {
      const at = (py * one.width + px) * 4;
      const d = Math.abs(one.data[at] - two.data[at]) + Math.abs(one.data[at + 1] - two.data[at + 1])
        + Math.abs(one.data[at + 2] - two.data[at + 2]);
      if (d > 60) { n++; sx += px; sy += py; }
    }
  }
  return n ? { n, x: sx / n, y: sy / n } : { n: 0, x: NaN, y: NaN };
}, [withIt.toString("base64"), without.toString("base64"), x, y, half]);

/**
 * The middle of a ring of `radius` pixels in `colour` in a picture of #map,
 * looked for within `reach` pixels of (x, y): the point round which most
 * pixels of that colour lie at that distance, out of 72 looked at (a trail of
 * the same colour through the ring crosses it twice only; the ring itself is
 * all the way round).
 */
const ringMiddle = (picture, x, y, radius, reach, colour) => page.evaluate(async ([a, x, y, radius, reach, colour]) => {
  const image = new Image();
  image.src = `data:image/png;base64,${a}`;
  await image.decode();
  const canvas = new OffscreenCanvas(image.width, image.height);
  const context = canvas.getContext("2d");
  context.drawImage(image, 0, 0);
  const data = context.getImageData(0, 0, image.width, image.height).data;
  const inColour = (px, py) => {
    const at = (py * image.width + px) * 4;
    return Math.abs(data[at] - colour[0]) + Math.abs(data[at + 1] - colour[1]) + Math.abs(data[at + 2] - colour[2]) < 90;
  };
  let best = { n: -1, x: NaN, y: NaN };
  for (let cy = Math.round(y - reach); cy <= Math.round(y + reach); cy++) {
    for (let cx = Math.round(x - reach); cx <= Math.round(x + reach); cx++) {
      let n = 0;
      for (let k = 0; k < 72; k++) {
        const angle = (k / 72) * 2 * Math.PI;
        const hit = [radius - 1, radius, radius + 1].some((r) =>
          inColour(Math.round(cx + r * Math.cos(angle)), Math.round(cy + r * Math.sin(angle))));
        if (hit) n++;
      }
      if (n > best.n) best = { n, x: cx, y: cy };
    }
  }
  return best;
}, [picture.toString("base64"), x, y, radius, reach, colour]);

// ---------------------------------------------------------------- the tests

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  home = mkdtempSync(join(tmpdir(), "maats-globe-"));
  mkdirSync(join(home, "packs"));
  cpSync(join(TEST_HOME, "packs", "assets"), join(home, "packs", "assets"), { recursive: true });
  copyFileSync(join(TEST_HOME, "packs", "world-z5.pmtiles"), join(home, "packs", "world-z5.pmtiles"));
  const made = spawnSync(PYTHON, [join(ROOT, "tests", "helpers", "tinypacks.py"), join(home, "packs"),
    "terrain-z7:terrain:7"], { encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  port = await freePort();
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  ({ page, external, errors } = await openPage(browser, port, VIEWPORT, prepare));
  await goTo(page, 10, 30, 1.6);
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  if (home) rmSync(home, { recursive: true, force: true });
});

test("a: the Globe button stands under the map styles, key G, off; the flat map is drawn; the toolbar fits", async () => {
  assert.equal(await text("#globe-toggle .tool-label"), "Globe");
  assert.equal(await attr("#globe-toggle", "aria-pressed"), "false");
  assert.equal(await attr("#globe-toggle", "data-keys"), "G");
  assert.equal(await attr("#globe-toggle", "aria-keyshortcuts"), "G");
  assert.match(await attr("#globe-toggle", "data-tip"), /^Globe: show the earth as a ball/);
  assert.equal((await engineState()).settings.projection, "mercator");
  const now = await probe();
  assert.equal(now.projection, "mercator");
  assert.equal(now.viewport, "_WebMercatorViewport");
  assert.equal(await attr("#map", "data-projection"), "mercator");
  for (const [width, height] of [[1366, 768], [1000, 560]]) {
    await page.setViewportSize({ width, height });
    await sleep(300);
    const facts = await page.evaluate(() => {
      const bar = document.getElementById("toolbar-right");
      const box = (node) => node.getBoundingClientRect();
      const looks = [...bar.querySelectorAll("button[data-style]")].filter((one) => !one.hidden);
      const globe = document.getElementById("globe-toggle");
      return {
        fits: bar.scrollHeight <= bar.clientHeight, looks: looks.length,
        underLooks: box(globe).top >= box(looks[looks.length - 1]).bottom - 0.5,
        aboveMaps: box(globe).bottom <= box(document.getElementById("maps-open")).top + 0.5,
        gearSeen: box(document.getElementById("settings-open")).bottom <= box(bar).bottom + 0.5,
      };
    });
    assert.deepEqual(facts, { fits: true, looks: 5, underLooks: true, aboveMaps: true, gearSeen: true },
      `at ${width} x ${height}`);
    await shot(page, FOLDER, `a-toolbar-${width}x${height}`, page.locator("#toolbar-right"));
  }
  await page.setViewportSize(VIEWPORT);
  await sleep(300);
});

test("b: G and the button switch to the ball and back; the choice is saved and kept over a reload", async () => {
  await pointerAway();
  await page.keyboard.press("g");
  await until(async () => (await probe()).projection === "globe", "G did not make the map a ball");
  assert.equal(await attr("#globe-toggle", "aria-pressed"), "true");
  await until(async () => (await engineState()).settings.projection === "globe", "the globe was not saved");
  await mapSettled(page);
  const ball = await probe();
  assert.equal(ball.viewport, "GlobeViewport", "deck.gl does not draw on the ball");
  assert.ok(ball.horizon.cos > 0 && ball.horizon.cos < 1);
  assert.equal(await attr("#map", "data-projection"), "globe");
  assert.equal(await attr("#map", "data-look"), "ops");
  const sky = await page.evaluate(() => window.__maats.map.getSky());
  assert.deepEqual(sky["atmosphere-blend"].slice(3), [0, AIR.ops, 3, Math.round(AIR.ops * 0.7 * 1000) / 1000, 6, 0]);
  await shot(page, FOLDER, "b-ball", page.locator("#map"));
  // The view stays where it was.
  const centre = await page.evaluate(() => window.__maats.map.getCenter().toArray());
  assert.ok(Math.abs(centre[0] - 10) < 0.01 && Math.abs(centre[1] - 30) < 0.01, `${centre}`);
  // Kept over a reload.
  await page.reload();
  await page.evaluate(() => window.__maats.ready);
  await until(async () => (await probe()).projection === "globe", "the globe was not kept over a reload");
  assert.equal(await attr("#globe-toggle", "aria-pressed"), "true");
  // The button, and G again.
  await page.click("#globe-toggle");
  await until(async () => (await probe()).projection === "mercator", "the button did not bring the flat map back");
  await until(async () => (await engineState()).settings.projection === "mercator", "the flat map was not saved");
  assert.equal(await attr("#globe-toggle", "aria-pressed"), "false");
  await pointerAway();
  await page.keyboard.press("g");
  await until(async () => (await probe()).projection === "globe", "G did not make the map a ball again");
  await goTo(page, 10, 30, 1.6);
});

test("c: every ship and plane is drawn where the map puts it on the ball, the date line and the poles included", async () => {
  await layer("s", true);
  await layer("p", true);
  await until(async () => ((await counts())?.planes ?? 0) > 1000, "the made-up fleet did not come");
  await globe(true);
  const views = [[10, 30, 1.6], [180, 10, 2.5], [-170, 55, 3.5], [0, 75, 2.2], [140, -35, 4], [-74, 40.6, 6], [5, 52, 9]];
  for (const [lon, lat, zoom] of views) {
    await goTo(page, lon, lat, zoom);
    const facts = await fleetAlignment();
    console.log(`fleet at ${lon},${lat} z${zoom}: ${facts.viewport}, ${facts.near} on the near side, ${facts.checked} checked `
      + `(${facts.outer} within 15 degrees of the edge of the ball), ${facts.misses.length} missed; `
      + `${facts.farChecked} behind the ball checked, ${facts.farPicked.length} picked`);
    assert.equal(facts.viewport, zoom > 12 ? "_WebMercatorViewport" : "GlobeViewport");
    // The whole ball in sight: the dots near its edge are there and found too (they face the viewer).
    if (zoom < 2) assert.ok(facts.outer >= 3, `at ${lon},${lat} z${zoom}: only ${facts.outer} checked near the edge`);
    assert.ok(facts.checked >= Math.min(5, facts.lone), `at ${lon},${lat}: ${facts.checked} checked`);
    assert.ok(facts.checked > 0, `at ${lon},${lat} z${zoom} nothing stood alone to check`);
    assert.deepEqual(facts.misses, [], `at ${lon},${lat} z${zoom} not drawn where the map puts them`);
    assert.deepEqual(facts.farPicked, [], `at ${lon},${lat} z${zoom} drawn through the ball`);
    await shot(page, FOLDER, `c-fleet-${lon}_${lat}_z${zoom}`, page.locator("#map"));
  }
  // Labels on the ball (from zoom 9): there are some, and they belong to things in sight.
  const labels = await page.evaluate(() => window.__maats.fleet.labels.length);
  assert.ok(labels > 0, "no name label on the ball at zoom 9");
});

test("d: news circles, race markers and cameras are drawn where the map puts them on the ball", async () => {
  await layer("n", true);
  await layer("r", true);
  await until(async () => (await page.evaluate(() => window.__maats.news.spots().length)) > 0, "no news circle");
  await until(async () => (await page.evaluate(() => window.__maats.races.spots().length)) > 0, "no race marker");
  const seen = { news: 0, races: 0 };
  for (const [lon, lat, zoom] of [[10, 30, 1.6], [180, 10, 1.6], [-100, 30, 1.8], [100, 10, 1.8], [10, 45, 3.2]]) {
    await goTo(page, lon, lat, zoom);
    await sleep(600);
    for (const kind of ["news", "races"]) {
      const facts = await underlayAlignment(kind);
      seen[kind] += facts.lone;
      assert.deepEqual(facts.misses, [], `${kind} at ${lon},${lat}: not drawn where the map puts them`);
      assert.equal(facts.farPicked, 0, `${kind} at ${lon},${lat}: drawn through the ball`);
    }
    await shot(page, FOLDER, `d-news-races-${lon}_${lat}`, page.locator("#map"));
  }
  console.log(`news circles checked: ${seen.news}; race markers checked: ${seen.races}`);
  assert.ok(seen.news >= 3 && seen.races >= 3, JSON.stringify(seen));
  await layer("n", false);
  await layer("r", false);
  // The cameras: from zoom 9, at the made-up port cameras of Helsinki.
  await layer("c", true);
  await goTo(page, 24.94, 60.17, 11.5);
  await until(async () => (await page.evaluate(() => window.__maats.cameras.groups().length)) > 0, "no camera on the ball");
  await mapSettled(page);
  const cams = await underlayAlignment("cameras");
  assert.ok(cams.lone > 0, JSON.stringify(cams));
  assert.deepEqual(cams.misses, [], "cameras not drawn where the map puts them");
  await shot(page, FOLDER, "d-cameras-helsinki", page.locator("#map"));
  await layer("c", false);
});

test("e: behind the ball: nothing is counted in view, nothing picked, and a line that runs behind it stops at its edge", async () => {
  await goTo(page, 10, 30, 1.6);
  // MapLibre's own Shift+Up / Shift+Down keys do not tilt the ball (maxPitch 0): the "in view" rule counts on that.
  assert.equal(await page.evaluate(() => window.__maats.map.getMaxPitch()), 0);
  await page.focus("#map .maplibregl-canvas");
  for (let k = 0; k < 6; k++) await page.keyboard.press("Shift+ArrowUp");
  await sleep(400);
  assert.equal(await page.evaluate(() => window.__maats.map.getPitch()), 0, "Shift+Up tilted the ball");
  await page.keyboard.press("Shift+ArrowDown");
  await goTo(page, 10, 30, 1.6);
  await sleep(1200);
  const c = await counts();
  assert.ok(c.shipsInView > 0 && c.shipsInView < c.ships, `ships in view ${c.shipsInView} of ${c.ships}`);
  assert.ok(c.planesInView > 0 && c.planesInView < c.planes, `planes in view ${c.planesInView} of ${c.planes}`);
  // The near-side rule agrees with deck.gl's own: what it calls behind the ball, deck.gl never picks (test c), and
  // what it calls in front MapLibre draws there (the round trip through the window's pixels comes back).
  const roundTrip = await page.evaluate(() => {
    const { map, nearSide } = window.__maats;
    let worst = 0, n = 0;
    for (let lon = -180; lon < 180; lon += 7) {
      for (let lat = -80; lat <= 80; lat += 7) {
        if (!nearSide(lon, lat)) continue;
        const back = map.unproject(map.project([lon, lat]));
        const d = Math.hypot(((back.lng - lon + 540) % 360) - 180, back.lat - lat);
        n++;
        worst = Math.max(worst, d);
      }
    }
    return { n, worst };
  });
  assert.ok(roundTrip.n > 100 && roundTrip.worst < 0.5, JSON.stringify(roundTrip));
  // Staged: a ship's destination far round the ball, put on the map as the details panel does.
  const ship = await page.evaluate(() => {
    const { fleet, nearSide } = window.__maats;
    const ships = fleet.ships;
    for (let slot = 0; slot < ships.shown; slot++) {
      const lon = ships.cols.pos[2 * slot], lat = ships.cols.pos[2 * slot + 1];
      if (nearSide(lon, lat) && lon > -20 && lon < 30 && lat > 30 && lat < 50) return { id: ships.idAt(slot), lon, lat };
    }
    return null;
  });
  assert.ok(ship, "no ship in the Mediterranean");
  await page.evaluate((ship) => window.__maats.bus.emit("place:show", {
    lat: -10, lon: -150, label: "Made-up far port", sure: true, zoom: 3,
    from: { id: ship.id, km: null, hours: null, speed_kn: 12 },
  }), ship);
  await until(async () => (await page.evaluate(() => window.__maats.places.onShow?.landedAt)) != null, "the place was not shown", 8000);
  await layer("p", false);
  await goTo(page, 10, 30, 1.6);
  await sleep(500);
  const line = await page.evaluate(() => window.__maats.places.line.pieces.flat());
  const withLine = await shot(page, FOLDER, "e-line-behind-the-ball", page.locator("#map"));
  await page.evaluate(() => window.__maats.bus.emit("place:show", null));
  await sleep(400);
  const without = await shot(page, FOLDER, "e-line-put-away", page.locator("#map"));
  const where = await page.evaluate((line) => {
    const { map, nearSide } = window.__maats;
    const width = map.getCanvas().clientWidth, height = map.getCanvas().clientHeight;
    return line.map(([lon, lat]) => ({ near: nearSide(lon, lat), at: map.project([lon, lat]) }))
      .filter(({ at }) => at.x > 4 && at.y > 4 && at.x < width - 4 && at.y < height - 4);
  }, line);
  const nearPoints = where.filter((one) => one.near).map((one) => [one.at.x, one.at.y]);
  const farPoints = where.filter((one) => !one.near && nearPoints.every(([x, y]) => Math.hypot(x - one.at.x, y - one.at.y) > 8))
    .map((one) => [one.at.x, one.at.y]);
  assert.ok(nearPoints.length > 3 && farPoints.length > 3, `${nearPoints.length} in front, ${farPoints.length} behind`);
  let nearChanged = 0, farChanged = 0;
  for (const [x, y] of nearPoints) nearChanged += (await changedMiddle(withLine, without, x, y, 2)).n;
  for (const [x, y] of farPoints) farChanged += (await changedMiddle(withLine, without, x, y, 2)).n;
  console.log(`the line to a far port: ${nearChanged} pixels drawn in front of the ball, ${farChanged} where it runs behind`);
  assert.ok(nearChanged > 10, "the line is not drawn in front of the ball");
  assert.ok(farChanged <= 3, `the line is drawn through the ball (${farChanged} pixels)`);
  await layer("p", true);
});

test("f: on the ball, the pointer finds a ship, a click tracks it, a drag lets go, Center brings it back; the place and rings sit right", async () => {
  await goTo(page, 10, 40, 4.5);
  const lone = await page.evaluate(() => {
    const { map, fleet } = window.__maats;
    const w = map.getCanvas().clientWidth, h = map.getCanvas().clientHeight;
    const all = [];
    for (let slot = 0; slot < fleet.ships.shown; slot++) {
      const at = map.project([fleet.ships.cols.pos[2 * slot], fleet.ships.cols.pos[2 * slot + 1]]);
      all.push({ id: fleet.ships.idAt(slot), x: at.x, y: at.y });
    }
    for (let slot = 0; slot < fleet.planes.shown; slot++) {
      const at = map.project([fleet.planes.cols.pos[2 * slot], fleet.planes.cols.pos[2 * slot + 1]]);
      all.push({ id: fleet.planes.idAt(slot), x: at.x, y: at.y });
    }
    const inner = all.filter((one) => one.x > 300 && one.x < w - 300 && one.y > 200 && one.y < h - 200);
    return inner.find((one) => all.every((other) => other === one || Math.hypot(other.x - one.x, other.y - one.y) > 40)) ?? null;
  });
  assert.ok(lone, "no ship or plane stands alone");
  const corner = await page.locator("#map").boundingBox();
  await page.mouse.move(corner.x + lone.x, corner.y + lone.y);
  await until(async () => (await page.evaluate(() => window.__maats.bus.latest("fleet:hover")?.id)) === lone.id,
    "the pointer on the ball does not find the ship");
  await page.waitForSelector("#hover-card", { state: "visible" });
  await shot(page, FOLDER, "f-hover", page.locator("#map"));
  await page.mouse.click(corner.x + lone.x, corner.y + lone.y);
  await until(async () => (await page.evaluate(() => window.__maats.fleet.selectedId)) === lone.id, "the click did not track it");
  assert.equal(await page.evaluate(() => window.__maats.fleet.following), true);
  await pointerAway();
  await sleep(1500);
  const centred = () => page.evaluate((id) => {
    const { map, fleet } = window.__maats;
    const at = map.project(fleet.positionOf(id));
    return Math.hypot(at.x - map.getCanvas().clientWidth / 2, at.y - map.getCanvas().clientHeight / 2);
  }, lone.id);
  assert.ok((await centred()) < 4, `the ball does not follow it: ${await centred()} px off the middle`);
  // The tracking ring sits round it (amber on Operations; 15 pixels across). The details panel is open
  // now, so the map is narrower: its box and the object's place are read afresh.
  const box = await page.locator("#map").boundingBox();
  const ringed = await shot(page, FOLDER, "f-tracking-ring", page.locator("#map"));
  const tracked = await page.evaluate(() => {
    const { map, fleet } = window.__maats;
    const at = map.project(fleet.positionOf(fleet.selectedId));
    return { x: at.x, y: at.y };
  });
  const ring = await ringMiddle(ringed, tracked.x, tracked.y, 15, 8, [255, 184, 77]);
  assert.ok(ring.n >= 54 && Math.hypot(ring.x - tracked.x, ring.y - tracked.y) <= 3,
    `the tracking ring is not round the ship: ${JSON.stringify(ring)} against ${JSON.stringify(tracked)}`);
  // A drag lets go; the button "Center on" shows.
  await page.mouse.move(box.x + 300, box.y + 500);
  await page.mouse.down();
  await page.mouse.move(box.x + 420, box.y + 440, { steps: 10 });
  await sleep(300);
  await page.mouse.up();
  await page.waitForFunction(() => !window.__maats.map.isMoving());
  assert.equal(await page.evaluate(() => window.__maats.fleet.following), false);
  await page.waitForSelector("#map-center", { state: "visible" });
  await shot(page, FOLDER, "f-center-button", page.locator("#map"));
  await page.click("#map-center");
  await until(async () => page.evaluate(() => window.__maats.fleet.following), "Center did not follow it again");
  await pointerAway();
  await sleep(1500);
  assert.ok((await centred()) < 4, `Center did not bring it back: ${await centred()} px off`);
  await page.evaluate(() => window.__maats.bus.emit("fleet:select", null));
  await page.waitForSelector("#details", { state: "hidden" });
  await sleep(300);
  // The place on show: its dot and ring where the map puts it.
  await page.evaluate(() => window.__maats.bus.emit("place:show", { lat: -33.9, lon: 151.2, label: "Made-up place", sure: true, zoom: 4 }));
  await until(async () => (await page.evaluate(() => window.__maats.places.onShow?.landedAt)) != null, "the place was not shown", 8000);
  await goTo(page, 140, -35, 4);
  const at = (await projected([[151.2, -33.9]]))[0];
  assert.ok(at, "the place is not in sight");
  const mapBox = await page.locator("#map").boundingBox();
  const placed = await page.screenshot({ type: "png", clip: mapBox });
  await page.evaluate(() => window.__maats.bus.emit("place:show", null));
  await sleep(400);
  const gone = await page.screenshot({ type: "png", clip: mapBox });
  const dot = await changedMiddle(placed, gone, at[0], at[1], 9);
  assert.ok(dot.n > 10 && Math.hypot(dot.x - at[0], dot.y - at[1]) < 3,
    `the place is not drawn where the map puts it: ${JSON.stringify(dot)} against ${at}`);
});

test("g: the weather maps on the ball: no seam at the date line, one even colour on each pole, colours as on the flat map", async () => {
  await layer("s", false);
  await layer("p", false);
  await chooseLook("ops");
  // The colours on the flat map first, over Europe.
  await globe(false);
  await wxOn("temperature");
  await goTo(page, 10, 50, 3.2);
  // 25 points round the middle of the window (a name may cover a few: the median is compared).
  const centre = await page.evaluate(() => {
    const { map } = window.__maats;
    return [map.getCanvas().clientWidth / 2, map.getCanvas().clientHeight / 2];
  });
  const points = [];
  for (let dx = -60; dx <= 60; dx += 30) for (let dy = -60; dy <= 60; dy += 30) points.push([centre[0] + dx, centre[1] + dy]);
  const flat = await coloursAt(await shot(page, FOLDER, "g-europe-flat-temperature", page.locator("#map")), points);
  const flatTicks = await text("#wxcard-ticks");
  // The flat map draws the forecast's own tiles; the ball the engine's globe tiles, with their polar caps.
  assert.match((await drawnWx()).tiles, /\{y\}\.png$/);
  await globe(true);
  await until(async () => ((now) => now?.tiles.endsWith("{y}.png?globe=1") && now.loaded)(await drawnWx()),
    async () => `the ball does not draw the globe tiles: ${JSON.stringify(await drawnWx())}`);
  await goTo(page, 10, 50, 3.2);
  const round = await coloursAt(await shot(page, FOLDER, "g-europe-globe-temperature", page.locator("#map")), points);
  const differences = flat.map((one, k) => apart(one, round[k])).sort((a, b) => a - b);
  console.log(`Europe, flat against ball: colour differences ${differences.join(", ")}`);
  assert.ok(differences[Math.floor(differences.length / 2)] <= 24, `the colours change on the ball: ${differences}`);
  // Under the names and borders, as on the flat map.
  const order = await page.evaluate(() => {
    const { map } = window.__maats;
    const ids = map.getLayersOrder();
    const at = ids.indexOf("wxmap");
    return { at, namesBelow: ids.slice(0, at).filter((id) => map.getLayer(id).type === "symbol").length };
  });
  assert.ok(order.at > 0 && order.namesBelow === 0, JSON.stringify(order));
  // The legend, the slider and the opacity.
  assert.equal(await text("#wxcard-ticks"), flatTicks);
  assert.ok(await page.isVisible("#wxcard"));
  const first = (await drawnWx()).tiles;
  const steps = (await wx()).steps;
  await page.focus("#wxcard-time");
  for (let k = 0; k < 8; k++) await page.keyboard.press("ArrowRight");
  await until(async () => ((now) => now?.tiles.includes(`/${steps[8].hour}/`) && now.loaded)(await drawnWx()),
    "the +24 h map is not drawn on the ball");
  assert.match(await text("#wxcard-when"), /in 2[345] h$/);
  await page.keyboard.press("Home");
  await until(async () => (await drawnWx())?.tiles === first, "the map did not go back to now");
  await page.$eval("#wxcard-opacity", (input) => { input.value = "30"; input.dispatchEvent(new Event("input", { bubbles: true })); });
  await until(async () => (await drawnWx())?.opacity === 0.3, "the opacity is not honoured on the ball");
  await pointerAway();
  await mapSettled(page);
  await shot(page, FOLDER, "g-europe-globe-opacity-30", page.locator("#map"));
  await page.$eval("#wxcard-opacity", (input) => { input.value = "60"; input.dispatchEvent(new Event("input", { bubbles: true })); });
  await until(async () => (await drawnWx())?.opacity === 0.6, "the opacity did not go back");

  for (const layerName of ["temperature", "rain"]) {
    await wxOn(layerName);
    // The date line: along three latitudes of open Pacific, no step in the colours where 180 meets -180.
    await goTo(page, 180, 25, 2.6);
    const picture = await shot(page, FOLDER, `g-dateline-${layerName}`, page.locator("#map"));
    for (const lat of [5, 30, 45]) {
      const lons = [];
      for (let lon = 176; lon <= 184; lon += 0.1) lons.push([lon > 180 ? lon - 360 : lon, lat]);
      const spots = (await projected(lons)).filter(Boolean);
      assert.ok(spots.length > 60, `the date line at ${lat} is not in sight`);
      const colours = await coloursAt(picture, spots);
      let worst = 0;
      for (let k = 1; k < colours.length; k++) worst = Math.max(worst, apart(colours[k], colours[k - 1]));
      assert.ok(worst <= 40, `${layerName}: a seam at the date line at ${lat} (a step of ${worst})`);
    }
    // The poles: the cap past 85 degrees is one even colour (not a fan of wedges). (The made-up rain is
    // dry on most of each cap, so the rain caps are see-through: tests/engine/test_globe.py.)
    for (const [name, lat, view] of [["arctic", 1, [0, 78, 1.8]], ["antarctic", -1, [30, -75, 1.8]]]) {
      await goTo(page, ...view);
      const picture2 = await shot(page, FOLDER, `g-${name}-${layerName}`, page.locator("#map"));
      const cap = [];
      for (let lon = -180; lon < 180; lon += 15) for (const b of [86, 87.5, 89]) cap.push([lon, lat * b]);
      const spots = (await projected(cap)).filter(Boolean);
      assert.ok(spots.length > 30, `${name}: the cap is not in sight (${spots.length})`);
      const colours = await coloursAt(picture2, spots);
      const sorted = [...colours].sort((a, b) => (a[0] + a[1] + a[2]) - (b[0] + b[1] + b[2]));
      const median = sorted[Math.floor(sorted.length / 2)];
      const even = colours.filter((one) => apart(one, median) <= 24).length / colours.length;
      console.log(`${layerName} ${name} cap: ${spots.length} points, ${(even * 100).toFixed(0)}% of one colour (${median})`);
      assert.ok(even >= 0.85, `${layerName}: the ${name} cap is not one colour (${(even * 100).toFixed(0)}%)`);
      if (layerName === "temperature") {
        // Not a gap: the colours are there (the cap is not the plain map).
        await wxOff();
        await mapSettled(page);
        const plain = await coloursAt(await page.screenshot({ type: "png", clip: await page.locator("#map").boundingBox() }), spots);
        const changed = plain.filter((one, k) => apart(one, colours[k]) > 24).length / plain.length;
        assert.ok(changed >= 0.85, `temperature: the ${name} cap shows no colour (${(changed * 100).toFixed(0)}% changed)`);
        await wxOn(layerName);
      }
    }
  }
  await wxOff();
  await layer("s", true);
  await layer("p", true);
});

test("h: on every look the ball keeps its air and its space, and a change of look keeps the ball; Terrain draws on it", async () => {
  await goTo(page, 10, 30, 1.6);
  for (const id of LOOKS) {
    await chooseLook(id);
    const facts = await page.evaluate(() => ({
      projection: window.__maats.globe().projection, blend: window.__maats.map.getSky()?.["atmosphere-blend"],
      look: document.getElementById("map").dataset.look, background: getComputedStyle(document.getElementById("map")).backgroundImage,
    }));
    assert.equal(facts.projection, "globe", `${id}: the change of look dropped the ball`);
    assert.equal(facts.look, id);
    assert.equal(facts.blend[4], AIR[id], `${id}: ${JSON.stringify(facts.blend)}`);
    assert.ok(facts.background.includes(SPACE[id]), `${id}: the space is ${facts.background}`);
    await shot(page, FOLDER, `h-look-${id}`, page.locator("#map"));
    if (id === "terrain") continue;
    // The South Pole with the 180 degree line facing the viewer: one even ice colour, no wedge of sea
    // drawn out from the Ross Ice Shelf to the pole (the ice band, globelogic.ts withProjection).
    await goTo(page, 180, -80, 2.4);
    await pointerAway();
    const southPole = await shot(page, FOLDER, `h-south-pole-180-${id}`, page.locator("#map"));
    const cap = [];
    for (let lon = -180; lon < 180; lon += 5) for (const b of [-85.5, -86.5, -88, -89.5]) cap.push([lon, b]);
    for (let lon = 175; lon <= 185; lon += 0.5) for (const b of [-85.2, -85.8, -87, -88.5]) cap.push([lon > 180 ? lon - 360 : lon, b]);
    const spots = (await projected(cap)).filter(Boolean);
    assert.ok(spots.length > 100, `${id}: the South Pole is not in sight (${spots.length})`);
    const colours = await coloursAt(southPole, spots);
    const sorted = [...colours].sort((a, b) => (a[0] + a[1] + a[2]) - (b[0] + b[1] + b[2]));
    const median = sorted[Math.floor(sorted.length / 2)];
    const even = colours.filter((one) => apart(one, median) <= 12).length / colours.length;
    console.log(`${id}: the South Pole from the 180 degree line, ${spots.length} points, ${(even * 100).toFixed(1)}% of one colour (${median})`);
    assert.ok(even >= 0.98, `${id}: the South Pole is not one ice colour (${(even * 100).toFixed(1)}%)`);
    await goTo(page, 10, 30, 1.6);
  }
  // The ice band is the ball's only: the flat map's style is as it was.
  const band = () => page.evaluate(() => ({
    layer: Boolean(window.__maats.map.getLayer("globe-antarctic-ice")),
    source: Boolean(window.__maats.map.getSource("globe-antarctic-ice")),
  }));
  assert.deepEqual(await band(), { layer: true, source: true });
  await globe(false);
  assert.deepEqual(await band(), { layer: false, source: false });
  await globe(true);
  assert.deepEqual(await band(), { layer: true, source: true });
  // Terrain close in: the relief, the height colours and the contour lines on the ball.
  await goTo(page, MOUNTAIN[0], MOUNTAIN[1], 7.4);
  await until(async () => (await page.evaluate(() => window.__maats.contours())).tiles > 0, "no contour line on the ball");
  await mapSettled(page);
  await shot(page, FOLDER, "h-terrain-alps", page.locator("#map"));
  await goTo(page, MOUNTAIN[0], MOUNTAIN[1], 4);
  await shot(page, FOLDER, "h-terrain-europe", page.locator("#map"));
  await chooseLook("ops");
});

test("i: the frame times with the made-up fleet and planes on: the ball close to the flat map", async () => {
  await until(async () => ((await counts())?.ships ?? 0) > 2500 && ((await counts())?.planes ?? 0) > 1000,
    async () => `the made-up fleet is not all back: ${JSON.stringify(await counts())}`, 30000);
  await goTo(page, 10, 40, 3.5);
  const pan = () => page.evaluate(() => {
    const { map } = window.__maats;
    map.panBy([300, 120], { duration: 1800 });
    setTimeout(() => map.panBy([-300, -120], { duration: 1800 }), 1850);
  });
  const measure = async () => {
    await mapSettled(page);
    await pan();
    return frameTimes(page, 3.4);
  };
  await globe(false);
  await goTo(page, 10, 40, 3.5);
  const flat = await measure();
  await globe(true);
  await goTo(page, 10, 40, 3.5);
  const ball = await measure();
  await goTo(page, 10, 30, 1.6);
  const whole = await measure();
  const c = await counts();
  console.log(`frames while panning with ${c.ships} ships and ${c.planes} planes: flat median ${flat.median.toFixed(1)} ms, `
    + `99th ${flat.p99.toFixed(1)} ms; ball (zoom 3.5) median ${ball.median.toFixed(1)} ms, 99th ${ball.p99.toFixed(1)} ms; `
    + `whole ball (zoom 1.6) median ${whole.median.toFixed(1)} ms, 99th ${whole.p99.toFixed(1)} ms`);
  for (const [name, one] of [["ball", ball], ["whole ball", whole]]) {
    assert.ok(one.median <= 20, `${name}: median frame ${one.median.toFixed(1)} ms`);
    assert.ok(one.median <= flat.median + 3, `${name} costs frames: ${one.median.toFixed(1)} ms against ${flat.median.toFixed(1)} ms flat`);
  }
});

test("j: no page-policy violation, nothing left this PC, and the page reported no error", async () => {
  await mapSettled(page);
  assert.deepEqual(await page.evaluate(() => window.__policy), []);
  assert.deepEqual(errors.filter((error) => /Content Security Policy|Refused to/i.test(error)), []);
  assert.deepEqual(external, []);
  // (A made-up photo meant to fail answers 404 when its ship is clicked: see docs/ARCHITECTURE.md, "Tests".)
  assert.deepEqual(errors.filter((error) => !/^404 for .*\/api\/photo/.test(error)), []);
});
