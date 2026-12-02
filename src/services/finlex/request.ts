/**
 * @fileoverview Bound Finlex GET concurrency, request time, and retries.
 * @module services/finlex/request
 */

import { serviceUnavailable, timeout } from '@cyanheads/mcp-ts-core/errors';
import { createPacer, httpErrorFromResponse, withRetry } from '@cyanheads/mcp-ts-core/utils';

const pacer = createPacer({ name: 'finlex', maxConcurrent: 3 });
const retryStatuses = new Set([408, 429, 500, 502, 503, 504]);
const attemptTimeoutMs = 8_000;

/** Run a Finlex GET and parse the complete successful response under one retry deadline. */
export function request<T>(
  url: URL,
  accept: 'application/json' | 'application/xml',
  signal: AbortSignal,
  parse: (body: string) => T,
  onMissing?: () => T,
): Promise<T> {
  return withRetry(
    (attempt) =>
      pacer.run(
        async (queuedSignal) => {
          const attemptSignal = AbortSignal.any([
            queuedSignal,
            AbortSignal.timeout(attemptTimeoutMs),
          ]);
          let response: Response;
          let body: string | undefined;
          try {
            response = await fetch(url, {
              headers: {
                Accept: accept,
                'Accept-Encoding': 'gzip',
                'User-Agent':
                  'finland-law-mcp-server (+https://github.com/cyanheads/finland-law-mcp-server)',
              },
              redirect: 'manual',
              signal: attemptSignal,
            });
            if (response.ok) body = await response.text();
            else await response.body?.cancel();
          } catch (cause) {
            queuedSignal.throwIfAborted();
            if (attemptSignal.aborted) {
              throw timeout(
                'Finlex did not complete the response before the request timeout.',
                undefined,
                { cause },
              );
            }
            if (!(cause instanceof TypeError)) throw cause;
            throw serviceUnavailable('Finlex did not deliver a complete response.', undefined, {
              cause,
            });
          }
          attemptSignal.throwIfAborted();
          if (response.status === 404 && onMissing) return onMissing();
          if (body === undefined) {
            throw await httpErrorFromResponse(response, {
              service: 'Finlex',
              captureBody: false,
              data: { retryable: retryStatuses.has(response.status) },
            });
          }
          if (/^\s*<(?:!DOCTYPE\s+html\b|html[\s>])/i.test(body)) {
            throw serviceUnavailable('Finlex returned HTML in place of its data response.');
          }
          return parse(body);
        },
        { signal: attempt.signal },
      ),
    {
      operation: 'Finlex GET',
      signal,
      deadlineMs: 25_000,
      baseDelayMs: 1_000,
      maxDelayMs: 10_000,
      maxRetries: 2,
    },
  );
}
