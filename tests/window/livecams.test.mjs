// Live cameras (docs/ARCHITECTURE.md, "Cameras", "A live stream in the panel"):
// a camera whose live stream plays inside the app is drawn in crimson and
// called live in words; its player is at least 200 by 200 px at every window
// size; nothing is ever drawn over it; and it stops, its frame taken away,
// when it can no longer be seen. It never starts again by itself.
// YouTube's other rules ("The note before the first stream"): the one-time
// note before the first stream, agreed once and remembered, and shown again
// in Settings; the links to YouTube's Terms and Google's Privacy Policy, for
// the PC's browser; the player's sandbox; and the app's fixed public home
// (widget_referrer) in the player's address. The same rules for an owner's
// player (Windy's), and the keyboard kept on the player's buttons.
// Who runs a stream's camera and how late it is, in plain words; the hand-
// picked live streams on the map from zoom 5 (the rest from 9), with about 35
// of them in view; and a Windy camera's own live stream only as a link for
// the PC's browser, its player always the time-lapse.
//
// The real page in headless Edge against the real engine with the fake fleet,
// in a data folder of the test's own, with the made-up satellite and terrain
// packs of tests/helpers/tinypacks.py for the Satellite and Terrain looks. The camera routes are
// answered by a stand-in written here, with made-up cameras, and YouTube's
// and Windy's players and the pictures are stand-ins answered here before any
// request is sent: nothing leaves this PC. The window being minimised is the
// engine's message, sent here.
//
//   cd window && npm run test:window
//
// Every step saves a screenshot to tests/artifacts/livecams/.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  freePort, goTo, launchBrowser, mapSettled, openPage, PYTHON, ROOT, shot, sleep, startTestEngine, stopEngine, TEST_HOME,
} from "./harness.mjs";

const FOLDER = "livecams";
const VIEWPORT = { width: 1600, height: 900 };
/** Where the made-up cameras are (near Helsinki; every position is made up). */
const PLACE = [24.94, 60.17];
const ZOOM = 13;
const HOST_YOUTUBE = "https://www.youtube-nocookie.com/embed/";
const HOST_WINDY = "https://webcams.windy.com/webcams/public/embed/player/";
/** The engine's own made-up picture host, which its page policy lets through (".invalid" can never exist). */
const HOST_PICTURE = "https://pictures.maats-test.invalid/STANDIN";
const STREAM = "abcDEF12_-x";
const YOUTUBE_TERMS = "https://www.youtube.com/t/terms";
const GOOGLE_PRIVACY = "https://policies.google.com/privacy";
const APP_HOME = "https://github.com/PastFumbler/MAATS";

// ---------------------------------------------------------------- the made-up cameras

/** The position `dx`, `dy` map pixels (at ZOOM) from PLACE. */
function offset(dx, dy) {
  const size = 512 * 2 ** ZOOM;
  const x0 = ((PLACE[0] + 180) / 360) * size;
  const y0 = (0.5 - Math.log(Math.tan(Math.PI / 4 + (PLACE[1] * Math.PI) / 360)) / (2 * Math.PI)) * size;
  const lon = ((x0 + dx) / size) * 360 - 180;
  const lat = (180 / Math.PI) * Math.atan(Math.sinh(Math.PI - (2 * Math.PI * (y0 + dy)) / size));
  return [lat, lon];
}

const svg = (words) => "data:image/svg+xml," + encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#1f4a3a"/>`
  + `<text x="320" y="190" font-size="34" text-anchor="middle" fill="#fff" font-family="sans-serif">${words}</text></svg>`);

const SOURCES = {
  youtube: "YouTube live streams", fi: "Made-up road cameras", "us-iowa": "Made-up video cameras", osm: "Made-up links",
  windy: "Made-up webcams with a player",
};

function camera(source, n, dx, dy, mode, kind, name) {
  const [lat, lon] = offset(dx, dy);
  return {
    id: `c:${source}:${n}`, name, mode, kind, lat, lon,
    url: mode === "youtube" ? STREAM : mode === "link" ? "https://example.org/made-up-camera" : svg(name),
    still_url: mode === "hls" ? svg(`Still of ${name}`) : null, refresh_s: mode === "image" ? 60 : null,
    direction: null, source: SOURCES[source], credit: "Made up for the tests", credit_link: "https://example.org/",
    licence: "none: made up", page: mode === "youtube" ? `https://www.youtube.com/watch?v=${STREAM}` : null, same_place: [],
  };
}

/** Run by the port itself, and about ten minutes late on purpose (as Dublin Port's are). */
const LIVE = { ...camera("youtube", 1, -160, 0, "youtube", "port", "Harbour live stream"),
  runs_it: "owner", operator: "the Made-up Port", delay_min: 10 };
/** The owner's live stream: a made-up address that is only ever a link, never asked for. */
const WINDY_LIVE = "https://stream.maats-test.invalid/live/5";
/** A picture with its owner's player (as Windy's): its picture comes from the stand-in host. */
const WINDY = { ...camera("windy", 5, 160, 160, "image", "weather", "Hilltop camera with a player"),
  url: `${HOST_PICTURE}5.jpg`, refresh_s: 600, player: `${HOST_WINDY}5/day`, reask: true, live_link: WINDY_LIVE };
const OTHERS = [
  camera("fi", 2, 160, 0, "image", "road", "Road camera"),
  camera("us-iowa", 3, 0, 160, "hls", "road", "Camera with video"),
  camera("osm", 4, 0, -160, "link", "city", "Town webcam"),
  WINDY,
];
const ALL = [LIVE, ...OTHERS];
/**
 * 34 more made-up live streams, a degree or more from PLACE (never in view
 * close in, all in view at zoom 6): with LIVE, the 35 or so the hand-picked
 * list has, packed far closer together than the real ones are.
 */
const FAR_LIVE = Array.from({ length: 34 }, (_, n) => {
  const lat = 59 + (n % 6) * 0.45, lon = 19 + Math.floor(n / 6) * 2.2 + (n % 2) * 0.6;
  return { ...camera("youtube", 100 + n, 0, 0, "youtube", n % 3 ? "port" : "airport", `Far live stream ${n + 1}`), lat, lon,
    runs_it: "channel", operator: "Made-up Cams" };
});

