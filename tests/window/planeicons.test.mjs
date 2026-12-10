// Plane shapes (docs/ARCHITECTURE.md, "Plane shapes"): the real page in
// headless Edge against the real engine with the fake fleet, whose made-up
// flight line parks one plane of every shape in two rows of seven north of
// Helsinki (p:000b10 to p:000b1d, QXSHA to QXSHN, all pointing to 045).
//
//   - every plane carries its shape (an ITEM of 17); every shape is in the fleet;
//   - dots below zoom 8.5, shapes from it;
//   - each plane of the flight line, on a screenshot, looks most like its own
//     shape (drawn from the page's own picture, turned the same way), and no
//     two look alike;
//   - drawn at their real wingspan zoomed far in, never under the smallest size;
//   - the hover card and the details panel name the shape; hover, picking and
//     tracking work as before; the plane filter still hides and shows;
//   - a plane from an older engine (16 positions) is the generic plane;
//   - frame times and the heap with 10,000 made-up planes (printed);
//   - no page errors, no page-policy violations, nothing asked of another machine.
//
// STAGED, and marked so where it is done: in f and g, made-up planes handed to
// the page as if the engine had sent them. Everything else is the engine's own.
// A data folder of its own (a COPY of the test map pack, deleted afterwards).
// Screenshots go to tests/artifacts/planeicons/.
//
//   cd window && node --test ../tests/window/planeicons.test.mjs

import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  ARTIFACTS, chromium, frameTimes, freePort, mapSettled, openPage, shot, sleep, startTestEngine, stopEngine, TEST_HOME,
  tinyPacks,
} from "./harness.mjs";

const FOLDER = "planeicons";
const VIEWPORT = { width: 1366, height: 768 };
const SHAPES = ["jet4", "widebody", "jet2", "rearjet", "turboprop2", "turboprop4", "prop1", "twinprop", "helicopter",
  "fighter", "glider", "balloon", "drone", "generic"];
const WORDS = ["Four-engine jet", "Twin-engine wide-body jet", "Twin-engine jet", "Jet with engines at the tail",
  "Twin turboprop", "Four-engine turboprop", "Single-engine propeller plane", "Light twin propeller plane", "Helicopter",
  "Fast military jet", "Glider", "Balloon or airship", "Drone", "Not known"];
const LINE = SHAPES.map((_, n) => `p:000b${(0x10 + n).toString(16)}`);
const CALLSIGNS = SHAPES.map((_, n) => `QXSH${String.fromCharCode(65 + n)}`);
/** The middle of the flight line. */
const LINE_MIDDLE = [25.1165, 60.3787];
const HEADING = 45;

let home, port, engine, browser, page, external, errors;
let routed = null;
/** Plane ITEMs the engine sent, and how many were not of 17 positions (there must be none). */
const planeItems = new Map();
let wrongLength = 0;

function timeFrames() {
  const original = window.requestAnimationFrame.bind(window);
  const tape = { on: false, time: -1, sum: 0, costs: [] };
  window.__frameTape = tape;
  window.requestAnimationFrame = (callback) => original((time) => {
    if (time !== tape.time) {
      if (tape.on && tape.time >= 0) tape.costs.push(tape.sum);
      tape.time = time;
      tape.sum = 0;
    }
    const started = performance.now();
    try {
      callback(time);
    } finally {
      tape.sum += performance.now() - started;
    }
  });
}

async function prepare(p) {
  await p.addInitScript(timeFrames);
  // Anything the page's security policy refuses is noted here.
  await p.addInitScript(() => {
    window.__violations = [];
    document.addEventListener("securitypolicyviolation",
      (event) => window.__violations.push(`${event.violatedDirective} ${event.blockedURI}`));
  });
  // Listens only: every message goes on to the page unchanged.
  await p.routeWebSocket(/\/ws$/, (ws) => {
    routed = ws;
    const server = ws.connectToServer();
    ws.onMessage((message) => server.send(message));
    server.onMessage((message) => {
      const data = JSON.parse(message);
      if (data.t === "upd") {
        for (const item of data.items) {
          if (item[1] !== 1) continue;
          if (item.length !== 17) wrongLength++;
          planeItems.set(item[0], item);
        }
      }
      ws.send(message);
    });
  });
}

