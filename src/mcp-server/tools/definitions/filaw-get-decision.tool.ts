/**
 * @fileoverview Read modern and historical KKO and KHO decisions by their published identifiers.
 * @module mcp-server/tools/definitions/filaw-get-decision.tool
 */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import type { Element } from '@xmldom/xmldom';
import {
  decisionCitationNotice,
  parseDecisionCitation,
  parseNumberYear,
  parseProvisionList,
  parseStatuteCitation,
} from '../../../services/finlex/citation-grammar.js';
import { getDocument } from '../../../services/finlex/client.js';
import {
  credit,
  decisionSummary,
  decisionSummarySchema,
  publishedDecisionNumber,
} from '../../../services/finlex/document-metadata.js';
import {
  decisionExpression,
  decisionNumber,
  documentPath,
  expressionKey,
} from '../../../services/finlex/routes.js';
import {
  decisionCourts,
  decisionSlug,
  decisionType,
  decisionTypes,
  inputLanguage,
  knownStatuteNumber,
  type Language,
  statuteSlugs,
} from '../../../services/finlex/vocabulary.js';
import {
  attr,
  children,
  desc,
  first,
  markdown,
  plain,
  sourceLink,
} from '../../../services/finlex/xml.js';
import { blankAsUndefined, blankStringArray } from './input-helpers.js';
import { readBatch } from './read-batch.js';
import { citationProvisionInput } from './statute-schemas.js';

const parts = ['introduction', 'background', 'arguments', 'motivation', 'decision'] as const;
const decisionSelectorString = z
  .string()
  .trim()
  .min(1)
  .describe(
    'Published decision citation such as KKO:2024:12 or HD:2024:12, numeric Finnish ECLI, or exact Finlex decision URI returned by search.',
  );
const decisionSelectorFields = {
  court: z.enum(decisionCourts).describe('Court abbreviation.'),
  year: z.number().int().min(1000).max(9999).describe('Decision year.'),
  number: z
    .string()
    .regex(new RegExp(`^${decisionNumber}$`, 'u'))
    .describe(
      'Decision identifier including its published series or letter prefix, such as A-II-80 or H244.',
    ),
};
const decisionTypeDescription = 'Defaults to precedent for KKO and KHO or decision for TT and MAO.';
const decisionObjectDescription = 'Court, collection, year and number for a specific decision.';
const decisionUnionDescription =
  'ECLI, court citation, Finlex decision URI, or structured decision identifier.';

const selection = z
  .union([
    decisionSelectorString,
    z
      .object({
        ...decisionSelectorFields,
        type: z.enum(decisionTypes).optional().describe(decisionTypeDescription),
      })
      .describe(decisionObjectDescription),
  ])
  .describe(decisionUnionDescription);

const selectionInput = z
  .union([
    decisionSelectorString,
    z
      .object({
        ...decisionSelectorFields,
        type: blankAsUndefined(z.enum(decisionTypes).optional()).describe(decisionTypeDescription),
      })
      .describe(decisionObjectDescription),
  ])
  .describe(decisionUnionDescription);

const citationSchema = z
  .object({
    text: z.string().describe('Provision citation as published.'),
    url: z.string().optional().describe('Resolved Finlex link when available.'),
    provision_input: citationProvisionInput
      .extend({ asof: z.iso.date().describe('Decision issue date.') })
      .optional()
      .describe('Input for filaw_get_provision to read the cited wording as of the decision date.'),
  })
  .describe('One provision cited in the headnote.');

/** Exclude future-year acts using only the published act number and decision date. */
function eligibleDecisionDate(asof: string | undefined, statuteYear: string) {
  return asof && statuteYear <= asof.slice(0, 4) ? asof : undefined;
}

