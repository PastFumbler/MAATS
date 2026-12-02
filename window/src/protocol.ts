// Wire types shared with the engine. Mirror of engine/protocol.py: change both together.
// See docs/ARCHITECTURE.md, "Websocket messages".

export const PROTOCOL_VERSION = 1;

export const KIND_SHIP = 0;
export const KIND_PLANE = 1;

/** Positions of the fields inside an ITEM array. */
export const I = {
  id: 0, kind: 1, lat: 2, lon: 3, speed: 4, course: 5, ts: 6,
  heading: 7, cls: 8, name: 9, size: 10, alt: 11,
} as const;

export type Item = [
  id: string, kind: 0 | 1, lat: number, lon: number, speed_kn: number,
  course: number | null, ts: number, heading: number | null, cls: number,
  name: string | null, size_m: number | null, alt_ft: number | null,
];

export const SHIP_CLASSES = ["Other", "Cargo", "Tanker", "Passenger", "Fishing",
  "Tug or service", "Pleasure", "High-speed"] as const;
export const PLANE_CLASSES = ["Other", "Airliner", "Light aircraft", "Helicopter",
  "Military", "Business jet"] as const;

export interface Layers {
  ships: boolean; planes: boolean; cameras: boolean; weather: boolean; news: boolean; markets: boolean;
}

export interface SourceStatus {
  id: string; label: string; kind: "ships" | "planes" | "cameras" | "weather" | "news" | "markets";
  /** "stale" (camera lists only): an older list is shown because the last fetch failed. */
  state: "off" | "connecting" | "live" | "stale" | "error";
  detail: string; count: number; age: number | null;
  /** The credit the feed's terms ask for: a few words, where they link to, the full wording. */
  credit: string; link: string; credit_detail: string;
  /** Camera sources only: why the last fetch failed, the licence note, and the two switches. */
  error?: string | null; licence?: string; default_on?: boolean; enabled?: boolean;
}

/** Camera markers are asked for and drawn from this zoom on. */
export const CAMERAS_FROM_ZOOM = 9;

/** How a camera is shown: a still picture, live video, YouTube's player, or only a link to a page. */
export type CameraMode = "image" | "hls" | "youtube" | "link";
export type CameraKind = "road" | "city" | "port" | "airport" | "weather" | "other";

/** One camera on the map. The engine may add the name as a sixth value; it need not. */
export type CameraMarker = [id: string, lat: number, lon: number, mode: CameraMode, kind: CameraKind,
  name?: string | null];

/** Answer of GET /api/cameras. `more`: the box holds more cameras than were sent. */
export interface CameraList { cameras: CameraMarker[]; more: boolean; min_zoom: number; }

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

export interface Pack {
  id: string; file: string; kind: string; minzoom: number; maxzoom: number; bytes: number;
}

export interface Settings {
  map_style: "ops" | "dark" | "light"; chart: string; units: "metric" | "nautical" | "imperial";
  sound: boolean;
  /** Camera source ids: opt-in sources switched on, and default sources switched off. */
  cameras_on?: string[]; cameras_off?: string[];
}

export interface State {
  version: string; layers: Layers; sources: SourceStatus[]; packs: Pack[]; settings: Settings;
}

export interface ObjectDetail {
  id: string; kind: 0 | 1; cls: number; name: string | null; fields: [label: string, value: string][];
  lat: number; lon: number; speed_kn: number; course: number | null; ts: number;
  source: string; trail: [lat: number, lon: number, ts: number][];
  /** Up to five cameras within 10 km, nearest first; only while the cameras layer is on. */
  cameras_near?: [id: string, name: string | null, km: number, mode: CameraMode][];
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

/** The fixed set of topics, in the order they are always listed. */
export const NEWS_TAGS = ["strike", "closure", "port", "chokepoint", "weather", "security", "accident",
  "oil", "trade", "air", "other"] as const;
export type NewsTag = typeof NEWS_TAGS[number];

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
  /** How the position was obtained. */
  located: "source" | "fixed" | "headline" | null;
  /** True: the item is on the map as a pinging circle. */
  ping: boolean;
  /** The host name of the page the engine would open, or null. The window is never given the address. */
  link_site: string | null;
}

/** Answer of GET /api/news/<id>. `text` is always null for a press story. */
export interface NewsItem extends NewsRow {
  text: string | null; credit: string; credit_link: string | null;
}

/** One circle on the map. */
export type NewsPin = [id: string, lat: number, lon: number, severity: 1 | 2 | 3, kind: NewsKind, title: string];

/** The daily Brent price. `link` may be null only for the engine's made-up price. */
export interface Oil { brent: number; previous: number | null; date: string; credit: string; link: string | null; }

/** Answer of GET /api/news. */
export interface NewsList {
  on: boolean; rev: number; total: number; items: NewsRow[];
  tags: [id: NewsTag, label: string, count: number][]; oil: Oil | null;
}

/** The body of the "news" message: what changed is read from the routes, never sent whole. */
export interface NewsBrief { rev: number; total: number; pins: NewsPin[]; oil: Oil | null; }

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

export type FromEngine =
  | { t: "hello"; v: number; now: number }
  | { t: "upd"; now: number; items: Item[] }
  | { t: "gone"; ids: string[] }
  | { t: "status"; layers: Layers; sources: SourceStatus[] }
  | ({ t: "weather" } & Weather)
  | ({ t: "news" } & NewsBrief)
  | ({ t: "markets" } & MarketsBrief);

export type ToEngine =
  // center: the middle of the screen as [lon, lat]; a box as wide as the world cannot tell.
  | { t: "view"; bbox: [number, number, number, number]; zoom: number; center?: [number, number] }
  | { t: "follow"; id: string | null };

/** How long a position is carried forward along its course, in seconds. */
export const CARRY_SECONDS = { [KIND_SHIP]: 180, [KIND_PLANE]: 60 } as const;
