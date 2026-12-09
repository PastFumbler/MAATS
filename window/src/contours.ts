// The contour lines of the Terrain look, on the page's side (docs/ARCHITECTURE.md,
// "Terrain", "The contour lines, inside the page policy"), and the depth
// contours of the Seabed look ("Seabed (Map library)"). The style names
// its contour tiles "contour://<pack>@<size>/{z}/{x}/{y}" (the depths:
// "contour://<pack>@<size>/sea/{z}/{x}/{y}"); MapLibre asks this
// protocol for them, and it asks the contour worker (/assets/contour-worker.js,
// a file of the engine: `worker-src 'self'`, never a blob:). A tile the map
// gives up is given up in the worker too, so it is never made if it has not
// started. If the worker cannot be started or fails, there are no contour
// lines (empty tiles; the rest of Terrain is drawn) and the toolbar says so
// once: they are never made on the page's own thread, which would stall the
// map while it pans.

import { addProtocol } from "maplibre-gl";

import { bus } from "./bus";
import { readContourUrl } from "./contourlogic";
import { CONTOURS_OFF_WORDS } from "./maplibrarylogic";

interface Waiting { resolve: (data: ArrayBuffer) => void; reject: (error: Error) => void }

/** What the tests and the console can read: how many tiles were made, how long they took, and where. */
export interface ContourStats {
  tiles: number; ms: number; slowest: number; given_up: number;
  where: "worker" | "none" | "off";
}
const stats: ContourStats = { tiles: 0, ms: 0, slowest: 0, given_up: 0, where: "none" };

let worker: Worker | null | undefined;            // undefined: not tried yet; null: no worker, no lines
let nextId = 1;
const waiting = new Map<number, Waiting>();

/** No worker from now on: no contour lines, said once. What it was asked gets empty tiles. */
function giveUp(reason: string, error?: unknown): void {
  if (worker === null) return;
  console.warn(`contour lines: ${reason}; Terrain is drawn without them`, error ?? "");
  worker?.terminate();
  worker = null;
  stats.where = "off";
  const left = [...waiting.values()];
  waiting.clear();
  for (const job of left) job.resolve(new ArrayBuffer(0));
  bus.emit("map:note", { words: CONTOURS_OFF_WORDS });
}

function startWorker(): Worker | null {
  try {
    const made = new Worker(new URL("./contour-worker.js", import.meta.url).href, { name: "contours" });
    made.onmessage = (event: MessageEvent<{ id: number; data?: ArrayBuffer; error?: string }>) => {
      const job = waiting.get(event.data.id);
      if (!job) return;                            // given up meanwhile
      waiting.delete(event.data.id);
      if (event.data.data) job.resolve(event.data.data);
      else job.reject(new Error(event.data.error ?? "no contour tile"));
    };
    made.onerror = (event) => {
      event.preventDefault();
      giveUp("the contour worker failed");
    };
    stats.where = "worker";
    return made;
  } catch (error) {
    worker = undefined;
    giveUp("the contour worker could not be started", error);
    return null;
  }
}

function abortError(): Error {
  const error = new Error("contour tile given up");
  error.name = "AbortError";
  return error;
}

function makeTile(pack: string, z: number, x: number, y: number, sea: boolean, signal: AbortSignal): Promise<ArrayBuffer> {
  if (worker === undefined) worker = startWorker();
  if (worker === null) return Promise.resolve(new ArrayBuffer(0));
  if (signal.aborted) return Promise.reject(abortError());
  const id = nextId++;
  const running = worker;
  return new Promise<ArrayBuffer>((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    running.postMessage({ id, pack, z, x, y, sea });
    signal.addEventListener("abort", () => {
      if (!waiting.delete(id)) return;
      stats.given_up++;
      running.postMessage({ cancel: id });
      reject(abortError());
    }, { once: true });
  });
}

/** Registers the "contour" protocol with MapLibre; once, at the start of the map. */
export function startContours(): void {
  addProtocol("contour", async (params, abortController) => {
    const asked = readContourUrl(params.url);
    if (!asked) throw new Error("not a contour tile");
    // Only ever this PC's own terrain (or seabed) map, through the engine.
    const pack = `${location.origin}/packs/${encodeURIComponent(asked.file)}?v=${asked.bytes}`;
    const started = performance.now();
    const data = await makeTile(pack, asked.z, asked.x, asked.y, asked.sea, abortController.signal);
    if (worker === null) return { data };
    const took = performance.now() - started;
    stats.tiles++;
    stats.ms += took;
    stats.slowest = Math.max(stats.slowest, took);
    return { data };
  });
}

export function contourStats(): ContourStats {
  return { ...stats };
}
