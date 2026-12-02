/**
 * @fileoverview Run the production Finlex pacer on virtual time in integration tests.
 * @module tests/integration/finlex-clock
 */

import { afterAll, beforeAll, beforeEach, vi } from 'vitest';

beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
});

beforeEach(() => {
  // Keep time monotonic across tests sharing a process-wide pacer.
  vi.setTimerTickMode('manual');
  vi.advanceTimersByTime(1_000);
  vi.setTimerTickMode('nextTimerAsync');
});

afterAll(() => {
  vi.useRealTimers();
});
