// System menu of the Stream Deck (only on the Pi, behind the code): network, settings, output and
// the update. Layout in layout.ts. The Stream Deck module hands keys, encoders and the strip over
// while its menu is "system"; this class keeps the submenu and the drafts.
import { CHANNELS_PER_ELEMENT, type PatchElement } from "@parrafraktor/engine";
import { LIMITS, SETTINGS_DEFAULTS, patchWarning, type Settings } from "@parrafraktor/protocol";
import { PREFIXES, sameWish, formatAddress, type Network, type NetworkWish } from "../../network.js";
import type { Updater } from "../../update.js";
import type { Controller } from "../../controller.js";
import {
  HOLD_MS, NETWORK_KEYS, OUTPUT_KEYS, SETTINGS_KEYS, SYSTEM_KEYS, type Action, type SystemMenu,
} from "./layout.js";
import { COLOR, TONE, type Field, type Hue, type KeyContent } from "./images.js";

const REFRESH_MS = 2000;

// An encoder for one setting
interface SettingEncoder {
  short: string;
  limits: { min: number; max: number };
  step: number;      // per detent
  fast: number;      // per detent when turning fast
  get(e: Settings): number;
  part(e: Settings, v: number): Partial<Settings>;
  format(v: number): string;
}

const rotation = (k: number): SettingEncoder => ({
  short: `Rot. ${k + 1}`, limits: LIMITS.drehung, step: 1, fast: 15,
  get: (e) => e.aufbau.drehung[k] ?? 0,
  part: (e, v) => ({ aufbau: { ...e.aufbau, drehung: e.aufbau.drehung.map((d, i) => (i === k ? v : d)) } }),
  format: (v) => `${v}°`,
});

export type SettingsPage = "motion" | "impulses" | "layout";
export const SETTINGS_PAGES: readonly SettingsPage[] = ["motion", "impulses", "layout"];
const PAGE_NAME: Record<SettingsPage, string> = { motion: "Motion", impulses: "Impulses", layout: "Layout" };

export const SETTING_ENCODERS: Record<SettingsPage, SettingEncoder[]> = {
  motion: [
    {
      short: "Crossfade", limits: LIMITS.ueberblendungS, step: 0.1, fast: 1,
      get: (e) => e.ueberblendungS, part: (_, v) => ({ ueberblendungS: v }),
      format: (v) => (v === 0 ? "jump" : `${v.toFixed(1)} s`),
    },
    {
      short: "Tilt max.", limits: LIMITS.tiltSpeedMax, step: 1, fast: 10,
      get: (e) => e.tiltSpeedMax, part: (_, v) => ({ tiltSpeedMax: v }),
      format: (v) => (v === 0 ? "off" : `${v}°/s`),
    },
    {
      short: "Rotate max.", limits: LIMITS.rotateMaxUpm, step: 0.1, fast: 1,
      get: (e) => e.rotateMaxUpm, part: (_, v) => ({ rotateMaxUpm: v }),
      format: (v) => `${v.toFixed(1)} rpm`,
    },
  ],
  impulses: [
    {
      short: "Open", limits: LIMITS.tilt, step: 1, fast: 10,
      get: (e) => e.flash.auf, part: (e, v) => ({ flash: { ...e.flash, auf: v } }), format: (v) => `${v}°`,
    },
    {
      short: "Close", limits: LIMITS.tilt, step: 1, fast: 10,
      get: (e) => e.flash.zu, part: (e, v) => ({ flash: { ...e.flash, zu: v } }), format: (v) => `${v}°`,
    },
  ],
  layout: [rotation(0), rotation(1), rotation(2)],
};

const clamp = (v: number, l: { min: number; max: number }) => Math.min(l.max, Math.max(l.min, v));
// avoid 0.30000000000000004 from adding tenths
const round = (v: number, step: number) => (step < 1 ? Math.round(v * 10) / 10 : Math.round(v));

const samePatch = (a: readonly PatchElement[], b: readonly PatchElement[]) => JSON.stringify(a) === JSON.stringify(b);
const universesText = (p: readonly PatchElement[]) =>
  new Set(p.map((e) => e.universe)).size === 1 ? String(p[0]!.universe) : p.map((e) => e.universe).join("·");

