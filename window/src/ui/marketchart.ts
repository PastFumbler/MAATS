// The chart of one market figure's past: a panel centred over the map, opened
// from the Chart button of a pinned card on the ribbon. See
// docs/ARCHITECTURE.md, "Markets", "History and the chart"; the reckoning
// that needs no page is in chartlogic.ts.
//
// The window asks the engine for five years of one figure ONCE, holds the
// answer while it runs, and cuts every range out of it itself: switching
// ranges, or closing and opening the chart again, asks nobody. (Except after
// an answer that was not the engine's last word, an older copy or the dollar
// index's own days: that one is shown again at once and the engine is asked
// again behind it.) The engine in turn asks the source at most once a day.
//
// The chart is one inline SVG built here with createElementNS and plain
// attributes: no library and nothing from outside. It is drawn again only
// when its box, its range or its data change. The crosshair follows the
// pointer at most once per animation frame, and only while the pointer moves;
// nothing runs per frame otherwise, so the map's frame rate does not change.

import { api, EngineSaid } from "../api";
import { bus } from "../bus";
import {
  changeWords, cleanHistory, cutRange, dayTicks, FIRST_RANGE, isRange, nearestIndex, pathOf, pointWords, rangeShown,
  rangeState, stepFor, summary, thin, valueTicks, xOf, yOf,
} from "../chartlogic";
import type { ChartPoint, Frame, History, RangeId, RangeState } from "../chartlogic";
import { ARROWS, numberText } from "../marketlogic";
import { dayWords } from "../newslogic";
import type { Figure } from "../protocol";
import { byId, el, watch } from "./kit";
import { slidePanel } from "./slide";

const SVG = "http://www.w3.org/2000/svg";
/** The chart rises a little from below as it opens, and sinks as it closes (ui/slide.ts). */
const CHART_SLIDE = { side: "bottom", rem: 1.5 } as const;
/** How long the window waits for the engine's answer before it says so. */
const ASK_FOR_MS = 60000;

let shut: (focusBack: boolean) => boolean = () => false;
let probe: () => ChartProbe | null = () => null;

export interface ChartProbe {
  id: string; range: RangeId; state: "loading" | "ready" | "error";
  /** The points of the range shown, as [day, value]. */
  points: [string, number][];
}

/** Closes the chart (for Esc) and gives the keyboard back to the card's Chart button. True if it was open. */
export function closeMarketChart(): boolean {
  return shut(true);
}

/** For tests and the console: what the chart shows, or null while it is closed. */
export function chartProbe(): ChartProbe | null {
  return probe();
}

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attributes: Record<string, string | number> = {},
  className = ""): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG, tag);
  if (className) node.setAttribute("class", className);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value));
  return node;
}

