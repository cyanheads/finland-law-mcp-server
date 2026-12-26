/**
 * @fileoverview Keyset discovery over Finlex's list and XML page responses.
 * @module services/finlex/search
 */

import { Buffer } from 'node:buffer';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from '@cyanheads/mcp-ts-core';
import { validationError } from '@cyanheads/mcp-ts-core/errors';
import {
  blankAsUndefined,
  blankNumber,
  blankPositiveDate,
} from '../../mcp-server/tools/definitions/input-helpers.js';
import { getDocument, listDocuments, pageDocuments } from './client.js';
import { isOversizedResponse } from './request.js';
import { documentPath, expressionKey } from './routes.js';
import { sourceShapeError } from './source-shape-error.js';
import { inputLanguage, statuteSlugs } from './vocabulary.js';
import { attr, expressionUri, first } from './xml.js';

const defaultLimit = 5;
const maximumLimit = 10;
const cursorKey = randomBytes(32);
const cursorSchema = z.union([
  z.tuple([z.string(), z.boolean(), z.boolean()]),
  z.tuple([z.string(), z.boolean(), z.boolean(), z.string().min(1)]),
]);

/** Supported search result ordering modes. */
export const searchOrders = ['number', 'recently_changed'] as const;
export type SearchOrder = (typeof searchOrders)[number];

/** Normalize optional free-text filters to NFC before binding them to the search cursor. */
export const searchText = z
  .string()
  .transform((value) => value.normalize('NFC').trim() || undefined)
  .optional();

const searchYear = blankNumber(z.number().int().min(1000).max(9999).optional());

/** Search filters shared by statute, court decision, and government proposal discovery. */
export const searchFilters = z.object({
  language: inputLanguage.describe('Source expression language.'),
  order: blankAsUndefined(z.enum(searchOrders).default('number')).describe(
    'Result ordering: number (oldest first by year and number) or recently_changed (newest Finlex record change first; reflects when Finlex last modified the record, not when the document was decided or issued).',
  ),
  start_year: searchYear.describe('First document year, inclusive.'),
  end_year: searchYear.describe('Last document year, inclusive.'),
  issued_on: blankPositiveDate.describe(
    'Exact document issue date (YYYY-MM-DD), matching Finlex dateIssued.',
  ),
  published_since: blankAsUndefined(z.iso.datetime({ offset: true }).optional()).describe(
    'Publication or change cutoff as an ISO 8601 timestamp with a timezone.',
  ),
  limit: blankNumber(z.number().int().positive().default(defaultLimit)).describe(
    'Maximum rows to return. Values above 10 are clamped to 10.',
  ),
  cursor: z
    .string()
    .max(1024)
    .transform((value) => (value.trim() ? value : undefined))
    .optional()
    .describe('Continuation from the preceding page of the same search.'),
});

/** Fields shared by all Finlex search responses. */
export const searchPageFields = {
  limit: z.number().describe('Applied page size.'),
  next_cursor: z
    .string()
    .optional()
    .describe('Continue the same search after the last listed expression.'),
  source: z.string().describe('Source and license attribution.'),
  notices: z
    .array(z.string())
    .optional()
    .describe('Page-size adjustments, search recovery or source coverage notices when relevant.'),
};

/** Finlex change status applies only when the search includes a publication cutoff. */
export const changeStatus = z
  .enum(['NEW', 'MODIFIED'])
  .optional()
  .describe('Finlex change status when recorded for a publication change query.');

/** Finlex record modification timestamp returned by `/list`, not decision or issue date. */
export const recordModified = z
  .string()
  .optional()
  .describe(
    'ISO 8601 timestamp when Finlex last modified this record (not when the document was decided or issued).',
  );

type SearchInput = z.infer<typeof searchFilters>;
type Options = {
  type: string;
  title?: string | undefined;
  keyword?: string | undefined;
  capitalizeKeyword?: boolean;
  statuteType?: string | undefined;
  statuteCategory?: string | undefined;
  diaryNumber?: string | undefined;
  inForce?: boolean | undefined;
};

function signature(query: string, payload: string): Buffer {
  return createHmac('sha256', cursorKey).update(query).update('.').update(payload).digest();
}

