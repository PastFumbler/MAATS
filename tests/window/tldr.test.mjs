// TL;DR in a news item (docs/ARCHITECTURE.md, "TL;DR in a news item"): the real page in headless Edge against
// the real engine with --source fake, whose made-up notices b1 (its text held), b3 (its made-up page) and d5
// (a page the made-up site's robots.txt keeps apps from) may get one, and a small fake Ollama on a free port
// (tests/window/fakeollama.mjs) in place of the local AI. No test here asks a real Ollama or any site.
//
//   A  the AI's summary, with who wrote it        B  shown as text, never as markup
//   C  a page read, then kept                     D  the opening lines when there is no AI; nothing to add
//   D2 Ollama starting later                      E  a page that may not be read: the Open button stays
//   F  a press story: no TL;DR, nothing asked     G  closing the item cancels; G2 the slow-AI words
//   H  nothing under the pointer moves            H2 not held over text; switching it off hides it
//   I  it fits at 1000x560 and 1366x768
//   J  the keyboard goes past it                  K  Settings, News: the switches and the model
//   L  Settings names the sources
//
// No test here clicks Open or any outside link: on the real engine POST /api/open calls the PC's own browser.
// A data folder of its own (a COPY of the test map pack, deleted afterwards). Pictures go to tests/artifacts/tldr/.

import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { startFakeOllama } from "./fakeollama.mjs";
import {
  freePort, launchBrowser, openPage, shot, sleep, slidesSettled, startTestEngine, stopEngine, TEST_HOME,
} from "./harness.mjs";

const FOLDER = "tldr";
const VIEWPORT = { width: 1366, height: 768 };
const SMALL = { width: 1000, height: 560 };
const NEWS = '#toolbar-left [data-layer="news"]';
const B1 = "n:fake-alerts:0000000000b1";
const B3 = "n:fake-alerts:0000000000b3";
const D5 = "n:fake-alerts:0000000000d5";
const A1 = "n:fake-press:0000000000a1";

const WRITING = "Writing a TL;DR...";
const SLOW = "The local AI can take up to a minute on some PCs.";
const READING = "Reading the notice's page...";
const AI_LABEL = (model) => `Summary written on this PC by ${model} (local AI). It may contain mistakes.`;
const PAGE_LABEL = "Opening lines of the notice from Test alerts.";
const NO_OLLAMA = "No local AI (Ollama) is running on this PC.";
const ROBOTS = "This site asks apps not to read this page, so there is no TL;DR.";
const PRESS_NOTE = "The article opens in your browser. Planeteer - MAATS shows only the headline.";
const SHORT_ANSWER = "Made-up summary one. <b>Made-up</b> sentence two & three.";
const LONG_ANSWER = "Made-up long summary one tells of twenty test containers drifting west of a made-up cape "
  + "in the made-up sea of Testland. Made-up sentence two says that ships in the area are asked to keep a sharp "
  + "lookout and to report every sighting at once to the made-up coast station. Made-up sentence three adds that "
  + "the containers may drift for days and that the notice will be updated.";

let port, home, engine, browser, page, external, errors, ollama;
/** Every request the page made to a TL;DR route: [method, path]. */
const tldrRequests = [];
/** Every TL;DR reply the page got: [path, status, Cache-Control]. */
const tldrReplies = [];

async function prepare(p) {
  await p.addInitScript(() => {
    // Every text the TL;DR block showed, in order (a working text may last only a moment).
    window.__tldrSeen = [];
    const watch = () => {
      const node = document.getElementById("newsitem-tldr-text");
      if (!node) return;
      new MutationObserver(() => window.__tldrSeen.push(node.textContent)).observe(node,
        { childList: true, characterData: true, subtree: true });
    };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", watch);
    else watch();
  });
  const tldrPath = (url) => {
    const path = new URL(url).pathname;
    return /\/tldr(\/|$)/.test(path) ? path : null;
  };
  p.on("request", (request) => {
    const path = tldrPath(request.url());
    if (path) tldrRequests.push([request.method(), path]);
  });
  p.on("response", (response) => {
    const path = tldrPath(response.url());
    if (path) tldrReplies.push([path, response.status(), response.headers()["cache-control"] ?? null]);
  });
}

// ---------------------------------------------------------------- helpers

