// Ports and airports on the map (docs/ARCHITECTURE.md, "Ports and airports on
// the map"): the real page in headless Edge against the real engine with
// --source fake, whose made-up place list (engine/data/fake_places.json) holds
// made-up airports with made-up runways (one large one by the made-up fleet's
// Helsinki, two by the 180 degree line) and made-up ports of every size (one
// inland, two by the 180 degree line).
//
//   - the two switches under Hazards, keys O and A, off at the start, nothing
//     asked; the left toolbar still fits at 1000 x 560 and 3840 x 560; on and off remembered;
//   - the marks by zoom: the large ones from 4, names one zoom later (an
//     airport's code with its mark); the outlines in the map's own style, under
//     the place names and the borders, shown only while Airports is on;
//   - the airport card: its facts and runways, the planes near, Arriving and
//     Leaving (each row selects its plane), Wikipedia and the official site
//     opened by the engine (its fake notes the address and opens nothing);
//   - the port card: the ships near and the ships that name it (a row selects
//     its ship); a plane's planned destination, clickable as a ship's is;
//   - the flat map across the 180 degree line, and the globe (nothing behind
//     the ball drawn where it could be picked);
//   - the frame times with the made-up fleet: the same with and without them;
//   - switched off, everything goes; no page-policy violation, nothing left this PC.
//
// A data folder of its own (a COPY of the test map pack, deleted afterwards).
// Every place, runway and address here is made up. Screenshots go to
// tests/artifacts/ports/.
//
//   cd window && npm run test:window

import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  frameTimes, freePort, goTo, launchBrowser, LOOK_KEYS, mapSettled, openPage, shot, sleep, startTestEngine, stopEngine,
  TEST_HOME, tinyPacks,
} from "./harness.mjs";

const FOLDER = "ports";
const VIEWPORT = { width: 1366, height: 768 };
const PORTS = '#toolbar-left [data-layer="ports"]';
const AIRPORTS = '#toolbar-left [data-layer="airports"]';

let port, home, engine, browser, page, external, errors;
const asked = { infra: 0, cards: 0, open: [] };

async function prepare(p) {
  await p.addInitScript(() => {
    window.__policy = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      window.__policy.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
  });
  p.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/infra") asked.infra++;
    if (url.pathname.startsWith("/api/infra/")) asked.cards++;
    if (url.pathname === "/api/open") asked.open.push(request.postDataJSON());
  });
}

// ---------------------------------------------------------------- helpers

const text = async (selector) => ((await page.textContent(selector)) ?? "").replace(/\s+/g, " ").trim();
const attr = (selector, name) => page.getAttribute(selector, name);
const probe = (what) => page.evaluate((what) => window.__maats.infra[what](), what);
const marks = () => probe("marks");
const markOf = async (id) => (await marks()).find((mark) => mark.id === id);
const engineState = () => page.evaluate(async () => (await (await fetch("/api/state")).json()));
const pointerAway = () => page.mouse.move(30, 700);

async function until(happened, complaint, ms = 15000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, typeof complaint === "function" ? await complaint() : complaint);
    await sleep(50);
  }
}

const ask = (method, path, body) => page.evaluate(async ([method, path, body]) => {
  const reply = await fetch(path, { method, headers: { "Content-Type": "application/json" },
    body: body === null ? undefined : JSON.stringify(body) });
  return { status: reply.status, body: reply.status === 204 ? null : await reply.json() };
}, [method, path, body ?? null]);

async function layer(key, id, on) {
  if ((await engineState()).layers[id] === on) return;
  await pointerAway();
  await page.keyboard.press(key);
  await until(async () => (await engineState()).layers[id] === on, `${id} did not go ${on ? "on" : "off"}`);
}

/** Goes there, and waits until the marks of that view are in. */
async function look(lon, lat, zoom, wanted = []) {
  await goTo(page, lon, lat, zoom);
  await until(async () => {
    const ids = (await marks()).map((mark) => mark.id);
    return wanted.every((id) => ids.includes(id));
  }, async () => `not drawn at ${lon}, ${lat}, zoom ${zoom}: ${wanted} (drawn: ${JSON.stringify((await marks()).map((m) => m.id))})`);
  await sleep(300);
}

