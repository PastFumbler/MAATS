// Cameras and weather in the window: the real page in headless Edge against
// the real engine with the fake fleet, with the camera and weather routes
// answered by a stand-in written here. So these tests say what the WINDOW
// does with the contract in docs/ARCHITECTURE.md, whatever the engine has
// built so far, and nothing of it ever leaves this PC:
//
//   - the engine is never told that Cameras or Weather is on (the stand-in
//     keeps those two switches to itself), so it contacts nobody;
//   - pictures are data: addresses, or addresses on a camera host answered
//     here before any request is sent; the players are stand-in pages too.
//
//   cd window && npm run test:window
//
// Every step saves a screenshot to tests/artifacts/cameras/.

import assert from "node:assert/strict";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  findLoneObject, freePort, goTo, launchBrowser, mapSettled, openPage, pictureFacts, reveal, shot, sleep,
  slidesSettled, startTestEngine, stopEngine, TEST_HOME, whereOnScreen,
} from "./harness.mjs";

const FOLDER = "cameras";
const VIEWPORT = { width: 1600, height: 900 };
/** Where the stand-in cameras are (near Helsinki; the positions are made up). */
const PLACE = [24.94, 60.17];
const ZOOM = 11;

// ---------------------------------------------------------------- the stand-in

const svg = (words, colour) => "data:image/svg+xml," + encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="${colour}"/>`
  + `<text x="320" y="190" font-size="34" text-anchor="middle" fill="#fff" font-family="sans-serif">${words}</text></svg>`);
const SVG_BODY = decodeURIComponent(svg("Stand-in picture from a camera host", "#27506e").split(",")[1]);

/**
 * Addresses the page may ask for besides the engine's: every one is answered
 * here, none is sent. The picture host is the one the engine's own made-up
 * cameras use (engine/cameras/fake.py), which its page policy lets through;
 * ".invalid" is a name that can never exist.
 */
const HOST_PICTURE = "https://pictures.maats-test.invalid/STANDIN";
const HOST_YOUTUBE = "https://www.youtube-nocookie.com/embed/";
const HOST_WINDY = "https://webcams.windy.com/webcams/public/embed/player/";
const STAND_IN_HOSTS = [HOST_PICTURE, HOST_YOUTUBE, HOST_WINDY];

const CREDITS = {
  fi: ["Finland road cameras", "Source: Fintraffic / digitraffic.fi, license CC 4.0 BY", "https://www.digitraffic.fi/en/road-traffic/", "CC BY 4.0"],
  "us-iowa": ["Iowa DOT", "Iowa DOT", "https://iowadot.gov/", "CC BY 4.0"],
  youtube: ["YouTube live streams", "Stand-in Harbour Channel. Live on YouTube", "https://www.youtube.com/t/terms", "YouTube's own player only"],
  osm: ["OpenStreetMap webcams", "© OpenStreetMap contributors", "https://www.openstreetmap.org/copyright", "ODbL"],
  windy: ["Windy Webcams", "Webcams provided by windy.com", "https://www.windy.com/webcams", "Windy Webcams API terms"],
};

function camera(source, n, dx, dy, mode, kind, name, more = {}) {
  const [label, credit, link, licence] = CREDITS[source];
  return {
    id: `c:${source}:${n}`, name, mode, kind, lat: PLACE[1] + dy, lon: PLACE[0] + dx,
    url: svg(name, "#1f4a3a"), still_url: null, refresh_s: 60, direction: null,
    source: label, credit, credit_link: link, licence, page: null, ...more,
  };
}

const CAMERAS = [
  camera("fi", 1, 0, 0, "image", "road", "Stand-in road camera", { direction: "North-east" }),
  camera("fi", 2, 0.05, 0.02, "image", "road", "Camera whose picture fails", { url: "data:image/png;base64,AAAA" }),
  camera("us-iowa", 3, -0.05, 0.02, "hls", "road", "Camera with live video",
    { url: "https://video.invalid/stream.m3u8", still_url: svg("Still of the video camera", "#4a3a1f"), refresh_s: null }),
  camera("youtube", 4, 0.05, -0.02, "youtube", "port", "Harbour live stream",
    { url: "abcDEF12_-x", refresh_s: null, page: "https://www.youtube.com/watch?v=abcDEF12_-x" }),
  camera("osm", 5, -0.05, -0.02, "link", "city", "Town square webcam",
    { url: "https://example.org/town-square-cam", refresh_s: null }),
  camera("windy", 6, 0.1, 0, "image", "weather", "Hilltop weather camera", {
    page: "https://www.windy.com/webcams/6", player: `${HOST_WINDY}6/day`, refresh_s: 600, reask: true,
    updated: Date.now() / 1000 - 600, credit_also: { text: "add a webcam", link: "https://www.windy.com/webcams/add" },
  }),
  camera("fi", 7, -0.1, 0, "image", "airport", "Fast camera on a real host", { url: `${HOST_PICTURE}7.jpg`, refresh_s: 5 }),
  camera("fi", 8, 0, 0.04, "image", "other", "Another camera"),
  camera("osm", 9, 0, -0.04, "link", "port", "Quay webcam", { url: "https://example.org/quay", refresh_s: null }),
];

/** 27 camera sources, as the engine lists them. Two are off unless asked for; one failed, one is old. */
const SOURCE_IDS = ["fi", "us-alertca", "us-iowa", "ca-bc", "hk", "us-austin", "gb-tfl", "is", "es-madrid",
  "ca-toronto", "ca-calgary", "us-ashcam", "au-qld", "us-aviationwx", "us-buoys", "es-basque", "us-glerl",
  "us-iem", "fr-lyon", "youtube", "osm", "ca-qc", "ca-vancouver", "windy", "au-nsw-maritime", "es-dgt", "au-nsw"];
const OPT_IN = ["es-dgt", "au-nsw"];

function makeStandIn() {
  const stub = {
    layers: { cameras: false, weather: false },
    settings: { cameras_on: [], cameras_off: [] },
    cameras: [...CAMERAS],
    more: false,
    near: [],
    /** Ids of camera sources whose first list is still on its way. */
    loading: [],
    weather: { temp_c: 5.24, wind_kmh: 24.1, wind_deg: 187, code: 53, text: "Drizzle", points: 9, scope: "view",
      at: Date.now() / 1000 },
    /** What the page asked for. */
    asked: { cameras: [], camera: [], open: [], weather: 0, settings: [], pictures: [], frames: [] },
    /** The last report of every ship and plane the engine sent, by id. */
    items: new Map(),
    lastStatus: null,
    socket: null,

    sources() {
      const cameras = SOURCE_IDS.map((id) => {
        const optIn = OPT_IN.includes(id);
        const enabled = optIn ? stub.settings.cameras_on.includes(id) : !stub.settings.cameras_off.includes(id);
        let state = stub.layers.cameras && enabled ? "live" : "off";
        if (state === "live" && id === "gb-tfl") state = "error";
        if (state === "live" && id === "hk") state = "stale";
        if (state === "live" && stub.loading.includes(id)) state = "connecting";
        const [label, credit, link, licence] = CREDITS[id] ?? [`Stand-in ${id}`, `Credit of ${id}`, "https://example.org/", "an open licence"];
        return {
          id, label, kind: "cameras", state, detail: "", count: state === "live" || state === "stale" ? 100 : 0,
          age: state === "off" ? null : 7200, credit, link, credit_detail: credit,
          error: state === "error" ? "The list could not be fetched: HTTP 503" : state === "stale" ? "Timed out" : null,
          licence: id === "es-dgt" ? "opt-in: legal notice says personal and private use" : licence,
          default_on: !optIn, enabled,
        };
      });
      return [...cameras, {
        id: "open-meteo", label: "Open-Meteo", kind: "weather", state: stub.layers.weather ? "live" : "off",
        detail: "", count: 0, age: stub.layers.weather ? 20 : null, credit: "Weather data by Open-Meteo.com",
        link: "https://open-meteo.com/", credit_detail: "Weather data by Open-Meteo.com, CC BY 4.0",
      }];
    },
    /** The engine's own status with the stand-in's layers and sources in place of whatever it has. */
    status(real) {
      return {
        ...real, layers: { ...real.layers, ...stub.layers },
        sources: [...real.sources.filter((source) => !["cameras", "weather"].includes(source.kind)), ...stub.sources()],
      };
    },
    send(message) {
      stub.socket?.send(JSON.stringify(message));
    },
    pushStatus() {
      if (stub.lastStatus) stub.send({ t: "status", ...stub.status(stub.lastStatus) });
    },
  };

  stub.install = async (page) => {
    await page.routeWebSocket(/\/ws$/, (socket) => {
      const server = socket.connectToServer();
      stub.socket = socket;
      server.onMessage((text) => {
        const message = JSON.parse(text);
        if (message.t === "upd") for (const item of message.items) stub.items.set(item[0], item);
        if (message.t === "gone") for (const id of message.ids) stub.items.delete(id);
        // The engine's own weather is not the stand-in's.
        if (message.t === "weather") return;
        if (message.t !== "status") return socket.send(text);
        stub.lastStatus = { layers: message.layers, sources: message.sources };
        socket.send(JSON.stringify({ t: "status", ...stub.status(stub.lastStatus) }));
      });
      socket.onMessage((text) => server.send(text));
    });

    await page.route(/\/api\/state$/, async (route) => {
      const real = await (await route.fetch()).json();
      stub.lastStatus = { layers: real.layers, sources: real.sources };
      await route.fulfill({ json: { ...real, ...stub.status(real), settings: { ...real.settings, ...stub.settings } } });
    });
    await page.route(/\/api\/layers$/, async (route) => {
      // Cameras and Weather stay here; the engine is only told about the rest.
      const { cameras, weather, ...rest } = route.request().postDataJSON();
      if (cameras !== undefined) stub.layers.cameras = cameras;
      if (weather !== undefined) stub.layers.weather = weather;
      const real = await (await route.fetch({ postData: JSON.stringify(rest) })).json();
      await route.fulfill({ json: { ...real, ...stub.layers } });
      stub.pushStatus();
    });
    await page.route(/\/api\/settings$/, async (route) => {
      const wanted = route.request().postDataJSON();
      stub.asked.settings.push(wanted);
      const { cameras_on, cameras_off, ...rest } = wanted;
      if (cameras_on) stub.settings.cameras_on = cameras_on;
      if (cameras_off) stub.settings.cameras_off = cameras_off;
      const real = await (await route.fetch({ postData: JSON.stringify(rest) })).json();
      await route.fulfill({ json: { ...real, ...stub.settings } });
      stub.pushStatus();
    });
    await page.route(/\/api\/cameras\?/, async (route) => {
      const query = new URL(route.request().url()).searchParams;
      const [west, south, east, north] = query.get("bbox").split(",").map(Number);
      const zoom = Number(query.get("zoom"));
      stub.asked.cameras.push({ bbox: [west, south, east, north], zoom });
      const inside = stub.layers.cameras && zoom >= 9
        ? stub.cameras.filter((one) => one.lat >= south && one.lat <= north && one.lon >= west && one.lon <= east) : [];
      await route.fulfill({
        json: { cameras: inside.map((one) => [one.id, one.lat, one.lon, one.mode, one.kind]), more: stub.more, min_zoom: 9 },
      });
    });
    await page.route(/\/api\/camera\/[^/]+$/, async (route) => {
      const id = decodeURIComponent(route.request().url().split("/").pop());
      stub.asked.camera.push(id);
      const found = stub.cameras.find((one) => one.id === id);
      if (found) await route.fulfill({ json: found });
      else await route.fulfill({ status: 404, json: { error: "unknown camera" } });
    });
    await page.route(/\/api\/open$/, async (route) => {
      stub.asked.open.push(route.request().postDataJSON());
      await route.fulfill({ status: 204 });
    });
    await page.route(/\/api\/weather$/, async (route) => {
      stub.asked.weather++;
      await route.fulfill({ json: stub.weather });
    });
    await page.route(/\/api\/object\//, async (route) => {
      const reply = await route.fetch();
      if (!reply.ok()) return route.fulfill({ response: reply });
      await route.fulfill({ json: { ...(await reply.json()), cameras_near: stub.layers.cameras ? stub.near : [] } });
    });

    // What would be the internet: a picture on a camera host, and the two players.
    const context = page.context();
    await context.route(`${HOST_PICTURE}**`, async (route) => {
      stub.asked.pictures.push(route.request().url());
      await route.fulfill({ contentType: "image/svg+xml", body: SVG_BODY });
    });
    for (const host of [HOST_YOUTUBE, HOST_WINDY]) {
      await context.route(`${host}**`, async (route) => {
        stub.asked.frames.push(route.request().url());
        await route.fulfill({ contentType: "text/html", body: "<body style='background:#123;color:#fff'>stand-in player" });
      });
    }
  };
  return stub;
}

// ---------------------------------------------------------------- the tests

let port, engine, browser, page, external, errors, stub;

const save = (name, locator) => shot(page, FOLDER, name, locator);
const text = (selector) => page.textContent(selector);
const pressed = (layer) => page.getAttribute(`#toolbar-left [data-layer="${layer}"]`, "aria-pressed");
const markers = () => page.evaluate(() => window.__maats.cameras.list().map((marker) => marker[0]));

