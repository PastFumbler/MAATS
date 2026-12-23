// The place bar at the bottom middle of the map (docs/ARCHITECTURE.md, "The new look, stage R1"; DESIGN.md 5.1 and
// 5.3): the place a plain click on bare map named ("place:picked", src/placepick.ts), or the place found (a
// "place:show" without a ship: the find box, Busiest places, World today, Favourites).
//
// - Its words: the country ("France", "At sea", nothing without the place lists) or the found place's name, and
//   the position ("France, 48.86 N 2.35 E": the comma is drawn by styles.css after a name).
// - Its buttons: Country card (a country clicked), Weather here (one line of the weather there under the
//   buttons; with Weather off it switches Weather on first and says so, with Undo), News here (while News is
//   on: it runs "Look for news in this area", whose view holds the place), Remove (a found place), More (the
//   right-click menu of the place, ui/contextmenu.ts), and the cross. The cross, Esc and the next click on bare
//   map put the place away; a found place's pin goes with its bar (no "Keep the pin" before the Areas tab).
// - One line, always: where the bar is short of room News here, then Weather here, then the position go behind
//   More (picklogic.ts, barFit; More's menu has them all), and so does News here while the map is too far out
//   for the area's news (the menu's entry then says "News here: zoom in first"). The card button (or Remove),
//   More and the cross never go.
// - Where: centred between the weather card (or whatever stands at the bottom left) and the scale beside the map
//   controls, at most 640 px wide; above the card when there is no room beside it (picklogic.ts, barSpan).
//
// Nothing here moves the map: it reads the bus and writes the bar.

import { api } from "../api";
import { bus } from "../bus";
import { engineNow } from "../clock";
import { areaButtonShown } from "../newslogic";
import { barFit, barSpan, pickedName, positionWords } from "../picklogic";
import type { BarPart, PickedCountry } from "../picklogic";
import { mapScale } from "../scale";
import { hereMessage, hereRows, hereTitle, WAITING_WORDS } from "../wxherelogic";
import { byId, watch } from "./kit";
import { note } from "./slots";

/** The place on the bar: a point clicked, or a place found. */
interface OnBar {
  kind: "picked" | "found";
  lat: number;
  lon: number;
  country: PickedCountry | null;
  name: string;
}

/** How long "Weather here" waits for the engine to say Weather is on, after switching it on. */
const WEATHER_ON_WAIT_MS = 15_000;
/**
 * What stands at the bottom of the map besides the bar and the map's own buttons and scale (which it always keeps
 * clear of), and may meet it: kept clear of (until stage R3a).
 */
const BESIDE = ["#wxcard", "#races-note", "#space", "#advisories"];

let closeNow: () => boolean = () => false;
let weatherNow: (lat: number, lon: number) => Promise<void> = async () => { /* the page is not ready yet */ };
let placeNow: () => BarPlace | null = () => null;
let probeNow: () => PlaceBarNow = () => ({
  shown: false, kind: null, name: "", position: "", country: false, weather: false, news: false, newsGreyed: false,
  remove: false, behind: [], line: null, left: 0, width: 0, above: false,
});

/** How the bar stands: for tests and the console (window.__maats.placeBar). */
export interface PlaceBarNow {
  shown: boolean;
  kind: "picked" | "found" | null;
  name: string;
  position: string;
  /** Which buttons the bar has; News here greyed (too far out); what of them stands behind More for want of room. */
  country: boolean; weather: boolean; news: boolean; newsGreyed: boolean; remove: boolean; behind: BarPart[];
  /** The weather line's words, or null while it is hidden. */
  line: string | null;
  /** Where barSpan() put it (pixels from the map's left), and whether it stands above the card at the bottom left. */
  left: number; width: number; above: boolean;
}

export const placeBarProbe = {
  now: (): PlaceBarNow => probeNow(),
};

/** Puts the place bar away as its cross does (Esc): the place clicked, or the place found and its pin. True if a bar showed. */
export function closePlaceBar(): boolean {
  return closeNow();
}

/** "Weather here" for the place on the bar (the right-click menu's too: it shows the bar for its point first). */
export function weatherHereAt(lat: number, lon: number): Promise<void> {
  return weatherNow(lat, lon);
}

