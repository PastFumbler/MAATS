// The first-open tour (docs/ARCHITECTURE.md, "The first-open tour"): eight
// small cards, each beside the real control it is about, with a soft ring
// round that control and the map still visible. Back, Next and Skip tour on
// every card; Esc skips. It opens by itself once, on the first open (the
// engine says whether it offers it: never with the made-up world of the
// tests), and again from Settings, About ("Show the tour again"). Finished,
// skipped, or left through one of its buttons, it saves `tour_seen` true, and
// so does the page going away while it is open.
//
// It is not modal: the map, the toolbars and every shortcut keep working, and
// a click elsewhere does not close it. While the Settings panel is open (a
// window in the middle, over everything) the tour waits: its card and ring
// are out of sight and Esc is Settings'; when Settings closes the card comes
// back on the same step. The steps, the words and where the card stands are
// in tourlogic.ts. Every word is put in as plain text.

import { api, EngineSaid } from "../api";
import { bus } from "../bus";
import { chooseStreetPack } from "../maplibrarylogic";
import { saveSettingsNow } from "../net";
import type { Box, TourStep } from "../tourlogic";
import {
  clampStep, countWords, KEY_HELP, NO_MAP_WORDS, nextWords, OPEN_KEYS_WORDS, OPEN_LIBRARY_WORDS, OPENED_WORDS,
  opensByItself, placeCard, ringBox, STEPS, stepWords, unionBox,
} from "../tourlogic";
import { byId, el, icon, watch } from "./kit";
import { slidePanel } from "./slide";
import { openMapLibrary, openSettings, settingsOpen } from "./settings";
import { setTip } from "./tooltip";

/** The card rises a little into place as the tour opens, and sinks as it ends (ui/slide.ts). */
const TOUR_SLIDE = { side: "bottom", rem: 1 } as const;

let openImpl: (byKeyboard: boolean, from: HTMLElement | null) => void = () => { /* not ready yet */ };
let escapeImpl: () => boolean = () => false;
let isOpenImpl: () => boolean = () => false;

/** Opens the tour at its first step (the keyboard goes to Next). */
export function openTour(byKeyboard = false, from: HTMLElement | null = null): void {
  openImpl(byKeyboard, from);
}

/** Esc, first of all (ui/shortcuts.ts): skips the tour if it is open and not waiting for Settings. True if it was. */
export function tourEscape(): boolean {
  return escapeImpl();
}

/** Whether the tour is on (also while it waits, out of sight, for Settings to close). */
export function tourIsOpen(): boolean {
  return isOpenImpl();
}

/** The box of an element, as tourlogic.ts counts it: where it rests, should it be sliding in (ui/slide.ts). */
function boxOf(node: Element): Box {
  const box = node.getBoundingClientRect();
  const [x = 0, y = 0] = node instanceof HTMLElement && node.dataset.slide === "in"
    ? getComputedStyle(node).translate.split(" ").map((part) => parseFloat(part) || 0) : [];
  return { left: box.left - x, top: box.top - y, width: box.width, height: box.height };
}

/** The elements of the given selectors that can be seen. */
function seenOf(selectors: readonly string[]): HTMLElement[] {
  const found: HTMLElement[] = [];
  for (const selector of selectors) {
    for (const node of document.querySelectorAll<HTMLElement>(selector)) {
      // (A panel sliding out is closed already: only its picture is still on its way.)
      if (node.checkVisibility() && node.getBoundingClientRect().width > 0 && node.dataset.slide !== "out") found.push(node);
    }
  }
  return found;
}

/**
 * The panels a step may lead the user to open while the tour is on show:
 * Settings (with the Map library), the ship and plane filter, the credits;
 * and What's new (Settings, About). The card stays off those that are open, and the shade is taken away while
 * one is, so that it is not darkened.
 */
const PANELS = ["#settings-panel", "#ship-filter", "#credits-panel", "#whats-new"] as const;

/**
 * The keys of the map looks the toolbar shows, in order: "1" (Operations, always there), and "2", "5", "6" while
 * the Satellite, Terrain and Seabed looks are there.
 */
function looksShown(): string[] {
  return seenOf(['#toolbar-right [aria-labelledby="style-label"] [data-style]'])
    .map((node) => node.dataset.keys ?? "").filter((key) => /^\d$/.test(key)).sort();
}