/** Where a camera's marker is drawn, in page pixels. */
function markerPoint(id) {
  return page.evaluate((id) => {
    const { map, cameras } = window.__maats;
    const marker = cameras.list().find((one) => one[0] === id);
    if (!marker) return null;
    const corner = map.getContainer().getBoundingClientRect();
    const at = map.project([marker[2], marker[1]]);
    return { x: corner.left + at.x, y: corner.top + at.y };
  }, id);
}

async function pointAt(id) {
  const at = await markerPoint(id);
  assert.ok(at, `${id} is not on the map`);
  await page.mouse.move(at.x - 40, at.y - 40);
  await page.mouse.move(at.x, at.y, { steps: 4 });
  return at;
}

/** Clicks a camera's marker and waits for the panel to show it. */
async function choose(id) {
  const at = await pointAt(id);
  await page.mouse.click(at.x, at.y);
  const name = CAMERAS.find((one) => one.id === id)?.name ?? stub.cameras.find((one) => one.id === id).name;
  await page.waitForFunction((name) => document.getElementById("camera-title").textContent === name, name);
  // The docked panel may still be sliding in (ui/slide.ts): measured where it rests.
  await slidesSettled(page);
}

/** Only the stand-in addresses may have been asked for besides the engine. */
function nothingLeftThisPc() {
  const strangers = external.filter((url) => !STAND_IN_HOSTS.some((host) => url.startsWith(host)));
  assert.deepEqual(strangers, [], "the page asked for something outside this machine");
}

/** Errors of the page, less what the engine's page policy says about a stand-in frame it does not know. */
function pageErrors() {
  return errors.filter((line) => !(/Content Security Policy/i.test(line) && line.includes("webcams.windy.com")));
}

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  rmSync(join(TEST_HOME, "settings.json"), { force: true });
  port = await freePort();
  engine = await startTestEngine(port);
  browser = await launchBrowser();
  stub = makeStandIn();
  ({ page, external, errors } = await openPage(browser, port, VIEWPORT, stub.install));
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
});

test("a: Cameras and Weather are switches like Ships and Planes, off at the start", async () => {
  await mapSettled(page);
  for (const layer of ["ships", "planes", "cameras", "weather"]) {
    assert.equal(await pressed(layer), "false", `${layer} is on at the start`);
    // Off, a switch says nothing under its name (it used to say "off").
    assert.equal((await text(`#toolbar-left [data-layer="${layer}"] .tool-value`)).trim(), "");
  }
  assert.equal(await page.getAttribute('#toolbar-left [data-layer="cameras"]', "data-keys"), "C");
  assert.equal(await page.getAttribute('#toolbar-left [data-layer="weather"]', "data-keys"), "W");
  assert.ok(await page.isVisible("#start-hint"));
  // The start card: it says the map is empty and offers four buttons (it names no layer and prints no key).
  assert.equal(await text("#start-words"), "Nothing is on the map yet.");
  assert.deepEqual(await page.$$eval("#start-buttons button", (all) => all.map((one) => one.textContent.trim())),
    ["Show ships", "Show planes", "Show news", "Take the tour"]);
  assert.equal(await page.locator("#start-hint kbd").count(), 0);
  assert.equal(await page.evaluate(() => document.getElementById("start-hint").parentElement.id), "slot-alert");
  // The eleven switches (News is the fifth, Markets the sixth, Races the seventh, Hazards the eighth, Travel advice
  // the ninth, Ports and Airports the tenth and eleventh) look alike: same size, an icon each.
  const boxes = await page.evaluate(() => [...document.querySelectorAll("#toolbar-left .tool")].map((tool) => {
    const box = tool.getBoundingClientRect();
    return [Math.round(box.width), Math.round(box.height), tool.querySelectorAll("svg.icon use").length];
  }));
  assert.equal(boxes.length, 11);
  assert.ok(boxes.every((box) => String(box) === String(boxes[0])), `the switches differ: ${JSON.stringify(boxes)}`);

  // The weather readout is there, dim and empty.
  assert.equal((await text("#weather-temp")).trim(), "–");
  assert.ok(!(await page.getAttribute("#weather", "class")).includes("is-on"));
  assert.ok(await page.isHidden("#weather-wind"));
  // Nothing was asked of the cameras or the weather.
  assert.deepEqual([stub.asked.cameras.length, stub.asked.camera.length, stub.asked.weather], [0, 0, 0]);
  // 27 camera sources are one light in the strip, not 27.
  assert.equal(await page.locator('#sources li[data-source="cameras"]').count(), 1);
  assert.ok(await page.locator("#sources li").count() <= 9);   // (one more since Hazards, one since Travel advice)
  assert.match(await text('#sources li[data-source="cameras"]'), /Cameras\s*off\s*27 sources/);
  await save("a-start");
  nothingLeftThisPc();
});

