// Day and night in the window (docs/ARCHITECTURE.md, "Day and night"): the
// real page in headless Edge against the real engine with --source fake, in a
// scratch data folder of its own (a COPY of the test pack's fonts, symbols and
// small street map, and the made-up satellite and terrain packs of
// tests/helpers/tinypacks.py, so that every look can be drawn). The city lights are the engine's
// made-up ones; nothing is fetched from anywhere, and nothing is written to
// tests/data. The folder is deleted at the end.
//
// The time is the test's: window.__maats.daynight.clock(ms) stands in for the
// real clock, so where it is night is known.
//
//   cd window && npm run test:window
//
// Screenshots go to tests/artifacts/daynight/.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  findLoneObject, freePort, frameTimes, goTo, launchBrowser, mapSettled, openPage, PYTHON, ROOT, shot, sleep,
  startTestEngine, stopEngine, TEST_HOME, whereOnScreen,
} from "./harness.mjs";

const FOLDER = "daynight";
const VIEWPORT = { width: 1366, height: 768 };
const SWITCH = "#daynight-toggle";
/** Noon UTC at the March equinox of 2026: day round 0 degrees, night round 180, the line near 90 E and 90 W. */
const EQUINOX_NOON = Date.parse("2026-03-20T12:00:00Z");
/** An evening in December: the line between day and night across Europe. */
const EUROPE_EVENING = Date.parse("2026-12-06T16:00:00Z");

let port, home, engine, browser, page, external, errors, items;
/** Every blob: or data: address the page made or gave a picture, over all its starts (the test's own pictures aside). */
const madeUrls = [];
/** The page's own asks for the city lights, over all its starts (the test's own fetches carry OWN_FETCH). */
let lightsAsked = 0;
/** How many asks there should have been: one for each start of the page with Day and night switched on. */
let lightsExpected = 0;
const OWN_FETCH = { "X-Maats-Test": "own" };

async function prepare(p) {
  await p.route((url) => url.pathname === "/api/open", (route) => route.fulfill({ status: 204 }));
  p.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/lights" && !request.headers()["x-maats-test"]) lightsAsked++;
  });
  // Resource Timing never lists blob: or data: addresses: they are caught where they are made or used.
  await p.exposeFunction("__maatsMadeUrl", (url) => { madeUrls.push(url); });
  await p.addInitScript(() => {
    window.__policy = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      window.__policy.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
    // Set only around the test's own pictures of the screen (pixelsAt and the ship's pixels in "e").
    window.__ownPicture = false;
    const note = (url) => {
      if (!window.__ownPicture && /^(blob|data):/i.test(String(url))) void window.__maatsMadeUrl(String(url).slice(0, 80));
    };
    const make = URL.createObjectURL;
    URL.createObjectURL = function (object) {
      const url = make.call(URL, object);
      note(url);
      return url;
    };
    const src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src");
    Object.defineProperty(HTMLImageElement.prototype, "src", {
      ...src, set(url) { note(url); src.set.call(this, url); },
    });
    const setAttribute = Element.prototype.setAttribute;
    Element.prototype.setAttribute = function (name, value) {
      if (this instanceof HTMLImageElement && String(name).toLowerCase() === "src") note(value);
      return setAttribute.call(this, name, value);
    };
  });
}

/** Day and night's ask for the lights answered: how many times the page has asked. */
async function lightsAskedSettled() {
  await until(async () => (await probe()).lists !== "loading", "the lights were still being asked for");
  return lightsAsked;
}

// ---------------------------------------------------------------- helpers

const text = async (selector) => ((await page.textContent(selector)) ?? "").replace(/\s+/g, " ").trim();
const attr = (selector, name) => page.getAttribute(selector, name);
const probe = () => page.evaluate(() => window.__maats.daynight.probe());
const look = () => page.evaluate(() => window.__maats.bus.latest("map:look"));
const counts = () => page.evaluate(() => window.__maats.bus.latest("fleet:counts"));
const engineState = () => page.evaluate(async () => (await (await fetch("/api/state")).json()));
const setClock = (ms) => page.evaluate((ms) => window.__maats.daynight.clock(ms), ms);
const pointerAway = () => page.mouse.move(30, 690);

async function until(happened, complaint, ms = 20000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, typeof complaint === "function" ? await complaint() : complaint);
    await sleep(50);
  }
}

/** Day and night on or off by its switch, and drawn (its tiles in) when on. */
async function dayNight(on) {
  if ((await attr(SWITCH, "aria-pressed")) !== String(on)) await page.click(SWITCH);
  await until(async () => (await attr(SWITCH, "aria-pressed")) === String(on) && (await probe()).on === on,
    `Day and night did not go ${on ? "on" : "off"}`);
  await pointerAway();
  await settled();
}

/** The map at rest with everything drawn, Day and night's tiles too. */
async function settled() {
  await mapSettled(page);
  await page.waitForFunction(() => {
    const { map } = window.__maats;
    return !map.getSource("daynight-shade") || map.isSourceLoaded("daynight-shade");
  }, null, { timeout: 20000 });
  await sleep(300);
}

async function layer(key, on) {
  const id = { s: "ships", p: "planes" }[key];
  if ((await engineState()).layers[id] === on) return;
  await pointerAway();
  await page.keyboard.press(key);
  await until(async () => (await engineState()).layers[id] === on, `${id} did not go ${on ? "on" : "off"}`);
}

async function press(wxLayer, on) {
  const selector = `#toolbar-right button[data-wxmap="${wxLayer}"]`;
  const pressed = async () => (await attr(selector, "aria-pressed")) === "true";
  if ((await pressed()) !== on) await page.click(selector);
  await until(async () => (await pressed()) === on, `${wxLayer} did not go ${on ? "on" : "off"}`);
  await pointerAway();
}

