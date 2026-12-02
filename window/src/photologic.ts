// The rules for the photo in the details panel that need no page to check:
// what of the engine's answer may be shown, and how. See docs/ARCHITECTURE.md,
// "Photos".

/** The longest credit and licence shown; anything longer is cut with "…". */
const CREDIT_LETTERS = 160;
const LICENCE_LETTERS = 60;

/** A photo that may be shown: every part has been checked. */
export interface ShownPhoto {
  url: string;
  page: string;
  credit: string;
  licence: string | null;
  /** Where the licence is written out, or null. */
  licenceLink: string | null;
  source: string;
}

/**
 * A picture the page may load: an https address (the page's policy names the
 * hosts), a picture written out as data, or a file of the engine's own
 * ("/assets/..."). Never plain http, never an address without its scheme.
 */
export function isPhotoAddress(url: unknown): url is string {
  return typeof url === "string" && /^(https:\/\/[^\s/]+\/|data:image\/|\/[^\s/\\])\S*$/.test(url);
}

/** A page a link may lead to: https only. */
export function isPhotoPage(url: unknown): url is string {
  if (typeof url !== "string" || !/^https:\/\/[^\s/]+/.test(url) || /\s/.test(url)) return false;
  try {
    return new URL(url).protocol === "https:";
  } catch {
    return false;
  }
}

function words(value: unknown, most: number): string {
  if (typeof value !== "string") return "";
  const tidy = value.replace(/\s+/g, " ").trim();
  return tidy.length > most ? `${tidy.slice(0, most - 1).trimEnd()}…` : tidy;
}

/**
 * What of the engine's answer may be shown, or null for "no photo".
 *
 * Every photo service asks for the same two things beside its picture: the
 * credit in words, and a link to the photo's own page. An answer that lacks
 * either, or whose picture address the page may not load, is not shown at all.
 */
export function usablePhoto(answer: unknown): ShownPhoto | null {
  if (typeof answer !== "object" || answer === null) return null;
  const given = answer as Record<string, unknown>;
  if (given.found !== true) return null;
  const credit = words(given.credit, CREDIT_LETTERS);
  if (!isPhotoAddress(given.url) || !isPhotoPage(given.page) || !credit) return null;
  return {
    url: given.url,
    page: given.page,
    credit,
    licence: words(given.licence, LICENCE_LETTERS) || null,
    licenceLink: isPhotoPage(given.licence_link) ? given.licence_link : null,
    source: words(given.source, LICENCE_LETTERS),
  };
}

/**
 * True when the licence needs a line of its own under the credit: there is
 * one, and the credit does not already name it (or it has a link to give).
 */
export function licenceNeedsLine(photo: ShownPhoto): boolean {
  if (!photo.licence) return false;
  return photo.licenceLink !== null || !photo.credit.toLowerCase().includes(photo.licence.toLowerCase());
}

/**
 * True when a picture is so much smaller than its place that filling the
 * place would blow it up to a blur (Airport-Data's are 150 px wide): such a
 * picture is shown at its own size, in the middle. "So much smaller": the
 * place is at least half as large again, both ways.
 */
export function isSmallPicture(width: number, height: number, placeWidth: number, placeHeight: number): boolean {
  return width > 0 && height > 0 && width * 1.5 <= placeWidth && height * 1.5 <= placeHeight;
}
