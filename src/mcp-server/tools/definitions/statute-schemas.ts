/**
 * @fileoverview Shared statutory citation, source, and commencement schemas.
 * @module mcp-server/tools/definitions/statute-schemas
 */

import { z } from '@cyanheads/mcp-ts-core';
import { provisionIdentifier } from '@/services/finlex/citation-grammar.js';
import { inputLanguage, languages } from '@/services/finlex/vocabulary.js';
import { blankAsUndefined, blankNumber, blankPositiveDate } from './input-helpers.js';

export const language = z.enum(languages).describe('Finlex expression language.');
export const collection = z
  .enum(['consolidated', 'as_enacted'])
  .describe('Consolidated acts or the original Statute Book.');
export const statute = z
  .string()
  .trim()
  .min(1)
  .describe(
    'Statute number/year (55/2001 or dated 26.1.2001/55), exact Finlex title (with or without number), curated abbreviation, or recognized short name.',
  );
export const day = blankPositiveDate;
export const version = blankAsUndefined(
  z
    .string()
    .regex(/^(?!0000)\d{8}$/)
    .optional(),
);

export const selection = {
  statute,
  collection: blankAsUndefined(collection.default('consolidated')).describe(
    'Use as_enacted for authoritative Statute Book text.',
  ),
  language: inputLanguage,
  asof: day.describe(
    'Consolidated effective date. Defaults to today in Europe/Helsinki without version, except on filaw_get_statute outline: "chapters" (explicit or auto-selected), where asof is omitted.',
  ),
  version: version.describe('Read an exact consolidated adopted expression. Omit asof.'),
};

export const statuteCandidate = z
  .object({
    number: z.string().describe('Canonical statute number/year.'),
    uri: z.string().describe('Finlex expression URI.'),
    page_url: z
      .string()
      .optional()
      .describe('Human-readable Finlex web page URL for this statute.'),
    title: z.string().optional().describe('Finlex title.'),
    is_in_force: z.boolean().optional().describe('Current Finlex in-force flag.'),
    effective_from: z.iso.date().optional().describe('Recorded first effective day.'),
    effective_to: z.iso.date().optional().describe('Last effective day established by Finlex.'),
  })
  .describe('Candidate statute identity and available dates.');

export const missFields = {
  found: z
    .literal(false)
    .optional()
    .describe('False if Finlex did not serve the requested identity.'),
  guidance: z.string().optional().describe('Next step for a miss or ambiguity.'),
  candidates: z.array(statuteCandidate).optional().describe('Candidate statute identities.'),
  language,
  source_credit: z.string().describe('Finlex attribution and licence.'),
};

export const identityFields = {
  ...missFields,
  statute: z.string().optional().describe('Canonical statute number/year.'),
  collection,
  asof: z.iso.date().optional().describe('Date used to resolve effective wording.'),
  version: z.string().optional().describe('Requested exact expression label.'),
  expression_uri: z.string().optional().describe('Selected Finlex expression URI.'),
  page_url: z
    .string()
    .optional()
    .describe(
      'Human-readable finlex.fi web page URL for this statute. For consolidated statutes, the finlex.fi web page shows the latest consolidation and can differ from dated (asof) or exact-version wording.',
    ),
  expression_version: z.string().optional().describe('Adoption label on the selected expression.'),
  latest_version: z
    .string()
    .optional()
    .describe('Latest adoption label available in this language.'),
  first_served_version: z
    .string()
    .optional()
    .describe('Earliest adoption label available in this language.'),
  title_fin: z.string().optional().describe('Finnish Finlex title.'),
  title_swe: z.string().optional().describe('Swedish Finlex title.'),
  authoritative: z.boolean().optional().describe('Finlex authoritative marker.'),
  notices: z.array(z.string()).optional().describe('Statute selection and batch notices.'),
  as_enacted: z
    .object({
      statute,
      collection: z.literal('as_enacted').describe('Statute Book collection.'),
      language,
      uri: z.string().describe('Original expression URI.'),
    })
    .optional()
    .describe('Use this identity to retrieve the as-enacted expression.'),
};