/** STAGED: a message handed to the page as if the engine had sent it. Only in f and g. */
function stage(message) {
  routed.send(JSON.stringify(message));
}

// ---------------------------------------------------------------- helpers

const save = (name, locator) => shot(page, FOLDER, name, locator);
const text = async (selector) => (await page.textContent(selector)).replace(/\s+/g, " ").trim();
const shapesDrawn = () => page.evaluate(() => window.__maats.fleet.planeShapes());
const layerIds = () => page.evaluate(() => window.__maats.fleet.overlay._props.layers.map((layer) => layer.id));

async function until(happened, complaint, ms = 10000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, typeof complaint === "function" ? await complaint() : complaint);
    await sleep(50);
  }
}

async function goTo(lon, lat, zoom) {
  await page.evaluate(([lon, lat, zoom]) => window.__maats.map.jumpTo({ center: [lon, lat], zoom, bearing: 0, pitch: 0 }),
    [lon, lat, zoom]);
  await mapSettled(page);
}

/** Where a plane is drawn now, in page pixels; and how many metres one pixel is there, and the window's scale. */
const whereIs = (id) => page.evaluate((id) => {
  const { map, fleet } = window.__maats;
  const corner = map.getContainer().getBoundingClientRect();
  const position = fleet.positionOf(id);
  if (!position) return null;
  const at = map.project(position);
  const metresPerPixel = 40075016.686 * Math.cos((position[1] * Math.PI) / 180) / (512 * 2 ** map.getZoom());
  const scale = parseFloat(getComputedStyle(document.documentElement).fontSize) / 13 || 1;
  return { x: corner.left + at.x, y: corner.top + at.y, metresPerPixel, scale, zoom: map.getZoom() };
}, id);

const nothingLeftThisPc = () => assert.deepEqual(external, [], "the page asked for something outside this machine");
const noErrors = () => assert.deepEqual(errors, [], "the page reported errors");
const noViolations = async () =>
  assert.deepEqual(await page.evaluate(() => window.__violations), [], "the page policy refused something");

// ---------------------------------------------------------------- reading the pictures

/** The smallest size a plane is drawn at (planeshapelogic.ts: 26 px, three quarters of it at zoom 8.5). */
const minPixels = (zoom) => 26 * (0.75 + 0.25 * Math.min(1, Math.max(0, (zoom - 8.5) / 3)));
/** A plane's cell is drawn this much larger than its wings (shapes.ts, SHAPE_SCALE: 192 / 168, as 384 / 336). */
const CELL_OVER_SHAPE = 192 / 168;

/**
 * The plane's pixels on a screenshot round it (`half` pixels each way), as a
 * mask: those of its own colour (at least half way from the map round it to
 * that colour, and near the line between the two: the map's own words, white
 * or grey, are not). The band where its name label is written (to its right)
 * is left out.
 */
async function planeMask(id, half, name) {
  const at = await whereIs(id);
  const colour = await page.evaluate((id) => {
    const planes = window.__maats.fleet.planes;
    const slot = planes.slotOf(id);
    return [...planes.cols.colour.slice(4 * slot, 4 * slot + 3)];
  }, id);
  const left = Math.round(at.x) - half, top = Math.round(at.y) - half;
  const png = await page.screenshot({ path: join(ARTIFACTS, FOLDER, `${name}.png`),
    clip: { x: left, y: top, width: 2 * half, height: 2 * half } });
  const mask = await page.evaluate(async ([base64, cx, cy, labelFrom, labelHalf, colour]) => {
    const image = new Image();
    image.src = `data:image/png;base64,${base64}`;
    await image.decode();
    const canvas = new OffscreenCanvas(image.width, image.height);
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    const { data, width, height } = context.getImageData(0, 0, image.width, image.height);
    // The map round it: the median of the picture's edge.
    const ring = [];
    for (let x = 0; x < width; x++) ring.push(x, (height - 1) * width + x);
    for (let y = 0; y < height; y++) ring.push(y * width, y * width + width - 1);
    const channel = (k) => ring.map((at) => data[4 * at + k]).sort((a, b) => a - b)[ring.length >> 1];
    const ground = [channel(0), channel(1), channel(2)];
    const towards = [0, 1, 2].map((k) => colour[k] - ground[k]);
    const length2 = towards.reduce((sum, v) => sum + v * v, 0);
    const keys = [];
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const dx = Math.round(x - cx), dy = Math.round(y - cy);
        if (dx >= labelFrom && Math.abs(dy) <= labelHalf) continue;
        const at = 4 * (y * width + x);
        const away = [0, 1, 2].map((k) => data[at + k] - ground[k]);
        const share = away.reduce((sum, v, k) => sum + v * towards[k], 0) / length2;
        const off = Math.hypot(...away.map((v, k) => v - share * towards[k]));
        if (share >= 0.45 && off < 70) keys.push(`${dx},${dy}`);
      }
    }
    return keys;
  }, [png.toString("base64"), at.x - left - 0.5, at.y - top - 0.5, 16 * at.scale, 9 * at.scale, colour]);
  return { at, mask: new Set(mask) };
}

