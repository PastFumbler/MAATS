// Wire types shared with the engine. Mirror of engine/protocol.py: change both together.
// See docs/ARCHITECTURE.md, "Websocket messages".

export const PROTOCOL_VERSION = 1;

export const KIND_SHIP = 0;
export const KIND_PLANE = 1;

/** Positions of the fields inside an ITEM array. */
export const I = {
  id: 0, kind: 1, lat: 2, lon: 3, speed: 4, course: 5, ts: 6,
  heading: 7, cls: 8, name: 9, size: 10, alt: 11,
  // A ship's ITEM (docs/ARCHITECTURE.md, "Ship filters").
  flag: 12, type: 13, aisClass: 14, registry: 15,
  // A plane's ITEM, the same positions (docs/ARCHITECTURE.md, "Plane filters").
  airline: 12, typeCode: 13, country: 14, planeKind: 15,
  // A plane's shape, appended last (docs/ARCHITECTURE.md, "Plane shapes").
  planeShape: 16,
} as const;

export type Item = [
  id: string, kind: 0 | 1, lat: number, lon: number, speed_kn: number,
  course: number | null, ts: number, heading: number | null, cls: number,
  name: string | null, size_m: number | null, alt_ft: number | null,
  // A ship: flag, AIS type number, AIS class, registry. A plane: airline designator,
  // ICAO type code, country of its radio address, kind (PLANE_KINDS). An engine
  // older than the filters does not send them.
  fact12?: string | null, fact13?: number | string | null, fact14?: string | null, fact15?: string | null,
  // A plane only: its shape (planeshapelogic.ts), null when not known. An engine older than
  // 5 December 2026 does not send it: the generic plane is drawn.
  fact16?: string | null,
];

// ---------------------------------------------------------------- ship filters
// See docs/ARCHITECTURE.md, "Ship filters".

/** One choice of the filter: the ships whose value is listed, or every ship but those. */
export type FilterRule<T> = { only: T[] } | { except: T[] };

/** The setting `ship_filter`: a key left out lets every ship through that choice. */
export interface ShipFilter {
  flag?: FilterRule<string | null>;
  type?: FilterRule<number>;
  registry?: FilterRule<string | null>;
  class?: FilterRule<"A" | "B" | null>;
}

/** One detailed type: one wording of the AIS list, with every number that has it. */
export interface ShipTypeKind { label: string; numbers: number[]; }
/** One of the ten type groups of `GET /api/state` (`ship_types`), in the panel's order. */
export interface ShipTypeGroup { id: string; label: string; kinds: ShipTypeKind[]; }

/** Positions 12 to 15 of a ship's ITEM: what the filter judges. */
export type ShipFacts = [flag: string | null, type: number, ais_class: "A" | "B" | null, registry: string | null];

// ---------------------------------------------------------------- plane filters
// See docs/ARCHITECTURE.md, "Plane filters".

/** What kind of plane it is (ITEM position 15), in the panel's order; null: not known. */
export const PLANE_KINDS = ["airliner", "cargo", "business", "light", "helicopter", "military", "glider", "other"] as const;
export type PlaneKind = typeof PLANE_KINDS[number];
/** The altitude bands, worked out in the window from position 11; null: the plane does not say. */
export const ALTITUDE_BANDS = ["ground", "low", "mid", "high"] as const;
export type AltitudeBand = typeof ALTITUDE_BANDS[number];

/** The setting `plane_filter`: a key left out lets every plane through that choice. */
export interface PlaneFilter {
  airline?: FilterRule<string | null>;
  type?: FilterRule<string | null>;
  country?: FilterRule<string | null>;
  kind?: FilterRule<PlaneKind | null>;
  altitude?: FilterRule<AltitudeBand | null>;
}

/** One type family of `GET /api/state` (`plane_types`): its ICAO type codes ("none" holds null). */
export interface PlaneFamily { id: string; label: string; codes: (string | null)[]; }

/** Positions 12 to 15 of a plane's ITEM and its altitude (position 11): what the plane filter judges. */
export type PlaneFacts = [airline: string | null, type: string | null, country: string | null,
  kind: PlaneKind | null, alt_ft: number | null];

export const SHIP_CLASSES = ["Other", "Cargo", "Tanker", "Passenger", "Fishing",
  "Tug or service", "Pleasure", "High-speed"] as const;
export const PLANE_CLASSES = ["Other", "Airliner", "Light aircraft", "Helicopter",
  "Military", "Business jet"] as const;

export interface Layers {
  ships: boolean; planes: boolean; cameras: boolean; weather: boolean; news: boolean; markets: boolean;
  /** The seventh switch ("Races"). An engine older than the races does not send it: read as off. */
  races: boolean;
  /** The natural hazards (docs/ARCHITECTURE.md, "Natural hazards"). An older engine does not send it: off. */
  hazards?: boolean;
  /** The weather maps (docs/ARCHITECTURE.md, "Weather maps"): one at a time. An older engine does not send them. */
  temperature?: boolean; rain?: boolean;
  /**
   * Round W2 (the same section): the moving wind lines, over either colour map or alone, and the rain
   * radar, shown in place of the rain forecast (Rain's "Forecast · Radar"). An older engine does not send them.
   */
  wind?: boolean; radar?: boolean;
  /**
   * Ports and airports on the map (docs/ARCHITECTURE.md, "Ports and airports on the map"): marks and names
   * from the place lists on this PC. An older engine does not send them: off.
   */
  ports?: boolean; airports?: boolean;
  /**
   * Government travel advice and its panel (docs/ARCHITECTURE.md, "Travel advice"; the key V). An older engine does
   * not send it: off.
   */
  advisories?: boolean;
  /**
   * From satellites (docs/ARCHITECTURE.md, "From satellites"; the card, the key K): live clouds, fire hot spots,
   * volcanic ash and the aurora. An older engine does not send them: off.
   */
  clouds?: boolean; fires?: boolean; ash?: boolean; aurora?: boolean;
}

export interface SourceStatus {
  id: string; label: string;
  kind: "ships" | "planes" | "cameras" | "weather" | "news" | "markets" | "races" | "hazards" | "advisories" | "fromspace"
    | "maps";
  /**
   * "stale": camera lists, an older list is shown because the last fetch failed; and Your server (`kind:
   * "maps"`), while it is not reachable or its map allowance is used up (the maps on this PC are drawn).
   */
  state: "off" | "connecting" | "live" | "stale" | "error";
  /** Your server (`kind: "maps"`) only: the link's own state, as ServerInfo's `state`. */
  server_state?: ServerInfo["state"];
  detail: string; count: number; age: number | null;
  /** The credit the feed's terms ask for: a few words, where they link to, the full wording. */
  credit: string; link: string; credit_detail: string;
  /** Camera sources only: why the last fetch failed, the licence note, and the two switches (`enabled`: news and hazard sources too). */
  error?: string | null; licence?: string; default_on?: boolean; enabled?: boolean;
  /** Race results (`jolpica-f1`) and travel advice, with `licence`: where the licence is written out (https). */
  licence_link?: string | null;
  /**
   * News and hazard sources: true for a source that starts off because its terms allow personal use only;
   * it is on only while named in `news_on` (`hazards_opt_in` for a hazard source; docs/ARCHITECTURE.md,
   * "Status entries and settings").
   */
  opt_in?: boolean;
  /** Travel advice only: true for a list of notices for ships and planes (the FAA's), which is no government's advice. */
  notice?: boolean;
}

/** Every camera marker is asked for and drawn from this zoom on. */
export const CAMERAS_FROM_ZOOM = 9;
/**
 * The hand-picked live streams (YouTube's, about 35 at ports and airports)
 * are asked for and drawn from this zoom on already; nothing below it.
 */
export const LIVE_CAMERAS_FROM_ZOOM = 5;

/** How a camera is shown: a still picture, live video, YouTube's player, or only a link to a page. */
export type CameraMode = "image" | "hls" | "youtube" | "link";
export type CameraKind = "road" | "city" | "port" | "airport" | "weather" | "other";

/** One camera on the map. The engine may add the name as a sixth value; it need not. */
export type CameraMarker = [id: string, lat: number, lon: number, mode: CameraMode, kind: CameraKind,
  name?: string | null];

/**
 * Answer of GET /api/cameras. `more`: the box holds more cameras than were sent.
 * `min_zoom`: every camera from this zoom; `first_zoom`: the hand-picked live streams from this one.
 */
export interface CameraList { cameras: CameraMarker[]; more: boolean; min_zoom: number; first_zoom?: number; }

/** Answer of GET /api/camera/<id>. */
export interface CameraDetail {
  id: string; name: string | null; mode: CameraMode; kind: CameraKind; lat: number; lon: number;
  /** The picture's address; for youtube the bare video or channel id; for link the page's address. */
  url: string;
  /** A still picture to show in place of live video, or null. */
  still_url: string | null;
  /** Seconds between new pictures at the owner, or null when the picture should not be asked again. */
  refresh_s: number | null;
  direction: string | null;
  /** The source's label. */
  source: string;
  credit: string; credit_link: string; licence: string;
  /** The owner's page about this camera, or null. Only the engine ever opens it. */
  page: string | null;
  /** Optional: the address of the owner's own player frame (Windy), when the engine gives one. */
  player?: string | null;
  /** Optional: when the source's list was fetched (Unix seconds); some terms ask for the date. */
  list_fetched?: number | null;
  /** Optional: when the picture was taken (Unix seconds), where the source says. */
  updated?: number | null;
  /** Optional, true: the addresses expire (Windy); the record is read again before each new picture. */
  reask?: boolean;
  /** Optional: a second credit link a source's terms ask for. */
  credit_also?: { text: string; link: string } | null;
  /**
   * Optional (Windy): the owner's live stream, on any host. Never framed: only
   * offered as a link for the PC's browser ("Open the live stream in your browser"), https only.
   */
  live_link?: string | null;
  /**
   * Optional (the hand-picked YouTube streams): who runs the camera. "owner": the
   * port, airport or city itself; "channel": a webcam channel or broadcaster, not
   * them; "unknown" (and anything else): not known.
   */
  runs_it?: string | null;
  /** Optional: the short name of who runs it, as it reads after "Run by". */
  operator?: string | null;
  /** Optional: whole minutes the stream runs behind live on purpose (Dublin Port: 10), or null. */
  delay_min?: number | null;
  /**
   * Optional: every camera on this camera's spot, itself included, when there
   * is more than one (several views from one mast share one marker).
   */
  same_place?: [id: string, name: string | null, mode: CameraMode, direction: string | null][];
}

