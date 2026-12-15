// Keeps the page off a live player while it plays (docs/ARCHITECTURE.md,
// "Cameras", "A live stream in the panel"). YouTube's rules for its embedded
// player: nothing may be drawn over any part of it, and it must not go on
// playing where it cannot be seen.
//
// The camera panel says where its player is while one plays. What is drawn
// beside the pointer (the hover card, the tooltips, a market figure's card)
// asks clearOfPlayer for a place that keeps off it. Everything else is
// watched by playerUnseen, which the panel runs while its player plays: on
// any change to the page, while something moves, and once a second. When the
// answer is not null the panel stops the stream and takes the player away.

export interface Box { left: number; top: number; right: number; bottom: number; }

/** A little room round the player that nothing may enter either. */
const SPARE = 2;
/** The hit test looks at this many points across and down the player. */
const GRID = 5;

let stage: HTMLElement | null = null;

/** The panel's player place while a player plays in it; null when none does. */
export function setPlayerStage(place: HTMLElement | null): void {
  stage = place;
}

/** Where the player now playing is on the page, or null while none plays. */
export function playerBox(): Box | null {
  if (!stage || !stage.isConnected || stage.getClientRects().length === 0) return null;
  const box = stage.getBoundingClientRect();
  return { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
}

/** True when the two boxes share any part. */
export function overlaps(a: Box, b: Box): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

/**
 * The first of the places offered (top left corners) where a box of this size
 * keeps off the player, the first place itself while no player plays, or
 * null where every place would lie on it.
 */
export function clearOfPlayer<T extends { left: number; top: number }>(places: readonly T[], width: number,
  height: number): T | null {
  const player = playerBox();
  if (!player) return places[0] ?? null;
  const round = { left: player.left - SPARE, top: player.top - SPARE, right: player.right + SPARE, bottom: player.bottom + SPARE };
  return places.find((at) => !overlaps({ left: at.left, top: at.top, right: at.left + width, bottom: at.top + height }, round))
    ?? null;
}

/** Why a player can no longer play: the window is hidden, the player cannot be seen, or something lies over it. */
export type Unseen = "hidden" | "unseen" | "covered";

/**
 * Things drawn over the page that let the pointer through, so the hit test
 * below cannot find them. The first three only ever appear beside the pointer:
 * they are taken away where they lie on the player (a panel that moved under
 * them). The others stop the player.
 */
const PASSED_THROUGH = ["#hover-card", "#wx-here", "#tooltip", "#market-card", "#tour-ring", "#tour"];
const TAKEN_AWAY = new Set(["#hover-card", "#wx-here", "#tooltip"]);

function shown(node: HTMLElement): boolean {
  return !node.hidden && node.getClientRects().length > 0 && getComputedStyle(node).visibility !== "hidden";
}

/**
 * Null while the player in `place` can be seen whole with nothing over it;
 * else why not. The window hidden or minimised, the panel or its tab hidden,
 * the player out of the window: not seen. Anything else at any of 25 points
 * across it, or the tour's shade over the page: covered.
 */
export function playerUnseen(place: HTMLElement): Unseen | null {
  if (document.visibilityState === "hidden") return "hidden";
  if (!place.isConnected || place.getClientRects().length === 0) return "unseen";
  const box = place.getBoundingClientRect();
  if (box.width < 1 || box.height < 1 || box.left < 0 || box.top < 0
    || box.right > window.innerWidth || box.bottom > window.innerHeight) return "unseen";
  for (const selector of PASSED_THROUGH) {
    const node = document.querySelector<HTMLElement>(selector);
    if (!node || !shown(node)) continue;
    // The tour's ring darkens the whole page round what it shows, unless a panel is open.
    const shade = selector === "#tour-ring" && node.dataset.plain !== "true";
    if (!shade && !overlaps(node.getBoundingClientRect(), box)) continue;
    if (TAKEN_AWAY.has(selector)) node.hidden = true;
    else return "covered";
  }
  for (let row = 0; row < GRID; row++) {
    for (let column = 0; column < GRID; column++) {
      const x = box.left + SPARE + ((box.width - 2 * SPARE) * column) / (GRID - 1);
      const y = box.top + SPARE + ((box.height - 2 * SPARE) * row) / (GRID - 1);
      const top = document.elementFromPoint(x, y);
      if (!top) return "unseen";
      if (!place.contains(top)) return "covered";
    }
  }
  return null;
}
