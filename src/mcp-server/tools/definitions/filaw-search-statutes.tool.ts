/**
 * @fileoverview Discover Finnish statutes in the Statute Book or consolidated collection.
 * @module mcp-server/tools/definitions/filaw-search-statutes
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, serializationError } from '@cyanheads/mcp-ts-core/errors';
import { documentPath } from '../../../services/finlex/client.js';
import { credit, keywords, referencedLabel } from '../../../services/finlex/document-metadata.js';
import {
  blankFilter,
  changeStatus,
  searchDocuments,
  searchFilters,
  searchPageFields,
  searchText,
} from '../../../services/finlex/search.js';
import {
  statuteHasText,
  statuteLabel,
  statuteTitle,
} from '../../../services/finlex/statute-metadata.js';
import { statuteSlugs, statuteTypes } from '../../../services/finlex/vocabulary.js';
import { attr, expressionUri, first } from '../../../services/finlex/xml.js';

const statuteRow = z.object({
  number: z.string().describe('Canonical statute number/year, including any legacy suffix.'),
  uri: z.string().describe('Exact Finlex expression URI.'),
  title: z.string().optional().describe('Title in the requested language.'),
  type: z.string().optional().describe('Statute type recorded by Finlex.'),
  is_in_force: z.boolean().optional().describe('Finlex in-force metadata for this expression.'),
  latest_served_version: z
    .string()
    .optional()
    .describe('Latest served consolidated adoption label when recorded.'),
  keywords: z.array(z.string()).describe('Exact Finlex keyword labels.'),
  has_text: z.boolean().describe('Whether Finlex supplies statute text in this expression.'),
  change_status: changeStatus,
});

/** Search the chosen statute collection and retain source ordering. */
export const searchStatutesTool = tool('filaw_search_statutes', {
  title: 'Search Finnish Statutes',
  description:
    'Find Finnish statutes by title substring, exact Finlex keyword, year, or statute type. Search uses title and metadata filters. Results start with the oldest matches. Use filaw_get_statute to read a result.',
  annotations: { readOnlyHint: true, openWorldHint: true },
  input: searchFilters.extend({
    collection: z
      .enum(['consolidated', 'as_enacted'])
      .default('consolidated')
      .describe('Consolidated statutes or the Statute Book as enacted.'),
    title: searchText.describe('Case-insensitive Finnish or Swedish title substring.'),
    keyword: searchText.describe('Case-sensitive Finlex keyword label.'),
    statute_type: z
      .union([
        blankFilter,
        z
          .string()
          .trim()
          .regex(/^[\p{L}]+(?:-[\p{L}]+)*$/u)
          .describe('Letters separated by optional hyphens.'),
      ])
      .optional()
      .describe(
        'Finlex statute type slug, such as act or decree. Laki and asetus are accepted aliases.',
      ),
    in_force: z
      .boolean()
      .optional()
      .describe(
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
    const lowered = input.statute_type?.toLowerCase();
    const statuteType =
      statuteTypes.find(({ label }) => label.toLowerCase() === lowered)?.slug ?? lowered;
    const { rows, limit, next_cursor, notices } = await searchDocuments(
      input,
      {
        type: statuteSlugs[input.collection],
        title: input.title,
        keyword: input.keyword,
        statuteType,
        inForce: input.in_force,
      },
      ctx.signal,
    );
    const items = rows.map(({ node, change_status }) => {
      const uri = expressionUri(node);
      const [year, number] = documentPath(uri)?.split('/').slice(-3) ?? [];
      if (!year || !number)
        throw serializationError('Finlex returned a statute without a year and number.');
      const force = attr(first(first(node, 'proprietary'), 'isInForce'), 'value');
      return {
        number: `${number}/${year}`,
        uri,
        title: statuteTitle(node),
        type: referencedLabel(node, 'typeStatute'),
        is_in_force: force === 'true' ? true : force === 'false' ? false : undefined,
        latest_served_version: input.collection === 'consolidated' ? statuteLabel(uri) : undefined,
        keywords: keywords(node),
        has_text: statuteHasText(node),
        change_status,
      };
    });
    if (items.some((item) => !item.has_text)) {
      notices.push(
        'Finlex returned title-only records. Try the nominative title form, such as työsopimuslaki.',
      );
    }
    if (items.length === 0) {
      notices.push(
        input.cursor
          ? 'This continuation page has no further matches.'
          : 'Titles are Finnish or Swedish substrings. Try an exact Finlex keyword, relax the in-force filter, or use filaw_lookup_citation for a known number.',
      );
    }
    return { items, limit, next_cursor, source: credit, ...(notices.length > 0 && { notices }) };
  },
});
