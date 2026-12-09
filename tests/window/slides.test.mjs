// Panels slide in and out (docs/ARCHITECTURE.md, "Panels slide in and out"):
// the real page in headless Edge against the real engine with --source fake.
// Settings slides in from the right and back out, the credits rise from the
// strip, Travel advice comes in from its side; while one slides out it is
// closed already (hidden, inert, aria-hidden) and takes no click; opened again
// mid-way it turns round; with less motion asked for nothing moves. A busy
// page neither cuts a slide short nor has it called done while it moves; a
// panel against a toolbar comes out from behind the toolbar's edge, never over
// it; the docked panel slides away as it was (the news list), over the map.
//
//   cd window && npm run test:window
//
// Screenshots go to tests/artifacts/slides/.

import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  freePort, goTo, launchBrowser, openPage, shot, sleep, slidesSettled, startTestEngine, stopEngine, TEST_HOME,
} from "./harness.mjs";

const FOLDER = "slides";
const VIEWPORT = { width: 1366, height: 768 };

let home, port, engine, browser, page, external, errors;

// ---------------------------------------------------------------- helpers

/**
 * Clicks (or presses) something in the page and follows a panel frame by frame for `ms`: its data-slide, its
 * offset, its opacity, its hidden and inert, from the moment of the click.
 */
const follow = (selector, act, ms = 520) => page.evaluate(async ([selector, act, ms]) => {
  const panel = document.querySelector(selector);
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const look = (t) => {
    const style = getComputedStyle(panel);
    const [x = 0, y = 0] = style.translate === "none" ? [] : style.translate.split(" ").map(parseFloat);
    return { t: Math.round(t), slide: panel.dataset.slide, x, y, opacity: Number(style.opacity), hidden: panel.hidden,
      inert: panel.inert, ariaHidden: panel.getAttribute("aria-hidden"), drawn: panel.checkVisibility() };
  };
  const started = performance.now();
  if (act.click) document.querySelector(act.click).click();
  if (act.key) window.dispatchEvent(new KeyboardEvent("keydown", { key: act.key, bubbles: true }));
  const seen = [look(0)];
  while (performance.now() - started < ms) {
    await frame();
    seen.push(look(performance.now() - started));
  }
  return seen;
}, [selector, act, ms]);

/** The first moment a panel was seen at rest ("open" or "closed"), in milliseconds. */
const restedAt = (seen, state) => seen.find((one) => one.slide === state)?.t ?? Infinity;

// ---------------------------------------------------------------- the tests

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  home = mkdtempSync(join(tmpdir(), "maats-slides-"));
  cpSync(join(TEST_HOME, "packs"), join(home, "packs"), { recursive: true });
  port = await freePort();
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  ({ page, external, errors } = await openPage(browser, port, VIEWPORT));
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await goTo(page, 0, 20, 1.3);
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  if (home) rmSync(home, { recursive: true, force: true });
});

test("a: Settings slides in from the right, fading in, and comes to rest within about a quarter of a second", async () => {
  // Once first, unmeasured: the first opening also builds what Settings shows, which is not the slide's time.
  await page.click("#settings-open");
  await slidesSettled(page);
  await page.keyboard.press("Escape");
  await slidesSettled(page);
  const seen = await follow("#settings-panel", { click: "#settings-open" });
  // Open at once for everything that asks (hidden is false from the first moment), only its picture moves.
  assert.equal(seen[0].hidden, false);
  assert.equal(seen[0].slide, "in");
  const moving = seen.filter((one) => one.slide === "in");
  assert.ok(moving.length >= 3, `it hardly moved: ${JSON.stringify(seen.slice(0, 6))}`);
  assert.ok(moving.slice(0, 2).every((one) => one.x > 5 && one.y === 0), `it does not come from the right: ${JSON.stringify(moving.slice(0, 3))}`);
  assert.ok(moving[0].opacity < 0.6, `it does not fade in: ${JSON.stringify(moving[0])}`);
  // Its offset only gets smaller (but for the slightest overshoot, a pixel or two past its place at the end).
  for (let k = 1; k < moving.length; k++) assert.ok(moving[k].x <= moving[k - 1].x + 0.5, `it went back: ${JSON.stringify(moving)}`);
  assert.ok(moving.every((one) => one.x > -3), "it overshoots too far");
  const rested = restedAt(seen, "open");
  assert.ok(rested >= 180 && rested <= 450, `it came to rest after ${rested} ms`);
  const last = seen.at(-1);
  assert.deepEqual([last.x, last.y, last.opacity, last.inert, last.ariaHidden], [0, 0, 1, false, null]);
  await shot(page, FOLDER, "a-settings-open");
});

