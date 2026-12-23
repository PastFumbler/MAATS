// The News tab of the docked panel: the list (newest first, with filters, and
// above it the few most serious items that are on the map), and one item at a
// time (with the other items of its spot on the map, if any).
//
// What is shown of a press story is its headline, its publisher, its age and a
// button that has the ENGINE open the article in the PC's browser. Never its
// text: no publisher permits that, the engine does not keep it, and should one
// ever arrive it is dropped on the way in (cleanItem in newslogic.ts). Official
// alerts and MAATS's own chokepoint figures are shown in full, with the credit
// their source asks for.
//
// A few official notices get a TL;DR above their Open button (ui/tldr.ts; docs/ARCHITECTURE.md, "TL;DR in a
// news item"): only when the engine says the item may have one. Press stories never do.
//
// Above the list a switch chooses between the newest news and the busiest places (ui/busiest.ts;
// docs/ARCHITECTURE.md, "Busiest places in the news"). A place chosen there shows its news here the way
// "Look for news in this area" does, and its way back leads to the busiest places again.
// Under the busiest places stands World today from Wikipedia (ui/worldtoday.ts; "World today from Wikipedia").
//
// Everything a feed sent is put on the page as plain text (textContent), and
// nothing of it is ever an address this window goes to: the window holds no
// article address at all. The only links are a credit's home page and the oil
// price's source, and only when they are https.

import { api } from "../api";
import { bus } from "../bus";
import { placeCountWords, placeNoteWords, theName, whyWords } from "../busiestlogic";
import { engineNow } from "../clock";
import {
  areaCountWords, areaSearchedWords, areaWhyWords, cleanItem, cleanOil, cleanPins, cleanRows, countTags, dayWords,
  filterRows, isNewsId, kindWords, matesOf, newsAge, oilWords, placeWords, SEVERITY_WORDS, TAG_LABELS, dockView,
  topicsWords, topRows,
} from "../newslogic";
import type { NewsArea } from "../newslogic";
import { glyphSvg, LEGEND_NOTES, NEWS_SYMBOLS, pinSignSvg, SYMBOL_NAMES, symbolPrefix, symbolWords } from "../newsglyphs";
import { NEWS_TAGS } from "../protocol";
import type { NewsItem, NewsList, NewsRow, NewsSymbol, NewsTag, Oil, StormName } from "../protocol";
import { initBriefing } from "./briefing";
import { initBusiest } from "./busiest";
import { initWorldToday } from "./worldtoday";
import { initWatchedAreas } from "./watchedareas";
import { initTrucking } from "./trucking";
import { latitude, longitude } from "./format";
import { byId, el, icon } from "./kit";
import { dockDo, dockNow, newsInFront, onDock } from "./newstabs";
import { showTopicBoxes, topicsOff } from "./newstopics";
import { setTip } from "./tooltip";
import { initTldr } from "./tldr";
import { FULL_NOTICE_NOTE } from "../tldrlogic";
import type { TldrFrom } from "../protocol";

/** After a list that could not be read, or was read before the engine had the layer on. */
const RETRY_MS = 4000;
/** The ages on show are written again this often. */
const AGES_EVERY_MS = 20 * 1000;
/** How long "Opened in your browser" stays. */
const OPENED_SHOWN_MS = 6000;

const GONE = "This item is no longer in the news.";
const NO_ANSWER = "The engine did not answer.";

/** A short word for what an item is, where it is not a publisher's headline. */
function kindChip(row: Pick<NewsRow, "kind" | "severity">): string {
  return row.kind === "press" ? "" : row.kind === "chokepoint" ? "Traffic count" : kindWords(row);
}

/** A link that opens outside the window: target=_blank is handed to the PC's own browser. */
function outsideLink(words: string, address: string): HTMLAnchorElement {
  const link = el("a", "", words);
  link.href = address;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  return link;
}

/**
 * The sign of a circle on the map, as it looks there: the glyph of what
 * happened on a disc in the colour of its severity, with its ring ("News
 * symbols"); for an item about a ship sinking, the sinking marker's glyph in
 * its own colour (see styles.css).
 */
function pinSign(severity: number, sinking = false, read = false, symbol: NewsSymbol = "other",
  storm: StormName | null = null): SVGSVGElement {
  const sign = sinking ? icon("sinking") : pinSignSvg(symbol);
  sign.classList.add("news-pin");
  if (sinking) sign.classList.add("is-sinking");
  // Read: the dot without its ring, as on the map ("News on the map", 4).
  if (read) sign.classList.add("is-read");
  sign.removeAttribute("aria-hidden");
  sign.setAttribute("role", "img");
  sign.setAttribute("aria-label", sinking ? "On the map: a sinking ship"
    : `On the map: ${symbol === "other" ? "" : `${symbolWords(symbol, storm).toLowerCase()}, `}`
      + (SEVERITY_WORDS[severity] ?? SEVERITY_WORDS[1]).toLowerCase());
  return sign;
}

/**
 * The legend under "Symbols" ("News symbols"): what the colour says, and
 * every symbol with its name, in the order of the set. Made once: it never
 * changes.
 */
