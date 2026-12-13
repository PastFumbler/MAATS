// The photo in the details panel: the real page in headless Edge against the
// real engine with the fake fleet AND the engine's own made-up photos
// (--source fake: docs/ARCHITECTURE.md, "Photos"). What the page shows here is
// what the engine really answered, and the pictures are the ones the engine
// draws itself (/api/photo-sample/...), so nothing ever leaves this PC.
//
// The only things staged inside this file, because the fake engine cannot do
// them (each is marked "staged" where it is used):
//
//   - HOLDING an answer or a picture back for a moment (it is then let
//     through to the engine unchanged), to see what the panel shows meanwhile;
//   - a refusal (status 500) and answers the engine never gives (no credit,
//     no page, a plain http picture): the window must not trust the engine
//     blindly;
//   - POST /api/open is noted and answered here and never reaches the engine,
//     which would otherwise open a tab in this PC's own browser.
//
//   cd window && npm run test:window
//
// Every step saves a screenshot to tests/artifacts/photos/.
// Every name, credit and address is made up.

import assert from "node:assert/strict";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  findLoneObject, freePort, launchBrowser, mapSettled, openPage, shot, sleep, slidesSettled, startTestEngine,
  stopEngine, TEST_HOME, whereOnScreen,
} from "./harness.mjs";

const FOLDER = "photos";
const VIEWPORT = { width: 1600, height: 900 };
const ZOOM = 11;

// ------------------------------------------------- what the fake engine answers

/**
 * The kind of made-up photo the engine gives an object: the last character of
 * its id as a hex digit, modulo 8 (FakePhotos in engine/photos.py).
 */
const variant = (id) => parseInt(id.at(-1), 16) % 8;
const LANDSCAPE = [0, 1, 2], LANDSCAPE_WITH_LICENCE = [0, 2], SMALL = [3], TALL = [4], WIDE = [5], NONE = [6], BROKEN = [7];
/** The made-up photographers, by variant modulo 4. */
const NAMES = ["Ada Example", "Bo Sample",
  "Cy Madeup of the Made-up Harbour and Airfield Photographers, Testville", "Di Placeholder"];
/** The made-up photo whose credit is as long as a real one gets: two lines, and a licence line beneath. */
const LONG_CREDIT = [2];
const creditOf = (id) => `Photo: ${NAMES[variant(id) % 4]} / Test photos`;
/** The made-up page of an object's photo. */
const pageOf = (id) => `https://photos.maats.invalid/photo/${id.replace(":", "-")}`;
const LICENCE_LINK = "https://licences.maats.invalid/by-sa/4.0/";
const SAMPLES = "/api/photo-sample/";

function gate() {
  let open;
  const waiting = new Promise((resolve) => { open = resolve; });
  return { waiting, open };
}

/** The few things staged here; everything else goes to the engine untouched. */
function makeStage() {
  const stage = {
    /** id -> an answer the engine never gives, or `{status: 500}` for a refusal. */
    instead: new Map(),
    /** id -> a gate the engine's answer waits behind. */
    held: new Map(),
    /** picture file name -> a gate the engine's picture waits behind. */
    heldPictures: new Map(),
    asked: { photo: [], pictures: [] },
    /** What the page asked the engine to open, and what the engine "answers". */
    opened: [],
    openStatus: 204,
  };
  stage.install = async (page) => {
    await page.route(/\/api\/photo\/[^/]+$/, async (route) => {
      const id = decodeURIComponent(route.request().url().split("/").pop());
      stage.asked.photo.push(id);
      await stage.held.get(id)?.waiting;
      const instead = stage.instead.get(id);
      // The page may have given the question up while it was held.
      try {
        if (!instead) await route.continue();
        else if (instead.status) await route.fulfill({ status: instead.status, json: { error: "staged refusal" } });
        else await route.fulfill({ json: instead });
      } catch { /* given up */ }
    });
    await page.route(/\/api\/photo-sample\//, async (route) => {
      const name = route.request().url().split("/").pop();
      stage.asked.pictures.push(name);
      await stage.heldPictures.get(name)?.waiting;
      try { await route.continue(); } catch { /* given up */ }
    });
    await page.route(/\/api\/open$/, async (route) => {
      stage.opened.push(route.request().postDataJSON());
      if (stage.openStatus === 204) await route.fulfill({ status: 204 });
      else await route.fulfill({ status: stage.openStatus, json: { error: "staged refusal" } });
    });
  };
  return stage;
}

