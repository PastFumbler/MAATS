// Calls to the engine's HTTP routes. See docs/ARCHITECTURE.md, "HTTP routes".
// GIVEN file: both the map side and the interface side use these; keep the signatures.

import type {
  CameraDetail, CameraList, HazardsList, KeyName, Layers, LinkId, MarketHistory, MarketsList, NewsAreaAnswer, NewsBusiest,
  NewsBusyPlaceAnswer, NewsItem, NewsList, NewsWorld,
  ObjectDetail, Photo,
  RacesList, Settings, StandingsList, State, Weather, WeatherHere,
} from "./protocol";
import { zoomDown } from "./camlogic";
import type { WireShape } from "./watchedareaslogic";

/** A refusal of the engine's: its status, and the plain sentence it gave (null when it gave none). */
export class EngineSaid extends Error {
  constructor(readonly status: number, readonly sentence: string | null) {
    super(sentence ?? `the engine answered ${status}`);
  }
}

async function call<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const reply = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
  if (!reply.ok) throw new Error(`${method} ${path} answered ${reply.status}`);
  // 204: done, with nothing to say.
  if (reply.status === 204) return undefined as T;
  return (await reply.json()) as T;
}

export const api = {
  getState: () => call<State>("GET", "/api/state"),
  setLayers: (layers: Partial<Layers>) => call<Layers>("POST", "/api/layers", layers),
  saveSettings: (patch: Partial<Settings>) => call<Settings>("PUT", "/api/settings", patch),
  /**
   * The same, sent while the page goes away (the window closes or reloads):
   * the browser finishes the request after the page has gone. Nothing is
   * read back. A body over the browser's 64 kB limit for that goes the
   * ordinary way, which may then not arrive.
   */
  saveSettingsOnLeave: (patch: Partial<Settings>): void => {
    const body = JSON.stringify(patch);
    void fetch("/api/settings", {
      method: "PUT", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body,
      keepalive: body.length < 60_000,
    }).catch(() => { /* the page is going: nothing to tell */ });
  },
  getObject: (id: string) => call<ObjectDetail>("GET", `/api/object/${encodeURIComponent(id)}`),
  /**
   * The cameras inside a box [west, south, east, north]. Empty below zoom 5; only the live streams below zoom 9.
   * The zoom is cut down to one decimal, never rounded up: 8.96 must not reach the engine as 9.0.
   */
  getCameras: (bbox: readonly number[], zoom: number) => call<CameraList>("GET",
    `/api/cameras?bbox=${bbox.map((value) => value.toFixed(4)).join(",")}&zoom=${zoomDown(zoom).toFixed(1)}`),
  /** One camera's full record. Some addresses in it expire: ask again before each use. */
  getCamera: (id: string) => call<CameraDetail>("GET", `/api/camera/${encodeURIComponent(id)}`),
  /** Asks the engine to open a camera's own page in the PC's browser. Only the id is sent, never an address. */
  openCamera: (id: string) => call<void>("POST", "/api/open", { camera: id }),
  /**
   * Asks the engine to open the page of the photo it last answered for this ship or plane
   * in the PC's browser. Only the object's id is sent, never an address.
   */
  openPhoto: (id: string) => call<void>("POST", "/api/open", { photo: id }),
  /**
   * One photo of a ship or plane, or `{found: false}`. Asked only when its details
   * panel opens; the engine does the looking up. `signal` gives the question up.
   */
  getPhoto: (id: string, signal?: AbortSignal) =>
    call<Photo>("GET", `/api/photo/${encodeURIComponent(id)}`, undefined, signal),
  getWeather: () => call<Weather>("GET", "/api/weather"),
  /**
   * The weather of the spot under the resting pointer (asked only while Weather is on). The engine rounds the
   * spot to a square of about 5 km; `signal` gives the question up when the pointer moves on.
   */
  getWeatherAt: (lat: number, lon: number, signal?: AbortSignal) =>
    call<WeatherHere>("GET", `/api/weather/at?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`, undefined, signal),
  /** The whole news list (at most 300 rows), newest first. The window filters it itself. */
  getNews: () => call<NewsList>("GET", "/api/news"),
  /**
   * The US trucking part of the News tab ("US trucking news"): only the US trucking sources' items, newest first,
   * with the weekly US diesel price (null while its source is off). Untrusted: cleanTrucking (truckinglogic.ts).
   */
  getTruckingNews: (limit = 40) => call<unknown>("GET", `/api/news?group=trucking&limit=${limit}`),
  /** One news item in full: an official text and its credit; for a press story the headline only. */
  getNewsItem: (id: string) => call<NewsItem>("GET", `/api/news/${encodeURIComponent(id)}`),
  /** Asks the engine to open a news item's page in the PC's browser. Only the id is sent: the window holds no address. */
  openNews: (id: string) => call<void>("POST", "/api/open", { news: id }),
  /**
   * The TL;DR of a news item (docs/ARCHITECTURE.md, "TL;DR in a news item"): start it (or join the one being made),
   * ask where it stands, and cancel it when the item's view closes. A refusal throws an EngineSaid whose sentence
   * is the engine's reason code (409: "off" or "not-allowed"). Untrusted: cleanTldr.
   */
  startTldr: (id: string) => tldrCall("POST", `/api/news/${encodeURIComponent(id)}/tldr`),
  getTldr: (id: string, signal?: AbortSignal) => tldrCall("GET", `/api/news/${encodeURIComponent(id)}/tldr`, signal),
  cancelTldr: (id: string) => tldrCall("POST", `/api/news/${encodeURIComponent(id)}/tldr/cancel`),
  /** Settings, News: is a local AI running and its models. Asked only when that tab is shown. Untrusted: cleanTldrModels. */
  getTldrModels: () => tldrCall("GET", "/api/tldr/models"),
  /** Tells the engine these items were read (their view was opened and closed). Answers the ids it marked. */
  markNewsRead: (ids: string[]) => call<{ read: string[] }>("POST", "/api/news/read", { ids }),
  /**
   * "Look for news in this area": the news held that names a place of the box
   * [west, south, east, north] or lies in it. Untrusted: check with cleanArea.
   */
  findAreaNews: (bbox: [number, number, number, number]) => call<NewsAreaAnswer>("POST", "/api/news/area", { bbox }),
  /**
   * "Busiest places" in the News tab: the places with the most stories held of the last 24 hours, counted by the
   * engine. Untrusted: check with cleanBusiest.
   */
  getBusiest: () => call<NewsBusiest>("GET", "/api/news/busiest"),
  /** One busiest place's stories, in the shape of an area's news. Untrusted: check with cleanArea. */
  getBusyPlace: (key: string) => call<NewsBusyPlaceAnswer>("GET", `/api/news/busiest/${encodeURIComponent(key)}`),
  /**
   * World today from Wikipedia ("World today from Wikipedia"): the days the engine holds of Wikipedia's Current
   * events, each event with the places it names. No address in it. Untrusted: check with cleanWorld.
   */
  getWorld: () => call<NewsWorld>("GET", "/api/news/world"),
  /**
   * Asks the engine to open a page of World today in the PC's browser: a day's page ("page:<day>"), an article an
   * event links ("<event id>/link:<n>") or a topic above it ("<event id>/topic:<n>"), the portal or the licence.
   * The engine builds the address; the window never holds one.
   */
  openWorld: (which: string) => call<void>("POST", "/api/open", { world: which }),
  /**
   * The market figures the engine holds. The engine sends them by itself whenever
   * they change; this is for a window that missed the message. Untrusted: check with cleanFigures.
   */
  getMarkets: () => call<MarketsList>("GET", "/api/markets"),
  /**
   * The races the engine holds (docs/ARCHITECTURE.md, "Races"). The engine sends
   * them by itself whenever they change; this is for a window that missed the
   * message. Untrusted: check with cleanRaces and cleanNext.
   */
  getRaces: () => call<RacesList>("GET", "/api/races"),
  /**
   * The live standings and results the engine holds (docs/ARCHITECTURE.md, "Live race standings"),
   * for a window that missed the "standings" message. Untrusted: check with cleanStandings.
   */
  getRaceStandings: () => call<StandingsList>("GET", "/api/races/standings"),
  getHazards: () => call<HazardsList>("GET", "/api/hazards"),
  /** The weather maps (docs/ARCHITECTURE.md, "Weather maps"): checked by cleanWx before use. */
  getWx: () => call<unknown>("GET", "/api/wx"),
  /** The From satellites layers (docs/ARCHITECTURE.md, "From satellites"): checked by cleanSpace before use. */
  getSpace: () => call<unknown>("GET", "/api/space"),
  /**
   * The fire hot spots of one data version, as the engine's small binary (read by readFires). Only an engine path
   * (/api/space/fires/<version>.bin) is ever asked; `signal` gives the question up.
   */
  getSpaceFires: async (path: string, signal?: AbortSignal): Promise<ArrayBuffer> => {
    if (!/^\/api\/space\/fires\/\d{1,20}\.bin$/.test(path)) throw new Error(`not a hot spot path: ${path}`);
    const reply = await fetch(path, { credentials: "same-origin", signal });
    if (!reply.ok) throw new Error(`GET ${path} answered ${reply.status}`);
    return reply.arrayBuffer();
  },
  /** The step the weather maps show, in hours after "now" (0 to 48, steps of 3). */
  setWxTime: (ahead: number) => call<unknown>("POST", "/api/wx/time", { ahead }),
  /**
   * Asks the engine to open the free YouTube stream of a race's series in the
   * PC's browser. Only the race's id is sent: the window never holds the address.
   */
  openRace: (id: string) => call<void>("POST", "/api/open", { race: id }),
  openHazard: (id: string) => call<void>("POST", "/api/open", { hazard: id }),
  /**
   * The government travel advice the engine holds (docs/ARCHITECTURE.md, "Travel advice"), for a window that missed
   * the "advisories" message. Untrusted: check with cleanAdvisories.
   */
  getAdvisories: () => call<unknown>("GET", "/api/advisories"),
  /**
   * Asks the engine to open a government's own page of its travel advice for a country in the PC's browser.
   * Only the government and the country's key are sent: the window never holds the address.
   */
  openAdvisory: (gov: string, key: string) => call<void>("POST", "/api/open", { advisory: `${gov}:${key}` }),
  /**
   * The ports and airports inside a box [west, south, east, north] at a zoom (docs/ARCHITECTURE.md, "Ports and
   * airports on the map"). Untrusted: check with cleanInfraView. `signal` gives the question up.
   */
  getInfra: (bbox: readonly number[], zoom: number, signal?: AbortSignal) => call<unknown>("GET",
    `/api/infra?bbox=${bbox.map((value) => value.toFixed(4)).join(",")}&zoom=${zoom.toFixed(2)}`, undefined, signal),
  /** One port's or airport's card. Untrusted: check with cleanInfraCard. */
  getInfraCard: (id: string, signal?: AbortSignal) =>
    call<unknown>("GET", `/api/infra/${encodeURIComponent(id)}`, undefined, signal),
  /**
   * Asks the engine to open a port's or airport's Wikipedia page or official site in the PC's browser.
   * Only the place's id and which page are sent: the window never holds the address.
   */
  openPlace: (which: "wikipedia" | "site", id: string) => call<void>("POST", "/api/open", { place: `${which}:${id}` }),
  /**
   * One country's card (docs/ARCHITECTURE.md, "Countries", "The card"): its description and key facts, the ships
   * and planes of that country, its news. Untrusted: check with cleanCountryCard. `signal` gives the question up.
   */
  getCountryCard: (key: string, signal?: AbortSignal) =>
    call<unknown>("GET", `/api/country/${encodeURIComponent(key)}`, undefined, signal),
  /**
   * Asks the engine to open a country's Wikipedia article ("wikipedia:<key>") or the licence its words are under
   * ("licence") in the PC's browser. The window never holds the article's address.
   */
  openCountry: (which: `wikipedia:${string}` | "licence") => call<void>("POST", "/api/open", { country: which }),
  /**
   * The outline of a race's track, or why there is none (docs/ARCHITECTURE.md,
   * "Races", "Track outlines"). The first time it may take a while (the engine
   * downloads what it needs). Untrusted: check with cleanTrack. `signal` gives the question up.
   */
  getRaceTrack: (id: string, signal?: AbortSignal) =>
    call<unknown>("GET", `/api/races/${encodeURIComponent(id)}/track`, undefined, signal),
  /**
   * The past of one market figure, for its chart. The engine asks the source
   * at most once a day and only when a chart asks. Untrusted: check with
   * cleanHistory. A refusal throws an EngineSaid carrying the engine's own
   * sentence. `signal` gives the question up.
   */
  getMarketHistory: async (id: string, range: MarketHistory["range"], signal?: AbortSignal): Promise<unknown> => {
    const path = `/api/markets/history/${encodeURIComponent(id)}?range=${range}`;
    const reply = await fetch(path, { credentials: "same-origin", signal });
    if (reply.ok) return reply.json();
    let sentence: string | null = null;
    try {
      const said = (await reply.json()) as { error?: unknown };
      if (typeof said.error === "string") sentence = said.error.slice(0, 240).replace(/\s+/g, " ").trim() || null;
    } catch {
      // Not the engine's JSON: there is no sentence to show.
    }
    throw new EngineSaid(reply.status, sentence);
  },
  /**
   * Finds ships and planes transmitting now. `remote`: also look the query up
   * at adsb.fi (asked at most once per settled text; see ui/search.ts).
   * Untrusted: check with cleanAnswer. `signal` gives the question up.
   */
  search: (q: string, remote: boolean, signal?: AbortSignal) => call<unknown>("GET",
    `/api/search?q=${encodeURIComponent(q)}${remote ? "&remote=1" : ""}`, undefined, signal),

  // ------------------------------------------------------------ the Settings panel
  // docs/ARCHITECTURE.md, "Settings panel". Every answer is untrusted: settingslogic.ts checks it.
  // A refusal throws an EngineSaid carrying the engine's own sentence.

  /** The same as saveSettings, but a refusal throws the engine's sentence, for the panel's "Saved" line. */
  saveSettingsSaying: (patch: Partial<Settings>) => ask<Settings>("PUT", "/api/settings", patch),
  /** Whether each key is set (and its last four characters for a long one). Never a key. */
  getKeys: () => ask<unknown>("GET", "/api/keys"),
  /**
   * Sends a new key to the engine, which saves it (an Open Waters token only
   * once Open Waters accepted it). The key goes out in this one request's body
   * and is never kept, logged or put anywhere by the page.
   */
  saveKey: (name: KeyName, value: string, address?: string) => ask<unknown>("PUT",
    `/api/keys/${encodeURIComponent(name)}`, address ? { value, address } : { value }),
  /**
   * Asks the key's service once: the text given, or (none given) the key saved. Saves nothing. `address`: Server
   * maps only, the server's address typed beside a key pasted alone (a map pass holds both).
   */
  testKey: (name: KeyName, value?: string, address?: string) => ask<unknown>("POST",
    `/api/keys/${encodeURIComponent(name)}/test`, value === undefined ? {} : address ? { value, address } : { value }),
  removeKey: (name: KeyName) => ask<unknown>("DELETE", `/api/keys/${encodeURIComponent(name)}`),
  /** The sizes of the parts of the data folder. */
  getStorage: () => ask<unknown>("GET", "/api/storage"),
  /** "camera-lists" (only while Cameras is off) or "favourites" (their recorded positions). Answers the new sizes. */
  clearStorage: (what: string) => ask<unknown>("POST", "/api/storage/clear", { what }),
  /** Starts a download of the place lists (used from the next start). Answers `{job}`. */
  startPlaces: () => ask<unknown>("POST", "/api/places/download", {}),
  /** The running download, or the last one of this engine's life: `{job}` (null when none). */
  getPlacesJob: () => ask<unknown>("GET", "/api/places/download"),
  /** Asks the engine to open the data folder in Explorer. The page never names a path. */
  openFolder: () => ask<void>("POST", "/api/open", { folder: "data" }),
  /** Asks the engine to open one of its fixed addresses in the PC's browser ("map:<id>": that map's publisher). */
  openLink: (id: LinkId) => ask<void>("POST", "/api/open", { link: id }),

  // ------------------------------------------------------------ the Map library
  // docs/ARCHITECTURE.md, "Map library". Untrusted answers: maplibrarylogic.ts checks them.

  /** The catalogue's maps and how each stands on this PC, the job, the sizes and the free space. */
  getMaps: () => ask<unknown>("GET", "/api/maps"),
  /** Starts the download of one map of the catalogue. Answers `{job}`. */
  startMap: (id: string) => ask<unknown>("POST", "/api/maps/download", { id }),
  /** The running map download, or the last one of this engine's life: `{job}` (null when none). */
  getMapJob: () => ask<unknown>("GET", "/api/maps/download"),
  /**
   * Cancels the running map download; what arrived so far is thrown away. Answers `{job}`. With an id: that
   * map's download, running or paused (a paused one is thrown away). Answers `{job, said}`.
   */
  cancelMap: (id?: string) => ask<unknown>("POST", "/api/maps/download/cancel", id === undefined ? {} : { id }),
  /** Pauses the running download of a map downloaded in ranges; what arrived is kept for Resume. Answers `{job}`. */
  pauseMap: () => ask<unknown>("POST", "/api/maps/download/pause", {}),
  /** Carries on a paused download from where it stopped. Answers `{job}`. */
  resumeMap: (id: string) => ask<unknown>("POST", "/api/maps/download/resume", { id }),
  /** Removes one installed map of the catalogue. Answers `{maps, later, said}`. */
  removeMap: (id: string) => ask<unknown>("DELETE", `/api/maps/${encodeURIComponent(id)}`),

  // ------------------------------------------------------------ maps from your server
  // docs/ARCHITECTURE.md, "Maps from your server". Untrusted answers: serverlogic.ts checks them. No answer
  // ever holds the server's address or its key.

  /** SERVERINFO: whether a map pass is set, the link's state in words, the server's maps, the map cache. */
  getServer: () => ask<unknown>("GET", "/api/server"),
  /** Empties the map cache. Answers SERVERINFO. */
  clearServerCache: () => ask<unknown>("POST", "/api/server/cache/clear", {}),
  /** Fetches the fonts and symbols alone (a job of the Map library's kind). Answers `{job}` (202). */
  fetchMapAssets: () => ask<unknown>("POST", "/api/server/assets", {}),

  // ------------------------------------------------------------ knowing about updates
  // docs/ARCHITECTURE.md, "Installing", "Knowing about updates". Untrusted answers: updatelogic.ts checks them.

  /** Asks GitHub now, through the engine (at most once a minute). Answers UPDATE once GitHub has answered. */
  checkUpdate: () => ask<unknown>("POST", "/api/update/check", {}),
  /** "Later": the line is hidden until a version newer than this one appears. Answers UPDATE. */
  dismissUpdate: (version: string) => ask<unknown>("POST", "/api/update/dismiss", { version }),
  /**
   * Update: the engine downloads, checks and unpacks this version, then the app closes and opens
   * again on it. Answers `{job}` (202). A map or place-list download running: a 428 EngineSaid
   * carrying the question, until asked again with `stopDownloads` ("Update now").
   */
  installUpdate: (version: string, stopDownloads = false) =>
    ask<unknown>("POST", "/api/update/install", { version, stop_downloads: stopDownloads }),

  // ------------------------------------------------------------ What's new
  // docs/ARCHITECTURE.md, "What's new". Untrusted: whatsnewlogic.ts (cleanNotes) checks it.

  /** The app's own notes, newest first, and the version whose notes had been seen when this run started. */
  whatsNew: () => ask<unknown>("GET", "/api/whats-new"),

  // ------------------------------------------------------------ Favourites
  // docs/ARCHITECTURE.md, "Favourites (part 1)". Untrusted answers: favouritelogic.ts (cleanFavourites) checks them.

  /** Every favourite and how it stands. */
  getFavourites: () => ask<unknown>("GET", "/api/favourites"),
  /** Stars a ship or plane the app receives now. Answers the list; a refusal throws the engine's words. */
  addFavourite: (id: string) => ask<unknown>("POST", "/api/favourites", { id }),
  /** Removes one, and every position kept of it. Answers the list. */
  removeFavourite: (id: string) => ask<unknown>("DELETE", `/api/favourites/${encodeURIComponent(id)}`),
  // docs/ARCHITECTURE.md, "Favourites (part 1b): export and import". The engine opens Windows' own Save or Open
  // box; the page never names a path and never receives one. Untrusted answers: favouritesdatalogic.ts checks them.
  /** Every favourite and its positions, into a file the user chooses. Answers `{favourites, points}` or `{cancelled}`. */
  exportFavourites: () => ask<unknown>("POST", "/api/favourites/export", {}),
  /** Merges a file the user chooses. Answers `{added, updated, points}` or `{cancelled}`. */
  importFavourites: () => ask<unknown>("POST", "/api/favourites/import", {}),
  // docs/ARCHITECTURE.md, "Favourites (part 2)". Untrusted answers: favouritetriplogic.ts checks them.
  /** One favourite's trips, newest first (at most `limit`). */
  getFavouriteTrips: (id: string, limit: number) =>
    ask<unknown>("GET", `/api/favourites/${encodeURIComponent(id)}/trips?limit=${limit}`),
  /** One favourite's positions between two times (UTC seconds; either may be left out), at most 5,000. */
  getFavouritePath: (id: string, from: number | null, to: number | null) => {
    const query = [from === null ? "" : `from=${from}`, to === null ? "" : `to=${to}`].filter(Boolean).join("&");
    return ask<unknown>("GET", `/api/favourites/${encodeURIComponent(id)}/path${query ? `?${query}` : ""}`);
  },
  /** One favourite's positions or trips into a CSV or GPX file the user chooses in Windows' Save box. */
  exportFavourite: (id: string, body: { format: "csv" | "gpx"; what: "path" | "trips"; from: number | null; to: number | null }) =>
    ask<unknown>("POST", `/api/favourites/${encodeURIComponent(id)}/export`, body),
  // ------------------------------------------------------------ World briefing
  // docs/ARCHITECTURE.md, "World briefing (part 1)" and "(part 2)". Untrusted answers: briefinglogic.ts checks them.
  /** Starts making today's briefing: {"job"} (202), or a refusal with the engine's sentence (409 while one runs). */
  makeBriefing: () => ask<unknown>("POST", "/api/briefing/make", {}),
  /** Where the briefing being made stands: {"job": JOB | null}. */
  getBriefingJob: () => ask<unknown>("GET", "/api/briefing/make"),
  /** Today's briefing: {"briefing": BRIEFING | null}. */
  getBriefing: () => ask<unknown>("GET", "/api/briefing"),
  /** Stops the briefing being made: {"job"}, or a refusal (409: none is being made, or it is being saved). */
  stopBriefing: () => ask<unknown>("POST", "/api/briefing/stop", {}),
  /** The briefings kept on this PC, in short: {"days": [...]}. */
  getBriefingDays: () => ask<unknown>("GET", "/api/briefing/days"),
  /** One kept day's briefing, read only: {"briefing"}. The caller checks `day` (YYYY-MM-DD) first. */
  getBriefingDay: (day: string) => ask<unknown>("GET", `/api/briefing/day/${encodeURIComponent(day)}`),
  /**
   * Asks the engine to open a briefing's press story ("press:<n>") or credited Wikipedia page ("wiki:<n>") of that
   * day in the PC's browser. Only the day and the number are sent, never an address.
   */
  openBriefingLink: (day: string, which: string) => call<void>("POST", "/api/open", { briefing: `${day}/${which}` }),
  // ------------------------------------------------------------ Watched areas
  // docs/ARCHITECTURE.md, "Watched areas (part 1)". Untrusted answers: watchedareaslogic.ts checks them. Each change
  // answers the list of areas; a refusal throws the engine's sentence.

  /** The watched areas, each with how many of the news held lie in it and how many are new. */
  getAreas: () => ask<unknown>("GET", "/api/areas"),
  /** Watches a new area. Answers the list and `made`, the new area's id (201). */
  addArea: (name: string, shape: WireShape) => ask<unknown>("POST", "/api/areas", { name, shape }),
  renameArea: (id: string, name: string) => ask<unknown>("PUT", `/api/areas/${encodeURIComponent(id)}/name`, { name }),
  /** A new shape: what was found in the old one goes. */
  reshapeArea: (id: string, shape: WireShape) =>
    ask<unknown>("PUT", `/api/areas/${encodeURIComponent(id)}/shape`, { shape }),
  removeArea: (id: string) => ask<unknown>("DELETE", `/api/areas/${encodeURIComponent(id)}`),
  /** One area's items held now: those new since it was last looked at, and the others (newest first). */
  getAreaItems: (id: string) => ask<unknown>("GET", `/api/areas/${encodeURIComponent(id)}`),
  /** "Mark as seen": the area was looked at at `at` (the engine's clock, from its last answer). */
  areaSeen: (id: string, at: number) => ask<unknown>("POST", `/api/areas/${encodeURIComponent(id)}/seen`, { at }),
  // docs/ARCHITECTURE.md, "Watched areas (part 2)": an area's summary, written by the local AI from official notices
  // and the app's own counts. Only the area's id is sent; never a headline.
  /** Starts writing the area's summary: {"job"} (202), or a refusal with the engine's sentence (409 while busy). */
  makeAreaSummary: (id: string) => ask<unknown>("POST", `/api/areas/${encodeURIComponent(id)}/summary/make`, {}),
  /** Where the area's summary being written stands: {"job": JOB | null}. */
  getAreaSummaryJob: (id: string) => ask<unknown>("GET", `/api/areas/${encodeURIComponent(id)}/summary/make`),
  /** The area's latest summary: {"summary": SUMMARY | null}. */
  getAreaSummary: (id: string) => ask<unknown>("GET", `/api/areas/${encodeURIComponent(id)}/summary`),
  /** Stops the area's summary being written: {"job"}, or a refusal (409). */
  stopAreaSummary: (id: string) => ask<unknown>("POST", `/api/areas/${encodeURIComponent(id)}/summary/stop`, {}),
};