/** Answer of GET /api/weather and the body of the "weather" message. Null values: not known. */
export interface Weather {
  temp_c: number | null; wind_kmh: number | null; wind_deg: number | null;
  code: number | null; text: string | null; points: number;
  /** "view": the average over the area in view. "centre": the middle point only (the view is too wide). */
  scope: "view" | "centre";
  at: number | null;
}

/**
 * GET /api/weather/at?lat=..&lon=..: the weather of the spot under the resting pointer (docs/ARCHITECTURE.md,
 * "Weather under the pointer"). "ok" carries the reading of the square of 0.05 degrees the spot lies in (`lat`,
 * `lon`: that square; `kept`: the engine had it already); "paused": the day's share of Open-Meteo is used up;
 * "failed": not read, tried again after `retry_s`; "skipped": a newer spot was asked meanwhile; "off": the layer
 * went off; "none": --source none. Temperatures in °C, speeds in km/h, the wind's direction is where it blows FROM.
 */
export interface WeatherHere {
  state: "ok" | "paused" | "failed" | "skipped" | "off" | "none";
  kept?: boolean;
  lat?: number; lon?: number;
  temp_c?: number | null; feels_c?: number | null;
  wind_kmh?: number | null; wind_deg?: number | null; gust_kmh?: number | null;
  code?: number | null; text?: string | null;
  rain_pct?: number | null; humidity_pct?: number | null;
  /** The spot's time zone, in seconds from UTC (Open-Meteo's guess for the place); null when not known. */
  utc_offset_s?: number | null;
  at?: number | null;
  retry_s?: number;
  /** With "paused": the day's points are used up, or only the hour's (back within the hour). */
  why?: "hour" | "day";
}

/**
 * One map pack in the data folder (docs/ARCHITECTURE.md, "Map library"). Only a
 * vector pack is `kind: "basemap"`: a picture map (terrain, seabed, satellite) is
 * never drawn as the street map; `kind: "satellite"` is the Satellite look's
 * photos (WebP or PNG tiles). The tectonic plates are one GeoJSON file
 * (`kind: "plates"`, `tiles: "geojson"`). The last three fields are
 * optional: an engine older than the Map library does not send them.
 */
export interface Pack {
  id: string; file: string; kind: string; minzoom: number; maxzoom: number; bytes: number;
  tiles?: string; catalog?: string | null; build?: string | null;
  /** A pack on this PC: absent (or "pack"). A map of the user's own server is a ServerPack. */
  via?: "pack";
}

/**
 * Maps from your server: a map of the user's own MAATS server in the same `packs` list ("server-street",
 * "server-satellite"). It has no file and no size: its tiles come from `tile_url` on the engine's own
 * address, `tile_size` pixels, with the server's credit words. The map choosers take it where it is sharper
 * than this PC's own map (maplibrarylogic.ts); the styles draw it as a "tiles" source (styles/street.ts packSource).
 */
export interface ServerPack {
  id: string; file: null; kind: string; tiles: string; minzoom: number; maxzoom: number; bytes: null;
  catalog: null; build: string; via: "server";
  tile_url: string; tile_size: number; credit: string; link: string; licence: string;
}

/** An entry of the `packs` list: a pack on this PC, or a map of the user's own server. */
export type AnyPack = Pack | ServerPack;

/** One map of the user's own MAATS server, as GET /api/server tells it. */
export interface ServerMap {
  id: "street" | "satellite"; name: string; kind: string; tiles: string;
  minzoom: number | null; maxzoom: number | null; ready: boolean;
  /** Why it is not ready: "licence-check", "missing", "damaged" or "maintenance". */
  why: string | null; build: string | null; credit: string; link: string; licence: string;
  /** Drawn now: offered, and sharper than this PC's own map of that kind. */
  used: boolean;
}

/** Answer of GET /api/server and POST /api/server/cache/clear (docs/ARCHITECTURE.md, "Maps from your server"). Never the address. */
export interface ServerInfo {
  set: boolean; ends: string | null; on: boolean;
  state: "off" | "checking" | "online" | "refused" | "unreachable" | "limited" | "old";
  said: string; maps: ServerMap[]; assets_ready: boolean; assets_said: string;
  /** The map cache. `bytes`, `most` and `choices` are in bytes (the setting `map_cache_mb` is in MB). */
  cache: { on: boolean; bytes: number; tiles: number; most: number; choices: number[]; writable: boolean };
  fetched: number; checked_at: number | null;
}

/** One map of the Map library's catalogue, and how it stands on this PC (GET /api/maps). */
export interface MapRow {
  /** `group`: "street", "satellite", "landscape", "sea" or "geology" (GROUP_ORDER); another is shown under Street map. */
  id: string; group: string; name: string; about: string; sharp_to: number; sharp_words: string;
  bytes: number; licence: string; credit: string; publisher: string; adds: string[]; needs: string[];
  /** "paused": a map downloaded in ranges whose download is paused (docs/ARCHITECTURE.md, "Seabed (Map library)"). */
  state: "available" | "installed" | "downloading" | "removing" | "paused";
  in_use: boolean;
  /** The one to choose when unsure (Terrain: the 3.2 GB one). An older engine does not say: false. */
  recommended?: boolean;
  /** Why its Download button cannot be pressed, in the engine's words; null when it can. */
  blocked: string | null;
  installed_bytes: number | null;
  /** Whether its download can pause and resume (a map downloaded in ranges). An older engine does not say: false. */
  resumable?: boolean;
  /** What a paused download holds so far, and of how much; null when it is not paused. */
  paused_bytes?: number | null; paused_total?: number | null;
}

/** A map download run by the engine (the Map library's job). */
export interface MapJob {
  id: string; name: string; state: "running" | "done" | "failed" | "cancelled" | "paused"; step: string;
  done: number; total: number; speed: number | null; left_s: number | null; line: string;
  can_pause: boolean; started: number; ended: number | null;
}

/** Answer of GET /api/maps. */
export interface MapsAnswer {
  maps: MapRow[]; others: Pack[]; job: MapJob | null; used: number; free: number | null; spare: number;
  /** Never a full path: "%LOCALAPPDATA%\MAATS" or "the folder named by MAATS_HOME". */
  folder: string;
}

/** How the map is drawn: flat, or as a ball (docs/ARCHITECTURE.md, "Globe"). */
export type Projection = "mercator" | "globe";