function makeStandIn() {
  const stub = {
    layers: { cameras: false },
    asked: { frames: [], pictures: [], zooms: [] },
    /** While set, the next camera list waits for stub.releaseCameras() (the engine still thinking). */
    holdCameras: false,
    releaseCameras: null,
    /** While set, the stand-in pictures wait for it to be called (with true to answer, false to fail). */
    holdPictures: null,
    lastStatus: null,
    socket: null,
    sources() {
      const state = stub.layers.cameras ? "live" : "off";
      return Object.entries(SOURCES).map(([id, label]) => ({
        id, label, kind: "cameras", state, detail: "", count: state === "live" ? 1 : 0, age: state === "off" ? null : 60,
        credit: "Made up for the tests", link: "https://example.org/", credit_detail: "Made up for the tests",
        licence: "none: made up", default_on: true, enabled: true, error: null,
      }));
    },
    status(real) {
      return {
        ...real, layers: { ...real.layers, ...stub.layers },
        sources: [...real.sources.filter((source) => source.kind !== "cameras"), ...stub.sources()],
      };
    },
    pushStatus() {
      if (stub.lastStatus) stub.socket?.send(JSON.stringify({ t: "status", ...stub.status(stub.lastStatus) }));
    },
    /** A message as if from the engine. */
    tell(message) {
      stub.socket.send(JSON.stringify(message));
    },
  };
  stub.install = async (page) => {
    // Every breach of the page's policy is written down (none is allowed).
    await page.addInitScript(() => {
      window.__violations = [];
      document.addEventListener("securitypolicyviolation", (event) => {
        window.__violations.push(`${event.violatedDirective} ${event.blockedURI}`);
      });
    });
    await page.routeWebSocket(/\/ws$/, (socket) => {
      const server = socket.connectToServer();
      stub.socket = socket;
      server.onMessage((text) => {
        const message = JSON.parse(text);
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
      // Cameras stays here; the engine is only told about the rest.
      const { cameras, ...rest } = route.request().postDataJSON();
      if (cameras !== undefined) stub.layers.cameras = cameras;
      const real = await (await route.fetch({ postData: JSON.stringify(rest) })).json();
      await route.fulfill({ json: { ...real, ...stub.layers } });
      stub.pushStatus();
    });
    await page.route(/\/api\/cameras\?/, async (route) => {
      const query = new URL(route.request().url()).searchParams;
      const [west, south, east, north] = query.get("bbox").split(",").map(Number);
      // As the engine does: the live streams from zoom 5, every camera from zoom 9.
      const zoom = Number(query.get("zoom"));
      stub.asked.zooms.push(query.get("zoom"));
      const inside = stub.layers.cameras
        ? [...ALL, ...FAR_LIVE].filter((one) => zoom >= (one.mode === "youtube" ? 5 : 9)
          && one.lat >= south && one.lat <= north && one.lon >= west && one.lon <= east) : [];
      if (stub.holdCameras) {
        stub.holdCameras = false;
        await new Promise((resolve) => { stub.releaseCameras = resolve; });
        stub.releaseCameras = null;
      }
      await route.fulfill({
        json: { cameras: inside.map((one) => [one.id, one.lat, one.lon, one.mode, one.kind, one.name]), more: false, min_zoom: 9 },
      });
    });
    await page.route(/\/api\/camera\/[^/]+$/, async (route) => {
      const id = decodeURIComponent(route.request().url().split("/").pop());
      const found = [...ALL, ...FAR_LIVE].find((one) => one.id === id);
      if (!found) return route.fulfill({ status: 404, json: { error: "unknown camera" } });
      await route.fulfill({ json: found });
    });
    await page.route(/\/api\/open$/, (route) => route.fulfill({ status: 204 }));
    // What would be YouTube: its player, answered here.
    await page.context().route(`${HOST_YOUTUBE}**`, async (route) => {
      stub.asked.frames.push(route.request().url());
      await route.fulfill({ contentType: "text/html", body: "<body style='margin:0;background:#123;color:#fff'>stand-in player" });
    });
    // What would be Windy: its player and a picture host, answered here.
    await page.context().route(`${HOST_WINDY}**`, async (route) => {
      stub.asked.frames.push(route.request().url());
      await route.fulfill({ contentType: "text/html", body: "<body style='margin:0;background:#231;color:#fff'>stand-in owner's player" });
    });
    await page.context().route(`${HOST_PICTURE}**`, async (route) => {
      stub.asked.pictures.push(route.request().url());
      const answer = stub.holdPictures ? await new Promise((resolve) => { stub.release = resolve; }) : true;
      // Never kept by the browser: each picture shown is asked for here.
      const headers = { "cache-control": "no-store" };
      if (answer) await route.fulfill({ contentType: "image/svg+xml", headers, body: decodeURIComponent(svg("Hilltop").split(",")[1]) });
      else await route.fulfill({ status: 404, headers, body: "" });
    });
  };
  return stub;
}

// ---------------------------------------------------------------- helpers

let port, engine, browser, page, external, errors, stub, home;

const save = (name, locator) => shot(page, FOLDER, name, locator);
const text = (selector) => page.textContent(selector);
const frames = () => page.locator("iframe").count();
const rectOf = (selector) => page.locator(selector).evaluate((node) => {
  const box = node.getBoundingClientRect();
  return { left: box.left, top: box.top, right: box.right, bottom: box.bottom, width: box.width, height: box.height };
});
const overlap = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
const engineState = () => page.evaluate(async () => (await (await fetch("/api/state")).json()));
const links = (selector) => page.$$eval(`${selector} a`, (all) => all.map((a) => [a.textContent, a.href, a.target, a.rel]));

async function until(check, why, ms = 5000) {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(why);
    await sleep(50);
  }
}

/** The page loaded afresh (the setting must come back from the engine), back at the cameras. */
async function reload() {
  await page.reload();
  await page.evaluate(() => window.__maats.ready);
  await goTo(page, PLACE[0], PLACE[1], ZOOM);
  await page.waitForFunction((count) => window.__maats.cameras.list().length === count, ALL.length, { timeout: 15000 });
}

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

/** How many crimson and how many pale pixels a camera's marker is drawn with, in a 28 px square round it. */
async function inksAt(id) {
  const at = await markerPoint(id);
  const patch = await page.screenshot({ clip: { x: at.x - 14, y: at.y - 14, width: 28, height: 28 } });
  return page.evaluate(async (base64) => {
    const image = new Image();
    image.src = `data:image/png;base64,${base64}`;
    await image.decode();
    const canvas = new OffscreenCanvas(image.width, image.height);
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    const data = context.getImageData(0, 0, image.width, image.height).data;
    let crimson = 0, pale = 0;
    for (let i = 0; i < data.length; i += 4) {
      const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
      if (Math.abs(r - 184) < 30 && g < 50 && Math.abs(b - 60) < 30) crimson++;
      if (r > 200 && g > 175 && b > 180) pale++;
    }
    return { crimson, pale };
  }, patch.toString("base64"));
}

/** Shows a camera in the panel, as a click on its marker does. */
async function choose(camera) {
  await page.evaluate((id) => window.__maats.bus.emit("camera:select", { id }), camera.id);
  await page.waitForFunction((name) => document.getElementById("camera-title").textContent === name, camera.name);
}

/** The live camera in the panel, playing. */
async function playLive() {
  if (await page.evaluate(() => window.__maats.bus.latest("camera:select")?.id) !== LIVE.id) await choose(LIVE);
  await page.click('#camera-media [data-act="play"]');
  await playing();
}

/** A player plays in the panel. */
async function playing() {
  await page.locator("#camera-media iframe").waitFor();
  await page.waitForFunction(() => /^Playing/.test(document.getElementById("camera-play-state").textContent));
}

/** No frame on the page, the stream not started again a while later, and the panel saying why. */
async function stoppedFor(words) {
  await page.waitForFunction(() => document.querySelectorAll("iframe").length === 0);
  const asked = stub.asked.frames.length;
  await sleep(1500);
  assert.equal(await frames(), 0, "the stream started again by itself");
  assert.equal(stub.asked.frames.length, asked, "the player was asked for again by itself");
  assert.match(await text("#camera-play-state"), words);
}

/**
 * Nothing over the player: at 7 by 7 points across the frame the page's top
 * element is the frame itself, and the card and the tooltip (which let the
 * pointer through) do not lie on it.
 */
async function nothingOverThePlayer() {
  const report = await page.evaluate(() => {
    const frame = document.querySelector("#camera-media iframe");
    const box = frame.getBoundingClientRect();
    const strangers = [];
    for (let row = 0; row < 7; row++) {
      for (let column = 0; column < 7; column++) {
        const x = box.left + 1 + ((box.width - 2) * column) / 6, y = box.top + 1 + ((box.height - 2) * row) / 6;
        const top = document.elementFromPoint(x, y);
        if (top !== frame) strangers.push(`${Math.round(x)},${Math.round(y)}: ${top?.id || top?.className || top?.tagName}`);
      }
    }
    for (const selector of ["#hover-card", "#tooltip", "#market-card", "#tour", "#camera-ring"]) {
      const node = document.querySelector(selector);
      if (!node || node.hidden || node.getClientRects().length === 0) continue;
      const other = node.getBoundingClientRect();
      if (other.left < box.right && box.left < other.right && other.top < box.bottom && box.top < other.bottom) strangers.push(selector);
    }
    return strangers;
  });
  assert.deepEqual(report, [], "something lies over the player");
}

/** Only the stand-in players and pictures may have been asked for besides the engine. */
function nothingLeftThisPc() {
  assert.deepEqual(external.filter((url) => ![HOST_YOUTUBE + STREAM, HOST_WINDY, HOST_PICTURE].some((host) => url.startsWith(host))), [],
    "the page asked for something outside this machine");
}

/** The element the keyboard is on: its data-act, or its id, and the part of the panel it is in. */
const keyboardOn = () => page.evaluate(() => {
  const on = document.activeElement;
  return { act: on?.dataset?.act ?? on?.id ?? on?.tagName, in: on?.closest("#camera-media") ? "media" : on?.closest("#camera-actions") ? "actions" : "" };
});

/** Presses a button the way a keyboard does: the keyboard put on it, then Enter. */
async function pressByKeyboard(selector) {
  await page.focus(selector);
  await page.keyboard.press("Enter");
}

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  // A data folder of the test's own: the map pack is COPIED (never linked), so deleting it touches nothing else.
  home = mkdtempSync(join(tmpdir(), "maats-livecams-"));
  cpSync(join(TEST_HOME, "packs"), join(home, "packs"), { recursive: true });
  // The made-up satellite and terrain packs: the Satellite and Terrain looks.
  const made = spawnSync(PYTHON, [join(ROOT, "tests", "helpers", "tinypacks.py"), join(home, "packs"),
    "satellite-z10:satellite:10", "terrain-z7:terrain:7"], { encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  port = await freePort();
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  stub = makeStandIn();
  ({ page, external, errors } = await openPage(browser, port, VIEWPORT, stub.install));
  await page.keyboard.press("c");
  await page.waitForFunction(() => document.querySelector('#toolbar-left [data-layer="cameras"]').getAttribute("aria-pressed") === "true");
  await goTo(page, PLACE[0], PLACE[1], ZOOM);
  await page.waitForFunction((count) => window.__maats.cameras.list().length === count, ALL.length, { timeout: 15000 });
  await sleep(300);
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  if (home) rmSync(home, { recursive: true, force: true });
});

// ---------------------------------------------------------------- the tests

test("a: only the camera that plays live here is crimson, with a pale outline, on every look", async () => {
  await page.mouse.move(10, 450);
  await page.waitForSelector('#toolbar-right button[data-style="terrain"]', { state: "attached" });
  for (const [key, look] of [["1", "ops"], ["2", "satellite"], ["5", "terrain"]]) {
    await page.keyboard.press(key);
    await page.waitForFunction((look) => document
      .querySelector(`#toolbar-right button[data-style="${look}"]`)?.getAttribute("aria-pressed") === "true", look);
    await sleep(400);
    await mapSettled(page);
    const counts = {};
    for (const one of ALL) counts[one.id] = await inksAt(one.id);
    assert.ok(counts[LIVE.id].crimson > 40, `the live camera is not crimson on the ${look} map: ${JSON.stringify(counts[LIVE.id])}`);
    // On a dark ground the pale outline shows round it (on a pale ground the crimson itself stands out).
    if (counts[OTHERS[0].id].pale < 5) {
      assert.ok(counts[LIVE.id].pale > 15, `the live camera has no pale outline on the ${look} map: ${JSON.stringify(counts[LIVE.id])}`);
    }
    for (const one of OTHERS) assert.equal(counts[one.id].crimson, 0, `${one.id} is crimson on the ${look} map`);
    await save(`a-markers-${look}`, page.locator("#map"));
  }
  await page.keyboard.press("1");
  await sleep(400);
  await mapSettled(page);
  nothingLeftThisPc();
});

test("b: the hover card says Live for the stream, and only for it", async () => {
  const at = await markerPoint(LIVE.id);
  await page.mouse.move(at.x - 40, at.y - 40);
  await page.mouse.move(at.x, at.y, { steps: 4 });
  await page.waitForSelector("#hover-card:not([hidden])");
  await page.waitForFunction(() => document.querySelector("#hover-card .card-name").textContent === "Harbour live stream");
  assert.equal(await text("#hover-card .card-kind"), "Live port camera");
  assert.match(await text("#hover-card .pairs"), /Shows\s*Live stream\s*Source\s*YouTube live streams/);
  assert.ok(await page.locator("#hover-card").evaluate((card) => card.classList.contains("is-live")));
  assert.equal(await page.locator("#hover-card .card-head > .icon").evaluate((icon) => getComputedStyle(icon).color), "rgb(184, 14, 60)");
  await save("b-hover-live", page.locator("#hover-card"));
  for (const one of OTHERS) {
    const there = await markerPoint(one.id);
    await page.mouse.move(there.x - 40, there.y - 40);
    await page.mouse.move(there.x, there.y, { steps: 4 });
    await page.waitForFunction((name) => document.querySelector("#hover-card .card-name").textContent === name, one.name);
    assert.doesNotMatch(await text("#hover-card"), /live/i, `${one.id} is called live`);
  }
  await page.mouse.move(10, 450);
  nothingLeftThisPc();
});

test("c: nothing is fetched before Play; Play has a line on data use beside it", async () => {
  await choose(LIVE);
  await page.waitForSelector('#camera-media [data-act="play"]');
  assert.equal(await frames(), 0, "a frame was made before the user asked");
  assert.deepEqual(stub.asked.frames, []);
  assert.match(await text("#camera-media"), /Nothing is fetched from YouTube until you press play/);
  assert.match(await text("#camera-media .camera-data"), /uses data all the time it plays/);
  assert.ok(await page.isHidden('#camera-actions [data-act="stop"]'));
  assert.equal(await text("#camera-play-state"), "");
  // The words fit in the player's place.
  assert.ok(await page.locator("#camera-media").evaluate((box) => box.scrollHeight <= box.clientHeight + 1), "the words do not fit");
  assert.equal(await page.getAttribute("#camera-play-state", "aria-live"), "polite");
  assert.equal(await page.getAttribute("#camera-play-state", "role"), "status");
  await save("c-before-play", page.locator("#details"));
  nothingLeftThisPc();
});

test("c2: before the first stream, the note: Not now plays nothing; its Play agrees, plays and is remembered", async () => {
  assert.equal((await engineState()).settings.youtube_note_ok, false);
  await choose(LIVE);
  // Beside the player, before and while it plays: YouTube's Terms and Google's Privacy Policy, for the PC's browser.
  assert.match(await text("#camera-terms"), /^YouTube's player: YouTube Terms of Service · Google Privacy Policy$/);
  assert.deepEqual(await links("#camera-terms"), [
    ["YouTube Terms of Service", YOUTUBE_TERMS, "_blank", "noopener noreferrer"],
    ["Google Privacy Policy", GOOGLE_PRIVACY, "_blank", "noopener noreferrer"],
  ]);
  await page.click('#camera-media [data-act="play"]');
  await page.waitForSelector("#camera-media .youtube-note");
  assert.equal(await frames(), 0, "a frame was made before the note was agreed to");
  assert.deepEqual(stub.asked.frames, []);
  const note = await text("#camera-media .youtube-note");
  assert.match(note, /^Before the first stream/);
  assert.match(note, /The player is YouTube's own\. YouTube sees which stream you watch, and may set cookies in this app's window\. This window forgets them when it closes\./);
  assert.match(note, /By playing a stream you agree to YouTube's Terms of Service\./);
  assert.doesNotMatch(await page.textContent("body"), /cookie-free/i);
  assert.deepEqual(await links("#camera-media .youtube-note"), [
    ["Google Privacy Policy", GOOGLE_PRIVACY, "_blank", "noopener noreferrer"],
    ["YouTube's Terms of Service", YOUTUBE_TERMS, "_blank", "noopener noreferrer"],
  ]);
  assert.equal(await page.evaluate(() => document.activeElement?.id), "camera-yt-note-head", "the note did not take the keyboard");
  // The note fits whole in the player's place, which grows for it; its two buttons can be seen.
  const stage = await rectOf("#camera-stage");
  for (const act of ["agree", "not-now"]) {
    const one = await rectOf(`#camera-media [data-act="${act}"]`);
    assert.ok(one.top >= stage.top && one.bottom <= stage.bottom && one.height > 0, `${act} does not show`);
  }
  assert.ok(await page.locator("#camera-media").evaluate((box) => box.scrollHeight <= box.clientHeight + 1), "the note does not fit");
  assert.equal((await text('#camera-media [data-act="agree"]')).trim(), "Play");
  assert.equal((await text('#camera-media [data-act="not-now"]')).trim(), "Not now");
  await save("c2-note", page.locator("#details"));

  // A Terms link opens a new window (which the real window hands to the PC's browser); this one goes nowhere.
  const address = page.url();
  const before = external.length;
  await page.context().route(YOUTUBE_TERMS, (route) => route.fulfill({ contentType: "text/html", body: "stand-in terms" }));
  const [opened] = await Promise.all([page.context().waitForEvent("page"), page.click("#camera-media .youtube-note a[href*='youtube.com/t/terms']")]);
  await opened.waitForLoadState();
  assert.equal(opened.url(), YOUTUBE_TERMS);
  assert.equal(page.url(), address, "the window itself was sent somewhere");
  await opened.close();
  assert.deepEqual(external.splice(before), [YOUTUBE_TERMS]);
  await page.context().unroute(YOUTUBE_TERMS);

  // Not now: back to Play, nothing fetched, nothing saved.
  await page.click('#camera-media [data-act="not-now"]');
  await page.waitForSelector('#camera-media [data-act="play"]');
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.act), "play");
  await sleep(500);
  assert.equal(await frames(), 0, "Not now made a frame");
  assert.deepEqual(stub.asked.frames, [], "Not now asked YouTube for something");
  assert.equal((await engineState()).settings.youtube_note_ok, false, "Not now was saved as agreed");
  assert.equal(await text("#camera-play-state"), "");

  // Play again: the note again; its Play, pressed by keyboard, agrees, is saved, and plays; the keyboard goes to Stop.
  await page.click('#camera-media [data-act="play"]');
  await pressByKeyboard('#camera-media [data-act="agree"]');
  await page.locator("#camera-media iframe").waitFor();
  assert.deepEqual(await keyboardOn(), { act: "stop", in: "actions" }, "the keyboard was dropped when the note's Play went");
  await until(async () => (await engineState()).settings.youtube_note_ok === true, "agreeing was not saved");
  const frame = page.locator("#camera-media iframe");
  // The player's address carries the app's fixed public home, and no "origin".
  const player = new URL(await frame.getAttribute("src"));
  assert.equal(player.searchParams.get("widget_referrer"), APP_HOME);
  assert.equal(player.searchParams.has("origin"), false);
  assert.equal(player.searchParams.get("autoplay"), "1");
  // YouTube's own links may open a window (handed to the browser); the player can never move this window.
  const sandbox = (await frame.getAttribute("sandbox")).split(" ");
  assert.ok(sandbox.includes("allow-popups"));
  for (const never of ["allow-top-navigation", "allow-top-navigation-by-user-activation", "allow-popups-to-escape-sandbox"]) {
    assert.ok(!sandbox.includes(never), never);
  }
  assert.equal(await frame.getAttribute("referrerpolicy"), "strict-origin-when-cross-origin");
  assert.ok(await page.isVisible("#camera-terms"), "the Terms link went while the player plays");
  await nothingOverThePlayer();
  // Stop by keyboard: the keyboard goes to the Play button that comes back.
  await pressByKeyboard('#camera-actions [data-act="stop"]');
  await stoppedFor(/^Stopped\.$/);
  assert.deepEqual(await keyboardOn(), { act: "play", in: "media" }, "the keyboard was dropped when Stop went");
  // Once agreed, Play plays at once (by keyboard: the keyboard goes to Stop).
  await page.keyboard.press("Enter");
  await page.locator("#camera-media iframe").waitFor();
  assert.equal(await page.locator("#camera-media .youtube-note").count(), 0);
  assert.deepEqual(await keyboardOn(), { act: "stop", in: "actions" }, "the keyboard was dropped when Play went");
  await page.click('#camera-actions [data-act="stop"]');
  await stoppedFor(/^Stopped\.$/);
  nothingLeftThisPc();
});

test("c3: agreed survives a reload; Settings shows the note again and can ask again before the next stream", async () => {
  assert.deepEqual(await page.evaluate(() => window.__violations), [], "a breach of the page's policy before the reload");
  await reload();
  await choose(LIVE);
  await page.click('#camera-media [data-act="play"]');
  await page.locator("#camera-media iframe").waitFor();
  assert.equal(await page.locator("#camera-media .youtube-note").count(), 0, "the note came back after a reload");
  await page.click('#camera-actions [data-act="stop"]');
  await stoppedFor(/^Stopped\.$/);

  await page.click("#settings-open");
  await page.waitForSelector("#settings-panel:not([hidden])");
  await page.click("#settings-tab-cameras");
  await page.waitForSelector("#settings-cameras:not([hidden])");
  assert.match(await text("#settings-youtube-state"), /^You agreed to the note on YouTube's player/);
  await page.click("#settings-youtube-show");
  assert.ok(await page.isVisible("#settings-youtube-note"));
  assert.match(await text("#settings-youtube-note"), /^Before the first stream.*may set cookies in this app's window/s);
  assert.deepEqual((await links("#settings-youtube-note")).map((link) => [link[1], link[2]]),
    [[GOOGLE_PRIVACY, "_blank"], [YOUTUBE_TERMS, "_blank"]]);
  await save("c3-settings-note", page.locator("#settings-panel"));
  // By keyboard: the button goes once saved, and the keyboard stays in the sheet, on Show the note.
  await pressByKeyboard("#settings-youtube-ask");
  await until(async () => (await engineState()).settings.youtube_note_ok === false, "asking again was not saved");
  await page.waitForSelector("#settings-youtube-ask", { state: "hidden" });
  await until(async () => (await page.evaluate(() => document.activeElement?.id)) === "settings-youtube-show",
    "the keyboard left the sheet when Ask me again went", 2000);
  assert.match(await text("#settings-youtube-state"), /^Before the first live stream plays/);
  await page.keyboard.press("Escape");
  await page.waitForSelector("#settings-panel", { state: "hidden" });

  // The note again before the next stream; agreed once more for the tests that follow.
  await choose(LIVE);
  await page.click('#camera-media [data-act="play"]');
  await page.waitForSelector("#camera-media .youtube-note");
  assert.equal(await frames(), 0);
  await page.click('#camera-media [data-act="agree"]');
  await page.locator("#camera-media iframe").waitFor();
  await until(async () => (await engineState()).settings.youtube_note_ok === true, "agreeing was not saved");
  await page.click('#camera-actions [data-act="stop"]');
  await stoppedFor(/^Stopped\.$/);
  nothingLeftThisPc();
});

for (const size of [{ width: 1000, height: 560 }, { width: 1366, height: 768 }, { width: 1920, height: 1080 }]) {
  test(`d: at ${size.width} by ${size.height} the player is at least 200 by 200 px, whole, in the panel, with nothing over it`, async () => {
    await page.setViewportSize(size);
    await sleep(400);
    await choose(LIVE);
    const panelBefore = await rectOf("#details");
    await playLive();
    const frame = await rectOf("#camera-media iframe");
    assert.ok(frame.width >= 200 && frame.height >= 200, `the player is ${frame.width} by ${frame.height} px`);
    // Inside the panel and the window; the panel keeps its width and its foot.
    const panel = await rectOf("#details");
    assert.ok(frame.left >= panel.left && frame.right <= panel.right && frame.top >= panel.top && frame.bottom <= size.height,
      `the player sticks out: ${JSON.stringify({ frame, panel })}`);
    assert.ok(Math.abs(panel.width - panelBefore.width) < 1 && Math.abs(panel.height - panelBefore.height) < 1, "the panel changed its size");
    const foot = await rectOf("#camera-close");
    assert.ok(foot.bottom <= size.height && foot.top >= frame.bottom, "the panel's foot is gone");
    assert.ok(await page.isVisible('#camera-actions [data-act="stop"]'), "no Stop button");
    assert.equal((await text('#camera-actions [data-act="stop"]')).trim(), "Stop");
    assert.match(await text("#camera-play-state"), /^Playing/);
    assert.ok(stub.asked.frames.at(-1).startsWith(HOST_YOUTUBE + STREAM));
    assert.equal(new URL(stub.asked.frames.at(-1)).searchParams.get("widget_referrer"), APP_HOME);
    await nothingOverThePlayer();
    // Scrolled to its foot, the panel keeps the player whole at its top: the rest goes under it.
    await page.locator("#details .details-body.form-camera").evaluate((body) => { body.scrollTop = body.scrollHeight; });
    await sleep(200);
    assert.equal(await frames(), 1, "scrolling the panel stopped the player");
    await nothingOverThePlayer();
    // Back up the panel by keyboard from its foot: every control the keyboard reaches is wholly below the
    // player, never under it (Stop, Open on YouTube, the two links to YouTube's Terms and Google's policy).
    await page.focus("#camera-close");
    const reached = [];
    for (let press = 0; press < 12 && reached.length < 4; press++) {
      await page.keyboard.press("Shift+Tab");
      await sleep(60);
      const where = await page.evaluate(() => {
        const on = document.activeElement;
        const wanted = on?.matches('#camera-actions [data-act="stop"], #camera-actions [data-act="open"], #camera-terms a');
        if (!wanted) return null;
        const box = on.getBoundingClientRect(), stage = document.getElementById("camera-stage").getBoundingClientRect();
        return { name: on.dataset.act ?? on.textContent, top: box.top, stageBottom: stage.bottom };
      });
      if (where) {
        reached.push(where.name);
        assert.ok(where.top >= where.stageBottom - 0.5, `${where.name} has the keyboard under the player: ${JSON.stringify(where)}`);
      }
    }
    assert.deepEqual(reached.sort(), ["Google Privacy Policy", "YouTube Terms of Service", "open", "stop"]);
    assert.equal(await frames(), 1, "moving the keyboard stopped the player");
    if (size.height === 560) await save("d-keyboard-below-the-player-1000x560", page.locator("#details"));
    await page.locator("#details .details-body.form-camera").evaluate((body) => { body.scrollTop = 0; });

    // A card beside the pointer that would lie on the player goes to the other side.
    const stage = await rectOf("#camera-stage");
    await page.evaluate(([x, y]) => window.__maats.bus.emit("camera:hover",
      { id: "c:fi:2", x, y, kind: "road", mode: "image", name: "Road camera", count: 1 }), [stage.left - 4, stage.top + 20]);
    await page.waitForSelector("#hover-card:not([hidden])");
    assert.ok(!overlap(await rectOf("#hover-card"), stage), "the hover card lies on the player");
    await nothingOverThePlayer();
    await page.evaluate(() => window.__maats.bus.emit("camera:hover", null));
    // A tooltip of the right toolbar beside the player goes elsewhere, or does not show.
    const tool = await page.evaluate(([top, bottom]) => {
      for (const node of document.querySelectorAll("#toolbar-right [data-tip]")) {
        const box = node.getBoundingClientRect();
        if (box.height > 0 && box.top + box.height / 2 > top && box.top + box.height / 2 < bottom) {
          return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
        }
      }
      return null;
    }, [stage.top, stage.bottom]);
    assert.ok(tool, `no button of the right toolbar is level with the player at ${size.width} by ${size.height}`);
    await page.mouse.move(tool.x, tool.y, { steps: 3 });
    await sleep(700);
    if (await page.isVisible("#tooltip")) assert.ok(!overlap(await rectOf("#tooltip"), stage), "the tooltip lies on the player");
    assert.equal(await frames(), 1, "the tooltip stopped the player instead of keeping off it");
    await nothingOverThePlayer();
    await page.mouse.move(10, size.height / 2);
    await save(`d-playing-${size.width}x${size.height}`);
    await page.click('#camera-actions [data-act="stop"]');
    await stoppedFor(/^Stopped\.$/);
    assert.ok(await page.isVisible('#camera-media [data-act="play"]'), "Play is not offered again");
    assert.ok(await page.isHidden('#camera-actions [data-act="stop"]'));
  });
}

test("e: closing the panel stops the stream and takes the player away", async () => {
  await page.setViewportSize(VIEWPORT);
  await sleep(400);
  await playLive();
  await page.keyboard.press("Escape");
  await page.waitForSelector("#details", { state: "hidden" });
  await page.waitForFunction(() => document.querySelectorAll("iframe").length === 0);
  await sleep(1000);
  assert.equal(await frames(), 0, "the player outlived its panel");
  nothingLeftThisPc();
});

test("f: the window hidden stops the stream; it does not start again when the window comes back", async () => {
  await playLive();
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.waitForFunction(() => document.querySelectorAll("iframe").length === 0);
  await page.evaluate(() => {
    delete document.visibilityState;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await stoppedFor(/^Stopped: the window was hidden/);
  await save("f-stopped-hidden", page.locator("#details"));
  nothingLeftThisPc();
});

test("g: the engine saying the window was minimised stops the stream; it does not start again", async () => {
  await playLive();
  stub.tell({ t: "window", state: "minimised" });
  await stoppedFor(/^Stopped: the window was minimised/);
  assert.ok(await page.isVisible('#camera-media [data-act="play"]'));
  nothingLeftThisPc();
});

test("h: the News tab over the camera stops the stream; back on the camera it waits for Play", async () => {
  await page.click('#toolbar-left [data-layer="news"]');
  await page.waitForSelector("#dock-tabs:not([hidden])");
  await playLive();
  await page.click("#tab-news");
  await page.waitForFunction(() => document.getElementById("details").dataset.tab === "news");
  await page.waitForFunction(() => document.querySelectorAll("iframe").length === 0);
  await page.click("#tab-details");
  await page.waitForFunction(() => document.getElementById("details").dataset.tab === "details");
  await stoppedFor(/^Stopped: the player could no longer be seen/);
  assert.ok(await page.isVisible('#camera-media [data-act="play"]'));
  await save("h-back-from-news", page.locator("#details"));
  await page.click('#toolbar-left [data-layer="news"]');
  await page.waitForSelector("#dock-tabs", { state: "hidden" });
  nothingLeftThisPc();
});

test("i: a panel opened over the player (Settings) stops the stream before it is drawn over it", async () => {
  await playLive();
  // Watched from inside the page: after the panel opens, no frame may ever be painted with it.
  await page.evaluate(() => {
    window.__seenTogether = false;
    const look = () => {
      const settings = document.getElementById("settings-panel");
      if (!settings.hidden && document.querySelector("iframe")) window.__seenTogether = true;
      if (window.__watching) requestAnimationFrame(look);
    };
    window.__watching = true;
    requestAnimationFrame(look);
  });
  await page.click("#settings-open");
  await page.waitForSelector("#settings-panel:not([hidden])");
  await stoppedFor(/^Stopped: something was shown over the player/);
  assert.equal(await page.evaluate(() => { window.__watching = false; return window.__seenTogether; }), false,
    "the player was drawn under the Settings panel");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#settings-panel", { state: "hidden" });
  // Play again works as before.
  await playLive();
  await nothingOverThePlayer();
  await page.click('#camera-actions [data-act="stop"]');
  await stoppedFor(/^Stopped\.$/);
  nothingLeftThisPc();
});

test("i2: the tour's first card keeps off the player; its shade over the page stops the stream", async () => {
  await playLive();
  await page.evaluate(() => window.__maats.bus.emit("tour:open", { byKeyboard: false }));
  await page.waitForSelector("#tour:not([hidden])");
  await sleep(400);
  assert.ok(!overlap(await rectOf("#tour"), await rectOf("#camera-stage")), "the tour's first card lies on the player");
  assert.equal(await frames(), 1, "the tour's first card, away from the player, stopped it");
  await nothingOverThePlayer();
  // The next step rings a control and shades the rest of the page, the player too.
  await page.click("#tour-next");
  await page.waitForSelector("#tour-ring:not([hidden])");
  assert.equal(await page.getAttribute("#tour-ring", "data-plain"), "false");
  await stoppedFor(/^Stopped: something was shown over the player/);
  await save("i2-tour-over-the-player");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#tour", { state: "hidden" });
  nothingLeftThisPc();
});

test("i3: a market figure's card stands just left of the player; where even that cannot be, the player stops", async () => {
  await page.click('#toolbar-left [data-layer="markets"]');
  await page.waitForSelector("#markets-track button[data-figure]", { state: "attached" });
  await playLive();
  const stage = await rectOf("#camera-stage");
  // The figure furthest right that can be seen, and a card (made taller and wider here, staged) that, over it,
  // would reach the player: right of the figure up to the player, and up level with it.
  const figure = await page.evaluate(() => {
    let best = null;
    for (const button of document.querySelectorAll("#markets-track li:not([data-copy]) > button[data-figure]")) {
      const box = button.getBoundingClientRect();
      if (box.width > 0 && box.right <= window.innerWidth && (!best || box.left > best.left)) {
        best = { id: button.dataset.figure, left: box.left, middle: box.left + box.width / 2 };
      }
    }
    return { ...best, ribbonTop: document.getElementById("markets").getBoundingClientRect().top };
  });
  assert.ok(figure.id, "no market figure in sight");
  const width = Math.round(Math.min(stage.left - 30, Math.max(320, 2 * (stage.left - figure.middle) + 60)));
  const height = Math.round(figure.ribbonTop - stage.top - 20);
  const look = await page.addStyleTag({ content: `#market-card { box-sizing: border-box; width: ${width}px !important;
    max-width: none !important; min-height: ${height}px !important; }` });
  await page.evaluate((id) => window.__maats.bus.emit("market:select", { id }), figure.id);
  await page.waitForSelector("#market-card:not([hidden])");
  await sleep(300);
  const card = await rectOf("#market-card");
  assert.ok(card.top < stage.bottom, `the staged card does not reach up level with the player: ${JSON.stringify({ card, stage })}`);
  assert.ok(!overlap(card, stage), `the market card lies on the player: ${JSON.stringify({ card, stage })}`);
  assert.ok(Math.abs(card.right - (stage.left - 8)) < 1.5, `the card is not just left of the player: ${JSON.stringify({ card, stage })}`);
  assert.equal(await frames(), 1, "the card stopped the player instead of keeping off it");
  await nothingOverThePlayer();
  await save("i3-market-card-left-of-the-player");
  // Wider than the room left of the player: it cannot keep off it, so the player stops.
  await page.evaluate(() => window.__maats.bus.emit("market:select", null));
  await page.waitForSelector("#market-card", { state: "hidden" });
  await look.evaluate((node, [wide, tall]) => {
    node.textContent = `#market-card { box-sizing: border-box; width: ${wide}px !important; max-width: none !important;
      min-height: ${tall}px !important; }`;
  }, [Math.round(stage.left + 40), height]);
  await page.evaluate((id) => window.__maats.bus.emit("market:select", { id }), figure.id);
  await stoppedFor(/^Stopped: something was shown over the player/);
  await page.evaluate(() => window.__maats.bus.emit("market:select", null));
  await look.evaluate((node) => node.remove());
  await page.click('#toolbar-left [data-layer="markets"]');
  nothingLeftThisPc();
});

test("k: after a Stop while something moved, the next player is still looked at every frame", async () => {
  for (let round = 0; round < 2; round++) {
    await playLive();
    // Something starts to move, and Stop is pressed before the next frame (its look every frame still waiting).
    await page.evaluate(() => {
      document.body.dispatchEvent(new Event("transitionrun", { bubbles: true }));
      document.querySelector('#camera-actions [data-act="stop"]').click();
    });
    await stoppedFor(/^Stopped\.$/);
    await playLive();
    // The pointer away from it all: what it would rest on when the cover lands must not change the page.
    await page.mouse.move(10, 450);
    await sleep(300);
    // Something slides over the player with no change to the page while it moves: only the look every
    // frame sees it in time (the once-a-second look would come up to a second late).
    const timing = await page.evaluate(() => new Promise((resolve) => {
      const stage = document.getElementById("camera-stage").getBoundingClientRect();
      const cover = document.createElement("div");
      cover.id = "staged-cover";
      cover.style.cssText = `position: fixed; z-index: 30; top: ${stage.top}px; left: ${stage.left - stage.width - 40}px;`
        + `width: ${stage.width}px; height: ${stage.height}px; background: #808; transition: left 300ms steps(1, end);`;
      document.body.append(cover);
      cover.getBoundingClientRect();
      let landed = 0;
      cover.addEventListener("transitionend", () => { landed = performance.now(); });
      const look = () => {
        if (!document.querySelector("#camera-media iframe")) {
          resolve({ landed, gone: performance.now() });
          return;
        }
        requestAnimationFrame(look);
      };
      requestAnimationFrame(() => {
        cover.style.left = `${stage.left}px`;
        requestAnimationFrame(look);
      });
    }));
    await page.evaluate(() => document.getElementById("staged-cover").remove());
    assert.ok(timing.landed > 0 && timing.gone - timing.landed < 150,
      `the player went ${Math.round(timing.gone - timing.landed)} ms after it was covered (round ${round + 1})`);
    await stoppedFor(/^Stopped: something was shown over the player/);
  }
  nothingLeftThisPc();
});

test("l: an owner's player (Windy's): a late picture never takes its place; hidden, minimised or covered, it stops", async () => {
  // The picture is still on its way when Play is pressed (by keyboard: the keyboard goes to Stop).
  stub.holdPictures = true;
  stub.release = null;
  await choose(WINDY);
  await until(async () => stub.release !== null, "the picture was never asked for");
  await pressByKeyboard('#camera-actions [data-act="play"]');
  await playing();
  assert.deepEqual(await keyboardOn(), { act: "stop", in: "actions" });
  assert.ok((await page.locator("#camera-media iframe").getAttribute("src")).startsWith(`${HOST_WINDY}5/day`));
  stub.release(true);
  stub.holdPictures = false;
  await sleep(800);
  assert.equal(await frames(), 1, "the late picture took the player's place");
  assert.equal(await page.locator("#camera-media img").count(), 0);
  assert.match(await text("#camera-play-state"), /^Playing/);
  // Stop by keyboard: the picture comes back, and the keyboard goes to the Play button.
  await pressByKeyboard('#camera-actions [data-act="stop"]');
  await stoppedFor(/^Stopped\.$/);
  assert.deepEqual(await keyboardOn(), { act: "play", in: "actions" }, "the keyboard was dropped when Stop went");
  await page.waitForSelector("#camera-media img");

  // A picture that fails while the player plays does not take its place either. (At an address of its
  // own: a page keeps a picture it has already shown, whatever the host says.)
  stub.holdPictures = true;
  stub.release = null;
  WINDY.url = `${HOST_PICTURE}5-again.jpg`;
  await choose(LIVE);
  await choose(WINDY);
  await until(async () => stub.release !== null, "the picture was never asked for");
  await page.click('#camera-actions [data-act="play"]');
  await playing();
  stub.release(false);
  stub.holdPictures = false;
  await sleep(800);
  assert.equal(await frames(), 1, "the failed picture took the player's place");
  assert.match(await text("#camera-play-state"), /^Playing/);
  // The page's own note of that failed picture (staged here) is expected; every other error still counts in j.
  for (const expected of ["404 for https://pictures.maats-test.invalid/STANDIN5-again.jpg",
    "Failed to load resource: the server responded with a status of 404 (Not Found)"]) {
    const at = errors.indexOf(expected);
    if (at >= 0) errors.splice(at, 1);
  }

  // Hidden.
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.waitForFunction(() => document.querySelectorAll("iframe").length === 0);
  await page.evaluate(() => {
    delete document.visibilityState;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await stoppedFor(/^Stopped: the window was hidden/);
  // Minimised.
  await page.click('#camera-actions [data-act="play"]');
  await playing();
  stub.tell({ t: "window", state: "minimised" });
  await stoppedFor(/^Stopped: the window was minimised/);
  // Covered (the Settings panel opened over it).
  await page.click('#camera-actions [data-act="play"]');
  await playing();
  await page.click("#settings-open");
  await page.waitForSelector("#settings-panel:not([hidden])");
  await stoppedFor(/^Stopped: something was shown over the player/);
  await page.keyboard.press("Escape");
  await page.waitForSelector("#settings-panel", { state: "hidden" });
  assert.ok(await page.isVisible('#camera-actions [data-act="play"]'), "Play is not offered again");
  await save("l-owners-player-stopped", page.locator("#details"));
  nothingLeftThisPc();
});

test("m: a stream says who runs its camera, in plain words, and how far behind live it runs", async () => {
  await choose(OTHERS[0]);
  assert.ok(await page.isHidden("#camera-about"), "a road camera says who runs it");
  await choose(LIVE);
  await page.waitForSelector("#camera-about:not([hidden])");
  assert.deepEqual(await page.$$eval("#camera-about p", (lines) => lines.map((line) => [line.className, line.textContent])), [
    ["camera-run-by", "Run by the Made-up Port"],
    ["camera-delay", "The video runs about 10 minutes behind real time"],
  ]);
  await save("m-run-by-owner", page.locator("#details"));
  const said = async (changes) => {
    Object.assign(LIVE, changes);
    await choose(OTHERS[0]);
    await choose(LIVE);
    return page.$$eval("#camera-about p", (lines) => lines.map((line) => line.textContent));
  };
  try {
    assert.deepEqual(await said({ runs_it: "channel", operator: "Made-up Cams", delay_min: null }),
      ["Run by Made-up Cams, not by the port"]);
    assert.deepEqual(await said({ kind: "airport" }), ["Run by Made-up Cams, not by the airport"]);
    assert.deepEqual(await said({ kind: "city" }), ["Run by Made-up Cams, not by the city"]);
    // Not known: nothing claimed, and the name given is not shown.
    const unknown = ["Who runs this camera is not known"];
    assert.deepEqual(await said({ kind: "port", runs_it: "unknown", operator: "Somebody" }), unknown);
    assert.deepEqual(await said({ runs_it: "rebroadcast" }), unknown);
    assert.deepEqual(await said({ runs_it: "owner", operator: "" }), unknown);
    // Text only: a name that looks like markup is shown as it is, never made into elements.
    assert.deepEqual(await said({ runs_it: "owner", operator: "<b>the Port</b>", delay_min: 7.5 }), ["Run by <b>the Port</b>"]);
    assert.equal(await page.locator("#camera-about b, #camera-about img, #camera-about a").count(), 0);
  } finally {
    Object.assign(LIVE, { kind: "port", runs_it: "owner", operator: "the Made-up Port", delay_min: 10 });
  }
  nothingLeftThisPc();
});

test("n: the hand-picked live streams show from zoom 5, every other camera from zoom 9; 35 of them stay quick", async () => {
  await choose(OTHERS[0]);
  await goTo(page, PLACE[0], PLACE[1], 6);
  // Only the live streams: LIVE, and the far ones now in view.
  await until(async () => (await page.evaluate(() => window.__maats.cameras.list().length)) > 30, "the live streams did not come", 15000);
  const held = await page.evaluate(() => window.__maats.cameras.list().map((marker) => [marker[0], marker[3]]));
  assert.ok(held.every(([, mode]) => mode === "youtube"), `not only live streams out here: ${JSON.stringify(held)}`);
  assert.ok(held.some(([id]) => id === LIVE.id));
  assert.equal(held.length, 35);
  // Drawn: every one of them is in a marker on the map, and the groups gather what would lie on top of each other.
  const groups = await page.evaluate(() => window.__maats.cameras.groups());
  assert.equal(groups.reduce((sum, group) => sum + group.ids.length, 0), 35);
  assert.ok(groups.length >= 20, `so few markers that the map is one heap: ${groups.length}`);
  const took = await page.evaluate(() => window.__maats.cameras.groupingMs());
  assert.ok(took < 20, `gathering 35 markers into groups took ${took} ms`);
  const at = await markerPoint(LIVE.id);
  assert.ok(at && at.x > 0 && at.y > 0);
  // The map stays quick while it moves with them on it.
  const frameMs = await page.evaluate(() => new Promise((resolve) => {
    const { map } = window.__maats;
    const times = [];
    let last = performance.now();
    const step = (now) => {
      times.push(now - last);
      last = now;
      map.panBy([4, 0], { animate: false });
      if (times.length < 40) requestAnimationFrame(step);
      else resolve(times.slice(5).sort((a, b) => a - b)[Math.floor(times.length / 2)]);
    };
    requestAnimationFrame(step);
  }));
  assert.ok(frameMs < 200, `a frame took ${frameMs} ms with the live streams on the map`);
  await mapSettled(page);
  assert.equal(await text('#source-notes p[data-source="cameras"]'), "CamerasOnly the live streams out here: zoom in to see every camera");
  assert.match((await text('#toolbar-left [data-layer="cameras"] .tool-value')).trim(), /^\d+$/);
  await save("n-live-streams-at-zoom-6", page.locator("#map"));
  // Below zoom 5: nothing at all.
  await goTo(page, PLACE[0], PLACE[1], 4.5);
  await until(async () => (await page.evaluate(() => window.__maats.cameras.list().length)) === 0, "the live streams stayed below zoom 5");
  assert.equal(await text('#source-notes p[data-source="cameras"]'), "CamerasZoom in to see cameras");
  // From zoom 9 every camera again, and the far live streams out of view.
  await goTo(page, PLACE[0], PLACE[1], ZOOM);
  await page.waitForFunction((count) => window.__maats.cameras.list().length === count, ALL.length, { timeout: 15000 });
  // Zoomed out from there to 8: the cameras that show from 9 go at once, in the zoom itself,
  // not only once the map rests (the map tells the rest of the window a moment later).
  const kept = await page.evaluate(([lon, lat]) => {
    const { map, cameras } = window.__maats;
    map.jumpTo({ center: [lon, lat], zoom: 8 });
    return cameras.list().map((marker) => marker[3]);
  }, PLACE);
  assert.ok(kept.every((mode) => mode === "youtube"), `the other cameras stayed under zoom 9: ${JSON.stringify(kept)}`);
  await mapSettled(page);
  await until(async () => (await page.evaluate(() => window.__maats.cameras.list()
    .every((marker) => marker[3] === "youtube"))), "the other cameras came back under zoom 9");
  await goTo(page, PLACE[0], PLACE[1], ZOOM);
  await page.waitForFunction((count) => window.__maats.cameras.list().length === count, ALL.length, { timeout: 15000 });
  await mapSettled(page);
  nothingLeftThisPc();
});

test("o: a Windy camera's own live stream is only a link for the browser; its player is always the time-lapse", async () => {
  await choose(WINDY);
  await page.waitForSelector("#camera-about:not([hidden])");
  assert.deepEqual(await links("#camera-about"),
    [["Open the live stream in your browser", WINDY_LIVE, "_blank", "noopener noreferrer"]]);
  assert.equal(await page.locator("#camera-about p").count(), 1, "a Windy camera says who runs it");
  // Its credit stands beside its player, once.
  assert.match(await text("#camera-terms"), /^Credit\s*Made up for the tests$/);
  assert.doesNotMatch(await text("#camera-credit"), /Credit/);
  await page.click('#camera-actions [data-act="play"]');
  await playing();
  assert.ok((await page.locator("#camera-media iframe").getAttribute("src")).startsWith(`${HOST_WINDY}5/day`));
  assert.equal(await page.locator(`iframe[src^="${WINDY_LIVE}"]`).count(), 0);
  assert.ok(await page.isVisible("#camera-about a"), "the live link went when the player started");
  // Not crimson, even while its player plays: the colour of its kind.
  await mapSettled(page);
  const inks = await inksAt("c:windy:5");
  assert.equal(inks.crimson, 0, `the Windy camera is drawn crimson: ${JSON.stringify(inks)}`);
  await save("o-windy-live-link", page.locator("#details"));
  await page.click('#camera-actions [data-act="stop"]');
  await stoppedFor(/^Stopped\.$/);
  // Never framed, never asked for.
  assert.ok(stub.asked.frames.every((url) => !url.startsWith(WINDY_LIVE)));
  assert.ok(external.every((url) => !url.startsWith(WINDY_LIVE)), "the live stream was asked for");
  nothingLeftThisPc();
});

test("p: zoomed in across 9 while the engine is still answering, every camera comes all the same", async () => {
  await goTo(page, PLACE[0], PLACE[1], ZOOM);
  await page.waitForFunction((count) => window.__maats.cameras.list().length === count, ALL.length, { timeout: 15000 });
  // Zoomed out to 8: the engine is asked for the live streams only, and that answer is held back
  // while the map zooms in to 13 again.
  stub.holdCameras = true;
  stub.asked.zooms.length = 0;
  await goTo(page, PLACE[0], PLACE[1], 8);
  await until(async () => typeof stub.releaseCameras === "function", "the engine was not asked at zoom 8", 10000);
  assert.deepEqual(stub.asked.zooms, ["8.0"]);
  await goTo(page, PLACE[0], PLACE[1], ZOOM);
  stub.releaseCameras();
  // The answer was for zoom 8: the window asks once more, and every camera comes, not only the live ones.
  await page.waitForFunction((count) => window.__maats.cameras.list().length === count, ALL.length, { timeout: 15000 });
  // The zoom is cut down, never rounded up: at 8.96 the engine is told 8.9 (at 9.0 it would read every camera).
  stub.asked.zooms.length = 0;
  await goTo(page, PLACE[0], PLACE[1], 8.96);
  await until(async () => stub.asked.zooms.length > 0, "the engine was not asked at zoom 8.96", 10000);
  assert.deepEqual(stub.asked.zooms, ["8.9"]);
  await until(async () => (await page.evaluate(() => window.__maats.cameras.list()
    .every((marker) => marker[3] === "youtube"))), "the other cameras stayed at zoom 8.96");
  await goTo(page, PLACE[0], PLACE[1], ZOOM);
  await page.waitForFunction((count) => window.__maats.cameras.list().length === count, ALL.length, { timeout: 15000 });
  nothingLeftThisPc();
});

test("j: no breach of the page's policy, no error, and nothing left this PC but the stand-in player after Play", async () => {
  // The page's policy lets Windy's player in only while a Windy key is set, and these tests set none:
  // its stand-in frame being turned away is expected (cameras.test.mjs does the same).
  assert.deepEqual((await page.evaluate(() => window.__violations)).filter((line) => line !== "frame-src https://webcams.windy.com"), []);
  assert.deepEqual(errors.filter((line) => !(/Content Security Policy/i.test(line) && line.includes("webcams.windy.com"))), []);
  assert.ok(stub.asked.frames.length >= 7);
  assert.ok(stub.asked.frames.every((url) => url.startsWith(HOST_YOUTUBE + STREAM) || url.startsWith(`${HOST_WINDY}5/day`)));
  nothingLeftThisPc();
});