/** An answer shaped like the engine's, for the staged ones the engine never gives. */
function shaped(more) {
  return {
    found: true, url: `${SAMPLES}landscape.svg`, width: 600, height: 400, credit: "Photo: Ada Example / Test photos",
    licence: null, licence_link: null, page: "https://photos.maats.invalid/photo/x", source: "Test photos", ...more,
  };
}

// ---------------------------------------------------------------- the tests

let port, engine, browser, page, context, external, errors, items, stage;
/** How far the first row of words stands below the top of the photo's place, with a photo on show. */
let wordsBelow;

const save = (name, locator) => shot(page, FOLDER, name, locator);
const text = (selector) => page.textContent(selector);
const state = () => page.getAttribute("#details-photo", "data-state");
const rectOf = (selector) => page.locator(selector).evaluate((node) => {
  const box = node.getBoundingClientRect();
  return { left: box.left, top: box.top, right: box.right, bottom: box.bottom, width: box.width, height: box.height };
});
const waitState = (wanted) => page.waitForFunction(
  (wanted) => document.getElementById("details-photo").dataset.state === wanted, wanted);
const drop = async () => (await rectOf("#details-fields")).top - (await rectOf("#details-photo-stage")).top;
const natural = () => page.locator("#details-photo-stage img").evaluate((img) => [img.naturalWidth, img.naturalHeight]);

/** Named objects of one kind whose made-up photo is of one of the wanted kinds, as the engine reported them. */
function some(kind, wanted, count = 1, skip = []) {
  const ids = [...items.values()]
    .filter((item) => item[1] === kind && item[9] !== null && wanted.includes(variant(item[0])) && !skip.includes(item[0]))
    .map((item) => item[0]);
  assert.ok(ids.length >= count, `the fake fleet has too few named objects with photo kind ${wanted}`);
  return ids.slice(0, count);
}

/** Tracks an object as a click on it would, and waits for its words. */
async function track(id) {
  await page.evaluate((id) => window.__maats.bus.emit("fleet:select", { id }), id);
  const name = items.get(id)[9];
  await page.waitForFunction((name) => document.getElementById("details-title").textContent === name
    && document.querySelectorAll("#details-fields dt").length > 0, name);
}

/** Closes the panel, so that the next object tracked is a new opening whatever was on show. */
async function letGo() {
  await page.evaluate(() => window.__maats.bus.emit("fleet:select", null));
  await page.waitForSelector("#details", { state: "hidden" });
}

/** Waits for something this file keeps count of, and gives up after ten seconds. */
async function until(happened, complaint) {
  const deadline = Date.now() + 10000;
  while (!happened()) {
    assert.ok(Date.now() < deadline, complaint);
    await sleep(50);
  }
}

/** The picture lies wholly inside its place (measured once the panel has stopped sliding in). */
async function pictureInsidePlace(what) {
  await slidesSettled(page);
  const place = await rectOf("#details-photo-stage");
  const image = await rectOf("#details-photo-stage img");
  assert.ok(image.top >= place.top - 0.5 && image.bottom <= place.bottom + 0.5 && image.left >= place.left - 0.5
    && image.right <= place.right + 0.5, `the ${what} picture sticks out of its place`);
  return { place, image };
}

/** True if a small square of the page around a point holds the white of the made-up pictures' frame line. */
function whiteAt(x, y) {
  return page.screenshot({ clip: { x: x - 3, y: y - 3, width: 6, height: 6 } }).then((png) => page.evaluate(async (base64) => {
    const image = new Image();
    image.src = `data:image/png;base64,${base64}`;
    await image.decode();
    const canvas = new OffscreenCanvas(image.width, image.height);
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    const data = context.getImageData(0, 0, image.width, image.height).data;
    for (let i = 0; i < data.length; i += 4) if (data[i] > 215 && data[i + 1] > 215 && data[i + 2] > 215) return true;
    return false;
  }, png.toString("base64")));
}

