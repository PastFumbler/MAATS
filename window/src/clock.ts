// The engine's clock as seen from the window. Reports carry engine times, so
// positions are worked out against this clock, not the window's own.

/** Seconds per second the two clocks are allowed to drift apart unnoticed. */
const DRIFT = 0.001;
/** A disagreement larger than this is a changed clock (sleep, restart), not lateness. */
const RESET_SECONDS = 1;

let offset = 0;
let syncedAt: number | undefined;

const windowNow = (): number => (performance.timeOrigin + performance.now()) / 1000;

/**
 * Takes the `now` of a message that has just arrived. A message can only be
 * late, never early, so the least late one seen is the best estimate; a busy
 * window that handles a message half a second late must not set the clock
 * back by half a second and drag every object backwards with it.
 */
export function syncClock(engineTime: number): void {
  const local = windowNow();
  const sample = engineTime - local;
  if (syncedAt === undefined || Math.abs(sample - offset) > RESET_SECONDS) {
    offset = sample;
  } else {
    // The estimate sinks slowly, so that a clock drifting the other way is followed too.
    offset = Math.max(sample, offset - (local - syncedAt) * DRIFT);
  }
  syncedAt = local;
}

/** The engine's time right now, in Unix seconds. */
export function engineNow(): number {
  return windowNow() + offset;
}
