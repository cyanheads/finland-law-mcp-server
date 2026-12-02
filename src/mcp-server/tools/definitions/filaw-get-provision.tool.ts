/**
 * @fileoverview Read provisions at a date, exact adoption label, or as enacted.
 * @module mcp-server/tools/definitions/filaw-get-provision
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { getProvision } from '@/services/finlex/statutes.js';
import {
  address,
  evidence,
  identityFields,
  issues,
  provisionSelector,
  selection,
  statuteJson,
} from './statute-schemas.js';

/** Read up to ten addresses of one statute with shared expression provenance. */
export const filawGetProvision = tool('filaw_get_provision', {
  title: 'Read Finnish Statute Provisions',
  description:
    'Read up to ten provision addresses of one Finnish statute. Use an effective date, an exact consolidated adoption label, or as_enacted for original Statute Book text. Dated results show missing evidence and future changes. Use filaw_get_statute for chapter and section identifiers or filaw_list_amendments for amendment history.',
  annotations: { readOnlyHint: true, openWorldHint: true },
  input: z.object({
    ...selection,
    provisions: z
      .array(provisionSelector)
      .min(1)
      .max(10)
      .describe(
        'One to ten addresses such as 21:1, 7 luku 3 § 2 mom. 1 kohta, or 3 a §. Repeats remain in input order.',
      ),
  }),
  output: z.object({
    ...identityFields,
    status: z.enum(['found', 'not_found', 'ambiguous']).describe('Statute resolution outcome.'),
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
                'Provision status. Unresolved means source evidence does not establish the requested date’s wording.',
              ),
            requested: provisionSelector.describe('Address supplied for this result.'),
            address: address.optional().describe('Resolved address.'),
            candidates: z.array(address).optional().describe('Matching addresses if ambiguous.'),
            heading: z.string().optional().describe('Resolved provision heading.'),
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
      .describe('Results in the same order as the provision selectors.'),
  }),
  handler: (input, ctx) => getProvision(input, ctx.signal),
  format: statuteJson,
});
