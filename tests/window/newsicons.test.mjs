// News symbols (docs/ARCHITECTURE.md, "News symbols: what happened, on every
// pin"): the real page in headless Edge against the real engine with the
// made-up news (--source fake) and its made-up crowd, whose pins carry every
// symbol in turn. Nothing is staged.
//
//   - each kind shows its own glyph on its circle, and the circle keeps its
//     severity's colour;
//   - legible on every look: the contrast of the glyph on its dot,
//     and of the dot against the map, measured on screenshots;
//   - with reduced motion nothing moves, the glyphs included;
//   - the hover card and the item view name what happened (a storm by the
//     name of its sea), the list's signs carry the symbol, and the legend
//     lists every symbol;
//   - the atlas is painted once, and what the glyphs cost in frames.
//
// A data folder of its own (a COPY of the test map pack, deleted
// afterwards). Every headline is made up. Screenshots go to
// tests/artifacts/newsicons/.
//
//   cd window && npm run test:window

import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  ARTIFACTS, frameTimes, freePort, launchBrowser, mapSettled, openPage, pictureFacts, shot, sleep, startTestEngine,
  stopEngine, TEST_HOME, tinyPacks,
} from "./harness.mjs";

const FOLDER = "newsicons";
const VIEWPORT = { width: 1366, height: 768 };
const WORLD = { center: [10, 25], zoom: 1.6 };

const SYMBOLS = ["earthquake", "tsunami", "storm", "flood", "wildfire", "volcano", "weather", "strike", "closure",
  "collision", "sinking", "security", "piracy", "port", "chokepoint", "oil", "trade", "air", "other"];
const ON_CIRCLES = SYMBOLS.filter((symbol) => symbol !== "sinking");
const NAMES = ["Earthquake", "Tsunami", "Tropical storm", "Flood", "Wildfire", "Volcano", "Weather", "Strike", "Closure",
  "Collision or accident", "Sinking ship", "Conflict and security", "Piracy", "Port", "Canal or strait", "Oil and fuel",
  "Rates and trade", "Air cargo", "Other"];
/** Two of every circle's symbol. */
const CROWD = ON_CIRCLES.length * 2;
const COLOURS = { 1: [255, 221, 87], 2: [255, 140, 46], 3: [255, 72, 72] };
const SINKING = [214, 36, 150];

const P = (n) => `n:fake-press:0000000000a${n}`;
const A = (n) => `n:fake-alerts:0000000000b${n}`;
const C = (n) => `n:fake-chokepoints:0000000000c${n}`;

let home, port, origin, engine, browser, page, external, errors;
/** Crowd pins by symbol, as the engine sent them. */
let crowdBySymbol;

const save = (name, locator) => shot(page, FOLDER, name, locator);
const text = async (selector) => (await page.textContent(selector)).replace(/\s+/g, " ").trim();
const spots = () => page.evaluate(() => window.__maats.news.spots());
const pins = () => page.evaluate(() => window.__maats.news.pins());

async function until(happened, complaint, ms = 10000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, complaint);
    await sleep(50);
  }
}

