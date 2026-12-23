// The search box in the window: the real page in headless Edge against the
// real engine with the fake fleet (docs/ARCHITECTURE.md, "Search"). The
// engine's `--source fake` holds fixed made-up craft for this: SILVER
// TESTWAVE (IMO 1111117), NORTHERN TESTER, TESTWAVE PILOT, ST. TEST-ÉCLAIR,
// the planes BRL204 (QX-TBA) and QXTBB, and BRL9001 (QX-FAR), which is on no
// map until it is looked up "at adsb.fi" (the fake planes source answers for
// adsb.fi: nothing leaves this PC).
//
// A few answers are STAGED here because the engine never gives them (each is
// marked "staged" where it is used): a result for a ship that is not in the
// picture (to see "no longer transmitting"), an answer that comes late, and
// an answer holding markup. Everything else is the engine's own.
//
//   cd window && npm run test:window
//
// Screenshots go to tests/artifacts/search/. Every name and number is made up.

import assert from "node:assert/strict";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  freePort, launchBrowser, mapSettled, openPage, shot, sleep, startTestEngine, stopEngine, TEST_HOME,
} from "./harness.mjs";
import { slidesSettled } from "./harness.mjs";

const FOLDER = "search";
const VIEWPORT = { width: 1366, height: 768 };
const START = { center: [10, 25], zoom: 1.6 };

let port, engine, browser, page, external, errors;
/** Every GET /api/search the page made: [query, remote]. */
const asked = [];
/** staged: q -> a function that answers in the engine's place (or delays it). */
const instead = new Map();

const save = (name, locator) => shot(page, FOLDER, name, locator);
const text = async (selector) => (await page.textContent(selector)).replace(/\s+/g, " ").trim();
const attr = (selector, name) => page.getAttribute(selector, name);
const visible = async (selector) => { await slidesSettled(page); return page.isVisible(selector); };
const tracked = () => page.evaluate(() => ({ id: window.__maats.fleet.selectedId, following: window.__maats.fleet.following }));
const rows = () => page.$$eval("#search-results .search-result", (lis) => lis.map((li) => ({
  id: li.dataset.id, kind: li.dataset.kind, from: li.dataset.from, selected: li.getAttribute("aria-selected"),
  name: li.querySelector(".search-name").textContent, facts: li.querySelector(".search-facts").textContent,
  bold: [...li.querySelectorAll(".search-facts b")].map((b) => b.textContent),
  nameBold: li.querySelector(".search-name").classList.contains("is-match"),
  where: li.querySelector(".search-where").textContent, age: li.querySelector(".search-age").textContent,
  remote: li.querySelector(".search-remote")?.textContent ?? null,
})));

async function until(happened, complaint, ms = 10000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, complaint);
    await sleep(50);
  }
}

function nothingLeftThisPc() {
  assert.deepEqual(external, [], "the page asked for something outside this machine");
}

/** Opens the box with "/", types a text as a person would, and waits for the answer to it. */
async function search(words, { open = true } = {}) {
  if (open && (await attr("#search", "data-open")) !== "true") await page.keyboard.press("/");
  await page.fill("#search-input", "");
  // The answer to exactly this text (the plain one, not a remote lookup), and a moment to show it.
  const answered = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === "/api/search" && url.searchParams.get("q") === words.trim() && !url.searchParams.has("remote");
  }, { timeout: 10000 });
  await page.keyboard.type(words, { delay: 30 });
  await answered;
  await sleep(150);
}

/** The list closed (the box itself is always open). */
const listClosed = () => page.waitForSelector('#search[data-open="false"]', { state: "attached" });

async function closeBox() {
  if ((await attr("#search", "data-open")) === "true") {
    await page.focus("#search-input");
    await page.keyboard.press("Escape");
  }
  await listClosed();
}

async function layersOn(...layers) {
  for (const layer of layers) {
    const button = `#toolbar-left [data-layer="${layer}"]`;
    if ((await attr(button, "aria-pressed")) !== "true") await page.click(button);
  }
  await page.waitForFunction((layers) => layers.every((layer) =>
    document.querySelector(`#toolbar-left [data-layer="${layer}"]`).getAttribute("aria-pressed") === "true"), layers);
}

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  rmSync(join(TEST_HOME, "settings.json"), { force: true });
  port = await freePort();
  engine = await startTestEngine(port);
  browser = await launchBrowser();
  ({ page, external, errors } = await openPage(browser, port, VIEWPORT, async (p) => {
    await p.route(/\/api\/search\?/, async (route) => {
      const url = new URL(route.request().url());
      const q = url.searchParams.get("q");
      asked.push([q, url.searchParams.get("remote") === "1"]);
      const stand = instead.get(q);
      if (stand) return stand(route);
      return route.continue();
    });
  }));
  // The engine answers the search itself: these tests are about the window WITH it.
  const probe = await page.evaluate(async () => (await fetch("/api/search")).status);
  assert.equal(probe, 400, "the engine does not answer GET /api/search");
  errors.length = 0;
  asked.length = 0;
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
});

