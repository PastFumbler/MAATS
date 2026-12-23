// The Settings panel (docs/ARCHITECTURE.md, "Settings panel"): the gear at the
// foot of the right toolbar, and a window in the middle of the app's window,
// over everything else, with eight tabs: Display, Ships, News, Hazards,
// Cameras, Your keys, Data, About. It brings together the switches that
// already exist, the user's own keys and the data on this PC. The rules and
// the words are in settingslogic.ts.
//
// - The rest is dimmed behind it (#settings-backdrop): the map, the tracking,
//   the feeds, the details panel and the ribbon carry on underneath, but take
//   no pointer; the map does not move under it. A click outside it, Esc, its
//   cross, the gear's keys (, and Ctrl+,) close it.
// - The keyboard stays inside while it is open (Tab and Shift+Tab go round
//   it), and goes back to where it was opened from when it closes.
// - A switch takes effect at once and says so beside itself ("Saved" for two
//   seconds, or the engine's own sentence when it refused). There is no Save
//   button except for keys.
// - A key goes from the page to the engine, never back. A key box is a
//   password box; it is emptied the moment the engine answers a Save or a
//   Test, whatever the answer, and whenever the panel closes. The page never
//   puts a key into it, logs one or keeps one: it never has one again.
// - Opening the panel asks the engine only. A service is asked only when the
//   user presses Test (or Save of an Open Waters token, which tests first),
//   Download place lists, or a Download button of the Map library (maplibrary.ts).
// - Never two windows over each other: opening Settings closes the ship
//   filter, the credits panel, a market chart, What's new and a ring menu;
//   opening the filter, the credits, What's new or the tour closes Settings.
//
// Every word is put in as plain text, including the names that come from the engine.

import { api, EngineSaid } from "../api";
import { bus } from "../bus";
import { switchCameraSource } from "../camlogic";
import {
  choosePlatesPack, chooseStreetPack, fallbackWords, GET_SATELLITE_WORDS, GET_SEABED_WORDS, GET_TERRAIN_WORDS, NOT_FOR_NAVIGATION_WORDS,
  serverFallbackIn,
} from "../maplibrarylogic";
import { platesKeyWords, platesStateWords, PLATES_WORDS } from "../plateslogic";
import { saveSettingsNow } from "../net";
import type { KeyName, KeyRow, PlacesJob, Settings, SourceStatus, Storage } from "../protocol";
import {
  asksFirst, cleanJobAnswer, cleanKeyAnswer, cleanKeyList, cleanStorage, clearWords, CONFIRM_BUTTON, CONFIRM_MS, fileCount, filterStateWords, HAZARD_OPT_IN_NOTE, isSection,
  jobWords, KEY_PLACES,
  keyStateWords, newsGroups, PLACES_ABOUT_WORDS, PLACES_WAITING_WORDS, placesWords, RELOAD_AFTER_MS,
  RELOAD_MARK, RELOAD_VIEW, SAID_FOR_MS, saveWaits, SECTIONS, switchHazards, switchNews, TEST_EVERY_MS, viewNote, waitFromSentence,
  waitWords, WINDY_SAVED_WORDS, windowsSize,
} from "../settingslogic";
import type { KeyPlace, NewsSourceRow, Section } from "../settingslogic";
import { COUNTRIES_WORDS, countriesKeyWords, countriesWords, countryHeard, needsLists } from "../countrylogic";
import { closeCredits } from "./creditspanel";
import { closeShipFilter, openShipFilter } from "./filters";
import { ago, count } from "./format";
import { byId, el, icon, watch } from "./kit";
import { initMapLibrary } from "./maplibrary";
import { initServerMaps } from "./servermaps";
import { initFavouritesData } from "./favouritesdata";
import { chooseStyle, STYLE_IDS, styleAvailable, styleShown } from "./mapbar";
import { closeMarketChart } from "./marketchart";
import { showTopicBoxes } from "./newstopics";
import { slidePanel } from "./slide";
import { setTip } from "./tooltip";
import { closeWhatsNew } from "./whatsnew";
import { cleanTldrModels, modelOption, modelStateWords, sourcesWords } from "../tldrlogic";
import { briefingModelWords, DAILY_NOTE, dailyChoices, MODE_CHOICES } from "../briefinglogic";
import { AREA_SUMMARIES_NOTE } from "../watchedareaslogic";
import { BUSY_RINGS_NOTE } from "../busymaplogic";
import type { TldrModels } from "../protocol";
import { NOTE_HEAD, noteAgreed, noteWords } from "./youtubenote";

const STATE_WORDS: Record<SourceStatus["state"], string> = {
  off: "off", connecting: "connecting", live: "live", stale: "old list", error: "error",
};
/** The words beside a refusal that came with no sentence, and when the engine could not be reached. */
const NO_ENGINE = "Could not reach the engine. Nothing was changed.";
const FILTER_TIP = "Choose which ships to show: flag, type, registered in, AIS class";
const FILTER_OFF_TIP = "Switch on Ships to filter them";
/** How often the Data tab asks how a place-list download is getting on. */
const JOB_ASK_MS = 1000;
/** The window rises a little into place in the middle, and sinks as it goes (ui/slide.ts); the dim only fades. */
const PANEL_SLIDE = { side: "bottom", rem: 1.5 } as const;
const BACKDROP_SLIDE = { side: "bottom", rem: 0 } as const;
/** What can take the keyboard (tabStops: the reachable ones of them). */
const TABBABLE = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

let toggleImpl: (byKeyboard: boolean) => void = () => { /* not ready yet */ };
let openImpl: (section: Section | undefined, byKeyboard: boolean) => void = () => { /* not ready yet */ };
let closeImpl: () => boolean = () => false;
let escapeImpl: () => boolean = () => false;
let isOpenImpl: () => boolean = () => false;
let libraryImpl: (byKeyboard: boolean) => void = () => { /* not ready yet */ };
let partImpl: (part: string, byKeyboard: boolean) => void = () => { /* not ready yet */ };
let countriesImpl: (byKey: boolean) => void = () => { /* not ready yet */ };
let platesImpl: (byKey: boolean) => void = () => { /* not ready yet */ };

/**
 * The key Y: the Countries switch of Settings, Display, on or off (saved at once, as the switch itself); the map's
 * line says which, since the switch is mostly out of sight.
 */
export function toggleCountries(): void {
  countriesImpl(true);
}

/**
 * The key E: the Tectonic plates switch of Settings, Display, on or off (saved at once, as the switch itself); the
 * map's line says which, or where to get the plates' map when it is not installed.
 */
export function togglePlates(): void {
  platesImpl(true);
}

/** `,` and `Ctrl+,` (and the gear): opens or closes the panel. */
export function toggleSettings(byKeyboard = false): void {
  toggleImpl(byKeyboard);
}

/** Opens the panel (at that tab, when one is named); never closes it. */
export function openSettings(section?: Section, byKeyboard = false): void {
  openImpl(section, byKeyboard);
}

/**
 * The toolbar's Maps button, the L key and the "No map installed" note: opens
 * the panel (never closes it) on the Data tab, scrolled to its top, the Map
 * library, with the keyboard focus on the library's heading.
 */
export function openMapLibrary(byKeyboard = false): void {
  libraryImpl(byKeyboard);
}

/**
 * Opens the panel (never closes it) on the Data tab, with that part of the data folder's list (its `data-part`,
 * such as "favourites") scrolled into sight: at once when the list is there, else as soon as the engine has told of
 * it (the first time a page opens the tab, the list comes a moment later).
 */
export function openSettingsAtPart(part: string, byKeyboard = false): void {
  partImpl(part, byKeyboard);
}

/** Closes the panel if it is open. True if it was. */
export function closeSettings(): boolean {
  return closeImpl();
}

/**
 * Esc while the panel is open (wherever the keyboard is): a key box with text in it that has the keyboard is
 * emptied (and nothing else happens), else the panel closes. True if it acted.
 */
export function settingsEscape(): boolean {
  return escapeImpl();
}

/** Whether the panel is open (the window in the middle, over everything else). */
export function settingsOpen(): boolean {
  return isOpenImpl();
}

/** The words of a refusal: the engine's own sentence, or what is known without one. */
function refusalWords(error: unknown): string {
  if (error instanceof EngineSaid) return error.sentence ?? `The engine refused this (${error.status}).`;
  return NO_ENGINE;
}

function setText(node: HTMLElement, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}

/** A switch as the camera list of the bottom strip has it: a button with role="switch". */
function makeSwitch(label: string): HTMLButtonElement {
  const button = el("button", "setting-switch");
  button.type = "button";
  button.setAttribute("role", "switch");
  button.setAttribute("aria-label", label);
  button.append(el("span", "switch-track"), el("span", "switch-word"));
  button.querySelector(".switch-track")!.setAttribute("aria-hidden", "true");
  setSwitch(button, false);
  return button;
}

function setSwitch(button: HTMLElement, on: boolean): void {
  if (button.getAttribute("aria-checked") !== String(on)) button.setAttribute("aria-checked", String(on));
  const word = button.querySelector<HTMLElement>(".switch-word");
  if (word) setText(word, on ? "On" : "Off");
}

/** A state light: its shape, its word, and how old the newest answer is. */
function setLight(light: HTMLElement, state: SourceStatus["state"], facts: string): void {
  const key = `${state}|${facts}`;
  if (light.dataset.shown === key) return;
  light.dataset.shown = key;
  light.replaceChildren(icon(`state-${state}`), el("span", "source-state", STATE_WORDS[state]));
  if (facts) light.append(el("span", "setting-facts", facts));
}

/**
 * Keeps a list's rows in the order given, changing them in place: a row (and
 * the switch the keyboard is on, and its "Saved" line) survives the status
 * messages that arrive every second.
 */
