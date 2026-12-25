/**
 * @fileoverview Read provisions at a date, exact adoption label, or as enacted.
 * @module mcp-server/tools/definitions/filaw-get-provision
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { getProvision } from '@/services/finlex/statutes.js';
import { readBatch } from './read-batch.js';
import {
  address,
  commencementBlocks,
  editorialNotes,
  evidence,
  identityFields,
  issues,
  provisionSelector,
  provisionSelectorInput,
  selection,
  snapshotVariants,
  statuteJson,
} from './statute-schemas.js';

/** Read up to ten addresses of one statute with shared expression provenance. */
export const filawGetProvision = tool('filaw_get_provision', {
  title: 'Read Finnish Statute Provisions',
  description:
    'Read up to ten provision addresses of one Finnish statute. Use an effective date, an exact consolidated adoption label, or as_enacted for original Statute Book text. Dated results show missing evidence and future changes. Use filaw_get_statute for chapter and section identifiers or annexes (liite/bilaga), or filaw_list_amendments for amendment history.',
  annotations: { readOnlyHint: true, openWorldHint: true },
  input: z.object({
    ...selection,
    provisions: z
      .array(provisionSelectorInput)
      .min(1)
      .describe(
        'Addresses such as 21:1, 7 luku 3 § 2 mom. 1 kohta, or 3 a §. Processes the first ten and returns the rest in deferred. Repeats remain in input order.',
      ),
  }),
  output: z.object({
    ...identityFields,
    commencement_blocks: commencementBlocks,
    status: z.enum(['found', 'not_found', 'ambiguous']).describe('Statute resolution outcome.'),
    deferred: z
      .array(provisionSelector)
      .optional()
      .describe('Unprocessed addresses for the next call.'),
    provisions: z
      .array(
        z
          .object({
            status: z
              .enum([
                'found',
                'not_yet_in_force',
                'repealed',
                'unresolved',
                'not_found',
                'ambiguous',
              ])
              .describe(
                'Provision status. On a dated read, not_yet_in_force means the adopted wording takes effect after the requested date. Predecessor records whether earlier effective wording is established, absent, or unresolved. When established, in_force_wording holds that earlier wording. Unresolved means source evidence does not establish the requested date’s wording.',
              ),
            requested: provisionSelector.describe('Address supplied for this result.'),
            reason: z
              .literal('invalid_provision_address')
              .optional()
              .describe('The supplied address could not be parsed.'),
            address: address.optional().describe('Resolved address.'),
            candidates: z.array(address).optional().describe('Matching addresses if ambiguous.'),
            heading: z.string().optional().describe('Resolved provision heading.'),
            snapshot_variants: snapshotVariants,
            editorial_notes: editorialNotes,
            guidance: z.string().optional().describe('Next step for an address miss or ambiguity.'),
            snapshot_wording: z
              .string()
              .optional()
              .describe('Wording observed in the selected source snapshot.'),
            markdown: z.string().optional().describe('Wording established for this outcome.'),
            in_force_wording: z
              .string()
              .optional()
              .describe('Wording established on the requested date.'),
            proven_wording: z
              .string()
              .optional()
              .describe('Established fragments of an unresolved provision.'),
            predecessor: z
              .enum(['established', 'absent', 'unresolved'])
              .optional()
              .describe(
                'Earlier effective wording is established, absent, or unresolved for a future change.',
              ),
            expression_versions: z
              .array(z.string())
              .optional()
              .describe('Contributing consolidated labels.'),
            evidence: evidence.optional().describe('Commencement and expression evidence.'),
            unresolved: issues.optional().describe('Paths and reasons left unresolved.'),
          })
          .describe('Outcome for one requested address.'),
      )
      .optional()
      .describe('Results in the same order as the processed provision selectors.'),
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
    const { selected, continuation } = readBatch(input.provisions, 10);
    const result = await getProvision({ ...input, provisions: selected }, ctx.signal);
    const notices = [
      ...(('notices' in result && result.notices) || []),
      ...(continuation.notices ?? []),
    ];
    return {
      ...result,
      ...continuation,
      ...(notices.length > 0 && { notices }),
    };
  },
  format: statuteJson,
});
