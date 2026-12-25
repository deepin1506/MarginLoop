// Writes two marketplace-style .xlsx files from the demo fixtures, for trying out and testing sheet upload.
// Same orders and amounts as the demo, but with title rows and unfamiliar column names. All synthetic,
// buyer names included. The unit cost (₹150) isn't in the sheets, because marketplaces don't know it.

import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import writeExcelFile from "write-excel-file/node";
import { parseOrders, parseSettlements } from "../packages/core/src/dataset";

const FIXTURES = join(import.meta.dirname, "..", "fixtures");
const OUT = join(FIXTURES, "upload-samples");
const read = (f: string) => readFileSync(join(FIXTURES, f), "utf8");

const ZONE = { local: "Within City", regional: "Within Zone", national: "Rest of India" };
const OUTCOME = { delivered: "Delivered", returned: "Customer Return" };
const QUALITY = { "": "", restockable: "Good", damaged: "Damaged" };
const FIRST = ["Aarohi", "Vihaan", "Meher", "Kabir", "Ishita", "Rohan", "Zoya", "Dev"];
const LAST = ["Testwala", "Samplekar", "Demopuri", "Mockani", "Fakelal"];

const date = (iso: string) => ({ value: new Date(`${iso}T00:00:00Z`), type: Date, format: "dd-mmm-yyyy" });

mkdirSync(OUT, { recursive: true });
for (const [month, name] of [["2026-09", "september"], ["2026-10", "october"]] as const) {
  const orders = parseOrders("orders", read(`orders_${month}.csv`));
  const settled = new Map(parseSettlements("settlement", read(`settlement_${month}.csv`)).map((s) => [s.orderId, s]));
  const header = [
    "Order Item ID", "Order Date", "Buyer Name", "Product Code", "Units", "MRP (Rs.)", "Customer Price (Rs.)", "Delivery Region",
    "Carton Used", "Packed Weight (kg)", "Payout Date", "Final Outcome", "Invoice Value (Rs.)", "Marketplace Fee (Rs.)",
    "Closing Fee (Rs.)", "Courier Charges (Rs.)", "Return Courier Charges (Rs.)", "Refunded to Buyer (Rs.)", "Return Quality", "Net Payout (Rs.)",
  ];
  const rows = orders.map((o, i) => {
    const s = settled.get(o.orderId)!;
    return [
      o.orderId, date(o.orderDate), `${FIRST[i % FIRST.length]} ${LAST[i % LAST.length]}`, o.sku, o.qty, o.listPrice, o.sellingPrice, ZONE[o.zone],
      o.boxCode, o.deadWeightKg, date(s.settlementDate), OUTCOME[s.status], s.saleAmount, s.commission,
      s.fixedFee, s.shippingFee, s.reverseShippingFee, s.refundAmount, QUALITY[s.returnCondition] || null, s.netSettlement,
    ];
  });
  const file = join(OUT, `sample-${name}.xlsx`);
  await writeExcelFile([
    { sheet: "Read me", data: [["Synthetic sample for MarginLoop. Not real orders."]] },
    { sheet: "Orders", data: [["Order and payout report (synthetic sample)"], [`Month: ${month}`], [], header, ...rows] },
  ] as never).toFile(file);
  console.log(`${file}: ${rows.length} orders`);
}
