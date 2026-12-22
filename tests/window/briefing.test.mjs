// The World briefing (docs/ARCHITECTURE.md, "World briefing (part 1)"): the real page in headless Edge against the
// real engine with --source fake, whose made-up news, alerts, chokepoints and World today give the facts, and a small
// fake Ollama on a free port (tests/window/fakeollama.mjs) in place of the local AI. No test here asks a real Ollama
// or any site. Here the briefing is set to "Facts only, put in order" (the order view); the written briefing, its
// press stories, the map, Past briefings and Stop are tested in briefing2.test.mjs.
//
//   a  the block at the top of Busiest places, nothing asked before it shows
//   b  no Ollama: the wait line, Today's figures, the plain line why, the chips, the layers that were off
//   c  the local AI's themes: the byline, the lead, the app's own sentences, an unknown fact left out, Show all
//   d  an opening line with a number: the app's plain one, and the line why
//   e  a title with markup shows as text, and no element is made of it
//   f  while one is made the button says Stop and stays usable; the seconds count up; the end is said
//   g  World today's credit under each of its facts, every fact's credit, and its day's page asked of the engine
//   h  Newest and back, idle and while one is made: nothing asked while hidden, followed again on return
//   i  no page-policy violation, nothing left this PC, no error, never kept by the browser
//
// No test here clicks a link that would leave the PC: with --source fake the engine only notes what it would open.
// A data folder of its own (a COPY of the test map pack, deleted afterwards). Pictures go to tests/artifacts/briefing/.
//
//   cd window && node --test --test-concurrency=1 --test-timeout=600000 ../tests/window/briefing.test.mjs

import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { startFakeOllama } from "./fakeollama.mjs";
import {
  freePort, launchBrowser, openPage, shot, sleep, slidesSettled, startTestEngine, stopEngine, TEST_HOME,
} from "./harness.mjs";

const FOLDER = "briefing";
const VIEWPORT = { width: 1366, height: 768 };
const NEWS = '#toolbar-left [data-layer="news"]';
const MODELS = [{ name: "qwen2.5:3b", size: 1_900_000_000 }, { name: "llama3.1:8b", size: 4_900_000_000 }];

const HEAD = "World briefing";
const MAKE = "Make today's briefing";
const AGAIN = "Make it again";
const SHEET = "Today's figures";
const ABSENT = "Ollama is not running on this PC. Start it, then press Make it again.";
const OFF = "Off now, so not in this briefing: Markets, Hazards and Travel advice.";
const PLAIN_LEAD = "Here are the facts the app holds, grouped by the local AI.";
const REPLACED = "The AI's opening line could not be checked against its facts, so a plain one is shown instead.";
const READY = "The briefing is ready.";
const READY_PLAIN = "The briefing is ready, as a plain list of facts.";
const WIKI_FACT_CREDIT = "Text from Wikipedia, CC BY-SA 4.0";
const STOP = "Stop";
const WIKI_CREDIT = "Text from Wikipedia, CC BY-SA 4.0.";
const CHIP = /^F\d{2} · .+ · \d{1,2} [A-Z][a-z]{2} \d{4}, (from today|.+ old)$/;
const BYLINE = (model, n) => new RegExp(`^Written by ${model.replace(/\./g, "\\.")} on this PC from ${n} facts `
  + "gathered at \\d{2}:\\d{2}\\. A machine summary; can be wrong\\. Not for decisions\\.$");
const HTML_TITLE = "<b>oil</b> and <img src=x onerror=alert()>";

let port, home, engine, browser, page, external, errors, ollama;
/** Every request the page made to a briefing route: [method, path, when]. */
const asked = [];
/** Every briefing reply: [path, status, Cache-Control]. */
const replies = [];
/** What the page asked the engine to open, and the status of each answer. */
const opened = [];