export function initMarketChart(): void {
  const panel = byId("market-chart");
  const title = byId("market-chart-title");
  const unitLine = byId("market-chart-unit");
  const closeButton = byId<HTMLButtonElement>("market-chart-close");
  const rangeButtons = [...panel.querySelectorAll<HTMLButtonElement>("button.chart-range")];
  const readout = byId("market-chart-readout");
  const body = byId("market-chart-body");
  const plot = byId<SVGSVGElement>("market-chart-plot");
  const status = byId("market-chart-status");
  const statusText = byId("market-chart-status-text");
  const retry = byId<HTMLButtonElement>("market-chart-retry");
  const summaryList = byId("market-chart-summary");
  const note = byId("market-chart-note");
  const credit = byId("market-chart-credit");
  const card = byId("market-card");
  const chartButton = byId<HTMLButtonElement>("market-card-chart");

  /** The figure whose chart is open, or null. */
  let openId: string | null = null;
  /** The range last chosen: kept while the window runs, never saved. */
  let chosen: RangeId = FIRST_RANGE;
  /** The range on show (the chosen one, or the widest narrower one this figure has). */
  let shown: RangeId | null = null;
  let phase: "loading" | "ready" | "error" = "loading";
  /**
   * Answers held while the window runs, by figure, with the figure they were asked for (`seen`:
   * its day, value and previous value). `soft` marks an answer that is not the engine's last word:
   * an older copy shown while it fetches or after a failure (`stale`), or the dollar index's own
   * days (`via` "seen"). A soft answer is shown at once when the chart opens again, and the
   * engine is asked once more behind it (its back-off says whether a service is asked).
   */
  const held = new Map<string, { history: History; seen: string; soft: boolean }>();
  const seenOf = (figure: Figure): string =>
    `${figure.date}|${figure.value}|${figure.previous ?? ""}|${figure.previous_date ?? ""}`;
  /** Asks under way, by figure. */
  const asking = new Map<string, AbortController>();
  /** Counts the times the layer went off: an answer to an ask from before is not held. */
  let era = 0;
  let history: History | null = null;
  let points: ChartPoint[] = [];
  let frame: Frame | null = null;
  /** What the drawing was last made from: drawn again only when this changes. */
  let drawnFrom = "";
  let cross: { group: SVGGElement; line: SVGLineElement; dot: SVGCircleElement } | null = null;
  /** The point the crosshair is on (an index of `points`), and whether it is out. */
  let crossAt = -1;
  let crossOut = false;

  const isOn = (): boolean => bus.latest("state")?.layers.markets === true;
  const figureOf = (id: string | null): Figure | undefined =>
    (id === null ? undefined : bus.latest("markets")?.figures.find((figure) => figure.id === id));

  probe = () => (openId === null ? null : {
    id: openId, range: shown ?? chosen, state: phase,
    points: phase === "ready" ? points.map((point): [string, number] => [point.day, point.value]) : [],
  });

  // ---------------------------------------------------------------- asking

  /** Asks the engine for five years of `id`. `quiet`: a held copy is on show, and a failure leaves it there. */
  function ask(id: string, quiet = false): void {
    const figure = figureOf(id);
    if (!figure || asking.has(id)) return;
    const controller = new AbortController();
    asking.set(id, controller);
    const askedIn = era, askedFor = seenOf(figure);
    let late = false;
    const timer = window.setTimeout(() => {
      late = true;
      controller.abort();
    }, ASK_FOR_MS);
    void api.getMarketHistory(id, "5y", controller.signal).then((raw) => {
      const made = cleanHistory(raw, id);
      if (!made) throw new Error("The engine's answer could not be used.");
      if (askedIn !== era) return;
      held.set(id, { history: made, seen: askedFor, soft: made.stale || made.via === "seen" });
      if (openId === id) show();
    }).catch((error: unknown) => {
      if (askedIn !== era || openId !== id) return;
      if (quiet && held.has(id)) return;
      const words = late ? "The engine did not answer within a minute."
        : error instanceof EngineSaid && error.sentence ? error.sentence
          : error instanceof Error && error.message === "The engine's answer could not be used." ? error.message
            : "The engine did not answer.";
      fail(words);
    }).finally(() => {
      clearTimeout(timer);
      if (asking.get(id) === controller) asking.delete(id);
    });
  }

  // ---------------------------------------------------------------- opening and closing

  function open(id: string): void {
    const figure = figureOf(id);
    if (!figure || !isOn()) {
      bus.emit("market:chart", null);
      return;
    }
    const again = openId === id && !panel.hidden;
    openId = id;
    panel.dataset.figure = id;
    // It rises a little into place over the map (ui/slide.ts).
    slidePanel(panel, true, CHART_SLIDE);
    if (!again) {
      history = null;
      drawnFrom = "";
      title.textContent = figure.name;
      unitLine.textContent = figure.unit;
    }
    const kept = held.get(id);
    if (kept && kept.seen === seenOf(figure)) {
      show();
      // Not the engine's last word: shown at once, and asked again behind it.
      if (kept.soft && !again) ask(id, true);
    } else {
      held.delete(id);
      wait(figure);
      ask(id);
    }
    if (!again) pressedRange()?.focus();
  }

  function hide(): void {
    if (openId === null) return;
    openId = null;
    // Its drawing goes once it has slid away (not before: it would go blank as it leaves).
    slidePanel(panel, false, { ...CHART_SLIDE, closed: () => { if (openId === null) plot.replaceChildren(); } });
    delete panel.dataset.figure;
    delete panel.dataset.range;
    history = null;
    points = [];
    frame = null;
    drawnFrom = "";
    crossOut = false;
    cross = null;
  }

  shut = (focusBack) => {
    if (openId === null) return false;
    const inside = panel.contains(document.activeElement);
    bus.emit("market:chart", null);
    // The keyboard goes back to the button that opened the chart, if it is still there to take it.
    if (focusBack && (inside || document.activeElement === document.body) && !card.hidden) chartButton.focus();
    return true;
  };

  // ---------------------------------------------------------------- the states of the panel

  function setPhase(now: "loading" | "ready" | "error"): void {
    phase = now;
    panel.dataset.state = now;
    status.hidden = now === "ready";
    retry.hidden = now !== "error";
  }

  /** Waiting for the engine's answer. */
  function wait(figure: Figure): void {
    setPhase("loading");
    shown = null;
    statusText.textContent = `Fetching the history of ${figure.short}`;
    readout.textContent = "";
    clearDrawing();
    fillSummary(null, 2, "");
    note.hidden = true;
    credit.replaceChildren(figure.credit || figure.source);
    markRanges(null);
  }

  function fail(words: string): void {
    setPhase("error");
    statusText.textContent = words;
    readout.textContent = "";
    clearDrawing();
    fillSummary(null, 2, "");
  }

  function clearDrawing(): void {
    plot.replaceChildren();
    cross = null;
    frame = null;
    points = [];
    drawnFrom = "";
    plot.setAttribute("aria-valuemax", "0");
    plot.setAttribute("aria-valuenow", "0");
    plot.removeAttribute("aria-valuetext");
  }

  /** The answer is there: everything the panel shows, for the range on show. */
  function show(): void {
    const id = openId;
    const kept = id === null ? undefined : held.get(id);
    if (!kept) return;
    history = kept.history;
    setPhase("ready");
    title.textContent = history.name;
    unitLine.textContent = history.unit;
    const states = rangeState(history);
    shown = rangeShown(states, chosen);
    markRanges(states);
    points = shown ? cutRange(history, shown) : [];
    const range = shown ? states[shown] : null;
    const words = [range?.partial ? `${range.partial}.` : "", history.note ?? ""].filter(Boolean).join(" ");
    note.textContent = words;
    note.hidden = words === "";
    fillCredit(history);
    fillSummary(summary(points, history.decimals), history.decimals, history.unit);
    crossOut = false;
    crossAt = points.length - 1;
    drawnFrom = "";
    draw();
  }

  /** The range buttons: the one on show pressed; one that cannot be chosen says why. */
  function markRanges(states: Record<RangeId, RangeState> | null): void {
    const focused = rangeButtons.find((button) => button === document.activeElement);
    panel.dataset.range = (states ? shown : chosen) ?? chosen;
    for (const button of rangeButtons) {
      const range = button.dataset.range as RangeId;
      const state = states?.[range];
      const pressed = (states ? shown : chosen) === range;
      button.setAttribute("aria-pressed", String(pressed));
      button.disabled = state?.state === "disabled";
      if (state?.reason) button.title = state.reason;
      else button.removeAttribute("title");
    }
    // A focused button that can no longer be chosen hands the keyboard to the one on show.
    if (focused?.disabled) pressedRange()?.focus();
  }

  const pressedRange = (): HTMLButtonElement | undefined =>
    rangeButtons.find((button) => button.getAttribute("aria-pressed") === "true" && !button.disabled)
    ?? rangeButtons.find((button) => !button.disabled);

  function fillCredit(made: History): void {
    if (made.link) {
      // A link that opens outside the window: target=_blank is handed to the PC's own browser.
      const link = el("a", "", made.credit);
      link.href = made.link;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      credit.replaceChildren(link);
    } else {
      credit.replaceChildren(made.credit);
    }
  }

  function fillSummary(made: ReturnType<typeof summary>, decimals: number, unit: string): void {
    const cell = (key: string): HTMLElement => summaryList.querySelector<HTMLElement>(`dd[data-key="${key}"]`)!;
    const valueAndDay = (point: ChartPoint, withUnit: boolean): Node[] => [
      el("span", "chart-value", withUnit ? `${numberText(point.value, decimals)} ${unit}`.trim() : numberText(point.value, decimals)),
      // (A space for anyone who reads or copies the words; the layout spaces them anyway.)
      document.createTextNode(" "),
      el("span", "chart-day", dayWords(point.day, true)),
    ];
    if (!made) {
      for (const key of ["last", "change", "high", "low"]) cell(key).replaceChildren("–");
      delete cell("change").dataset.dir;
      return;
    }
    cell("last").replaceChildren(...valueAndDay(made.last, true));
    const change = cell("change");
    change.dataset.dir = made.dir;
    const [moved, since] = changeWords(made, decimals);
    change.replaceChildren(el("span", "chart-arrow", ARROWS[made.dir]), moved, " ", el("span", "chart-day", since));
    cell("high").replaceChildren(...valueAndDay(made.high, false));
    cell("low").replaceChildren(...valueAndDay(made.low, false));
  }

  // ---------------------------------------------------------------- the drawing

  function draw(): void {
    if (openId === null || phase !== "ready" || !history) return;
    const width = Math.round(plot.clientWidth), height = Math.round(plot.clientHeight);
    const key = `${openId}|${shown}|${width}x${height}|${points.length}|${points.at(-1)?.day}`;
    if (key === drawnFrom || width < 40 || height < 40) return;
    drawnFrom = key;
    plot.setAttribute("viewBox", `0 0 ${width} ${height}`);
    const made = history;
    const first = points[0], last = points.at(-1);
    if (!first || !last || !shown) {
      plot.replaceChildren(svg("text", { x: width / 2, y: height / 2, "text-anchor": "middle" }, "chart-empty"));
      plot.lastElementChild!.textContent = `There is no history of ${made.short} to draw.`;
      plot.setAttribute("aria-label", `${made.short}: no history`);
      cross = null;
      frame = null;
      readout.textContent = "";
      return;
    }
    const font = parseFloat(getComputedStyle(plot).fontSize) || 12;
    let low = first.value, high = first.value;
    for (const point of points) {
      if (point.value < low) low = point.value;
      if (point.value > high) high = point.value;
    }
    const ticks = valueTicks(low, high, made.decimals);
    const labels = ticks.values.map((value) => numberText(value, ticks.places));
    const labelWidth = Math.max(...labels.map((label) => label.length)) * font * 0.58;
    const left = Math.ceil(labelWidth + 14), right = 14, top = 10, bottom = Math.ceil(font * 2);
    frame = {
      left, top, width: Math.max(10, width - left - right), height: Math.max(10, height - top - bottom),
      fromN: first.n, toN: last.n, low: ticks.low, high: ticks.high,
    };
    const at = frame;
    const grid = svg("g", {}, "chart-grid");
    const parts: SVGElement[] = [grid];
    ticks.values.forEach((value, index) => {
      const y = Math.round(yOf(at, value)) + 0.5;
      grid.append(svg("line", { x1: at.left, x2: at.left + at.width, y1: y, y2: y }));
      const label = svg("text", { x: at.left - 8, y: y + font * 0.35, "text-anchor": "end" }, "chart-axis-y");
      label.textContent = labels[index]!;
      parts.push(label);
    });
    const days = dayTicks(first.n, last.n, Math.floor(at.width / (font * 7)));
    for (const day of days) {
      const x = xOf(at, day.n);
      const half = (day.label.length * font * 0.55) / 2;
      const placed = Math.max(at.left + half - 4, Math.min(at.left + at.width - half + 4, x));
      parts.push(svg("line", { x1: Math.round(x) + 0.5, x2: Math.round(x) + 0.5, y1: at.top + at.height, y2: at.top + at.height + 4 }, "chart-tick"));
      const label = svg("text", { x: placed, y: height - font * 0.45, "text-anchor": "middle" }, "chart-axis-x");
      label.textContent = day.label;
      parts.push(label);
    }
    const line = thin(points, at);
    const path = pathOf(line, at);
    const floor = (at.top + at.height).toFixed(1);
    parts.push(svg("path", { d: `${path} L${xOf(at, last.n).toFixed(1)} ${floor} L${xOf(at, first.n).toFixed(1)} ${floor} Z` }, "chart-area"));
    parts.push(svg("path", { d: path }, "chart-line"));
    parts.push(svg("circle", { cx: xOf(at, last.n).toFixed(1), cy: yOf(at, last.value).toFixed(1), r: 3 }, "chart-last"));
    const group = svg("g", { visibility: "hidden" }, "chart-cross");
    const crossLine = svg("line", { x1: 0, x2: 0, y1: at.top, y2: at.top + at.height });
    const dot = svg("circle", { cx: 0, cy: 0, r: 4.5 });
    group.append(crossLine, dot);
    parts.push(group);
    cross = { group, line: crossLine, dot };
    plot.replaceChildren(...parts);
    plot.setAttribute("aria-label", `${made.short} from ${dayWords(first.day, true)} to ${dayWords(last.day, true)}`);
    plot.setAttribute("aria-valuemax", String(points.length - 1));
    if (crossAt < 0 || crossAt >= points.length) crossAt = points.length - 1;
    placeCross();
  }

  /** The crosshair on its point (shown only while it is out), and the readout and the slider's words with it. */
  function placeCross(): void {
    const made = history;
    const point = points[crossAt];
    if (!made || !point) return;
    const shownPoint = crossOut ? point : points.at(-1)!;
    readout.textContent = pointWords(shownPoint, made.decimals, made.unit);
    plot.setAttribute("aria-valuenow", String(crossOut ? crossAt : points.length - 1));
    plot.setAttribute("aria-valuetext", pointWords(shownPoint, made.decimals, made.unit));
    if (!cross || !frame) return;
    cross.group.setAttribute("visibility", crossOut ? "visible" : "hidden");
    if (!crossOut) return;
    const x = xOf(frame, point.n).toFixed(1);
    cross.line.setAttribute("x1", x);
    cross.line.setAttribute("x2", x);
    cross.dot.setAttribute("cx", x);
    cross.dot.setAttribute("cy", yOf(frame, point.value).toFixed(1));
  }

  // ---------------------------------------------------------------- pointer and keyboard

  let pointerX = 0, pending = 0;
  plot.addEventListener("pointermove", (event) => {
    pointerX = event.clientX;
    if (pending) return;
    // At most once per frame, and only while the pointer moves.
    pending = requestAnimationFrame(() => {
      pending = 0;
      if (!frame || !points.length) return;
      const box = plot.getBoundingClientRect();
      const index = nearestIndex(points, frame, pointerX - box.left);
      if (index === crossAt && crossOut) return;
      crossAt = index;
      crossOut = true;
      placeCross();
    });
  });
  plot.addEventListener("pointerleave", () => {
    cancelAnimationFrame(pending);
    pending = 0;
    if (plot === document.activeElement && plot.matches(":focus-visible")) return;
    crossOut = false;
    placeCross();
  });
  plot.addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const to = stepFor(event.key, crossOut ? crossAt : points.length - 1, points.length);
    if (to === null) return;
    event.preventDefault();
    crossAt = to;
    crossOut = true;
    placeCross();
  });
  plot.addEventListener("focus", () => {
    if (!plot.matches(":focus-visible") || !points.length) return;
    crossOut = true;
    placeCross();
  });
  plot.addEventListener("blur", () => {
    crossOut = false;
    placeCross();
  });

  for (const button of rangeButtons) {
    button.addEventListener("click", () => {
      const range = button.dataset.range;
      if (!isRange(range) || button.disabled) return;
      chosen = range;
      if (history) show();
      else markRanges(null);
    });
  }
  closeButton.addEventListener("click", () => shut(true));
  retry.addEventListener("click", () => {
    const figure = figureOf(openId);
    if (!figure || openId === null) return;
    wait(figure);
    ask(openId);
    // The button goes away while the engine is asked: the keyboard goes to the range on show.
    pressedRange()?.focus();
  });

  // A mouse press outside the panel and outside the card closes it; the focus stays where the press put it.
  document.addEventListener("mousedown", (event) => {
    if (openId === null || !(event.target instanceof Node)) return;
    if (panel.contains(event.target) || card.contains(event.target)) return;
    bus.emit("market:chart", null);
  });

  // ---------------------------------------------------------------- the rest of the window

  bus.on("market:chart", (chart) => {
    if (chart) open(chart.id);
    else hide();
  });
  // The card put away, or another figure's pinned: the chart goes with it.
  bus.on("market:select", (selection) => {
    if (openId !== null && selection?.id !== openId) bus.emit("market:chart", null);
  });
  // Search taking the map to a ship or a plane (by the keyboard too): the chart would hide it.
  bus.on("search:go", () => {
    if (openId !== null) bus.emit("market:chart", null);
  });
  watch("markets", (brief) => {
    for (const [id, kept] of held) {
      const figure = brief.figures.find((one) => one.id === id);
      // A figure of another day, or the same day's figure revised, brings another history: the one held is dropped.
      if (!figure || seenOf(figure) !== kept.seen) held.delete(id);
    }
    if (openId === null) return;
    const figure = figureOf(openId);
    if (!figure) {
      bus.emit("market:chart", null);
      return;
    }
    if (!held.has(openId) && !asking.has(openId) && phase !== "error") {
      wait(figure);
      ask(openId);
    }
  });
  watch("state", (state) => {
    if (state.layers.markets) return;
    // Off: nothing is kept, and an answer still on its way is not held.
    if (held.size || asking.size) era++;
    held.clear();
    for (const controller of asking.values()) controller.abort();
    asking.clear();
    if (openId !== null) bus.emit("market:chart", null);
  });

  // The box changed: drawn again (never per frame).
  let sized = 0;
  new ResizeObserver(() => {
    if (openId === null) return;
    cancelAnimationFrame(sized);
    sized = requestAnimationFrame(draw);
  }).observe(body);
}
