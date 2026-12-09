// How the contour maker reads and decodes the terrain pack's tiles in the
// contour worker (docs/ARCHITECTURE.md, "Terrain"). Only addresses of this
// page's own /packs/ are ever read.

import { PMTiles } from "pmtiles";

import { ContourMaker } from "./contourlogic";

/** Whether an address is a pack of the engine this page (or worker) came from. */
export function isOwnPack(address: string, origin: string): boolean {
  try {
    const url = new URL(address);
    return url.origin === origin && /^\/packs\/[\w.%-]{1,200}\.pmtiles$/.test(url.pathname);
  } catch {
    return false;
  }
}

/** A tile's image to RGBA pixels: no colour change, no premultiplying (the colours ARE the heights). */
export async function decodeImage(data: ArrayBuffer): Promise<{ rgba: Uint8ClampedArray; width: number }> {
  const bitmap = await createImageBitmap(new Blob([data]), { premultiplyAlpha: "none", colorSpaceConversion: "none" });
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("no 2d canvas");
    context.drawImage(bitmap, 0, 0);
    return { rgba: context.getImageData(0, 0, bitmap.width, bitmap.height).data, width: bitmap.width };
  } finally {
    bitmap.close();
  }
}

/** A maker for the terrain pack at `address` (its header says how deep it goes); of depth contours with `sea`. */
export async function openMaker(address: string, origin: string, sea = false): Promise<ContourMaker> {
  if (!isOwnPack(address, origin)) throw new Error("contour lines are only made from this PC's own terrain map");
  const pack = new PMTiles(address);
  const header = await pack.getHeader();
  const read = async (z: number, x: number, y: number, signal?: AbortSignal): Promise<ArrayBuffer | undefined> =>
    (await pack.getZxy(z, x, y, signal))?.data;
  return new ContourMaker(read, decodeImage, header.maxZoom, sea);
}
