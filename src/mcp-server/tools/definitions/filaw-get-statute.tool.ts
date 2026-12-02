/**
 * @fileoverview Read statute metadata, outlines, chapters, and commencement.
 * @module mcp-server/tools/definitions/filaw-get-statute
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { getStatute } from '@/services/finlex/statutes.js';
import {
  address,
  evidence,
  identityFields,
  issues,
  selection,
  statuteJson,
} from './statute-schemas.js';

const outline = {
  heading: z.string().optional().describe('Finlex heading.'),
  path: z.string().optional().describe('Stable structural path.'),
  state: z
    .enum(['effective', 'future', 'absent', 'repealed', 'snapshot', 'unresolved'])
    .optional()
    .describe('Date or snapshot status.'),
  wording: z.string().optional().describe('Text established for the requested chapter.'),
  evidence: evidence.optional().describe('Commencement and expression evidence.'),
  unresolved: issues.optional().describe('Paths and reasons left unresolved.'),
};
const section = z
  .object({
    ...outline,
    address: address.optional().describe('Section address for filaw_get_provision.'),
  })
  .describe('Section in the statute outline.');

/** Read a statute outline, a selected chapter, or published commencement provisions. */
export const filawGetStatute = tool('filaw_get_statute', {
  title: 'Read Finnish Statute',
  description:
    'Read a Finnish statute outline with metadata, one chapter with its wording, or published entry-into-force provisions. Use filaw_get_provision for individual addresses. Select as_enacted for original Statute Book text or an exact version for adopted snapshot wording.',
  annotations: { readOnlyHint: true, openWorldHint: true },
  input: z.object({
    ...selection,
    part: z
      .string()
      .trim()
      .optional()
      .describe('Chapter such as 7 luku, or entry_into_force. Omit for the outline.'),
  }),
  output: z.object({
    ...identityFields,
    status: z
      .enum(['found', 'not_found', 'ambiguous', 'part_not_found', 'title_only'])
      .describe('Statute and part resolution outcome.'),
    part: z.string().optional().describe('Requested chapter or entry_into_force, when supplied.'),
    type: z.string().optional().describe('Finlex statute type.'),
    administrative_branch: z.string().optional().describe('Finlex administrative branch.'),
    is_in_force: z.boolean().optional().describe('Current Finlex in-force flag.'),
    effective_from: z.string().optional().describe('Statute commencement date.'),
    effective_to: z.string().optional().describe('Statute last effective day.'),
    keywords: z.array(z.string()).optional().describe('Finlex keyword labels.'),
    issued_under_this_act: z
      .array(
        z
          .object({
            number: z.string().describe('Referenced decree number/year.'),
            uri: z.string().describe('Finlex reference URI.'),
            title: z.string().optional().describe('Referenced decree title.'),
          })
          .describe('Decree referenced by the statute.'),
      )
      .optional()
      .describe('Decrees issued under the statute.'),
    corrigenda: z
      .array(
        z
          .object({
            uri: z.string().describe('Affected expression URI.'),
            url: z.string().describe('Corrigendum download URL.'),
            published: z.string().optional().describe('Recorded publication date.'),
          })
          .describe('One published correction.'),
      )
      .optional()
      .describe('Published corrections.'),
    translations: z
      .array(
        z
          .object({
            uri: z.string().describe('Translation expression URI.'),
            language: z.string().optional().describe('Translation language.'),
            translated: z.string().optional().describe('Recorded translation date.'),
            last_amendment: z.string().optional().describe('Last included amendment number/year.'),
            url: z.string().describe('Translation download URL.'),
          })
          .describe('One translation expression.'),
      )
      .optional()
      .describe('Finlex foreign-language translations.'),
    preparatory_works: z
      .array(z.string())
      .optional()
      .describe('Recorded original preparatory-work references.'),
    downloads: z
      .object({
        akn: z.string().describe('Finlex Akoma Ntoso URL.'),
        pdf: z.string().describe('Finlex PDF URL.'),
      })
      .optional()
      .describe('Source manifestation links.'),
    chapters: z
      .array(
        z
          .object({
            ...outline,
            number: z.string().optional().describe('Chapter identifier.'),
            sections: z.array(section).describe('Sections within the chapter.'),
          })
          .describe('One chapter and its sections.'),
      )
      .optional()
      .describe('Chapter outline.'),
    sections: z.array(section).optional().describe('Sections outside numbered chapters.'),
    unnumbered_text: z
      .string()
      .optional()
      .describe('Finlex link for text without numbered headings, when supplied.'),
    commencement: z
      .array(
        z
          .object({
            path: z.string().optional().describe('Commencement block path.'),
            label: z.string().optional().describe('Controlling adoption label.'),
            effective_from: z.array(z.string()).describe('Recorded commencement dates.'),
            effective_to: z.array(z.string()).describe('Recorded last effective days.'),
            markdown: z.string().describe('Published text and transitional rules.'),
          })
          .describe('One source commencement block.'),
      )
      .optional()
      .describe('Published commencement blocks of the selected expression.'),
  }),
  handler: (input, ctx) => getStatute(input, ctx.signal),
  format: statuteJson,
});
