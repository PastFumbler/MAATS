// The link to the engine: the state, the websocket, and the requests the bus
// asks for. See docs/ARCHITECTURE.md, "HTTP routes" and "Websocket messages".

import { api } from "./api";
import { bus } from "./bus";
import { syncClock } from "./clock";
import { cleanAnyPacks } from "./maplibrarylogic";
import { cleanAdvisories, NO_ADVISORIES } from "./advisorylogic";
import { cleanStarred } from "./favouritelogic";
import { cleanHazardAlerts, cleanHazards } from "./hazardlogic";
import { cleanOutbreaks } from "./outbreaklogic";
import { cleanSpace, NO_SPACE, SPACE_LAYERS, SPACE_SETTINGS, spaceAny } from "./fromspacelogic";
import type { SpaceAnswer } from "./fromspacelogic";
import { cleanFigures } from "./marketlogic";
import { cleanAlerts, cleanSinkings } from "./newslogic";
import { cleanNext, cleanRaces } from "./raceslogic";
import { spinning } from "./spin";
import { cleanStandings } from "./standingslogic";
import { cleanWx, NO_RADAR, NO_WX, olderWx, wxAny, wxForecastOn } from "./wxlogic";
import { cleanUpdate } from "./updatelogic";
import { PROTOCOL_VERSION } from "./protocol";
import type { FromEngine, Item, Layers, NewsBrief, Settings, State, ToEngine } from "./protocol";

/** Where reports go. */
export interface FleetSink {
  update(items: Item[]): void;
  remove(ids: string[]): void;
  /** The connection was lost and is back: whatever was known may be out of date. */
  reset(): void;
}

const RETRY_FIRST_MS = 250;
const RETRY_LONGEST_MS = 4000;
const VIEW_INTERVAL_MS = 500;
/**
 * While the globe spins by itself (spin.ts) the view changes every step: the
 * engine is told at most this often (docs/ARCHITECTURE.md, "Sky and spin").
 * Told twice a second, the planes' feed would plan its circles afresh each
 * time (the middle moves 40 nautical miles in half a second at world zoom)
 * and ask the middle one again and again, and the others never. Once a
 * fling's fast start has slowed to the slow speed (it may have turned the
 * globe half way round), the view is sent once at the usual pace.
 */
const SPIN_VIEW_INTERVAL_MS = 15_000;
const WEATHER_ASK_MS = 5 * 60 * 1000;
/** From satellites: with a layer on and no "space" message for this long, the engine is asked once. */
const SPACE_ASK_MS = 90 * 1000;

type Status = Pick<State, "layers" | "sources">;

let state: State | undefined;
let stateRequests = 0;
/** A status message that arrived while the state was being fetched. */
let statusDuringRequest: Status | undefined;

/**
 * Layer switches the engine has not answered yet. They are sent one at a time,
 * in the order they were asked for; until the last one is answered, what the
 * user asked for stands in for what the engine says about those layers.
 */
let layerQueue: Promise<unknown> = Promise.resolve();
let layerRequests = 0;
let layersWished: Partial<Layers> = {};
/**
 * The remembered Hazards switch has been put back (once, when the page first
 * read the state; if the link was down then, when it is back up).
 */
let hazardsRestored = false;
/** The From satellites safety net's timer: it exists only while at least one of the four layers is on. */
let spaceTimer: number | undefined;

/** The safety net's timer id, or null while none runs (for the tests: window.__maats.space().timers). */
export function spaceSafetyNet(): number | null {
  return spaceTimer ?? null;
}

let socket: WebSocket | undefined;
let retryMs = RETRY_FIRST_MS;
let wasConnected = false;

let view: ToEngine | undefined;
/** The engine has not been told about `view` yet. */
let viewUnsent = false;
let viewTimer: number | undefined;
let viewSentAt = -Infinity;
let followed: string | null = null;

/**
 * Starts talking to the engine. The promise settles when the first attempt to
 * read the state has finished, whether or not it worked.
 */