export class SystemMenus {
  menu: SystemMenu = "system";
  private settingsPage: SettingsPage = "motion";
  private networkDraft: NetworkWish | null = null;
  private patchDraft: PatchElement[] | null = null;
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly controller: Controller,
    private readonly network: Network,
    private readonly updater: Updater | null,
    private readonly redraw: () => void,
    private readonly leave: () => void,
  ) {}

  // Entering the system menu (after the code): status of network and update every 2 s
  enter(): void {
    this.open("system");
    this.stop();
    const refresh = () => {
      this.updater?.refresh();
      void this.network.refresh().then(() => this.redraw(), () => {});
    };
    refresh();
    this.timer = setInterval(refresh, REFRESH_MS);
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  private open(menu: SystemMenu): void {
    this.menu = menu;
    this.networkDraft = menu === "network" ? structuredClone(this.network.wish) : null;
    this.patchDraft = menu === "output" ? structuredClone(this.controller.settings.patch) : null;
  }

  private setSettings(part: Partial<Settings>): void {
    this.controller.setSettings(part);
  }

  // ---------- keys ----------

  action(key: number): Action | undefined {
    switch (this.menu) {
      case "system": return this.systemAction(key);
      case "network": return this.networkAction(key);
      case "settings": return this.settingsAction(key);
      case "output": return this.outputAction(key);
    }
  }

  private systemAction(key: number): Action | undefined {
    switch (key) {
      case SYSTEM_KEYS.network: return { tap: () => this.open("network") };
      case SYSTEM_KEYS.settings: return { tap: () => this.open("settings") };
      case SYSTEM_KEYS.output: return { tap: () => this.open("output") };
      case SYSTEM_KEYS.update: {
        const u = this.updater;
        if (!u?.available || u.starting || u.state?.running) return undefined;
        return { hold: { ms: HOLD_MS.update, run: () => void u.start().then(() => this.redraw()) } };
      }
      case SYSTEM_KEYS.back: return { tap: () => { this.stop(); this.leave(); } };
      default: return undefined;
    }
  }

  private networkAction(key: number): Action | undefined {
    const network = this.network, e = this.networkDraft;
    if (!e) return undefined;
    switch (key) {
      case NETWORK_KEYS.wifi: return { tap: () => { e.ap = !e.ap; } };
      case NETWORK_KEYS.lan: return { tap: () => { e.lan.modus = e.lan.modus === "dhcp" ? "fest" : "dhcp"; } };
      case NETWORK_KEYS.prefix: return {
        tap: () => {
          const i = (PREFIXES as readonly number[]).indexOf(e.lan.praefix);
          e.lan.praefix = PREFIXES[(i + 1) % PREFIXES.length]!;
        },
      };
      case NETWORK_KEYS.apply: return {
        tap: () => {
          if (network.applying || sameWish(e, network.wish)) return;
          void network.set(structuredClone(e)).then(() => {
            if (this.menu === "network") this.networkDraft = structuredClone(network.wish);
            this.redraw();
          });
        },
      };
      case NETWORK_KEYS.back: return { tap: () => this.open("system") };
      case NETWORK_KEYS.reset: return { tap: () => { this.networkDraft = structuredClone(network.wish); } };
      default: return undefined;
    }
  }

  private settingsAction(key: number): Action | undefined {
    const e = this.controller.settings;
    switch (key) {
      case SETTINGS_KEYS.motion: return { tap: () => { this.settingsPage = "motion"; } };
      case SETTINGS_KEYS.impulses: return { tap: () => { this.settingsPage = "impulses"; } };
      case SETTINGS_KEYS.layout: return { tap: () => { this.settingsPage = "layout"; } };
      case SETTINGS_KEYS.arrangement: return {
        tap: () => this.setSettings({ aufbau: { ...e.aufbau, anordnung: e.aufbau.anordnung === "reihe" ? "hintereinander" : "reihe" } }),
      };
      // safety settings: only by holding, like Output
      case SETTINGS_KEYS.autostartOutput: return {
        hold: { ms: HOLD_MS.output, run: () => this.setSettings({ autostart: { ...this.controller.settings.autostart, output: !this.controller.settings.autostart.output } }) },
      };
      case SETTINGS_KEYS.autostartAuto: return {
        hold: { ms: HOLD_MS.output, run: () => this.setSettings({ autostart: { ...this.controller.settings.autostart, auto: !this.controller.settings.autostart.auto } }) },
      };
      case SETTINGS_KEYS.back: return { tap: () => this.open("system") };
      default: return undefined;
    }
  }

  private outputAction(key: number): Action | undefined {
    const e = this.controller.settings, d = this.patchDraft;
    switch (key) {
      case OUTPUT_KEYS.artnet: return { tap: () => this.setSettings({ artnet: { ...e.artnet, an: !e.artnet.an } }) };
      case OUTPUT_KEYS.sacn: return { tap: () => this.setSettings({ sacn: { ...e.sacn, an: !e.sacn.an } }) };
      case OUTPUT_KEYS.record: return { tap: () => this.setSettings({ scenes: { ...e.scenes, record: !e.scenes.record } }) };
      case OUTPUT_KEYS.playback: return { tap: () => this.setSettings({ scenes: { ...e.scenes, playback: !e.scenes.playback } }) };
      case OUTPUT_KEYS.reset: return { tap: () => { this.patchDraft = structuredClone(e.patch); } };
      case OUTPUT_KEYS.apply: return {
        tap: () => {
          if (!d || samePatch(d, e.patch)) return;
          this.setSettings({ patch: structuredClone(d) });
          this.patchDraft = structuredClone(this.controller.settings.patch);
        },
      };
      case OUTPUT_KEYS.back: return { tap: () => this.open("system") };
      default: return undefined;
    }
  }

  // ---------- encoders and strip ----------

  turn(index: number, steps: number, fast: boolean): void {
    if (this.menu === "network") {
      // one number of the fixed IP per encoder
      const a = this.networkDraft?.lan.adresse;
      if (a) a[index] = Math.min(255, Math.max(0, a[index]! + steps * (fast ? 10 : 1)));
    } else if (this.menu === "settings") {
      const r = SETTING_ENCODERS[this.settingsPage][index];
      if (!r) return;
      const e = this.controller.settings;
      const v = round(clamp(r.get(e) + steps * (fast ? r.fast : r.step), r.limits), r.step);
      this.setSettings(r.part(e, v));
    } else if (this.menu === "output") {
      const d = this.patchDraft;
      if (!d) return;
      const n = steps * (fast ? 10 : 1);
      if (index < 3) d[index]!.adresse = clamp(d[index]!.adresse + n, LIMITS.adresse);
      else {
        const u = clamp(d[0]!.universe + n, LIMITS.universe);   // all three to the same universe
        for (const el of d) el.universe = u;
      }
    }
    this.redraw();
  }

  // Pressing an encoder (or tapping the strip above it): back to the saved value / the default
  press(index: number): void {
    if (this.menu === "network") {
      const a = this.networkDraft?.lan.adresse, w = this.network.wish.lan.adresse;
      if (a) a[index] = w[index]!;
    } else if (this.menu === "settings") {
      const r = SETTING_ENCODERS[this.settingsPage][index];
      if (r) this.setSettings(r.part(this.controller.settings, r.get(SETTINGS_DEFAULTS)));
    } else if (this.menu === "output") {
      const d = this.patchDraft, saved = this.controller.settings.patch;
      if (!d) return;
      if (index < 3) d[index]!.adresse = saved[index]!.adresse;
      else d.forEach((el, k) => { el.universe = saved[k]!.universe; });
    }
    this.redraw();
  }

  // Swiping changes the encoder page in the settings
  swipe(dx: number): void {
    if (this.menu !== "settings" || Math.abs(dx) < 0.05) return;
    const n = SETTINGS_PAGES.length, i = SETTINGS_PAGES.indexOf(this.settingsPage);
    this.settingsPage = SETTINGS_PAGES[(((i + (dx < 0 ? 1 : -1)) % n) + n) % n]!;
    this.redraw();
  }

  // ---------- display ----------

  keyContent(key: number, holding: string | undefined): KeyContent {
    const tone = TONE.network;
    if (key === SYSTEM_KEYS.back) return { title: "‹ Back", border: tone.bright };
    switch (this.menu) {
      case "system": return this.systemKey(key, tone, holding);
      case "network": return this.networkKey(key, tone);
      case "settings": return this.settingsKey(key, tone, holding);
      case "output": return this.outputKey(key, tone);
    }
  }

  private toggle(tone: Hue, title: string, on: boolean, below: string = on ? "on" : "off"): KeyContent {
    return on ? { title, below, background: tone.bright, text: tone.on } : { title, below, background: tone.dark };
  }

  private updateLine(): string {
    const u = this.updater;
    if (!u) return "";
    if (u.starting) return "starting …";
    const s = u.state;
    if (s?.running) return `running: ${s.phase}`;
    if (u.message.startsWith("error")) return u.message;
    if (!s) return "none yet";
    return s.result === "ok" ? `ok ${s.finished.slice(5, 10)}` : `FAILED ${s.finished.slice(5, 10)}`;
  }

  private systemKey(key: number, tone: Hue, holding: string | undefined): KeyContent {
    const st = this.network.status;
    switch (key) {
      case SYSTEM_KEYS.network: return { title: "Network ›", background: tone.dark, text: tone.bright, border: tone.bright, borderWidth: 3 };
      case SYSTEM_KEYS.settings: return { title: "Settings ›", background: tone.dark, text: tone.bright, border: tone.bright, borderWidth: 3 };
      case SYSTEM_KEYS.output: return { title: "Output ›", background: tone.dark, text: tone.bright, border: tone.bright, borderWidth: 3 };
      case SYSTEM_KEYS.update: {
        const u = this.updater;
        if (!u?.available) return { title: "Update", below: "not set up", muted: true };
        if (u.starting) return { title: "Update", below: "starting …", background: COLOR.fading };
        if (u.state?.running) return { title: "Update", below: "running", background: COLOR.fading };
        if (u.message === "started") return { title: "Update", below: "rebooting …", background: COLOR.fading };
        return { title: "Update", below: holding ?? "hold 2 s", background: tone.dark, border: tone.bright };
      }
      case SYSTEM_KEYS.lanState: {
        const below = st.lanAddresses[0] ?? (st.cable === false ? "no cable" : "no address");
        return { title: st.dhcpActive ? "LAN · DHCP" : "LAN", below, background: COLOR.field };
      }
      case SYSTEM_KEYS.wifiState: return { title: "WLAN now", below: st.apOn ? "on" : "off", background: COLOR.field };
      case SYSTEM_KEYS.updateState: {
        const line = this.updateLine();
        return { title: "Last update", below: line, background: line.startsWith("FAILED") || line.startsWith("error") ? COLOR.liveDark : COLOR.field };
      }
      default: return { title: "" };
    }
  }

  private networkKey(key: number, tone: Hue): KeyContent {
    const network = this.network, e = this.networkDraft;
    if (!e) return { title: "" };
    const st = network.status;
    const changed = !sameWish(e, network.wish);
    switch (key) {
      case NETWORK_KEYS.wifi: return this.toggle(tone, "WLAN", e.ap);
      case NETWORK_KEYS.lan: return this.toggle(tone, "LAN", e.lan.modus === "dhcp", e.lan.modus === "dhcp" ? "DHCP" : "fixed IP");
      case NETWORK_KEYS.prefix: return { title: "Mask", below: `/${e.lan.praefix}`, background: tone.dark };
      case NETWORK_KEYS.apply:
        if (network.applying) return { title: "Apply", below: "applying …", background: COLOR.fading };
        return changed
          ? { title: "Apply", below: "changes", background: tone.bright, text: tone.on }
          : { title: "Apply", below: network.message || "no changes", muted: true, background: tone.dark };
      case NETWORK_KEYS.reset: return changed ? { title: "Reset", below: "draft", background: tone.dark } : { title: "Reset", muted: true };
      case NETWORK_KEYS.lanState: {
        const below = st.lanAddresses[0] ?? (st.cable === false ? "no cable" : "no address");
        return { title: st.dhcpActive ? "LAN · DHCP" : "LAN", below, background: COLOR.field };
      }
      case NETWORK_KEYS.wifiState: return { title: "WLAN now", below: st.apOn ? "on" : "off", background: COLOR.field };
      default: return { title: "" };
    }
  }

  private settingsKey(key: number, tone: Hue, holding: string | undefined): KeyContent {
    const e = this.controller.settings;
    const page = (p: SettingsPage): KeyContent => this.toggle(tone, PAGE_NAME[p], this.settingsPage === p, "encoders");
    // Autostart: red like in the client, it is a safety setting
    const autostart = (title: string, on: boolean): KeyContent =>
      on ? { title, below: holding ?? "on · hold", background: COLOR.live } : { title, below: holding ?? "off · hold", background: tone.dark };
    switch (key) {
      case SETTINGS_KEYS.motion: return page("motion");
      case SETTINGS_KEYS.impulses: return page("impulses");
      case SETTINGS_KEYS.layout: return page("layout");
      case SETTINGS_KEYS.arrangement:
        return { title: "Arrangement", below: e.aufbau.anordnung === "reihe" ? "side by side" : "one behind", background: tone.dark };
      case SETTINGS_KEYS.autostartOutput: return autostart("Autostart output", e.autostart.output);
      case SETTINGS_KEYS.autostartAuto: return autostart("Autostart Auto", e.autostart.auto);
      default: return { title: "" };
    }
  }

  private outputKey(key: number, tone: Hue): KeyContent {
    const e = this.controller.settings, d = this.patchDraft;
    const changed = d !== null && !samePatch(d, e.patch);
    const warning = d ? patchWarning(d, CHANNELS_PER_ELEMENT) : null;
    switch (key) {
      case OUTPUT_KEYS.artnet: return this.toggle(tone, "Art-Net", e.artnet.an);
      case OUTPUT_KEYS.sacn: return this.toggle(tone, "sACN", e.sacn.an);
      case OUTPUT_KEYS.record: return this.toggle(tone, "Scenes rec.", e.scenes.record);
      case OUTPUT_KEYS.playback: return this.toggle(tone, "Scenes play", e.scenes.playback);
      case OUTPUT_KEYS.reset: return changed ? { title: "Reset", below: "draft", background: tone.dark } : { title: "Reset", muted: true };
      case OUTPUT_KEYS.patch:
        return warning
          ? { title: "Patch", below: "overlap!", background: COLOR.liveDark }
          : { title: "Patch", below: d ? `U ${universesText(d)}` : "", background: COLOR.field };
      case OUTPUT_KEYS.apply:
        return changed
          ? { title: "Apply", below: "patch", background: tone.bright, text: tone.on }
          : { title: "Apply", below: "no changes", muted: true, background: tone.dark };
      default: return { title: "" };
    }
  }

  header(): { name: string; tone: Hue } {
    const tone = TONE.network;
    switch (this.menu) {
      case "system": {
        const v = this.updater?.version;
        return { name: `System${v ? ` · ${v}` : ""} · update: ${this.updateLine() || "–"}`, tone };
      }
      case "network": {
        const e = this.networkDraft;
        const mode = e?.lan.modus === "dhcp" ? "DHCP, else fixed IP" : "fixed IP";
        return { name: `Network · LAN ${mode} · ${e ? formatAddress(e) : ""}`, tone };
      }
      case "settings": return { name: `Settings · ${PAGE_NAME[this.settingsPage]} · press: default`, tone };
      case "output": {
        const w = this.patchDraft ? patchWarning(this.patchDraft, CHANNELS_PER_ELEMENT) : null;
        return { name: w ? `Output · ${w}` : "Output · patch: start address, universe", tone };
      }
    }
  }

  fields(): Field[] {
    const empty: Field = { title: "", value: "", fraction: null };
    if (this.menu === "network") {
      const a = this.networkDraft?.lan.adresse ?? [0, 0, 0, 0];
      const w = this.network.wish.lan.adresse;
      return a.map((z, i): Field => ({ title: `IP ${i + 1}${w[i] !== z ? " *" : ""}`, value: String(z), fraction: z / 255 }));
    }
    if (this.menu === "settings") {
      const e = this.controller.settings;
      const list = SETTING_ENCODERS[this.settingsPage];
      return [0, 1, 2, 3].map((i): Field => {
        const r = list[i];
        if (!r) return empty;
        const v = r.get(e);
        return { title: r.short, value: r.format(v), fraction: (v - r.limits.min) / (r.limits.max - r.limits.min) };
      });
    }
    if (this.menu === "output") {
      const d = this.patchDraft, saved = this.controller.settings.patch;
      if (!d) return [empty, empty, empty, empty];
      const mark = (changed: boolean) => (changed ? " *" : "");
      const addresses = d.map((el, k): Field => ({
        title: `Addr. ${k + 1}${mark(el.adresse !== saved[k]!.adresse)}`,
        value: String(el.adresse),
        fraction: (el.adresse - LIMITS.adresse.min) / (LIMITS.adresse.max - LIMITS.adresse.min),
      }));
      const universeChanged = d.some((el, k) => el.universe !== saved[k]!.universe);
      return [...addresses, { title: `Universe${mark(universeChanged)}`, value: universesText(d), fraction: null }];
    }
    // system: overview
    const e = this.controller.settings, st = this.network.status;
    const protocol = [e.artnet.an && "Art-Net", e.sacn.an && "sACN"].filter(Boolean).join(" + ") || "none";
    return [
      { title: "LAN", value: st.lanAddresses[0] ?? "–", fraction: null },
      { title: "WLAN", value: st.apOn ? "on" : "off", fraction: null },
      { title: "Output", value: protocol, fraction: null },
      { title: "Version", value: this.updater?.version || "–", fraction: null },
    ];
  }
}