const text = async (selector) => ((await page.textContent(selector)) ?? "").replace(/\s+/g, " ").trim();
const attr = (selector, name) => page.getAttribute(selector, name);
const hidden = async (selector) => { await slidesSettled(page); return page.isHidden(selector); };
const engineState = () => page.evaluate(async () => (await (await fetch("/api/state")).json()));
const engineItem = (id) => page.evaluate(async (id) => (await (await fetch(`/api/news/${id}`)).json()), id);
const engineTldr = (id) => page.evaluate(async (id) => (await (await fetch(`/api/news/${id}/tldr`)).json()), id);
const pointerAway = async () => page.mouse.move(30, (page.viewportSize()?.height ?? 768) - 60);
const seenMark = () => page.evaluate(() => window.__tldrSeen.length);
const seenSince = (mark) => page.evaluate((mark) => window.__tldrSeen.slice(mark), mark);

async function until(happened, complaint, ms = 15000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, typeof complaint === "function" ? await complaint() : complaint);
    await sleep(50);
  }
}

/** POST /api/test/tldr: the engine's Ollama (a loopback address or null) and/or "forget" everything kept. */
async function testRoute(body) {
  const answer = await page.evaluate(async (body) => {
    const reply = await fetch("/api/test/tldr", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    return { status: reply.status, cache: reply.headers.get("Cache-Control") };
  }, body);
  assert.deepEqual(answer, { status: 200, cache: "no-store" }, `the test route refused ${JSON.stringify(body)}`);
}

async function newsLayer(on) {
  if ((await attr(NEWS, "aria-pressed")) !== String(on)) {
    await pointerAway();
    await page.keyboard.press("n");
  }
  await until(async () => (await engineState()).layers.news === on, `the News layer did not go ${on ? "on" : "off"}`);
}

/** What the block shows now. */
function block() {
  return page.evaluate(() => {
    const section = document.getElementById("newsitem-tldr");
    const words = (id) => {
      const node = document.getElementById(id);
      return node.hidden ? "" : node.textContent.replace(/\s+/g, " ").trim();
    };
    return {
      hidden: section.hidden, working: section.classList.contains("is-working"),
      text: words("newsitem-tldr-text"), label: words("newsitem-tldr-label"), why: words("newsitem-tldr-why"),
      wait: words("newsitem-tldr-wait"), credit: words("newsitem-tldr-credit"), height: section.offsetHeight,
    };
  });
}

/** Opens an item in the News tab, as a click on its row does. */
async function open(id) {
  await page.evaluate((id) => window.__maats.bus.emit("news:select", { id, from: "list" }), id);
  await page.waitForSelector(`#newspanel-item[data-news="${id}"]`, { state: "visible" });
  await until(async () => (await text("#newsitem-title")) !== "", "the item never showed");
}

async function close() {
  if (await page.isHidden("#newspanel-item")) return;
  await page.keyboard.press("Escape");
  await page.waitForSelector("#newspanel-item", { state: "hidden" });
}

/** Waits until the block shows a result (or is hidden after its start), not the working words. */
async function settled(ms = 15000) {
  await until(async () => {
    const now = await block();
    return now.hidden || !now.working;
  }, async () => `the TL;DR never came: ${JSON.stringify(await block())}`, ms);
  return block();
}

const generated = () => ollama.generated().length;

function noProblems() {
  assert.deepEqual(external, [], "something left this PC");
  assert.deepEqual(errors, [], "the page met an error");
  const cached = tldrReplies.filter(([, , cache]) => cache !== "no-store");
  assert.deepEqual(cached, [], "a TL;DR reply may be kept by the browser");
}

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  home = mkdtempSync(join(tmpdir(), "maats-tldr-"));
  cpSync(join(TEST_HOME, "packs"), join(home, "packs"), { recursive: true });
  ollama = await startFakeOllama();
  port = await freePort();
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  ({ page, external, errors } = await openPage(browser, port, VIEWPORT, prepare));
  await newsLayer(true);
  await page.waitForSelector("#newspanel-list .news-row", { state: "attached" });
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  await ollama?.close();
  if (home) rmSync(home, { recursive: true, force: true });
});

// ---------------------------------------------------------------- tests