export function startNet(fleet: FleetSink): Promise<void> {
  bus.on("layers:set", (patch) => {
    setLayers(patch);
    // The Hazards switch is kept for the next start (docs/ARCHITECTURE.md, "Natural hazards").
    if (typeof patch.hazards === "boolean") saveSettings({ hazards_on: patch.hazards });
    // Ports and Airports are kept the same way (docs/ARCHITECTURE.md, "Ports and airports on the map").
    if (typeof patch.ports === "boolean") saveSettings({ ports_on: patch.ports });
    if (typeof patch.airports === "boolean") saveSettings({ airports_on: patch.airports });
    // And Travel advice (docs/ARCHITECTURE.md, "Travel advice").
    if (typeof patch.advisories === "boolean") saveSettings({ advisories_on: patch.advisories });
    // And the From satellites layers (docs/ARCHITECTURE.md, "From satellites").
    const spaceSaved: Partial<Settings> = {};
    for (const layer of SPACE_LAYERS) {
      if (typeof patch[layer] === "boolean") spaceSaved[SPACE_SETTINGS[layer]] = patch[layer];
    }
    if (Object.keys(spaceSaved).length) saveSettings(spaceSaved);
  });
  bus.on("style:set", saveStyle);
  bus.on("settings:set", saveSettings);
  // The flat map or the ball, kept for the next start (docs/ARCHITECTURE.md, "Globe").
  bus.on("projection:set", (projection) => saveSettings({ projection }));
  // Day and night on or off, kept for the next start (docs/ARCHITECTURE.md, "Day and night").
  bus.on("daynight:set", (daynight) => saveSettings({ daynight }));
  bus.on("wxmaps:time", ({ ahead }) => setWxTime(ahead));
  // The engine sends the weather when it changes; this is only a safety net.
  window.setInterval(() => { if (state?.layers.weather) void refreshWeather(); }, WEATHER_ASK_MS);
  bus.on("view", ({ bbox, zoom, center }) => {
    view = { t: "view", bbox, zoom, center };
    viewUnsent = true;
    scheduleView();
  });
  // Spin stopped (or started): the view waiting is sent at the usual pace from now on. A fling slowed down to
  // the slow speed: the view, far from the last one sent, is sent at the usual pace once.
  let spinWas: string | null = null;
  bus.on("spin:shown", ({ state: spinState }) => {
    const settled = spinWas === "flung" && spinState === "turning";
    spinWas = spinState;
    if (!viewUnsent || viewTimer === undefined) return;
    window.clearTimeout(viewTimer);
    viewTimer = undefined;
    scheduleView(settled);
  });
  bus.on("fleet:select", (selection) => {
    followed = selection?.id ?? null;
    send({ t: "follow", id: followed });
  });
  connect(fleet);
  return refreshState();
}

/** What the news shows while its layer is off: nothing. */
const NO_NEWS: NewsBrief = { rev: 0, total: 0, pins: [], oil: null, alerts: [], sinkings: [] };

/** Tells the ribbon what the engine holds; `rev` 0 and no figures while the layer is off. */
function publishMarkets(rev: number, figures: unknown): void {
  bus.emit("markets", { rev: Number.isFinite(rev) && rev > 0 ? Math.floor(rev) : 0, figures: cleanFigures(figures) });
}

/**
 * Asks for the market figures. The engine sends them by itself when the layer
 * goes on and whenever they change; this is the safety net for a window that
 * was not listening at that moment (the link was down, or another window
 * switched the layer). It waits for the layer switches still on their way, so
 * that the question never overtakes the switch it follows.
 */
function askMarkets(): void {
  window.setTimeout(() => void layerQueue.then(async () => {
    if (!state?.layers.markets) return;
    try {
      const answer = await api.getMarkets();
      const held = bus.latest("markets")?.rev ?? 0;
      // Never older than what a message has already brought.
      if (state?.layers.markets && answer.on === true && answer.rev >= held) publishMarkets(answer.rev, answer.figures);
    } catch (error) {
      console.warn("could not read the market figures", error);
    }
  }), 0);
}

/** Tells the map and the panel what races the engine holds; `rev` 0, no races and no `next` while the layer is off. */
function publishRaces(rev: number, races: unknown, next: unknown): void {
  bus.emit("races", {
    rev: Number.isFinite(rev) && rev > 0 ? Math.floor(rev) : 0, races: cleanRaces(races), next: cleanNext(next),
  });
}

