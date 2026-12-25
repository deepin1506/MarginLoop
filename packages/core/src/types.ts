// Domain types for MarginLoop. All money values are INR (rupees, 2 decimals).

export type Zone = "local" | "regional" | "national";
export const ZONES: readonly Zone[] = ["local", "regional", "national"];

export interface Order {
  orderId: string;
  orderDate: string; // YYYY-MM-DD
  sku: string;
  qty: number;
  listPrice: number; // per unit, before discount
  sellingPrice: number; // per unit, what the buyer paid
  zone: Zone;
  boxCode: string;
  deadWeightKg: number; // packed weight of the shipment
}

export type SettlementStatus = "delivered" | "returned";
export type ReturnCondition = "" | "restockable" | "damaged";

/** One marketplace settlement line per order. Fees are positive amounts debited from the seller. */
export interface SettlementRow {
  orderId: string;
  settlementDate: string;
  status: SettlementStatus;
  saleAmount: number;
  commission: number;
  fixedFee: number;
  shippingFee: number;
  reverseShippingFee: number;
  refundAmount: number;
  returnCondition: ReturnCondition;
  netSettlement: number;
}

export interface Box {
  boxCode: string;
  description: string;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
  costInr: number; // seller's packaging cost per shipment (box + filler/insert)
  tareKg: number; // weight of the empty box with filler/insert
  maxUnits: number;
}

/** Shipping slab: shipments with billed weight <= maxKg in this zone pay rateInr. */
export interface RateRow {
  zone: Zone;
  maxKg: number;
  rateInr: number;
}

export interface Sku {
  sku: string;
  title: string;
  unitCostInr: number;
}

export interface Seller {
  sellerId: string;
  name: string;
  city: string;
  synthetic: boolean; // true for the demo seller, false for an uploaded sheet
  note: string;
}

export interface PeriodInput {
  id: string;
  label: string;
  from: string;
  to: string;
  orders: Order[];
  settlements: SettlementRow[];
}

export interface Dataset {
  seller: Seller;
  sku: Sku;
  boxes: Box[];
  rates: RateRow[];
  volumetricDivisor: number;
  baseline: PeriodInput; // P1
  current: PeriodInput; // P2
  trial?: PeriodInput; // later settlement, loaded on demand
  control?: PeriodInput; // same dates as the trial, kept in the old box
  trialConfig: {
    fromBox: string;
    toBox: string;
    startDate: string;
    settlementAsOf: string;
  };
}