test("a: the box is always open, right after the app's name; its list hangs under it, and nothing in the bar moves", async () => {
  await mapSettled(page);
  // Where it stands: right after the app's name, before the Ships readout.
  assert.deepEqual(await page.evaluate(() => {
    const search = document.getElementById("search");
    return [search.previousElementSibling.className, search.nextElementSibling.dataset.layer, search.parentElement.id];
  }), ["wordmark", "ships", "strip-top"], "the find box is not right after the app's name");
  assert.equal(await attr("#search-open", "data-keys"), "/");
  assert.equal(await attr("#search-open", "aria-keyshortcuts"), "/ Control+F");
  assert.match(await attr("#search-open", "data-tip"), /name, call sign, IMO, MMSI, registration or ICAO address/);
  // Always open; the list and its status line only while the list is open.
  assert.ok(await visible("#search-box") && await visible("#search-input"));
  assert.equal(await attr("#search", "data-open"), "false");
  assert.ok(!(await visible("#search-status")) && !(await visible("#search-results")));
  assert.equal(await attr("#search-input", "placeholder"), "Ship, plane, place or position");

  await layersOn("ships", "planes", "weather");
  await page.waitForFunction(() => window.__maats.fleet.size().ships > 2900 && window.__maats.fleet.size().planes > 1000);
  for (const [width, height] of [[1366, 768], [1000, 560]]) {
    await page.setViewportSize({ width, height });
    await sleep(800);
    const measure = () => page.evaluate(() => {
      const box = (node) => node.getBoundingClientRect().toJSON();
      const strip = document.getElementById("strip-top");
      const parts = [...strip.children].filter((part) => !part.hidden && part.getBoundingClientRect().width > 0);
      return {
        ships: box(document.querySelector('#strip-top .readout[data-layer="ships"]')),
        search: box(document.getElementById("search")),
        parts: parts.map((part) => [part.id || part.className, Math.round(box(part).left), Math.round(box(part).right)]),
        fits: strip.scrollWidth <= strip.clientWidth,
        clock: box(document.querySelector("#strip-top .clock")),
        button: box(document.getElementById("search-open")),
      };
    });
    const closed = await measure();
    assert.ok(closed.ships.left >= closed.search.right, `the counters stand on the find box at ${width} px`);
    assert.ok(closed.fits && closed.clock.right <= width, `the top strip overflows at ${width} px`);
    assert.ok(closed.parts.every((part, index, all) => index === 0 || part[1] >= all[index - 1][2] - 0.5),
      `parts of the top strip overlap at ${width} px: ${JSON.stringify(closed.parts)}`);
    // The magnifier: at least 28 px (at the 13 px unit).
    assert.ok(closed.button.width >= 28 && closed.button.height >= 28, "the magnifier is too small to press");
    await save(`a-strip-${width}`, page.locator("#strip-top"));
    // The list open: it hangs over the map. Every part of the bar stays exactly where it was.
    await page.click("#search-open");
    await page.waitForSelector('#search[data-open="true"]', { state: "attached" });
    const opened = await measure();
    assert.deepEqual(opened.parts, closed.parts, `opening the list moved the bar at ${width} px`);
    const field = await page.locator("#search-box").evaluate((node) => node.getBoundingClientRect().toJSON());
    assert.ok(field.right <= width && field.left >= 0, `the box runs out of the window at ${width} px`);
    // DESIGN.md 9.5 gives the box 300 to 420 px (310 at 1000): measured 314 at 1000 x 560, 336 at 1366 x 768.
    assert.ok(field.width >= 300, `the box is only ${field.width} px wide at ${width} px`);
    assert.equal(await page.evaluate(() => document.activeElement?.id), "search-input");
    await save(`a-open-empty-${width}`);
    await closeBox();
  }
  await page.setViewportSize(VIEWPORT);
  nothingLeftThisPc();
});