export const address = z
  .object({
    chapter: z
      .string()
      .trim()
      .regex(new RegExp(`^(?:${provisionIdentifier})?$`, 'iu'))
      .optional()
      .describe('Chapter identifier, including any suffix.'),
    section: z
      .string()
      .trim()
      .regex(new RegExp(`^${provisionIdentifier}$`, 'iu'))
      .describe('Section identifier, including any suffix.'),
    subsection: z.number().int().positive().optional().describe('One-based moment number.'),
    item: z.number().int().positive().optional().describe('One-based item number.'),
  })
  .strict()
  .describe('Normalized provision address.');

export const addressInput = z
  .object({
    chapter: blankAsUndefined(
      z
        .string()
        .trim()
        .regex(new RegExp(`^${provisionIdentifier}$`, 'iu'))
        .optional(),
    ).describe('Chapter identifier, including any suffix.'),
    section: z
      .string()
      .trim()
      .regex(new RegExp(`^${provisionIdentifier}$`, 'iu'))
      .describe('Section identifier, including any suffix.'),
    subsection: blankNumber(z.number().int().positive().optional()).describe(
      'One-based moment number.',
    ),
    item: blankNumber(z.number().int().positive().optional()).describe('One-based item number.'),
  })
  .strict()
  .describe('Structured provision address.');

export const citationProvisionInput = z.object({
  statute: z.string().describe('Canonical statute number.'),
  collection,
  language: z.enum(languages).describe('Expression language.'),
  provisions: z.array(address).describe('Cited addresses in source order.'),
});

export const provisionSelector = z
  .union([
    z.string().trim().min(1).describe('A written provision address.'),
    address.describe('A structured provision address.'),
  ])
  .describe('Written or structured provision selector.');

export const provisionSelectorInput = z
  .union([
    z.string().trim().min(1).describe('A written provision address.'),
    addressInput.describe('A structured provision address.'),
  ])
  .describe('Written or structured provision selector.');

export const commencementBlocks = z
  .record(
    z.string().describe('Adoption label.'),
    z.string().describe('Published commencement text.'),
  )
  .optional()
  .describe('Commencement blocks keyed by the adoption labels cited in evidence.');

export const evidence = z
  .array(
    z
      .object({
        path: z.string().describe('Stable element path.'),
        expression_uri: z.string().describe('Expression supplying this evidence.'),
        label: z.string().optional().describe('Controlling adoption label.'),
        act: z.string().optional().describe('Controlling act number/year.'),
        act_uri: z.string().optional().describe('Statute Book URI of the controlling act.'),
        effective_from: z
          .string()
          .optional()
          .describe(
            'Recorded or commencement-block scoped commencement date; omitted on settled unmapped staggered rows.',
          ),
        effective_to: z.string().optional().describe('Recorded last effective day.'),
        commencement_label: z
          .string()
          .optional()
          .describe('Key in commencement_blocks for the published transitional text.'),
      })
      .describe('Evidence for one structural path.'),
  )
  .describe('Source evidence per contributing path.');

export const snapshotVariants = z
  .array(
    z
      .object({
        label: z
          .string()
          .optional()
          .describe(
            'Adoption label of this source variant; omitted for original unversioned wording.',
          ),
        effective_from: z.iso.date().optional().describe('Recorded commencement of this variant.'),
        wording: z
          .string()
          .optional()
          .describe('Published wording of this variant on a detailed read.'),
      })
      .describe('One version of this provision in the Finlex expression.'),
  )
  .optional()
  .describe(
    'Side-by-side source variants on an exact read, or adopted replacements on a dated read.',
  );

export const editorialNotes = z
  .array(z.string())
  .min(1)
  .optional()
  .describe(
    'Finlex editorial remarks attached to this section (such as repealed or replacing act notices, corrigenda, or temporary validity dates), rendered in Markdown with source links preserved. These are Finlex editorial notes, not statutory text.',
  );

export const issues = z
  .array(
    z
      .object({
        path: z.string().describe('Path whose date resolution is unresolved.'),
        reason: z
          .enum([
            'missing_commencement',
            'staggered_or_conditional_commencement',
            'missing_predecessor',
            'ambiguous_element_identity',
            'conflicting_effect',
            'conflict_not_checked',
            'unconfirmed_restoration',
          ])
          .describe('Reason the available evidence cannot establish effective wording.'),
      })
      .describe('One unresolved structural path.'),
  )
  .describe('Paths and reasons left unresolved.');

/** A lossless text representation for clients that read only MCP content. */
export function statuteJson(result: unknown) {
  return [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }];
}