export interface Settings {
  /** `chart` is kept for sea charts later; nothing reads it and the Settings panel does not show it. */
  /**
   * The look (docs/ARCHITECTURE.md, "Satellite (Map library)"). The Dark, Light and Neon looks were taken out in
   * 0.3.26: the engine loads a saved one as "ops".
   */
  map_style: "ops" | "satellite" | "terrain" | "seabed"; chart: string; units: "metric" | "nautical" | "imperial";
  /** The Terrain look's two switches (docs/ARCHITECTURE.md, "Terrain"). Default true: an older engine means "on". */
  terrain_contours?: boolean; terrain_tints?: boolean;
  /**
   * With a seabed map (docs/ARCHITECTURE.md, "Seabed (Map library)"): its depths under the Terrain look's land, and
   * the Seabed look's depth contours. Default true: an older engine means "on".
   */
  terrain_seabed?: boolean; seabed_contours?: boolean;
  /** The Tectonic plates switch (docs/ARCHITECTURE.md, "Tectonic plates (Map library)"). Default false. */
  plates?: boolean;
  /** The weather maps' opacity in percent, 20 to 100 (docs/ARCHITECTURE.md, "Weather maps"). Default 60. */
  wxmap_opacity?: number;
  /** The flat map or the earth as a ball (docs/ARCHITECTURE.md, "Globe"). Default "mercator"; untrusted: projectionOf. */
  projection?: Projection;
  /**
   * The Day and night switch: the night side shaded, with city lights (docs/ARCHITECTURE.md, "Day and night").
   * Default false; an older engine does not send it (off).
   */
  daynight?: boolean;
  /**
   * The old Spin switch (docs/ARCHITECTURE.md, "Sky and spin"). Still kept by the engine (default false), but the
   * window no longer reads it: a fling sets the globe turning, with no switch.
   */
  globe_spin?: boolean;
  /**
   * The Countries switch: every country's outline, the one under the pointer lit up, the one clicked chosen
   * (docs/ARCHITECTURE.md, "Countries"). Default false; an older engine does not send it (off).
   */
  countries?: boolean;
  /**
   * The Hazards layer was on when last switched: the page switches it on again at start
   * (docs/ARCHITECTURE.md, "Natural hazards"). Default false.
   */
  hazards_on?: boolean;
  /**
   * The Ports and Airports layers were on when last switched: the page switches them on again at start
   * (docs/ARCHITECTURE.md, "Ports and airports on the map"). Default false.
   */
  ports_on?: boolean; airports_on?: boolean;
  /** Hazard source ids switched off (the Settings panel's Hazards tab). Default []. */
  hazards_off?: string[];
  /** Opt-in hazard source ids switched on (WHO's outbreak news: off at start). Default []. */
  hazards_opt_in?: string[];
  /**
   * Which hazards the map shows and flashes (docs/ARCHITECTURE.md, "Hazard filters"): the kinds unticked and
   * the least severity shown. Default {} (every hazard); an older engine does not send it. Untrusted: cleanHazardFilter.
   */
  hazard_filter?: HazardFilterSetting;
  /**
   * How the Outbreaks list sorts (docs/ARCHITECTURE.md, "Disease outbreaks"): "newest" first (the default) or by
   * "level" (each agency's own, the highest first). An older engine does not send it. Untrusted: cleanOutbreakSort.
   */
  outbreak_sort?: OutbreakSort;
  /** Ask GitHub once a day whether a newer version is published. Default true. */
  check_updates?: boolean;
  /** Camera source ids: opt-in sources switched on, and default sources switched off. */
  cameras_on?: string[]; cameras_off?: string[];
  /** News source ids switched off (docs/ARCHITECTURE.md, "News"; the Settings panel's News tab). */
  news_off?: string[];
  /** Opt-in news source ids switched on (their status entry says `opt_in`). Default []. */
  news_on?: string[];
  /**
   * Flash a banner when serious news arrives (docs/ARCHITECTURE.md, "Alerts").
   * Default true: an engine that does not send it yet means "on".
   */
  news_alerts?: boolean;
  /** Which ships the map shows (docs/ARCHITECTURE.md, "Ship filters"). Default {}: every ship. Untrusted: cleanFilter. */
  ship_filter?: ShipFilter;
  /** Which planes the map shows (docs/ARCHITECTURE.md, "Plane filters"). Default {}. Untrusted: cleanPlaneFilter. */
  plane_filter?: PlaneFilter;
  /**
   * The news topics the user unticked (docs/ARCHITECTURE.md, "News on the map"). Default []:
   * every topic ticked. The window filters the list and the map with it. Untrusted: cleanTopicsOff.
   */
  news_topics_off?: NewsTag[];
  /**
   * TL;DR in news items, written by a local AI (Ollama) when it is running, with this model ("" = Automatic)
   * (docs/ARCHITECTURE.md, "TL;DR in a news item"). Absent: true, true, "".
   */
  tldr_on?: boolean; tldr_ai?: boolean; tldr_model?: string;
  /**
   * The World briefing (docs/ARCHITECTURE.md, "World briefing (part 2)"): how it is written ("written": the local
   * AI's own checked sentences; "facts": the app's fact sentences put in order), and the time ("HH:MM", "" = off)
   * at which the daily run makes one. Absent: "written", "".
   */
  briefing_mode?: "written" | "facts"; briefing_daily?: string;
  /**
   * Watched areas (docs/ARCHITECTURE.md, "Watched areas (part 2)"): a summary of each area with new items is written
   * once each time the app opens (only on mains power, with News on). Absent: false.
   */
  area_summaries_on_open?: boolean;
  /**
   * From satellites (docs/ARCHITECTURE.md, "From satellites"): each layer was on when last switched (switched on
   * again at start), and the Aurora layer's option "Where long-range radio fades". Optional: an older engine.
   */
  clouds_on?: boolean; fires_on?: boolean; ash_on?: boolean; aurora_on?: boolean; aurora_radio?: boolean;
  /**
   * Maps from your server (docs/ARCHITECTURE.md, "Maps from your server"): the switch "Use maps from the
   * server" (default true) and the map cache's size in MB (1024 or 2048, default 2048). The server's map pass
   * is a key (Your keys, Server maps), never a setting. Optional: an older engine.
   */
  map_server_on?: boolean; map_cache_mb?: number;
  /** "Show my areas on the map" (Watched areas, News tab): on when absent. Optional: an older engine. */
  areas_on_map?: boolean;
  /**
   * "Show the busiest places on the map" (Settings, News; docs/ARCHITECTURE.md, "Busy places on the map"): rings at
   * the ten busiest places while News is on. On when absent. Optional: an older engine.
   */
  busy_on_map?: boolean;
  /**
   * The first-open tour was finished or skipped (docs/ARCHITECTURE.md, "The first-open tour").
   * Default false. An older engine that does not send it: the tour never opens by itself.
   */
  tour_seen?: boolean;
  /**
   * The user agreed to the one-time note on YouTube's player (its privacy and its Terms) by pressing its Play
   * (docs/ARCHITECTURE.md, "The note before the first stream"). Default false: the note shows before the
   * first stream. Settings can show it again, and ask again.
   */
  youtube_note_ok?: boolean;
  /**
   * The Travel advice layer (its panel, the key V) was on when last switched: the page switches it on again at
   * start, as Hazards (docs/ARCHITECTURE.md, "Travel advice"). Default false.
   */
  advisories_on?: boolean;
  /**
   * How the Travel advice panel sorts and filters its rows (the same section). Default {}: by name, every row.
   * Untrusted: cleanAdvisoryView.
   */
  advisory_view?: AdvisoryView;
  /**
   * "Map colours": the countries on the map are tinted by their government travel advice (docs/ARCHITECTURE.md,
   * "On the map and the country card"). Default false. Drawn only while Travel advice and Country outlines are on.
   */
  advisories_tint_on?: boolean;
  /**
   * The governments left out of the map colours ([] = all three; at least one always stays). Untrusted:
   * cleanTintOff (tintlogic.ts).
   */
  advisories_tint_off?: AdvisoryGov[];
  /**
   * The newest version whose What's new notes were shown (docs/ARCHITECTURE.md, "What's new"). Absent until it
   * is first saved: the engine's GET /api/whats-new then says which version was seen (`since`).
   */
  whats_new_seen?: string;
}

/**
 * One credit of the place lists (docs/ARCHITECTURE.md, "Places and ship
 * destinations"). The made-up list has one entry whose words are all empty.
 */
export interface PlaceCredit {
  id: string; credit: string; link: string; licence: string | null; credit_detail: string;
}

/** Which place lists the engine reads destinations with. It does not change while the engine runs. */
export interface Places {
  lists: "full" | "fake" | "none";
  /** When the downloaded file was built (UTC, ISO 8601), or null. */
  built: string | null;
  /** Part of the downloaded lists did not arrive (a part of the port-code list, or a whole source). Optional. */
  partial?: boolean;
  credits: PlaceCredit[];
}

export interface State {
  version: string; layers: Layers; sources: SourceStatus[]; packs: AnyPack[]; settings: Settings;
  /** Optional: an engine older than the place lists does not send it (read as "none"). */
  places?: Places;
  /** The ship type groups of the filter. Optional: an engine older than the filters does not send it. */
  ship_types?: ShipTypeGroup[];
  /** The plane filter's type families, and the airlines' names by designator. Optional: an older engine. */
  plane_types?: PlaneFamily[];
  plane_airlines?: Record<string, string>;
  /** Where those names come from: Wikidata's list, or made up (--source fake). Optional: an older engine. */
  plane_airlines_from?: "wikidata" | "made-up";
  /** Whether a newer version is published. Untrusted: check with cleanUpdate (updatelogic.ts). Optional: older engines. */
  update?: unknown;
  /**
   * Open the first-open tour by itself while `settings.tour_seen` is false: false with
   * --source fake (unless started with --tour). Optional: an older engine (read as false).
   */
  tour_auto?: boolean;
  /**
   * Open What's new by itself once this version is newer than the one whose notes were seen: only an installed
   * copy (or one started with --whats-new, the tests), never with --no-whats-new. Optional: an older engine.
   */
  whats_new_auto?: boolean;
}

/**
 * Whether a newer version of the app is published on GitHub (GET /api/update, the
 * "update" message; docs/ARCHITECTURE.md, "Installing", "Knowing about updates").
 * `check`: "off" (the setting is off and Check now was not pressed), "never"
 * (not asked yet), "checking", "newest", "available", "none" (nothing published
 * yet), "wait" (GitHub asked to wait), "offline" (no answer). Times are Unix seconds.
 */
export interface UpdateState {
  current: string;
  /** An installed copy (unpacked from the release zip); false: set up from the source. */
  installed: boolean;
  /** Where the installed program is ("%LOCALAPPDATA%\Programs\Planeteer-MAATS"); null in a developer copy. */
  folder: string | null;
  /** The setting check_updates. */
  on: boolean;
  check: "off" | "never" | "checking" | "newest" | "available" | "none" | "wait" | "offline";
  checked_at: number | null;
  /** When the once-a-day timer asks next; null when it does not run. */
  next_at: number | null;
  /**
   * Only while `check` is "available". `notes`: what it brings, the lines of the notes block of the release's
   * text on GitHub, plain text (docs/ARCHITECTURE.md, "What's new"); null when it has none.
   */
  latest: { version: string; size: number; notes: string[] | null } | null;
  /** The version "Later" was said to. */
  dismissed: string | null;
  /** Whether Update may be pressed for `latest` (an installed copy, not a version whose update did not start). */
  can_update: boolean;
  /** The version whose update did not start: not offered as Update again. */
  failed: string | null;
  /** The one-button update running, or the last one of this run. */
  job: UpdateJob | null;
  /** This run is the new version, started by its update ("Updated to 0.2.1"). */
  after_update: string | null;
  /** This run follows an update that did not happen, and why: the new version did not start, a file in the
   * program folder was in use, the app did not close in time, or the swap refused. */
  not_updated: { version: string; why: "start" | "busy" | "closed" | "refused" } | null;
}

