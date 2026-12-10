// The Moon's own canvas (docs/ARCHITECTURE.md, "The Moon"): a WebGL2 canvas,
// #moon, that draws the Moon as a sphere worked out per pixel. One triangle
// covers the window, cut (scissor) to the Moon's box; each pixel sends a ray
// from the camera, meets the Moon's sphere or not, and is left empty where the
// earth's sphere is nearer: so the Moon is in front of the earth or behind
// its edge exactly, pixel by pixel, with soft edges both ways. Its surface is
// NASA's colour map (moon-2k.webp, then moon-4k.webp for the close-up), its
// hills and craters a normal map (moon-relief-2k.webp) that shades the
// ground by the true Sun's light: 70 % Lommel-Seeliger (the flat-looking full
// Moon) and 30 % Lambert, plus a fill on the dark side. Plain grey until the
// pictures are in; a picture that fails to load leaves it grey, quietly.
//
// No WebGL2, or the context lost and not given back: `ok` is false, and the
// sky draws its flat grey Moon behind the earth instead (sky.ts).

import type { Mat3, Vec } from "./moonlogic";
import type { SkyView } from "./skylogic";

/** Where the pictures are served (window/build.mjs copies window/textures/ to dist/moon/). */
export const MOON_PICTURES = { "2k": "/assets/moon/moon-2k.webp", "4k": "/assets/moon/moon-4k.webp" } as const;
export const MOON_RELIEF = "/assets/moon/moon-relief-2k.webp";

export type MoonPicture = "none" | "2k" | "4k";

/** One frame: the view, the Moon's middle, its axes (the user's turn in them), the Sun, how strong, the dark side's fill. */
export interface MoonFrame {
  view: SkyView;
  centre: Vec;
  radius: number;
  body: Mat3;
  sun: Vec;
  opacity: number;
  fill: number;
  /** Device pixels per CSS pixel the canvas is drawn at. */
  ratio: number;
  /** The Moon's box in the window (CSS pixels), outside which nothing is drawn. */
  box: { left: number; top: number; right: number; bottom: number };
}

