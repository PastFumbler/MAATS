// Watched areas, part 2 (docs/ARCHITECTURE.md, "Watched areas (part 2)"): an area's summary, in the real page in
// headless Edge against the real engine with --source fake, whose made-up news names made-up places, and a small
// fake Ollama on a free port (tests/window/fakeollama.mjs) in place of the local AI. No test here asks a real Ollama
// or any site.
//
//   a. without the local AI: "Write a summary" inside the open row gives the plain list of the area's facts
//   b. written by the AI: the wait line and Stop while it works, then the line that says who wrote it, the opening
//      line and the sentences with their facts' numbers; the area's name and the headlines never reach the AI, and
//      no headline is written to disk
//   c. "New in the press": the headlines word for word under the summary, put there by the app; one opens in the item
//      view, and back from it the keyboard is on its row under the summary
//   d. a count's number lists the stories it counts; Show the facts; a fact's place shows on the map
//   d2. a favourite's number under a sentence (no notice, no stories) shows its place on the map
//   e. an official fact's "Open the notice" opens it in the item view; back, the keyboard is on that button
//   f. Stop: the model's request ends, "Stopped.", the earlier summary is kept
//   g. a summary being written for another area: Write in this one is refused with the engine's words and stays
//      Write; Write in the area being written is refused and the row follows that job; reopened, it follows it too
//   g2. a summary started elsewhere while its row is open is found at the next refresh of the news, with its Stop
//   h. the row in Settings, News: "Write area summaries when the app opens", off at first; no new tab
//   i. a new shape and Remove take the area's summary file away
//   j. no page-policy violation, nothing left this PC, no error, never kept by the browser, no id in the summary
//
// A data folder of its own (a COPY of the test map pack, deleted afterwards). Every headline and place here is made
// up. Screenshots go to tests/artifacts/watchedareas2/.
//
//   cd window && node --test --test-concurrency=1 --test-timeout=600000 ../tests/window/watchedareas2.test.mjs

import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { startFakeOllama } from "./fakeollama.mjs";
import {
  freePort, launchBrowser, openPage, shot, sleep, slidesSettled, startTestEngine, stopEngine, TEST_HOME,
} from "./harness.mjs";

const FOLDER = "watchedareas2";
const VIEWPORT = { width: 1366, height: 768 };
const NEWS = '#toolbar-left [data-layer="news"]';
const MODELS = [{ name: "qwen2.5:3b", size: 1_900_000_000 }, { name: "llama3.1:8b", size: 4_900_000_000 }];
const ROTTERDAM = "Rotterdam port";
const BENGAL = "Bay of Bengal";
const NORTH = "North Sea to Finland";
const JET = "p:000b01";            // a fixed made-up plane of the fake fleet (near Helsinki), never hidden by itself

const WRITE = "Write a summary";
const AGAIN = "Write it again";
const NOTE = "A short summary of what is new here, written by the local AI on this PC from official notices, the "
  + "app's own counts and where your favourites in the area are. Headlines are never given to the AI.";
const TIP = "Let the local AI on this PC write a short summary of what is new in this area.";
const READY = "The summary is ready.";
const READY_PLAIN = "The summary is ready, as a plain list of facts.";
const PRESS_HEAD = "New in the press";
const PRESS_NOTE = "Headlines are shown as their publishers wrote them, put here by the app, not by the AI.";
const KEPT = "The latest summary of each area is kept on this PC for 14 days, without any headline.";
const SETTING = "Write area summaries when the app opens";
const SETTING_NOTE = "For each watched area with new items, once each time the app opens. Only while the PC is "
  + "plugged in, News is on and the local AI is free.";