/** The one-button update's job (UPDATE's `job`): download, check, unpack, restart. Sizes in bytes. */
export interface UpdateJob {
  version: string;
  /** "done" only for the made-up job of --source fake. */
  state: "running" | "failed" | "done";
  step: "Checking the disk" | "Downloading" | "Checking the download" | "Unpacking" | "Restarting";
  done: number;
  total: number;
  speed: number | null;
  left_s: number | null;
  /** The engine's sentence: why it stopped, "Restarting on 0.2.1…", or the made-up job's last line. */
  line: string;
}

/**
 * One reading of a part of a ship's destination text. `conf` null: unread, and
 * everything after `text` is null too. Untrusted: check with cleanDestination
 * (placelogic.ts).
 */
export interface Reading {
  /** The part of the raw text this reading is of, as typed. */
  text: string;
  conf: "sure" | "probably" | null;
  /** What the details row shows, without "probably": "FIQKO - Koskela, Finland". */
  label: string | null;
  code: string | null; name: string | null; place: string | null; region: string | null;
  country: string | null; cc: string | null;
  /** "airport": the end of a plane's planned route ("Ports and airports on the map"). */
  kind: "port" | "town" | "country" | "airport" | null;
  id: string | null; lat: number | null; lon: number | null;
}

/** The destination of a ship, read from its "Destination" row (GET /api/object). */
export interface Destination {
  /** The Destination row's value, exactly as the ship sent it. */
  raw: string;
  to: Reading;
  /** Only when the text names two places. */
  from: Reading | null;
  /** Straight-line distance from the ship's last position to `to`, and the time at its speed: never the sea route. */
  km: number | null; hours: number | null;
  lists: "full" | "fake" | "none";
  /** Part of the downloaded lists did not arrive: a code "not in the place lists" may only be missing. */
  partial: boolean;
  /**
   * A two-way text ("EEVAN<>FIHEL"): "course" when `to` is the end the ship is
   * heading for (judged by its course), "unsure" when that cannot be told (then
   * nothing is clicked: the row says "between ... and ..."); null for any other text.
   */
  two_way: "course" | "unsure" | null;
  /**
   * A plane's destination: the route its feed holds for its flight number (planned, may be out of date),
   * not a text it sent ("Ports and airports on the map"). Missing for a ship.
   */
  planned?: boolean;
}

export interface ObjectDetail {
  id: string; kind: 0 | 1; cls: number; name: string | null; fields: [label: string, value: string][];
  lat: number; lon: number; speed_kn: number; course: number | null; ts: number;
  source: string; trail: [lat: number, lon: number, ts: number][];
  /** Up to five cameras within 10 km, nearest first; only while the cameras layer is on. */
  cameras_near?: [id: string, name: string | null, km: number, mode: CameraMode][];
  /** A ship's destination as read by the engine; null for a plane or a ship with no Destination row. */
  destination?: Destination | null;
  /** What the map draws a plane as ("Plane shapes"); null for a ship or when not known; missing from an older engine. */
  shape?: string | null;
  /**
   * Its star ("Favourites (part 1)"): starred, whether the star may be pressed (to add, or to remove), and the
   * engine's words when it may not (or what to know); missing from an older engine.
   */
  favourite?: { starred: boolean; can: boolean; why: string | null };
}

// ------------------------------------------------------------ Favourites (docs/ARCHITECTURE.md, "Favourites (part 1)")

/** The most favourites there can be (engine/favourites/store.py FAVOURITES_MOST). */
export const FAVOURITES_MOST = 200;
/**
 * How a favourite stands: received now ("live"), its layer on but not received now ("away"), its layer off ("off"),
 * a plane hidden at its owner's request ("hidden": no time and no place, ever), or nothing recorded yet ("none").
 */
export const FAV_STATES = ["live", "away", "off", "hidden", "none"] as const;
export type FavState = typeof FAV_STATES[number];

/** One row of GET /api/favourites. Times are UTC seconds since 1970. Untrusted: favouritelogic.ts checks it. */
export interface Fav {
  id: string; kind: "ship" | "plane"; ident: string; name: string | null; added: number;
  state: FavState; moving: boolean | null; speed_kn: number | null; seen: number | null;
  lat: number | null; lon: number | null;
  /** The nearest port or town within 30 km, from the place lists on this PC; null when none. */
  near: string | null;
  /** Positions kept, and the time of the oldest. */
  kept: number; since: number | null;
}

/** GET /api/favourites. `problem`: the file was saved by a newer version, set aside, or could not be written now. */
export interface Favourites {
  rev: number; most: number; keep_days: number;
  problem: "newer" | "set-aside" | "unsaved" | null;
  items: Fav[];
}

/**
 * Answer of GET /api/photo/<id>: one photo of that ship or plane, or none.
 * The engine does the looking up; the page only loads the picture file at `url`.
 */
export type Photo =
  | { found: false }
  | {
    found: true;
    /** The picture file's address, exactly as the photo service gave it. */
    url: string;
    width: number | null; height: number | null;
    /** The credit line the service's terms ask for, shown beneath the picture. */
    credit: string;
    licence: string | null;
    /** The photo's own page at the service: the picture and the credit link to it. */
    page: string;
    /** The service's name. */
    source: string;
    /** Optional: where the licence is written out, when the engine gives it. */
    licence_link?: string | null;
  };

// ---------------------------------------------------------------- news
// See docs/ARCHITECTURE.md, "News". Everything here came from a feed or an
// official service by way of the engine: it is shown as plain text only.

export type NewsKind = "press" | "alert" | "chokepoint";

/** The fixed set of topics, in the order they are always listed. "sinking" stands first (see "Sinking ships"). */
export const NEWS_TAGS = ["sinking", "strike", "closure", "port", "chokepoint", "weather", "security", "accident",
  "oil", "trade", "air", "other"] as const;
export type NewsTag = typeof NEWS_TAGS[number];

/** Where an item tagged "sinking" stands on the map, and how that was found. */
export const NEWS_PLACEMENTS = ["source", "ship", "headline", "area", "list"] as const;
export type NewsPlacement = typeof NEWS_PLACEMENTS[number];

/**
 * What happened: the symbol an item carries on the map, in the legend's order
 * (docs/ARCHITECTURE.md, "News symbols: what happened, on every pin"). The
 * engine has the same list in engine/news/symbols.py; the glyphs are drawn in
 * src/newsglyphs.ts.
 */
export const NEWS_SYMBOLS = ["earthquake", "tsunami", "storm", "flood", "wildfire", "volcano", "weather",
  "strike", "closure", "collision", "sinking", "security", "piracy",
  "port", "chokepoint", "oil", "trade", "air", "other"] as const;
export type NewsSymbol = typeof NEWS_SYMBOLS[number];

/** What a tropical storm is called in its sea; null: "Tropical storm". */
export const STORM_NAMES = ["hurricane", "typhoon", "cyclone"] as const;
export type StormName = typeof STORM_NAMES[number];

/** One line of GET /api/news: an item without its text and credit. */
export interface NewsRow {
  /** `n:<source id>:<12 hex digits>`. */
  id: string; kind: NewsKind;
  /** One plain line: a headline as published, an alert's title, or MAATS's own sentence about a chokepoint. */
  title: string;
  source: string; source_id: string;
  /** Other publishers whose feeds carried the same story. */
  also: string[];
  /** Unix seconds on the engine's clock. */
  published: number;
  /** Chokepoints only: the last day the counts cover, YYYY-MM-DD. */
  data_date: string | null;
  tags: NewsTag[];
  /** 0 information, 1 notice, 2 warning, 3 severe. */
  severity: 0 | 1 | 2 | 3;
  lat: number | null; lon: number | null; place: string | null;
  /** How the position was obtained. "ship": the last known position of a ship the item names. */
  located: "source" | "fixed" | "headline" | "ship" | null;
  /** True: the item is on the map, as a pinging circle or (tagged "sinking") as a sinking marker. */
  ping: boolean;
  /** The host name of the page the engine would open, or null. The window is never given the address. */
  link_site: string | null;
  /** Tagged "sinking". False when the engine does not say. */
  sinking: boolean;
  /** Only for an item tagged "sinking": how its position was found; null otherwise. */
  placement: NewsPlacement | null;
  /** Only with placement "ship": the ship (`s:` and nine digits), its name, and when its position was true. */
  ship_id: string | null; ship_name: string | null; ship_ts: number | null;
  /** The user has read it: its item view was opened and closed ("News on the map"). False when the engine does not say. */
  read: boolean;
  /** What happened ("News symbols"); from the tags when the engine does not say. */
  symbol: NewsSymbol;
  /** Only with symbol "storm": its name in its sea, or null for "Tropical storm". */
  storm_name: StormName | null;
}

/** Answer of GET /api/news/<id>. `text` is always null for a press story. */
export interface NewsItem extends NewsRow {
  text: string | null; credit: string; credit_link: string | null;
  /**
   * May it get a TL;DR (docs/ARCHITECTURE.md, "TL;DR in a news item"): from the text the app holds ("held"), from
   * the notice's own page read when it is opened ("page"), or not at all (null; also when an older engine does not say).
   */
  tldr?: TldrFrom | null;
}

/** Where a TL;DR is made from. */
export type TldrFrom = "held" | "page";
/** Why the local AI was not used (under an extract), or why there is no TL;DR (state "failed"). */
export type TldrReason = "ollama-absent" | "ollama-elsewhere" | "no-model" | "model-missing" | "ai-slow" | "ai-failed"
  | "ai-busy"
  | "robots" | "robots-unreadable" | "moved" | "not-allowed" | "too-big" | "unreachable" | "not-a-page" | "too-little"
  | "failed";

