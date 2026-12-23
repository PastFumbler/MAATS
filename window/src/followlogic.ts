// The rules of tracking and looking around that need no page
// (docs/ARCHITECTURE.md, "Tracking and looking around"): the words of the
// button "Center on <name>", when it shows, which keys are a hand move, the
// zoom a double-click goes to while the camera follows, and the tracking
// strip's words (stage R1).

/** A name longer than this is cut short on the button (the aria-label keeps it whole). */
export const NAME_AT_MOST = 24;
/** A long name is cut at a space only when at least this much of it is left; else after NAME_AT_MOST - 1 letters. */
const CUT_AT_SPACE_FROM = 12;

/** What the button calls the object: its name from its last report, else its id as the details panel writes it. */
export function objectName(id: string, name: string | null): string {
  const clean = name?.replace(/\s+/g, " ").trim();
  return clean ? clean : id.slice(2).toUpperCase();
}

/** A name cut to at most NAME_AT_MOST characters, the "…" included. */
export function shortName(name: string): string {
  if (name.length <= NAME_AT_MOST) return name;
  const space = name.lastIndexOf(" ", NAME_AT_MOST - 1);
  const kept = space >= CUT_AT_SPACE_FROM ? name.slice(0, space) : name.slice(0, NAME_AT_MOST - 1);
  return `${kept.trimEnd()}…`;
}

/** The button's words: "Center on TESTWAVE PILOT". */
export function centerWords(id: string, name: string | null): string {
  return `Center on ${shortName(objectName(id, name))}`;
}

/** What a screen reader says for the button: the whole name. */
export function centerLabel(id: string, name: string | null): string {
  return `Center the map on ${objectName(id, name)} and follow it again`;
}

/** What the camera knows when it decides whether the button shows. */
export interface CameraNow {
  selectedId: string | null;
  following: boolean;
  /** The selected object is drawn on the map right now. */
  inPicture: boolean;
  /** The map is flying: back to the object (the button was pressed), or to an object chosen in the search box. */
  flying: boolean;
}

/** The button shows while an object is selected, in the picture and not followed, and the map is not flying. */
export function centerShows(now: CameraNow): boolean {
  return now.selectedId !== null && !now.following && now.inPicture && !now.flying;
}

/** The keys MapLibre slides or turns the map with: a hand move. (+ and - zoom, and keep the tracking.) */
const HAND_KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"]);

/** True for a key press that slides or turns the map (with or without Shift); MapLibre ignores Ctrl, Alt and Meta. */
export function isHandKey(event: { key: string; ctrlKey: boolean; altKey: boolean; metaKey: boolean }): boolean {
  return !event.ctrlKey && !event.altKey && !event.metaKey && HAND_KEYS.has(event.key);
}

/**
 * Whether a flight of the map that just ended ("moveend") was stopped on the
 * way, by a drag, an arrow key or the wheel: MapLibre ends a stopped flight
 * with "moveend" too, but before its time. (Not the place: where the map can
 * go is limited near the poles, so a flight that arrived may stand elsewhere.)
 * `jumped`: it ended at once, as a jump, for those who asked for less motion.
 */
export function stoppedOnTheWay(elapsedMs: number, durationMs: number, jumped: boolean): boolean {
  return !jumped && elapsedMs < durationMs;
}

/** A double-click's zoom while following: one step in (out with Shift), as MapLibre's own, within the map's limits. */
export function dblclickZoom(zoom: number, out: boolean, min: number, max: number): number {
  return Math.min(max, Math.max(min, zoom + (out ? -1 : 1)));
}

/** What the tracking strip says (ui/tracking.ts): line 1 a label and the name, line 2 the words beside the buttons. */
export interface TrackingLines { label: string; name: string; words: string; }

/**
 * The tracking strip's words. Nothing tracked: "Nothing tracked" over "Click a ship or a plane to track it".
 * Tracked: "Tracking" and the name, over "Following" or "Not following" (the camera has let go), and
 * " (hidden by your filter)" after it while the filter would hide what is tracked (it is drawn while tracked).
 */
export function trackingLines(tracked: { name: string | null; following: boolean; hidden: boolean } | null): TrackingLines {
  if (tracked === null) return { label: "Nothing tracked", name: "", words: "Click a ship or a plane to track it" };
  const words = tracked.following ? "Following" : "Not following";
  return {
    label: "Tracking",
    name: tracked.name?.replace(/\s+/g, " ").trim() ?? "",
    words: tracked.hidden ? `${words} (hidden by your filter)` : words,
  };
}

/** The note that Stop leaves for 8 seconds, beside its Undo: "Stopped tracking SILVER HARMONY." */
export function stoppedWords(name: string): string {
  const clean = name.replace(/\s+/g, " ").trim();
  return clean ? `Stopped tracking ${clean}.` : "Stopped tracking.";
}