async function globe(on) {
  if ((await attr("#globe-toggle", "aria-pressed")) !== String(on)) await page.click("#globe-toggle");
  await until(async () => (await page.evaluate(() => window.__maats.globe().projection)) === (on ? "globe" : "mercator"),
    "the projection did not change");
  await pointerAway();
  await mapSettled(page);
}

/** Every mark in view that stands alone, picked where the probe says it is drawn; behind the ball, none. */
const alignment = () => page.evaluate(() => {
  const m = window.__maats;
  const corner = m.map.getContainer().getBoundingClientRect();
  const width = m.map.getCanvas().clientWidth, height = m.map.getCanvas().clientHeight;
  const ball = m.globe().projection === "globe";
  const all = m.infra.marks().map((mark) => ({ mark, x: mark.x - corner.left, y: mark.y - corner.top,
    near: m.nearSide(mark.lon, mark.lat) }))
    .filter((one) => one.x > 12 && one.y > 12 && one.x < width - 12 && one.y < height - 12);
  const near = all.filter((one) => one.near);
  const lone = near.filter((one) => all.every((other) => other === one || Math.hypot(other.x - one.x, other.y - one.y) > 24));
  const pick = (x, y, radius) => m.fleet.overlay.pickObject({ x, y, radius, layerIds: ["infra-halo"] })?.object ?? null;
  const misses = lone.filter((one) => pick(one.x, one.y, 2)?.id !== one.mark.id).map((one) => [one.mark.id, one.x, one.y]);
  const far = ball ? all.filter((one) => !one.near) : [];
  const farPicked = far.filter((one) => pick(one.x, one.y, 1)?.id === one.mark.id).map((one) => one.mark.id);
  return { marks: all.length, lone: lone.map((one) => one.mark.id), misses, far: far.length, farPicked };
});

/** Clicks a mark where it is drawn, and waits for its card. */
async function openCard(id) {
  const mark = await markOf(id);
  assert.ok(mark, `${id} is not drawn`);
  await page.mouse.move(mark.x - 4, mark.y - 4);
  await page.mouse.move(mark.x, mark.y);
  await page.mouse.click(mark.x, mark.y);
  await until(async () => (await attr("#details", "data-form")) === "infra" && !(await page.isHidden("#details")),
    `the card of ${id} did not open`);
  await until(async () => (await text("#infra-title")).length > 0 && (await text("#infra-kind")).length > 0,
    "the card was not filled in");
}

function nothingLeftThisPc() {
  assert.deepEqual(external, [], "the page asked for something outside this machine");
}

// ---------------------------------------------------------------- the tests

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  home = mkdtempSync(join(tmpdir(), "maats-ports-"));
  cpSync(join(TEST_HOME, "packs"), join(home, "packs"), { recursive: true });
  // The made-up satellite map (tests/helpers/tinypacks.py): another look to change to.
  tinyPacks(join(home, "packs"), "satellite-z10:satellite:10");
  port = await freePort();
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  ({ page, external, errors } = await openPage(browser, port, VIEWPORT, prepare));
  await goTo(page, 0, 20, 1.3);
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  if (home) rmSync(home, { recursive: true, force: true });
});

