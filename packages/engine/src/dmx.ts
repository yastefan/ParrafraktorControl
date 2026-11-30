// Mirror positions to DMX, as in the grandMA3 fixture "Gobbesso Parrafraktor", mode Standard:
// 37 channels per element. Per mirror i (0 … 11) from the start address:
//   3i+1 / 3i+2  Tilt 16 bit (coarse/fine), −180 … +180°
//   3i+3         TiltRotate 8 bit, 0x7F = stopped, 5 or 250 = full speed in either direction (see rotateValue)
//   37           Dimmer, only for the MA's 3D preview
import { ELEMENTS, MIRRORS_PER_ELEMENT } from "./layout.js";
import type { Position } from "./pattern.js";

export const CHANNELS_PER_MIRROR = 3;
export const CHANNELS_PER_ELEMENT = MIRRORS_PER_ELEMENT * CHANNELS_PER_MIRROR + 1;
export const TILT_MIN = -180;
export const TILT_MAX = 180;
export const ROTATE_STOP = 0x7f;

// Saved in the settings: field names stay German
export interface PatchElement {
  universe: number;   // 1 … 63999
  adresse: number;    // start address 1 … 512 − 36
}

export const PATCH_DEFAULTS: readonly PatchElement[] = [
  { universe: 1, adresse: 1 },
  { universe: 1, adresse: 38 },
  { universe: 1, adresse: 75 },
];

export const ADDRESS_MAX = 512 - CHANNELS_PER_ELEMENT + 1;

const clamp = (x: number, min: number, max: number) => Math.min(max, Math.max(min, x));

// Tilt in degrees → 16-bit value. Beyond ±180° the mirror stays at the end stop instead of
// going all the way round.
export const tiltValue = (degrees: number): number =>
  Math.round(clamp((degrees - TILT_MIN) / (TILT_MAX - TILT_MIN), 0, 1) * 65535);

export const tiltDegrees = (value: number): number => TILT_MIN + (value / 65535) * (TILT_MAX - TILT_MIN);

// TiltRotate as the mirror firmware reads it (parafraktor-stm32, stepper.c, do_steps):
//   5 … 121   turns towards lower tilt, fastest at 5
//   122 … 132 stops (dead zone)
//   133 … 250 turns towards higher tilt, fastest at 250
//   0 … 4, 251 … 255  no function: the mirror stops and goes to its tilt
// Speed step s = |value − 127| − 5. The motor steps every floor(1000 / s) timer ticks, so the
// speed is proportional to 1 / floor(1000 / s): fine at low speeds, coarse near the top.
// Used here: s = 1 … 117 in both directions (5 … 249), symmetric.
const ROTATE_DEAD_ZONE = 5;
export const ROTATE_STEPS = 117;
const rotateInterval = (s: number) => Math.floor(1000 / s);
// Speed of step s as a fraction of the fastest step
const rotateFraction = (s: number): number => (s <= 0 ? 0 : rotateInterval(ROTATE_STEPS) / rotateInterval(s));
const ROTATE_FRACTIONS = Array.from({ length: ROTATE_STEPS + 1 }, (_, s) => rotateFraction(s));

// Speed → TiltRotate. maxRpm = revolutions per minute at the fastest value (5 or 249/250).
// Picks the firmware step whose real speed comes closest.
export function rotateValue(rpm: number, maxRpm: number): number {
  const wanted = maxRpm > 0 ? Math.min(1, Math.abs(rpm) / maxRpm) : 0;
  let best = 0;
  for (let s = 1; s <= ROTATE_STEPS; s++) {
    if (Math.abs(ROTATE_FRACTIONS[s]! - wanted) <= Math.abs(ROTATE_FRACTIONS[best]! - wanted)) best = s;
  }
  if (best === 0) return ROTATE_STOP;
  return rpm > 0 ? ROTATE_STOP + ROTATE_DEAD_ZONE + best : ROTATE_STOP - ROTATE_DEAD_ZONE - best;
}

// The other way, e.g. for what the MA sends
export function rotateRpm(value: number, maxRpm: number): number {
  if (value < ROTATE_DEAD_ZONE || value > 255 - ROTATE_DEAD_ZONE) return 0;
  const d = value - ROTATE_STOP;
  const s = Math.abs(d) - ROTATE_DEAD_ZONE;
  return s <= 0 ? 0 : Math.sign(d) * rotateFraction(s) * maxRpm;
}

// All universes the patch uses
export const patchUniverses = (patch: readonly PatchElement[]): number[] =>
  [...new Set(patch.map((e) => e.universe))].sort((a, b) => a - b);

// Write positions into DMX buffers (512 channels per universe).
// Channels outside the patch stay 0.
export function writeUniverses(
  positions: readonly Position[],
  patch: readonly PatchElement[],
  maxRpm: number,
): Map<number, Uint8Array> {
  const universes = new Map<number, Uint8Array>();
  for (const u of patchUniverses(patch)) universes.set(u, new Uint8Array(512));
  for (let k = 0; k < ELEMENTS; k++) {
    const e = patch[k]!;
    const dmx = universes.get(e.universe)!;
    const base = e.adresse - 1;
    for (let i = 0; i < MIRRORS_PER_ELEMENT; i++) {
      const s = positions[k * MIRRORS_PER_ELEMENT + i]!;
      const tilt = tiltValue(s.tilt);
      const c = base + i * CHANNELS_PER_MIRROR;
      dmx[c] = tilt >> 8;
      dmx[c + 1] = tilt & 0xff;
      dmx[c + 2] = rotateValue(s.upm, maxRpm);
    }
    dmx[base + CHANNELS_PER_ELEMENT - 1] = 255;   // dimmer full, only for the 3D preview
  }
  return universes;
}

// The other way: read positions from received DMX (e.g. from the MA).
// null if a universe of the patch is missing.
export function readPositions(
  universes: ReadonlyMap<number, Uint8Array>,
  patch: readonly PatchElement[],
  maxRpm: number,
): Position[] | null {
  const positions: Position[] = [];
  for (let k = 0; k < ELEMENTS; k++) {
    const e = patch[k]!;
    const dmx = universes.get(e.universe);
    if (!dmx) return null;
    for (let i = 0; i < MIRRORS_PER_ELEMENT; i++) {
      const c = e.adresse - 1 + i * CHANNELS_PER_MIRROR;
      positions.push({
        tilt: tiltDegrees(((dmx[c] ?? 0) << 8) | (dmx[c + 1] ?? 0)),
        upm: rotateRpm(dmx[c + 2] ?? ROTATE_STOP, maxRpm),
      });
    }
  }
  return positions;
}

// Channels of the Parrafraktor per universe of the patch: 1 = mirror channel (comes from the
// engine), 0 = free for other devices (light scenes, see server/src/scenes.ts)
export function patchMask(patch: readonly PatchElement[]): Map<number, Uint8Array> {
  const masks = new Map<number, Uint8Array>();
  for (const e of patch) {
    let m = masks.get(e.universe);
    if (!m) masks.set(e.universe, (m = new Uint8Array(512)));
    m.fill(1, e.adresse - 1, Math.min(512, e.adresse - 1 + CHANNELS_PER_ELEMENT));
  }
  return masks;
}