/**
 * Tells the race form what live standings and results the engine holds ("Live race standings");
 * rev 0 and none while the layer is off.
 */
function publishStandings(rev: number, standings: unknown): void {
  bus.emit("races:standings", {
    rev: Number.isFinite(rev) && rev > 0 ? Math.floor(rev) : 0, standings: cleanStandings(standings),
  });
}

/**
 * Tells the map, the card, the banner and the Outbreaks list what hazards (and outbreak notices) the engine holds;
 * rev 0 and nothing while the layer is off. An older engine sends no `outbreaks`: none.
 */
function publishHazards(rev: number, hazards: unknown, alerts: unknown, outbreaks: unknown = []): void {
  bus.emit("hazards", {
    rev: Number.isFinite(rev) && rev > 0 ? Math.floor(rev) : 0, hazards: cleanHazards(hazards),
    alerts: cleanHazardAlerts(alerts), outbreaks: cleanOutbreaks(outbreaks),
  });
}

/** Asks for the hazards, as askRaces does: the safety net for a window that was not listening. */
function askHazards(): void {
  window.setTimeout(() => void layerQueue.then(async () => {
    if (state?.layers.hazards !== true) return;
    try {
      const answer = await api.getHazards();
      const held = bus.latest("hazards")?.rev ?? 0;
      if (state?.layers.hazards === true && answer.on === true && answer.rev >= held) {
        publishHazards(answer.rev, answer.hazards, answer.alerts, answer.outbreaks);
      }
    } catch (error) {
      console.warn("could not read the hazards", error);
    }
  }), 0);
}

/** Tells the panel, the banner and the strip what travel advice the engine holds; rev 0 and nothing while off. */
function publishAdvisories(raw: unknown): void {
  bus.emit("advisories", cleanAdvisories(raw));
}

/** Asks for the travel advice, as askHazards does: the safety net for a window that was not listening. */
function askAdvisories(): void {
  window.setTimeout(() => void layerQueue.then(async () => {
    if (state?.layers.advisories !== true) return;
    try {
      const answer = await api.getAdvisories() as Record<string, unknown> | null;
      const held = bus.latest("advisories")?.rev ?? 0;
      const rev = typeof answer?.rev === "number" ? answer.rev : 0;
      if (state?.layers.advisories === true && answer?.on === true && rev >= held) publishAdvisories(answer);
    } catch (error) {
      console.warn("could not read the travel advice", error);
    }
  }), 0);
}

/**
 * Tells the map and the card what the From satellites layers show. A part whose layer is off is
 * shown as off, whatever arrives; with all four off, nothing is shown (NO_SPACE).
 */
function publishSpace(made: SpaceAnswer): void {
  const layers = state?.layers;
  if (state !== undefined && !spaceAny(layers)) return;
  bus.emit("space", {
    ...made,
    clouds: layers?.clouds === false ? NO_SPACE.clouds : made.clouds,
    fires: layers?.fires === false ? NO_SPACE.fires : made.fires,
    ash: layers?.ash === false ? NO_SPACE.ash : made.ash,
    aurora: layers?.aurora === false ? NO_SPACE.aurora : made.aurora,
  });
}

/**
 * Asks for the From satellites layers: the safety net for a window that was not listening. Its answer is
 * shown only while a layer is still on, and never over a newer message (rev).
 */
function askSpace(): void {
  window.setTimeout(() => void layerQueue.then(async () => {
    if (!spaceAny(state?.layers)) return;
    try {
      const answer = cleanSpace(await api.getSpace());
      const held = bus.latest("space")?.rev ?? 0;
      if (spaceAny(state?.layers) && answer.rev >= held) publishSpace(answer);
    } catch (error) {
      console.warn("could not read the From satellites layers", error);
    }
  }), 0);
}

/** The safety net's timer: (re)started while a layer is on, gone while all four are off. */
function armSpaceNet(): void {
  if (spaceTimer !== undefined) window.clearTimeout(spaceTimer);
  spaceTimer = undefined;
  if (!spaceAny(state?.layers)) return;
  spaceTimer = window.setTimeout(() => {
    spaceTimer = undefined;
    askSpace();
    armSpaceNet();
  }, SPACE_ASK_MS);
}

