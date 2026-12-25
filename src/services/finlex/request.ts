/**
 * @fileoverview Bound Finlex GET concurrency, request time, and retries.
 * @module services/finlex/request
 */

import {
  McpError,
  serializationError,
  serviceUnavailable,
  timeout,
} from '@cyanheads/mcp-ts-core/errors';
import { createPacer, httpErrorFromResponse, withRetry } from '@cyanheads/mcp-ts-core/utils';

const maxCooldownMs = 10_000;
const requestDeadlineMs = 75_000;
const minStartGapMs = 1_000;
const attemptTimeoutMs = 8_000;
const userAgent = 'finland-law-mcp-server (+https://github.com/cyanheads/finland-law-mcp-server)';
const pacer = createPacer({
  name: 'finlex',
  maxConcurrent: 3,
  minStartGapMs,
  // Reserve room for a cooldown and one response read at the back of the queue.
  maxQueueDepth: Math.floor((requestDeadlineMs - maxCooldownMs - attemptTimeoutMs) / minStartGapMs),
  cooldown: { baseMs: 1_000, maxMs: maxCooldownMs },
});
const retryStatuses = new Set([408, 429, 500, 502, 503, 504]);
const responseTooLarge = 'finlex_response_too_large';
const kibibyte = 1024;
const mebibyte = 1024 * kibibyte;

/** Decoded input bounds for the three Finlex response shapes. */
export const responseLimits = {
  list: 256 * kibibyte,
  expression: 8 * mebibyte,
  page: 16 * mebibyte,
};

/** Identify the source byte limit error so search can retrieve expressions individually. */
export function isOversizedResponse(error: unknown): boolean {
  return error instanceof McpError && error.data?.reason === responseTooLarge;
}

function waitForProbeSlot(signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, minStartGapMs);
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener('abort', abort, { once: true });
  });
}

/** Finlex rejects HEAD and can serve a PDF alongside an XML-only manifestation declaration. */
export async function pdfAvailability(
  url: URL,
  signal: AbortSignal,
): Promise<'available' | 'missing' | 'unknown'> {
  const deadline = AbortSignal.timeout(3_000);
  const probeSignal = AbortSignal.any([signal, deadline]);
  try {
    // Wait outside the FIFO between dispatch attempts so optional metadata never queues ahead of a source read.
    for (;;) {
      try {
        return await pacer.run(
          async (queuedSignal) => {
            const response = await fetch(url, {
              headers: { Accept: 'application/pdf', 'User-Agent': userAgent },
              redirect: 'manual',
              signal: queuedSignal,
            });
            await response.body?.cancel();
            if (response.status === 404) return 'missing';
            if (!response.ok)
              throw await httpErrorFromResponse(response, {
                service: 'Finlex',
                captureBody: false,
              });
            return response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ===
              'application/pdf'
              ? 'available'
              : 'unknown';
          },
          { signal: probeSignal, maxWaitMs: 0 },
        );
      } catch (error) {
        if (!(error instanceof McpError) || error.data?.reason !== 'pacer_shed') throw error;
        await waitForProbeSlot(probeSignal);
      }
    }
  } catch (error) {
    signal.throwIfAborted();
    if (deadline.aborted || error instanceof TypeError || error instanceof McpError)
      return 'unknown';
    throw error;
  }
}

async function readBody(response: Response, limitBytes: number) {
  const reader = response.body?.getReader();
  let buffer = new Uint8Array(0);
  let sizeBytes = 0;
  if (reader) {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const needed = sizeBytes + value.byteLength;
        if (needed > limitBytes) {
          try {
            await reader.cancel();
          } catch {
            // The read already failed its byte limit, even if the stream closed first.
          }
          throw serializationError(
            'Finlex returned a response larger than the source-read limit. Open the original document in Finlex or narrow the search filters.',
            {
              reason: responseTooLarge,
              retryable: false,
              limitBytes,
            },
          );
        }
        if (needed > buffer.length) {
          const grown = new Uint8Array(
            Math.min(limitBytes, Math.max(needed, buffer.length * 2, 64 * kibibyte)),
          );
          grown.set(buffer);
          buffer = grown;
        }
        buffer.set(value, sizeBytes);
        sizeBytes = needed;
      }
    } finally {
      reader.releaseLock();
    }
  }
  return { text: new TextDecoder().decode(buffer.subarray(0, sizeBytes)), sizeBytes };
}

/** Run a Finlex GET and parse the complete successful response under one retry deadline. */
export function request<T>(
  url: URL,
  accept: 'application/json' | 'application/xml',
  signal: AbortSignal,
  parse: (body: string, sizeBytes: number) => T,
  options: { limitBytes: number; onMissing?: () => T; attemptTimeoutMs?: number; retries?: number },
): Promise<T> {
  return withRetry(
    (attempt) =>
      pacer.run(
        async (queuedSignal) => {
          const attemptSignal = AbortSignal.any([
            queuedSignal,
            AbortSignal.timeout(options.attemptTimeoutMs ?? attemptTimeoutMs),
          ]);
          let response: Response;
          let body: Awaited<ReturnType<typeof readBody>> | undefined;
          try {
            response = await fetch(url, {
              headers: {
                Accept: accept,
                'Accept-Encoding': 'gzip',
                'User-Agent': userAgent,
              },
              redirect: 'manual',
              signal: attemptSignal,
            });
            if (response.ok) body = await readBody(response, options.limitBytes);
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
          if (response.status === 404 && options.onMissing) return options.onMissing();
          if (body === undefined) {
            throw await httpErrorFromResponse(response, {
              service: 'Finlex',
              captureBody: false,
              data: { retryable: retryStatuses.has(response.status) },
            });
          }
          if (/^\s*<(?:!DOCTYPE\s+html\b|html[\s>])/i.test(body.text)) {
            throw serviceUnavailable('Finlex returned HTML in place of its data response.');
          }
          return parse(body.text, body.sizeBytes);
        },
        { signal: attempt.signal },
      ),
    {
      operation: 'Finlex GET',
      signal,
      // A valid 25-citation batch can queue its entire first wave at once.
      deadlineMs: requestDeadlineMs,
      baseDelayMs: 1_000,
      maxDelayMs: maxCooldownMs,
      maxRetries: options.retries ?? 2,
    },
  );
}