const VERTEX = `#version 300 es
void main() {
  // One triangle over the whole window: (-1, -1), (3, -1), (-1, 3).
  vec2 corner = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  gl_Position = vec4(corner, 0.0, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
out vec4 colour;
uniform vec2 u_size;        // the window, CSS pixels
uniform float u_ratio;      // device pixels per CSS pixel
uniform vec3 u_c, u_r, u_u; // the view's axes (skyView): to the window's middle, right, up
uniform float u_focal, u_k; // focal length (CSS pixels), the camera's distance (earth radii)
uniform vec3 u_moon;        // the Moon's middle (earth radii)
uniform float u_radius;
uniform mat3 u_body;        // columns: the Moon's own axes (to the earth, east, north), turned by the user
uniform vec3 u_sun;         // unit vector to the Sun
uniform float u_opacity;
uniform float u_fill;       // light on the dark side
uniform int u_mapped;       // 1: the colour map is in
uniform int u_relief;       // 1: the normal map is in
uniform sampler2D u_map;    // the colours, sRGB (read as linear light)
uniform sampler2D u_normal; // the ground's direction: east, north, up
const float PI = 3.14159265358979;
// The old flat Moon's #b8b8b3, in linear light: the sphere's colour until the map is in.
const vec3 GREY = vec3(0.4793, 0.4793, 0.4508);

vec3 encode(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}

void main() {
  vec2 px = vec2(gl_FragCoord.x, u_size.y * u_ratio - gl_FragCoord.y) / u_ratio;
  vec3 o = u_c * u_k;
  vec3 d = normalize(-u_c * u_focal + u_r * (px.x - 0.5 * u_size.x) - u_u * (px.y - 0.5 * u_size.y));
  // Device pixels a length of one earth radius spans at a distance of one along this ray.
  float toPixels = u_focal * u_ratio / max(dot(d, -u_c), 1e-3);
  // The Moon: the ray's nearest point to its middle, and where it meets its sphere (or, for a ray that passes by,
  // the nearest point of its edge: every pixel gets a place on it, so the texture's slopes are smooth to its rim).
  vec3 oc = o - u_moon;
  float along = -dot(d, oc);
  float off = sqrt(max(dot(oc, oc) - along * along, 0.0));
  float t = max(along - sqrt(max(u_radius * u_radius - off * off, 0.0)), 1e-4);
  vec3 n = normalize(o + d * t - u_moon);
  float cover = along > 0.0 ? clamp((u_radius - off) * toPixels / t + 0.5, 0.0, 1.0) : 0.0;
  // The earth, where it is nearer: its edge cuts the Moon, softly.
  float alongEarth = -dot(d, o);
  float offEarth = sqrt(max(dot(o, o) - alongEarth * alongEarth, 0.0));
  if (alongEarth > 0.0 && alongEarth < t) {
    cover *= 1.0 - clamp((1.0 - offEarth) * toPixels / alongEarth + 0.5, 0.0, 1.0);
  }
  // The place on the Moon: longitude 0 in the middle of the map, east to the right, north at the top.
  vec3 own = n * u_body;
  float lon = atan(own.y, own.x);
  float lat = asin(clamp(own.z, -1.0, 1.0));
  vec2 uv = vec2(0.5 + lon / (2.0 * PI), 0.5 - lat / PI);
  // The map's slopes across a pixel, unwrapped where 180 degrees is crossed (no seam line there).
  vec2 dx = dFdx(uv), dy = dFdy(uv);
  dx.x -= round(dx.x);
  dy.x -= round(dy.x);
  vec3 albedo = u_mapped == 1 ? textureGrad(u_map, uv, dx, dy).rgb : GREY;
  vec3 lit = n;
  if (u_relief == 1) {
    vec3 ground = textureGrad(u_normal, uv, dx, dy).rgb * 2.0 - 1.0;
    vec3 east = vec3(-sin(lon), cos(lon), 0.0);
    vec3 north = vec3(-sin(lat) * cos(lon), -sin(lat) * sin(lon), cos(lat));
    lit = u_body * normalize(ground.x * east + ground.y * north + ground.z * own);
  }
  // The Sun's light: Lommel-Seeliger (the flat full Moon) mixed with Lambert, over the ground as it faces. Past the
  // line between day and night the sphere itself is in shadow (a peak just past it may still catch the light).
  float sunUp = max(dot(lit, u_sun), 0.0);
  float seen = max(dot(lit, -d), 0.02);
  float light = mix(sunUp, 2.0 * sunUp / (sunUp + seen), 0.7) * smoothstep(-0.06, 0.03, dot(n, u_sun));
  float a = u_opacity * cover;
  // The fill brightens the dark side only: it gives way as the Sun's light comes in (the lit side keeps its contrast).
  colour = vec4(encode(albedo * (light + u_fill * (1.0 - min(light, 1.0)))) * a, a);
}`;

interface Program {
  program: WebGLProgram;
  at: Record<string, WebGLUniformLocation | null>;
}

const UNIFORMS = ["u_size", "u_ratio", "u_c", "u_r", "u_u", "u_focal", "u_k", "u_moon", "u_radius", "u_body", "u_sun",
  "u_opacity", "u_fill", "u_mapped", "u_relief", "u_map", "u_normal"];

export class MoonGL {
  readonly canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext | null = null;
  private program: Program | null = null;
  private lost = false;
  private colours: { "2k": WebGLTexture | null; "4k": WebGLTexture | null } = { "2k": null, "4k": null };
  private normal: WebGLTexture | null = null;
  /** Which pictures were asked for (to ask again after the context comes back) and which are on their way. */
  private wanted = new Set<"2k" | "4k" | "relief">();
  private loading = new Set<"2k" | "4k" | "relief">();
  /** Raised each time the context is made again: a picture that arrives for an older one is dropped. */
  private generation = 0;
  private anisotropy: { ext: EXT_texture_filter_anisotropic; most: number } | null = null;
  /** Drawn at 1x CSS pixels and never with the 4K map (a slow PC: docs/ARCHITECTURE.md, "Looking at the Moon"). */
  private plain = false;
  /** The largest texture this graphics card takes. */
  maxTexture = 0;

  /** `changed`: a picture came in, or the context was lost or came back (draw again, and maybe fall back). */
  constructor(private readonly changed: () => void) {
    this.canvas = document.createElement("canvas");
    this.canvas.id = "moon";
    this.canvas.setAttribute("aria-hidden", "true");
    this.canvas.tabIndex = -1;
    this.canvas.style.display = "none";
    this.canvas.addEventListener("webglcontextlost", (event) => {
      event.preventDefault();
      this.lost = true;
      this.forget();
      this.changed();
    });
    this.canvas.addEventListener("webglcontextrestored", () => {
      this.lost = false;
      if (this.start()) for (const which of this.wanted) this.fetch(which);
      this.changed();
    });
    this.start();
  }

