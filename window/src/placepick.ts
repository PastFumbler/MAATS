// A plain click on bare map names the place (docs/ARCHITECTURE.md, "The new look, stage R1"; DESIGN.md 5.1, the
// place bar). The map side: a third "ground" beside the countries and the weather under the pointer (fleet.ts tells
// it of a click only where nothing of the overlay is under the pointer).
//
// - A click waits CLICK_WAIT_MS for a second one (a double-click zooms and names nothing; a second single click
//   replaces the first).
// - With Country outlines on (and their shapes in: countries.ts, takesClicks()) the click chooses the country, as
//   before stage R1, and names no place; it still puts away a place bar on show and a found place's pin (DESIGN.md
//   5.1: one click on bare map always clears the map).
// - Else, while a place bar shows (a place clicked, or a place found: the find box, Busiest places, World today,
//   Favourites), the click only puts it away, and for a found place its pin with it: the click after that names
//   a new place (DESIGN.md 5.1, "Putting it away").
// - Else, on the ball (not beside it, not on the far side, not in the Moon's close-up, not on the Sun or the Moon
//   in the sky): the shapes are asked for if they are not in yet (once, nothing drawn), and "place:picked" names
//   the country at that point, looked up where the point is NOW (the map may have moved meanwhile). So the first
//   click of a session over France says France, never "At sea".

import type { Map as MapLibreMap } from "maplibre-gl";

import { bus } from "./bus";
import type { Countries } from "./countries";
import { CLICK_WAIT_MS } from "./countrylogic";
import type { Ground } from "./fleet";
import { drawnProjection, nearSide, pointOnMap } from "./map";

export class PlacePick {
  /** Told by the fleet of a click on bare map (fleet.ts, groundsOf); the pointer itself means nothing here. */
  readonly ground: Ground = {
    hover: () => { /* nothing: only a click names a place */ },
    leave: () => { /* nothing */ },
    click: (x, y, double) => this.clicked(x, y, double),
    cancel: () => this.cancel(),
  };

  private timer: number | undefined;
  /** Goes up with every click and every cancel: a pick still waiting for the shapes is then forgotten. */
  private turn = 0;
  private moonClose = false;

  constructor(private readonly map: MapLibreMap, private readonly countries: Countries) {
    bus.on("moon:inspect", ({ on }) => {
      this.moonClose = on;
      if (on) this.cancel();
    });
    // Esc forgets a click still waiting, as the countries' click does.
    window.addEventListener("keydown", (event) => { if (event.key === "Escape") this.cancel(); });
  }

  private clicked(x: number, y: number, double: boolean): void {
    this.cancel();
    // A double-click zooms.
    if (double || this.moonClose) return;
    // With outlines on (and their shapes in) the click chooses the country, as before: here it only puts away.
    const naming = !this.countries.takesClicks();
    const turn = this.turn;
    this.timer = window.setTimeout(() => {
      this.timer = undefined;
      if (!this.putAway() && naming) void this.act(x, y, turn);
    }, CLICK_WAIT_MS);
  }

  /** A place bar showing (a place clicked, or a place found and its pin): put away. True if one was. */
  private putAway(): boolean {
    const picked = bus.latest("place:picked");
    const found = bus.latest("place:show");
    if (!picked && !(found && !found.from)) return false;
    if (picked) bus.emit("place:picked", null);
    if (found && !found.from) bus.emit("place:show", null);
    return true;
  }

  /** A click on something else, Esc, or a newer click: a click still waiting is forgotten. */
  private cancel(): void {
    window.clearTimeout(this.timer);
    this.timer = undefined;
    this.turn++;
  }

  private async act(x: number, y: number, turn: number): Promise<void> {
    if (this.moonClose || bus.latest("sky:hover")) return;
    const spot = pointOnMap(this.map, x, y);
    if (!spot || (drawnProjection(this.map) === "globe" && !nearSide(this.map)(spot.lng, spot.lat))) return;
    await this.countries.ensureShapes();
    if (turn !== this.turn || this.moonClose) return;
    // Where the point is now: the map may have moved while the shapes came.
    const at = this.map.project([spot.lng, spot.lat]);
    const country = this.countries.factsAt(at.x, at.y);
    bus.emit("place:picked", { lat: spot.lat, lon: spot.lng, country, lists: this.countries.hasLists() });
  }
}