async function engineAsk(method, path, body) {
  const reply = await fetch(`${origin}${path.slice(1)}`, {
    method, headers: { Cookie: "maats=test", "Content-Type": "application/json", Origin: origin.slice(0, -1) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  assert.ok(reply.ok, `${method} ${path} answered ${reply.status}`);
  return reply.status === 204 ? null : reply.json();
}

async function goTo(lon, lat, zoom) {
  await page.evaluate(([lon, lat, zoom]) => {
    const { map } = window.__maats;
    map.jumpTo({ center: [lon, lat], zoom, bearing: 0, pitch: 0 });
    // The place on the middle of a pixel, whatever the map's size. Where the map's middle falls (on a pixel's
    // middle or on its edge) depends on whether its height is odd or even, which the bars decide (stage R1 made
    // them taller: the map is 697.7 px high at 1366 x 768, not 706.9); a glyph half a pixel off is drawn softer,
    // and the anchor's thin strokes then lose their darkest pixels. The pictures are taken where they always were.
    const at = map.project([lon, lat]);
    const off = (value) => value - Math.floor(value) - 0.5;
    if (Math.abs(off(at.x)) > 0.01 || Math.abs(off(at.y)) > 0.01) map.panBy([off(at.x), off(at.y)], { duration: 0 });
  }, [lon, lat, zoom]);
  await mapSettled(page);
}

async function layers(on, ...names) {
  for (const name of names) {
    const button = `#toolbar-left [data-layer="${name}"]`;
    if (((await page.getAttribute(button, "aria-pressed")) === "true") !== on) await page.click(button);
  }
}

async function newsInFront() {
  if ((await page.getAttribute("#details", "data-tab")) !== "news" || await page.isHidden("#details")) {
    if (await page.isVisible("#dock-handle")) await page.click("#dock-handle");
    else await page.click("#tab-news");
  }
  await page.waitForSelector("#newspanel-list .news-row", { state: "visible" });
}

function nothingLeftThisPc() {
  assert.deepEqual(external, [], "the page asked for something outside this machine");
}

// ---------------------------------------------------------------- reading pixels

/** The pixels of a PNG (decoded by the browser: Node has no PNG reader). */
function pixelsOf(png) {
  return page.evaluate(async (base64) => {
    const image = new Image();
    image.src = `data:image/png;base64,${base64}`;
    await image.decode();
    const canvas = new OffscreenCanvas(image.width, image.height);
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    return { width: image.width, height: image.height, data: [...context.getImageData(0, 0, image.width, image.height).data] };
  }, png.toString("base64"));
}

const linear = (value) => (value / 255 <= 0.04045 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4);
const luminance = ([r, g, b]) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
const contrast = (a, b) => {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
};
const median = (colours) => [0, 1, 2].map((channel) => {
  const values = colours.map((colour) => colour[channel]).sort((x, y) => x - y);
  return values[Math.floor(values.length / 2)] ?? 0;
});

/** Half the side of the picture taken round a pin. */
const HALF = 20;

/**
 * A picture of a pin (saved), and what it holds: the glyph's dark pixels on the
 * dot, the dot's colour, its rim, and the map round it.
 */
async function pinPicture(spot, name) {
  const left = Math.round(spot.x) - HALF, top = Math.round(spot.y) - HALF;
  const png = await page.screenshot({ path: join(ARTIFACTS, FOLDER, `${name}.png`),
    clip: { x: left, y: top, width: HALF * 2, height: HALF * 2 } });
  const { width, data } = await pixelsOf(png);
  const cx = spot.x - left, cy = spot.y - top;
  const ink = [], disc = [], rim = [], around = [];
  const mask = new Set();
  for (let y = 0; y < HALF * 2; y++) {
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4;
      const colour = [data[at], data[at + 1], data[at + 2]];
      const r = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
      if (r < 6.6) {
        if (luminance(colour) < 0.06) {
          ink.push(colour);
          mask.add(`${Math.round(x + 0.5 - cx)},${Math.round(y + 0.5 - cy)}`);
        } else if (luminance(colour) > 0.15) disc.push(colour);
      } else if (r >= 7.6 && r <= 8.6) rim.push(colour);
      else if (r >= 14 && r <= 19) around.push(colour);
    }
  }
  // The glyph's own colour: the darker half of its dark pixels (the others are its soft edges, half dot, half ink).
  const core = [...ink].sort((a, b) => luminance(a) - luminance(b)).slice(0, Math.max(1, Math.ceil(ink.length / 2)));
  return { ink, disc: median(disc), discCount: disc.length, inkColour: median(core), rim: median(rim), around: median(around), mask };
}

/** Pixels of one mask not in the other, both ways. */
const masksDiffer = (a, b) => [...a].filter((key) => !b.has(key)).length + [...b].filter((key) => !a.has(key)).length;

// ---------------------------------------------------------------- the run

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  // A data folder of the tests' own: the map pack is COPIED (never linked), so deleting it touches nothing else.
  home = mkdtempSync(join(tmpdir(), "maats-newsicons-"));
  cpSync(join(TEST_HOME, "packs"), join(home, "packs"), { recursive: true });
  // The made-up satellite and terrain maps (tests/helpers/tinypacks.py): a dark photo ground and a light one.
  tinyPacks(join(home, "packs"), "satellite-z10:satellite:10", "terrain-z7:terrain:7");
  port = await freePort();
  origin = `http://127.0.0.1:${port}/`;
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  ({ page, external, errors } = await openPage(browser, port, VIEWPORT));
  await goTo(...WORLD.center, WORLD.zoom);
  errors.length = 0;
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  if (home) rmSync(home, { recursive: true, force: true });
});

