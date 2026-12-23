// The credits panel: every credit for what is on at this moment, in full, with
// links, grouped by layer. Opened from "Credits" in the bottom strip (and from
// the ribbon's "Sources" line). See docs/ARCHITECTURE.md, "The credits panel";
// what it lists is worked out in creditlogic.ts.
//
// The credits whose terms ask to be in sight beside the data stay in the
// strip (bottomstrip.ts, #credits-kept); this panel is where all of them can
// be read without anything scrolling out of sight.
//
// It disturbs nothing: it never selects, tracks, follows or lets go of
// anything, never changes the docked panel and never moves the map. It is
// built only while it is open. Every word is put in as plain text; a web
// address standing inside a credit's words becomes a link to that address.
//
// The camera sources that are in use but have nothing on the map can be two
// dozen. They are folded behind one line ("Other sources in use (23)") that a
// click opens, so that Weather, Photos, News and Markets are not screens away.

import { api } from "../api";
import { bus } from "../bus";
import { creditGroups, creditsKey, isCreditGroup, wordsAndLinks } from "../creditlogic";
import type { CreditGroup, CreditGroupName, CreditLine } from "../creditlogic";
import { closeFeeds } from "./feeds";
import { byId, el, watch } from "./kit";
import { slidePanel } from "./slide";

let close: () => boolean = () => false;

/** Closes the credits panel if it is open. True if it was. */
export function closeCredits(): boolean {
  return close();
}

/** A link that opens outside the window: target=_blank is handed to the PC's own browser. */
function outside(words: string, address: string): HTMLAnchorElement {
  const link = el("a", "", words);
  link.href = address;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  return link;
}

function lineOf(row: CreditLine): HTMLLIElement {
  const item = el("li", "credit-line");
  item.dataset.source = row.source;
  if (row.inView) item.dataset.inview = "true";
  const words = el("span", "credit-words");
  for (const part of wordsAndLinks(row.words)) words.append(part.link ? outside(part.text, part.link) : part.text);
  item.append(words);
  if (row.licence) {
    const licence = el("span", "credit-licence", "Licence: ");
    licence.append(row.licenceLink ? outside(row.licence, row.licenceLink) : row.licence);
    item.append(licence);
  }
  if (row.link) {
    const link = outside(row.linkWords || row.link, row.link);
    link.className = "credit-link";
    if (row.photoOf) {
      // A photo's page keeps its own way: the ENGINE is asked to open the page
      // it holds for that photo; only the object's id is sent (as ui/photo.ts does).
      const id = row.photoOf, page = row.link;
      link.rel = "noopener";
      link.addEventListener("click", (event) => {
        event.preventDefault();
        api.openPhoto(id).catch(() => void window.open(page, "_blank", "noopener"));
      });
    }
    if (row.countryOf) {
      // A country's article too: the ENGINE opens the article it read the card's words from. If it refuses,
      // the window opens the link itself, as for a photo.
      const key = row.countryOf, page = row.link;
      link.rel = "noopener";
      link.addEventListener("click", (event) => {
        event.preventDefault();
        api.openCountry(`wikipedia:${key}`).catch(() => void window.open(page, "_blank", "noopener"));
      });
    }
    item.append(link);
  }
  return item;
}

function sectionOf(group: CreditGroup, unfolded: boolean): HTMLElement {
  const section = el("section", "credits-group");
  section.dataset.group = group.name;
  const list = el("ul");
  /** The lines after a folded heading stay out of sight until it is opened. */
  let folded = false;
  for (const row of group.rows) {
    if (!("head" in row)) {
      const line = lineOf(row);
      line.hidden = folded;
      list.append(line);
      continue;
    }
    folded = row.fold !== undefined && !unfolded;
    if (row.fold === undefined) {
      list.append(el("li", "credit-head", row.head));
      continue;
    }
    const head = el("li", "credit-head");
    const fold = el("button", "credit-fold", row.head);
    fold.type = "button";
    fold.dataset.fold = group.name;
    fold.setAttribute("aria-expanded", String(unfolded));
    fold.append(el("span", "", `(${row.fold})`));
    head.append(fold);
    list.append(head);
  }
  section.append(el("h3", "", group.heading), list);
  return section;
}