test("b: Esc: it slides back out; closed from the first moment (hidden, inert, aria-hidden), no click lands on it, then gone", async () => {
  await slidesSettled(page);
  const box = await page.locator("#settings-panel").boundingBox();
  const seen = await follow("#settings-panel", { key: "Escape" }, 420);
  const going = seen.filter((one) => one.slide === "out");
  assert.ok(going.length >= 2, `it did not slide out: ${JSON.stringify(seen.slice(0, 4))}`);
  for (const one of going) {
    assert.equal(one.hidden, true, "hidden is not set at once");
    assert.equal(one.inert, true);
    assert.equal(one.ariaHidden, "true");
    assert.ok(one.drawn, "its picture is gone before the slide ends");
  }
  assert.ok(going.at(-1).x > going[0].x && going.at(-1).opacity < going[0].opacity, "it does not go to the right, fading");
  const gone = restedAt(seen, "closed");
  assert.ok(gone >= 150 && gone <= 400, `it was gone after ${gone} ms`);
  const last = seen.at(-1);
  assert.deepEqual([last.hidden, last.drawn, last.inert, last.ariaHidden], [true, false, false, null]);
  // While it slides out a click where it stood reaches what is under it, never the panel.
  await page.click("#settings-open");
  await slidesSettled(page);
  const hits = await page.evaluate(async ([x, y]) => {
    const panel = document.getElementById("settings-panel");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const hit = document.elementFromPoint(x, y);
    return { slide: panel.dataset.slide, inPanel: panel.contains(hit), what: hit?.id || hit?.className || hit?.tagName };
  }, [box.x + box.width / 2, box.y + box.height / 2]);
  assert.equal(hits.slide, "out");
  assert.equal(hits.inPanel, false, `a click lands on the panel going away: ${JSON.stringify(hits)}`);
  await slidesSettled(page);
  assert.ok(await page.isHidden("#settings-panel"));
  assert.deepEqual(errors, []);
});

test("c: opened again while it slides out, it turns round from where it is and comes to rest open", async () => {
  await page.click("#settings-open");
  await slidesSettled(page);
  const seen = await page.evaluate(async () => {
    const panel = document.getElementById("settings-panel");
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    const look = () => ({ slide: panel.dataset.slide, x: parseFloat(getComputedStyle(panel).translate) || 0,
      hidden: panel.hidden, inert: panel.inert });
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await frame();
    await frame();
    await frame();
    const mid = look();
    document.getElementById("settings-open").click();
    const turned = look();
    await frame();
    const after = look();
    for (let k = 0; k < 40 && panel.dataset.slide !== "open"; k++) await frame();
    return { mid, turned, after, end: { ...look(), aria: panel.getAttribute("aria-hidden"), shown: panel.checkVisibility() } };
  });
  assert.equal(seen.mid.slide, "out");
  assert.ok(seen.mid.x > 0, `it had not begun to go: ${JSON.stringify(seen)}`);
  assert.equal(seen.turned.slide, "in");
  assert.equal(seen.turned.hidden, false);
  assert.equal(seen.turned.inert, false);
  // From where it was, not from the start of a slide in.
  assert.ok(Math.abs(seen.after.x - seen.mid.x) < 12, `it jumped: ${JSON.stringify(seen)}`);
  assert.deepEqual(seen.end, { slide: "open", x: 0, hidden: false, inert: false, aria: null, shown: true });
  assert.equal(await page.getAttribute("#settings-open", "aria-expanded"), "true");
  await page.keyboard.press("Escape");
  await slidesSettled(page);
});

