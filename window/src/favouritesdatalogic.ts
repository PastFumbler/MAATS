// Favourites, part 1b in the window (docs/ARCHITECTURE.md, "Favourites (part 1b): export and import"): the words
// of the one block in Settings, Data (#favourites-data, built by ui/favouritesdata.ts) and the checking of what
// the engine answers (untrusted: only whole counts are taken). No DOM here.
//
// The page never names a path and never receives one: the engine opens Windows' own Save and Open boxes itself
// and answers only counts. Without the app's own window (--no-window, a browser) it refuses in plain words.

export const HEAD_WORDS = "Move your favourites";
export const NOTE_WORDS = "Export saves your favourites and their recorded positions in one file, in a place you "
  + "choose. Import adds such a file to yours, from this PC or another: nothing you have is lost, and a plane hidden "
  + "at its owner's request gets no positions.";
export const EXPORT_WORDS = "Export favourites…";
export const IMPORT_WORDS = "Import favourites…";
export const EXPORT_TIP = "Save your favourites and their recorded positions in one file, in a place you choose";
export const IMPORT_TIP = "Add the favourites of a file exported before, from this PC or another";
export const SAVE_WAIT_WORDS = "Choose where to save the file in the Save box.";
export const OPEN_WAIT_WORDS = "Choose the file in the Open box.";
export const CANCELLED_WORDS = {
  export: "Not exported: the Save box was closed.",
  import: "Not imported: the Open box was closed.",
} as const;
export const NOTHING_NEW_WORDS = "Nothing new: everything in the file was already in your Favourites.";
export const ODD_ANSWER_WORDS = "The engine's answer could not be read.";
export const NO_ENGINE_WORDS = "The app's engine did not answer. Try again in a moment.";

export type Transfer = keyof typeof CANCELLED_WORDS;

/** The same figures as the engine's words: 12,400. */
const figure = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 });

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const whole = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 1e9;

function counted(count: number, one: string, many: string): string {
  return `${figure.format(count)} ${count === 1 ? one : many}`;
}

/** "Exported 3 favourites and 12,400 positions." */
export function exportedWords(favourites: number, points: number): string {
  return `Exported ${counted(favourites, "favourite", "favourites")} and ${counted(points, "position", "positions")}.`;
}

/** "Added 3 favourites, updated 1, 12,400 positions added." (or that nothing was new). */
export function importedWords(added: number, updated: number, points: number): string {
  if (added === 0 && updated === 0 && points === 0) return NOTHING_NEW_WORDS;
  return `Added ${counted(added, "favourite", "favourites")}, updated ${figure.format(updated)}, `
    + `${counted(points, "position", "positions")} added.`;
}

/**
 * The words for the engine's answer to Export or Import: its counts, or that the box was closed; null when the
 * answer is not the contract's shape (nothing in it is shown as it is).
 */
export function answerWords(which: Transfer, raw: unknown): string | null {
  if (!isObject(raw)) return null;
  if (raw.cancelled === true) return CANCELLED_WORDS[which];
  if (which === "export") {
    return whole(raw.favourites) && whole(raw.points) ? exportedWords(raw.favourites, raw.points) : null;
  }
  return whole(raw.added) && whole(raw.updated) && whole(raw.points)
    ? importedWords(raw.added, raw.updated, raw.points) : null;
}

/** Whether an Import changed what is held (the Data tab's sizes are asked for again then). */
export function importChanged(raw: unknown): boolean {
  return isObject(raw) && raw.cancelled !== true
    && [raw.added, raw.updated, raw.points].some((value) => whole(value) && value > 0);
}

/** What the block says while Windows' box is open. */
export function waitingWords(which: Transfer): string {
  return which === "export" ? SAVE_WAIT_WORDS : OPEN_WAIT_WORDS;
}

/** A refusal's words: the engine's own sentence (plain words, at most 300 characters), else a fixed one. */
export function refusedWords(sentence: string | null | undefined, status: number | null): string {
  const plain = typeof sentence === "string" ? sentence.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 300) : "";
  if (plain) return plain;
  return status === null ? NO_ENGINE_WORDS : `The engine refused this (${status}).`;
}
