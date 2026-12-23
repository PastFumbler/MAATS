// The right-click menu (docs/ARCHITECTURE.md, "The new look, stage R1"; DESIGN.md 7.1 to 7.3): a short list of
// what can be done with what was right-clicked on the map (src/menupick.ts picks it, exactly as a left click
// would, and asks with "menu:open"), or with the place on the place bar (its More). The entries come from
// menulogic.ts; ui/commands.ts runs them.
//
// - A title line that names the thing, with a cross; then at most nine entries, 32 px high; no keys printed. An
//   entry that cannot run now says why in its words and is marked aria-disabled.
// - It opens at the pointer (above the More button), kept inside the window. Opening it hides the hover card and
//   closes an open ring menu of a group (the menu is on top now).
// - The keyboard goes into it: the arrows, Home and End move, Enter and Space run, Tab stays inside it, Esc closes
//   it (ui/shortcuts.ts, before any ring menu) and gives the keyboard back to where it was.
// - A pick, its cross, a mousedown outside it, the wheel, a hand move of the map (menupick.ts), the window losing
//   the focus, or a new size close it.
// - The browser's own menu never shows, except in a text box (Cut, Copy, Paste).

import { bus } from "../bus";
import type { Events } from "../bus";
import { menuRows, menuTitle } from "../menulogic";
import type { MenuEntry, MenuInput, MenuRow } from "../menulogic";
import { areaButtonShown } from "../newslogic";
import { closeCameraRing } from "./camgroups";
import { runCommand } from "./commands";
import type { MenuContext } from "./commands";
import { destinationShown } from "./details";
import { byId, el } from "./kit";
import { closeMarkerRing } from "./markergroups";
import { barPlace } from "./placebar";

/** What the menu shows now: for tests and the console (window.__maats.contextMenu). */
export interface ContextMenuNow {
  open: boolean;
  title: string;
  entries: { command: string; words: string; disabled: boolean }[];
  /** Where it stands on the page; whether the keyboard is in it. */
  left: number; top: number; width: number; height: number;
  focusInside: boolean;
}

let opens = 0;
let openImpl: (x: number, y: number, rows: MenuRow[], title: string, on: MenuContext, upward?: boolean) => void =
  () => { /* the page is not ready yet */ };
let closeImpl: () => boolean = () => false;
let probeNow: () => ContextMenuNow = () => ({ open: false, title: "", entries: [], left: 0, top: 0, width: 0, height: 0, focusInside: false });

export const contextMenuProbe = {
  /** How many times a menu has opened since the page loaded (one press, one menu). */
  opens: (): number => opens,
  now: (): ContextMenuNow => probeNow(),
};

/** Opens the menu at (x, y) on the page (`upward`: its bottom there) with these rows, for what `on` says. */
export function openMenuAt(x: number, y: number, rows: MenuRow[], title: string, on: MenuContext, upward = false): void {
  openImpl(x, y, rows, title, on, upward);
}

/** Closes the menu, the keyboard back where it was (Esc). True if it was open. */
export function closeContextMenu(): boolean {
  return closeImpl();
}

/** What the rows depend on beside what was picked, as the bus and the page say now. */
function inputOf(on: MenuContext, found?: string): MenuInput {
  const tracked = bus.latest("fleet:select")?.id ?? null;
  const state = bus.latest("state");
  const panel = document.getElementById("details");
  const panelShown = panel !== null && !panel.hidden;
  const detailsInFront = document.getElementById("tab-details")?.getAttribute("aria-selected") !== "false";
  const id = on.what.kind === "fleet" ? on.what.id : null;
  return {
    what: on.what, at: on.at, country: on.country, lists: on.lists, ...(found !== undefined ? { found } : {}),
    tracked, following: bus.latest("fleet:camera") == null,
    cardOnTop: panelShown && (panel.dataset.form !== "object" || !detailsInFront),
    starred: id !== null && (bus.latest("favourites")?.starred.includes(id) ?? false),
    destination: id !== null && id === tracked && destinationShown(),
    newsOn: state?.layers.news === true,
    newsFar: !areaButtonShown(true, bus.latest("view")?.zoom ?? 0),
    outlinesOn: state?.settings.countries === true,
    turned: bus.latest("map:turned") ?? false,
  };
}