/**
 * Asks for the races, as askMarkets does: the safety net for a window that was
 * not listening when the engine sent them. Never before a switch it follows.
 */
function askRaces(): void {
  window.setTimeout(() => void layerQueue.then(async () => {
    if (state?.layers.races !== true) return;
    try {
      const answer = await api.getRaces();
      const held = bus.latest("races")?.rev ?? 0;
      if (state?.layers.races === true && answer.on === true && answer.rev >= held) {
        publishRaces(answer.rev, answer.races, answer.next);
      }
      // Their standings the same way: never older than what a message has already brought.
      const standings = await api.getRaceStandings();
      const heldTables = bus.latest("races:standings")?.rev ?? 0;
      if (state?.layers.races === true && standings.on === true && standings.rev >= heldTables) {
        publishStandings(standings.rev, standings.standings);
      }
    } catch (error) {
      console.warn("could not read the races", error);
    }
  }), 0);
}

/**
 * Tells the map and the card what the weather maps show. A question's answer
 * never overrides a newer message; what is switched off is not shown,
 * whatever arrives (the forecast while Temperature, Rain and Wind are off;
 * the radar while Radar is off).
 */
function publishWx(raw: unknown): void {
  let clean = cleanWx(raw);
  const held = bus.latest("wxmaps");
  if ((clean.on || clean.radar.on) && (state === undefined || !wxAny(state.layers))) return;
  if (olderWx(clean, held)) return;
  if (clean.on && !wxForecastOn(state?.layers)) {
    clean = { ...NO_WX, rev: clean.rev, legends: clean.legends, radar: clean.radar };
  }
  if (clean.radar.on && state?.layers.radar !== true) clean = { ...clean, radar: { ...NO_RADAR } };
  bus.emit("wxmaps", clean);
}

/** Asks for the weather maps: the safety net, as askMarkets is. Never before a switch it follows. */
function askWx(): void {
  window.setTimeout(() => void layerQueue.then(async () => {
    if (!state || !wxAny(state.layers)) return;
    try {
      publishWx(await api.getWx());
    } catch (error) {
      console.warn("could not read the weather maps", error);
    }
  }), 0);
}

/** The card's slider: the step the maps show. */
function setWxTime(ahead: number): void {
  if (!state || !wxForecastOn(state.layers)) return;
  api.setWxTime(ahead).then(publishWx, (error) => console.warn("could not choose the weather maps' time", error));
}

