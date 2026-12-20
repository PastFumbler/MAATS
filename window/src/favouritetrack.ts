// One favourite's track on the map (docs/ARCHITECTURE.md, "Favourites (part 2)"): its recorded positions as a
// line, a fainter thin line across each gap (where nothing was seen), a dot at each end, and small date labels
// along the way. The Favourites list's "Show track" (ui/favouritetrips.ts) sends it as "favourites:track"; null
// (the track hidden, the favourite closed, the list closed) takes it away. When a new track comes with `fit`, the
// camera lets go of what it follows and flies to show the whole of it.
//
// Drawn in the fleet's overlay, underneath the ships and planes; nothing in it can be pointed at. What it costs:
// nothing while no track is on show; while one is, a few layers whose data changes only with the track.

import type { Layer } from "@deck.gl/core";
import { PathLayer, ScatterplotLayer, TextLayer } from "@deck.gl/layers";
import type { Map as MapLibreMap } from "maplibre-gl";

import { bus } from "./bus";
import type { Underlay } from "./fleet";
import type { TrackShow } from "./favouritetriplogic";
import { SDF_TEXT } from "./glyphs";
import { FAR_SIDE } from "./globe";
import type { Ink } from "./palette";
import type { TrackFleet } from "./tracks";

type LonLat = [number, number];
type Rgba = [number, number, number, number];

/** The favourites' gold (the star's), its dark edge, the gaps' faint line. */
const LINE: Rgba = [255, 196, 61, 235];
const EDGE: Rgba = [6, 10, 16, 200];
const GAP: Rgba = [255, 196, 61, 120];
const WHITE: Rgba = [255, 255, 255, 255];
const HALO: Rgba = [6, 10, 16, 235];
const WIDTH = 2.5;
const EDGE_WIDTH = 5.5;
const GAP_WIDTH = 1.2;
const LABEL_SIZE = 11;
const FLY_MS = 1500;
const FIT_PADDING = 70;
const FIT_ZOOM_MOST = 11;

/** What the track offers tests and the console (window.__maats.favouriteTrack). */
export interface FavouriteTrackProbe {
  shown(): { id: string; points: number; pieces: number; gaps: number; labels: string[]; part: [number, number] | null } | null;
}

export class FavouriteTrack implements Underlay, FavouriteTrackProbe {
  private show: TrackShow | null = null;

  constructor(private readonly map: MapLibreMap, private readonly fleet: TrackFleet) {
    bus.on("favourites:track", (message) => {
      this.show = message?.show ?? null;
      if (message?.fit && message.show.bbox) this.fly(message.show.bbox);
    });
  }

  layers(_zoom: number, scale: number, _ink: Ink): Layer[] {
    const show = this.show;
    if (!show || show.points === 0) return [];
    const shared = {
      getPath: (path: LonLat[]) => path, widthUnits: "pixels" as const, capRounded: true, jointRounded: true,
      wrapLongitude: true, extensions: FAR_SIDE,
    };
    const layers: Layer[] = [];
    if (show.gaps.length) {
      layers.push(new PathLayer<LonLat[]>({ ...shared, id: "favourite-track-gap", data: show.gaps,
        getWidth: GAP_WIDTH * scale, getColor: GAP }));
    }
    layers.push(
      new PathLayer<LonLat[]>({ ...shared, id: "favourite-track-edge", data: show.pieces,
        getWidth: EDGE_WIDTH * scale, getColor: EDGE }),
      new PathLayer<LonLat[]>({ ...shared, id: "favourite-track", data: show.pieces,
        getWidth: WIDTH * scale, getColor: LINE }),
      new ScatterplotLayer<LonLat>({
        id: "favourite-track-ends", data: show.ends, getPosition: (at) => at, radiusUnits: "pixels",
        getRadius: 4 * scale, getFillColor: LINE, stroked: true, lineWidthUnits: "pixels", getLineWidth: 1.5,
        getLineColor: EDGE, billboard: true, extensions: FAR_SIDE,
      }),
    );
    if (show.labels.length) {
      layers.push(
        new ScatterplotLayer<{ at: LonLat }>({
          id: "favourite-track-marks", data: show.labels, getPosition: (label) => label.at, radiusUnits: "pixels",
          getRadius: 2.5 * scale, getFillColor: WHITE, stroked: true, lineWidthUnits: "pixels", getLineWidth: 1,
          getLineColor: EDGE, billboard: true, extensions: FAR_SIDE,
        }),
        new TextLayer<{ at: LonLat; text: string }>({
          ...SDF_TEXT, id: "favourite-track-labels", data: show.labels, getPosition: (label) => label.at,
          getText: (label) => label.text, getSize: LABEL_SIZE * scale, getColor: WHITE, fontWeight: 600,
          outlineWidth: 3, outlineColor: HALO, getTextAnchor: "start", getAlignmentBaseline: "center",
          getPixelOffset: [7 * scale, 0], extensions: FAR_SIDE,
        }),
      );
    }
    return layers;
  }

  owns(): boolean {
    return false;
  }

  hover(): void {
    // Nothing here can be pointed at.
  }

  click(): void {
    // Nor clicked.
  }

  shown(): ReturnType<FavouriteTrackProbe["shown"]> {
    const show = this.show;
    return show ? {
      id: show.id, points: show.points, pieces: show.pieces.length, gaps: show.gaps.length,
      labels: show.labels.map((label) => label.text), part: show.part,
    } : null;
  }

  /** Lets go of what the camera follows (keeping its zoom for "Center on") and flies to show the whole track. */
  private fly(box: [number, number, number, number]): void {
    if (this.fleet.following) this.fleet.letGo(true);
    const [west, south, east, north] = box;
    const fit = this.map.cameraForBounds([[west, south], [east, north]], { padding: this.padding(), maxZoom: FIT_ZOOM_MOST });
    const center: LonLat = fit?.center
      ? [(fit.center as { lng: number }).lng, (fit.center as { lat: number }).lat]
      : [(west + east) / 2, (south + north) / 2];
    const zoom = Number.isFinite(fit?.zoom) ? Math.min(FIT_ZOOM_MOST, Math.max(1, fit!.zoom!)) : 4;
    this.map.stop();
    this.map.flyTo({ center, zoom, duration: FLY_MS });
  }

  /** Room round a fit: 70 pixels, plus the part of the Favourites list (on the left) that lies over the map. */
  private padding(): { top: number; right: number; bottom: number; left: number } {
    const box = this.map.getContainer().getBoundingClientRect();
    let left = FIT_PADDING;
    const list = document.getElementById("favourites");
    if (list && !list.hidden) {
      const panel = list.getBoundingClientRect();
      left += Math.max(0, Math.min(box.right, panel.right) - Math.max(box.left, panel.left));
    }
    // A window too small for that room: less of it, so that a fit is still possible.
    const spare = (total: number, used: number): number => Math.max(0, Math.min(used, total / 2 - 20));
    left = spare(box.width - FIT_PADDING, left);
    const side = spare(box.width, FIT_PADDING), height = spare(box.height, FIT_PADDING);
    return { top: height, right: side, bottom: height, left };
  }
}
