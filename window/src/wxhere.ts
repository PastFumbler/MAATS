// The weather under the pointer (docs/ARCHITECTURE.md, "Weather under the pointer"): while Weather is on, leave the
// mouse still over bare map for a moment and a small card (#wx-here) shows the weather at that spot. The fleet tells
// this, as it tells the countries, where the pointer is only where nothing else of the overlay is under it (fleet.ts,
// the ground): over a ship, a plane, any marker, the Moon, a panel, or space beside the ball there is no card. The
// engine asks Open-Meteo (GET /api/weather/at); this never talks to anything but the engine.

import type { Map as MapLibreMap } from "maplibre-gl";

import { api } from "./api";
import { bus } from "./bus";
import { engineNow } from "./clock";
import type { Ground } from "./fleet";
import { drawnProjection, nearSide, pointOnMap } from "./map";
import type { WeatherHere as HereAnswer } from "./protocol";
import { byId, el, fillPairs, icon } from "./ui/kit";
import { placeBeside } from "./ui/hovercard";
import {
  AGE_EVERY_MS, cellKey, hereFoot, hereMessage, HereMemory, hereRows, hereTitle, movedFar, REST_MS, WAIT_WORDS_AFTER_MS,
  WAITING_WORDS, wantsWeatherHere,
} from "./wxherelogic";

export type HerePhase = "idle" | "resting" | "asking" | "shown" | "message";

export interface WeatherHereProbe {
  /** The Weather switch is on. */
  on: boolean;
  phase: HerePhase;
  /** Requests sent to the engine. */
  asked: number;
  /** Answers taken from the window's own memory, with no request. */
  recalled: number;
  /** The square of the last spot asked or recalled ("60.20,24.95"), or null. */
  cell: string | null;
  /** The answer on show (the weather, or paused or failed), or null. */
  last: HereAnswer | null;
}

/** The marker cards: any of them shown means the pointer is on something else. */
const HOVERS = [
  "fleet:hover", "camera:hover", "news:hover", "race:hover", "hazard:hover", "infra:hover", "sky:hover", "space:hover",
] as const;

export class WeatherHere {
  /** Told by the fleet where the pointer is, only over bare map (fleet.ts, groundsOf). */
  readonly ground: Ground = {
    hover: (x, y) => this.pointerAt(x, y),
    leave: () => this.reset(),
    click: () => this.reset(),
    cancel: () => { /* a click on something else: its own card takes over */ },
  };

  private readonly card: HTMLElement;
  private readonly head: HTMLElement;
  private readonly name: HTMLElement;
  private readonly kind: HTMLElement;
  private readonly table: HTMLElement;
  private readonly note: HTMLElement;
  private readonly foot: HTMLElement;

  private on = false;
  private phase: HerePhase = "idle";
  /** Where the pointer came to rest (map pixels), and where it is now. */
  private rest: { x: number; y: number } | null = null;
  private latest = { x: 0, y: 0 };
  private restTimer: number | undefined;
  private waitTimer: number | undefined;
  private ageTimer: number | undefined;
  /** After "could not be read": the same spot asked again once the engine may try again (if the pointer stays). */
  private retryTimer: number | undefined;
  private asking: AbortController | null = null;
  private seq = 0;
  private touch = false;
  private buttons = 0;
  private warned = false;
  private shownAnswer: HereAnswer | null = null;
  private readonly memory = new HereMemory();
  private counts = { asked: 0, recalled: 0 };
  private cell: string | null = null;

