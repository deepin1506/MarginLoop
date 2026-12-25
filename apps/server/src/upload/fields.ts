// The columns MarginLoop needs, described for the seller and for Gemini.

export const FIELD_KEYS = [
  "order_id", "order_date", "sku", "qty", "list_price", "selling_price", "zone", "box_code", "dead_weight_kg",
  "settlement_date", "status", "sale_amount", "commission", "fixed_fee", "shipping_fee", "reverse_shipping_fee",
  "refund_amount", "return_condition", "net_settlement",
] as const;
export type FieldKey = (typeof FIELD_KEYS)[number];

export interface Field {
  key: FieldKey;
  label: string;
  help: string;
  /**
   * What happens when the sheet has no such column.
   * required: the seller must pick one. ask: the seller types the answer. zero: read as ₹0, which the
   * net payout check then proves right or wrong. single: every row is the same product.
   */
  ifMissing: "required" | "ask" | "zero" | "single";
}

export const FIELDS: readonly Field[] = [
  { key: "order_id", label: "Order ID", help: "Unique ID of the order", ifMissing: "required" },
  { key: "order_date", label: "Order date", help: "When the buyer ordered", ifMissing: "required" },
  { key: "sku", label: "Product (SKU)", help: "Which product was sold", ifMissing: "single" },
  { key: "qty", label: "Quantity", help: "Units in the order", ifMissing: "required" },
  { key: "list_price", label: "List price", help: "Price or MRP of one unit before discount", ifMissing: "ask" },
  { key: "selling_price", label: "Selling price", help: "What the buyer paid for one unit", ifMissing: "required" },
  { key: "zone", label: "Delivery zone", help: "Local, regional or national delivery", ifMissing: "required" },
  { key: "box_code", label: "Box", help: "Which box the order shipped in", ifMissing: "ask" },
  { key: "dead_weight_kg", label: "Packed weight", help: "Actual weight of the packed parcel, not the billed or volumetric weight", ifMissing: "ask" },
  { key: "settlement_date", label: "Payout date", help: "When the marketplace settled the order", ifMissing: "required" },
  { key: "status", label: "Order outcome", help: "Whether the order was delivered or returned", ifMissing: "required" },
  { key: "sale_amount", label: "Sale amount", help: "Selling price × quantity for the order", ifMissing: "required" },
  { key: "commission", label: "Commission", help: "The marketplace's commission", ifMissing: "zero" },
  { key: "fixed_fee", label: "Fixed fee", help: "Fixed, closing or platform fee", ifMissing: "zero" },
  { key: "shipping_fee", label: "Shipping fee", help: "Forward shipping charged to the seller", ifMissing: "zero" },
  { key: "reverse_shipping_fee", label: "Return shipping fee", help: "Shipping charged for a return", ifMissing: "zero" },
  { key: "refund_amount", label: "Refund", help: "Amount refunded to the buyer", ifMissing: "zero" },
  { key: "return_condition", label: "Return condition", help: "Whether a returned item can be resold", ifMissing: "ask" },
  { key: "net_settlement", label: "Net payout", help: "What the marketplace finally paid for the order", ifMissing: "required" },
];

export const fieldLabel = (key: FieldKey) => FIELDS.find((f) => f.key === key)!.label;

/** Columns whose values must be translated into MarginLoop's own words. */
export const VALUE_FIELDS = ["zone", "status", "return_condition", "box_code"] as const;
export type ValueField = (typeof VALUE_FIELDS)[number];

export const ZONE_VALUES = ["local", "regional", "national"] as const;
/** pending: not settled yet. leave_out: cancelled and similar, counted and shown to the seller. */
export const STATUS_VALUES = ["delivered", "returned", "pending", "leave_out"] as const;
export const CONDITION_VALUES = ["restockable", "damaged", "none"] as const;

export type Mapping = Record<FieldKey, string | null>;
export type ValueMaps = Record<ValueField, Record<string, string>>;

export const emptyMapping = () => Object.fromEntries(FIELD_KEYS.map((k) => [k, null])) as Mapping;
export const emptyValueMaps = (): ValueMaps => ({ zone: {}, status: {}, return_condition: {}, box_code: {} });
