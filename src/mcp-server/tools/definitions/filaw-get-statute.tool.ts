/**
 * @fileoverview Read statute metadata, outlines, chapters, and commencement.
 * @module mcp-server/tools/definitions/filaw-get-statute
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { getStatute } from '@/services/finlex/statutes.js';
import { blankAsUndefined, blankBoolean, blankStringArray } from './input-helpers.js';
import {
  address,
  commencementBlocks,
  editorialNotes,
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
    editorial_notes: editorialNotes,
    address: address.optional().describe('Section address for filaw_get_provision.'),
  })
  .describe('Section in the statute outline.');

const annex = z
  .object({
    selector: z
      .string()
      .describe('Positional annex selector for filaw_get_statute part (such as attachment_1).'),
    path: z.string().optional().describe('Stable structural path when present in Finlex XML.'),
    heading: z
      .string()
      .optional()
      .describe(
        'Finlex annex heading, or the printed Liite/Bilaga label when <heading> is omitted.',
      ),
    state: z
      .enum(['effective', 'future', 'absent', 'repealed', 'snapshot', 'unresolved'])
      .optional()
      .describe('Date or snapshot status. Omitted on outline: "chapters".'),
    in_force_wording: z
      .string()
      .optional()
      .describe('Annex wording established as in force on the requested date.'),
    wording: z
      .string()
      .optional()
      .describe('Annex wording on exact-version, as-enacted, or repealed reads.'),
    snapshot_wording: z
      .string()
      .optional()
      .describe(
        'Observed annex wording in the selected source snapshot when dated resolution is unresolved, embeds inline prior wording, or differs from established in-force wording.',
      ),
    prior_wording: z
      .array(
        z
          .object({
            note: z.string().describe('Finlex authorial note introducing the prior wording.'),
            wording: z.string().describe('Prior annex wording in Markdown.'),
            path: z
              .string()
              .optional()
              .describe('Stable structural path of the prior-wording attachment.'),
          })
          .describe('Prior-wording annex sibling attached by a Finlex authorial note.'),
      )
      .min(1)
      .optional()
      .describe('Prior-wording annex siblings separated from the current annex.'),
    editorial_notes: z
      .array(z.string())
      .min(1)
      .optional()
      .describe(
        'Finlex editorial remarks attached to this annex, rendered in Markdown with source links preserved; editorial metadata, not statutory text.',
      ),
    media_links: z
      .array(
        z
          .object({
            label: z.string().describe('Link label from Finlex XML.'),
            url: z.string().describe('Resolved Finlex media URL.'),
          })
          .describe('Resolved Finlex media attachment link such as a PDF annex.'),
      )
      .min(1)
      .optional()
      .describe('Resolved Finlex media links inside the annex, such as PDF-only annexes.'),
    evidence: evidence.optional().describe('Commencement and expression evidence.'),
    unresolved: issues.optional().describe('Paths and reasons left unresolved.'),
  })
  .describe('Annex (liite/bilaga) in the statute outline or selected annex read.');

/** Read a statute outline, a selected chapter, annex, or published commencement provisions. */
export const filawGetStatute = tool('filaw_get_statute', {
  title: 'Read Finnish Statute',
  description:
    'Read a Finnish statute outline with metadata, one chapter or structural part with its wording, an annex (liite/bilaga), or published entry-into-force provisions. Consolidated chaptered statutes with more than 300 logical sections automatically return outline: "chapters" when outline, part, asof, version, and include_evidence are omitted (pass outline: "sections" explicitly to date every section). For other large statutes, start with outline: "chapters" to inspect chapter and part summaries quickly without dating every section, then read a specific chapter or path via part. Use filaw_get_provision for individual section addresses. Select as_enacted for original Statute Book text or an exact version for adopted snapshot wording.',
  annotations: { readOnlyHint: true, openWorldHint: true },
  input: z.object({
    ...selection,
    outline: blankAsUndefined(z.enum(['sections', 'chapters']).optional()).describe(
      'Outline detail when part is omitted: "sections" lists and dates every section; "chapters" returns chapter and chapterless-part summaries with section counts and ranges without fetching older versions or decree titles. Defaults to "chapters" on consolidated chaptered statutes with more than 300 logical sections when outline, part, asof, version, and include_evidence are omitted; otherwise defaults to "sections".',
    ),
    include_evidence: blankBoolean(z.boolean().optional()).describe(
      'Include per-section evidence in a sections outline. Chapter and annex reads always include it. Incompatible with outline: "chapters".',
    ),
    part: blankAsUndefined(z.string().trim().optional()).describe(
      'Chapter (7 luku, 7 kap.), structural path from the outline (part_3__chp_1, chp_7, part_4, body), annex (liite N / bilaga N matched by printed annex number or positional fallback when unnumbered, bare liite/bilaga when sole annex, or positional attachment_N), or entry_into_force. Omit for the outline.',
    ),
    commencement_labels: blankStringArray(z.array(z.string()).optional()).describe(
      'Adoption labels such as 20251390 to select specific blocks when part is entry_into_force. Blank entries are ignored; omit for all blocks.',
    ),
  }),
  output: z.object({
    ...identityFields,
    commencement_blocks: commencementBlocks,
    status: z
      .enum(['found', 'not_found', 'ambiguous', 'part_not_found', 'title_only'])
      .describe('Statute and part resolution outcome.'),
    part: z
      .string()
      .optional()
      .describe('Requested chapter, structural path, annex, or entry_into_force, when supplied.'),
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
            section_count: z
              .number()
              .int()
              .nonnegative()
              .optional()
              .describe('Logical section count in this chapter or part on outline: "chapters".'),
            first_section: z
              .string()
              .optional()
              .describe('First section identifier in this chapter or part on outline: "chapters".'),
            last_section: z
              .string()
              .optional()
              .describe('Last section identifier in this chapter or part on outline: "chapters".'),
            sections: z
              .array(section)
              .optional()
              .describe('Sections within the chapter or part; omitted on outline: "chapters".'),
          })
          .describe('One chapter or chapterless part summary or read.'),
      )
      .optional()
      .describe('Chapter and structural-part outline or selected read.'),
    sections: z.array(section).optional().describe('Sections outside numbered chapters.'),
    annexes: z
      .array(annex)
      .min(1)
      .optional()
      .describe(
        'Annexes (liitteet/bilagor) listed on outlines or returned for an annex part read.',
      ),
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
      when: 'The part selector is not a recognized chapter, structural path, annex, or commencement selector.',
      recovery:
        'Select a chapter (7 luku), structural path (part_3__chp_1, chp_7, part_4), annex (liite 1, bilaga 1, liite, attachment_1), or entry_into_force.',
      thrownBy: 'service',
    },
    {
      reason: 'chapters_outline_incompatible',
      code: JsonRpcErrorCode.ValidationError,
      when: 'outline: "chapters" is combined with part, include_evidence: true, or an explicit asof date.',
      recovery:
        'Omit part, include_evidence, and asof when using outline: "chapters", or use outline: "sections" for dated or part reads.',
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