test("a: Ports and Airports are two switches under Hazards, keys O and A, off at the start; nothing is asked; the toolbar fits", async () => {
  const order = await page.$$eval("#toolbar-left .tool", (all) => all.map((one) => one.dataset.layer));
  assert.deepEqual(order, ["ships", "planes", "cameras", "weather", "news", "markets", "races", "hazards", "advisories", "ports", "airports"]);
  for (const [selector, label, key] of [[PORTS, "Ports", "O"], [AIRPORTS, "Airports", "A"]]) {
    assert.equal(await attr(selector, "aria-pressed"), "false");
    assert.equal(await text(`${selector} .tool-value`), "");
    assert.equal(await text(`${selector} .tool-label`), label);
    assert.equal(await attr(selector, "data-keys"), key);
    assert.equal(await attr(selector, "aria-keyshortcuts"), key);
  }
  assert.equal(await text("#toolbar-left .later"), "1 more later");
  // (The start card names no layer and no key any more: it says the map is empty and offers four buttons.)
  assert.equal(await text("#start-words"), "Nothing is on the map yet.");
  const state = await engineState();
  assert.equal(state.layers.ports, false);
  assert.equal(state.layers.airports, false);
  assert.equal(state.settings.ports_on, false);
  assert.equal(state.settings.airports_on, false);
  // Ten switches that look alike, Ports under Hazards (under its Filter row, since 0.3.7) and Airports under Ports.
  const boxes = await page.$$eval("#toolbar-left .tool", (all) => all.map((tool) => {
    const box = tool.getBoundingClientRect();
    return [Math.round(box.width), Math.round(box.height), Math.round(box.top), Math.round(box.bottom)];
  }));
  assert.ok(boxes.every((box) => box[0] === boxes[0][0] && box[1] === boxes[0][1]), `the switches differ: ${JSON.stringify(boxes)}`);
  // Since 0.3.34 the Filter button shares a row with the Outbreaks button (#hazard-tools); the row keeps the gap.
  const filterRow = await page.$eval("#hazard-tools", (row) => {
    const box = row.getBoundingClientRect();
    return { top: Math.round(box.top), below: Math.round(box.bottom + parseFloat(getComputedStyle(row).marginBottom)) };
  });
  assert.ok(Math.abs(filterRow.top - boxes[7][3]) <= 1 && Math.abs(boxes[8][2] - filterRow.below) <= 1
    && Math.abs(boxes[9][2] - boxes[8][3]) <= 1, `not under Hazards and its Filter row: ${JSON.stringify({ boxes, filterRow })}`);
  try {
    for (const size of [{ width: 1000, height: 560 }, { width: 1280, height: 720 }, VIEWPORT, { width: 1920, height: 1080 },
      { width: 3840, height: 560 }]) {
      await page.setViewportSize(size);
      await sleep(300);
      const fits = await page.evaluate(() => {
        const bar = document.getElementById("toolbar-left");
        const edge = bar.getBoundingClientRect();
        const last = bar.querySelector('[data-layer="airports"]').getBoundingClientRect();
        const later = bar.querySelector(".later").getBoundingClientRect();
        return { fits: bar.scrollHeight <= bar.clientHeight, button: last.bottom <= edge.bottom + 0.5 && last.height > 0,
          later: later.bottom <= edge.bottom + 0.5 };
      });
      assert.ok(fits.fits && fits.button && fits.later, `the left toolbar does not fit at ${size.width} x ${size.height}: ${JSON.stringify(fits)}`);
      await shot(page, FOLDER, `a-toolbar-${size.width}x${size.height}`, page.locator("#toolbar-left"));
    }
  } finally {
    await page.setViewportSize(VIEWPORT);
  }
  await sleep(500);
  assert.equal(asked.infra, 0, "the ports and airports were asked for before a layer was switched on");
  assert.deepEqual(await marks(), []);
  // The outlines are in the map's style from the start, hidden.
  const outlines = await probe("outlines");
  assert.ok(outlines.source && outlines.layers.every((one) => one.at >= 0 && !one.visible), JSON.stringify(outlines));
  nothingLeftThisPc();
});