  constructor(private readonly map: MapLibreMap) {
    this.card = byId("wx-here");
    this.name = el("p", "card-name");
    this.kind = el("p", "card-kind", "Weather here, now");
    const text = el("div", "card-text");
    text.append(this.name, this.kind);
    this.head = el("div", "card-head");
    this.head.append(icon("weather"), text);
    this.table = el("dl", "pairs");
    this.note = el("p", "wx-here-note");
    this.foot = el("p", "card-foot");
    this.card.append(this.head, this.table, this.note, this.foot);
    this.card.setAttribute("aria-hidden", "true");

    // The map moving (a drag, the wheel, the keys, following, spin, a flight): the spot under the pointer changes.
    // A move the user did not make (following a ship or plane moves the map about 100 times a second) keeps the
    // card while the pointer is still over the same square: it still tells the weather there.
    const moved = (event: { originalEvent?: unknown }) => {
      if (!event.originalEvent && this.sameSquare()) return;
      this.reset();
    };
    map.on("movestart", moved);
    map.on("move", moved);
    map.on("resize", () => this.reset());
    const container = map.getContainer();
    container.addEventListener("pointerdown", (event) => {
      this.touch = event.pointerType === "touch";
      this.buttons = event.buttons;
      this.reset();
    }, true);
    container.addEventListener("pointermove", (event) => {
      this.touch = event.pointerType === "touch";
      this.buttons = event.buttons;
    }, true);
    window.addEventListener("pointerup", (event) => { this.buttons = event.buttons; }, true);
    window.addEventListener("pointercancel", () => { this.buttons = 0; }, true);
    window.addEventListener("blur", () => this.reset());
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") this.reset();
    });
    window.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || this.phase === "idle") return;
      // Esc takes one step back at a time (shortcuts.ts): with the card on show, this Esc is the card's alone and
      // leaves any panel open. While the card is not shown yet, Esc goes on to the rest as well.
      if (!this.card.hidden) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      // Away until the pointer moves on (it keeps its resting place, so a small tremble does not bring it back).
      this.stop();
    }, true);
    for (const hover of HOVERS) {
      bus.on(hover, (payload) => {
        if (payload) this.reset();
      });
    }
    bus.on("state", (state) => {
      const on = state.layers.weather === true;
      if (on !== this.on) {
        this.on = on;
        if (!on) this.reset();
      }
      // The units may have changed: the card on show follows (not the waiting words: they have no answer yet).
      if (this.shownAnswer && !this.card.hidden && (this.phase === "shown" || this.phase === "message")) {
        this.render(this.shownAnswer);
      }
    });
    const state = bus.latest("state");
    this.on = state?.layers.weather === true;
  }

  probe(): WeatherHereProbe {
    return { on: this.on, phase: this.phase, asked: this.counts.asked, recalled: this.counts.recalled, cell: this.cell,
      last: this.shownAnswer };
  }

  // ---------------------------------------------------------------- pointer

  private pointerAt(x: number, y: number): void {
    if (!this.on) return;
    this.latest = { x, y };
    if (this.rest && !movedFar(this.rest, this.latest)) return;     // a tremble: still resting
    this.reset();
    this.rest = { x, y };
    this.phase = "resting";
    this.restTimer = window.setTimeout(() => this.rested(), REST_MS);
  }

  /** The spot under the pointer (map pixels): on the flat map, or the near side of the ball; null elsewhere. */
  private spotAt(x: number, y: number): { lng: number; lat: number } | null {
    const spot = pointOnMap(this.map, x, y);
    if (spot && drawnProjection(this.map) === "globe" && !nearSide(this.map)(spot.lng, spot.lat)) return null;
    return spot;
  }

  /** Is the pointer still over the square of the card (or still resting: rested() looks again anyway)? */
  private sameSquare(): boolean {
    if (this.phase === "resting") return true;
    if (this.phase === "idle" || this.cell === null) return false;
    const spot = this.spotAt(this.latest.x, this.latest.y);
    return spot !== null && cellKey(spot.lat, spot.lng) === this.cell;
  }

  /** The pointer has been still for REST_MS: ask (or remember) the weather there. */
  private rested(): void {
    this.restTimer = undefined;
    const { x, y } = this.latest;
    const spot = this.spotAt(x, y);
    const wanted = wantsWeatherHere({
      weatherOn: this.on, touch: this.touch, buttons: this.buttons, moving: this.map.isMoving(), onMap: spot !== null,
    });
    if (!wanted || !spot) {
      this.stop();                                                  // (a card from before, as after a failure, goes)
      return;
    }
    const key = cellKey(spot.lat, spot.lng);
    this.cell = key;
    const kept = this.memory.recall(key, engineNow() * 1000);
    if (kept) {
      this.counts.recalled++;
      this.show(kept);
      return;
    }
    this.ask(spot.lat, spot.lng, key);
  }

  private ask(lat: number, lon: number, key: string): void {
    this.asking?.abort();
    const asking = new AbortController();
    this.asking = asking;
    const mine = ++this.seq;
    this.phase = "asking";
    this.counts.asked++;
    this.waitTimer = window.setTimeout(() => {
      this.waitTimer = undefined;
      if (mine === this.seq && this.phase === "asking") this.showWords(WAITING_WORDS, "asking");
    }, WAIT_WORDS_AFTER_MS);
    api.getWeatherAt(lat, lon, asking.signal).then((answer) => {
      if (mine !== this.seq || asking.signal.aborted) return;       // the pointer moved on meanwhile
      this.asking = null;
      window.clearTimeout(this.waitTimer);
      this.waitTimer = undefined;
      if (answer.state === "ok") {
        this.memory.remember(key, answer, engineNow() * 1000);
        this.show(answer);
        return;
      }
      const message = hereMessage(answer);
      if (message) {
        this.shownAnswer = answer;
        this.showWords(message, "message");
        if (answer.state === "failed") {
          // "Trying again in N min.": while the pointer stays, the same spot is asked again then (the engine
          // answers at once, without asking Open-Meteo, if it is still waiting).
          this.retryTimer = window.setTimeout(() => {
            this.retryTimer = undefined;
            if (mine === this.seq && this.phase === "message") this.rested();
          }, Math.max(1, answer.retry_s ?? 60) * 1000);
        }
      } else {
        this.stop();
      }
    }, () => {
      if (mine !== this.seq || asking.signal.aborted) return;
      this.asking = null;
      this.stop();
      if (!this.warned) {
        this.warned = true;
        // Not console.error: nothing is wrong with the page; the engine may be away for a moment. Not the error
        // either: its words name the address asked, and with it the place pointed at.
        console.warn("The weather under the pointer could not be asked just now.");
      }
    });
  }

  // ---------------------------------------------------------------- showing

  private show(answer: HereAnswer): void {
    this.shownAnswer = answer;
    this.phase = "shown";
    this.render(answer);
    this.ageTimer ??= window.setInterval(() => {
      if (this.shownAnswer && this.phase === "shown") this.render(this.shownAnswer);
    }, AGE_EVERY_MS);
  }

  private render(answer: HereAnswer): void {
    const message = hereMessage(answer);
    if (message) {
      this.showWords(message, "message");
      return;
    }
    const state = bus.latest("state");
    const units = state?.settings.units ?? "metric";
    const fake = state?.sources.some((source) => source.kind === "weather" && source.id === "fake-weather") ?? false;
    const nowS = engineNow();
    this.card.classList.remove("is-message");
    this.name.textContent = hereTitle(answer, units);
    this.kind.textContent = "Weather here, now";
    // A value breaks only after a comma or before "(UTC...)": never between a number and its unit.
    const rows = hereRows(answer, units, nowS).map(([label, value]): [string, string] =>
      [label, value.replace(/ /g, "\u00a0").replace(/,\u00a0/g, ", ").replace(/\u00a0\(/g, " (")]);
    fillPairs(this.table, rows, { plainText: true });
    this.table.hidden = false;
    this.note.hidden = true;
    this.foot.textContent = hereFoot(answer, nowS, fake);
    this.foot.hidden = false;
    this.place();
  }

  /** The card with one sentence instead of the weather: waiting, paused or failed. */
  private showWords(words: string, phase: HerePhase): void {
    this.phase = phase;
    this.card.classList.add("is-message");
    this.name.textContent = "Weather here";
    this.kind.textContent = "";
    this.kind.hidden = true;
    this.table.hidden = true;
    this.note.textContent = words;
    this.note.hidden = false;
    this.foot.hidden = true;
    this.place();
  }

  private place(): void {
    this.kind.hidden = this.kind.textContent === "";
    const corner = this.map.getContainer().getBoundingClientRect();
    this.card.hidden = false;
    this.card.setAttribute("aria-hidden", "false");
    // Inside the map's own box: not over the toolbars, the markets ribbon or the strips around it.
    if (!placeBeside(this.card, corner.left + this.latest.x, corner.top + this.latest.y, corner)) this.hideCard();
  }

  private hideCard(): void {
    this.card.hidden = true;
    this.card.setAttribute("aria-hidden", "true");
    window.clearInterval(this.ageTimer);
    this.ageTimer = undefined;
  }

  /** Card away, timers stopped, any question given up; the resting place is kept (see Esc). */
  private stop(): void {
    window.clearTimeout(this.restTimer);
    window.clearTimeout(this.waitTimer);
    window.clearTimeout(this.retryTimer);
    this.restTimer = this.waitTimer = this.retryTimer = undefined;
    if (this.asking) {
      this.asking.abort();
      this.asking = null;
    }
    this.seq++;
    this.phase = "idle";
    this.shownAnswer = null;
    this.hideCard();
  }

  /** As stop(), and the pointer must come to rest anew. */
  private reset(): void {
    if (this.phase === "idle" && !this.rest) return;
    this.stop();
    this.rest = null;
  }
}
