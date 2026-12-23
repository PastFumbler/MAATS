// An area's summary (docs/ARCHITECTURE.md, "Watched areas (part 2)"), drawn INSIDE the open row of the Watched areas
// block (#newspanel-watch) by ui/watchedareas.ts, which keeps its state and handles its buttons (each has a data-act,
// and a fact's button its data-fact). No id is made here: class names only.
//
// "Write a summary" (Stop while it is being written), the wait line (its step is announced by the block's own line,
// #newspanel-watch-said, which stays on the page: this part is rebuilt as the step changes), then the summary: the
// line that says who wrote it, from what and when it was made (a kept one is shown again on later days), the local
// AI's checked sentences (each ending with the numbers of its facts: an official fact's number opens its notice, a
// count's number lists the stories it counts, any other's shows its place on the map), or the plain list of facts;
// "Show the facts";
// and under it the press stories, put there by the app (never by the AI), word for word as their publishers wrote
// them, each opening in the News tab's own item view. Everything is plain text (textContent).

import { chipWords, MAP_WORDS, mapTip, REPLACED_LINE_WORDS, LEAD_REPLACED_WORDS } from "../briefinglogic";
import type { Step } from "../briefinglogic";
import type { NewsRow } from "../protocol";
import {
  areaBylineWords, areaMadeWords, areaOffWords, areaSheetWords, areaWhyWords, FACTS_HIDE_WORDS, FACTS_SHOW_WORDS, NOTICE_WORDS,
  pressHeadWords, storiesWords, STORIES_HIDE_WORDS, SUMMARY_KEPT, SUMMARY_NOT_SAVED, SUMMARY_NOTE, SUMMARY_OPENED,
  SUMMARY_PRESS_NOTE, SUMMARY_STOP_TIP, SUMMARY_STOP_WORDS, summaryCiteTip, summaryStepWords, summaryTimeWords,
  WRITE_AGAIN_WORDS, WRITE_TIP, WRITE_WORDS,
} from "../watchedareaslogic";
import type { AreaFact, AreaSummary } from "../watchedareaslogic";
import { el } from "./kit";
import { setTip } from "./tooltip";

/** What the open row's summary part shows. */
export interface SummaryShown {
  /** The area's name (the user's own words), for the line at the top. */
  name: string;
  summary: AreaSummary | null;
  /** Being written now: the step, and the seconds so far (the tick keeps the time fresh in place). */
  working: { step: Step | null; seconds: number } | null;
  factsOpen: boolean;
  /** The fact whose counted stories are listed, or null. */
  storiesOpen: string | null;
  /** The engine's clock, in seconds. */
  now: number;
}

function button(className: string, text: string, act: string, fact?: string): HTMLButtonElement {
  const node = el("button", className, text);
  node.type = "button";
  node.dataset.act = act;
  if (fact) node.dataset.fact = fact;
  return node;
}

/** The stories a count counts, as rows of the News list. */
function counted(fact: AreaFact, s: AreaSummary, row: (r: NewsRow) => HTMLLIElement): HTMLUListElement {
  const list = el("ul", "news-watch-counted");
  list.dataset.list = `counted-${fact.id}`;
  list.append(...fact.stories.map((n) => s.press.find((entry) => entry.n === n))
    .filter((entry): entry is AreaSummary["press"][number] => entry !== undefined).map((entry) => row(entry.row)));
  return list;
}

/** One fact: its sentence, its small line, its credit, and what it opens (the map, its notice, its stories). */
function factItem(fact: AreaFact, v: SummaryShown, s: AreaSummary, row: (r: NewsRow) => HTMLLIElement): HTMLLIElement {
  const item = el("li", "news-briefing-fact");
  item.dataset.fact = fact.id;
  item.append(el("p", "news-briefing-sentence", fact.text), el("p", "news-briefing-chip", chipWords(fact)));
  if (fact.credit) item.append(el("p", "news-briefing-credit", fact.credit));
  const acts = el("div", "news-watch-fact-acts");
  if (fact.place) {
    const map = button("news-briefing-map", MAP_WORDS, "summary-map", fact.id);
    setTip(map, mapTip(fact.place.name));
    acts.append(map);
  }
  if (fact.open) acts.append(button("news-briefing-map", NOTICE_WORDS, "summary-notice", fact.id));
  const listed = v.storiesOpen === fact.id && fact.stories.length > 0;
  if (fact.stories.length) {
    const toggle = button("news-briefing-map", listed ? STORIES_HIDE_WORDS : storiesWords(fact.stories.length),
      "summary-stories", fact.id);
    toggle.setAttribute("aria-expanded", String(listed));
    acts.append(toggle);
  }
  if (acts.childElementCount) item.append(acts);
  if (listed) item.append(counted(fact, s, row));
  return item;
}

function factList(facts: AreaFact[], v: SummaryShown, s: AreaSummary,
  row: (r: NewsRow) => HTMLLIElement): HTMLUListElement {
  const list = el("ul", "news-briefing-facts");
  list.append(...facts.map((fact) => factItem(fact, v, s, row)));
  return list;
}