function legendOf(): HTMLElement[] {
  const colours = el("p", "news-legend-colours");
  colours.append("The colour says how serious:");
  for (const [severity, words] of [[1, "notice"], [2, "warning"], [3, "severe"]] as const) {
    const dot = el("span", "news-legend-colour");
    dot.dataset.severity = String(severity);
    dot.append(el("span", "news-legend-dot"), words);
    colours.append(dot);
  }
  const list = el("ul", "news-legend-list");
  for (const symbol of NEWS_SYMBOLS) {
    const line = el("li", "news-legend-row");
    line.dataset.symbol = symbol;
    const sign = pinSignSvg(symbol);
    sign.classList.add("news-legend-sign");
    const words = el("span", "news-legend-words");
    words.append(el("span", "news-legend-name", SYMBOL_NAMES[symbol]));
    const note = LEGEND_NOTES[symbol];
    if (note) words.append(el("span", "news-legend-note", note));
    line.append(sign, words);
    list.append(line);
  }
  return [colours, list];
}

function sourceWords(row: Pick<NewsRow, "source" | "also">): string {
  return row.also.length ? `${row.source}, also in ${row.also.join(", ")}` : row.source;
}

function ageSpan(published: number): HTMLElement {
  const age = el("span", "news-age", newsAge(engineNow() - published));
  age.dataset.published = String(published);
  return age;
}

function tagChips(row: Pick<NewsRow, "kind" | "tags" | "severity">): HTMLElement {
  const chips = el("span", "news-tags");
  if (kindChip(row)) chips.append(el("span", "news-tag is-kind", kindChip(row)));
  for (const tag of row.tags) chips.append(el("span", "news-tag", TAG_LABELS[tag]));
  return chips;
}