  /** WebGL2 is here and working: the Moon is drawn on this canvas. */
  get ok(): boolean {
    return this.gl !== null && this.program !== null && !this.lost;
  }

  /** The colour map drawn now. */
  get picture(): MoonPicture {
    if (!this.ok) return "none";
    if (this.colours["4k"] && !this.plain) return "4k";
    return this.colours["2k"] ? "2k" : "none";
  }

  /** The normal map is in. */
  get relief(): boolean {
    return this.ok && this.normal !== null;
  }

  /** Asks for a picture (once): the 2K colours, the 4K colours, or the relief. */
  want(which: "2k" | "4k" | "relief"): void {
    if (which === "4k" && (this.plain || this.maxTexture < 4096)) return;
    if (this.wanted.has(which)) return;
    this.wanted.add(which);
    if (this.ok) this.fetch(which);
  }

  /** A slow PC (docs/ARCHITECTURE.md, "Looking at the Moon"): 1x pixels and the 2K map from now on. */
  makePlain(): void {
    if (this.plain) return;
    this.plain = true;
    this.wanted.delete("4k");
    const sharp = this.colours["4k"];
    if (sharp && this.gl) this.gl.deleteTexture(sharp);
    this.colours["4k"] = null;
  }

  get isPlain(): boolean {
    return this.plain;
  }

  /** Hides the canvas (nothing to draw: the Moon is off the window, faded out, or not on the ball). */
  hide(): void {
    this.canvas.style.display = "none";
  }

  get shown(): boolean {
    return this.canvas.style.display !== "none";
  }

