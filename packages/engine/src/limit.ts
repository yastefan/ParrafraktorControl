// Tilt speed limit: every mirror moves at most maxDps degrees per second towards its target, so
// that e.g. a fast offset fader or a flash does not turn the mirrors faster than wanted.
// Works on the final angles (after preset fade, impulses and the cross-fade from the MA).
// Movements slower than the limit pass unchanged; faster ones are cut to a constant speed, so
// a fast sine becomes flatter. 0 = no limit.
// previous: angles sent last, null at the start (the target is taken as it is).
export function limitSpeed(
  previous: readonly number[] | null,
  target: readonly number[],
  maxDps: number,
  dt: number,
): number[] {
  if (!previous || maxDps <= 0 || previous.length !== target.length) return [...target];
  const step = maxDps * dt;
  return target.map((t, g) => {
    const p = previous[g]!;
    return p + Math.max(-step, Math.min(step, t - p));
  });
}
