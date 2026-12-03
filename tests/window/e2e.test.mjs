// The window tests: the real engine with the fake fleet, the real page in
// headless Edge, the small real map pack in tests/data. The steps run in
// order and share one page, as a person using the window would.
//
//   cd window && npm run test:window
//
// Every step saves a screenshot to tests/artifacts/window/.

import assert from "node:assert/strict";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  findLoneObject, frameTimes, freePort, goTo, launchBrowser, mapSettled, openPage, pictureFacts, shot,
  sleep, startTestEngine, stopEngine, TEST_HOME, whereOnScreen,
} from "./harness.mjs";

const FOLDER = "window";
const VIEWPORT = { width: 1600, height: 900 };
const KNOT_MS = 1852 / 3600;
const SINGAPORE = [103.85, 1.2];

let port, engine, browser, page, external, errors, items;

const fleet = (expression) => page.evaluate(`window.__maats.fleet.${expression}`);
const save = (name, locator) => shot(page, FOLDER, name, locator);
const mapOnly = () => page.locator("#map");

/** A number shown in the interface, such as "3,000" or "3 000". */
const shownNumber = async (selector) => Number((await page.textContent(selector)).replace(/\D/g, ""));

const onScreen = (id) => whereOnScreen(page, items, id);
const loneObject = (kind, zoom) => findLoneObject(page, items, kind, zoom);

function noExternalRequests() {
  assert.deepEqual(external, [], "the page asked for something outside this machine");
}

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  // Settings saved by an earlier run would change the style the page starts in.
  rmSync(join(TEST_HOME, "settings.json"), { force: true });
  port = await freePort();
  engine = await startTestEngine(port);
  browser = await launchBrowser();
  ({ page, external, errors, items } = await openPage(browser, port, VIEWPORT));
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
});

test("a: the window starts empty, with both toolbars and both strips", async () => {
  await mapSettled(page);
  for (const id of ["toolbar-left", "toolbar-right", "strip-top", "strip-bottom", "map"]) {
    assert.ok(await page.isVisible(`#${id}`), `#${id} is not visible`);
  }
  assert.ok(await page.isHidden("#details"));
  assert.ok(await page.isHidden("#hover-card"));
  assert.ok(await page.isVisible("#start-hint"));
  for (const layer of ["ships", "planes"]) {
    assert.equal(await page.getAttribute(`#toolbar-left [data-layer="${layer}"]`, "aria-pressed"), "false");
  }
  assert.deepEqual(await fleet("size()"), { ships: 0, planes: 0 });
  assert.equal(items.size, 0, "the engine sent objects before any layer was on");
  assert.match(await page.textContent("#link-text"), /connected/i);
  assert.ok(await page.isHidden("#no-map"), "the interface says no map is installed");

  // The toolbars sit beside the map, not on it.
  const box = async (selector) => page.locator(selector).boundingBox();
  const [left, map, right] = [await box("#toolbar-left"), await box("#map"), await box("#toolbar-right")];
  assert.ok(left.x + left.width <= map.x + 0.5 && map.x + map.width <= right.x + 0.5);

  // The Tab key stops on the map once, not also on the fleet's canvas lying over it.
  const stops = await page.evaluate(() => [...document.querySelectorAll("#map canvas")]
    .filter((canvas) => canvas.tabIndex >= 0).length);
  assert.equal(stops, 1);

  await save("a-empty-start");
  noExternalRequests();
});

