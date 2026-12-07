// Tests of the race standings reckoning: the checking of what arrives
// (hostile input too, a broken row costing that row only), the headings,
// the age of a table and the line a race card shows without one. Run with
// "npm test". Every driver, team and time here is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  cleanRow, cleanStandings, cleanTable, gapIsReason, gapWords, headWords, NO_TIMING_WORDS, ROWS_AT_MOST, sessionWords,
  stampWords, TABLES_AT_MOST, waitWords,
} from "./standingslogic";

const NOW = 1_796_000_000;

function table(more: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    race: "r:fake-races:now-gp", session: "Race", kind: "live", laps: 14, updated: NOW - 3,
    source_id: "fake-standings", credit: "Test standings (made-up data)", credit_link: null,
    rows: [
      { pos: 1, number: "4", driver: "Test Driver B", team: "Test Team Red", gap: "Leader", laps: 14, status: null },
      { pos: 2, number: "1", driver: "Test Driver A", team: "Test Team Red", gap: "+0.400", laps: 14, status: null },
    ],
    ...more,
  };
}

test("a table is read as sent", () => {
  const clean = cleanTable(table());
  assert.ok(clean);
  assert.equal(clean.race, "r:fake-races:now-gp");
  assert.equal(clean.kind, "live");
  assert.deepEqual(clean.rows.map((row) => [row.pos, row.number, row.driver, row.gap]),
    [[1, "4", "Test Driver B", "Leader"], [2, "1", "Test Driver A", "+0.400"]]);
});

test("a broken row costs that row only; a table with no row is no table", () => {
  const clean = cleanTable(table({
    rows: [
      { pos: 3, driver: "Test Driver C", gap: "+2.000" },
      { pos: 1, driver: "Test Driver A" },
      { pos: 0, driver: "No place" },
      { pos: 2.5, driver: "Half a place" },
      { pos: "2", driver: "Text place" },
      { pos: 2 },
      { pos: 1, driver: "Second leader" },
      null, "row", 7,
      { pos: 2, driver: "Test\u0000 Driver\nB", number: "<b>9</b>", team: "x".repeat(200), laps: -3, gap: 12 },
    ],
  }));
  assert.ok(clean);
  assert.deepEqual(clean.rows.map((row) => row.pos), [1, 2, 3]);
  const second = clean.rows[1]!;
  assert.equal(second.driver, "Test Driver B");
  assert.equal(second.number, null);
  assert.equal(second.team?.length, 48);
  assert.equal(second.laps, null);
  assert.equal(second.gap, null);
  assert.equal(cleanTable(table({ rows: [{ pos: 1 }] })), null);
  assert.equal(cleanTable(table({ rows: "none" })), null);
});

test("hostile tables are refused, a link is kept only when it is https", () => {
  assert.equal(cleanTable(table({ race: "javascript:alert(1)" })), null);
  assert.equal(cleanTable(table({ kind: "maybe" })), null);
  assert.equal(cleanTable(table({ updated: "now" })), null);
  assert.equal(cleanTable(null), null);
  assert.equal(cleanTable(table({ credit_link: "http://timing.example/" }))?.credit_link, null);
  assert.equal(cleanTable(table({ credit_link: "https://timing.example/" }))?.credit_link, "https://timing.example/");
  // The licence and its link (https only), and what was changed: plain words, "" or null when not sent.
  const plain = cleanTable(table());
  assert.deepEqual([plain?.licence, plain?.licence_link, plain?.changes], ["", null, ""]);
  const licensed = cleanTable(table({
    licence: "CC BY-NC-SA 4.0", licence_link: "https://creativecommons.org/licenses/by-nc-sa/4.0/",
    changes: "gaps of lapped cars\u0007 shown as laps",
  }));
  assert.deepEqual([licensed?.licence, licensed?.licence_link, licensed?.changes],
    ["CC BY-NC-SA 4.0", "https://creativecommons.org/licenses/by-nc-sa/4.0/", "gaps of lapped cars shown as laps"]);
  assert.equal(cleanTable(table({ licence_link: "javascript:alert(1)" }))?.licence_link, null);
  assert.equal(cleanTable(table({ source_id: "../x" }))?.source_id, "");
  assert.equal(cleanTable(table({ session: "" }))?.session, "Race");
  assert.equal(cleanTable(table({ laps: 1e9 }))?.laps, null);
});