function makeCursor(
  query: string,
  lastSeen: string,
  capitalized: boolean,
  collapsedTitle: boolean,
  lastSeenModified?: string,
): string {
  const tuple =
    lastSeenModified === undefined
      ? [lastSeen, capitalized, collapsedTitle]
      : [lastSeen, capitalized, collapsedTitle, lastSeenModified];
  const payload = Buffer.from(JSON.stringify(tuple)).toString('base64url');
  return `${payload}.${signature(query, payload).toString('base64url')}`;
}

function parseCursor(
  query: string,
  cursor: string,
  order: SearchOrder,
): { lastSeen: string; capitalized: boolean; collapsedTitle: boolean; lastSeenModified?: string } {
  const invalid = () =>
    validationError('Use a continuation cursor from the preceding page of this search.', {
      reason: 'cursor_mismatch',
    });
  const [payload, encodedSignature, ...extra] = cursor.split('.');
  if (!payload || !encodedSignature || extra.length > 0) throw invalid();
  const expected = signature(query, payload);
  const received = Buffer.from(encodedSignature, 'base64url');
  if (
    received.length !== expected.length ||
    !timingSafeEqual(received, expected) ||
    received.toString('base64url') !== encodedSignature
  )
    throw invalid();
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    throw invalid();
  }
  const state = cursorSchema.safeParse(value);
  if (!state.success) throw invalid();
  const [lastSeen, capitalized, collapsedTitle, lastSeenModified] = state.data;
  if (
    (order === 'recently_changed' && lastSeenModified === undefined) ||
    (order === 'number' && lastSeenModified !== undefined)
  ) {
    throw invalid();
  }
  return {
    lastSeen,
    capitalized,
    collapsedTitle,
    ...(lastSeenModified !== undefined && { lastSeenModified }),
  };
}

function identity(uri: string): string {
  const path = documentPath(uri);
  if (!path) throw sourceShapeError('Finlex returned an invalid expression in the search page.');
  return expressionKey(path);
}