/** A TL;DR route: never from the browser's cache; a refusal carries its status and the engine's reason code. */
async function tldrCall(method: string, path: string, signal?: AbortSignal): Promise<unknown> {
  const reply = await fetch(path, { method, credentials: "same-origin", cache: "no-store", signal });
  if (!reply.ok) {
    let reason: string | null = null;
    try {
      const said = (await reply.json()) as { reason?: unknown };
      if (typeof said.reason === "string") reason = said.reason.slice(0, 40);
    } catch {
      // Not the engine's JSON: no reason to give.
    }
    throw new EngineSaid(reply.status, reason);
  }
  if (reply.status === 204) return undefined;
  return reply.json();
}

/** The engine's plain sentence in a refusal, or null when it gave none. */
async function sentenceOf(reply: Response): Promise<string | null> {
  try {
    const said = (await reply.json()) as { error?: unknown };
    if (typeof said.error === "string") return said.error.slice(0, 240).replace(/\s+/g, " ").trim() || null;
  } catch {
    // Not the engine's JSON: there is no sentence to show.
  }
  return null;
}

/**
 * A request of the Settings panel's routes: with the header that says it comes
 * from the page itself (`X-MAATS-Page: 1`), which another site's page could
 * not send without asking the engine first. A refusal throws an EngineSaid;
 * nothing of the request (a key may be in its body) is ever logged.
 */
async function ask<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { "X-MAATS-Page": "1" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const reply = await fetch(path, {
    method,
    credentials: "same-origin",
    cache: "no-store",
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!reply.ok) throw new EngineSaid(reply.status, await sentenceOf(reply));
  if (reply.status === 204) return undefined as T;
  return (await reply.json()) as T;
}
