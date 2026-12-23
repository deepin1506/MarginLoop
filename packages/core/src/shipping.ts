import type { Box, RateRow, Zone } from "./types";

export const SLAB_KG = 0.5;

export function volumetricWeightKg(box: Box, divisor: number): number {
  return (box.lengthCm * box.widthCm * box.heightCm) / divisor;
}

/** Billed weight = max(dead weight, volumetric weight), rounded up to the next 0.5 kg slab. */
export function billedWeightKg(deadWeightKg: number, box: Box, divisor: number): number {
  const raw = Math.max(deadWeightKg, volumetricWeightKg(box, divisor));
  // Small epsilon guards against float noise such as 0.5000000001.
  return Math.ceil(raw / SLAB_KG - 1e-9) * SLAB_KG;
}

export function shippingRate(rates: RateRow[], zone: Zone, billedKg: number): number {
  const slabs = rates.filter((r) => r.zone === zone).sort((a, b) => a.maxKg - b.maxKg);
  const slab = slabs.find((r) => billedKg <= r.maxKg + 1e-9);
  if (!slab) {
    throw new Error(`No shipping slab for zone=${zone} at ${billedKg} kg`);
  }
  return slab.rateInr;
}

export function shippingCost(
  rates: RateRow[],
  zone: Zone,
  deadWeightKg: number,
  box: Box,
  divisor: number,
): { billedKg: number; rate: number } {
  const billedKg = billedWeightKg(deadWeightKg, box, divisor);
  return { billedKg, rate: shippingRate(rates, zone, billedKg) };
}
