// The window tests for what goes wrong or overlaps: hurried key presses, a
// tracked object that leaves, a connection that drops for a moment, awkward
// data, no map installed, a small window. Same set-up as e2e.test.mjs: the
// real engine with the fake fleet and the real page in headless Edge.
//
//   cd window && npm run test:window
//
// Screenshots go to tests/artifacts/window/, named edge-*.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  findLoneObject, freePort, launchBrowser, mapSettled, openPage, shot, sleep, startTestEngine,
  stopEngine, whereOnScreen,
} from "./harness.mjs";

const FOLDER = "window";
const VIEWPORT = { width: 1366, height: 768 };

let port, engine, browser, page, external, items;

/** Ends the page's websocket, as a dropped connection would; the engine keeps running. */
const dropLink = () => page.evaluate(() => window.__sockets.at(-1).close());

const fleet = (expression) => page.evaluate(`window.__maats.fleet.${expression}`);
const save = (name) => shot(page, FOLDER, `edge-${name}`);
const engineState = () => page.evaluate(() => fetch("/api/state").then((reply) => reply.json()));
const fleetIs = (ships, planes) => page.waitForFunction(([ships, planes]) => {
  const size = window.__maats.fleet.size();
  return size.ships === ships && size.planes === planes;
}, [ships, planes]);

/**
 * Waits until the hurried presses have all been carried out: the page and the
 * engine both show the ship layer as `on`, and still do a moment later. (The
 * page's fleet alone is no proof: it passes through empty and full on the way.)
 */
async function shipsSettle(on) {
  const want = on ? 3000 : 0;
  let agreed = 0;
  for (let tries = 0; tries < 60 && agreed < 3; tries++) {
    await sleep(150);
    const state = await engineState();
    const size = await fleet("size()");
    const pressed = await page.getAttribute('#toolbar-left [data-layer="ships"]', "aria-pressed");
    const now = state.layers.ships === on && state.sources[0].count === want
      && size.ships === want && pressed === String(on);
    agreed = now ? agreed + 1 : 0;
  }
  assert.equal(agreed, 3, `the ship layer did not settle ${on ? "on" : "off"}`);
}

before(async () => {
  port = await freePort();
  engine = await startTestEngine(port);
  browser = await launchBrowser();
  // The page's websockets are kept where the test can reach them, to cut one.
  ({ page, external, items } = await openPage(browser, port, VIEWPORT, (page) => page.addInitScript(() => {
    window.__sockets = [];
    window.WebSocket = class extends WebSocket {
      constructor(...args) {
        super(...args);
        window.__sockets.push(this);
      }
    };
  })));
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
});

test("S and P pressed together at the start give both whole fleets", async () => {
  await mapSettled(page);
  await page.keyboard.press("s");
  await page.keyboard.press("p");
  await fleetIs(3000, 1500);
  const state = await engineState();
  // (News is the fifth layer, Markets the sixth, Races the seventh and Hazards the eighth, Ports and Airports the ninth and
  // tenth, Temperature, Rain, Wind and Radar the weather maps, then Travel advice, then the four From satellites
  // layers; they are off here either way.)
  const { news = false, markets = false, races = false, hazards = false, temperature = false, rain = false, wind = false,
    radar = false, ports = false, airports = false, advisories = false, clouds = false, fires = false, ash = false,
    aurora = false, ...four } = state.layers;
  assert.deepEqual([clouds, fires, ash, aurora], [false, false, false, false]);
  assert.deepEqual(four, { ships: true, planes: true, cameras: false, weather: false });
  assert.equal(news, false);
  assert.equal(hazards, false);
  assert.equal(ports, false);
  assert.equal(airports, false);
  assert.equal(markets, false);
  assert.equal(races, false);
  assert.equal(advisories, false);
  assert.equal(temperature, false);
  assert.equal(rain, false);
  assert.equal(wind, false);
  assert.equal(radar, false);
  // (The camera and weather sources are listed too; they are off and hold nothing.)
  assert.deepEqual(state.sources.filter((source) => ["ships", "planes"].includes(source.kind))
    .map((source) => source.count), [3000, 1500]);
});