/**
 * Answer of POST and GET /api/news/<id>/tldr. "done" with kind null: nothing to add (the block hides).
 * Untrusted: cleanTldr (tldrlogic.ts).
 */
export interface TldrAnswer {
  id: string;
  state: "none" | "working" | "done" | "failed";
  /** While working: reading the notice's page, or writing; and whole seconds in that step. */
  step: "reading" | "writing" | null; since: number | null;
  kind: "ai" | "extract" | null; from: TldrFrom;
  /** Plain text: shown with textContent only. */
  text: string | null; model: string | null;
  publisher: string; credit: string; reason: TldrReason | null;
}

/** Answer of GET /api/tldr/models (Settings, News). Untrusted: cleanTldrModels. */
export interface TldrModels {
  ollama: "running" | "absent" | "elsewhere";
  /** The model "Automatic" would use now, or null. */
  automatic: string | null;
  models: { name: string; bytes: number }[];
  /** The publishers whose notices may get a TL;DR. */
  sources: string[];
}

/**
 * One circle on the map. `tags` and `read` ("News on the map") are always
 * there once cleanPins has checked a pin; an older engine leaves them out.
 * Empty `tags`: not known, and the pin passes every topic. `symbol` and
 * `storm` ("News symbols") are always there once checked: from the tags when
 * the engine did not say.
 */
export type NewsPin = [id: string, lat: number, lon: number, severity: 1 | 2 | 3, kind: NewsKind, title: string,
  tags?: NewsTag[], read?: boolean, symbol?: NewsSymbol, storm?: StormName | null];

/** The daily Brent price. `link` may be null only for the engine's made-up price. */
export interface Oil { brent: number; previous: number | null; date: string; credit: string; link: string | null; }

/**
 * Answer of POST /api/news/area ("News for an area"): the items held that name
 * a place of the box, or lie in it, each row with `area`; and one circle per
 * item. Checked by cleanArea before use. `online` is always false: nothing is
 * searched for on the internet.
 */
export interface NewsAreaAnswer {
  on: boolean; bbox: [number, number, number, number]; keywords: { name: string; kind: string }[];
  lists: "full" | "fake" | "none"; online: false; total: number;
  items: (NewsRow & { area: { why: string[]; in_view: boolean; at: string } })[]; pins: NewsPin[];
}

/**
 * One place of GET /api/news/busiest (docs/ARCHITECTURE.md, "Busiest places in the news"). `newest`:
 * [id, title, publisher, published]; `severity`: the most serious of its stories. Checked by cleanBusiest.
 */
export interface NewsBusyPlace {
  key: string; name: string; kind: "country" | "waters";
  count: number; press: number; official: number; severity: 0 | 1 | 2 | 3;
  newest: [id: string, title: string, source: string, published: number] | null;
  lat: number; lon: number; bbox: [number, number, number, number];
}

/**
 * Answer of GET /api/news/busiest: the places with the most stories held of the last `hours` (24), at most
 * BUSIEST_PLACES_MOST, most first. `stories`: how many were counted; `placed`: how many of them count for a place.
 */
export interface NewsBusiest {
  on: boolean; rev: number; hours: number; since: number | null; lists: string;
  stories: number; placed: number; places: NewsBusyPlace[];
}

/**
 * Answer of GET /api/news/busiest/<key>: one place's stories of the last 24 hours, in the shape of
 * NewsAreaAnswer (cleanArea reads it), with the place and how each story counts for it.
 */
export interface NewsBusyPlaceAnswer extends Omit<NewsAreaAnswer, "items" | "lists"> {
  lists: string; place: NewsBusyPlace;
  items: (NewsRow & { area: { why: string[]; in_view: boolean; at: string; how: "in" | "names" | "port" | "at" } })[];
}

/**
 * Answer of GET /api/news/world ("World today from Wikipedia"): the days held of Wikipedia's Current events, newest
 * first, each event with the places it names and its one marker (or null). `state`: "live", "stale" (an older
 * copy, Wikipedia not reached just now), "error" (nothing held), "waiting" (first answer pending) or "off".
 * No address is in it: the engine opens pages by name (POST /api/open {"world": ...}).
 */
export interface NewsWorld {
  on: boolean; rev: number; enabled: boolean; state: "live" | "stale" | "error" | "waiting" | "off"; detail: string;
  read: number | null; today: string; lists: string;
  days: {
    day: string; events: number;
    groups: {
      name: string;
      events: {
        id: string; text: string; cited: string[]; topics: [string, boolean][]; links: [string, number][];
        places: { key: string; name: string; kind: "country" | "waters" | "town" | "port" | "airport";
          how: "link" | "names"; lat: number; lon: number; bbox: [number, number, number, number] }[];
        pin: [number, number, string] | null;
      }[];
    }[];
  }[];
  credit: { by: string; licence: string };
}

/** Places in one answer of GET /api/news/busiest, at most (the engine's BUSIEST_PLACES_MOST). */
export const BUSIEST_PLACES_MOST = 20;
/** The hours counted (the engine's BUSIEST_HOURS). */
export const BUSIEST_HOURS = 24;

/** Answer of GET /api/news. */
export interface NewsList {
  on: boolean; rev: number; total: number; items: NewsRow[];
  tags: [id: NewsTag, label: string, count: number][]; oil: Oil | null;
}

/**
 * Answer of GET /api/news?group=trucking ("US trucking news"): the US trucking sources' items only, and the weekly
 * US diesel price at the pump in a market figure's shape (null while its source is off, or its figure is too old).
 * Checked by cleanTrucking (truckinglogic.ts) before use.
 */
export interface TruckingList extends NewsList { group: "trucking"; diesel: Figure | null; }

/**
 * A news item that ARRIVED while the layer was on and is serious enough to
 * flash (docs/ARCHITECTURE.md, "Alerts"). `seen`: when the engine took it in.
 */
export type NewsAlert = [id: string, severity: 0 | 1 | 2 | 3, kind: NewsKind, title: string, source: string,
  published: number, seen: number, sinking: boolean, lat: number | null, lon: number | null];

/** One sinking marker on the map ("Sinking ships"). `ship_id` only with placement "ship". */
export type NewsSink = [id: string, lat: number, lon: number, severity: 1 | 2 | 3, kind: NewsKind, title: string,
  placement: NewsPlacement, ship_id: string | null, tags?: NewsTag[], read?: boolean];

/** The body of the "news" message: what changed is read from the routes, never sent whole. */
export interface NewsBrief {
  rev: number; total: number; pins: NewsPin[]; oil: Oil | null;
  /** Checked on arrival (cleanAlerts, cleanSinkings); empty while the layer is off or the engine sends none. */
  alerts: NewsAlert[]; sinkings: NewsSink[];
}

// ---------------------------------------------------------------- search
// See docs/ARCHITECTURE.md, "Search". Only what transmits now can be found.

export type SearchMatch = "imo" | "mmsi" | "hex" | "callsign" | "registration" | "name";

/** One ship or plane found. Every fact is plain text from a feed: shown with textContent only. */
export interface SearchResult {
  id: string; kind: 0 | 1; cls: number;
  /** What the map's label says; null when neither a name nor a call sign is known. */
  name: string | null;
  match: SearchMatch; group: 0 | 1 | 2 | 3;
  imo: string | null; mmsi: string | null; callsign: string | null; flag: string | null;
  registration: string | null; hex: string | null; type: string | null; operator: string | null;
  lat: number; lon: number; ts: number;
  near: string | null; near_km: number | null;
  /** "remote": found at adsb.fi by this very answer. */
  from: "held" | "remote";
  /**
   * A ship's positions 12 to 15 of its ITEM at the moment of the answer, which
   * the window judges with the ship filter; null for a plane, or from an engine
   * older than the filters.
   */
  ship_facts?: ShipFacts | null;
  /** A plane's positions 12 to 15 and 11 at the moment of the answer, for the plane filter; null for a ship. */
  plane_facts?: PlaneFacts | null;
}

export interface SearchRemote {
  by: "callsign" | "registration" | "hex"; value: string;
  state: "offered" | "found" | "none" | "failed" | "busy";
}

/** A place found by the search box (docs/ARCHITECTURE.md, "Place search"). Plain text only. */
export type SearchPlaceKind = "country" | "town" | "port" | "airport" | "sea";
export interface SearchPlace {
  id: string; kind: SearchPlaceKind;
  /** The row's word: "City", "Port", "Gulf" ... */
  what: string;
  name: string;
  /** A row found by its port code whose point is a port: the code's town. */
  town: string | null;
  region: string | null; country: string | null; cc: string | null;
  /** A port code; an airport's IATA then ICAO code. At most 3. */
  codes: string[];
  /** "other": found by another name of the place, not its own (`also` says which, when typed out in full). */
  match: "code" | "name" | "other"; group: 0 | 1 | 2 | 3;
  /** The other name typed, when the row's own name does not hold it: "Victoria" for Hong Kong. */
  also: string | null;
  lat: number; lon: number;
  /** [west, south, east, north] to fit instead of flying to `zoom`. */
  bbox: [number, number, number, number] | null;
  zoom: number;
}

/** A typed position the engine read ("51.5, -0.1"). */
export interface SearchPosition {
  lat: number; lon: number;
  /** The nearest town of the place lists within 50 km, "Testhaven, Netherlands". */
  near: string | null; near_km: number | null;
}

