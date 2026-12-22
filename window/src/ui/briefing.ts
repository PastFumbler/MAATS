// The World briefing (docs/ARCHITECTURE.md, "World briefing (part 1)"): ONE block, #newspanel-briefing, at the top
// of the News tab's "Busiest places" view, built here whole so that it can move as one piece. "Make today's
// briefing" asks the engine to gather the numbered facts it holds and, when Ollama runs on this PC, to let the
// local model put them in order under a few themes; the block then shows the opening line, the themes with the
// app's own fact sentences, and a small line under each fact with its number, source, date and age. Without a
// model's text it shows the plain list, "Today's figures", with one line saying why.
//
// It asks only while the view is on show (the panel says so): once when it comes on show (where a briefing being
// made stands, and today's briefing), and every second while one is being made. A late answer of an earlier turn
// is dropped. Everything the engine sends is checked in briefinglogic.ts and put on the page as plain text
// (textContent) only; no address comes from the engine: a day's Wikipedia page is opened by the engine, by name.

import { api, EngineSaid } from "../api";
import {
  AGAIN_WORDS, allWords, BUSY_WORDS, bylineWords, chipWords, cleanBriefing, cleanJob, dayChangedWords, FAILED_WORDS,
  hasMachineText, HEAD_WORDS, HIDE_ALL_WORDS, KEPT_WORDS, leadWords, localDay, MAKE_TIP, MAKE_WORDS, NO_ENGINE_WORDS,
  NOT_SAVED_WORDS, NOTE_WORDS, offWords, POLL_FOR_MS, POLL_MS, readyWords, refusedWords, sheetGroups, SHEET_HEAD,
  sheetWords, sinceWords, themeTitle, TOO_LONG_WORDS, waitStepWords, waitTimeWords, whyWords, WIKI_CREDIT,
  WIKI_GONE_WORDS, WIKI_LICENCE, WIKI_LICENCE_TIP, WIKI_PAGE_TIP, wikiPageWords,
} from "../briefinglogic";
import type { Briefing, BriefingFact, BriefingJob, Step } from "../briefinglogic";
import { byId, el } from "./kit";
import { setTip } from "./tooltip";

export interface BriefingView {
  /** Is the block on show now (the panel says so whenever that may have changed). */
  setShown(shown: boolean): void;
}

function setText(node: HTMLElement, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}

/** A line of words, hidden while it has none. */
function setLine(node: HTMLElement, text: string): void {
  setText(node, text);
  node.hidden = text === "";
}

function made<K extends keyof HTMLElementTagNameMap>(tag: K, id: string, className = "", text = ""): HTMLElementTagNameMap[K] {
  const node = el(tag, className, text);
  node.id = id;
  return node;
}

