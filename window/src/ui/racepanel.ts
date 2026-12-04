// The details panel in its race form (docs/ARCHITECTURE.md, "Races"): the
// races of the marker that was clicked, one section per series, the one
// scheduled now first. Each says what it is, where, when (every session in
// the PC's own time zone, named), whether its series streams it for free on
// YouTube, and where the dates come from.
//
// The Watch button asks the ENGINE to open the stream (POST /api/open
// {"race": id}): the window never holds or sends the address, and nothing is
// played inside the app. Opening a race never changes what is tracked.
//
// The form's first line says whether the track's outline is on the map, or
// why not ("race:track", from tracks.ts).
//
// Also here: the note over the map while the layer is on and no race falls
// in the next 30 days ("No race in the next 30 days. Next: ...").

import { api } from "../api";
import { bus } from "../bus";
import { isHttps } from "../newslogic";
import type { Race } from "../protocol";
import {
  checkedWords, eventDaysWords, NO_TIMES_WORDS, noteWords, RALLY_WORDS, readWords, sessionRows, statusWords, tagOf,
  WATCH_WAIT_WORDS, watchOffer, whenWords, whereWords, zoneName,
} from "../raceslogic";
import { engineNow } from "../clock";
import { byId, el, icon, watch } from "./kit";

/** The words and the sessions are looked at again this often: a session starts, another ends. */
const REFRESH_MS = 30_000;
/** How long "Opened in your browser" stays. */
const OPENED_SHOWN_MS = 6000;

const STATE_ORDER = { now: 0, weekend: 1, upcoming: 2, done: 3 } as const;

let noteText: string | null = null;

/** The note over the map right now, or null (for tests: window.__maats.races.note()). */
export function racesNote(): string | null {
  return noteText;
}

/** Closes the race form, if it is open. True if it was. */
export function closeRace(): boolean {
  if (!bus.latest("race:select")) return false;
  bus.emit("race:select", null);
  return true;
}

/** A link that opens outside the window: target=_blank is handed to the PC's own browser. */
function outside(words: string, address: string): HTMLAnchorElement {
  const link = el("a", "", words);
  link.href = address;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  return link;
}

/** One race's section. Every word in it is put in as plain text. */
function sectionOf(race: Race, now: number): HTMLElement {
  const section = el("section", "race");
  section.dataset.race = race.id;
  section.dataset.state = race.state;
  section.dataset.status = race.status;

  const head = el("header", "race-head");
  const series = el("p", "race-series");
  series.append(el("span", "race-tag", race.tag), " ", race.series_name);
  const name = el(race.status === "cancelled" ? "s" : "span", "", race.name);
  const title = el("h3", "race-name");
  title.append(name);
  head.append(series, title);
  const badge = statusWords(race.status);
  if (badge) {
    const mark = el("p", "race-badge", badge);
    mark.dataset.status = race.status;
    head.append(mark);
  }
  const state = el("p", "race-when", whenWords(race, now));
  state.dataset.state = race.state;
  head.append(state);
  section.append(head);

  const where = whereWords(race);
  if (where) section.append(el("p", "race-where", where));
  if (race.kind === "rally") section.append(el("p", "race-rally", RALLY_WORDS));

  section.append(el("p", "race-days", eventDaysWords(race)));
  const rows = sessionRows(race, now);
  if (rows.length) {
    const list = el("ol", "race-sessions");
    for (const row of rows) {
      const item = el("li");
      item.dataset.when = row.when;
      item.append(el("span", "session-day", row.day), el("span", "session-time", row.time),
        el("span", "session-name", row.name));
      if (row.when === "now") item.append(el("span", "session-now", "now"));
      list.append(item);
    }
    section.append(list, el("p", "race-zone", `Times in your time zone (${zoneName()})`));
  } else {
    section.append(el("p", "race-notimes", NO_TIMES_WORDS));
  }

  const offer = watchOffer(race);
  if (offer) {
    const box = el("div", "race-watch");
    const button = el("button", "action");
    button.type = "button";
    button.dataset.act = "watch";
    button.dataset.race = race.id;
    button.disabled = !offer.enabled;
    button.append(icon("play"), el("span", "", offer.label));
    box.append(button);
    if (!offer.enabled) box.append(el("p", "race-wait", WATCH_WAIT_WORDS));
    box.append(el("p", "race-watch-note", offer.note));
    section.append(box);
  }

  const source = el("p", "race-source");
  if (race.credit) {
    source.append(isHttps(race.credit_link) ? outside(race.credit, race.credit_link) : race.credit);
  }
  for (const words of [checkedWords(race), readWords(race.read_at, now)]) {
    if (!words) continue;
    if (source.childNodes.length) source.append(". ");
    source.append(words);
  }
  if (source.childNodes.length) section.append(source);
  return section;
}

