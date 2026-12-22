// The World briefing, part 2 (docs/ARCHITECTURE.md, "World briefing (part 2)"): the real page in headless Edge
// against the real engine with --source fake, whose made-up news, press stories, alerts and World today give the
// facts, and a small fake Ollama on a free port (tests/window/fakeollama.mjs) in place of the local AI. No test here
// asks a real Ollama or any site.
//
//   a  the written view: the byline with how many were replaced, the opening line and every sentence with their
//      facts' numbers (a fact without a place: plain words, not a button), a replaced sentence marked with its
//      facts, Wikipedia's credit under a sentence about World today
//   b  In the press: the publishers' headlines word for word under the Greece theme, by the app; Read at; never in
//      the model's request nor in the day's file
//   c  a fact's number shows its place on the map; a fact without a place has plain words, not a button
//   d  Past briefings: a kept day, read only, its story without its headline, focus on the line above it; a day made
//      by the daily run says so; one whose text was set aside says so; Back to today (focus on the button); a bad
//      day refused
//   e  Stop: the model's request ends, "Stopped.", nothing kept
//   e2 a double-click on Make never stops it; a Stop that comes just after the end says the briefing is ready, not
//      the engine's refusal
//   h  more than a third of the sentences fail: the facts in the AI's order, with the line saying so
//   i  a favourite's plane hidden at its owner's request leaves the block at once, without a press of anything
//   f  the rows in Settings, News: how it is written, the daily run's time, the model; no new tab
//   g  no page-policy violation, nothing left this PC, no error, never kept by the browser, no id outside the block
//
// No test here clicks a link that would leave the PC: with --source fake the engine only notes what it would open.
// A data folder of its own (a COPY of the test map pack, deleted afterwards). Pictures go to tests/artifacts/briefing2/.
//
//   cd window && node --test --test-concurrency=1 --test-timeout=600000 ../tests/window/briefing2.test.mjs

import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { startFakeOllama } from "./fakeollama.mjs";
import {
  freePort, launchBrowser, openPage, shot, sleep, slidesSettled, startTestEngine, stopEngine, TEST_HOME,
} from "./harness.mjs";

const FOLDER = "briefing2";
const VIEWPORT = { width: 1366, height: 768 };
const NEWS = '#toolbar-left [data-layer="news"]';
const MODELS = [{ name: "qwen2.5:3b", size: 1_900_000_000 }, { name: "llama3.1:8b", size: 4_900_000_000 }];

const REPLACED_LINE = "The AI's sentence did not match its facts, so the facts are shown instead.";
const WIKI_CHANGED = "Text from Wikipedia, CC BY-SA 4.0, put in other words by the local AI on this PC.";
const PRESS_HEAD = "In the press";
const STOPPED = "Stopped.";
const BACK = "Back to today";
const DAILY_NOTE = "Only while the app is open, the PC is plugged in and News is on. Not if one was made already "
  + "that day. If the app opens later that day, it makes one then. A time that has already passed when you choose "
  + "it starts the next day.";
const SET_ASIDE = "Too many of the AI's sentences did not match their facts, so its text was set aside and the facts "
  + "are shown in its order instead.";
const READY = "The briefing is ready.";
const JET = "p:000b01";            // a fixed made-up plane of the fake fleet, never hidden by itself
// The made-up press stories that name Greece (engine/news/fake.py): only the app puts them under a theme.
const GREECE_PRESS = new Map([
  ["Greece: ferry crews strike for a second day, island sailings cancelled", "Example Shipping Daily"],
  ["Container volumes through Greece climb for a fifth month", "Example Freight Wire"],
  ["Greece and Norway sign a short-sea shipping agreement", "Example Shipping Daily"],
]);
const INVENTED = "A made-up figure of 977 ships.";

let port, home, engine, browser, page, external, errors, ollama;
const asked = [];
const replies = [];
const opened = [];