export function initBriefing(): BriefingView {
  const root = byId("newspanel-briefing");
  const head = made("h3", "newspanel-briefing-head", "", HEAD_WORDS);
  root.setAttribute("aria-labelledby", head.id);
  const note = made("p", "newspanel-briefing-note", "news-briefing-note", NOTE_WORDS);
  const make = made("button", "newspanel-briefing-make", "news-briefing-make", MAKE_WORDS);
  make.type = "button";
  setTip(make, MAKE_TIP);
  // The wait line: its step is announced when it changes; the seconds beside it are not (they change every second).
  const wait = made("p", "newspanel-briefing-wait", "news-briefing-wait");
  const waitStep = made("span", "newspanel-briefing-step");
  waitStep.setAttribute("role", "status");
  const waitTime = made("span", "newspanel-briefing-time");
  wait.append(waitStep, waitTime);
  wait.hidden = true;
  // Always in the page (never hidden), so what it says is announced: a refusal, or how a briefing ended.
  const said = made("p", "newspanel-briefing-said", "news-briefing-said");
  said.setAttribute("role", "status");
  const out = made("div", "newspanel-briefing-out", "news-briefing-out");
  out.hidden = true;
  const byline = made("p", "newspanel-briefing-byline", "news-briefing-byline");
  const dayLine = made("p", "newspanel-briefing-day", "news-briefing-why");
  const why = made("p", "newspanel-briefing-why", "news-briefing-why");
  const lead = made("p", "newspanel-briefing-lead", "news-briefing-lead");
  const themes = made("div", "newspanel-briefing-themes", "news-briefing-themes");
  const all = made("button", "newspanel-briefing-all", "news-briefing-all");
  all.type = "button";
  all.setAttribute("aria-controls", "newspanel-briefing-sheet");
  all.setAttribute("aria-expanded", "false");
  const sheetHead = made("h4", "newspanel-briefing-sheet-head", "news-briefing-sheet-head", SHEET_HEAD);
  const sheet = made("div", "newspanel-briefing-sheet", "news-briefing-sheet");
  const off = made("p", "newspanel-briefing-off", "news-briefing-small");
  const since = made("p", "newspanel-briefing-since", "news-briefing-small");
  const wiki = made("div", "newspanel-briefing-wiki", "news-briefing-wiki");
  const kept = made("p", "newspanel-briefing-kept", "news-briefing-small", KEPT_WORDS);
  for (const line of [dayLine, why, lead, off, since, wiki, all]) line.hidden = true;
  out.append(byline, dayLine, why, lead, themes, all, sheetHead, sheet, off, since, wiki, kept);
  root.replaceChildren(head, note, make, wait, said, out);
  root.dataset.state = "idle";
  root.hidden = false;

  let shown = false;
  /** Goes up when the block is put away: an answer still on its way is then dropped. */
  let turn = 0;
  let working = false;
  let pollTimer = 0;
  let tickTimer = 0;
  let pollSince = 0;
  /** The job's seconds as the engine last said, and when (performance.now()). */
  let jobSeconds = 0;
  let jobAt = 0;
  let step: Step | null = null;
  let shownKey = "";
  let expanded = false;

  function say(words: string): void {
    setText(said, words);
  }

  function setWorking(next: boolean): void {
    working = next;
    root.dataset.state = next ? "working" : shownKey ? "shown" : "idle";
    // Only aria-disabled while working: a disabled button would drop the keyboard's focus to the page.
    make.setAttribute("aria-disabled", String(next));
    wait.hidden = !next;
    if (!next) {
      clearTimeout(pollTimer);
      clearInterval(tickTimer);
      tickTimer = 0;
    }
  }

  function showWait(): void {
    const seconds = jobSeconds + (performance.now() - jobAt) / 1000;
    setText(waitStep, waitStepWords(step));
    setText(waitTime, waitTimeWords(seconds));
  }

  function factItem(fact: BriefingFact): HTMLLIElement {
    const item = el("li", "news-briefing-fact");
    item.dataset.fact = fact.id;
    item.append(el("p", "news-briefing-sentence", fact.text), el("p", "news-briefing-chip", chipWords(fact)));
    if (fact.credit) item.append(el("p", "news-briefing-credit", fact.credit));
    return item;
  }

  function factList(facts: BriefingFact[]): HTMLUListElement {
    const list = el("ul", "news-briefing-facts");
    list.append(...facts.map(factItem));
    return list;
  }

  function showSheet(open: boolean): void {
    sheetHead.hidden = !open;
    sheet.hidden = !open;
  }

  function render(b: Briefing | null): void {
    const key = b ? JSON.stringify(b) : "";
    if (key === shownKey) return;
    shownKey = key;
    if (!working) root.dataset.state = b ? "shown" : "idle";
    setText(make, b ? AGAIN_WORDS : MAKE_WORDS);
    out.hidden = b === null;
    if (b === null) return;
    const byId = new Map(b.facts.map((fact) => [fact.id, fact]));
    const machine = hasMachineText(b) && b.model !== null;
    setText(byline, machine && b.model ? bylineWords(b.model, b.facts.length, b.gathered)
      : sheetWords(b.facts.length, b.gathered));
    setLine(dayLine, dayChangedWords(b, localDay(new Date())));
    setLine(why, whyWords(b));
    setLine(lead, leadWords(b));
    themes.hidden = !machine;
    themes.replaceChildren(...(machine ? b.themes.map((theme) => {
      const section = el("section", "news-briefing-theme");
      section.append(el("h4", "", themeTitle(theme, b)),
        factList(theme.facts.map((id) => byId.get(id)).filter((fact): fact is BriefingFact => fact !== undefined)));
      return section;
    }) : []));
    sheet.replaceChildren(...sheetGroups(b.facts, b).map((group) => {
      const part = el("section", "news-briefing-group");
      part.append(el("h5", "", group.title), factList(group.facts));
      return part;
    }));
    all.hidden = !machine;
    expanded = false;
    all.setAttribute("aria-expanded", "false");
    setText(all, allWords(b.facts.length));
    showSheet(!machine);
    setLine(off, offWords(b.off));
    setLine(since, sinceWords(b));
    setText(kept, b.saved ? KEPT_WORDS : NOT_SAVED_WORDS);
    wiki.hidden = b.wikipedia.length === 0;
    if (b.wikipedia.length) {
      const pages = b.wikipedia.map((day) => {
        const button = el("button", "news-briefing-wiki-page", wikiPageWords(day.date));
        button.type = "button";
        button.id = "newspanel-briefing-wiki-page";
        button.dataset.day = day.day;
        setTip(button, WIKI_PAGE_TIP);
        button.addEventListener("click", () => {
          api.openWorld(`page:${day.day}`).catch(() => say(WIKI_GONE_WORDS));
        });
        return button;
      });
      const licence = el("button", "news-briefing-wiki-licence", WIKI_LICENCE);
      licence.type = "button";
      licence.id = "newspanel-briefing-wiki-licence";
      setTip(licence, WIKI_LICENCE_TIP);
      licence.addEventListener("click", () => {
        api.openWorld("licence").catch(() => say(WIKI_GONE_WORDS));
      });
      wiki.replaceChildren(el("p", "", WIKI_CREDIT), ...pages, licence);
    } else {
      wiki.replaceChildren();
    }
  }

  /** Today's briefing, shown; what was shown (null: none), or false when it could not be read or came too late. */
  async function loadBriefing(mine: number): Promise<Briefing | null | false> {
    try {
      const answer = await api.getBriefing();
      if (mine !== turn) return false;
      const raw = answer && typeof answer === "object" ? (answer as { briefing?: unknown }).briefing : null;
      const b = raw === null || raw === undefined ? null : cleanBriefing(raw);
      render(b);
      return b;
    } catch (error) {
      if (mine !== turn) return false;
      console.warn("could not read the World briefing", error);
      say(error instanceof EngineSaid ? refusedWords(error.sentence, error.status) : NO_ENGINE_WORDS);
      return false;
    }
  }

  function tookJob(job: BriefingJob): void {
    jobSeconds = job.seconds;
    jobAt = performance.now();
    step = job.step;
    showWait();
  }

  function follow(job: BriefingJob, mine: number): void {
    tookJob(job);
    if (!working) {
      setWorking(true);
      pollSince = performance.now();
    }
    if (!tickTimer) tickTimer = window.setInterval(showWait, 1000);
    clearTimeout(pollTimer);
    pollTimer = window.setTimeout(() => void poll(mine), POLL_MS);
  }

  async function poll(mine: number): Promise<void> {
    if (mine !== turn || !shown) return;
    if (performance.now() - pollSince > POLL_FOR_MS) {
      setWorking(false);
      say(TOO_LONG_WORDS);
      return;
    }
    let job: BriefingJob | null = null;
    try {
      const answer = await api.getBriefingJob();
      if (mine !== turn) return;
      job = cleanJob(answer && typeof answer === "object" ? (answer as { job?: unknown }).job : null);
    } catch (error) {
      if (mine !== turn) return;
      console.warn("could not ask how the World briefing stands", error);
      pollTimer = window.setTimeout(() => void poll(mine), POLL_MS * 2);
      return;
    }
    if (job?.state === "running") {
      follow(job, mine);
      return;
    }
    setWorking(false);
    if (job?.state === "failed") {
      say(FAILED_WORDS);
      await loadBriefing(mine);
      return;
    }
    // Ended well: the line under the button says so (announced), in place of anything said before (the busy words).
    say("");
    const b = await loadBriefing(mine);
    if (b !== false) say(b ? readyWords(b) : FAILED_WORDS);
  }

  async function look(): Promise<void> {
    const mine = turn;
    let job: BriefingJob | null = null;
    try {
      const answer = await api.getBriefingJob();
      if (mine !== turn) return;
      job = cleanJob(answer && typeof answer === "object" ? (answer as { job?: unknown }).job : null);
    } catch (error) {
      if (mine !== turn) return;
      console.warn("could not ask how the World briefing stands", error);
    }
    if (job?.state === "running") {
      pollSince = performance.now();
      follow(job, mine);
    } else {
      if (working) setWorking(false);
      say("");                  // nothing is being made: words of an earlier turn (the busy ones) are out of date
    }
    await loadBriefing(mine);
  }

  async function start(): Promise<void> {
    if (working) {
      say(BUSY_WORDS);
      return;
    }
    say("");
    const mine = turn;
    jobSeconds = 0;
    jobAt = performance.now();
    step = "gathering";
    pollSince = performance.now();
    setWorking(true);
    showWait();
    try {
      const answer = await api.makeBriefing();
      if (mine !== turn) return;
      const job = cleanJob(answer && typeof answer === "object" ? (answer as { job?: unknown }).job : null);
      if (job === null) {
        setWorking(false);
        say(FAILED_WORDS);
        return;
      }
      follow(job, mine);
    } catch (error) {
      if (mine !== turn) return;
      setWorking(false);
      say(error instanceof EngineSaid ? refusedWords(error.sentence, error.status) : NO_ENGINE_WORDS);
      if (error instanceof EngineSaid && error.status === 409) void look();
    }
  }

  make.addEventListener("click", () => void start());
  all.addEventListener("click", () => {
    expanded = !expanded;
    all.setAttribute("aria-expanded", String(expanded));
    setText(all, expanded ? HIDE_ALL_WORDS : allWords(sheet.querySelectorAll(".news-briefing-fact").length));
    showSheet(expanded);
  });

  return {
    setShown(next: boolean): void {
      if (next === shown) return;
      shown = next;
      turn++;
      clearTimeout(pollTimer);
      clearInterval(tickTimer);
      tickTimer = 0;
      if (shown) void look();
    },
  };
}