test("b: Cameras on while zoomed out: nothing is asked for, and the map says to zoom in", async () => {
  await page.keyboard.press("c");
  await page.waitForFunction(() => document.querySelector('#toolbar-left [data-layer="cameras"]').getAttribute("aria-pressed") === "true");
  // (A feed's note stays in the page while its cause holds; it is in sight, in the Notes slot at the top left
  // of the map, for its 8 seconds only: read by its text.)
  await page.waitForSelector('#source-notes p[data-source="cameras"]', { state: "attached" });
  assert.equal(await text('#source-notes p[data-source="cameras"]'), "CamerasZoom in to see cameras");
  assert.equal(await page.evaluate(() => document.getElementById("source-notes").parentElement.id), "slot-notes");
  assert.equal((await text('#toolbar-left [data-layer="cameras"] .tool-value')).trim(), "zoom in");
  assert.ok(await page.isHidden("#start-hint"));
  // (From zoom 5 the hand-picked live streams are asked for: livecams.test.mjs.)
  await goTo(page, PLACE[0], PLACE[1], 4.6);
  await sleep(2500);
  assert.equal(stub.asked.cameras.length, 0, "the cameras were asked for below zoom 5");
  assert.deepEqual(await markers(), []);
  // One failed source and one with an old list are said in the strip's one light, not in 27 lines over the map.
  assert.equal(await page.locator("#source-notes p").count(), 1);
  assert.match(await text('#sources li[data-source="cameras"]'), /Cameras\s*live\s*2,400 from 25 sources, 2 not answering/);
  await save("b-zoomed-out");
  nothingLeftThisPc();
});

test("c: zoomed in, the cameras of the view are asked for once and drawn", async () => {
  await goTo(page, PLACE[0], PLACE[1], ZOOM);
  await page.waitForFunction(() => window.__maats.cameras.list().length === 9);
  assert.equal(stub.asked.cameras.length, 1);
  const { bbox, zoom } = stub.asked.cameras[0];
  assert.equal(zoom, ZOOM);
  const view = await page.evaluate(() => window.__maats.bus.latest("view").bbox);
  assert.ok(bbox[0] < view[0] && bbox[1] < view[1] && bbox[2] > view[2] && bbox[3] > view[3],
    "the box asked for does not reach beyond the view");
  assert.ok(bbox[2] - bbox[0] < 2 * (view[2] - view[0]), "the box asked for is far larger than the view");
  await page.waitForFunction(() => document.querySelector('#toolbar-left [data-layer="cameras"] .tool-value').textContent === "9");
  assert.equal(await page.locator("#source-notes p[data-source='cameras']").count(), 0, "the note stayed after zooming in");

  // The glyphs are really drawn: a marker's own colour is on the map where it stands.
  await sleep(300);
  const at = await markerPoint("c:fi:1");
  const patch = await page.screenshot({ clip: { x: at.x - 12, y: at.y - 12, width: 24, height: 24 } });
  const drawn = await pictureFacts(page, patch);
  assert.ok(drawn.colours > 8 && drawn.brightness > 40,
    `no glyph where the camera is: ${drawn.colours} colours, brightness ${drawn.brightness.toFixed(0)}`);

  // A small move stays inside what was fetched: no new request.
  await page.evaluate(() => window.__maats.map.panBy([60, 30], { animate: false }));
  await sleep(2500);
  assert.equal(stub.asked.cameras.length, 1, "a small move asked the engine again");
  // A move right out of it asks again.
  await page.evaluate(() => window.__maats.map.panBy([2400, 0], { animate: false }));
  await page.waitForFunction(() => window.__maats.cameras.list().length === 0);
  assert.equal(stub.asked.cameras.length, 2);
  await goTo(page, PLACE[0], PLACE[1], ZOOM);
  await page.waitForFunction(() => window.__maats.cameras.list().length === 9);

  // The strip no longer names the camera sources (they did not all fit): the credits panel does, in full,
  // those whose cameras are in view first.
  assert.equal(await page.locator("#credits .credit-group, #credits a, #credits .credit-more").count(), 0);
  await page.click("#credits-button");
  await page.waitForSelector('#credits-panel[data-open="true"]', { state: "visible" });
  await slidesSettled(page);
  const cameraCredits = await page.$$eval('#credits-list section[data-group="cameras"] li', (all) => all.map((line) => ({
    head: line.classList.contains("credit-head") ? line.textContent : null, source: line.dataset.source ?? null,
    inview: line.dataset.inview === "true", words: line.querySelector(".credit-words")?.textContent ?? null,
    licence: line.querySelector(".credit-licence")?.textContent ?? null,
    href: line.querySelector("a.credit-link")?.getAttribute("href") ?? null,
    target: line.querySelector("a.credit-link")?.target ?? null,
  })));
  assert.equal(cameraCredits[0].head, "In view now");
  assert.deepEqual(cameraCredits.filter((line) => line.inview).map((line) => line.source).sort(),
    ["fi", "osm", "us-iowa", "windy", "youtube"]);
  // (Many: folded behind their heading, which says how many; every one is still in the panel.)
  assert.match(cameraCredits[6].head, /^Other sources in use\(\d+\)$/);
  assert.ok(cameraCredits.slice(7).length > 0 && cameraCredits.slice(7).every((line) => line.source && !line.inview));
  assert.deepEqual(cameraCredits.find((line) => line.source === "fi"), {
    head: null, source: "fi", inview: true, words: "Source: Fintraffic / digitraffic.fi, license CC 4.0 BY",
    licence: "Licence: CC BY 4.0", href: "https://www.digitraffic.fi/en/road-traffic/", target: "_blank",
  });
  await save("c-credits-panel");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#credits-panel", { state: "hidden" });
  assert.equal(await page.evaluate(() => window.__maats.cameras.list().length), 9, "Esc for the credits touched the cameras");
  // Windy's line, in its own words and linked, is kept apart where it cannot be pushed out of sight.
  const windy = page.locator('#credits-kept [data-credit="windy"] a');
  assert.equal(await windy.textContent(), "Webcams provided by windy.com");
  assert.equal(await windy.getAttribute("href"), "https://www.windy.com/webcams");
  assert.equal(await windy.getAttribute("target"), "_blank");
  assert.ok(await windy.isVisible());
  await save("c-markers", page.locator("#map"));
  await save("c-markers-full-window");
  nothingLeftThisPc();
});

