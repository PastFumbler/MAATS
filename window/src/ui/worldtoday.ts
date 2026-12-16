// World today from Wikipedia (docs/ARCHITECTURE.md, "World today from Wikipedia"): the second group of the News
// tab's "Busiest places" view, under the busiest places. Short world events from Wikipedia's Current events page,
// one day at a time (today, yesterday, the day before), grouped as Wikipedia groups them. The engine reads the page
// and works out the places each event names; this asks it, draws the list and sends the day's markers to the map
// (worldmarks.ts).
//
// It asks only while the group is on show (the News tab in front, the layer on, the Busiest view chosen and no
// area's or place's news on show): when it comes on show, when the news changes (`rev` of the "news" message,
// which moves when Wikipedia's page changed), when the source is switched on or off, and every 5 minutes (the day
// turns at 00:00 UTC). One ask at a time; a late answer of an earlier turn is dropped. The list is rebuilt only
// when what it says has changed, and the keyboard stays on the row it was on.
//
// The text is Wikipedia's contributors' (CC BY-SA 4.0): put on the page as plain text (textContent), as written,
// and credited under the group. Nothing of it is an address: the engine opens pages by name.

import { api } from "../api";
import { bus } from "../bus";
import {
  BUSIEST_TIP, chipLabel, chipsOf, citedWords, cleanWorld, dayWords, firstDay, groupWords, marksOf, WORLD_CREDIT,
  WORLD_HEAD, WORLD_LATER, WORLD_NOTE, worldKey, worldWords,
} from "../worldlogic";
import type { WorldDay, WorldEvent, WorldMark, WorldToday } from "../worldlogic";
import { newsGroupOf } from "../settingslogic";
import { byId, el } from "./kit";
import { dockNow, newsInFront } from "./newstabs";

/** After an ask that failed. */
const RETRY_MS = 4000;
/** Asked again this often while on show: the day turns at 00:00 UTC with no change of the news. */
const AGAIN_MS = 5 * 60 * 1000;
/** How long a word about a page opened (or not) stays. */
const SAID_MS = 4000;
/** How long a row a marker was clicked for stays outlined. */
const MARKED_MS = 2000;

export interface WorldView {
  /** Is the group on show now (the panel says so whenever that may have changed). */
  setShown(shown: boolean): void;
  /** The Busiest view was left, or the layer went off: a place a chip named is put away, and the day chosen too. */
  leave(): void;
}

/** "14:05" in the PC's own time. */
function clock(seconds: number): string {
  return new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false })
    .format(new Date(seconds * 1000));
}