export function initNewsPanel(): void {
  const oilLine = byId("newspanel-oil");
  const listView = byId("newspanel-listview");
  const filters = byId("newspanel-filters");
  const topicsOpen = byId<HTMLButtonElement>("newspanel-topics-open");
  const topicsWordsSpan = byId("newspanel-topics-words");
  const onMap = byId<HTMLButtonElement>("newspanel-onmap");
  const empty = byId("newspanel-empty");
  const list = byId("newspanel-list");
  const itemView = byId("newspanel-item");
  const back = byId<HTMLButtonElement>("newsitem-back");
  const backWords = back.querySelector("span")!;
  const body = byId("newsitem-body");
  const notice = byId("newsitem-notice");
  const kindLine = byId("newsitem-kind");
  const title = byId("newsitem-title");
  const meta = byId("newsitem-meta");
  const place = byId("newsitem-place");
  const text = byId("newsitem-text");
  const open = byId<HTMLButtonElement>("newsitem-open");
  const locate = byId<HTMLButtonElement>("newsitem-locate");
  const openText = byId("newsitem-open-text");
  const note = byId("newsitem-note");
  const also = byId("newsitem-also");
  const credit = byId("newsitem-credit");
  const ship = byId<HTMLButtonElement>("newsitem-ship");
  const shipText = byId("newsitem-ship-text");
  const shipGone = byId("newsitem-ship-gone");
  const alertsSwitch = byId<HTMLButtonElement>("newspanel-alerts");
  const symbolsOpen = byId<HTMLButtonElement>("newspanel-symbols-open");
  const legend = byId("newspanel-symbols");
  const areaBlock = byId("newspanel-area");
  const areaCount = byId("newspanel-area-count");
  const areaWords = byId("newspanel-area-words");
  const areaBack = byId<HTMLButtonElement>("newspanel-area-back");
  const areaBackWords = areaBack.querySelector("span") ?? areaBack;
  const views = byId("newspanel-views");
  const viewNewest = byId<HTMLButtonElement>("newspanel-view-newest");
  const viewBusiest = byId<HTMLButtonElement>("newspanel-view-busiest");
  const busiestView = byId("newspanel-busiest");
  const busy = initBusiest();
  // World today from Wikipedia: the view's second group, under the busiest places (ui/worldtoday.ts).
  const world = initWorldToday();
  // The World briefing: one block at the top of the same view, above the busiest places (ui/briefing.ts).
  const brief = initBriefing();
  // Watched areas: one block above the list, in both views (ui/watchedareas.ts).
  const watched = initWatchedAreas();
  // US trucking: one block above the list, in the Newest view only (ui/trucking.ts).
  const trucking = initTrucking();
  /** What the list view shows: the newest news, or the busiest places. Not kept: Newest each time the layer comes on. */
  let view: "newest" | "busiest" = "newest";
  /** The note under a press story's Open button, as index.html has it. */
  const pressNote = note.textContent ?? "";
  const tldr = initTldr(body);
  /** Whether the item on show may get a TL;DR, from the engine's full item. */
  let shownTldr: TldrFrom | null = null;
  const creditWords = (): string => credit.textContent ?? "";

  // The legend ("News symbols"): made once, folded away under its button (index.html's key icon).
  legend.replaceChildren(...legendOf());
  symbolsOpen.addEventListener("click", () => {
    legend.hidden = !legend.hidden;
    symbolsOpen.setAttribute("aria-expanded", String(!legend.hidden));
  });

  // ---------------------------------------------------------------- the list

  let rows: NewsRow[] = [];
  let tags: NewsList["tags"] = [];
  let listOil: Oil | null = null;
  /** A list has been read since the layer was switched on. */
  let loaded = false;
  let failed = false;
  /** The `rev` the list on show was read for. */
  let heldRev = -1;
  let asking = false;
  let retryTimer = 0;
  /** Goes up when the layer goes off: answers still on their way are dropped. */
  let turn = 0;
  let onMapOnly = false;
  /** Items marked read by this window: their rows say so at once, before the engine's next list. */
  const readHere = new Map<string, number>();
  /** What the filters, the list and the oil line say right now: each is rebuilt only when that changes. */
  let filtersKey = "", listKey = "", oilKey = "";
  /**
   * "Look for news in this area" (ui/areanews.ts): while it holds an answer the
   * list shows that area's items, each with why, under a line saying what was
   * looked for and the way back. The topics and "On the map only" still apply.
   */
  let area: NewsArea | null = null;
  /** Of the area's items: why each is there, and where its circle stands. */
  let areaWhy = new Map<string, string>();
  let areaSpot = new Map<string, [number, number]>();

  const wantedRev = (): number => bus.latest("news")?.rev ?? 0;

  /** Reads the list when the News tab is in front and what it shows is not the engine's latest. */
  async function readList(): Promise<void> {
    if (asking || !newsInFront() || (loaded && heldRev === wantedRev())) return;
    clearTimeout(retryTimer);
    asking = true;
    const mine = turn, rev = wantedRev();
    let again = false;
    let answer: NewsList | undefined;
    let refused = false;
    try {
      answer = await api.getNews();
    } catch (error) {
      console.warn("could not read the news", error);
      refused = true;
    }
    asking = false;
    // The layer went off (and perhaps on again) while the engine was thinking: that answer is of no use.
    if (mine !== turn) return void readList();
    if (refused) {
      failed = true;
      again = true;
    } else {
      failed = false;
      if (answer?.on === true) {
        rows = cleanRows(answer.items);
        tags = Array.isArray(answer.tags) ? answer.tags : countTags(rows);
        listOil = cleanOil(answer.oil);
        loaded = true;
        heldRev = rev;
      } else {
        // The switch was flipped a moment ago and the engine has not caught up: ask once more soon.
        again = true;
      }
    }
    showOil();
    showList();
    checkItemHeld();
    // The engine's "news" message came in while this question was under way (the
    // question had overtaken the switch): the engine has caught up, so ask at
    // once and do not leave "Fetching the news" standing for four seconds.
    if (again && !refused && rev !== wantedRev()) void readList();
    else if (again) retryTimer = window.setTimeout(() => void readList(), RETRY_MS);
    // Something changed while this was under way.
    else if (heldRev !== wantedRev()) void readList();
  }

  /** The topics: the button that says how many are ticked, and the tick boxes under it with the counts. */
  function showFilters(): void {
    const off = topicsOff();
    const counts = new Map<NewsTag, number>();
    for (const one of tags) {
      if (Array.isArray(one) && (NEWS_TAGS as readonly string[]).includes(one[0]) && typeof one[2] === "number") {
        counts.set(one[0], one[2]);
      }
    }
    const key = JSON.stringify([[...counts], off, loaded]);
    if (filtersKey !== key) {
      filtersKey = key;
      showTopicBoxes(filters, loaded ? counts : null);
      const words = topicsWords(off);
      if (topicsWordsSpan.textContent !== words) topicsWordsSpan.textContent = words;
      topicsOpen.dataset.active = String(off.length > 0);
    }
    onMap.setAttribute("aria-pressed", String(onMapOnly));
  }

  /** Read: the engine says so, or this window marked it at a severity at least its own. */
  const isRead = (row: NewsRow): boolean => row.read || (readHere.get(row.id) ?? -1) >= row.severity;

  /** Where "Show on map" takes the map for a row: its own position, else (an area's item) its circle. */
  function spotOf(row: NewsRow): [number, number] | null {
    if (row.lat !== null && row.lon !== null) return [row.lat, row.lon];
    return area ? areaSpot.get(row.id) ?? null : null;
  }

  function rowOf(row: NewsRow): HTMLLIElement {
    const line = el("li", "news-line");
    const read = isRead(row);
    const choose = el("button", "news-row");
    choose.type = "button";
    choose.dataset.news = row.id;
    choose.dataset.kind = row.kind;
    choose.dataset.severity = String(row.severity);
    choose.dataset.onmap = String(row.ping);
    choose.dataset.sinking = String(row.sinking);
    choose.dataset.read = String(read);
    choose.append(el("span", "news-title", row.title));
    choose.dataset.symbol = row.symbol;
    if (row.ping) choose.append(pinSign(row.severity, row.sinking, read, row.symbol, row.storm_name));
    const why = area ? areaWhy.get(row.id) : undefined;
    if (why) choose.append(el("span", "news-why", why));
    const facts = el("span", "news-facts");
    // The topics follow the publisher and the age on the same line where there is room.
    facts.append(el("span", "news-source", sourceWords(row)), ageSpan(row.published), tagChips(row));
    choose.append(facts);
    line.append(choose);
    // "Show on map": beside the row, never inside it (a button holds no button).
    if (spotOf(row) !== null) {
      const find = el("button", "news-locate");
      find.type = "button";
      find.dataset.locate = row.id;
      find.setAttribute("aria-label", `Show on map: ${row.title}`);
      setTip(find, "Show on map");
      find.append(icon("locate"));
      line.append(find);
      line.classList.add("has-locate");
    }
    return line;
  }

  /**
   * The block above the list: the most serious items on the map, whatever
   * their age. It is the list's first entry and scrolls away with it. Its
   * buttons are not rows of the list (class and data attribute differ): every
   * item in it stands in the newest-first list below as well.
   */
  function topOf(top: NewsRow[]): HTMLLIElement {
    const block = el("li", "news-top");
    block.append(el("p", "news-top-label", "Most serious on the map"));
    for (const row of top) {
      const choose = el("button", "news-top-row");
      choose.type = "button";
      choose.dataset.top = row.id;
      choose.dataset.severity = String(row.severity);
      choose.dataset.sinking = String(row.sinking);
      choose.append(pinSign(row.severity, row.sinking, isRead(row), row.symbol, row.storm_name),
        el("span", "news-top-title", row.title), ageSpan(row.published));
      if (row.lat === null || row.lon === null) {
        block.append(choose);
        continue;
      }
      // "Show on map" here too, beside the row (a button holds no button).
      const line = el("div", "news-top-line");
      const find = el("button", "news-top-locate");
      find.type = "button";
      find.dataset.locate = row.id;
      find.setAttribute("aria-label", `Show on map: ${row.title}`);
      setTip(find, "Show on map");
      find.append(icon("locate"));
      line.append(choose, find);
      block.append(line);
    }
    return block;
  }

  function showList(): void {
    showFilters();
    const off = topicsOff();
    const from = area ? area.rows.map((one) => one.row) : rows;
    const shown = filterRows(from, off, onMapOnly);
    // Over the list whenever "On the map only" is off, from what the topics let through; not over an area's items.
    const top = !onMapOnly && !area ? topRows(filterRows(rows, off, false)) : [];
    // Rebuilt only when what it says has changed: the keyboard's place in it survives a new list.
    const key = JSON.stringify([top.map((row) => [row.id, row.title, row.severity, row.published, row.sinking, isRead(row),
      row.symbol, row.storm_name]),
      shown, shown.map(isRead), area ? area.bbox : null]);
    if (listKey !== key) {
      listKey = key;
      const active = document.activeElement instanceof HTMLElement && list.contains(document.activeElement)
        ? document.activeElement : null;
      const focused = active?.dataset.news, focusedTop = active?.dataset.top, focusedLocate = active?.dataset.locate;
      list.replaceChildren(...(top.length ? [topOf(top)] : []), ...shown.map(rowOf));
      if (focused) focusRow(focused);
      else if (focusedLocate && isNewsId(focusedLocate)) {
        const where = active?.classList.contains("news-top-locate") ? ".news-top-locate" : ".news-locate";
        list.querySelector<HTMLElement>(`${where}[data-locate="${focusedLocate}"]`)?.focus({ preventScroll: true });
      } else if (focusedTop && isNewsId(focusedTop)) {
        list.querySelector<HTMLElement>(`[data-top="${focusedTop}"]`)?.focus({ preventScroll: true });
      }
    }
    list.hidden = shown.length === 0 || busiestFront();
    empty.hidden = shown.length !== 0 || busiestFront();
    const fetching = bus.latest("state")?.sources
      .some((source) => source.kind === "news" && source.state === "connecting") ?? false;
    let words = "Nothing matches these filters";
    if (area) words = area.rows.length === 0 ? "Nothing in the news held names this area" : words;
    else if (!loaded) words = failed ? "The engine did not answer. Trying again" : "Fetching the news";
    else if (rows.length === 0) words = fetching ? "Fetching the news" : "No news at the moment";
    if (empty.textContent !== words) empty.textContent = words;
  }

  /** The busiest places stand in the list view's place (a place's own news is an area's list). */
  const busiestFront = (): boolean => view === "busiest" && area === null;

  /** The switch, and which of the two views stands in the list view; the busiest places ask only while in front. */
  function showView(): void {
    const busiest = busiestFront();
    viewNewest.setAttribute("aria-pressed", String(view === "newest"));
    viewBusiest.setAttribute("aria-pressed", String(view === "busiest"));
    // While an area's or a place's news is on show its own way back leads out of it.
    views.hidden = area !== null;
    busiestView.hidden = !busiest;
    onMap.hidden = busiest;
    const now = dockNow();
    const inFront = busiest && now.layerOn && now.item === null && newsInFront();
    busy.setShown(inFront);
    world.setShown(inFront);
    brief.setShown(inFront);
    watched.setShown(area === null && now.layerOn && now.item === null && newsInFront());
    trucking.setShown(view === "newest" && area === null && now.layerOn && now.item === null && newsInFront());
  }

  function chooseView(next: "newest" | "busiest"): void {
    if (next === view) return;
    view = next;
    if (next === "newest") {
      busy.leave();
      world.leave();
    }
    showView();
    showList();
    list.scrollTop = 0;
  }

  function focusRow(id: string): void {
    if (!isNewsId(id)) return;
    list.querySelector<HTMLElement>(`[data-news="${id}"]`)?.focus({ preventScroll: false });
  }

  /** The Brent price in the header: always with its date, and whose figure it is. */
  function showOil(): void {
    // The engine sends the figure with every change; the list's own is only for before the first message.
    const brief = bus.latest("news");
    const oil = !dockNow().layerOn ? null : brief && brief.rev > 0 ? cleanOil(brief.oil) : listOil;
    const key = JSON.stringify(oil);
    if (oilKey === key) return;
    oilKey = key;
    oilLine.hidden = oil === null;
    if (oil === null) {
      oilLine.replaceChildren();
      return;
    }
    const said = oilWords(oil);
    const parts: HTMLElement[] = [el("span", "oil-line", said.line)];
    if (said.change) {
      const change = el("span", "oil-change", said.change);
      change.dataset.direction = said.direction;
      parts.push(change);
    }
    if (oil.credit) {
      const who = el("span", "oil-credit");
      who.append(oil.link ? outsideLink(oil.credit, oil.link) : oil.credit);
      parts.push(who);
    }
    oilLine.replaceChildren(...parts);
    setTip(oilLine, `${oil.credit ? `${oil.credit}. ` : ""}The official daily price of Brent crude oil for `
      + `${dayWords(oil.date, true)}. It is published about a week late`
      + `${said.change ? `; "${said.change}" is against the figure before it` : ""}.`);
  }

  // ---------------------------------------------------------------- one item

  /** The item on show, or null while the list is. */
  let shownId: string | null = null;
  /** Its position (for "Show on map") and its severity (it is read at that severity), once known. */
  let shownPlace: { lat: number; lon: number } | null = null;
  let shownSeverity = -1;
  /** Goes up whenever another item is shown: late answers of an earlier one are dropped. */
  let itemTurn = 0;
  let noticeTimer = 0;
  /** The notice on show says that the item is gone (and may be taken back if it returns). */
  let saidGone = false;

  function showNotice(words: string, alarm = false, lastsMs = 0): void {
    clearTimeout(noticeTimer);
    saidGone = words === GONE;
    if (notice.textContent !== words) notice.textContent = words;
    notice.hidden = words === "";
    notice.classList.toggle("is-alarm", alarm);
    if (lastsMs) noticeTimer = window.setTimeout(() => showNotice(""), lastsMs);
  }

  /** Fills the item view from a row (the engine's answer is still on its way) or from the full item. */
  function fillItem(item: NewsRow | NewsItem): void {
    const full = "credit" in item ? item : null;
    itemView.dataset.news = item.id;
    itemView.dataset.kind = item.kind;
    itemView.dataset.severity = String(item.severity);
    itemView.dataset.sinking = String(item.sinking);

    const kindParts: (Node | string)[] = [];
    kindLine.dataset.symbol = item.symbol;
    if (item.sinking) {
      // A sinking ship says so first, with the glyph of its marker, whether or not it has a position.
      kindParts.push(pinSign(item.severity, true), `Sinking ship. ${kindWords(item)}`);
    } else {
      // What happened first ("News symbols"): the pin's own sign for an item on the map, the glyph alone otherwise.
      if (item.ping) kindParts.push(pinSign(item.severity, false, false, item.symbol, item.storm_name));
      else if (item.symbol !== "other") kindParts.push(glyphSvg(item.symbol));
      const what = symbolPrefix(item.symbol, item.storm_name);
      kindParts.push(item.ping
        ? `${what}${kindWords(item)}, ${(SEVERITY_WORDS[item.severity] ?? "").toLowerCase()}`
        : `${what}${kindWords(item)}`);
    }
    kindLine.replaceChildren(...kindParts);
    title.textContent = item.title;
    meta.replaceChildren(el("span", "news-source", sourceWords(item)), ageSpan(item.published), tagChips(item));

    const where = placeWords(item, engineNow());
    place.hidden = where === "";
    if (where && item.lat !== null && item.lon !== null) {
      place.replaceChildren(el("span", "", where), el("br"),
        el("span", "", `${latitude(item.lat)}, ${longitude(item.lon)}`
          + (item.ping ? "" : ". No circle on the map: it is not a disruption")));
    } else if (where) {
      place.replaceChildren(el("span", "", where));
    }
    showShip(item);

    // A press story has no text here, ever: only its headline is MAATS's to show.
    const words = full && item.kind !== "press" ? full.text ?? "" : "";
    text.textContent = words;
    text.hidden = words === "";

    locate.hidden = item.lat === null || item.lon === null;
    shownPlace = item.lat !== null && item.lon !== null ? { lat: item.lat, lon: item.lon } : null;
    shownSeverity = item.severity;
    open.hidden = item.link_site === null;
    openText.textContent = item.link_site === null ? "" : `Open at ${item.link_site}`;
    note.hidden = item.kind !== "press";
    // One of the official feeds read by the press reader, with a TL;DR: its notice is not a press story.
    const noteWords = full?.tldr ? FULL_NOTICE_NOTE : pressNote;
    if (note.textContent !== noteWords) note.textContent = noteWords;

    const lines: HTMLElement[] = [];
    if (full) {
      const who = el("span");
      who.append(full.credit_link ? outsideLink(full.credit, full.credit_link) : full.credit);
      lines.push(who);
    }
    if (item.kind === "chokepoint" && item.data_date) {
      lines.push(el("span", "", `Data to ${dayWords(item.data_date, true)}`));
    }
    credit.replaceChildren(...lines);
    credit.hidden = lines.length === 0;
    if (full) {
      shownTldr = full.tldr ?? null;
      if (shownTldr) tldr.show(item.id, shownTldr, creditWords);
      else tldr.stop();
    }
  }

  /** What stands in the item view before anything is known of the item. */
  function blankItem(id: string): void {
    itemView.dataset.news = id;
    delete itemView.dataset.kind;
    delete itemView.dataset.severity;
    delete itemView.dataset.sinking;
    delete kindLine.dataset.symbol;
    kindLine.replaceChildren("News");
    title.textContent = "";
    meta.replaceChildren();
    for (const part of [place, text, open, note, credit, ship, locate]) part.hidden = true;
    tldr.stop();
    shownTldr = null;
    shownPlace = null;
    shownSeverity = -1;
    shipOf = null;
  }

  // ---------------------------------------------------------------- the sinking ship's own button

  /** The ship a sinking item stands on, while its item is on show. */
  let shipOf: { id: string; name: string; lat: number; lon: number } | null = null;
  let shipTurn = 0;

  /**
   * "Track SILVER TESTWAVE": only for an item placed at a ship's last known
   * position. Greyed out, with "no longer transmitting", when the engine does
   * not hold that ship now (asked once per showing; the answer says nothing else).
   */
  function showShip(item: NewsRow | NewsItem): void {
    const wanted = item.placement === "ship" && item.ship_id !== null && item.lat !== null && item.lon !== null
      ? { id: item.ship_id, name: item.ship_name ?? item.ship_id.slice(2), lat: item.lat, lon: item.lon } : null;
    if (wanted === null) {
      shipOf = null;
      ship.hidden = true;
      return;
    }
    const same = shipOf?.id === wanted.id;
    shipOf = wanted;
    shipText.textContent = `Track ${wanted.name}`;
    ship.hidden = false;
    if (same) return;
    setShipHeld(true);
    const mine = ++shipTurn;
    api.getObject(wanted.id).then(
      () => { if (mine === shipTurn) setShipHeld(true); },
      () => { if (mine === shipTurn) setShipHeld(false); },
    );
  }

  function setShipHeld(held: boolean): void {
    ship.disabled = !held;
    shipGone.hidden = held;
    // (Written only when shown: the item view's text must say nothing it does not show.)
    shipGone.textContent = held ? "" : "no longer transmitting";
  }

  /** The ids of the circle the item on show was opened from (itself among them), kept while one walks through them. */
  let spotGroup: string[] = [];

  /** "Also at this spot": the other items of the circle, each a button. A circle may stand for several. */
  function showMates(id: string): void {
    const selection = bus.latest("news:select");
    if (selection && selection.id === id && selection.mates) spotGroup = [id, ...selection.mates];
    else if (!spotGroup.includes(id)) spotGroup = [];
    const mates = matesOf(cleanPins(bus.latest("news")?.pins), id, spotGroup);
    also.hidden = mates.length === 0;
    // Nothing at all stands here for an item alone on its spot: not even the heading.
    if (mates.length === 0) {
      also.replaceChildren();
      return;
    }
    const alsoList = el("ul");
    alsoList.id = "newsitem-also-list";
    alsoList.append(...mates.map((pin) => {
      const line = el("li");
      const choose = el("button", "news-mate");
      choose.type = "button";
      choose.dataset.mate = pin[0];
      choose.dataset.severity = String(pin[3]);
      choose.append(pinSign(pin[3], false, false, pin[8], pin[9] ?? null), el("span", "", pin[5]));
      line.append(choose);
      return line;
    }));
    also.replaceChildren(el("p", "section-label", "Also at this spot on the map"), alsoList);
  }

  /** An item's way back says where it leads: a place's or an area's news, else all the news. */
  function showBackWords(): void {
    const words = area?.place ? `Back to news for ${theName(area.place.name, area.place.kind)}`
      : area ? "Back to this area's news" : "All news";
    if (backWords.textContent !== words) backWords.textContent = words;
  }

  function showItem(id: string): void {
    const mine = ++itemTurn;
    showBackWords();
    if (tldr.showing() !== id) {
      tldr.stop();
      shownTldr = null;
    }
    shownId = id;
    showNotice("");
    open.disabled = false;
    body.scrollTop = 0;
    // The row is shown at once; a circle's own title when the list has not been read yet.
    const row = rows.find((one) => one.id === id) ?? area?.rows.find((one) => one.row.id === id)?.row;
    const pin = bus.latest("news")?.pins.find((one) => Array.isArray(one) && one[0] === id);
    if (row) fillItem(row);
    else {
      blankItem(id);
      if (pin && typeof pin[5] === "string") title.textContent = pin[5];
    }
    showMates(id);
    // Read once, when the item is chosen.
    api.getNewsItem(id).then(
      (answer) => {
        if (mine !== itemTurn) return;
        const item = cleanItem(answer);
        if (item && item.id === id) fillItem(item);
        else showNotice(NO_ANSWER, true);
      },
      (error) => {
        if (mine !== itemTurn) return;
        // api.ts reports a refusal as "... answered <status>".
        const gone = error instanceof Error && error.message.endsWith(" 404");
        showNotice(gone ? GONE : `${NO_ANSWER} Go back to the list and choose it again.`, !gone);
      },
    );
  }

  /** A new list is in: an item on show that is no longer in it says so, and stays readable. */
  function checkItemHeld(): void {
    if (shownId === null || !loaded) return;
    // An item opened from the US trucking block may be older than the list's newest 300: it is held there.
    const held = rows.some((row) => row.id === shownId) || trucking.holds(shownId);
    if (!held && !saidGone) showNotice(GONE);
    else if (held && saidGone) showNotice("");
  }

  /** Asks the engine to open the item's page. Only the id is sent; the window goes nowhere. */
  function openPage(): void {
    const id = shownId, mine = itemTurn;
    if (id === null) return;
    open.disabled = true;
    api.openNews(id).then(
      () => { if (mine === itemTurn) showNotice("Opened in your browser.", false, OPENED_SHOWN_MS); },
      (error) => {
        if (mine !== itemTurn) return;
        const status = error instanceof Error ? error.message.slice(-4) : "";
        showNotice(status === " 404" ? GONE : status === " 500" ? "The browser could not be opened." : NO_ANSWER,
          status !== " 404");
      },
    ).finally(() => { if (mine === itemTurn) open.disabled = false; });
  }

  // ---------------------------------------------------------------- what moves it

  function arrange(now = dockNow()): void {
    itemView.hidden = now.item === null;
    listView.hidden = now.item !== null;
  }

  /**
   * An item whose view was open in front of the user and is not any more
   * (Back, Esc, another item, another tab, the news side closed) is read: its
   * circle stops pulsing at once, and the engine remembers it.
   */
  function markRead(id: string): void {
    const severity = rows.find((row) => row.id === id)?.severity
      ?? area?.rows.find((one) => one.row.id === id)?.row.severity
      ?? trucking.severityOf(id)
      ?? cleanPins(bus.latest("news")?.pins).find((pin) => pin[0] === id)?.[3]
      ?? bus.latest("news")?.sinkings.find((sink) => sink[0] === id)?.[3]
      ?? (shownId === id && shownSeverity >= 0 ? shownSeverity : undefined);
    if (severity !== undefined && (readHere.get(id) ?? -1) < severity) {
      readHere.set(id, severity);
      bus.emit("news:read", { id, severity });
    }
    api.markNewsRead([id]).catch((error: unknown) => console.warn("could not mark a news item read", error));
    // Its row says so at once (the list is not read again for that).
    if (loaded) showList();
  }

  onDock((now, before) => {
    // Read once its view is no longer in front.
    const viewing = (dock: typeof now): string | null => (dock.item !== null && dockView(dock).tab === "news" ? dock.item : null);
    const left = viewing(before);
    if (left !== null && left !== viewing(now)) {
      markRead(left);
      // Its TL;DR stops being made (and is asked again, from the engine's memory, if it comes back to the front).
      tldr.stop();
    }
    if (!now.layerOn && before.layerOn) {
      // The layer went off: nothing of the news is kept on the page.
      turn++;
      itemTurn++;
      clearTimeout(retryTimer);
      rows = [];
      tags = [];
      listOil = null;
      loaded = failed = false;
      heldRev = -1;
      onMapOnly = false;
      filters.hidden = true;
      topicsOpen.setAttribute("aria-expanded", "false");
      legend.hidden = true;
      symbolsOpen.setAttribute("aria-expanded", "false");
      shownId = null;
      spotGroup = [];
      also.hidden = true;
      also.replaceChildren();
      blankItem("");
      showNotice("");
      view = "newest";
      busy.leave();
      world.leave();
      showOil();
      showList();
    }
    arrange(now);
    showView();
    const back = viewing(now);
    if (back !== null && back === before.item && viewing(before) === null && back === shownId && shownTldr) {
      tldr.show(back, shownTldr, creditWords);
    }
    if (now.item !== before.item) {
      if (now.item !== null) showItem(now.item);
      else {
        itemTurn++;
        const left = shownId;
        shownId = null;
        showNotice("");
        // Back in the list, the keyboard stands on the row it came from.
        if (left && newsInFront() && itemView.contains(document.activeElement)) focusRow(left);
      }
    }
    void readList();
  });

  // A new figure or a new count never changes the tab or closes an item: it only
  // has the list read again when the News tab is the one in front.
  bus.on("news", () => {
    showOil();
    void readList();
  });
  // "Fetching the news" depends on whether sources are still on their first answer.
  bus.on("state", () => { if (dockNow().layerOn && newsInFront()) showList(); });

  also.addEventListener("click", (event) => {
    const id = event.target instanceof Element
      ? event.target.closest<HTMLElement>("[data-mate]")?.dataset.mate : undefined;
    if (!id || !isNewsId(id)) return;
    // The circle's company goes along, so that one can walk through all of them.
    bus.emit("news:select", { id, from: "map", mates: spotGroup.filter((one) => one !== id) });
    body.focus({ preventScroll: true });
  });
  list.addEventListener("click", (event) => {
    // "Show on map" beside a row: the map flies there; the list stays as it is.
    const find = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-locate]") : null;
    if (find) {
      const id = find.dataset.locate;
      const row = rows.find((one) => one.id === id) ?? area?.rows.find((one) => one.row.id === id)?.row;
      const spot = row ? spotOf(row) : null;
      if (row && spot) bus.emit("news:locate", { id: row.id, lat: spot[0], lon: spot[1] });
      return;
    }
    const chosen = event.target instanceof Element
      ? event.target.closest<HTMLElement>("[data-news], [data-top]") : null;
    const id = chosen?.dataset.news ?? chosen?.dataset.top;
    if (!id || !isNewsId(id)) return;
    bus.emit("news:select", { id, from: "list" });
    back.focus({ preventScroll: true });
  });
  // The tick boxes themselves are the topics module's (showTopicBoxes); here they are only folded and unfolded.
  topicsOpen.addEventListener("click", () => {
    filters.hidden = !filters.hidden;
    topicsOpen.setAttribute("aria-expanded", String(!filters.hidden));
    if (!filters.hidden && topicsOpen.matches(":focus-visible")) filters.querySelector<HTMLElement>("input")?.focus();
  });
  bus.on("news:topics", () => {
    showList();
    list.scrollTop = 0;
  });
  onMap.addEventListener("click", () => {
    onMapOnly = !onMapOnly;
    showList();
    list.scrollTop = 0;
  });
  back.addEventListener("click", () => bus.emit("news:select", null));

  // ---------------------------------------------------------------- an area's news

  /** The line over an area's items: how many, what was looked for, and the way back. A busiest place's say so. */
  function showArea(): void {
    areaBlock.hidden = area === null;
    if (!area) return;
    const place = area.place;
    areaCount.textContent = place ? placeCountWords(area.total ?? area.rows.length, theName(place.name, place.kind),
      area.rows.length) : areaCountWords(area.rows.length);
    areaWords.textContent = place ? placeNoteWords(place) : areaSearchedWords(area);
    areaBackWords.textContent = place ? "Back to busiest places" : "Back to all news";
  }
  bus.on("news:area", (next) => {
    const before = area?.place;
    area = next;
    const place = next?.place;
    // A place's news put away: its name on the map goes too (the map stays where it is). Only the place's own.
    if (before && place?.key !== before.key && bus.latest("place:show")?.label === before.name) {
      bus.emit("place:show", null);
    }
    // An area of the map was looked at from the busiest places: its way back leads to all the news.
    if (next && !place && view === "busiest") {
      view = "newest";
      busy.leave();
      world.leave();
    }
    areaWhy = new Map((next?.rows ?? []).map((one) => [one.row.id,
      place ? whyWords(one.how, place.name, one.row.place, place.kind) : areaWhyWords(one.why, one.inView)]));
    areaSpot = new Map((next?.pins ?? []).map((pin) => [pin[0], [pin[1], pin[2]] as [number, number]]));
    const titled = place ? `News for ${theName(place.name, place.kind)}` : next ? "News for this area" : "What affects cargo";
    byId("newspanel-title").textContent = titled;
    showBackWords();
    list.setAttribute("aria-label", next ? `${titled}, newest first` : "News, newest first");
    showArea();
    showView();
    showList();
    list.scrollTop = 0;
  });
  areaBack.addEventListener("click", () => {
    const from = area?.place;
    bus.emit("news:area", null);
    // The button has gone from under the keyboard: back to the place's row in the busiest places, else to the
    // list's first row, else the topics button.
    if (from && busiestFront()) busy.focusPlace(from.key);
    else (list.querySelector<HTMLElement>("[data-news], [data-top]") ?? topicsOpen).focus({ preventScroll: true });
  });
  viewNewest.addEventListener("click", () => chooseView("newest"));
  viewBusiest.addEventListener("click", () => chooseView("busiest"));
  // A busy place's count tag clicked on the map ("Busy places on the map"): the News tab in front with that place's
  // news, by way of the busiest places (so that "Back to busiest places" leads there, to its row). Its news already
  // on show: only the tab comes forward. (The only listener: the view is put in front before the place is asked for.)
  bus.on("busy:open", ({ place: chosen }) => {
    if (!dockNow().layerOn) return;
    if (area?.place?.key === chosen.key) {
      dockDo({ type: "tab", tab: "news" });
      return;
    }
    if (bus.latest("news:select")) bus.emit("news:select", null);
    if (area) bus.emit("news:area", null);
    chooseView("busiest");
    dockDo({ type: "tab", tab: "news" });
    showView();
    void busy.openPlace(chosen);
  });
  ship.addEventListener("click", () => {
    if (!shipOf || ship.disabled) return;
    bus.emit("search:go", { id: shipOf.id, kind: 0, lat: shipOf.lat, lon: shipOf.lon });
  });
  // The map side could not find it after all: the button says so.
  bus.on("search:missed", ({ id }) => { if (shipOf?.id === id) setShipHeld(false); });

  // The alerts switch: the owner's word is final (no banner at all when off, sinking ones included).
  function showAlertsSwitch(): void {
    alertsSwitch.setAttribute("aria-pressed", String(bus.latest("state")?.settings.news_alerts !== false));
  }
  alertsSwitch.addEventListener("click", () => {
    const on = bus.latest("state")?.settings.news_alerts !== false;
    bus.emit("settings:set", { news_alerts: !on });
  });
  bus.on("state", showAlertsSwitch);
  showAlertsSwitch();
  open.addEventListener("click", openPage);
  locate.addEventListener("click", () => {
    if (shownId !== null && shownPlace !== null) bus.emit("news:locate", { id: shownId, ...shownPlace });
  });
  byId("newspanel-close").addEventListener("click", () => dockDo({ type: "close" }));

  window.setInterval(() => {
    if (!newsInFront()) return;
    for (const age of byId("newspanel").querySelectorAll<HTMLElement>(".news-age")) {
      const words = newsAge(engineNow() - Number(age.dataset.published));
      if (age.textContent !== words) age.textContent = words;
    }
  }, AGES_EVERY_MS);

  arrange();
  showView();
  showOil();
  showList();
}