export function initCreditsPanel(): void {
  const panel = byId("credits-panel");
  const list = byId("credits-list");
  const button = byId<HTMLButtonElement>("credits-button");
  const closer = byId<HTMLButtonElement>("credits-close");
  const map = byId("map");
  let open = false;
  /** What the list was last built from: it is built again only when this changes. */
  let shown = "";
  /** Who asked for the panel: the keyboard goes back there when it closes. */
  let opener: HTMLElement | null = null;
  /** It was asked for with the keyboard (not with a click). */
  let byKeyboard = false;
  /** The folded lists the reader has opened; folded again when the panel closes. */
  let unfolded = false;

  function build(): void {
    const state = bus.latest("state");
    if (!open || !state) return;
    const groups = creditGroups({
      state,
      camerasInView: state.layers.cameras ? bus.latest("cameras:shown")?.sources ?? [] : [],
      photo: bus.latest("photo:shown") ?? null,
      country: bus.latest("country:credit") ?? null,
      look: bus.latest("map:look")?.style,
      heights: bus.latest("map:look")?.heights,
      served: bus.latest("map:look")?.served,
      plates: Boolean(bus.latest("plates:shown")?.on && bus.latest("plates:shown")?.installed),
      // The globe's stars are credited while the ball is drawn ("Sky and spin").
      globe: map.dataset.projection === "globe",
    });
    const key = `${unfolded}${creditsKey(groups)}`;
    if (key === shown) return;
    shown = key;
    // Built again in place: what the reader was looking at stays where it was.
    const at = list.scrollTop;
    const focusedHref = list.contains(document.activeElement)
      ? (document.activeElement as HTMLElement).getAttribute("href") : null;
    const foldFocused = list.contains(document.activeElement)
      ? (document.activeElement as HTMLElement).dataset.fold : undefined;
    list.replaceChildren(...groups.map((group) => sectionOf(group, unfolded)));
    list.scrollTop = at;
    if (foldFocused) list.querySelector<HTMLElement>(`button[data-fold="${CSS.escape(foldFocused)}"]`)?.focus({ preventScroll: true });
    if (focusedHref) {
      [...list.querySelectorAll<HTMLAnchorElement>("a")].find((link) => link.getAttribute("href") === focusedHref)
        ?.focus({ preventScroll: true });
    }
  }

  /** Over the right end of the map, standing on the strip. */
  function place(): void {
    if (!open) return;
    const box = map.getBoundingClientRect();
    panel.style.right = `${Math.max(0, Math.round(window.innerWidth - box.right))}px`;
    panel.style.maxWidth = `${Math.round(Math.max(box.width, 240))}px`;
  }

  function scrollTo(group: CreditGroupName): void {
    const section = list.querySelector<HTMLElement>(`section[data-group="${group}"]`);
    if (section) list.scrollTop = section.offsetTop;
  }

  function apply(next: boolean, group?: CreditGroupName): void {
    if (next !== open) {
      open = next;
      // It rises from the strip it stands on, and sinks back into it (ui/slide.ts); what it held is let go
      // once it has gone.
      slidePanel(panel, open, { side: "bottom", clip: true, closed: () => { if (!open) list.replaceChildren(); } });
      panel.dataset.open = String(open);
      button.setAttribute("aria-expanded", String(open));
      if (open) {
        // One pop-up on the bottom bar at a time, whether the mouse or the keyboard opened this one.
        closeFeeds();
        const active = document.activeElement;
        opener = active instanceof HTMLElement && active !== document.body ? active : button;
        shown = "";
        list.scrollTop = 0;
        place();
        build();
        // The keyboard goes into the panel only when it was the keyboard that asked.
        byKeyboard = opener.matches(":focus-visible");
        if (byKeyboard) closer.focus();
      } else {
        // While it is closed nothing is kept built (its list goes once it has slid away: above).
        shown = "";
        unfolded = false;
        // The keyboard goes back to where the panel was asked for, unless it has already gone elsewhere.
        // Only the keyboard: after a click nothing is given the focus, so that closing the panel
        // never leaves the ribbon's ticker waiting for a keyboard that is not there.
        const active = document.activeElement;
        const inPanel = active !== null && panel.contains(active);
        if (byKeyboard || (inPanel && active.matches(":focus-visible"))) {
          if (active === document.body || active === null || inPanel) {
            (opener?.isConnected && !opener.hidden ? opener : button).focus();
          }
        } else if (inPanel && active instanceof HTMLElement) {
          active.blur();
        }
        opener = null;
        byKeyboard = false;
      }
    }
    if (open && group) scrollTo(group);
  }

  close = () => {
    if (!open) return false;
    bus.emit("credits:open", { open: false });
    return true;
  };

  // The panel obeys the event, whoever sent it; its own ways of closing send it too.
  bus.on("credits:open", ({ open: next, group }) => apply(next === true, isCreditGroup(group) ? group : undefined));
  button.addEventListener("click", (event) => {
    // A click with the mouse leaves no focus on the button: the next key pressed
    // (a shortcut, say) would otherwise light a focus box on it for nobody.
    if (event.detail > 0 && !button.matches(":focus-visible")) button.blur();
    bus.emit("credits:open", { open: !open });
  });
  closer.addEventListener("click", () => bus.emit("credits:open", { open: false }));
  // "Other sources in use (23)": a click opens the list under it, another folds it again.
  list.addEventListener("click", (event) => {
    const fold = event.target instanceof Element ? event.target.closest<HTMLElement>("button.credit-fold") : null;
    if (!fold) return;
    unfolded = !unfolded;
    // (A click with the mouse leaves no focus box behind on the line.)
    if ((event as MouseEvent).detail > 0 && !fold.matches(":focus-visible")) fold.blur();
    build();
  });
  // A click outside it puts it away. (The two buttons that open it speak for themselves.)
  document.addEventListener("mousedown", (event) => {
    if (!open || !(event.target instanceof Element)) return;
    if (panel.contains(event.target) || event.target.closest("#credits-button, #markets-sources")) return;
    bus.emit("credits:open", { open: false });
  });

  // While it is open it follows what is on show; while it is closed nothing is built.
  watch("state", build);
  bus.on("cameras:shown", build);
  bus.on("news", build);
  bus.on("markets", build);
  bus.on("photo:shown", build);
  bus.on("country:credit", build);
  bus.on("map:look", build);
  bus.on("plates:shown", build);
  window.addEventListener("resize", place);
  new ResizeObserver(place).observe(map);
}