test("b: \"/\" and Ctrl+F open it with the keyboard in it; typing never triggers the one-key shortcuts; Esc gives the keyboard back", async () => {
  await page.focus('#toolbar-left [data-layer="markets"]');
  await page.keyboard.press("/");
  await page.waitForSelector("#search-input", { state: "visible" });
  assert.equal(await page.evaluate(() => document.activeElement?.id), "search-input");
  assert.equal(await page.inputValue("#search-input"), "", "the \"/\" was typed into the box");
  assert.equal(await attr("#search", "data-open"), "true");
  // "s", "p", "n", "w" typed in the box are letters, not switches.
  const layers = () => page.$$eval("#toolbar-left .tool[data-layer]", (tools) => tools.map((tool) => tool.getAttribute("aria-pressed")));
  const before = await layers();
  await page.keyboard.type("s");
  assert.equal(await text("#search-status"), "Type at least 2 letters or digits");
  await page.keyboard.type("pnw");
  await sleep(400);
  assert.deepEqual(await layers(), before, "typing in the box switched a layer");
  assert.equal(await page.inputValue("#search-input"), "spnw");
  // Esc closes it and the keyboard goes back where it was; nothing else of Esc's order happens.
  await page.keyboard.press("Escape");
  await listClosed();
  assert.equal(await page.inputValue("#search-input"), "spnw", "Esc emptied the box");
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.layer), "markets");
  // Ctrl+F opens it too, and the browser's own find is kept from opening; the text is kept, selected.
  const prevented = page.evaluate(() => new Promise((resolve) => {
    const seen = (event) => {
      if (event.key.toLowerCase() !== "f") return;
      window.removeEventListener("keydown", seen);
      resolve(event.defaultPrevented);
    };
    window.addEventListener("keydown", seen);
  }));
  await page.keyboard.press("Control+f");
  assert.equal(await prevented, true, "Ctrl+F was left to the browser");
  await page.waitForSelector("#search-input", { state: "visible" });
  assert.equal(await page.inputValue("#search-input"), "spnw");
  assert.deepEqual(await page.evaluate(() => [document.activeElement.selectionStart, document.activeElement.selectionEnd]), [0, 4]);
  // A click outside closes it.
  await page.click("#toolbar-left .later");
  await listClosed();
  nothingLeftThisPc();
});

test("c: results as you type: one question after the typing stops, ranked, with the facts, the place and the age", async () => {
  asked.length = 0;
  await search("1111117");
  // Asked once, after the typing stopped: never "11", "111" ... on the way.
  assert.deepEqual(asked.filter(([q]) => /^\d/.test(q)), [["1111117", false]],
    "the engine was asked more than once for one burst of typing");
  const found = await rows();
  assert.ok(found.length > 0, `nothing found for 1111117: "${await text("#search-status")}", typed "${await page.inputValue("#search-input")}"`);
  assert.equal(found[0].id, "s:200000001");
  assert.equal(found[0].kind, "ship");
  assert.equal(found[0].name, "SILVER TESTWAVE");
  assert.equal(found[0].facts, "IMO 1111117 · MMSI 200000001 · QX7TW · Malta");
  assert.deepEqual(found[0].bold, ["IMO 1111117"], "the field that matched is not the bold one");
  assert.equal(found[0].where, "45.80 N, 6.20 W");
  assert.match(found[0].age, /^position (just now|\d+ s old|\d+ min old)$/);
  assert.equal(await text("#search-status"), "");
  // The icon has the class colour of the map (a cargo ship's blue).
  assert.equal(await page.locator(".search-result .search-icon").first().evaluate((icon) => icon.style.color), "rgb(58, 162, 255)");
  await save("c-imo");
  // The number as a row shows it, with its word in front (REVIEWED: found nothing).
  for (const typed of ["IMO 1111117", "MMSI 200000001"]) {
    await search(typed);
    assert.equal((await rows())[0]?.id, "s:200000001", `"${typed}" found nothing: "${await text("#search-status")}"`);
  }

  await search("testwave");
  assert.deepEqual((await rows()).slice(0, 2).map((row) => row.name), ["TESTWAVE PILOT", "SILVER TESTWAVE"],
    "starts-with must come before contains");
  assert.ok((await rows())[0].nameBold);
  assert.match((await rows())[0].where, /km from|^at /, "a ship near a port says how far from it");
  await save("c-testwave");
  await search("st test eclair");
  assert.equal((await rows())[0].name, "ST. TEST-ÉCLAIR");
  await search("qx2nt");
  assert.equal((await rows())[0].name, "NORTHERN TESTER");
  await search("200000002");
  assert.equal((await rows())[0].id, "s:200000002");
  // Planes: by address, and by a registration that is also its callsign (then nobody is asked remotely).
  await search("000b01");
  const plane = (await rows())[0];
  assert.deepEqual([plane.id, plane.kind, plane.name], ["p:000b01", "plane", "BRL204"]);
  assert.equal(plane.facts, "QX-TBA · 000B01 · Airbus A320neo (A20N) · Borealis Air");
  assert.deepEqual(plane.bold, ["000B01"]);
  asked.length = 0;
  await search("QX-TBB");
  assert.equal((await rows())[0].id, "p:000b02");
  await sleep(1200);
  assert.ok(asked.every(([, remote]) => !remote), "a plane held already matches: adsb.fi must not be asked");
  await save("c-plane");
  await closeBox();
  nothingLeftThisPc();
});