const STEP_SAID = /^(Gathering the facts|Asking Ollama on this PC|The local AI is writing|Checking the AI's text|Saving the summary)\.$/;
const BUSY_SAME = "A summary is being written already. Please wait for it to finish.";
const WAIT = /^(Gathering the facts|Asking Ollama on this PC|The local AI is writing|Checking the AI's text|Saving the summary): \d+ seconds? so far\.$/;

let port, home, engine, browser, page, external, errors, ollama;
/** Each answer of the watched areas' routes: path, status, Cache-Control. */
const replies = [];
const opened = [];

async function prepare(p) {
  await p.addInitScript(() => {
    window.__policy = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      window.__policy.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
  });
  p.on("response", (response) => {
    const path = new URL(response.url()).pathname;
    if (path.startsWith("/api/areas")) replies.push([path, response.status(), response.headers()["cache-control"] ?? ""]);
    if (path === "/api/open") opened.push([response.request().postDataJSON(), response.status()]);
  });
}

// ---------------------------------------------------------------- helpers

const text = async (selector) => ((await page.textContent(selector)) ?? "").replace(/\s+/g, " ").trim();
const texts = (selector) => page.$$eval(selector, (all) => all.map((one) => one.textContent.replace(/\s+/g, " ").trim()));
const attr = (selector, name) => page.getAttribute(selector, name);
const hidden = async (selector) => { await slidesSettled(page); return page.isHidden(selector); };
const engineState = () => page.evaluate(async () => (await (await fetch("/api/state")).json()));
const pointerAway = () => page.mouse.move(30, 700);
const rowOf = (name) => `#newspanel-watch-list .news-watch-area:has(.news-watch-name:text-is("${name}"))`;
const part = (name) => `${rowOf(name)} .news-watch-summary`;
const write = (name) => `${part(name)} .news-watch-write`;
const pageAsk = (method, path, body) => page.evaluate(async ([method, path, body]) => {
  const headers = { "X-MAATS-Page": "1" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const reply = await fetch(path, { method, headers, cache: "no-store",
    body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: reply.status, body: await reply.json().catch(() => null) };
}, [method, path, body]);
const areaId = async (name) => (await pageAsk("GET", "/api/areas")).body.areas.find((area) => area.name === name)?.id;
const summaryOf = async (name) => (await pageAsk("GET", `/api/areas/${await areaId(name)}/summary`)).body.summary;
const jobOf = async (name) => (await pageAsk("GET", `/api/areas/${await areaId(name)}/summary/make`)).body.job;
const files = () => (existsSync(join(home, "area-summaries")) ? readdirSync(join(home, "area-summaries")) : []);
const kept = () => files().map((name) => readFileSync(join(home, "area-summaries", name), "utf8")).join("\n");

async function until(happened, complaint, ms = 15000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, typeof complaint === "function" ? await complaint() : complaint);
    await sleep(50);
  }
}

async function testRoute(body) {
  const status = await page.evaluate(async (body) => (await fetch("/api/test/tldr", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  })).status, body);
  assert.equal(status, 200, `the test route refused ${JSON.stringify(body)}`);
}

async function addNews(kinds) {
  const status = await page.evaluate(async (kinds) => (await fetch("/api/test/news", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ add: kinds }),
  })).status, kinds);
  assert.equal(status, 200);
}

async function newsLayer(on) {
  if ((await attr(NEWS, "aria-pressed")) !== String(on)) {
    await pointerAway();
    await page.keyboard.press("n");
  }
  await until(async () => (await engineState()).layers.news === on, `the News layer did not go ${on ? "on" : "off"}`);
}

async function openRow(name) {
  const open = `${rowOf(name)} .news-watch-open`;
  if ((await attr(open, "aria-expanded")) !== "true") await page.click(open);
  await until(async () => (await page.locator(write(name)).count()) === 1, "the summary part did not come");
}

/** Presses the row's Write button and waits for the job to end and the block to say so. */
async function writeIt(name, said, ms = 20000) {
  const before = (await summaryOf(name))?.made ?? 0;
  await page.click(write(name));
  await until(async () => ((await summaryOf(name))?.made ?? 0) > before, "no summary was made", ms);
  await until(async () => (await text("#newspanel-watch-said")) === said,
    async () => `the block says "${await text("#newspanel-watch-said")}"`, ms);
  return summaryOf(name);
}

const unexpectedErrors = () => errors.filter((error) =>
  // The refusals the tests ask for (one at a time), by the page itself (its id's colon written %3A) or by a test.
  !/^409 for http:\/\/127\.0\.0\.1:\d+\/api\/areas\/a(:|%3A)[0-9a-f]{12}\/summary\/(make|stop)$/.test(error)
  && !/Failed to load resource: the server responded with a status of 409/.test(error)
  && !/^404 for .*\/api\/photo/.test(error));

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  home = mkdtempSync(join(tmpdir(), "maats-watchedareas2-"));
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