test("b: O brings the ports by zoom, the larger first, each name one zoom after its ring; remembered over a new start", async () => {
  await layer("o", "ports", true);
  await until(async () => (await engineState()).settings.ports_on === true, "on was not saved");
  // Out at the world: nothing drawn, the switch says why.
  await goTo(page, 0, 20, 1.3);
  await until(async () => (await text(`${PORTS} .tool-value`)) === "zoom in", "the switch does not say zoom in");
  // Zoom 4 over the North Sea: only the large port, its ring without its name.
  await look(8.5, 53.5, 4.2, ["n:9000211"]);
  let drawn = await marks();
  assert.deepEqual(drawn.map((mark) => mark.id), ["n:9000211"]);
  assert.equal(drawn[0].label, "", "a large port's name before zoom 5");
  assert.equal(await text(`${PORTS} .tool-value`), "1");
  // Zoom 5: its name.
  await look(8.5, 53.5, 5.2, ["n:9000211"]);
  await until(async () => (await markOf("n:9000211"))?.label === "Grauhafen", "the large port's name did not come at zoom 5");
  // Zoom 6: the medium port inland comes too, without its name; zoom 7 its name.
  await look(7.6, 52.5, 6.2, ["n:9000211", "n:9000212"]);
  assert.equal((await markOf("n:9000212")).label, "");
  assert.ok((await marks()).every((mark) => mark.kind === "port"), "an airport is drawn with Airports off");
  await look(7.6, 52.5, 7.2, ["n:9000212"]);
  await until(async () => (await markOf("n:9000212"))?.label === "Port of Flussheim", "the inland port's name did not come");
  // Zoom 9: every size, the coded ports too; the names that would overlap are left out, the marks stay.
  await look(8.53, 53.56, 9.2, ["n:9000211", "n:9000215", "q:9000108"]);
  drawn = await marks();
  assert.ok(drawn.length >= 3);
  await shot(page, FOLDER, "b-ports-zoom-9");
  // Remembered: put off behind the page's back, then the page opened again switches it on by itself.
  assert.equal((await ask("POST", "/api/layers", { ports: false })).status, 200);
  await page.reload();
  await page.evaluate(() => window.__maats.ready);
  await until(async () => (await attr(PORTS, "aria-pressed")) === "true", "Ports was not remembered");
  assert.equal((await engineState()).layers.ports, true);
  await mapSettled(page);
  nothingLeftThisPc();
});

test("c: A brings the airports: a code from their mark's zoom, the name later; the outlines under the names and borders", async () => {
  await layer("a", "airports", true);
  await until(async () => (await engineState()).settings.airports_on === true, "on was not saved");
  await look(25, 60.3, 4.3, ["a:QQHV"]);
  let mark = await markOf("a:QQHV");
  assert.equal(mark.kind, "airport");
  assert.equal(mark.size, "large");
  assert.equal(mark.label, "QHX", "a large airport's code from zoom 4");
  assert.ok(!(await marks()).some((one) => one.id === "a:QQTH" || one.id === "a:QQ12"), "a smaller airport at zoom 4");
  await look(25, 60.3, 7.2, ["a:QQHV"]);
  await until(async () => (await markOf("a:QQHV"))?.label === "QHX Harjuvik Testfield Airport", "the name did not come at zoom 7");
  // A small airport without scheduled flights is never drawn; the medium one in the Netherlands from 7.
  await look(26.8, 60.5, 9.5, ["q:9000104"]);
  assert.equal(await markOf("a:QQ12"), undefined);
  await look(4.44, 51.96, 7.2, ["a:QQTH"]);
  mark = await markOf("a:QQTH");
  assert.equal(mark.label, "QTX");
  // The outlines: in the map's own style, shown, under the first place name and the first border.
  const outlines = await probe("outlines");
  assert.ok(outlines.layers.every((one) => one.at >= 0 && one.visible), JSON.stringify(outlines));
  for (const one of outlines.layers) {
    if (outlines.firstName >= 0) assert.ok(one.at < outlines.firstName, `${one.id} lies over the place names`);
    if (outlines.firstBorder >= 0) assert.ok(one.at < outlines.firstBorder, `${one.id} lies over the borders`);
  }
  // A change of look keeps them, shown.
  await page.keyboard.press(LOOK_KEYS.satellite);
  await until(async () => (await page.evaluate(() => window.__maats.bus.latest("map:look")?.style)) === "satellite",
    "key 2 did not choose Satellite");
  await mapSettled(page);
  await until(async () => (await probe("outlines")).layers.every((one) => one.at >= 0 && one.visible), "a new look lost them");
  await page.keyboard.press("1");
  await mapSettled(page);
  // Each mark is drawn where the map puts it, and picked there.
  await look(25, 60.3, 7.5, ["a:QQHV"]);
  const facts = await alignment();
  assert.ok(facts.lone.length >= 1, JSON.stringify(facts));
  assert.deepEqual(facts.misses, [], "marks not drawn where the map puts them");
  await shot(page, FOLDER, "c-airport-zoom-7");
  nothingLeftThisPc();
});

