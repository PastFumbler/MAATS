// The ribbon of market figures: one line directly above the bottom strip,
// only while the Markets layer is on. Oil and fuel prices, then the US dollar.
// See docs/ARCHITECTURE.md, "Markets"; the rules that need no page are in
// marketlogic.ts.
//
// No figure here is live, and none is shown as if it were: each carries the
// day it is for, at every width. Everything is put in as plain text.
//
// When the figures do not fit, the list moves slowly to the left as a ticker.
// That is ONE CSS animation of the list's transform (styles.css, "ticker"):
// the browser runs it off the page's own thread, so no script runs per frame
// and nothing is laid out again. This file only decides whether it runs, how
// far a round is and how long it takes, and it decides that again only when
// the figures or the ribbon's width change.
//
// For someone who asked their PC for less motion the list stands still. What
// does not fit is then out of sight, so two small arrow buttons at the ends of
// the list say that there is more and bring it: they are shown only in that
// case, and each is greyed out at its end of the list.
//
// The keyboard's place. Only the keyboard is ever "in" the ribbon: a figure
// clicked with the mouse is not left holding the focus, and when the list is
// built again (new figures, another width, midnight) a focus that is given
// back to the same figure is not taken for the keyboard arriving. Otherwise a
// card would come up by itself and the ticker would stand still for nobody.
//
// A pinned card has a Chart button beside its source line; it opens the chart
// of the figure's past (marketchart.ts) through the bus ("market:chart"). Tab
// from a pinned figure goes into its card (the link, then the button) and on
// to the next figure; a press inside the chart is not "elsewhere" for the card.

import { bus } from "../bus";
import {
  ARROWS, cardWords, changeText, dateShort, directionOf, emptyWords, numberText, sourcesLine, spoken, tickerPushed, tickerRuns,
  tickerSeconds, tickerShiftFor, todayOf, unitShown,
} from "../marketlogic";
import type { Figure } from "../protocol";
import { byId, el, watch } from "./kit";
import { clearOfPlayer, playerBox } from "./playerguard";

let unpin: () => boolean = () => false;
let held: () => Figure[] = () => [];
let running: () => boolean = () => false;

/** Puts a pinned card away. True if one was pinned. */
export function closeMarketCard(): boolean {
  return unpin();
}

/** For tests and the console: the figures held, and whether the ticker is moving right now. */
export const marketsProbe = {
  figures: (): Figure[] => held(),
  moving: (): boolean => running(),
};