test("b: the four map styles draw real tiles with labels from the pack", async () => {
  await goTo(page, 8, 48, 4.2);
  const pictures = {};
  for (const style of ["ops", "dark", "light", "neon"]) {
    await page.click(`#toolbar-right [data-style="${style}"]`);
    await mapSettled(page);
    assert.equal(await page.getAttribute(`#toolbar-right [data-style="${style}"]`, "aria-pressed"), "true");
    const drawn = await page.evaluate(() => {
      const { map } = window.__maats;
      const symbols = map.getStyle().layers.filter((layer) => layer.type === "symbol").map((layer) => layer.id);
      return {
        labels: map.queryRenderedFeatures({ layers: symbols }).length,
        shapes: map.queryRenderedFeatures().length,
      };
    });
    assert.ok(drawn.shapes > 100, `${style}: only ${drawn.shapes} map features drawn`);
    assert.ok(drawn.labels >= 5, `${style}: only ${drawn.labels} labels drawn`);
    pictures[style] = await save(`b-style-${style}`, mapOnly());
    const facts = await pictureFacts(page, pictures[style]);
    assert.ok(facts.colours > 200, `${style}: the map has only ${facts.colours} colours`);
  }
  const dark = await pictureFacts(page, pictures.dark, pictures.light);
  const light = await pictureFacts(page, pictures.light);
  assert.ok(light.brightness > dark.brightness + 60, "the light style is not lighter than the dark one");
  assert.ok(dark.changed > 0.9, "light and dark look the same");
  const ops = await pictureFacts(page, pictures.ops, pictures.dark);
  assert.ok(ops.changed > 0.3, "ops and dark look the same");

  // The style chosen last is the one saved.
  const state = await page.evaluate(() => fetch("/api/state").then((reply) => reply.json()));
  assert.equal(state.settings.map_style, "neon");
  // Neon is its own look: warm sand and a teal sea, not like light, dark or ops.
  const colours = await page.evaluate(() => {
    const { map } = window.__maats;
    return {
      sea: map.getPaintProperty("background", "background-color"),
      land: map.getPaintProperty("earth", "fill-color"),
      tone: map.getContainer().dataset.tone,
    };
  });
  assert.deepEqual(colours, { sea: "#0b5d78", land: "#f1dfbf", tone: "neon" });
  const neon = await pictureFacts(page, pictures.neon, pictures.light);
  assert.ok(neon.changed > 0.5, "neon and light look the same");
  await page.keyboard.press("3");
  await mapSettled(page);
  await page.keyboard.press("4");
  await mapSettled(page);
  assert.equal(await page.getAttribute('#toolbar-right [data-style="neon"]', "aria-pressed"), "true");
  await page.keyboard.press("1");
  await mapSettled(page);
  await save("b-style-ops-full-window");
  noExternalRequests();
});

test("c: ships and planes on: the counts shown match the fleet", async () => {
  await goTo(page, 10, 25, 1.6);
  const before = await save("c-before-layers", mapOnly());
  await page.click('#toolbar-left [data-layer="ships"]');
  await page.click('#toolbar-left [data-layer="planes"]');
  await page.waitForFunction(() => {
    const size = window.__maats.fleet.size();
    return size.ships === 3000 && size.planes === 1500;
  });
  // The counters are refreshed once a second.
  await page.waitForFunction(() => document.querySelector('output[data-count="planes"]').textContent !== "0"
    && document.querySelector('output[data-count="ships"]').textContent !== "0");
  const size = await fleet("size()");
  assert.equal(await shownNumber('output[data-count="ships"]'), size.ships);
  assert.equal(await shownNumber('output[data-count="planes"]'), size.planes);
  assert.equal(await shownNumber('#toolbar-left [data-layer="ships"] .tool-value'), size.ships);
  assert.equal(await shownNumber('#toolbar-left [data-layer="planes"] .tool-value'), size.planes);
  assert.ok(await shownNumber('output[data-count="shipsInView"]') > 1000);
  assert.ok(await shownNumber('output[data-count="planesInView"]') > 500);
  assert.equal(items.size, size.ships + size.planes);
  assert.ok(await page.isHidden("#start-hint"));
  assert.match(await page.textContent("#credits"), /Test data/);
  assert.equal(await page.locator('#sources li[data-state="live"]').count(), 2);

  const after = await save("c-both-layers-on", mapOnly());
  const facts = await pictureFacts(page, before, after);
  assert.ok(facts.changed > 0.004, "switching the layers on changed almost nothing on the map");
  await save("c-both-layers-on-full-window");
  noExternalRequests();
});

