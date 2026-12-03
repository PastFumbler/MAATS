// Wires the window together. Nothing is shown and no layer is on until the
// user asks: the map opens empty and the fleet waits for reports.

import type { Map as MapLibreMap } from "maplibre-gl";

import { bus } from "./bus";
import { Cameras } from "./cameras";
import { Fleet } from "./fleet";
import { startMap } from "./map";
import { startNet } from "./net";
import { News } from "./news";
import { Places } from "./places";
import { initUi } from "./ui/index";
import { chartProbe } from "./ui/marketchart";
import { marketsProbe } from "./ui/ribbon";

declare global {
  interface Window {
    /** For tests and the console. `ready` resolves when the first map style has loaded. */
    __maats: {
      map: MapLibreMap; fleet: Fleet; cameras: Cameras; news: News; bus: typeof bus; ready: Promise<void>;
      /** The place on show on the map ("place:show"): `places.shown()`. */
      places: Places;
      /**
       * The ribbon: the figures held, and whether its ticker is moving right now; the
       * chart of a figure's past ({id, range, state, points}), or null while it is closed.
       */
      markets: typeof marketsProbe & { chart: typeof chartProbe };
    };
  }
}

initUi();

const { map, ready, stateTried } = startMap();
const fleet = new Fleet(map);
// The news circles and the cameras are drawn in the fleet's overlay, underneath
// it: the circles lowest, so that a camera, a ship or a plane wins the pointer.
// ("Show on map" lets go of what the camera follows: the news is lent the fleet.)
const news = new News(map, fleet);
fleet.addUnderlay(news);
const cameras = new Cameras(map);
fleet.addUnderlay(cameras);
// The place on show ("place:show") lies above everything; nothing in it can be pointed at.
const places = new Places(map, fleet);
fleet.addUnderlay(places);
void startNet(fleet).then(stateTried);

window.__maats = { map, fleet, cameras, news, places, bus, ready, markets: { ...marketsProbe, chart: chartProbe } };