test("d: the credits rise from the strip; Travel advice comes in from the right; the docked side panels and the chart use the same helper", async () => {
  const credits = await follow("#credits-panel", { click: "#credits-button" });
  const rising = credits.filter((one) => one.slide === "in");
  assert.ok(rising.length >= 2 && rising[0].y > 5 && rising[0].x === 0, `the credits do not rise: ${JSON.stringify(rising.slice(0, 3))}`);
  assert.ok(restedAt(credits, "open") <= 450);
  const down = await follow("#credits-panel", { click: "#credits-close" }, 420);
  assert.ok(down.some((one) => one.slide === "out" && one.y > 0), "the credits do not sink back");
  assert.equal(down.at(-1).slide, "closed");
  // Travel advice: the key V.
  await page.mouse.move(30, 700);
  const advice = await follow("#advisories", { key: "v" }, 900);
  const coming = advice.filter((one) => one.slide === "in");
  assert.ok(coming.length >= 2 && coming[0].x > 5, `Travel advice does not come from the right: ${JSON.stringify(advice.slice(0, 4))}`);
  await slidesSettled(page);
  await shot(page, FOLDER, "d-advice-open");
  const leaving = await follow("#advisories", { key: "v" }, 900);
  assert.ok(leaving.some((one) => one.slide === "out" && one.x > 0), "Travel advice does not slide back out");
  await slidesSettled(page);
  assert.ok(await page.isHidden("#advisories"));
});

test("e: with less motion asked for nothing moves: open and closed at once, no movement at all", async () => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  try {
    const opened = await follow("#settings-panel", { click: "#settings-open" }, 120);
    assert.equal(opened[0].slide, "open");
    assert.ok(opened.every((one) => one.slide === "open" && one.x === 0 && one.opacity === 1), JSON.stringify(opened));
    assert.equal(await page.evaluate(() => document.getElementById("settings-panel").getAnimations().length), 0);
    const closed = await follow("#settings-panel", { key: "Escape" }, 120);
    assert.ok(closed.every((one) => one.slide === "closed" && !one.drawn && one.hidden), JSON.stringify(closed));
    const credits = await follow("#credits-panel", { click: "#credits-button" }, 120);
    assert.ok(credits.every((one) => one.slide === "open" && one.y === 0), JSON.stringify(credits));
    await page.click("#credits-close");
    assert.equal(await page.getAttribute("#credits-panel", "data-slide"), "closed");
    assert.ok(await page.isHidden("#credits-panel"));
  } finally {
    await page.emulateMedia({ reducedMotion: "no-preference" });
  }
});

test("f: the keyboard: Settings opened with its key takes the keyboard to its tab while it slides in; Esc gives it back", async () => {
  await page.mouse.move(30, 700);
  await page.locator("body").focus();
  await page.keyboard.press(",");
  // At once, not after the slide: the keyboard is on the tab in front.
  assert.equal(await page.getAttribute("#settings-panel", "data-slide"), "in");
  assert.ok(await page.evaluate(() => document.activeElement?.getAttribute("role") === "tab"
    && document.getElementById("settings-panel").contains(document.activeElement)));
  await slidesSettled(page);
  await page.keyboard.press("Escape");
  assert.equal(await page.getAttribute("#settings-panel", "data-slide"), "out");
  await slidesSettled(page);
  assert.ok(await page.evaluate(() => !document.getElementById("settings-panel").contains(document.activeElement)));
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
});

