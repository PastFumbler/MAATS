// The only way the window's modules talk to each other.
// See docs/ARCHITECTURE.md, "The window's internal contract". Do not change
// the event names or payloads without changing that table too.

import type { BusyHover, OpenablePlace } from "./busymaplogic";
import type { CameraGroupView } from "./camgrouplogic";
import type { CountriesState } from "./countrylogic";
import type { CountryCredit, CreditGroupName, PhotoShown } from "./creditlogic";
import type { TrackShow } from "./favouritetriplogic";
import type { HazardFilter } from "./hazardfilterlogic";
import type { MarkerGroupView } from "./markergrouplogic";
import type { MenuTarget } from "./menulogic";
import type { NewsArea } from "./newslogic";
import type { PlaceShow } from "./placelogic";
import type {
  AdvisoriesBrief, AltitudeBand, CameraKind, CameraMode, HazardsBrief, InfraView, Item, Layers, MapJob, MarketsBrief, NewsBrief, NewsKind, NewsSymbol, NewsTag,
  PlaneFilter, PlaneKind, Projection, RacesBrief, RaceTrack, ServerPack, Settings, ShipFilter, StandingsBrief, State, StormName,
  UpdateState, Weather,
} from "./protocol";
import type { SpinState } from "./spinlogic";
import type { TrackLineState } from "./tracklogic";
import type { Box, DrawKind, DrawResult, MapArea, WireShape } from "./watchedareaslogic";
import type { WhatsNewMode } from "./whatsnewlogic";
import type { WorldMark } from "./worldlogic";
import type { WxMaps } from "./wxlogic";
import type { FirePoint, SpaceAnswer } from "./fromspacelogic";

