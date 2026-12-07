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
// Under each race's heading, its standings (docs/ARCHITECTURE.md, "Live race
// standings"; "races:standings", from net.ts): the live table while a session
// is on, the final result after the finish, each with how old it is; or, for
// a series with no timing that may be shown, a line that says so. The table
// is built again only when what it says changed (the keyboard stays on the
// credit's link it was on); its "Updated 4 s ago" is put right every second.
// A name, team or reason cut short shows whole in its tooltip.
//
// Also here: the note over the map while the layer is on and no race falls
// in the next 30 days ("No race in the next 30 days. Next: ...").

import { api } from "../api";
import { bus } from "../bus";
import { isHttps } from "../newslogic";
import type { Race, RaceStandings } from "../protocol";
import {
  checkedWords, eventDaysWords, NO_TIMES_WORDS, noteWords, RALLY_WORDS, readWords, sessionRows, statusWords, tagOf,
  WATCH_WAIT_WORDS, watchOffer, whenWords, whereWords, zoneName,
} from "../raceslogic";
import { engineNow } from "../clock";
import { gapIsReason, gapWords, headWords, sessionWords, stampWords, waitWords } from "../standingslogic";
import { byId, el, icon, watch } from "./kit";

/** The words and the sessions are looked at again this often: a session starts, another ends. */
const REFRESH_MS = 30_000;
/** How long "Opened in your browser" stays. */
const OPENED_SHOWN_MS = 6000;
/** "Updated 4 s ago" is put right this often. */
const STAMP_MS = 1000;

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

/** A race's standings: the table with its heading, its age and its source; or why there is none. */
function timingOf(race: Race, table: RaceStandings | undefined, now: number): HTMLElement[] {
  if (!table) {
    const words = waitWords(race);
    return words ? [el("p", "race-notiming", words)] : [];
  }
  const head = el("p", "timing-head");
  const label = el("span", "timing-label", headWords(table));
  label.dataset.kind = table.kind;
  head.append(label, el("span", "timing-session", sessionWords(table)));

  const grid = el("table", "race-standings");
  grid.setAttribute("aria-label", `${headWords(table)}: ${table.session}`);
  const top = el("tr");
  for (const [words, name] of [["Pos", "pos"], ["No.", "no"], ["Driver", "driver"], ["Gap", "gap"], ["Laps", "laps"]]) {
    const cell = el("th", `st-${name}`, words);
    cell.scope = "col";
    top.append(cell);
  }
  const body = el("tbody");
  for (const row of table.rows) {
    const line = el("tr");
    line.dataset.pos = String(row.pos);
    if (row.status) line.dataset.out = "true";
    const who = el("td", "st-driver");
    who.append(cutText("span", "st-name", row.driver));
    if (row.team) who.append(cutText("span", "st-team", row.team));
    const gap = cutText("td", "st-gap", gapWords(row));
    // A reason ("Suspension failure") takes a second line rather than being cut; a time stays on one.
    if (gapIsReason(gapWords(row))) gap.dataset.reason = "true";
    line.append(el("td", "st-pos", String(row.pos)), el("td", "st-no", row.number ?? ""), who,
      gap, el("td", "st-laps", row.laps === null ? "" : String(row.laps)));
    body.append(line);
  }
  const headRow = el("thead");
  headRow.append(top);
  grid.append(headRow, body);
  const scroller = el("div", "timing-table");
  scroller.append(grid);

  const foot = el("p", "timing-foot");
  const stamp = el("span", "timing-stamp", stampWords(table.updated, now));
  stamp.dataset.updated = String(table.updated);
  foot.append(stamp);
  if (table.credit) {
    // "Result: Jolpica F1 API (CC BY-NC-SA 4.0); gaps of lapped cars shown as laps": the source and the
    // licence each linked (the licence asks for its address), and what was changed in the data said.
    foot.append(". ", isHttps(table.credit_link) ? outside(table.credit, table.credit_link) : table.credit);
    if (table.licence) {
      foot.append(" (", isHttps(table.licence_link) ? outside(table.licence, table.licence_link) : table.licence, ")");
    }
    if (table.changes) foot.append(`; ${table.changes}`);
  }
  return [head, scroller, foot];
}

/**
 * A cell whose words may be cut short with an ellipsis (a long name, team or reason): its full words
 * are its tooltip, shown only while they are cut (see `quietWhenWhole`). No aria-description: a screen
 * reader reads the cell's own words, which are whole.
 */