/** Nothing but the engine on this PC was asked for anything. */
function nothingLeftThisPc() {
  assert.deepEqual(external, [], "the page asked for something outside this machine");
}

/** Errors of the page, less the refusals these tests cause on purpose. */
function pageErrors() {
  return errors.filter((line) => !/\/api\/photo\/|photo-sample\/missing|\/api\/open|Failed to load resource/.test(line));
}

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  rmSync(join(TEST_HOME, "settings.json"), { force: true });
  port = await freePort();
  engine = await startTestEngine(port);
  browser = await launchBrowser();
  stage = makeStage();
  ({ page, context, external, errors, items } = await openPage(browser, port, VIEWPORT, stage.install));
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
});

test("a: hover asks for nothing; a click shows the words at once and the photo when it comes", async () => {
  await mapSettled(page);
  await page.keyboard.press("s");
  await page.waitForFunction(() => window.__maats.fleet.size().ships === 3000);
  const id = await findLoneObject(page, items, 0, ZOOM, (item) => LANDSCAPE_WITH_LICENCE.includes(variant(item[0])));
  await mapSettled(page);
  // Staged: the engine's answer is held back for a moment, then let through as it is.
  const held = gate();
  stage.held.set(id, held);

  // Pointing at a ship: its card shows, and no photo is asked for.
  const at = await whereOnScreen(page, items, id);
  await page.mouse.move(at.x - 30, at.y - 30);
  await page.mouse.move(at.x, at.y, { steps: 4 });
  await page.waitForSelector("#hover-card:not([hidden])");
  await sleep(800);
  assert.deepEqual(stage.asked.photo, [], "a photo was asked for on hover");

  // A click: the words are there while the photo is still being looked for.
  await page.mouse.click(at.x, at.y);
  await page.waitForFunction(() => document.querySelectorAll("#details-fields dt").length > 0);
  // (The docked panel slides in, ui/slide.ts: its places are measured where it rests.)
  await slidesSettled(page);
  await until(() => stage.asked.photo.length > 0, "the photo was never asked for");
  assert.deepEqual(stage.asked.photo, [id]);
  assert.equal(await state(), "looking");
  assert.equal((await text("#details-photo-stage")).trim(), "Looking for a photo");
  assert.ok(await page.locator("#details-fields dt").count() > 2, "the words waited for the photo");
  assert.ok((await text("#details-position")).includes("Latitude"));
  assert.equal(await page.locator("#details-photo img").count(), 0);
  // The photo's place is the first thing in the panel's body, and 3:2.
  const place = await rectOf("#details-photo-stage");
  assert.ok(Math.abs(place.width / place.height - 3 / 2) < 0.03, `the photo's place is ${place.width} x ${place.height}`);
  assert.ok(place.top < (await rectOf("#details-fields")).top);
  const before = await drop();
  await save("a-looking", page.locator("#details"));

  // The engine's answer comes: its picture, whole, with credit and licence beneath, and nothing has moved.
  held.open();
  await waitState("found");
  const picture = page.locator("#details-photo-stage img");
  assert.equal(await picture.getAttribute("src"), `${SAMPLES}landscape.svg`);
  assert.deepEqual(await natural(), [600, 400]);
  assert.equal(await picture.evaluate((img) => getComputedStyle(img).objectFit), "contain");
  assert.equal(await picture.getAttribute("alt"), `Photo of ${items.get(id)[9]}`);
  // The photo services may see that a page asked: no "no-referrer" here (unlike the cameras).
  assert.equal(await picture.getAttribute("referrerpolicy"), null);
  await pictureInsidePlace("landscape");
  // The picture itself is a plain link to the photo's page.
  const link = page.locator("#details-photo-stage a");
  assert.equal(await link.getAttribute("href"), pageOf(id));
  assert.equal(await link.getAttribute("target"), "_blank");
  assert.equal(await link.getAttribute("rel"), "noopener");
  assert.match(await link.getAttribute("title"), /photos\.maats\.invalid in your browser/);
  assert.equal(await page.getAttribute("#details-photo", "data-source"), "Test photos");
  // The credit in words, itself a link to the same page; the licence beneath, leading to where it is written out.
  const credit = page.locator("#details-photo-credit a.photo-credit");
  assert.equal(await credit.textContent(), creditOf(id));
  assert.equal(await credit.getAttribute("href"), pageOf(id));
  assert.equal(await credit.getAttribute("target"), "_blank");
  assert.ok(await credit.isVisible());
  assert.match(await text("#details-photo-credit"), /Licence\s*CC BY-SA 4\.0/);
  const licence = page.locator("#details-photo-credit .photo-licence a");
  assert.equal(await licence.textContent(), "CC BY-SA 4.0");
  assert.equal(await licence.getAttribute("href"), LICENCE_LINK);
  assert.equal(await licence.getAttribute("target"), "_blank");
  wordsBelow = await drop();
  assert.ok(Math.abs(wordsBelow - before) < 0.5, `the panel jumped by ${wordsBelow - before} px when the photo came`);
  assert.deepEqual(await rectOf("#details-photo-stage"), place);
  await save("a-found", page.locator("#details"));
  await save("a-found-full-window");

  // The words are read again every few seconds; the photo is asked for once.
  await sleep(7000);
  assert.deepEqual(stage.asked.photo, [id]);
  assert.deepEqual(stage.asked.pictures, ["landscape.svg"]);
  assert.equal(await state(), "found");
  nothingLeftThisPc();
});

