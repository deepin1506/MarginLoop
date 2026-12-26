import type { BoxForecast } from "./types";

/** Whether there's a change worth suggesting. The server turns these cases down too, so the screens don't promise a plan it won't write. */
export function fixState(f: BoxForecast): "worth_trying" | "no_saving" | "too_few" {
  if (f.eligibleOrders < 3) return "too_few";
  return f.target.minSavingsPerOrder >= 1 ? "worth_trying" : "no_saving";
}
