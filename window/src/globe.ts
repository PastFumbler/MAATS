// deck.gl on the globe (docs/ARCHITECTURE.md, "Globe", "The spike"). deck.gl
// 9.4.2 hides a dot, icon or letter that faces the viewer (billboard) and
// whose anchor lies behind the ball by itself, so every ScatterplotLayer
// carries `billboard: true` (a flat circle is also squeezed to nothing towards
// the edge of the ball). A line (PathLayer) has no such test: every PathLayer
// carries FAR_SIDE, which leaves out each piece of the line that lies behind
// the ball. On the flat map deck.gl's own test is always false: nothing changes.

import { LayerExtension } from "@deck.gl/core";

class FarSideExtension extends LayerExtension {
  static override extensionName = "FarSideExtension";

  override getShaders(): unknown {
    return {
      inject: {
        // Worked out per point (in deck.gl's own space, where the camera is), carried to each pixel.
        "vs:#decl": "out float maatsFarSide;",
        "vs:DECKGL_FILTER_GL_POSITION": "maatsFarSide = project_globe_is_occluded(geometry.position.xyz) ? 1.0 : 0.0;",
        "fs:#decl": "in float maatsFarSide;",
        "fs:#main-start": "if (maatsFarSide > 0.5) discard;",
      },
    };
  }
}

/** For the `extensions` of every PathLayer: the same one each time, so that deck.gl keeps one program. */
export const FAR_SIDE = [new FarSideExtension()];
