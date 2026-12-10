// What's new (docs/ARCHITECTURE.md, "What's new"): a panel centred over the
// map that says, in a few plain lines per version, what changed. It opens:
//
// - by itself, once, the first time the app starts on a newer version (an
//   installed copy only: the engine says `whats_new_auto`), listing every
//   version since the one last run; the first-open tour comes first;
// - from the top strip's "Updated to 0.3.24 · What's new" (the same list);
// - from Settings, About, "What's new": every version, newest first;
// - from the update offer's "What's new": what the offered version brings,
//   from its release on GitHub (`latest.notes`, checked by updatelogic.ts).
//
// It is not modal: the map and every control keep working. Esc, the cross,
// Close or a click on the map close it. Opened by itself it never takes the
// keyboard (a screen reader hears that it opened); opened by the keyboard,
// the keyboard goes into its list, and back to where it came from after.
// Every word is put in as plain text. The rules are in whatsnewlogic.ts.

import { api } from "../api";
import { bus } from "../bus";
import { saveSettingsNow } from "../net";
import { offered, showsInstall } from "../updatelogic";
import {
  autoPlan, cleanNotes, FROM_GITHUB_WORDS, headWords, heardWords, leadWords, OLDER_WORDS, sinceAsked, UNREAD_WORDS,
} from "../whatsnewlogic";
import type { NotesEntry, WhatsNewAnswer, WhatsNewMode } from "../whatsnewlogic";
import { closeCredits } from "./creditspanel";
import { closeShipFilter } from "./filters";
import { byId, el, watch } from "./kit";
import { closeMarketChart } from "./marketchart";
import { slidePanel } from "./slide";
import { tourIsOpen } from "./tour";

/** It rises a little into place over the map, as the market chart does (ui/slide.ts). */
const SLIDE = { side: "bottom", rem: 1.5 } as const;

/** What the panel shows: its mode, the versions listed and how many older ones are left out. */
interface Shown {
  mode: WhatsNewMode;
  /** The offered version ("coming"), else this one. */
  version: string;
  entries: NotesEntry[];
  more: number;
  /** "coming": the offered version's lines. */
  lines: string[];
  /** Why nothing could be listed, else null. */
  problem: string | null;
}

export interface WhatsNewProbe {
  mode: WhatsNewMode;
  version: string;
  /** The versions listed, newest first ("coming": the offered one). */
  versions: string[];
  /** Every line shown, in order. */
  lines: string[];
  more: number;
  problem: string | null;
}

let shutImpl: () => boolean = () => false;
let probeImpl: () => WhatsNewProbe | null = () => null;

/** Closes What's new (Esc, and every panel that takes its place). True if it was open. */
export function closeWhatsNew(): boolean {
  return shutImpl();
}

/** For tests and the console: what What's new shows, or null while it is closed. */
export function whatsNewProbe(): WhatsNewProbe | null {
  return probeImpl();
}

