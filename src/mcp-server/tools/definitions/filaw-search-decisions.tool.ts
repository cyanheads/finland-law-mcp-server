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
  searchDocuments,
  searchFilters,
  searchPageFields,
  searchText,
} from '../../../services/finlex/search.js';
import { decisionSlugs } from '../../../services/finlex/vocabulary.js';

/** Search the selected court collection and expose the published first headnote paragraph. */
export const searchDecisionsTool = tool('filaw_search_decisions', {
  title: 'Search Finnish Court Decisions',
  description:
    'Find KKO or KHO decisions by exact Finlex keyword, year, or publication change date. Results start with the oldest matches. Use filaw_get_decision to read a decision.',
  annotations: { readOnlyHint: true, openWorldHint: true },
  input: searchFilters.extend({
    court: z
      .enum(['KKO', 'KHO'])
      .describe('Supreme Court (KKO) or Supreme Administrative Court (KHO).'),
    type: z
      .enum(['precedent', 'other_decision', 'summary_archive'])
      .default('precedent')
      .describe('Decision collection. The summary archive is available only for KHO.'),
    keyword: searchText.describe(
      'Exact Finlex keyword label. The first page also tries initial capitalization if there are no matches.',
    ),
  }),
  output: z.object({
    ...searchPageFields,
    items: z
      .array(
        decisionSummarySchema
          .extend({ change_status: changeStatus })
          .describe('One decision expression and its published metadata.'),
      )
      .describe('Matching decisions in Finlex list order.'),
  }),
  errors: [
    {
      reason: 'unsupported_decision_type',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The summary archive is available only for KHO.',
      recovery: 'Use KHO for summary_archive or select precedent or other_decision.',
    },
  ],
  async handler(input, ctx) {
    const { court, type, keyword } = input;
    if (court === 'KKO' && type === 'summary_archive') {
      throw ctx.fail('unsupported_decision_type');
    }
    const slug = type === 'summary_archive' ? decisionSlugs.KHO[type] : decisionSlugs[court][type];
    const { rows, limit, next_cursor, notices } = await searchDocuments(
      input,
      {
        type: slug,
        keyword,
        capitalizeKeyword: true,
      },
      ctx.signal,
    );
    if (rows.length === 0) {
      notices.push(
        input.cursor
          ? 'This continuation page has no further matches.'
          : 'Keywords match Finlex labels exactly. Use filaw_get_decision to read keywords on a related decision.',
      );
    }
    return {
      items: rows.map(({ node, change_status }) => ({ ...decisionSummary(node), change_status })),
      limit,
      next_cursor,
      source: credit,
      ...(notices.length > 0 && { notices }),
    };
  },
});
