/**
 * @fileoverview Discover Finnish government proposals by title or publication filters.
 * @module mcp-server/tools/definitions/filaw-search-government-proposals
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import {
  credit,
  proposalSummary,
  proposalSummarySchema,
} from '../../../services/finlex/document-metadata.js';
import {
  changeStatus,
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
    'Find government proposals by Finnish or Swedish title substring, year, or publication change date. Results start with the oldest matches. Use filaw_get_government_proposal to read a proposal.',
  annotations: { readOnlyHint: true, openWorldHint: true },
  input: searchFilters.extend({
    title: searchText.describe('Case-insensitive Finnish or Swedish title substring.'),
  }),
  output: z.object({
    ...searchPageFields,
    items: z
      .array(
        proposalSummarySchema
          .extend({ change_status: changeStatus })
          .describe('One government proposal expression and its published metadata.'),
      )
      .describe('Matching government proposal expressions in Finlex list order.'),
  }),
  async handler(input, ctx) {
    const { rows, limit, next_cursor, notices } = await searchDocuments(
      input,
      {
        type: proposalSlug,
        title: input.title,
      },
      ctx.signal,
    );
    if (rows.length === 0) {
      notices.push(
        input.cursor
          ? 'This continuation page has no further matches.'
          : 'Try a Finnish or Swedish title substring such as työsopimuslain. Use filaw_get_statute for proposals linked to a known statute.',
      );
    }
    return {
      items: rows.map(({ node, change_status }) => ({ ...proposalSummary(node), change_status })),
      limit,
      next_cursor,
      source: credit,
      ...(notices.length > 0 && { notices }),
    };
  },
});