async function chooseLook(id) {
  await page.click(`#toolbar-right button[data-style="${id}"]`);
  await until(async () => (await look())?.style === id, async () => `the map draws ${JSON.stringify(await look())}`);
  await pointerAway();
  await settled();
}

async function globe(on) {
  if ((await attr("#globe-toggle", "aria-pressed")) !== String(on)) await page.click("#globe-toggle");
  await until(async () => (await page.evaluate(() => window.__maats.globe().projection)) === (on ? "globe" : "mercator"),
    "the projection did not change");
  await pointerAway();
  await settled();
}

/** The page's own things over the map, hidden from the pictures pixelsAt() reads. */
const OVER_THE_MAP_HIDDEN = "#slot-notes, #slot-alert, #map-controls, #scale, #place-bar { visibility: hidden !important; }";

/**
 * The map's pixels at places [lon, lat] (each the middle of 3 x 3 pixels, the median of each colour), as the
 * map draws them now; and with `alsoOff`, also with Day and night off, and how much darker it is drawn there
 * with it on (1: the same, below 1: darker).
 */
async function pixelsAt(places) {
  // (What the page sets over the map is left out: the notes and alerts at its top, its own buttons, scale and place
  // bar at its bottom. A note that came meanwhile, at the top middle, once stood over a place round the pole.)
  const png = await page.locator("#map").screenshot({ style: OVER_THE_MAP_HIDDEN });
  return page.evaluate(async ([base64, places]) => {
    const image = new Image();
    window.__ownPicture = true;
    image.src = `data:image/png;base64,${base64}`;
    window.__ownPicture = false;
    await image.decode();
    const canvas = new OffscreenCanvas(image.width, image.height);
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    const { map } = window.__maats;
    return places.map(([lon, lat]) => {
      const { x, y } = map.project([lon, lat]);
      const data = context.getImageData(Math.round(x) - 1, Math.round(y) - 1, 3, 3).data;
      const median = (offset) => [0, 1, 2, 3, 4, 5, 6, 7, 8].map((k) => data[k * 4 + offset]).sort((a, b) => a - b)[4];
      return { lon, lat, x, y, rgb: [median(0), median(1), median(2)] };
    });
  }, [png.toString("base64"), places]);
}

const brightness = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/**
 * The map's place names and the city lights hidden (true) or shown again: so that a name or a light over a
 * place measured does not hide how dark the night side is drawn there.
 */
const hideNames = (hidden) => page.evaluate((hidden) => {
  const { map } = window.__maats;
  for (const id of map.getLayersOrder()) {
    if (map.getLayer(id).type === "symbol" || id === "daynight-lights") {
      map.setLayoutProperty(id, "visibility", hidden ? "none" : "visible");
    }
  }
}, hidden);

/**
 * How much darker Day and night draws each place: its brightness with it on over its brightness with it off
 * (the place names and the lights hidden meanwhile). A place east of the 180 degree line seen from its west is given as 180.4.
 */
async function darkening(places) {
  await hideNames(true);
  try {
    await settled();
    const on = await pixelsAt(places);
    await dayNight(false);
    const off = await pixelsAt(places);
    await dayNight(true);
    return on.map((one, k) => ({ ...one, off: off[k].rgb, share: brightness(one.rgb) / Math.max(1, brightness(off[k].rgb)) }));
  } finally {
    await hideNames(false);
  }
}

/**
 * Where the sun is overhead, worked out here on its own (the Astronomical Almanac's low-precision
 * formulas, good to about 0.01 degree): not the page's own sums.
 */
