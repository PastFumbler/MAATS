// Run with: npm test   (from window/)
// Every name, address and credit here is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import { isPhotoAddress, isPhotoPage, isSmallPicture, licenceNeedsLine, usablePhoto } from "./photologic";

const FOUND = {
  found: true, url: "https://photos.maats-test.invalid/a/1.jpg", width: 420, height: 280,
  credit: "Photo: Ada Example / Stand-in Photos", licence: "CC BY-SA 4.0",
  page: "https://photos.maats-test.invalid/photo/1", source: "Stand-in Photos",
};

test("a picture address is https, data, or a file of the engine's own", () => {
  assert.ok(isPhotoAddress("https://photos.maats-test.invalid/a/1.jpg?utm=x"));
  assert.ok(isPhotoAddress("data:image/svg+xml,%3Csvg%3E"));
  assert.ok(isPhotoAddress("/assets/sample-photo.svg"));
  for (const bad of ["http://photos.maats-test.invalid/1.jpg", "//photos.maats-test.invalid/1.jpg",
    "javascript:alert(1)", "data:text/html,x", "https://", "https://host", "", null, undefined, 7,
    "https://photos.maats-test.invalid/a b.jpg", "file:///c:/x.jpg", "/\\host/x"]) {
    assert.equal(isPhotoAddress(bad), false, String(bad));
  }
});

test("a photo's page is an https address and nothing else", () => {
  assert.ok(isPhotoPage("https://photos.maats-test.invalid/photo/1"));
  for (const bad of ["http://photos.maats-test.invalid/photo/1", "javascript:alert(1)", "/photo/1",
    "https://", "https://a b/", "", null, undefined]) {
    assert.equal(isPhotoPage(bad), false, String(bad));
  }
});

test("a full answer is shown as it came", () => {
  assert.deepEqual(usablePhoto(FOUND), {
    url: FOUND.url, page: FOUND.page, credit: FOUND.credit, licence: "CC BY-SA 4.0", licenceLink: null,
    source: "Stand-in Photos",
  });
  assert.equal(usablePhoto({ ...FOUND, licence: null })?.licence, null);
  assert.equal(usablePhoto({ ...FOUND, licence_link: "https://licences.invalid/by-sa" })?.licenceLink,
    "https://licences.invalid/by-sa");
  assert.equal(usablePhoto({ ...FOUND, licence_link: "http://licences.invalid/by-sa" })?.licenceLink, null);
});

test("nothing is shown without a picture the page may load, a credit and a page to link to", () => {
  assert.equal(usablePhoto({ found: false }), null);
  assert.equal(usablePhoto(null), null);
  assert.equal(usablePhoto("found"), null);
  assert.equal(usablePhoto({ ...FOUND, found: "yes" }), null);
  assert.equal(usablePhoto({ ...FOUND, url: "http://photos.maats-test.invalid/1.jpg" }), null);
  assert.equal(usablePhoto({ ...FOUND, credit: "   " }), null);
  assert.equal(usablePhoto({ ...FOUND, credit: undefined }), null);
  assert.equal(usablePhoto({ ...FOUND, page: null }), null);
  assert.equal(usablePhoto({ ...FOUND, page: "javascript:alert(1)" }), null);
});

test("a credit is tidied and never runs on for ever", () => {
  assert.equal(usablePhoto({ ...FOUND, credit: "  Photo:\n Ada   Example " })?.credit, "Photo: Ada Example");
  const long = usablePhoto({ ...FOUND, credit: "x".repeat(500) })!.credit;
  assert.equal(long.length, 160);
  assert.ok(long.endsWith("…"));
});

test("the licence gets its own line unless the credit already names it", () => {
  const photo = usablePhoto(FOUND)!;
  assert.equal(licenceNeedsLine(photo), true);
  assert.equal(licenceNeedsLine({ ...photo, credit: "Ada Example / Stand-in Commons, cc by-sa 4.0" }), false);
  assert.equal(licenceNeedsLine({ ...photo, credit: "Ada Example / Stand-in Commons, CC BY-SA 4.0",
    licenceLink: "https://licences.invalid/by-sa" }), true);
  assert.equal(licenceNeedsLine({ ...photo, licence: null }), false);
});

test("only a picture far smaller than its place is left at its own size", () => {
  assert.equal(isSmallPicture(150, 100, 334, 223), true);
  assert.equal(isSmallPicture(420, 280, 334, 223), false);
  assert.equal(isSmallPicture(150, 300, 334, 223), false);   // tall: it fills the height
  assert.equal(isSmallPicture(0, 0, 334, 223), false);
});