function citations(intro: Element | undefined, uri: string, language: Language, date?: string) {
  const items = new Map<string, z.infer<typeof citationSchema>>();
  const asof =
    date && !date.startsWith('0000-') && z.iso.date().safeParse(date).success ? date : undefined;
  for (const p of desc(intro, 'p')) {
    const text = plain(p);
    for (const ref of desc(p, 'ref')) {
      const label = plain(ref);
      const href = attr(ref, 'href');
      if (!label || !href) continue;
      const cited = parseStatuteCitation(label);
      const provisions = cited?.provisions ?? parseProvisionList(label);
      if (!text.includes('§') && !provisions) continue;
      const url = sourceLink(href, uri);
      if (!url) continue;
      const target = url.split('#')[0] ?? '';
      const path = documentPath(target) ?? documentPath(`${target}/${language}@`);
      const [, , , family, collection, year, number] = path?.split('/') ?? [];
      const row: z.infer<typeof citationSchema> = { text: label, url };
      const eligibleDate = year && eligibleDecisionDate(asof, year);
      if (
        eligibleDate &&
        provisions &&
        cited?.collection !== 'as_enacted' &&
        family === 'act' &&
        collection === statuteSlugs.consolidated &&
        year &&
        number
      ) {
        row.provision_input = {
          statute: `${number}/${year}`,
          collection: 'consolidated',
          language,
          asof: eligibleDate,
          provisions,
        };
      }
      items.set(label, row);
    }
    // Finlex also publishes unlinked citations in standalone headnote paragraphs.
    if (items.has(text) || /[.!?](?:\s|$)/u.test(text.replace(/\b(?:mom|kap)\./giu, ''))) continue;
    const citation = parseStatuteCitation(text);
    if (!citation?.provisions && !text.includes('§')) continue;
    const row: z.infer<typeof citationSchema> = { text };
    if (citation?.provisions) {
      const known = knownStatuteNumber(citation.statute);
      const id = parseNumberYear(known ?? citation.statute);
      // A bare legacy number can denote multiple distinct instruments.
      if (id && (known || id.number.includes('-'))) {
        const slug = statuteSlugs[citation.collection];
        const suffix = citation.collection === 'consolidated' ? 'latest' : '';
        row.url = sourceLink(
          `/akn/fi/act/${slug}/${id.year}/${id.number}/${language}@${suffix}`,
          uri,
        );
        const eligibleDate = eligibleDecisionDate(asof, id.year);
        if (eligibleDate && citation.collection === 'consolidated') {
          row.provision_input = {
            statute: `${id.number}/${id.year}`,
            collection: citation.collection,
            language,
            asof: eligibleDate,
            provisions: citation.provisions,
          };
        }
      }
    }
    items.set(text, row);
  }
  return [...items.values()];
}