test("d: objects glide: no jump, also when a new report arrives", async () => {
  const moving = (kind, minKnots) => [...items.values()]
    .filter((item) => item[1] === kind && item[4] >= minKnots && item[5] !== null && Math.abs(item[2]) < 70)
    .slice(0, 6).map((item) => item[0]);
  const ids = [...moving(1, 300), ...moving(0, 10)];
  assert.equal(ids.length, 12);

  // Every 100 ms for 20 seconds: where each object is drawn and which report it is drawn from.
  const tracks = await page.evaluate((ids) => new Promise((resolve) => {
    const { fleet } = window.__maats;
    const tracks = ids.map((id) => ({ id, samples: [] }));
    const started = performance.now();
    const timer = setInterval(() => {
      const time = performance.now();
      for (const track of tracks) {
        const position = fleet.positionOf(track.id);
        const item = fleet.itemOf(track.id);
        if (position && item) track.samples.push({ time, lon: position[0], lat: position[1], ts: item[6], knots: item[4] });
      }
      if (time - started >= 20000) {
        clearInterval(timer);
        resolve(tracks);
      }
    }, 100);
  }), ids);

  const metres = (a, b) => {
    const rad = Math.PI / 180;
    const x = (b.lon - a.lon) * rad * Math.cos((a.lat + b.lat) / 2 * rad);
    return 6371008.8 * Math.hypot(x, (b.lat - a.lat) * rad);
  };
  let reportsSeen = 0, stepsChecked = 0, worstRatio = 0, worstAtReport = 0;
  const lines = [];
  for (const { id, samples } of tracks) {
    // An object whose trip ended during the 20 seconds is no use here.
    if (samples.length < 190) continue;
    let reports = 0, worst = 0, afterReport = 0;
    for (let i = 1; i < samples.length; i++) {
      const [a, b] = [samples[i - 1], samples[i]];
      const expected = Math.max(a.knots, b.knots) * KNOT_MS * (b.time - a.time) / 1000;
      const ratio = metres(a, b) / expected;
      // "A few times the expected movement": a jump to a new report would be tens of times.
      assert.ok(ratio < 3, `${id} moved ${metres(a, b).toFixed(1)} m in one sample, `
        + `${ratio.toFixed(1)} times what its speed allows`);
      worst = Math.max(worst, ratio);
      // The second after a report is when a jump would show.
      if (samples.slice(Math.max(0, i - 10), i + 1).some((s) => s.ts !== b.ts)) afterReport = Math.max(afterReport, ratio);
      if (a.ts !== b.ts) reports++;
      stepsChecked++;
    }
    assert.ok(metres(samples[0], samples.at(-1)) > 0, `${id} did not move at all`);
    reportsSeen += reports;
    worstRatio = Math.max(worstRatio, worst);
    worstAtReport = Math.max(worstAtReport, afterReport);
    lines.push(`${id}: ${reports} reports, largest step ${worst.toFixed(2)}x expected`);
  }
  console.log(`motion: ${lines.length} objects, ${stepsChecked} steps, ${reportsSeen} new reports; `
    + `largest step ${worstRatio.toFixed(2)}x expected, ${worstAtReport.toFixed(2)}x in the second after a report`);
  for (const line of lines) console.log(`  ${line}`);
  assert.ok(lines.length >= 8, "too many of the sampled objects disappeared");
  assert.ok(reportsSeen >= 5, "no new reports arrived while sampling, so the slide was not tested");
  await save("d-after-motion-sampling");
  noExternalRequests();
});

test("e: frame rate with both layers on", async () => {
  const world = await frameTimes(page, 5);
  await save("e-frames-world");
  await goTo(page, ...SINGAPORE, 8.5);
  const inView = await shownNumber('output[data-count="shipsInView"]');
  const port = await frameTimes(page, 5);
  await save("e-frames-busy-port");
  // Panning is the hard case: the map redraws every frame as well.
  await page.evaluate(([lon, lat]) => window.__maats.map.easeTo(
    { center: [lon + 2, lat + 1], duration: 5000, easing: (t) => t }), SINGAPORE);
  const panning = await frameTimes(page, 5);
  const line = (name, f) => `${name}: median ${f.median.toFixed(1)} ms, 99th percentile ${f.p99.toFixed(1)} ms, `
    + `worst ${f.worst.toFixed(1)} ms over ${f.frames} frames`;
  console.log(line("frames, world zoom, 4,500 objects", world));
  console.log(line(`frames, Singapore at zoom 8.5 (${inView} ships in view)`, port));
  console.log(line("frames, panning from Singapore", panning));
  assert.ok(inView > 20, "the busy port is not busy");
  for (const [name, f] of [["world", world], ["port", port], ["panning", panning]]) {
    assert.ok(f.median <= 20, `${name}: the median frame took ${f.median.toFixed(1)} ms`);
  }
  noExternalRequests();
});