/**
 * "News here" (the bar's button and the right-click menu's entry): the area's news of the view, which holds the
 * place ("Look for news in this area"; DESIGN.md's "News for: The area shown" comes in R3a). Nothing while the
 * map is too far out for it (the entry says so).
 */
export function newsHere(): void {
  const area = document.getElementById("area-news");
  if (area && !area.hidden) area.click();
}

/** The place on the bar, for its More (the right-click menu of that place); null while the bar is away. */
export interface BarPlace { lat: number; lon: number; country: PickedCountry | null; name: string; found: boolean }
export function barPlace(): BarPlace | null {
  return placeNow();
}

/** Called once by ui/index.ts. */
export function initPlaceBar(): void {
  const bar = byId("place-bar");
  const nameLine = byId("place-bar-name");
  const position = byId("place-bar-position");
  const countryButton = byId<HTMLButtonElement>("place-bar-country");
  const weatherButton = byId<HTMLButtonElement>("place-bar-weather");
  const newsButton = byId<HTMLButtonElement>("place-bar-news");
  const removeButton = byId<HTMLButtonElement>("place-bar-remove");
  const moreButton = byId<HTMLButtonElement>("place-bar-more");
  const cross = byId<HTMLButtonElement>("place-bar-close");
  const buttonRow = bar.querySelector<HTMLElement>(".place-bar-buttons")!;
  const line = byId("place-bar-weather-line");
  const mapBox = byId("map");
  const controls = byId("map-controls");
  const scaleBox = byId("scale");
  let onBar: OnBar | null = null;
  let zoom = NaN;
  /** Goes up with every place and every ask of the weather: an answer for a place gone is dropped. */
  let weatherTurn = 0;
  let placed = { left: 0, width: 0, above: false };
  let behind: BarPart[] = [];

  const newsOn = (): boolean => bus.latest("state")?.layers.news === true;
  const shows = (): boolean => !bar.hidden && bar.checkVisibility();

  /** The buttons as the layers and the zoom are now. */
  const buttons = (): void => {
    const on = onBar;
    countryButton.hidden = !(on?.kind === "picked" && on.country);
    removeButton.hidden = on?.kind !== "found";
    newsButton.hidden = !newsOn();
    const far = !areaButtonShown(true, zoom);
    if (far) newsButton.setAttribute("aria-disabled", "true");
    else newsButton.removeAttribute("aria-disabled");
    fit();
  };

  /**
   * What goes behind More (picklogic.ts, barFit): measured with every part back on the bar, then written as
   * `data-more` ("news weather position"), which styles.css hides. Nothing changes while the answer is the same.
   */
  const fit = (): void => {
    if (bar.hidden) return;
    const was = bar.dataset.more ?? "";
    if (was) bar.dataset.more = "";
    const style = getComputedStyle(bar);
    const room = bar.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      - (parseFloat(style.columnGap) || 0);
    const gap = parseFloat(getComputedStyle(buttonRow).columnGap) || 0;
    const wide = (node: HTMLElement): number => node.getBoundingClientRect().width;
    const kept = [countryButton, removeButton, moreButton, cross].filter((button) => !button.hidden)
      .reduce((sum, button) => sum + wide(button) + gap, 0) - gap;
    const parts: Partial<Record<BarPart, number>> = {};
    if (!newsButton.hidden) parts.news = wide(newsButton) + gap;
    if (!weatherButton.hidden) parts.weather = wide(weatherButton) + gap;
    const named = nameLine.textContent !== "";
    // The position with the space before it (the name's comma is the name's).
    if (position.textContent) {
      parts.position = named ? position.getBoundingClientRect().right - nameLine.getBoundingClientRect().right : wide(position);
    }
    behind = barFit({
      room, name: named ? wide(nameLine) : 0, kept, parts, scale: mapScale(),
      newsFar: newsButton.getAttribute("aria-disabled") === "true",
    });
    const next = behind.join(" ");
    if (bar.dataset.more !== next) bar.dataset.more = next;
  };

  /** Where the bar stands: beside what stands at the bottom left, or above it (picklogic.ts, barSpan). */
  const place = (): void => {
    if (bar.hidden) return;
    const map = mapBox.getBoundingClientRect();
    if (map.width === 0) return;
    const scale = mapScale();
    const gap = 8 * scale;
    const height = Math.max(bar.offsetHeight, 2.8 * 13 * scale);
    // (The scale counts even while it has nothing to say: the bar does not jump as the map moves.)
    const boxes = [controls, scaleBox, ...BESIDE.map((selector) => document.querySelector<HTMLElement>(selector))]
      .filter((node): node is HTMLElement => node !== null && !node.hidden && node.checkVisibility())
      .map((node) => node.getBoundingClientRect()).filter((box) => box.width > 0 && box.height > 0);
    const atLeft = (box: DOMRect): boolean => box.left + box.width / 2 < map.left + map.width / 2;
    /** What stands at the right and reaches into the band from `top` to `bottom` (pixels on the page). */
    const rightIn = (top: number, bottom: number): number => boxes.filter((box) => !atLeft(box) && box.bottom > top && box.top < bottom)
      .reduce((most, box) => Math.max(most, map.right - box.left + gap), 0);
    // The band the bar takes at the bottom of the map: what reaches into it stands beside it.
    const band = map.bottom - gap - height;
    const left = boxes.filter((box) => atLeft(box) && box.bottom > band);
    const leftTaken = left.reduce((most, box) => Math.max(most, box.right - map.left + gap), 0);
    const leftTop = left.reduce((top, box) => Math.min(top, box.top), map.bottom);
    placed = barSpan({
      mapWidth: map.width, leftTaken, rightTaken: Math.max(rightIn(band, map.bottom), controls.offsetWidth + 2 * gap),
      rightAbove: rightIn(leftTop - gap - height, leftTop - gap), scale,
    });
    bar.style.setProperty("--place-left", `${placed.left.toFixed(1)}px`);
    bar.style.setProperty("--place-width", `${placed.width.toFixed(1)}px`);
    bar.style.setProperty("--place-bottom", `${(placed.above ? map.bottom - leftTop + gap : gap).toFixed(1)}px`);
    bar.dataset.above = String(placed.above);
    fit();
  };

  const show = (next: OnBar | null): void => {
    const same = onBar && next && onBar.kind === next.kind && onBar.lat === next.lat && onBar.lon === next.lon;
    onBar = next;
    if (!same) {
      weatherTurn++;
      line.hidden = true;
      line.textContent = "";
    }
    if (!next) {
      const hadFocus = bar.contains(document.activeElement);
      bar.hidden = true;
      // The keyboard was on the bar: it goes back to the map.
      if (hadFocus) document.querySelector<HTMLElement>("#map canvas")?.focus({ preventScroll: true });
      return;
    }
    if (nameLine.textContent !== next.name) nameLine.textContent = next.name;
    const where = positionWords(next.lat, next.lon);
    if (position.textContent !== where) position.textContent = where;
    buttons();
    bar.hidden = false;
    place();
  };

  /** The place away: a point clicked, or a found place and its pin. */
  const putAway = (): void => {
    const on = onBar;
    if (!on) return;
    if (on.kind === "picked") bus.emit("place:picked", null);
    else if (bus.latest("place:show")) bus.emit("place:show", null);
    show(null);
  };
  // Esc: only a bar in sight (in the Moon's close-up it is hidden, and the close-up has Esc first).
  closeNow = () => {
    if (!onBar || !shows()) return false;
    putAway();
    return true;
  };

  const say = (words: string): void => {
    line.hidden = false;
    if (line.textContent !== words) line.textContent = words;
    place();
  };

  /** Resolves true once the engine says Weather is on, false after the wait. */
  const weatherOn = (): Promise<boolean> => new Promise((resolve) => {
    if (bus.latest("state")?.layers.weather) {
      resolve(true);
      return;
    }
    const timer = window.setTimeout(() => { stop(); resolve(false); }, WEATHER_ON_WAIT_MS);
    const stop = bus.on("state", (state) => {
      if (!state.layers.weather) return;
      window.clearTimeout(timer);
      stop();
      resolve(true);
    });
  });

  weatherNow = async (lat, lon) => {
    const mine = ++weatherTurn;
    say(WAITING_WORDS);
    if (!bus.latest("state")?.layers.weather) {
      bus.emit("layers:set", { weather: true });
      // Undo switches it off, never on: Weather may have been switched off meanwhile.
      const undo = (): void => { if (bus.latest("state")?.layers.weather) bus.emit("layers:set", { weather: false }); };
      note("Weather switched on to show it.", { id: "weather-on", button: { words: "Undo", run: undo } });
      const on = await weatherOn();
      if (mine !== weatherTurn) return;
      if (!on) {
        say("The engine did not answer. Try again");
        return;
      }
    }
    try {
      const answer = await api.getWeatherAt(lat, lon);
      if (mine !== weatherTurn) return;
      const message = hereMessage(answer);
      if (message) {
        say(message);
        return;
      }
      const units = bus.latest("state")?.settings.units ?? "metric";
      const rows = hereRows(answer, units, engineNow()).map(([label, value]) => `${label} ${value}`);
      say([hereTitle(answer, units), ...rows].join(" · "));
    } catch {
      if (mine === weatherTurn) say("The weather here could not be read just now. Try again");
    }
  };

  countryButton.addEventListener("click", () => {
    const country = onBar?.country;
    if (country) bus.emit("country:select", { key: country.key, cc: country.cc, name: country.name });
  });
  weatherButton.addEventListener("click", () => { if (onBar) void weatherNow(onBar.lat, onBar.lon); });
  newsButton.addEventListener("click", () => {
    if (newsButton.getAttribute("aria-disabled") !== "true") newsHere();
  });
  removeButton.addEventListener("click", () => { putAway(); });
  cross.addEventListener("click", () => { putAway(); });

  watch("place:picked", (picked) => {
    if (!picked) {
      if (onBar?.kind === "picked") show(null);
      return;
    }
    // The newest place: a found one on show goes (its pin with it).
    const found = bus.latest("place:show");
    if (found && !found.from) bus.emit("place:show", null);
    show({ kind: "picked", lat: picked.lat, lon: picked.lon, country: picked.country, name: pickedName(picked.country, picked.lists) });
  });
  watch("place:show", (found) => {
    if (found && !found.from) {
      if (bus.latest("place:picked")) bus.emit("place:picked", null);
      show({ kind: "found", lat: found.lat, lon: found.lon, country: null, name: found.label });
      return;
    }
    if (onBar?.kind === "found") show(null);
  });
  // Something tracked by a click, or the Moon's close-up: the place clicked goes.
  bus.on("fleet:select", (selected) => { if (selected && bus.latest("place:picked")) bus.emit("place:picked", null); });
  bus.on("moon:inspect", ({ on }) => { if (on && bus.latest("place:picked")) bus.emit("place:picked", null); });
  watch("state", buttons);
  watch("view", (view) => {
    zoom = view.zoom;
    buttons();
  });

  // Placed again when the map's box, the bar or what stands beside it changes size or shows.
  const sizes = new ResizeObserver(() => place());
  sizes.observe(mapBox);
  sizes.observe(bar);
  for (const selector of BESIDE) {
    const node = document.querySelector(selector);
    if (!node) continue;
    sizes.observe(node);
    new MutationObserver(() => place()).observe(node, { attributes: true, attributeFilter: ["hidden", "data-open"] });
  }

  placeNow = () => (onBar && shows()
    ? { lat: onBar.lat, lon: onBar.lon, country: onBar.country, name: onBar.name, found: onBar.kind === "found" } : null);

  probeNow = () => ({
    shown: shows(), kind: onBar?.kind ?? null, name: nameLine.textContent ?? "", position: position.textContent ?? "",
    country: !countryButton.hidden, weather: !weatherButton.hidden, news: !newsButton.hidden,
    newsGreyed: newsButton.getAttribute("aria-disabled") === "true", remove: !removeButton.hidden, behind: [...behind],
    line: line.hidden ? null : line.textContent, ...placed,
  });
}