export function initWorldToday(): WorldView {
  const group = byId("newspanel-world-group");
  const days = byId("newspanel-world-days");
  const mapTick = byId<HTMLButtonElement>("newspanel-world-map");
  const later = byId("newspanel-world-later");
  const empty = byId("newspanel-world-empty");
  const list = byId("newspanel-world-list");
  const said = byId("newspanel-world-said");
  const foot = byId("newspanel-world-foot");
  /** Under the busiest places' heading: a way down to this group, which stands under the whole busiest list. */
  const jump = byId<HTMLButtonElement>("newspanel-busiest-jump");
  byId("newspanel-world-head").textContent = WORLD_HEAD;
  byId("newspanel-world-note").textContent = WORLD_NOTE;
  byId("newspanel-world-credit").textContent = WORLD_CREDIT;
  byId("newspanel-view-busiest").dataset.tip = BUSIEST_TIP;

  let shown = false;
  let answer: WorldToday | null = null;
  let loaded = false;
  let failed = false;
  let asking = false;
  let again = false;
  /** Goes up when the group is put away or the layer goes off: an answer still on its way is then dropped. */
  let turn = 0;
  let heldRev = -1;
  /** The World today sources and whether they are switched off, as the last answer found them. */
  let askedSources = "";
  let retryTimer = 0;
  let saidTimer = 0;
  let markedTimer = 0;
  /** The day the owner chose, kept while it is held; null: the day the group opens on. */
  let chosen: string | null = null;
  /** "On the map": the day's markers are drawn. On by default, not kept. */
  let onMap = true;
  let listKey = "";
  let daysKey = "";
  let marksKey = "";
  /** The name of the place a chip showed on the map, put away with the view. */
  let chipName: string | null = null;
  const opened = new Set<string>();

  const wantedRev = (): number => bus.latest("news")?.rev ?? 0;
  const sourcesNow = (): string => {
    const state = bus.latest("state");
    const world = state?.sources.filter((source) => source.kind === "news" && newsGroupOf(source.id) === "world")
      .map((source) => [source.id, source.state, source.enabled]) ?? [];
    return JSON.stringify(world);
  };

  function say(words: string, lasting = 0): void {
    clearTimeout(saidTimer);
    if (said.textContent !== words) said.textContent = words;
    if (lasting) saidTimer = window.setTimeout(() => say(""), lasting);
  }

  async function ask(): Promise<void> {
    if (!shown) return;
    if (asking) {
      again = true;
      return;
    }
    clearTimeout(retryTimer);
    asking = true;
    again = false;
    const mine = turn, rev = wantedRev(), sources = sourcesNow();
    let got: WorldToday | null = null;
    let refused = false;
    try {
      got = cleanWorld(await api.getWorld());
    } catch (error) {
      console.warn("could not read World today", error);
      refused = true;
    }
    asking = false;
    if (mine !== turn) {
      if (shown) void ask();
      return;
    }
    if (refused || got === null) {
      failed = true;
      draw();
      retryTimer = window.setTimeout(() => void ask(), RETRY_MS);
      return;
    }
    failed = false;
    if (!got.on) {
      // The switch was flipped a moment ago and the engine has not caught up: ask again soon.
      retryTimer = window.setTimeout(() => void ask(), RETRY_MS);
      draw();
      return;
    }
    answer = got;
    loaded = true;
    heldRev = rev;
    askedSources = sources;
    draw();
    if (again || heldRev !== wantedRev() || askedSources !== sourcesNow()) void ask();
  }

  /** The day on show: the one chosen while it is held, else the day the group opens on. */
  function dayShown(): WorldDay | null {
    if (!answer) return null;
    const held = chosen === null ? undefined : answer.days.find((one) => one.day === chosen);
    if (held) return held;
    const first = firstDay(answer).day;
    return answer.days.find((one) => one.day === first) ?? null;
  }

  function rowOf(event: WorldEvent, day: string): HTMLLIElement {
    const row = el("li", "world-row");
    row.dataset.id = event.id;
    // Its words, clicked, ease the map to its marker (only an event with one).
    if (event.pin) row.dataset.pin = "";
    row.tabIndex = -1;
    if (event.topics.length) {
      const path = el("p", "world-topics");
      event.topics.forEach(([words, page], index) => {
        if (index) {
          const mark = el("span", "world-topic-gap", " › ");
          mark.setAttribute("aria-hidden", "true");
          path.append(mark);
        }
        if (page) {
          const topic = el("button", "world-topic", words);
          topic.type = "button";
          topic.dataset.act = `topic:${index}`;
          topic.dataset.tip = `Open "${words}" on Wikipedia, in your browser`;
          path.append(topic);
        } else path.append(el("span", "", words));
      });
      row.append(path);
    }
    const text = el("p", "world-text", event.text);
    text.id = `world-text-${event.id.replace(/:/g, "-")}`;
    row.setAttribute("aria-labelledby", text.id);
    row.append(text);
    const more = el("button", "world-more", "More");
    more.type = "button";
    more.dataset.act = "more";
    more.setAttribute("aria-expanded", "false");
    more.setAttribute("aria-controls", text.id);
    more.hidden = true;
    row.append(more);
    const cited = citedWords(event.cited);
    if (cited) row.append(el("p", "world-cited", cited));
    const tools = el("div", "world-tools");
    chipsOf(event).forEach((place, index) => {
      const chip = el("button", "world-chip", place.name);
      chip.type = "button";
      chip.dataset.act = `chip:${index}`;
      chip.dataset.kind = place.kind;
      const label = chipLabel(place);
      chip.setAttribute("aria-label", label);
      chip.dataset.tip = label;
      tools.append(chip);
    });
    const page = el("button", "world-page", "On Wikipedia");
    page.type = "button";
    page.dataset.act = "page";
    page.dataset.day = day;
    page.dataset.tip = "Open this day's Current events page on Wikipedia, in your browser";
    tools.append(page);
    row.append(tools);
    return row;
  }

  /** "More" only where the sentence is longer than its three lines (measured once it is on the page). */
  function measure(): void {
    if (group.offsetParent === null) return;
    for (const row of list.querySelectorAll<HTMLElement>(".world-row")) {
      const text = row.querySelector<HTMLElement>(".world-text");
      const more = row.querySelector<HTMLButtonElement>(".world-more");
      if (!text || !more || row.classList.contains("is-open")) continue;
      more.hidden = text.scrollHeight <= text.clientHeight + 1;
    }
  }

  function drawDays(answerNow: WorldToday | null, day: WorldDay | null, words: string): void {
    const held = words === "" && answerNow ? answerNow.days : [];
    const key = JSON.stringify([held.map((one) => one.day), answerNow?.today ?? ""]);
    if (key !== daysKey) {
      daysKey = key;
      const focused = document.activeElement instanceof HTMLElement && days.contains(document.activeElement)
        ? document.activeElement.dataset.day : undefined;
      days.replaceChildren(...held.map((one) => {
        const button = el("button", "world-day", dayWords(one.day, answerNow!.today));
        button.type = "button";
        button.dataset.day = one.day;
        return button;
      }));
      if (focused) days.querySelector<HTMLElement>(`[data-day="${focused}"]`)?.focus();
    }
    for (const button of days.querySelectorAll<HTMLButtonElement>("button[data-day]")) {
      const pressed = String(button.dataset.day === day?.day);
      if (button.getAttribute("aria-pressed") !== pressed) button.setAttribute("aria-pressed", pressed);
    }
    days.hidden = held.length === 0;
  }

  function draw(): void {
    const words = worldWords({ loaded, failed, answer, clock });
    // "Stale" is said over the list it kept; the other words stand in place of it.
    const listed = answer !== null && loaded && answer.enabled && answer.days.some((one) => one.events > 0)
      && (words === "" || answer.state === "stale");
    const day = listed ? dayShown() : null;
    if (empty.textContent !== words) empty.textContent = words;
    empty.hidden = words === "";
    drawDays(listed ? answer : null, day, listed ? "" : words);
    const laterWords = listed && answer && firstDay(answer).later ? WORLD_LATER : "";
    if (later.textContent !== laterWords) later.textContent = laterWords;
    later.hidden = laterWords === "";
    const key = JSON.stringify([listed ? worldKey(answer) : "", day?.day ?? null]);
    if (key !== listKey) {
      listKey = key;
      const active = document.activeElement instanceof HTMLElement && list.contains(document.activeElement)
        ? document.activeElement : null;
      const activeRow = active?.closest<HTMLElement>(".world-row")?.dataset.id;
      const activeAct = active?.dataset.act;
      list.replaceChildren(...(day?.groups ?? []).map((one) => {
        const block = el("section", "world-block");
        const head = el("h4", "world-group", groupWords(one));
        const rows = el("ul", "world-rows");
        rows.setAttribute("aria-label", one.name || "Other");
        rows.append(...one.events.map((event) => rowOf(event, day!.day)));
        block.append(head, rows);
        return block;
      }));
      if (activeRow) {
        const row = rowById(activeRow);
        const control = activeAct ? row?.querySelector<HTMLElement>(`[data-act="${activeAct}"]`) : null;
        (control ?? row)?.focus({ preventScroll: true });
      }
      measure();
    }
    list.hidden = !day || day.groups.length === 0;
    // The credit stands under the group whenever Wikipedia's words are, or could be, on show.
    foot.hidden = !(loaded && answer?.enabled);
    // "On the map" and the way down only when there is a list to act on.
    mapTick.hidden = !listed;
    const jumpWords = listed && day ? `World today from Wikipedia (${day.events}) ↓` : "";
    if (jump.textContent !== jumpWords) jump.textContent = jumpWords;
    jump.hidden = jumpWords === "";
    sendMarks(listed ? marksOf(answer, day?.day ?? null) : []);
  }

  /** The day's markers to the map: none while the group is not on show or "On the map" is off. */
  function sendMarks(marks: WorldMark[]): void {
    const drawn = shown && onMap ? marks : [];
    const key = JSON.stringify(drawn.map((mark) => [mark.id, mark.lat, mark.lon, mark.tip]));
    if (key === marksKey) return;
    marksKey = key;
    bus.emit("world:marks", { marks: drawn });
  }

  /** The view's scroller brought to the top of this group (whatever element its offsets are counted from). */
  function scrollToGroup(): void {
    const scroller = group.closest<HTMLElement>("#newspanel-busiest");
    if (!scroller) return;
    const top = scroller.scrollTop + group.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 8;
    scroller.scrollTo?.({ top: Math.max(0, top) });
  }

  /** The place a chip named is put away, unless something else has named a place since. */
  function putChipAway(): void {
    if (chipName !== null && bus.latest("place:show")?.label === chipName) bus.emit("place:show", null);
    chipName = null;
  }

  function rowById(id: string): HTMLElement | undefined {
    return [...list.querySelectorAll<HTMLElement>(".world-row")].find((one) => one.dataset.id === id);
  }

  function eventById(id: string): WorldEvent | undefined {
    for (const one of dayShown()?.groups ?? []) {
      const found = one.events.find((event) => event.id === id);
      if (found) return found;
    }
    return undefined;
  }

  /** Asks the engine to open a page by name; says whether it did. */
  function open(which: string): void {
    if (opened.has(which)) return;
    opened.add(which);
    api.openWorld(which).then(
      () => say("Opened in your browser.", SAID_MS),
      () => say("The page could not be opened.", SAID_MS),
    ).finally(() => opened.delete(which));
  }

  list.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const button = target?.closest<HTMLButtonElement>("button[data-act]") ?? null;
    if (!button) {
      // An event's words: the map eases to its marker when it lies out of sight (the zoom stays), as a news item
      // chosen in the list does. An event with no marker (only countries, or places far apart) moves nothing.
      const pin = eventById(target?.closest<HTMLElement>(".world-row")?.dataset.id ?? "")?.pin;
      if (pin) bus.emit("world:show", { lat: pin[0], lon: pin[1] });
      return;
    }
    const row = button.closest<HTMLElement>(".world-row");
    const id = row?.dataset.id;
    if (!row || !id) return;
    const act = button.dataset.act ?? "";
    if (act === "more") {
      const unfolded = row.classList.toggle("is-open");
      button.textContent = unfolded ? "Less" : "More";
      button.setAttribute("aria-expanded", String(unfolded));
      return;
    }
    if (act === "page") {
      if (button.dataset.day) open(`page:${button.dataset.day}`);
      return;
    }
    const found = eventById(id);
    if (!found) return;
    if (act.startsWith("topic:")) {
      open(`${id}/${act}`);
      return;
    }
    if (act.startsWith("chip:")) {
      const place = chipsOf(found)[Number(act.slice(5))];
      if (!place) return;
      chipName = place.name;
      // Flies the map there and names the place, as a busiest place does (Esc puts the name away).
      bus.emit("place:show", { lat: place.lat, lon: place.lon, label: place.name, sure: true, bbox: place.bbox });
    }
  });
  days.addEventListener("click", (event) => {
    const button = event.target instanceof Element ? event.target.closest<HTMLElement>("button[data-day]") : null;
    if (!button?.dataset.day) return;
    chosen = button.dataset.day;
    draw();
    scrollToGroup();
  });
  jump.addEventListener("click", () => {
    scrollToGroup();
    byId("newspanel-world-head").focus({ preventScroll: true });
  });
  mapTick.addEventListener("click", () => {
    onMap = !onMap;
    mapTick.setAttribute("aria-pressed", String(onMap));
    draw();
  });
  for (const [id, which] of [["newspanel-world-portal", "portal"], ["newspanel-world-licence", "licence"]] as const) {
    byId<HTMLButtonElement>(id).addEventListener("click", () => open(which));
  }

  // A marker was clicked on the map: its first event's row comes into view and takes the keyboard, and the rows of
  // every event at that place are outlined for a moment.
  bus.on("world:focus", ({ id, ids }) => {
    const row = rowById(id);
    if (!row) return;
    const marked = [row, ...ids.filter((one) => one !== id).map(rowById).filter((one): one is HTMLElement => !!one)];
    for (const one of list.querySelectorAll(".world-row.is-marked")) one.classList.remove("is-marked");
    row.scrollIntoView({ block: "nearest" });
    row.focus({ preventScroll: true });
    for (const one of marked) one.classList.add("is-marked");
    clearTimeout(markedTimer);
    markedTimer = window.setTimeout(() => { for (const one of marked) one.classList.remove("is-marked"); }, MARKED_MS);
  });
  bus.on("news", () => {
    if (shown && (!loaded || heldRev !== wantedRev())) void ask();
  });
  bus.on("state", () => {
    if (shown && loaded && askedSources !== sourcesNow()) void ask();
  });
  window.setInterval(() => { if (shown && newsInFront() && dockNow().layerOn) void ask(); }, AGAIN_MS);
  window.addEventListener("resize", () => { if (shown) measure(); });

  return {
    setShown(next: boolean): void {
      if (next === shown) return;
      shown = next;
      if (!next) {
        // An ask on its way stays the one ask: its answer is dropped, and it asks again if the group is back.
        turn++;
        clearTimeout(retryTimer);
        say("");
        sendMarks([]);
        // A place a chip named goes with the group (the News side closed by Esc or x, another tab in front).
        putChipAway();
        return;
      }
      draw();
      void ask();
    },
    leave(): void {
      chosen = null;
      putChipAway();
      if (!dockNow().layerOn) {
        // Nothing of the news is kept on the page while the layer is off; "On the map" is on again next time.
        answer = null;
        loaded = failed = false;
        heldRev = -1;
        listKey = daysKey = "";
        onMap = true;
        mapTick.setAttribute("aria-pressed", "true");
        list.replaceChildren();
        days.replaceChildren();
      }
    },
  };
}
