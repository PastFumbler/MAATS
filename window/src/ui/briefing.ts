// The World briefing (docs/ARCHITECTURE.md, "World briefing (part 1)" and "(part 2)"): ONE block,
// #newspanel-briefing, at the top of the News tab's "Busiest places" view, built here whole so that it can move as
// one piece (the panel only says when it is on show). "Make today's briefing" asks the engine to gather the
// numbered facts it holds and, when Ollama runs on this PC, to let the local model write a few short sentences
// about them under a few themes (or, as set in Settings, News, only put them in order). Each sentence ends with the
// numbers of its facts; one the engine's checker could not match to its facts shows those facts instead, marked.
// Under a theme, "In the press" shows stories the app (never the AI) found for it. A fact with a place can be shown
// on the map. While a briefing is being made the same button stops it (a press counts only once the engine has
// answered and a moment has passed, so a double-click never starts and stops one at once). "Past briefings" opens a
// kept day, read only. When the favourites change (a plane hidden at its owner's request), today's briefing is asked
// for again, and until it is here no favourite's fact moves the map.
//
// It asks only while the view is on show: once when it comes on show (where a briefing being made stands, and
// today's briefing), every second while one is being made, and the past list only when it is opened. A late
// answer of an earlier turn is dropped. Everything the engine sends is checked in briefinglogic.ts and put on the
// page as plain text (textContent) only; no address comes from the engine: a story or a Wikipedia page is opened
// by the engine, which is sent only the day and the number.

import { api, EngineSaid } from "../api";
import { bus } from "../bus";
import {
  AGAIN_WORDS, allWords, BACK_WORDS, BUSY_WORDS, bylineWords, cleanBriefing, cleanJob, dailyWords, dayChangedWords,
  factShowOf, FAILED_WORDS, hasMachineText, HEAD_WORDS, HIDE_ALL_WORDS, isWritten, KEPT_WORDS, LEAD_REPLACED_WORDS,
  leadWords, localDay, STOP_GUARD_MS,
  MAKE_TIP, MAKE_WORDS, NO_ENGINE_WORDS, NOT_SAVED_WORDS, NOTE_WORDS, offWords, PAST_GONE_WORDS, PAST_WORDS,
  pastViewWords, POLL_FOR_MS, POLL_MS, PRESS_GONE_WORDS, PRESS_NOTE, readyWords, refusedWords, sheetGroups,
  SHEET_HEAD, sheetWords, sinceWords, STOP_TIP, STOP_WORDS, STOPPED_WORDS, TOO_LONG_WORDS, waitStepWords,
  waitTimeWords, whyWords, WIKI_CREDIT, WIKI_GONE_WORDS, WIKI_LICENCE, WIKI_LICENCE_TIP, WIKI_PAGE_TIP, wikiPageWords,
} from "../briefinglogic";
import type { Briefing, BriefingFact, BriefingJob, Step } from "../briefinglogic";
import { initBriefingPast } from "./briefingpast";
import { factList, known, replacedNodes, sentenceNodes, themeSection } from "./briefingthemes";
import type { ThemeActs } from "./briefingthemes";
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

function jobOf(answer: unknown): BriefingJob | null {
  return cleanJob(answer && typeof answer === "object" ? (answer as { job?: unknown }).job : null);
}

function briefingOf(answer: unknown): unknown {
  return answer && typeof answer === "object" ? (answer as { briefing?: unknown }).briefing : null;
}

