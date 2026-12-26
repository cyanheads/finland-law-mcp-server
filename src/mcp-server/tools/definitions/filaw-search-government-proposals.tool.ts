/**
 * @fileoverview Discover Finnish government proposals by title or publication filters.
 * @module mcp-server/tools/definitions/filaw-search-government-proposals
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  credit,
  proposalSummary,
  proposalSummarySchema,
} from '../../../services/finlex/document-metadata.js';
import {
  changeStatus,
  recordModified,
  searchDocuments,
  searchFilters,
  searchPageFields,
  searchText,
} from '../../../services/finlex/search.js';
import { proposalSlug } from '../../../services/finlex/vocabulary.js';

/** Search government proposals and report the source's text availability. */
export const searchGovernmentProposalsTool = tool('filaw_search_government_proposals', {
  title: 'Search Finnish Government Proposals',
  description:
    'Find government proposals by Finnish or Swedish title substring, year, exact issue date, or publication change date. Results default to oldest first by year and number; set order to recently_changed for newest Finlex record changes first (modified is when Finlex last changed the record, not when the proposal was issued). Use filaw_get_government_proposal to read a proposal.',
  annotations: { readOnlyHint: true, openWorldHint: true },
  input: searchFilters.extend({
    title: searchText.describe(
      'Case-insensitive Finnish or Swedish title substring. Write å, ä, and ö as published. Proposal titles in Finlex can contain extra spaces or embedded line breaks that break multi-word substring matches; if a multi-word search misses proposals, try one distinctive word.',
    ),
  }),
  output: z.object({
    ...searchPageFields,
    items: z
      .array(
        proposalSummarySchema
          .extend({ modified: recordModified, change_status: changeStatus })
          .describe('One government proposal expression and its published metadata.'),
      )
      .describe('Matching government proposal expressions in Finlex list order.'),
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
  ],
  async handler(input, ctx) {
    const { rows, limit, next_cursor, notices } = await searchDocuments(
      input,
      {
        type: proposalSlug,
        title: input.title,
      },
      ctx.signal,
    );
    if (input.title !== undefined && /\s/u.test(input.title) && !next_cursor) {
      notices.push(
        'Government proposal titles in Finlex can contain extra spaces or embedded line breaks that cause multi-word title searches to miss matching proposals. To check for missed proposals, retry with one distinctive word.',
      );
    }
    if (rows.length === 0) {
      notices.push(
        input.cursor
          ? 'This continuation page has no further matches.'
          : 'Try a Finnish or Swedish title substring such as työsopimuslain; write å, ä, and ö as published. Use filaw_get_statute for proposals linked to a known statute.',
      );
    }
    return {
      items: rows.map(({ node, fromPage, change_status, modified }) => ({
        ...proposalSummary(node, { fromPage }),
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
