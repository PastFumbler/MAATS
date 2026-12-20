// One favourite's trips and track, inside the Favourites list (docs/ARCHITECTURE.md, "Favourites (part 2)").
// A row's trips button opens it in the list's own place: the list steps aside, "All favourites" brings it back.
// It shows the voyages and port stays (a ship) or flights (a plane), newest first, as the engine worked them out
// from the recorded positions; "Show track" draws the positions on the map with dates along the way
// (favouritetrack.ts); pressing a trip shows only that part (pressed again, the whole track). "CSV…" and "GPX…"
// ask the engine to save the positions or the trips (only the trip chosen, if one is) in a file: the engine opens
// Windows' own Save box; the page never names a path and never receives one.
//
// A plane hidden at its owner's request has nothing here: no trips, no track, no file. Built whole here (its words
// in favouritetriplogic.ts), so that the layout can move it as one piece. The track goes when it is closed.

import { api, EngineSaid } from "../api";
import { bus } from "../bus";
import { favName } from "../favouritelogic";
import {
  BACK_WORDS, cleanPath, cleanTrips, EXPORT_CSV_TIP, EXPORT_CSV_WORDS, EXPORT_GPX_TIP, EXPORT_GPX_WORDS,
  EXPORT_HEAD_WORDS, EXPORT_ODD_WORDS, EXPORT_WAIT_WORDS, EXPORT_WHAT_WORDS, exportAnswerWords, HIDDEN_WORDS,
  HIDE_TRACK_WORDS, SHOW_TRACK_WORDS, TRACK_TIP, trackShow, trackWords, TRIPS_ASKED, TRIPS_NOTE_WORDS, tripDetail,
  tripsWords, tripTitle,
} from "../favouritetriplogic";
import type { ExportFormat, ExportWhat, FavPath, FavTrips, Trip } from "../favouritetriplogic";
import { refusedWords } from "../favouritesdatalogic";
import type { Fav } from "../protocol";
import { el, icon } from "./kit";
import { setTip } from "./tooltip";

/** What the Favourites list tells its trips part, and asks of it. */
export interface FavouriteTripsView {
  /** Opens one favourite's trips in the list's place (the keyboard goes to "All favourites" when `keyboard`). */
  open(fav: Fav, keyboard: boolean): void;
  /** Back to the list: the track goes from the map. */
  close(): void;
  /** The id of the favourite open, or null. */
  openId(): string | null;
  /** The list was asked again: the open favourite's row now (undefined: it was removed). */
  update(fav: Fav | undefined): void;
}

function setText(node: HTMLElement, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}

function button(id: string, words: string): HTMLButtonElement {
  const made = el("button", "", words);
  made.type = "button";
  made.id = id;
  return made;
}

/**
 * Builds the part inside `panel`, right after `list`. `back(id, keyboard)`: "All favourites" was pressed (the list
 * puts the keyboard back on that row's trips button).
 */
