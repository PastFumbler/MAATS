// The two slots at the top of the map (docs/ARCHITECTURE.md, "The new look, stage R1"; the rules are in
// slotlogic.ts): the Notes slot at the top left and the Alert slot at the top middle. This file owns no words
// and no state of the things inside them: it only decides which shows, where, and for how long.
//
// - The Alert slot (#slot-alert) holds the Moon bar, the news banner, the update line and the start card.
//   Each is shown and hidden by its own module, with `hidden`, as before. Of those that are up the one of
//   highest rank shows; the others get the class is-waiting (the stylesheet does not draw them) and show when
//   their turn comes. The slot is placed beside the notes, or on the second line (slotlogic.ts, alertPlace),
//   and "Look for news in this area" stands on a line of its own under it.
// - The Notes slot (#slot-notes) holds the filter chips and one passing note at a time: a line of
//   #source-notes (ui/bottomstrip.ts fills that box as before; a line shows for 8 seconds when it first
//   becomes true) or a note of the app's own (`note()`), which goes ahead of the feeds' notes. While a note
//   shows the chips fold into one short button, "Filters on (n)"; pressing it ends every note, showing or
//   waiting, and the chips are back.
//
// Both slots are `hidden` while they show nothing, so an empty slot has no box (the ring menus keep off
// every box that is not hidden). Nothing here takes the keyboard, and no handler stops a press on the map.

import { mapScale } from "../scale";
import { alertPlace, alertShows, areaNewsTop, foldedWords, NO_NOTES, noteStep, notesLeft, notesRight, SLOT } from "../slotlogic";
import type { AlertOwner, AlertPlace, NoteEvent, Notes } from "../slotlogic";
import { byId } from "./kit";
import { onDock } from "./newstabs";

/** A note of the app's own: its words, and the one thing it offers ("Undo"). */
interface OwnNote { words: string; button: { words: string; run: () => void } | null; }

/** How often a note on show is looked at again (is its time up, is it still under the pointer). */
const TICK_MS = 250;

let addOwn: (id: string, made: OwnNote) => void = () => { /* the page is not ready yet */ };
let dropOwn: (id: string) => void = () => {};
let alertNow: () => (AlertPlace & { shows: AlertOwner | null; waiting: AlertOwner[] }) | null = () => null;
let notesNow: () => { now: { id: string; kind: string; words: string } | null; waiting: string[]; chips: number; folded: boolean }
  = () => ({ now: null, waiting: [], chips: 0, folded: false });

/**
 * Shows a passing note in the Notes slot: one line, 8 seconds. It goes ahead of the feeds' notes (one on show
 * gives way at once and waits), behind any note of the app's own already showing or waiting. `id` names it
 * (a second note of the same id replaces the first; `dropNote(id)` takes it away); `button` is the one thing
 * it offers, pressed at most once (a note with a button is never pushed out of the queue).
 */
export function note(words: string, options: { id?: string; button?: { words: string; run: () => void } } = {}): void {
  addOwn(options.id ?? words, { words, button: options.button ?? null });
}

/** Takes a note of the app's own away, showing or waiting (what it said is no longer true). */
export function dropNote(id: string): void {
  dropOwn(id);
}

/** For tests and the console (window.__maats.slots): where the Alert slot stands and what shows; the notes. */
export const slotsProbe = {
  alert: (): ReturnType<typeof alertNow> => alertNow(),
  notes: (): ReturnType<typeof notesNow> => notesNow(),
};

/** The key of a line of #source-notes: its source and its words (digits as 0, so a count that ticks is one note). */
function feedKey(line: HTMLElement): string {
  return `feed:${line.dataset.source ?? ""}:${(line.textContent ?? "").replace(/\d+/g, "0")}`;
}