test("a: every pin carries its symbol; the fake news's are the contract's, and the atlas is painted once", async () => {
  await page.keyboard.press("n");
  await page.waitForSelector("#newspanel-list .news-row");
  await until(async () => (await spots()).length === 7, "the seven made-up circles are not on the map");
  const made = Object.fromEntries((await pins()).map((pin) => [pin[0], pin.slice(8)]));
  assert.deepEqual(made, {
    [P(1)]: ["strike", null], [P(3)]: ["collision", null], [A(1)]: ["storm", "typhoon"], [A(2)]: ["earthquake", null],
    [A(3)]: ["collision", null], [C(1)]: ["chokepoint", null], [C(3)]: ["chokepoint", null],
  });
  const { ids } = await engineAsk("POST", "/api/test/news", { crowd: CROWD });
  assert.equal(ids.length, CROWD);
  await until(async () => (await pins()).length === CROWD + 7, "the crowd did not reach the map", 12000);
  const crowd = (await pins()).filter((pin) => ids.includes(pin[0]));
  crowdBySymbol = {};
  for (const pin of crowd) (crowdBySymbol[pin[8]] ??= []).push(pin);
  assert.deepEqual(Object.keys(crowdBySymbol).sort(), [...ON_CIRCLES].sort(), "a symbol is missing from the crowd");
  assert.ok(Object.values(crowdBySymbol).every((two) => two.length === 2));
  await mapSettled(page);
  // The circles drawn say which symbol they show.
  assert.ok((await spots()).every((spot) => ON_CIRCLES.includes(spot.symbol)));
  assert.equal(await page.evaluate(() => window.__maats.news.atlasDraws()), 1, "the atlas was painted more than once");
  await save("a-world");
  nothingLeftThisPc();
});

test("b: each kind shows its own glyph, dark on the dot, which keeps its severity's colour", async () => {
  const pictures = {};
  const lines = [];
  for (const symbol of ON_CIRCLES) {
    let picture = null;
    for (const pin of crowdBySymbol[symbol]) {
      await goTo(pin[2], pin[1], 6);
      const spot = (await spots()).find((one) => one.id === pin[0]);
      // (A pin sharing its circle with another shows that one's symbol; the second of the same symbol will do.)
      if (!spot || spot.ids.length > 1) continue;
      assert.equal(spot.symbol, symbol);
      picture = { ...(await pinPicture(spot, `b-glyph-${symbol}`)), severity: pin[3] };
      break;
    }
    assert.ok(picture, `no lone circle with the symbol ${symbol}`);
    const expected = COLOURS[picture.severity];
    // The dot is its severity's colour, as before the symbols.
    assert.ok(picture.disc.every((value, channel) => Math.abs(value - expected[channel]) <= 24),
      `${symbol}: the dot is ${picture.disc}, not ${expected}`);
    // The glyph is there: dark pixels on the dot, a fair number of them.
    assert.ok(picture.ink.length >= 10, `${symbol}: only ${picture.ink.length} dark pixels on the dot`);
    picture.ratio = contrast(picture.inkColour, picture.disc);
    lines.push(`${symbol} ${picture.ink.length} px, ${picture.ratio.toFixed(2)}:1`);
    pictures[symbol] = picture;
  }
  console.log(`glyphs on the map (dark pixels on the dot, contrast to the dot): ${lines.join("; ")}`);
  for (const symbol of ON_CIRCLES) {
    assert.ok(pictures[symbol].ratio >= 4.5, `${symbol}: the glyph is ${pictures[symbol].ratio.toFixed(2)} to 1 on its dot`);
  }
  // No two kinds look the same: their dark pixels differ.
  let closest = { pixels: Infinity, pair: "" };
  for (let i = 0; i < ON_CIRCLES.length; i++) {
    for (let j = i + 1; j < ON_CIRCLES.length; j++) {
      const pixels = masksDiffer(pictures[ON_CIRCLES[i]].mask, pictures[ON_CIRCLES[j]].mask);
      if (pixels < closest.pixels) closest = { pixels, pair: `${ON_CIRCLES[i]} and ${ON_CIRCLES[j]}` };
    }
  }
  console.log(`the two glyphs most alike on the map: ${closest.pair}, ${closest.pixels} pixels apart`);
  assert.ok(closest.pixels >= 6, `${closest.pair} look alike on the map (${closest.pixels} pixels apart)`);
  nothingLeftThisPc();
});