function cutText<K extends "span" | "td">(tag: K, className: string, words: string): HTMLElementTagNameMap[K] {
  const made = el(tag, className, words);
  made.dataset.tip = words;
  return made;
}

/** The pointer is over a cell that could be cut: its tooltip is quiet while its words show whole. */
function quietWhenWhole(event: MouseEvent): void {
  const cell = event.target instanceof Element ? event.target.closest<HTMLElement>(".st-name, .st-team, .st-gap") : null;
  if (!cell) return;
  // Runs before the tooltips' own listener (on the document), so that it sees the mark.
  cell.toggleAttribute("data-tip-quiet", cell.scrollWidth <= cell.clientWidth + 1);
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
  // Its standings, or why there are none: filled in by the form (fillTimings), apart from the rest.
  const timing = el("div", "race-timing");
  timing.dataset.race = race.id;
  timing.dataset.timing = race.timing;
  section.append(timing);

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
  let stampTimer = 0;
  /** What each race's standings were last built from, by race id: built again only when this changes. */
  const timingBuilt = new Map<string, string>();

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

  /** Each race's standings, from the latest "standings" message: only what changed is built again. */
  function fillTimings(races: Race[], now: number): void {
    const tables = new Map((bus.latest("races:standings")?.standings ?? []).map((table) => [table.race, table]));
    for (const race of races) {
      const box = list.querySelector<HTMLElement>(`.race-timing[data-race="${CSS.escape(race.id)}"]`);
      if (!box) continue;
      const table = tables.get(race.id);
      const key = JSON.stringify([race.timing, race.state, race.status, table ? { ...table, updated: 0 } : null]);
      box.dataset.kind = table?.kind ?? "none";
      if (timingBuilt.get(race.id) !== key) {
        timingBuilt.set(race.id, key);
        // The keyboard stays on the credit's link it was on (a live table is built again every few seconds).
        const focused = box.contains(document.activeElement) && document.activeElement instanceof HTMLAnchorElement
          ? document.activeElement.getAttribute("href") : null;
        box.replaceChildren(...timingOf(race, table, now));
        if (focused !== null) {
          const links = [...box.querySelectorAll<HTMLAnchorElement>(".timing-foot a")];
          (links.find((link) => link.getAttribute("href") === focused) ?? links[0])?.focus({ preventScroll: true });
        }
      }
      const stamp = box.querySelector<HTMLElement>(".timing-stamp");
      if (stamp && table) {
        stamp.dataset.updated = String(table.updated);
        const words = stampWords(table.updated, now);
        if (stamp.textContent !== words) stamp.textContent = words;
      }
    }
  }

  /** "Updated 4 s ago", put right: only the words, nothing is built. */
  function tickStamps(): void {
    const now = engineNow();
    for (const stamp of list.querySelectorAll<HTMLElement>(".timing-stamp")) {
      const words = stampWords(Number(stamp.dataset.updated), now);
      if (stamp.textContent !== words) stamp.textContent = words;
    }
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
    if (key === built) {
      fillTimings(races, now);
      return;
    }
    built = key;
    timingBuilt.clear();
    const head = races[0]!;
    title.textContent = head.place ?? head.name;
    kindLine.textContent = [tagOf(races), head.country].filter(Boolean).join(", ");
    // The keyboard stays on the Watch button it was on.
    const focused = list.contains(document.activeElement)
      ? (document.activeElement as HTMLElement).dataset.race : undefined;
    list.replaceChildren(...sections);
    fillTimings(races, now);
    if (focused) list.querySelector<HTMLElement>(`button[data-race="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  }

  function open(ids: string[]): void {
    shown = [...ids];
    built = "";
    showNotice("");
    list.scrollTop = 0;
    clearInterval(refreshTimer);
    refreshTimer = window.setInterval(render, REFRESH_MS);
    clearInterval(stampTimer);
    stampTimer = window.setInterval(tickStamps, STAMP_MS);
    render();
  }

  function close(): void {
    shown = null;
    built = "";
    timingBuilt.clear();
    clearInterval(refreshTimer);
    clearInterval(stampTimer);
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
  // A table came or changed: only the standings of the races on show are looked at again.
  bus.on("races:standings", () => {
    if (shown) fillTimings(racesShown(), engineNow());
  });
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
  // A long name, team or reason cut short shows whole in its tooltip; one that is not cut shows none.
  list.addEventListener("mouseover", quietWhenWhole);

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
