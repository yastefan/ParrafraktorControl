import { describe, expect, it } from "vitest";
import { PARAMETER_DEFAULTS, tiltDegrees } from "@parrafraktor/engine";
import { checkPresets, checkSettings } from "@parrafraktor/protocol";
import { Controller } from "../src/controller.js";
import { Ticker } from "../src/ticker.js";

// Ticker with a test output; returns the tilt of mirror 0 per step
function setup(tiltSpeedMax: number) {
  const c = new Controller({ ...PARAMETER_DEFAULTS, amplitude: 0 }, checkSettings({ tiltSpeedMax, ueberblendungS: 0 }), checkPresets([]));
  let last: ReadonlyMap<number, Uint8Array> | null = null;
  const output = { name: "test", send: (u: ReadonlyMap<number, Uint8Array>) => { last = new Map(u); }, release() {}, close: async () => {}, status: () => ({ name: "", art: "ausgabe" as const, zustand: "aktiv" as const, text: "" }) };
  const t = new Ticker(c, { outputs: () => [output], maListener: () => null });
  const step = (dt: number): number => {
    (t as unknown as { step(dt: number): void }).step(dt);
    const u = last!.get(1)!;
    return tiltDegrees((u[0]! << 8) | u[1]!);
  };
  return { c, step };
}

describe("ticker: tilt speed limit", () => {
  it("follows an offset jump at most at the set speed", () => {
    const { c, step } = setup(20);
    c.setTakeover(true);
    expect(step(0.025)).toBeCloseTo(0, 1);
    c.set({ offset: 90 });
    expect(step(0.025)).toBeCloseTo(0.5, 1);
    for (let i = 0; i < 39; i++) step(0.025);
    expect(step(0.025)).toBeCloseTo(20.5, 1);
  });

  it("jumps without a limit, and switching it on later does not jump", () => {
    const { c, step } = setup(0);
    c.setTakeover(true);
    step(0.025);
    c.set({ offset: 90 });
    expect(step(0.025)).toBeCloseTo(90, 1);
    c.setSettings({ tiltSpeedMax: 10 });
    c.set({ offset: 0 });
    expect(step(0.1)).toBeCloseTo(89, 1);
  });
});