/** A fact's number under a sentence: a button when it opens something, else plain words. */
function cite(fact: AreaFact): HTMLElement {
  const opens = fact.open !== null || fact.stories.length > 0 || fact.place !== null;
  const node = opens ? button("news-briefing-cite", fact.id, "summary-cite", fact.id) : el("span", "news-briefing-cite",
    fact.id);
  node.dataset.fact = fact.id;
  setTip(node, summaryCiteTip(fact));
  return node;
}

/** A checked sentence (or the opening line), or the facts in its place when it did not match them. */
function sentence(text: string | null, replaced: boolean, ids: string[], facts: Map<string, AreaFact>, note: string,
  v: SummaryShown, s: AreaSummary, row: (r: NewsRow) => HTMLLIElement): HTMLElement[] {
  const cited = ids.map((id) => facts.get(id)).filter((fact): fact is AreaFact => fact !== undefined);
  if (replaced || text === null) {
    return [el("p", "news-briefing-replaced-note", note), factList(cited, v, s, row)];
  }
  const cites = el("div", "news-briefing-cites");
  cites.append(...cited.map(cite));
  const nodes: HTMLElement[] = [el("p", "news-briefing-text", text), cites];
  // A count's stories, listed under the sentence whose number was pressed.
  const open = cited.find((fact) => fact.id === v.storiesOpen && fact.stories.length > 0);
  if (open) nodes.push(counted(open, s, row));
  return nodes;
}

/** The summary part of an open row. `row` draws a press story as the News list does. */
export function summaryPart(v: SummaryShown, row: (r: NewsRow) => HTMLLIElement): HTMLElement {
  const box = el("div", "news-watch-summary");
  const s = v.summary;
  const write = v.working
    ? button("news-watch-button news-watch-write", SUMMARY_STOP_WORDS, "summary-stop")
    : button("news-watch-button news-watch-write", s ? WRITE_AGAIN_WORDS : WRITE_WORDS, "summary");
  setTip(write, v.working ? SUMMARY_STOP_TIP : WRITE_TIP);
  box.append(write);
  if (v.working) {
    const wait = el("p", "news-watch-summary-wait");
    wait.append(el("span", "news-watch-summary-step", summaryStepWords(v.working.step)),
      el("span", "news-watch-summary-time", summaryTimeWords(v.working.seconds)));
    box.append(wait);
  }
  if (!s) {
    box.append(el("p", "news-watch-small", SUMMARY_NOTE));
    return box;
  }
  const facts = new Map(s.facts.map((fact) => [fact.id, fact]));
  const lines: string[] = [];
  if (s.written && s.model) {
    lines.push(areaBylineWords(s.model, s.facts.length, v.name, s, v.now, s.replaced, s.leftOut));
  } else if (s.facts.length) lines.push(areaSheetWords(s.facts.length, v.name, s, v.now));
  lines.push(areaMadeWords(s.made, v.now));
  const why = areaWhyWords(s, v.now);
  if (why && !s.written) lines.push(why);
  if (s.by === "open") lines.push(SUMMARY_OPENED);
  if (!s.saved) lines.push(SUMMARY_NOT_SAVED);
  const off = areaOffWords(s.off);
  if (off) lines.push(off);
  box.append(el("p", "news-watch-summary-by", lines.join(" ")));
  if (s.written) {
    if (s.lead) {
      const lead = el("div", "news-watch-summary-lead");
      lead.append(...sentence(s.lead.text, s.lead.replaced, s.lead.facts, facts, LEAD_REPLACED_WORDS, v, s, row));
      box.append(lead);
    }
    const list = el("ul", "news-briefing-lines");
    for (const one of s.sentences) {
      const item = el("li", "news-briefing-line");
      item.dataset.facts = one.facts.join(" ");
      if (one.replaced || one.text === null) item.classList.add("news-briefing-replaced");
      item.append(...sentence(one.text, one.replaced, one.facts, facts, REPLACED_LINE_WORDS, v, s, row));
      list.append(item);
    }
    box.append(list);
    if (s.facts.length) {
      const toggle = button("news-watch-act news-watch-facts", v.factsOpen ? FACTS_HIDE_WORDS : FACTS_SHOW_WORDS,
        "summary-facts");
      toggle.setAttribute("aria-expanded", String(v.factsOpen));
      box.append(toggle);
      if (v.factsOpen) box.append(factList(s.facts, v, s, row));
    }
  } else if (s.facts.length) {
    // The plain list: in the AI's order when it gave one, else as the app gathered them.
    const order = s.order.length ? s.order.map((id) => facts.get(id)).filter((f): f is AreaFact => f !== undefined)
      .concat(s.facts.filter((fact) => !s.order.includes(fact.id))) : s.facts;
    box.append(factList(order, v, s, row));
  }
  const under = s.under.map((n) => s.press.find((entry) => entry.n === n))
    .filter((entry): entry is AreaSummary["press"][number] => entry !== undefined);
  if (under.length) {
    const press = el("div", "news-watch-summary-press");
    const list = el("ul", "news-watch-press");
    list.dataset.list = "summary-press";
    list.append(...under.map((entry) => row(entry.row)));
    press.append(el("h5", "news-watch-items-head", pressHeadWords(s, v.now)), list,
      el("p", "news-watch-small", SUMMARY_PRESS_NOTE));
    box.append(press);
  }
  box.append(el("p", "news-watch-kept", SUMMARY_KEPT));
  return box;
}