test("a layer switched off and on in a hurry ends on, and whole", async () => {
  for (const pause of [0, 20, 60]) {
    for (let press = 0; press < 4; press++) {
      await page.keyboard.press("s");
      if (pause) await sleep(pause);
    }
    await shipsSettle(true);
  }
  // And an odd number of presses ends off, with nothing left behind.
  for (let press = 0; press < 3; press++) await page.keyboard.press("s");
  await shipsSettle(false);
  await page.keyboard.press("s");
  await shipsSettle(true);
  assert.deepEqual(external, []);
});

test("the hover card keeps up with new reports while the pointer rests", async () => {
  const id = await findLoneObject(page, items, 1, 8);
  await mapSettled(page);
  const at = await whereOnScreen(page, items, id);
  await page.mouse.move(at.x - 60, at.y - 60);
  await page.mouse.move(at.x, at.y, { steps: 6 });
  await page.waitForSelector("#hover-card", { state: "visible" });
  await save("hover-ring");

  // A new report with another speed arrives; the pointer has not moved.
  await page.evaluate((id) => {
    const { fleet } = window.__maats;
    const item = fleet.itemOf(id);
    item[4] = 123.4;
    item[6] += 1;
    fleet.update([item]);
  }, id);
  assert.match(await page.textContent("#hover-card"), /123\.4 kn/);
  await page.mouse.move(40, 300);
  await page.waitForSelector("#hover-card", { state: "hidden" });
});

test("a tracked object that leaves keeps its panel, which says so", async () => {
  // A plane only this test knows, far from everything, so that the engine's
  // own reports cannot bring it back; the test answers for the engine.
  const id = "p:7e57ed";
  const item = [id, 1, -48, -128, 430, 90, Date.now() / 1000, 90, 1, "TEST123", 36, 36000];
  let left = false;
  await page.route("**/api/object/**", (route) => (left
    ? route.fulfill({ status: 404, body: "" })
    : route.fulfill({ json: {
      id, kind: 1, name: item[9], fields: [["Callsign", item[9]], ["Type", "Test aircraft"]],
      lat: item[2], lon: item[3], speed_kn: item[4], course: item[5], ts: item[6],
      source: "Test planes", trail: [],
    } })));
  // Arrivals are no news while a picture is still filling in (the tests before
  // this one switched layers); wait until one object arriving counts again.
  await page.waitForFunction(() => window.__maats.fleet.newsOpen, null, { timeout: 30000 });
  await page.evaluate((item) => {
    const { map, fleet, bus } = window.__maats;
    map.jumpTo({ center: [item[3], item[2]], zoom: 7 });
    fleet.update([item]);
    bus.emit("fleet:select", { id: item[0] });
  }, item);
  await page.waitForFunction(() => document.querySelectorAll("#details-fields dt").length === 2);
  // (A line of news waits until the one before it has been up long enough to read.)
  const newsSays = (words) => page.waitForFunction(
    (words) => document.querySelector("#news-text").textContent.includes(words), words, { timeout: 8000 });
  await newsSays("Plane TEST123 appeared");

  // The engine says it is gone.
  left = true;
  await page.evaluate((id) => window.__maats.fleet.remove([id]), id);
  await page.waitForFunction(() => /No longer in the picture/.test(
    document.querySelector("#details-notice").textContent), null, { timeout: 8000 });
  assert.ok(await page.isVisible("#details"));
  assert.equal(await fleet("selectedId"), id);
  assert.equal(await fleet("following"), false);
  assert.equal(await page.locator("#details-fields dt").count(), 2, "the last details were cleared");
  await newsSays("Plane TEST123 left the picture");
  await save("tracked-object-left");

  // It reports again: it is back on the map, still selected, and the notice goes.
  left = false;
  await page.evaluate((item) => window.__maats.fleet.update([item]), item);
  assert.ok(await fleet(`positionOf(${JSON.stringify(id)})`));
  await page.waitForSelector("#details-notice", { state: "hidden", timeout: 8000 });
  // Back in the picture but not followed: Center on the tracking strip shows, and the first Esc is its
  // (CHANGED, "Tracking and looking around"); the next lets go.
  await page.waitForSelector("#map-center", { state: "visible" });
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => window.__maats.fleet.following, null, { timeout: 4000 });
  await page.keyboard.press("Escape");
  await page.waitForSelector("#details", { state: "hidden" });
  // Esc lets go as Stop does (stage R1): "Stopped tracking NAME." with Undo in the Notes slot for 8 seconds, ahead
  // of the feeds' notes.
  await page.waitForFunction(() => window.__maats.slots.notes().now?.id === "own:stopped", null, { timeout: 3000 });
  await page.unroute("**/api/object/**");
  await page.evaluate((id) => window.__maats.fleet.remove([id]), id);
});