async function prepare(p) {
  await p.addInitScript(() => {
    window.__policy = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      window.__policy.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
    // Every wait line the block showed (one may last only a moment).
    window.__waits = [];
    const watch = () => {
      const root = document.getElementById("newspanel-briefing");
      if (!root) return;
      new MutationObserver(() => {
        const wait = document.getElementById("newspanel-briefing-wait");
        if (wait && !wait.hidden && wait.textContent) window.__waits.push(wait.textContent);
      }).observe(root, { childList: true, characterData: true, subtree: true, attributes: true });
    };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", watch);
    else watch();
  });
  p.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/briefing")) asked.push([request.method(), path, Date.now()]);
  });
  p.on("response", async (response) => {
    const path = new URL(response.url()).pathname;
    if (path.startsWith("/api/briefing")) {
      replies.push([path, response.status(), response.headers()["cache-control"] ?? null]);
    }
    if (path === "/api/open") opened.push([response.request().postDataJSON(), response.status()]);
  });
}

// ---------------------------------------------------------------- helpers

const text = async (selector) => ((await page.textContent(selector)) ?? "").replace(/\s+/g, " ").trim();
const attr = (selector, name) => page.getAttribute(selector, name);
const hidden = async (selector) => { await slidesSettled(page); return page.isHidden(selector); };
const engineState = () => page.evaluate(async () => (await (await fetch("/api/state")).json()));
const pointerAway = () => page.mouse.move(30, 700);
const chips = (where) => page.$$eval(`${where} .news-briefing-chip`, (all) => all.map((one) => one.textContent));
const sentences = (where) => page.$$eval(`${where} .news-briefing-sentence`, (all) => all.map((one) => one.textContent));
const themeHeads = () => page.$$eval("#newspanel-briefing-themes h4", (all) => all.map((one) => one.textContent));
const engineBriefing = () => page.evaluate(async () => {
  const reply = await fetch("/api/briefing", { headers: { "X-MAATS-Page": "1" }, cache: "no-store" });
  return (await reply.json()).briefing;
});

async function until(happened, complaint, ms = 15000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, typeof complaint === "function" ? await complaint() : complaint);
    await sleep(50);
  }
}

/** POST /api/test/tldr: the engine's Ollama (a loopback address or null); the briefing shares it. */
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

async function busiestView() {
  if ((await attr("#newspanel-view-busiest", "aria-pressed")) !== "true") await page.click("#newspanel-view-busiest");
  await until(async () => !(await hidden("#newspanel-briefing")), "the briefing block did not show");
}

/** Presses the button and waits until the block shows a finished briefing made after the press. */
async function makeOne(ms = 20000) {
  const before = (await engineBriefing())?.made ?? 0;
  await page.click("#newspanel-briefing-make");
  await until(async () => ((await engineBriefing())?.made ?? 0) > before, "no briefing was made", ms);
  await until(async () => (await attr("#newspanel-briefing", "data-state")) === "shown"
    && !(await hidden("#newspanel-briefing-out")), "the briefing never showed", ms);
  return engineBriefing();
}

function answerOf(lead, leadFacts, themes) {
  return JSON.stringify({ lead: { text: lead, facts: leadFacts }, themes });
}

const unexpectedErrors = () => errors.filter((error) =>
  !/^409 for http:\/\/127\.0\.0\.1:\d+\/api\/briefing\/make$/.test(error)
  && !/Failed to load resource: the server responded with a status of 409/.test(error));

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  home = mkdtempSync(join(tmpdir(), "maats-briefing-"));
  cpSync(join(TEST_HOME, "packs"), join(home, "packs"), { recursive: true });
  ollama = await startFakeOllama({ models: MODELS });
  port = await freePort();
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  ({ page, external, errors } = await openPage(browser, port, VIEWPORT, prepare));
  const saved = await page.evaluate(async () => (await fetch("/api/settings", {
    method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ briefing_mode: "facts" }),
  })).status);
  assert.equal(saved, 200, "the order view could not be set");
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  await ollama?.close();
  if (home) {
    for (let tries = 0; tries < 80; tries++) {
      try {
        rmSync(home, { recursive: true, force: true });
        break;
      } catch {
        await sleep(250);
      }
    }
  }
});

// ---------------------------------------------------------------- the tests

let ids = [];

