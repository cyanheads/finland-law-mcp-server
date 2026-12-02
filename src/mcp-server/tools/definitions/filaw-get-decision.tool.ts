/**
 * @fileoverview Read modern and historical KKO and KHO decisions by their published identifiers.
 * @module mcp-server/tools/definitions/filaw-get-decision.tool
 */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import type { Element } from '@xmldom/xmldom';
import {
  parseDecisionCitation,
  parseNumberYear,
  parseStatuteCitation,
} from '../../../services/finlex/citation-grammar.js';
import { getDocument } from '../../../services/finlex/client.js';
import {
  credit,
  decisionSummary,
  decisionSummarySchema,
} from '../../../services/finlex/document-metadata.js';
import {
  decisionSlugs,
  knownStatuteNumber,
  type Language,
  languages,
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

const parts = ['introduction', 'background', 'arguments', 'motivation', 'decision'] as const;
const selection = z
  .union([
    z
      .string()
      .trim()
      .min(1)
      .describe('Precedent citation such as KKO:2024:12 or a numeric Finnish ECLI.'),
    z
      .object({
        court: z.enum(['KKO', 'KHO']).describe('Court abbreviation.'),
        type: z
          .enum(['precedent', 'other_decision', 'summary_archive'])
          .default('precedent')
          .describe('Collection within this court. The summary archive belongs to KHO.'),
        year: z.number().int().min(1000).max(9999).describe('Decision year.'),
        number: z
          .string()
          .regex(/^(?:I{1,3}-)?[0-9]+$/u)
          .describe('Decision identifier including its Roman series, where recorded.'),
      })
      .describe('Court, collection, year and number for a specific decision.'),
  ])
  .describe('ECLI, court citation, or structured decision identifier.');

const citationSchema = z
  .object({
    text: z.string().describe('Provision citation as published.'),
    url: z.string().optional().describe('Resolved Finlex link when available.'),
  })
  .describe('One provision cited in the headnote.');
function citations(intro: Element | undefined, uri: string, language: Language) {
  const items = new Map<string, z.infer<typeof citationSchema>>();
  for (const p of desc(intro, 'p')) {
    const text = plain(p);
    for (const ref of desc(p, 'ref')) {
      const label = plain(ref);
      const href = attr(ref, 'href');
      if (!label || !href || !(text.includes('§') || parseStatuteCitation(label)?.address))
        continue;
      const url = sourceLink(href, uri);
      if (url) items.set(label, { text: label, url });
    }
    // Finlex also publishes unlinked citations in standalone headnote paragraphs.
    if (items.has(text) || /[.!?](?:\s|$)/u.test(text.replace(/\b(?:mom|kap)\./giu, ''))) continue;
    const citation = parseStatuteCitation(text);
    if (!citation?.address && !text.includes('§')) continue;
    const row: z.infer<typeof citationSchema> = { text };
    if (citation?.address) {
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
      }
    }
    items.set(text, row);
  }
  return [...items.values()];
}

/** Return the full published decision body or only the selected sections. */
export const getDecisionTool = tool('filaw_get_decision', {
  description:
    'Read up to ten Finnish Supreme Court or Supreme Administrative Court decisions by ECLI, court citation, or collection and number. Omit sections for the full published body. Early KKO records may contain a short summary only.',
  annotations: { readOnlyHint: true, openWorldHint: true },
  input: z.object({
    decisions: z
      .array(selection)
      .min(1)
      .max(10)
      .describe('One to ten decision selectors, returned in request order.'),
    language: z.enum(languages).default('fin').describe('Finnish (fin) or Swedish (swe).'),
    sections: z
      .array(z.enum(parts))
      .min(1)
      .optional()
      .describe('Selected published sections. Omit to include every body block.'),
  }),
  output: z.object({
    source: z.string().describe('Finlex attribution.'),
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
                  .describe('Coverage limitation for a historical decision.'),
              })
              .describe('Published decision and its selected sections.'),
          ])
          .describe('Outcome of one decision selector.'),
      )
      .describe('A separate result for each decision selector.'),
  }),
  errors: [
    {
      reason: 'unsupported_decision_type',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The requested court does not publish this decision collection.',
      recovery: 'Use KHO for summary_archive or select precedent or other_decision.',
    },
  ],
  async handler({ decisions, language, sections }, ctx) {
    const prepared = decisions.map((selector) => {
      const parsed = typeof selector === 'string' ? parseDecisionCitation(selector) : selector;
      if (!parsed) return { selector };
      const type = 'type' in parsed ? parsed.type : 'precedent';
      if (type === 'summary_archive' && parsed.court !== 'KHO')
        throw ctx.fail('unsupported_decision_type');
      const slug =
        type === 'summary_archive'
          ? decisionSlugs.KHO.summary_archive
          : decisionSlugs[parsed.court][type];
      return { selector, parsed, type, slug };
    });
    const results = await Promise.all(
      prepared.map(async ({ selector, parsed, type, slug }) => {
        const miss = {
          status: 'not_found' as const,
          found: false as const,
          selector,
          guidance:
            'Use filaw_search_decisions with the court, type, and year, or try the other language.',
        };
        if (!parsed || !type || !slug) return miss;
        const root = await getDocument(
          `/akn/fi/doc/${slug}/${parsed.year}/${parsed.number}/${language}@`,
          ctx.signal,
        );
        if (!root) return miss;
        const summary = decisionSummary(root);
        if (
          'ecli' in parsed &&
          parsed.ecli &&
          summary.ecli &&
          summary.ecli.toUpperCase() !== parsed.ecli
        )
          return miss;
        const body = first(root, 'judgmentBody'),
          intro = first(body, 'introduction');
        const published = children(body).map((node) => ({
          name: node.localName ?? node.tagName,
          text: markdown(node, summary.uri),
        }));
        const requested: ReadonlySet<string> | undefined = sections && new Set(sections);
        const limited =
          parsed.court === 'KKO' &&
          Number(parsed.year) < 1980 &&
          !published.some((p) => p.name === 'decision' || p.name === 'motivation');
        return {
          ...summary,
          status: 'found' as const,
          selector,
          collection: type,
          headnote: intro ? markdown(intro, summary.uri) : undefined,
          cited_provisions: citations(intro, summary.uri, language),
          sections: published.filter((row) => !requested || requested.has(row.name)),
          missing_sections: (sections ?? []).filter(
            (name) => !published.some((row) => row.name === name),
          ),
          notice: limited
            ? 'Finlex publishes a heading or short summary for this historical record.'
            : undefined,
        };
      }),
    );
    return { source: credit, decisions: results };
  },
});
