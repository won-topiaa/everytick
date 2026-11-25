import { sender } from "@/features/perps/server/sender";
import { json } from "@/features/perps/server/util";
export const dynamic = "force-dynamic";
export async function GET() { return json({ ...sender().stats(), unit: "ms from receipt: p50/p90 to confirmed; landed = first seen in a processed block" }); }
