// Tests of the rules of tracking and looking around. Run with "npm test".
// Every name here is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  centerLabel, centerShows, centerWords, dblclickZoom, isHandKey, NAME_AT_MOST, objectName, shortName, stoppedOnTheWay,
  stoppedWords, trackingLines,
} from "./followlogic";

test("the button says 'Center on' and the object's name", () => {
  assert.equal(centerWords("s:200000003", "TESTWAVE PILOT"), "Center on TESTWAVE PILOT");
  assert.equal(centerWords("p:4ca123", "TST123"), "Center on TST123");
  assert.equal(centerLabel("s:200000003", "TESTWAVE PILOT"), "Center the map on TESTWAVE PILOT and follow it again");
});

test("without a name, the id as the details panel writes it", () => {
  assert.equal(objectName("s:200000009", null), "200000009");
  assert.equal(objectName("p:4ca123", null), "4CA123");
  assert.equal(objectName("p:4ca123", "   "), "4CA123");
  assert.equal(objectName("s:1", "  TESTER \n ONE  "), "TESTER ONE");
  assert.equal(centerWords("p:4ca123", null), "Center on 4CA123");
});

test("a long name is cut at a space and ends with '…'; the label keeps it whole", () => {
  assert.equal(shortName("SHORT"), "SHORT");
  assert.equal(shortName("A".repeat(NAME_AT_MOST)), "A".repeat(NAME_AT_MOST));
  const long = "MAKEBELIEVE TESTER OF THE NORTHERN SEAS";
  assert.equal(shortName(long), "MAKEBELIEVE TESTER OF…");
  assert.ok(shortName(long).length <= NAME_AT_MOST);
  assert.equal(centerLabel("s:1", long), `Center the map on ${long} and follow it again`);
  // A space too early to cut at: cut after 23 letters instead.
  assert.equal(shortName("AB CDEFGHIJKLMNOPQRSTUVWXYZ"), "AB CDEFGHIJKLMNOPQRSTUV…");
  assert.equal(shortName("ABCDEFGHIJKLMNOPQRSTUVWXYZ"), "ABCDEFGHIJKLMNOPQRSTUVW…");
  // A space at the very end of what is kept is not left before the "…".
  assert.equal(shortName("ABCDEFGHIJKLMNOPQRSTUVW XYZ"), "ABCDEFGHIJKLMNOPQRSTUVW…");
  for (let n = 1; n <= 60; n++) assert.ok(shortName("X Y".repeat(n)).length <= NAME_AT_MOST);
});

test("the button shows only while an object is selected, in the picture, not followed, and the map is not flying", () => {
  const now = { selectedId: "s:1", following: false, inPicture: true, flying: false };
  assert.equal(centerShows(now), true);
  assert.equal(centerShows({ ...now, selectedId: null }), false);
  assert.equal(centerShows({ ...now, following: true }), false);
  assert.equal(centerShows({ ...now, inPicture: false }), false, "nothing to centre on");
  assert.equal(centerShows({ ...now, flying: true }), false, "on its way back, or to an object from the search box");
});

test("the arrow keys are a hand move, with or without Shift; + and - and other keys are not", () => {
  const key = (name: string, more: Partial<{ ctrlKey: boolean; altKey: boolean; metaKey: boolean; shiftKey: boolean }> = {}) =>
    ({ key: name, ctrlKey: false, altKey: false, metaKey: false, ...more });
  for (const arrow of ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"]) {
    assert.equal(isHandKey(key(arrow)), true, arrow);
    assert.equal(isHandKey(key(arrow, { shiftKey: true })), true, `Shift+${arrow} turns the map`);
    assert.equal(isHandKey(key(arrow, { ctrlKey: true })), false, "MapLibre ignores Ctrl with an arrow");
    assert.equal(isHandKey(key(arrow, { altKey: true })), false);
    assert.equal(isHandKey(key(arrow, { metaKey: true })), false);
  }
  for (const other of ["+", "-", "=", "t", "Escape", "Enter", " "]) assert.equal(isHandKey(key(other)), false, other);
});

test("a flight that ends before its time was stopped on the way; one that ends on time, late, or as a jump was not", () => {
  assert.equal(stoppedOnTheWay(250, 1000, false), true, "a drag 250 ms into a 1 s flight");
  assert.equal(stoppedOnTheWay(999, 1000, false), true);
  assert.equal(stoppedOnTheWay(1000, 1000, false), false, "on time");
  assert.equal(stoppedOnTheWay(5000, 1000, false), false, "late: the window was hidden and the frames waited");
  assert.equal(stoppedOnTheWay(0, 1000, true), false, "less motion: a jump");
});

test("a double-click zooms one step, out with Shift, within the map's limits", () => {
  assert.equal(dblclickZoom(7, false, 1, 18), 8);
  assert.equal(dblclickZoom(7.4, true, 1, 18), 6.4);
  assert.equal(dblclickZoom(17.6, false, 1, 18), 18);
  assert.equal(dblclickZoom(1.5, true, 1, 18), 1);
});

test("the tracking strip with nothing tracked asks for a click", () => {
  assert.deepEqual(trackingLines(null),
    { label: "Nothing tracked", name: "", words: "Click a ship or a plane to track it" });
});

test("the tracking strip names what is tracked, and says whether the map follows it", () => {
  assert.deepEqual(trackingLines({ name: "TESTWAVE PILOT", following: true, hidden: false }),
    { label: "Tracking", name: "TESTWAVE PILOT", words: "Following" });
  assert.deepEqual(trackingLines({ name: "TST123", following: false, hidden: false }),
    { label: "Tracking", name: "TST123", words: "Not following" });
  assert.equal(trackingLines({ name: "  TESTER \n ONE ", following: true, hidden: false }).name, "TESTER ONE");
  assert.equal(trackingLines({ name: null, following: true, hidden: false }).name, "");
});

test("the tracking strip says so while the filter would hide what is tracked", () => {
  assert.equal(trackingLines({ name: "TESTWAVE PILOT", following: true, hidden: true }).words, "Following (hidden by your filter)");
  assert.equal(trackingLines({ name: "TESTWAVE PILOT", following: false, hidden: true }).words,
    "Not following (hidden by your filter)");
});

test("Stop's note names what was tracked, and needs no name", () => {
  assert.equal(stoppedWords("TESTWAVE PILOT"), "Stopped tracking TESTWAVE PILOT.");
  assert.equal(stoppedWords("  TESTER \n ONE "), "Stopped tracking TESTER ONE.");
  assert.equal(stoppedWords(""), "Stopped tracking.");
  assert.equal(stoppedWords("   "), "Stopped tracking.");
});
