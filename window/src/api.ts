// Calls to the engine's HTTP routes. See docs/ARCHITECTURE.md, "HTTP routes".
// GIVEN file: both the map side and the interface side use these; keep the signatures.

import type {
  CameraDetail, CameraList, Layers, MarketsList, NewsItem, NewsList, ObjectDetail, Photo, Settings, State, Weather,
} from "./protocol";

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
  getObject: (id: string) => call<ObjectDetail>("GET", `/api/object/${encodeURIComponent(id)}`),
  /** The cameras inside a box [west, south, east, north]. Empty below zoom 9. */
  getCameras: (bbox: readonly number[], zoom: number) => call<CameraList>("GET",
    `/api/cameras?bbox=${bbox.map((value) => value.toFixed(4)).join(",")}&zoom=${zoom.toFixed(1)}`),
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
  /** The whole news list (at most 300 rows), newest first. The window filters it itself. */
  getNews: () => call<NewsList>("GET", "/api/news"),
  /** One news item in full: an official text and its credit; for a press story the headline only. */
  getNewsItem: (id: string) => call<NewsItem>("GET", `/api/news/${encodeURIComponent(id)}`),
  /** Asks the engine to open a news item's page in the PC's browser. Only the id is sent: the window holds no address. */
  openNews: (id: string) => call<void>("POST", "/api/open", { news: id }),
  /**
   * The market figures the engine holds. The engine sends them by itself whenever
   * they change; this is for a window that missed the message. Untrusted: check with cleanFigures.
   */
  getMarkets: () => call<MarketsList>("GET", "/api/markets"),
  /**
   * Finds ships and planes transmitting now. `remote`: also look the query up
   * at adsb.fi (asked at most once per settled text; see ui/search.ts).
   * Untrusted: check with cleanAnswer. `signal` gives the question up.
   */
  search: (q: string, remote: boolean, signal?: AbortSignal) => call<unknown>("GET",
    `/api/search?q=${encodeURIComponent(q)}${remote ? "&remote=1" : ""}`, undefined, signal),
};
