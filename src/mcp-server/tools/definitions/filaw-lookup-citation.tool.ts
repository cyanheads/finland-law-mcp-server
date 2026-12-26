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
  parseStatuteCitationDetailed,
} from '../../../services/finlex/citation-grammar.js';
import { getDocument, listDocuments, pageDocuments } from '../../../services/finlex/client.js';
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
          .describe(
            'Resolution notice, such as a renamed statute title, a skipped amending-act parenthetical in a provision address, a Statute Book fallback limit, or a difference between the citation and the published decision number or date.',
          ),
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
const addressGuidance =
  'Use a written or compact provision address such as 7:3, 7 luku 3 §, 27 § 1 ja 2 momentti, or 7 luku 3 § 2 mom. 1 kohta. Provision ranges are not supported.';

async function lookup(
  citation: string,
  language: Language,
  fetchDocument: (path: string) => Promise<Element | undefined>,
  resolveStatuteOnce: (
    statute: string,
    collection: StatuteCollection,
  ) => Promise<StatuteResolution>,
): Promise<z.infer<typeof result>> {
  const text = citation.normalize('NFC').trim();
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

  const parsed = parseStatuteCitationDetailed(text);
  if (!parsed.ok) {
    return miss('parse', parsed.reason === 'address' ? addressGuidance : statuteGuidance);
  }
  const id = parsed.citation;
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
  const amendingNotice =
    id.amendingActs && id.amendingActs.length > 0
      ? `Skipped amending-act ${id.amendingActs.length === 1 ? 'reference' : 'references'} ${id.amendingActs.map((act) => `(${act})`).join(', ')} in provision address.`
      : undefined;
  const noticeParts = [resolved.notice, amendingNotice].filter((part): part is string =>
    Boolean(part),
  );
  const notice = noticeParts.length > 0 ? noticeParts.join(' ') : undefined;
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
    ...(notice && { notice }),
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
        'Written citations such as 55/2001, 26.1.2001/55, SK 13.6.2024/318, TSL 7:3, VahL 2:1, HE 158/2025 vp, or ECLI:FI:KKO:2024:12. Processes the first 25 and returns the rest in deferred.',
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
    const dedup = <Args extends unknown[], R>(
      keyOf: (...args: Args) => string,
      fn: (...args: Args) => Promise<R>,
    ) => {
      const pending = new Map<string, Promise<R>>();
      return (...args: Args): Promise<R> => {
        const key = keyOf(...args);
        const active = pending.get(key);
        if (active) return active;
        const promise = fn(...args);
        pending.set(key, promise);
        return promise;
      };
    };
    type DocumentFetchOptions = {
      minVersion?: string;
      retries?: number;
      attemptTimeoutMs?: number;
    };
    const fetchDocument = dedup(
      (path: string, _signal?: AbortSignal, options?: DocumentFetchOptions) =>
        `${expressionKey(documentPath(path) ?? path)}\0${options?.minVersion ?? ''}\0${options?.retries ?? ''}`,
      (path: string, signal?: AbortSignal, options?: DocumentFetchOptions) =>
        getDocument(path, signal ?? ctx.signal, options),
    );
    const fetchList: typeof listDocuments = dedup(
      (type, params) => collectionUrl(type, params, true).href,
      listDocuments,
    );
    const fetchPage: typeof pageDocuments = dedup(
      (type, params) => collectionUrl(type, params, false).href,
      pageDocuments,
    );
    const resolveStatuteOnce = dedup(
      (statute: string, collection: StatuteCollection) => {
        const normalized = statute.normalize('NFC').trim().replace(/\s+/gu, ' ');
        const dedupSelector = /\p{Ll}L(?=$|\s|\()/u.test(normalized)
          ? normalized
          : normalized.toLowerCase();
        return `${collection}\0${dedupSelector}`;
      },
      (statute, collection) =>
        resolveStatute(
          statute,
          collection,
          input.language,
          ctx.signal,
          undefined,
          fetchDocument,
          fetchList,
          fetchPage,
        ),
    );
    const lookupOnce = dedup(
      (citation: string) => citation,
      (citation) => lookup(citation, input.language, fetchDocument, resolveStatuteOnce),
    );
    const results = await Promise.all(selected.map(lookupOnce));
    return {
      results,
      source: credit,
      ...continuation,
    };
  },
});
