import type { Settings } from "../core/settings";

// The edge's look, made up for tests: today's phone default.

/** Today's edge, as the phone's `AuraSetting.standard` holds it. */
const light = (seconds: number, gain: number, clockwise = true) => ({
  clockwise,
  end: 0.33,
  gain,
  opacity: 0.6,
  peak: 0.15,
  seconds,
});
const state = (speed: number, brightness: number, glow: number) => ({
  blur: glow,
  brightness,
  colour: 0,
  glow,
  lights: 0.9,
  pool: 0,
  speed,
});
export const AURA: NonNullable<Settings["aura"]> = {
  arc: { ...light(5, 1), end: 0.38, peak: 0.17 },
  colour: 0,
  glowOpacity: 0.7,
  lights: [light(18, 2.8), light(27, 2.2, false)],
  line: { opacity: 1, width: 1 },
  poolRadius: 220,
  rings: { calm: 0.4, work: 0.5 },
  states: {
    rest: state(1, 0.35, 9.5),
    speaking: { ...state(1.825, 0.5, 16), lights: 1, pool: 0.2625 },
    still: state(0, 0.175, 9.5),
    working: { ...state(2, 0.93, 22), colour: 1, lights: 0 },
  },
};