// Before the tests of the pictures' shapes: the picture held back here must be one
// this page has not loaded yet (a browser shows a picture it already has without asking).
test("e: choosing another object while a photo is on its way never shows the wrong photo", async () => {
  await letGo();
  const [slowAnswer, quick] = some(0, LANDSCAPE, 2), [slowPicture] = some(0, TALL);
  // 1. Staged: the engine's answer for the first ship is still held back when the second is chosen.
  const answer = gate();
  stage.held.set(slowAnswer, answer);
  stage.asked.photo.length = 0;
  stage.asked.pictures.length = 0;
  await track(slowAnswer);
  await until(() => stage.asked.photo.includes(slowAnswer), "the photo was never asked for");
  await track(quick);
  await waitState("found");
  assert.equal(await page.getAttribute("#details-photo-stage a", "href"), pageOf(quick));
  answer.open();
  await sleep(800);
  assert.equal(await page.getAttribute("#details-photo-stage a", "href"), pageOf(quick));
  assert.equal(await page.getAttribute("#details-photo-credit a", "href"), pageOf(quick));
  assert.equal(await text("#details-photo-credit a.photo-credit"), creditOf(quick));

  // 2. Staged: the first ship's picture file is still held back when the second is chosen.
  const picture = gate();
  stage.heldPictures.set("tall.svg", picture);
  await track(slowPicture);
  await until(() => stage.asked.pictures.includes("tall.svg"), "the picture was never asked for");
  assert.equal(await state(), "looking");
  assert.equal(await page.locator("#details-photo img").count(), 0, "the photo of the ship before is still on show");
  await track(quick);
  await waitState("found");
  picture.open();
  await sleep(800);
  assert.equal(await page.getAttribute("#details-photo-stage img", "src"), `${SAMPLES}landscape.svg`);
  assert.deepEqual(await natural(), [600, 400]);
  assert.equal(await page.getAttribute("#details-photo-stage a", "href"), pageOf(quick));
  assert.equal(await text("#details-photo-credit a.photo-credit"), creditOf(quick));
  assert.equal(await page.locator("#details-photo img").count(), 1);
  stage.heldPictures.delete("tall.svg");
  await save("e-right-photo", page.locator("#details"));

  // Each opening asks once; closing takes the picture off the page.
  assert.deepEqual(stage.asked.photo, [slowAnswer, quick, slowPicture, quick]);
  await page.keyboard.press("Escape");
  await page.waitForSelector("#details", { state: "hidden" });
  assert.equal(await page.locator("#details-photo img, #details-photo a").count(), 0);
  await sleep(3500);
  assert.equal(stage.asked.photo.length, 4, "a photo was asked for with the panel closed");
  nothingLeftThisPc();
});