test("d: the keyboard walks the rows; Enter flies there and tracks it, exactly as a click on the map does", async () => {
  await page.evaluate((start) => window.__maats.map.jumpTo(start), START);
  await mapSettled(page);
  // Opened with a click on the Search button (the keyboard came from there).
  await page.click("#search-open");
  await search("testwave");
  const input = "#search-input";
  await page.keyboard.press("ArrowDown");
  assert.equal(await attr(input, "aria-activedescendant"), "search-r-0");
  assert.deepEqual((await rows()).map((row) => row.selected).slice(0, 2), ["true", "false"]);
  await page.keyboard.press("ArrowDown");
  assert.equal(await attr(input, "aria-activedescendant"), "search-r-1");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  assert.equal(await attr(input, "aria-activedescendant"), null, "Up from the first row goes back to the box");
  await page.keyboard.press("ArrowUp");
  const count = (await rows()).length;
  assert.equal(await attr(input, "aria-activedescendant"), `search-r-${count - 1}`, "Up from the box goes to the last row");
  await page.keyboard.press("ArrowDown");
  assert.equal(await attr(input, "aria-activedescendant"), null);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  const chosen = (await rows())[1];
  assert.equal(chosen.name, "SILVER TESTWAVE");
  await save("d-chosen-row");
  await page.keyboard.press("Enter");
  await listClosed();
  // The keyboard is not put back on the Search button (its tooltip stayed open over the alert banner).
  assert.notEqual(await page.evaluate(() => document.activeElement?.id), "search-open");
  await sleep(200);
  assert.ok(!(await visible("#tooltip")), "the Search button's tooltip opened after choosing");
  await until(async () => (await tracked()).id === "s:200000001", "the chosen ship was never tracked", 8000);
  assert.equal((await tracked()).following, true);
  await page.waitForFunction(() => document.getElementById("details-title").textContent === "SILVER TESTWAVE");
  const view = await page.evaluate(() => ({ zoom: window.__maats.map.getZoom(), ...window.__maats.map.getCenter() }));
  assert.ok(view.zoom >= 10 - 0.01, `the map is at zoom ${view.zoom}, not in to at least 10`);
  assert.ok(Math.abs(view.lat - 45.8) < 0.2 && Math.abs(view.lng + 6.2) < 0.3, "the map is not at the ship");
  await mapSettled(page);
  await save("d-tracked");
  // A click on a row does the same, and never zooms out.
  await page.click("#search-open");
  await page.fill("#search-input", "");
  await page.keyboard.type("northern tester", { delay: 20 });
  await page.waitForSelector('.search-result[data-id="s:200000002"]');
  await page.click('.search-result[data-id="s:200000002"]');
  await until(async () => (await tracked()).id === "s:200000002", "the clicked ship was never tracked", 8000);
  const later = await page.evaluate(() => window.__maats.map.getZoom());
  assert.ok(later >= view.zoom - 0.01, "the map zoomed out");
  await page.keyboard.press("Escape");   // stop tracking
  await until(async () => (await tracked()).id === null, "Esc did not let go");
  nothingLeftThisPc();
});

