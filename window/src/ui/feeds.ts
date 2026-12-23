// The Feeds button at the left end of the bottom bar, and its pop-up (docs/ARCHITECTURE.md, "The new look,
// stage R1"; DESIGN.md 9.1). The face says the one thing that matters, by a sign and words (feedslogic.ts,
// feedsFace): "All 14 feeds live", "1 feed failing: Planes", "Engine connection lost". A click opens the pop-up
// above it: the engine line (#link) and a row per feed (#sources), both kept up by ui/bottomstrip.ts.
//
// The bar gives way in DESIGN.md 9.5's order (fitBar): "Latest" first (cut with dots, then hidden under 120 px),
// then the names on the face ("3 feeds failing"); never the kept credits, never the "Test data" badge.
//
// The pop-up is light: its cross, a click outside it and Esc close it, and closing it in any way also closes
// the list of camera sources opened from it. It and the credits panel are the bottom bar's two pop-ups: one at
// a time. Opened from the keyboard, it takes the keyboard (its first row, else its cross), and gives it back to
// the button when it closes.

import { bus } from "../bus";
import { feedRows, feedsFace, LATEST_LEAST, linkOf, shortFace } from "../feedslogic";
import type { FeedsFace } from "../feedslogic";
import { closeCameraSources } from "./bottomstrip";
import { closeCredits } from "./creditspanel";
import { byId, watch } from "./kit";
import { slidePanel } from "./slide";

let openImpl: (byKeyboard?: boolean) => void = () => { /* not ready yet */ };
let closeImpl: () => boolean = () => false;
let faceNow: () => FeedsFace = () => ({ words: "", state: "connecting" });

/** Opens the Feeds pop-up. */
export function openFeeds(): void {
  openImpl();
}

/** Closes the Feeds pop-up (and the camera sources' list opened from it). True if it was open. */
export function closeFeeds(): boolean {
  return closeImpl();
}

/** For tests and the console (window.__maats.feeds): the face, whether the pop-up is open, its rows in page order. */
export const feedsProbe = {
  face: (): FeedsFace => faceNow(),
  open: (): boolean => byId("feeds-popup").dataset.open === "true",
  rows: (): string[] => [...document.querySelectorAll<HTMLElement>("#sources > li")].map((row) => row.dataset.source ?? ""),
};

export function initFeeds(): void {
  const button = byId<HTMLButtonElement>("feeds");
  const icon = byId<SVGUseElement>("feeds-icon");
  const words = byId("feeds-words");
  const said = byId("feeds-said");
  const popup = byId("feeds-popup");
  const closer = byId<HTMLButtonElement>("feeds-close");
  const sources = byId("sources");
  const strip = byId("strip-bottom");
  const latest = byId("news");
  let open = false;
  let face: FeedsFace = { words: words.textContent ?? "", state: "connecting" };
  faceNow = () => face;

  function render(): void {
    const state = bus.latest("state");
    const up = bus.latest("net:link")?.up ?? null;
    // Before the engine's first word on its feeds there is nothing to count: still connecting (unless lost).
    const link = state ? linkOf(up) : up === false ? "lost" : "waiting";
    const next = feedsFace(state ? feedRows(state.sources) : [], link);
    if (next.words === face.words && next.state === face.state) return;
    face = next;
    button.dataset.state = next.state;
    icon.setAttribute("href", `#i-state-${next.state}`);
    // Said to a screen reader when the words change (like the update line's #update-said); always in full.
    said.textContent = next.words;
    fitBar();
  }

  /**
   * The bar's room, measured with everything back in: "Latest" hides when it would get under 120 px
   * (`data-squeezed`), and when the bar still overflows the face drops its names. Nothing is written while the
   * answer is the same.
   */
  function fitBar(): void {
    if (words.textContent !== face.words) words.textContent = face.words;
    const wasSqueezed = latest.dataset.squeezed === "true";
    if (wasSqueezed) delete latest.dataset.squeezed;
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 13;
    const squeezed = !latest.hidden && latest.getBoundingClientRect().width < LATEST_LEAST * rem / 13;
    if (squeezed) latest.dataset.squeezed = "true";
    if (strip.scrollWidth > strip.clientWidth + 1) {
      const short = shortFace(face);
      if (words.textContent !== short) words.textContent = short;
    }
  }

  function apply(next: boolean, byKeyboard = false): void {
    if (next === open) return;
    open = next;
    popup.dataset.open = String(open);
    button.setAttribute("aria-expanded", String(open));
    if (open) {
      // The bottom bar's pop-ups: one at a time.
      closeCredits();
      slidePanel(popup, true, { side: "bottom", clip: true });
      if (byKeyboard) {
        const first = sources.querySelector<HTMLElement>(":scope > li[tabindex]");
        (first ?? closer).focus({ preventScroll: true });
      }
      return;
    }
    // Whatever was opened from it closes with it.
    closeCameraSources();
    const inside = popup.contains(document.activeElement);
    slidePanel(popup, false, { side: "bottom", clip: true });
    if (inside) button.focus({ preventScroll: true });
  }

  openImpl = (byKeyboard = false) => apply(true, byKeyboard);
  closeImpl = () => {
    if (!open) return false;
    apply(false);
    return true;
  };

  button.addEventListener("click", (event) => {
    // Enter or Space (a click with no pointer: detail 0) puts the keyboard inside.
    const byKeyboard = event.detail === 0;
    // A click with the mouse leaves no focus box behind on the button.
    if (!byKeyboard && !button.matches(":focus-visible")) button.blur();
    apply(!open, byKeyboard);
  });
  closer.addEventListener("click", () => apply(false));
  // A click outside it (and outside the camera sources' list opened from it) closes it.
  document.addEventListener("mousedown", (event) => {
    if (!open || !(event.target instanceof Element)) return;
    if (event.target.closest("#feeds, #feeds-popup, #camera-sources")) return;
    apply(false);
  });
  // The credits panel opening closes it (one pop-up of the bottom bar at a time).
  bus.on("credits:open", ({ open: credits }) => {
    if (credits) apply(false);
  });

  watch("state", render);
  watch("net:link", render);
  render();
  // Measured again when the window, "Latest" or what stands beside it changes size.
  const sizes = new ResizeObserver(() => fitBar());
  for (const node of [strip, latest, byId("credits-kept"), byId("credits"), byId("space-button")]) sizes.observe(node);
  new MutationObserver(() => fitBar()).observe(latest, { attributes: true, attributeFilter: ["hidden"] });
}