test("a connection that drops for a moment does not end the tracking", async () => {
  const id = await findLoneObject(page, items, 0, 7);
  await page.evaluate((id) => window.__maats.bus.emit("fleet:select", { id }), id);
  await page.waitForSelector("#details", { state: "visible" });
  await sleep(500);

  await dropLink();
  // (#link sits in the closed Feeds pop-up: it is read, not seen. The Feeds button says it in plain sight.)
  await page.waitForSelector('#link[data-link="down"]', { state: "attached" });
  assert.equal(await page.textContent("#feeds-words"), "Engine connection lost");
  assert.equal(await page.getAttribute("#feeds", "data-state"), "lost");
  await page.waitForSelector('#link[data-link="up"]', { state: "attached", timeout: 10000 });
  await fleetIs(3000, 1500);
  assert.equal(await fleet("selectedId"), id);
  assert.equal(await fleet("following"), true);
  assert.ok(await page.isVisible("#details"));
  assert.ok(await fleet(`positionOf(${JSON.stringify(id)})`), "the tracked object did not come back");
  // The engine still reports it every 2 seconds, as it does for what is followed.
  const ts = (await fleet(`itemOf(${JSON.stringify(id)})`))[6];
  await page.waitForFunction(([id, ts]) => window.__maats.fleet.itemOf(id)[6] > ts, [id, ts], { timeout: 6000 });
  await page.keyboard.press("Escape");
});

test("a long field label does not squeeze the values of the details panel", async () => {
  await page.route("**/api/object/**", async (route) => {
    const record = await (await route.fetch()).json();
    record.fields.push(["Owner and registered operator of record", "Meridian Airways Holdings"]);
    await route.fulfill({ json: record });
  });
  const id = await findLoneObject(page, items, 1, 7);
  await page.evaluate((id) => window.__maats.bus.emit("fleet:select", { id }), id);
  await page.waitForFunction(() => /operator of record/.test(document.querySelector("#details-fields").textContent));
  const widths = await page.evaluate(() => {
    const list = document.querySelector("#details-fields");
    return { list: list.clientWidth, narrowest: Math.min(...[...list.querySelectorAll("dd")].map((dd) => dd.clientWidth)) };
  });
  assert.ok(widths.narrowest > widths.list * 0.45, `values are only ${widths.narrowest} px of ${widths.list} wide`);
  await save("long-field-label");
  await page.unroute("**/api/object/**");
  await page.keyboard.press("Escape");
  assert.deepEqual(external, []);
});