test("d: hover names the camera; click shows its picture, and the map stays where it is", async () => {
  await pointAt("c:fi:1");
  await page.waitForSelector("#hover-card:not([hidden])");
  // The name is asked for once the pointer rests.
  await page.waitForFunction(() => document.querySelector("#hover-card .card-name").textContent === "Stand-in road camera");
  assert.equal(await text("#hover-card .card-kind"), "Road camera");
  assert.match(await text("#hover-card .pairs"), /Shows\s*Still picture\s*Source\s*Finland road cameras/);
  assert.equal(await text("#hover-card .card-foot"), "Click to view");
  await save("d-hover-card");

  const centre = await page.evaluate(() => window.__maats.map.getCenter().toArray());
  await choose("c:fi:1");
  assert.ok(await page.isVisible("#details"));
  assert.equal(await page.getAttribute("#details", "data-form"), "camera");
  assert.ok(await page.isHidden("#details-stop"), "Stop shows, yet nothing is tracked under the camera");
  assert.equal(await text("#camera-kind"), "Road camera, Finland road cameras");
  await page.waitForSelector("#camera-media img");
  const img = page.locator("#camera-media img");
  assert.equal(await img.getAttribute("referrerpolicy"), "no-referrer");
  assert.ok((await img.getAttribute("src")).startsWith("data:image/svg+xml"));
  assert.ok(await img.evaluate((image) => image.naturalWidth > 0), "the picture did not draw");
  assert.match(await text("#camera-age"), /^Picture loaded (just now|\d+ s ago), a new one every 1 min$/);
  await sleep(2100);
  assert.match(await text("#camera-age"), /^Picture loaded \d+ s ago/, "the picture's age does not count up");
  assert.match(await text("#camera-facts"), /Shows\s*Still picture\s*Looks\s*North-east\s*Latitude\s*60\.1700° N/);
  // The credit with its link, and the licence.
  assert.match(await text("#camera-credit"), /Credit\s*Source: Fintraffic \/ digitraffic\.fi, license CC 4\.0 BY\s*Licence\s*CC BY 4\.0/);
  const credit = page.locator("#camera-credit a");
  assert.equal(await credit.getAttribute("href"), "https://www.digitraffic.fi/en/road-traffic/");
  assert.equal(await credit.getAttribute("target"), "_blank");
  assert.match(await credit.getAttribute("rel"), /noopener/);
  // A camera is looked at, not tracked: the map has not moved and nothing is followed.
  await sleep(600);
  assert.deepEqual(await page.evaluate(() => window.__maats.map.getCenter().toArray()), centre);
  assert.equal(await page.evaluate(() => window.__maats.fleet.selectedId), null);
  assert.equal((await text("#camera-close-text")).trim(), "Close camera");
  await save("d-picture");
  nothingLeftThisPc();
});

test("e: a picture that does not load says so; live video shows its still with a note", async () => {
  await choose("c:fi:2");
  await page.waitForSelector("#camera-media .camera-blank");
  assert.match(await text("#camera-media"), /Picture did not load/);
  assert.equal(await page.locator("#camera-media img").count(), 0);
  assert.ok(await page.isHidden("#camera-age"));
  assert.match(await text("#camera-credit"), /Licence\s*CC BY 4\.0/);
  await save("e-picture-did-not-load", page.locator("#details"));

  await choose("c:us-iowa:3");
  await page.waitForSelector("#camera-media img");
  assert.match(decodeURIComponent(await page.getAttribute("#camera-media img", "src")), /Still of the video camera/);
  assert.match(await text("#camera-note"), /live video.*still picture instead/);
  assert.equal(await page.locator("#camera-media video, #camera-media iframe").count(), 0);
  assert.match(await text("#camera-age"), /a new one every 5 min/);
  await save("e-video-still", page.locator("#details"));
  nothingLeftThisPc();
});

test("f: a YouTube stream: its own player, made on click and gone when the panel closes", async () => {
  await choose("c:youtube:4");
  assert.equal(await page.locator("iframe").count(), 0, "a frame was made before the user asked");
  assert.deepEqual(stub.asked.frames, []);
  assert.match(await text("#camera-media"), /Nothing is fetched from YouTube until you press play/);
  assert.match(await text("#camera-credit"), /Stand-in Harbour Channel/);
  // The credit leads to YouTube's Terms of Service, in the PC's browser.
  assert.equal(await page.getAttribute("#camera-credit a", "href"), "https://www.youtube.com/t/terms");
  assert.equal(await page.getAttribute("#camera-credit a", "target"), "_blank");
  await save("f-youtube-before", page.locator("#details"));
  await page.click('#camera-media [data-act="play"]');
  // The first time: the one-time note on YouTube's player, then its own Play (livecams.test.mjs tests it in full).
  await page.click('#camera-media [data-act="agree"]');
  const frame = page.locator("#camera-media iframe");
  await frame.waitFor();
  const player = "https://www.youtube-nocookie.com/embed/abcDEF12_-x?autoplay=1&widget_referrer=https%3A%2F%2Fgithub.com%2FPastFumbler%2FMAATS";
  assert.equal(await frame.getAttribute("src"), player);
  // The player is told which site shows it (it refuses otherwise), and is closed in. Its own links (the
  // logo, the title) may open a new window, which the window hands to the PC's browser (allow-popups);
  // it can never send this window anywhere (no allow-top-navigation), nor slip its sandbox.
  assert.equal(await frame.getAttribute("referrerpolicy"), "strict-origin-when-cross-origin");
  const sandbox = (await frame.getAttribute("sandbox")).split(" ").sort();
  assert.deepEqual(sandbox, ["allow-popups", "allow-presentation", "allow-same-origin", "allow-scripts"]);
  await sleep(500);
  assert.deepEqual(stub.asked.frames, [player]);
  // "Open on YouTube" goes through the engine, by the camera's id.
  await page.click('#camera-actions [data-act="open"]');
  await page.waitForFunction(() => /Opened in your browser/.test(document.getElementById("camera-notice").textContent));
  assert.deepEqual(stub.asked.open, [{ camera: "c:youtube:4" }]);
  await save("f-youtube-playing", page.locator("#details"));

  await page.keyboard.press("Escape");
  await page.waitForSelector("#details", { state: "hidden" });
  assert.equal(await page.locator("iframe").count(), 0, "the player outlived its panel");
  nothingLeftThisPc();
});

test("g: a link-only camera: the engine opens its page, the window goes nowhere", async () => {
  await pointAt("c:osm:5");
  await page.waitForSelector("#hover-card:not([hidden])");
  assert.equal(await text("#hover-card .card-foot"), "Click for its link");
  await choose("c:osm:5");
  assert.equal(await page.locator("#camera-media img, #camera-media iframe").count(), 0);
  assert.match(await text("#camera-media"), /No picture inside Planeteer - MAATS/);
  const open = page.locator('#camera-actions [data-act="open"]');
  assert.equal((await open.textContent()).trim(), "Open in browser");
  assert.match(await text("#camera-note"), /opens example\.org in your browser\. Planeteer - MAATS has not checked that page/);
  assert.match(await text("#camera-credit"), /© OpenStreetMap contributors\s*Licence\s*ODbL/);
  const address = page.url();
  stub.asked.open.length = 0;
  await open.click();
  await page.waitForFunction(() => /Opened in your browser/.test(document.getElementById("camera-notice").textContent));
  // Only the camera's id is sent: the engine opens the address it holds itself.
  assert.deepEqual(stub.asked.open, [{ camera: "c:osm:5" }]);
  assert.equal(page.url(), address);
  assert.equal(page.context().pages().length, 1, "a second window was opened");
  await save("g-link-only", page.locator("#details"));
  nothingLeftThisPc();
});

