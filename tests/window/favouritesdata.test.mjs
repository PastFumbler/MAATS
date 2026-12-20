// Favourites, part 1b in the window (docs/ARCHITECTURE.md, "Favourites (part 1b): export and import"): the real
// page in headless Edge against the real engine with the fake fleet, in a data folder of its own (made here and
// deleted at the end). The one block "Move your favourites" in Settings, Data, under the favourites' row: refused
// without the app's own window (--no-window has no Save or Open box), then with the made-up boxes of the fake-only
// test route (POST /api/test/favourites {"boxes"}: each answers a file of the data folder's test-boxes\ at once;
// no real box is ever opened): Export, Import and its counts, the hiding rule, Cancel, a file that is not a
// favourites file and one of a newer format, and the keyboard's focus kept on the button.
//
//   cd window && node --test --test-concurrency=1 --test-timeout=600000 ../tests/window/favouritesdata.test.mjs
//
// Screenshots go to tests/artifacts/favouritesdata/. Every ship and plane is made up (the fake fleet's, or MMSIs
// "999..." and planes "000f..").

import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { after, before, test } from "node:test";

import { freePort, launchBrowser, mapSettled, openPage, shot, sleep, startTestEngine, stopEngine, TEST_HOME } from "./harness.mjs";

const FOLDER = "favouritesdata";
const VIEWPORT = { width: 1366, height: 768 };
const SAID = "#favourites-data-said";

let home, port, engine, browser, page, external, errors, items;
let shipId = null;

const text = async (selector) => (await page.textContent(selector)).replace(/\s+/g, " ").trim();
const attr = (selector, name) => page.getAttribute(selector, name);
const nowS = () => Math.floor(Date.now() / 1000);
const boxFile = (name) => join(home, "test-boxes", name);
/** The page's errors, but for the refusals these tests ask for on purpose. */
const unexpectedErrors = () => errors.filter((error) =>
  !/^(400|409) for http:\/\/127\.0\.0\.1:\d+\/api\/favourites\/(export|import)$/.test(error)
  && !/Failed to load resource: the server responded with a status of (400|409)/.test(error));

async function until(happened, complaint, ms = 15000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, typeof complaint === "function" ? await complaint() : complaint);
    await sleep(100);
  }
}

