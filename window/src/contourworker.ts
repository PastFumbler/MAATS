// The contour worker (docs/ARCHITECTURE.md, "Terrain"): built into
// dist/contour-worker.js and served by the engine at /assets/contour-worker.js,
// so the page policy's `worker-src 'self'` covers it and no blob: is ever
// needed. The engine sends this file with a policy of its own ("default-src
// 'none'; connect-src 'self'"): it can read the terrain map from the engine
// and nothing else.
//
// Asked {id, pack, z, x, y}, it answers {id, data} (a vector tile, its buffer
// handed over) or {id, error}. Asked {cancel: id}, it drops that tile if it
// has not started it yet (the map gave it up), and never answers for it.
// At most CONTOURS_AT_ONCE tiles are made at once; the rest wait in order.

import { TileQueue } from "./contourlogic";
import type { ContourMaker } from "./contourlogic";
import { openMaker } from "./contourread";

interface Ask { id: number; pack: string; z: number; x: number; y: number }
interface Cancel { cancel: number }

const scope = self as unknown as {
  location: Location;
  onmessage: ((event: MessageEvent<Ask | Cancel>) => void) | null;
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
};
const makers = new Map<string, Promise<ContourMaker>>();
const queue = new TileQueue();

function makerFor(pack: string): Promise<ContourMaker> {
  let maker = makers.get(pack);
  if (!maker) {
    // One pack at a time: a pack replaced or removed is never read again.
    makers.clear();
    maker = openMaker(pack, scope.location.origin);
    maker.catch(() => makers.delete(pack));
    makers.set(pack, maker);
  }
  return maker;
}

scope.onmessage = (event) => {
  const asked = event.data;
  if ("cancel" in asked) {
    queue.cancel(asked.cancel);
    return;
  }
  const { id, pack, z, x, y } = asked;
  queue.add(id, () => makerFor(pack).then((maker) => maker.tile(z, x, y)).then(
    (tile) => scope.postMessage({ id, data: tile.buffer }, [tile.buffer]),
    (error: unknown) => scope.postMessage({ id, error: error instanceof Error ? error.message : String(error) }),
  ));
};
