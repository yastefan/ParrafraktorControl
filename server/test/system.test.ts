import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PARAMETER_DEFAULTS } from "@parrafraktor/engine";
import { SETTINGS_DEFAULTS, checkPresets } from "@parrafraktor/protocol";
import { HOLD_MS, MAIN, OUTPUT_KEYS, SETTINGS_KEYS, SYSTEM_KEYS } from "../src/input/streamdeck/layout.js";
import { StreamDeckModule } from "../src/input/streamdeck/index.js";
import { NETWORK_DEFAULTS, type Network, type NetworkStatus, type NetworkWish } from "../src/network.js";
import { parseUpdateFile, readUpdateState, type UpdateState, type Updater } from "../src/update.js";
import { Controller } from "../src/controller.js";

vi.mock("../src/log.js", () => ({ log: () => {}, errorText: (e: unknown) => String(e) }));

describe("update state files", () => {
  it("reads KEY=value written with printf %q", () => {
    expect(parseUpdateFile("U_PHASE=working\nU_ERROR=apt\\ failed\;\\ build\nU_STARTED=2026-12-01\\ 10:00:00\nU_X=$'a\\nb'\nnoise\n"))
      .toEqual({ U_PHASE: "working", U_ERROR: "apt failed; build", U_STARTED: "2026-12-01 10:00:00", U_X: "a b" });
  });

  it("state wins over last, nothing without files", () => {
    const dir = mkdtempSync(join(tmpdir(), "pf-update-"));
    expect(readUpdateState(dir)).toBeNull();
    writeFileSync(join(dir, "last"), "U_PHASE=done\nU_RESULT=ok\nU_FINISHED=2026-12-01\\ 10:00:00\nU_NEW_REV=abc1234\n");
    expect(readUpdateState(dir)).toMatchObject({ running: false, result: "ok", finished: "2026-12-01 10:00:00", newRev: "abc1234" });
    writeFileSync(join(dir, "state"), "U_PHASE=working\n");
    expect(readUpdateState(dir)).toMatchObject({ running: true, phase: "working", result: "" });
  });
});

class FakeNetwork implements Network {
  code = "2468";
  wish: NetworkWish = structuredClone(NETWORK_DEFAULTS) as NetworkWish;
  status: NetworkStatus = { cable: true, lanAddresses: ["2.0.0.50/8"], apOn: true, dhcpActive: false };
  applying = false;
  message = "";
  async refresh(): Promise<void> {}
  async set(w: NetworkWish): Promise<void> { this.wish = w; }
}

class FakeUpdater implements Updater {
  available = true;
  starting = false;
  message = "";
  state: UpdateState | null = null;
  version = "abc1234";
  starts = 0;
  refresh(): void {}
  async start(): Promise<void> { this.starts++; this.message = "started"; }
}

interface DeckInternals {
  menu: string;
  system: { menu: string };
  keyDown(k: number): void;
  keyUp(k: number): void;
  turn(i: number, steps: number): void;
  encoderDown(i: number): void;
  encoderUp(i: number): void;
  swipe(from: number, dx: number): void;
  keyContent(k: number): { title: string; below?: string };
  fields(): { title: string; value: string }[];
  close(): Promise<void>;
}