test("b: a picture of any shape is shown whole; a small one is not blown up", async () => {
  await letGo();
  const [tall] = some(0, TALL), [wide] = some(0, WIDE), [small] = some(0, SMALL);
  for (const [id, name, size] of [[tall, "tall", [400, 600]], [wide, "wide", [900, 300]]]) {
    await track(id);
    await waitState("found");
    assert.equal(await page.getAttribute("#details-photo-stage img", "src"), `${SAMPLES}${name}.svg`);
    const { place } = await pictureInsidePlace(name);
    assert.ok(Math.abs(place.width / place.height - 3 / 2) < 0.03);
    assert.deepEqual(await natural(), size);
    assert.equal(await page.locator("#details-photo-stage img").evaluate((img) => getComputedStyle(img).objectFit), "contain");
    // The engine draws a white line right at the picture's edge. It shows at both of
    // the place's edges that the picture reaches: nothing is cut off.
    const [dx, dy] = name === "tall" ? [0, 1] : [1, 0];
    const centre = { x: place.left + place.width / 2, y: place.top + place.height / 2 };
    for (const side of [-1, 1]) {
      const white = await whiteAt(centre.x + side * dx * (place.width / 2 - 4), centre.y + side * dy * (place.height / 2 - 4));
      assert.ok(white, `an edge of the ${name} picture is not in its place`);
    }
    assert.ok(Math.abs(await drop() - wordsBelow) < 0.5, "the panel is laid out differently for this picture");
    if (name === "tall") {
      // The tall one is in the public domain: a licence without a page of its own is plain words.
      assert.match(await text("#details-photo-credit"), /Licence\s*Public domain/);
      assert.equal(await page.locator("#details-photo-credit .photo-licence a").count(), 0);
    }
    await save(`b-${name}-whole`, page.locator("#details"));
  }

  // A thumbnail-sized picture, which the engine names without a size (as Airport-Data's come).
  await track(small);
  await waitState("found");
  assert.equal(await page.getAttribute("#details-photo-stage img", "src"), `${SAMPLES}small.svg`);
  const { place, image } = await pictureInsidePlace("small");
  assert.deepEqual([Math.round(image.width), Math.round(image.height)], [150, 100], "the small picture was enlarged");
  assert.ok(Math.abs((image.left + image.right) / 2 - (place.left + place.right) / 2) < 1, "the small picture is not in the middle");
  assert.ok(Math.abs(await drop() - wordsBelow) < 0.5);
  await save("b-small-own-size", page.locator("#details"));
  nothingLeftThisPc();
});

test("c: no photo found is a quiet small line in the same place", async () => {
  await letGo();
  const [none] = some(0, NONE), [unusable] = some(0, LANDSCAPE);
  await track(none);
  await waitState("none");
  assert.equal((await text("#details-photo-stage")).trim(), "No photo found");
  assert.equal(await page.locator("#details-photo img, #details-photo a").count(), 0);
  assert.equal(await page.getAttribute("#details-photo-stage use", "href"), "#i-ship");
  const sizes = await page.evaluate(() => [
    parseFloat(getComputedStyle(document.querySelector("#details-photo .photo-blank p")).fontSize),
    parseFloat(getComputedStyle(document.getElementById("details-fields")).fontSize)]);
  assert.ok(sizes[0] < sizes[1], "the line is not small");
  assert.ok(Math.abs(await drop() - wordsBelow) < 0.5, "the panel is laid out differently without a photo");
  await save("c-none-found", page.locator("#details"));

  // Staged: answers the engine never gives. One the terms would not let us show (no page
  // to link to, no credit, a plain http picture, a page that is no page) counts as none.
  for (const bad of [shaped({ page: null }), shaped({ url: "http://pictures.maats-test.invalid/x.jpg" }),
    shaped({ credit: "" }), shaped({ page: "javascript:alert(1)" })]) {
    await letGo();
    stage.instead.set(unusable, bad);
    await track(unusable);
    await waitState("none");
    assert.equal(await page.locator("#details-photo img, #details-photo a").count(), 0);
  }
  stage.instead.delete(unusable);
  nothingLeftThisPc();
});