test("a: the block at the top of Busiest places, nothing asked before it shows", async () => {
  await newsLayer(true);
  await page.waitForSelector("#newspanel-list .news-row", { state: "attached" });
  await sleep(500);
  assert.deepEqual(asked, [], "the block asked before it was shown");
  await busiestView();
  assert.equal(await text("#newspanel-briefing-head"), HEAD);
  assert.equal(await text("#newspanel-briefing-make"), MAKE);
  assert.equal(await attr("#newspanel-briefing", "aria-labelledby"), "newspanel-briefing-head");
  assert.equal(await attr("#newspanel-briefing", "data-state"), "idle");
  assert.equal(await hidden("#newspanel-briefing-out"), true);
  // It stands first in the view, above the busiest places.
  assert.equal(await page.evaluate(() => document.getElementById("newspanel-busiest").firstElementChild.id),
    "newspanel-briefing");
  await until(async () => asked.some(([, path]) => path === "/api/briefing"), "today's briefing was not asked for");
});

test("b: no Ollama: the wait line, Today's figures, the line why, the chips and the layers off", async () => {
  await page.click("#newspanel-briefing-make");
  await until(async () => (await attr("#newspanel-briefing", "data-state")) === "shown", "the briefing never showed");
  const waits = await page.evaluate(() => window.__waits);
  assert.ok(waits.length > 0, "no wait line was shown");
  for (const line of waits) assert.match(line, /seconds? so far\.$/);
  assert.equal(await text("#newspanel-briefing-make"), AGAIN);
  // The end is said in the line that is always in the page and announced (role=status).
  assert.equal(await attr("#newspanel-briefing-said", "role"), "status");
  await until(async () => (await text("#newspanel-briefing-said")) === READY_PLAIN,
    async () => `the end was not said: "${await text("#newspanel-briefing-said")}"`);
  assert.equal(await hidden("#newspanel-briefing-said"), false);
  assert.equal(await text("#newspanel-briefing-sheet-head"), SHEET);
  assert.equal(await hidden("#newspanel-briefing-sheet"), false);
  assert.equal(await hidden("#newspanel-briefing-themes"), true);
  assert.equal(await text("#newspanel-briefing-why"), ABSENT);
  assert.equal(await hidden("#newspanel-briefing-lead"), true);
  assert.equal(await text("#newspanel-briefing-off"), OFF);
  assert.match(await text("#newspanel-briefing-byline"), /^\d+ facts gathered at \d{2}:\d{2} from what the app holds\.$/);
  const shown = await chips("#newspanel-briefing-sheet");
  assert.ok(shown.length >= 5, `too few facts: ${shown.length}`);
  for (const chip of shown) assert.match(chip, CHIP);
  ids = shown.map((chip) => chip.slice(0, 3));
  const briefing = await engineBriefing();
  assert.deepEqual(await sentences("#newspanel-briefing-sheet"),
    ["change", "market", "chokepoint", "alert", "hazard", "outbreak", "advisory", "world", "favourite"]
      .flatMap((kind) => briefing.facts.filter((fact) => fact.kind === kind).map((fact) => fact.text)));
  assert.equal(ollama.asked.length, 0, "the fake Ollama was asked without the test route");
  assert.match(await text("#newspanel-briefing-kept"), /^Kept on this PC for 30 days, then removed\.$/);
  await pointerAway();
  await shot(page, FOLDER, "b-figures", page.locator("#newspanel"));
});