/** Hydrate a page in JSON list order, keeping continuation independent of XML manifestations. */
export async function searchDocuments(input: SearchInput, options: Options, signal: AbortSignal) {
  const { type, title, statuteType, statuteCategory, diaryNumber, inForce } = options;
  if (
    input.start_year !== undefined &&
    input.end_year !== undefined &&
    input.start_year > input.end_year
  ) {
    throw validationError('start_year must be less than or equal to end_year.', {
      reason: 'invalid_year_range',
    });
  }
  const limit = Math.min(input.limit, maximumLimit);
  const notices =
    input.limit > limit ? [`Requested limit ${input.limit} was clamped to ${limit}.`] : [];
  const langAndVersion = `${input.language}@${type === statuteSlugs.consolidated ? 'latest' : ''}`;
  const normalizedKeyword = options.keyword;
  const newFilters =
    statuteCategory === undefined && diaryNumber === undefined
      ? []
      : [statuteCategory, diaryNumber];
  const query = JSON.stringify([
    type,
    langAndVersion,
    input.order,
    input.start_year,
    input.end_year,
    input.issued_on,
    input.published_since,
    limit,
    title,
    normalizedKeyword,
    statuteType,
    inForce,
    ...newFilters,
  ]);
  const state =
    input.cursor === undefined ? undefined : parseCursor(query, input.cursor, input.order);
  const firstLetter = normalizedKeyword?.[Symbol.iterator]().next().value;
  const capitalized =
    normalizedKeyword && firstLetter && /^\p{Ll}$/u.test(firstLetter)
      ? `${firstLetter.toUpperCase()}${normalizedKeyword.slice(firstLetter.length)}`
      : undefined;
  const collapsed = title?.replace(/\s+/gu, ' ');
  const collapsibleTitle = collapsed !== undefined && collapsed !== title ? collapsed : undefined;
  let effectiveTitle = state?.collapsedTitle ? (collapsibleTitle ?? title) : title;
  let keyword = state?.capitalized ? capitalized : normalizedKeyword;
  const filters = {
    limit,
    langAndVersion,
    sortBy: input.order === 'recently_changed' ? 'modified' : 'number',
    startYear: input.start_year,
    endYear: input.end_year,
    dateIssued: input.issued_on,
    publishedSince: input.published_since,
    titleContains: effectiveTitle,
    typeStatute: statuteType,
    categoryStatute: statuteCategory,
    diaryNumber,
    isInForce: inForce,
    lastSeen: state?.lastSeen,
    lastSeenModified: state?.lastSeenModified,
  };
  let listed = await listDocuments(type, { ...filters, keyword }, signal);
  if (!state && listed.length === 0) {
    const canCapitalize = Boolean(options.capitalizeKeyword && capitalized);
    if (canCapitalize && capitalized) {
      listed = await listDocuments(
        type,
        { ...filters, titleContains: effectiveTitle, keyword: capitalized },
        signal,
      );
      if (listed.length > 0) {
        keyword = capitalized;
        notices.push('Finlex matched the keyword after capitalizing its first letter.');
      }
    }
    if (listed.length === 0 && collapsibleTitle) {
      listed = await listDocuments(
        type,
        { ...filters, titleContains: collapsibleTitle, keyword: normalizedKeyword },
        signal,
      );
      if (listed.length > 0) {
        effectiveTitle = collapsibleTitle;
        notices.push(
          'Finlex matched the title after collapsing repeated or non-standard whitespace to single spaces.',
        );
      }
    }
    if (listed.length === 0 && canCapitalize && capitalized && collapsibleTitle) {
      listed = await listDocuments(
        type,
        { ...filters, titleContains: collapsibleTitle, keyword: capitalized },
        signal,
      );
      if (listed.length > 0) {
        effectiveTitle = collapsibleTitle;
        keyword = capitalized;
        notices.push('Finlex matched the keyword after capitalizing its first letter.');
        notices.push(
          'Finlex matched the title after collapsing repeated or non-standard whitespace to single spaces.',
        );
      }
    }
  }
  if (listed.length === 0) return { rows: [], limit, notices };
  if (listed.length > limit) {
    throw sourceShapeError('Finlex returned more expression rows than the requested page size.');
  }
  const last = listed.at(-1);
  if (!last || (state && identity(last.akn_uri) === identity(state.lastSeen))) {
    throw sourceShapeError('Finlex search pagination did not advance.');
  }
  let next_cursor: string | undefined;
  if (listed.length >= limit) {
    if (input.order === 'recently_changed' && !last.modified) {
      throw sourceShapeError(
        'Finlex omitted the modified timestamp required for recently_changed pagination.',
      );
    }
    next_cursor = makeCursor(
      query,
      last.akn_uri,
      keyword !== normalizedKeyword,
      effectiveTitle !== title,
      input.order === 'recently_changed' ? last.modified : undefined,
    );
  }
  const unique = new Map<string, (typeof listed)[number]>();
  for (const row of listed) {
    const key = identity(row.akn_uri);
    if (!key.slice(key.lastIndexOf('/') + 1).startsWith(`${input.language}@`)) {
      throw sourceShapeError('Finlex listed an expression in a different language.');
    }
    if (!unique.has(key)) unique.set(key, row);
  }
  // Finlex applies diaryNumber only to the JSON list. Hydrate those matches directly.
  const page =
    diaryNumber === undefined
      ? await pageDocuments(
          type,
          { ...filters, titleContains: effectiveTitle, keyword },
          signal,
        ).catch((error: unknown) => {
          signal.throwIfAborted();
          if (!isOversizedResponse(error)) throw error;
          // The JSON list already supplies the full page membership and continuation.
          return [];
        })
      : [];
  const documents = new Map<string, (typeof page)[number]>();
  for (const node of page) {
    const key = identity(expressionUri(node));
    if (!documents.has(key) || attr(first(node, 'FRBRformat'), 'value')?.toLowerCase() === 'xml')
      documents.set(key, node);
  }
  const rows = await Promise.all(
    Array.from(unique, async ([key, row]) => {
      const pageNode = documents.get(key);
      const node = pageNode ?? (await getDocument(row.akn_uri, signal));
      if (!node) {
        throw sourceShapeError('Finlex listed an expression that could not be retrieved.', {
          expression: row.akn_uri,
        });
      }
      const status = input.published_since ? changeStatus.safeParse(row.status) : undefined;
      return {
        node,
        fromPage: pageNode !== undefined,
        ...(row.modified && { modified: row.modified }),
        ...(status?.success && status.data !== undefined && { change_status: status.data }),
      };
    }),
  );
  return { rows, limit, notices, ...(next_cursor && { next_cursor }) };
}