/** The facts the tests write about (from the engine's own answer). */
let count, named;

test("a: without the local AI, Write a summary gives the plain list of the area's facts", async () => {
  await newsLayer(true);
  await until(async () => !(await hidden("#newspanel-watch")), "the block did not show");
  for (const [name, box] of [[ROTTERDAM, [3.6, 51.1, 5.4, 52.4]], [BENGAL, [84, 11, 92, 19]]]) {
    assert.equal((await pageAsk("POST", "/api/areas", { name, shape: { box } })).status, 201);
  }
  await addNews(["notice", "notice", "severe"]);
  await until(async () => (await page.locator(rowOf(ROTTERDAM)).count()) === 1
    && (await text(`${rowOf(ROTTERDAM)} .news-watch-count`)) === "2 new items",
  async () => `the row says ${await page.locator(rowOf(ROTTERDAM)).count() ? await text(`${rowOf(ROTTERDAM)} .news-watch-count`) : "nothing"}`,
  20000);
  await openRow(ROTTERDAM);
  assert.equal(await text(write(ROTTERDAM)), WRITE);
  assert.equal(await attr(write(ROTTERDAM), "data-tip"), TIP);
  assert.equal(await text(`${part(ROTTERDAM)} .news-watch-small`), NOTE);
  assert.equal(ollama.generated().length, 0);
  // No Ollama yet (the made-up engine has none till a test gives it one): the plain list.
  const summary = await writeIt(ROTTERDAM, READY_PLAIN);
  assert.equal(summary.written, false);
  assert.equal(summary.why, "ollama-absent");
  assert.equal(await text(write(ROTTERDAM)), AGAIN);
  assert.match(await text(`${part(ROTTERDAM)} .news-watch-summary-by`), new RegExp(`^\\d+ facts? about ${ROTTERDAM} `
    + "since \\d{2}:\\d{2}, from what the app holds\\. Made at \\d{2}:\\d{2}\\. Ollama is not running on this PC\\. "
    + "Start it, then press Write it again\\. Off when it was made, so not in this summary: Hazards and Travel "
    + "advice\\.$"));
  // The layers that give facts but were off are named, so the reader knows what is not in it.
  assert.deepEqual(summary.off, ["hazards", "advisories"]);
  assert.deepEqual(await texts(`${part(ROTTERDAM)} .news-briefing-sentence`), summary.facts.map((fact) => fact.text));
  count = summary.facts.find((fact) => fact.kind === "count" && fact.stories.length >= 2);
  named = summary.facts.find((fact) => fact.kind === "count" && fact.place);
  assert.ok(count && named, `facts missing: ${summary.facts.map((fact) => fact.text).join(" | ")}`);
  assert.equal(count.text, "2 new news stories were found in this area.");
  assert.equal(named.place.name, "Port of Rotterdam");
  assert.equal(await text(`${part(ROTTERDAM)} .news-watch-kept`), KEPT);
  await pointerAway();
  await shot(page, FOLDER, "a-plain", page.locator("#newspanel-watch"));
});