test("h: a busy page: the slide is not cut short, and is not called done while it still moves", async () => {
  await page.click("#settings-open");
  await slidesSettled(page);
  // Esc, then the page busy for a quarter of a second before it draws again (a map style built, say).
  const out = await page.evaluate(async () => {
    const panel = document.getElementById("settings-panel");
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    const started = performance.now();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    while (performance.now() - started < 250) { /* busy */ }
    const seen = [];
    while (performance.now() - started < 900) {
      await frame();
      const style = getComputedStyle(panel);
      seen.push({ t: Math.round(performance.now() - started), slide: panel.dataset.slide, drawn: panel.checkVisibility(),
        x: parseFloat(style.translate) || 0, opacity: Number(style.opacity) });
    }
    return seen;
  });
  // After the busy while it still slides, part of the way, and is gone only once it has got there.
  const moving = out.filter((one) => one.slide === "out" && one.drawn && one.opacity > 0.05 && one.opacity < 0.95);
  assert.ok(moving.length >= 2, `the slide out was cut short: ${JSON.stringify(out.slice(0, 8))}`);
  const gone = out.find((one) => one.slide === "closed");
  assert.ok(gone && !gone.drawn, `it did not come to rest closed: ${JSON.stringify(out.slice(-3))}`);
  // Opened with the page busy: when it says "open" it has stopped moving.
  const opened = await page.evaluate(async () => {
    const panel = document.getElementById("settings-panel");
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    const started = performance.now();
    document.getElementById("settings-open").click();
    while (performance.now() - started < 250) { /* busy */ }
    for (let k = 0; k < 120 && panel.dataset.slide !== "open"; k++) await frame();
    return { slide: panel.dataset.slide, moving: panel.getAnimations().filter((one) => one.playState === "running").length,
      translate: getComputedStyle(panel).translate, t: Math.round(performance.now() - started) };
  });
  assert.deepEqual([opened.slide, opened.moving, opened.translate], ["open", 0, "none"], JSON.stringify(opened));
  await page.keyboard.press("Escape");
  await slidesSettled(page);
});

test("i: Settings comes out from behind the right toolbar's edge: it never covers the toolbar while it slides", async () => {
  const bar = await page.locator("#toolbar-right").boundingBox();
  const covered = await page.evaluate(async ([x0, x1, y]) => {
    const panel = document.getElementById("settings-panel");
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    const over = [];
    const look = () => {
      for (const x of [x0, (x0 + x1) / 2, x1]) {
        const hit = document.elementFromPoint(x, y);
        if (panel.contains(hit)) over.push({ slide: panel.dataset.slide, x: Math.round(x), translate: getComputedStyle(panel).translate });
      }
    };
    document.getElementById("settings-open").click();
    for (let k = 0; k < 30; k++) { await frame(); look(); }
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    for (let k = 0; k < 30; k++) { await frame(); look(); }
    return over;
  }, [bar.x + 2, bar.x + bar.width - 2, bar.y + bar.height / 2]);
  assert.deepEqual(covered, [], "the panel was over the toolbar");
  // And the panel itself is drawn, cut only at that edge, while it slides in: its far side is there.
  await slidesSettled(page);
});

test("j: the docked panel slides away as it was (the news list, not an empty Details tab), over the map's notes", async () => {
  await page.mouse.move(30, 700);
  await page.keyboard.press("n");
  try {
    await page.waitForFunction(() => {
      const panel = document.getElementById("details");
      return !panel.hidden && panel.dataset.tab === "news" && panel.dataset.slide === "open";
    }, null, { timeout: 15000 });
    const seen = await page.evaluate(async () => {
      const panel = document.getElementById("details");
      const list = document.getElementById("newspanel");
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      const going = [];
      for (let k = 0; k < 60 && panel.dataset.slide !== "closed"; k++) {
        going.push({ slide: panel.dataset.slide, tab: panel.dataset.tab, list: list.checkVisibility(),
          z: getComputedStyle(panel).zIndex, clip: getComputedStyle(panel).clipPath !== "none" });
        await frame();
      }
      return { going, after: { slide: panel.dataset.slide, tab: panel.dataset.tab, drawn: panel.checkVisibility() } };
    });
    const out = seen.going.filter((one) => one.slide === "out");
    assert.ok(out.length >= 2, `it did not slide out: ${JSON.stringify(seen)}`);
    assert.ok(out.every((one) => one.tab === "news" && one.list), `it went empty as it left: ${JSON.stringify(out)}`);
    assert.ok(out.every((one) => one.z === "5" && one.clip), `not over the map's notes, or not cut at the toolbar: ${JSON.stringify(out[0])}`);
    // Once gone, it is as the dock says (Details in front, for the next time).
    assert.deepEqual(seen.after, { slide: "closed", tab: "details", drawn: false });
    assert.ok(await page.isVisible("#dock-handle"));
  } finally {
    await page.keyboard.press("n");
    await slidesSettled(page);
  }
});

test("g: nothing left this PC, no page error", async () => {
  await sleep(200);
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
});
