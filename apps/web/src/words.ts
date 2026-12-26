// Plain names for the parts of an order's profit, and what the harder words mean.

import type { IconName } from "./components/ui";
import type { ComponentKey } from "./types";

export type WordId =
  | "profit_per_order" | "paid_orders" | "discount" | "returns" | "shipping" | "packaging" | "commission" | "fixedFee" | "cogs" | "listValue"
  | "single_order" | "goal" | "test" | "ticket" | "helper";

export const WORDS: Record<WordId, { word: string; meaning: string }> = {
  profit_per_order: { word: "Profit per order", meaning: "What is left in your hand from one order, after discounts, marketplace charges, delivery, packing, returns and the cost of the product. It is an average." },
  paid_orders: { word: "Orders you've been paid for", meaning: "Orders where the marketplace has finished its payment to you. Orders still waiting for payment are not counted, because their final charges can change." },
  discount: { word: "Discounts", meaning: "Money you gave up by selling below your listed price, for example in a festival sale." },
  returns: { word: "Returns", meaning: "What you lose when a buyer sends an item back: return delivery, and the item itself if it comes back damaged." },
  shipping: { word: "Delivery cost", meaning: "What the marketplace charges you to deliver the parcel. It depends on distance, weight and box size." },
  packaging: { word: "Packing cost", meaning: "The box and the material inside it." },
  commission: { word: "Commission", meaning: "The share of the selling price that the marketplace keeps." },
  fixedFee: { word: "Fixed fee", meaning: "A set charge the marketplace takes on every order." },
  cogs: { word: "Product cost", meaning: "What you pay to make or buy the item." },
  listValue: { word: "Listed price", meaning: "The price of the items before any discount." },
  single_order: { word: "Single orders", meaning: "Orders with only one piece in the parcel." },
  goal: { word: "Goal", meaning: "The saving the change must reach before we say it worked. The app sets it from the forecast." },
  test: { word: "Two-week test", meaning: "Every second single order goes in the new box and the rest stay in the old one. Both go out on the same days, so the comparison is fair." },
  ticket: { word: "Ticket", meaning: "A saved record of the plan you said yes to, with its own number." },
  helper: { word: "AI helper", meaning: "A computer program that does one job, such as writing the plan. It can't say yes for you." },
};

/** `up` and `down` say what happened to the seller's profit, not to the cost. */
export const COMPONENT_WORDS: Record<ComponentKey, { icon: IconName; down: string; up: string }> = {
  listValue: { icon: "rupee", down: "Lower listed value", up: "Higher listed value" },
  discount: { icon: "tag", down: "Bigger discounts", up: "Smaller discounts" },
  commission: { icon: "percent", down: "Higher commission", up: "Lower commission" },
  fixedFee: { icon: "receipt", down: "Higher fixed fee", up: "Lower fixed fee" },
  shipping: { icon: "truck", down: "Higher delivery cost", up: "Lower delivery cost" },
  packaging: { icon: "box", down: "Higher packing cost", up: "Lower packing cost" },
  cogs: { icon: "bag", down: "Higher product cost", up: "Lower product cost" },
  returns: { icon: "back", down: "More lost on returns", up: "Less lost on returns" },
};