/** Called once by ui/index.ts, after initUpdate and before initTour. */
export function initWhatsNew(): void {
  const panel = byId("whats-new");
  const lead = byId("whats-new-lead");
  const body = byId("whats-new-body");
  const closeButton = byId<HTMLButtonElement>("whats-new-close");
  const install = byId<HTMLButtonElement>("whats-new-install");
  const page = byId<HTMLButtonElement>("whats-new-page");
  const done = byId<HTMLButtonElement>("whats-new-done");
  /** What a screen reader hears when it opens by itself. */
  const said = byId("whats-new-said");
  /** Whether the release's page opened in the browser. */
  const note = byId("whats-new-note");
  const gear = byId<HTMLButtonElement>("settings-open");
  const settings = byId("settings-panel");
  /** The buttons that open it: a press on one of them is not a click "outside". */
  const openers = ["update-whatsnew", "settings-whats-new", "settings-update-whatsnew"].map((id) => byId(id));

  let shown: Shown | null = null;
  /** Where the keyboard goes back to when it closes; and whether it was the keyboard that opened it. */
  let opener: HTMLElement | null = null;
  let byKeyboard = false;
  /** The engine's notes, asked once per window (they are the app's own: they do not change while it runs). */
  let notes: Promise<WhatsNewAnswer | null> | null = null;
  /** A later open replaces an earlier one still waiting for the notes. */
  let asked = 0;

  function readNotes(): Promise<WhatsNewAnswer | null> {
    notes ??= api.whatsNew().then(cleanNotes, (error: unknown) => {
      console.warn("could not read What's new", error);
      notes = null;
      return null;
    });
    return notes;
  }

  function list(lines: readonly string[]): HTMLUListElement {
    const rows = el("ul", "whats-new-lines");
    for (const line of lines) rows.append(el("li", "", line));
    return rows;
  }

  function render(): void {
    if (!shown) return;
    lead.textContent = leadWords(shown.mode, shown.version, shown.version);
    const parts: HTMLElement[] = [];
    if (shown.mode === "coming") {
      parts.push(list(shown.lines), el("p", "whats-new-dim", FROM_GITHUB_WORDS));
    } else {
      for (const entry of shown.entries) {
        const part = el("section", "whats-new-version");
        part.dataset.version = entry.version;
        part.append(el("h3", "", headWords(entry)), list(entry.lines));
        parts.push(part);
      }
      if (shown.entries.length === 0) parts.push(el("p", "whats-new-dim", shown.problem ?? UNREAD_WORDS));
      else if (shown.more > 0) parts.push(el("p", "whats-new-dim", OLDER_WORDS));
    }
    body.replaceChildren(...parts);
    body.scrollTop = 0;
    renderButtons();
  }

  /** Update and "Its page on GitHub" show only for what an offered version brings; Update only where it can be. */
  function renderButtons(): void {
    const update = bus.latest("update");
    const coming = shown?.mode === "coming";
    page.hidden = !coming;
    install.hidden = !(coming && showsInstall(update) && offered(update) === shown?.version);
    done.classList.toggle("is-main", install.hidden);
  }

  function open(next: Shown, keyboard: boolean, from: HTMLElement | null): void {
    const again = shown !== null;
    // Never two panels in the middle of the map: those that would lie over it go.
    closeShipFilter();
    closeCredits();
    closeMarketChart();
    shown = next;
    panel.dataset.mode = next.mode;
    note.textContent = "";
    render();
    if (!again) {
      opener = from;
      byKeyboard = keyboard;
    } else if (keyboard) {
      byKeyboard = true;
    }
    slidePanel(panel, true, { ...SLIDE, closed: () => { if (!shown) body.replaceChildren(); } });
    if (keyboard) body.focus({ preventScroll: true });
  }

  function shut(): boolean {
    if (!shown) return false;
    const mode = shown.mode;
    const active = document.activeElement;
    const inside = active !== null && panel.contains(active);
    const keyboardInside = inside && (active as HTMLElement).matches(":focus-visible");
    shown = null;
    delete panel.dataset.mode;
    said.textContent = "";
    note.textContent = "";
    // The top strip's "Updated to" note goes with it (ui/update.ts): first, so that the keyboard is not sent there.
    bus.emit("whatsnew:closed", { mode });
    // Its lines go once it has slid away (not before: it would go blank as it leaves).
    slidePanel(panel, false, { ...SLIDE, closed: () => { if (!shown) body.replaceChildren(); } });
    if (inside || active === document.body || active === null) {
      if (byKeyboard || keyboardInside) {
        const back = opener?.isConnected && !opener.hidden && opener.checkVisibility()
          && !(opener as HTMLButtonElement).disabled && !panel.contains(opener) ? opener : gear;
        back.focus();
      } else if (inside) {
        (active as HTMLElement).blur();
      }
    }
    opener = null;
    byKeyboard = false;
    return true;
  }
  shutImpl = shut;

  probeImpl = () => shown && {
    mode: shown.mode, version: shown.version, more: shown.more, problem: shown.problem,
    versions: shown.mode === "coming" ? [shown.version] : shown.entries.map((entry) => entry.version),
    lines: shown.mode === "coming" ? [...shown.lines] : shown.entries.flatMap((entry) => entry.lines),
  };

  /**
   * Opens it as asked (Settings, the top strip, the update offer). The keyboard goes back to the button pressed;
   * one in Settings is gone with the sheet (which closes as this opens), so to Settings' own button.
   */
  function openAsked(mode: WhatsNewMode, keyboard: boolean, pressed: HTMLElement | null): void {
    const from = pressed && settings.contains(pressed) ? gear : pressed;
    const ask = ++asked;
    if (mode === "coming") {
      const update = bus.latest("update");
      const version = offered(update);
      const lines = update?.latest?.notes ?? null;
      if (version === null || lines === null) return;
      open({ mode, version, entries: [], more: 0, lines, problem: null }, keyboard, from);
      return;
    }
    void readNotes().then((answer) => {
      if (ask !== asked) return;
      const current = answer?.current ?? bus.latest("state")?.version ?? "";
      const listed = !answer ? { entries: [], more: 0 }
        : mode === "all" ? { entries: answer.notes, more: 0 } : sinceAsked(answer);
      open({ mode, version: current, ...listed, lines: [], problem: answer ? answer.problem : UNREAD_WORDS }, keyboard, from);
    });
  }

  bus.on("whatsnew:open", ({ mode, byKeyboard: keyboard, from }) => openAsked(mode, keyboard, from));

  closeButton.addEventListener("click", () => { shut(); });
  done.addEventListener("click", () => { shut(); });
  install.addEventListener("click", () => {
    const version = shown?.version;
    if (!version) return;
    shut();
    bus.emit("update:install", { version });
  });
  page.addEventListener("click", () => {
    api.openLink("release").then(
      () => { note.classList.remove("is-refused"); note.textContent = "Opened in your browser."; },
      () => { note.classList.add("is-refused"); note.textContent = "The page could not be opened."; },
    );
  });

  // A mouse press outside the panel (on the map, a toolbar) closes it; the focus stays where the press put it.
  document.addEventListener("mousedown", (event) => {
    if (!shown || !(event.target instanceof Node)) return;
    if (panel.contains(event.target) || openers.some((button) => button.contains(event.target as Node))) return;
    shut();
  });

  // The panels that take the middle of the map, or the tour, take its place.
  bus.on("credits:open", ({ open: opening }) => { if (opening) shut(); });
  bus.on("ship-filter:panel", ({ open: opening }) => { if (opening) shut(); });
  bus.on("market:chart", (chart) => { if (chart) shut(); });
  bus.on("tour:open", () => { shut(); });

  // What an offered version brings goes when the offer changes (a newer one, an update starting); Update follows the offer.
  watch("update", (update) => {
    if (shown?.mode !== "coming") return;
    if (offered(update) !== shown.version || !update.latest?.notes || update.job?.state === "running") shut();
    else renderButtons();
  });

  // By itself, once: after the first state, when the tour has had its chance to open first.
  let tried = false;
  watch("state", (state) => {
    if (tried || state.whats_new_auto !== true) return;
    tried = true;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      void readNotes().then((answer) => {
        const plan = autoPlan(bus.latest("state"), answer, tourIsOpen());
        if (!plan || !answer) return;
        // Saved as it opens ("once" means once shown); with nothing to show, saved quietly.
        saveSettingsNow({ whats_new_seen: plan.save }).catch((error: unknown) => {
          console.warn("could not save which notes were seen", error);
        });
        if (plan.show.length === 0 || shown) return;
        open({ mode: "since", version: answer.current, entries: plan.show, more: plan.more, lines: [], problem: null },
          false, null);
        said.textContent = heardWords(answer.current);
      });
    }));
  });
}
