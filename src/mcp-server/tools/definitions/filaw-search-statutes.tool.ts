/**
 * @fileoverview Discover Finnish statutes in the Statute Book or consolidated collection.
 * @module mcp-server/tools/definitions/filaw-search-statutes
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  credit,
  documentTitle,
  keywords,
  referencedLabel,
} from '../../../services/finlex/document-metadata.js';
import { documentPath, finlexPageUrl } from '../../../services/finlex/routes.js';
import {
  changeStatus,
  recordModified,
  searchDocuments,
  searchFilters,
  searchPageFields,
  searchText,
} from '../../../services/finlex/search.js';
import { sourceShapeError } from '../../../services/finlex/source-shape-error.js';
import { statuteHasText, statuteLabel } from '../../../services/finlex/statute-metadata.js';
import {
  statuteCategories,
  statuteSlugs,
  statuteTypes,
} from '../../../services/finlex/vocabulary.js';
import { attr, expressionUri, first } from '../../../services/finlex/xml.js';
import { blankAsUndefined, blankBoolean } from './input-helpers.js';

const statuteRow = z.object({
  number: z.string().describe('Canonical statute number/year, including any legacy suffix.'),
  uri: z.string().describe('Exact Finlex expression URI.'),
  page_url: z.string().optional().describe('Human-readable Finlex web page URL for this statute.'),
  title: z.string().optional().describe('Title in the requested language.'),
  type: z.string().optional().describe('Statute type recorded by Finlex.'),
  is_in_force: z.boolean().optional().describe('Finlex in-force metadata for this expression.'),
  latest_served_version: z
    .string()
    .optional()
    .describe('Latest served consolidated adoption label when recorded.'),
  keywords: z.array(z.string()).describe('Exact Finlex keyword labels.'),
  has_text: z
    .boolean()
    .optional()
    .describe(
      'Whether Finlex supplies statute text in this expression. Omitted when the search page returned only a PDF manifestation and text availability was not determined.',
    ),
  modified: recordModified,
  change_status: changeStatus,
});

/** Search the chosen statute collection and retain source ordering. */
export const searchStatutesTool = tool('filaw_search_statutes', {
  title: 'Search Finnish Statutes',
  description:
    'Find Finnish statutes by title substring, exact Finlex keyword, year, exact issue date, statute type, or Statute Book category. Search uses title and metadata filters. Results default to oldest first by year and number; set order to recently_changed for newest Finlex record changes first (modified is when Finlex last changed the record, not when the statute was enacted). Use filaw_get_statute to read a result.',
  annotations: { readOnlyHint: true, openWorldHint: true },
  input: searchFilters.extend({
    collection: blankAsUndefined(
      z.enum(['consolidated', 'as_enacted']).default('consolidated'),
    ).describe('Consolidated statutes or the Statute Book as enacted.'),
    title: searchText.describe('Case-insensitive Finnish or Swedish title substring.'),
    keyword: searchText.describe(
      'Exact Finlex keyword label. The first page also tries initial capitalization if there are no matches.',
    ),
    category: blankAsUndefined(
      z.enum(Object.keys(statuteCategories) as (keyof typeof statuteCategories)[]).optional(),
    ).describe('Filter new_statute or amending_statute in the as_enacted collection.'),
    statute_type: blankAsUndefined(
      z
        .string()
        .trim()
        .regex(/^[\p{L}]+(?:-[\p{L}]+)*$/u)
        .optional(),
    ).describe(
      'Finlex statute type slug (act, decree, decision, announcement) or Finnish alias (laki, asetus, päätös, ilmoitus). See filaw_list_reference.',
    ),
    in_force: blankBoolean(z.boolean().optional()).describe(
      'Filter by Finlex in-force metadata. Available only for the consolidated collection.',
    ),
  }),
  output: z.object({
    ...searchPageFields,
    items: z
      .array(statuteRow.describe('One statute expression and its collection metadata.'))
      .describe('Matching statute expressions in Finlex list order.'),
  }),
  errors: [
    {
      reason: 'invalid_finlex_xml',
      code: JsonRpcErrorCode.SerializationError,
      when: 'Finlex did not supply a valid legal XML document.',
      recovery: 'Open the source document directly in Finlex.',
      thrownBy: 'service',
    },
    {
      reason: 'missing_expression_uri',
      code: JsonRpcErrorCode.SerializationError,
      when: 'A Finlex XML document omits its expression URI.',
      recovery: 'Find the published expression directly in Finlex.',
      thrownBy: 'service',
    },
    {
      reason: 'invalid_year_range',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The start year is after the end year.',
      recovery: 'Set start_year to the end year or an earlier year.',
      thrownBy: 'service',
    },
    {
      reason: 'cursor_mismatch',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The continuation cursor is invalid for this search.',
      recovery: 'Restart without cursor, then continue using next_cursor with the same filters.',
      thrownBy: 'service',
    },
    {
      reason: 'unexpected_source_shape',
      code: JsonRpcErrorCode.SerializationError,
      when: 'Finlex supplied malformed or inconsistent data.',
      recovery: 'Consult the document or search results directly in Finlex.',
      thrownBy: 'service',
    },
    {
      reason: 'finlex_response_too_large',
      code: JsonRpcErrorCode.SerializationError,
      when: 'Finlex exceeded the source response size limit.',
      recovery: 'Narrow the selection or open the original in Finlex.',
      thrownBy: 'service',
    },
    {
      reason: 'unsupported_category_filter',
      code: JsonRpcErrorCode.ValidationError,
      when: 'category is available only for the as_enacted statute collection.',
      recovery: 'Omit category or set collection to as_enacted.',
    },
    {
      reason: 'unsupported_in_force_filter',
      code: JsonRpcErrorCode.ValidationError,
      when: 'in_force is available only for the consolidated statute collection.',
      recovery: 'Omit in_force or set collection to consolidated.',
    },
  ],
  async handler(input, ctx) {
    if (input.collection === 'as_enacted' && input.in_force !== undefined) {
      throw ctx.fail('unsupported_in_force_filter');
    }
    if (input.collection === 'consolidated' && input.category !== undefined) {
      throw ctx.fail('unsupported_category_filter');
    }
    const lowered = input.statute_type?.toLowerCase();
    const statuteType =
      statuteTypes.find(({ label }) => label.toLowerCase() === lowered)?.slug ?? lowered;
    const { rows, limit, next_cursor, notices } = await searchDocuments(
      input,
      {
        type: statuteSlugs[input.collection],
        title: input.title,
        keyword: input.keyword,
        capitalizeKeyword: true,
        statuteType,
        statuteCategory: input.category && statuteCategories[input.category].slug,
        inForce: input.in_force,
      },
      ctx.signal,
    );
    const items = rows.map(({ node, fromPage, change_status, modified }) => {
      const uri = expressionUri(node);
      const [year, number] = documentPath(uri)?.split('/').slice(-3) ?? [];
      if (!year || !number)
        throw sourceShapeError('Finlex returned a statute without a year and number.');
      const page_url = finlexPageUrl(uri);
      const force = attr(first(first(node, 'proprietary'), 'isInForce'), 'value');
      const hasText = statuteHasText(node);
      const pdfStubFromPage =
        !hasText && fromPage && attr(first(node, 'FRBRformat'), 'value')?.toLowerCase() === 'pdf';
      return {
        number: `${number}/${year}`,
        uri,
        ...(page_url && { page_url }),
        title: documentTitle(node),
        type: referencedLabel(node, 'typeStatute'),
        is_in_force: force === 'true' ? true : force === 'false' ? false : undefined,
        latest_served_version: input.collection === 'consolidated' ? statuteLabel(uri) : undefined,
        keywords: keywords(node),
        ...(pdfStubFromPage ? {} : { has_text: hasText }),
        ...(modified !== undefined && { modified }),
        change_status,
      };
    });
    if (items.some((item) => item.has_text === false)) {
      notices.push(
        'Finlex returned title-only records. For title searches, a nominative form such as työsopimuslaki may also find other expressions.',
      );
    }
    if (items.length === 0) {
      const unlistedType = statuteType && !statuteTypes.some(({ slug }) => slug === statuteType);
      notices.push(
        input.cursor
          ? 'This continuation page has no further matches.'
          : unlistedType
            ? 'No matches for these filters. Check statute_type against filaw_list_reference or retry without the type filter.'
            : 'Titles are Finnish or Swedish substrings. Try an exact Finlex keyword, relax the in-force filter, or use filaw_lookup_citation for a known number.',
      );
    }
    return { items, limit, next_cursor, source: credit, ...(notices.length > 0 && { notices }) };
  },
});
