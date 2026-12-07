// Small helpers every interface module uses.

import { bus, type Events } from "../bus";

/** An element of index.html that must exist. */
export function byId<T extends Element = HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`index.html has no #${id}`);
  return found as unknown as T;
}

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K, className = "", text = "",
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

/** One of the icons drawn in index.html's sprite. */
export function icon(name: string): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "icon");
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `#i-${name}`);
  svg.append(use);
  return svg;
}

/** A web address as it is nice to read: no "https://www.", and "Côte", not "C%C3%B4te". */
function readable(address: string): string {
  const shown = address.replace(/^https:\/\/(www\.)?/, "").replace(/\/$/, "");
  try {
    return decodeURI(shown);
  } catch {
    return shown;   // not a tidy address: show it as it is
  }
}

/** A link that opens outside the window. `words` is what it says. */
function outsideLink(address: string, words: string): HTMLAnchorElement {
  const link = el("a", "", words);
  link.href = address;
  // target=_blank: the window hands such a link to the PC's own browser.
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  // The whole address is one hover away.
  link.title = readable(address);
  return link;
}

/**
 * A value of a table: plain words, or a link when the value is a web address.
 * A link says only whose site it is ("commons.wikimedia.org"): the row's label
 * says what it is, and a full address would fill four lines of a narrow panel.
 */
export function valueCell(value: string): HTMLElement {
  if (!/^https:\/\/\S+$/.test(value)) return el("dd", "", value);
  const cell = el("dd");
  cell.append(outsideLink(value, readable(value).split("/")[0]!));
  return cell;
}

/** Fills an element with a sentence in which every web address becomes a link. */
export function fillProse(target: HTMLElement, text: string): void {
  if (target.dataset.prose === text) return;
  target.dataset.prose = text;
  const parts = text.split(/(https:\/\/[^\s)]+)/);
  target.replaceChildren(...parts.map((part, index) => (index % 2
    ? outsideLink(part, readable(part))
    : document.createTextNode(part))));
}

/**
 * Fills a label-and-value table (a <dl class="pairs">). A value that is a web
 * address becomes a link, unless `plainText`: then every value is plain words
 * (for text read from a feed, which must never become something to click).
 */
export function fillPairs(
  list: HTMLElement, rows: readonly (readonly [string, string])[], { plainText = false } = {},
): void {
  // Left alone when nothing changed: the details panel asks again every few
  // seconds, and rebuilding the table would drop a text selection or a focused link.
  const key = JSON.stringify(rows);
  if (list.dataset.rows === key && list.childElementCount > 0) return;
  list.dataset.rows = key;
  list.replaceChildren(...rows.flatMap(([label, value]) => [
    el("dt", "", label), plainText ? el("dd", "", value) : valueCell(value),
  ]));
}

/**
 * Subscribes to a bus event and, if it was already sent before the interface
 * started, handles the latest one at once. The interface must show the same
 * thing whichever side starts first.
 */
export function watch<K extends keyof Events>(event: K, handler: (payload: Events[K]) => void): void {
  bus.on(event, handler);
  const latest = bus.latest(event);
  if (latest !== undefined) handler(latest);
}