test("b2: every symbol in every severity's colour: the thin glyphs on red too", async () => {
  // A crowd of 108: each round of the set starts one later (engine/news/fake.py crowd_symbol), so every
  // symbol comes in yellow, orange and red. The first 36 are the same pins as before.
  const big = ON_CIRCLES.length * 6;
  const { ids } = await engineAsk("POST", "/api/test/news", { crowd: big });
  await until(async () => (await pins()).length === big + 7, "the crowd of 108 did not reach the map", 12000);
  const crowd = (await pins()).filter((pin) => ids.includes(pin[0]));
  // Every one measured first, then judged, so that a run names every weak one.
  const lines = [], weak = [];
  let weakest = { ratio: Infinity, what: "" };
  const measure = async (symbol, severity) => {
    for (const pin of crowd.filter((one) => one[8] === symbol && one[3] === severity)) {
      await goTo(pin[2], pin[1], 6);
      const spot = (await spots()).find((one) => one.id === pin[0]);
      if (!spot || spot.ids.length > 1) continue;
      assert.equal(spot.symbol, symbol);
      return pinPicture(spot, `b2-${symbol}-${severity}`);
    }
    return null;
  };
  try {
    for (const symbol of ON_CIRCLES) {
      const facts = [];
      for (const severity of [1, 2, 3]) {
        const picture = await measure(symbol, severity);
        assert.ok(picture, `no lone circle with the symbol ${symbol} in severity ${severity}`);
        const expected = COLOURS[severity];
        assert.ok(picture.disc.every((value, channel) => Math.abs(value - expected[channel]) <= 24),
          `${symbol}, severity ${severity}: the dot is ${picture.disc}, not ${expected}`);
        const ratio = contrast(picture.inkColour, picture.disc);
        facts.push(`${ratio.toFixed(1)} (${picture.ink.length} px)`);
        if (ratio < weakest.ratio) weakest = { ratio, what: `${symbol} on severity ${severity}` };
        // 4.5 to 1 (what is asked of text) on yellow and orange. On red 4 to 1: the red dot itself allows
        // no more than 5.5 to 1 with the darkest ink, a thin line's pixels measure a little under that, and
        // 3 to 1 is what is asked of a symbol that is not text. And at least 8 dark pixels: the burst's thin
        // points on yellow count 9 (made broader, the burst looked like the drop of oil; so it stays).
        if (picture.ink.length < 8 || ratio < (severity === 3 ? 4 : 4.5)) {
          weak.push(`${symbol} on severity ${severity}: ${picture.ink.length} dark pixels, ${ratio.toFixed(2)}:1`);
        }
      }
      lines.push(`${symbol} ${facts.join(" / ")}`);
    }
  } finally {
    // Back to the crowd of 36 for the tests that follow, whatever happened.
    await engineAsk("POST", "/api/test/news", { crowd: CROWD });
    await until(async () => (await pins()).length === CROWD + 7, "the crowd of 36 did not come back", 12000);
  }
  console.log(`each glyph on yellow / orange / red (contrast to the dot, dark pixels): ${lines.join("; ")}`);
  console.log(`the weakest: ${weakest.what}, ${weakest.ratio.toFixed(2)}:1`);
  assert.deepEqual(weak, [], "a glyph is hard to read on one of the colours");
  nothingLeftThisPc();
});

