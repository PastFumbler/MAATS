// Tooltips for anything carrying data-tip (and optionally data-keys, a keyboard
// shortcut). Shown beside the control, on the side its container names with
// data-tip-side, after a short pause on hover and at once on keyboard focus.
// While a live stream plays, a tooltip never lies on its player: it goes to
// the other side, or below or above, and where none keeps it off the player
// it is not shown (the words are the control's description all the same).

import { byId, el } from "./kit";
import { clearOfPlayer } from "./playerguard";

const HOVER_DELAY_MS = 350;
const GAP = 8;

/** Gives an element a tooltip; screen readers get the same words as its description. */
export function setTip(target: HTMLElement, text: string): void {
  target.dataset.tip = text;
  target.setAttribute("aria-description", text);
}

let hideNow: () => void = () => {};
let retipNow: (target: HTMLElement) => void = () => {};

/** Takes away the tooltip on show, if any (a control that has just done its work). */
export function hideTooltip(): void {
  hideNow();
}

/** The tooltip on show is this element's: its new words are shown at once (a download's progress). */
export function retip(target: HTMLElement): void {
  retipNow(target);
}

export function initTooltips(): void {
  const tip = byId("tooltip");
  let timer = 0;
  /** Whose tooltip is on show. */
  let shownFor: HTMLElement | null = null;

  for (const target of document.querySelectorAll<HTMLElement>("[data-tip]")) {
    setTip(target, target.dataset.tip ?? "");
  }

  function show(target: HTMLElement): void {
    // Inside an element marked data-tip-quiet, no tooltip shows (a destination already on the map).
    if (target.closest("[data-tip-quiet]")) return;
    tip.replaceChildren(el("span", "", target.dataset.tip));
    if (target.dataset.keys) tip.append(el("kbd", "", target.dataset.keys));
    tip.hidden = false;
    shownFor = target;

    const box = target.getBoundingClientRect();
    const side = target.closest<HTMLElement>("[data-tip-side]")?.dataset.tipSide ?? "down";
    let left = box.left + box.width / 2 - tip.offsetWidth / 2;
    let top = box.top + box.height / 2 - tip.offsetHeight / 2;
    if (side === "right") left = box.right + GAP;
    if (side === "left") left = box.left - GAP - tip.offsetWidth;
    if (side === "down") top = box.bottom + GAP;
    if (side === "up") top = box.top - GAP - tip.offsetHeight;
    // Kept off a playing stream's player: the other side, then below, then above.
    const width = tip.offsetWidth, height = tip.offsetHeight;
    const middleX = box.left + box.width / 2 - width / 2;
    const places = [
      { left, top },
      side === "right" ? { left: box.left - GAP - width, top } : side === "left" ? { left: box.right + GAP, top }
        : side === "down" ? { left, top: box.top - GAP - height } : { left, top: box.bottom + GAP },
      { left: middleX, top: box.bottom + GAP },
      { left: middleX, top: box.top - GAP - height },
    ].map((at) => ({
      left: Math.max(GAP, Math.min(at.left, window.innerWidth - width - GAP)),
      top: Math.max(GAP, Math.min(at.top, window.innerHeight - height - GAP)),
    }));
    const at = clearOfPlayer(places, width, height);
    if (!at) {
      hide();
      return;
    }
    tip.style.transform = `translate(${Math.round(at.left)}px, ${Math.round(at.top)}px)`;
  }

  function hide(): void {
    clearTimeout(timer);
    tip.hidden = true;
    shownFor = null;
  }
  hideNow = hide;
  retipNow = (target) => {
    if (shownFor === target && !tip.hidden && target.isConnected) show(target);
  };

  const tipTarget = (event: Event): HTMLElement | null =>
    event.target instanceof Element ? event.target.closest<HTMLElement>("[data-tip]") : null;

  document.addEventListener("mouseover", (event) => {
    const target = tipTarget(event);
    hide();
    if (target) timer = window.setTimeout(() => show(target), HOVER_DELAY_MS);
  });
  document.addEventListener("focusin", (event) => {
    const target = tipTarget(event);
    if (target?.matches(":focus-visible")) show(target);
  });
  document.addEventListener("focusout", hide);
  document.addEventListener("mousedown", hide);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") hide();
  });
  document.documentElement.addEventListener("mouseleave", hide);
}
