// The tracking strip and the card's cross (docs/ARCHITECTURE.md, "The new look, stage R1"; DESIGN.md 4.2).
//
// - The strip (#tracking) stands over the top of the side panel whenever the panel is open and has come to rest
//   (not while it slides in; at once gone when it starts to slide out). Line 1 names what is tracked ("Tracking
//   SILVER HARMONY", or "Nothing tracked"); line 2 says whether the map follows it, with Center (while the map has
//   let go: ui/centerbutton.ts decides when it shows) and Stop (while something is tracked: ui/details.ts presses
//   it). The words are followlogic.ts's trackingLines().
// - The cross (#dock-close) at the head of the panel closes the card on show: a camera, a race, a hazard, the
//   outbreaks list, a port or airport, a country, a fire or an ash warning. It never stops tracking, so it is not
//   shown on the tracked ship's or plane's own card (Stop stands just above it), nor on the News tab (which has
//   its own cross until stage R3a).
//
// Nothing here moves the map or tracks anything: it reads the bus and the panel's own attributes.

import { bus } from "../bus";
import { objectName, trackingLines } from "../followlogic";
import { closeCamera } from "./camerapanel";
import { closeHazard } from "./hazardpanel";
import { closeInfra } from "./infrapanel";
import { byId, watch } from "./kit";
import { closeOutbreaks } from "./outbreakpanel";
import { closeRace } from "./racepanel";
import { closeSpacePanel } from "./spacepanel";
import { hideTooltip } from "./tooltip";

/** What closes the card on show, by the panel's form (#details data-form). The tracked thing's own card has none. */
const CLOSERS: Record<string, () => boolean> = {
  camera: closeCamera,
  race: closeRace,
  hazard: closeHazard,
  outbreaks: closeOutbreaks,
  infra: closeInfra,
  country: () => {
    if (!bus.latest("country:select")) return false;
    bus.emit("country:select", null);
    return true;
  },
  space: closeSpacePanel,
};

/** What a control is, for the keyboard: something it can land on. */
const FOCUSABLE = 'button, a[href], input, select, textarea, [tabindex="0"]';

let probeNow: () => TrackingNow = () => ({
  shown: false, state: "none", label: "", name: "", words: "", stop: false, center: false, cross: false,
});

/** How the strip and the cross stand: for tests and the console (window.__maats.tracking). */
export interface TrackingNow {
  shown: boolean;
  state: "none" | "following" | "free";
  label: string;
  name: string;
  words: string;
  stop: boolean;
  center: boolean;
  cross: boolean;
}

export const trackingProbe = {
  now: (): TrackingNow => probeNow(),
};

/** The card on show in the side panel closes (the cross does this). False when there is none the cross closes. */
export function closeTopCard(): boolean {
  const form = document.getElementById("details")?.dataset.form ?? "object";
  return CLOSERS[form]?.() ?? false;
}

/** Called once by ui/index.ts, after the details panel and the Center button. */
export function initTracking(): void {
  const strip = byId("tracking");
  const icon = byId<SVGUseElement>("tracking-icon");
  const label = byId("tracking-label");
  const nameLine = byId("tracking-name");
  const words = byId("tracking-words");
  const stop = byId<HTMLButtonElement>("details-stop");
  const center = byId<HTMLButtonElement>("map-center");
  const panel = byId("details");
  const cross = byId<HTMLButtonElement>("dock-close");

  const write = (node: HTMLElement, text: string): void => {
    if (node.textContent !== text) node.textContent = text;
  };

  /** The lines, the state and Stop, from what the bus says now. */
  function fill(): void {
    const selection = bus.latest("fleet:select") ?? null;
    if (selection === null) {
      const lines = trackingLines(null);
      write(label, lines.label);
      write(nameLine, lines.name);
      write(words, lines.words);
      strip.dataset.state = "none";
      // Stop goes from under the keyboard (it was pressed): the keyboard goes to the map, as after Esc.
      if (!stop.hidden && document.activeElement === stop) toMap();
      stop.hidden = true;
      return;
    }
    const { id } = selection;
    const named = bus.latest("tracking:named");
    const camera = bus.latest("fleet:camera");
    const free = camera != null && camera.id === id;
    const name = named && named.id === id ? named.name : objectName(id, free ? camera.name : null);
    const hidden = bus.latest("fleet:counts")?.hiddenTracked === id;
    const lines = trackingLines({ name, following: !free, hidden });
    write(label, lines.label);
    write(nameLine, lines.name);
    write(words, lines.words);
    strip.dataset.state = free ? "free" : "following";
    const href = `#i-${id.startsWith("p:") ? "plane" : "ship"}`;
    if (icon.getAttribute("href") !== href) icon.setAttribute("href", href);
    stop.hidden = false;
  }

  /** The strip shows while the panel is open and at rest; the cross while a card it closes is on show. */
  function place(): void {
    const open = !panel.hidden;
    const shown = open && panel.dataset.slide !== "in";
    if (strip.hidden === shown) strip.hidden = !shown;
    const crossShown = open && panel.dataset.tab === "details" && panel.dataset.has === "true"
      && (panel.dataset.form ?? "object") in CLOSERS;
    if (cross.hidden === crossShown) {
      // Going from under the keyboard: the keyboard goes where a press would have sent it.
      if (!crossShown && document.activeElement === cross) moveFocus();
      cross.hidden = !crossShown;
    }
  }

  function toMap(): void {
    document.querySelector<HTMLElement>("#map canvas.maplibregl-canvas")?.focus({ preventScroll: true });
  }

  /** After the cross: to the first control of the card now on show, else to the map. */
  function moveFocus(): void {
    const next = panel.hidden ? null : [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)].find((node) =>
      node !== cross && !node.closest("#dock-tabs") && node.checkVisibility({ visibilityProperty: true }));
    if (next) next.focus({ preventScroll: true });
    else toMap();
  }

  for (const event of ["fleet:select", "tracking:named", "fleet:camera", "fleet:counts"] as const) watch(event, fill);
  new MutationObserver(place).observe(panel, {
    attributes: true, attributeFilter: ["hidden", "data-slide", "data-tab", "data-form", "data-has"],
  });
  fill();
  place();

  cross.addEventListener("click", () => {
    const fromKeyboard = document.activeElement === cross;
    hideTooltip();
    closeTopCard();
    if (!fromKeyboard) return;
    // The panel has its new card (or has closed) once its attributes have settled: a frame later.
    requestAnimationFrame(() => {
      if (document.activeElement === cross || document.activeElement === document.body) moveFocus();
    });
  });

  probeNow = () => ({
    shown: !strip.hidden,
    state: (strip.dataset.state ?? "none") as TrackingNow["state"],
    label: label.textContent ?? "",
    name: nameLine.textContent ?? "",
    words: words.textContent ?? "",
    stop: !stop.hidden,
    center: !center.hidden,
    cross: !cross.hidden,
  });
}
