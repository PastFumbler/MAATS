// The tectonic plates on the map (docs/ARCHITECTURE.md, "Tectonic plates
// (Map library)"): with the Tectonic plates switch on (Settings, Display, or
// the key E; the setting `plates`, off at first) and the plates' map
// installed, the plates' boundaries by kind and their names, over every look
// and on the globe. The file is this PC's own (GET /packs/plates-pb2002.geojson),
// read by MapLibre itself. In the map's own style (map.ts, addToEveryStyle),
// so a change of look keeps them; turned on or off, or a new file, they are
// put in or taken out at once, without a new style. Off: nothing is read or drawn.

import type { Map as MapLibreMap, StyleSpecification } from "maplibre-gl";

import { bus } from "./bus";
import { addToEveryStyle } from "./map";
import { choosePlatesPack } from "./maplibrarylogic";
import { PLATE_LAYERS, plateLayers, platesBefore, PLATES_SOURCE, platesUrl } from "./plateslogic";

/** For the tests and the console (window.__maats.plates). */
export interface PlatesProbe {
  on: boolean; installed: boolean;
  /** The file's address in the map, or null: not drawn. */
  url: string | null;
  /** The map's layers in their order: where each of ours is (-1: not in the map), and the first name of the street map. */
  order: Record<string, number> & { firstName: number };
}

export class Plates {
  private on = false;
  private url: string | null = null;
  private waiting = false;

  constructor(private readonly map: MapLibreMap) {
    addToEveryStyle((style) => this.addTo(style));
    bus.on("state", (state) => {
      const pack = choosePlatesPack(state.packs);
      const url = pack ? platesUrl(location.origin, pack) : null;
      const on = state.settings.plates === true;
      if (on === this.on && url === this.url) return;
      [this.on, this.url] = [on, url];
      this.sync();
      bus.emit("plates:shown", { on, installed: url !== null });
    });
  }

  probe(): PlatesProbe {
    const order: PlatesProbe["order"] = { firstName: -1 };
    for (const id of PLATE_LAYERS) order[id] = -1;
    try {
      const ids = this.map.getLayersOrder();
      for (const id of PLATE_LAYERS) order[id] = ids.indexOf(id);
      order.firstName = ids.findIndex((id) => !id.startsWith("plates-") && this.map.getLayer(id)?.type === "symbol");
    } catch {
      // no style yet
    }
    return { on: this.on, installed: this.url !== null, url: this.drawn() ? this.url : null, order };
  }

  private drawn(): boolean {
    return this.on && this.url !== null;
  }

  /** Every style the map builds: with the plates, while the switch is on and the file is installed. */
  private addTo(style: StyleSpecification): StyleSpecification {
    if (!this.drawn()) return style;
    const layers = [...style.layers];
    const before = platesBefore(layers);
    const at = before === undefined ? layers.length : layers.findIndex((layer) => layer.id === before);
    layers.splice(at, 0, ...plateLayers());
    return { ...style, sources: { ...style.sources, [PLATES_SOURCE]: { type: "geojson", data: this.url! } }, layers };
  }

  /** The map as it is now: the plates put in, taken out, or read again from a new file. */
  private sync(): void {
    const { map } = this;
    try {
      const source = map.getSource(PLATES_SOURCE) as { serialize?: () => { data?: unknown } } | undefined;
      const stale = source !== undefined && (!this.drawn() || source.serialize?.().data !== this.url);
      if (!this.drawn() || stale) {
        for (const id of [...PLATE_LAYERS].reverse()) if (map.getLayer(id)) map.removeLayer(id);
        if (map.getSource(PLATES_SOURCE)) map.removeSource(PLATES_SOURCE);
      }
      if (!this.drawn()) return;
      if (!map.getSource(PLATES_SOURCE)) map.addSource(PLATES_SOURCE, { type: "geojson", data: this.url! });
      if (PLATE_LAYERS.every((id) => map.getLayer(id))) return;
      for (const id of [...PLATE_LAYERS].reverse()) if (map.getLayer(id)) map.removeLayer(id);
      const ids = map.getLayersOrder();
      const before = platesBefore(ids.map((id) => ({ id, type: map.getLayer(id)?.type ?? "" })));
      for (const layer of plateLayers()) map.addLayer(layer, before);
    } catch {
      // The style is still loading: once it has, try again (the next style carries ours anyway).
      if (this.waiting) return;
      this.waiting = true;
      void map.once("styledata", () => {
        this.waiting = false;
        this.sync();
      });
    }
  }
}