function sunAt(ms) {
  const rad = Math.PI / 180;
  const n = ms / 86400000 + 2440587.5 - 2451545;
  const g = (357.528 + 0.9856003 * n) * rad;
  const lambda = (280.46 + 0.9856474 * n + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * rad;
  const epsilon = (23.439 - 0.0000004 * n) * rad;
  const ra = Math.atan2(Math.cos(epsilon) * Math.sin(lambda), Math.cos(lambda)) / rad;
  const declination = Math.asin(Math.sin(epsilon) * Math.sin(lambda)) / rad;
  const gmst = (18.697374558 + 24.06570982441908 * n) * 15;
  const lon = ((((ra - gmst) % 360) + 540) % 360) - 180;
  return { lon, lat: declination };
}

function altitude(sun, lon, lat) {
  const rad = Math.PI / 180;
  return Math.asin(Math.sin(lat * rad) * Math.sin(sun.lat * rad)
    + Math.cos(lat * rad) * Math.cos(sun.lat * rad) * Math.cos((lon - sun.lon) * rad)) / rad;
}

/** The lights the map draws in view: where they are and how much they glow. */
const lightsDrawn = () => page.evaluate(() => window.__maats.map.queryRenderedFeatures({ layers: ["daynight-lights"] })
  .map((feature) => ({ lon: feature.geometry.coordinates[0], lat: feature.geometry.coordinates[1], glow: feature.properties.g })));

/** The map's layers, in order, by kind: where ours lie against the names, the borders and the weather colours. */
const layerOrder = () => page.evaluate(() => {
  const { map } = window.__maats;
  const ids = map.getLayersOrder();
  const at = (id) => ids.indexOf(id);
  const road = (id) => /^roads_/.test(id) && map.getLayer(id).type !== "symbol";
  return {
    shade: at("daynight-shade"), lights: at("daynight-lights"), wx: at("wxmap"), count: ids.length,
    namesBelow: ids.slice(0, Math.max(0, at("daynight-lights"))).filter((id) => map.getLayer(id).type === "symbol"),
    bordersBelow: ids.slice(0, Math.max(0, at("daynight-lights"))).filter((id) => /^boundaries/.test(id)),
    namesAbove: ids.slice(at("daynight-lights") + 1).filter((id) => map.getLayer(id).type === "symbol").length,
    // Roads (bridges too) drawn over the night side, or over the weather colours: none should be.
    roadsOverShade: at("daynight-shade") < 0 ? [] : ids.slice(at("daynight-shade") + 1).filter(road),
    roadsOverWx: at("wxmap") < 0 ? [] : ids.slice(at("wxmap") + 1).filter(road),
  };
});

const pan = () => page.evaluate(() => {
  const { map } = window.__maats;
  map.panBy([300, 120], { duration: 1800 });
  setTimeout(() => map.panBy([-300, -120], { duration: 1800 }), 1850);
});

// ---------------------------------------------------------------- the tests

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  home = mkdtempSync(join(tmpdir(), "maats-daynight-"));
  mkdirSync(join(home, "packs"));
  cpSync(join(TEST_HOME, "packs", "assets"), join(home, "packs", "assets"), { recursive: true });
  copyFileSync(join(TEST_HOME, "packs", "world-z5.pmtiles"), join(home, "packs", "world-z5.pmtiles"));
  const made = spawnSync(PYTHON, [join(ROOT, "tests", "helpers", "tinypacks.py"), join(home, "packs"),
    "satellite-z10:satellite:10", "terrain-z7:terrain:7"], { encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  port = await freePort();
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  ({ page, external, errors, items } = await openPage(browser, port, VIEWPORT, prepare));
  await goTo(page, 0, 10, 1.3);
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  if (home) rmSync(home, { recursive: true, force: true });
});

test("a: the switch 'Day and night' (key D) under the Globe, off at first; the right toolbar still fits at 1366 x 768 and 1000 x 560", async () => {
  assert.equal(await text(`${SWITCH} .tool-label`), "Day and night");
  assert.equal(await attr(SWITCH, "aria-pressed"), "false");
  assert.equal(await attr(SWITCH, "data-keys"), "D");
  assert.equal(await attr(SWITCH, "aria-keyshortcuts"), "D");
  assert.equal(await attr(SWITCH, "data-tip"), "Day and night: shade the side of the world where it is night, with city lights");
  // Under the Globe, before the Maps button.
  assert.equal(await page.evaluate(() => document.getElementById("globe-toggle").nextElementSibling.id), "daynight-toggle");
  assert.equal((await engineState()).settings.daynight, false);
  const off = await probe();
  assert.equal(off.on, false);
  assert.equal(off.order.shade, -1);
  assert.equal(off.order.lights, -1);
  try {
    for (const size of [{ width: 1000, height: 560 }, { width: 1280, height: 720 }, VIEWPORT, { width: 1920, height: 1080 }]) {
      await page.setViewportSize(size);
      await sleep(300);
      const fits = await page.evaluate(() => {
        const bar = document.getElementById("toolbar-right");
        const gear = document.getElementById("settings-open").getBoundingClientRect();
        const button = document.getElementById("daynight-toggle").getBoundingClientRect();
        return { fits: bar.scrollHeight <= bar.clientHeight, gear: gear.bottom <= bar.getBoundingClientRect().bottom + 0.5,
          inside: button.right <= bar.getBoundingClientRect().right + 0.5 && button.height > 0 };
      });
      assert.ok(fits.fits && fits.gear && fits.inside, `the right toolbar does not fit at ${size.width} x ${size.height}: ${JSON.stringify(fits)}`);
      await shot(page, FOLDER, `a-toolbar-${size.width}x${size.height}`, page.locator("#toolbar-right"));
    }
  } finally {
    await page.setViewportSize(VIEWPORT);
  }
  await mapSettled(page);
});

test("b: on and off with the switch and with D, remembered over a new start of the page; its tooltip says the time drawn", async () => {
  await setClock(EQUINOX_NOON);
  assert.equal(lightsAsked, 0, "the lights were asked for while Day and night was off");
  await dayNight(true);
  // The lights asked for once on switching on.
  assert.equal(await lightsAskedSettled(), ++lightsExpected);
  assert.equal((await engineState()).settings.daynight, true);
  const on = await probe();
  assert.equal(on.on, true);
  assert.equal(on.testClock, true);
  assert.equal(on.ms, EQUINOX_NOON);
  assert.equal(on.follows, "now");
  assert.match(on.tiles, /^daynight:\/\/\d+\/\{z\}\/\{x\}\/\{y\}$/);
  assert.equal(on.lists, "fake");
  assert.ok(on.held >= 200, `only ${on.held} lights held`);
  assert.ok(on.glowing > 50 && on.glowing < on.held, `${on.glowing} of ${on.held} lights glow`);
  const clock = await page.evaluate((ms) => new Intl.DateTimeFormat("en-GB",
    { weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(ms)).replace(",", ""), EQUINOX_NOON);
  assert.equal(await attr(SWITCH, "data-tip"),
    `Day and night: shade the side of the world where it is night, with city lights. Shown for ${clock}, now.`);
  // Remembered: the page opened again draws it at once.
  await page.reload();
  await page.evaluate(() => window.__maats.ready);
  await until(async () => (await probe()).on === true, "Day and night was not remembered");
  assert.equal(await attr(SWITCH, "aria-pressed"), "true");
  // A new start of the page, on at once: asked for once again.
  assert.equal(await lightsAskedSettled(), ++lightsExpected);
  await setClock(EQUINOX_NOON);
  await goTo(page, 0, 10, 1.3);
  // D switches it off, and that is remembered too.
  await pointerAway();
  await page.keyboard.press("d");
  await until(async () => (await probe()).on === false && (await attr(SWITCH, "aria-pressed")) === "false", "D did not switch it off");
  await until(async () => (await engineState()).settings.daynight === false, "off was not saved");
  const gone = await probe();
  assert.equal(gone.order.shade, -1);
  assert.equal(gone.order.lights, -1);
  await page.reload();
  await page.evaluate(() => window.__maats.ready);
  await mapSettled(page);
  assert.equal((await probe()).on, false);
  assert.equal(await attr(SWITCH, "aria-pressed"), "false");
  assert.equal(lightsAsked, lightsExpected, "the lights were asked for while Day and night was off");
  await page.keyboard.press("d");
  await until(async () => (await probe()).on === true, "D did not switch it on");
  assert.equal(await lightsAskedSettled(), ++lightsExpected);
  await setClock(EQUINOX_NOON);
  await goTo(page, 0, 10, 1.3);
  await settled();
});

test("c: the dark side is where the sun is down; the twilight band is soft; daylight is untouched (Terrain look, the March equinox at noon UTC)", async () => {
  await chooseLook("terrain");
  await goTo(page, 0, 10, 1.3);
  await settled();
  const sun = sunAt(EQUINOX_NOON);
  const drawn = await probe();
  assert.ok(Math.abs(drawn.sun.lon - sun.lon) < 0.05 && Math.abs(drawn.sun.lat - sun.lat) < 0.05,
    `the page's sun ${JSON.stringify(drawn.sun)} against ${JSON.stringify(sun)}`);
  // Day: round the point under the sun. Night: round 180 degrees. Across the band at 5 S, from 86 E to 108 E (sea).
  const day = [[0, 0], [-20, 20], [20, -20], [-40, -30]];
  const night = [[-170, 0], [170, -10], [-150, 30], [150, -30]];
  const band = [86, 89, 92, 93.5, 95, 96.5, 98, 99.5, 101, 102.5, 104, 108].map((lon) => [lon, -5]);
  const seen = await darkening([...day, ...night, ...band]);
  const said = (one) => `${one.lon},${one.lat}: ${one.share.toFixed(2)} (sun ${altitude(sun, one.lon, one.lat).toFixed(1)})`;
  for (const one of seen.slice(0, day.length)) {
    assert.ok(altitude(sun, one.lon, one.lat) > 0);
    assert.ok(one.share > 0.97, `daylight is darkened: ${said(one)}`);
  }
  const nightShares = seen.slice(day.length, day.length + night.length);
  for (const one of nightShares) {
    assert.ok(altitude(sun, one.lon, one.lat) < -12);
    assert.ok(one.share < 0.75, `night is not dark enough: ${said(one)}`);
  }
  const full = Math.max(...nightShares.map((one) => one.share));
  const across = seen.slice(day.length + night.length);
  console.log(`across the band: ${across.map(said).join("; ")}`);
  // Darker step by step as the sun sinks, through several levels between daylight and full night (a soft band, no edge).
  for (let k = 1; k < across.length; k++) {
    assert.ok(across[k].share <= across[k - 1].share + 0.03, `lighter again at ${said(across[k])}`);
  }
  const between = across.filter((one) => one.share < 0.96 && one.share > full + 0.04);
  assert.ok(between.length >= 4, `only ${between.length} levels in the band: ${across.map(said).join("; ")}`);
  const steps = across.slice(1).map((one, k) => across[k].share - one.share);
  assert.ok(Math.max(...steps) < 0.25, `a hard edge in the band: ${steps.map((one) => one.toFixed(2)).join(" ")}`);
  // The page's own figure for each place agrees with what is seen (as dark as it says, give or take).
  for (const one of seen) {
    const said = await page.evaluate(([lon, lat]) => window.__maats.daynight.nightAt(lon, lat), [one.lon, one.lat]);
    if (said === 0) assert.ok(one.share > 0.97);
    if (said === 1) assert.ok(one.share < 0.75);
  }
  await shot(page, FOLDER, "c-equinox-terrain", page.locator("#map"));
});

test("d: the city lights glow only on the night side, brighter where it is darker, and warm", async () => {
  await chooseLook("ops");
  await goTo(page, 0, 10, 1.3);
  await settled();
  const sun = sunAt(EQUINOX_NOON);
  const lights = await lightsDrawn();
  assert.ok(lights.length >= 50, `only ${lights.length} lights drawn`);
  for (const one of lights) {
    const up = altitude(sun, one.lon, one.lat);
    assert.ok(up < -1.5, `a light where the sun is ${up.toFixed(1)} degrees up: ${JSON.stringify(one)}`);
    if (up < -10.5) assert.equal(one.glow, 1);
    if (up > -9.5) assert.ok(one.glow < 1);
  }
  // None at all on the day side, though the made-up lights are spread over it too.
  const held = await page.evaluate(async (OWN) => (await (await fetch("/api/lights", { headers: OWN })).json()).lights, OWN_FETCH);
  const dayHeld = held.filter(([lon, lat]) => altitude(sun, lon, lat) > 0);
  assert.ok(dayHeld.length > 50, "the made-up lights are all on one side");
  assert.equal(lights.filter((one) => altitude(sun, one.lon, one.lat) > 0).length, 0);
  // A light seen close in: a warm glow where the map is dark blue-grey.
  const [brightest] = held.filter(([lon, lat]) => altitude(sun, lon, lat) < -15);
  await goTo(page, brightest[0], brightest[1], 5);
  await settled();
  const [glowing] = await pixelsAt([[brightest[0], brightest[1]]]);
  assert.ok(glowing.rgb[0] > glowing.rgb[2] + 40 && glowing.rgb[0] > 120, `the light is not a warm glow: ${glowing.rgb}`);
  await shot(page, FOLDER, "d-light-close", page.locator("#map"));
  await goTo(page, 0, 10, 1.3);
});

test("d2: the city lights fade as the map comes closer: full to zoom 5, half at 6.5, gone at 8; the night side stays shaded", async () => {
  await chooseLook("ops");
  const sun = sunAt(EQUINOX_NOON);
  const held = await page.evaluate(async (OWN) => (await (await fetch("/api/lights", { headers: OWN })).json()).lights, OWN_FETCH);
  // The biggest town deep in the night: its light is the brightest there is.
  const [city] = held.filter(([lon, lat]) => altitude(sun, lon, lat) < -15).sort((a, b) => b[2] - a[2]);
  const lightsShown = (shown) => page.evaluate((shown) => window.__maats.map.setLayoutProperty("daynight-lights", "visibility",
    shown ? "visible" : "none"), shown);
  /** How much the light adds at the town at a zoom: its brightness with the lights over that without them. */
  const glowAt = async (zoom) => {
    await goTo(page, city[0], city[1], zoom);
    await hideNames(true);
    try {
      await lightsShown(true);
      await settled();
      const [on] = await pixelsAt([[city[0], city[1]]]);
      await lightsShown(false);
      await settled();
      const [off] = await pixelsAt([[city[0], city[1]]]);
      return { zoom, fade: (await probe()).lightsFade, added: brightness(on.rgb) - brightness(off.rgb), on: on.rgb, off: off.rgb };
    } finally {
      await hideNames(false);
    }
  };
  const seen = [];
  for (const zoom of [3, 5, 6.5, 8, 9]) seen.push(await glowAt(zoom));
  const [z3, z5, z65, z8, z9] = seen;
  const said = JSON.stringify(seen);
  assert.deepEqual(seen.map((one) => one.fade), [1, 1, 0.5, 0, 0], said);
  assert.ok(z3.added > 30 && z5.added > 30, `the light does not glow far off: ${said}`);
  assert.ok(z65.added > 3 && z65.added < z5.added * 0.85, `the light is not fading at 6.5: ${said}`);
  assert.ok(z8.added <= 2 && z9.added <= 2, `the light is still there close in: ${said}`);
  console.log(`the light at the town: ${seen.map((one) => `zoom ${one.zoom} +${one.added.toFixed(1)}`).join(", ")}`);
  // The map is told the fade, in the layer's colour: full to 5, nothing from 8.
  const colour = await page.evaluate(() => JSON.stringify(window.__maats.map.getPaintProperty("daynight-lights", "circle-color")));
  assert.match(colour, /"interpolate",\["linear"\],\["zoom"\],5,"rgba\(255, 207, 122, 1\)"/);
  assert.match(colour, /8,"rgba\(255, 207, 122, 0\)"\]$/);
  // And from 8, where none of them shows, they are not drawn at all.
  assert.equal(await page.evaluate(() => window.__maats.map.getLayer("daynight-lights").maxzoom), 8);
  // The night side itself is still drawn close in: the town is darker with Day and night on than off.
  await goTo(page, city[0], city[1], 8.5);
  const [dark] = await darkening([[city[0], city[1]]]);
  assert.ok(dark.share < 0.75, `the night side is not shaded at zoom 8.5: ${JSON.stringify(dark)}`);
  await shot(page, FOLDER, "d2-close-in-no-lights", page.locator("#map"));
  await goTo(page, 0, 10, 1.3);
});

test("e: under the place names and borders, under the weather colours, over a change of look; the fleet is drawn over all of it", async () => {
  for (const id of ["satellite", "terrain", "ops"]) {
    await chooseLook(id);
    await until(async () => (await probe()).order.shade >= 0, `Day and night is gone on ${id}`);
    const order = await layerOrder();
    assert.equal(order.lights, order.shade + 1, `the lights are not just above the shade on ${id}`);
    assert.deepEqual(order.namesBelow, [], `names under the night side on ${id}`);
    assert.deepEqual(order.bordersBelow, [], `borders under the night side on ${id}`);
    assert.deepEqual(order.roadsOverShade, [], `roads over the night side on ${id}`);
    assert.ok(order.namesAbove > 0, `no names over the night side on ${id}`);
    const drawn = await probe();
    assert.ok(drawn.opacity >= 0.35 && drawn.opacity <= 0.6, `${id}: ${drawn.opacity}`);
    const paint = await page.evaluate(() => [window.__maats.map.getPaintProperty("daynight-shade", "raster-opacity"),
      window.__maats.map.getPaintProperty("daynight-shade", "raster-brightness-max")]);
    assert.deepEqual(paint, [drawn.opacity, drawn.brightness], `${id}: the look's night is not the one drawn`);
  }
  // A weather colour map: over the night side, under the names.
  await press("temperature", true);
  await until(async () => (await layerOrder()).wx > 0, "no temperature map");
  const withWx = await layerOrder();
  assert.ok(withWx.wx > withWx.lights, `the weather colours lie under the night side: ${JSON.stringify(withWx)}`);
  assert.deepEqual(withWx.namesBelow, []);
  assert.deepEqual(withWx.roadsOverWx, [], "roads over the weather colours");
  // Switched off and on again with the colours on: still under them.
  await dayNight(false);
  await dayNight(true);
  const again = await layerOrder();
  assert.ok(again.wx > again.lights && again.shade >= 0, `again: ${JSON.stringify(again)}`);
  await chooseLook("satellite");
  const otherLook = await layerOrder();
  assert.ok(otherLook.wx > otherLook.lights && otherLook.shade >= 0, `another look: ${JSON.stringify(otherLook)}`);
  assert.deepEqual([otherLook.roadsOverShade, otherLook.roadsOverWx], [[], []], "roads over the night or the colours");
  await chooseLook("ops");
  await press("temperature", false);
  // The fleet's overlay is a canvas of its own over the map's: nothing of the map's style can cover it.
  const canvases = await page.evaluate(() => {
    const map = window.__maats.map.getCanvas();
    const deck = window.__maats.fleet.overlay._deck.getCanvas?.() ?? window.__maats.fleet.overlay._deck.canvas;
    return { separate: deck !== map, after: Boolean(map.compareDocumentPosition(deck) & Node.DOCUMENT_POSITION_FOLLOWING) };
  });
  assert.deepEqual(canvases, { separate: true, after: true });
  // A ship on the night side is drawn exactly as without Day and night.
  await layer("s", true);
  await until(async () => ((await counts())?.ships ?? 0) > 2000, "the made-up ships are not there", 30000);
  const id = await findLoneObject(page, items, 0, 4.5);
  const where = await page.evaluate((id) => window.__maats.fleet.positionOf(id), id);
  // The clock set so that the ship's longitude has midnight.
  const subLon = ((where[0] + 360) % 360) - 180;
  const minutes = 720 - (-7.5) - 4 * subLon;
  await setClock(Date.parse("2026-03-20T00:00:00Z") + Math.round(minutes) * 60000);
  await settled();
  const sun = sunAt((await probe()).ms);
  assert.ok(altitude(sun, where[0], where[1]) < -30, `the ship is not in the night: ${altitude(sun, where[0], where[1])}`);
  const seen = async () => {
    const at = await whereOnScreen(page, items, id);
    const png = await page.screenshot({ clip: { x: Math.round(at.x) - 1, y: Math.round(at.y) - 1, width: 3, height: 3 } });
    return page.evaluate(async (base64) => {
      const image = new Image();
      window.__ownPicture = true;
      image.src = `data:image/png;base64,${base64}`;
      window.__ownPicture = false;
      await image.decode();
      const canvas = new OffscreenCanvas(3, 3);
      const context = canvas.getContext("2d");
      context.drawImage(image, 0, 0);
      return [...context.getImageData(1, 1, 1, 1).data.slice(0, 3)];
    }, png.toString("base64"));
  };
  const shipOn = await seen();
  await shot(page, FOLDER, "e-ship-at-night", page.locator("#map"));
  await dayNight(false);
  const shipOff = await seen();
  await dayNight(true);
  const difference = shipOn.reduce((sum, value, k) => sum + Math.abs(value - shipOff[k]), 0);
  assert.ok(difference <= 24, `the ship is tinted by the night: ${shipOn} against ${shipOff}`);
  await layer("s", false);
  await setClock(EQUINOX_NOON);
  await goTo(page, 0, 10, 1.3);
});

test("f: the flat map across the 180 degree line and on its world copies: the same night, no seam; lights on both sides", async () => {
  // 06:30 UTC: the sun over 84 E, so the 180 degree line is in the twilight band.
  const evening = Date.parse("2026-03-20T06:30:00Z");
  await setClock(evening);
  await chooseLook("terrain");
  await goTo(page, 180, -10, 3);
  await settled();
  const sun = sunAt(evening);
  const rows = [-30, -20, -10, 0, 10];
  const places = rows.flatMap((lat) => [[179.6, lat], [180.4, lat]]);
  const seen = await darkening(places);
  for (let k = 0; k < seen.length; k += 2) {
    const [east, west] = [seen[k], seen[k + 1]];
    assert.ok(Math.abs(east.share - west.share) < 0.06,
      `a step at the 180 degree line at ${east.lat}: ${east.share.toFixed(2)} against ${west.share.toFixed(2)}`);
  }
  assert.ok(seen.some((one) => one.share < 0.95), "nothing is darkened at the 180 degree line");
  await shot(page, FOLDER, "f-flat-date-line", page.locator("#map"));
  // The made-up lights beside the line, on both sides of it, where it is night there.
  const lights = await lightsDrawn();
  const east = lights.filter((one) => one.lon > 170), west = lights.filter((one) => one.lon < -170);
  console.log(`at the 180 degree line: ${east.length} lights east of it, ${west.length} west of it`);
  for (const one of lights) assert.ok(altitude(sun, one.lon, one.lat) < -1.5);
  // The whole world and its copies on both sides (zoom 1 on a 1366-pixel map): the same night at the same place.
  await setClock(EQUINOX_NOON);
  await goTo(page, 0, 0, 1);
  await settled();
  const copies = await darkening([[150, 0], [150 - 360, 0], [-170, 20], [-170 + 360, 20], [10, 0], [10 - 360, 0]]);
  const inView = (one) => one.x > 5 && one.x < VIEWPORT.width - 200 && one.y > 5;
  for (let k = 0; k < copies.length; k += 2) {
    if (!inView(copies[k]) || !inView(copies[k + 1])) continue;
    assert.ok(Math.abs(copies[k].share - copies[k + 1].share) < 0.05,
      `a world copy differs at ${copies[k].lon}: ${copies[k].share.toFixed(2)} against ${copies[k + 1].share.toFixed(2)}`);
  }
  assert.ok(copies.filter(inView).length >= 4, `the copies are not in view: ${JSON.stringify(copies.map((one) => [one.x, one.y]))}`);
  await shot(page, FOLDER, "f-flat-world-copies", page.locator("#map"));
  await chooseLook("ops");
});

test("g: on the ball: the night side on the near side, the lights there only, no seam at the 180 degree line or round the poles", async () => {
  await globe(true);
  await chooseLook("terrain");
  await setClock(EQUINOX_NOON);
  await goTo(page, 60, 10, 1.6);
  await settled();
  assert.equal((await probe()).order.shade >= 0, true);
  const sun = sunAt(EQUINOX_NOON);
  const seen = await darkening([[20, 0], [30, 30], [100, 0], [110, 20], [80, -30]]);
  await shot(page, FOLDER, "g-ball-terrain", page.locator("#map"));
  console.log(`on the ball: ${seen.map((one) => `${one.lon},${one.lat} at ${Math.round(one.x)},${Math.round(one.y)}: `
    + `${one.share.toFixed(2)} ${one.rgb} / ${one.off}`).join("; ")}`);
  for (const one of seen) {
    const up = altitude(sun, one.lon, one.lat);
    if (up > 2) assert.ok(one.share > 0.95, `daylight darkened on the ball: ${one.lon},${one.lat} ${one.share}`);
    if (up < -12) assert.ok(one.share < 0.75, `no night on the ball: ${one.lon},${one.lat} ${one.share}`);
  }
  const lights = await lightsDrawn();
  assert.ok(lights.length > 10, `only ${lights.length} lights on the ball`);
  const far = await page.evaluate((lights) => lights.filter((one) => !window.__maats.nearSide(one.lon, one.lat)).length, lights);
  assert.equal(far, 0, "a light behind the ball");
  for (const one of lights) assert.ok(altitude(sun, one.lon, one.lat) < -1.5);
  // The 180 degree line on the ball, in the band of the evening.
  const evening = Date.parse("2026-03-20T06:30:00Z");
  await setClock(evening);
  await goTo(page, 180, 0, 2.5);
  await settled();
  const line = await darkening([-20, -5, 10, 25].flatMap((lat) => [[179.7, lat], [180.3, lat]]));
  for (let k = 0; k < line.length; k += 2) {
    assert.ok(Math.abs(line[k].share - line[k + 1].share) < 0.06, `a seam on the ball at ${line[k].lat}: ${line[k].share} ${line[k + 1].share}`);
  }
  await shot(page, FOLDER, "g-ball-date-line", page.locator("#map"));
  // Round the north pole in December (all night there) and the south pole (all day): even, no wedge.
  await setClock(EUROPE_EVENING);
  for (const [lat, dark] of [[86, true], [-86, false]]) {
    await goTo(page, 0, lat > 0 ? 84 : -84, 1);
    await settled();
    const ring = await darkening([0, 45, 90, 135, 180, 225, 270, 315].map((lon) => [lon, lat]));
    const size = await page.evaluate(() => {
      const canvas = window.__maats.map.getCanvas();
      return { width: canvas.clientWidth, height: canvas.clientHeight };
    });
    const visible = [];
    for (const one of ring) {
      const near = await page.evaluate(([lon, lat]) => window.__maats.nearSide(lon, lat), [one.lon, one.lat]);
      if (near && one.x > 5 && one.y > 5 && one.x < size.width - 5 && one.y < size.height - 5) visible.push(one);
    }
    assert.ok(visible.length >= 6, `the ring round the pole is not in view: ${JSON.stringify(ring.map((one) => [one.x, one.y]))}`);
    const shares = visible.map((one) => one.share);
    assert.ok(Math.max(...shares) - Math.min(...shares) < 0.08, `round the ${lat > 0 ? "north" : "south"} pole: ${shares.join(" ")}`);
    if (dark) assert.ok(Math.max(...shares) < 0.8, `the north pole in December is not dark: ${shares.join(" ")}`);
    else assert.ok(Math.min(...shares) > 0.95, `the south pole in December is darkened: ${shares.join(" ")}`);
    await shot(page, FOLDER, `g-ball-${lat > 0 ? "north" : "south"}-pole`, page.locator("#map"));
  }
  // The ball on the Operations look, in the European evening.
  await chooseLook("ops");
  await goTo(page, 30, 35, 1.8);
  await settled();
  await shot(page, FOLDER, "g-ball-europe-evening-ops", page.locator("#map"));
  await globe(false);
});

test("h: the time drawn follows the weather card's chosen time, and comes back to now", async () => {
  await setClock(EUROPE_EVENING);
  await goTo(page, 15, 45, 2.6);
  await press("temperature", true);
  await until(async () => (await page.evaluate(() => window.__maats.bus.latest("wxmaps")))?.steps?.length > 4,
    "the forecast's steps did not come");
  assert.equal((await probe()).follows, "now");
  assert.ok(await page.isVisible("#wxcard-daynight"));
  assert.equal(await text("#wxcard-daynight"), "Day and night follows this time");
  const madeBefore = (await probe()).tilesMade;
  await page.focus("#wxcard-time");
  for (let k = 0; k < 4; k++) await page.keyboard.press("ArrowRight");
  await until(async () => (await probe()).follows === "weather", "the night side did not follow the card's time");
  const wx = await page.evaluate(() => window.__maats.bus.latest("wxmaps"));
  const step = wx.steps.find((one) => one.ahead === wx.ahead);
  assert.equal(wx.ahead, 12);
  const chosen = await probe();
  assert.equal(chosen.ms, step.valid * 1000);
  assert.match(await attr(SWITCH, "data-tip"), /Shown for \w{3} \d\d:\d\d, the weather map's time\.$/);
  await settled();
  assert.ok((await probe()).tilesMade > madeBefore, "no tiles were made for the chosen time");
  await shot(page, FOLDER, "h-weather-time", page.locator("#map"));
  await page.keyboard.press("Home");
  await until(async () => (await probe()).follows === "now" && (await probe()).ms === EUROPE_EVENING,
    "the night side did not come back to now");
  // With the weather maps off: now again, and the card's line is gone with the card.
  await page.focus("#wxcard-time");
  for (let k = 0; k < 2; k++) await page.keyboard.press("ArrowRight");
  await until(async () => (await probe()).follows === "weather", "the night side did not follow again");
  await press("temperature", false);
  await until(async () => (await probe()).follows === "now" && (await probe()).ms === EUROPE_EVENING,
    "the night side did not come back to now with the weather maps off");
  assert.ok(await page.isHidden("#wxcard"));
  assert.match(await attr(SWITCH, "data-tip"), /, now\.$/);
});

test("i: worked out once a minute, never per frame: still, the map makes no tiles; a new minute makes them again", async () => {
  await setClock(EUROPE_EVENING);
  await goTo(page, 15, 45, 2.6);
  await settled();
  const still = await probe();
  await sleep(2500);
  const later = await probe();
  assert.equal(later.tilesMade, still.tilesMade, "tiles are made while nothing changes");
  assert.ok(still.tileMs < 30, `a tile takes ${still.tileMs.toFixed(1)} ms`);
  // The same minute, a few seconds on: nothing new.
  await setClock(EUROPE_EVENING + 20_000);
  await sleep(500);
  assert.equal((await probe()).tilesMade, still.tilesMade);
  assert.equal((await probe()).minute, still.minute);
  // The next minute: its tiles, and the lights again.
  await setClock(EUROPE_EVENING + 60_000);
  await settled();
  const next = await probe();
  assert.equal(next.minute, still.minute + 1);
  assert.ok(next.tilesMade > still.tilesMade, "the next minute made no tiles");
  assert.notEqual(next.tiles, still.tiles);
  console.log(`tiles: ${next.tilesMade - still.tilesMade} for a new minute, ${next.tileMs.toFixed(1)} ms each on average`);
});

test("j: the screenshots: Europe's evening on the flat map, a dark look and a light one", async () => {
  await setClock(EUROPE_EVENING);
  await goTo(page, 15, 45, 2.6);
  for (const id of ["ops", "satellite", "terrain"]) {
    await chooseLook(id);
    await shot(page, FOLDER, `j-europe-evening-${id}`, page.locator("#map"));
  }
  await goTo(page, 20, 25, 1.3);
  await chooseLook("terrain");
  await shot(page, FOLDER, "j-world-evening-terrain", page.locator("#map"));
  await chooseLook("satellite");
  await shot(page, FOLDER, "j-world-evening-satellite", page.locator("#map"));
  await chooseLook("ops");
  await shot(page, FOLDER, "j-world-evening-ops", page.locator("#map"));
});

test("k: the frame times with Day and night on over the made-up fleet: at most 2 ms more than without, at rest and panning", async () => {
  await layer("s", true);
  await layer("p", true);
  await until(async () => ((await counts())?.ships ?? 0) > 2500 && ((await counts())?.planes ?? 0) > 1000,
    async () => `the made-up fleet is not all there: ${JSON.stringify(await counts())}`, 30000);
  await setClock(EUROPE_EVENING);
  // Off and on taken in turn, twice each, the better kept: this PC's other work can take a frame now and
  // then, and taking them in turn spreads a slow patch over both.
  const measureOnce = async (moving) => {
    await goTo(page, 10, 40, 3.5);
    await settled();
    await sleep(500);
    if (moving) await pan();
    return frameTimes(page, 3.4);
  };
  const better = (one, other) => (!one || other.median < one.median ? other : one);
  let stillWithout, panWithout, stillWith, panWith;
  for (let round = 0; round < 2; round++) {
    await dayNight(false);
    stillWithout = better(stillWithout, await measureOnce(false));
    panWithout = better(panWithout, await measureOnce(true));
    await dayNight(true);
    stillWith = better(stillWith, await measureOnce(false));
    panWith = better(panWith, await measureOnce(true));
  }
  await settled();
  const c = await counts();
  const said = (one) => `median ${one.median.toFixed(1)} ms, 99th ${one.p99.toFixed(1)} ms`;
  console.log(`frames with ${c.ships} ships and ${c.planes} planes: at rest without Day and night ${said(stillWithout)}, `
    + `with ${said(stillWith)}; panning without ${said(panWithout)}, with ${said(panWith)} (${(await probe()).glowing} lights)`);
  for (const [name, withIt, without] of [["at rest", stillWith, stillWithout], ["panning", panWith, panWithout]]) {
    assert.ok(withIt.median <= without.median + 2,
      `${name}: Day and night costs frames: ${withIt.median.toFixed(1)} ms against ${without.median.toFixed(1)} ms`);
  }
  await layer("s", false);
  await layer("p", false);
});

test("l: no page-policy violation, nothing left this PC, and the page reported no error", async () => {
  await mapSettled(page);
  assert.deepEqual(await page.evaluate(() => window.__policy), []);
  assert.deepEqual(errors.filter((error) => /Content Security Policy|Refused to/i.test(error)), []);
  assert.deepEqual(external, []);
  assert.deepEqual(errors.filter((error) => !/^404 for .*\/api\/photo/.test(error)), []);
  // Nothing of Day and night was fetched but the lights (no picture address), and those once for each
  // start of the page with it on: switched off and on again since, many times, it never asked again.
  const asked = await page.evaluate(() => performance.getEntriesByType("resource").map((entry) => entry.name)
    .filter((name) => /daynight|lights/.test(name)));
  assert.ok(asked.every((name) => /\/api\/lights$/.test(name)), asked.join(" "));
  assert.equal(lightsAsked, lightsExpected, `the lights were asked for ${lightsAsked} times, not ${lightsExpected}`);
  // No blob: or data: address was made or given a picture, over all the page's starts.
  assert.deepEqual(madeUrls, []);
});

test("m: lights that could not be read: the tooltip says so plainly (not 'no place lists'), and they are asked for again each minute until read", async () => {
  if (!(await probe()).on) await dayNight(true);
  await until(async () => (await engineState()).settings.daynight === true, "on was not saved");
  // The engine's answer fails once, on a new start of the page (Day and night on, remembered).
  let failed = 0;
  await page.route((url) => url.pathname === "/api/lights", (route) => {
    failed++;
    return route.fulfill({ status: 500, body: "" });
  }, { times: 1 });
  await page.reload();
  await page.evaluate(() => window.__maats.ready);
  await until(async () => (await probe()).lists === "failed", async () => `the lights are ${(await probe()).lists}`);
  assert.equal(failed, 1);
  assert.equal((await probe()).held, 0);
  const tip = await attr(SWITCH, "data-tip");
  assert.match(tip, / City lights could not be read just now; trying again\.$/);
  assert.doesNotMatch(tip, /place lists/);
  // Asked again at the next minute's turn, with nothing switched: the lights come and the words go.
  const started = Date.now();
  await until(async () => (await probe()).lists === "fake", "the lights were not asked for again", 75000);
  console.log(`the lights asked for again after ${((Date.now() - started) / 1000).toFixed(0)} s`);
  assert.equal(failed, 1);
  assert.ok((await probe()).held >= 200);
  await until(async () => !/could not be read/.test(await attr(SWITCH, "data-tip")), "the tooltip still says the lights failed");
});
