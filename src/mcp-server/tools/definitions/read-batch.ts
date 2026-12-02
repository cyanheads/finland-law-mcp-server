/**
 * @fileoverview Partition ordered batch selectors at the tool's processing limit.
 * @module mcp-server/tools/definitions/read-batch
 */

/** Retain every deferred selector for a subsequent call. */
export function readBatch<T>(selectors: T[], limit: number) {
  if (selectors.length <= limit) return { selected: selectors, continuation: {} };
  return {
    selected: selectors.slice(0, limit),
    continuation: {
      deferred: selectors.slice(limit),
      notices: [
        `Processed the first ${limit} selectors. Send the deferred selectors in another call.`,
      ],
    },
  };
}