describe("system menu on the Stream Deck", () => {
  let s: Controller, updater: FakeUpdater, deck: DeckInternals;
  beforeEach(() => {
    vi.useFakeTimers();
    s = new Controller({ ...PARAMETER_DEFAULTS }, structuredClone(SETTINGS_DEFAULTS), checkPresets([]));
    updater = new FakeUpdater();
    deck = new StreamDeckModule(s, new FakeNetwork(), updater) as unknown as DeckInternals;
    // into the system menu: combination and code 2468
    deck.keyDown(MAIN.output);
    deck.keyDown(MAIN.ordering);
    vi.advanceTimersByTime(HOLD_MS.network);
    deck.keyUp(MAIN.ordering);
    deck.keyUp(MAIN.output);
    tap(1, 3, 5, 7);
  });
  afterEach(async () => {
    await deck.close();
    vi.useRealTimers();
  });

  function tap(...keys: number[]) { keys.forEach((k) => { deck.keyDown(k); deck.keyUp(k); }); }
  // slow turn (turning fast counts several steps per detent)
  const turn = (i: number, steps: number) => { vi.advanceTimersByTime(100); deck.turn(i, steps); };
  const hold = (k: number, ms: number) => { deck.keyDown(k); vi.advanceTimersByTime(ms); deck.keyUp(k); };
  const values = () => deck.fields().map((f) => f.value);

  it("overview: LAN, Wi-Fi, outputs, version", () => {
    expect(deck.menu).toBe("system");
    expect(values()).toEqual(["2.0.0.50/8", "on", "Art-Net", "abc1234"]);
  });

  it("update only by holding 2 s", async () => {
    tap(SYSTEM_KEYS.update);
    hold(SYSTEM_KEYS.update, HOLD_MS.update - 100);
    expect(updater.starts).toBe(0);
    hold(SYSTEM_KEYS.update, HOLD_MS.update);
    await vi.advanceTimersByTimeAsync(0);
    expect(updater.starts).toBe(1);
    expect(deck.keyContent(SYSTEM_KEYS.update).below).toBe("rebooting …");
  });

  it("no update while one runs or without the helper", () => {
    updater.state = { running: true, phase: "working", result: "", finished: "", error: "", newRev: "" };
    hold(SYSTEM_KEYS.update, HOLD_MS.update);
    expect(deck.keyContent(SYSTEM_KEYS.updateState).below).toBe("running: working");
    updater.state = null;
    updater.available = false;
    hold(SYSTEM_KEYS.update, HOLD_MS.update);
    expect(updater.starts).toBe(0);
    expect(deck.keyContent(SYSTEM_KEYS.update).below).toBe("not set up");
  });

  it("settings: encoders change at once, pressing sets the default, pages by key and swipe", () => {
    tap(SYSTEM_KEYS.settings);
    expect(deck.system.menu).toBe("settings");
    turn(0, 5);                       // crossfade 2 s + 5 × 0.1
    turn(1, 3);                       // tilt speed 0 + 3
    expect(s.settings.ueberblendungS).toBe(2.5);
    expect(s.settings.tiltSpeedMax).toBe(3);
    expect(values()).toEqual(["2.5 s", "3°/s", "5.7 rpm", ""]);
    turn(1, -10);
    expect(s.settings.tiltSpeedMax).toBe(0);   // not below 0
    deck.encoderDown(0); deck.encoderUp(0);
    expect(s.settings.ueberblendungS).toBe(SETTINGS_DEFAULTS.ueberblendungS);
    tap(SETTINGS_KEYS.impulses);
    turn(0, -10);
    expect(s.settings.flash.auf).toBe(80);
    deck.swipe(0.8, -0.3);                 // next page: layout
    turn(2, 1);
    expect(s.settings.aufbau.drehung).toEqual([0, 45, 91]);
    tap(SETTINGS_KEYS.arrangement);
    expect(s.settings.aufbau.anordnung).toBe("hintereinander");
  });

  it("settings: autostart only by holding", () => {
    tap(SYSTEM_KEYS.settings);
    tap(SETTINGS_KEYS.autostartOutput);
    expect(s.settings.autostart.output).toBe(false);
    hold(SETTINGS_KEYS.autostartOutput, HOLD_MS.output);
    expect(s.settings.autostart.output).toBe(true);
    hold(SETTINGS_KEYS.autostartAuto, HOLD_MS.output);
    expect(s.settings.autostart.auto).toBe(true);
  });

  it("output: switches at once, patch only on Apply", () => {
    tap(SYSTEM_KEYS.output);
    tap(OUTPUT_KEYS.sacn, OUTPUT_KEYS.record);
    expect(s.settings.sacn.an).toBe(true);
    expect(s.settings.scenes.record).toBe(true);
    turn(1, 2);                       // element 2: 38 → 40
    turn(3, 1);                       // universe of all: 2
    expect(s.settings.patch[1]!.adresse).toBe(38);
    expect(values()).toEqual(["1", "40", "75", "2"]);
    expect(deck.keyContent(OUTPUT_KEYS.patch).below).toBe("overlap!");   // 40 + 37 > 75
    tap(OUTPUT_KEYS.reset);
    expect(values()).toEqual(["1", "38", "75", "1"]);
    turn(3, 1);
    tap(OUTPUT_KEYS.apply);
    expect(s.settings.patch.map((e) => e.universe)).toEqual([2, 2, 2]);
    expect(deck.keyContent(OUTPUT_KEYS.apply).below).toBe("no changes");
  });
});
