import { describe, expect, it } from "vitest";
import { contributionWaterfall, decomposeByDimension } from "../src";

describe("contributionWaterfall", () => {
  it("bridges a hand-computed example exactly", () => {
    const defs = [
      { key: "revenue", label: "Revenue", sign: 1 },
      { key: "cost", label: "Cost", sign: -1 },
    ] as const;
    const wf = contributionWaterfall(defs, { revenue: 100, cost: 60 }, { revenue: 110, cost: 80 });
    expect(wf.start).toBe(40);
    expect(wf.end).toBe(30);
    expect(wf.steps.map((s) => s.delta)).toEqual([10, -20]);
    expect(wf.residual).toBe(0);
  });
});

describe("decomposeByDimension", () => {
  it("splits a change into mix and rate effects that add up", () => {
    // Base: 2 local @10, 2 national @20 → avg 15. Current: 1 local @10, 3 national @30 → avg 25.
    const base = [{ z: "local", v: 10 }, { z: "local", v: 10 }, { z: "national", v: 20 }, { z: "national", v: 20 }];
    const cur = [{ z: "local", v: 10 }, { z: "national", v: 30 }, { z: "national", v: 30 }, { z: "national", v: 30 }];
    const d = decomposeByDimension("zone", base, cur, (r) => r.v, (r) => r.z);
    expect(d.delta).toBe(10);
    const nat = d.segments.find((s) => s.segment === "national")!;
    const loc = d.segments.find((s) => s.segment === "local")!;
    expect(loc.mixEffect).toBeCloseTo(-2.5); // (0.25−0.5)×10
    expect(nat.mixEffect).toBeCloseTo(5); // (0.75−0.5)×20
    expect(nat.rateEffect).toBeCloseTo(7.5); // 0.75×(30−20)
    expect(Math.abs(d.residual)).toBeLessThan(1e-12);
  });

  it("attributes a segment present in only one period to mix", () => {
    const d = decomposeByDimension("zone", [{ z: "a", v: 10 }], [{ z: "a", v: 10 }, { z: "b", v: 30 }], (r) => r.v, (r) => r.z);
    const b = d.segments.find((s) => s.segment === "b")!;
    expect(b.rateEffect).toBe(0);
    expect(b.mixEffect).toBeCloseTo(15);
    expect(Math.abs(d.residual)).toBeLessThan(1e-12);
  });
});