/** Called once by ui/index.ts, before the modules whose things stand in the slots. */
export function initSlots(): void {
  const map = byId("map");
  /** The News handle at the map's top right (until stage R3a puts it in the rail): the top line keeps clear of it. */
  const handle = byId("dock-handle");

  // ------------------------------------------------------------- the Alert slot

  const alertSlot = byId("slot-alert");
  const areaNews = byId("area-news");
  /** The four, by rank. */
  const owners: Record<AlertOwner, HTMLElement> = {
    "moon-note": byId("moon-note"), alerts: byId("alerts"), "update-line": byId("update-line"), "start-hint": byId("start-hint"),
  };
  const ownerIds = Object.keys(owners) as AlertOwner[];
  let shows: AlertOwner | null = null;
  let placed: AlertPlace | null = null;

  function rank(): void {
    const up = (id: AlertOwner): boolean => !owners[id].hidden;
    let next = alertShows({ moon: up("moon-note"), banner: up("alerts"), quiet: up("update-line"), start: up("start-hint") });
    // The one on show keeps its place while the keyboard is in it (a banner that arrives must not take a
    // button from under the keys); it gives way when the keyboard leaves.
    if (shows !== null && next !== shows && up(shows) && owners[shows].contains(document.activeElement)) next = shows;
    shows = next;
    for (const id of ownerIds) owners[id].classList.toggle("is-waiting", up(id) && id !== shows);
    if (alertSlot.hidden !== (shows === null)) alertSlot.hidden = shows === null;
    if (alertSlot.dataset.shows !== (shows ?? "")) alertSlot.dataset.shows = shows ?? "";
    place();
  }

  const setVar = (node: HTMLElement, name: string, value: string): void => {
    if (node.style.getPropertyValue(name) !== value) node.style.setProperty(name, value);
  };

  /** How far the Notes slot reaches, from its own start 8 px inside the map's left edge (0: it shows nothing). */
  function notesReach(mapBox: DOMRect, scale: number): number {
    if (notesSlot.hidden) return 0;
    const box = notesSlot.getBoundingClientRect();
    return box.width > 0 ? Math.max(0, Math.ceil(box.right - mapBox.left - SLOT.gap * scale)) : 0;
  }

  function place(): void {
    const mapBox = map.getBoundingClientRect();
    if (mapBox.width === 0) return;
    const scale = mapScale();
    const notesWidth = notesReach(mapBox, scale);
    const handleWidth = handle.hidden ? 0 : handle.offsetWidth;
    const rightReserve = handleWidth > 0 ? Math.ceil(handleWidth + SLOT.gap * scale) : 0;
    // The tracking strip never stands over the map in stage R1 (it is the top of the open side panel).
    const at = alertPlace({ mapWidth: mapBox.width, notesWidth, strip: false, rightReserve, scale });
    placed = at;
    setVar(alertSlot, "--alert-left", `${at.left}px`);
    setVar(alertSlot, "--alert-top", `${at.top}px`);
    setVar(alertSlot, "--alert-width", `${at.width}px`);
    if (alertSlot.dataset.line !== at.line) alertSlot.dataset.line = at.line;
    if (alertSlot.dataset.narrow !== String(at.twoLine)) alertSlot.dataset.narrow = String(at.twoLine);
    placeAreaNews(mapBox, notesWidth, scale);
  }

  function placeAreaNews(mapBox = map.getBoundingClientRect(), notesWidth = notesReach(mapBox, mapScale()), scale = mapScale()): void {
    if (areaNews.hidden) return;
    const alert = alertSlot.hidden ? null : { bottom: alertSlot.getBoundingClientRect().bottom - mapBox.top };
    const top = areaNewsTop({ mapWidth: mapBox.width, notesWidth, ownWidth: areaNews.offsetWidth, alert, scale });
    setVar(areaNews, "--area-news-top", `${top}px`);
  }

  const ranking = new MutationObserver(rank);
  for (const id of ownerIds) ranking.observe(owners[id], { attributes: true, attributeFilter: ["hidden"] });
  // The keyboard left the one that kept its place: whoever ranks first shows now.
  alertSlot.addEventListener("focusout", () => window.setTimeout(rank, 0));

  // ------------------------------------------------------------- the Notes slot

  const notesSlot = byId("slot-notes");
  const chips = [byId("ship-filter-note"), byId("plane-filter-note")];
  const folded = byId<HTMLButtonElement>("slot-notes-folded");
  const feedBox = byId("source-notes");
  const ownBox = byId("slot-note");
  const ownWords = byId("slot-note-words");
  const ownButton = byId<HTMLButtonElement>("slot-note-do");
  const panels = [byId("ship-filter"), byId("favourites")];

  let notes: Notes = NO_NOTES;
  /** The notes of the app's own, showing or waiting, by id. */
  const own = new Map<string, OwnNote>();
  /** The lines #source-notes held when it was last read: a line is a new note only when it was not there before. */
  let feedHeld = new Set<string>();
  let ticking = 0;
  /** The id of the note last brought on show: only a different one rises into place (not new words of the same). */
  let risen: string | null = null;

  const feedLines = (): HTMLElement[] => (feedBox.hidden ? [] : [...feedBox.querySelectorAll<HTMLElement>(":scope > p[data-source]")]);

  /** The note on show is under the pointer, or holds the keyboard: it stays. */
  function held(): boolean {
    const shown = notes.now?.kind === "own" ? ownBox : feedBox.querySelector<HTMLElement>(":scope > p.is-now");
    return shown !== null && (shown.matches(":hover") || shown.contains(document.activeElement));
  }

  function step(event: NoteEvent): void {
    settle(noteStep(notes, event));
  }

  /** The notes as they are now. */
  function settle(after: Notes): void {
    if (after === notes) return;
    notes = after;
    // A note of the app's own that neither shows nor waits any more is forgotten.
    for (const id of [...own.keys()]) {
      if (notes.now?.id !== id && !notes.waiting.some((one) => one.id === id)) own.delete(id);
    }
    renderNotes();
  }

  function renderNotes(): void {
    const now = notes.now;
    // A feed's note: the line of #source-notes that carries its key. (A line waiting, also one that gave way
    // to a note of the app's own, stays in the page, not drawn.)
    let shownLine: HTMLElement | null = null;
    for (const line of feedBox.querySelectorAll<HTMLElement>(":scope > p")) {
      const isNow = now?.kind === "feed" && feedKey(line) === now.id;
      line.classList.toggle("is-now", isNow);
      if (isNow) shownLine = line;
    }
    // One of the app's own.
    const mine = now?.kind === "own" ? own.get(now.id) ?? null : null;
    if (mine) {
      if (ownWords.textContent !== mine.words) ownWords.textContent = mine.words;
      ownButton.hidden = mine.button === null;
      if (mine.button && ownButton.textContent !== mine.button.words) ownButton.textContent = mine.button.words;
    }
    if (ownBox.hidden !== (mine === null)) ownBox.hidden = mine === null;
    // A different note comes on show: it rises into place. The same note with new words (bottomstrip.ts
    // writes "Fetching the camera lists: 3 of 12" again and again) does not move.
    const nowId = now?.id ?? null;
    if (nowId !== risen) {
      risen = nowId;
      const rising = mine ? ownBox : shownLine;
      for (const node of [ownBox, ...feedBox.querySelectorAll<HTMLElement>(":scope > p.is-rising")]) {
        if (node !== rising) node.classList.remove("is-rising");
      }
      if (rising) {
        rising.classList.remove("is-rising");
        void rising.offsetWidth;   // (the animation starts again on the same box: own note after own note)
        rising.classList.add("is-rising");
      }
    }
    const showing = now !== null;
    if (notesSlot.dataset.note !== String(showing)) notesSlot.dataset.note = String(showing);
    // The chips fold while a note shows.
    const up = chips.filter((chip) => !chip.hidden).length;
    const fold = showing && up > 0;
    if (fold && folded.textContent !== foldedWords(up)) folded.textContent = foldedWords(up);
    if (folded.hidden !== !fold) folded.hidden = !fold;
    const empty = !showing && up === 0;
    if (notesSlot.hidden !== empty) notesSlot.hidden = empty;
    if (showing && ticking === 0) {
      ticking = window.setInterval(() => step({ type: "tick", at: performance.now(), held: held() }), TICK_MS);
    } else if (!showing && ticking !== 0) {
      clearInterval(ticking);
      ticking = 0;
    }
    place();
  }

  /** #source-notes was filled again: new lines join the notes, lines that left are dropped. */
  function readFeeds(): void {
    const keys = new Set(feedLines().map(feedKey));
    const at = performance.now();
    for (const key of feedHeld) if (!keys.has(key)) step({ type: "drop", id: key, at });
    for (const key of keys) if (!feedHeld.has(key)) step({ type: "add", entry: { id: key, kind: "feed", button: false }, at });
    feedHeld = keys;
    // (Also when nothing changed: a rebuilt line has lost its class.)
    renderNotes();
  }

  new MutationObserver(readFeeds).observe(feedBox, { childList: true, attributes: true, attributeFilter: ["hidden"] });
  const chipWatch = new MutationObserver(renderNotes);
  for (const chip of chips) chipWatch.observe(chip, { attributes: true, attributeFilter: ["hidden"] });

  // "Filters on (n)": the notes have been read, the chips are wanted back: the one on show and every one
  // waiting end (a feed's line stays in the page while its cause holds, and does not come back).
  folded.addEventListener("click", () => {
    const at = performance.now();
    let after = notes;
    while (after.now !== null) after = noteStep(after, { type: "skip", at });
    settle(after);
  });
  // The rise is over: the class goes, so that a box rebuilt in its place does not rise again.
  notesSlot.addEventListener("animationend", (event) => {
    if (event.target instanceof HTMLElement) event.target.classList.remove("is-rising");
  });
  ownButton.addEventListener("click", () => {
    const now = notes.now;
    const mine = now?.kind === "own" ? own.get(now.id) : undefined;
    if (!now || !mine?.button) return;
    const { run } = mine.button;
    // The button goes with its note: the keyboard, if it was on it, goes to the map (never nowhere).
    const hadKeys = document.activeElement === ownButton;
    step({ type: "drop", id: now.id, at: performance.now() });
    if (hadKeys) document.querySelector<HTMLElement>("#map canvas.maplibregl-canvas")?.focus({ preventScroll: true });
    run();
  });

  addOwn = (id, made) => {
    const key = `own:${id}`;
    const at = performance.now();
    // The same note again (a second "Stopped tracking"): the new words, and its 8 seconds anew.
    if (own.has(key)) step({ type: "drop", id: key, at });
    own.set(key, made);
    step({ type: "add", entry: { id: key, kind: "own", button: made.button !== null }, at });
  };
  dropOwn = (id) => step({ type: "drop", id: `own:${id}`, at: performance.now() });

  /**
   * Until stage R2: the slot starts to the right of the open filter panel or Favourites list. Until stage R3a: it
   * ends 8 px left of the Travel advice panel at the map's top right (slotlogic.ts, notesRight).
   */
  function placeNotes(): void {
    const open = panels.find((panel) => !panel.hidden);
    const mapBox = map.getBoundingClientRect();
    const left = notesLeft(open ? open.offsetLeft + open.offsetWidth : null, mapBox.left);
    setVar(notesSlot, "--notes-left", `${left}px`);
    const scale = mapScale();
    const shown = !advice.hidden && advice.checkVisibility();
    const box = shown ? advice.getBoundingClientRect() : null;
    const right = notesRight({
      panel: box && box.width > 0 ? { left: box.left, top: box.top } : null, mapRight: mapBox.right,
      notesBottom: mapBox.top + (0.6 + 2.2) * 13 * scale, scale,
    });
    setVar(notesSlot, "--notes-right", `${right}px`);
  }
  /** The Travel advice panel (until stage R3a, over the map's top right). */
  const advice = byId("advisories");
  const panelWatch = new MutationObserver(placeNotes);
  const panelSizes = new ResizeObserver(placeNotes);
  for (const panel of [...panels, advice]) {
    panelWatch.observe(panel, { attributes: true, attributeFilter: ["hidden"] });
    panelSizes.observe(panel);
  }

  // ------------------------------------------------------------- what moves them

  // The map narrows beside the side panel; the notes' words change; the News handle comes, goes or says more.
  const sizes = new ResizeObserver(() => { placeNotes(); place(); });
  sizes.observe(map);
  sizes.observe(notesSlot);
  sizes.observe(handle);
  new MutationObserver(place).observe(handle, { attributes: true, attributeFilter: ["hidden"] });
  onDock(() => requestAnimationFrame(place));
  // The banner opens its list, "Look for news in this area" comes, goes or says something longer.
  const under = new ResizeObserver(() => placeAreaNews());
  under.observe(alertSlot);
  under.observe(areaNews);
  new MutationObserver(() => placeAreaNews()).observe(areaNews, { attributes: true, attributeFilter: ["hidden"] });

  alertNow = () => (placed ? {
    ...placed, shows, waiting: ownerIds.filter((id) => owners[id].classList.contains("is-waiting")),
  } : null);
  notesNow = () => {
    const now = notes.now;
    const line = feedBox.querySelector<HTMLElement>(":scope > p.is-now");
    const words = !now ? "" : now.kind === "own" ? own.get(now.id)?.words ?? ""
      : [...(line?.childNodes ?? [])].map((part) => part.textContent ?? "").join(" ");
    return {
      now: now ? { id: now.id, kind: now.kind, words } : null,
      waiting: notes.waiting.map((one) => one.id),
      chips: chips.filter((chip) => !chip.hidden).length,
      folded: !folded.hidden,
    };
  };

  placeNotes();
  readFeeds();
  rank();
}
