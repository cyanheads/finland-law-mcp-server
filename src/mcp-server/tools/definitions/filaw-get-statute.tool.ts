/**
 * @fileoverview Read statute metadata, outlines, chapters, and commencement.
 * @module mcp-server/tools/definitions/filaw-get-statute
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { getStatute } from '@/services/finlex/statutes.js';
import {
  address,
  commencementBlocks,
  evidence,
  identityFields,
  issues,
  selection,
  snapshotVariants,
  statuteJson,
} from './statute-schemas.js';

const outline = {
  heading: z.string().optional().describe('Finlex heading.'),
  snapshot_variants: snapshotVariants,
  path: z.string().optional().describe('Stable structural path.'),
  state: z
    .enum(['effective', 'future', 'absent', 'repealed', 'snapshot', 'unresolved'])
    .optional()
    .describe('Date or snapshot status.'),
  wording: z
    .string()
    .optional()
    .describe('Section wording or additional chapter text that is absent from the section rows.'),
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
    include_evidence: z
      .boolean()
      .optional()
      .describe('Include per-section evidence in an outline. Chapter reads always include it.'),
    part: z
      .string()
      .trim()
      .optional()
      .describe('Chapter such as 7 luku, or entry_into_force. Omit for the outline.'),
    commencement_labels: z
      .array(z.string())
      .optional()
      .describe(
        'Adoption labels such as 20251390 to select specific blocks when part is entry_into_force. Blank entries are ignored; omit for all blocks.',
      ),
  }),
  output: z.object({
    ...identityFields,
    commencement_blocks: commencementBlocks,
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
      .describe('Decrees issued under the statute, with titles when resolved for an outline.'),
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
            translation_type: z
              .string()
              .optional()
              .describe('Finlex translation type when recorded, such as file or titleOnly.'),
            url: z
              .string()
              .optional()
              .describe(
                'Translation download URL when Finlex serves a file component; omitted for title-only records.',
              ),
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
        pdf: z.string().optional().describe('Confirmed Finlex PDF URL.'),
        pdf_notice: z.string().optional().describe('Reason PDF availability is uncertain.'),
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
    enacting_clause: z
      .string()
      .optional()
      .describe(
        'Published Statute Book enacting clause in Markdown on as-enacted outlines, when present.',
      ),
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
    missing_commencement_labels: z
      .array(z.string())
      .optional()
      .describe(
        'Requested commencement_labels absent from the selected expression, when filtered.',
      ),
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
      reason: 'asof_with_as_enacted',
      code: JsonRpcErrorCode.ValidationError,
      when: 'An as-enacted read includes an effective date or adoption label.',
      recovery: 'Omit asof and version, or use the consolidated collection.',
      thrownBy: 'service',
    },
    {
      reason: 'conflicting_statute_selectors',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A consolidated read includes both an effective date and an adoption label.',
      recovery: 'Choose asof for effective wording or version for an adopted expression.',
      thrownBy: 'service',
    },
    {
      reason: 'before_earliest_served_wording',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The requested date precedes verified source coverage.',
      recovery: 'Choose a later asof date or consult earlier Statute Book material.',
      thrownBy: 'service',
    },
    {
      reason: 'invalid_statute_part',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The part selector is not a recognized chapter or commencement selector.',
      recovery: 'Select a chapter such as 7 luku or use entry_into_force.',
      thrownBy: 'service',
    },
    {
      reason: 'commencement_labels_without_entry_into_force',
      code: JsonRpcErrorCode.ValidationError,
      when: 'commencement_labels is supplied without part set to entry_into_force.',
      recovery:
        'Set part to entry_into_force to filter commencement blocks, or omit commencement_labels.',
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
  handler: (input, ctx) => getStatute(input, ctx.signal),
  format: statuteJson,
});
