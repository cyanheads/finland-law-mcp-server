/**
 * @fileoverview Resolve written citations to exact Finlex expression identities.
 * @module mcp-server/tools/definitions/filaw-lookup-citation
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import type { Element } from '@xmldom/xmldom';
import {
  decisionCitationNotice,
  isDecisionCitation,
  isProposalCitation,
  parseDecisionCitation,
  parseProposalCitation,
  parseStatuteCitation,
} from '../../../services/finlex/citation-grammar.js';
import { getDocument, listDocuments } from '../../../services/finlex/client.js';
import {
  credit,
  decisionSummary,
  documentTitle,
  publishedDecisionNumber,
} from '../../../services/finlex/document-metadata.js';
import { resolveStatute, type StatuteResolution } from '../../../services/finlex/identity.js';
import {
  collectionUrl,
  documentPath,
  expressionKey,
  finlexPageUrl,
} from '../../../services/finlex/routes.js';
import {
  decisionSlug,
  inputLanguage,
  type Language,
  proposalSlug,
  type StatuteCollection,
} from '../../../services/finlex/vocabulary.js';
import { expressionUri } from '../../../services/finlex/xml.js';
import { readBatch } from './read-batch.js';
import { citationProvisionInput, statuteCandidate } from './statute-schemas.js';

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
        page_url: z
          .string()
          .optional()
          .describe('Human-readable Finlex web page URL for this document.'),
        ecli: z.string().optional().describe('European Case Law Identifier recorded by Finlex.'),
        provision_input: citationProvisionInput
          .optional()
          .describe('Input for filaw_get_provision when a provision address was cited.'),
        notice: z
          .string()
          .optional()
          .describe('Difference between the citation and the published decision number or date.'),
      })
      .describe('Citation resolved to one Finlex document.'),
    z
      .object({
        status: z.literal('ambiguous').describe('More than one statute matched.'),
        citation: z.string().describe('The original citation.'),
        candidates: z.array(statuteCandidate).describe('Matching Finlex expressions.'),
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
  fetchDocument: (path: string) => Promise<Element | undefined>,
  resolveStatuteOnce: (
    statute: string,
    collection: StatuteCollection,
  ) => Promise<StatuteResolution>,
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
    const doc = await fetchDocument(path);
    if (!doc)
      return miss('lookup', `${decisionGuidance} You can also try language ${otherLanguage}.`);
    const { ecli, uri, number, date, page_url } = decisionSummary(doc);
    if (id.ecli && ecli && ecli.toUpperCase() !== id.ecli) return miss('lookup', decisionGuidance);
    const notice = decisionCitationNotice(id, { docNumber: publishedDecisionNumber(doc), date });
    const title = documentTitle(doc);
    return {
      citation,
      status: 'found',
      type: 'decision',
      number: id.type === 'precedent' ? `${id.court}:${id.year}:${id.number}` : number,
      uri,
      ...(page_url && { page_url }),
      ...(title && { title }),
      ...(ecli && { ecli }),
      ...(notice && { notice }),
    };
  }

  if (isProposalCitation(text)) {
    const id = parseProposalCitation(text);
    if (!id) return miss('parse', proposalGuidance);
    const path = `/akn/fi/doc/${proposalSlug}/${id.year}/${id.number}/${language}@`;
    const doc = await fetchDocument(path);
    if (!doc)
      return miss('lookup', `${proposalGuidance} You can also try language ${otherLanguage}.`);
    const uri = expressionUri(doc);
    const page_url = finlexPageUrl(uri, language);
    const title = documentTitle(doc);
    return {
      citation,
      status: 'found',
      type: 'government_proposal',
      number: `HE ${id.number}/${id.year}`,
      uri,
      ...(page_url && { page_url }),
      ...(title && { title }),
    };
  }

  const id = parseStatuteCitation(text);
  if (!id) return miss('parse', statuteGuidance);
  const resolved = await resolveStatuteOnce(id.statute, id.collection);
  if (resolved.status === 'not_found') {
    const guidance =
      resolved.available_in === 'as_enacted' && resolved.number
        ? `Finlex has ${resolved.number} in the Statute Book (as_enacted), not in consolidated acts. Retry with SK ${resolved.number}.`
        : resolved.available_in === 'consolidated' && resolved.number
          ? `Finlex has ${resolved.number} in consolidated acts, not in the Statute Book (as_enacted). Retry with ${resolved.number} without SK.`
          : resolved.guidance;
    return miss('lookup', guidance);
  }
  if (resolved.status === 'ambiguous') return { citation, ...resolved };

  const title = documentTitle(resolved.doc);
  const page_url = finlexPageUrl(resolved.uri, language);
  return {
    citation,
    status: 'found',
    type: 'statute',
    number: resolved.number,
    uri: resolved.uri,
    ...(page_url && { page_url }),
    ...(title && { title }),
    ...(id.provisions && {
      provision_input: {
        statute: resolved.number,
        collection: id.collection,
        language,
        provisions: id.provisions,
      },
    }),
  };
}

/** Resolve a batch of citations while preserving the original order and duplicates. */
export const lookupCitationTool = tool('filaw_lookup_citation', {
  title: 'Resolve Finlex Citations',
  description:
    'Resolve statutes, government proposals, and KKO, KHO, TT or MAO decisions by citation. Use a statute number, exact title, or supported abbreviation, with optional provision addresses. SK selects the Statute Book text. HE (with optional vp) and RP (with optional rd) identify proposals. Court numbers include Swedish HD and HFD. Numeric Finnish ECLIs are also accepted.',
  annotations: { readOnlyHint: true, openWorldHint: true },
  input: z.object({
    citations: z
      .array(z.string())
      .min(1)
      .describe(
        'Written citations such as 55/2001, SK 55/2001, TSL 7:3, HE 158/2025 vp, or ECLI:FI:KKO:2024:12. Processes the first 25 and returns the rest in deferred.',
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
    const pendingDocuments = new Map<string, Promise<Element | undefined>>();
    const fetchDocument = (path: string) => {
      const key = expressionKey(documentPath(path) ?? path);
      const active = pendingDocuments.get(key);
      if (active) return active;
      const promise = getDocument(path, ctx.signal);
      pendingDocuments.set(key, promise);
      return promise;
    };
    const pendingLists = new Map<string, ReturnType<typeof listDocuments>>();
    const fetchList: typeof listDocuments = (type, params, signal, options) => {
      const key = collectionUrl(type, params, true).href;
      const active = pendingLists.get(key);
      if (active) return active;
      const promise = listDocuments(type, params, signal, options);
      pendingLists.set(key, promise);
      return promise;
    };
    const pendingStatutes = new Map<string, Promise<StatuteResolution>>();
    const resolveStatuteOnce = (statute: string, collection: StatuteCollection) => {
      const key = `${collection}\0${statute.trim().toLowerCase()}`;
      const active = pendingStatutes.get(key);
      if (active) return active;
      const promise = resolveStatute(
        statute,
        collection,
        input.language,
        ctx.signal,
        undefined,
        fetchDocument,
        fetchList,
      );
      pendingStatutes.set(key, promise);
      return promise;
    };
    const unique = new Map<string, Promise<z.infer<typeof result>>>();
    const results = await Promise.all(
      selected.map((citation) => {
        const active = unique.get(citation);
        if (active) return active;
        const pending = lookup(citation, input.language, fetchDocument, resolveStatuteOnce);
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