  /** Draws one frame. The canvas is sized to the map's box (CSS pixels) and the ratio. */
  draw(frame: MoonFrame): void {
    const { gl, program } = this;
    if (!gl || !program || this.lost) return;
    const { view, ratio } = frame;
    const ratioNow = this.plain ? 1 : ratio;
    const across = Math.max(1, Math.round(view.width * ratioNow)), down = Math.max(1, Math.round(view.height * ratioNow));
    if (this.canvas.width !== across || this.canvas.height !== down) {
      this.canvas.width = across;
      this.canvas.height = down;
    }
    const width = `${view.width}px`, height = `${view.height}px`;
    if (this.canvas.style.width !== width) this.canvas.style.width = width;
    if (this.canvas.style.height !== height) this.canvas.style.height = height;
    this.canvas.style.display = "";
    gl.viewport(0, 0, across, down);
    gl.disable(gl.SCISSOR_TEST);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    // Only the Moon's box is worked out (in device pixels; WebGL counts rows from the bottom).
    const left = Math.max(0, Math.floor(frame.box.left * ratioNow));
    const right = Math.min(across, Math.ceil(frame.box.right * ratioNow));
    const top = Math.max(0, Math.floor(frame.box.top * ratioNow));
    const bottom = Math.min(down, Math.ceil(frame.box.bottom * ratioNow));
    if (right <= left || bottom <= top) return;
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(left, down - bottom, right - left, bottom - top);
    gl.useProgram(program.program);
    const at = program.at;
    gl.uniform2f(at.u_size!, view.width, view.height);
    gl.uniform1f(at.u_ratio!, across / view.width);
    gl.uniform3f(at.u_c!, view.cx, view.cy, view.cz);
    gl.uniform3f(at.u_r!, view.rx, view.ry, view.rz);
    gl.uniform3f(at.u_u!, view.ux, view.uy, view.uz);
    gl.uniform1f(at.u_focal!, view.focal);
    gl.uniform1f(at.u_k!, view.k);
    gl.uniform3f(at.u_moon!, ...frame.centre);
    gl.uniform1f(at.u_radius!, frame.radius);
    gl.uniformMatrix3fv(at.u_body!, false, frame.body);
    gl.uniform3f(at.u_sun!, ...frame.sun);
    gl.uniform1f(at.u_opacity!, frame.opacity);
    gl.uniform1f(at.u_fill!, frame.fill);
    const colours = (!this.plain && this.colours["4k"]) || this.colours["2k"];
    gl.uniform1i(at.u_mapped!, colours ? 1 : 0);
    gl.uniform1i(at.u_relief!, this.normal ? 1 : 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, colours);
    gl.uniform1i(at.u_map!, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.normal);
    gl.uniform1i(at.u_normal!, 1);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  // ------------------------------------------------------------------ inside

  /** Makes the context, the program and its settings (again after a loss). False: no WebGL2 here. */
  private start(): boolean {
    const gl = this.gl ?? this.canvas.getContext("webgl2", {
      alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false,
      preserveDrawingBuffer: false, powerPreference: "default",
    });
    if (!gl) {
      console.info("moon: no WebGL2 here; the Moon is drawn flat, behind the earth");
      return false;
    }
    this.gl = gl;
    this.generation++;
    this.colours = { "2k": null, "4k": null };
    this.normal = null;
    this.loading.clear();
    try {
      this.program = makeProgram(gl);
    } catch (error) {
      console.info("moon: the Moon's shader could not be made; it is drawn flat", error);
      this.program = null;
      return false;
    }
    this.maxTexture = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    const ext = gl.getExtension("EXT_texture_filter_anisotropic");
    this.anisotropy = ext ? { ext, most: Math.min(8, gl.getParameter(ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT) as number) } : null;
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    return true;
  }

  /** The context is gone: everything made in it is gone too. */
  private forget(): void {
    this.program = null;
    this.colours = { "2k": null, "4k": null };
    this.normal = null;
    this.loading.clear();
    this.generation++;
  }

  /** Fetches and decodes a picture, then puts it on the graphics card (swapped in whole: no blink). */
  private fetch(which: "2k" | "4k" | "relief"): void {
    if (this.loading.has(which)) return;
    this.loading.add(which);
    const generation = this.generation;
    const address = which === "relief" ? MOON_RELIEF : MOON_PICTURES[which];
    void (async () => {
      try {
        const reply = await fetch(address);
        if (!reply.ok) throw new Error(`${reply.status}`);
        const bitmap = await createImageBitmap(await reply.blob(), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
        if (generation !== this.generation || !this.ok) {
          bitmap.close();
          return;
        }
        if (which === "4k" && this.plain) {
          bitmap.close();
          return;
        }
        const texture = this.upload(bitmap, which !== "relief");
        bitmap.close();
        if (which === "relief") this.normal = texture;
        else this.colours[which] = texture;
        this.changed();
      } catch (error) {
        // A picture that cannot be had: the Moon stays as it is (grey, or the smaller map). No page error.
        if (generation === this.generation) console.info(`moon: ${address} could not be loaded`, error);
      } finally {
        if (generation === this.generation) this.loading.delete(which);
      }
    })();
  }

  private upload(bitmap: ImageBitmap, colours: boolean): WebGLTexture | null {
    const gl = this.gl!;
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    // The colours are sRGB: read as linear light, so that the light is worked out right and the small copies
    // (mipmaps) are averaged right. The relief is plain numbers.
    gl.texImage2D(gl.TEXTURE_2D, 0, colours ? gl.SRGB8_ALPHA8 : gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    if (this.anisotropy) gl.texParameterf(gl.TEXTURE_2D, this.anisotropy.ext.TEXTURE_MAX_ANISOTROPY_EXT, this.anisotropy.most);
    return texture;
  }
}

function makeProgram(gl: WebGL2RenderingContext): Program {
  const shader = (kind: number, source: string): WebGLShader => {
    const made = gl.createShader(kind);
    if (!made) throw new Error("no shader");
    gl.shaderSource(made, source);
    gl.compileShader(made);
    if (!gl.getShaderParameter(made, gl.COMPILE_STATUS) && !gl.isContextLost()) {
      throw new Error(gl.getShaderInfoLog(made) ?? "the shader did not compile");
    }
    return made;
  };
  const program = gl.createProgram();
  if (!program) throw new Error("no program");
  gl.attachShader(program, shader(gl.VERTEX_SHADER, VERTEX));
  gl.attachShader(program, shader(gl.FRAGMENT_SHADER, FRAGMENT));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
    throw new Error(gl.getProgramInfoLog(program) ?? "the shader did not link");
  }
  const at: Record<string, WebGLUniformLocation | null> = {};
  for (const name of UNIFORMS) at[name] = gl.getUniformLocation(program, name);
  return { program, at };
}