test("h: a long credit of two lines and its licence line do not move the words below", async () => {
  await letGo();
  const [long] = some(0, LONG_CREDIT);
  // Staged: the engine's answer is held back for a moment, then let through as it is.
  const held = gate();
  stage.held.set(long, held);
  await track(long);
  await until(() => stage.asked.photo.includes(long), "the photo was never asked for");
  assert.equal(await state(), "looking");
  const before = await drop();
  assert.ok(Math.abs(before - wordsBelow) < 0.5);
  held.open();
  await waitState("found");
  stage.held.delete(long);
  const credit = page.locator("#details-photo-credit a.photo-credit");
  assert.equal(await credit.textContent(), creditOf(long));
  const lines = (selector) => page.locator(selector).evaluate((node) =>
    Math.round(node.getBoundingClientRect().height / parseFloat(getComputedStyle(node).lineHeight)));
  assert.equal(await lines("#details-photo-credit a.photo-credit"), 2, "the long credit does not take two lines");
  assert.match(await text("#details-photo-credit"), /Licence\s*CC BY-SA 4\.0/);
  // The whole credit and the licence are on show, inside the room kept for them.
  const room = await rectOf("#details-photo-credit");
  const licence = await rectOf("#details-photo-credit .photo-licence");
  assert.ok(licence.bottom <= room.bottom + 0.5 && room.bottom <= (await rectOf("#details-fields")).top + 0.5);
  assert.ok(Math.abs(await drop() - before) < 0.5, `the panel jumped by ${await drop() - before} px for a long credit`);
  // The credit is not the small print it was: at least 85% of the size of the words below.
  const sizes = await page.evaluate(() => [
    parseFloat(getComputedStyle(document.querySelector("#details-photo-credit a.photo-credit")).fontSize),
    parseFloat(getComputedStyle(document.documentElement).fontSize)]);
  assert.ok(sizes[0] >= sizes[1] * 0.85 - 0.01, `the credit is ${sizes[0]} px of ${sizes[1]}`);
  await save("h-long-credit", page.locator("#details"));

  // Staged: the longest credit and licence the real look-up can hand out (60 and 40 characters of name).
  await letGo();
  const [other] = some(0, LANDSCAPE, 1, [long]);
  stage.instead.set(other, shaped({
    credit: "Photo: Made-up Army Training Support Activity by Sample Della Testa… / Wikimedia Commons",
    licence: "Creative Commons Attribution-Share Alik…", source: "Wikimedia Commons" }));
  await track(other);
  await waitState("found");
  assert.ok(Math.abs(await drop() - before) < 0.5, `the panel jumped by ${await drop() - before} px for the longest credit`);
  await save("h-longest-credit", page.locator("#details"));
  stage.instead.delete(other);
  nothingLeftThisPc();
});

test("d: a picture that does not load, and a look-up that fails, say so quietly; the words stay", async () => {
  await letGo();
  const [broken] = some(0, BROKEN), [refused] = some(0, LANDSCAPE);
  // The engine names a picture for this one that it does not serve.
  await track(broken);
  await waitState("failed");
  assert.equal((await text("#details-photo-stage")).trim(), "The photo did not load");
  assert.equal(await page.locator("#details-photo img").count(), 0);
  assert.ok(stage.asked.pictures.includes("missing.svg"));
  // The credit stays, and still leads to the photo's page.
  assert.equal(await page.getAttribute("#details-photo-credit a", "href"), pageOf(broken));
  assert.equal(await text("#details-photo-credit a.photo-credit"), creditOf(broken));
  assert.ok(await page.locator("#details-fields dt").count() > 2);
  assert.ok(await page.isHidden("#details-notice"), "a photo that failed was shown as a fault of the panel");
  assert.ok(Math.abs(await drop() - wordsBelow) < 0.5);
  await save("d-picture-did-not-load", page.locator("#details"));

  // Staged: the route refuses, which the engine never does.
  stage.instead.set(refused, { status: 500 });
  await track(refused);
  await waitState("failed");
  assert.equal((await text("#details-photo-stage")).trim(), "The photo could not be looked up");
  assert.equal(await page.locator("#details-photo a").count(), 0);
  assert.ok(await page.locator("#details-fields dt").count() > 2);
  assert.ok(await page.isHidden("#details-notice"));
  await save("d-look-up-failed", page.locator("#details"));
  stage.instead.delete(refused);
  nothingLeftThisPc();
});