test("b: written by the AI: the wait, then the byline, the sentences and their numbers; no headline reaches it", async () => {
  await testRoute({ ollama: ollama.url, forget: true });
  ollama.set({ delayMs: 3000, answer: JSON.stringify({ lead: { text: count.text, facts: [count.id] },
    sentences: [{ text: named.text, facts: [named.id] }] }) });
  const before = (await summaryOf(ROTTERDAM)).made;
  // The block's own line, always on the page, is where a screen reader hears each step as it changes.
  assert.equal(await attr("#newspanel-watch-said", "role"), "status");
  await page.click(write(ROTTERDAM));
  // While it works: Stop, and the wait line (its time kept fresh in place); its step is said in the block's line.
  await until(async () => (await text(write(ROTTERDAM))) === "Stop", "the button did not turn into Stop");
  await until(async () => (await page.locator(`${part(ROTTERDAM)} .news-watch-summary-wait`).count()) === 1,
    "no wait line");
  assert.match(await text(`${part(ROTTERDAM)} .news-watch-summary-wait`), WAIT);
  const heard = [];
  await until(async () => {
    const said = await text("#newspanel-watch-said");
    if (said && heard[heard.length - 1] !== said) heard.push(said);
    return said === READY;
  }, async () => `it did not say it is ready: ${JSON.stringify(heard)}`, 20000);
  assert.ok((await summaryOf(ROTTERDAM)).made > before, "no summary was made");
  assert.equal(heard[0], "Gathering the facts.", JSON.stringify(heard));
  assert.ok(heard.includes("The local AI is writing."), JSON.stringify(heard));
  for (const said of heard.slice(0, -1)) assert.match(said, STEP_SAID);
  const summary = await summaryOf(ROTTERDAM);
  assert.equal(summary.written, true);
  assert.equal(summary.model, "qwen2.5:3b");
  assert.match(await text(`${part(ROTTERDAM)} .news-watch-summary-by`), new RegExp("^Written by qwen2\\.5:3b on this "
    + `PC from \\d+ facts about ${ROTTERDAM} since \\d{2}:\\d{2}\\. A machine summary; can be wrong\\. Not for `
    + "decisions\\. No sentence was replaced\\. Made at \\d{2}:\\d{2}\\. Off when it was made, so not in this summary: "
    + "Hazards and Travel advice\\.$"));
  assert.equal(await text(`${part(ROTTERDAM)} .news-watch-summary-lead .news-briefing-text`), count.text);
  assert.deepEqual(await texts(`${part(ROTTERDAM)} .news-watch-summary-lead .news-briefing-cite`), [count.id]);
  assert.deepEqual(await texts(`${part(ROTTERDAM)} .news-briefing-lines .news-briefing-text`), [named.text]);
  assert.deepEqual(await texts(`${part(ROTTERDAM)} .news-briefing-lines .news-briefing-cite`), [named.id]);
  assert.equal(await text(write(ROTTERDAM)), AGAIN);
  // What the AI was given: facts only; never the area's name, a headline or a publisher.
  const request = JSON.stringify(ollama.generated());
  const kept_ = kept();
  assert.ok(!request.includes(ROTTERDAM), "the area's name was given to the AI");
  for (const entry of summary.press) {
    assert.match(entry.row.title, /^Test notice \d+: fog delays pilot boarding at the Port of Rotterdam$/);
    assert.ok(!request.includes(entry.row.title), "a headline was given to the AI");
    assert.ok(!request.includes(entry.row.source), "a publisher was given to the AI");
    assert.ok(!kept_.includes(entry.row.title), "a headline was written to disk");
  }
  assert.equal(files().length, 1);
  assert.ok(!kept_.includes('"title"'));
  await pointerAway();
  await shot(page, FOLDER, "b-written", page.locator("#newspanel-watch"));
});

test("c: New in the press: the headlines word for word under the summary; back from one, the keyboard is on it", async () => {
  const summary = await summaryOf(ROTTERDAM);
  assert.equal(await text(`${part(ROTTERDAM)} .news-watch-summary-press h5`), PRESS_HEAD);
  const rows = `${part(ROTTERDAM)} [data-list="summary-press"] .news-row`;
  const shown = await texts(`${rows} .news-title`);
  assert.deepEqual(shown, summary.under.map((n) => summary.press.find((entry) => entry.n === n).row.title));
  assert.equal(shown.length, 2);
  assert.equal(await text(`${part(ROTTERDAM)} .news-watch-summary-press .news-watch-small`), PRESS_NOTE);
  const id = await page.getAttribute(`${rows} >> nth=0`, "data-news");
  await page.click(`${rows} >> nth=0`);
  await until(async () => !(await hidden("#newspanel-item")), "the item view did not open");
  assert.equal(await text("#newsitem-title"), shown[0]);
  await page.click("#newsitem-back");
  await until(async () => !(await hidden("#newspanel-watch")), "the block did not come back");
  await until(() => page.evaluate((id) => document.activeElement?.dataset?.news === id
    && document.activeElement.closest("[data-list]")?.dataset.list === "summary-press", id),
  "the keyboard is not on the story's row under the summary");
});

