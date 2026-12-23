// Wires the window together. Nothing is shown and no layer is on until the
// user asks: the map opens empty and the fleet waits for reports.

import type { Map as MapLibreMap } from "maplibre-gl";

import { bus } from "./bus";
import { Cameras } from "./cameras";
import { contourStats } from "./contours";
import type { ContourStats } from "./contours";
import { Countries } from "./countries";
import type { CountriesProbe } from "./countries";
import { Plates } from "./plates";
import type { PlatesProbe } from "./plates";
import { DayNight } from "./daynight";
import type { DayNightProbe } from "./daynight";
import { SpaceMap } from "./fromspace";
import type { SpaceProbe } from "./fromspace";
import { spaceSafetyNet } from "./net";
import { spaceAgeTimer } from "./ui/spacecard";
import { Fleet, groundsOf } from "./fleet";
import { Hazards } from "./hazards";
import type { HazardsProbe } from "./hazards";
import { Infra } from "./infra";
import { MarkerGroups } from "./markergroups";
import type { InfraProbe } from "./infra";
import type { Horizon } from "./globelogic";
import { drawnProjection, horizon, nearSide, startMap } from "./map";
import type { Projection } from "./protocol";
import { startNet } from "./net";
import { Moon } from "./moon";
import type { MoonProbe } from "./moon";
import { News } from "./news";
import { Places } from "./places";
import { PlacePick } from "./placepick";
import { initMapControls } from "./mapcontrols";
import { initMenuPick } from "./menupick";
import { Races } from "./races";
import type { RacesProbe } from "./races";
import { Sky } from "./sky";
import type { SkyProbe } from "./sky";
import { Spin } from "./spin";
import type { SpinProbe } from "./spin";
import { RaceTracks } from "./tracks";
import { FavouriteTrack } from "./favouritetrack";
import type { FavouriteTrackProbe } from "./favouritetrack";
import { WatchedMap } from "./watchedmap";
import { BusyMap } from "./busymap";
import type { BusyMapProbe } from "./busymap";
import type { WatchedMapProbe } from "./watchedmap";
import type { TracksProbe } from "./tracks";
import { WindLayer } from "./wind";
import type { WindProbe } from "./wind";
import { WxMapLayer } from "./wxmaps";
import type { WxProbe } from "./wxmaps";
import { WeatherHere } from "./wxhere";
import { WorldMarks } from "./worldmarks";
import type { WorldMarksProbe } from "./worldmarks";
import type { WeatherHereProbe } from "./wxhere";
import { initUi } from "./ui/index";
import { chartProbe } from "./ui/marketchart";
import { racesNote } from "./ui/racepanel";
import { marketsProbe } from "./ui/ribbon";
import { whatsNewProbe } from "./ui/whatsnew";
import { favouritesProbe } from "./ui/favourites";
import { feedsProbe } from "./ui/feeds";
import { slotsProbe } from "./ui/slots";
import { trackingProbe } from "./ui/tracking";
import { placeBarProbe } from "./ui/placebar";
import { contextMenuProbe } from "./ui/contextmenu";

