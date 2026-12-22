// The themes of the World briefing (docs/ARCHITECTURE.md, "World briefing (part 2)"), drawn inside the one block
// #newspanel-briefing by ui/briefing.ts: a theme's heading, then the local AI's checked sentences (each ending with
// the numbers of its facts) or, in the order view, the app's own fact sentences; a sentence that did not match its
// facts shows those facts instead, marked; then "In the press", the stories the app (never the AI) put under it.
//
// Everything is plain text (textContent). A fact with a place can show it on the map (the shared "place:show");
// a press story is opened by the engine, which is sent only its day and number.

import {
  chipWords, citeTip, MAP_WORDS, mapTip, pastStoryWords, PRESS_HEAD, READ_TIP, readWords, REPLACED_LINE_WORDS,
  storyByWords, themeTitle, WIKI_CHANGED_WORDS,
} from "../briefinglogic";
import type { Briefing, BriefingFact, BriefingSentence, BriefingTheme } from "../briefinglogic";
import { el } from "./kit";
import { setTip } from "./tooltip";

export interface ThemeActs {
  /** Show a fact's place on the map. */
  fly(fact: BriefingFact): void;
  /** Open press story `n` of the briefing on show. */
  read(n: number): void;
}

/** One fact: its sentence, the small line of its number, source, date and age, its credit, and "Show on the map". */
export function factItem(fact: BriefingFact, act: ThemeActs): HTMLLIElement {
  const item = el("li", "news-briefing-fact");
  item.dataset.fact = fact.id;
  item.append(el("p", "news-briefing-sentence", fact.text), el("p", "news-briefing-chip", chipWords(fact)));
  if (fact.credit) item.append(el("p", "news-briefing-credit", fact.credit));
  if (fact.place) {
    const place = fact.place;
    const map = el("button", "news-briefing-map", MAP_WORDS);
    map.type = "button";
    setTip(map, mapTip(place.name));
    map.addEventListener("click", () => act.fly(fact));
    item.append(map);
  }
  return item;
}

export function factList(facts: BriefingFact[], act: ThemeActs): HTMLUListElement {
  const list = el("ul", "news-briefing-facts");
  list.append(...facts.map((fact) => factItem(fact, act)));
  return list;
}

export function known(ids: string[], facts: Map<string, BriefingFact>): BriefingFact[] {
  return ids.map((id) => facts.get(id)).filter((fact): fact is BriefingFact => fact !== undefined);
}

/** A fact's number under a written sentence: a button that shows its place on the map, or plain words when it has
 * none. Its tip names the fact's source, date and age; the fact's own sentence is in the list of all facts. */
function cite(fact: BriefingFact, act: ThemeActs): HTMLElement {
  if (fact.place) {
    const button = el("button", "news-briefing-cite", fact.id);
    button.type = "button";
    button.dataset.fact = fact.id;
    setTip(button, citeTip(fact));
    button.addEventListener("click", () => act.fly(fact));
    return button;
  }
  const span = el("span", "news-briefing-cite", fact.id);
  span.dataset.fact = fact.id;
  setTip(span, citeTip(fact));
  return span;
}

/** A checked sentence of the AI's (a theme's, or the opening line): its words, then the numbers of its facts, and
 * Wikipedia's credit when it rests on World today. */
export function sentenceNodes(text: string, cited: BriefingFact[], act: ThemeActs): HTMLElement[] {
  const cites = el("div", "news-briefing-cites");
  cites.append(...cited.map((fact) => cite(fact, act)));
  const nodes: HTMLElement[] = [el("p", "news-briefing-text", text), cites];
  // Wikipedia's words put in other words: its licence asks for the credit, and for saying that they were changed.
  if (cited.some((fact) => fact.kind === "world")) nodes.push(el("p", "news-briefing-credit", WIKI_CHANGED_WORDS));
  return nodes;
}

/** A sentence of the AI's that did not match its facts: the note saying so, then those facts. */
export function replacedNodes(note: string, cited: BriefingFact[], act: ThemeActs): HTMLElement[] {
  return [el("p", "news-briefing-replaced-note", note), factList(cited, act)];
}

function line(sentence: BriefingSentence, facts: Map<string, BriefingFact>, act: ThemeActs): HTMLLIElement {
  const item = el("li", "news-briefing-line");
  item.dataset.facts = sentence.facts.join(" ");
  const cited = known(sentence.facts, facts);
  if (sentence.replaced || sentence.text === null) {
    item.classList.add("news-briefing-replaced");
    item.append(...replacedNodes(REPLACED_LINE_WORDS, cited, act));
    return item;
  }
  item.append(...sentenceNodes(sentence.text, cited, act));
  return item;
}

function pressBox(theme: BriefingTheme, b: Briefing, act: ThemeActs): HTMLElement | null {
  const stories = theme.press.map((n) => b.press.find((entry) => entry.n === n))
    .filter((entry): entry is Briefing["press"][number] => entry !== undefined);
  if (stories.length === 0) return null;
  const box = el("div", "news-briefing-press");
  const list = el("ul", "news-briefing-stories");
  for (const story of stories) {
    const item = el("li", "news-briefing-story");
    item.dataset.press = String(story.n);
    item.append(el("p", "news-briefing-headline", story.title ?? pastStoryWords(story.publisher)));
    if (story.title !== null) item.append(el("p", "news-briefing-story-by", storyByWords(story)));
    const read = el("button", "news-briefing-read", readWords(story.publisher));
    read.type = "button";
    setTip(read, READ_TIP);
    read.addEventListener("click", () => act.read(story.n));
    item.append(read);
    list.append(item);
  }
  box.append(el("h5", "", PRESS_HEAD), list);
  return box;
}

/** One theme of the AI's text: its heading, its sentences (or facts), and its press stories. */
export function themeSection(theme: BriefingTheme, b: Briefing, facts: Map<string, BriefingFact>,
  act: ThemeActs): HTMLElement {
  const section = el("section", "news-briefing-theme");
  section.append(el("h4", "", themeTitle(theme, b)));
  if (theme.sentences.length > 0) {
    const lines = el("ul", "news-briefing-lines");
    lines.append(...theme.sentences.map((sentence) => line(sentence, facts, act)));
    section.append(lines);
  } else {
    section.append(factList(known(theme.facts, facts), act));
  }
  const press = pressBox(theme, b, act);
  if (press) section.append(press);
  return section;
}