test("g: a click on the picture or the credit asks the engine to open the photo's page", async () => {
  await letGo();
  const [id] = some(0, LANDSCAPE);
  // Should the page ever open an address by itself, it is noted here instead of opened.
  await page.evaluate(() => {
    window.__openedByPage = [];
    window.open = (...what) => { window.__openedByPage.push(what); return null; };
  });
  await track(id);
  await waitState("found");
  stage.opened.length = 0;

  // Staged: POST /api/open is answered here, so that no browser tab opens on this PC.
  // Only the object's id is sent: the engine opens the page it holds itself.
  await page.click("#details-photo-stage a");
  await until(() => stage.opened.length === 1, "the engine was not asked to open the page");
  await page.click("#details-photo-credit a.photo-credit");
  await until(() => stage.opened.length === 2, "the engine was not asked to open the page");
  assert.deepEqual(stage.opened, [{ photo: id }, { photo: id }]);
  await sleep(300);
  assert.equal(context.pages().length, 1, "the link opened inside the page as well");
  assert.deepEqual(await page.evaluate(() => window.__openedByPage), []);
  assert.equal(await state(), "found");

  // Staged: the engine refuses (it no longer holds the page). The link then opens as a plain link would.
  stage.openStatus = 404;
  await page.click("#details-photo-stage a");
  await page.waitForFunction(() => window.__openedByPage.length === 1);
  assert.deepEqual(await page.evaluate(() => window.__openedByPage[0]), [pageOf(id), "_blank", "noopener"]);
  stage.openStatus = 204;
  await letGo();
  nothingLeftThisPc();
});

test("f: planes too; and the panel keeps its shape in a small window", async () => {
  await page.keyboard.press("s");
  await page.keyboard.press("p");
  await page.waitForFunction(() => window.__maats.fleet.size().planes === 1500);
  const [withPhoto] = some(1, LANDSCAPE_WITH_LICENCE), [without] = some(1, NONE);
  stage.asked.photo.length = 0;
  await track(withPhoto);
  await waitState("found");
  assert.equal(await page.getAttribute("#details-photo-stage img", "alt"), `Photo of ${items.get(withPhoto)[9]}`);
  assert.equal(await page.getAttribute("#details-icon", "href"), "#i-plane");
  assert.equal(await page.getAttribute("#details-photo-stage a", "href"), pageOf(withPhoto));
  assert.equal(await text("#details-photo-credit a.photo-credit"), creditOf(withPhoto));
  assert.equal(await page.getAttribute("#details-photo-credit .photo-licence a", "href"), LICENCE_LINK);
  assert.ok(Math.abs(await drop() - wordsBelow) < 0.5);
  await save("f-plane-found", page.locator("#details"));

  await track(without);
  await waitState("none");
  assert.equal(await page.getAttribute("#details-photo-stage use", "href"), "#i-plane");
  await save("f-plane-none", page.locator("#details"));
  assert.deepEqual(stage.asked.photo, [withPhoto, without]);

  // The whole window, small: the photo does not push the panel out of shape.
  await page.setViewportSize({ width: 1000, height: 560 });
  await track(withPhoto);
  await waitState("found");
  const panel = await rectOf("#details");
  const place = await rectOf("#details-photo-stage");
  assert.ok(place.left >= panel.left && place.right <= panel.right && panel.bottom <= 560 + 0.5);
  assert.ok(await page.isVisible("#details-stop"));
  await save("f-small-window");
  await page.setViewportSize(VIEWPORT);

  await letGo();
  await page.keyboard.press("p");
  await page.waitForFunction(() => window.__maats.fleet.size().planes === 0);
  nothingLeftThisPc();
  assert.deepEqual(pageErrors(), []);
});