async function prepare(p) {
  await p.addInitScript(() => {
    window.__policy = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      window.__policy.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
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
const texts = (selector) => page.$$eval(selector, (all) => all.map((one) => one.textContent.replace(/\s+/g, " ").trim()));
const engineGet = (path) => page.evaluate(async (path) => {
  const reply = await fetch(path, { headers: { "X-MAATS-Page": "1" }, cache: "no-store" });
  return { status: reply.status, body: await reply.json().catch(() => null) };
}, path);
const engineBriefing = async () => (await engineGet("/api/briefing")).body.briefing;
const dayFiles = () => readdirSync(join(home, "briefings")).filter((name) => /^\d{4}-\d{2}-\d{2}\.json$/.test(name));

async function until(happened, complaint, ms = 15000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, typeof complaint === "function" ? await complaint() : complaint);
    await sleep(50);
  }
}

async function testRoute(body) {
  const answer = await page.evaluate(async (body) => {
    const reply = await fetch("/api/test/tldr", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    return reply.status;
  }, body);
  assert.equal(answer, 200, `the test route refused ${JSON.stringify(body)}`);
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

async function makeOne(ms = 20000) {
  const before = (await engineBriefing())?.made ?? 0;
  await page.click("#newspanel-briefing-make");
  await until(async () => ((await engineBriefing())?.made ?? 0) > before, "no briefing was made", ms);
  await until(async () => (await attr("#newspanel-briefing", "data-state")) === "shown"
    && !(await hidden("#newspanel-briefing-out")), "the briefing never showed", ms);
  return engineBriefing();
}

const unexpectedErrors = () => errors.filter((error) =>
  !/^409 for http:\/\/127\.0\.0\.1:\d+\/api\/briefing\/(make|stop)$/.test(error)
  && !/^40[04] for http:\/\/127\.0\.0\.1:\d+\/api\/briefing\/day\//.test(error)
  && !/Failed to load resource: the server responded with a status of (409|400|404)/.test(error));

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  home = mkdtempSync(join(tmpdir(), "maats-briefing2-"));
  cpSync(join(TEST_HOME, "packs"), join(home, "packs"), { recursive: true });
  ollama = await startFakeOllama({ models: MODELS });
  port = await freePort();
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  ({ page, external, errors } = await openPage(browser, port, VIEWPORT, prepare));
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

/** The facts the tests write about: the cyclone alert at sea, and World today's floods in Greece. */
let alert, greece, plain;

test("a: the written view: the byline, the sentences, their numbers, a replaced one, Wikipedia's credit", async () => {
  await newsLayer(true);
  await page.waitForSelector("#newspanel-list .news-row", { state: "attached" });
  await busiestView();
  // Once without Ollama, to learn the facts the app holds.
  await until(async () => (await engineState()).settings.briefing_mode === "written"
    || (await engineState()).settings.briefing_mode === undefined, "the briefing is not written by default");
  let briefing = await makeOne();
  for (let tries = 0; tries < 10 && !briefing.facts.some((fact) => fact.text.includes("Kalimera")); tries++) {
    await sleep(1000);         // World today comes a moment after News goes on
    briefing = await makeOne();
  }
  alert = briefing.facts.find((fact) => fact.kind === "alert" && fact.text.includes("TESTONE"));
  greece = briefing.facts.find((fact) => fact.kind === "world" && fact.text.includes("Kalimera"));
  // A fact without a place whose own sentence the checker passes (a sentence may hold at most 220 characters).
  plain = briefing.facts.find((fact) => fact.place === null && fact.kind !== "world" && fact.text.length <= 200)
    ?? briefing.facts.find((fact) => fact.place === null && fact.text.length <= 200);
  assert.ok(alert && greece && plain, `facts missing: ${briefing.facts.map((fact) => fact.text).join(" | ")}`);
  assert.ok(alert.place, "the cyclone alert has no place");
  assert.ok(alert.text.length <= 220 && greece.text.length <= 220);

  await testRoute({ ollama: ollama.url, forget: true });
  ollama.set({ answer: JSON.stringify({
    lead: { text: alert.text, facts: [alert.id] },
    themes: [
      { title: "Storms at sea", sentences: [{ text: alert.text, facts: [alert.id] },
        { text: INVENTED, facts: [alert.id] }] },
      { title: "Greece", sentences: [{ text: greece.text, facts: [greece.id] }] },
      { title: "Elsewhere", sentences: [{ text: plain.text, facts: [plain.id] }] },
    ],
  }) });
  briefing = await makeOne();
  assert.equal(briefing.mode, "written");
  assert.equal(briefing.replaced, 1);
  const body = ollama.generated().at(-1).body;
  assert.equal(body.options.num_predict, 1400);
  assert.match(await text("#newspanel-briefing-byline"), new RegExp("^Written by qwen2\\.5:3b on this PC from \\d+ facts "
    + "gathered at \\d{2}:\\d{2}\\. A machine summary; can be wrong\\. Not for decisions\\. "
    + "1 sentence was replaced by its facts\\.$"));
  // The opening line is the AI's sentence too: its words, then the numbers of its facts.
  assert.equal(await text("#newspanel-briefing-lead .news-briefing-text"), alert.text);
  assert.deepEqual(await texts("#newspanel-briefing-lead .news-briefing-cite"), briefing.lead.facts);
  assert.equal(briefing.lead.replaced, false);
  assert.deepEqual(await texts("#newspanel-briefing-themes h4"), ["Storms at sea", "Greece", "Elsewhere"]);
  assert.equal(await page.locator("#newspanel-briefing-themes .news-briefing-line").count(), 4);
  assert.deepEqual(await texts("#newspanel-briefing-themes .news-briefing-text"), [alert.text, greece.text, plain.text]);
  for (const cite of await texts("#newspanel-briefing-themes .news-briefing-cite")) assert.match(cite, /^F\d{2}$/);
  // Every sentence shown carries the numbers of its facts.
  const lines = page.locator("#newspanel-briefing-themes li.news-briefing-line:not(.news-briefing-replaced)");
  assert.equal(await lines.count(), 3);
  for (let i = 0; i < 3; i++) {
    const line = lines.nth(i);
    const cited = (await line.getAttribute("data-facts")).split(" ");
    assert.deepEqual(await line.locator(".news-briefing-cite").allTextContents(), cited);
  }
  // A fact without a place: its number is plain words with its source, date and age, not a button.
  const plainCite = `#newspanel-briefing-themes .news-briefing-cite[data-fact="${plain.id}"]`;
  assert.equal(await page.locator(plainCite).count(), 1);
  assert.equal(await page.locator(plainCite).evaluate((node) => node.tagName), "SPAN");
  assert.equal(await page.getAttribute(plainCite, "data-tip"), `${plain.id} · ${plain.source} · ${plain.date}, ${plain.age}.`);
  // The sentence with a number of its own: never shown; its fact instead, marked.
  assert.ok(!(await text("#newspanel-briefing")).includes("977"), "the invented number was shown");
  const replaced = page.locator("#newspanel-briefing-themes li.news-briefing-replaced");
  assert.equal(await replaced.count(), 1);
  assert.equal(await replaced.locator(".news-briefing-replaced-note").textContent(), REPLACED_LINE);
  assert.deepEqual(await replaced.locator(".news-briefing-sentence").allTextContents(), [alert.text]);
  // A sentence about World today carries Wikipedia's credit, saying the AI put it in other words.
  const greeceLine = page.locator(`#newspanel-briefing-themes li.news-briefing-line[data-facts="${greece.id}"]`);
  assert.equal(await greeceLine.locator(".news-briefing-credit").textContent(), WIKI_CHANGED);
  await pointerAway();
  await shot(page, FOLDER, "a-written", page.locator("#newspanel"));
});

test("b: In the press: the headlines under Greece by the app, Read at; never given to the AI nor kept", async () => {
  const theme = page.locator("#newspanel-briefing-themes .news-briefing-theme").nth(1);
  assert.equal(await theme.locator(".news-briefing-press h5").textContent(), PRESS_HEAD);
  const stories = theme.locator(".news-briefing-story");
  const count = await stories.count();
  assert.ok(count >= 1 && count <= 3, `${count} stories under Greece`);
  for (let i = 0; i < count; i++) {
    const story = stories.nth(i);
    const headline = await story.locator(".news-briefing-headline").textContent();
    assert.ok(GREECE_PRESS.has(headline), `not a Greece story: ${headline}`);
    const publisher = GREECE_PRESS.get(headline);
    assert.match(await story.locator(".news-briefing-story-by").textContent(),
      new RegExp(`^${publisher}, (under an hour old|\\d+ hours? old|from today)$`));
    assert.equal(await story.locator(".news-briefing-read").textContent(), `Read at ${publisher}`);
  }
  assert.equal(await hidden("#newspanel-briefing-press-note"), false);
  const first = stories.first();
  const n = Number(await first.getAttribute("data-press"));
  const day = (await engineBriefing()).day;
  await first.locator(".news-briefing-read").click();
  await until(async () => opened.some(([body]) => body?.briefing === `${day}/press:${n}`), "the story was not opened");
  assert.deepEqual(opened.at(-1), [{ briefing: `${day}/press:${n}` }, 204]);
  // Never given to the model, never written to the day's file.
  const request = JSON.stringify(ollama.generated());
  const files = readdirSync(join(home, "briefings")).map((name) => readFileSync(join(home, "briefings", name), "utf8"))
    .join("\n");
  for (const headline of GREECE_PRESS.keys()) {
    assert.ok(!request.includes(headline), `the AI was given "${headline}"`);
    assert.ok(!files.includes(headline), `"${headline}" was written to a file`);
  }
  await pointerAway();
  await shot(page, FOLDER, "b-press", theme);
});

test("c: a fact's number shows its place on the map; a fact without a place has no button", async () => {
  const cite = page.locator(`#newspanel-briefing-themes button.news-briefing-cite[data-fact="${alert.id}"]`).first();
  assert.match(await cite.getAttribute("data-tip"), new RegExp(`Press to show .+ on the map\\.$`));
  await cite.click();
  await until(async () => (await page.evaluate(() => window.__maats.places.shown()))?.label === alert.place.name,
    "the place was not shown");
  const shown = await page.evaluate(() => window.__maats.places.shown());
  assert.ok(Math.abs(shown.lat - alert.place.lat) < 0.01 && Math.abs(shown.lon - alert.place.lon) < 0.01);
  await until(async () => {
    const center = await page.evaluate(() => window.__maats.map.getCenter());
    const [lat, lon] = alert.place.bbox
      ? [(alert.place.bbox[1] + alert.place.bbox[3]) / 2, (alert.place.bbox[0] + alert.place.bbox[2]) / 2]
      : [alert.place.lat, alert.place.lon];
    return Math.abs(center.lat - lat) < 2 && Math.abs(center.lng - lon) < 2;
  }, "the map did not go to the place", 10000);
  // In the full list, each fact with a place has Show on the map; one without has none.
  await page.click("#newspanel-briefing-all");
  assert.equal(await page.locator(`#newspanel-briefing-sheet li[data-fact="${plain.id}"] .news-briefing-map`).count(), 0);
  const map = page.locator(`#newspanel-briefing-sheet li[data-fact="${alert.id}"] .news-briefing-map`);
  assert.equal(await map.textContent(), "Show on the map");
  assert.equal(await map.getAttribute("data-tip"), `Show ${alert.place.name} on the map`);
  await page.click("#newspanel-briefing-all");
});

test("d: Past briefings: a kept day read only, its story without a headline; Back to today; a bad day refused", async () => {
  const today = await engineBriefing();
  const at = new Date(today.made * 1000);
  at.setDate(at.getDate() - 1);
  const pad = (n) => String(n).padStart(2, "0");
  const yesterday = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
  // Yesterday's file, made from today's as kept (its press stories keep only their link and publisher).
  const kept = JSON.parse(readFileSync(join(home, "briefings", `${today.day}.json`), "utf8"));
  assert.ok(kept.press.length > 0 && kept.press.every((entry) => !("title" in entry)), "a headline was kept");
  writeFileSync(join(home, "briefings", `${yesterday}.json`),
    JSON.stringify({ ...kept, day: yesterday, made: kept.made - 86400, gathered: kept.gathered - 86400 }));
  // The day before: made by the daily run, its written text set aside (the facts in the AI's order).
  at.setDate(at.getDate() - 1);
  const twoDays = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
  writeFileSync(join(home, "briefings", `${twoDays}.json`), JSON.stringify({
    ...kept, day: twoDays, made: kept.made - 2 * 86400, gathered: kept.gathered - 2 * 86400, by: "daily",
    why: "written-discarded", replaced: 0, left_out: 0, lead: null,
    themes: kept.themes.map((theme) => ({ ...theme, sentences: [] })),
  }));
  const before = asked.length;
  await page.click("#newspanel-briefing-past");
  assert.equal(await attr("#newspanel-briefing-past", "aria-expanded"), "true");
  await until(async () => (await page.locator("#newspanel-briefing-days .news-briefing-day").count()) > 0,
    "no past day was listed");
  assert.ok(asked.slice(before).some(([method, path]) => method === "GET" && path === "/api/briefing/days"));
  // Today is not in the list: it is the view itself.
  assert.deepEqual(await page.$$eval("#newspanel-briefing-days .news-briefing-day", (all) =>
    all.map((one) => one.dataset.day)), [yesterday, twoDays]);
  const rows = await texts("#newspanel-briefing-days .news-briefing-day");
  assert.match(rows[0], /^\d{1,2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2} · qwen2\.5:3b · 1 sentence replaced$/);
  // The model is named, but the row says its text was set aside.
  assert.match(rows[1], /^\d{1,2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2} · qwen2\.5:3b · the AI's text set aside · daily run$/);
  await page.click(`#newspanel-briefing-days .news-briefing-day[data-day="${twoDays}"]`);
  await until(async () => (await attr("#newspanel-briefing", "data-view")) === "past", "the past day did not show");
  assert.equal(await page.evaluate(() => document.activeElement?.id), "newspanel-briefing-viewing");
  assert.match(await text("#newspanel-briefing-by"), /^Made at \d{2}:\d{2} by the daily run\.$/);
  assert.equal(await hidden("#newspanel-briefing-by"), false);
  assert.equal(await text("#newspanel-briefing-why"), SET_ASIDE);
  assert.equal(await page.locator("#newspanel-briefing-themes .news-briefing-text").count(), 0);
  assert.ok(await page.locator("#newspanel-briefing-themes .news-briefing-fact").count() > 0);
  const viewingTwo = await text("#newspanel-briefing-viewing");
  await page.click(`#newspanel-briefing-days .news-briefing-day[data-day="${yesterday}"]`);
  await until(async () => (await text("#newspanel-briefing-viewing")) !== viewingTwo, "yesterday did not show");
  assert.equal(await page.evaluate(() => document.activeElement?.id), "newspanel-briefing-viewing");
  assert.equal(await hidden("#newspanel-briefing-by"), true);
  assert.match(await text("#newspanel-briefing-viewing"), /^A past briefing, from .+\. It is shown as it was kept\.$/);
  assert.equal(await hidden("#newspanel-briefing-back"), false);
  assert.equal(await text("#newspanel-briefing-back"), BACK);
  const story = page.locator("#newspanel-briefing-themes .news-briefing-story").first();
  const publisher = await story.locator(".news-briefing-headline").textContent();
  assert.match(publisher, /^A story from Example (Shipping Daily|Freight Wire)$/);
  assert.equal(await story.locator(".news-briefing-story-by").count(), 0);
  assert.equal(await hidden("#newspanel-briefing-press-note"), true);
  const n = Number(await story.getAttribute("data-press"));
  await story.locator(".news-briefing-read").click();
  await until(async () => opened.some(([body]) => body?.briefing === `${yesterday}/press:${n}`),
    "the past story was not opened");
  assert.deepEqual(opened.at(-1), [{ briefing: `${yesterday}/press:${n}` }, 204]);
  await pointerAway();
  await shot(page, FOLDER, "d-past", page.locator("#newspanel"));
  await page.click("#newspanel-briefing-back");
  assert.equal(await attr("#newspanel-briefing", "data-view"), "today");
  assert.equal(await page.evaluate(() => document.activeElement?.id), "newspanel-briefing-make");
  assert.equal(await hidden("#newspanel-briefing-viewing"), true);
  assert.equal(await hidden("#newspanel-briefing-back"), true);
  assert.equal(await hidden("#newspanel-briefing-make"), false);
  assert.deepEqual(await texts("#newspanel-briefing-themes .news-briefing-text"), [alert.text, greece.text, plain.text]);
  assert.equal((await engineGet("/api/briefing/day/2026-13-01")).status, 400);
  assert.equal((await engineGet("/api/briefing/day/1999-01-01")).status, 404);
  await page.click("#newspanel-briefing-past");
  assert.equal(await attr("#newspanel-briefing-past", "aria-expanded"), "false");
  assert.equal(await hidden("#newspanel-briefing-days"), true);
});

test("e: Stop ends the model's request, says Stopped., and keeps nothing", async () => {
  const made = (await engineBriefing()).made;
  const files = dayFiles().map((name) => [name, readFileSync(join(home, "briefings", name), "utf8")]);
  const aborted = ollama.aborted;
  ollama.set({ delayMs: 20000 });
  const asking = ollama.generated().length;
  await page.click("#newspanel-briefing-make");
  await until(async () => (await text("#newspanel-briefing-make")) === "Stop", "the button did not become Stop");
  await until(async () => ollama.generated().length > asking, "the model was never asked");
  assert.equal(await attr("#newspanel-briefing-make", "data-tip"), "Stop making the briefing. Nothing of it is kept.");
  // A press counts from a moment after the start (so a double-click never stops it at once).
  await until(async () => (await attr("#newspanel-briefing-make", "aria-disabled")) === "false",
    "Stop never became pressable", 3000);
  const pressed = Date.now();
  await page.click("#newspanel-briefing-make");
  await until(async () => (await text("#newspanel-briefing-said")) === STOPPED, "Stopped. was not said", 3000);
  assert.ok(Date.now() - pressed < 3000);
  await until(async () => ollama.aborted === aborted + 1, "the model's request did not end", 3000);
  assert.equal((await engineGet("/api/briefing/make")).body.job.state, "stopped");
  assert.equal((await engineBriefing()).made, made);
  assert.deepEqual(dayFiles().map((name) => [name, readFileSync(join(home, "briefings", name), "utf8")]), files);
  assert.equal(await text("#newspanel-briefing-make"), "Make it again");
  assert.equal(await hidden("#newspanel-briefing-wait"), true);
  ollama.set({ delayMs: 0 });
});

test("e2: a double-click on Make never stops it; a Stop just after the end says the briefing is ready", async () => {
  const stops = () => asked.filter(([method, path]) => method === "POST" && path === "/api/briefing/stop").length;
  // A double-click: the second click lands while the briefing is starting. It is made, not stopped.
  ollama.set({ delayMs: 1500 });
  const before = stops();
  const made = (await engineBriefing()).made;
  // Two clicks 150 ms apart, as a quick double-click gives (sent by the page itself, so that nothing waits between).
  await page.evaluate(() => new Promise((resolve) => {
    const button = document.getElementById("newspanel-briefing-make");
    button.click();
    setTimeout(() => { button.click(); resolve(); }, 150);
  }));
  await until(async () => ((await engineBriefing())?.made ?? 0) > made, "the double-clicked briefing was not made");
  await until(async () => (await text("#newspanel-briefing-said")) === READY, "it was not said ready");
  assert.equal(stops(), before, "a double-click sent Stop");
  assert.equal((await engineGet("/api/briefing/make")).body.job.state, "done");
  // Stop pressed after the engine has finished, before this window's next look: it says how it ended.
  ollama.set({ delayMs: 0 });
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let holding = true;
  const held = async (route) => {
    if (route.request().method() === "GET" && holding) await gate;
    await route.continue();
  };
  await page.route((url) => url.pathname === "/api/briefing/make", held);
  try {
    const file = join(home, "briefings", `${(await engineBriefing()).day}.json`);
    const madeBefore = JSON.parse(readFileSync(file, "utf8")).made;
    await page.click("#newspanel-briefing-make");
    await until(async () => (await text("#newspanel-briefing-make")) === "Stop", "the button did not become Stop");
    await until(async () => (await attr("#newspanel-briefing-make", "aria-disabled")) === "false", "Stop not ready", 3000);
    await until(async () => JSON.parse(readFileSync(file, "utf8")).made > madeBefore, "the engine did not finish");
    const answered = replies.length;
    await page.click("#newspanel-briefing-make");
    await until(async () => replies.slice(answered).some(([path, status]) => path === "/api/briefing/stop"
      && status === 409), "Stop was not refused");
    holding = false;
    release();
    await until(async () => (await text("#newspanel-briefing-said")) === READY,
      async () => `it said "${await text("#newspanel-briefing-said")}"`, 5000);
    await sleep(1500);         // and nothing says otherwise afterwards
    assert.equal(await text("#newspanel-briefing-said"), READY);
    assert.equal(await text("#newspanel-briefing-make"), "Make it again");
  } finally {
    holding = false;
    release();
    await page.unroute((url) => url.pathname === "/api/briefing/make", held);
  }
});

test("h: more than a third of the sentences fail: the facts in the AI's order, with one line saying so", async () => {
  ollama.set({ answer: JSON.stringify({
    lead: { text: "", facts: [] },
    themes: [{ title: "Storms at sea", sentences: [{ text: INVENTED, facts: [alert.id] },
      { text: "Another made-up 978 ships.", facts: [alert.id] }, { text: alert.text, facts: [alert.id] }] }],
  }) });
  const briefing = await makeOne();
  assert.equal(briefing.why, "written-discarded");
  assert.equal(await text("#newspanel-briefing-why"), SET_ASIDE);
  assert.equal(await page.locator("#newspanel-briefing-themes .news-briefing-text").count(), 0);
  assert.equal(await page.locator("#newspanel-briefing-themes .news-briefing-line").count(), 0);
  assert.deepEqual(await page.$$eval("#newspanel-briefing-themes .news-briefing-fact", (all) =>
    all.map((one) => one.dataset.fact)), [alert.id]);
  assert.match(await text("#newspanel-briefing-byline"), /Not for decisions\.$/);
  const shown = await text("#newspanel-briefing");
  assert.ok(!shown.includes("977") && !shown.includes("978"), "an invented number was shown");
});

test("i: a favourite's plane hidden at its owner's request leaves the block at once", async () => {
  await testRoute({ ollama: null });            // the plain list: every fact, each with Show on the map
  const planes = '#toolbar-left [data-layer="planes"]';
  if ((await attr(planes, "aria-pressed")) !== "true") await page.click(planes);
  await until(async () => (await engineState()).layers.planes === true, "the Planes layer did not go on");
  const star = () => page.evaluate(async (id) => (await fetch("/api/favourites", {
    method: "POST", headers: { "Content-Type": "application/json", "X-MAATS-Page": "1" }, body: JSON.stringify({ id }),
  })).status, JET);
  await until(async () => [201, 409].includes(await star()), "the plane could not be starred", 30000);
  let favourite = null;
  await until(async () => {
    favourite = (await makeOne()).facts.find((fact) => fact.kind === "favourite");
    return favourite !== undefined && favourite.place !== null;
  }, "no favourite's fact with a place", 40000);
  const item = `#newspanel-briefing-sheet li[data-fact="${favourite.id}"]`;
  assert.equal(await page.locator(`${item} .news-briefing-map`).count(), 1);
  await page.evaluate(async (id) => fetch("/api/test/favourites", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ hide: id }),
  }), JET);
  // Nothing pressed: the block asks again when the favourites change, and the fact is gone.
  await until(async () => !(await text("#newspanel-briefing")).includes(favourite.text),
    "the hidden plane's fact stayed on show", 5000);
  assert.ok(!(await engineBriefing()).facts.some((fact) => fact.kind === "favourite"));
  await page.evaluate(async (id) => fetch("/api/test/favourites", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ show: id }),
  }), JET);
  await page.evaluate(async (id) => fetch(`/api/favourites/${encodeURIComponent(id)}`, {
    method: "DELETE", headers: { "X-MAATS-Page": "1" },
  }), JET);
  await page.click(planes);
  await until(async () => (await engineState()).layers.planes === false, "the Planes layer did not go off");
  await testRoute({ ollama: ollama.url });
});

