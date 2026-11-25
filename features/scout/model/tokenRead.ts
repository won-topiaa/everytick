import type { Token } from "../../spot/server/tokens";
import type { Intel } from "./intel";

type Facts = Pick<Token, "symbol" | "price" | "liquidity" | "change1h" | "vol1h" | "top10_pct" | "holders" | "mintRenounced" | "freezeRenounced" | "curve">;
const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 2 });
const known = (n: number | null): n is number => n != null && Number.isFinite(n);

/** Volume is normalized to zero when upstream omits it. Only a positive value is evidence of turnover. */
export function tokenRead(t: Facts, intel: Intel | null, ko = false): string | null {
  const rows: string[] = [];
  if (known(t.change1h)) {
    const move = (t.change1h > 0 ? "+" : "") + t.change1h.toFixed(2) + "%";
    rows.push(ko ? `1시간 가격 변동은 ${move}입니다.` : `The 1h price change is ${move}.`);
  }
  if (known(t.liquidity)) rows.push(ko ? `집계된 유동성은 ${usd.format(t.liquidity)}입니다.` : `Reported liquidity is ${usd.format(t.liquidity)}.`);
  else if (t.vol1h > 0) rows.push(ko ? `지난 1시간 거래대금은 ${usd.format(t.vol1h)}입니다.` : `Reported 1h volume is ${usd.format(t.vol1h)}.`);
  if (t.mintRenounced === false) rows.push(ko ? "추가 발행 권한이 활성화돼 있습니다." : "The mint authority can still issue more tokens.");
  if (t.freezeRenounced === false) rows.push(ko ? "동결 권한이 활성화돼 있습니다." : "The freeze authority can still freeze token accounts.");
  if (intel?.coverage === "launch" && known(intel.insiders.nowPct)) {
    const pct = intel.insiders.nowPct.toFixed(1) + "%";
    rows.push(ko ? `출시 분석에서 식별한 내부자 지갑의 보유 비중은 ${pct}입니다.` : `Wallets identified as insiders in the launch audit hold ${pct} of supply.`);
  } else if (known(t.top10_pct)) {
    const pct = t.top10_pct.toFixed(1) + "%";
    rows.push(ko ? `상위 10개 주소가 공급량의 ${pct}를 보유합니다.` : `The top 10 addresses hold ${pct} of supply.`);
  } else if (known(t.holders)) {
    const count = t.holders.toLocaleString("en-US");
    rows.push(ko ? `집계된 보유 주소는 ${count}개입니다.` : `There are ${count} reported holder addresses.`);
  }
  if (!rows.length && known(t.price) && t.price > 0) {
    const price = "$" + t.price.toLocaleString("en-US", { maximumSignificantDigits: 6 });
    rows.push(ko ? `집계된 가격은 ${price}입니다.` : `The reported price is ${price}.`);
  }
  if (!rows.length && known(t.curve)) {
    const pct = (100 * t.curve).toFixed(1) + "%";
    rows.push(ko ? `본딩 커브 진행률은 ${pct}입니다.` : `The bonding curve is ${pct} complete.`);
  }
  return rows.length ? t.symbol + " · " + rows.join(" ") : null;
}