function syncRows<T>(list: HTMLElement, items: readonly T[], attribute: string, keyOf: (item: T) => string,
  make: (item: T) => HTMLElement, update: (row: HTMLElement, item: T) => void): void {
  const known = new Map<string, HTMLElement>();
  for (const child of [...list.children] as HTMLElement[]) {
    const key = child.getAttribute(attribute);
    if (key !== null) known.set(key, child);
  }
  let at = 0;
  for (const item of items) {
    const key = keyOf(item);
    let row = known.get(key);
    known.delete(key);
    if (!row) {
      row = make(item);
      row.setAttribute(attribute, key);
    }
    update(row, item);
    if (list.children[at] !== row) list.insertBefore(row, list.children[at] ?? null);
    at++;
  }
  for (const row of known.values()) row.remove();
}

/** What a key row is made of. */
interface KeyUi {
  place: KeyPlace;
  li: HTMLLIElement;
  state: HTMLElement;
  input: HTMLInputElement | null;
  /** The second box: the service's address, for a key pasted alone (Server maps only). */
  address: HTMLInputElement | null;
  /** Server maps only: how the user's server stands now, in the engine's words (never its address). */
  server: HTMLElement | null;
  show: HTMLButtonElement | null;
  test: HTMLButtonElement | null;
  save: HTMLButtonElement | null;
  remove: HTMLButtonElement;
  confirm: HTMLElement;
  confirmYes: HTMLButtonElement;
  confirmNo: HTMLButtonElement;
  said: HTMLElement;
  /** What the engine last said of this key (never the key). */
  row: KeyRow | null;
  /** A request about this key is on its way. */
  busy: boolean;
  /** No test before this moment (performance.now()). */
  testAfter: number;
  /** Until this moment the Test button's last answer was "accepted": the same token may be saved at once. */
  acceptedUntil: number;
  /** The line that counts down the 30-second wait (rows with a key box only). */
  wait: HTMLElement | null;
  timer: number;
}