test("d: a count's number lists its stories; Show the facts; a fact's place on the map", async () => {
  const cite = `${part(ROTTERDAM)} .news-watch-summary-lead button.news-briefing-cite[data-fact="${count.id}"]`;
  assert.match(await attr(cite, "data-tip"), /Press to show the stories it counts\.$/);
  await page.click(cite);
  const listed = `${part(ROTTERDAM)} [data-list="counted-${count.id}"] .news-row`;
  await until(async () => (await page.locator(listed).count()) === 2, "the counted stories were not listed");
  for (const title of await texts(`${listed} .news-title`)) {
    assert.match(title, /^Test notice \d+: fog delays pilot boarding at the Port of Rotterdam$/);
  }
  await page.click(cite);
  await until(async () => (await page.locator(listed).count()) === 0, "the counted stories stayed");
  const toggle = `${part(ROTTERDAM)} .news-watch-facts`;
  assert.equal(await text(toggle), "Show the facts");
  assert.equal(await attr(toggle, "aria-expanded"), "false");
  await page.click(toggle);
  await until(async () => (await attr(toggle, "aria-expanded")) === "true", "the facts did not open");
  assert.equal(await text(toggle), "Hide the facts");
  const summary = await summaryOf(ROTTERDAM);
  assert.deepEqual(await texts(`${part(ROTTERDAM)} > .news-briefing-facts > .news-briefing-fact > .news-briefing-sentence`),
    summary.facts.map((fact) => fact.text));
  // The keyboard stayed on the button through the rebuild.
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.act), "summary-facts");
  const map = `${part(ROTTERDAM)} .news-briefing-fact[data-fact="${named.id}"] [data-act="summary-map"]`;
  assert.equal(await text(map), "Show on the map");
  await page.click(map);
  await until(async () => (await page.evaluate(() => window.__maats.places.shown()))?.label === named.place.name,
    "the place was not shown");
  const at = await page.evaluate(() => window.__maats.places.shown());
  assert.ok(Math.abs(at.lat - named.place.lat) < 0.01 && Math.abs(at.lon - named.place.lon) < 0.01);
  await pointerAway();
  await shot(page, FOLDER, "d-facts", page.locator("#newspanel-watch"));
  await page.click(toggle);
});