test("c2: with Airports remembered, the outlines are shown again after a reload", async () => {
  assert.equal((await engineState()).settings.airports_on, true);
  for (let round = 0; round < 2; round++) {
    await page.reload();
    await page.evaluate(() => window.__maats.ready);
    await until(async () => (await probe("on")).airports === true, "Airports was not remembered");
    await mapSettled(page);
    // (The map's style is built in the same "state" event that brings the switch back.)
    await until(async () => (await probe("outlines")).layers.every((one) => one.at >= 0 && one.visible),
      async () => `the outlines stayed hidden after a reload: ${JSON.stringify(await probe("outlines"))}`, 5000);
  }
  await look(25, 60.3, 7.5, ["a:QQHV"]);
  nothingLeftThisPc();
});

test("d: the airport card: facts, runways, the planes near, Arriving and Leaving; the engine opens its pages", async () => {
  await layer("p", "planes", false);
  await look(24.96, 60.32, 8, ["a:QQHV"]);
  await openCard("a:QQHV");
  assert.equal(await text("#infra-label"), "Airport");
  assert.equal(await text("#infra-title"), "Harjuvik Testfield Airport (QHX / QQHV)");
  assert.equal(await text("#infra-kind"), "Large airport, scheduled flights");
  assert.equal(await text("#infra-where"), "Harjuvik, Finland");
  assert.match(await text("#infra-facts"), /Elevation\s*179 ft \(55 m\)/);
  const runways = await page.$$eval("#infra-runways li", (all) => all.map((one) => one.textContent));
  assert.deepEqual(runways, ["04L/22R: 3,500 m, asphalt, lit", "04R/22L: 3,060 m, asphalt, lit", "15/33: 2,901 m, concrete, lit",
    "08/26: 1,006 m, grass, closed"]);
  assert.equal(await text("#infra-boards"), "Departure and arrival boards are not available from free sources.");
  assert.match(await text("#infra-credit"), /made up/);
  // The planes are off: the card says so, and makes up no counts.
  assert.equal(await text("#infra-planes"), "Switch on Planes to see them.");
  assert.equal(await text("#infra-arriving-words"), "Switch on Planes to see them.");
  assert.equal(await text("#infra-weather"), "Switch on Weather to see it here.");
  // The engine opens its pages: the page holds only the hosts.
  assert.equal(await text("#infra-wikipedia-text"), "Wikipedia (en.wikipedia.org)");
  assert.equal(await text("#infra-site-text"), "Official site (www.harjuvik-airport.example)");
  const html = await page.innerHTML("#infra-form");
  assert.ok(!/https?:\/\//.test(html), "an address reached the card");
  asked.open = [];
  await page.click("#infra-wikipedia");
  await until(async () => (await text("#infra-notice")) === "Opened in your browser.", "Wikipedia was not opened");
  await page.click("#infra-site");
  await until(async () => asked.open.length === 2, "the site was not asked for");
  assert.deepEqual(asked.open, [{ place: "wikipedia:a:QQHV" }, { place: "site:a:QQHV" }]);
  // Planes on: the card is asked again, with the counts and the two lists.
  await layer("p", "planes", true);
  await until(async () => /within 20 km/.test(await text("#infra-planes")), async () => `no plane counts: ${await text("#infra-planes")}`, 20000);
  await until(async () => (await page.$$("#infra-arriving li, #infra-leaving li")).length > 0,
    async () => `no Arriving or Leaving rows: ${await text("#infra-arriving-part")} / ${await text("#infra-leaving-part")}`, 20000);
  await shot(page, FOLDER, "d-airport-card", page.locator("#details"));
  // The rows lie within the card: the distance and altitude at the end of their facts are not cut off.
  const widths = await page.evaluate(() => {
    const form = document.getElementById("infra-form");
    const rows = [...document.querySelectorAll("#infra-arriving .near, #infra-leaving .near")].map((button) => {
      const list = button.closest("ul, ol").getBoundingClientRect();
      const facts = button.querySelector(".near-facts");
      return { inside: button.getBoundingClientRect().right <= list.right + 1 && facts.getBoundingClientRect().right <= list.right + 1,
        whole: facts.scrollWidth <= facts.clientWidth + 1, text: facts.textContent };
    });
    return { form: [form.scrollWidth, form.clientWidth], rows };
  });
  assert.ok(widths.form[0] <= widths.form[1] + 1, `the card scrolls sideways: ${JSON.stringify(widths)}`);
  assert.ok(widths.rows.every((one) => one.inside && one.whole), `a row is cut off: ${JSON.stringify(widths)}`);
  // The keyboard on a row stays on a row when the list is filled again (a plane's distance changes on nearly every refresh).
  const focused = await page.evaluate(() => {
    const button = document.querySelector("#infra-arriving button.near, #infra-leaving button.near");
    button.focus();
    const list = button.closest("ul, ol");
    return { list: list.id, key: list.dataset.rows, plane: button.dataset.plane };
  });
  await until(async () => (await page.evaluate((id) => document.getElementById(id).dataset.rows, focused.list)) !== focused.key,
    "the list was not filled again", 25000);
  const after = await page.evaluate((id) => {
    const active = document.activeElement;
    return { inList: document.getElementById(id).contains(active) && active.matches("button.near"),
      onCard: active?.id === "infra-form", tag: active?.tagName, plane: active?.dataset?.plane ?? null };
  }, focused.list);
  assert.ok(after.inList || after.onCard, `the keyboard was dropped: ${JSON.stringify(after)}`);
  await pointerAway();
  // Every row selects its plane; the card gives the panel to it.
  const row = page.locator("#infra-arriving li button, #infra-leaving li button").first();
  const plane = await row.getAttribute("data-plane");
  assert.match(plane, /^p:/);
  await row.click();
  await until(async () => (await page.evaluate(() => window.__maats.bus.latest("fleet:select")?.id)) === plane, "the row did not select its plane");
  await until(async () => (await attr("#details", "data-form")) === "object", "the panel did not go to the plane");
  // Its destination is clickable, as a ship's is, and says it is a planned route.
  await until(async () => (await page.$("#details-dest")) !== null, "the plane's destination is not read", 20000);
  assert.match(await text("#details-fields"), /planned route, may be out of date/);
  assert.ok(!/as sent/.test(await text("#details-fields")), "a plane sent no destination text");
  if (await page.$("button#details-dest")) {
    await page.click("button#details-dest");
    await until(async () => (await page.evaluate(() => window.__maats.bus.latest("place:show")?.from?.plane)) === true,
      "the planned airport was not shown");
    await page.evaluate(() => window.__maats.bus.emit("place:show", null));
  }
  // The card opened again while that plane is tracked: its own row gives the panel back to it.
  await page.evaluate(() => window.__maats.bus.emit("infra:select", { id: "a:QQHV", kind: "airport", name: "Harjuvik Testfield Airport" }));
  await until(async () => (await attr("#details", "data-form")) === "infra", "the card did not open again");
  const again = `#infra-arriving button[data-plane="${plane}"], #infra-leaving button[data-plane="${plane}"]`;
  await until(async () => (await page.$(again)) !== null, `${plane} is not listed on the card again`, 20000);
  await page.click(again);
  await until(async () => (await attr("#details", "data-form")) === "object", "the tracked plane's row left the card on show");
  assert.equal(await page.evaluate(() => window.__maats.bus.latest("fleet:select")?.id), plane);
  assert.equal(await page.evaluate(() => window.__maats.bus.latest("infra:select")), null);
  await page.keyboard.press("Escape");
  await layer("p", "planes", false);
  nothingLeftThisPc();
});

test("e: the port card: ships near and the ships that name it; each row selects its ship", async () => {
  await layer("s", "ships", false);
  await look(26.95, 60.45, 9.3, ["q:9000104"]);
  // Its name is not drawn yet at this zoom: pointing at it shows it on the hover card.
  const bare = await markOf("q:9000104");
  assert.equal(bare.label, "");
  await page.mouse.move(bare.x - 4, bare.y - 4);
  await page.mouse.move(bare.x, bare.y);
  await until(async () => !(await page.isHidden("#hover-card")) && /Port of Koskela/.test(await text("#hover-card")),
    async () => `no hover card on the port: ${await text("#hover-card")}`, 5000);
  assert.match(await text("#hover-card"), /Port.*Code\s*FIQKO.*Click for details/);
  await pointerAway();
  await until(async () => page.isHidden("#hover-card"), "the hover card stayed", 5000);
  await openCard("q:9000104");
  assert.equal(await text("#infra-label"), "Port");
  assert.equal(await text("#infra-title"), "Port of Koskela (FIQKO)");
  assert.equal(await text("#infra-where"), "Koskela, Finland");
  assert.equal(await text("#infra-ships"), "Switch on Ships to see them.");
  // The planes near a port too, as the ask named for both kinds of card.
  assert.equal(await text("#infra-planes"), "Switch on Planes to see them.");
  assert.ok(await page.isHidden("#infra-runways-part"));
  assert.ok(await page.isHidden("#infra-arriving-part"));
  assert.ok(await page.isHidden("#infra-boards"));
  await layer("s", "ships", true);
  await until(async () => (await page.$$("#infra-heading li")).length > 0, async () => `no ships heading here: ${await text("#infra-heading-part")}`, 20000);
  assert.match(await text("#infra-heading"), /TESTWAVE PILOT/);
  await shot(page, FOLDER, "e-port-card", page.locator("#details"));
  await page.click('#infra-heading button[data-ship="s:200000003"]');
  await until(async () => (await page.evaluate(() => window.__maats.bus.latest("fleet:select")?.id)) === "s:200000003",
    "the row did not select its ship");
  await page.keyboard.press("Escape");
  await layer("s", "ships", false);
  nothingLeftThisPc();
});

test("e2: while the camera follows a ship, the ports along the way are asked for, and the drawn rows are kept", async () => {
  await layer("s", "ships", true);
  await look(26.95, 60.45, 9.3, ["q:9000104"]);
  await page.evaluate(() => window.__maats.bus.emit("fleet:select", { id: "s:200000003" }));
  await until(async () => page.evaluate(() => window.__maats.fleet.following), "the camera does not follow the ship", 15000);
  // The pilot boat lies off Harjuvik: its harbour comes while the camera follows (the map never rests).
  await until(async () => (await marks()).some((mark) => mark.id === "q:9000103"),
    async () => `no port asked for while following: asked ${await probe("asked")}, drawn ${JSON.stringify((await marks()).map((m) => m.id))}`,
    10000);
  assert.ok(await page.evaluate(() => window.__maats.fleet.following), "the camera let go of the ship");
  // Meanwhile the view changes every frame: the rows drawn are built anew only when something changed.
  const before = await probe("rebuilt");
  await sleep(2000);
  const rebuilt = (await probe("rebuilt")) - before;
  assert.ok(rebuilt <= 4, `the drawn rows were built anew ${rebuilt} times in 2 s while following`);
  await page.keyboard.press("Escape");
  await until(async () => (await page.evaluate(() => window.__maats.bus.latest("fleet:select"))) === null, "still tracked");
  await layer("s", "ships", false);
  nothingLeftThisPc();
});

test("e3: in a busy harbour the ships' names give way to the port's name", async () => {
  await layer("s", "ships", true);
  await look(8.55, 53.54, 9, ["n:9000211"]);
  await until(async () => (await markOf("n:9000211"))?.label === "Grauhafen", "Grauhafen's name is not drawn at zoom 9");
  await sleep(1200);    // the ships' names are placed twice a second
  const crossed = await page.evaluate(() => {
    const m = window.__maats;
    const names = m.infra.nameBoxes();
    const ships = m.fleet.labelBoxes();
    const hit = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
    return { names: names.length, ships: ships.length,
      crossed: ships.filter((ship) => names.some((name) => hit(ship, name))).map((ship) => ship.text) };
  });
  assert.ok(crossed.names >= 1 && crossed.ships >= 1, JSON.stringify(crossed));
  assert.deepEqual(crossed.crossed, [], "a ship's name is written over a port's name");
  await shot(page, FOLDER, "e3-grauhafen-zoom-9");
  await layer("s", "ships", false);
  nothingLeftThisPc();
});

test("f: across the 180 degree line on the flat map, and on the globe", async () => {
  await look(180, 65, 9.2, ["a:QQUV", "a:QQSC", "n:9000213", "n:9000214"]);
  let facts = await alignment();
  assert.deepEqual(facts.misses, [], JSON.stringify(facts));
  assert.ok(facts.lone.length >= 2, JSON.stringify(facts));
  await shot(page, FOLDER, "f-180");
  // The card of the one on the other side of the line.
  await openCard("a:QQSC");
  assert.match(await text("#infra-title"), /Sedna Cove Airstrip/);
  await page.keyboard.press("Escape");
  await globe(true);
  try {
    await look(25, 60.3, 4.5, ["a:QQHV"]);
    facts = await alignment();
    assert.deepEqual(facts.farPicked, [], "a mark behind the ball was picked");
    assert.deepEqual(facts.misses, [], JSON.stringify(facts));
    assert.ok(facts.lone.includes("a:QQHV"), JSON.stringify(facts));
    await look(180, 65, 9.2, ["a:QQUV", "a:QQSC"]);
    facts = await alignment();
    assert.deepEqual(facts.misses, [], JSON.stringify(facts));
    await shot(page, FOLDER, "f-globe");
  } finally {
    await globe(false);
  }
  nothingLeftThisPc();
});

test("g: the frame times with the made-up fleet: the same with and without Ports and Airports, at rest and panning", async () => {
  await layer("s", "ships", true);
  await layer("p", "planes", true);
  await until(async () => {
    const c = await page.evaluate(() => window.__maats.bus.latest("fleet:counts"));
    return (c?.ships ?? 0) > 2500 && (c?.planes ?? 0) > 1000;
  }, "the made-up fleet is not all there", 30000);
  const pan = () => page.evaluate(() => {
    const { map } = window.__maats;
    map.panBy([300, 120], { duration: 1800 });
    setTimeout(() => map.panBy([-300, -120], { duration: 1800 }), 1850);
  });
  const measureOnce = async (moving) => {
    await goTo(page, 10, 55, 6);
    await sleep(500);
    if (moving) await pan();
    return frameTimes(page, 3.4);
  };
  const both = async (on) => {
    await layer("o", "ports", on);
    await layer("a", "airports", on);
  };
  const better = (one, other) => (!one || other.median < one.median ? other : one);
  let stillWithout, panWithout, stillWith, panWith;
  for (let round = 0; round < 2; round++) {
    await both(false);
    stillWithout = better(stillWithout, await measureOnce(false));
    panWithout = better(panWithout, await measureOnce(true));
    await both(true);
    stillWith = better(stillWith, await measureOnce(false));
    panWith = better(panWith, await measureOnce(true));
  }
  const said = (one) => `median ${one.median.toFixed(1)} ms, 99th ${one.p99.toFixed(1)} ms`;
  console.log(`frames: at rest without ${said(stillWithout)}, with ${said(stillWith)}; `
    + `panning without ${said(panWithout)}, with ${said(panWith)}`);
  for (const [name, withIt, without] of [["at rest", stillWith, stillWithout], ["panning", panWith, panWithout]]) {
    assert.ok(withIt.median <= without.median + 2,
      `${name}: Ports and Airports cost frames: ${withIt.median.toFixed(1)} ms against ${without.median.toFixed(1)} ms`);
  }
  await layer("s", "ships", false);
  await layer("p", "planes", false);
});

test("h: switched off, everything goes; no page-policy violation, nothing left this PC, and the page reported no error", async () => {
  await layer("o", "ports", true);
  await layer("a", "airports", true);
  await look(24.96, 60.32, 8, ["a:QQHV"]);
  await openCard("a:QQHV");
  // Airports off: its card closes, its marks and outlines go; the ports stay.
  await layer("a", "airports", false);
  await until(async () => (await attr("#details", "data-form")) !== "infra" || await page.isHidden("#details"), "the card stayed");
  await until(async () => (await marks()).every((mark) => mark.kind === "port"), "the airports stayed");
  assert.ok((await probe("outlines")).layers.every((one) => !one.visible), "the outlines stayed");
  await layer("o", "ports", false);
  await until(async () => (await marks()).length === 0, "the ports stayed");
  assert.equal(await text(`${PORTS} .tool-value`), "");
  assert.equal(await text(`${AIRPORTS} .tool-value`), "");
  await until(async () => (await engineState()).settings.ports_on === false && (await engineState()).settings.airports_on === false,
    "off was not saved");
  await mapSettled(page);
  assert.deepEqual(await page.evaluate(() => window.__policy), []);
  assert.deepEqual(errors.filter((error) => /Content Security Policy|Refused to/i.test(error)), []);
  assert.deepEqual(external, []);
  assert.deepEqual(errors.filter((error) => !/^404 for .*\/api\/photo/.test(error)), []);
});