export function initTour(): void {
  const card = byId("tour");
  const ring = byId("tour-ring");
  const count = byId("tour-count");
  const title = byId("tour-title");
  const words = byId("tour-words");
  const extra = byId("tour-extra");
  const said = byId("tour-said");
  const back = byId<HTMLButtonElement>("tour-back");
  const next = byId<HTMLButtonElement>("tour-next");
  const skip = byId<HTMLButtonElement>("tour-skip");
  const live = byId("tour-live");
  const gear = byId<HTMLButtonElement>("settings-open");
  const map = byId("map");

  let open = false;
  let index = 0;
  /** It opened by itself in this page's life already: never again. */
  let autoOpened = false;
  /** Where the keyboard was before the tour opened: it goes back there when the tour closes. */
  let before: HTMLElement | null = null;
  /** What the Maps step's words were drawn with: a street map installed or not, and how many looks. */
  let drawnWith = "";
  const wordsKey = (): string => `${mapInstalled()}/${looksShown().join(",")}`;

  const mapInstalled = (): boolean => chooseStreetPack(bus.latest("state")?.packs) !== undefined;

  /** Saves that the tour was seen (once: nothing when the engine already says so). */
  function seen(): void {
    if (bus.latest("state")?.settings.tour_seen === true) return;
    saveSettingsNow({ tour_seen: true }).catch((error: unknown) => {
      console.warn("could not save that the tour was seen", error instanceof Error ? error.message : error);
    });
  }

  function say(words: string, refused = false): void {
    said.textContent = words;
    said.classList.toggle("is-refused", refused);
  }

  /** A button of the card that reads as the Settings panel's buttons do. */
  function button(id: string, words: string, opensPage = false): HTMLButtonElement {
    const made = el("button", "settings-button");
    made.type = "button";
    made.id = id;
    if (opensPage) made.append(icon("open"));
    made.append(el("span", "", words));
    return made;
  }

  /** The step's own buttons: the Map library while no map is installed; the two keys and Your keys. */
  function extras(step: TourStep): HTMLElement[] {
    if (step.extra === "maps" && !mapInstalled()) {
      const library = button("tour-maps", OPEN_LIBRARY_WORDS);
      library.setAttribute("aria-controls", "settings-panel");
      library.addEventListener("click", (event) => {
        close("left");
        openMapLibrary(event.detail === 0);
      });
      return [library];
    }
    if (step.extra !== "keys") return [];
    const parts: HTMLElement[] = KEY_HELP.map((help) => {
      const part = el("div", "tour-key");
      part.dataset.key = help.key;
      const name = el("p", "tour-key-name");
      name.append(el("b", "", help.name), document.createTextNode(`: ${help.adds}`));
      const get = button(`tour-${help.key}`, help.button, true);
      setTip(get, help.tip);
      get.addEventListener("click", () => {
        say("");
        // Only the id goes to the engine; it holds the address and opens it in the PC's browser.
        api.openLink(help.link).then(
          () => say(OPENED_WORDS),
          (error: unknown) => say(error instanceof EngineSaid && error.sentence ? error.sentence
            : "Could not reach the engine. Nothing was opened.", true),
        );
      });
      part.append(name, el("p", "", help.how), get);
      return part;
    });
    const keys = button("tour-keys", OPEN_KEYS_WORDS);
    keys.setAttribute("aria-controls", "settings-panel");
    keys.addEventListener("click", (event) => {
      close("left");
      openSettings("keys", event.detail === 0);
    });
    return [...parts, keys];
  }

  function render(): void {
    const step = STEPS[index]!;
    drawnWith = wordsKey();
    card.dataset.step = step.id;
    count.textContent = countWords(index);
    title.textContent = step.title;
    words.replaceChildren(...stepWords(step, mapInstalled(), looksShown()).map((line) =>
      el("p", line === NO_MAP_WORDS ? "tour-warn" : "", line)));
    extra.replaceChildren(...extras(step));
    say("");
    back.disabled = index === 0;
    next.textContent = nextWords(index);
    place();
  }

  /** Out of sight while Settings is open (the tour waits), back when it closes. */
  function pause(): boolean {
    const paused = open && settingsOpen();
    const value = String(paused);
    if (card.dataset.paused !== value) card.dataset.paused = value;
    if (ring.dataset.paused !== value) ring.dataset.paused = value;
    return paused;
  }

  /** Puts the ring round the step's target and the card beside it, inside the window. */
  function place(): void {
    if (!open) return;
    if (pause()) return;
    const step = STEPS[index]!;
    const view = { width: window.innerWidth, height: window.innerHeight };
    const seenTargets = seenOf(step.targets);
    const panels = seenOf(PANELS);
    // A target inside a toolbar that scrolls (a low window) is scrolled into sight first.
    const first = seenTargets[0];
    const bar = first?.closest<HTMLElement>(".toolbar");
    if (first && bar && bar !== first && bar.scrollHeight > bar.clientHeight) first.scrollIntoView({ block: "nearest" });
    const target = unionBox(seenTargets.map(boxOf));
    const ringAt = step.placing === "middle" || target === null ? null : ringBox(target, view);
    ring.hidden = ringAt === null;
    // No shade while a panel is open: the panel the user opened is not darkened (the ring stays).
    ring.dataset.plain = String(panels.length > 0);
    if (ringAt) {
      ring.style.left = `${Math.round(ringAt.left)}px`;
      ring.style.top = `${Math.round(ringAt.top)}px`;
      ring.style.width = `${Math.round(ringAt.width)}px`;
      ring.style.height = `${Math.round(ringAt.height)}px`;
    }
    const at = placeCard(view, { width: card.offsetWidth, height: card.offsetHeight }, ringAt, step, boxOf(map),
      panels.map(boxOf));
    card.style.left = `${Math.round(at.left)}px`;
    card.style.top = `${Math.round(at.top)}px`;
    card.dataset.side = at.side;
  }

  function show(at: number, from: HTMLElement | null): void {
    if (!open) {
      const active = document.activeElement;
      before = from ?? (active instanceof HTMLElement && active !== document.body && !card.contains(active) ? active : null);
    }
    open = true;
    index = clampStep(at);
    // It rises a little into place (ui/slide.ts); render() places it by its size, which the slide leaves alone.
    slidePanel(card, true, TOUR_SLIDE);
    render();
    live.textContent = "";
    // The keyboard goes to Next: Enter walks through the tour, Esc skips it.
    next.focus({ preventScroll: true });
  }

  function go(to: number, via: HTMLButtonElement): void {
    if (!open) return;
    index = clampStep(to);
    render();
    // Said to screen readers: the keyboard stays on the button that was pressed.
    live.textContent = `${countWords(index)}: ${STEPS[index]!.title}`;
    (via.disabled ? next : via).focus({ preventScroll: true });
  }

  /** Ends the tour: "done" or "skip" from its own buttons and Esc, "left" through a button that opens Settings. */
  function close(how: "done" | "skip" | "left"): void {
    if (!open) return;
    const keyboardInside = card.contains(document.activeElement);
    open = false;
    // Its buttons go once it has slid away.
    slidePanel(card, false, { ...TOUR_SLIDE, closed: () => { if (!open) extra.replaceChildren(); } });
    ring.hidden = true;
    pause();
    card.dataset.step = "";
    live.textContent = "";
    seen();
    if (how !== "left" && keyboardInside) {
      const target = before?.isConnected && !before.hidden && before.checkVisibility()
        && !(before as HTMLButtonElement).disabled ? before : null;
      // Nothing had the keyboard before (the first open): it goes to the first layer switch, Ships, so
      // that a keyboard user carries on from the top of the left toolbar rather than from nowhere.
      const ships = document.querySelector<HTMLElement>('#toolbar-left [data-layer="ships"]');
      if (target) target.focus({ preventScroll: true });
      else if (ships?.checkVisibility()) ships.focus({ preventScroll: true });
      else (document.activeElement as HTMLElement | null)?.blur();
    }
    before = null;
  }

  openImpl = (_byKeyboard, from) => show(0, from);
  escapeImpl = () => {
    if (!open || settingsOpen()) return false;
    close("skip");
    return true;
  };
  isOpenImpl = () => open;

  back.addEventListener("click", () => go(index - 1, back));
  next.addEventListener("click", () => {
    if (index >= STEPS.length - 1) close("done");
    else go(index + 1, next);
  });
  skip.addEventListener("click", () => close("skip"));
  card.addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    if (event.key === "Escape") {
      // Handled here, so that the rest of the Esc chain does not also act.
      event.preventDefault();
      event.stopPropagation();
      close("skip");
    } else if (event.key === "ArrowRight" && index < STEPS.length - 1) {
      event.preventDefault();
      go(index + 1, next);
    } else if (event.key === "ArrowLeft" && index > 0) {
      event.preventDefault();
      go(index - 1, back);
    }
  });

  // "Show the tour again" (Settings, About): Settings has closed; the keyboard goes back to the gear afterwards.
  bus.on("tour:open", ({ byKeyboard }) => show(0, byKeyboard ? gear : null));

  /** Something on the page changed: the Maps step's words again if they no longer hold, else only the places. */
  function refresh(): void {
    if (!open) return;
    // The no-map note came or went, or the Terrain look: the Maps step's words change; anything else may have moved.
    if (STEPS[index]!.id === "maps" && wordsKey() !== drawnWith) render();
    else place();
  }

  watch("state", (state) => {
    refresh();
    if (!opensByItself(state, autoOpened)) return;
    autoOpened = true;
    // Two frames: the toolbars are laid out by then.
    requestAnimationFrame(() => requestAnimationFrame(() => show(0, null)));
  });

  window.addEventListener("resize", place);
  const resized = new ResizeObserver(() => place());
  // The search box grows with its list and its help line while the search step's ring takes it in.
  for (const node of [card, map, byId("search-box")]) resized.observe(node);
  // A panel opens or closes (the card stands off it), the search opens, the Satellite, Terrain or Seabed look comes
  // or goes.
  const changed = new MutationObserver(() => refresh());
  for (const node of [...PANELS.map((selector) => document.querySelector(selector)), byId("search-box"),
    document.querySelector('#toolbar-right [data-style="satellite"]'),
    document.querySelector('#toolbar-right [data-style="terrain"]'),
    document.querySelector('#toolbar-right [data-style="seabed"]')]) {
    if (node) changed.observe(node, { attributes: true, attributeFilter: ["hidden", "data-open"] });
  }
  // The window closes or reloads while the tour is open: it was seen, all the same.
  window.addEventListener("pagehide", () => {
    if (open && bus.latest("state")?.settings.tour_seen !== true) api.saveSettingsOnLeave({ tour_seen: true });
  });
}