test("A: the local AI's summary, with who wrote it", async () => {
  await testRoute({ ollama: ollama.url, forget: true });
  await open(B1);
  const first = await block();
  assert.equal(first.hidden, false, "the block did not show at once");
  assert.equal(first.working, true);
  assert.equal(first.text, WRITING);
  assert.equal(await page.locator("#newsitem-tldr [aria-busy]").count(), 0, "aria-busy would silence the live region");
  assert.equal(await attr("#newsitem-tldr-live", "aria-live"), "polite");
  assert.equal(await attr("#newsitem-tldr", "aria-labelledby"), "newsitem-tldr-head");
  const done = await settled();
  assert.equal(done.text, SHORT_ANSWER);
  assert.equal(done.working, false);
  assert.equal(done.label, AI_LABEL("qwen2.5:3b"));
  assert.equal(done.why, "");
  const models = ollama.generated().map((one) => one.body.model);
  assert.deepEqual([...new Set(models)], ["qwen2.5:3b"], "Automatic did not choose qwen2.5:3b");
  // An official notice with a TL;DR is not a press story: its note says so.
  assert.equal(await text("#newsitem-open-text"), "Open at alerts.example.org");
  await pointerAway();
  await shot(page, FOLDER, "a-ai-1366", page.locator("#details"));
  await close();
  noProblems();
});

test("B: the answer is shown as text, never as markup", async () => {
  await open(B1);
  await settled();
  assert.equal(await text("#newsitem-tldr-text"), SHORT_ANSWER, "the answer's characters were not shown as they are");
  for (const tag of ["b", "img", "script", "a"]) {
    assert.equal(await page.locator(`#newsitem-tldr ${tag}`).count(), 0, `a <${tag}> element in the block`);
  }
  await close();
  ollama.set({ answer: "Made-up one. <img src=x onerror=\"window.hacked=1\"> Made-up two." });
  await testRoute({ forget: true });
  await open(B1);
  const done = await settled();
  assert.match(done.text, /<img src=x onerror=/);
  assert.equal(await page.locator("#newsitem-tldr img").count(), 0);
  await sleep(300);
  assert.equal(await page.evaluate(() => window.hacked ?? window.__hacked ?? null), null, "the answer ran as markup");
  await close();
  ollama.set({ answer: SHORT_ANSWER });
  await testRoute({ forget: true });
  noProblems();
});

test("C: a page read for its TL;DR, kept for the next opening", async () => {
  ollama.set({ delayMs: 600 });
  const mark = await seenMark();
  await open(B3);
  const done = await settled();
  const seen = await seenSince(mark);
  assert.ok([READING, WRITING].includes(seen[0] ?? (await block()).text), `the first words were ${seen[0]}`);
  assert.equal(done.text, SHORT_ANSWER);
  assert.equal(done.label, AI_LABEL("qwen2.5:3b"));
  const prompt = ollama.generated().at(-1).body.prompt;
  const between = prompt.slice(prompt.indexOf("<<<TEXT"), prompt.indexOf("TEXT>>>"));
  assert.ok(between.includes("Quibblewick Star"), "the made-up page's words are not in the prompt");
  assert.ok(between.includes("This is made-up test data."));
  for (const word of ["Flumberton", "Press office", "@"]) {
    assert.ok(!prompt.includes(word), `the prompt holds "${word}"`);
  }
  await close();
  const asked = generated();
  await open(B3);
  const again = await block();
  const later = await settled();
  assert.equal(later.text, SHORT_ANSWER);
  assert.ok(!again.hidden);
  assert.equal(generated(), asked, "the kept summary was asked of the AI again");
  await close();
  ollama.set({ delayMs: 0 });
  assert.ok(tldrReplies.length > 0);
  noProblems();
});

test("D: the opening lines when there is no local AI; nothing to add for a short notice", async () => {
  await testRoute({ ollama: null, forget: true });
  await open(B3);
  const done = await settled();
  assert.equal(done.label, PAGE_LABEL);
  assert.equal(done.why, NO_OLLAMA);
  assert.ok(done.text.startsWith("This is made-up test data."), done.text);
  assert.ok(done.text.length <= 350);
  assert.ok(!done.text.includes("Flumberton") && !done.text.includes("Press office"));
  await pointerAway();
  await shot(page, FOLDER, "d-extract-1366", page.locator("#details"));
  await close();
  // b1's text (246 characters) is shown below the block: its opening lines would add nothing.
  const mark = await seenMark();
  await open(B1);
  await pointerAway();
  await until(async () => (await block()).hidden, "the block stayed for a notice with nothing to add");
  assert.equal((await seenSince(mark))[0], WRITING, "the block did not show its working words first");
  assert.equal(await page.isVisible("#newsitem-open"), true, "the Open button went");
  await close();
  noProblems();
});