function publish(next: State): void {
  const weatherWas = state?.layers.weather === true;
  const wxWas = wxAny(state?.layers);
  const forecastWas = wxForecastOn(state?.layers);
  const radarWas = state?.layers.radar === true;
  const newsWas = state?.layers.news === true;
  const marketsWas = state?.layers.markets === true;
  const racesWas = state?.layers.races === true;
  const hazardsWas = state?.layers.hazards === true;
  const advisoriesWas = state?.layers.advisories === true;
  const spaceWas = SPACE_LAYERS.filter((layer) => state?.layers[layer] === true);
  state = next;
  bus.emit("state", next);
  // Off: the circles and the count go at once, without waiting for the engine to say so.
  if (newsWas && next.layers.news !== true && bus.latest("news")?.total !== 0) bus.emit("news", { ...NO_NEWS });
  // The same for the ribbon: the figures go at once, and none is kept to be shown later as if it were new.
  const marketsIs = next.layers.markets === true;
  if (marketsWas && !marketsIs && bus.latest("markets")?.rev !== 0) publishMarkets(0, []);
  if (marketsIs && !marketsWas) askMarkets();
  // The races the same way: off, the markers and the note go at once.
  const racesIs = next.layers.races === true;
  if (racesWas && !racesIs && bus.latest("races")?.rev !== 0) publishRaces(0, [], null);
  // Their standings too: off, every table goes at once.
  if (racesWas && !racesIs && (bus.latest("races:standings")?.rev ?? 0) !== 0) publishStandings(0, []);
  if (racesIs && !racesWas) askRaces();
  // The hazards the same way.
  const hazardsIs = next.layers.hazards === true;
  if (hazardsWas && !hazardsIs && bus.latest("hazards")?.rev !== 0) publishHazards(0, [], []);
  if (hazardsIs && !hazardsWas) askHazards();
  // And the travel advice: off, the panel empties at once.
  const advisoriesIs = next.layers.advisories === true;
  if (advisoriesWas && !advisoriesIs && bus.latest("advisories")?.rev !== 0) bus.emit("advisories", { ...NO_ADVISORIES });
  if (advisoriesIs && !advisoriesWas) askAdvisories();
  // From satellites: all four off, everything goes at once (rev 0: the next answer is never held back); a layer
  // that came on is asked for; the safety net runs only while one is on.
  const spaceIs = SPACE_LAYERS.filter((layer) => next.layers[layer] === true);
  if (spaceWas.length && !spaceIs.length) {
    if (bus.latest("space")?.rev !== 0) bus.emit("space", NO_SPACE);
  } else if (spaceIs.length && spaceIs.join() !== spaceWas.join()) {
    const held = bus.latest("space");
    // A layer just switched off goes from the map at once.
    if (held) publishSpace(held);
    if (spaceIs.some((layer) => !spaceWas.includes(layer))) askSpace();
  }
  if ((spaceWas.length > 0) !== (spaceIs.length > 0)) armSpaceNet();
  // The weather maps the same way: off, the colours, the wind and the card go at once.
  const wxIs = wxAny(next.layers);
  const wxHeld = bus.latest("wxmaps");
  if (wxWas && !wxIs && (wxHeld?.on !== false || wxHeld.radar.on)) bus.emit("wxmaps", cleanWx(null));
  // And asked again when the forecast or the radar comes on beside a map already on: the engine's
  // message may have come before this state, and was then put aside by publishWx.
  const forecastCame = wxForecastOn(next.layers) && !forecastWas;
  const radarCame = next.layers.radar === true && !radarWas;
  if (wxIs && (!wxWas || forecastCame || radarCame)) askWx();
  const weatherIs = next.layers.weather === true;
  if (weatherIs && !weatherWas) void refreshWeather();
  // Off: the last reading is dropped, so that it is not shown again as if it were new.
  if (!weatherIs && weatherWas) bus.emit("weather", null);
}

/** Reads the weather of the view. The engine also sends it by itself whenever it changes. */
async function refreshWeather(): Promise<void> {
  try {
    const weather = await api.getWeather();
    if (state?.layers.weather) bus.emit("weather", weather);
  } catch (error) {
    console.warn("could not read the weather", error);
  }
}

/**
 * Saves a change of the settings now, publishes the new state, and settles
 * when the engine has answered: for the Settings panel's "Saved" line. A
 * refusal rejects with an EngineSaid carrying the engine's sentence. The
 * bus event "settings:set" stays as it is for everything else.
 */
export async function saveSettingsNow(patch: Partial<Settings>): Promise<Settings> {
  const settings = await api.saveSettingsSaying(patch);
  if (state) publish({ ...state, settings });
  return settings;
}

function saveSettings(patch: Partial<Settings>): void {
  api.saveSettings(patch).then(
    (settings) => { if (state) publish({ ...state, settings }); },
    (error) => console.error("could not save the settings", error),
  );
}

async function refreshState(): Promise<void> {
  const request = ++stateRequests;
  statusDuringRequest = undefined;
  try {
    const fresh = await api.getState();
    // A newer request is on its way; let that one answer.
    if (request !== stateRequests) return;
    // (Read through a cast: the compiler cannot see that a message may have set it meanwhile.)
    const latest = { ...fresh, ...(statusDuringRequest as Status | undefined) };
    publish({ ...latest, layers: { ...latest.layers, ...layersWished } });
    restoreHazards();
    // The "update" message that comes with every connection is the newer word; this is the first.
    const update = cleanUpdate(fresh.update);
    if (update && !bus.latest("update")) bus.emit("update", update);
  } catch (error) {
    console.error("could not read the engine's state", error);
  }
}