test("c: the local AI's themes, the app's own sentences, an unknown fact left out, Show all", async () => {
  await testRoute({ ollama: ollama.url, forget: true });
  const [first, second, third] = ids;
  ollama.set({ answer: answerOf("a quiet day at sea and on land.", [first],
    [{ title: "what to watch", facts: [first, second, "F99"] }, { title: "the rest", facts: [third] }]) });
  const briefing = await makeOne();
  const n = briefing.facts.length;
  assert.match(await text("#newspanel-briefing-byline"), BYLINE("qwen2.5:3b", n));
  assert.equal(await text("#newspanel-briefing-lead"), "a quiet day at sea and on land.");
  await until(async () => (await text("#newspanel-briefing-said")) === READY, "the end was not said");
  assert.equal(await hidden("#newspanel-briefing-why"), true);
  assert.deepEqual(await themeHeads(), ["what to watch", "the rest"]);
  const texts = new Map(briefing.facts.map((fact) => [fact.id, fact.text]));
  assert.deepEqual(await sentences("#newspanel-briefing-themes"), [first, second, third].map((id) => texts.get(id)));
  assert.ok(!(await text("#newspanel-briefing")).includes("F99"), "an unknown fact was shown");
  const body = ollama.generated().at(-1).body;
  assert.equal(body.model, "qwen2.5:3b");
  assert.equal(body.keep_alive, "30s");
  assert.deepEqual(body.options, { temperature: 0, seed: 7, num_ctx: 8192, num_predict: 700 });
  assert.equal(body.stream, false);
  // The full list is folded away under its button.
  assert.equal(await hidden("#newspanel-briefing-sheet"), true);
  assert.equal(await text("#newspanel-briefing-all"), `Show all ${n} facts`);
  await page.click("#newspanel-briefing-all");
  assert.equal(await attr("#newspanel-briefing-all", "aria-expanded"), "true");
  assert.equal(await hidden("#newspanel-briefing-sheet"), false);
  assert.equal((await chips("#newspanel-briefing-sheet")).length, n);
  await pointerAway();
  await shot(page, FOLDER, "c-themes", page.locator("#newspanel"));
  await page.click("#newspanel-briefing-all");
  assert.equal(await attr("#newspanel-briefing-all", "aria-expanded"), "false");
  assert.equal(await hidden("#newspanel-briefing-sheet"), true);
});

test("d: an opening line with a number gives the app's plain one, and says why", async () => {
  const [first, second] = ids;
  ollama.set({ answer: answerOf("Prices rose 5 percent.", [first], [{ title: "what to watch", facts: [first, second] }]) });
  await makeOne();
  assert.equal(await text("#newspanel-briefing-lead"), PLAIN_LEAD);
  assert.equal(await text("#newspanel-briefing-why"), REPLACED);
  assert.deepEqual(await themeHeads(), ["what to watch"]);
});

test("e: a title with markup shows as text, and no element is made of it", async () => {
  const [first, second] = ids;
  ollama.set({ answer: answerOf("a quiet day.", [first], [{ title: HTML_TITLE, facts: [first, second] }]) });
  await makeOne();
  assert.deepEqual(await themeHeads(), [HTML_TITLE]);
  assert.equal(await page.locator("#newspanel-briefing b, #newspanel-briefing img").count(), 0);
});

test("f: while one is made the button says Stop and stays usable; the seconds count up; the end is said", async () => {
  ollama.set({ delayMs: 4000 });
  await page.evaluate(() => { window.__waits = []; });
  await page.click("#newspanel-briefing-make");
  await until(async () => (await attr("#newspanel-briefing", "data-state")) === "working", "it did not start");
  // Part 2: the same button stops it (briefing2.test.mjs presses it); it is never disabled. A press counts from a
  // moment after the start (so a double-click never stops it at once): aria-disabled says so till then.
  assert.equal(await text("#newspanel-briefing-make"), STOP);
  assert.equal(await page.evaluate(() => document.getElementById("newspanel-briefing-make").disabled), false);
  await until(async () => (await attr("#newspanel-briefing-make", "aria-disabled")) === "false",
    "Stop never became pressable", 3000);
  await until(async () => /^The local AI is writing: [2-9] seconds so far\.$/.test(await text("#newspanel-briefing-wait")),
    async () => `the seconds did not count up: ${await text("#newspanel-briefing-wait")}`);
  assert.equal(await attr("#newspanel-briefing-step", "role"), "status");
  assert.equal(await attr("#newspanel-briefing-time", "role"), null);
  await until(async () => (await attr("#newspanel-briefing", "data-state")) === "shown", "it never finished", 20000);
  assert.equal(await attr("#newspanel-briefing-make", "aria-disabled"), "false");
  assert.equal(await text("#newspanel-briefing-make"), AGAIN);
  // The line says how it ended.
  await until(async () => (await text("#newspanel-briefing-said")) === READY,
    async () => `the line under the button still says: "${await text("#newspanel-briefing-said")}"`);
  ollama.set({ delayMs: 0 });
});