/**
 * Every shape's own drawing from the page's picture (its cell, not its rim),
 * `size` pixels across its cell, turned by `heading` degrees, as masks keyed
 * like planeMask's; the label band left out the same way.
 */
function shapeMasks(size, heading, scale) {
  return page.evaluate(async ([size, heading, labelFrom, labelHalf, shapes]) => {
    const { url, mapping } = window.__maats.fleet.shapesPicture();
    const image = new Image();
    image.src = url;
    await image.decode();
    const box = Math.ceil(size * 1.5) + 4;
    const out = {};
    for (const shape of shapes) {
      const cell = mapping[`plane-${shape}`];
      const canvas = new OffscreenCanvas(box, box);
      const context = canvas.getContext("2d");
      context.translate(box / 2, box / 2);
      context.rotate((heading * Math.PI) / 180);
      context.drawImage(image, cell.x, cell.y, cell.width, cell.height, -size / 2, -size / 2, size, size);
      const { data } = context.getImageData(0, 0, box, box);
      const keys = [];
      for (let y = 0; y < box; y++) {
        for (let x = 0; x < box; x++) {
          const dx = Math.round(x + 0.5 - box / 2), dy = Math.round(y + 0.5 - box / 2);
          if (dx >= labelFrom && Math.abs(dy) <= labelHalf) continue;
          if (data[4 * (y * box + x) + 3] > 127) keys.push(`${dx},${dy}`);
        }
      }
      out[shape] = keys;
    }
    return out;
  }, [size, heading, 16 * scale, 9 * scale, SHAPES]).then((masks) =>
    Object.fromEntries(Object.entries(masks).map(([shape, keys]) => [shape, new Set(keys)])));
}

/** How alike two masks are (shared pixels over all pixels), the second moved by up to a pixel each way, best of those. */
function alike(seen, drawn) {
  let best = 0;
  for (let ox = -1; ox <= 1; ox++) {
    for (let oy = -1; oy <= 1; oy++) {
      let both = 0;
      for (const key of drawn) {
        const [x, y] = key.split(",").map(Number);
        if (seen.has(`${x + ox},${y + oy}`)) both++;
      }
      best = Math.max(best, both / (seen.size + drawn.size - both));
    }
  }
  return best;
}

/** Pixels of one mask not in the other, both ways. */
const masksDiffer = (a, b) => [...a].filter((key) => !b.has(key)).length + [...b].filter((key) => !a.has(key)).length;