/** Return the full published decision body or only the selected sections. */
export const getDecisionTool = tool('filaw_get_decision', {
  title: 'Read Finnish Court Decisions',
  description:
    'Read up to ten KKO, KHO, TT or MAO decisions by Finlex URI, court citation, ECLI, or collection and number. A URI selects its own expression language. Omit sections for the full published body. Early KKO records may contain a short summary only.',
  annotations: { readOnlyHint: true, openWorldHint: true },
  input: z.object({
    decisions: z
      .array(selectionInput)
      .min(1)
      .describe(
        'Processes the first ten decision selectors in request order and returns the rest in deferred.',
      ),
    language: inputLanguage.describe('Finnish (fin) or Swedish (swe).'),
    sections: blankStringArray(z.array(z.enum(parts)).min(1).optional()).describe(
      'Selected published sections. Omit to include every body block.',
    ),
  }),
  output: z.object({
    source: z.string().describe('Finlex attribution.'),
    deferred: z
      .array(selection)
      .optional()
      .describe('Unprocessed decision selectors for the next call.'),
    notices: z
      .array(z.string())
      .optional()
      .describe('Applied batch limit when selectors are deferred.'),
    decisions: z
      .array(
        z
          .discriminatedUnion('status', [
            z
              .object({
                status: z
                  .literal('not_found')
                  .describe('The selector did not identify a published expression.'),
                found: z.literal(false).describe('No matching decision was confirmed.'),
                stage: z
                  .enum(['parse', 'lookup'])
                  .describe('The stage at which resolution failed.'),
                reason: z
                  .literal('unsupported_decision_type')
                  .optional()
                  .describe('This court does not publish the selected collection.'),
                selector: selection,
                guidance: z.string().describe('How to find the decision or retry.'),
              })
              .describe('Unresolved decision selector.'),
            decisionSummarySchema
              .extend({
                status: z.literal('found').describe('The decision expression was retrieved.'),
                selector: selection,
                collection: z.string().describe('Court collection selected for this decision.'),
                headnote: z
                  .string()
                  .optional()
                  .describe('Published headnote in Markdown when present.'),
                cited_provisions: z
                  .array(citationSchema)
                  .describe('Provision citations identified in the headnote.'),
                sections: z
                  .array(
                    z
                      .object({
                        name: z.string().describe('Published body block name.'),
                        text: z.string().describe('Published section text in Markdown.'),
                      })
                      .describe('One decision body block.'),
                  )
                  .describe('Selected blocks in source order.'),
                missing_sections: z
                  .array(z.string())
                  .describe('Requested section names absent from this expression.'),
                notice: z
                  .string()
                  .optional()
                  .describe(
                    'Coverage limitation for a historical decision or a difference between the citation and published decision number or date.',
                  ),
              })
              .describe('Published decision and its selected sections.'),
          ])
          .describe('Outcome of one decision selector.'),
      )
      .describe('A separate result for each processed decision selector.'),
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
      recovery: 'Consult the published decision directly in Finlex.',
      thrownBy: 'service',
    },
    {
      reason: 'finlex_response_too_large',
      code: JsonRpcErrorCode.SerializationError,
      when: 'Finlex exceeded the source response size limit.',
      recovery: 'Open the original decision directly in Finlex.',
      thrownBy: 'service',
    },
  ],
  async handler({ decisions, language, sections }, ctx) {
    const { selected, continuation } = readBatch(decisions, 10);
    const prepared = selected.map((selector) => {
      if (typeof selector === 'string') {
        const expression = decisionExpression(selector);
        if (expression) return { selector, ...expression, ecli: undefined, requested: undefined };
      }
      const parsed = typeof selector === 'string' ? parseDecisionCitation(selector) : selector;
      if (!parsed) return { selector };
      const primary = decisionType(parsed.court);
      const type = parsed.type ?? primary;
      const slug = decisionSlug(parsed.court, type);
      if (!slug) {
        return {
          selector,
          reason: 'unsupported_decision_type' as const,
          guidance:
            type === 'summary_archive' && parsed.court === 'KKO'
              ? 'Use KHO for summary_archive or select precedent or other_decision.'
              : `Omit type or use ${primary} for ${parsed.court}.`,
        };
      }
      const path = `/akn/fi/doc/${slug}/${parsed.year}/${parsed.number}/${language}@`;
      return {
        selector,
        court: parsed.court,
        year: parsed.year,
        type,
        path,
        language,
        ecli: 'ecli' in parsed ? parsed.ecli : undefined,
        requested: {
          court: parsed.court,
          type,
          year: String(parsed.year),
          number: parsed.number,
          date: 'date' in parsed ? parsed.date : undefined,
        },
      };
    });
    const pending = new Map<string, Promise<Element | undefined>>();
    const fetchDocument = (path: string) => {
      const key = expressionKey(path);
      const active = pending.get(key);
      if (active) return active;
      const promise = getDocument(path, ctx.signal);
      pending.set(key, promise);
      return promise;
    };
    const results = await Promise.all(
      prepared.map(async (item) => {
        const { selector } = item;
        const miss = (stage: 'parse' | 'lookup') => ({
          status: 'not_found' as const,
          found: false as const,
          selector,
          stage,
          guidance:
            stage === 'parse'
              ? 'Supply a published decision number, a numeric Finnish ECLI, or an exact Finlex decision URI.'
              : 'Use filaw_search_decisions with the court, type, and year, or try the other language.',
        });
        if (item.reason) return { ...miss('parse'), reason: item.reason, guidance: item.guidance };
        if (!item.path) return miss('parse');
        const root = await fetchDocument(item.path);
        if (!root) return miss('lookup');
        const summary = decisionSummary(root);
        if (item.ecli && summary.ecli && summary.ecli.toUpperCase() !== item.ecli)
          return miss('lookup');
        const body = first(root, 'judgmentBody'),
          intro = first(body, 'introduction');
        const published = children(body).map((node) => ({
          name: node.localName ?? node.tagName,
          text: markdown(node, summary.uri),
        }));
        const requested: ReadonlySet<string> | undefined = sections && new Set(sections);
        const limited =
          item.court === 'KKO' &&
          item.type === 'precedent' &&
          Number(item.year) < 1980 &&
          !published.some((p) => p.name === 'decision' || p.name === 'motivation');
        const mismatch = item.requested
          ? decisionCitationNotice(item.requested, {
              docNumber: publishedDecisionNumber(root),
              date: summary.date,
            })
          : undefined;
        const notices = [
          ...(mismatch ? [mismatch] : []),
          ...(limited
            ? ['Finlex publishes a heading or short summary for this historical record.']
            : []),
        ];
        return {
          ...summary,
          status: 'found' as const,
          selector,
          collection: item.type,
          headnote: intro ? markdown(intro, summary.uri) : undefined,
          cited_provisions: citations(intro, summary.uri, item.language, summary.date),
          sections: published.filter((row) => !requested || requested.has(row.name)),
          missing_sections: (sections ?? []).filter(
            (name) => !published.some((row) => row.name === name),
          ),
          notice: notices.length > 0 ? notices.join(' ') : undefined,
        };
      }),
    );
    return { source: credit, decisions: results, ...continuation };
  },
});