test("D2: Ollama started later: the opening lines are kept a minute, then the summary", async () => {
  await open(B3);
  assert.equal((await settled()).label, PAGE_LABEL);
  await close();
  await testRoute({ ollama: ollama.url });
  const asked = generated();
  await open(B3);
  const kept = await settled();
  assert.equal(kept.label, PAGE_LABEL, "the opening lines were not kept");
  assert.equal(generated(), asked, "the AI was asked within the minute");
  await close();
  await testRoute({ forget: true });
  await open(B3);
  const done = await settled();
  assert.equal(done.label, AI_LABEL("qwen2.5:3b"));
  assert.equal(done.text, SHORT_ANSWER);
  await close();
  noProblems();
});

test("E: a page the site asks apps not to read: no TL;DR, the Open button stays", async () => {
  await open(D5);
  const done = await settled();
  assert.equal(done.text, ROBOTS);
  assert.equal(done.label, "");
  assert.equal(await page.isVisible("#newsitem-open"), true);
  assert.equal(await page.isEnabled("#newsitem-open"), true);
  assert.equal(await text("#newsitem-open-text"), "Open at alerts.example.org");
  await pointerAway();
  await shot(page, FOLDER, "e-robots-1366", page.locator("#details"));
  await close();
  noProblems();
});

test("F: a press story gets no TL;DR and nothing is asked for it", async () => {
  await sleep(800);
  const before = tldrRequests.length;
  await open(A1);
  await sleep(1500);
  assert.equal(await hidden("#newsitem-tldr"), true);
  assert.equal(tldrRequests.length, before, `asked: ${JSON.stringify(tldrRequests.slice(before))}`);
  assert.equal(await text("#newsitem-note"), PRESS_NOTE);
  assert.equal((await engineItem(A1)).tldr, null);
  await close();
  noProblems();
});

test("G: closing the item cancels the TL;DR being written", async () => {
  ollama.set({ delayMs: 4000 });
  await testRoute({ forget: true });
  const asked = generated();
  const aborted = ollama.aborted;
  await open(B1);
  await until(() => generated() > asked, "the fake Ollama was never asked");
  const before = tldrRequests.length;
  await page.keyboard.press("Escape");
  await page.waitForSelector("#newspanel-item", { state: "hidden" });
  await until(() => tldrRequests.slice(before).some(([method, path]) => method === "POST" && path.endsWith("/tldr/cancel")),
    "no cancel was sent");
  await until(() => ollama.aborted === aborted + 1, () => `the AI's request was not dropped (aborted ${ollama.aborted})`);
  await until(async () => (await engineTldr(B1)).state === "none", "the engine still holds the cancelled TL;DR");
  ollama.set({ delayMs: 0 });
  await open(B1);
  assert.equal((await settled()).text, SHORT_ANSWER);
  await close();
  noProblems();
});

test("G2: a slow AI: a second line after 8 seconds, and the Open button does not move", async () => {
  ollama.set({ delayMs: 10000 });
  await testRoute({ forget: true });
  await open(B3);
  await pointerAway();
  await until(async () => (await block()).text === WRITING, "the block never said it was writing");
  const box = await page.locator("#newsitem-open").boundingBox();
  await until(async () => (await block()).wait === SLOW, "the slow-AI words never came", 11000);
  assert.deepEqual(await page.locator("#newsitem-open").boundingBox(), box, "the Open button moved");
  assert.equal((await block()).text, WRITING);
  const aborted = ollama.aborted;
  await close();
  await until(() => ollama.aborted === aborted + 1, "the slow request was not dropped");
  ollama.set({ delayMs: 0 });
  noProblems();
});

