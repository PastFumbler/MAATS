// The slots over the map (docs/research/ui-overhaul/DESIGN.md, section 5; stage R1 of the new look): who stands
// where at the top of the map, who waits, and how notes pass. Plain reckoning, no page: tested by
// slotlogic.test.ts; ui/slots.ts puts it on the page.
//
// - The Notes slot: one line at the top left. Filter chips, and one passing note at a time (8 seconds each,
//   three at most waiting, the app's own notes ahead of the feeds'); while a note shows the chips fold into
//   one short "Filters on (n)".
// - The Alert slot: one thing at a time at the top middle, by rank: the Moon bar, the news banner, the update
//   line, the start card. It takes the first place that fits: the top line beside the notes, the second line,
//   or (from stage R3b on, when the tracking strip can stand over the map) under that strip. Until stage R3a
//   the top line keeps clear of the News handle at the map's top right.
//
// Every length is in pixels of the page; `scale` is how much the interface has grown with the window (1 at
// 13 px lettering: src/scale.ts), and the sizes below are the design's, at scale 1.

/** The design's sizes at the 13 px unit (pixels), and the notes' times. */
export const SLOT = {
  /** From the map's edges, and between two things. */
  gap: 8,
  /** The Notes slot's line at its widest, a filter chip, and the folded "Filters on (n)". */
  notesMost: 488,
  chipMost: 240,
  foldedMost: 112,
  /** The Alert slot at its widest, and the least it takes on the second line beside the tracking strip. */
  alertMost: 468,
  alertLeast: 320,
  /** The tracking strip, where it stands over the map's top right corner (stage R3b on). */
  strip: { width: 299, height: 64 },
  /** How much lower the second line is than the first. */
  secondLine: 36,
  /** Narrower than this, the banner's words run over two lines. */
  twoLineUnder: 400,
  /** A passing note shows this long (milliseconds), and at most this many wait behind it. */
  noteMs: 8000,
  queueMost: 3,
} as const;

/** Where the Alert slot stands: on the top line, on the second line, or under the tracking strip. */
export type AlertLine = "top" | "second" | "under";

export interface AlertPlace {
  line: AlertLine;
  /** From the map's left and top edges, and how wide (whole pixels). */
  left: number;
  top: number;
  width: number;
  /** Narrow enough that the banner's words take two lines. */
  twoLine: boolean;
}

/**
 * Where the Alert slot goes (DESIGN.md 5.2). `mapWidth`: the map's box. `notesWidth`: how far the Notes slot
 * reaches from its own start, 8 px in from the map's left edge (0 while it shows nothing). `rightReserve`: how
 * many pixels at the map's right edge the News handle (#dock-handle) takes on the top line, 0 while it is hidden
 * (until stage R3a moves the handle into the rail): the top line's span ends 8 px left of it. The second line is
 * not reserved: it lies below the handle. `strip`: the tracking strip stands over the map's top right corner
 * (never in stage R1, where the strip is the top of the open side panel).
 *
 * (a) The top line, centred in the free span between the notes and the handle or the strip (or the right edge),
 * if that span holds it; (b) else the second line, centred in the width left of the strip, if that is 320 px or
 * more; (c) else under the strip. Without the strip there is no (c): the slot then takes the second line at
 * whatever width is left.
 */
export function alertPlace(input: { mapWidth: number; notesWidth: number; strip: boolean; rightReserve: number; scale: number }): AlertPlace {
  const s = input.scale;
  const gap = SLOT.gap * s;
  const most = SLOT.alertMost * s;
  const room = Math.max(0, input.mapWidth);
  const made = (line: AlertLine, left: number, top: number, width: number): AlertPlace => {
    const wide = Math.max(0, Math.round(width));
    return { line, left: Math.round(left), top: Math.round(top), width: wide, twoLine: wide < SLOT.twoLineUnder * s };
  };
  const wanted = Math.max(0, Math.min(most, room - 3 * gap));
  const from = input.notesWidth > 0 ? 2 * gap + input.notesWidth : gap;
  // What stands at the top line's right end: the strip, the News handle, or nothing.
  const taken = Math.max(input.strip ? SLOT.strip.width * s : 0, Math.max(0, input.rightReserve));
  const to = room - taken - gap;
  const span = to - from;
  if (span >= wanted) return made("top", from + (span - wanted) / 2, gap, wanted);
  const beside = input.strip ? room - (SLOT.strip.width + 2 * SLOT.gap) * s : room - 2 * gap;
  if (beside >= SLOT.alertLeast * s || !input.strip) {
    const width = Math.max(0, Math.min(most, beside));
    return made("second", gap + (beside - width) / 2, gap + SLOT.secondLine * s, width);
  }
  return made("under", (room - wanted) / 2, SLOT.strip.height * s + gap, wanted);
}

/**
 * How far under the map's top edge "Look for news in this area" stands (until stage R3a moves it into the news
 * list): under the Alert slot while something stands in it (`alert.bottom`: the slot's lower edge, from the
 * map's top); else on the top line while the Notes slot ends clear of the centred button; else on the second line.
 */
export function areaNewsTop(input: {
  mapWidth: number; notesWidth: number; ownWidth: number; alert: { bottom: number } | null; scale: number;
}): number {
  const gap = SLOT.gap * input.scale;
  if (input.alert) return Math.round(input.alert.bottom + gap);
  if (input.notesWidth <= 0 || 2 * gap + input.notesWidth <= (input.mapWidth - input.ownWidth) / 2) return Math.round(gap);
  return Math.round(gap + SLOT.secondLine * input.scale);
}