test("c: legible on every look: the glyph on its dot, and the dot against the map", async () => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const bySeverity = {};
  for (const two of Object.values(crowdBySymbol)) for (const pin of two) bySeverity[pin[3]] ??= pin;
  assert.deepEqual(Object.keys(bySeverity).sort(), ["1", "2", "3"]);
  const lines = [];
  for (const [key, style] of [["1", "ops"], ["2", "satellite"], ["5", "terrain"]]) {
    await page.keyboard.press(key);
    await page.waitForFunction((style) => document.querySelector(`#toolbar-right [data-style="${style}"]`)
      .getAttribute("aria-pressed") === "true", style);
    const facts = [];
    for (const severity of ["1", "2", "3"]) {
      const pin = bySeverity[severity];
      await goTo(pin[2], pin[1], 6);
      const spot = (await spots()).find((one) => one.ids.includes(pin[0]));
      assert.ok(spot, `${style}: the pin of severity ${severity} is not drawn`);
      const picture = await pinPicture(spot, `c-${style}-severity-${severity}`);
      const glyph = contrast(picture.inkColour, picture.disc);
      const stands = Math.max(contrast(picture.disc, picture.around), contrast(picture.rim, picture.around));
      facts.push(`${severity}: glyph ${glyph.toFixed(1)}, dot ${stands.toFixed(1)}`);
      assert.ok(glyph >= 4.5, `${style}, severity ${severity}: the glyph is ${glyph.toFixed(1)} to 1 on its dot`);
      assert.ok(stands >= 3, `${style}, severity ${severity}: the dot is ${stands.toFixed(1)} to 1 against the map`);
    }
    lines.push(`${style} (${facts.join("; ")})`);
    await save(`c-${style}`, page.locator("#map"));
  }
  console.log(`contrast on every look, glyph to dot and dot (or its rim) to the map: ${lines.join(" | ")}`);
  await page.keyboard.press("1");
  await page.emulateMedia({ reducedMotion: "no-preference" });
});

test("d: with reduced motion nothing moves, the glyphs included", async () => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await goTo(20, 20, 3);
  await sleep(200);
  assert.equal(await page.evaluate(() => window.__maats.news.moving()), 0);
  assert.ok((await spots()).length > 3);
  const first = await save("d-reduced-motion", page.locator("#map"));
  await sleep(900);
  const later = await page.locator("#map").screenshot();
  assert.ok((await pictureFacts(page, first, later)).changed < 0.001, "something on the map still moves");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  // Without reduced motion the rings move, and the glyphs stay where they are.
  await sleep(200);
  assert.ok((await page.evaluate(() => window.__maats.news.moving())) > 0);
});

test("e: the hover card names what happened: a storm by the name of its sea", async () => {
  await layers(false, "ships", "planes", "cameras");
  for (const [id, lon, lat, kind, symbol] of [
    [A(1), 116.0, 18.5, "Typhoon. Official alert, severe", "storm"],
    [A(2), 142.4, 38.3, "Earthquake. Official alert, warning", "earthquake"],
    [P(1), 4.14, 51.95, "Strike. Press headline, notice", "strike"],
    [C(1), 32.35, 30.46, "Canal or strait. Ship traffic count, warning", "chokepoint"],
  ]) {
    await goTo(lon, lat, 7);
    const spot = (await spots()).find((one) => one.ids.includes(id));
    assert.ok(spot, `${id} is not drawn`);
    await page.mouse.move(spot.x, spot.y);
    await page.waitForSelector("#hover-card", { state: "visible" });
    await until(async () => (await page.getAttribute("#hover-card", "data-symbol")) === symbol, `the card is not about ${id}`);
    assert.equal(await text("#hover-card .card-kind"), kind);
    assert.equal(await page.locator(`#hover-card .card-head .news-sign[data-symbol="${symbol}"]`).count(), 1);
    await save(`e-hover-${symbol}`);
    await page.mouse.move(spot.x + 150, spot.y + 120);
    await page.waitForSelector("#hover-card", { state: "hidden" });
  }
  nothingLeftThisPc();
});