export function initBriefing(): BriefingView {
  const root = byId("newspanel-briefing");
  const head = made("h3", "newspanel-briefing-head", "", HEAD_WORDS);
  root.setAttribute("aria-labelledby", head.id);
  const note = made("p", "newspanel-briefing-note", "news-briefing-note", NOTE_WORDS);
  // "Make today's briefing"; while one is being made, "Stop".
  const make = made("button", "newspanel-briefing-make", "news-briefing-make", MAKE_WORDS);
  make.type = "button";
  make.setAttribute("aria-disabled", "false");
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
  // Part 2, beside -said: the line above a past briefing, and the way back to today's.
  const viewing = made("p", "newspanel-briefing-viewing", "news-briefing-viewing");
  // Focus goes here when a past day opens, so that it is read out and the way back is next.
  viewing.tabIndex = -1;
  const back = made("button", "newspanel-briefing-back", "news-briefing-back", BACK_WORDS);
  back.type = "button";
  viewing.hidden = true;
  back.hidden = true;
  const out = made("div", "newspanel-briefing-out", "news-briefing-out");
  out.hidden = true;
  const byline = made("p", "newspanel-briefing-byline", "news-briefing-byline");
  // Part 2, beside -byline: "Made at 07:00 by the daily run."
  const by = made("p", "newspanel-briefing-by", "news-briefing-small");
  const dayLine = made("p", "newspanel-briefing-day", "news-briefing-why");
  const why = made("p", "newspanel-briefing-why", "news-briefing-why");
  // The opening line: plain words in the order view; in written mode the AI's checked sentence with the numbers of
  // its facts, or, when it did not match them, those facts, marked.
  const lead = made("div", "newspanel-briefing-lead", "news-briefing-lead");
  const themes = made("div", "newspanel-briefing-themes", "news-briefing-themes");
  // Part 2, beside -themes: says the headlines are the publishers' own, put there by the app.
  const pressNote = made("p", "newspanel-briefing-press-note", "news-briefing-small", PRESS_NOTE);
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
  for (const line of [by, dayLine, why, lead, pressNote, off, since, wiki, all]) line.hidden = true;
  out.append(byline, by, dayLine, why, lead, themes, pressNote, all, sheetHead, sheet, off, since, wiki, kept);
  // Part 2, after -out: "Past briefings" and its list (beside -day in name only: -days).
  const pastButton = made("button", "newspanel-briefing-past", "news-briefing-past", PAST_WORDS);
  pastButton.type = "button";
  pastButton.setAttribute("aria-controls", "newspanel-briefing-days");
  const days = made("div", "newspanel-briefing-days", "news-briefing-days-box");
  root.replaceChildren(head, note, make, wait, said, viewing, back, out, pastButton, days);
  root.dataset.state = "idle";
  root.dataset.view = "today";
  root.hidden = false;

  let shown = false;
  /** Goes up when the block is put away, or a briefing is stopped: an answer still on its way is then dropped. */
  let turn = 0;
  /** Goes up whenever a past day is asked for or left: a late past day is then dropped. */
  let pastTurn = 0;
  let working = false;
  let stopping = false;
  /** The make request has not been answered yet: Stop does nothing (there is no job to stop yet). */
  let starting = false;
  /** performance.now() from which a press on Stop counts (STOP_GUARD_MS after the make request was answered). */
  let stopFrom = 0;
  let guardTimer = 0;
  /** How often the favourites changed, and how often as of the briefing on show: while they differ, no favourite's
   * fact moves the map (its plane may be hidden at its owner's request now) until today's is read again. An answer
   * asked for before the latest change does not count. */
  let favouritesNow = 0;
  let favouritesRead = 0;
  let pollTimer = 0;
  let tickTimer = 0;
  let pollSince = 0;
  /** The job's seconds as the engine last said, and when (performance.now()). */
  let jobSeconds = 0;
  let jobAt = 0;
  let step: Step | null = null;
  let shownKey = "";
  let expanded = false;
  /** Which briefing is on show: today's (kept here, as last read) or a past day's, read only. */
  let view: "today" | "past" = "today";
  let todayB: Briefing | null = null;
  let onShow: Briefing | null = null;

  function say(words: string): void {
    setText(said, words);
  }

  function makeWords(): string {
    return working ? STOP_WORDS : todayB ? AGAIN_WORDS : MAKE_WORDS;
  }

  function setWorking(next: boolean): void {
    working = next;
    root.dataset.state = next ? "working" : onShow ? "shown" : "idle";
    // The button stays usable while working: it is "Stop" then.
    setText(make, makeWords());
    setTip(make, next ? STOP_TIP : MAKE_TIP);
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

  function showSheet(open: boolean): void {
    sheetHead.hidden = !open;
    sheet.hidden = !open;
  }

  function fly(fact: BriefingFact): void {
    if (!fact.place || (fact.kind === "favourite" && favouritesNow !== favouritesRead)) return;
    bus.emit("place:show", factShowOf(fact.place));
  }

  /** Stop counts from now on only after STOP_GUARD_MS; till then the button says so to assistive technology. */
  function guardStop(): void {
    stopFrom = performance.now() + STOP_GUARD_MS;
    make.setAttribute("aria-disabled", "true");
    clearTimeout(guardTimer);
    guardTimer = window.setTimeout(() => make.setAttribute("aria-disabled", "false"), STOP_GUARD_MS);
  }

  function stopReady(): boolean {
    return working && !starting && performance.now() >= stopFrom;
  }

  /** The opening line: see `lead` above. */
  function showLead(b: Briefing, facts: Map<string, BriefingFact>, acts: ThemeActs, machine: boolean): void {
    lead.classList.remove("news-briefing-replaced");
    if (machine && isWritten(b) && b.lead) {
      const cited = known(b.lead.facts, facts);
      if (b.lead.replaced || b.lead.text === null) {
        lead.classList.add("news-briefing-replaced");
        lead.replaceChildren(...replacedNodes(LEAD_REPLACED_WORDS, cited, acts));
      } else {
        lead.replaceChildren(...sentenceNodes(b.lead.text, cited, acts));
      }
      lead.hidden = cited.length === 0;
      return;
    }
    lead.replaceChildren();
    setLine(lead, leadWords(b));
  }

  function wikiButtons(b: Briefing, past: boolean): void {
    if (b.wikipedia.length === 0) {
      wiki.replaceChildren();
      return;
    }
    const pages = b.wikipedia.map((day) => {
      const button = el("button", "news-briefing-wiki-page", wikiPageWords(day.date));
      button.type = "button";
      button.id = "newspanel-briefing-wiki-page";
      button.dataset.day = day.day;
      setTip(button, WIKI_PAGE_TIP);
      const keptPage = (): Promise<void> => api.openBriefingLink(b.day, `wiki:${day.n}`);
      button.addEventListener("click", () => {
        // Today's: World today's page while it holds it, else the one the briefing kept; a past day's: the kept one.
        const opened = past ? keptPage() : api.openWorld(`page:${day.day}`).catch(keptPage);
        opened.catch(() => say(WIKI_GONE_WORDS));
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
  }

  function render(b: Briefing | null, past: boolean): void {
    const key = b ? `${past ? "past" : "today"}:${JSON.stringify(b)}` : "";
    onShow = b;
    root.dataset.view = past ? "past" : "today";
    viewing.hidden = !past;
    back.hidden = !past;
    if (past && b) setText(viewing, pastViewWords(b.day, b.made));
    if (!working) root.dataset.state = b ? "shown" : "idle";
    setText(make, makeWords());
    if (key === shownKey) return;
    shownKey = key;
    out.hidden = b === null;
    if (b === null) return;
    const facts = new Map(b.facts.map((fact) => [fact.id, fact]));
    const acts: ThemeActs = {
      fly,
      read: (n) => {
        api.openBriefingLink(b.day, `press:${n}`).catch(() => say(PRESS_GONE_WORDS));
      },
    };
    const machine = hasMachineText(b) && b.model !== null;
    setText(byline, machine && b.model
      ? bylineWords(b.model, b.facts.length, b.gathered, isWritten(b) ? b.replaced : null, b.leftOut)
      : sheetWords(b.facts.length, b.gathered));
    setLine(by, dailyWords(b));
    setLine(dayLine, past ? "" : dayChangedWords(b, localDay(new Date())));
    setLine(why, whyWords(b));
    showLead(b, facts, acts, machine);
    themes.hidden = !machine;
    themes.replaceChildren(...(machine ? b.themes.map((theme) => themeSection(theme, b, facts, acts)) : []));
    pressNote.hidden = !machine || !b.press.some((story) => story.title !== null);
    sheet.replaceChildren(...sheetGroups(b.facts, b).map((group) => {
      const part = el("section", "news-briefing-group");
      part.append(el("h5", "", group.title), factList(group.facts, acts));
      return part;
    }));
    all.hidden = !machine;
    expanded = false;
    all.setAttribute("aria-expanded", "false");
    setText(all, allWords(b.facts.length));
    showSheet(!machine);
    setLine(off, offWords(b.off));
    setLine(since, past ? "" : sinceWords(b));
    setText(kept, b.saved ? KEPT_WORDS : NOT_SAVED_WORDS);
    wiki.hidden = b.wikipedia.length === 0;
    wikiButtons(b, past);
  }

  function toToday(): void {
    pastTurn++;
    view = "today";
    render(todayB, false);
  }

  /** Today's briefing, kept and shown unless a past day is; what was read (null: none), or false when it could not
   * be read or came too late. */
  async function loadBriefing(mine: number): Promise<Briefing | null | false> {
    const asked = favouritesNow;
    try {
      const answer = await api.getBriefing();
      if (mine !== turn) return false;
      const raw = briefingOf(answer);
      const b = raw === null || raw === undefined ? null : cleanBriefing(raw);
      todayB = b;
      favouritesRead = asked;
      if (view === "today") render(b, false);
      else setText(make, makeWords());
      return b;
    } catch (error) {
      if (mine !== turn) return false;
      console.warn("could not read the World briefing", error);
      say(error instanceof EngineSaid ? refusedWords(error.sentence, error.status) : NO_ENGINE_WORDS);
      return false;
    }
  }

  async function openPast(day: string): Promise<void> {
    const mine = ++pastTurn;
    const now = turn;
    let answer: unknown;
    try {
      answer = await api.getBriefingDay(day);
    } catch (error) {
      if (mine !== pastTurn || now !== turn) return;
      console.warn("could not read a past World briefing", error);
      say(error instanceof EngineSaid ? (error.status === 404 ? PAST_GONE_WORDS
        : refusedWords(error.sentence, error.status)) : NO_ENGINE_WORDS);
      return;
    }
    if (mine !== pastTurn || now !== turn) return;
    const b = cleanBriefing(briefingOf(answer));
    if (b === null || b.day !== day) {
      say(PAST_GONE_WORDS);
      return;
    }
    if (!working) say("");
    view = "past";
    render(b, true);
    // Read out where the user now is (the line above the past day), with "Back to today" next.
    viewing.focus();
  }

  const past = initBriefingPast(pastButton, days, (day) => void openPast(day), () => localDay(new Date()),
    () => say(NO_ENGINE_WORDS));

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
      job = jobOf(answer);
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
    await ended(job, mine);
  }

  /** A job that is over (or none): today's briefing read again, and the line under the button says how it ended
   * (announced), in place of anything said before (the busy words, or a Stop that came too late). */
  async function ended(job: BriefingJob | null, mine: number): Promise<void> {
    setWorking(false);
    if (job?.state === "failed" || job?.state === "stopped") {
      say(job.state === "failed" ? FAILED_WORDS : STOPPED_WORDS);
      await loadBriefing(mine);
      return;
    }
    say("");
    const b = await loadBriefing(mine);
    if (b !== false) say(b ? readyWords(b) : FAILED_WORDS);
  }

  /** Where a briefing being made stands, and today's briefing. `keep`: the words said stay (a refusal just said). */
  async function look(keep = false): Promise<void> {
    const mine = turn;
    let job: BriefingJob | null = null;
    try {
      const answer = await api.getBriefingJob();
      if (mine !== turn) return;
      job = jobOf(answer);
    } catch (error) {
      if (mine !== turn) return;
      console.warn("could not ask how the World briefing stands", error);
    }
    if (job?.state === "running") {
      pollSince = performance.now();
      follow(job, mine);
    } else {
      if (working) setWorking(false);
      if (!keep) say("");       // nothing is being made: words of an earlier turn (the busy ones) are out of date
    }
    await loadBriefing(mine);
  }

  async function start(): Promise<void> {
    if (working) {
      say(BUSY_WORDS);
      return;
    }
    if (view === "past") toToday();
    say("");
    const mine = turn;
    jobSeconds = 0;
    jobAt = performance.now();
    step = "gathering";
    pollSince = performance.now();
    starting = true;
    make.setAttribute("aria-disabled", "true");
    setWorking(true);
    showWait();
    try {
      const answer = await api.makeBriefing();
      if (mine !== turn) return;
      const job = jobOf(answer);
      if (job === null) {
        setWorking(false);
        say(FAILED_WORDS);
        return;
      }
      guardStop();
      follow(job, mine);
    } catch (error) {
      if (mine !== turn) return;
      setWorking(false);
      say(error instanceof EngineSaid ? refusedWords(error.sentence, error.status) : NO_ENGINE_WORDS);
      if (error instanceof EngineSaid && error.status === 409) void look(true);
    } finally {
      starting = false;
      if (performance.now() >= stopFrom) make.setAttribute("aria-disabled", "false");
    }
  }

  async function stop(): Promise<void> {
    if (stopping) return;
    stopping = true;
    const mine = turn;
    try {
      await api.stopBriefing();
      if (mine !== turn) return;
      turn++;                   // the poll on its way is about a briefing that is no more
      setWorking(false);
      say(STOPPED_WORDS);
    } catch (error) {
      if (mine !== turn) return;
      if (!(error instanceof EngineSaid) || error.status !== 409) {
        say(error instanceof EngineSaid ? refusedWords(error.sentence, error.status) : NO_ENGINE_WORDS);
        return;
      }
      // Too late: it is being saved, or it ended before this window's next look. Ask how it stands.
      turn++;                   // the poll on its way says nothing now: this answer does
      const now = turn;
      let job: BriefingJob | null = null;
      try {
        job = jobOf(await api.getBriefingJob());
      } catch (asking) {
        console.warn("could not ask how the World briefing stands", asking);
      }
      if (now !== turn) return;
      if (job?.state === "running") {
        // Being saved: the engine's words say so; follow it to its end.
        say(refusedWords(error.sentence, error.status));
        pollSince = performance.now();
        follow(job, now);
        return;
      }
      // It ended already: say how, not the refusal.
      await ended(job, now);
    } finally {
      stopping = false;
    }
  }

  make.addEventListener("click", () => {
    if (!working) void start();
    else if (stopReady()) void stop();   // a second click of a double-click, or before the job exists: nothing
  });
  // The favourites changed (one starred or unstarred, or a plane hidden at its owner's request): today's briefing is
  // asked for again while it is on show, and no favourite's fact moves the map until it is here.
  bus.on("favourites", () => {
    if (!todayB?.facts.some((fact) => fact.kind === "favourite")) return;
    favouritesNow++;
    if (shown && !working) void loadBriefing(turn);
  });
  back.addEventListener("click", () => {
    toToday();
    make.focus();
  });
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
      if (shown) {
        past.close();
        if (view === "past") toToday();
        void look();
      }
    },
  };
}