/** Answer of GET /api/search. */
export interface SearchAnswer {
  q: string; key: string; now: number; short: boolean;
  ships: "on" | "off"; planes: "on" | "off";
  results: SearchResult[]; more: boolean;
  remote: SearchRemote | null;
  /** Places of the place lists on this PC; empty from an engine older than the place search. */
  places: SearchPlace[];
  position: SearchPosition | null;
  /** Which place lists the engine has ("none": places are not searched; null: an older engine did not say). */
  place_lists: "full" | "fake" | "none" | null;
  /** The place lists were built before airport codes and sea outlines were kept: "LAX" finds no airport. */
  places_old: boolean;
}

// ---------------------------------------------------------------- markets
// See docs/ARCHITECTURE.md, "Markets". No figure is live: each carries the day it is for.

/** One market figure of the ribbon. Everything in it came from a service by way of the engine: plain text only. */
export interface Figure {
  /** Fixed: "brent", "usd-eur" and so on. */
  id: string;
  /** The name on the ribbon, and the full name for the card. */
  short: string; name: string;
  group: "energy" | "currency";
  value: number;
  /** Ready to show. For a currency: what ONE US dollar buys, so "up" is a stronger dollar. */
  unit: string;
  /** How many places `value`, `previous` and `change` are written with (0 to 4). */
  decimals: number;
  previous: number | null; previous_date: string | null;
  change: number | null; change_pct: number | null;
  /** The day the figure is FOR, YYYY-MM-DD; never the day it was fetched. */
  date: string;
  age_days: number;
  /** new: 0 to 3 days. days: 4 to 10, a weekly release's usual lag. old: later than its source normally runs. */
  age: "new" | "days" | "old";
  credit: string; credit_link: string | null;
  source: string; source_id: string;
  note: string | null;
}

/** Answer of GET /api/markets. */
export interface MarketsList { on: boolean; rev: number; figures: Figure[]; }

/** The body of the "markets" message: the whole list, every time. */
export interface MarketsBrief { rev: number; figures: Figure[]; }

/**
 * Answer of GET /api/markets/history/<id>?range=...: the past of one figure
 * (docs/ARCHITECTURE.md, "History and the chart"). Untrusted: check with
 * cleanHistory (chartlogic.ts).
 */
export interface MarketHistory {
  id: string; range: "1m" | "3m" | "1y" | "5y";
  short: string; name: string; unit: string; decimals: number;
  /** [day YYYY-MM-DD, value], oldest first, one per day at most; days without a figure are not there. */
  points: [string, number][];
  first: string | null; last: string | null;
  from: string; to: string;
  state: "ok" | "partial" | "none";
  stale: boolean;
  /** "fed-ddp": a dollar-index history kept from before December 2026 (the Fed's retired download). */
  via: "eia-page" | "ecb-file" | "frankfurter" | "fed-page" | "fed-ddp" | "seen" | "fake" | "none";
  checked: number | null;
  note: string | null;
  credit: string; credit_link: string | null;
  source: string; source_id: string;
}

// ---------------------------------------------------------------- races
// See docs/ARCHITECTURE.md, "Races". Published schedules: nothing here is live
// timing. Every word came from a calendar by way of the engine: plain text
// only. Untrusted: check with cleanRaces (raceslogic.ts).

export type RaceState = "upcoming" | "weekend" | "now" | "done";
export type RaceStatus = "confirmed" | "provisional" | "tbc" | "cancelled";
export type RaceTiming = "live" | "result" | "none";

/** One session of a race weekend. `start` in Unix seconds; `minutes`: its usual length. */
export interface RaceSession { name: string; kind: "practice" | "qualifying" | "race"; start: number; minutes: number; }

/**
 * The series' free YouTube stream, WITHOUT its address: the engine keeps that and
 * opens it (POST /api/open {"race": id}) only while `open` is true.
 */
export interface RaceStream {
  channel: string; free: "races" | "practice"; open: boolean; blocked_in: string | null; site: string;
}

/** One series' event at one track (the RACE of the contract). */
export interface Race {
  /** `r:<source id>:<own id>`. */
  id: string;
  series: string; tag: string; series_name: string;
  kind: "circuit" | "rally";
  name: string;
  place: string | null; country: string | null;
  /** Both null when no point is known (an automatic round the calendar gives no point): no flag on the map. */
  lat: number | null; lon: number | null;
  located: "source" | "circuit";
  /** YYYY-MM-DD: a typed event's days as the series gives them; an automatic calendar's are the UTC days of its first and last session. */
  first_day: string; last_day: string;
  start: number; end: number;
  /** In time order, at most 15; empty for a typed event without its race's start. */
  sessions: RaceSession[];
  status: RaceStatus;
  state: RaceState;
  /** The name of the session scheduled to be running now, or null. */
  on_now: string | null;
  stream: RaceStream | null;
  /**
   * What the race card can show of its standings ("Live race standings"): "live" (a live table while a
   * session is on, and the result after the finish), "result" (only the result after the finish), or
   * "none" (no live timing that may be shown here).
   */
  timing: RaceTiming;
  credit: string; credit_link: string | null;
  source_id: string;
  /** When the automatic calendar was last read (null for a typed event); `checked`: a typed event's checked day. */
  read_at: number | null; checked: string | null;
}

/** The first event after the 30 days, for the map's note. */
/**
 * `first_day` (YYYY-MM-DD, as the series gives it) only for an event without session times: the day the map
 * note names. Null for an event with session times (the note names `start`'s day in the PC's own zone).
 */
export interface RaceNext { id: string; name: string; tag: string; start: number; first_day: string | null; }

/** Answer of GET /api/races. */
export interface RacesList { on: boolean; rev: number; races: Race[]; next: RaceNext | null; }

/** The body of the "races" message: the whole list, every time. */
export interface RacesBrief { rev: number; races: Race[]; next: RaceNext | null; }

// ---------------------------------------------------------------- race standings
// See docs/ARCHITECTURE.md, "Live race standings". Every word came from a
// timing or results source by way of the engine: plain text only.
// Untrusted: check with cleanStandings (standingslogic.ts).

/**
 * One row of a table. `number`: the car's number, where given; `gap`: to the leader, as the source
 * writes it ("+1.234", "+1 Lap", "Leader", the winner's time); `status`: why a car is out ("Retired").
 */
export interface StandingsRow {
  pos: number; number: string | null; driver: string; team: string | null; gap: string | null;
  laps: number | null; status: string | null;
}

/**
 * The table of one race (STANDINGS): `kind` "live" while its session is on, "ended" once that session
 * is over and before its result is in, "final" for the result. `updated`: when the engine last read
 * it (Unix seconds). Under it: `credit` (linked to `credit_link`), then the data's `licence` in
 * brackets (linked to `licence_link`), then what was `changes`d in the data ("" where there is none).
 */
export interface RaceStandings {
  race: string; session: string; kind: "live" | "ended" | "final"; laps: number | null;
  rows: StandingsRow[]; updated: number; source_id: string; credit: string; credit_link: string | null;
  licence: string; licence_link: string | null; changes: string;
}

/** Answer of GET /api/races/standings. */
export interface StandingsList { on: boolean; rev: number; standings: RaceStandings[]; }

/** The body of the "standings" message: every table the engine holds, every time. */
export interface StandingsBrief { rev: number; standings: RaceStandings[]; }

// ---------------------------------------------------------------- hazards
// See docs/ARCHITECTURE.md, "Natural hazards". Everything here came from a
// feed: plain text only. Untrusted: check with cleanHazards (hazardlogic.ts).

export type HazardKind = "earthquake" | "tornado" | "flood" | "storm" | "wildfire" | "volcano" | "ice" | "outbreak";

/**
 * One natural hazard on the map. `time`: when it happened or was last reported (Unix seconds);
 * `until`: when a warning ends (null: no end given). `site`: the host of the page the open route
 * opens, or null when there is none. `area`: outlines [[lon, lat], ...] (warnings only; longitudes
 * may run past 180 across the 180 degree line); `track`: a storm's latest points, the same way.
 * An outbreak's symbol (kind "outbreak", one per country its notice names) also carries `notice` (the id of
 * its OutbreakNotice), `level` (the agency's own level; null when the agency gives no levels) and `agency` (its
 * id); null for every other kind. Its `severity` is always 1 and is never shown: an agency's level is not the
 * app's severity. `also`: the ids of the other agencies' notices of the same disease in the same country, which
 * the symbol stands for too ([] when alone; null for every other kind).
 */
export interface Hazard {
  id: string; kind: HazardKind; source_id: string; title: string; severity: 1 | 2 | 3;
  lat: number; lon: number; time: number; until: number | null; place: string | null;
  facts: [label: string, value: string][]; site: string | null; credit: string; credit_link: string | null;
  area: [number, number][][] | null; track: [number, number][] | null; alert: boolean;
  notice: string | null; level: number | null; agency: string | null; also: string[] | null;
}

/**
 * One disease outbreak notice or report of an agency (docs/ARCHITECTURE.md, "Disease outbreaks"): CDC's travel
 * health notices, TravelHealthPro's outbreak reports (the UK) and WHO's Disease Outbreak News. `level`: the
 * agency's own, 1 to `levels`, with its own words (`level_words`); null, with `levels` 0 and no words, for an
 * agency that gives no levels (the UK, WHO). No number here is comparable across agencies. `time`: when it was posted or last updated (a date). `scope`: "country",
 * "countries" (a symbol at each of `countries`), "region" or "world" (in the list only), "unplaced" (no country of
 * its title could be placed). `named`: the agency's own list of countries, words only; `named_more`: how many more
 * it names.
 * `symbols`: the ids of the symbols that stand for its countries on the map (another agency's, when the same
 * disease in the same country is grouped under it). `disease`: the agency's own words for the disease;
 * `disease_key`: what groups it with other agencies' (null: never grouped). `named_keys`: the country keys of
 * `named` (for the country card). `cite`: the address of its article, cited as WHO asks (text, never a link).
 * Every word came from a feed: plain text only. Untrusted: cleanOutbreaks.
 */