test("real feeds are credited by name, and what they have to say can be read", async () => {
  // The tests never contact a real feed. This hands the page the status the
  // engine would send with the real feeds running (the figures are invented)
  // and looks at the page in the same breath, before the next real status.
  const source = (id, label, kind, state, detail, count, credit, link, credit_detail) =>
    ({ id, label, kind, state, detail, count, age: state === "live" ? 1 : null, credit, link, credit_detail });
  const sources = [
    source("openwaters", "Open Waters AIS", "ships", "live", "A sample of the ships: zoom in to see all",
      9524, "Open Waters AIS", "https://openwaters.io/ais/#license",
      "Ship positions: Open Waters AIS (openwaters.io/ais), with data from others. An invented upstream credit"),
    source("digitraffic", "Digitraffic (Finland)", "ships", "error",
      "Digitraffic answered HTTP 503. Trying again shortly", 0, "Fintraffic / digitraffic.fi, CC 4.0 BY",
      "https://www.digitraffic.fi/en/marine-traffic/", "Source: Fintraffic / digitraffic.fi, license CC 4.0 BY"),
    source("adsbfi", "adsb.fi", "planes", "live", "Only planes near the middle of the map, and military planes world-wide. Zoom in to see every plane.", 550, "adsb.fi",
      "https://adsb.fi", "Plane positions: adsb.fi, a network of volunteer receivers. Routes by callsign: adsbdb.com"),
  ];
  // A note of the app's own left by the tests before ("Stopped tracking NAME." after their Esc) goes ahead of the
  // feeds' notes for 8 seconds (stage R1): it is let pass first.
  await page.waitForFunction(() => window.__maats.slots.notes().now?.kind !== "own", null, { timeout: 12000 });
  for (const width of [1366, 1000]) {
    await page.setViewportSize({ width, height: width === 1366 ? 768 : 560 });
    const seen = await page.evaluate(async (sources) => {
      const { bus } = window.__maats;
      const before = bus.latest("state");
      // (No place lists downloaded: the feeds alone are credited, each with its link.)
      bus.emit("state", { ...before, layers: { ships: true, planes: true }, sources,
        places: { lists: "none", built: null, credits: [] } });
      // The Notes slot (ui/slots.ts) watches the lines: its watcher runs here, before any message of the engine can.
      await new Promise((resolve) => queueMicrotask(resolve));
      const box = (node) => node.getBoundingClientRect();
      const strip = box(document.getElementById("strip-bottom"));
      const lights = [...document.querySelectorAll("#sources li")];
      const tipOf = (id) => document.querySelector(`#sources li[data-source="${id}"]`).dataset.tip;
      const facts = {
        credits: document.getElementById("credits-kept").textContent + " " + document.getElementById("credits").textContent,
        stripLinks: document.querySelectorAll("#credits a, #credits .credit-group").length,
        button: box(document.getElementById("credits-button")).right <= strip.right + 0.5
          && box(document.getElementById("credits-button")).width > 30,
        // The feeds are named in full in the credits panel (they left the strip, where they did not all fit).
        panel: (() => {
          bus.emit("credits:open", { open: true });
          // Where it comes to rest: its slide in (ui/slide.ts) brought to its end at once.
          for (const movement of document.getElementById("credits-panel").getAnimations()) movement.finish();
          const lines = [...document.querySelectorAll("#credits-list li.credit-line")].map((line) => {
            const link = line.querySelector("a.credit-link");
            return [line.closest("section").dataset.group, line.dataset.source, line.querySelector(".credit-words").textContent,
              link.textContent, link.href, link.target, link.rel];
          });
          const panel = box(document.getElementById("credits-panel")), map = box(document.getElementById("map"));
          const inside = panel.top >= map.top - 0.5 && panel.left >= map.left - 0.5 && panel.right <= map.right + 1.5
            && Math.abs(panel.bottom - strip.top) < 1;
          bus.emit("credits:open", { open: false });
          return { lines, inside, closed: document.getElementById("credits-panel").hidden };
        })(),
        // (With real feeds #credits is empty and takes no room: the kept credits are what must fit, right of
        // the Feeds button and Latest.)
        creditsInside: box(document.getElementById("credits-kept")).right <= strip.right + 0.5
          && box(document.getElementById("credits-kept")).left >= Math.max(box(document.getElementById("feeds")).right,
            box(document.getElementById("news")).right) - 0.5,
        // The From satellites button stands between the kept credits and "Credits", whole.
        spaceInside: box(document.getElementById("space-button")).left >= box(document.getElementById("credits-kept")).right - 0.5
          && box(document.getElementById("space-button")).right <= box(document.getElementById("credits-button")).left + 0.5
          && box(document.getElementById("space-button")).width > 60,
        // The Feeds button says, in its own words, which feed is failing; the failing row comes first.
        face: [document.getElementById("feeds-words").textContent, document.getElementById("feeds").dataset.state],
        order: lights.map((li) => li.dataset.source),
        tips: ["openwaters", "digitraffic"].map(tipOf),
        // Every line stays in the page while its cause holds; one at a time is in sight, in the Notes slot.
        notes: [...document.querySelectorAll("#source-notes p")].map((p) => [p.textContent, p.classList.contains("is-error") ? "is-error" : ""]),
        notesShown: [...document.querySelectorAll("#source-notes p")].filter((p) => p.checkVisibility() && box(p).width > 0).map((p) => p.textContent),
        notesWaiting: window.__maats.slots.notes().waiting.length,
        notesInMap: box(document.getElementById("slot-notes")).width > 0
          && box(document.getElementById("slot-notes")).left >= box(document.getElementById("map")).left
          && box(document.getElementById("slot-notes")).right <= box(document.getElementById("map")).right,
      };
      bus.emit("state", before);
      return facts;
    }, sources);
    assert.match(seen.credits, /Map: © OpenStreetMap contributors, Protomaps/);
    assert.doesNotMatch(seen.credits, /Test data/, "the test-data badge showed without the fake fleet");
    assert.equal(seen.stripLinks, 0, "the strip still names the feeds itself");
    assert.ok(seen.button, `the Credits button is not in sight at ${width} px`);
    // Every feed in use, the failing one too, with the full wording its terms ask for (the upstream credits included).
    assert.deepEqual(seen.panel.lines.filter((line) => line[0] !== "map"), [
      ["ships", "openwaters", "Ship positions: Open Waters AIS (openwaters.io/ais), with data from others. An invented upstream credit",
        "openwaters.io/ais", "https://openwaters.io/ais/#license", "_blank", "noopener noreferrer"],
      ["ships", "digitraffic", "Source: Fintraffic / digitraffic.fi, license CC 4.0 BY",
        "digitraffic.fi/en/marine-traffic", "https://www.digitraffic.fi/en/marine-traffic/", "_blank", "noopener noreferrer"],
      ["planes", "adsbfi", "Plane positions: adsb.fi, a network of volunteer receivers. Routes by callsign: adsbdb.com",
        "adsb.fi", "https://adsb.fi/", "_blank", "noopener noreferrer"],
    ]);
    assert.deepEqual(seen.panel.lines.filter((line) => line[0] === "map").map((line) => line[1]), ["openstreetmap", "protomaps"]);
    // (The clock's time zones add no line of their own: they are built from OpenStreetMap, credited above.)
    assert.ok(seen.panel.inside, `the credits panel does not stand on the strip inside the map at ${width} px`);
    assert.ok(seen.panel.closed);
    assert.ok(seen.creditsInside, `the credits do not fit at ${width} px`);
    assert.ok(seen.spaceInside, `the From satellites button does not fit at ${width} px`);
    assert.deepEqual(seen.face, ["1 feed failing: Ships 2", "error"]);
    assert.deepEqual(seen.order, ["digitraffic", "openwaters", "adsbfi"]);
    // What a source says is in its tooltip in full, and over the map in plain sight: one note at a time in the
    // Notes slot (8 seconds each), the others waiting their turn behind it.
    assert.match(seen.tips[0], /Open Waters AIS, live, 9,524, A sample of the ships: zoom in to see all/);
    assert.match(seen.tips[1], /failing, Digitraffic answered HTTP 503\. Trying again shortly/);
    assert.deepEqual(seen.notes, [
      ["Open Waters AISA sample of the ships: zoom in to see all", ""],
      ["Digitraffic (Finland)Digitraffic answered HTTP 503. Trying again shortly", "is-error"],
      ["adsb.fiOnly planes near the middle of the map, and military planes world-wide. Zoom in to see every plane.", ""],
    ]);
    assert.deepEqual(seen.notesShown, ["Open Waters AISA sample of the ships: zoom in to see all"], "not exactly one note is in sight");
    assert.equal(seen.notesWaiting, 2, "the other two notes do not wait their turn");
    assert.ok(seen.notesInMap, `the Notes slot is not inside the map at ${width} px`);
  }
  // A picture of it (the next real status may already have replaced it: it is only a picture).
  await page.setViewportSize(VIEWPORT);
  await page.evaluate((sources) => {
    const { bus } = window.__maats;
    bus.emit("state", { ...bus.latest("state"), layers: { ships: true, planes: true }, sources });
  }, sources);
  await save("live-feed-credits-and-notes");
  await page.evaluate(() => fetch("/api/state").then((reply) => reply.json())
    .then((state) => window.__maats.bus.emit("state", { ...window.__maats.bus.latest("state"), ...state })));
  assert.deepEqual(external, []);
});