// ---------------------------------------------------------------- the run

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  // A data folder of the tests' own: the map pack is COPIED (never linked), so deleting it touches nothing else.
  home = mkdtempSync(join(tmpdir(), "maats-planeicons-"));
  cpSync(join(TEST_HOME, "packs"), join(home, "packs"), { recursive: true });
  // The made-up satellite and terrain maps (tests/helpers/tinypacks.py): a dark photo ground and a light one.
  tinyPacks(join(home, "packs"), "satellite-z10:satellite:10", "terrain-z7:terrain:7");
  port = await freePort();
  engine = await startTestEngine(port, home);
  // The harness's browser, with the garbage collector within reach (for the heap in g).
  browser = await chromium.launch({
    channel: "msedge", headless: true,
    args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1", "--enable-gpu", "--ignore-gpu-blocklist",
      "--use-angle=d3d11", "--js-flags=--expose-gc"],
  });
  ({ page, external, errors } = await openPage(browser, port, VIEWPORT, prepare));
  await page.click('#toolbar-left [data-layer="planes"]');
  await page.waitForFunction(() => window.__maats.fleet.size().planes >= 1400, null, { timeout: 20000 });
  await until(() => page.evaluate((ids) => ids.every((id) => window.__maats.fleet.positionOf(id)), LINE),
    "the flight line did not reach the page", 20000);
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  if (home) rmSync(home, { recursive: true, force: true });
});

test("a: every plane carries its shape; the flight line holds one of each, and every shape flies", async () => {
  assert.equal(wrongLength, 0, "the engine sent plane ITEMs that were not of 17 positions");
  assert.ok(planeItems.size >= 1400);
  const drawn = new Map((await shapesDrawn()).map((one) => [one.id, one]));
  LINE.forEach((id, n) => {
    assert.equal(drawn.get(id)?.shape, SHAPES[n], `${CALLSIGNS[n]} is not drawn as ${SHAPES[n]}`);
    assert.equal(planeItems.get(id)[16], n === SHAPES.length - 1 ? null : SHAPES[n]);
    // Pointing to 045: deck.gl turns anticlockwise.
    assert.equal(drawn.get(id).angle, -HEADING);
  });
  // The page's shape is the engine's, for every plane.
  for (const [id, item] of planeItems) {
    const one = drawn.get(id);
    if (one) assert.equal(one.shape, item[16] ?? "generic", id);
  }
  // The random fleet flies a spread of types too.
  const counts = {};
  for (const one of drawn.values()) counts[one.shape] = (counts[one.shape] ?? 0) + 1;
  for (const shape of ["jet4", "widebody", "jet2", "rearjet", "turboprop2", "prop1", "twinprop"]) {
    assert.ok(counts[shape] > 5, `only ${counts[shape] ?? 0} ${shape} in the made-up fleet`);
  }
  console.log(`shapes in the made-up fleet: ${SHAPES.map((shape) => `${shape} ${counts[shape] ?? 0}`).join(", ")}`);
  nothingLeftThisPc();
  noErrors();
});

test("b: dots below zoom 8.5, each plane its shape from 8.5", async () => {
  await goTo(...LINE_MIDDLE, 8.2);
  let ids = await layerIds();
  assert.ok(ids.includes("planes-dots") && !ids.includes("planes-shapes"), `at zoom 8.2: ${ids.join(", ")}`);
  await save("b-zoom-8.2");
  await goTo(...LINE_MIDDLE, 8.6);
  ids = await layerIds();
  assert.ok(ids.includes("planes-shapes") && ids.includes("planes-shapes-rim") && !ids.includes("planes-dots"),
    `at zoom 8.6: ${ids.join(", ")}`);
  await save("b-zoom-8.6");
  await goTo(25.0, 60.3, 6);
  await save("b-zoom-6-helsinki");
  noErrors();
});