test("e: a callsign no plane held has is looked up at adsb.fi ONCE, after the typing stops; the plane found can be tracked", async () => {
  await page.evaluate((start) => window.__maats.map.jumpTo(start), START);
  await mapSettled(page);
  asked.length = 0;
  await page.keyboard.press("/");
  await page.fill("#search-input", "");
  // Every line the status shows on the way (REVIEWED: it said "Nothing transmitting now
  // matches" for about a second before the lookup was sent).
  await page.evaluate(() => {
    window.__statusSeen = [];
    const status = document.getElementById("search-status");
    new MutationObserver(() => window.__statusSeen.push(status.hidden ? "" : status.textContent))
      .observe(status, { childList: true, characterData: true, subtree: true, attributes: true });
  });
  await page.keyboard.type("BRL9001", { delay: 40 });
  // First the plain answer ("offered"), then, the text standing still, one question with remote=1.
  await page.waitForSelector('.search-result[data-from="remote"]', { timeout: 10000 });
  const lines = await page.evaluate(() => window.__statusSeen);
  assert.ok(lines.includes("Looking up BRL9001 at adsb.fi"), `never said it was looking: ${JSON.stringify(lines)}`);
  assert.ok(!lines.some((line) => line.startsWith("Nothing transmitting") || line.startsWith("No ship, plane or place")),
    `said nothing matches before adsb.fi was asked: ${JSON.stringify(lines)}`);
  const found = await rows();
  assert.equal(found[0].id, "p:000b09");
  assert.equal(found[0].remote, "found at adsb.fi");
  assert.equal(found[0].facts, "QX-FAR · 000B09 · Boeing 787-9 (B789) · Borealis Air");
  await save("e-found-remotely");
  await sleep(3000);
  assert.deepEqual(asked.filter(([, remote]) => remote), [["BRL9001", true]], "adsb.fi was asked more than once");
  assert.equal(asked.filter(([q]) => q === "BRL9001").length, 2);
  await page.keyboard.press("Enter");
  await until(async () => (await tracked()).id === "p:000b09", "the plane found remotely was never tracked", 8000);
  const view = await page.evaluate(() => ({ zoom: window.__maats.map.getZoom(), ...window.__maats.map.getCenter() }));
  assert.ok(view.zoom >= 8 - 0.01, `a plane is shown at zoom ${view.zoom}, not at least 8`);
  assert.ok(Math.abs(view.lat + 30) < 1 && Math.abs(view.lng + 20) < 1, "the map is not over the South Atlantic");
  await mapSettled(page);
  await save("e-remote-plane-tracked");
  await page.keyboard.press("Escape");
  await until(async () => (await tracked()).id === null, "Esc did not let go");

  // A callsign adsb.fi does not know: asked once, and the line says so.
  asked.length = 0;
  await page.keyboard.press("/");
  await page.fill("#search-input", "");
  await page.keyboard.type("XQZ4711", { delay: 40 });
  await until(async () => (await text("#search-status")) === "adsb.fi knows no plane transmitting as XQZ4711 now",
    `the status never said adsb.fi knows nothing: "${await text("#search-status")}"`);
  await sleep(2500);
  assert.deepEqual(asked.filter(([, remote]) => remote), [["XQZ4711", true]]);
  await save("e-remote-none");
  // A ship's name is never sent anywhere.
  asked.length = 0;
  await search("nordic");
  await sleep(1500);
  assert.ok(asked.every(([, remote]) => !remote), "a name was sent to adsb.fi");
  await closeBox();
  nothingLeftThisPc();
});

test("f: nothing transmitting matches: it says so, and why; layers off are said too", async () => {
  await search("zqxzqxzq");
  // (The made-up place lists are searched too: places are named. REVIEWED: it said only ships and planes can be found.)
  assert.equal(await text("#search-status"),
    'No ship, plane or place matches "zqxzqxzq". Ships and planes are found only while they send their position.');
  assert.ok(!(await visible("#search-results")));
  await save("f-nothing");
  await closeBox();
  // Ships off: a ship cannot be found, and the line says why.
  await page.click('#toolbar-left [data-layer="ships"]');
  await page.waitForFunction(() => window.__maats.fleet.size().ships === 0);
  await search("1111117");
  assert.match(await text("#search-status"), /Ships are switched off: switch on Ships to search them/);
  await save("f-ships-off");
  await closeBox();
  await page.click('#toolbar-left [data-layer="planes"]');
  await page.waitForFunction(() => window.__maats.fleet.size().planes === 0);
  await search("1111117");
  assert.equal(await text("#search-status"), "Ships and planes are switched off: switch them on to search them");
  await closeBox();
  await layersOn("ships", "planes");
  await page.waitForFunction(() => window.__maats.fleet.size().ships > 2900);
  // Found at once once the ships are back: the engine makes its index again right after a
  // layer is switched (it used to wait up to five seconds; found by the window side).
  const backAt = Date.now();
  await search("1111117");
  assert.equal((await rows())[0]?.id, "s:200000001",
    `SILVER TESTWAVE was not found right after Ships went back on: "${await text("#search-status")}"`);
  console.log(`found again ${Date.now() - backAt} ms after the ships were back (typing included)`);
  await closeBox();
  nothingLeftThisPc();
});

