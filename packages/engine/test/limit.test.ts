import { describe, expect, it } from "vitest";
import { limitSpeed } from "../src/index.js";

describe("tilt speed limit", () => {
  it("passes the target at the start and without a limit", () => {
    expect(limitSpeed(null, [10, 20], 30, 0.025)).toEqual([10, 20]);
    expect(limitSpeed([0, 0], [90, -90], 0, 0.025)).toEqual([90, -90]);
  });

  it("moves at most maxDps per second in both directions", () => {
    const r = limitSpeed([0, 0, 0], [90, -90, 0.5], 40, 0.025);
    expect(r[0]).toBeCloseTo(1);
    expect(r[1]).toBeCloseTo(-1);
    expect(r[2]).toBe(0.5);   // slower than the limit: unchanged
  });

  it("reaches a jump of 90° at 30 °/s after 3 s", () => {
    let p: number[] = [0];
    for (let t = 0; t < 119; t++) p = limitSpeed(p, [90], 30, 0.025);
    expect(p[0]).toBeLessThan(90);
    p = limitSpeed(p, [90], 30, 0.025);
    expect(p[0]).toBeCloseTo(90);
  });
});
