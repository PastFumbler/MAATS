// The card that appears beside the pointer while it is over a ship, a plane, a camera, a news circle,
// a race marker, a natural hazard's symbol, a port or an airport, a fire hot spot or a volcanic ash warning's
// label, a World today marker, or the Moon or the Sun beside the globe.

import { bus, type Events } from "../bus";
import { KIND_WORDS, MODE_WORDS, playsLive, sourceOfCamera } from "../camlogic";
import { hazardSignSvg } from "../hazardglyphs";
import { outbreakTone } from "../outbreaklogic";
import { hoverWords } from "../hazardlogic";
import { NEWS_KIND_WORDS, SEVERITY_WORDS } from "../newslogic";
import { pinSignSvg, symbolPrefix } from "../newsglyphs";
import { hoverShapeRow } from "../planeshapelogic";
import { engineNow } from "../clock";
import { ashHeightWords, ashTitle, fireMoreWords, fireRows, utcClock } from "../fromspacelogic";
import { I, KIND_PLANE, type HazardKind, type Item, type NewsSymbol, type Race } from "../protocol";
import { tagOf, whenWords, whereWords } from "../raceslogic";
import { MOON_CLOSER, MOON_FOOT, moonWords, SUN_FOOT, sunDistanceWords, sunWords } from "../skylogic";
import { ago, className, count, course, kindIcon, kindName, NO_VALUE, secondsSince, speed } from "./format";
import { byId, el, fillPairs, icon } from "./kit";
import { clearOfPlayer } from "./playerguard";

const GAP = 16;     // between the pointer and the card
const MARGIN = 8;   // between the card and the edge of the window

function rows(item: Item): [string, string][] {
  const isPlane = item[I.kind] === KIND_PLANE;
  const altitude = item[I.alt];
  const length = item[I.size];
  return [
    // What the plane is drawn as on the map, in words (docs/ARCHITECTURE.md, "Plane shapes");
    // left out, as in the details panel, when the engine is older than the shapes (16 positions).
    ...hoverShapeRow(isPlane, item),
    ["Speed", speed(item[I.speed])],
    ["Course", course(item[I.course])],
    isPlane
      ? ["Altitude", altitude === null ? NO_VALUE : `${count(Math.round(altitude))} ft`]
      : ["Length", length === null ? NO_VALUE : `${count(Math.round(length))} m`],
    ["Last report", ago(secondsSince(item[I.ts]))],
  ];
}

/**
 * Puts a card shown beside the pointer (page pixels): below and to the right of
 * it; flipped to the other side where it would leave the window. Flipping
 * (rather than sliding) is what keeps the card from ever lying under the
 * pointer. While a live stream plays, the card never lies on its player: it is
 * flipped once more, and where no side keeps it off the player it is hidden
 * (playerguard.ts) and false is answered. The card must be shown already, so
 * that its size can be measured. Also the weather under the pointer's card (wxhere.ts), which passes the map's
 * own box as `box` so as to stay off the toolbars and strips around it (the window's edges otherwise). Kept
 * inside the box only where that does not bring it under the pointer: there the window's edge alone holds.
 */
export function placeBeside(
  card: HTMLElement, x: number, y: number,
  box: { left: number; top: number; right: number; bottom: number } =
  { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight },
): boolean {
  const width = card.offsetWidth;
  const height = card.offsetHeight;
  const right = x + GAP, leftSide = x - GAP - width, below = y + GAP, above = y - GAP - height;
  const fitsRight = right + width <= box.right - MARGIN;
  const fitsBelow = below + height <= box.bottom - MARGIN;
  const xs = fitsRight ? [right, leftSide] : [leftSide, right];
  const ys = fitsBelow ? [below, above] : [above, below];
  const covers = (left: number, top: number) => x >= left && x <= left + width && y >= top && y <= top + height;
  const places = [[xs[0]!, ys[0]!], [xs[1]!, ys[0]!], [xs[0]!, ys[1]!], [xs[1]!, ys[1]!]].map(([left, top]) => {
    const inBox = { left: Math.max(box.left + MARGIN, left!), top: Math.max(box.top + MARGIN, top!) };
    return covers(inBox.left, inBox.top) ? { left: Math.max(MARGIN, left!), top: Math.max(MARGIN, top!) } : inBox;
  });
  const at = clearOfPlayer(places, width, height);
  if (!at) {
    card.hidden = true;
    return false;
  }
  card.style.transform = `translate(${Math.round(at.left)}px, ${Math.round(at.top)}px)`;
  return true;
}