test("f: hovering shows the card of the object under the pointer", async () => {
  const id = await loneObject(1, 8);
  await mapSettled(page);
  const at = await onScreen(id);
  await page.mouse.move(at.x - 80, at.y - 80);
  await page.mouse.move(at.x, at.y, { steps: 8 });
  await page.waitForSelector("#hover-card", { state: "visible" });
  const hovered = await page.evaluate(() => window.__maats.bus.latest("fleet:hover"));
  assert.equal(hovered.id, id);
  const item = await fleet(`itemOf(${JSON.stringify(id)})`);
  assert.equal(await page.textContent("#hover-card .card-name"), item[9]);
  assert.match(await page.textContent("#hover-card .card-kind"), /^Plane, /);
  assert.match(await page.textContent("#hover-card"), new RegExp(`${item[4].toFixed(1)} kn`));
  assert.match(await page.textContent("#hover-card"), /Altitude/);

  // The card is whole, on screen, and not under the pointer.
  const card = await page.locator("#hover-card").boundingBox();
  assert.ok(card.x >= 0 && card.y >= 0 && card.x + card.width <= VIEWPORT.width && card.y + card.height <= VIEWPORT.height);
  assert.ok(!(at.x >= card.x && at.x <= card.x + card.width && at.y >= card.y && at.y <= card.y + card.height));
  await save("f-hover-card");

  await page.mouse.move(at.x - 120, at.y - 90, { steps: 4 });
  await page.waitForSelector("#hover-card", { state: "hidden" });
  // Straight from the object onto a toolbar: the card must not stay behind.
  await page.mouse.move(at.x, at.y, { steps: 4 });
  await page.waitForSelector("#hover-card", { state: "visible" });
  await page.mouse.move(40, 300);
  await page.waitForSelector("#hover-card", { state: "hidden" });
  noExternalRequests();
});

test("g: clicking follows the object, draws its trail and opens the details; Escape lets go", async () => {
  const id = await loneObject(1, 6.5);
  await mapSettled(page);
  // Off-centre first, so that following has to move the map.
  await page.evaluate(() => window.__maats.map.panBy([260, 140], { animate: false }));
  await mapSettled(page);
  const at = await onScreen(id);
  await page.mouse.move(at.x, at.y, { steps: 5 });
  await page.mouse.click(at.x, at.y);

  await page.waitForSelector("#details", { state: "visible" });
  assert.equal(await fleet("selectedId"), id);
  assert.equal(await fleet("following"), true);
  const item = await fleet(`itemOf(${JSON.stringify(id)})`);
  await page.waitForFunction(() => document.querySelectorAll("#details-fields dt").length > 0);
  assert.equal(await page.textContent("#details-title"), item[9]);
  assert.match(await page.textContent("#details-kind"), /^Plane/);
  const labels = await page.locator("#details-fields dt").allTextContents();
  assert.ok(labels.length >= 8, `the details show only ${labels.length} fields`);
  assert.match(await page.textContent("#details-position"), /Latitude.*Longitude/s);
  assert.match(await page.textContent("#details-data"), /Last report.*Test planes/s);
  // Each fact is shown once: speed and the time of the last report are not repeated.
  const allLabels = await page.locator("#details dt").allTextContents();
  assert.equal(allLabels.filter((label) => /speed$/i.test(label)).length, 2, allLabels.join(", "));
  assert.equal(allLabels.filter((label) => label === "Last report").length, 1);

  // The map follows: the object ends up in the middle of the (now narrower) map.
  await sleep(2500);
  const map = await page.locator("#map").boundingBox();
  const now = await onScreen(id);
  const off = Math.hypot(now.x - (map.x + map.width / 2), now.y - (map.y + map.height / 2));
  assert.ok(off < 4, `the followed object is ${off.toFixed(1)} px from the middle of the map`);
  // The pointer has not moved but the object has left it: its card is gone.
  assert.ok(await page.isHidden("#hover-card"), "the hover card stayed where the object no longer is");
  const details = await page.locator("#details").boundingBox();
  assert.ok(Math.abs(map.x + map.width - details.x) < 1, "the details panel is not docked beside the map");

  // The trail: the engine's record, drawn as a line behind the object.
  const points = await fleet("trailPoints");
  assert.ok(points >= 10, `the trail has only ${points} points`);
  const selected = await save("g-selected-map", mapOnly());
  await save("g-selected-details-and-trail");

  // It reports every 2 seconds while followed, and the trail grows.
  await sleep(4500);
  assert.ok(await fleet("trailPoints") > points, "the trail did not grow while following");

  // Dragging the map lets go of the camera but keeps the object selected.
  await page.mouse.move(map.x + 200, map.y + 200);
  await page.mouse.down();
  await page.mouse.move(map.x + 320, map.y + 260, { steps: 6 });
  await page.mouse.up();
  assert.equal(await fleet("following"), false);
  assert.equal(await fleet("selectedId"), id);
  assert.ok(await page.isVisible("#details"));
  // CHANGED ("Tracking and looking around"): the way back shows, and the first Esc takes it; the next lets go.
  await page.waitForSelector("#map-center", { state: "visible" });
  await save("g-dragged-away-still-selected");

  await page.keyboard.press("Escape");
  await page.waitForFunction(() => window.__maats.fleet.following, null, { timeout: 4000 });
  await page.keyboard.press("Escape");
  await page.waitForSelector("#details", { state: "hidden" });
  assert.equal(await fleet("selectedId"), null);
  assert.equal(await fleet("trailPoints"), 0);

  // Same view with and without the selection: the ring and the trail are what differs.
  await page.evaluate((id) => window.__maats.bus.emit("fleet:select", { id }), id);
  await sleep(2500);
  const withTrail = await save("g-trail", mapOnly());
  await page.keyboard.press("Escape");
  await page.waitForSelector("#details", { state: "hidden" });
  await sleep(300);
  const without = await save("g-let-go", mapOnly());
  const facts = await pictureFacts(page, withTrail, without);
  assert.ok(selected.length > 0 && facts.changed > 0.0003, "nothing was drawn for the selection");
  noExternalRequests();
});