test("H: nothing under the pointer moves", async () => {
  // 80 px taller than the usual window: since stage R1 the tracking strip takes the side panel's top 64 px and the
  // bars are 9 px taller, which put the Open button out of sight at 1366 x 768 (it is measured where it shows).
  await page.setViewportSize({ width: VIEWPORT.width, height: VIEWPORT.height + 80 });
  ollama.set({ delayMs: 1500, answer: LONG_ANSWER });
  await testRoute({ forget: true });
  const answered = ollama.answered;
  await open(B1);
  await slidesSettled(page);
  // The part of the Open button on show (the item scrolls; the bottom strip may cover the rest of it).
  const openBox = await page.locator("#newsitem-open").boundingBox();
  const shownTo = await page.evaluate(() => document.getElementById("newsitem-body").getBoundingClientRect().bottom);
  const openBottom = Math.min(openBox.y + openBox.height, shownTo - 1);
  assert.ok(openBottom - openBox.y >= 4, "the Open button is not on show at all");
  await page.mouse.move(openBox.x + openBox.width / 2, (openBox.y + openBottom) / 2);
  await page.evaluate(() => {
    const section = document.getElementById("newsitem-tldr");
    window.__heights = [section.offsetHeight];
    window.__heightWatch = new ResizeObserver(() => {
      if (!section.hidden) window.__heights.push(section.offsetHeight);
    });
    window.__heightWatch.observe(section);
  });
  // The long answer really is taller than the room kept while working: else nothing here is tested.
  const sizes = await page.evaluate(([answer, label]) => {
    const section = document.getElementById("newsitem-tldr");
    const copy = section.cloneNode(true);
    for (const node of [copy, ...copy.querySelectorAll("[id]")]) node.removeAttribute("id");
    copy.classList.remove("is-working");
    copy.style.minHeight = "";
    Object.assign(copy.style, { position: "absolute", visibility: "hidden", left: "-10000px", top: "0",
      width: `${section.getBoundingClientRect().width}px` });
    const parts = copy.querySelectorAll("p");
    parts[0].textContent = answer;
    parts[1].textContent = label;
    parts[1].hidden = false;
    section.parentElement.append(copy);
    const height = copy.offsetHeight;
    copy.remove();
    const room = parseFloat(getComputedStyle(section).minHeight);
    return { height, room, working: section.offsetHeight };
  }, [LONG_ANSWER, AI_LABEL("qwen2.5:3b")]);
  assert.ok(sizes.height > sizes.room && sizes.height > sizes.working,
    `the long answer (${sizes.height} px) is not taller than the room kept (${sizes.room} px): the test tests nothing`);
  const box = await page.locator("#newsitem-open").boundingBox();
  await until(() => ollama.answered > answered, "the fake Ollama never answered");
  await sleep(1000);
  assert.deepEqual(await page.locator("#newsitem-open").boundingBox(), box, "the Open button moved under the pointer");
  assert.equal((await block()).text, WRITING, "the answer went in under the pointer");
  const locate = await page.locator("#newsitem-locate").boundingBox();
  assert.ok(locate, "b1 has a Show on map button");
  await page.mouse.move(locate.x + locate.width / 2, locate.y + locate.height / 2, { steps: 3 });
  await sleep(300);
  assert.equal((await block()).text, WRITING, "the answer went in with the pointer on Show on map");
  const title = await page.locator("#newsitem-title").boundingBox();
  await page.mouse.move(title.x + 20, title.y + title.height / 2, { steps: 3 });
  await until(async () => (await block()).text === LONG_ANSWER, "the answer never went in with the pointer above it");
  await sleep(200);
  const heights = await page.evaluate(() => { window.__heightWatch.disconnect(); return window.__heights; });
  for (let i = 1; i < heights.length; i++) {
    assert.ok(heights[i] >= heights[i - 1], `the block shrank: ${heights.join(", ")}`);
  }
  await shot(page, FOLDER, "h-long-1366", page.locator("#details"));
  await pointerAway();
  await close();
  await page.setViewportSize(VIEWPORT);
  ollama.set({ delayMs: 0, answer: SHORT_ANSWER });
  await testRoute({ forget: true });
  noProblems();
});