test("g: what the engine says is never trusted blindly: late answers are dropped, markup is words, a ship gone is said", async () => {
  // staged: the answer to "silver" comes late, after "northern" was typed.
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  instead.set("silver", async (route) => {
    await held;
    // (The page may have given the question up meanwhile: then there is nothing to answer.)
    try { await route.continue(); } catch { /* given up */ }
  });
  await page.keyboard.press("/");
  await page.fill("#search-input", "");
  await page.keyboard.type("silver", { delay: 20 });
  await until(() => asked.some(([q]) => q === "silver"), "silver was never asked");
  await page.fill("#search-input", "");
  try {
    await page.keyboard.type("northern tester", { delay: 20 });
    await page.waitForSelector('.search-result[data-id="s:200000002"]');
  } finally {
    release();
  }
  await sleep(600);
  assert.ok((await rows()).every((row) => row.name !== "SILVER TESTWAVE"), "a late answer to an older text was shown");
  instead.delete("silver");

  // staged: an answer holding markup, a malformed row and a ship that is not in the picture.
  instead.set("hostile", (route) => route.fulfill({
    json: {
      q: "hostile", key: "HOSTILE", now: Date.now() / 1000, short: false, ships: "on", planes: "on", more: false, remote: null,
      results: [
        { id: "s:299999999", kind: 0, cls: 1, name: '<img src=x onerror="window.__hacked=1">HOSTILE', match: "name", group: 2,
          imo: null, mmsi: "299999999", callsign: "<b>X</b>", flag: null, registration: null, hex: null, type: null,
          operator: null, lat: 10, lon: 10, ts: Date.now() / 1000, near: null, near_km: null, from: "held" },
        { id: "javascript:alert(1)", kind: 0, lat: 1, lon: 1 },
        { id: "s:299999998", kind: 0, lat: "x", lon: 1 },
      ],
    },
  }));
  await search("hostile");
  const shown = await rows();
  assert.equal(shown.length, 1, "malformed rows were shown");
  assert.equal(shown[0].name, '<img src=x onerror="window.__hacked=1">HOSTILE');
  assert.match(shown[0].facts, /<b>X<\/b>/);
  assert.equal(await page.locator("#search-results :is(img, script)").count(), 0);
  assert.equal(await page.evaluate(() => window.__hacked), undefined);
  await save("g-markup-is-words");
  // Chosen, it is waited for three seconds, then the box says it is gone.
  await page.keyboard.press("Enter");
  await until(async () => (await text("#search-status")) === "That ship or plane is no longer transmitting",
    "the box never said the ship was gone", 9000);
  assert.equal(await attr("#search", "data-open"), "true", "the list was not opened again to say so");
  assert.ok(await visible("#search-status"));
  assert.equal((await tracked()).id, null);
  await save("g-gone");
  instead.delete("hostile");
  await closeBox();
  nothingLeftThisPc();
});

test("h: the box is quick enough with the fake fleet", async () => {
  const size = await page.evaluate(() => window.__maats.fleet.size());
  const times = await page.evaluate(async () => {
    const out = [];
    for (const q of ["testwave", "1111117", "silver", "qx", "brl2", "ship", "200000004", "test eclair"]) {
      const started = performance.now();
      await (await fetch(`/api/search?q=${encodeURIComponent(q)}`)).json();
      out.push(performance.now() - started);
    }
    return out.sort((a, b) => a - b);
  });
  console.log(`search round trips with ${size.ships} ships and ${size.planes} planes held: `
    + `median ${times[4].toFixed(1)} ms, slowest ${times.at(-1).toFixed(1)} ms`);
  assert.ok(times[4] < 250, `a search takes ${times[4].toFixed(0)} ms`);
});

test("z: nothing left this PC and the page reported no errors", async () => {
  nothingLeftThisPc();
  assert.deepEqual(errors, []);
});