export function initRibbon(): void {
  const ribbon = byId("markets");
  const view = byId("markets-view");
  const track = byId("markets-track");
  const empty = byId("markets-empty");
  const sourcesButton = byId<HTMLButtonElement>("markets-sources");
  const stepBack = byId<HTMLButtonElement>("markets-back");
  const stepOn = byId<HTMLButtonElement>("markets-on");
  const card = byId("market-card");
  const cardName = byId("market-card-name");
  const cardValue = byId("market-card-value");
  const cardDate = byId("market-card-date");
  const cardPrevious = byId("market-card-previous");
  const cardNote = byId("market-card-note");
  const cardCredit = byId("market-card-credit");
  const cardChart = byId<HTMLButtonElement>("market-card-chart");
  const lessMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

  let figures: Figure[] = [];
  /** What the list was last built from: it is built again only when this changes. */
  let builtFrom = "";
  /** The ticker is the way the figures are shown (they do not fit); it may still be paused. */
  let ticker = false;
  let pointerIn = false;
  let keyboardIn = false;
  /** The figure whose card is pinned, and the one only pointed at or reached with the keyboard. */
  let pinned: string | null = null;
  let pointed: string | null = null;
  /** The button the card stands over (the list's own, or its copy when that is the one under the pointer). */
  let anchor: HTMLElement | null = null;
  /** build() is giving the focus back to the figure that had it: that is not the keyboard arriving. */
  let restoring = false;

  held = () => figures;
  running = () => ribbon.dataset.moving === "true";

  const isOn = (): boolean => bus.latest("state")?.layers.markets === true;
  const figureOf = (id: string | null): Figure | undefined => figures.find((figure) => figure.id === id);
  const buttonOf = (target: EventTarget | null): HTMLElement | null =>
    (target instanceof Element ? target.closest<HTMLElement>("button.market") : null);
  const ownButtons = (): HTMLElement[] =>
    [...track.querySelectorAll<HTMLElement>("li:not([data-copy]) > button.market")];

  // ---------------------------------------------------------------- the list

  function figureButton(figure: Figure, today: string, copy: boolean): HTMLLIElement {
    const item = el("li");
    const button = el("button", "market");
    button.type = "button";
    const direction = directionOf(figure);
    button.dataset.figure = figure.id;
    button.dataset.group = figure.group;
    button.dataset.dir = direction;
    button.dataset.age = figure.age;
    button.setAttribute("aria-label", spoken(figure, today));
    button.setAttribute("aria-pressed", String(pinned === figure.id));
    const unit = el("span", "market-unit", figure.unit);
    unit.hidden = !unitShown(figure);
    const change = el("span", "market-change");
    if (direction !== "none") change.append(el("span", "market-arrow", ARROWS[direction]), changeText(figure));
    button.append(
      el("span", "market-name", figure.short),
      el("span", "market-value", numberText(figure.value, figure.decimals)),
      unit, change,
      el("time", "market-date", dateShort(figure.date, today)),
    );
    button.querySelector("time")!.dateTime = figure.date;
    if (copy) {
      // The second round of the loop: the same figures again, for the eye only.
      item.dataset.copy = "true";
      item.setAttribute("aria-hidden", "true");
      button.tabIndex = -1;
    }
    item.append(button);
    return item;
  }

  function round(copy: boolean, today: string, wraps: boolean): HTMLLIElement[] {
    return figures.map((figure, index) => {
      const item = figureButton(figure, today, copy);
      const before = index ? figures[index - 1] : wraps ? figures[figures.length - 1] : undefined;
      // A small gap where one group ends and the other begins.
      if (before && before.group !== figure.group) item.dataset.gap = "true";
      return item;
    });
  }

  /** Builds the list, and decides whether it stands still or runs as a ticker. */
  function build(): void {
    const today = todayOf(Date.now());
    const reduced = lessMotion.matches;
    const focusedId = track.contains(document.activeElement)
      ? (document.activeElement as HTMLElement).dataset.figure : undefined;
    // Taking the focused figure out of the page ends the keyboard's stay; it is given back below.
    const keyboardWas = keyboardIn, pointedWas = pointed;
    // First as it stands still, to see how wide the figures are together.
    track.replaceChildren(...round(false, today, false));
    const last = track.lastElementChild as HTMLElement | null;
    const width = last ? last.offsetLeft + last.offsetWidth : 0;
    ticker = figures.length > 0 && tickerRuns(width, view.clientWidth, reduced);
    if (ticker) {
      track.replaceChildren(...round(false, today, true), ...round(true, today, true));
      const first = track.firstElementChild as HTMLElement;
      const second = track.children[figures.length] as HTMLElement;
      // One round: from a figure to its copy, to the fraction of a pixel, so that the loop has no seam.
      const shift = second.getBoundingClientRect().left - first.getBoundingClientRect().left;
      track.style.setProperty("--ticker-shift", `${-shift}px`);
      track.style.setProperty("--ticker-time", `${tickerSeconds(shift).toFixed(2)}s`);
      track.dataset.round = String(shift);
    } else {
      track.style.removeProperty("--ticker-shift");
      track.style.removeProperty("--ticker-time");
      delete track.dataset.round;
    }
    ribbon.dataset.ticker = String(ticker);
    if (focusedId) {
      restoring = true;
      try {
        track.querySelector<HTMLElement>(`li:not([data-copy]) > button[data-figure="${CSS.escape(focusedId)}"]`)
          ?.focus({ preventScroll: ticker });
      } finally {
        restoring = false;
      }
      // The keyboard is where it was before the list was built again, and no more than that:
      // a figure that held the focus without the keyboard (after a click) gets no card from this.
      if (keyboardWas && track.contains(document.activeElement)) {
        keyboardIn = true;
        pointed = pointedWas;
      }
    }
    // The card keeps its figure, over the button that now stands for it.
    if (anchor) {
      const id = anchor.dataset.figure ?? "";
      const copy = anchor.closest("li")?.dataset.copy === "true" && ticker;
      anchor = track.querySelector<HTMLElement>(
        `li${copy ? "[data-copy]" : ":not([data-copy])"} > button[data-figure="${CSS.escape(id)}"]`);
    }
    pace();
    steps();
  }

  /** The two arrows: only while the list stands still with more figures than fit. */
  function steps(): void {
    const more = !ticker && figures.length > 0 && view.scrollWidth > view.clientWidth + 1;
    stepBack.hidden = stepOn.hidden = !more;
    ribbon.dataset.more = String(more);
    if (!more) return;
    stepBack.disabled = view.scrollLeft <= 0.5;
    stepOn.disabled = view.scrollLeft >= view.scrollWidth - view.clientWidth - 0.5;
  }

  /** One step along the standing list: to the first figure that is cut off (or wholly out of sight) on that side. */
  function step(forward: boolean): void {
    const room = view.getBoundingClientRect();
    const items = [...track.children] as HTMLElement[];
    if (forward) {
      const next = items.find((item) => item.getBoundingClientRect().right > room.right + 0.5);
      if (next) view.scrollLeft += next.getBoundingClientRect().left - room.left;
    } else {
      // Back by one ribbon's width, landing on the start of a figure.
      const from = view.scrollLeft - view.clientWidth;
      const first = items.find((item) => item.offsetLeft >= from - 0.5);
      view.scrollLeft = first ? Math.min(first.offsetLeft, view.scrollLeft) : 0;
    }
    steps();
    placeCard();
  }

  /** The ticker moves unless the pointer is over the ribbon, the keyboard is in it, or a card is pinned. */
  function pace(): void {
    ribbon.dataset.moving = String(ticker && !pointerIn && !keyboardIn && pinned === null);
  }

  function render(): void {
    const on = isOn();
    const sources = bus.latest("state")?.sources ?? [];
    const brief = bus.latest("markets");
    figures = on ? brief?.figures ?? [] : [];
    const wasHidden = ribbon.hidden;
    ribbon.hidden = !on;
    if (!on) {
      // Off: nothing is kept on the page, and a pinned card goes with the ribbon.
      if (builtFrom !== "") {
        builtFrom = "";
        track.replaceChildren();
        ticker = false;
        ribbon.dataset.ticker = "false";
        delete track.dataset.round;
      }
      steps();
      pointerIn = keyboardIn = false;
      pointed = null;
      if (pinned !== null) bus.emit("market:select", null);
      pace();
      showCard();
      return;
    }
    const words = sourcesLine(sources, figures);
    if (sourcesButton.textContent !== words) sourcesButton.textContent = words;
    sourcesButton.hidden = words === "";
    const none = figures.length === 0;
    empty.hidden = !none;
    track.hidden = none;
    if (none) empty.textContent = emptyWords(brief?.rev ?? 0, sources);
    // Built again only when the figures, the day or the room changed: a status
    // message every second must not take the pointer's figure away.
    const key = JSON.stringify([figures, todayOf(Date.now()), view.clientWidth, lessMotion.matches, sourcesButton.hidden]);
    if (key !== builtFrom || wasHidden) {
      builtFrom = key;
      build();
    }
    // A figure that is gone takes its card with it.
    if (pinned !== null && !figureOf(pinned)) bus.emit("market:select", null);
    if (pointed !== null && !figureOf(pointed)) pointed = null;
    showCard();
  }

  // ---------------------------------------------------------------- the card

  function showCard(): void {
    const id = pinned ?? pointed;
    const figure = figureOf(id);
    for (const button of track.querySelectorAll<HTMLElement>("button.market")) {
      const now = String(button.dataset.figure === pinned);
      if (button.getAttribute("aria-pressed") !== now) button.setAttribute("aria-pressed", now);
    }
    if (!figure || !isOn()) {
      card.hidden = true;
      card.dataset.pinned = "false";
      delete card.dataset.figure;
      return;
    }
    const words = cardWords(figure);
    card.dataset.figure = figure.id;
    card.dataset.age = figure.age;
    card.dataset.pinned = String(pinned === figure.id);
    cardName.textContent = words.name;
    cardValue.textContent = words.value;
    cardDate.textContent = words.date;
    cardPrevious.textContent = words.previous;
    cardNote.textContent = words.note ?? "";
    cardNote.hidden = words.note === null;
    if (cardCredit.dataset.shown !== `${words.credit}\n${words.link}`) {
      cardCredit.dataset.shown = `${words.credit}\n${words.link}`;
      if (words.link) {
        // A link that opens outside the window: target=_blank is handed to the PC's own browser.
        const link = el("a", "", words.credit);
        link.href = words.link;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        cardCredit.replaceChildren(link);
      } else {
        cardCredit.replaceChildren(words.credit);
      }
    }
    const chartLabel = `Chart of ${figure.short} over time`;
    if (cardChart.getAttribute("aria-label") !== chartLabel) cardChart.setAttribute("aria-label", chartLabel);
    cardChart.setAttribute("aria-expanded", String(bus.latest("market:chart")?.id === figure.id));
    card.hidden = false;
    placeCard();
  }

  /** The card stands on the ribbon, over its figure, wholly inside the window. */
  function placeCard(): void {
    if (card.hidden) return;
    const ribbonBox = ribbon.getBoundingClientRect();
    const viewBox = view.getBoundingClientRect();
    const own = anchor?.isConnected ? anchor
      : track.querySelector<HTMLElement>(`button[data-figure="${CSS.escape(card.dataset.figure ?? "")}"]`);
    const box = own?.getBoundingClientRect();
    // Over the part of the figure that is in sight.
    const middle = box
      ? (Math.max(box.left, viewBox.left) + Math.min(box.right, viewBox.right)) / 2 : viewBox.left + viewBox.width / 2;
    const left = Math.max(4, Math.min(middle - card.offsetWidth / 2, window.innerWidth - card.offsetWidth - 4));
    const top = Math.max(4, ribbonBox.top - card.offsetHeight);
    // Never on a live stream's player: then it stands just left of it (where even that
    // cannot be, the player stops, playerguard.ts).
    const player = playerBox();
    const places = [{ left, top }];
    if (player) places.push({ left: Math.max(4, player.left - 8 - card.offsetWidth), top });
    const at = clearOfPlayer(places, card.offsetWidth, card.offsetHeight) ?? places[0]!;
    card.style.transform = `translate(${Math.round(at.left)}px, ${Math.round(at.top)}px)`;
  }

  /** With the ticker paused for the keyboard, the figure it reached is brought into sight. */
  function bringIntoSight(button: HTMLElement): void {
    if (!ticker) {
      button.scrollIntoView({ block: "nearest", inline: "nearest" });
      return;
    }
    const roundWidth = Number(track.dataset.round ?? 0);
    const animation = track.getAnimations()[0];
    const time = Number(animation?.effect?.getComputedTiming().duration ?? 0);
    if (!animation || !roundWidth || !time) return;
    const moved = ((Number(animation.currentTime ?? 0) % time) / time) * roundWidth;
    // (The list is the place its figures are measured from: styles.css, #markets-track.)
    const item = button.parentElement as HTMLElement;
    const want = tickerShiftFor(item.offsetLeft, item.offsetWidth, moved, view.clientWidth, roundWidth);
    if (want !== moved) animation.currentTime = (want / roundWidth) * time;
  }

  // ---------------------------------------------------------------- pointer and keyboard

  ribbon.addEventListener("mouseenter", () => { pointerIn = true; pace(); });
  ribbon.addEventListener("mouseleave", () => {
    pointerIn = false;
    if (!keyboardIn) pointed = null;
    pace();
    showCard();
  });
  track.addEventListener("mouseover", (event) => {
    const button = buttonOf(event.target);
    const id = button?.dataset.figure ?? null;
    if (id === pointed && (button === anchor || pinned !== null)) return;
    pointed = id;
    if (button && pinned === null) anchor = button;
    showCard();
  });
  track.addEventListener("mouseleave", () => {
    if (keyboardIn) return;
    pointed = null;
    showCard();
  });

  ribbon.addEventListener("focusin", (event) => {
    if (restoring) return;
    const button = buttonOf(event.target);
    // Only the keyboard stops the ticker by being in the ribbon: a click leaves no such mark.
    if (!(event.target instanceof Element) || !event.target.matches(":focus-visible")) return;
    keyboardIn = true;
    pace();
    if (!button) {
      // On the "Sources" line: no figure is the keyboard's any more.
      if (!pointerIn) pointed = null;
      showCard();
      return;
    }
    bringIntoSight(button);
    pointed = button.dataset.figure ?? null;
    if (pinned === null) anchor = button;
    showCard();
  });
  ribbon.addEventListener("focusout", (event) => {
    if (event.relatedTarget instanceof Node && ribbon.contains(event.relatedTarget)) return;
    if (!keyboardIn) return;
    keyboardIn = false;
    if (!pointerIn) pointed = null;
    pace();
    showCard();
  });

  // A click (or Enter) pins the card; a click on the same figure puts it away.
  track.addEventListener("click", (event) => {
    const button = buttonOf(event.target);
    const id = button?.dataset.figure;
    if (!button || !id) return;
    // A click with the mouse leaves no focus behind (Enter and Space report no click count: theirs stays).
    if (event.detail > 0 && !keyboardIn && document.activeElement instanceof HTMLElement
      && ribbon.contains(document.activeElement)) document.activeElement.blur();
    if (pinned === id) {
      bus.emit("market:select", null);
      return;
    }
    anchor = button;
    bus.emit("market:select", { id });
  });
  // The arrow keys walk along the figures, as Tab does. While a card is pinned,
  // Tab from its figure goes into the card (its link, then its Chart button).
  track.addEventListener("keydown", (event) => {
    if (event.key === "Tab" && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey) {
      const into = cardStops()[0];
      if (pinned !== null && into && (document.activeElement as HTMLElement | null)?.dataset.figure === pinned) {
        event.preventDefault();
        into.focus();
      }
      return;
    }
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    const buttons = ownButtons();
    const at = buttons.indexOf(document.activeElement as HTMLElement);
    const next = buttons[at + (event.key === "ArrowRight" ? 1 : -1)];
    if (at < 0 || !next) return;
    event.preventDefault();
    next.focus({ preventScroll: ticker });
  });
  // The wheel pushes the figures sideways: the list itself when it stands still
  // with more figures than fit (less motion was asked for), and the ticker's
  // round while the pointer holds it, so that nobody has to wait for a figure.
  ribbon.addEventListener("wheel", (event) => {
    const by = event.deltaY || event.deltaX;
    if (!by) return;
    if (ticker) {
      const roundWidth = Number(track.dataset.round ?? 0);
      const animation = track.getAnimations()[0];
      const time = Number(animation?.effect?.getComputedTiming().duration ?? 0);
      if (!animation || !roundWidth || !time) return;
      const moved = ((Number(animation.currentTime ?? 0) % time) / time) * roundWidth;
      animation.currentTime = (tickerPushed(moved, by, roundWidth) / roundWidth) * time;
      event.preventDefault();
      // The figure under the pointer is another now: a card only pointed at goes; a pinned one follows its figure.
      if (pinned === null && pointed !== null && !keyboardIn) {
        pointed = null;
        showCard();
      } else {
        placeCard();
      }
      return;
    }
    if (view.scrollWidth <= view.clientWidth) return;
    view.scrollLeft += by;
    event.preventDefault();
    placeCard();
  }, { passive: false });
  view.addEventListener("scroll", () => {
    placeCard();
    steps();
  });
  stepBack.addEventListener("click", () => step(false));
  stepOn.addEventListener("click", () => step(true));

  // A click anywhere else puts a pinned card away. The credits are not "elsewhere":
  // opening or using them touches nothing of the ribbon's. Nor is the chart the card opened.
  document.addEventListener("mousedown", (event) => {
    if (pinned === null || !(event.target instanceof Element)) return;
    if (card.contains(event.target) || buttonOf(event.target)
      || event.target.closest("#credits-panel, #credits-button, #markets-sources, #market-chart")) return;
    bus.emit("market:select", null);
  });

  // ---------------------------------------------------------------- the card's Chart button

  /** What Tab reaches in a pinned card, in order: the credit's link (when it is one), then the Chart button. */
  function cardStops(): HTMLElement[] {
    if (card.hidden || card.dataset.pinned !== "true") return [];
    return [...card.querySelectorAll<HTMLElement>("#market-card-credit a, #market-card-chart")];
  }

  /** The keyboard back on the ribbon: the pinned figure itself, or the next figure (or "Sources") after it. */
  function leaveCard(back: boolean): HTMLElement | null {
    const buttons = ownButtons();
    const at = buttons.findIndex((button) => button.dataset.figure === pinned);
    if (at < 0) return null;
    if (back) return buttons[at]!;
    return buttons[at + 1] ?? (sourcesButton.hidden ? null : sourcesButton);
  }

  card.addEventListener("keydown", (event) => {
    if (event.key !== "Tab" || event.ctrlKey || event.altKey || event.metaKey) return;
    const stops = cardStops();
    const at = stops.indexOf(document.activeElement as HTMLElement);
    const out = event.shiftKey ? at === 0 : at === stops.length - 1;
    // With the chart open, Tab from its button goes on into the chart (it follows the card in the page).
    const intoChart = !event.shiftKey && cardChart.getAttribute("aria-expanded") === "true";
    if (at < 0 || !out || intoChart) return;
    const next = leaveCard(event.shiftKey);
    if (!next) return;
    event.preventDefault();
    next.focus({ preventScroll: ticker });
  });

  cardChart.addEventListener("click", () => {
    const id = card.dataset.figure;
    if (!id || card.dataset.pinned !== "true") return;
    // A second press closes the chart it opened.
    bus.emit("market:chart", bus.latest("market:chart")?.id === id ? null : { id });
  });
  bus.on("market:chart", (chart) => {
    cardChart.setAttribute("aria-expanded", String(chart !== null && chart.id === card.dataset.figure));
  });

  sourcesButton.addEventListener("click", (event) => {
    // A pinned card would lie over the very credits this opens (the panel gives the same credit in full).
    if (pinned !== null) bus.emit("market:select", null);
    if (event.detail > 0 && !keyboardIn) sourcesButton.blur();
    bus.emit("credits:open", { open: true, group: "markets" });
  });

  unpin = () => {
    if (pinned === null) return false;
    // The keyboard was in the card: it goes back to the figure, not out of the page.
    const figureButton = card.contains(document.activeElement) ? leaveCard(true) : null;
    bus.emit("market:select", null);
    figureButton?.focus({ preventScroll: ticker });
    return true;
  };

  bus.on("market:select", (selection) => {
    const id = selection && figureOf(selection.id) && isOn() ? selection.id : null;
    if (id === pinned) return;
    pinned = id;
    if (id !== null && anchor?.dataset.figure !== id) {
      anchor = track.querySelector<HTMLElement>(`li:not([data-copy]) > button[data-figure="${CSS.escape(id)}"]`);
    }
    pace();
    showCard();
  });

  watch("state", render);
  watch("markets", render);
  // The room changed: whether the figures fit is decided again (never per frame).
  let sized = 0;
  new ResizeObserver(() => {
    cancelAnimationFrame(sized);
    sized = requestAnimationFrame(() => {
      if (isOn()) render();
      placeCard();
    });
  }).observe(view);
  lessMotion.addEventListener("change", render);
}