test("f: the rows in Settings, News: how it is written, the daily run, the model; no new tab", async () => {
  await page.click("#settings-open");
  await page.waitForSelector("#settings-panel", { state: "visible" });
  await page.click("#settings-tab-news");
  await page.waitForSelector("#settings-briefing-mode", { state: "visible" });
  assert.equal(await page.locator("[id^='settings-tab-']").count(), 8);
  assert.equal(await page.inputValue("#settings-briefing-mode"), "written");
  await page.selectOption("#settings-briefing-mode", "facts");
  await until(async () => (await engineState()).settings.briefing_mode === "facts", "the mode was not saved");
  await page.selectOption("#settings-briefing-mode", "written");
  await until(async () => (await engineState()).settings.briefing_mode === "written", "the mode was not saved back");
  const choices = await page.$$eval("#settings-briefing-daily option", (all) => all.map((one) => [one.value, one.textContent]));
  assert.equal(choices.length, 49);
  assert.deepEqual(choices[0], ["", "Off"]);
  assert.ok(choices.some(([value]) => value === "07:00"));
  assert.equal(await page.inputValue("#settings-briefing-daily"), "");
  await page.selectOption("#settings-briefing-daily", "07:00");
  await until(async () => (await engineState()).settings.briefing_daily === "07:00", "the time was not saved");
  await page.selectOption("#settings-briefing-daily", "");
  await until(async () => (await engineState()).settings.briefing_daily === "", "Off was not saved");
  assert.equal(await text("#settings-briefing-daily-note"), DAILY_NOTE);
  assert.match(await text("#settings-briefing-model"), /^The briefing uses the TL;DR model above: /);
  await pointerAway();
  await shot(page, FOLDER, "f-settings", page.locator("#settings-panel"));
  await page.click("#settings-close");
  await page.waitForSelector("#settings-panel", { state: "hidden" });
});

test("g: no page-policy violation, nothing left this PC, no error, never kept, no id outside the block", async () => {
  assert.deepEqual(await page.evaluate(() => window.__policy), []);
  assert.deepEqual(external, [], "something left this PC");
  assert.deepEqual(unexpectedErrors(), [], "the page met an error");
  assert.ok(replies.length > 0);
  assert.deepEqual(replies.filter(([, , cache]) => cache !== "no-store"), [], "a briefing reply may be kept");
  assert.equal(await page.evaluate(() => [...document.querySelectorAll("[id^='newspanel-briefing']")]
    .filter((node) => !document.getElementById("newspanel-briefing").contains(node)).length), 0);
});
