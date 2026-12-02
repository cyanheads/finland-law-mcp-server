/**
 * @fileoverview Resolve written citations to exact Finlex expression identities.
 * @module mcp-server/tools/definitions/filaw-lookup-citation
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  isDecisionCitation,
  parseDecisionCitation,
  parseProposalCitation,
  parseStatuteCitation,
} from '../../../services/finlex/citation-grammar.js';
import { getDocument } from '../../../services/finlex/client.js';
import {
  credit,
  decisionSummary,
  documentTitle,
} from '../../../services/finlex/document-metadata.js';
import { resolveStatute } from '../../../services/finlex/identity.js';
import {
  decisionSlug,
  inputLanguage,
  type Language,
  languages,
  proposalSlug,
} from '../../../services/finlex/vocabulary.js';
import { expressionUri } from '../../../services/finlex/xml.js';
import { readBatch } from './read-batch.js';

const result = z
  .discriminatedUnion('status', [
    z
      .object({
        status: z.literal('found').describe('Resolved citation.'),
        citation: z.string().describe('The original citation.'),
        type: z
          .enum(['statute', 'decision', 'government_proposal'])
          .describe('The resolved document type.'),
        number: z.string().describe('The canonical document number.'),
        title: z.string().optional().describe('Source document title when recorded.'),
        uri: z.string().describe('The exact Finlex Akoma Ntoso expression URI.'),
        ecli: z.string().optional().describe('European Case Law Identifier recorded by Finlex.'),
        provision_input: z
          .object({
            statute: z.string().describe('Canonical statute number.'),
            collection: z.enum(['consolidated', 'as_enacted']).describe('Statute collection.'),
            language: z.enum(languages).describe('Expression language.'),
            provisions: z
              .array(
                z
                  .object({
                    chapter: z.string().optional().describe('Chapter identifier.'),
                    section: z.string().describe('Section identifier.'),
                    subsection: z
                      .number()
                      .int()
                      .positive()
                      .optional()
                      .describe('Subsection within the section.'),
                    item: z
                      .number()
                      .int()
                      .positive()
                      .optional()
                      .describe('Item within its selected scope.'),
                  })
                  .describe('One cited provision address.'),
              )
              .describe('The requested address. Check its availability with filaw_get_provision.'),
          })
          .optional()
          .describe('Input for filaw_get_provision when a provision address was cited.'),
      })
      .describe('Citation resolved to one Finlex document.'),
    z
      .object({
        status: z.literal('ambiguous').describe('More than one statute matched.'),
        citation: z.string().describe('The original citation.'),
        candidates: z
          .array(
            z
              .object({
                number: z.string().describe('Canonical statute number.'),
                uri: z.string().describe('Exact expression URI.'),
                title: z.string().optional().describe('Source title when recorded.'),
              })
              .describe('One candidate Finlex expression.'),
          )
          .describe('Matching Finlex expressions.'),
        guidance: z.string().describe('How to disambiguate the citation.'),
      })
      .describe('Citation matches multiple statutes.'),
    z
      .object({
        status: z.literal('not_found').describe('Citation parsing or lookup failed.'),
        citation: z.string().describe('The original citation.'),
        found: z.literal(false).describe('No matching document was confirmed.'),
        stage: z.enum(['parse', 'lookup']).describe('The stage at which resolution failed.'),
        guidance: z.string().describe('How to retry or search for the document.'),
      })
      .describe('Citation could not be parsed or resolved.'),
  ])
  .describe('Outcome of one citation lookup.');

const decisionGuidance = 'Use filaw_search_decisions with the court, type, and year.';
const proposalGuidance = 'Use filaw_search_government_proposals with title words or year.';
const statuteGuidance = 'Use filaw_search_statutes with Finnish or Swedish title words.';

async function lookup(
  citation: string,
  language: Language,
  signal: AbortSignal,
): Promise<z.infer<typeof result>> {
  const text = citation.trim();
  const miss = (stage: 'parse' | 'lookup', guidance: string) =>
    ({ citation, status: 'not_found', found: false, stage, guidance }) as const;
  const otherLanguage = language === 'fin' ? 'swe' : 'fin';

  if (isDecisionCitation(text)) {
    const id = parseDecisionCitation(text);
    const slug = id && decisionSlug(id.court, id.type);
    if (!id || !slug) return miss('parse', decisionGuidance);
    const path = `/akn/fi/doc/${slug}/${id.year}/${id.number}/${language}@`;
    const doc = await getDocument(path, signal);
    if (!doc)
      return miss('lookup', `${decisionGuidance} You can also try language ${otherLanguage}.`);
    const { ecli, uri, number } = decisionSummary(doc);
    if (id.ecli && ecli && ecli.toUpperCase() !== id.ecli) return miss('lookup', decisionGuidance);
    const title = documentTitle(doc);
    return {
      citation,
      status: 'found',
      type: 'decision',
      number: id.type === 'precedent' ? `${id.court}:${id.year}:${id.number}` : number,
      uri,
      ...(title && { title }),
      ...(ecli && { ecli }),
    };
  }

  if (/^HE(?=\s|$)/i.test(text)) {
    const id = parseProposalCitation(text);
    if (!id) return miss('parse', proposalGuidance);
    const path = `/akn/fi/doc/${proposalSlug}/${id.year}/${id.number}/${language}@`;
    const doc = await getDocument(path, signal);
    if (!doc)
      return miss('lookup', `${proposalGuidance} You can also try language ${otherLanguage}.`);
    const title = documentTitle(doc);
    return {
      citation,
      status: 'found',
      type: 'government_proposal',
      number: `HE ${id.number}/${id.year}`,
      uri: expressionUri(doc),
      ...(title && { title }),
    };
  }

  const id = parseStatuteCitation(text);
  if (!id) return miss('parse', statuteGuidance);
  const resolved = await resolveStatute(id.statute, id.collection, language, signal);
  if (resolved.status === 'not_found') return miss('lookup', resolved.guidance);
  if (resolved.status === 'ambiguous') return { citation, ...resolved };

  const title = documentTitle(resolved.doc);
  return {
    citation,
    status: 'found',
    type: 'statute',
    number: resolved.number,
    uri: resolved.uri,
    ...(title && { title }),
    ...(id.address && {
      provision_input: {
        statute: resolved.number,
        collection: id.collection,
        language,
        provisions: [id.address],
      },
    }),
  };
}

/** Resolve a batch of citations while preserving the original order and duplicates. */
export const lookupCitationTool = tool('filaw_lookup_citation', {
  title: 'Resolve Finlex Citations',
  description:
    'Resolve statutes, government proposals, and KKO, KHO, TT or MAO decisions by citation. Use a statute number, exact title, or supported abbreviation, with an optional provision address. SK selects the Statute Book text. HE, court numbers, and ECLIs identify proposals and decisions.',
  annotations: { readOnlyHint: true, openWorldHint: true },
  input: z.object({
    citations: z
      .array(z.string())
      .min(1)
      .describe(
        'Written citations such as 55/2001, SK 55/2001, TSL 7:3, HE 157/2000, or ECLI:FI:KKO:2024:12. Processes the first 25 and returns the rest in deferred.',
      ),
    language: inputLanguage.describe('Finnish (fin) or Swedish (swe) source expression.'),
  }),
  output: z.object({
    results: z.array(result).describe('One resolution per processed citation in request order.'),
    deferred: z.array(z.string()).optional().describe('Unprocessed citations for the next call.'),
    notices: z
      .array(z.string())
      .optional()
      .describe('Applied batch limit when citations are deferred.'),
    source: z.string().describe('Source and licensing attribution.'),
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
    const { selected, continuation } = readBatch(input.citations, 25);
    const unique = new Map<string, Promise<z.infer<typeof result>>>();
    const results = await Promise.all(
      selected.map((citation) => {
        const active = unique.get(citation);
        if (active) return active;
        const pending = lookup(citation, input.language, ctx.signal);
        unique.set(citation, pending);
        return pending;
      }),
    );
    return {
      results,
      source: credit,
      ...continuation,
    };
  },
});
