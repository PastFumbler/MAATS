// How large things on the map are drawn. The interface grows a little with the
// window (see the font size in styles.css); dots, shapes, labels and rings
// grow with it, or on a very wide screen the fleet would be fine dust beside
// the toolbars.

/** The interface's smallest font size, in pixels: the size everything on the map is designed at. */
const DESIGN_FONT_PIXELS = 13;

function read(): number {
  return parseFloat(getComputedStyle(document.documentElement).fontSize) / DESIGN_FONT_PIXELS || 1;
}

let scale = read();
window.addEventListener("resize", () => { scale = read(); });

/** 1 in a small window, up to about 1.3 on a very wide screen. */
export function mapScale(): number {
  return scale;
}
