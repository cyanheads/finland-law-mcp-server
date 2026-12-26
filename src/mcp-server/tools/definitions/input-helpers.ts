/**
 * @fileoverview Blank-tolerant and string-coercing Zod input helpers for MCP tool schemas.
 * @module mcp-server/tools/definitions/input-helpers
 */

import { z } from '@cyanheads/mcp-ts-core';

const arrayDisallowedSeparators = /[,\n\v\f\r\x85\p{Zl}\p{Zp}]/u;

/** Convert empty or whitespace-only strings to `undefined` and compose other strings to NFC. */
function blankToUndefined(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const normalized = value.normalize('NFC');
  return normalized.trim() === '' ? undefined : normalized;
}

/**
 * Normalize blank strings to `undefined` and convert exact canonical decimal strings
 * (where `String(Number(trimmed)) === trimmed`) to numbers. Leaves non-canonical strings
 * (`"01"`, `"-0"`, `"1e3"`, `"abc"`) untouched so inner number schemas reject them.
 */
function parseSpelledNumber(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (trimmed === '') return undefined;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && String(parsed) === trimmed ? parsed : value;
}

/**
 * Normalize blank strings to `undefined` and convert exact `"true"` / `"false"` strings
 * to booleans. Leaves other strings untouched so inner boolean schemas reject them.
 */
function parseSpelledBoolean(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (trimmed === '') return undefined;
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  return value;
}

/**
 * Normalize blank strings to `undefined`, decode JSON-encoded arrays (`"[...]"`), and wrap
 * a lone string without commas or line breaks into a single-element array. Leaves JSON objects,
 * malformed JSON arrays, and comma/newline-separated strings untouched so inner array schemas
 * reject them.
 */
function parseSpelledStringArray(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (trimmed === '') return undefined;
  if (trimmed.startsWith('[')) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return value;
    }
  }
  if (trimmed.startsWith('{')) return value;
  return arrayDisallowedSeparators.test(value) ? value : [trimmed];
}

/**
 * Wrap an optional or defaulted schema so empty and whitespace-only strings behave as omitted.
 * Place `.optional()` or `.default(...)` on `schema`, inside this helper.
 */
export function blankAsUndefined<T extends z.ZodType>(schema: T) {
  return z.preprocess(blankToUndefined, schema);
}

/**
 * Wrap an optional or defaulted number schema so blank strings behave as omitted and
 * exact decimal strings (such as `"50"`) still parse under `@cyanheads/mcp-ts-core`.
 */
export function blankNumber<T extends z.ZodType>(schema: T) {
  return z.preprocess(parseSpelledNumber, schema);
}

/**
 * Wrap an optional or defaulted boolean schema so blank strings behave as omitted and
 * exact `"true"` / `"false"` strings still parse under `@cyanheads/mcp-ts-core`.
 */
export function blankBoolean<T extends z.ZodType>(schema: T) {
  return z.preprocess(parseSpelledBoolean, schema);
}

/**
 * Wrap an optional or defaulted string-array schema so blank strings behave as omitted while
 * JSON-stringified arrays and lone non-delimited strings still parse under `@cyanheads/mcp-ts-core`.
 */
export function blankStringArray<T extends z.ZodType>(schema: T) {
  return z.preprocess(parseSpelledStringArray, schema);
}

/** Positive Gregorian calendar date (`YYYY-MM-DD`), rejecting year `0000` and impossible dates. */
const positiveDate = z.iso
  .date()
  .refine((value) => !value.startsWith('0000-'), 'Expected a positive calendar date YYYY-MM-DD.');

/** Optional positive Gregorian calendar date where empty or whitespace-only strings are unset. */
export const blankPositiveDate = blankAsUndefined(positiveDate.optional());