test("f: the item view and the list name what happened; a cyclone of the Bay of Bengal is a cyclone", async () => {
  await newsInFront();
  // The list's signs carry the symbol, and say it to a screen reader.
  const signs = await page.$$eval("#newspanel-list .news-row .news-pin.news-sign", (all) => all.map((sign) =>
    [sign.closest(".news-row").dataset.news, sign.dataset.symbol, sign.getAttribute("aria-label")]));
  const strike = signs.find(([id]) => id === P(1));
  assert.deepEqual(strike, [P(1), "strike", "On the map: strike, notice"]);
  assert.ok(signs.some(([id, symbol, label]) => id === A(1) && symbol === "storm" && label === "On the map: typhoon, severe"));
  // The sinking rows keep their own sign.
  assert.ok(await page.locator('#newspanel-list .news-row[data-sinking="true"] .news-pin.is-sinking').count() >= 3);

  for (const [id, words, symbol] of [
    [A(1), "Typhoon. Official alert, severe", "storm"],
    [P(2), "Rates and trade. Press headline", "trade"],
    [P(3), "Collision or accident. Press headline, notice", "collision"],
  ]) {
    await page.click(`#newspanel-list .news-row[data-news="${id}"]`);
    await page.waitForSelector(`#newspanel-item[data-news="${id}"]`, { state: "visible" });
    await until(async () => (await text("#newsitem-kind")) === words, `the item view of ${id} says "${await text("#newsitem-kind")}"`);
    assert.equal(await page.getAttribute("#newsitem-kind", "data-symbol"), symbol);
    // On the map: the pin's own sign; not on the map: the glyph alone.
    const sign = id === P(2) ? ".news-glyph" : ".news-pin.news-sign";
    assert.equal(await page.locator(`#newsitem-kind ${sign}[data-symbol="${symbol}"]`).count(), 1);
    await save(`f-item-${symbol}`, page.locator("#details"));
    await page.click("#newsitem-back");
    await page.waitForSelector("#newspanel-item", { state: "hidden" });
  }

  // A cyclone that arrives in the Bay of Bengal is called a cyclone.
  const { ids: [severe] } = await engineAsk("POST", "/api/test/news", { add: ["severe"] });
  await until(async () => (await page.locator(`#newspanel-list .news-row[data-news="${severe}"]`).count()) === 1,
    "the arrival is not in the list", 12000);
  await page.click(`#newspanel-list .news-row[data-news="${severe}"]`);
  await until(async () => (await text("#newsitem-kind")) === "Cyclone. Official alert, severe", "the cyclone is not named so");
  await page.click("#newsitem-back");
  await page.waitForSelector("#newspanel-item", { state: "hidden" });
  await page.click("#alert-close").catch(() => {});
  nothingLeftThisPc();
});

test("g: the legend lists every symbol with its name, folded away under Symbols", async () => {
  await newsInFront();
  const button = "#newspanel-symbols-open";
  assert.equal(await page.getAttribute(button, "aria-expanded"), "false");
  assert.ok(await page.isHidden("#newspanel-symbols"));
  await page.click(button);
  assert.equal(await page.getAttribute(button, "aria-expanded"), "true");
  assert.ok(await page.isVisible("#newspanel-symbols"));
  const rows = await page.$$eval("#newspanel-symbols .news-legend-row", (all) => all.map((row) => ({
    symbol: row.dataset.symbol, name: row.querySelector(".news-legend-name").textContent,
    // The glyph's own size in its box of 24 units: drawn, and big enough to read.
    box: (() => {
      const box = row.querySelector(".news-sign-glyph").getBBox();
      return [box.x, box.y, box.width, box.height];
    })(),
    shape: row.querySelector(".news-sign-glyph").innerHTML,
  })));
  assert.deepEqual(rows.map((row) => row.symbol), SYMBOLS);
  assert.deepEqual(rows.map((row) => row.name), NAMES);
  for (const row of rows) {
    const [x, y, width, height] = row.box;
    assert.ok(x >= 0 && y >= 0 && x + width <= 24.01 && y + height <= 24.01, `${row.symbol} leaves its box: ${row.box}`);
    assert.ok(Math.max(width, height) >= 14, `${row.symbol} is too small: ${row.box}`);
  }
  assert.equal(new Set(rows.map((row) => row.shape)).size, SYMBOLS.length, "two symbols are drawn the same");
  assert.match(await text("#newspanel-symbols .news-legend-colours"), /The colour says how serious: ?notice ?warning ?severe/);
  assert.match(await text('#newspanel-symbols [data-symbol="storm"]'), /hurricane, typhoon or cyclone/);
  // The sinking sign keeps its magenta.
  const magenta = await page.$eval('#newspanel-symbols [data-symbol="sinking"] .news-legend-sign', (sign) => getComputedStyle(sign).color);
  assert.equal(magenta, `rgb(${SINKING.join(", ")})`);
  await save("g-legend", page.locator("#details"));
  // It changes nothing on the map or in the list.
  assert.equal(await page.locator("#newspanel-list .news-row").count() > 0, true);
  await page.click(button);
  assert.ok(await page.isHidden("#newspanel-symbols"));
  assert.equal(await page.getAttribute(button, "aria-expanded"), "false");
});