test("a long list of real details, with links and missing values, stays readable", async () => {
  // The shape of what the real feeds describe (every value invented).
  const fields = [
    ["Callsign", "TST123"], ["Registration", "OH-TST"], ["Type", "A very long aircraft type name for testing (A359)"],
    ...Array.from({ length: 30 }, (_, i) => [`Row ${i + 1}`, `value ${i + 1}`]),
    ["Wikipedia", "https://en.wikipedia.org/wiki/Example_of_a_rather_long_article_title_(ship)"],
    ["Photo", "https://commons.wikimedia.org/wiki/File:Example.jpg"],
    ["Data credit", "Invented Feed (https://example.org/feed/). An invented credit line that is long enough "
      + "to need more than one line in the panel, as real ones do"],
  ];
  const id = await findLoneObject(page, items, 0, 7);
  const item = items.get(id);
  await page.route("**/api/object/**", (route) => route.fulfill({ json: {
    id, kind: 0, cls: 2, name: null, fields, lat: item[2], lon: item[3], speed_kn: item[4], course: null,
    ts: item[6], source: "Digitraffic (Finland), Open Waters AIS", trail: [],
  } }));
  await page.evaluate((id) => window.__maats.bus.emit("fleet:select", { id }), id);
  // (Every row but the credit, which is written out at the foot.)
  await page.waitForFunction((rows) => document.querySelectorAll("#details-fields dt").length === rows,
    fields.length - 1);
  const seen = await page.evaluate(() => {
    const body = document.querySelector(".details-body");
    const list = document.querySelector("#details-fields");
    return {
      title: document.getElementById("details-title").textContent,
      kind: document.getElementById("details-kind").textContent,
      scrolls: body.scrollHeight > body.clientHeight && getComputedStyle(body).overflowY === "auto",
      sideways: Math.max(list.scrollWidth - list.clientWidth, body.scrollWidth - body.clientWidth),
      links: [...list.querySelectorAll("dd a")].map((a) => [a.textContent, a.href, a.target]),
      longestValue: Math.max(...[...list.querySelectorAll("dd")].map((dd) => dd.getBoundingClientRect().height
        / parseFloat(getComputedStyle(dd).lineHeight))),
      credit: (() => {
        const credit = document.getElementById("details-credit");
        const style = getComputedStyle(credit);
        return {
          shown: !credit.hidden, text: credit.textContent, align: style.textAlign,
          wide: credit.getBoundingClientRect().width >= list.getBoundingClientRect().width - 1,
          links: [...credit.querySelectorAll("a")].map((a) => [a.textContent, a.href, a.target]),
        };
      })(),
      panelFits: document.getElementById("details").getBoundingClientRect().bottom
        <= document.getElementById("strip-bottom").getBoundingClientRect().top + 0.5,
    };
  });
  assert.equal(seen.title, id.slice(2));            // no name: the number stands in
  assert.equal(seen.kind, "Ship, tanker");          // the class comes with the record, no hover needed
  assert.ok(seen.scrolls, "a long list cannot be scrolled");
  assert.ok(seen.sideways <= 1, "a long value pushes the panel sideways");
  assert.ok(seen.panelFits);
  // A link says whose site it is; the address itself is behind it.
  assert.deepEqual(seen.links, [
    ["en.wikipedia.org", "https://en.wikipedia.org/wiki/Example_of_a_rather_long_article_title_(ship)", "_blank"],
    ["commons.wikimedia.org", "https://commons.wikimedia.org/wiki/File:Example.jpg", "_blank"],
  ]);
  assert.ok(seen.longestValue < 3.5, `a value takes ${seen.longestValue.toFixed(1)} lines`);
  // The credit is a sentence at the foot: full width, read from the left, its address a link.
  assert.ok(seen.credit.shown && seen.credit.wide);
  assert.ok(["left", "start"].includes(seen.credit.align), `the credit is aligned ${seen.credit.align}`);
  assert.match(seen.credit.text, /^Invented Feed \(example\.org\/feed\)\. An invented credit line/);
  assert.deepEqual(seen.credit.links, [["example.org/feed", "https://example.org/feed/", "_blank"]]);
  await save("long-real-details");
  await page.evaluate(() => { document.querySelector(".details-body").scrollTop = 1e6; });
  await save("long-real-details-foot");
  await page.unroute("**/api/object/**");
  await page.keyboard.press("Escape");
  assert.deepEqual(external, []);
});