export interface OutbreakNotice {
  id: string; source_id: string; agency: string; agency_name: string; level: number | null; levels: number;
  level_words: string; title: string; summary: string; time: number;
  scope: "country" | "countries" | "region" | "world" | "unplaced"; where: string; countries: string[];
  named: string[]; named_more: number; symbols: string[]; site: string | null; credit: string;
  credit_link: string | null; disease: string; disease_key: string | null; named_keys: string[]; cite: string | null;
}

/** The setting `outbreak_sort`. */
export type OutbreakSort = "newest" | "level";

/** A hazard serious enough to flash, that arrived while the layer was on ("Natural hazards", "Alerts"). */
export type HazardAlert = [id: string, severity: 1 | 2 | 3, kind: HazardKind, title: string, source: string,
  time: number, seen: number, lat: number, lon: number];

/**
 * The setting `hazard_filter` (docs/ARCHITECTURE.md, "Hazard filters"): the kinds the user UNticked (so that a
 * kind added later is shown) and the least severity shown (1 every hazard, 2 serious and up, 3 severe only).
 * A key left out filters nothing; {} is no filter.
 */
export interface HazardFilterSetting { kinds_off?: HazardKind[]; min_severity?: 1 | 2 | 3; }

/** Answer of GET /api/hazards. */
export interface HazardsList { on: boolean; rev: number; hazards: Hazard[]; alerts: HazardAlert[]; outbreaks: OutbreakNotice[]; }

/** The body of the "hazards" message: the whole list, every time. */
export interface HazardsBrief { rev: number; hazards: Hazard[]; alerts: HazardAlert[]; outbreaks: OutbreakNotice[]; }

/** What the engine found of a race's track ("Races", "Track outlines"). */
export type RaceTrackState = "found" | "none" | "rally" | "failed";

/**
 * Answer of GET /api/races/<id>/track: the outline of a race's track, or why
 * there is none. Lines are [lon, lat] pairs. Untrusted: check with cleanTrack (tracklogic.ts).
 */
export interface RaceTrack {
  id: string;
  state: RaceTrackState;
  source: "f1-circuits" | "osm" | "test" | null;
  /** f1-circuits' own name of the track; null otherwise. */
  name: string | null;
  /** The track itself: a closed loop where the data gives one. */
  main: [number, number][] | null;
  /** Other pieces (pit lane, other layouts), drawn thinner. */
  extra: [number, number][][];
  /** The start/finish line, where the data gives one. */
  start: [number, number] | null;
  bbox: [number, number, number, number] | null;
}

// ---------------------------------------------------------------- settings panel
// See docs/ARCHITECTURE.md, "Settings panel". Untrusted: check with settingslogic.ts.
// No answer ever carries a key: at most its last four characters (`ends`).

/**
 * The key names the engine knows, in the panel's order. "maats_server": Server maps, the map pass of the user's own
 * MAATS server (docs/ARCHITECTURE.md, "Maps from your server"); its address is never sent back either.
 */
export const KEY_NAMES = ["windy_webcams", "openwaters_token", "maats_server", "windy_map_forecast"] as const;
export type KeyName = typeof KEY_NAMES[number];

/** The last test of a key in this engine's life (memory only). `at`: Unix seconds. */
export interface KeyTest { result: "accepted" | "refused" | "no answer"; said: string; at: number; }

/** One row of GET /api/keys. `ends`: the last four characters, only for a key of 20 characters or more. */
export interface KeyRow {
  name: KeyName; label: string; set: boolean; ends: string | null;
  used: boolean; testable: boolean; test: KeyTest | null;
}

/** Answer of PUT /api/keys/<name>, POST /api/keys/<name>/test and DELETE /api/keys/<name>. */
export interface KeyAnswer {
  key: KeyRow; said: string;
  /** PUT only: whether it was saved (an Open Waters token refused by Open Waters is not). */
  saved: boolean | null;
  test: KeyTest | null;
  /** PUT of a first Windy webcams key: the page reloads once to let Windy's pictures in. */
  reload: boolean;
}

/** One part of the data folder (GET /api/storage). */
export interface StoragePart {
  id: string; label: string; bytes: number; files: number; clear: boolean; note: string | null;
  /** `places` only: a newer download waits to be moved in at the next start. */
  waiting: boolean;
}

export interface Storage {
  /** Never a full path: "%LOCALAPPDATA%\MAATS" or "the folder named by MAATS_HOME". */
  folder: string;
  parts: StoragePart[];
}

/**
 * Answer of GET /api/lights (docs/ARCHITECTURE.md, "Day and night"): the city lights, from the place
 * lists on this PC ("none": no lists, no lights). Untrusted: cleanLights in sunlogic.ts.
 */
export interface LightsAnswer { lists: "full" | "fake" | "none"; lights: [lon: number, lat: number, people: number][]; }

/**
 * One mark of GET /api/infra (docs/ARCHITECTURE.md, "Ports and airports on the map"): a port or an
 * airport of the place lists, with the zoom its mark shows from and the zoom its name shows from.
 * Untrusted: cleanInfraView in infralogic.ts.
 */
export interface InfraMark {
  id: string; kind: "port" | "airport"; lat: number; lon: number;
  size: "large" | "medium" | "small" | "very small";
  /** 3 large ... 0 very small: the larger first, everywhere. */
  rank: number;
  /** The IATA code (else the ICAO code) of an airport; a port's UN/LOCODE; null when none is known. */
  code: string | null; name: string; mark_from: number; name_from: number;
}

/**
 * One country of GET /api/countries (docs/ARCHITECTURE.md, "Countries"). `key` is its two letters, or
 * "A3:" and Natural Earth's three for a place with none (then `cc` is null); `label` is [lon, lat] for
 * its name; `parts` its polygons, each a list of rings (the outer one first), each ring flat
 * [lon, lat, lon, lat, ...]. Untrusted: cleanCountries.
 */
export interface CountryShape {
  key: string; cc: string | null; name: string; label: [number, number]; wikidata: string | null;
  parts: number[][][];
}

/**
 * GET /api/countries: where the shapes come from ("full" the place lists, "fake" made up; "none" no place
 * lists, "missing" place lists without the countries' file, "broken" that file unreadable) and the shapes.
 */
export interface CountriesAnswer {
  lists: "full" | "fake" | "none" | "missing" | "broken";
  countries: CountryShape[];
}

/**
 * The "about" part of a country's card: its description and key facts, read by the engine from the English
 * Wikipedia's article and kept on this PC (docs/ARCHITECTURE.md, "Countries", "The card"). "kept": here
 * (`old`: over 30 days old, `refreshing`: being read again); "none": Wikipedia has no article for it;
 * "fetching": being read the first time; "failed": nothing kept and nothing could be read (`why` says so in
 * words); "off": made-up data that asks nobody. Plain words only. Untrusted: cleanCountryCard.
 */
export interface CountryAbout {
  state: "kept" | "none" | "fetching" | "failed" | "off";
  why: string | null; old: boolean; refreshing: boolean;
  /** The article's title (its credit names it); its short description; the lead, paragraphs split by a blank line. */
  title: string | null; short: string | null; description: string | null; shortened: boolean;
  /** Capital, Population (with its year), Currency, Official languages: those the article gives. */
  facts: [label: string, value: string][];
  /** The day it was read, YYYY-MM-DD. */
  fetched: string | null;
  /** The engine can open the article (POST /api/open {"country": "wikipedia:<key>"}), the address it kept. */
  link: "wikipedia" | null;
  /** The words are made up (--source fake): credited as test data, never to Wikipedia, and no article to open. */
  made_up: boolean;
}

/** Ships flagged there (planes registered there) among those held now; hidden planes never counted. */
export interface CountryCount { on: boolean; count: number; held: number }

/** A news item of the card: newest first; `why` "in": its own position lies in the country, "names": it names it. */
export type CountryNewsRow = [id: string, title: string, source: string, published: number, lat: number, lon: number,
  why: "in" | "names"];

/** Answer of GET /api/country/<key>: one country's card. Untrusted: cleanCountryCard in countrycardlogic.ts. */
export interface CountryCard {
  key: string; cc: string | null; name: string;
  /** The flag picture in the page's own files (/assets/flags/<flag>.svg), null: none. */
  flag: string | null;
  lists: CountriesAnswer["lists"];
  about: CountryAbout;
  counts: { ships: CountryCount; planes: CountryCount };
  /** Only while the News layer is on; `count` is how many in all, `rows` the newest (30 at most). */
  news: { on: boolean; count: number; rows: CountryNewsRow[] };
}

/** Answer of GET /api/infra?bbox=&zoom=. */
export interface InfraView {
  ports: boolean; airports: boolean; lists: "full" | "fake" | "none" | "broken"; zoom: number;
  marks: InfraMark[];
  /** More marks lie in the box than were sent (at most a few hundred). */
  more: boolean;
}

/** A row of a card's list: [object id, its name, where from or to, km away, altitude in feet (planes)]. */
export type InfraPlaneRow = [id: string, name: string, other: string | null, km: number, alt: number | null];
export type InfraShipRow = [id: string, name: string, raw: string, km: number, conf: "sure" | "probably"];