test("h: a camera with its owner's player and page (Windy): picture first, player on request", async () => {
  await choose("c:windy:6");
  await page.waitForSelector("#camera-media img");
  assert.match(await text("#camera-age"), /^Picture taken 10 min ago, loaded (just now|\d+ s ago), a new one every 10 min$/);
  // Windy's credit ("Mention us") right under its picture and player, and only there: said once.
  assert.deepEqual(await page.locator("#camera-terms a").evaluateAll((links) => links.map((a) => [a.textContent, a.href, a.target])), [
    ["Webcams provided by windy.com", "https://www.windy.com/webcams", "_blank"],
    ["add a webcam", "https://www.windy.com/webcams/add", "_blank"],
  ]);
  assert.match(await text("#camera-terms"), /^Credit\s*Webcams provided by windy\.com · add a webcam$/);
  assert.equal(await page.locator("#camera-credit a").count(), 0, "Windy's credit is said twice");
  assert.match(await text("#camera-credit"), /Licence\s*Windy Webcams API terms/);
  // A Windy camera says nothing of who runs it, and has no live link here.
  assert.ok(await page.isHidden("#camera-about"));
  assert.match(await text("#camera-note"), /opens www\.windy\.com in your browser/);
  assert.equal(await page.locator("iframe").count(), 0);
  // Windy's terms: the picture never larger than it comes, and itself a link to its page on Windy.
  const picture = page.locator("#camera-media img");
  assert.match(await picture.getAttribute("class"), /own-size/);
  assert.match(await picture.getAttribute("class"), /opens-page/);
  assert.match(await picture.getAttribute("title"), /page at www\.windy\.com in your browser/);
  const shownAt = await picture.evaluate((img) => [img.getBoundingClientRect().width, img.naturalWidth]);
  assert.ok(shownAt[0] <= shownAt[1] + 0.5, "Windy's picture is drawn larger than it is");
  stub.asked.open.length = 0;
  await picture.click();
  await page.waitForFunction(() => /Opened in your browser/.test(document.getElementById("camera-notice").textContent));
  assert.deepEqual(stub.asked.open, [{ camera: "c:windy:6" }]);       // the id only: the engine holds the address
  assert.equal(await page.locator("#camera-media.is-large").count(), 0, "a Windy picture was enlarged");
  assert.equal(page.context().pages().length, 1, "a second window was opened");
  await save("h-windy-picture", page.locator("#details"));
  await page.click('#camera-actions [data-act="play"]');
  const frame = page.locator("#camera-media iframe");
  await frame.waitFor();
  assert.equal(await frame.getAttribute("src"), `${HOST_WINDY}6/day`);
  // Only YouTube's player may open a window (its links go to the browser); Windy's stays as closed in as before.
  assert.equal(await frame.getAttribute("sandbox"), "allow-scripts allow-same-origin allow-presentation");
  assert.doesNotMatch(await text("#camera-terms"), /YouTube|Google/, "YouTube's Terms shown beside another owner's player");
  assert.ok(await page.isVisible("#camera-terms"), "Windy's credit went when its player started");
  assert.ok(await page.isHidden("#camera-age"));
  // Choosing another camera takes the player away.
  await choose("c:fi:8");
  assert.equal(await page.locator("iframe").count(), 0);
  nothingLeftThisPc();
});

test("i: a picture is asked for again after 30 s at the soonest, with a counter where that is harmless", async () => {
  const cameraAsks = stub.asked.camera.filter((id) => id === "c:fi:7").length;
  stub.asked.pictures.length = 0;
  await choose("c:fi:7");
  await page.waitForSelector("#camera-media img");
  const started = Date.now();
  assert.deepEqual(stub.asked.pictures, [`${HOST_PICTURE}7.jpg`]);
  // Its source says every 5 s; the window never goes faster than 30.
  assert.match(await text("#camera-age"), /a new one every 30 s$/);
  await sleep(27000);
  assert.equal(stub.asked.pictures.length, 1, "the picture was asked for again within 27 s");
  while (stub.asked.pictures.length < 2 && Date.now() - started < 45000) await sleep(250);
  assert.deepEqual(stub.asked.pictures, [`${HOST_PICTURE}7.jpg`, `${HOST_PICTURE}7.jpg?t=1`]);
  assert.ok(Date.now() - started >= 29500);
  // The record was read again first: for some sources the address has changed by then.
  assert.ok(stub.asked.camera.filter((id) => id === "c:fi:7").length >= cameraAsks + 2);
  await page.waitForFunction(() => /^Picture loaded (just now|[0-5] s ago)/.test(document.getElementById("camera-age").textContent));
  assert.equal(await page.getAttribute("#camera-media img", "referrerpolicy"), "no-referrer");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#details", { state: "hidden" });
  nothingLeftThisPc();
});

/** Puts extra stand-in cameras on the map (or takes them off again) and has the page ask afresh. */
async function withCameras(list) {
  stub.cameras = list;
  await goTo(page, PLACE[0] + 3, PLACE[1], ZOOM);
  await goTo(page, PLACE[0], PLACE[1], ZOOM);
  await page.waitForFunction((count) => window.__maats.cameras.list().length === count, list.length);
}

const sized = (width, height, words) => "data:image/svg+xml," + encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="#3a2f5a"/>`
  + `<rect x="2" y="2" width="${width - 4}" height="${height - 4}" fill="none" stroke="#ffd24d" stroke-width="4"/>`
  + `<text x="${width / 2}" y="${height - 16}" font-size="${Math.round(height / 12)}" text-anchor="middle" fill="#fff" font-family="sans-serif">${words}</text></svg>`);

const rectOf = (selector) => page.locator(selector).evaluate((node) => {
  const box = node.getBoundingClientRect();
  return { left: box.left, top: box.top, right: box.right, bottom: box.bottom, width: box.width, height: box.height };
});

test("i2: cameras on one spot share one marker, and the panel steps through their views", async () => {
  const same = [41, 42, 43].map((n) => [`c:fi:${n}`, "Mast camera", "image", null]);
  const mast = [41, 42, 43].map((n) => camera("fi", n, 0.02, 0.05, "image", "road", "Mast camera",
    { url: svg(`Mast view ${n - 40}`, "#3a2f5a"), same_place: same }));
  await withCameras([...CAMERAS, ...mast]);
  // Twelve cameras, ten markers: the three of the mast are one spot.
  const spots = await page.evaluate(() => window.__maats.cameras.spots().map((spot) => spot.ids));
  assert.equal(spots.length, 10);
  assert.deepEqual(spots.find((ids) => ids.length > 1), ["c:fi:41", "c:fi:42", "c:fi:43"]);
  await page.waitForFunction(() => document.querySelector('#toolbar-left [data-layer="cameras"] .tool-value').textContent === "12");

  await pointAt("c:fi:41");
  await page.waitForSelector("#hover-card:not([hidden])");
  assert.equal(await text("#hover-card .card-foot"), "3 cameras here. Click to view them");
  await save("i2-three-cameras-one-marker", page.locator("#map"));
  await choose("c:fi:41");
  await page.waitForSelector("#camera-views:not([hidden])");
  assert.equal(await text("#camera-views .view-count"), "3 cameras at this place");
  assert.deepEqual(await page.locator("#camera-views .view").allTextContents(), ["View 1", "View 2", "View 3"]);
  assert.deepEqual(await page.locator("#camera-views .view").evaluateAll((all) => all.map((one) => one.getAttribute("aria-pressed"))),
    ["true", "false", "false"]);
  await page.waitForSelector("#camera-media img");
  assert.match(decodeURIComponent(await page.getAttribute("#camera-media img", "src")), /Mast view 1/);

  // The other views can be reached: each is one click away.
  for (const [n, pressed] of [[2, ["false", "true", "false"]], [3, ["false", "false", "true"]]]) {
    await page.click(`#camera-views [data-camera="c:fi:${40 + n}"]`);
    await page.waitForFunction((n) => decodeURIComponent(document.querySelector("#camera-media img")?.src ?? "").includes(`Mast view ${n}`), n);
    assert.deepEqual(await page.locator("#camera-views .view").evaluateAll((all) => all.map((one) => one.getAttribute("aria-pressed"))), pressed);
    assert.equal(await page.evaluate(() => window.__maats.bus.latest("camera:select").id), `c:fi:${40 + n}`);
  }
  await save("i2-views-of-one-place", page.locator("#details"));
  // A camera that stands alone shows no such row.
  await choose("c:fi:8");
  assert.ok(await page.isHidden("#camera-views"));
  await page.keyboard.press("Escape");
  await page.waitForSelector("#details", { state: "hidden" });
  nothingLeftThisPc();
});