export function initRacePanel(): void {
  const title = byId("race-title");
  const kindLine = byId("race-kind");
  const notice = byId("race-notice");
  const list = byId("race-list");
  const note = byId("races-note");

  /** The races of the marker on show, by id, in the order the marker gave them. */
  let shown: string[] | null = null;
  /** What the form was last built from: built again only when this changes. */
  let built = "";
  let noticeTimer = 0;
  let refreshTimer = 0;

  function showNotice(text: string, lastsMs = 0): void {
    clearTimeout(noticeTimer);
    if (notice.textContent !== text) notice.textContent = text;
    notice.hidden = text === "";
    if (lastsMs) noticeTimer = window.setTimeout(() => showNotice(""), lastsMs);
  }

  /** The races on show as the engine holds them now, "now" first. */
  function racesShown(): Race[] {
    if (!shown) return [];
    const held = bus.latest("races")?.races ?? [];
    const ids = shown;
    return held.filter((race) => ids.includes(race.id))
      .sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || a.start - b.start);
  }

  function render(): void {
    if (!shown) return;
    const races = racesShown();
    if (races.length === 0) {
      // Every race of the marker has gone (finished long enough ago, or the calendar changed).
      closeRace();
      return;
    }
    const now = engineNow();
    const sections = races.map((race) => sectionOf(race, now));
    const key = races.map((race) => race.id).join("|") + sections.map((section) => section.outerHTML).join("");
    if (key === built) return;
    built = key;
    const head = races[0]!;
    title.textContent = head.place ?? head.name;
    kindLine.textContent = [tagOf(races), head.country].filter(Boolean).join(", ");
    // The keyboard stays on the Watch button it was on.
    const focused = list.contains(document.activeElement)
      ? (document.activeElement as HTMLElement).dataset.race : undefined;
    list.replaceChildren(...sections);
    if (focused) list.querySelector<HTMLElement>(`button[data-race="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  }

  function open(ids: string[]): void {
    shown = [...ids];
    built = "";
    showNotice("");
    list.scrollTop = 0;
    clearInterval(refreshTimer);
    refreshTimer = window.setInterval(render, REFRESH_MS);
    render();
  }

  function close(): void {
    shown = null;
    built = "";
    clearInterval(refreshTimer);
    showNotice("");
    list.replaceChildren();
  }

  watch("race:select", (selection) => {
    if (!selection) close();
    else {
      // The race takes the panel from the camera on show (the ship or plane stays tracked underneath).
      if (bus.latest("camera:select")) bus.emit("camera:select", null);
      open(selection.ids);
    }
  });
  // A camera chosen takes the panel from the race.
  bus.on("camera:select", (selection) => { if (selection && shown) closeRace(); });
  bus.on("races", render);
  // The layer switched off: the form closes with it.
  watch("state", (state) => { if (state.layers.races !== true && shown) closeRace(); });

  list.addEventListener("click", (event) => {
    const button = event.target instanceof Element
      ? event.target.closest<HTMLButtonElement>('button[data-act="watch"]') : null;
    const id = button?.dataset.race;
    if (!button || !id || button.disabled) return;
    button.disabled = true;
    api.openRace(id).then(
      () => showNotice("Opened in your browser.", OPENED_SHOWN_MS),
      (error: unknown) => {
        // api.ts reports a refusal as "... answered <status>".
        const gone = error instanceof Error && error.message.endsWith(" 404");
        showNotice(gone ? "No stream is offered for this race just now." : "The stream could not be opened.");
      },
    ).finally(() => {
      button.disabled = false;
      render();
    });
  });
  byId("race-close").addEventListener("click", closeRace);

  // The line about the track's outline (tracks.ts asks the engine and draws it): its words, plain text.
  const trackLine = byId("race-track");
  watch("race:track", (track) => {
    const words = track && shown && shown.includes(track.id) ? track.words : "";
    if (trackLine.textContent !== words) trackLine.textContent = words;
    trackLine.hidden = words === "";
    if (track) trackLine.dataset.state = track.state;
    else delete trackLine.dataset.state;
  });

  // The note over the map: only while the layer is on, the engine has answered, and no race is within the 30 days.
  function showNote(): void {
    const on = bus.latest("state")?.layers.races === true;
    const brief = bus.latest("races");
    noteText = on && brief ? noteWords(brief.rev > 0, brief.races, brief.next) : null;
    const text = noteText ?? "";
    if (note.textContent !== text) note.textContent = text;
    note.hidden = noteText === null;
  }
  watch("races", showNote);
  watch("state", showNote);
}