/** Arriving or Leaving: planes within 100 km whose held route ends (starts) at this airport. */
export interface InfraRoutes {
  on: boolean; km: number;
  /** Planes within `km` (hidden ones never counted), and how many of them have a held route. */
  near: number; known: number;
  count: number; rows: InfraPlaneRow[];
}

/** Answer of GET /api/infra/<id>: one port's or airport's card. Untrusted: cleanInfraCard in infralogic.ts. */
export interface InfraCard {
  id: string; kind: "port" | "airport"; name: string; title: string; codes: string[];
  where: string | null; size: string; lat: number; lon: number;
  facts: [label: string, value: string][];
  runways: { name: string | null; length_m: number | null; width_m: number | null; surface: string | null;
    lit: boolean; closed: boolean }[] | null;
  planes: { on: boolean; km: number; count: number; ground: number; low: number } | null;
  ships: { on: boolean; km: number; count: number; stopped: number; moving: number };
  heading: { on: boolean; count: number; rows: InfraShipRow[] } | null;
  arriving: InfraRoutes | null; leaving: InfraRoutes | null;
  cameras_near: [id: string, name: string | null, km: number, mode: CameraMode][] | null;
  news_near: [id: string, title: string, km: number | null][] | null;
  weather: { on: boolean; in_view: boolean; reading: Weather | null };
  /** The hosts of the pages the engine may open (POST /api/open {"place": "wikipedia:<id>"}); null: none. */
  links: { wikipedia: string | null; site: string | null };
  boards: string | null; credits: string[]; lists: "full" | "fake" | "none";
}

/** A place-list download run by the engine (GET and POST /api/places/download). */
export interface PlacesJob {
  state: "running" | "done" | "failed"; step: number; of: number; line: string; gaps: boolean;
  started: number; ended: number | null; restart: boolean;
}

// ---------------------------------------------------------------- travel advice

/**
 * Whose travel advice (docs/ARCHITECTURE.md, "Travel advice"): the US State Department, Global Affairs Canada and
 * the UK's Foreign, Commonwealth & Development Office. Each government's levels are its own, 1 (the lowest) to 4
 * (its "do not travel"), never put on one scale.
 */
export const ADVISORY_GOVS = ["us", "ca", "uk"] as const;
export type AdvisoryGov = typeof ADVISORY_GOVS[number];
export type AdvisoryLevel = 1 | 2 | 3 | 4;
/** How the panel can sort its rows: by name, by the date of the last change, or by one government's level. */
export const ADVISORY_SORTS = ["name", "changed", ...ADVISORY_GOVS] as const;
export type AdvisorySort = typeof ADVISORY_SORTS[number];

/** One government, as the engine describes it: its column's heading, its source, its four levels in its own words. */
export interface AdvisoryGovInfo {
  id: AdvisoryGov; name: string; source: string; levels: [string, string, string, string];
  /** When its service last answered (Unix seconds), or null. */
  answered: number | null;
  /** [pages read, pages listed] while its pages are still being read one by one (the UK's), else null. */
  reading?: [number, number] | null;
}

/** One government's advice for one country (its column of the row). */
export interface AdvisoryColumn {
  level: AdvisoryLevel;
  /** Its own words: "Level 4: Do Not Travel", "Avoid all travel (with regional advisories)". */
  words: string;
  /** When the government last changed it, as it says (Unix seconds), or null. */
  changed: number | null;
  /** Parts of the country have a level of their own (Canada's "regional advisories"). */
  regional: boolean;
  /** What changed last, in the government's words, or null. */
  note: string | null;
  /**
   * Where it gives several for this country (the US for Gaza and the West Bank, the UK for the parts it names):
   * each, [name, level, words].
   */
  parts: [string, AdvisoryLevel, string][];
  /**
   * The level of its advice for the whole country, or null where it gives none (the US for the West Bank and Gaza
   * only). For the UK, its whole-country step (1, 3 or 4), not its "travel to parts" step.
   */
  whole: AdvisoryLevel | null;
  /** The highest level it gives a PART of the country, when higher than `whole` (else null): never the whole country's. */
  part: AdvisoryLevel | null;
  /** The government's own page can be opened (POST /api/open {"advisory": "<gov>:<key>"}). */
  page: boolean;
}

/**
 * For ships and planes (docs/ARCHITECTURE.md, "Travel advice", "For ships and planes"): the sources whose official
 * notices are counted beside the governments' advice. Counts only: never a level, never added to a column.
 */
export const NOTICE_KINDS = ["easa", "faa", "nga", "ukmto"] as const;
export type NoticeKind = typeof NOTICE_KINDS[number];

/** EASA's active conflict-zone bulletins that name the country (their names, a few at most). */
export interface EasaNotice { count: number; names: string[]; page: boolean; }
/** The FAA's rules forbidding certain US flights ("SFAR 117", "NOTAM A0046/26") and its other security NOTAMs. */
export interface FaaNotice { rules: string[]; notices: number; page: boolean; }
/** NGA's warnings in force, or UKMTO's reports of the last days, within the reach of the country's land. */
export interface SeaNotice { count: number; page: boolean; }

/** One country's notices; a source with nothing for it is left out. */
export interface AdvisoryNotices { easa?: EasaNotice; faa?: FaaNotice; nga?: SeaNotice; ukmto?: SeaNotice; }

/** What the engine says about the notices as a whole (NOTES). */
export interface AdvisoryNotes {
  /** The distance of the sea counts from the country's land, in nautical miles, and UKMTO's days. */
  reachNm: number; days: number;
  /** The country outlines the sea counts need: read, still being read, or not on this PC. */
  outlines: "ready" | "loading" | "none";
  /** Each source in use: [kind, its short name, its state]. */
  sources: [NoticeKind, string, "live" | "connecting" | "stale" | "error" | "off"][];
  /** The FAA's areas that are no single country: [name, a ban, how many notices]. */
  areas: [string, boolean, number][];
  /** The made-up notices of --source fake. */
  madeUp: boolean;
  /** The counts stopped after a fault of the engine's (the governments' advice goes on). */
  fault: boolean;
}

/** One country: its key (that of the Countries feature), its name, and each government's column it has. */
export interface AdvisoryRow {
  key: string; name: string; advice: Partial<Record<AdvisoryGov, AdvisoryColumn>>;
  /** For ships and planes: counts of official notices, apart from the governments' advice; absent when none. */
  notices?: AdvisoryNotices;
}

/** A rise to a government's top level between two of its answers: [id, gov, key, title, source, changed, seen]. */
export type AdvisoryAlert = [id: string, gov: AdvisoryGov, key: string, title: string, source: string,
  changed: number, seen: number];

/** The body of the "advisories" message and of GET /api/advisories (with `on`), once checked. */
export interface AdvisoriesBrief {
  rev: number; govs: AdvisoryGovInfo[]; rows: AdvisoryRow[]; alerts: AdvisoryAlert[];
  /** For ships and planes, as a whole; null from an engine without them. */
  notices?: AdvisoryNotes | null;
}

/** The setting `advisory_view`: the sort, and per government the least level of its own scale a row must have. */
export interface AdvisoryView { sort?: AdvisorySort; min?: Partial<Record<AdvisoryGov, AdvisoryLevel>>; }

/** The fixed addresses the engine opens in the PC's browser (POST /api/open {"link": id}). */
export type LinkId = "windy-keys" | "openwaters-token" | "openwaters-token-page" | "project" | "release"
  | `map:${string}`;

export type FromEngine =
  | { t: "hello"; v: number; now: number }
  | { t: "upd"; now: number; items: Item[] }
  | { t: "gone"; ids: string[] }
  | { t: "status"; layers: Layers; sources: SourceStatus[] }
  | ({ t: "weather" } & Weather)
  | ({ t: "news" } & NewsBrief)
  | ({ t: "markets" } & MarketsBrief)
  | ({ t: "races" } & RacesBrief)
  | ({ t: "standings" } & StandingsBrief)
  | ({ t: "hazards" } & HazardsBrief)
  // Government travel advice (docs/ARCHITECTURE.md, "Travel advice"): every row, every time. Untrusted: cleanAdvisories.
  | ({ t: "advisories" } & Record<string, unknown>)
  // The weather maps (docs/ARCHITECTURE.md, "Weather maps"): checked by cleanWx before anything uses it.
  | ({ t: "wxmaps" } & Record<string, unknown>)
  // From satellites (docs/ARCHITECTURE.md, "From satellites"): the four layers' parts. Untrusted: cleanSpace.
  | ({ t: "space" } & Record<string, unknown>)
  // After a map was installed or removed: what is in the packs folder now (docs/ARCHITECTURE.md, "Map library").
  | { t: "packs"; packs: AnyPack[] }
  // Whether a newer version is published: at connection, and whenever it changes. Untrusted: cleanUpdate.
  | ({ t: "update" } & Record<string, unknown>)
  // The native window was minimised: a live stream playing in the page stops (docs/ARCHITECTURE.md,
  // "A live stream in the panel"). Nothing is said when it comes back: a stream never starts by itself.
  | { t: "window"; state: "minimised" }
  // Which ships and planes are starred and not hidden (the hover card's star; "Favourites (part 1)"). At connection,
  // and whenever a star or a plane's hidden state changes. No positions. Untrusted: cleanStarred.
  | { t: "favourites"; rev: number; starred: unknown };

export type ToEngine =
  // center: the middle of the screen as [lon, lat]; a box as wide as the world cannot tell.
  | { t: "view"; bbox: [number, number, number, number]; zoom: number; center?: [number, number] }
  | { t: "follow"; id: string | null };

/** How long a position is carried forward along its course, in seconds. */
export const CARRY_SECONDS = { [KIND_SHIP]: 180, [KIND_PLANE]: 60 } as const;
