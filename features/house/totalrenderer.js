/**
 * The Ticking renderer for a running total (the house's fees earned): our pane layout with no volume pane. A total
 * has no volume, and the engine's volume band wrote "Volume · USD" over an empty strip; the price plot takes the
 * band's room, and the band is placed below the canvas, where what the engine draws for it is not seen.
 */
import { PanedRenderer } from "@/features/charts/panedrenderer";

export class TotalRenderer extends PanedRenderer {
  scene(...args) {
    const s = super.scene(...args);
    const top = s.top, bottom = s.volumeBottom, plotH = bottom - top;
    const scale = s.log ? Math.log : (v) => v, back = s.log ? Math.exp : (v) => v;
    return {
      ...s, bottom, plotH, volumeTop: s.h + 50, volumeBottom: s.h + 60,
      y: (price) => top + (s.max - scale(Math.max(price, Number.MIN_VALUE))) / (s.max - s.min) * plotH,
      priceAt: (py) => back(s.max - (py - top) / plotH * (s.max - s.min)),
    };
  }
}
