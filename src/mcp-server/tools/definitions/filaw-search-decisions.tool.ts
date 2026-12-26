/**
 * @fileoverview Discover KKO and KHO decisions by exact Finlex keyword and year.
 * @module mcp-server/tools/definitions/filaw-search-decisions
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  credit,
  decisionSummary,
  decisionSummarySchema,
} from '../../../services/finlex/document-metadata.js';
import {
  changeStatus,
  recordModified,
  searchDocuments,
  searchFilters,
  searchPageFields,
  searchText,
} from '../../../services/finlex/search.js';
import {
  decisionCourts,
  decisionSlug,
  decisionType,
  decisionTypes,
} from '../../../services/finlex/vocabulary.js';
import { blankAsUndefined } from './input-helpers.js';

/** Search the selected court collection and expose the published first headnote paragraph. */
export const searchDecisionsTool = tool('filaw_search_decisions', {
  title: 'Search Finnish Court Decisions',
  description:
    'Find KKO, KHO, TT, or MAO decisions by exact Finlex keyword, diary number, year, exact issue date, or publication change date. Results default to oldest first by year and number; set order to recently_changed for newest Finlex record changes first (modified is when Finlex last changed the record, not when the court decided it). Pass a result URI to filaw_get_decision to read it.',
  annotations: { readOnlyHint: true, openWorldHint: true },
  input: searchFilters.extend({
    court: z
      .enum(decisionCourts)
      .describe(
        'Supreme Court (KKO), Supreme Administrative Court (KHO), Labour Court (TT), or Market Court (MAO).',
      ),
    type: blankAsUndefined(z.enum(decisionTypes).optional()).describe(
      'Defaults to precedent for KKO and KHO or decision for TT and MAO. The summary archive is available only for KHO.',
    ),
    keyword: searchText.describe(
      'Exact Finlex keyword label. Write å, ä, and ö as published. The first page also tries initial capitalization if there are no matches.',
    ),
    diary_number: searchText.describe('Exact published diary number, for example S2022/77.'),
  }),
  output: z.object({
    ...searchPageFields,
    items: z
      .array(
        decisionSummarySchema
          .extend({ modified: recordModified, change_status: changeStatus })
          .describe('One decision expression and its published metadata.'),
      )
      .describe('Matching decisions in Finlex list order.'),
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
      reason: 'unsupported_decision_type',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The selected court does not publish the requested collection.',
      recovery: 'Use KHO for summary_archive or select precedent or other_decision.',
    },
  ],
  async handler(input, ctx) {
    const { court, type, keyword, diary_number } = input;
    const primary = decisionType(court);
    const slug = decisionSlug(court, type ?? primary);
    if (!slug)
      throw ctx.fail(
        'unsupported_decision_type',
        undefined,
        type === 'summary_archive' && court === 'KKO'
          ? undefined
          : { recovery: { hint: `Omit type or use ${primary} for ${court}.` } },
      );
    const { rows, limit, next_cursor, notices } = await searchDocuments(
      input,
      {
        type: slug,
        keyword,
        capitalizeKeyword: true,
        diaryNumber: diary_number,
      },
      ctx.signal,
    );
    if (rows.length === 0) {
      notices.push(
        input.cursor
          ? 'This continuation page has no further matches.'
          : diary_number
            ? 'Check the exact diary number, court, collection and language, or relax other filters.'
            : 'Keywords match Finlex labels exactly; write å, ä, and ö as published. Use filaw_get_decision to read keywords on a related decision.',
      );
    }
    return {
      items: rows.map(({ node, change_status, modified }) => ({
        ...decisionSummary(node),
        ...(modified !== undefined && { modified }),
        change_status,
      })),
      limit,
      next_cursor,
      source: credit,
      ...(notices.length > 0 && { notices }),
    };
  },
});