test("d2: a favourite's number under a sentence shows its place on the map", async () => {
  const planes = '#toolbar-left [data-layer="planes"]';
  if ((await attr(planes, "aria-pressed")) !== "true") await page.click(planes);
  await until(async () => (await engineState()).layers.planes === true, "the Planes layer did not go on");
  await until(async () => [201, 409].includes((await pageAsk("POST", "/api/favourites", { id: JET })).status),
    "the plane could not be starred", 30000);
  assert.equal((await pageAsk("POST", "/api/areas", { name: NORTH, shape: { box: [2, 50, 30, 62] } })).status, 201);
  await addNews(["notice"]);
  const north = await areaId(NORTH);
  // The stand-in AI cites the favourite's fact word for word in a sentence, after a fact of another kind.
  ollama.set({ delayMs: 0, answerOf: (body) => {
    const lines = String(body?.prompt ?? "").split("<<<FACTS\n")[1]?.split("\nFACTS>>>")[0]?.split("\n") ?? [];
    const facts = lines.map((line) => /^(F\d{2}) \[[^\]]*\] (.+)$/.exec(line)).filter(Boolean)
      .map(([, id, said]) => ({ id, said }));
    const mine = facts.find((fact) => fact.said.startsWith("Your favourite")) ?? facts[0];
    const other = facts.find((fact) => fact !== mine) ?? facts[0];
    return JSON.stringify({ lead: { text: other?.said ?? "x", facts: [other?.id ?? "F01"] },
      sentences: [{ text: mine?.said ?? "x", facts: [mine?.id ?? "F01"] }] });
  } });
  let favourite = null;
  await until(async () => {
    const before = (await summaryOf(NORTH))?.made ?? 0;
    const started = await pageAsk("POST", `/api/areas/${north}/summary/make`, {});
    if (started.status !== 202) return false;
    await until(async () => (await jobOf(NORTH))?.state !== "running", "the summary did not end", 20000);
    const summary = await summaryOf(NORTH);
    favourite = summary && summary.made > before && summary.written
      ? summary.facts.find((fact) => fact.kind === "favourite" && fact.place !== null) : undefined;
    return favourite !== undefined && summary.sentences.some((one) => one.facts.includes(favourite.id) && !one.replaced);
  }, "no written summary citing a favourite's fact with a place", 60000);
  // It opens no notice and counts no story: its number shows its place.
  assert.equal(favourite.open, null);
  assert.deepEqual(favourite.stories, []);
  await openRow(NORTH);
  const cite = `${part(NORTH)} .news-briefing-lines button.news-briefing-cite[data-fact="${favourite.id}"]`;
  await until(async () => (await page.locator(cite).count()) === 1, "no favourite's number under a sentence");
  assert.match(await attr(cite, "data-tip"), / on the map\.$/);
  await page.click(cite);
  await until(async () => (await page.evaluate(() => window.__maats.places.shown()))?.label === favourite.place.name,
    async () => `the place shown is ${JSON.stringify(await page.evaluate(() => window.__maats.places.shown()))}`);
  const at = await page.evaluate(() => window.__maats.places.shown());
  assert.ok(Math.abs(at.lat - favourite.place.lat) < 0.01 && Math.abs(at.lon - favourite.place.lon) < 0.01);
  await pointerAway();
  await shot(page, FOLDER, "d2-favourite", page.locator("#newspanel-watch"));
  // Tidied away: the star, the Planes layer, the area and its summary file.
  ollama.set({ answerOf: null });
  assert.equal((await pageAsk("DELETE", `/api/favourites/${encodeURIComponent(JET)}`)).status < 300, true);
  await page.click(planes);
  await until(async () => (await engineState()).layers.planes === false, "the Planes layer did not go off");
  assert.equal((await pageAsk("DELETE", `/api/areas/${north}`)).status, 200);
  await until(async () => !files().includes(`${north.slice(2)}.json`), "the area's summary file stayed");
  // The block asks the engine again when the news changes (a change made outside the page says nothing by itself).
  await addNews(["sinking-ship"]);
  await until(async () => (await page.locator(rowOf(NORTH)).count()) === 0, "the removed area is still listed", 20000);
});

test("e: an official fact's Open the notice opens it in the item view; back, the keyboard is on that button", async () => {
  ollama.set({ status: 500, delayMs: 0 });
  await until(async () => (await text(`${rowOf(BENGAL)} .news-watch-count`)) === "1 new item", "Bengal has nothing new");
  await openRow(BENGAL);
  assert.equal(await page.locator(part(ROTTERDAM)).count(), 0, "two rows are open");
  const summary = await writeIt(BENGAL, READY_PLAIN);
  assert.equal(summary.why, "ai-failed");
  const alert = summary.facts.find((fact) => fact.kind === "alert" && fact.open?.news);
  assert.ok(alert, `no alert: ${JSON.stringify(summary.facts)}`);
  assert.match(alert.text, /TESTTWO/);
  const notice = `${part(BENGAL)} .news-briefing-fact[data-fact="${alert.id}"] [data-act="summary-notice"]`;
  assert.equal(await text(notice), "Open the notice");
  await page.click(notice);
  await until(async () => !(await hidden("#newspanel-item")), "the item view did not open");
  assert.match(await text("#newsitem-title"), /^Test severe \d+: tropical cyclone TESTTWO near the Bay of Bengal$/);
  await page.click("#newsitem-back");
  await until(async () => !(await hidden("#newspanel-watch")), "the block did not come back");
  await until(() => page.evaluate((id) => document.activeElement?.dataset?.act === "summary-notice"
    && document.activeElement.dataset.fact === id, alert.id), "the keyboard is not on Open the notice");
  ollama.set({ status: 200 });
});