/** Called once by ui/index.ts. */
export function initContextMenu(): void {
  const menu = byId("context-menu");
  const titleLine = byId("context-menu-title");
  const items = byId("context-menu-items");
  const cross = byId<HTMLButtonElement>("context-menu-close");
  const more = byId<HTMLButtonElement>("place-bar-more");
  /** Where the keyboard was before the menu took it. */
  let before: HTMLElement | null = null;
  let fromMore = false;

  const entries = (): HTMLButtonElement[] => [...items.querySelectorAll<HTMLButtonElement>(".menu-item")];
  const shows = (): boolean => !menu.hidden;

  /**
   * The menu away; the keyboard back where it was when it was in the menu. `tell`: the map side forgets its pick
   * (not when a new menu takes this one's place: its pick is the new one).
   */
  const close = (tell = true): boolean => {
    if (!shows()) return false;
    const hadFocus = menu.contains(document.activeElement);
    menu.hidden = true;
    items.replaceChildren();
    if (fromMore) more.setAttribute("aria-expanded", "false");
    fromMore = false;
    if (hadFocus) {
      const back = before && before.isConnected && before.checkVisibility() ? before
        : document.querySelector<HTMLElement>("#map canvas.maplibregl-canvas");
      back?.focus({ preventScroll: true });
    }
    before = null;
    if (tell && bus.latest("menu:open")) bus.emit("menu:open", null);
    return true;
  };
  closeImpl = () => close();

  const pick = (entry: MenuEntry, now: MenuContext): void => {
    if (entry.disabled) return;
    // The map side forgets its pick only once "Open its card" has asked it to act on it.
    close(false);
    runCommand(entry.command, now);
    if (bus.latest("menu:open")) bus.emit("menu:open", null);
  };

  /** Stands the menu at (x, y), turned back where it would leave the window. */
  const place = (x: number, y: number, upward: boolean): void => {
    const edge = 4;
    const { width, height } = menu.getBoundingClientRect();
    let left = x + width > innerWidth - edge ? x - width : x;
    let top = upward ? y - height : y + height > innerHeight - edge ? y - height : y;
    left = Math.max(edge, Math.min(left, innerWidth - edge - width));
    top = Math.max(edge, Math.min(top, innerHeight - edge - height));
    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;
  };

  openImpl = (x, y, rows, title, context, upward = false) => {
    if (shows()) close(false);
    if (rows.length === 0) return;
    // The menu is on top now: the hover card goes, and a ring menu of a group closes.
    byId("hover-card").hidden = true;
    closeCameraRing();
    closeMarkerRing();
    const active = document.activeElement;
    before = active instanceof HTMLElement && active !== document.body ? active : null;
    titleLine.textContent = title;
    items.replaceChildren(...rows.map((row) => {
      if (row === "line") {
        const line = el("div", "menu-line");
        line.setAttribute("role", "separator");
        return line;
      }
      const button = el("button", "menu-item", row.words);
      button.type = "button";
      button.setAttribute("role", "menuitem");
      button.dataset.command = row.command;
      if (row.disabled) button.setAttribute("aria-disabled", "true");
      button.addEventListener("click", () => pick(row, context));
      return button;
    }));
    menu.hidden = false;
    place(x, y, upward);
    opens++;
    (entries().find((entry) => entry.getAttribute("aria-disabled") !== "true") ?? cross).focus({ preventScroll: true });
  };

  // What the map side picked: the rows for it, or none (then no menu).
  bus.on("menu:open", (open: Events["menu:open"]) => {
    if (open === null) {
      close();
      return;
    }
    const context: MenuContext = { what: open.what, at: open.at, country: open.country, lists: open.lists, token: open.token };
    const input = inputOf(context);
    const rows = menuRows(input);
    if (rows.length === 0) {
      bus.emit("menu:open", null);
      return;
    }
    openImpl(open.x, open.y, rows, menuTitle(input), context);
  });

  // The place bar's More: the menu of the place on the bar, above the button.
  more.addEventListener("click", () => {
    if (fromMore && shows()) {
      close();
      return;
    }
    const place = barPlace();
    if (!place) return;
    const context: MenuContext = {
      what: { kind: "ground" }, at: { lat: place.lat, lon: place.lon }, country: place.country,
      lists: bus.latest("place:picked")?.lists ?? true, token: null,
    };
    const input = inputOf(context, place.found ? place.name : undefined);
    const box = more.getBoundingClientRect();
    openImpl(box.left, box.top - 4, menuRows(input), menuTitle(input), context, true);
    fromMore = shows();
    if (fromMore) more.setAttribute("aria-expanded", "true");
  });
  more.setAttribute("aria-expanded", "false");

  cross.addEventListener("click", () => { close(); });

  // The keyboard inside the menu: the arrows, Home and End move; Tab stays inside (the title's cross is one stop).
  menu.addEventListener("keydown", (event) => {
    const stops = [...entries(), cross];
    const at = stops.indexOf(document.activeElement as HTMLButtonElement);
    let next = -1;
    if (event.key === "ArrowDown" || (event.key === "Tab" && !event.shiftKey)) next = at + 1;
    else if (event.key === "ArrowUp" || (event.key === "Tab" && event.shiftKey)) next = at - 1;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = stops.length - 1;
    else return;
    event.preventDefault();
    stops[(next + stops.length) % stops.length]?.focus();
  });

  // A mousedown outside it, the wheel, the window losing the focus or a new size close it.
  document.addEventListener("mousedown", (event) => {
    if (shows() && event.target instanceof Node && !menu.contains(event.target) && !more.contains(event.target)) close();
  }, { capture: true });
  window.addEventListener("wheel", (event) => {
    if (shows() && !(event.target instanceof Node && menu.contains(event.target))) close();
  }, { capture: true, passive: true });
  window.addEventListener("blur", () => close());
  window.addEventListener("resize", () => close());

  // The browser's own menu never shows, except in a text box.
  document.addEventListener("contextmenu", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest("input, textarea, [contenteditable]:not([contenteditable=\"false\"])")) return;
    event.preventDefault();
  });

  probeNow = () => {
    const box = menu.getBoundingClientRect();
    return {
      open: shows(), title: titleLine.textContent ?? "",
      entries: entries().map((entry) => ({
        command: entry.dataset.command ?? "", words: entry.textContent ?? "", disabled: entry.getAttribute("aria-disabled") === "true",
      })),
      left: box.left, top: box.top, width: box.width, height: box.height, focusInside: menu.contains(document.activeElement),
    };
  };
}