test("h: the sinking marker still carries its own glyph, white on magenta", async () => {
  await goTo(9.45, 54.17, 7);
  const marker = (await page.evaluate(() => window.__maats.news.sinkings())).find((one) => one.ids.includes("n:fake-press:0000000000d2"));
  assert.ok(marker, "the Kiel Canal sinking is not drawn");
  const left = Math.round(marker.x) - 12, top = Math.round(marker.y) - 12;
  const png = await page.screenshot({ path: join(ARTIFACTS, FOLDER, "h-sinking.png"), clip: { x: left, y: top, width: 24, height: 24 } });
  const { data } = await pixelsOf(png);
  let white = 0, magenta = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i] > 225 && data[i + 1] > 225 && data[i + 2] > 225) white++;
    if (Math.abs(data[i] - SINKING[0]) + Math.abs(data[i + 1] - SINKING[1]) + Math.abs(data[i + 2] - SINKING[2]) < 40) magenta++;
  }
  assert.ok(white >= 10 && magenta >= 40, `the sinking marker: ${white} white and ${magenta} magenta pixels`);
});

test("i: what the glyphs cost in frames, with the fake ships and planes and a crowd of 200", async () => {
  await engineAsk("POST", "/api/test/news", { crowd: 200 });
  await until(async () => (await pins()).length >= 200, "the crowd of 200 did not reach the map", 12000);
  await layers(true, "ships", "planes");
  await page.waitForFunction(() => window.__maats.fleet.size().planes > 100, null, { timeout: 20000 });
  const lines = [];
  for (const [name, view] of [["world view", [...WORLD.center, WORLD.zoom]], ["zoom 4 over Europe", [10, 48, 4]]]) {
    await goTo(...view);
    await sleep(1200);
    const circles = (await spots()).length;
    const withNews = await frameTimes(page, 4);
    await layers(false, "news");
    await until(async () => (await spots()).length === 0, "the circles did not go");
    await sleep(500);
    const without = await frameTimes(page, 4);
    await layers(true, "news");
    await until(async () => (await spots()).length > 0, "the circles did not come back", 15000);
    const line = (f) => `median ${f.median.toFixed(1)} ms, 99th percentile ${f.p99.toFixed(1)} ms over ${f.frames} frames`;
    lines.push(`${name}: without the news ${line(without)}; with ${circles} circles and their glyphs ${line(withNews)}`);
    assert.ok(withNews.median <= without.median + 4,
      `${name}: the news costs frames: ${withNews.median.toFixed(1)} ms against ${without.median.toFixed(1)} ms`);
  }
  const size = await page.evaluate(() => window.__maats.fleet.size());
  console.log(`frames with ${size.ships} ships, ${size.planes} planes and ${(await pins()).length} news pins, 1366 by 768:\n  ${lines.join("\n  ")}`);
  // However often the news went off and on, the atlas was painted once.
  assert.equal(await page.evaluate(() => window.__maats.news.atlasDraws()), 1);
  await layers(false, "ships", "planes");
});

test("z: nothing left this PC and the page reported no errors", () => {
  nothingLeftThisPc();
  assert.deepEqual(errors, []);
});