export interface Events {
  /** Answer of /api/state, and every later status message merged into it. */
  "state": State;
  /**
   * Whether a newer version is published, already checked (cleanUpdate): from the
   * state, then from every "update" message (docs/ARCHITECTURE.md, "Knowing about updates").
   */
  "update": UpdateState;
  /** The user toggled a layer. */
  "layers:set": Partial<Layers>;
  /** The user chose a map style. */
  "style:set": Settings["map_style"];
  /** The user switched between the flat map and the globe (docs/ARCHITECTURE.md, "Globe"); map.ts draws it, net.ts saves it. */
  "projection:set": Projection;
  /**
   * The user switched Day and night on or off (docs/ARCHITECTURE.md, "Day and night"); daynight.ts draws it,
   * net.ts saves it (the setting `daynight`).
   */
  "daynight:set": boolean;
  /**
   * What Day and night draws now (daynight.ts), whenever it changes: whether it is on, the moment the
   * night side is drawn for (milliseconds since 1970), whether that is now or the weather card's chosen
   * time, and whether there are city lights ("none": no place lists on this PC; "loading": on their way).
   */
  "daynight:shown": { on: boolean; ms: number; follows: "now" | "weather"; lights: "on" | "none" | "loading" | "failed" };
  /**
   * What Spin does now (spin.ts; docs/ARCHITECTURE.md, "Sky and spin"), whenever it changes: "flung" (slowing
   * down after a fling), "turning" (at the slow speed), "hidden" (paused), "held" (paused under the pointer),
   * "still", or why a fling cannot start it ("reduced-motion", "slow", "flat"). net.ts sends the view at its usual
   * pace again when it stops.
   */
  "spin:shown": { state: SpinState };
  /**
   * Pointer over the Moon or the Sun drawn beside the globe, or a click on it (which of the two; x, y in page
   * pixels; the point on the earth where it is overhead and its true distance in km), or null when it leaves
   * (sky.ts; "Sky and spin"). `closer`: a click opens the Moon's close-up ("Looking at the Moon"; left out: no).
   */
  "sky:hover": { body: "moon" | "sun"; x: number; y: number; lat: number; lon: number; km: number; closer?: boolean } | null;
  /**
   * The Moon's close-up opened or closed (moon.ts; docs/ARCHITECTURE.md, "Looking at the Moon"): Spin stops when it
   * opens.
   */
  "moon:inspect": { on: boolean };
  /**
   * The look the map draws now (map.ts), every time it builds its style: `wanted` is
   * the look chosen; `fellBack` is true when the chosen look needs a map that is not
   * installed (Terrain without a terrain pack) and Operations is drawn instead.
   */
  /** `heights`: what the look draws from the Map library (the Terrain pack's land, the sea floor). */
  /**
   * `served`: the maps of the user's own MAATS server drawn now (docs/ARCHITECTURE.md, "Maps from your server"), for
   * their credits; empty (or left out) when everything comes from this PC.
   */
  "map:look": {
    style: Settings["map_style"]; wanted: Settings["map_style"]; fellBack: boolean;
    heights?: { terrain: boolean; seabed: boolean };
    served?: ServerPack[];
  };
  /**
   * A short line about the map for the toolbar (#style-said), said once by whoever
   * sends it: the terrain map looks damaged (map.ts), or contour lines cannot be
   * drawn (contours.ts).
   */
  "map:note": { words: string };
  /**
   * About once a second, and at once after a change of the ship or plane
   * filter or of what is tracked. `ships`, `shipsInView`, `planes` and
   * `planesInView` count only what passes its filter; `shipsHeld` and
   * `planesHeld` everything held. `hiddenTracked`: the tracked ship or plane,
   * while its filter would hide it (it is shown while tracked), else null.
   */
  "fleet:counts": {
    ships: number; planes: number; shipsInView: number; planesInView: number;
    shipsHeld: number; hiddenTracked: string | null;
    /** Optional only for older senders: read as `planes`. */
    planesHeld?: number;
  };
  /**
   * The ship filter in force from now on, already checked (docs/ARCHITECTURE.md,
   * "Ship filters"). Sent once at the start from the settings, then on every
   * change in the panel. The map side judges the whole fleet once.
   */
  "ship-filter:set": ShipFilter;
  /**
   * The filter panel opened or closed (either side: ships or planes), or
   * changed side: the map side counts the values of ships and planes only
   * while it is open. `side` is the side in front (left out: ships).
   */
  "ship-filter:panel": { open: boolean; side?: "ships" | "planes" };
  /**
   * The plane filter in force from now on, already checked (docs/ARCHITECTURE.md,
   * "Plane filters"). Sent once at the start from the settings, then on every
   * change in the panel. The map side judges every plane once.
   */
  "plane-filter:set": PlaneFilter;
  /**
   * Planes held per value of each choice (null: not known), every plane held
   * counted, whatever the filter says; sent as "ship-filter:counts" is.
   */
  "plane-filter:counts": {
    held: number; shown: number;
    airline: [string | null, number][]; type: [string | null, number][];
    country: [string | null, number][]; kind: [PlaneKind | null, number][];
    altitude: [AltitudeBand | null, number][];
  };
  /**
   * Ships held per value of each choice (null: not known), every ship held
   * counted, whatever the filter says. While the panel is open: when it opens,
   * then at most once a second, only when something changed.
   */
  "ship-filter:counts": {
    held: number; shown: number;
    flag: [string | null, number][]; type: [number, number][];
    ais_class: ["A" | "B" | null, number][]; registry: [string | null, number][];
  };
  /** Pointer over an object (x, y in page pixels), or null when it leaves. */
  "fleet:hover": { id: string; x: number; y: number; item: Item } | null;
  /** An object was clicked (follow it, open details), or null to let go. */
  "fleet:select": { id: string } | null;
  /**
   * The camera has let go of the selected object, which is in the picture: the
   * button "Center" on the tracking strip shows, its tip "Center on <name>"
   * (name from its last report, or null); null
   * while it is followed, flown back to, or nothing is selected. See
   * docs/ARCHITECTURE.md, "Tracking and looking around".
   */
  "fleet:camera": { id: string; name: string | null } | null;
  /**
   * The ship or plane tracked, by the name its card shows (ui/details.ts writes it whenever the card's heading
   * is written), or null once nothing is tracked. The tracking strip names it, and Stop's note says it
   * (ui/tracking.ts; docs/ARCHITECTURE.md, "The new look, stage R1").
   */
  "tracking:named": { id: string; name: string; kind: "ship" | "plane" } | null;
  /** Centre the map on that object again and follow it (the button, T or Esc). Only the map side acts on it. */
  "fleet:center": { id: string };
  /** One object arrived in the picture or left it (not sent while a whole layer fills or empties). */
  "fleet:news": { id: string; kind: 0 | 1; name: string | null; what: "appeared" | "left"; at: number };
  /** The map view settled. bbox is [west, south, east, north]. */
  "view": { bbox: [number, number, number, number]; zoom: number; center: [number, number] };
  /** The websocket to the engine is connected or not. */
  "net:link": { up: boolean };
  /** The user changed settings (camera sources on or off); net saves them. */
  "settings:set": Partial<Settings>;
  /** The Settings panel opened or closed (ui/settings.ts): its dim comes between the pointer and the map (spin.ts). */
  "settings:shown": { open: boolean };
  /** The camera markers changed: how many are in view, whether the engine held some back, whose they are. */
  "cameras:shown": { count: number; more: boolean; sources: string[] };
  /**
   * Pointer over a camera marker (x, y in page pixels; name null until it is
   * known; count: how many cameras share the marker's spot), or null.
   */
  "camera:hover": {
    id: string; x: number; y: number; kind: CameraKind; mode: CameraMode; name: string | null; count: number;
  } | null;
  /** A camera was chosen (show it in the details panel; the map does not follow it), or null to close it. */
  "camera:select": { id: string } | null;
  /**
   * The engine said the native window was minimised (`at`: performance.now() when it was heard): a live
   * stream playing in the camera panel stops (docs/ARCHITECTURE.md, "A live stream in the panel").
   */
  "window:minimised": { at: number };
  /**
   * The camera groups in view while the map rests, for their keyboard stops;
   * an empty list the moment it moves (docs/ARCHITECTURE.md, "Cameras close together: groups").
   */
  "camera:groups": { groups: CameraGroupView[] };
  /**
   * Open the ring menu of that group (the pointer came onto its marker, it was
   * clicked or tapped, or Enter was pressed on its keyboard stop), or null to close it now.
   */
  "camera:group": (CameraGroupView & { via: "hover" | "click" | "key" }) | null;
  /**
   * The groups of hazards, news circles and sinking markers in view while the map rests, for their keyboard
   * stops; an empty list the moment it moves (the small jumps of the camera following a ship, or of Spin, leave
   * them: "view" then moves them) (docs/ARCHITECTURE.md, "Hazards and news close together: groups").
   */
  "marker:groups": { groups: MarkerGroupView[] };
  /** Open the ring menu of that group of hazards and news (as "camera:group"), or null to close it now. */
  "marker:group": (MarkerGroupView & { via: "hover" | "click" | "key" }) | null;
  /**
   * The pointer came onto the marker of a group of cameras ("camera") or of hazards and news ("marker"), or left it
   * (key null): no card, but Spin holds the globe still meanwhile (spin.ts; docs/ARCHITECTURE.md, "Sky and spin").
   * Each kind says only of its own groups, so one kind's "left" never takes back the other's "onto".
   */
  "group:hover": { kind: "camera" | "marker"; key: string | null };
  /** The weather of the area in view, or null when the weather layer is off. */
  "weather": Weather | null;
  /** The body of the latest "news" message; total 0 and no pins while the news layer is off. */
  "news": NewsBrief;
  /** Pointer over a news circle (x, y in page pixels; count: how many items share the spot), or null. */
  "news:hover": {
    id: string; x: number; y: number; title: string; severity: number; kind: NewsKind; count: number;
    /** A sinking marker, not a news circle; `place` then says how its position was found. */
    sinking: boolean; place?: string;
    /** What it is about, and a storm's name ("News symbols"); "sinking" for a sinking marker. */
    symbol: NewsSymbol; storm: StormName | null;
  } | null;
  /**
   * Show that item in the News tab (chosen on the map, in the list, or on the
   * alert banner), or null to close the item view. It never touches what is
   * tracked or the camera on show.
   */
  "news:select": { id: string; from: "map" | "list" | "alert"; mates?: string[] } | null;
  /**
   * The news topics unticked now (docs/ARCHITECTURE.md, "News on the map"): sent once
   * at the start from the settings and on every tick (ui/newstopics.ts). The list,
   * the map and the Settings panel follow it.
   */
  "news:topics": { off: NewsTag[] };
  /** "Show on map" was pressed for that item: the map side flies there and marks its spot. */
  "news:locate": { id: string; lat: number; lon: number };
  /** That item's view was closed: it is read, at that severity (its circle stops pulsing at once). */
  "news:read": { id: string; severity: number };
  /**
   * The answer of "Look for news in this area", checked (ui/areanews.ts sends
   * it): the News list shows its items and the map its circles instead of the
   * usual ones, until null (the way back, the news side closed, the layer off).
   * See docs/ARCHITECTURE.md, "News for an area". The News tab's "Busiest places"
   * (ui/busiest.ts) sends one place's news the same way, with its `place`
   * ("Busiest places in the news").
   */
  "news:area": NewsArea | null;
  /**
   * World today from Wikipedia ("World today from Wikipedia"): the markers of the day on show, sent by the News
   * tab's group (ui/worldtoday.ts) whenever they change; none while the group is not on show or "On the map" is
   * off. The map (worldmarks.ts) draws them.
   */
  "world:marks": { marks: WorldMark[] };
  /** Pointer over a World today marker (x, y in page pixels), or null: the hover card shows its first words. */
  "world:hover": { id: string; x: number; y: number; tip: string; name: string } | null;
  /**
   * A World today marker was clicked: the row of its first event (`id`) scrolls into view and takes the keyboard,
   * and the rows of every event at that place (`ids`) are outlined for a moment.
   */
  "world:focus": { id: string; ids: string[] };
  /** A World today event's words were clicked: the map eases to its marker when it lies out of sight (worldmarks.ts). */
  "world:show": { lat: number; lon: number };
  /** Alerts not yet seen in the News tab, for the tab and the handle (ui/alerts.ts). */
  "news:alerts": { unseen: number; severity: 0 | 2 | 3; sinking: boolean };
  /** Take the map to this object and track it (from the search box or a sinking item). Only the map side acts on it. */
  "search:go": { id: string; kind: 0 | 1; lat: number; lon: number };
  /** The object of a "search:go" was not in the picture within 3 seconds. */
  "search:missed": { id: string };
  /** The body of the latest "markets" message, already checked; rev 0 and no figures while the layer is off. */
  "markets": MarketsBrief;
  /** The figure whose card is pinned open on the ribbon, or null when it is put away. It touches nothing else. */
  "market:select": { id: string } | null;
  /**
   * Open the chart of that figure's past, or null to close it (ui/marketchart.ts obeys; the
   * ribbon marks the card's Chart button). It touches nothing else.
   */
  "market:chart": { id: string } | null;
  /**
   * The body of the latest "races" message, already checked (cleanRaces); rev 0,
   * no races and no `next` while the layer is off (docs/ARCHITECTURE.md, "Races").
   */
  "races": RacesBrief;
  /**
   * The body of the latest "standings" message, already checked (cleanStandings): every live table
   * and result the engine holds; rev 0 and none while the layer is off (docs/ARCHITECTURE.md,
   * "Live race standings"). The race form shows the tables of its races.
   */
  "races:standings": StandingsBrief;
  /** Pointer over a race marker (x, y in page pixels; ids: its races, the one shown first), or null. */
  "race:hover": { key: string; ids: string[]; x: number; y: number } | null;
  /**
   * A race marker was chosen: show its races in the details panel, or null to
   * close the race form. Nothing is tracked; the map moves only to show the
   * track's outline when one is found (tracks.ts lets the camera go for that).
   */
  "race:select": { ids: string[] } | null;
  /**
   * The track of the race form's races, as asked of the engine (tracks.ts):
   * "loading" until it answers, then what it found, with the form's line
   * (`words`); null when it is put away. See docs/ARCHITECTURE.md, "Races", "Track outlines".
   */
  "race:track": { id: string; state: TrackLineState; words: string; source: RaceTrack["source"] } | null;
  /**
   * The body of the latest "hazards" message, already checked (cleanHazards, cleanHazardAlerts);
   * rev 0, no hazards and no alerts while the layer is off (docs/ARCHITECTURE.md, "Natural hazards").
   */
  "hazards": HazardsBrief;
  /** Pointer over a hazard's symbol (x, y in page pixels), or null. */
  "hazard:hover": { id: string; x: number; y: number } | null;
  /**
   * A hazard was chosen (on the map, or on the alert banner): show its card in the
   * details panel, or null to close the card. Nothing is tracked; chosen on the
   * banner, the map eases to it.
   */
  "hazard:select": { id: string; from: "map" | "alert" | "list" } | null;
  /**
   * The Outbreaks list (ui/outbreakpanel.ts; docs/ARCHITECTURE.md, "Disease outbreaks") opens in the details panel,
   * `id` the notice to bring into view (or null), or it closes (null). "hazard:select" may also name a NOTICE id
   * ("from": "list"): the card of a notice that is in the list only.
   */
  "outbreaks:open": { id: string | null } | null;
  /** The card's "Show on map": the map flies to the hazard and marks it for six seconds. */
  "hazard:locate": { id: string };
  /**
   * The government travel advice held, already checked (cleanAdvisories): every row and the alerts; rev 0 and
   * nothing while the layer is off (docs/ARCHITECTURE.md, "Travel advice"). The panel, the banner and the strip listen.
   */
  "advisories": AdvisoriesBrief;
  /** Show that country's row in the Travel advice panel (chosen on the alert banner): unfolded, scrolled to, lit. */
  "advisory:select": { key: string };
  /**
   * The hazard filter in force from now on (docs/ARCHITECTURE.md, "Hazard filters"), already checked: sent once at
   * the start from the settings and on every change (by ui/hazardfilters.ts, which owns it and saves it). The map,
   * the alert banner, the Hazards switch and the Settings panel listen.
   */
  "hazard-filter:set": HazardFilter;
  /**
   * A port or an airport was chosen on the map (docs/ARCHITECTURE.md, "Ports and airports on the map"):
   * show its card in the details panel, or null to close it. Nothing is tracked.
   */
  "infra:select": { id: string; kind: "port" | "airport"; name: string } | null;
  /** Pointer over a port's or airport's mark (x, y in page pixels), or null. */
  "infra:hover": { id: string; kind: "port" | "airport"; name: string; code: string | null; x: number; y: number } | null;
  /**
   * What the Ports and Airports switches say: how many marks are drawn in view of each, and whether the
   * place lists are on this PC ("none": not downloaded). Sent when it changes.
   */
  "infra:shown": { ports: number; airports: number; lists: InfraView["lists"] | null };
  /**
   * A country was chosen on the map (docs/ARCHITECTURE.md, "Countries"): a click on it while the Countries
   * switch is on, or null when it is let go (Esc, the switch off, or a ship, plane, camera, race, hazard, port or
   * airport chosen: one thing at a time). `cc` is null for a place with no two-letter code of its own. The map
   * marks it, a screen reader hears it (ui/settings.ts, #country-heard) and its card opens in the details
   * panel (ui/countrypanel.ts).
   */
  "country:select": { key: string; cc: string | null; name: string } | null;
  /**
   * What the open country's card credits (ui/countrypanel.ts), for the credits panel: the Wikipedia article its
   * words are from (the title, null while none is shown) and whether a flag is drawn. Null when no card is open.
   */
  "country:credit": CountryCredit | null;
  /**
   * What the Countries switch draws now (countries.ts), whenever it changes: "off", "loading", where the shapes
   * came from ("full", "fake"), why there are none ("none", "missing", "broken"), or "failed"; and how many.
   */
  "countries:shown": { state: CountriesState; count: number };
  /**
   * What the map colours of the travel advice draw now (countries.ts; docs/ARCHITECTURE.md, "On the map and the
   * country card"), whenever one of the three changes: whether they are drawn, and how many countries with an
   * outline are coloured and striped, and in which colour set (by look; the legend's swatches follow it). The
   * Settings line, the Travel advice panel's switch and the legend read it.
   */
  "countries:tint": { drawn: boolean; coloured: number; striped: number; set: "dark" | "light" };
  /** The Tectonic plates switch, and whether their map is installed (plates.ts; "Tectonic plates (Map library)"). */
  "plates:shown": { on: boolean; installed: boolean };
  /** The credits panel was asked to open (scrolled to that group when one is named) or to close. */
  "credits:open": { open: boolean; group?: CreditGroupName };
  /** The photo now on show in the details panel, or null when there is none. */
  "photo:shown": PhotoShown | null;
  /**
   * Show a place on the map (fly, ping, label, and the dashed line from `from`,
   * the ship it belongs to), or null to put it away; with a `from` that is still
   * the selected object, the map then goes back to it. One shared action: later
   * rounds send it for place search, port cards, favourites and the briefing.
   * Sent by the interface (details, shortcuts) and by the map side (places.ts).
   */
  "place:show": PlaceShow | null;
  /**
   * A plain click on bare map named a place (placepick.ts, the map side): where, the country there (null on the
   * sea, or when the place lists are not on this PC), and whether the lists are here (`lists`; without them the
   * place bar shows only the position and "Weather here"). Null: the place bar was put away (its cross, Esc, the
   * next click on bare map). The place bar shows it (ui/placebar.ts) and places.ts rings the point
   * (docs/ARCHITECTURE.md, "The new look, stage R1").
   */
  "place:picked": { lat: number; lon: number; country: { key: string; cc: string | null; name: string } | null; lists: boolean } | null;
  /**
   * The map is turned or tilted (its bearing or pitch is not 0), told at the start and whenever a turn or a tilt
   * ends (mapcontrols.ts): "North up" is greyed while it is false.
   */
  "map:turned": boolean;
  /**
   * The map side asks for the right-click menu (menupick.ts; docs/ARCHITECTURE.md, "The new look, stage R1"): a
   * right-click, the Menu key or Shift+F10 on the map. `x`, `y`: where it opens on the page (CSS pixels from the
   * window's top left); `at`: the point (a ship's or plane's own place; null where there is none); `what`: what a
   * left click there would pick (menulogic.ts); `country` and `lists`: the country at the point, as
   * "place:picked" says it; `byKeyboard`: made by a key (the keyboard goes into the menu); `token`: names this
   * pick for "menu:run". Data only: what a left click would do stays on the map side. Null: the menu closed
   * (ui/contextmenu.ts), or a hand move of the map closes it.
   */
  "menu:open": {
    x: number; y: number; at: { lat: number; lon: number } | null; what: MenuTarget; token: number;
    country: { key: string; cc: string | null; name: string } | null; lists: boolean; byKeyboard: boolean;
  } | null;
  /**
   * The menu's "Open its card" (ui/commands.ts): the map side does what a left click on the thing picked would
   * (menupick.ts keeps it under the token of its "menu:open"; any newer "menu:open" forgets it).
   */
  "menu:run": { token: number; command: "open" };
  /** The weather maps (net): the latest WXMAPS, checked; the empty one while both switches are off. */
  "wxmaps": WxMaps;
  /** The step the weather maps should show, in hours after "now" (ui: the card's slider); net posts it. */
  "wxmaps:time": { ahead: number };
  /**
   * From satellites (net): the four layers' parts, checked (cleanSpace); NO_SPACE (rev 0) once all four are off
   * (docs/ARCHITECTURE.md, "From satellites"). The map (fromspace.ts) and the card (ui/spacecard.ts) listen.
   */
  "space": SpaceAnswer;
  /**
   * A fire hot spot or an ash warning was chosen on the map, or null: the details panel shows it (ui/spacepanel.ts).
   * A hot spot ("f:<data version>:<index>") carries its facts, as they were when it was clicked; an ash warning
   * ("a:...") is read from the latest "space" answer (its card closes when the warning is gone).
   */
  "space:select": { id: string; fire?: FirePoint } | null;
  /** The pointer is over a fire hot spot or an ash warning's label or mark (x, y in page pixels), or null. */
  "space:hover": { id: string; x: number; y: number; fire?: FirePoint } | null;
  /**
   * The engine's map download as the page last heard of it (already checked by
   * cleanMapJob), or null when it has none: sent by the Map library (ui/maplibrary.ts)
   * whenever it asks, and by the toolbar's Maps button (ui/mapsbutton.ts), which
   * marks a running download.
   */
  "maps:job": MapJob | null;
  /**
   * Open the first-open tour at its first step (Settings, About, "Show the tour again"):
   * the keyboard goes to its Next button when `byKeyboard`. See docs/ARCHITECTURE.md, "The first-open tour".
   */
  "tour:open": { byKeyboard: boolean };
  /**
   * Open What's new (docs/ARCHITECTURE.md, "What's new"): "all" from Settings, About; "since" from the top strip's
   * "Updated to"; "coming" from the update offer (what the offered version brings). The keyboard goes into its list
   * when `byKeyboard`; `from` is the button pressed (the keyboard goes back to it, or to Settings' button when it was
   * in Settings). ui/whatsnew.ts opens it.
   */
  "whatsnew:open": { mode: WhatsNewMode; byKeyboard: boolean; from: HTMLElement | null };
  /** What's new closed (ui/whatsnew.ts): after "since", the top strip's "Updated to" note goes too. */
  "whatsnew:closed": { mode: WhatsNewMode };
  /** Update pressed in What's new, for that version (ui/update.ts starts it as its own Update button does). */
  "update:install": { version: string };
  /**
   * Which ships and planes are starred and not hidden (net, from the engine's "favourites" message, checked):
   * the hover card's star and the details panel's (docs/ARCHITECTURE.md, "Favourites (part 1)").
   */
  "favourites": { rev: number; starred: string[] };
  /** The Favourites list opened or closed (ui/favourites.ts): the ship filter, which shares its spot, closes. */
  "favourites:panel": { open: boolean; via?: "key" | "click" };
  /**
   * One favourite's track to draw on the map (ui/favouritetrips.ts; favouritetrack.ts draws it), or null: none
   * ("Favourites (part 2)"). `fit`: the map flies to show it whole.
   */
  "favourites:track": { show: TrackShow; fit: boolean } | null;
  /**
   * Watched areas ("Watched areas (part 1)"): ui/watchedareas.ts asks watchedmap.ts to start drawing an area, as a
   * box or freehand; null stops a drawing (Cancel, or the block put away).
   */
  "areas:draw": { kind: DrawKind } | null;
  /** How a drawing ended (watchedmap.ts to ui/watchedareas.ts): the shape drawn, or why there is none. */
  "areas:drawn": DrawResult;
  /**
   * The watched areas to draw on the map (ui/watchedareas.ts to watchedmap.ts): their outlines and names; null
   * while the News layer or "Show my areas on the map" is off.
   */
  "areas:map": { areas: MapArea[] } | null;
  /** "Show on map" of a watched area (ui/watchedareas.ts): the map fits that box (watchedmap.ts). */
  "areas:fit": { id: string; bbox: Box };
  /**
   * A busiest place's Watch button (ui/busiest.ts; "Busy places on the map"): Watched areas (ui/watchedareas.ts) goes
   * straight to its naming step with this name and box, and says `hint` of the box.
   */
  "areas:offer": { name: string; shape: WireShape; hint: string };
  /**
   * Pointer over a busy place's count tag on the map (busymap.ts; x, y in page pixels), or null: the hover card shows
   * its name and `words` (its count and how serious its most serious story is; never a headline).
   */
  "busy:hover": BusyHover | null;
  /** A busy place's count tag was clicked (busymap.ts): the News tab shows that place's news (ui/newspanel.ts). */
  "busy:open": { place: OpenablePlace };
  /** The busiest view found a place's count gone or out of date (ui/busiest.ts): the map's rings ask again. */
  "busy:stale": { key: string };
}

type Handler<K extends keyof Events> = (payload: Events[K]) => void;

const handlers: { [K in keyof Events]?: Handler<K>[] } = {};
const last: Partial<Events> = {};

export const bus = {
  on<K extends keyof Events>(event: K, handler: Handler<K>): () => void {
    (handlers[event] ??= [] as Handler<K>[] as never).push(handler as never);
    return () => {
      const list = handlers[event] as Handler<K>[] | undefined;
      if (list) list.splice(list.indexOf(handler), 1);
    };
  },
  emit<K extends keyof Events>(event: K, payload: Events[K]): void {
    last[event] = payload;
    for (const handler of [...((handlers[event] as Handler<K>[] | undefined) ?? [])]) {
      try {
        handler(payload);
      } catch (error) {
        console.error(`handler for "${event}" failed`, error);
      }
    }
  },
  /** The most recent payload of an event, if it has been sent at all. */
  latest<K extends keyof Events>(event: K): Events[K] | undefined {
    return last[event] as Events[K] | undefined;
  },
};