export function initHoverCard(): void {
  const card = byId("hover-card");
  const name = el("p", "card-name");
  const kind = el("p", "card-kind");
  const text = el("div", "card-text");
  // A starred ship or plane says so (docs/ARCHITECTURE.md, "Favourites (part 1)"): never one hidden at its
  // owner's request (the engine's list of starred ids leaves those out).
  const starMark = el("p", "card-star");
  starMark.append(icon("star"), "In your Favourites");
  // Kept out of the card unless it shows, so the card head holds only the one kind icon otherwise.
  function showStar(on: boolean): void {
    if (on) text.append(starMark);
    else starMark.remove();
  }
  let starred = new Set<string>();
  bus.on("favourites", (message) => { starred = new Set(message.starred); });
  text.append(name, kind);
  const head = el("div", "card-head");
  const table = el("dl", "pairs");
  let shownIcon = "";

  const foot = el("p", "card-foot", "Click to track. Right-click for more.");
  // A second last line, for the Moon only: "Click to look closer" where a click opens its close-up.
  const more = el("p", "card-foot card-more");
  more.hidden = true;
  card.append(head, table, foot, more);

  /**
   * `iconName`: one of index.html's icons, "sign:<symbol>" for a news circle's own sign ("News symbols"),
   * or "hazard:<kind>" for a natural hazard's ("Natural hazards").
   */
  function setIcon(iconName: string, live = false): void {
    more.hidden = true;
    showStar(false);
    // A headline needs its lines; everything else on the card is one line each.
    // (A World today marker's first words are a sentence too: they have the news card's look.)
    const news = iconName.startsWith("sign:") || iconName === "sinking" || iconName === "globe";
    const hazard = iconName.startsWith("hazard:");
    card.classList.toggle("is-news", news);
    card.classList.toggle("is-hazard", hazard);
    card.classList.toggle("is-sinking", iconName === "sinking");
    card.classList.toggle("is-live", iconName === "cam-video" && live);
    if (!news && !hazard) {
      delete card.dataset.severity;
      delete card.dataset.symbol;
    }
    if (!hazard) delete card.dataset.level;
    if (iconName === shownIcon) return;
    const sign = iconName.startsWith("sign:") ? pinSignSvg(iconName.slice(5) as NewsSymbol)
      : hazard ? hazardSignSvg(iconName.slice(7) as HazardKind) : icon(iconName);
    head.replaceChildren(sign, text);
    shownIcon = iconName;
  }

  /** Nothing else has the pointer: the card goes. */
  function hideUnlessHeld(): void {
    if (!bus.latest("fleet:hover") && !bus.latest("camera:hover") && !bus.latest("news:hover")
      && !bus.latest("race:hover") && !bus.latest("hazard:hover") && !bus.latest("infra:hover")
      && !bus.latest("sky:hover") && !bus.latest("space:hover") && !bus.latest("world:hover")
      && !bus.latest("busy:hover")) card.hidden = true;
  }

  function fill(item: Item): void {
    setIcon(kindIcon(item[I.kind]));
    showStar(starred.has(item[I.id]));
    foot.textContent = "Click to track. Right-click for more.";
    name.textContent = item[I.name] ?? item[I.id];
    kind.textContent = `${kindName(item[I.kind])}, ${className(item[I.kind], item[I.cls]).toLowerCase()}`;
    fillPairs(table, rows(item));
  }

  function place(x: number, y: number): void {
    placeBeside(card, x, y);
  }

  function show(hover: Events["fleet:hover"]): void {
    if (!hover) {
      card.hidden = true;
      return;
    }
    fill(hover.item);
    card.hidden = false;
    place(hover.x, hover.y);
  }

  bus.on("fleet:hover", show);

  // A camera: its name (asked for once the pointer rests), what kind it is, whose it is.
  bus.on("camera:hover", (hover) => {
    if (!hover) {
      // A ship or plane (or a news circle) may have taken the card over meanwhile.
      hideUnlessHeld();
      return;
    }
    // A camera that plays live here says so in words, beside its crimson glyph.
    const live = playsLive(hover.mode);
    setIcon(live ? "cam-video" : "camera", live);
    foot.textContent = hover.count > 1 ? `${hover.count} cameras here. Click to view them`
      : hover.mode === "link" ? "Click for its link" : "Click to view";
    name.textContent = hover.name || "Camera";
    const kindWords = KIND_WORDS[hover.kind] ?? KIND_WORDS.other;
    kind.textContent = live ? `Live ${kindWords.toLowerCase()}` : kindWords;
    const sourceId = sourceOfCamera(hover.id);
    const source = bus.latest("state")?.sources.find((one) => one.kind === "cameras" && one.id === sourceId);
    fillPairs(table, [["Shows", MODE_WORDS[hover.mode] ?? ""], ["Source", source?.label ?? sourceId]]);
    card.hidden = false;
    place(hover.x, hover.y);
  });
  // A news circle: the headline or the alert's title, what kind of item it is, how many share the spot.
  bus.on("news:hover", (hover) => {
    if (!hover) {
      // A ship, a plane or a camera may have taken the card over meanwhile.
      hideUnlessHeld();
      return;
    }
    setIcon(hover.sinking ? "sinking" : `sign:${hover.symbol}`);
    card.dataset.severity = String(hover.severity);
    card.dataset.symbol = hover.symbol;
    name.textContent = hover.title;
    // A sinking marker says so, and how its position was found. A circle names what happened first ("News symbols").
    kind.textContent = hover.sinking
      ? `Sinking ship${hover.place ? `. ${hover.place}` : ""}`
      : `${symbolPrefix(hover.symbol, hover.storm)}${NEWS_KIND_WORDS[hover.kind] ?? "News"}, `
        + (SEVERITY_WORDS[hover.severity] ?? "").toLowerCase();
    fillPairs(table, []);
    foot.textContent = hover.count > 1 ? `and ${hover.count - 1} more here. Click to read` : "Click to read";
    card.hidden = false;
    place(hover.x, hover.y);
  });
  // A race marker: its tag, the event's name, the state in words (in the PC's own
  // time), and for a marker several series share, one line per series. No request is made.
  bus.on("race:hover", (hover) => {
    if (!hover) {
      hideUnlessHeld();
      return;
    }
    const held = bus.latest("races")?.races ?? [];
    const races = hover.ids.map((id) => held.find((race) => race.id === id)).filter((race): race is Race => !!race);
    const first = races[0];
    if (!first) return;
    setIcon("races");
    name.textContent = first.name;
    kind.textContent = [tagOf(races), whereWords(first)].filter(Boolean).join(", ");
    const now = engineNow();
    fillPairs(table, [
      ["When", whenWords(first, now)],
      ...races.slice(1).map((race): [string, string] => [race.tag, `${race.name}. ${whenWords(race, now)}`]),
    ]);
    foot.textContent = races.length > 1 ? "Click for these races" : "Click for the race";
    card.hidden = false;
    place(hover.x, hover.y);
  });
  // A natural hazard: what it is and how serious, its title, where and when. No request is made.
  bus.on("hazard:hover", (hover) => {
    if (!hover) {
      hideUnlessHeld();
      return;
    }
    const hazard = bus.latest("hazards")?.hazards.find((one) => one.id === hover.id);
    if (!hazard) return;
    setIcon(`hazard:${hazard.kind}`);
    card.dataset.severity = String(hazard.severity);
    // A disease outbreak's sign is in the colour of its agency's level (styles.css, through data-level).
    if (hazard.kind === "outbreak") card.dataset.level = String(outbreakTone(hazard.agency, hazard.level));
    else delete card.dataset.level;
    delete card.dataset.symbol;
    const words = hoverWords(hazard, engineNow());
    name.textContent = hazard.title;
    kind.textContent = words.kind;
    fillPairs(table, words.rows);
    foot.textContent = "Click for the card";
    card.hidden = false;
    place(hover.x, hover.y);
  });
  // A port or an airport: its name and code, even where its name is not drawn (no room, or not yet at
  // this zoom) or lies under a ship ("Ports and airports on the map"). No request is made.
  bus.on("infra:hover", (hover) => {
    if (!hover) {
      hideUnlessHeld();
      return;
    }
    setIcon(hover.kind);
    name.textContent = hover.name;
    kind.textContent = hover.kind === "port" ? "Port" : "Airport";
    fillPairs(table, hover.code ? [["Code", hover.code]] : [], { plainText: true });
    foot.textContent = "Click for details";
    card.hidden = false;
    place(hover.x, hover.y);
  });
  // A fire hot spot (its facts came with it) or a volcanic ash warning's label (From satellites). No request is made.
  bus.on("space:hover", (hover) => {
    if (!hover) {
      hideUnlessHeld();
      return;
    }
    const now = engineNow();
    if (hover.fire) {
      setIcon("fire");
      name.textContent = "Fire hot spot";
      kind.textContent = "Seen from space";
      fillPairs(table, fireRows(hover.fire, now).filter(([label]) => label !== "Where"), { plainText: true });
      const more = fireMoreWords(hover.fire.hidden);
      foot.textContent = more ? `${more} Click for details` : "Click for details";
    } else {
      const area = bus.latest("space")?.ash.areas.find((one) => one.id === hover.id);
      if (!area) return;
      setIcon("ash");
      name.textContent = ashTitle(area);
      kind.textContent = "Volcanic ash warning for aviation";
      const units = bus.latest("state")?.settings.units ?? "metric";
      const rows: [string, string][] = [["Heights", ashHeightWords(area.base_ft, area.top_ft, units)]];
      if (area.until !== null) rows.push(["Valid", `Until ${utcClock(area.until)} UTC`]);
      fillPairs(table, rows, { plainText: true });
      foot.textContent = "Click for the full warning";
    }
    card.hidden = false;
    place(hover.x, hover.y);
  });
  // A World today marker ("World today from Wikipedia"): the event's first words and whose they are. No request.
  bus.on("world:hover", (hover) => {
    if (!hover) {
      hideUnlessHeld();
      return;
    }
    setIcon("globe");
    const [words = "", whose = ""] = hover.tip.split("\n");
    name.textContent = words;
    kind.textContent = `${whose}. ${hover.name}`;
    fillPairs(table, []);
    foot.textContent = "Click to find it in the News tab";
    card.hidden = false;
    place(hover.x, hover.y);
  });
  // A busy place's count tag on the map ("Busy places on the map"): its name, count and how serious its most serious
  // story is (a notice, a warning). Never a headline. No request.
  bus.on("busy:hover", (hover) => {
    if (!hover) {
      hideUnlessHeld();
      return;
    }
    setIcon("globe");
    name.textContent = hover.name;
    kind.textContent = hover.words;
    fillPairs(table, []);
    foot.textContent = "Click for its news. Right-click for more.";
    card.hidden = false;
    place(hover.x, hover.y);
  });
  // The Moon or the Sun beside the globe (docs/ARCHITECTURE.md, "Sky and spin"): where it is overhead and how far
  // it truly is, worked out on this PC.
  bus.on("sky:hover", (hover) => {
    if (!hover) {
      hideUnlessHeld();
      return;
    }
    const moon = hover.body === "moon";
    setIcon(moon ? "moon" : "sun");
    name.textContent = moon ? "The Moon" : "The Sun";
    kind.textContent = moon ? moonWords(hover.lat, hover.lon) : sunWords(hover.lat, hover.lon);
    const distance = moon ? `${count(Math.round(hover.km / 100) * 100)} km` : sunDistanceWords(hover.km);
    fillPairs(table, [["Distance", distance]], { plainText: true });
    foot.textContent = moon ? MOON_FOOT : SUN_FOOT;
    more.textContent = MOON_CLOSER;
    more.hidden = !(moon && hover.closer);
    card.hidden = false;
    place(hover.x, hover.y);
  });
  // The pointer may rest on one object for a long time: keep "last report" honest.
  setInterval(() => {
    const hover = bus.latest("fleet:hover");
    if (hover && !card.hidden) fill(hover.item);
  }, 1000);
}