test("H2: a pointer on the notice's text never keeps the answer back; switching the TL;DR off takes it away", async () => {
  await close();
  ollama.set({ delayMs: 1500, answer: LONG_ANSWER });
  await testRoute({ forget: true });
  const answered = ollama.answered;
  await open(B1);
  const words = await page.locator("#newsitem-text").boundingBox();
  assert.ok(words, "b1 shows its text");
  await page.mouse.move(words.x + words.width / 2, words.y + words.height / 2, { steps: 3 });
  await until(() => ollama.answered > answered, "the fake Ollama never answered");
  // Resting there: no control is under the pointer and none can come under it (they lie below the text).
  await until(async () => (await block()).text === LONG_ANSWER,
    async () => `the answer was kept back with the pointer on the text: ${JSON.stringify(await block())}`, 5000);
  assert.equal((await block()).label, AI_LABEL("qwen2.5:3b"));
  // As the switch in Settings, News does it.
  const save = (on) => page.evaluate((on) => window.__maats.bus.emit("settings:set", { tldr_on: on }), on);
  await save(false);
  await until(async () => (await engineState()).settings.tldr_on === false, "TL;DR did not go off");
  await until(async () => (await block()).hidden, async () => `the TL;DR stayed after it was switched off: ${JSON.stringify(await block())}`);
  assert.equal((await block()).text, "", "a hidden block still holds the summary");
  await save(true);
  await until(async () => (await engineState()).settings.tldr_on === true, "TL;DR did not go back on");
  await pointerAway();
  await close();
  ollama.set({ delayMs: 0, answer: SHORT_ANSWER });
  await testRoute({ forget: true });
  noProblems();
});

test("I: the block fits at 1000x560 and 1366x768", async () => {
  for (const size of [SMALL, VIEWPORT]) {
    await page.setViewportSize(size);
    await sleep(400);
    const name = `${size.width}`;
    for (const [id, pictured, ai] of [[B1, "a-ai", true], [B3, "d-extract", false], [D5, "e-robots", true]]) {
      await testRoute(ai ? { ollama: ollama.url, forget: true } : { ollama: null, forget: true });
      await open(id);
      await pointerAway();
      const done = await settled();
      assert.equal(done.hidden, false);
      const fit = await page.evaluate(() => {
        const body = document.getElementById("newsitem-body");
        const section = document.getElementById("newsitem-tldr");
        const wraps = ["newsitem-tldr-text", "newsitem-tldr-label", "newsitem-tldr-why"].map((id) =>
          getComputedStyle(document.getElementById(id)).whiteSpace);
        return {
          right: section.getBoundingClientRect().right, inside: body.getBoundingClientRect().right,
          across: body.scrollWidth - body.clientWidth, wraps,
        };
      });
      assert.ok(fit.right <= fit.inside + 0.5, `${name}: the block passes the item's right edge`);
      assert.ok(fit.across <= 0, `${name}: the item scrolls sideways`);
      assert.ok(fit.wraps.every((one) => one === "normal"), `${name}: a line of the block does not wrap`);
      await shot(page, FOLDER, `i-${pictured}-${name}`, page.locator("#details"));
      await close();
    }
  }
  await testRoute({ ollama: ollama.url, forget: true });
  noProblems();
});

test("J: the keyboard goes past the block", async () => {
  await open(B3);
  await settled();
  await page.focus("#newsitem-back");
  const order = [];
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press("Tab");
    const at = await page.evaluate(() => {
      const node = document.activeElement;
      return { id: node?.id ?? "", inBlock: Boolean(node?.closest("#newsitem-tldr")) };
    });
    assert.equal(at.inBlock, false, "the keyboard stopped in the TL;DR block");
    order.push(at.id);
    if (at.id === "newsitem-open") break;
  }
  const locate = order.indexOf("newsitem-locate");
  const openAt = order.indexOf("newsitem-open");
  assert.ok(openAt > 0, `Tab never reached Open: ${order.join(", ")}`);
  assert.ok(locate >= 0 && locate < openAt, `Show on map does not come before Open: ${order.join(", ")}`);
  assert.equal(await text("#newsitem-tldr-head"), "TL;DR");
  await close();
  noProblems();
});

/** Opens Settings at its News tab. */
async function settingsNews() {
  if ((await attr("#settings-panel", "data-open")) !== "true") await page.click("#settings-open");
  await page.waitForSelector("#settings-panel", { state: "visible" });
  await page.click("#settings-tab-news");
  await page.waitForSelector("#settings-news", { state: "visible" });
}

async function settingsClosed() {
  if ((await attr("#settings-panel", "data-open")) === "true") await page.click("#settings-close");
  await page.waitForSelector("#settings-panel", { state: "hidden" });
}