export function initFavouriteTrips(panel: HTMLElement, list: HTMLElement,
  back: (id: string, keyboard: boolean) => void): FavouriteTripsView {
  const root = el("section", "favourite-trips");
  root.id = "favourite-trips";
  root.hidden = true;
  const backButton = button("favourite-trips-back", BACK_WORDS);
  backButton.prepend(icon("back"));
  const name = el("h3", "favourite-trips-name");
  name.id = "favourite-trips-name";
  root.setAttribute("aria-labelledby", name.id);
  const head = el("div", "favourite-trips-head");
  head.append(backButton, name);

  const trackButton = button("favourite-track", SHOW_TRACK_WORDS);
  trackButton.setAttribute("aria-pressed", "false");
  setTip(trackButton, TRACK_TIP);
  const trackSaid = el("p", "favourite-track-said");
  trackSaid.id = "favourite-track-said";
  const tools = el("div", "favourite-trips-tools");
  tools.append(trackButton, trackSaid);

  const said = el("p", "favourite-trips-said");
  said.id = "favourite-trips-said";
  said.setAttribute("role", "status");
  const tripList = el("ol", "favourite-trips-list");
  tripList.id = "favourite-trips-list";
  tripList.setAttribute("aria-label", "Trips, newest first");

  const exportBox = el("div", "favourite-export");
  exportBox.id = "favourite-export";
  exportBox.setAttribute("role", "group");
  const exportHead = el("h4", "", EXPORT_HEAD_WORDS);
  exportHead.id = "favourite-export-head";
  exportBox.setAttribute("aria-labelledby", exportHead.id);
  const what = el("select");
  what.id = "favourite-export-what";
  what.setAttribute("aria-label", "What to save");
  for (const [value, words] of Object.entries(EXPORT_WHAT_WORDS)) {
    const option = el("option", "", words);
    option.value = value;
    what.append(option);
  }
  const csv = button("favourite-export-csv", EXPORT_CSV_WORDS);
  const gpx = button("favourite-export-gpx", EXPORT_GPX_WORDS);
  setTip(csv, EXPORT_CSV_TIP);
  setTip(gpx, EXPORT_GPX_TIP);
  const exportRow = el("div", "favourite-export-row");
  exportRow.append(what, csv, gpx);
  const exportSaid = el("p", "favourite-export-said");
  exportSaid.id = "favourite-export-said";
  exportSaid.setAttribute("role", "status");
  exportBox.append(exportHead, exportRow, exportSaid);

  const note = el("p", "favourite-trips-note", TRIPS_NOTE_WORDS);
  root.append(head, tools, said, tripList, exportBox, note);
  list.after(root);

  let fav: Fav | null = null;
  let trips: FavTrips | null = null;
  let failed = false;
  let hidden = false;
  let trackOn = false;
  let part: [number, number] | null = null;
  /** Goes up with every question and every closing: an answer to an older question changes nothing. */
  let turn = 0;
  let trackTurn = 0;
  let exporting = false;
  /** The row's count and oldest time when last seen: when the count drops or the oldest time moves, its positions
   * were cleared or removed (Settings > Data > Clear), so the track and trips shown are gone too. */
  let kept = 0;
  let since: number | null = null;

  function setDisabled(node: HTMLElement, off: boolean): void {
    // Only aria-disabled: a disabled button would drop the keyboard's focus to the page.
    node.setAttribute("aria-disabled", String(off));
  }

  function drawTrips(): void {
    setText(said, hidden ? HIDDEN_WORDS : tripsWords(trips, failed));
    said.classList.toggle("is-refused", hidden || failed);
    const shown = hidden || !trips ? [] : trips.trips;
    const focused = document.activeElement instanceof HTMLElement && tripList.contains(document.activeElement)
      ? document.activeElement.closest<HTMLElement>("li")?.dataset.start : undefined;
    tripList.replaceChildren(...shown.map((trip) => tripRow(trip)));
    tripList.hidden = shown.length === 0;
    if (focused) tripList.querySelector<HTMLElement>(`li[data-start="${focused}"] button`)?.focus({ preventScroll: true });
    setDisabled(trackButton, hidden);
    setDisabled(csv, hidden || exporting);
    setDisabled(gpx, hidden || exporting);
    what.disabled = hidden;
    drawTrackButton();
  }

  function tripRow(trip: Trip): HTMLLIElement {
    const li = el("li");
    li.dataset.kind = trip.kind;
    li.dataset.start = String(trip.start);
    li.dataset.end = String(trip.end);
    const go = el("button", "trip-go");
    go.type = "button";
    const chosen = part !== null && part[0] === trip.start && part[1] === trip.end;
    go.setAttribute("aria-pressed", String(chosen));
    go.append(el("span", "trip-title", tripTitle(trip)), el("span", "trip-detail", tripDetail(trip)));
    li.append(go);
    return li;
  }

  function drawTrackButton(): void {
    setText(trackButton, trackOn ? HIDE_TRACK_WORDS : SHOW_TRACK_WORDS);
    trackButton.setAttribute("aria-pressed", String(trackOn));
  }

  async function askTrips(): Promise<void> {
    const asked = fav;
    if (!asked) return;
    const mine = ++turn;
    try {
      const answer = cleanTrips(await api.getFavouriteTrips(asked.id, TRIPS_ASKED), asked.id);
      if (mine !== turn) return;
      trips = answer;
      failed = answer === null;
      hidden = hidden || answer?.hidden === true;
    } catch {
      if (mine !== turn) return;
      failed = true;
    }
    if (hidden) hideTrack();
    drawTrips();
  }

  function hideTrack(): void {
    ++trackTurn;
    trackOn = false;
    part = null;
    setText(trackSaid, "");
    bus.emit("favourites:track", null);
  }

  async function showTrack(): Promise<void> {
    const asked = fav;
    if (!asked || hidden) return;
    const mine = ++trackTurn;
    const range = part;
    trackOn = true;
    drawTrackButton();
    let path: FavPath | null = null;
    try {
      path = cleanPath(await api.getFavouritePath(asked.id, range?.[0] ?? null, range?.[1] ?? null), asked.id);
    } catch {
      path = null;
    }
    if (mine !== trackTurn || fav?.id !== asked.id) return;
    if (path?.hidden) {
      hidden = true;
      hideTrack();
      drawTrips();
      return;
    }
    setText(trackSaid, path ? trackWords(path, range) : "Its positions could not be read just now.");
    bus.emit("favourites:track", path && path.points.length ? { show: trackShow(path, range), fit: true } : null);
  }

  async function exportAs(format: ExportFormat): Promise<void> {
    const asked = fav;
    if (!asked || hidden || exporting) return;
    exporting = true;
    exportBox.dataset.busy = format;
    setDisabled(csv, true);
    setDisabled(gpx, true);
    setText(exportSaid, EXPORT_WAIT_WORDS);
    exportSaid.classList.remove("is-refused");
    const which = what.value as ExportWhat;
    try {
      const answer = await api.exportFavourite(asked.id, {
        format, what: which === "trips" ? "trips" : "path", from: part?.[0] ?? null, to: part?.[1] ?? null,
      });
      const words = exportAnswerWords(which, answer);
      setText(exportSaid, words ?? EXPORT_ODD_WORDS);
      exportSaid.classList.toggle("is-refused", words === null);
    } catch (error) {
      setText(exportSaid, error instanceof EngineSaid ? refusedWords(error.sentence, error.status) : refusedWords(null, null));
      exportSaid.classList.add("is-refused");
    } finally {
      exporting = false;
      exportBox.dataset.busy = "";
      setDisabled(csv, hidden);
      setDisabled(gpx, hidden);
    }
  }

  backButton.addEventListener("click", (event) => {
    const id = fav?.id;
    view.close();
    if (id) back(id, event.detail === 0);
  });
  trackButton.addEventListener("click", () => {
    if (hidden || !fav) return;
    if (trackOn) {
      hideTrack();
      drawTrips();
    } else {
      void showTrack();
    }
  });
  tripList.addEventListener("click", (event) => {
    const li = event.target instanceof Element ? event.target.closest<HTMLElement>("li[data-start]") : null;
    if (!li || hidden) return;
    const range: [number, number] = [Number(li.dataset.start), Number(li.dataset.end)];
    part = part && part[0] === range[0] && part[1] === range[1] ? null : range;
    for (const one of tripList.querySelectorAll<HTMLElement>("li")) {
      one.querySelector("button")?.setAttribute("aria-pressed",
        String(part !== null && one.dataset.start === String(part[0]) && one.dataset.end === String(part[1])));
    }
    void showTrack();
  });
  csv.addEventListener("click", () => void exportAs("csv"));
  gpx.addEventListener("click", () => void exportAs("gpx"));

  const view: FavouriteTripsView = {
    open(next, keyboard) {
      if (fav?.id !== next.id) view.close();
      fav = next;
      kept = next.kept;
      since = next.since;
      hidden = next.state === "hidden";
      trips = null;
      failed = false;
      setText(name, favName(next));
      setText(exportSaid, "");
      exportSaid.classList.remove("is-refused");
      what.value = "path";
      panel.dataset.view = "trips";
      root.hidden = false;
      drawTrips();
      if (!hidden) void askTrips();
      if (keyboard) backButton.focus({ preventScroll: true });
    },
    close() {
      if (!fav) return;
      const inside = root.contains(document.activeElement);
      fav = null;
      ++turn;
      hideTrack();
      trips = null;
      root.hidden = true;
      panel.dataset.view = "list";
      tripList.replaceChildren();
      if (inside) (document.activeElement as HTMLElement | null)?.blur();
    },
    openId: () => fav?.id ?? null,
    update(row) {
      if (!fav) return;
      if (!row) {
        const id = fav.id;
        const inside = root.contains(document.activeElement);
        view.close();
        if (inside) back(id, true);
        return;
      }
      fav = row;
      setText(name, favName(row));
      const gone = row.kept < kept || row.since !== since;
      kept = row.kept;
      since = row.since;
      if (row.state === "hidden" && !hidden) {
        hidden = true;
        hideTrack();
        drawTrips();
      } else if (gone && !hidden) {
        hideTrack();
        trips = null;
        failed = false;
        drawTrips();
        void askTrips();
      }
    },
  };
  panel.dataset.view = "list";
  return view;
}