test("c: on a screenshot each plane of the flight line looks most like its own shape, and no two alike", async () => {
  // The whole line, as the user sees it, on every look (pictures; the checks are on Operations).
  for (const [key, style] of [["2", "satellite"], ["5", "terrain"], ["1", "ops"]]) {
    await page.keyboard.press(key);
    await page.waitForFunction((style) => document.querySelector(`#toolbar-right [data-style="${style}"]`)
      .getAttribute("aria-pressed") === "true", style);
    await goTo(...LINE_MIDDLE, 14.5);
    await save(`c-flight-line-${style}`);
  }
  // At 14.5 every plane is apart from the next: their pictures must all differ.
  const small = [];
  for (const [n, id] of LINE.entries()) small.push((await planeMask(id, 30, `c-small-${SHAPES[n]}`)).mask);
  let closest = { pixels: Infinity, pair: "" };
  for (let i = 0; i < small.length; i++) {
    assert.ok(small[i].size >= 40, `${SHAPES[i]}: only ${small[i].size} pixels drawn at zoom 14.5`);
    for (let j = i + 1; j < small.length; j++) {
      const pixels = masksDiffer(small[i], small[j]);
      if (pixels < closest.pixels) closest = { pixels, pair: `${SHAPES[i]} and ${SHAPES[j]}` };
    }
  }
  console.log(`at zoom 14.5 the two planes most alike: ${closest.pair}, ${closest.pixels} pixels apart`);
  assert.ok(closest.pixels >= 30, `${closest.pair} look alike at zoom 14.5 (${closest.pixels} pixels apart)`);

  // Close up (zoom 16.5), each plane against every shape's own drawing, at its size, turned the same way.
  const lines = [];
  for (const [n, id] of LINE.entries()) {
    const position = await page.evaluate((id) => window.__maats.fleet.positionOf(id), id);
    await goTo(position[0], position[1], 16.5);
    const metres = (await shapesDrawn()).find((one) => one.id === id).metres;
    const at = await whereIs(id);
    const size = Math.max(minPixels(at.zoom) * at.scale, metres / at.metresPerPixel) * CELL_OVER_SHAPE;
    const { mask } = await planeMask(id, Math.ceil(size * 0.75) + 4, `c-close-${SHAPES[n]}`);
    const scores = {};
    for (const factor of [0.92, 1, 1.08]) {
      const masks = await shapeMasks(size * factor, HEADING, at.scale);
      for (const shape of SHAPES) scores[shape] = Math.max(scores[shape] ?? 0, alike(mask, masks[shape]));
    }
    const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
    lines.push(`${SHAPES[n]} ${scores[SHAPES[n]].toFixed(2)} (next ${ranked.find(([s]) => s !== SHAPES[n])[0]} `
      + `${ranked.find(([s]) => s !== SHAPES[n])[1].toFixed(2)})`);
    assert.equal(ranked[0][0], SHAPES[n], `${CALLSIGNS[n]} looks most like ${ranked[0][0]}, not ${SHAPES[n]}: `
      + ranked.slice(0, 3).map(([s, v]) => `${s} ${v.toFixed(2)}`).join(", "));
    assert.ok(scores[SHAPES[n]] >= 0.6, `${CALLSIGNS[n]} is only ${scores[SHAPES[n]].toFixed(2)} alike its own shape`);
    const next = ranked.find(([s]) => s !== SHAPES[n])[1];
    assert.ok(scores[SHAPES[n]] - next >= 0.04, `${CALLSIGNS[n]} is nearly as alike another shape (${next.toFixed(2)})`);
  }
  console.log(`each plane against its own shape (shared pixels), close up: ${lines.join("; ")}`);
  noErrors();
  await noViolations();
});