export function initSettings(): void {
  const gear = byId<HTMLButtonElement>("settings-open");
  const panel = byId("settings-panel");
  const backdrop = byId("settings-backdrop");
  const closer = byId<HTMLButtonElement>("settings-close");
  const tablist = byId("settings-tabs");
  const tabs = [...tablist.querySelectorAll<HTMLButtonElement>('button[role="tab"]')];
  const bodies = new Map<Section, HTMLElement>(SECTIONS.map((section) => [section, byId<HTMLElement>(`settings-${section}`)]));

  // Display
  const styleGroup = byId("settings-style");
  const styleButtons = [...styleGroup.querySelectorAll<HTMLButtonElement>("button[data-style]")];
  const styleNone = byId("settings-style-none");
  const styleSaid = byId("settings-style-said");
  const terrainMissing = byId("settings-style-terrain");
  const terrainGet = byId<HTMLButtonElement>("settings-style-get");
  const contoursSwitch = byId<HTMLButtonElement>("settings-contours");
  const tintsSwitch = byId<HTMLButtonElement>("settings-tints");
  byId("settings-style-terrain-note").textContent = GET_TERRAIN_WORDS;
  // The Satellite look is listed too; without its map it says where to get it (docs/ARCHITECTURE.md, "Satellite
  // (Map library)").
  const satelliteMissing = byId("settings-style-satellite");
  const satelliteGet = byId<HTMLButtonElement>("settings-style-satellite-get");
  byId("settings-style-satellite-note").textContent = GET_SATELLITE_WORDS;
  // The Seabed look is listed too; without its map it says where to get it (docs/ARCHITECTURE.md, "Seabed (Map
  // library)"). Its depth contours, and the sea floor under Terrain's land, are switches of their own.
  const seabedMissing = byId("settings-style-seabed");
  const seabedGet = byId<HTMLButtonElement>("settings-style-seabed-get");
  byId("settings-style-seabed-note").textContent = GET_SEABED_WORDS;
  const terrainSeabedSwitch = byId<HTMLButtonElement>("settings-terrain-seabed");
  const depthContoursSwitch = byId<HTMLButtonElement>("settings-seabed-contours");
  byId("settings-seabed-note").textContent = `For the Seabed look, which needs a seabed map. ${NOT_FOR_NAVIGATION_WORDS}`;
  // Tectonic plates (docs/ARCHITECTURE.md, "Tectonic plates (Map library)").
  const platesSwitch = byId<HTMLButtonElement>("settings-plates-switch");
  byId("settings-plates-words").textContent = PLATES_WORDS;
  const platesState = byId("settings-plates-state");
  const platesGet = byId<HTMLButtonElement>("settings-plates-get");
  const countriesSwitch = byId<HTMLButtonElement>("settings-countries-switch");
  byId("settings-countries-words").textContent = COUNTRIES_WORDS;
  const countriesState = byId("settings-countries-state");
  const countriesGet = byId<HTMLButtonElement>("settings-countries-get");
  const unitsGroup = byId("settings-units");
  const unitButtons = [...unitsGroup.querySelectorAll<HTMLButtonElement>("button[data-units]")];
  const unitsSaid = byId("settings-units-said");
  // Ships
  const filterState = byId("settings-filter-state");
  const filterOpen = byId<HTMLButtonElement>("settings-filter-open");
  // News
  const alertsSwitch = byId<HTMLButtonElement>("settings-news-alerts");
  const alertsSaid = alertsSwitch.parentElement!.querySelector<HTMLElement>(".setting-said")!;
  const newsList = byId("settings-news-list");
  const newsNone = byId("settings-news-none");
  const newsLayer = byId("settings-news-layer");
  const newsTopics = byId("settings-news-topics");
  // The TL;DR (docs/ARCHITECTURE.md, "TL;DR in a news item"): the local AI's models are asked only when this tab is shown.
  const tldrSwitch = byId<HTMLButtonElement>("settings-tldr");
  const tldrSaid = tldrSwitch.parentElement!.querySelector<HTMLElement>(".setting-said")!;
  const tldrAiSwitch = byId<HTMLButtonElement>("settings-tldr-ai");
  const tldrAiSaid = tldrAiSwitch.parentElement!.querySelector<HTMLElement>(".setting-said")!;
  const tldrModel = byId<HTMLSelectElement>("settings-tldr-model");
  const tldrModelSaid = byId("settings-tldr-model-row").querySelector<HTMLElement>(".setting-said")!;
  const tldrState = byId("settings-tldr-state");
  const tldrSources = byId("settings-tldr-sources");
  // The World briefing's rows, under the TL;DR's (docs/ARCHITECTURE.md, "World briefing (part 2)").
  const briefingMode = byId<HTMLSelectElement>("settings-briefing-mode");
  const briefingModeSaid = byId("settings-briefing-mode-row").querySelector<HTMLElement>(".setting-said")!;
  const briefingDaily = byId<HTMLSelectElement>("settings-briefing-daily");
  const briefingDailySaid = byId("settings-briefing-daily-row").querySelector<HTMLElement>(".setting-said")!;
  const briefingModel = byId("settings-briefing-model");
  let briefingDailyKey = "";
  setText(byId("settings-briefing-daily-note"), DAILY_NOTE);
  // Watched areas' summaries when the app opens (docs/ARCHITECTURE.md, "Watched areas (part 2)"), beside the briefing.
  const areaSummariesSwitch = byId<HTMLButtonElement>("settings-area-summaries");
  const areaSummariesSaid = byId("settings-area-summaries-row").querySelector<HTMLElement>(".setting-said")!;
  setText(byId("settings-area-summaries-note"), AREA_SUMMARIES_NOTE);
  // Busy places on the map (docs/ARCHITECTURE.md, "Busy places on the map"): the rings' one switch.
  const busyRingsSwitch = byId<HTMLButtonElement>("settings-busy-rings");
  const busyRingsSaid = byId("settings-busy-rings-row").querySelector<HTMLElement>(".setting-said")!;
  setText(byId("settings-busy-rings-note"), BUSY_RINGS_NOTE);
  briefingMode.replaceChildren(...MODE_CHOICES.map(([value, words]) => {
    const option = el("option", "", words);
    option.value = value;
    return option;
  }));
  let tldrModels: TldrModels | null = null;
  let tldrAsking = false;
  let tldrOptionsKey = "";
  const hazardsList = byId("settings-hazards-list");
  const hazardsNone = byId("settings-hazards-none");
  const hazardsLayer = byId("settings-hazards-layer");
  // Cameras
  const cameraList = byId("settings-camera-list");
  const camerasNone = byId("settings-cameras-none");
  const camerasLayer = byId("settings-cameras-layer");
  const youtubeState = byId("settings-youtube-state");
  const youtubeShow = byId<HTMLButtonElement>("settings-youtube-show");
  const youtubeAsk = byId<HTMLButtonElement>("settings-youtube-ask");
  const youtubeSaid = byId("settings-youtube-said");
  const youtubeNote = byId("settings-youtube-note");
  // Your keys
  const keyList = byId("settings-key-list");
  const keysProblem = byId("settings-keys-problem");
  // Data (the Map library builds its own part: maplibrary.ts)
  const placesState = byId("settings-places-state");
  const placesWaiting = byId("settings-places-waiting");
  const placesGet = byId<HTMLButtonElement>("settings-places-get");
  const placesProgress = byId<HTMLProgressElement>("settings-places-progress");
  const placesLine = byId("settings-places-line");
  const folder = byId("settings-folder");
  const folderOpen = byId<HTMLButtonElement>("settings-folder-open");
  const folderSaid = byId("settings-folder-said");
  const storageProblem = byId("settings-storage-problem");
  const caches = byId("settings-caches");
  // About
  const version = byId("settings-version");
  const creditsButton = byId<HTMLButtonElement>("settings-credits");
  const projectButton = byId<HTMLButtonElement>("settings-project");
  const tourButton = byId<HTMLButtonElement>("settings-tour");
  const whatsNewButton = byId<HTMLButtonElement>("settings-whats-new");
  const aboutSaid = byId("settings-about-said");

  byId("settings-places-about").textContent = PLACES_ABOUT_WORDS;
  placesWaiting.textContent = PLACES_WAITING_WORDS;

  let open = false;
  /** The tab in front: remembered while the page lives (Display at the start of the app). */
  let section: Section = "display";
  /** Who asked for the panel: the keyboard goes back there when it closes. */
  let opener: HTMLElement | null = null;
  /** The part of the data folder's list asked for (openSettingsAtPart), until it is in sight. */
  let wantedPart: string | null = null;
  /** The last thing inside the panel that had the keyboard: a focus that strays out comes back to it. */
  let lastInside: HTMLElement | null = null;
  /** A map style chosen here and not yet confirmed by the engine's answer. */
  let styleWished: Settings["map_style"] | null = null;
  /** News and camera switches whose change is on its way: their wished position, by source id. */
  const newsWished = new Map<string, boolean>();
  const cameraWished = new Map<string, boolean>();
  const hazardsWished = new Map<string, boolean>();
  let storage: Storage | null = null;
  let job: PlacesJob | null = null;
  let jobTimer = 0;
  /** How many times the keys were asked for: an older answer never overwrites a newer one. */
  let keysAsked = 0;
  /** The Map library: the rows, the downloads, Remove (maplibrary.ts). */
  const library = initMapLibrary(() => open && section === "data");
  /** Maps from your server: one block in the Map library (servermaps.ts), moved whole when the layout changes. */
  const serverMaps = initServerMaps({
    isFront: () => open && section === "data",
    openKeys: (byKeyboard) => openImpl("keys", byKeyboard),
    download: (id) => library.download(id),
    jobStarted: () => library.shown(),
  });
  /** Export and import of the favourites: one block under "On this PC" (favouritesdata.ts), moved whole. */
  const favouritesData = initFavouritesData({
    changed: () => {
      if (open && section === "data") void loadStorage();
    },
  });

  // ---------------------------------------------------------------- said lines

  const saidTimers = new WeakMap<HTMLElement, number>();

  /** Says something beside a control: for `forMs`, or until something else is said there. */
  function say(target: HTMLElement, words: string, refused = false, forMs = 0): void {
    clearTimeout(saidTimers.get(target));
    setText(target, words);
    target.classList.toggle("is-refused", refused);
    if (forMs > 0) {
      saidTimers.set(target, window.setTimeout(() => {
        if (target.textContent === words) setText(target, "");
      }, forMs));
    }
  }

  /** Saves a change of the settings now, and says how it went beside the control. */
  async function saveNow(patch: Partial<Settings>, said: HTMLElement): Promise<boolean> {
    say(said, "Saving");
    try {
      await saveSettingsNow(patch);
      say(said, "Saved", false, SAID_FOR_MS);
      return true;
    } catch (error) {
      say(said, refusalWords(error), true);
      return false;
    }
  }

  // ---------------------------------------------------------------- Display

  // Only a vector pack is a street map (docs/ARCHITECTURE.md, "Map library").
  const mapInstalled = (): boolean => chooseStreetPack(bus.latest("state")?.packs) !== undefined;

  function renderDisplay(): void {
    const state = bus.latest("state");
    // The look the map draws (Operations while Satellite, Terrain or Seabed falls back for want of its map).
    const style = styleShown();
    const installed = mapInstalled();
    for (const button of styleButtons) {
      button.setAttribute("aria-checked", String(button.dataset.style === style));
      button.disabled = !installed || !styleAvailable(button.dataset.style as Settings["map_style"]);
    }
    styleNone.hidden = installed;
    // Every look is listed; one whose map is missing says where to get it.
    satelliteMissing.hidden = !installed || styleAvailable("satellite");
    terrainMissing.hidden = !installed || styleAvailable("terrain");
    seabedMissing.hidden = !installed || styleAvailable("seabed");
    setSwitch(contoursSwitch, state?.settings.terrain_contours !== false);
    setSwitch(tintsSwitch, state?.settings.terrain_tints !== false);
    setSwitch(terrainSeabedSwitch, state?.settings.terrain_seabed !== false);
    setSwitch(depthContoursSwitch, state?.settings.seabed_contours !== false);
    setSwitch(platesSwitch, state?.settings.plates === true);
    sayPlates();
    setSwitch(countriesSwitch, state?.settings.countries === true);
    const units = state?.settings.units ?? "metric";
    for (const button of unitButtons) button.setAttribute("aria-checked", String(button.dataset.units === units));
    if (styleWished !== null && state?.settings.map_style === styleWished) {
      styleWished = null;
      say(styleSaid, "Saved", false, SAID_FOR_MS);
    }
  }

  function pickStyle(button: HTMLButtonElement): void {
    const id = button.dataset.style as Settings["map_style"];
    if (!STYLE_IDS.includes(id) || !mapInstalled() || !styleAvailable(id)) return;
    // The toolbar's own choice: the map, the toolbar and this list all follow "style:set".
    styleWished = id;
    chooseStyle(id);
    if (bus.latest("state")?.settings.map_style === id) {
      styleWished = null;
      say(styleSaid, "Saved", false, SAID_FOR_MS);
    } else {
      say(styleSaid, "Saving");
    }
    renderDisplay();
  }

  function pickUnits(button: HTMLButtonElement): void {
    const units = button.dataset.units as Settings["units"];
    if (bus.latest("state")?.settings.units === units) return;
    for (const one of unitButtons) one.setAttribute("aria-checked", String(one === button));
    void saveNow({ units }, unitsSaid).then(renderDisplay);
  }

  /** Arrow keys move the choice inside a radio group. */
  function radioKeys(group: HTMLElement, buttons: HTMLButtonElement[], pick: (button: HTMLButtonElement) => void): void {
    group.addEventListener("keydown", (event) => {
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
      const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
      if (step === undefined || at < 0) return;
      event.preventDefault();
      const next = buttons[(at + step + buttons.length) % buttons.length]!;
      if (next.disabled) return;
      next.focus();
      pick(next);
    });
  }
  for (const button of styleButtons) button.addEventListener("click", () => pickStyle(button));
  for (const button of unitButtons) button.addEventListener("click", () => pickUnits(button));
  // The Terrain look's switches and the Seabed look's: saved at once, the map follows the state (map.ts).
  for (const [flip, key] of [[contoursSwitch, "terrain_contours"], [tintsSwitch, "terrain_tints"],
    [terrainSeabedSwitch, "terrain_seabed"], [depthContoursSwitch, "seabed_contours"]] as const) {
    const said = flip.parentElement!.querySelector<HTMLElement>(".setting-said")!;
    flip.addEventListener("click", () => {
      const on = bus.latest("state")?.settings[key] !== false;
      setSwitch(flip, !on);
      void saveNow({ [key]: !on } as Partial<Settings>, said).then(renderDisplay);
    });
  }
  // Countries (docs/ARCHITECTURE.md, "Countries"): saved at once, countries.ts follows the state; the line under it
  // says how many are drawn, or why none (the place lists are not on this PC: a button opens the Data tab).
  const countriesFlipSaid = countriesSwitch.parentElement!.querySelector<HTMLElement>(".setting-said")!;
  countriesImpl = (byKey: boolean): void => {
    const state = bus.latest("state");
    if (!state) return;
    const on = state.settings.countries === true;
    setSwitch(countriesSwitch, !on);
    if (byKey) bus.emit("map:note", { words: countriesKeyWords(!on) });
    void saveNow({ countries: !on }, countriesFlipSaid).then(renderDisplay);
  };
  countriesSwitch.addEventListener("click", () => countriesImpl(false));
  // Tectonic plates: saved at once, plates.ts follows the state; without the plates' map, the line under the
  // switch (and the map's line, for the key) says where to get it.
  const platesFlipSaid = platesSwitch.parentElement!.querySelector<HTMLElement>(".setting-said")!;
  const platesInstalled = (): boolean => choosePlatesPack(bus.latest("state")?.packs) !== undefined;
  function sayPlates(): void {
    const on = bus.latest("state")?.settings.plates === true;
    setText(platesState, platesStateWords(on, platesInstalled()));
    platesGet.hidden = !on || platesInstalled();
  }
  platesImpl = (byKey: boolean): void => {
    const state = bus.latest("state");
    if (!state) return;
    const on = state.settings.plates === true;
    setSwitch(platesSwitch, !on);
    if (byKey) bus.emit("map:note", { words: platesKeyWords(!on, platesInstalled()) });
    void saveNow({ plates: !on }, platesFlipSaid).then(renderDisplay);
  };
  platesSwitch.addEventListener("click", () => platesImpl(false));
  bus.on("plates:shown", sayPlates);
  platesGet.addEventListener("click", (event) => openImpl("data", event.detail === 0));
  // A country chosen on the map, or let go: said to a screen reader (the map alone shows it).
  const countryHeardLine = byId("country-heard");
  let countryBefore: { key: string; name: string } | null = null;
  bus.on("country:select", (chosen) => {
    if (chosen?.key === countryBefore?.key) return;
    setText(countryHeardLine, countryHeard(chosen, countryBefore));
    countryBefore = chosen;
  });
  const sayCountries = (): void => {
    const shown = bus.latest("countries:shown") ?? { state: "off" as const, count: 0 };
    setText(countriesState, countriesWords(shown.state, shown.count));
    countriesGet.hidden = !needsLists(shown.state);
  };
  bus.on("countries:shown", sayCountries);
  sayCountries();
  countriesGet.addEventListener("click", (event) => openImpl("data", event.detail === 0));
  satelliteGet.addEventListener("click", (event) => openImpl("data", event.detail === 0));
  terrainGet.addEventListener("click", (event) => openImpl("data", event.detail === 0));
  seabedGet.addEventListener("click", (event) => openImpl("data", event.detail === 0));
  // Said once, beside the looks too, when the chosen look's map is missing (ui/mapbar.ts says it in the toolbar).
  let fallbackSaid = false;
  bus.on("map:look", (look) => {
    if (open && section === "display") renderDisplay();
    if (!look.fellBack || fallbackSaid) return;
    const server = serverFallbackIn(bus.latest("state")?.sources);
    if (server === "waiting") return;          // its maps may yet come (ui/mapbar.ts says the same)
    fallbackSaid = true;
    say(styleSaid, fallbackWords(look.wanted, server === "away"), false, SAID_FOR_MS * 4);
  });
  radioKeys(styleGroup, styleButtons, pickStyle);
  radioKeys(unitsGroup, unitButtons, pickUnits);

  // ---------------------------------------------------------------- Ships

  function renderShips(): void {
    const state = bus.latest("state");
    const shipsOn = state?.layers.ships ?? false;
    const counts = bus.latest("fleet:counts");
    const filter = bus.latest("ship-filter:set") ?? {};
    setText(filterState, filterStateWords(filter, shipsOn, counts?.ships ?? 0, counts?.shipsHeld ?? 0));
    filterOpen.disabled = !shipsOn;
    const tip = shipsOn ? FILTER_TIP : FILTER_OFF_TIP;
    if (filterOpen.dataset.tip !== tip) setTip(filterOpen, tip);
  }

  filterOpen.addEventListener("click", (event) => {
    const keyboard = event.detail === 0;
    // Settings goes first, so that the filter's own way back leads to where Settings was asked for.
    setOpen(false);
    openShipFilter(keyboard);
  });

  // ---------------------------------------------------------------- News

  function makeSourceRow(name: string): HTMLLIElement {
    const li = el("li", "setting-row source-row");
    const head = el("div", "source-row-head");
    head.append(el("span", "setting-name", name), el("span", "setting-light"));
    li.append(head, makeSwitch(`Use ${name}`), el("p", "setting-note"), el("p", "setting-said"));
    li.querySelector(".setting-said")!.setAttribute("role", "status");
    return li;
  }

  function updateNewsRow(li: HTMLElement, row: NewsSourceRow): void {
    setText(li.querySelector<HTMLElement>(".setting-name")!, row.name);
    li.dataset.state = row.state;
    setLight(li.querySelector<HTMLElement>(".setting-light")!, row.state, row.age !== null && row.state !== "off" ? ago(row.age) : "");
    const flip = li.querySelector<HTMLButtonElement>(".setting-switch")!;
    const wished = newsWished.get(row.id);
    setSwitch(flip, wished ?? row.on);
    flip.disabled = wished !== undefined;
    const note = li.querySelector<HTMLElement>(".setting-note")!;
    setText(note, row.note);
    note.hidden = row.note === "";
  }

  /** The TL;DR's two switches, the model choice (Automatic, the installed models, a chosen one now missing). */
  function renderTldr(): void {
    const settings = bus.latest("state")?.settings;
    const on = settings?.tldr_on !== false;
    const aiOn = settings?.tldr_ai !== false;
    const chosen = typeof settings?.tldr_model === "string" ? settings.tldr_model : "";
    setSwitch(tldrSwitch, on);
    setSwitch(tldrAiSwitch, aiOn);
    const options: [string, string][] = [["", "Automatic"],
      ...(tldrModels?.models ?? []).map((model): [string, string] => [model.name, modelOption(model.name, model.bytes)])];
    if (chosen && !options.some(([value]) => value === chosen)) options.push([chosen, `${chosen} (not installed now)`]);
    const key = JSON.stringify(options);
    if (tldrOptionsKey !== key) {
      tldrOptionsKey = key;
      tldrModel.replaceChildren(...options.map(([value, words]) => {
        const option = el("option", "", words);
        option.value = value;
        return option;
      }));
    }
    if (tldrModel.value !== chosen) tldrModel.value = chosen;
    tldrModel.disabled = !on || !aiOn;
    setText(tldrState, tldrAsking ? "Asking Ollama..." : tldrModels ? modelStateWords(tldrModels) : "");
    tldrState.hidden = tldrState.textContent === "";
    setText(tldrSources, sourcesWords(tldrModels?.sources ?? []));
  }

  /** Asks the engine about the local AI: once each time the News tab is shown, never on a timer. */
  async function loadTldrModels(): Promise<void> {
    if (tldrAsking) return;
    tldrAsking = true;
    renderTldr();
    try {
      tldrModels = cleanTldrModels(await api.getTldrModels()) ?? tldrModels;
    } catch (error) {
      console.warn("could not ask about the local AI", error);
    }
    tldrAsking = false;
    renderTldr();
  }

  /** How the briefing is written, the daily run's time (Off and every half hour), and the model it uses. */
  function renderBriefing(): void {
    const settings = bus.latest("state")?.settings;
    const mode = settings?.briefing_mode === "facts" ? "facts" : "written";
    if (briefingMode.value !== mode) briefingMode.value = mode;
    const daily = typeof settings?.briefing_daily === "string" ? settings.briefing_daily : "";
    const choices = dailyChoices(daily);
    const key = JSON.stringify(choices);
    if (briefingDailyKey !== key) {
      briefingDailyKey = key;
      briefingDaily.replaceChildren(...choices.map(([value, words]) => {
        const option = el("option", "", words);
        option.value = value;
        return option;
      }));
    }
    if (briefingDaily.value !== daily) briefingDaily.value = daily;
    setText(briefingModel, briefingModelWords({
      tldrOn: settings?.tldr_on !== false, aiOn: settings?.tldr_ai !== false,
      chosen: typeof settings?.tldr_model === "string" ? settings.tldr_model : "",
    }));
    setSwitch(areaSummariesSwitch, settings?.area_summaries_on_open === true);
    setSwitch(busyRingsSwitch, settings?.busy_on_map !== false);
  }

  function renderNews(): void {
    const state = bus.latest("state");
    setSwitch(alertsSwitch, state?.settings.news_alerts !== false);
    renderTldr();
    renderBriefing();
    // The same topics as the News tab's tick boxes: one setting, kept apart from the sources below.
    showTopicBoxes(newsTopics, null);
    const groups = newsGroups(state?.sources ?? [], state?.settings.news_off, state?.settings.news_on);
    newsNone.hidden = groups.length > 0 || !state;
    // With the layer off every source rests: its light would only say "off" beside a switch that says "On".
    const layerOff = state !== undefined && !state.layers.news && groups.length > 0;
    newsLayer.hidden = !layerOff;
    newsList.dataset.layer = layerOff ? "off" : "on";
    syncRows(newsList, groups, "data-group", (group) => group.id, (group) => {
      const box = el("section", "settings-group");
      const list = el("ul", "settings-rows");
      box.append(el("h4", "", group.heading), list, el("p", "settings-note group-note"));
      return box;
    }, (box, group) => {
      const note = box.querySelector<HTMLElement>(".group-note")!;
      setText(note, group.note);
      note.hidden = group.note === "";
      syncRows(box.querySelector<HTMLElement>("ul")!, group.rows, "data-source", (row) => row.id,
        (row) => makeSourceRow(row.name), updateNewsRow);
    });
  }

  alertsSwitch.addEventListener("click", () => {
    const on = bus.latest("state")?.settings.news_alerts !== false;
    setSwitch(alertsSwitch, !on);
    void saveNow({ news_alerts: !on }, alertsSaid).then(renderNews);
  });
  tldrSwitch.addEventListener("click", () => {
    const on = bus.latest("state")?.settings.tldr_on !== false;
    setSwitch(tldrSwitch, !on);
    void saveNow({ tldr_on: !on }, tldrSaid).then(renderNews);
  });
  tldrAiSwitch.addEventListener("click", () => {
    const on = bus.latest("state")?.settings.tldr_ai !== false;
    setSwitch(tldrAiSwitch, !on);
    void saveNow({ tldr_ai: !on }, tldrAiSaid).then(renderNews);
  });
  tldrModel.addEventListener("change", () => {
    void saveNow({ tldr_model: tldrModel.value }, tldrModelSaid).then(renderNews);
  });
  briefingMode.addEventListener("change", () => {
    const mode = briefingMode.value === "facts" ? "facts" : "written";
    void saveNow({ briefing_mode: mode }, briefingModeSaid).then(renderNews);
  });
  briefingDaily.addEventListener("change", () => {
    void saveNow({ briefing_daily: briefingDaily.value }, briefingDailySaid).then(renderNews);
  });
  areaSummariesSwitch.addEventListener("click", () => {
    const on = bus.latest("state")?.settings.area_summaries_on_open === true;
    setSwitch(areaSummariesSwitch, !on);
    void saveNow({ area_summaries_on_open: !on }, areaSummariesSaid).then(renderNews);
  });
  busyRingsSwitch.addEventListener("click", () => {
    const on = bus.latest("state")?.settings.busy_on_map !== false;
    setSwitch(busyRingsSwitch, !on);
    void saveNow({ busy_on_map: !on }, busyRingsSaid).then(renderNews);
  });

  newsList.addEventListener("click", (event) => {
    const flip = event.target instanceof Element ? event.target.closest<HTMLButtonElement>(".setting-switch") : null;
    const li = flip?.closest<HTMLElement>("li[data-source]");
    const id = li?.dataset.source;
    const state = bus.latest("state");
    if (!flip || !li || !id || !state || newsWished.has(id)) return;
    const on = flip.getAttribute("aria-checked") !== "true";
    // An opt-in source (its terms allow personal use only) is switched with `news_on`, the others with `news_off`.
    const optIn = state.sources.some((source) => source.kind === "news" && source.id === id && source.opt_in === true);
    newsWished.set(id, on);
    renderNews();
    void saveNow(switchNews(state.settings, { id, optIn }, on), li.querySelector<HTMLElement>(".setting-said")!)
      .finally(() => {
        newsWished.delete(id);
        renderNews();
      });
  });

  // ---------------------------------------------------------------- Hazards

  function updateHazardRow(li: HTMLElement, source: SourceStatus): void {
    setText(li.querySelector<HTMLElement>(".setting-name")!, source.label);
    li.dataset.state = source.state;
    const counted = source.state === "live" || source.state === "stale";
    // "held", not "on the map": the hazard filter may leave some of them out ("Hazard filters").
    const facts = [counted ? `${count(source.count)} held` : "",
      counted && source.age !== null ? `answered ${ago(source.age)}` : ""].filter(Boolean).join(", ");
    setLight(li.querySelector<HTMLElement>(".setting-light")!, source.state, facts);
    const flip = li.querySelector<HTMLButtonElement>(".setting-switch")!;
    const wished = hazardsWished.get(source.id);
    setSwitch(flip, wished ?? source.enabled !== false);
    flip.disabled = wished !== undefined;
    const note = li.querySelector<HTMLElement>(".setting-note")!;
    // An opt-in source (WHO's outbreak news) says why it starts off, before its credit.
    // The status's own words end with a full stop, so the sentences after them do not run on.
    const words = [source.detail && source.state !== "off" ? source.detail.replace(/[.;:,]?\s*$/, ".") : "",
      source.opt_in === true ? HAZARD_OPT_IN_NOTE : "", source.credit_detail].filter(Boolean).join(" ");
    setText(note, words);
    note.hidden = words === "";
    li.dataset.optIn = String(source.opt_in === true);
  }

  function renderHazards(): void {
    const state = bus.latest("state");
    const sources = state?.sources.filter((source) => source.kind === "hazards") ?? [];
    hazardsNone.hidden = sources.length > 0 || !state;
    hazardsLayer.hidden = !(state !== undefined && state.layers.hazards !== true && sources.length > 0);
    syncRows(hazardsList, sources, "data-source", (source) => source.id, (source) => makeSourceRow(source.label),
      updateHazardRow);
  }

  hazardsList.addEventListener("click", (event) => {
    const flip = event.target instanceof Element ? event.target.closest<HTMLButtonElement>(".setting-switch") : null;
    const li = flip?.closest<HTMLElement>("li[data-source]");
    const id = li?.dataset.source;
    const state = bus.latest("state");
    if (!flip || !li || !id || !state || hazardsWished.has(id)) return;
    const on = flip.getAttribute("aria-checked") !== "true";
    // An opt-in source (WHO's outbreak news) is switched with `hazards_opt_in`, the others with `hazards_off`.
    const optIn = state.sources.some((source) => source.kind === "hazards" && source.id === id && source.opt_in === true);
    hazardsWished.set(id, on);
    renderHazards();
    void saveNow(switchHazards(state.settings, { id, optIn }, on), li.querySelector<HTMLElement>(".setting-said")!)
      .finally(() => {
        hazardsWished.delete(id);
        renderHazards();
      });
  });

  // ---------------------------------------------------------------- Cameras

  function updateCameraRow(li: HTMLElement, source: SourceStatus): void {
    setText(li.querySelector<HTMLElement>(".setting-name")!, source.label);
    li.dataset.state = source.state;
    const counted = source.state === "live" || source.state === "stale";
    const facts = [counted ? `${count(source.count)} cameras` : "", counted && source.age !== null ? `list from ${ago(source.age)}` : ""];
    setLight(li.querySelector<HTMLElement>(".setting-light")!, source.state, facts.filter(Boolean).join(", "));
    const flip = li.querySelector<HTMLButtonElement>(".setting-switch")!;
    const wished = cameraWished.get(source.id);
    flip.hidden = source.enabled === undefined;
    setSwitch(flip, wished ?? source.enabled === true);
    flip.disabled = wished !== undefined;
    const words = [
      source.error || "",
      source.licence ? `Licence: ${source.licence}.` : "",
      source.id === "es-dgt" ? "Its legal notice speaks of personal and private use." : "",
    ].filter(Boolean).join(" ");
    const note = li.querySelector<HTMLElement>(".setting-note")!;
    setText(note, words);
    note.hidden = words === "";
    // Windy's cameras come with the user's own key.
    let own = li.querySelector<HTMLButtonElement>(".setting-own-key");
    if (source.id === "windy" && !own) {
      own = el("button", "setting-own-key link-button", "Your own key: see Your keys");
      own.type = "button";
      li.querySelector(".setting-said")!.before(own);
    }
  }

  function renderCameras(): void {
    const sources = (bus.latest("state")?.sources ?? []).filter((source) => source.kind === "cameras");
    camerasNone.hidden = sources.length > 0 || !bus.latest("state");
    const layerOff = bus.latest("state")?.layers.cameras === false && sources.length > 0;
    camerasLayer.hidden = !layerOff;
    cameraList.dataset.layer = layerOff ? "off" : "on";
    syncRows(cameraList, sources, "data-source", (source) => source.id, (source) => makeSourceRow(source.label),
      updateCameraRow);
    renderYouTubeNote();
  }

  // The one-time note on YouTube's player (docs/ARCHITECTURE.md, "The note before the first stream"):
  // read it again, and have it asked again before the next stream.
  function renderYouTubeNote(): void {
    const agreed = noteAgreed();
    setText(youtubeState, agreed
      ? "You agreed to the note on YouTube's player, so it is not shown before each stream."
      : "Before the first live stream plays, a short note says what YouTube sees and links to its Terms.");
    youtubeAsk.hidden = !agreed;
    const open = !youtubeNote.hidden;
    setText(youtubeShow, open ? "Hide the note" : "Show the note");
    youtubeShow.setAttribute("aria-expanded", String(open));
  }
  youtubeShow.addEventListener("click", () => {
    if (youtubeNote.hidden) youtubeNote.replaceChildren(el("p", "youtube-note-head", NOTE_HEAD), ...noteWords());
    youtubeNote.hidden = !youtubeNote.hidden;
    renderYouTubeNote();
  });
  youtubeAsk.addEventListener("click", () => {
    // A keyboard on this button stays in the sheet when the button goes away.
    const hadFocus = document.activeElement === youtubeAsk;
    youtubeAsk.disabled = true;
    void saveNow({ youtube_note_ok: false }, youtubeSaid).finally(() => {
      youtubeAsk.disabled = false;
      renderYouTubeNote();
      const now = document.activeElement;
      if (hadFocus && open && (now === null || now === document.body || youtubeAsk.hidden)) youtubeShow.focus();
    });
  });

  cameraList.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest(".setting-own-key")) {
      choose("keys", (event as MouseEvent).detail === 0);
      return;
    }
    const flip = target?.closest<HTMLButtonElement>(".setting-switch");
    const li = flip?.closest<HTMLElement>("li[data-source]");
    const state = bus.latest("state");
    const source = state?.sources.find((one) => one.kind === "cameras" && one.id === li?.dataset.source);
    if (!flip || !li || !state || !source || cameraWished.has(source.id)) return;
    const on = flip.getAttribute("aria-checked") !== "true";
    cameraWished.set(source.id, on);
    renderCameras();
    void saveNow(switchCameraSource(state.settings, source, on), li.querySelector<HTMLElement>(".setting-said")!)
      .finally(() => {
        cameraWished.delete(source.id);
        renderCameras();
      });
  });

  // ---------------------------------------------------------------- Your keys

  const keyUis = new Map<KeyName, KeyUi>();
  /** Where the map was last, for the reload of a first Windy key. */
  let lastView: { center: [number, number]; zoom: number } | null = null;
  bus.on("view", ({ center, zoom }) => { lastView = { center, zoom }; });

  function keyButton(className: string, words: string): HTMLButtonElement {
    const button = el("button", `settings-button ${className}`, words);
    button.type = "button";
    return button;
  }

  for (const place of KEY_PLACES) {
    const li = el("li", "key-row");
    li.dataset.key = place.name;
    const title = el("h4", "", place.shownAs);
    title.id = `key-title-${place.name}`;
    li.append(title, el("p", "key-adds", place.adds));
    if (place.get) {
      const get = el("button", "key-get link-button");
      get.type = "button";
      get.dataset.link = place.get.link;
      get.append(icon("open"), el("span", "", place.get.words));
      li.append(get);
    }
    const state = el("p", "key-state", "Asking the engine");
    li.append(state);
    // Server maps: the server's own state under the key's (online, not reachable, limit reached ...).
    const server = place.name === "maats_server" ? el("p", "key-server") : null;
    if (server) {
      server.hidden = true;
      li.append(server);
    }
    let input: HTMLInputElement | null = null, show: HTMLButtonElement | null = null;
    let address: HTMLInputElement | null = null;
    let test: HTMLButtonElement | null = null, save: HTMLButtonElement | null = null;
    const buttons = el("div", "key-buttons");
    if (place.entry) {
      const entry = el("div", "key-entry");
      input = el("input", "key-input");
      input.type = "password";
      input.id = `key-input-${place.name}`;
      input.autocomplete = "off";
      input.spellcheck = false;
      input.setAttribute("autocapitalize", "off");
      input.setAttribute("autocorrect", "off");
      input.maxLength = 1024;          // Open Waters tokens are over 300 characters
      input.placeholder = place.placeholder;
      input.setAttribute("aria-label", `${place.placeholder}: ${place.shownAs}`);
      show = keyButton("key-show", "Show");
      show.setAttribute("aria-pressed", "false");
      show.setAttribute("aria-controls", input.id);
      entry.append(input, show);
      li.append(entry);
      if (place.address) {
        address = el("input", "key-input key-address");
        address.type = "text";
        address.id = `key-address-${place.name}`;
        address.autocomplete = "off";
        address.spellcheck = false;
        address.setAttribute("autocapitalize", "off");
        address.setAttribute("autocorrect", "off");
        address.maxLength = 220;
        address.placeholder = place.address.placeholder;
        address.setAttribute("aria-label", `${place.address.placeholder}: ${place.shownAs}`);
        const addressEntry = el("div", "key-entry key-address-entry");
        addressEntry.append(address);
        li.append(addressEntry, el("p", "key-note", place.address.note));
      }
      test = keyButton("key-test", "Test");
      save = keyButton("key-save", place.saveWords);
      buttons.append(test, save);
    }
    const remove = keyButton("key-remove", "Remove");
    remove.hidden = true;
    buttons.append(remove);
    li.append(buttons);
    let wait: HTMLElement | null = null;
    if (place.entry) {
      wait = el("p", "key-wait");
      li.append(wait);
    }
    const confirm = el("div", "key-confirm");
    confirm.hidden = true;
    const confirmYes = keyButton("key-remove-yes", "Remove");
    const confirmNo = keyButton("key-remove-no", "Keep");
    confirm.append(el("span", "", place.removeAsk), confirmYes, confirmNo);
    li.append(confirm);
    const said = el("p", "key-said");
    said.setAttribute("role", "status");
    li.append(said);
    keyList.append(li);
    const ui: KeyUi = {
      place, li, state, input, address, server, show, test, save, remove, confirm, confirmYes, confirmNo, said,
      row: null, busy: false, testAfter: 0, acceptedUntil: 0, wait, timer: 0,
    };
    keyUis.set(place.name, ui);
    wireKey(ui);
  }

  /** Empties a key box and hides its text again. The page keeps nothing of what was in it. */
  /** Empties the key box (hidden again); the address box too, unless only the key box was emptied by hand. */
  function emptyBox(ui: KeyUi, keepAddress = false): void {
    if (ui.address && !keepAddress) ui.address.value = "";
    if (!ui.input || !ui.show) return;
    ui.input.value = "";
    ui.input.type = "password";
    setText(ui.show, "Show");
    ui.show.setAttribute("aria-pressed", "false");
  }

  function refreshKey(ui: KeyUi): void {
    setText(ui.state, keyStateWords(ui.row));
    ui.state.dataset.set = String(ui.row?.set === true);
    const typed = (ui.input?.value ?? "") !== "";
    const set = ui.row?.set === true;
    if (ui.input) ui.input.readOnly = ui.busy;
    if (ui.address) ui.address.readOnly = ui.busy;
    if (ui.server) {
      // How the server stands, while a map pass is set (the engine lists "Your server" only then).
      const server = bus.latest("state")?.sources.find((source) => source.kind === "maps");
      const words = set && server?.detail ? server.detail : "";
      setText(ui.server, words);
      ui.server.hidden = !words;
      ui.server.dataset.state = server?.state ?? "off";
    }
    if (ui.show) ui.show.disabled = !typed;
    const now = performance.now();
    const waiting = ui.testAfter - now;
    const accepted = ui.acceptedUntil > now;
    const saveHeld = saveWaits(ui.place.name, waiting, accepted);
    if (ui.save) ui.save.disabled = ui.busy || !typed || saveHeld;
    if (ui.wait) setText(ui.wait, waitWords(ui.place.name, waiting, accepted));
    if (ui.test) {
      ui.test.disabled = ui.busy || (!typed && !set) || waiting > 0;
      const tip = waiting > 0 ? "One test every 30 seconds" : typed ? "Ask the service once whether it accepts this key"
        : "Ask the service once whether it accepts the key saved";
      if (ui.test.dataset.tip !== tip) setTip(ui.test, tip);
      clearTimeout(ui.timer);
      // Once a second while the wait runs, for the countdown; once more when it ends.
      if (waiting > 0) ui.timer = window.setTimeout(() => refreshKey(ui), Math.min(1000, waiting + 50));
    }
    ui.remove.hidden = !set || !ui.confirm.hidden;
    ui.remove.disabled = ui.busy;
    if (!set) ui.confirm.hidden = true;
  }

  async function loadKeys(): Promise<void> {
    const asked = ++keysAsked;
    try {
      const rows = cleanKeyList(await api.getKeys());
      if (asked !== keysAsked) return;
      say(keysProblem, "");
      for (const ui of keyUis.values()) {
        if (ui.busy) continue;
        ui.row = rows.get(ui.place.name) ?? null;
        refreshKey(ui);
      }
    } catch (error) {
      if (asked !== keysAsked) return;
      say(keysProblem, error instanceof EngineSaid
        ? `Could not ask the engine about your keys: ${refusalWords(error)}`
        : "Could not reach the engine to ask about your keys.", true);
      for (const ui of keyUis.values()) {
        if (ui.busy) continue;
        ui.row = null;
        refreshKey(ui);
      }
    }
  }

  /** A save, a test or a removal: one request, and the box emptied the moment the engine answers. */
  async function keyAction(ui: KeyUi, kind: "save" | "test" | "remove"): Promise<void> {
    if (ui.busy) return;
    const name = ui.place.name;
    const typed = ui.input?.value ?? "";
    // Server maps: the address typed beside a key pasted alone (a whole map pass needs none).
    const address = ui.address?.value.trim() || undefined;
    if ((kind === "save" && typed === "") || (kind === "test" && typed === "" && ui.row?.set !== true)) return;
    const waiting = ui.testAfter - performance.now();
    const acceptedJustNow = ui.acceptedUntil > performance.now();
    // Known to be refused for another few seconds: the box is not emptied for nothing.
    if (kind === "save" && saveWaits(name, waiting, acceptedJustNow)) return;
    if (kind === "test" && waiting > 0) return;
    // A keyboard in this row stays in it, even when the button it pressed rests after the answer.
    const keyboardHere = ui.li.contains(document.activeElement) && document.activeElement !== null
      && (document.activeElement as HTMLElement).matches(":focus-visible, input");
    ui.busy = true;
    keysAsked++;   // an answer of GET /api/keys asked before this one is out of date
    refreshKey(ui);
    const asking = name === "openwaters_token" && kind === "save" ? "Asking Open Waters first"
      : name === "maats_server" && kind === "save" ? "Asking your server first"
      : kind === "test" ? "Testing" : kind === "save" ? "Saving" : "Removing";
    say(ui.said, asking);
    let reload = false;
    try {
      const answer = cleanKeyAnswer(kind === "save" ? await api.saveKey(name, typed, address)
        : kind === "test" ? await api.testKey(name, typed === "" ? undefined : typed, address)
          : await api.removeKey(name));
      emptyBox(ui);
      if (!answer) {
        say(ui.said, "The engine's answer could not be read.", true);
        return;
      }
      ui.row = answer.key;
      // A save of the token the Test button just had accepted asks nobody: the wait runs on as it was.
      const reused = kind === "save" && acceptedJustNow;
      if (answer.test && !reused) ui.testAfter = performance.now() + TEST_EVERY_MS;
      ui.acceptedUntil = kind === "test" && answer.test?.result === "accepted" && asksFirst(name)
        ? ui.testAfter : 0;
      const refused = answer.saved === false || answer.test?.result === "refused" || answer.test?.result === "no answer";
      say(ui.said, answer.said, refused);
      reload = kind === "save" && answer.reload && answer.saved !== false;
    } catch (error) {
      emptyBox(ui);
      if (error instanceof EngineSaid && error.status === 429) {
        ui.testAfter = performance.now() + (waitFromSentence(error.sentence) ?? TEST_EVERY_MS);
        ui.acceptedUntil = 0;
      }
      say(ui.said, refusalWords(error), true);
    } finally {
      ui.busy = false;
      refreshKey(ui);
      const now = document.activeElement;
      if (keyboardHere && open && (now === null || now === document.body || (now as HTMLButtonElement).disabled
        || (now as HTMLElement).hidden)) {
        (ui.input ?? ui.state).focus?.();
      }
    }
    if (reload) {
      // The page's security policy is fixed when it loads: Windy's pictures are let in only by a new load.
      try {
        sessionStorage.setItem(RELOAD_MARK, name);
        // And the map comes back where it was (map.ts reads this note as it starts).
        const note = lastView ? viewNote(lastView.center, lastView.zoom) : null;
        if (note) sessionStorage.setItem(RELOAD_VIEW, note);
      } catch {
        // Without the note the panel simply stays closed after the reload.
      }
      window.setTimeout(() => location.reload(), RELOAD_AFTER_MS);
    }
  }

  function wireKey(ui: KeyUi): void {
    const { input, show } = ui;
    if (input && show) {
      input.addEventListener("input", () => {
        // Emptied, the box hides its text again.
        if (input.value === "") emptyBox(ui, true);      // the address typed beside it stays
        refreshKey(ui);
      });
      input.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && !event.isComposing) {
          event.preventDefault();
          void keyAction(ui, "save");
        }
      });
      show.addEventListener("click", () => {
        const showing = input.type === "password" && input.value !== "";
        input.type = showing ? "text" : "password";
        setText(show, showing ? "Hide" : "Show");
        show.setAttribute("aria-pressed", String(showing));
      });
    }
    // A whole map pass pasted into the address box by mistake goes to the hidden box at once (before the next
    // paint), so its key never shows in clear.
    ui.address?.addEventListener("input", () => {
      const address = ui.address!;
      if (!input || !/^\s*maats-pass:/i.test(address.value)) return;
      input.value = address.value.trim();
      address.value = "";
      input.focus();
      refreshKey(ui);
    });
    ui.address?.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.isComposing) {
        event.preventDefault();
        void keyAction(ui, "save");
      }
    });
    ui.test?.addEventListener("click", () => void keyAction(ui, "test"));
    ui.save?.addEventListener("click", () => void keyAction(ui, "save"));
    ui.remove.addEventListener("click", (event) => {
      ui.confirm.hidden = false;
      refreshKey(ui);
      // Asked from the keyboard, the keyboard goes to the safe answer.
      if ((event as MouseEvent).detail === 0) ui.confirmNo.focus();
    });
    ui.confirmNo.addEventListener("click", (event) => {
      ui.confirm.hidden = true;
      refreshKey(ui);
      if ((event as MouseEvent).detail === 0 && !ui.remove.hidden) ui.remove.focus();
    });
    ui.confirmYes.addEventListener("click", () => {
      ui.confirm.hidden = true;
      void keyAction(ui, "remove");
    });
    ui.li.querySelector<HTMLButtonElement>(".key-get")?.addEventListener("click", () => {
      const link = ui.place.get?.link;
      if (!link) return;
      api.openLink(link).then(
        () => say(ui.said, "Opened in your browser.", false, SAID_FOR_MS * 2),
        (error) => say(ui.said, refusalWords(error), true),
      );
    });
  }

  // Server maps: the line of how the server stands follows the engine's status (sent every few seconds).
  watch("state", () => {
    const ui = keyUis.get("maats_server");
    if (ui && open && section === "keys") refreshKey(ui);
  });

  /** Every key box emptied and hidden: when the panel closes, and when the tab is left. */
  function emptyKeyBoxes(): void {
    for (const ui of keyUis.values()) {
      emptyBox(ui);
      ui.confirm.hidden = true;
      refreshKey(ui);
    }
  }

  // ---------------------------------------------------------------- Data

  async function loadStorage(): Promise<void> {
    try {
      storage = cleanStorage(await api.getStorage());
      say(storageProblem, storage ? "" : "The engine's answer could not be read.", storage === null);
    } catch (error) {
      say(storageProblem, `The sizes could not be read. ${refusalWords(error)}`, true);
    }
    renderData();
  }

  function stopAskingJob(): void {
    clearTimeout(jobTimer);
    jobTimer = 0;
    library.left();
  }

  /** Asks how the download is getting on: once a second while it runs and the Data tab is in front. */
  async function loadJob(): Promise<void> {
    stopAskingJob();
    const was = job?.state;
    try {
      job = cleanJobAnswer(await api.getPlacesJob());
    } catch {
      // An engine that cannot say: the line stays as it was.
    }
    if (was === "running" && job?.state !== "running") void loadStorage();
    renderData();
    askJobLater();
  }

  function askJobLater(): void {
    stopAskingJob();
    if (open && section === "data" && job?.state === "running") jobTimer = window.setTimeout(() => void loadJob(), JOB_ASK_MS);
  }

  function renderData(): void {
    const state = bus.latest("state");
    // The Map library asks the engine again when the packs change (an install or a removal).
    library.stateChanged();
    serverMaps.stateChanged();
    // Place lists.
    const placesPart = storage?.parts.find((part) => part.id === "places");
    const words = placesWords(state?.places, placesPart);
    setText(placesState, words.state);
    placesWaiting.hidden = !words.waiting;
    const running = job?.state === "running";
    setText(placesGet, running ? "Downloading…" : words.button);
    placesGet.disabled = running;
    placesProgress.hidden = !running;
    if (running && job) {
      placesProgress.max = Math.max(1, job.of);
      placesProgress.value = Math.min(job.step, placesProgress.max);
    }
    const said = jobWords(job, state?.places?.lists);
    if (said || job) {
      setText(placesLine, said);
      placesLine.classList.toggle("is-refused", job?.state === "failed");
    }
    // The data folder: never its full path.
    const folderWords = storage?.folder ?? "%LOCALAPPDATA%\\MAATS";
    setText(folder, folderWords);
    // A name to type into Explorer is set as one; "the folder named by MAATS_HOME" is words.
    folder.dataset.path = String(folderWords.startsWith("%"));
    // The parts of the data folder.
    const camerasOn = state?.layers.cameras ?? false;
    syncRows(caches, storage?.parts ?? [], "data-part", (part) => part.id, (part) => {
      const li = el("li", "setting-row part-row");
      li.append(el("span", "setting-name"), el("span", "part-size"), el("p", "setting-note"), el("p", "setting-said"));
      li.querySelector(".setting-said")!.setAttribute("role", "status");
      if (part.clear) {
        const clear = el("button", "settings-button part-clear", "Clear");
        clear.type = "button";
        li.querySelector(".part-size")!.after(clear);
      }
      return li;
    }, (li, part) => {
      setText(li.querySelector<HTMLElement>(".setting-name")!, part.label);
      setText(li.querySelector<HTMLElement>(".part-size")!, `${windowsSize(part.bytes)} · ${fileCount(part.files)}`);
      const note = li.querySelector<HTMLElement>(".setting-note")!;
      setText(note, part.note ?? "");
      note.hidden = !part.note;
      const clear = li.querySelector<HTMLButtonElement>(".part-clear");
      if (clear) {
        // The camera lists wait for Cameras off; the favourites' positions can be cleared at any time.
        const words = clearWords(part.id);
        const waiting = words.offTip !== null && camerasOn;
        clear.disabled = waiting || clear.dataset.busy === "true";
        const tip = waiting ? words.offTip! : words.tip;
        if (clear.dataset.tip !== tip) setTip(clear, tip);
      }
    });
    showWantedPart();
  }

  /** The part asked for (openSettingsAtPart) in sight, once its row is there. */
  function showWantedPart(): void {
    if (wantedPart === null || !open || section !== "data") return;
    const row = caches.querySelector<HTMLElement>(`li[data-part="${CSS.escape(wantedPart)}"]`);
    if (!row) return;
    wantedPart = null;
    row.scrollIntoView({ block: "center" });
  }

  placesGet.addEventListener("click", () => {
    placesGet.disabled = true;
    api.startPlaces().then((answer) => {
      job = cleanJobAnswer(answer);
      placesLine.classList.remove("is-refused");
      renderData();
      askJobLater();
    }, (error) => {
      say(placesLine, refusalWords(error), true);
      renderData();
    });
  });

  folderOpen.addEventListener("click", () => {
    api.openFolder().then(
      () => say(folderSaid, "Opened in Explorer.", false, SAID_FOR_MS * 2),
      (error) => say(folderSaid, refusalWords(error), true),
    );
  });

  /** Clear waits no longer for its second press. */
  const confirmTimers = new WeakMap<HTMLButtonElement, number>();
  function disarm(clear: HTMLButtonElement): void {
    window.clearTimeout(confirmTimers.get(clear));
    delete clear.dataset.armed;
    setText(clear, "Clear");
  }

  caches.addEventListener("click", (event) => {
    const clear = event.target instanceof Element ? event.target.closest<HTMLButtonElement>(".part-clear") : null;
    const li = clear?.closest<HTMLElement>("li[data-part]");
    const part = li?.dataset.part;
    if (!clear || !li || !part || clear.disabled) return;
    const said = li.querySelector<HTMLElement>(".setting-said")!;
    // A part that cannot be got back (the favourites' positions): the first press only asks for a second one.
    const words = clearWords(part);
    window.clearTimeout(confirmTimers.get(clear));
    if (words.confirm !== null && clear.dataset.armed !== "true") {
      clear.dataset.armed = "true";
      setText(clear, CONFIRM_BUTTON);
      say(said, words.confirm, false, CONFIRM_MS);
      confirmTimers.set(clear, window.setTimeout(() => disarm(clear), CONFIRM_MS));
      return;
    }
    disarm(clear);
    clear.dataset.busy = "true";
    clear.disabled = true;
    api.clearStorage(part).then((answer) => {
      storage = cleanStorage(answer) ?? storage;
      delete clear.dataset.busy;
      renderData();
      // (The row may have been built again: its line is found anew.)
      const row = caches.querySelector<HTMLElement>(`li[data-part="${CSS.escape(part)}"] .setting-said`);
      if (row) say(row, clearWords(part).cleared);
    }, (error) => {
      delete clear.dataset.busy;
      say(said, refusalWords(error), true);
      renderData();
    });
  });

  // ---------------------------------------------------------------- About

  function renderAbout(): void {
    const state = bus.latest("state");
    setText(version, state?.version ? `Planeteer - MAATS ${state.version}` : "Planeteer - MAATS");
  }

  creditsButton.addEventListener("click", () => {
    setOpen(false);
    bus.emit("credits:open", { open: true });
  });
  projectButton.addEventListener("click", () => {
    api.openLink("project").then(
      () => say(aboutSaid, "Opened in your browser.", false, SAID_FOR_MS * 2),
      (error) => say(aboutSaid, refusalWords(error), true),
    );
  });
  // "Show the tour again" (docs/ARCHITECTURE.md, "The first-open tour"): Settings closes, the tour opens at step 1.
  tourButton.addEventListener("click", (event) => {
    setOpen(false);
    bus.emit("tour:open", { byKeyboard: event.detail === 0 });
  });
  // What's new (docs/ARCHITECTURE.md, "What's new"): Settings closes, What's new opens with every version's notes.
  whatsNewButton.addEventListener("click", (event) => {
    bus.emit("whatsnew:open", { mode: "all", byKeyboard: event.detail === 0, from: whatsNewButton });
  });
  // Asked from anywhere (here, About's update part, the top strip): the sheet makes way. What's new is told which
  // button was pressed, so its keyboard goes back to Settings' button, not to wherever the sheet hands it now.
  bus.on("whatsnew:open", () => setOpen(false));

  // ---------------------------------------------------------------- the sheet

  function render(): void {
    if (!open) return;
    if (section === "display") renderDisplay();
    else if (section === "ships") renderShips();
    else if (section === "news") renderNews();
    else if (section === "hazards") renderHazards();
    else if (section === "cameras") renderCameras();
    else if (section === "data") renderData();
    else if (section === "about") renderAbout();
    // Your keys: filled from the engine's answer only, never from the state.
  }

  /** What happens when a tab comes to the front (and when the panel opens on it). */
  function shown(): void {
    if (section === "keys") void loadKeys();
    if (section === "news") void loadTldrModels();
    if (section === "data") {
      void loadStorage();
      void loadJob();
      library.shown();
      serverMaps.shown();
    }
    render();
  }

  /** Puts a tab in front. True if it was not already. */
  function bringToFront(next: Section): boolean {
    if (next === section) return false;
    // Leaving Your keys: what was typed there is not kept.
    if (section === "keys") emptyKeyBoxes();
    // Leaving Data: what the server block last said is not kept.
    if (section === "data") {
      serverMaps.left();
      favouritesData.left();
    }
    section = next;
    for (const tab of tabs) {
      const front = tab.dataset.section === section;
      tab.setAttribute("aria-selected", String(front));
      tab.tabIndex = front ? 0 : -1;
    }
    for (const [id, body] of bodies) {
      body.hidden = id !== section;
      if (id === section) body.scrollTop = 0;
    }
    stopAskingJob();
    return true;
  }

  function choose(next: Section, focus = false): void {
    if (bringToFront(next) && open) shown();
    if (focus) tabs.find((tab) => tab.dataset.section === section)?.focus();
  }

  function setOpen(next: boolean, keyboard = false, at?: Section): void {
    if (next === open) {
      if (next && at) choose(at, keyboard);
      return;
    }
    if (next) {
      // Never two windows over each other; a ring menu of a group closes too (it would stay under the dim).
      closeShipFilter();
      closeCredits();
      closeMarketChart();
      closeWhatsNew();
      if (bus.latest("camera:group")) bus.emit("camera:group", null);
      if (bus.latest("marker:group")) bus.emit("marker:group", null);
      const active = document.activeElement;
      opener = active instanceof HTMLElement && active !== document.body && !panel.contains(active) ? active : gear;
      open = true;
      lastInside = null;
      bus.emit("settings:shown", { open: true });
      // It rises a little into place in the middle, the dim fading in behind it (ui/slide.ts).
      slidePanel(backdrop, true, BACKDROP_SLIDE);
      slidePanel(panel, true, PANEL_SLIDE);
      panel.dataset.open = "true";
      gear.setAttribute("aria-expanded", "true");
      if (at) bringToFront(at);
      shown();
      // The keyboard goes into the panel: to the tab in front when it was the keyboard that asked, else to the
      // window itself (no box drawn round it), so that Tab starts inside and Esc reaches it.
      if (keyboard) tabs.find((tab) => tab.dataset.section === section)?.focus();
      else panel.focus({ preventScroll: true });
      return;
    }
    const active = document.activeElement;
    const inPanel = active !== null && panel.contains(active);
    open = false;
    wantedPart = null;
    bus.emit("settings:shown", { open: false });
    stopAskingJob();
    emptyKeyBoxes();
    slidePanel(backdrop, false, BACKDROP_SLIDE);
    slidePanel(panel, false, PANEL_SLIDE);
    panel.dataset.open = "false";
    gear.setAttribute("aria-expanded", "false");
    // Back to where the panel was asked for, unless the keyboard has already gone elsewhere (a panel it handed
    // over to: the ship filter, the credits, What's new, the tour).
    if (inPanel || document.activeElement === document.body || document.activeElement === null) {
      // checkVisibility: also gone when a box around it was hidden (the "No map installed"
      // note, once a map is in): focus() would do nothing there, and the keyboard would be lost.
      const back = opener?.isConnected && !opener.hidden && opener.checkVisibility()
        && !(opener as HTMLButtonElement).disabled && !panel.contains(opener) ? opener : gear;
      back.focus({ preventScroll: true });
    }
    opener = null;
    lastInside = null;
  }

  /** What Tab can reach inside the panel now, in order. */
  function tabStops(): HTMLElement[] {
    return [...panel.querySelectorAll<HTMLElement>(TABBABLE)].filter((node) => node.tabIndex >= 0
      && !(node as HTMLButtonElement).disabled && node.checkVisibility() && node.closest("[hidden], [inert]") === null);
  }

  // The keyboard stays inside: Tab on the last stop goes round to the first, Shift+Tab on the first to the last.
  panel.addEventListener("keydown", (event) => {
    if (event.key !== "Tab" || event.ctrlKey || event.altKey || event.metaKey || !open) return;
    const stops = tabStops();
    const active = document.activeElement;
    if (stops.length === 0) {
      event.preventDefault();
      return;
    }
    const first = stops[0]!;
    const last = stops[stops.length - 1]!;
    if (event.shiftKey && (active === first || active === panel || !panel.contains(active))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (active === last || !panel.contains(active))) {
      event.preventDefault();
      first.focus();
    }
  });
  // A focus that lands outside while it is open comes back in, a moment later: a button that hands over to
  // another panel (the filter, the credits, What's new, the tour) closes Settings first, and that panel keeps it.
  document.addEventListener("focusin", (event) => {
    if (!open) return;
    const target = event.target;
    if (target instanceof HTMLElement && panel.contains(target)) {
      if (target !== panel) lastInside = target;
      return;
    }
    window.setTimeout(() => {
      if (!open || panel.contains(document.activeElement)) return;
      const back = lastInside?.isConnected && panel.contains(lastInside) && lastInside.checkVisibility() ? lastInside
        : tabs.find((tab) => tab.dataset.section === section) ?? panel;
      back.focus({ preventScroll: true });
    }, 0);
  }, { capture: true });

  // The dim behind it: a click there closes Settings (a press that began inside the window and ends out here does
  // not: the click is not the backdrop's then); the wheel and a drag there move nothing.
  let pressedOnBackdrop = false;
  document.addEventListener("pointerdown", (event) => { pressedOnBackdrop = event.target === backdrop; },
    { capture: true, passive: true });
  backdrop.addEventListener("click", () => {
    const pressed = pressedOnBackdrop;
    pressedOnBackdrop = false;
    if (pressed && open) setOpen(false);
  });
  backdrop.addEventListener("wheel", (event) => event.preventDefault(), { passive: false });
  backdrop.addEventListener("contextmenu", (event) => event.preventDefault());

  toggleImpl = (keyboard) => setOpen(!open, keyboard);
  openImpl = (at, keyboard) => setOpen(true, keyboard, at);
  const dataBody = bodies.get("data")!;
  const libraryHead = byId("maps-head");
  libraryImpl = (keyboard) => {
    setOpen(true, keyboard, "data");
    // The library is the first thing in the Data tab: its top, and the focus on its heading.
    dataBody.scrollTop = 0;
    libraryHead.focus({ preventScroll: true });
  };
  partImpl = (part, keyboard) => {
    wantedPart = part;
    setOpen(true, keyboard, "data");
    showWantedPart();
  };
  closeImpl = () => {
    if (!open) return false;
    setOpen(false);
    return true;
  };
  isOpenImpl = () => open;
  escapeImpl = () => {
    if (!open) return false;
    const box = document.activeElement;
    if (box instanceof HTMLInputElement && box.classList.contains("key-input") && box.value !== "") {
      const ui = [...keyUis.values()].find((one) => one.input === box);
      if (ui) {
        emptyBox(ui);
        refreshKey(ui);
      }
      return true;
    }
    setOpen(false);
    return true;
  };

  gear.addEventListener("click", (event) => {
    const keyboard = event.detail === 0;
    // A click with the mouse leaves no focus box on the button for nobody.
    if (!keyboard && !gear.matches(":focus-visible")) gear.blur();
    setOpen(!open, keyboard);
  });
  closer.addEventListener("click", () => setOpen(false));
  for (const tab of tabs) {
    tab.addEventListener("click", () => {
      if (isSection(tab.dataset.section)) choose(tab.dataset.section);
    });
  }
  tablist.addEventListener("keydown", (event) => {
    const at = tabs.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) return;
    const to = event.key === "ArrowRight" ? at + 1 : event.key === "ArrowLeft" ? at - 1
      : event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : null;
    if (to === null) return;
    event.preventDefault();
    const next = tabs[(to + tabs.length) % tabs.length]!;
    if (isSection(next.dataset.section)) choose(next.dataset.section, true);
  });
  // Esc in a key box or on a drop-down list: the shortcut handler ignores keys there, so the panel handles it here.
  panel.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (!(event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement)) return;
    event.preventDefault();
    event.stopPropagation();
    escapeImpl();
  });

  // Opening the ship filter or the credits panel (with F, a button, or from here) closes Settings.
  bus.on("ship-filter:panel", ({ open: filterOpened }) => { if (filterOpened) setOpen(false); });
  bus.on("credits:open", ({ open: creditsOpened }) => { if (creditsOpened) setOpen(false); });

  watch("state", render);
  bus.on("style:set", () => { if (open && section === "display") renderDisplay(); });
  watch("ship-filter:set", () => { if (open && section === "ships") renderShips(); });
  watch("fleet:counts", () => { if (open && section === "ships") renderShips(); });
  bus.on("news:topics", () => { if (open && section === "news") renderNews(); });

  // After the reload that lets Windy's pictures in, the panel opens again at Your keys.
  let after: string | null = null;
  try {
    after = sessionStorage.getItem(RELOAD_MARK);
    sessionStorage.removeItem(RELOAD_MARK);
  } catch {
    // No note to read: nothing to do.
  }
  if (after === "windy_webcams") {
    setOpen(true, false, "keys");
    const ui = keyUis.get("windy_webcams");
    if (ui) say(ui.said, WINDY_SAVED_WORDS);
  }
}