test("f: Stop: the model's request ends, Stopped., the earlier summary is kept", async () => {
  const before = await summaryOf(BENGAL);
  const aborted = ollama.aborted, asked = ollama.generated().length;
  ollama.set({ delayMs: 10000 });
  await page.click(write(BENGAL));
  await until(async () => (await text(write(BENGAL))) === "Stop", "the button did not turn into Stop");
  await until(() => ollama.generated().length > asked, "the model was not asked");
  await sleep(700);
  await page.click(write(BENGAL));
  await until(async () => (await text("#newspanel-watch-said")) === "Stopped.", "it did not say Stopped.");
  await until(async () => ollama.aborted > aborted, "the model's request did not end");
  assert.equal((await jobOf(BENGAL)).state, "stopped");
  assert.equal((await summaryOf(BENGAL)).made, before.made);
  assert.equal(await text(write(BENGAL)), AGAIN);
  // The keyboard stayed on the button that was Stop.
  assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("news-watch-write")), true);
});

test("g: one at a time: Write in another area is refused with the engine's words; a row follows a job through the refusal and when reopened", async () => {
  const summary = await summaryOf(BENGAL);
  const alert = summary.facts.find((fact) => fact.kind === "alert");
  ollama.set({ delayMs: 8000, answer: JSON.stringify({ lead: { text: alert.text, facts: [alert.id] },
    sentences: [{ text: alert.text, facts: [alert.id] }] }) });
  // Bengal's row is open (e, f) and says Write it again: the job is started from outside the page.
  assert.equal(await text(write(BENGAL)), AGAIN);
  const started = await pageAsk("POST", `/api/areas/${await areaId(BENGAL)}/summary/make`, {});
  assert.equal(started.status, 202);
  const refused = await pageAsk("POST", `/api/areas/${await areaId(ROTTERDAM)}/summary/make`, {});
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error, `A summary is being written for ${BENGAL}. Please wait for it to finish.`);
  // Write pressed in the row of the area being written: refused, and the row follows that job (Stop).
  assert.equal(await text(write(BENGAL)), AGAIN, "the row found the job before Write was pressed");
  await page.click(write(BENGAL));
  await until(async () => (await text("#newspanel-watch-said")) === BUSY_SAME,
    async () => `the block says "${await text("#newspanel-watch-said")}"`);
  await until(async () => (await text(write(BENGAL))) === "Stop", "the row did not follow the job after the refusal");
  assert.equal(await page.locator(`${part(BENGAL)} .news-watch-summary-wait`).count(), 1);
  // Write pressed in another area's row: refused with the engine's words, and the button stays Write.
  await openRow(ROTTERDAM);
  // The row asks for its stored summary when it opens; its button reads Write it again once that has come.
  await until(async () => (await text(write(ROTTERDAM))) === AGAIN, "the row did not find its stored summary");
  await page.click(write(ROTTERDAM));
  await until(async () => (await text("#newspanel-watch-said"))
    === `A summary is being written for ${BENGAL}. Please wait for it to finish.`,
  async () => `the block says "${await text("#newspanel-watch-said")}"`);
  assert.equal(await text(write(ROTTERDAM)), AGAIN);
  assert.equal(await page.locator(`${part(ROTTERDAM)} .news-watch-summary-wait`).count(), 0);
  // Opened again: the row finds the job and follows it to its end.
  await openRow(BENGAL);
  await until(async () => (await text(write(BENGAL))) === "Stop", "the row did not follow the job");
  await until(async () => (await text("#newspanel-watch-said")) === READY, "it did not say it is ready", 20000);
  assert.equal(await text(`${part(BENGAL)} .news-watch-summary-lead .news-briefing-text`), alert.text);
  ollama.set({ delayMs: 0 });
});

