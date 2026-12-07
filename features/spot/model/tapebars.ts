import { foldTrimmed, type Bar } from "../../charts/server/bars.ts";
import { joinBars } from "../../charts/model/joinbars.ts";
import type { TapePrint } from "./tapeparse.ts";

/** Only pool-priced, admitted tape prints may override reference history. Coverage is in milliseconds. */
export function tapeBars(prints: TapePrint[], interval: number, history: Bar[] = [], coverFrom = 0): Bar[] {
  const own = foldTrimmed(prints.map((p) => ({
    id: p.id, time: Math.floor(p.time / 1000), price: p.price,
    base: p.base, quote: p.quote, side: p.side,
  })), interval);
  const wholeFrom = coverFrom ? Math.ceil(coverFrom / 1000 / interval) * interval : 0;
  return joinBars(own, history, wholeFrom, interval);
}