test("g: World today's credit under each of its facts, every fact's credit, and its day's page", async () => {
  const briefing = await engineBriefing();
  const world = briefing.facts.filter((fact) => fact.kind === "world");
  assert.ok(world.length > 0, "no World today fact");
  assert.ok(world.every((fact) => fact.credit === "Text from Wikipedia, CC BY-SA 4.0"));
  assert.equal(await hidden("#newspanel-briefing-wiki"), false);
  assert.equal(await text("#newspanel-briefing-wiki p"), WIKI_CREDIT);
  // Each fact shows its own credit as text, under it: World today's is Wikipedia's.
  const credits = await page.$$eval("#newspanel-briefing-sheet [data-fact]", (items) => items.map((item) =>
    [item.dataset.fact, item.querySelector(".news-briefing-credit")?.textContent ?? null]));
  assert.equal(credits.length, briefing.facts.length);
  const engineCredits = new Map(briefing.facts.map((fact) => [fact.id, fact.credit || null]));
  for (const [id, credit] of credits) assert.equal(credit, engineCredits.get(id), `the credit of ${id}`);
  for (const fact of world) {
    assert.equal(credits.find(([id]) => id === fact.id)?.[1], WIKI_FACT_CREDIT, `no Wikipedia credit under ${fact.id}`);
  }
  const day = briefing.wikipedia[0].day;
  assert.equal(await attr("#newspanel-briefing-wiki-page", "data-day"), day);
  await page.click("#newspanel-briefing-wiki-page");
  await until(async () => opened.length > 0, "nothing was asked to open");
  assert.deepEqual(opened.at(-1), [{ world: `page:${day}` }, 204]);
});

test("h: Newest and back, idle and while one is made: nothing asked while hidden, followed on return", async () => {
  const shownBefore = await text("#newspanel-briefing-byline");
  await page.click("#newspanel-view-newest");
  await until(async () => await hidden("#newspanel-briefing"), "the block stayed on show");
  const from = Date.now();
  await sleep(2500);
  assert.deepEqual(asked.filter(([, , when]) => when >= from), [], "the block asked while hidden");
  await page.click("#newspanel-view-busiest");
  await until(async () => !(await hidden("#newspanel-briefing-out")), "the briefing did not show again");
  await until(async () => asked.some(([method, path, when]) => method === "GET" && path === "/api/briefing" && when >= from),
    "today's briefing was not asked for again");
  assert.ok(!asked.some(([method, , when]) => method === "POST" && when >= from), "a briefing was made again");
  assert.equal(await text("#newspanel-briefing-byline"), shownBefore);
  // Put away while one is being made: nothing is asked while hidden (no polling), and it is followed again on return.
  ollama.set({ delayMs: 4000 });
  await page.click("#newspanel-briefing-make");
  await until(async () => (await attr("#newspanel-briefing", "data-state")) === "working", "it did not start");
  await page.click("#newspanel-view-newest");
  await until(async () => await hidden("#newspanel-briefing"), "the block stayed on show");
  const away = Date.now();
  await sleep(2500);
  assert.deepEqual(asked.filter(([, , when]) => when >= away), [], "the block asked while hidden");
  await page.click("#newspanel-view-busiest");
  await until(async () => !(await hidden("#newspanel-briefing-wait"))
    && /seconds? so far\.$/.test(await text("#newspanel-briefing-wait")), "the wait line did not show again");
  await until(async () => (await attr("#newspanel-briefing", "data-state")) === "shown",
    "it was not followed to its end", 20000);
  await until(async () => (await text("#newspanel-briefing-said")) === READY, "the end was not said");
  ollama.set({ delayMs: 0 });
});

test("i: no page-policy violation, nothing left this PC, no error, never kept by the browser", async () => {
  assert.deepEqual(await page.evaluate(() => window.__policy), []);
  assert.deepEqual(external, [], "something left this PC");
  assert.deepEqual(unexpectedErrors(), [], "the page met an error");
  assert.ok(replies.length > 0);
  assert.deepEqual(replies.filter(([, , cache]) => cache !== "no-store"), [], "a briefing reply may be kept");
});