test("each race once, at most 200 tables, at most 60 rows", () => {
  const many = Array.from({ length: 300 }, (_, n) => table({ race: `r:fake-races:race-${n}` }));
  assert.equal(cleanStandings(many).length, TABLES_AT_MOST);
  assert.equal(cleanStandings([table(), table({ kind: "final" })]).length, 1);
  assert.deepEqual(cleanStandings("nonsense"), []);
  const rows = Array.from({ length: 99 }, (_, n) => ({ pos: 99 - n, driver: `Test Driver ${n}` }));
  const long = cleanTable(table({ rows }));
  assert.equal(long?.rows.length, ROWS_AT_MOST);
  assert.deepEqual(long?.rows.slice(0, 3).map((row) => row.pos), [1, 2, 3]);
});

test("a row is read alone", () => {
  assert.equal(cleanRow({ pos: 100, driver: "Too far" }), null);
  assert.deepEqual(cleanRow({ pos: 5, driver: "Test Driver E", number: "77", laps: 9, status: "Retired" }), {
    pos: 5, number: "77", driver: "Test Driver E", team: null, gap: null, laps: 9, status: "Retired",
  });
});

test("the words of a table", () => {
  assert.equal(headWords({ kind: "live" }), "Live standings");
  assert.equal(headWords({ kind: "final" }), "Final result");
  assert.equal(headWords({ kind: "ended" }), "Last standings before the finish");
  assert.equal(sessionWords({ kind: "live", session: "Race", laps: 14 }), "Race, lap 14");
  assert.equal(sessionWords({ kind: "final", session: "Sprint", laps: 19 }), "Sprint, 19 laps");
  assert.equal(sessionWords({ kind: "final", session: "Race", laps: null }), "Race");
  assert.equal(gapWords({ gap: "+1.234", status: null }), "+1.234");
  assert.equal(gapWords({ gap: null, status: "Retired" }), "Retired");
  assert.equal(gapWords({ gap: null, status: null }), "–");
  for (const time of ["+1.234", "Leader", "1:27:36.635", "+1 Lap", "+3 Laps", "–", "45:12.345"]) {
    assert.equal(gapIsReason(time), false, time);
  }
  for (const reason of ["Retired", "Suspension failure", "Disqualified", "Lapped"]) assert.equal(gapIsReason(reason), true, reason);
});

test("how old a table is", () => {
  assert.equal(stampWords(NOW, NOW), "Updated just now");
  assert.equal(stampWords(NOW + 5, NOW), "Updated just now");
  assert.equal(stampWords(NOW - 4, NOW), "Updated 4 s ago");
  assert.equal(stampWords(NOW - 119, NOW), "Updated 119 s ago");
  assert.equal(stampWords(NOW - 180, NOW), "Updated 3 min ago");
  assert.equal(stampWords(NOW - 3 * 3600, NOW), "Updated 3 h ago");
});

test("without a table the card says why", () => {
  assert.equal(waitWords({ timing: "none", state: "now", status: "confirmed" }), NO_TIMING_WORDS);
  assert.equal(NO_TIMING_WORDS, "No live timing that may be shown here.");
  assert.equal(waitWords({ timing: "none", state: "upcoming", status: "cancelled" }), null);
  assert.equal(waitWords({ timing: "result", state: "now", status: "confirmed" }),
    "No live timing that may be shown here. The result shows here after the race.");
  assert.equal(waitWords({ timing: "result", state: "done", status: "confirmed" }),
    "No live timing that may be shown here. The result shows here once it is published.");
  assert.equal(waitWords({ timing: "live", state: "now", status: "confirmed" }), "Waiting for the live timing.");
  assert.equal(waitWords({ timing: "live", state: "weekend", status: "confirmed" }),
    "Live standings show here while a session is on.");
  assert.equal(waitWords({ timing: "live", state: "done", status: "provisional" }),
    "The result shows here once it is published.");
});
