/**
 * @fileoverview Page through amendment history and linked preparatory works.
 * @module mcp-server/tools/definitions/filaw-list-amendments
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { listAmendments } from '@/services/finlex/statutes.js';
import { inputLanguage } from '@/services/finlex/vocabulary.js';
import { blankAsUndefined, blankNumber } from './input-helpers.js';
import {
  day,
  missFields,
  provisionSelectorInput,
  statute,
  statuteJson,
} from './statute-schemas.js';

const amendmentStatus = z
  .enum(['adopted', 'in_force', 'expired', 'unknown'])
  .describe(
    'Adopted before commencement, in force today, expired, or unknown when the dates do not establish one act-wide status.',
  );

/** List amendment acts in descending adoption order. */
export const filawListAmendments = tool('filaw_list_amendments', {
  title: 'List Finnish Statute Amendments',
  description:
    'Page through a consolidated statute’s amending acts, newest first by year and number. Filter by commencement date, current status in Europe/Helsinki, or section mentions in Finlex editorial notes. Editorial notes may omit changes. Find preparatory works and served version labels where available. Use filaw_get_statute with collection as_enacted to read an amending act.',
  annotations: { readOnlyHint: true, openWorldHint: true },
  input: z.object({
    statute,
    language: inputLanguage,
    provision: blankAsUndefined(provisionSelectorInput.optional()).describe(
      'Match a section such as 7:3 or 7 luku 3 § in Finlex editorial notes. Include the chapter for an ambiguous section. Subsections and items are not accepted.',
    ),
    effective_from: day.describe(
      'Earliest commencement date, inclusive, matching recorded act dates and commencement-clause start dates.',
    ),
    effective_to: day.describe(
      'Latest commencement date, inclusive, matching recorded act dates and commencement-clause start dates.',
    ),
    status: blankAsUndefined(amendmentStatus.optional()).describe('Filter by current status.'),
    limit: blankNumber(z.number().int().positive().default(25)).describe(
      'Page size, reduced to 100 if larger.',
    ),
    offset: blankNumber(z.number().int().nonnegative().default(0)).describe(
      'Zero-based offset after filtering.',
    ),
  }),
  output: z.object({
    ...missFields,
    status: z.enum(['found', 'not_found', 'ambiguous']).describe('Statute resolution outcome.'),
    statute: z.string().optional().describe('Canonical statute number/year.'),
    asof: z.iso.date().describe('Date used for status.'),
    expression_uri: z
      .string()
      .optional()
      .describe('Latest consolidated Finlex expression used as evidence.'),
    page_url: z
      .string()
      .optional()
      .describe('Human-readable finlex.fi web page URL for this consolidated statute.'),
    first_served_version: z
      .string()
      .optional()
      .describe('Earliest consolidated version served in this language.'),
    notices: z.array(z.string()).optional().describe('Statute selection notices.'),
    rows: z
      .array(
        z
          .object({
            act: z.string().describe('Amending act number/year.'),
            uri: z.string().describe('Amending act Statute Book URI.'),
            page_url: z
              .string()
              .optional()
              .describe(
                'Human-readable finlex.fi web page URL for this amending act in the Statute Book.',
              ),
            served_version: z
              .string()
              .optional()
              .describe('Amendment’s served consolidation label.'),
            status: amendmentStatus,
            effective_from: z.array(z.string()).describe('Recorded start dates.'),
            other_starts: z
              .array(z.string())
              .optional()
              .describe(
                'Additional calendar start dates stated in the commencement block that are not already in effective_from, sorted ascending.',
              ),
            effective_to: z.array(z.string()).describe('Recorded last effective days.'),
            editorial_note: z.string().optional().describe('Finlex editorial note.'),
            change: z
              .enum(['amended', 'added', 'repealed'])
              .optional()
              .describe(
                'Single operation established by the editorial note for the selected section.',
              ),
            commencement: z
              .string()
              .optional()
              .describe('Published commencement and transitional text.'),
            preparatory_works: z
              .array(z.string())
              .describe('HE or RP, committee report, and parliamentary response references.'),
          })
          .describe('One Statute Book amendment.'),
      )
      .optional()
      .describe('Amendments on this page.'),
    limit: z.number().optional().describe('Effective page size.'),
    offset: z.number().optional().describe('Effective page offset.'),
    total: z.number().optional().describe('Number of matching amendment acts.'),
    undated_rows: z
      .number()
      .int()
      .nonnegative()
      .optional()
      .describe(
        'Rows excluded by the date filter because they have neither a recorded nor a stated start date, counted after status filtering and before provision filtering and pagination.',
      ),
    unscoped_rows: z
      .number()
      .int()
      .nonnegative()
      .optional()
      .describe(
        'Rows excluded by the provision filter because their editorial scope is uncertain, counted after date and status filters and before pagination.',
      ),
    next_offset: z.number().optional().describe('Offset for the next page if more rows match.'),
    limit_clamp: z.string().optional().describe('Notice when the page size was clamped.'),
  }),
  errors: [
    {
      reason: 'invalid_amendment_provision',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The selector is not a section address or includes a subsection or item.',
      recovery: 'Use a section address such as 7:3 without a subsection or item.',
      thrownBy: 'service',
    },
    {
      reason: 'ambiguous_amendment_provision',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The section number alone does not identify one provision in a chaptered statute.',
      recovery: 'Include both the chapter and section, for example 7:3.',
      thrownBy: 'service',
    },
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
      reason: 'invalid_effective_date_range',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The effective-from date is after the effective-to date.',
      recovery: 'Set effective_from to effective_to or an earlier date.',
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
  handler: (input, ctx) => listAmendments(input, ctx.signal),
  format: statuteJson,
});