test("i3: a picture of any shape is shown whole; a click shows it large over the map, and back", async () => {
  const extra = [
    camera("fi", 44, 0.02, 0.05, "image", "road", "Camera with a 4:3 picture", { url: sized(352, 288, "caption at the foot") }),
    camera("fi", 45, -0.02, 0.05, "image", "road", "Camera with a large picture", { url: sized(1280, 720, "caption at the foot") }),
    camera("fi", 46, 0.02, -0.05, "image", "road", "Camera with a tiny picture", { url: sized(160, 90, "tiny") }),
  ];
  await withCameras([...CAMERAS, ...extra]);

  // 4:3 in a 16:9 place: the whole picture lies inside the place, nothing is cut off below.
  await choose("c:fi:44");
  await page.waitForSelector("#camera-media img");
  let box = await rectOf("#camera-media");
  let image = await rectOf("#camera-media img");
  assert.ok(Math.abs(box.width / box.height - 16 / 9) < 0.03, `the picture's place is ${box.width} x ${box.height}`);
  assert.ok(image.top >= box.top - 0.5 && image.bottom <= box.bottom + 0.5 && image.left >= box.left - 0.5
    && image.right <= box.right + 0.5, `the picture sticks out of its place: ${JSON.stringify([image, box])}`);
  assert.equal(await page.locator("#camera-media img").evaluate((img) => getComputedStyle(img).objectFit), "contain");
  assert.deepEqual(await page.locator("#camera-media img").evaluate((img) => [img.naturalWidth, img.naturalHeight]), [352, 288]);
  // What is drawn is the picture's own colour right down to the foot of the place (its frame line included).
  const foot = await page.screenshot({ clip: { x: box.left + box.width / 2 - 20, y: box.bottom - 12, width: 40, height: 10 } });
  assert.ok((await pictureFacts(page, foot)).colours > 1, "the foot of the picture is not in its place");
  await save("i3-four-by-three-whole", page.locator("#details"));

  // A picture with more to show than the panel has room for: a click shows it large.
  await choose("c:fi:45");
  await page.waitForSelector("#camera-media img.can-enlarge");
  assert.equal(await page.getAttribute("#camera-media img", "title"), "Click to enlarge");
  const centre = await page.evaluate(() => window.__maats.map.getCenter().toArray());
  await page.click("#camera-media img");
  await page.waitForSelector("#camera-media.is-large");
  // (It comes in with a short movement of its own: measured where it rests.)
  await page.waitForFunction(() => document.getElementById("camera-media").getAnimations().length === 0);
  box = await rectOf("#camera-media");
  const map = await rectOf("#map");
  assert.ok(Math.abs(box.left - map.left) < 2 && Math.abs(box.right - map.right) < 2 && Math.abs(box.top - map.top) < 2
    && Math.abs(box.bottom - map.bottom) < 2, `the large picture is not over the map: ${JSON.stringify([box, map])}`);
  assert.ok(box.width > 900, "the picture did not get larger");
  assert.ok(await page.isVisible("#camera-stage-note"));
  assert.equal(await page.getAttribute("#camera-media img", "title"), "Click to put it back");
  // Never larger than it is: 1280 x 720 at the most.
  const drawn = await page.locator("#camera-media img").evaluate((img) => getComputedStyle(img).objectFit);
  assert.equal(drawn, "scale-down");
  await save("i3-picture-shown-large");
  // Esc puts the picture back first; the camera stays on show.
  await page.keyboard.press("Escape");
  await page.waitForSelector("#camera-media:not(.is-large)");
  assert.ok(await page.isVisible("#details"));
  assert.equal(await text("#camera-title"), "Camera with a large picture");
  box = await rectOf("#camera-media");
  const stage = await rectOf("#camera-stage");
  assert.ok(box.width <= stage.width + 0.5 && box.height <= stage.height + 0.5);
  // A second click on the large picture does the same; another camera starts small again.
  await page.click("#camera-media img");
  await page.waitForSelector("#camera-media.is-large");
  await page.click("#camera-media img");
  await page.waitForSelector("#camera-media:not(.is-large)");
  await page.click("#camera-media img");
  await page.waitForSelector("#camera-media.is-large");
  await page.evaluate(() => window.__maats.bus.emit("camera:select", { id: "c:fi:46" }));
  await page.waitForFunction(() => document.getElementById("camera-title").textContent === "Camera with a tiny picture");
  await page.waitForSelector("#camera-media img");
  assert.equal(await page.locator("#camera-media.is-large").count(), 0);
  // A picture that already fits has nothing more to show: no click.
  assert.equal(await page.locator("#camera-media img.can-enlarge").count(), 0);
  assert.deepEqual(await page.evaluate(() => window.__maats.map.getCenter().toArray()), centre);
  await page.keyboard.press("Escape");
  await page.waitForSelector("#details", { state: "hidden" });
  nothingLeftThisPc();
});

test("i4: a stream and a link that lies on it are one group; the stream comes first; a plain http page is named as not secure", async () => {
  const extra = [
    // The stream first in the list: drawn in that order, the link would lie on top of it.
    camera("youtube", 47, 0.03, 0.06, "youtube", "port", "Stream under a link",
      { url: "abcDEF12_-y", refresh_s: null, page: "https://www.youtube.com/watch?v=abcDEF12_-y" }),
    camera("osm", 48, 0.03, 0.0603, "link", "city", "Link lying on the stream", { url: "https://example.org/hotel", refresh_s: null }),
    camera("osm", 49, -0.03, 0.06, "link", "city", "Webcam on a plain http page",
      { url: "http://webcam.example.nl/", page: "https://www.openstreetmap.org/node/49", refresh_s: null }),
  ];
  await withCameras([...CAMERAS, ...extra]);
  const at = await markerPoint("c:youtube:47");
  const link = await markerPoint("c:osm:48");
  assert.ok(Math.hypot(at.x - link.x, at.y - link.y) < 3, "the two markers are not on top of each other");
  // Too close to point at one by one: one group marker, drawn for the stream, whose ring lists the stream first
  // (docs/ARCHITECTURE.md, "Cameras close together: groups"; tests/window/camgroups.test.mjs has the rest).
  const group = await page.evaluate(() => window.__maats.cameras.groups().find((one) => one.ids.includes("c:osm:48")));
  assert.deepEqual([group.key, group.ids], ["c:youtube:47", ["c:youtube:47", "c:osm:48"]]);
  await page.mouse.move(at.x - 40, at.y - 40);
  await page.mouse.move(at.x, at.y, { steps: 4 });
  await page.waitForFunction(() => !document.getElementById("camera-ring").hidden);
  assert.ok(await page.isHidden("#hover-card"));
  assert.deepEqual(await page.locator("#camera-ring .ring-item").evaluateAll((all) => all.map((one) => one.dataset.camera)),
    ["c:youtube:47", "c:osm:48"]);
  await page.click('#camera-ring [data-camera="c:youtube:47"]');
  await page.waitForFunction(() => document.getElementById("camera-title").textContent === "Stream under a link");
  assert.ok(await page.evaluate(() => document.getElementById("camera-ring").hidden));

  // The link-only camera's button leads to its `url` (the webcam's page), and the words say where, and that it is not secure.
  await choose("c:osm:49");
  assert.equal(await text("#camera-note"),
    "The button opens webcam.example.nl (not a secure page) in your browser. Planeteer - MAATS has not checked that page.");
  assert.equal(await page.locator("#camera-credit a[href^='http:'], #camera-actions a").count(), 0, "a plain http address became a link");
  await save("i4-plain-http-link", page.locator("#details"));
  await page.keyboard.press("Escape");
  await page.waitForSelector("#details", { state: "hidden" });
  nothingLeftThisPc();
});

test("i5: while camera lists are still being fetched, the window says so instead of showing nought", async () => {
  stub.loading = ["fi", "is", "osm"];
  stub.pushStatus();
  await withCameras([]);
  await page.waitForSelector('#source-notes p[data-source="cameras-loading"]', { state: "attached" });
  assert.equal(await text('#source-notes p[data-source="cameras-loading"]'), "CamerasFetching the camera lists: 22 of 25 are in");
  assert.equal((await text('#toolbar-left [data-layer="cameras"] .tool-value')).trim(), "loading");
  assert.match(await text('#sources li[data-source="cameras"]'), /2,100 from 25 sources, 3 still loading, 2 not answering/);
  await save("i5-lists-still-loading");
  stub.loading = [];
  stub.pushStatus();
  await page.waitForSelector('#source-notes p[data-source="cameras-loading"]', { state: "detached" });
  // Every list in and still nothing here: now it is a plain nought.
  assert.equal((await text('#toolbar-left [data-layer="cameras"] .tool-value')).trim(), "0");
  await withCameras([...CAMERAS]);
  nothingLeftThisPc();
});