/** The four that share the Alert slot, by rank (their ids in index.html). */
export type AlertOwner = "moon-note" | "alerts" | "update-line" | "start-hint";

/**
 * Which of the four shows (DESIGN.md 5.4): the Moon close-up's bar before the news banner, the banner before
 * the quiet update line, that before the start card. The others wait. Null: the slot is empty.
 */
export function alertShows(up: { moon: boolean; banner: boolean; quiet: boolean; start: boolean }): AlertOwner | null {
  return up.moon ? "moon-note" : up.banner ? "alerts" : up.quiet ? "update-line" : up.start ? "start-hint" : null;
}

/**
 * A passing note: a feed's (a line of #source-notes) or one of the app's own ("Stopped tracking NAME.").
 * `button`: an own note that offers something ("Undo"); a feed's note never does.
 */
export interface Waiting { id: string; kind: "feed" | "own"; button: boolean; }
/** The note on show (since when), and those waiting behind it, the next one first. */
export interface Notes { now: Waiting | null; since: number; waiting: Waiting[]; }

export const NO_NOTES: Notes = { now: null, since: 0, waiting: [] };

export type NoteEvent =
  | { type: "add"; entry: Waiting; at: number }
  | { type: "tick"; at: number; held: boolean }
  | { type: "drop"; id: string; at: number }
  | { type: "skip"; at: number };

/**
 * The waiting list cut to SLOT.queueMost: the oldest waiting feed note goes first, then the oldest own note
 * without a button; an own note with a button is never dropped (the list may then hold more than three).
 */
function cutWaiting(waiting: Waiting[]): Waiting[] {
  const kept = [...waiting];
  while (kept.length > SLOT.queueMost) {
    let at = kept.findIndex((one) => one.kind === "feed");
    if (at < 0) at = kept.findIndex((one) => !one.button);
    if (at < 0) break;
    kept.splice(at, 1);
  }
  return kept;
}

/**
 * The notes after something happened. One shows for 8 seconds (longer while `held`: under the pointer, or
 * holding the keyboard), then the next one waiting.
 *
 * The app's own notes go first: they answer what the user just did. One added while a feed's note shows takes
 * its place at once (the feed's note goes back to the head of the waiting list and shows next, with its 8
 * seconds anew); one added while another own note shows waits ahead of every feed's note, behind the own notes
 * already waiting. Feed notes keep the order they came in.
 *
 * At most three wait: past that the oldest waiting feed note is dropped first, then the oldest own note without
 * a button ("Copied."); an own note with a button ("Undo") is never dropped by the limit, so the list may hold
 * more than three. A note already showing or waiting is not added twice. "drop" takes a note out wherever it is
 * (its cause ended); "skip" ends the one on show early. The same object comes back when nothing changed.
 */
export function noteStep(notes: Notes, event: NoteEvent): Notes {
  const next = (at: number): Notes => ({ now: notes.waiting[0] ?? null, since: at, waiting: notes.waiting.slice(1) });
  switch (event.type) {
    case "add": {
      const { entry } = event;
      if (notes.now?.id === entry.id || notes.waiting.some((one) => one.id === entry.id)) return notes;
      if (notes.now === null) return { now: entry, since: event.at, waiting: [] };
      if (entry.kind === "own" && notes.now.kind === "feed") {
        return { now: entry, since: event.at, waiting: cutWaiting([notes.now, ...notes.waiting]) };
      }
      let waiting: Waiting[];
      if (entry.kind === "own") {
        const firstFeed = notes.waiting.findIndex((one) => one.kind === "feed");
        const at = firstFeed < 0 ? notes.waiting.length : firstFeed;
        waiting = cutWaiting([...notes.waiting.slice(0, at), entry, ...notes.waiting.slice(at)]);
      } else {
        waiting = cutWaiting([...notes.waiting, entry]);
      }
      // A note that found no room (three own notes with a button wait, and it would be the one dropped) changes nothing.
      if (!waiting.includes(entry)) return notes;
      return { ...notes, waiting };
    }
    case "tick":
      if (notes.now === null || event.held || event.at - notes.since < SLOT.noteMs) return notes;
      return next(event.at);
    case "drop":
      if (notes.now?.id === event.id) return next(event.at);
      if (!notes.waiting.some((one) => one.id === event.id)) return notes;
      return { ...notes, waiting: notes.waiting.filter((one) => one.id !== event.id) };
    case "skip":
      return notes.now === null ? notes : next(event.at);
  }
}

/** The one short chip the filter chips fold into while a note shows. */
export function foldedWords(count: number): string {
  return `Filters on (${count})`;
}

/**
 * Until stage R2 (the filter panel and the Favourites list still open over the map's left side): how far the
 * Notes slot starts to the right of its own place, so that it stands beside the open panel and not under it.
 * `panelRight`: where the open panel's right edge rests (null: none is open); `mapLeft`: the map's left edge.
 */
export function notesLeft(panelRight: number | null, mapLeft: number): number {
  return panelRight === null ? 0 : Math.max(0, Math.ceil(panelRight - mapLeft));
}

/**
 * Until stage R3a (the Travel advice panel still stands over the map's top right): how many pixels at the map's
 * right the Notes slot leaves to the panel, so that it ends 8 px clear of the panel's left edge. `panel`: the
 * panel's box on the page (null: it is hidden); 0 when the panel starts below the notes' line (`notesBottom`).
 */
export function notesRight(input: {
  panel: { left: number; top: number } | null; mapRight: number; notesBottom: number; scale: number;
}): number {
  const { panel } = input;
  if (!panel || panel.top >= input.notesBottom) return 0;
  return Math.max(0, Math.ceil(input.mapRight - panel.left + SLOT.gap * input.scale));
}