async function flip(selector, key, on) {
  if ((await attr(selector, "aria-checked")) !== String(on)) await page.click(selector);
  await until(async () => (await engineState()).settings[key] === on, `${key} was not saved as ${on}`);
}

test("K: Settings, News: the model, the local AI and the TL;DR itself", async () => {
  await testRoute({ ollama: ollama.url, forget: true });
  await sleep(300);
  const tags = ollama.tagsAsked();
  if ((await attr("#settings-panel", "data-open")) !== "true") await page.click("#settings-open");
  await page.waitForSelector("#settings-panel", { state: "visible" });
  await sleep(500);
  if ((await attr("#settings-tab-news", "aria-selected")) !== "true") {
    assert.equal(ollama.tagsAsked(), tags, "Ollama was asked before the News tab was shown");
  }
  await settingsNews();
  await until(() => ollama.tagsAsked() === tags + 1, "Ollama's models were not asked when the tab was shown");
  await until(async () => (await text("#settings-tldr-state")) === "Ollama is running. Automatic uses qwen2.5:3b.",
    async () => `the state line says "${await text("#settings-tldr-state")}"`);
  await sleep(500);
  assert.equal(ollama.tagsAsked(), tags + 1, "Ollama's models were asked more than once");
  const options = await page.$$eval("#settings-tldr-model option", (all) => all.map((one) => [one.value, one.textContent]));
  assert.equal(options.length, 5, JSON.stringify(options));
  assert.equal(options[0][0], "");
  assert.match(options[0][1], /^Automatic/);
  for (const name of ["custom-helper:latest", "qwen2.5:3b", "gemma2:9b", "someone/qwen2.5:0.5b"]) {
    const option = options.find(([value]) => value === name);
    assert.ok(option, `${name} is not listed`);
    assert.match(option[1], new RegExp(`^${name.replace(/[.+/]/g, "\\$&")} \\(.+B\\)$`), option[1]);
  }
  await shot(page, FOLDER, "k-settings-1366", page.locator("#settings-panel"));
  // A model chosen by hand is used.
  await page.selectOption("#settings-tldr-model", "custom-helper:latest");
  await until(async () => (await engineState()).settings.tldr_model === "custom-helper:latest", "the model was not saved");
  await settingsClosed();
  await testRoute({ forget: true });
  await open(B1);
  assert.equal((await settled()).label, AI_LABEL("custom-helper:latest"));
  assert.equal(ollama.generated().at(-1).body.model, "custom-helper:latest");
  await close();
  await settingsNews();
  await page.selectOption("#settings-tldr-model", "");
  await until(async () => (await engineState()).settings.tldr_model === "", "Automatic was not saved");
  // "Use a local AI" off: the opening lines without a why line; b1 gets none.
  await flip("#settings-tldr-ai", "tldr_ai", false);
  await settingsClosed();
  const asked = generated();
  await open(B3);
  const extract = await settled();
  assert.equal(extract.label, PAGE_LABEL);
  assert.equal(extract.why, "", "a why line while the local AI is switched off");
  assert.ok(extract.text.startsWith("This is made-up test data."));
  await close();
  await open(B1);
  await sleep(800);
  assert.equal(await hidden("#newsitem-tldr"), true, "b1 has a block with the local AI off");
  assert.equal((await engineItem(B1)).tldr, null);
  await close();
  assert.equal(generated(), asked, "the AI was asked while switched off");
  // The TL;DR switched off: no block at all.
  await settingsNews();
  await flip("#settings-tldr", "tldr_on", false);
  await settingsClosed();
  await open(B3);
  await sleep(800);
  assert.equal(await hidden("#newsitem-tldr"), true, "b3 has a block with the TL;DR switched off");
  assert.equal((await engineItem(B3)).tldr, null);
  await close();
  // Everything back on.
  await settingsNews();
  await flip("#settings-tldr", "tldr_on", true);
  await flip("#settings-tldr-ai", "tldr_ai", true);
  await settingsClosed();
  assert.equal((await engineItem(B3)).tldr, "page");
  noProblems();
});

test("L: Settings names the sources whose notices may get a TL;DR", async () => {
  await settingsNews();
  const words = await text("#settings-tldr-sources");
  assert.match(words, /It can come from Test alerts\./);
  assert.match(words, /Press stories never get one\./);
  await settingsClosed();
  noProblems();
});