declare global {
  interface Window {
    /** For tests and the console. `ready` resolves when the first map style has loaded. */
    __maats: {
      map: MapLibreMap; fleet: Fleet; cameras: Cameras; news: News; bus: typeof bus; ready: Promise<void>;
      /**
       * Hazards and news close together ("Hazards and news close together: groups"): every marker as drawn
       * (one per group), with its markers, items, kinds and where it is; how long the last gathering took.
       */
      markerGroups: Pick<MarkerGroups, "groups" | "groupingMs" | "groupingCount">;
      /** The place on show on the map ("place:show"): `places.shown()`. */
      places: Places;
      /**
       * The ribbon: the figures held, and whether its ticker is moving right now; the
       * chart of a figure's past ({id, range, state, points}), or null while it is closed.
       */
      markets: typeof marketsProbe & { chart: typeof chartProbe };
      /**
       * The race markers (docs/ARCHITECTURE.md, "Races"): the races held, the markers drawn
       * (with state, tag and where they are), how many green rings move, and the map's note (or null).
       */
      races: Pick<RacesProbe, "races" | "spots" | "moving" | "stillGreen"> & { note: () => string | null };
      /** The outline of the chosen race's track ("Races", "Track outlines"): what was asked and found, or null. */
      tracks: TracksProbe;
      /** One favourite's track on the map ("Favourites (part 2)"). */
      favouriteTrack: FavouriteTrackProbe;
      /**
       * Watched areas on the map ("Watched areas (part 1)"): the outlines drawn (points, label, how wide), the line
       * being drawn, the outlines in the map's own style, and the drawing tool (what it draws, whether the map's
       * own drag is off).
       */
      watchedAreas: () => WatchedMapProbe;
      /**
       * The natural hazards ("Natural hazards"): those held, the symbols drawn (with where they are), which
       * show at this zoom, the warnings' outlines and where they lie among the map's layers, the storm
       * tracks drawn, the spot marked by "Show on map", and how often the symbols' atlas was painted.
       */
      hazards: HazardsProbe;
      /**
       * Ports and airports ("Ports and airports on the map"): the switches, whether the lists are here, the marks
       * drawn (with where they are and what their words say), and the airport outlines in the map's own style.
       */
      infra: InfraProbe;
      /** The Terrain look's contour lines ("Terrain"): how many tiles were made, how long they took, and where. */
      contours: () => ContourStats;
      /** The weather map drawn ("Weather maps"): its layer, tiles, the layer above it, opacity; or null. */
      wxmaps: () => WxProbe | null;
      /** The wind ("Weather maps", "Wind"): moving lines or still arrows, and what they are drawn from; or null. */
      wind: () => WindProbe | null;
      /**
       * Day and night ("Day and night"): what is drawn and where its layers lie; how dark the night side is
       * drawn at a place (0 to 1); and a clock for the tests (milliseconds since 1970, or null for the real one).
       */
      daynight: { probe: () => DayNightProbe; nightAt: (lon: number, lat: number) => number; clock: (ms: number | null) => void };
      /** The globe ("Globe"): how the map is drawn, deck.gl's viewport, and the near-side rule's figures. */
      globe: () => { projection: Projection; viewport: string | null; horizon: Horizon };
      /** Whether a point is on the side of the ball facing the viewer (always, on the flat map). */
      nearSide: (lon: number, lat: number) => boolean;
      /**
       * The globe's sky ("Sky and spin"): what is drawn (the stars in sight, the Moon and the Sun, each with the point
       * under it), and a clock for the tests (milliseconds since 1970, or null for the real one).
       */
      sky: { probe: () => SkyProbe; clock: (ms: number | null) => void };
      /**
       * The Moon ("The Moon", "Looking at the Moon"): drawn on its own canvas or not, its picture, where it is, in front
       * of the earth or not, how strong, whether it can be pointed at, and the close-up (gap, turn, side).
       */
      moon: () => MoonProbe;
      /** Spin ("Sky and spin"): whether the globe turns now (and how fast, which way) or why not, its steps and flings. */
      spin: () => SpinProbe;
      /**
       * Countries ("Countries"): what is drawn (the switch, the shapes, the country lit up and the chosen one, its
       * name, where the layers lie), and the country at a point of the map (map pixels), as the pointer finds it.
       */
      countries: { probe: () => CountriesProbe; keyAt: (x: number, y: number) => string | null };
      /** Tectonic plates ("Tectonic plates (Map library)"): the switch, the file drawn, where the layers lie. */
      plates: () => PlatesProbe;
      /** What's new ("What's new"): its mode, the versions and lines it shows, or null while it is closed. */
      whatsNew: typeof whatsNewProbe;
      /**
       * From satellites ("From satellites"): the pictures drawn (their tiles, layers, opacity), the hot spots and ash
       * areas, where the layers lie in the style, and the card's and the link's timers (null while all four are off).
       */
      space: () => SpaceProbe & { timers: { ageTimer: number | null; safetyNet: number | null } };
      /** The fire hot spots drawn now (the strongest first, at most `most`): where they are, their power, how many each stands for. */
      spaceFires: (most?: number) => { lon: number; lat: number; frp: number; hidden: number }[];
      /**
       * The weather under the pointer ("Weather under the pointer"): the switch, what the card is doing, how many
       * requests went to the engine and how many answers came from the window's memory, the last square and answer.
       */
      wxHere: () => WeatherHereProbe;
      /** World today's markers on the map ("World today from Wikipedia"): those drawn, and the one under the pointer. */
      world: () => WorldMarksProbe;
      /** Favourites ("Favourites (part 1)"): the list's last answer, the ids starred (not hidden), whether it is open. */
      favourites: typeof favouritesProbe;
      /** The slots at the top of the map ("The new look, stage R1"): where the Alert slot stands and what shows in it; the notes. */
      slots: typeof slotsProbe;
      /** The tracking strip and the card's cross (ui/tracking.ts): what they show. */
      tracking: typeof trackingProbe;
      /** The Feeds button and its pop-up ("The new look, stage R1"): its face, whether it is open, its rows in page order. */
      feeds: typeof feedsProbe;
      /** The place bar ("The new look, stage R1"): what it names, its buttons, its weather line, where it stands. */
      placeBar: typeof placeBarProbe;
      /** The right-click menu ("The new look, stage R1"): how often it opened, its title and entries, where it stands. */
      contextMenu: typeof contextMenuProbe;
      /**
       * Busy places on the map ("Busy places on the map"): whether it asks and draws, how many asks went to the
       * engine, the rings (busiest first, with their radius), whether the rings show at this zoom, the place whose
       * news is on show and the tag under the pointer.
       */
      busyMap: () => BusyMapProbe;
    };
  }
}