test("d: drawn at the real wingspan zoomed in, never smaller than the smallest size", async () => {
  const drawn = new Map((await shapesDrawn()).map((one) => [one.id, one]));
  // The size of each one's cell on the ground: wingspan over the share of the cell its wings take.
  assert.ok(Math.abs(drawn.get(LINE[0]).metres - 79.8) < 0.01, "the A380");
  assert.ok(Math.abs(drawn.get(LINE[6]).metres - 11) < 0.01, "the Cessna 172");
  assert.ok(Math.abs(drawn.get(LINE[9]).metres - 11 / 0.65) < 0.01, "the Typhoon: its wings take 0.65 of its cell");
  assert.ok(Math.abs(drawn.get(LINE[11]).metres - 18 / 0.9) < 0.01, "the balloon: no wingspan, its typical size");
  assert.equal(drawn.get(LINE[13]).metres, 35, "the generic plane: 35 m as before");
  const width = (mask) => {
    const xs = [...mask].map((key) => Number(key.split(",")[0]));
    return Math.max(...xs) - Math.min(...xs) + 1;
  };
  // STAGED: an A380 and a Cessna 172 alone over the Atlantic, 40 km apart, pointing to 045 (the flight line's
  // planes stand too close together to be told apart at zoom 9).
  const now = Date.now() / 1000;
  const alone = [["p:~f0a380", "A388", "jet4", 79.8, 40, -40], ["p:~f0c172", "C172", "prop1", 11, 40, -39.5]];
  stage({ t: "upd", now, items: alone.map(([id, code, shape, span, lat, lon]) => [id, 1, lat, lon, 0, null, now, HEADING,
    1, null, span, 0, null, code, null, "airliner", shape]) });
  await until(async () => (await shapesDrawn()).filter((one) => one.id === "p:~f0a380" || one.id === "p:~f0c172")
    .length === 2, "the two staged planes are not drawn");
  const lines = [];
  for (const zoom of [9, 12, 17]) {
    const sizes = [];
    for (const [id, , shape, span, lat, lon] of alone) {
      await goTo(lon, lat, zoom);
      const at = await whereIs(id);
      const wings = Math.max(minPixels(zoom) * at.scale, span / at.metresPerPixel);
      const { mask } = await planeMask(id, Math.ceil(wings) + 8, `d-zoom-${zoom}-${shape}`);
      // What its own drawing at that size, turned the same way, spans across the screen.
      const expected = width((await shapeMasks(wings * CELL_OVER_SHAPE, HEADING, at.scale))[shape]);
      const across = width(mask);
      sizes.push(across);
      lines.push(`zoom ${zoom} ${shape}: wings ${wings.toFixed(0)} px, ${across} px across (its drawing ${expected})`);
      assert.ok(Math.abs(across - expected) <= Math.max(3, 0.15 * expected),
        `zoom ${zoom}, ${shape}: ${across} px across, ${expected} expected`);
    }
    if (zoom === 17) assert.ok(sizes[0] > 4 * sizes[1], "zoomed far in, the A380 is many times the Cessna");
    if (zoom === 9) assert.ok(Math.abs(sizes[0] - sizes[1]) <= 3, "at zoom 9 both are drawn at the smallest size");
  }
  console.log(`drawn sizes: ${lines.join("; ")}`);
  await page.evaluate(() => window.__maats.fleet.remove(["p:~f0a380", "p:~f0c172"]));
  noErrors();
});

test("e: the hover card and the details name the shape; hover, picking and tracking work as before", async () => {
  await goTo(...LINE_MIDDLE, 14.5);
  for (const [n, id] of LINE.entries()) {
    const at = await whereIs(id);
    await page.mouse.move(at.x, at.y);
    await until(async () => (await page.isVisible("#hover-card"))
      && (await text("#hover-card .card-name")) === CALLSIGNS[n], `no hover card for ${CALLSIGNS[n]}`);
    const rows = await page.$$eval("#hover-card dl.pairs dt", (dts) => dts.map((dt) => [dt.textContent,
      dt.nextElementSibling?.textContent]));
    assert.deepEqual(rows[0], ["Shape", WORDS[n]], `${CALLSIGNS[n]}'s hover card`);
    assert.match(await text("#hover-card .card-kind"), /^Plane, /);
    if (n === 0 || n === 8) await save(`e-hover-${SHAPES[n]}`);
    // The fleet's own pick finds it, in its shapes' layer.
    const picked = await page.evaluate(([x, y]) => {
      const { map, fleet } = window.__maats;
      const corner = map.getContainer().getBoundingClientRect();
      const info = fleet.overlay.pickObject({ x: x - corner.left, y: y - corner.top, radius: 5 });
      return info ? { layer: info.layer.id, index: info.index } : null;
    }, [at.x, at.y]);
    assert.equal(picked?.layer, "planes-shapes", `${CALLSIGNS[n]} is not picked in planes-shapes`);
  }
  await page.mouse.move(5, 400);
  await until(() => page.isHidden("#hover-card"), "the hover card stayed");
  // Tracking: a click selects and follows; the details name the shape right after "Class".
  for (const n of [0, 8, 11, 12, 13]) {
    await goTo(...LINE_MIDDLE, 14.5);
    const at = await whereIs(LINE[n]);
    await page.mouse.click(at.x, at.y);
    await until(() => page.evaluate((id) => window.__maats.fleet.selectedId === id, LINE[n]),
      `${CALLSIGNS[n]} was not selected`);
    await until(async () => (await page.$$eval("#details-fields dt", (dts) => dts.map((dt) => dt.textContent)))
      .includes("Shape"), `no Shape row for ${CALLSIGNS[n]}`);
    const labels = await page.$$eval("#details-fields dt", (dts) => dts.map((dt) => dt.textContent));
    const values = await page.$$eval("#details-fields dd", (dds) => dds.map((dd) => dd.textContent));
    assert.equal(labels.indexOf("Shape"), labels.indexOf("Class") + 1, `${CALLSIGNS[n]}: ${labels.join(", ")}`);
    assert.equal(values[labels.indexOf("Shape")], WORDS[n]);
    assert.match(await text("#details-kind"), /^Plane/);
    assert.equal(await page.evaluate(() => window.__maats.fleet.following), true);
    if (n === 0) await save("e-tracking-jet4");
    await page.evaluate(() => window.__maats.bus.emit("fleet:select", null));
    await until(() => page.isHidden("#details"), "the details panel stayed open");
  }
  noErrors();
});