test("g2: a summary started elsewhere while its row is open is found at the next refresh, with its Stop", async () => {
  await openRow(ROTTERDAM);
  await until(async () => (await text(write(ROTTERDAM))) === AGAIN, "the row is not at rest");
  ollama.set({ delayMs: 9000, answer: JSON.stringify({ lead: { text: named.text, facts: [named.id] },
    sentences: [{ text: named.text, facts: [named.id] }] }) });
  const started = await pageAsk("POST", `/api/areas/${await areaId(ROTTERDAM)}/summary/make`, {});
  assert.equal(started.status, 202);
  // A change of the news far from every area: the block reads its rows again, and the open row finds the job.
  await addNews(["sinking-ship"]);
  await until(async () => (await text(write(ROTTERDAM))) === "Stop", "the open row did not find the job", 12000);
  assert.equal(await page.locator(`${part(ROTTERDAM)} .news-watch-summary-wait`).count(), 1);
  await until(async () => /^The summary is ready/.test(await text("#newspanel-watch-said")),
    async () => `the block says "${await text("#newspanel-watch-said")}"`, 20000);
  assert.equal(await text(write(ROTTERDAM)), AGAIN);
  ollama.set({ delayMs: 0 });
});

test("h: the row in Settings, News: Write area summaries when the app opens, off at first; no new tab", async () => {
  await page.click("#settings-open");
  await page.waitForSelector("#settings-panel", { state: "visible" });
  await page.click("#settings-tab-news");
  await page.waitForSelector("#settings-area-summaries", { state: "visible" });
  assert.equal(await page.locator("[id^='settings-tab-']").count(), 8);
  // Beside the World briefing's rows.
  assert.equal(await page.evaluate(() => document.getElementById("settings-area-summaries-row").previousElementSibling?.id),
    "settings-briefing-model-row");
  assert.equal(await text("#settings-area-summaries-label"), SETTING);
  assert.equal(await text("#settings-area-summaries-note"), SETTING_NOTE);
  assert.equal(await attr("#settings-area-summaries", "aria-checked"), "false");
  assert.equal((await engineState()).settings.area_summaries_on_open, false);
  await page.click("#settings-area-summaries");
  await until(async () => (await engineState()).settings.area_summaries_on_open === true, "the setting was not saved");
  assert.equal(await attr("#settings-area-summaries", "aria-checked"), "true");
  await page.click("#settings-area-summaries");
  await until(async () => (await engineState()).settings.area_summaries_on_open === false, "Off was not saved");
  await pointerAway();
  await shot(page, FOLDER, "h-settings", page.locator("#settings-panel"));
  await page.click("#settings-close");
  await page.waitForSelector("#settings-panel", { state: "hidden" });
});

test("i: a new shape and Remove take the area's summary file away", async () => {
  const rotterdam = await areaId(ROTTERDAM), bengal = await areaId(BENGAL);
  assert.deepEqual(files().sort(), [`${rotterdam.slice(2)}.json`, `${bengal.slice(2)}.json`].sort());
  assert.equal((await pageAsk("PUT", `/api/areas/${rotterdam}/shape`, { shape: { box: [4, 51.5, 5, 52.2] } })).status,
    200);
  await until(async () => !files().includes(`${rotterdam.slice(2)}.json`), "the summary stayed after a new shape");
  assert.equal(await summaryOf(ROTTERDAM), null);
  assert.equal((await pageAsk("DELETE", `/api/areas/${bengal}`)).status, 200);
  await until(async () => files().length === 0, "the summary stayed after Remove");
  // The block asks the engine again when the news changes (a change made outside the page says nothing by itself).
  await addNews(["notice"]);
  await until(async () => (await page.locator(rowOf(BENGAL)).count()) === 0, "the removed area is still listed", 20000);
});

test("j: no page-policy violation, nothing left this PC, no error, never kept, no id in the summary", async () => {
  assert.deepEqual(await page.evaluate(() => window.__policy), []);
  assert.deepEqual(external, [], "something left this PC");
  assert.deepEqual(unexpectedErrors(), [], "the page met an error");
  assert.ok(replies.some(([path]) => path.endsWith("/summary")));
  assert.deepEqual(replies.filter(([, , cache]) => cache !== "no-store"), [], "an answer may be kept");
  assert.equal(await page.evaluate(() => document.querySelectorAll(".news-watch-summary [id]").length), 0);
  assert.equal(await page.evaluate(() => [...document.querySelectorAll(".news-watch-summary")]
    .filter((node) => !document.getElementById("newspanel-watch").contains(node)).length), 0);
  // Only notices the engine itself was asked to open, never an address from the page.
  for (const [body] of opened) assert.ok(!JSON.stringify(body).includes("http"), JSON.stringify(body));
});
