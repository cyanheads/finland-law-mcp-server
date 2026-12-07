/**
 * @fileoverview Thread-CPU checks that a scan's cost stays linear in input length.
 * @module tests/integration/scan-timing
 */

import { expect } from 'vitest';

/**
 * Least thread CPU microseconds per call. Each batch alternates two inputs so no engine can fold
 * a constant call, and the least of several batches drops garbage-collection pauses. A scan that
 * already exceeds `limitMicros` on single calls returns before batching, so it fails fast.
 */
function cpuPerCall(
  scan: (text: string) => unknown,
  inputs: readonly string[],
  limitMicros: number,
): number {
  let single = Number.POSITIVE_INFINITY;
  for (const text of inputs) {
    const start = process.threadCpuUsage();
    scan(text);
    const { user, system } = process.threadCpuUsage(start);
    single = Math.min(single, user + system);
  }
  if (single >= limitMicros) return single;
  const calls = Math.max(2, Math.round(640_000 / (inputs[0]?.length ?? 1)));
  let least = Number.POSITIVE_INFINITY;
  for (let batch = 0; batch < 3; batch++) {
    const start = process.threadCpuUsage();
    for (let call = 0; call < calls; call++) scan(inputs[call % inputs.length] ?? '');
    const { user, system } = process.threadCpuUsage(start);
    least = Math.min(least, (user + system) / calls);
  }
  return least;
}

/**
 * Assert that `scan` stays linear over `make(size)` inputs from 5k to 320k characters. At each
 * doubling the 5k baseline is re-timed beside the larger size, and the least growth and cost of
 * three rounds must stay under four times the size ratio and 50 ns per character. Each size is
 * checked before the next runs, so a super-linear scan fails at the first size it exceeds.
 * Callers pass a per-test timeout of `0`.
 */
export function expectLinearScan(
  make: (size: number) => string,
  scan: (text: string) => unknown,
): void {
  const baseSize = 5_000;
  const pair = (size: number) => [make(size), make(size + 4)];
  for (let size = baseSize * 2; size <= baseSize * 64; size *= 2) {
    let growth = Number.POSITIVE_INFINITY;
    let cost = Number.POSITIVE_INFINITY;
    for (let round = 0; round < 3; round++) {
      const baseline = Math.max(cpuPerCall(scan, pair(baseSize), baseSize / 20), 1);
      const current = cpuPerCall(scan, pair(size), size / 20);
      cost = Math.min(cost, current);
      growth = Math.min(growth, current / baseline);
    }
    expect(growth, `${size} characters`).toBeLessThan((4 * size) / baseSize);
    expect(cost, `${size} characters`).toBeLessThan(size / 20);
  }
}