test("j: a tracked ship lists the cameras near it; one click shows a camera, one more leads back", async () => {
  await page.keyboard.press("s");
  await page.waitForFunction(() => window.__maats.fleet.size().ships === 3000);
  const id = await findLoneObject(page, stub.items, 0, ZOOM);
  const item = stub.items.get(id);
  // A camera exactly where the ship is: the pointer there must still mean the ship.
  const under = camera("fi", 99, 0, 0, "image", "port", "Camera under the ship");
  const where = await page.evaluate((id) => window.__maats.fleet.positionOf(id), id);
  [under.lon, under.lat] = where;
  stub.cameras.push(under);
  stub.near = [[under.id, under.name, 0.02, "image"], ["c:osm:5", "Town square webcam", 3.24, "link"]];
  await page.evaluate(() => window.__maats.map.panBy([1, 0], { animate: false }));
  await page.waitForFunction(() => window.__maats.cameras.list().some((marker) => marker[0] === "c:fi:99"), null, { timeout: 15000 });
  await mapSettled(page);

  const at = await whereOnScreen(page, stub.items, id);
  await page.mouse.move(at.x - 30, at.y - 30);
  await page.mouse.move(at.x, at.y, { steps: 4 });
  await page.waitForSelector("#hover-card:not([hidden])");
  assert.match(await text("#hover-card .card-kind"), /^Ship/);
  assert.equal(await text("#hover-card .card-foot"), "Click to track. Right-click for more.");
  await page.mouse.click(at.x, at.y);
  await page.waitForSelector("#details-near li");
  assert.equal(await page.getAttribute("#details", "data-form"), "object");
  assert.equal(await page.evaluate(() => window.__maats.fleet.selectedId), id);
  assert.deepEqual(await page.locator("#details-near li").allTextContents(),
    ["Camera under the ship20 m, still picture", "Town square webcam3.2 km, link to its page"]);
  await page.locator(".details-body.form-object").evaluate((body) => { body.scrollTop = body.scrollHeight; });
  await save("j-cameras-nearby", page.locator("#details"));

  await page.click('#details-near [data-camera="c:fi:99"]');
  await page.waitForFunction(() => document.getElementById("camera-title").textContent === "Camera under the ship");
  assert.equal(await page.getAttribute("#details", "data-form"), "camera");
  const name = item[9];
  assert.equal((await text("#camera-close-text")).trim(), `Back to ${name}`);
  // The ship is still tracked underneath.
  assert.equal(await page.evaluate(() => window.__maats.fleet.selectedId), id);
  await save("j-camera-from-ship", page.locator("#details"));
  await page.click("#camera-close");
  await page.waitForFunction(() => document.getElementById("details").dataset.form === "object");
  assert.ok(await page.isVisible("#details-stop"));
  assert.equal(await text("#details-title"), name);
  // Esc now lets go of the ship, as before.
  await page.keyboard.press("Escape");
  await page.waitForSelector("#details", { state: "hidden" });
  await page.keyboard.press("s");
  await page.waitForFunction(() => window.__maats.fleet.size().ships === 0);
  stub.cameras.pop();
  stub.near = [];
  nothingLeftThisPc();
});

test("k: the weather readout: temperature, wind with its arrow, conditions, and what area it is for", async () => {
  await goTo(page, PLACE[0], PLACE[1], ZOOM);
  assert.equal(stub.asked.weather, 0, "the weather was asked for before it was switched on");
  await page.keyboard.press("w");
  await page.waitForFunction(() => document.getElementById("weather").classList.contains("is-on"));
  assert.equal(stub.asked.weather, 1);
  assert.equal(await pressed("weather"), "true");
  assert.equal((await text("#weather-temp")).trim(), "5.2 °C");
  assert.equal((await text("#weather-speed")).trim(), "24 km/h");
  assert.equal(await text("#weather-text"), "Drizzle");
  assert.equal(await text("#weather-scope"), "average in view");
  // Wind from 187 degrees (just west of south) blows towards 7 degrees: the arrow points almost straight up.
  assert.equal(await page.locator("#weather-arrow").evaluate((arrow) => arrow.style.transform), "rotate(7deg)");
  assert.match(await page.getAttribute("#weather", "data-tip"), /average of 9 points.*Wind from S 187°.*Open-Meteo\.com/);
  // The credit, with its link, while the weather is on.
  const credit = page.locator("#credits-kept a", { hasText: "Weather data by Open-Meteo.com" });
  assert.equal(await credit.getAttribute("href"), "https://open-meteo.com/");
  assert.equal(await credit.getAttribute("target"), "_blank");
  assert.ok(await credit.isVisible());
  await save("k-weather", page.locator("#strip-top"));
  await save("k-weather-full-window");

  // The engine sends a new reading by itself: a wide view gives the middle point only.
  stub.send({ t: "weather", ...stub.weather, temp_c: -3.06, wind_kmh: 8, wind_deg: 270, text: "Light snow", points: 1, scope: "centre" });
  await page.waitForFunction(() => document.getElementById("weather-scope").textContent === "at centre");
  assert.equal((await text("#weather-temp")).trim().replace("−", "-"), "-3.1 °C");
  assert.equal(await text("#weather-text"), "Light snow");
  assert.equal(await page.locator("#weather-arrow").evaluate((arrow) => arrow.style.transform), "rotate(90deg)");
  assert.match(await page.getAttribute("#weather", "data-tip"), /middle of the map/);

  // The user's units.
  await page.evaluate(() => {
    const { bus } = window.__maats;
    const state = bus.latest("state");
    bus.emit("state", { ...state, settings: { ...state.settings, units: "nautical" } });
  });
  assert.equal((await text("#weather-speed")).trim(), "4 kn");
  await page.evaluate(() => {
    const { bus } = window.__maats;
    const state = bus.latest("state");
    bus.emit("state", { ...state, settings: { ...state.settings, units: "metric" } });
  });

  // An old reading is shown dim; an unknown one as a dash.
  stub.send({ t: "weather", ...stub.weather, at: Date.now() / 1000 - 3600 });
  await page.waitForFunction(() => document.getElementById("weather").classList.contains("is-stale"));
  assert.ok(!(await page.getAttribute("#weather", "class")).includes("is-on"));
  await save("k-weather-old", page.locator("#strip-top"));
  stub.send({ t: "weather", temp_c: null, wind_kmh: null, wind_deg: null, code: null, text: null, points: 0, scope: "view", at: null });
  await page.waitForFunction(() => document.getElementById("weather-temp").textContent.trim() === "–");
  assert.ok(await page.isHidden("#weather-wind"));

  await page.keyboard.press("w");
  await page.waitForFunction(() => document.querySelector('#toolbar-left [data-layer="weather"]').getAttribute("aria-pressed") === "false");
  assert.equal((await text("#weather-temp")).trim(), "–");
  assert.doesNotMatch((await text("#credits-kept")) + (await text("#credits")), /Open-Meteo/);
  // A reading that arrives while the weather is off is not shown.
  stub.send({ t: "weather", ...stub.weather });
  await sleep(300);
  assert.equal((await text("#weather-temp")).trim(), "–");
  nothingLeftThisPc();
});

