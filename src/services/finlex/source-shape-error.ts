/**
 * @fileoverview Stable error reason for invalid Finlex response data.
 * @module services/finlex/source-shape-error
 */

import { serializationError } from '@cyanheads/mcp-ts-core/errors';

/** Report invalid upstream data without losing the parser's diagnostic evidence. */
export function sourceShapeError(
  message: string,
  data?: Parameters<typeof serializationError>[1],
  options?: Parameters<typeof serializationError>[2],
) {
  return serializationError(message, { ...data, reason: 'unexpected_source_shape' }, options);
}
