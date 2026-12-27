// The sample shops, as test cases: what went wrong in each, and what there is to see. Their numbers come from the server.

import type { IconName } from "./components/ui";

export interface Sample {
  icon: IconName;
  problem: string;
  /** What happens if the seller goes all the way. */
  see: string;
  owner: string;
}
export const SAMPLES: Record<string, Sample> = {
  demo: { icon: "bag", problem: "Discounts, returns and delivery all cost more", see: "The full story: the smaller box works, and 3 orders were charged too much.", owner: "Kavita (owner)" },
  "shop-glass": { icon: "back", problem: "Too many items come back broken", see: "The smaller box saves on delivery but breaks more, so the goal isn't reached.", owner: "Imran (owner)" },
  "shop-linen": { icon: "tag", problem: "The discount is too big", see: "The box is already right, so there is no plan to say yes to.", owner: "Simran (owner)" },
  "shop-spice": { icon: "truck", problem: "Delivery got much more expensive", see: "The test has just begun, so most payments are still missing.", owner: "Thomas (owner)" },
  "shop-toys": { icon: "rupee", problem: "A good month: profit went up", see: "See what helped, and how to save a little more. No order was charged too much.", owner: "Lakshmi (owner)" },
};
export const FIRST_SHOP = "demo";
