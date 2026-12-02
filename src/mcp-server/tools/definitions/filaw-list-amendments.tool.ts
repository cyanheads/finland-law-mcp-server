/**
 * @fileoverview Page through amendment history and linked preparatory works.
 * @module mcp-server/tools/definitions/filaw-list-amendments
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { listAmendments } from '@/services/finlex/statutes.js';
import { day, inputLanguage, missFields, statute, statuteJson } from './statute-schemas.js';

const amendmentStatus = z
  .enum(['adopted', 'in_force', 'expired', 'unknown'])
  .describe(
    'Adopted before commencement, in force today, expired, or unknown when the dates do not establish one act-wide status.',
  );

/** List amendment acts in descending adoption order. */
export const filawListAmendments = tool('filaw_list_amendments', {
  title: 'List Finnish Statute Amendments',
  description:
    'Page through a consolidated statute’s amending acts, newest first by year and number. Filter by recorded commencement date or current status in Europe/Helsinki. Find preparatory works and served version labels where available. Use filaw_get_statute with collection as_enacted to read an amending act.',
  annotations: { readOnlyHint: true, openWorldHint: true },
  input: z.object({
    statute,
    language: inputLanguage,
    effective_from: day.optional().describe('Earliest recorded commencement date, inclusive.'),
    effective_to: day.optional().describe('Latest recorded commencement date, inclusive.'),
    status: z
      .union([z.literal(''), amendmentStatus])
      .optional()
      .describe('Filter by current status.'),
    limit: z.number().int().positive().default(25).describe('Page size, reduced to 100 if larger.'),
    offset: z
      .number()
      .int()
      .nonnegative()
      .default(0)
      .describe('Zero-based offset after filtering.'),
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
    first_served_version: z
      .string()
      .optional()
      .describe('Earliest consolidated version served in this language.'),
    rows: z
      .array(
        z
          .object({
            act: z.string().describe('Amending act number/year.'),
            uri: z.string().describe('Amending act Statute Book URI.'),
            served_version: z
              .string()
              .optional()
              .describe('Amendment’s served consolidation label.'),
            status: amendmentStatus,
            effective_from: z.array(z.string()).describe('Recorded start dates.'),
            effective_to: z.array(z.string()).describe('Recorded last effective days.'),
            editorial_note: z.string().optional().describe('Finlex editorial note.'),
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
    next_offset: z.number().optional().describe('Offset for the next page if more rows match.'),
    limit_clamp: z.string().optional().describe('Notice when the page size was clamped.'),
  }),
  handler: (input, ctx) => listAmendments(input, ctx.signal),
  format: statuteJson,
});