/**
 * The Hazards layer was on when last switched: on again, once, as the page
 * starts. Done only once the switch was really sent: with the link down it
 * is tried again when the link is back. The Ports and Airports layers the
 * same way, in the same one switch.
 */
function restoreHazards(): void {
  if (hazardsRestored || !state) return;
  const settings = state.settings;
  const patch: Partial<Layers> = {};
  if (settings.hazards_on === true && state.layers.hazards !== true) patch.hazards = true;
  if (settings.ports_on === true && state.layers.ports !== true) patch.ports = true;
  if (settings.airports_on === true && state.layers.airports !== true) patch.airports = true;
  if (settings.advisories_on === true && state.layers.advisories !== true) patch.advisories = true;
  for (const layer of SPACE_LAYERS) {
    if (settings[SPACE_SETTINGS[layer]] === true && state.layers[layer] !== true) patch[layer] = true;
  }
  if (Object.keys(patch).length === 0) hazardsRestored = true;
  else hazardsRestored = setLayers(patch);
}

/** Switches layers. False when nothing could be sent (the link is down). */
function setLayers(patch: Partial<Layers>): boolean {
  // With the engine gone nothing can be switched, and the strip says why.
  if (!state || bus.latest("net:link")?.up === false) return false;
  const before = state.layers;
  const request = ++layerRequests;
  layersWished = { ...layersWished, ...patch };
  // Shown at once; the engine's answer is the truth.
  publish({ ...state, layers: { ...before, ...patch } });
  const answered = layerQueue.then(() => api.setLayers(patch));
  layerQueue = answered.then(
    (layers) => {
      // An earlier answer describes a moment the user has already moved on from.
      if (request !== layerRequests) return;
      layersWished = {};
      if (state) publish({ ...state, layers });
    },
    async (error) => {
      console.error("could not switch layers", error);
      if (request !== layerRequests) return;
      layersWished = {};
      const published = state;
      await refreshState();
      // The engine could not even be asked: take the switch back.
      if (state === published && state) publish({ ...state, layers: before });
    },
  );
  return true;
}

function saveStyle(style: Settings["map_style"]): void {
  api.saveSettings({ map_style: style }).then(
    (settings) => { if (state) publish({ ...state, settings }); },
    (error) => console.error("could not save the map style", error),
  );
}

function connect(fleet: FleetSink): void {
  const ws = new WebSocket(`ws://${location.host}/ws`);
  socket = ws;
  ws.onopen = () => {
    retryMs = RETRY_FIRST_MS;
    bus.emit("net:link", { up: true });
    // The remembered Hazards switch, if the link was down when the page first read the state.
    restoreHazards();
    if (wasConnected) {
      // The engine sends the whole picture to a new connection, so start
      // clean rather than keep objects that left while the link was down.
      // Whatever is tracked stays tracked and is picked up again from that picture.
      fleet.reset();
      void refreshState();
      if (state?.layers.weather) void refreshWeather();
      if (state?.layers.markets) askMarkets();
      if (state?.layers.races) askRaces();
      if (state?.layers.hazards) askHazards();
      if (state?.layers.advisories) askAdvisories();
      if (wxAny(state?.layers)) askWx();
      if (spaceAny(state?.layers)) askSpace();
    }
    wasConnected = true;
    send({ t: "follow", id: followed });
    viewUnsent = view !== undefined;
    scheduleView();
  };
  ws.onmessage = (event) => receive(JSON.parse(event.data as string) as FromEngine, fleet);
  ws.onclose = () => {
    if (bus.latest("net:link")?.up !== false) bus.emit("net:link", { up: false });
    setTimeout(() => connect(fleet), retryMs);
    retryMs = Math.min(retryMs * 2, RETRY_LONGEST_MS);
  };
}