test("l: the camera sources: one light, a list with every source, and a switch for the opt-in ones", async () => {
  const light = page.locator('#sources li[data-source="cameras"]');
  assert.ok(await page.isHidden("#camera-sources"));
  // (The light is a row of the Feeds pop-up: Feeds opens it first.)
  await reveal(page, '#sources li[data-source="cameras"]');
  await light.click();
  await page.waitForSelector("#camera-sources:not([hidden])");
  await slidesSettled(page);
  assert.equal(await light.getAttribute("aria-expanded"), "true");
  assert.equal(await page.locator("#camera-sources li").count(), 27);
  assert.match(await text("#camera-sources header"), /2,400 cameras from 25 of 27 sources/);
  assert.equal(await page.getAttribute('#camera-sources li[data-source="gb-tfl"]', "data-state"), "error");
  assert.match(await text('#camera-sources li[data-source="gb-tfl"]'), /The list could not be fetched: HTTP 503/);
  assert.match(await text('#camera-sources li[data-source="hk"]'), /100, list from 2 h 00 min ago\s*old list.*Timed out/);
  // Spain's DGT is off until the user asks for it, and says why.
  const dgt = page.locator('#camera-sources [data-switch="es-dgt"]');
  assert.equal(await dgt.getAttribute("aria-checked"), "false");
  assert.match(await text('#camera-sources li[data-source="es-dgt"]'), /personal and private use/);
  // The list stands on the strip, inside the window.
  const fits = await page.evaluate(() => {
    const list = document.getElementById("camera-sources").getBoundingClientRect();
    const strip = document.getElementById("strip-bottom").getBoundingClientRect();
    return list.left >= 0 && list.right <= window.innerWidth && list.top >= 0 && Math.abs(list.bottom - strip.top) <= 1.5;
  });
  assert.ok(fits, "the list of camera sources is not where it belongs");
  await save("l-camera-sources");

  await dgt.click();
  await page.waitForFunction(() => document.querySelector('#camera-sources [data-switch="es-dgt"]').getAttribute("aria-checked") === "true");
  assert.deepEqual(stub.asked.settings.at(-1), { cameras_on: ["es-dgt"], cameras_off: [] });
  await page.click('#camera-sources [data-switch="fi"]');
  await page.waitForFunction(() => document.querySelector('#camera-sources [data-switch="fi"]').getAttribute("aria-checked") === "false");
  assert.deepEqual(stub.asked.settings.at(-1), { cameras_on: ["es-dgt"], cameras_off: ["fi"] });
  await page.click('#camera-sources [data-switch="fi"]');
  await page.click('#camera-sources [data-switch="es-dgt"]');
  await page.waitForFunction(() => document.querySelector('#camera-sources [data-switch="es-dgt"]').getAttribute("aria-checked") === "false");
  assert.deepEqual(stub.asked.settings.at(-1), { cameras_on: [], cameras_off: [] });

  // A click elsewhere puts the list away (and the Feeds pop-up with it).
  await page.mouse.click(1400, 200);
  await page.waitForSelector("#camera-sources", { state: "hidden" });
  assert.equal(await light.getAttribute("aria-expanded"), "false");
  await page.waitForSelector("#feeds-popup", { state: "hidden" });
  // So does Esc, and it puts away only the list; the next Esc the pop-up, and only the one after it the card.
  await page.waitForFunction(() => window.__maats.cameras.list().length === 9);
  await choose("c:fi:1");
  await reveal(page, '#sources li[data-source="cameras"]');
  await light.click();
  await page.waitForSelector("#camera-sources:not([hidden])");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#camera-sources", { state: "hidden" });
  assert.ok(await page.isVisible("#feeds-popup"));
  assert.ok(await page.isVisible("#details"));
  await page.keyboard.press("Escape");
  await page.waitForSelector("#feeds-popup", { state: "hidden" });
  assert.ok(await page.isVisible("#details"));
  await page.keyboard.press("Escape");
  await page.waitForSelector("#details", { state: "hidden" });
  nothingLeftThisPc();
});

test("m: with everything on, the bars still fit in a small window: the bottom one holds Feeds, Latest and the credits, and the weather says at centre", async () => {
  await page.keyboard.press("w");
  await page.waitForFunction(() => document.getElementById("weather").classList.contains("is-on"));
  await page.keyboard.press("s");
  await page.keyboard.press("p");
  await page.waitForFunction(() => window.__maats.fleet.size().planes === 1500);
  await sleep(1200);
  for (const [width, height, scope] of [[1600, 900, "view"], [1366, 768, "view"], [1366, 768, "centre"],
    [1000, 560, "view"], [1000, 560, "centre"]]) {
    await page.setViewportSize({ width, height });
    stub.send({ t: "weather", ...stub.weather, scope, points: scope === "centre" ? 1 : 9 });
    await page.waitForFunction((scope) => document.getElementById("weather").classList.contains("is-centre") === (scope === "centre"), scope);
    await sleep(400);
    const seen = await page.evaluate(() => {
      const box = (selector) => document.querySelector(selector).getBoundingClientRect();
      const strip = box("#strip-top");
      const parts = [...document.querySelectorAll("#strip-top > *")].filter((part) => !part.hidden)
        .map((part) => part.getBoundingClientRect()).filter((part) => part.width > 0);
      const bar = document.getElementById("toolbar-left");
      return {
        topInside: parts.every((part) => part.left >= strip.left - 0.5 && part.right <= strip.right + 0.5),
        topApart: parts.every((part, index) => index === 0 || part.left >= parts[index - 1].right - 0.5),
        temp: document.getElementById("weather-temp").getBoundingClientRect().width > 0,
        scopeShown: document.getElementById("weather-scope").getBoundingClientRect().width > 0,
        scopeWords: document.getElementById("weather-scope").textContent,
        // The two credits that must stay in sight: wholly inside the window, and nothing over them.
        kept: [...document.querySelectorAll("#credits-kept > *")].map((credit) => {
          const at = credit.getBoundingClientRect();
          const top = document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2);
          return [credit.textContent, at.width > 0 && at.left >= 0 && at.right <= window.innerWidth && credit.contains(top)];
        }),
        toolbarFits: bar.scrollHeight <= bar.clientHeight,
        // The bottom bar: the Feeds button and Latest at its left, whole, side by side, and the credits after them.
        bottomFits: document.getElementById("strip-bottom").scrollWidth <= document.getElementById("strip-bottom").clientWidth,
        creditsInside: box("#credits").right <= box("#strip-bottom").right + 0.5
          && box("#credits").left >= Math.max(box("#feeds").right, box("#news").right) - 0.5,
        feeds: (() => {
          const feeds = box("#feeds"), words = document.getElementById("feeds-words");
          return feeds.left >= -0.5 && feeds.width >= 30 && words.scrollWidth <= words.clientWidth + 0.5;
        })(),
        latestApart: document.getElementById("news").hidden || box("#news").left >= box("#feeds").right - 0.5,
      };
    });
    await save(`m-everything-on-${width}${scope === "centre" ? "-at-centre" : ""}`);
    // "At centre" is said in the strip at every width; "average in view" may give way to the tooltip.
    if (scope === "centre") {
      assert.ok(seen.scopeShown && seen.scopeWords === "at centre", `"at centre" is not shown at ${width} px`);
    }
    assert.deepEqual(seen.kept, [["Map: © OpenStreetMap contributors, Protomaps", true],
      ["Weather data by Open-Meteo.com", true], ["Webcams provided by windy.com", true]],
      `a credit that must stay in sight is not, at ${width} px`);
    assert.ok(seen.topInside, `the top strip runs out of the window at ${width} px`);
    assert.ok(seen.topApart, `parts of the top strip overlap at ${width} px`);
    assert.ok(seen.temp, `the temperature is not shown at ${width} px`);
    assert.ok(seen.toolbarFits, `the left toolbar does not fit at ${width} x ${height}`);
    assert.ok(seen.bottomFits, `the bottom bar overflows at ${width} px`);
    assert.ok(seen.creditsInside, `the credits run out of their place at ${width} px`);
    assert.ok(seen.feeds, `the Feeds button is squeezed or cut at ${width} px`);
    assert.ok(seen.latestApart, `Latest lies over the Feeds button at ${width} px`);
  }
  await page.setViewportSize(VIEWPORT);
  stub.send({ t: "weather", ...stub.weather });
  for (const key of ["s", "p", "w"]) await page.keyboard.press(key);
  await page.waitForFunction(() => window.__maats.fleet.size().ships + window.__maats.fleet.size().planes === 0);
  nothingLeftThisPc();
});

test("n: too many cameras are said to be too many; Cameras off takes everything away", async () => {
  stub.more = true;
  // Away and back, so that the place is asked for afresh.
  await goTo(page, PLACE[0] + 3, PLACE[1], ZOOM);
  await goTo(page, PLACE[0], PLACE[1], ZOOM);
  await page.waitForFunction(() => /\+$/.test(document.querySelector('#toolbar-left [data-layer="cameras"] .tool-value').textContent));
  assert.match(await text('#source-notes p[data-source="cameras"]'), /Too many here to show them all: zoom in/);
  stub.more = false;

  await choose("c:fi:1");
  const asked = stub.asked.cameras.length;
  await page.keyboard.press("c");
  await page.waitForFunction(() => window.__maats.cameras.list().length === 0);
  await page.waitForSelector("#details", { state: "hidden" });
  assert.equal(await pressed("cameras"), "false");
  assert.ok(await page.isVisible("#start-hint"));
  // No camera source is credited while the layer is off.
  await page.click("#credits-button");
  await page.waitForSelector('#credits-panel[data-open="true"]', { state: "visible" });
  await slidesSettled(page);
  assert.equal(await page.locator('#credits-list section[data-group="cameras"]').count(), 0);
  assert.equal(await page.locator('#credits-list section[data-group="map"]').count(), 1);
  await page.keyboard.press("Escape");
  await page.waitForSelector("#credits-panel", { state: "hidden" });
  await page.evaluate(() => window.__maats.map.panBy([900, 0], { animate: false }));
  await sleep(2500);
  assert.equal(stub.asked.cameras.length, asked, "cameras were asked for while the layer was off");
  await save("n-cameras-off");
  nothingLeftThisPc();
  assert.deepEqual(pageErrors(), []);
});