initUi();

const { map, ready, stateTried } = startMap();
// The weather maps' colours: a layer of the map's own style, under its names and borders.
const wxmaps = new WxMapLayer(map);
// Day and night: the night side and the city lights, layers of the map's style too, under the weather colours.
const daynight = new DayNight(map);
// From satellites: the live clouds, the aurora and the radio fade, layers of the map's style too, above the night side
// and under the weather colours (made after DayNight, so that its style addition lies above the night side's).
const space = new SpaceMap(map, bus);
// The globe's sky: the stars, the Moon and the Sun, on a canvas of its own under the map's. And Spin, which turns the
// globe after a fling (but not while the camera follows a ship or plane: asked only at a fling, the fleet made by then).
const sky = new Sky(map);
const spin = new Spin(map, () => fleet.following);
const fleet = new Fleet(map);
// The Moon in true depth, on a canvas of its own just after the fleet's overlay (over the ships, under the panels), and
// its close-up. The sky keeps its clock and draws the flat Moon only where WebGL2 cannot.
const moon = new Moon(map, fleet, sky);
// The countries ("Countries"): their outlines in the map's own style; the chosen one's name lowest of all in the
// fleet's overlay; and the pointer, only where nothing else of the overlay is under it (fleet.ts, the ground).
const countries = new Countries(map);
fleet.addUnderlay(countries.underlay);
// The weather under the pointer ("Weather under the pointer") is told of the pointer where the countries are: only
// over bare map, so that every marker, the Moon, a panel and space beside the ball keep its card away.
const weatherHere = new WeatherHere(map);
// A plain click on bare map names the place ("The new look, stage R1"): the third ground, told of a click where the
// countries' click does not take it (Country outlines off).
const placePick = new PlacePick(map, countries);
fleet.setGround(groundsOf(countries.ground, weatherHere.ground, placePick.ground));
// The map's own buttons and its scale, at the bottom right.
initMapControls(map, fleet);
// The right-click menu ("The new look, stage R1"): what a right-click, the Menu key or Shift+F10 on the map picks,
// exactly as a left click would; ui/contextmenu.ts shows the menu.
initMenuPick(map, fleet, countries);
// The tectonic plates ("Tectonic plates (Map library)"): in the map's own style too, under its names.
const plates = new Plates(map);
// The race markers, the natural hazards, the news circles and the cameras are
// drawn in the fleet's overlay, underneath it: the race markers lowest, then
// the hazards, then the circles, so that a news circle, a camera, a ship or a
// plane wins the pointer. (The warnings' outlines are in the map's own style.)
// ("Show on map" lets go of what the camera follows: the news is lent the fleet.)
// The wind's moving lines lie lowest but for the chosen country's name, under everything else of the overlay;
// then the outline of a chosen race's track, under the race markers.
const wind = new WindLayer(map);
fleet.addUnderlay(wind);
// From satellites' fire hot spots and ash labels: above the wind's lines, under everything else of the overlay.
fleet.addUnderlay(space);
const tracks = new RaceTracks(map, fleet);
fleet.addUnderlay(tracks);
const races = new Races(map);
fleet.addUnderlay(races);
// Hazards, news circles and sinking markers too close together to be told apart are one group marker
// ("Hazards and news close together: groups"): drawn above the news, under the cameras, ships and planes.
const markerGroups = new MarkerGroups(map);
const hazards = new Hazards(map, fleet, markerGroups);
fleet.addUnderlay(hazards);
// Ports and airports: above the hazards, under the news circles and the cameras (their outlines are in the map's style).
const infra = new Infra(map, fleet);
fleet.addUnderlay(infra);
// World today's markers (worldmarks.ts) lie under the news circles.
const world = new WorldMarks(map, fleet);
fleet.addUnderlay(world);
// Busy places on the map ("Busy places on the map"): soft rings at the ten busiest places, above World today's
// markers and under the news circles (their count tags lose the pointer to everything drawn above them).
const busyMap = new BusyMap(map);
fleet.addUnderlay(busyMap);
const news = new News(map, fleet, markerGroups);
fleet.addUnderlay(news);
fleet.addUnderlay(markerGroups);
const cameras = new Cameras(map);
fleet.addUnderlay(cameras);
// One favourite's track ("Favourites (part 2)"): above the news circles and the cameras, under the place on show.
const favouriteTrack = new FavouriteTrack(map, fleet);
fleet.addUnderlay(favouriteTrack);
// The watched areas ("Watched areas (part 1)"): their names above the track (their outlines are in the map's style),
// under the place on show; and the tool that draws them.
const watchedMap = new WatchedMap(map, fleet);
fleet.addUnderlay(watchedMap);
// The place on show ("place:show") lies above everything; nothing in it can be pointed at.
const places = new Places(map, fleet);
fleet.addUnderlay(places);
void startNet(fleet).then(stateTried);