function receive(message: FromEngine, fleet: FleetSink): void {
  switch (message.t) {
    case "hello":
      if (message.v !== PROTOCOL_VERSION) {
        console.error(`the engine speaks protocol ${message.v}, this window ${PROTOCOL_VERSION}`);
      }
      syncClock(message.now);
      break;
    case "upd":
      syncClock(message.now);
      fleet.update(message.items);
      break;
    case "gone":
      fleet.remove(message.ids);
      break;
    case "status": {
      const status = { layers: message.layers, sources: message.sources };
      statusDuringRequest = status;
      if (state) publish({ ...state, ...status, layers: { ...status.layers, ...layersWished } });
      break;
    }
    case "weather": {
      const { t: _t, ...weather } = message;
      if (state?.layers.weather) bus.emit("weather", weather);
      break;
    }
    case "news": {
      // Counts and circles only; the list itself is read from /api/news when the News tab needs it.
      const pins = Array.isArray(message.pins) ? message.pins : [];
      // A message still on its way when the layer was switched off must not bring the circles back.
      const off = state !== undefined && state.layers.news !== true;
      // The alerts and the sinking markers are checked here, once; an engine that sends none sends empty lists.
      bus.emit("news", off ? { ...NO_NEWS } : {
        rev: message.rev, total: message.total, pins, oil: message.oil ?? null,
        alerts: cleanAlerts(message.alerts), sinkings: cleanSinkings(message.sinkings),
      });
      break;
    }
    case "markets":
      // The whole list, every time. A message still on its way when the layer was
      // switched off is dropped: the ribbon is already empty and stays so.
      if (state !== undefined && state.layers.markets !== true) break;
      publishMarkets(message.rev, message.figures);
      break;
    case "races":
      // The whole list, every time; one still on its way when the layer went off is dropped.
      if (state !== undefined && state.layers.races !== true) break;
      publishRaces(message.rev, message.races, message.next);
      break;
    case "standings":
      // Every table, every time; one still on its way when the layer went off is dropped.
      if (state !== undefined && state.layers.races !== true) break;
      publishStandings(message.rev, message.standings);
      break;
    case "hazards":
      // The same: the whole list and the alerts, every time.
      if (state !== undefined && state.layers.hazards !== true) break;
      publishHazards(message.rev, message.hazards, message.alerts, message.outbreaks);
      break;
    case "advisories":
      // The same: every row and the alerts, every time.
      if (state !== undefined && state.layers.advisories !== true) break;
      publishAdvisories(message);
      break;
    case "wxmaps":
      publishWx(message);
      break;
    case "space":
      // The four layers' parts, every time; one still on its way when all four went off is dropped.
      if (state !== undefined && !spaceAny(state.layers)) break;
      publishSpace(cleanSpace(message));
      armSpaceNet();
      break;
    case "update": {
      const { t: _t, ...rest } = message;
      const update = cleanUpdate(rest);
      if (update) bus.emit("update", update);
      break;
    }
    case "favourites":
      // The starred ships and planes (no positions): the hover card's star and the details panel's.
      bus.emit("favourites", { rev: Number.isFinite(message.rev) && message.rev > 0 ? Math.floor(message.rev) : 0,
        starred: cleanStarred(message.starred) });
      break;
    case "window":
      // The window was minimised: whatever plays in it stops (the camera panel listens).
      if (message.state === "minimised") bus.emit("window:minimised", { at: performance.now() });
      break;
    case "packs": {
      // A map was installed or removed, or a map of the user's own server came or went: the map, the toolbar and
      // Settings follow the state, no restart.
      const packs = cleanAnyPacks(message.packs);
      if (state && packs) publish({ ...state, packs });
      break;
    }
  }
}

function send(message: ToEngine): boolean {
  if (socket?.readyState !== WebSocket.OPEN) return false;
  socket.send(JSON.stringify(message));
  return true;
}

/**
 * Sends the latest view, but never more than twice a second (every 15 seconds while the globe spins, unless
 * `now`: a fling just slowed down to the slow speed).
 */
function scheduleView(now = false): void {
  if (!viewUnsent || viewTimer !== undefined) return;
  const every = spinning() && !now ? SPIN_VIEW_INTERVAL_MS : VIEW_INTERVAL_MS;
  const wait = Math.max(0, viewSentAt + every - performance.now());
  viewTimer = window.setTimeout(() => {
    viewTimer = undefined;
    // If the link is down the view stays unsent until it is back.
    if (view && send(view)) {
      viewUnsent = false;
      viewSentAt = performance.now();
    }
  }, wait);
}
