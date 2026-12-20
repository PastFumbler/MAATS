// Export and import of the favourites in the window (docs/ARCHITECTURE.md, "Favourites (part 1b): export and
// import"): ONE block, #favourites-data, in Settings, Data, under the favourites' row of "On this PC" (where their
// Clear is), built here whole so that it can move as one piece. "Export favourites…" and "Import favourites…" ask
// the engine, which opens Windows' own Save or Open box over the app's window; the page never names a path and
// never receives one. The line under the buttons says what was done, in plain words. The words and checks are in
// favouritesdatalogic.ts.

import { api, EngineSaid } from "../api";
import {
  answerWords, EXPORT_TIP, EXPORT_WORDS, HEAD_WORDS, IMPORT_TIP, IMPORT_WORDS, importChanged, NOTE_WORDS,
  ODD_ANSWER_WORDS, refusedWords, waitingWords,
} from "../favouritesdatalogic";
import type { Transfer } from "../favouritesdatalogic";
import { byId, el } from "./kit";
import { setTip } from "./tooltip";

/** What the Settings panel tells the block. */
export interface FavouritesData {
  /** The Data tab is no longer in front, or the panel closed: what the line said is not kept. */
  left(): void;
}

export interface FavouritesDataOptions {
  /** An import changed the favourites' file: the Data tab's sizes are asked for again. */
  changed(): void;
}

function setText(node: HTMLElement, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}

export function initFavouritesData(options: FavouritesDataOptions): FavouritesData {
  const root = byId("favourites-data");
  const head = el("h4", "", HEAD_WORDS);
  head.id = "favourites-data-head";
  root.setAttribute("aria-labelledby", head.id);
  const buttons = el("div", "favourites-data-buttons");
  const made: Record<Transfer, HTMLButtonElement> = {
    export: el("button", "settings-button", EXPORT_WORDS),
    import: el("button", "settings-button", IMPORT_WORDS),
  };
  made.export.id = "favourites-export";
  made.import.id = "favourites-import";
  setTip(made.export, EXPORT_TIP);
  setTip(made.import, IMPORT_TIP);
  for (const button of Object.values(made)) {
    button.type = "button";
    buttons.append(button);
  }
  const said = el("p", "setting-said favourites-data-said");
  said.id = "favourites-data-said";
  said.setAttribute("role", "status");
  root.replaceChildren(head, el("p", "settings-note", NOTE_WORDS), buttons, said);
  root.hidden = false;

  /** Which one waits for the engine (and Windows' box), or null. */
  let busy: Transfer | null = null;

  function say(words: string, refused = false): void {
    setText(said, words);
    said.classList.toggle("is-refused", refused);
  }

  function setBusy(next: Transfer | null): void {
    busy = next;
    root.dataset.busy = next ?? "";
    // Only aria-disabled while waiting: a disabled button would drop the keyboard's focus to the page.
    for (const button of Object.values(made)) button.setAttribute("aria-disabled", String(next !== null));
  }

  async function run(which: Transfer): Promise<void> {
    if (busy !== null) return;
    setBusy(which);
    say(waitingWords(which));
    try {
      const answer = which === "export" ? await api.exportFavourites() : await api.importFavourites();
      const words = answerWords(which, answer);
      say(words ?? ODD_ANSWER_WORDS, words === null);
      if (which === "import" && importChanged(answer)) options.changed();
    } catch (error) {
      say(error instanceof EngineSaid ? refusedWords(error.sentence, error.status) : refusedWords(null, null), true);
    } finally {
      setBusy(null);
    }
  }

  made.export.addEventListener("click", () => void run("export"));
  made.import.addEventListener("click", () => void run("import"));
  setBusy(null);

  return {
    left() {
      if (busy === null) say("");
    },
  };
}