test("f: the plane filter still hides and shows; a plane from an older engine is the generic plane", async () => {
  await goTo(...LINE_MIDDLE, 14.5);
  const military = [LINE[5], LINE[9], LINE[12]];
  await page.evaluate(() => window.__maats.bus.emit("plane-filter:set", { kind: { except: ["military"] } }));
  await until(async () => {
    const shown = new Set((await shapesDrawn()).map((one) => one.id));
    return military.every((id) => !shown.has(id)) && LINE.filter((id) => !military.includes(id)).every((id) => shown.has(id));
  }, "the filter did not hide just the military planes of the line");
  const at = await whereIs(LINE[9]);
  await page.mouse.move(at.x, at.y);
  await sleep(400);
  assert.ok(await page.isHidden("#hover-card"), "a hidden plane can still be pointed at");
  await save("f-military-hidden");
  await page.evaluate(() => window.__maats.bus.emit("plane-filter:set", {}));
  await until(async () => (await shapesDrawn()).filter((one) => LINE.includes(one.id)).length === LINE.length,
    "the line did not come back");
  await page.mouse.move(5, 400);
  // STAGED: a plane as an engine older than the shapes sends it (16 positions), beside the line.
  const now = Date.now() / 1000;
  stage({ t: "upd", now, items: [["p:~f0ad16", 1, 60.3765, 25.1165, 0, null, now, 45, 1, "OLDENG1", 35.8, 0,
    null, "A320", null, "airliner"]] });
  await until(async () => (await shapesDrawn()).some((one) => one.id === "p:~f0ad16"), "the staged plane is not drawn");
  assert.equal((await shapesDrawn()).find((one) => one.id === "p:~f0ad16").shape, "generic");
  const old = await whereIs("p:~f0ad16");
  await page.mouse.move(old.x, old.y);
  await until(async () => (await page.isVisible("#hover-card")) && (await text("#hover-card .card-name")) === "OLDENG1",
    "no hover card for the older engine's plane");
  // As the details panel, the hover card has no "Shape" row when the engine sends no shapes at all. The
  // made-up fleet's engine does send them, so the store keeps position 16 (null): "Not known".
  const first = await page.$eval("#hover-card dl.pairs dt", (dt) => [dt.textContent, dt.nextElementSibling.textContent]);
  assert.deepEqual(first, ["Shape", "Not known"]);
  await page.mouse.move(5, 400);
  await page.evaluate(() => window.__maats.fleet.remove(["p:~f0ad16"]));
  noErrors();
});

