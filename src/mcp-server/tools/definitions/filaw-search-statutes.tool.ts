/**
 * @fileoverview Discover Finnish statutes in the Statute Book or consolidated collection.
 * @module mcp-server/tools/definitions/filaw-search-statutes
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import type { Element } from '@xmldom/xmldom';
import { getDocument } from '../../../services/finlex/client.js';
import {
  credit,
  documentTitle,
  keywords,
  referencedLabel,
} from '../../../services/finlex/document-metadata.js';
import { isRenamedAct } from '../../../services/finlex/identity.js';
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
  matched_title: z
    .string()
    .optional()
    .describe(
      'Former statute title that matched the title search when the act has since been renamed; title and other fields reflect the current consolidated expression.',
    ),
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
    title: searchText.describe(
      'Case-insensitive Finnish or Swedish title substring. Write å, ä, and ö as published. Consolidated titles in Finlex can contain embedded line breaks or non-breaking spaces that break multi-word substring matches; if a multi-word search misses acts, try collection: "as_enacted" or one distinctive word.',
    ),
    keyword: searchText.describe(
      'Exact Finlex keyword label. Write å, ä, and ö as published. The first page also tries initial capitalization if there are no matches.',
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
    const checkRenamed = input.collection === 'consolidated' && input.title !== undefined;
    const resolvedRows = await Promise.all(
      rows.map(async ({ node, fromPage, change_status, modified }) => {
        let uri = expressionUri(node);
        let [year, number] = documentPath(uri)?.split('/').slice(-3) ?? [];
        if (!year || !number)
          throw sourceShapeError('Finlex returned a statute without a year and number.');
        let current = node;
        let currentFromPage = fromPage;
        let matchedTitle: string | undefined;
        let unrefreshedNumber: string | undefined;
        if (checkRenamed && isRenamedAct(node)) {
          const listedTitle = documentTitle(node);
          const latestPath = `/akn/fi/act/${statuteSlugs.consolidated}/${year}/${number}/${input.language}@latest`;
          const minVersion = statuteLabel(uri);
          let latestNode: Element | undefined;
          try {
            latestNode = await getDocument(latestPath, ctx.signal, {
              ...(minVersion && { minVersion }),
              retries: 0,
            });
          } catch (error) {
            ctx.signal.throwIfAborted();
            if (
              (error instanceof Error && error.name === 'AbortError') ||
              (error instanceof McpError && error.code === JsonRpcErrorCode.RequestCancelled)
            ) {
              throw error;
            }
          }
          if (latestNode) {
            current = latestNode;
            currentFromPage = false;
            uri = expressionUri(latestNode);
            [year, number] = documentPath(uri)?.split('/').slice(-3) ?? [];
            if (!year || !number)
              throw sourceShapeError('Finlex returned a statute without a year and number.');
            const currentTitle = documentTitle(latestNode);
            if (
              listedTitle &&
              currentTitle &&
              listedTitle.replace(/\s+/gu, ' ').trim().toLowerCase() !==
                currentTitle.replace(/\s+/gu, ' ').trim().toLowerCase()
            ) {
              matchedTitle = listedTitle;
            }
          } else {
            unrefreshedNumber = `${number}/${year}`;
          }
        }
        const page_url = finlexPageUrl(uri);
        const force = attr(first(first(current, 'proprietary'), 'isInForce'), 'value');
        const hasText = statuteHasText(current);
        const pdfStubFromPage =
          !hasText &&
          currentFromPage &&
          attr(first(current, 'FRBRformat'), 'value')?.toLowerCase() === 'pdf';
        return {
          unrefreshedNumber,
          item: {
            number: `${number}/${year}`,
            uri,
            ...(page_url && { page_url }),
            title: documentTitle(current),
            ...(matchedTitle && { matched_title: matchedTitle }),
            type: referencedLabel(current, 'typeStatute'),
            is_in_force: force === 'true' ? true : force === 'false' ? false : undefined,
            latest_served_version:
              input.collection === 'consolidated' ? statuteLabel(uri) : undefined,
            keywords: keywords(current),
            ...(pdfStubFromPage ? {} : { has_text: hasText }),
            ...(modified !== undefined && { modified }),
            change_status,
          },
        };
      }),
    );
    const items = resolvedRows.map(({ item }) => item);
    const unrefreshedRenamed = resolvedRows
      .map(({ unrefreshedNumber }) => unrefreshedNumber)
      .filter((value): value is string => value !== undefined);
    if (unrefreshedRenamed.length > 0) {
      notices.push(
        `Could not refresh @latest for renamed ${unrefreshedRenamed.length === 1 ? 'act' : 'acts'} ${unrefreshedRenamed.join(', ')}; returned row metadata reflects the matched list version rather than a verified @latest expression.`,
      );
    }
    if (items.some((item) => item.has_text === false)) {
      notices.push(
        'Finlex returned title-only records. For title searches, a nominative form such as työsopimuslaki may also find other expressions.',
      );
    }
    if (
      input.collection === 'consolidated' &&
      input.title !== undefined &&
      /\s/u.test(input.title) &&
      !next_cursor
    ) {
      notices.push(
        'Consolidated titles in Finlex can contain embedded line breaks or non-breaking spaces that cause multi-word title searches to miss matching acts. To check for missed acts, retry with collection: "as_enacted" or search by one distinctive word.',
      );
    }
    if (items.length === 0) {
      const unlistedType = statuteType && !statuteTypes.some(({ slug }) => slug === statuteType);
      notices.push(
        input.cursor
          ? 'This continuation page has no further matches.'
          : unlistedType
            ? 'No matches for these filters. Check statute_type against filaw_list_reference or retry without the type filter.'
            : 'Titles are Finnish or Swedish substrings; write å, ä, and ö as published. Try an exact Finlex keyword, relax the in-force filter, or use filaw_lookup_citation for a known number.',
      );
    }
    return { items, limit, next_cursor, source: credit, ...(notices.length > 0 && { notices }) };
  },
});