test("with no map installed the window says what to do, and fits at its smallest size", async () => {
  const home = mkdtempSync(join(tmpdir(), "maats-no-map-"));
  const barePort = await freePort();
  const bare = await startTestEngine(barePort, home);
  try {
    // The smallest window the shell allows (1000 x 600) less its title bar.
    const opened = await openPage(browser, barePort, { width: 1000, height: 560 });
    const small = opened.page;
    assert.ok(await small.isVisible("#no-map"));
    assert.match(await small.getAttribute("#no-map-open", "data-tip"), /get_pack\.py/);
    assert.equal(await small.getAttribute('#toolbar-right [data-style="ops"]', "aria-disabled"), "true");
    // The Satellite button shows only once a satellite map is installed.
    assert.ok(await small.isHidden('#toolbar-right [data-style="satellite"]'));
    // A look cannot be chosen: there is nothing it would change. Key 2 (Satellite) does nothing without its map.
    for (const key of ["2", "3"]) await small.keyboard.press(key);
    await small.click('#toolbar-right [data-style="ops"]', { force: true });
    assert.equal(await small.getAttribute('#toolbar-right [data-style="ops"]', "aria-pressed"), "true");
    assert.equal(await small.getAttribute('#toolbar-right [data-style="satellite"]', "aria-pressed"), "false");

    await small.keyboard.press("s");
    await small.waitForFunction(() => window.__maats.fleet.size().ships === 3000);
    for (const toolbar of ["toolbar-left", "toolbar-right"]) {
      const fits = await small.evaluate((id) => {
        const bar = document.getElementById(id);
        return bar.scrollHeight <= bar.clientHeight;
      }, toolbar);
      assert.ok(fits, `#${toolbar} does not fit in a 1000 x 560 window`);
    }
    await sleep(1100);
    await shot(small, FOLDER, "edge-no-map-smallest-window");
    assert.deepEqual(opened.external, []);
    await opened.context.close();
  } finally {
    await stopEngine(bare);
    rmSync(home, { recursive: true, force: true });
  }
});