test("g: 10,000 made-up planes of every shape cost no more frames (printed)", async () => {
  // STAGED: 10,000 made-up planes, 3,000 of them in a box of 1.5 by 1 degrees round (50.5, 8.5), sent as one "upd".
  const kinds = [["A388", "jet4", 79.8, 1], ["B77W", "widebody", 64.8, 1], ["A320", "jet2", 35.8, 1],
    ["CRJ9", "rearjet", 24.9, 1], ["AT76", "turboprop2", 27.1, 1], ["C30J", "turboprop4", 40.4, 4],
    ["C172", "prop1", 11, 2], ["DA42", "twinprop", 13.4, 2], ["EC35", "helicopter", 10.2, 3], ["EUFI", "fighter", 11, 4],
    ["GLID", "glider", 15, 2], ["BALL", "balloon", null, 0], ["Q9", "drone", 20, 4], [null, null, null, 0]];
  const sentAt = Date.now() / 1000;
  let seed = 7;
  const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const made = [];
  for (let i = 0; i < 10000; i++) {
    const [code, shape, span, cls] = kinds[i % kinds.length];
    const dense = i < 3000;
    made.push([`p:~f${i.toString(16).padStart(5, "0")}`, 1, dense ? 50 + random() : -60 + random() * 130,
      dense ? 7.75 + random() * 1.5 : -170 + random() * 340, 100 + random() * 400, random() * 360, sentAt, null, cls,
      `MADE${i}`, span, Math.round(random() * 45000), null, code, null, "airliner", shape]);
  }
  const held = await page.evaluate(() => window.__maats.fleet.size().planes);
  stage({ t: "upd", now: sentAt, items: made });
  await until(async () => (await page.evaluate(() => window.__maats.fleet.size().planes)) >= held + 9900,
    "the made-up planes did not arrive", 20000);
  const busy = (seconds) => page.evaluate((seconds) => new Promise((resolve) => {
    const tape = window.__frameTape;
    tape.costs = [];
    tape.on = true;
    setTimeout(() => {
      tape.on = false;
      const costs = [...tape.costs].sort((a, b) => a - b);
      const at = (share) => costs[Math.min(costs.length - 1, Math.floor(share * costs.length))];
      resolve({ frames: costs.length, median: at(0.5), p95: at(0.95) });
    }, seconds * 1000);
  }), seconds);
  const heap = () => page.evaluate(() => {
    window.gc?.();
    return { bytes: performance.memory?.usedJSHeapSize ?? null, collected: typeof window.gc === "function" };
  });
  const round = (value) => Math.round(value * 100) / 100;
  const results = {};
  for (const [name, center, zoom] of [["dots, zoom 2", [10, 30], 2], ["shapes, zoom 9", [8.5, 50.5], 9],
    ["shapes, zoom 12", [8.5, 50.5], 12]]) {
    await goTo(...center, zoom);
    await sleep(1000);
    const gaps = await frameTimes(page, 3);
    const work = await busy(4);
    results[name] = { gaps, work };
    await save(`g-${name.replace(/[ ,]+/g, "-")}`);
  }
  // The heap over twelve seconds of shapes moving: what each frame leaves behind is collected, nothing grows.
  await goTo(8.5, 50.5, 9);
  await sleep(1000);
  const start = await heap();
  await sleep(12000);
  const end = await heap();
  const growth = start.bytes !== null && end.bytes !== null ? (end.bytes - start.bytes) / 1024 : null;
  console.log(`10,000 made-up planes of every shape (and the made-up fleet): ${Object.entries(results).map(([name, r]) =>
    `${name}: gap median ${round(r.gaps.median)} ms (99 in 100 under ${round(r.gaps.p99)} ms), work per frame median `
    + `${round(r.work.median)} ms (95 in 100 under ${round(r.work.p95)} ms)`).join("; ")}`);
  console.log(`the heap over 12 s at zoom 9: ${growth === null ? "not measured" : `${Math.round(growth)} KB`}`
    + `${start.collected ? " (collected before each reading)" : ""}`);
  for (const [name, r] of Object.entries(results)) {
    assert.ok(r.work.median < 8, `${name}: a frame's work takes ${r.work.median} ms`);
    assert.ok(r.gaps.median < 34, `${name}: frames ${r.gaps.median} ms apart`);
  }
  if (growth !== null && start.collected) assert.ok(growth < 4096, `the heap grew by ${Math.round(growth)} KB in 12 s`);
  await page.evaluate(() => {
    const ids = Array.from({ length: 10000 }, (_, i) => `p:~f${i.toString(16).padStart(5, "0")}`);
    window.__maats.fleet.remove(ids);
  });
  nothingLeftThisPc();
  noErrors();
  await noViolations();
});