/** The engine's routes, as the page itself asks them. */
function ask(method, path, body) {
  return page.evaluate(async ([method, path, body]) => {
    const reply = await fetch(path, {
      method, credentials: "same-origin",
      headers: body === undefined ? { "X-MAATS-Page": "1" } : { "X-MAATS-Page": "1", "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: reply.status, body: await reply.json() };
  }, [method, path, body]);
}

/** The fake-only test route. */
const testRoute = (body) => ask("POST", "/api/test/favourites", body);

async function openData() {
  if ((await attr("#settings-panel", "data-open")) !== "true") await page.click("#settings-open");
  await page.waitForSelector("#settings-panel", { state: "visible" });
  await page.click("#settings-tab-data");
  await page.waitForSelector("#settings-data", { state: "visible" });
}

/** Presses a button of the block and waits for the line to say something other than the waiting words. */
async function press(selector) {
  await page.click(selector);
  await until(async () => (await attr("#favourites-data", "data-busy")) === "", "the block stayed busy");
  return text(SAID);
}

function writeImport(name, doc, packed = true) {
  mkdirSync(join(home, "test-boxes"), { recursive: true });
  const bytes = Buffer.from(JSON.stringify(doc), "utf8");
  writeFileSync(boxFile(name), packed ? gzipSync(bytes) : bytes);
}

function fav(kind, ident, more = {}) {
  return {
    kind, ident, name: null, imo: null, callsign: null, registration: null, type: null,
    added_utc: nowS() - 86400, changed_utc: nowS() - 3600, hidden: false, last: null, points: [], ...more,
  };
}

const doc = (favourites, format = 1) => ({
  what: "Planeteer - MAATS favourites", format, store_id: "0123456789abcdef0123456789abcdef", written_by: "0.3.41",
  exported_utc: nowS() - 60, favourites,
});

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  home = mkdtempSync(join(tmpdir(), "maats-favouritesdata-"));
  cpSync(join(TEST_HOME, "packs"), join(home, "packs"), { recursive: true });
  port = await freePort();
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  ({ page, external, errors, items } = await openPage(browser, port, VIEWPORT));
  await page.evaluate(() => window.__maats.map.jumpTo({ center: [10, 40], zoom: 2 }));
  await mapSettled(page);
  errors.length = 0;
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  for (let attempt = 0; home && attempt < 80; attempt++) {
    try {
      rmSync(home, { recursive: true, force: true });
      break;
    } catch {
      await sleep(250);
    }
  }
});

test("a: one block under the favourites' row in Settings, Data; without the app's own window both are refused", async () => {
  await openData();
  await page.waitForSelector("#favourites-data", { state: "visible" });
  // Next to the favourites' Clear: right after the list of "On this PC", inside the Data tab, one block only.
  assert.deepEqual(await page.evaluate(() => {
    const block = document.getElementById("favourites-data");
    return [block.previousElementSibling.id, block.parentElement.id, document.querySelectorAll("#favourites-data").length];
  }), ["settings-caches", "settings-data", 1]);
  assert.equal(await text("#favourites-data h4"), "Move your favourites");
  assert.equal(await text("#favourites-export"), "Export favourites…");
  assert.equal(await text("#favourites-import"), "Import favourites…");
  assert.match(await attr("#favourites-export", "data-tip"), /^Save your favourites/);
  assert.equal(await attr("#favourites-data", "aria-labelledby"), "favourites-data-head");
  // --no-window: no Save or Open box here.
  assert.equal(await press("#favourites-export"), "Export is only available in the app's own window.");
  assert.ok(await page.$eval(SAID, (node) => node.classList.contains("is-refused")));
  assert.equal(await press("#favourites-import"), "Import is only available in the app's own window.");
  assert.ok(!existsSync(join(home, "favourites")), "a favourites file was made");
  await shot(page, FOLDER, "a-refused", page.locator("#favourites-data"));
  assert.deepEqual(unexpectedErrors(), []);
  assert.deepEqual(external, []);
});

test("b: Export with the made-up Save box: the file holds the favourite and its positions; the page never sees a path", async () => {
  await page.click("#settings-close");
  await page.click('#toolbar-left [data-layer="ships"]');
  await until(() => [...items.values()].some((item) => item[1] === 0 && item[9]), "no ship came");
  shipId = [...items.values()].find((item) => item[1] === 0 && item[9] && !item[0].includes("~"))[0];
  assert.equal((await ask("POST", "/api/favourites", { id: shipId })).status, 201);
  await sleep(1500);
  await testRoute({ flush: true });
  assert.equal((await testRoute({ boxes: { save: "export.json.gz", open: "import.json.gz" } })).status, 200);
  await openData();
  const answers = [];
  page.on("response", async (response) => {
    if (response.url().endsWith("/api/favourites/export")) answers.push(await response.text());
  });
  const said = await press("#favourites-export");
  assert.match(said, /^Exported 1 favourite and [\d,]+ positions?\.$/);
  assert.ok(!(await page.$eval(SAID, (node) => node.classList.contains("is-refused"))));
  const file = JSON.parse(gunzipSync(readFileSync(boxFile("export.json.gz"))).toString("utf8"));
  assert.equal(file.what, "Planeteer - MAATS favourites");
  assert.equal(file.format, 1);
  assert.match(file.store_id, /^[0-9a-f]{32}$/);
  assert.deepEqual(file.favourites.map((one) => `s:${one.ident}`), [shipId]);
  assert.ok(file.favourites[0].points.length >= 1);
  await until(() => answers.length === 1, "the answer was not seen");
  assert.ok(!answers[0].includes(home) && !answers[0].includes("test-boxes") && !answers[0].includes("export.json"),
    "the answer named a path");
  assert.ok(!(await text("#settings-panel")).includes(home));
  await shot(page, FOLDER, "b-exported", page.locator("#favourites-data"));
  assert.deepEqual(unexpectedErrors(), []);
  assert.deepEqual(external, []);
});

test("c: Import with the made-up Open box: counts in plain words, the merge, and a hidden plane gets no position", async () => {
  const t = nowS();
  writeImport("import.json.gz", doc([
    fav("ship", "999000101", { name: "TEST SHIP 101", points: [[t - 1800, 60.1, 24.9, 10.5, 90, null],
      [t - 1200, 60.2, 25.0, 10.5, 90, null], [t - 600, 60.3, 25.1, 10.5, 90, null]] }),
    fav("plane", "000f71", { hidden: true }),
    fav("plane", "000f72", { name: "QXT772", points: [[t - 900, 50.0, 5.0, 420, 45, 31000]] }),
  ]));
  assert.equal(await press("#favourites-import"), "Added 3 favourites, updated 0, 4 positions added.");
  const listed = await ask("GET", "/api/favourites");
  const rows = Object.fromEntries(listed.body.items.map((row) => [row.id, row]));
  assert.deepEqual(Object.keys(rows).sort(), ["p:000f71", "p:000f72", "s:999000101", shipId].sort());
  assert.equal(rows["s:999000101"].kept, 3);
  assert.equal(rows["s:999000101"].name, "TEST SHIP 101");
  assert.equal(rows["p:000f71"].state, "hidden");
  assert.equal(rows["p:000f71"].kept, 0);
  assert.equal(rows["p:000f71"].seen, null);
  assert.equal(rows["p:000f72"].kept, 1);
  // The same file again: nothing new.
  assert.equal(await press("#favourites-import"), "Nothing new: everything in the file was already in your Favourites.");
  // The Favourites list shows them (the websocket's rev changed).
  await page.click("#settings-close");
  await page.keyboard.press("j");
  await page.waitForSelector('#favourites-list li[data-fav="s:999000101"]');
  assert.equal(await attr('#favourites-list li[data-fav="p:000f71"]', "data-state"), "hidden");
  await shot(page, FOLDER, "c-imported-list", page.locator("#favourites"));
  await page.keyboard.press("j");
  assert.deepEqual(unexpectedErrors(), []);
});

test("d: Cancel, a file that is not a favourites file, one of a newer format, and nothing changes", async () => {
  await openData();
  const before = (await ask("GET", "/api/favourites")).body.items.length;
  await testRoute({ boxes: { save: null, open: null } });
  assert.equal(await press("#favourites-export"), "Not exported: the Save box was closed.");
  assert.equal(await press("#favourites-import"), "Not imported: the Open box was closed.");
  await testRoute({ boxes: { save: "export.json.gz", open: "import.json.gz" } });
  writeFileSync(boxFile("import.json.gz"), "not a favourites file at all");
  assert.equal(await press("#favourites-import"), "This is not a favourites file of Planeteer - MAATS, or it is damaged.");
  assert.ok(await page.$eval(SAID, (node) => node.classList.contains("is-refused")));
  writeImport("import.json.gz", doc([fav("ship", "999000102", { name: "TEST SHIP 102" })], 2));
  assert.match(await press("#favourites-import"), /^This file was written by a newer version of Planeteer - MAATS/);
  // A plane with no fixed address can never come in.
  writeImport("import.json.gz", doc([fav("plane", "~abc123")]), false);
  assert.match(await press("#favourites-import"), /^This is not a favourites file/);
  assert.equal((await ask("GET", "/api/favourites")).body.items.length, before);
  await shot(page, FOLDER, "d-refused", page.locator("#favourites-data"));
  assert.deepEqual(unexpectedErrors(), []);
  assert.deepEqual(external, []);
});

test("e: from the keyboard the button keeps the focus while the box is open and after; leaving the tab empties the line", async () => {
  await openData();
  await page.focus("#favourites-export");
  await page.keyboard.press("Enter");
  await until(async () => (await attr("#favourites-data", "data-busy")) === "", "the block stayed busy");
  assert.match(await text(SAID), /^Exported \d+ favourites? and [\d,]+ positions?\.$/);
  assert.equal(await page.evaluate(() => document.activeElement?.id), "favourites-export", "the button lost the focus");
  assert.equal(await attr("#favourites-export", "aria-disabled"), "false");
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement?.id), "favourites-import");
  await page.click("#settings-tab-about");
  await page.click("#settings-tab-data");
  assert.equal(await text(SAID), "");
  await page.click("#settings-close");
  assert.deepEqual(unexpectedErrors(), []);
  assert.deepEqual(external, []);
});