test("the window is called Planeteer - MAATS, and the name fits in its corner without moving the counters", async () => {
  // Where the counters stand, with ships, planes and weather on (left edge of "Ships"): since the find box moved
  // into the top bar (between the name and the counters) they stand right of it. At 1000 px the weather cell is
  // narrower since stage R1's review (its scope on its name's line), and the find box takes that room.
  const shipsBefore = { 1920: 586, 1366: 446, 1000: 413 };
  for (const [width, height] of [[1920, 1080], [1366, 768], [1000, 560]]) {
    const opened = await openPage(browser, port, { width, height });
    const small = opened.page;
    // On, whatever the earlier tests left them at; put back as they were at the end.
    const layers = ["ships", "planes", "weather"];
    const pressed = (layer) => small.getAttribute(`#toolbar-left [data-layer="${layer}"]`, "aria-pressed");
    const wereOn = [];
    for (const layer of layers) wereOn.push((await pressed(layer)) === "true");
    for (const [i, layer] of layers.entries()) if (!wereOn[i]) await small.click(`#toolbar-left [data-layer="${layer}"]`);
    await small.waitForFunction((layers) => layers.every((layer) =>
      document.querySelector(`#toolbar-left [data-layer="${layer}"]`).getAttribute("aria-pressed") === "true"), layers);
    await sleep(1500);
    const seen = await small.evaluate(() => {
      const box = (selector) => document.querySelector(selector).getBoundingClientRect();
      const mark = document.querySelector(".wordmark");
      const strip = document.getElementById("strip-top");
      return {
        title: document.title, label: mark.getAttribute("aria-label"),
        main: document.querySelector(".wordmark-main").textContent,
        sub: document.querySelector(".wordmark-sub").textContent,
        shown: mark.innerText.replace(/\s+/g, " ").trim(),
        mark: box(".wordmark").toJSON(), mainBox: box(".wordmark-main").toJSON(), subBox: box(".wordmark-sub").toJSON(),
        toolbar: box("#toolbar-left").toJSON(), ships: box('#strip-top .readout[data-layer="ships"]').toJSON(),
        clock: box("#strip-top .clock").toJSON(), stripFits: strip.scrollWidth <= strip.clientWidth,
        search: box("#search").toJSON(),
      };
    });
    assert.equal(seen.title, "Planeteer - MAATS");
    assert.equal(seen.label, "Planeteer - MAATS");
    assert.deepEqual([seen.main, seen.sub], ["Planeteer", "MAATS"]);
    assert.equal(seen.shown, "PLANETEER MAATS");
    // Both words inside the name's own box, the box inside the toolbar's width, and nothing pushed.
    for (const part of [seen.mainBox, seen.subBox]) {
      assert.ok(part.left >= seen.mark.left - 0.5 && part.right <= seen.mark.right + 0.5, `the name is cut at ${width} px`);
    }
    assert.ok(seen.mark.right <= seen.toolbar.right + 0.5, `the name is wider than the toolbar at ${width} px`);
    assert.ok(seen.mainBox.right < seen.ships.left, `the name runs into the counters at ${width} px`);
    assert.ok(seen.mark.right <= seen.search.left && seen.search.right <= seen.ships.left,
      `the find box does not stand between the name and the counters at ${width} px`);
    assert.equal(Math.round(seen.ships.left), shipsBefore[width], `the counters moved at ${width} px`);
    assert.ok(seen.stripFits && seen.clock.right <= width, `the top strip overflows at ${width} px`);
    await shot(small, "rename", `name-${width}`);
    await shot(small, "rename", `name-corner-${width}`, small.locator("#strip-top"));
    for (const [i, layer] of layers.entries()) if (!wereOn[i]) await small.click(`#toolbar-left [data-layer="${layer}"]`);
    assert.deepEqual(opened.external, []);
    await opened.context.close();
  }
});