test("h: switching the layers off removes the objects", async () => {
  await goTo(page, 10, 25, 1.6);
  await page.click('#toolbar-left [data-layer="ships"]');
  await page.waitForFunction(() => window.__maats.fleet.size().ships === 0);
  assert.equal((await fleet("size()")).planes, 1500);
  assert.equal(await page.textContent('#toolbar-left [data-layer="ships"] .tool-value'), "off");
  await sleep(1100);
  await save("h-planes-only");
  await page.keyboard.press("p");
  await page.waitForFunction(() => window.__maats.fleet.size().planes === 0);
  // The window empties a layer as soon as it is switched off; the engine's "gone" follows.
  for (let waited = 0; items.size > 0 && waited < 3000; waited += 50) await sleep(50);
  assert.equal(items.size, 0, 'the engine did not send "gone" for everything');
  assert.equal(await page.getAttribute('#toolbar-left [data-layer="planes"]', "aria-pressed"), "false");
  assert.ok(await page.isVisible("#start-hint"));
  await sleep(300);
  const empty = await save("h-layers-off", mapOnly());

  // Nothing is left on the map: it looks as it does with the layers never switched on.
  await sleep(1200);
  const again = await save("h-layers-off-later", mapOnly());
  assert.equal((await pictureFacts(page, empty, again)).changed, 0);
  noExternalRequests();
});

test("i: the interface shows a lost engine and recovers when it is back", async () => {
  await page.click('#toolbar-left [data-layer="planes"]');
  await page.waitForFunction(() => window.__maats.fleet.size().planes === 1500);
  await stopEngine(engine);
  await page.waitForSelector('#link[data-link="down"]');
  assert.match(await page.textContent("#link-text"), /lost/i);
  // What was known stays on the map; it is the strip that says it is stale.
  assert.equal((await fleet("size()")).planes, 1500);
  // A switch cannot reach the engine now, so it must not pretend to work.
  await page.keyboard.press("p");
  await page.keyboard.press("s");
  await sleep(300);
  assert.equal((await fleet("size()")).planes, 1500);
  assert.equal(await page.getAttribute('#toolbar-left [data-layer="planes"]', "aria-pressed"), "true");
  assert.equal(await page.getAttribute('#toolbar-left [data-layer="ships"]', "aria-pressed"), "false");
  await save("i-connection-lost");

  engine = await startTestEngine(port);
  await page.waitForSelector('#link[data-link="up"]', { timeout: 15000 });
  // A new engine has no layers on: the window takes that over and empties the map.
  await page.waitForFunction(() => window.__maats.fleet.size().planes === 0);
  await page.waitForSelector('#toolbar-left [data-layer="planes"][aria-pressed="false"]');
  await page.click('#toolbar-left [data-layer="ships"]');
  await page.waitForFunction(() => window.__maats.fleet.size().ships === 3000);
  await sleep(1100);
  await save("i-recovered");
  noExternalRequests();
});

test("the page reported no errors of its own", () => {
  // Chromium logs every failed request as a console error: while the engine
  // was stopped in step i those are expected, anything else is not.
  const own = errors.filter((text) => !/ERR_CONNECTION_REFUSED|WebSocket connection to|Failed to fetch/.test(text));
  assert.deepEqual(own, []);
  noExternalRequests();
});