window.__maats = {
  map, fleet, cameras, news, places, bus, ready, markets: { ...marketsProbe, chart: chartProbe },
  markerGroups: {
    groups: () => markerGroups.groups(), groupingMs: () => markerGroups.groupingMs(), groupingCount: () => markerGroups.groupingCount(),
  },
  tracks: { shown: () => tracks.shown() },
  favouriteTrack: { shown: () => favouriteTrack.shown() },
  watchedAreas: () => watchedMap.probe(),
  hazards: hazards.probe(),
  infra: infra.probe(),
  contours: contourStats,
  wxmaps: () => wxmaps.probe(),
  wind: () => wind.probe(),
  daynight: {
    probe: () => daynight.probe(), nightAt: (lon, lat) => daynight.nightAt(lon, lat), clock: (ms) => daynight.setClock(ms),
  },
  globe: () => ({ projection: drawnProjection(map), viewport: fleet.viewportKind(), horizon: horizon(map) }),
  nearSide: (lon, lat) => nearSide(map)(lon, lat),
  sky: { probe: () => sky.probe(), clock: (ms) => sky.setClock(ms) },
  moon: () => moon.probe(),
  spin: () => spin.probe(),
  countries: { probe: () => countries.probe(), keyAt: (x, y) => countries.keyAt(x, y) },
  plates: () => plates.probe(),
  whatsNew: whatsNewProbe,
  space: () => ({ ...space.probe(), timers: { ageTimer: spaceAgeTimer(), safetyNet: spaceSafetyNet() } }),
  spaceFires: (most) => space.fireSpots(most),
  wxHere: () => weatherHere.probe(),
  world: () => world.probe(),
  favourites: favouritesProbe,
  slots: slotsProbe,
  tracking: trackingProbe,
  feeds: feedsProbe,
  placeBar: placeBarProbe,
  contextMenu: contextMenuProbe,
  busyMap: () => busyMap.probe(),
  races: {
    races: () => races.races(), spots: () => races.spots(), moving: () => races.moving(),
    stillGreen: () => races.stillGreen(), note: racesNote,
  },
};
