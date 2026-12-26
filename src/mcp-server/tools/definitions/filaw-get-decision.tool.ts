/**
 * @fileoverview Read modern and historical KKO and KHO decisions by their published identifiers.
 * @module mcp-server/tools/definitions/filaw-get-decision.tool
 */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import type { Element, Node } from '@xmldom/xmldom';
import {
  containsDecisionReference,
  decisionCitationNotice,
  extractPreAddressStatute,
  isActWord,
  isDecisionCitation,
  isProposalCitation,
  isTreatyOrEuPrefix,
  parseDecisionCitation,
  parseParenthesizedStatute,
  parsePrefixedStatute,
  parseProvisionList,
  parseStatuteCitation,
  parseStatuteNumber,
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
  knownShortNameTitles,
  knownStatuteNumber,
  type Language,
  modernStatuteStartYear,
  statuteSlugs,
} from '../../../services/finlex/vocabulary.js';
import {
  attr,
  children,
  desc,
  expressionUri,
  first,
  markdown,
  plain,
  sourceLink,
} from '../../../services/finlex/xml.js';
import { blankAsUndefined, blankBoolean, blankStringArray } from './input-helpers.js';
import { readBatch } from './read-batch.js';
import { citationProvisionInput } from './statute-schemas.js';

const sectionNames = ['introduction', 'background', 'arguments', 'motivation', 'decision'] as const;
const counterpartProbeTimeoutMs = 3_000;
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

/** Split a paragraph on descendant `<br/>` elements at any nesting depth. */
function paragraphLines(p: Element): string[] {
  const lines: string[] = [];
  let buffer = '';
  const flush = () => {
    const line = buffer.replace(/[\t\r\n ]+/gu, ' ').trim();
    if (line) lines.push(line);
    buffer = '';
  };
  const walk = (node: Node) => {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 3 || child.nodeType === 4) {
        buffer += child.nodeValue ?? '';
      } else if (child.nodeType === 1) {
        if ((child as Element).localName === 'br') flush();
        else walk(child);
      }
    }
  };
  walk(p);
  flush();
  return lines;
}

const nonFinlexStatutePrefix =
  /(?:^|[\s(])(?:åfs|sfs|euvl|eyvl)(?=$|[\s)])|^(?:nr\.?|n:o|no\.?|nro\.?|dnro\.?|dnr\.?|diaarinumero|diarienummer)$/iu;

function isUnambiguousStatuteId(id: { year: string; number: string }): boolean {
  return id.number.includes('-') || Number(id.year) >= modernStatuteStartYear;
}

/** Resolve a statute identity locally without upstream requests when unambiguous. */
function resolveLocalHeadnoteStatute(
  statute: string,
  hasProvisions: boolean,
): { year: string; number: string } | undefined {
  const known = knownStatuteNumber(statute);
  if (known) return parseStatuteNumber(known);
  const direct = parseStatuteNumber(statute);
  if (direct && isUnambiguousStatuteId(direct)) return direct;
  const paren = parseParenthesizedStatute(statute);
  if (paren && isUnambiguousStatuteId(paren)) {
    const canonical = `${paren.number}/${paren.year}`;
    const knownTitle = knownStatuteNumber(paren.title);
    if (knownTitle && knownTitle !== canonical) return undefined;
    return { year: paren.year, number: paren.number };
  }
  const prefixed = parsePrefixedStatute(statute);
  if (prefixed && isUnambiguousStatuteId(prefixed)) {
    const canonical = `${prefixed.number}/${prefixed.year}`;
    const knownTitle = knownStatuteNumber(prefixed.title);
    if (knownTitle && knownTitle !== canonical) return undefined;
    if (
      containsDecisionReference(prefixed.title) ||
      isProposalCitation(prefixed.title) ||
      isTreatyOrEuPrefix(prefixed.title) ||
      nonFinlexStatutePrefix.test(prefixed.title)
    ) {
      return undefined;
    }
    if (
      hasProvisions ||
      isActWord(prefixed.title) ||
      knownTitle === canonical ||
      knownShortNameTitles(prefixed.title)
    ) {
      return { year: prefixed.year, number: prefixed.number };
    }
  }
  return undefined;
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
      if (family !== 'act') continue;
      const row: z.infer<typeof citationSchema> = { text: label, url };
      const eligibleDate = year && eligibleDecisionDate(asof, year);
      if (
        eligibleDate &&
        provisions &&
        cited?.collection !== 'as_enacted' &&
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
    // Finlex also publishes unlinked citations in standalone headnote paragraphs (sometimes split by <br/>).
    for (const line of paragraphLines(p)) {
      if (items.has(line) || /[.!?](?:\s|$)/u.test(line.replace(/\b(?:mom|kap|ang)\./giu, ''))) {
        continue;
      }
      if (
        !line.includes('§') &&
        (isDecisionCitation(line) || containsDecisionReference(line) || isProposalCitation(line))
      ) {
        continue;
      }
      const citation = parseStatuteCitation(line);
      const fallback = !citation && line.includes('§') ? extractPreAddressStatute(line) : undefined;
      const selector = citation?.statute ?? fallback?.statute;
      const collection = citation?.collection ?? fallback?.collection ?? 'consolidated';
      const localId = selector
        ? resolveLocalHeadnoteStatute(selector, Boolean(citation?.provisions))
        : undefined;
      if (!citation?.provisions && !line.includes('§') && !localId) continue;
      const row: z.infer<typeof citationSchema> = { text: line };
      if (localId) {
        const slug = statuteSlugs[collection];
        const suffix = collection === 'consolidated' ? 'latest' : '';
        row.url = sourceLink(
          `/akn/fi/act/${slug}/${localId.year}/${localId.number}/${language}@${suffix}`,
          uri,
        );
        const eligibleDate = eligibleDecisionDate(asof, localId.year);
        if (eligibleDate && citation?.provisions && collection === 'consolidated') {
          row.provision_input = {
            statute: `${localId.number}/${localId.year}`,
            collection,
            language,
            asof: eligibleDate,
            provisions: citation.provisions,
          };
        }
      }
      items.set(line, row);
    }
  }
  return [...items.values()];
}

const decisionHeadingSchema = z
  .object({
    selector: z.string().describe('Unique heading selector within this decision expression.'),
    heading: z.string().describe('Published heading in document order.'),
    level: z.number().int().positive().describe('One-based nesting depth within its body block.'),
    section: z.string().describe('Enclosing judgmentBody block name.'),
    characters: z
      .number()
      .describe(
        'Unicode code points of text in the containing part, including subordinate headings.',
      ),
  })
  .describe('One heading selectable as a part.');

const sectionSizeSchema = z
  .object({
    name: z.string().describe('Published body block name.'),
    characters: z.number().describe('Unicode code points of text in this body block.'),
  })
  .describe('Published body block and its Unicode character count.');

const partCandidatesSchema = z
  .object({
    part: z.string().describe('Ambiguous requested part heading.'),
    candidates: z
      .array(decisionHeadingSchema)
      .describe('Matching headings. Pass a candidate selector in parts.'),
  })
  .describe('Disambiguation candidates for an ambiguous part heading.');

interface ExtractedDecisionHeading {
  characters: number;
  container: Element;
  heading: string;
  level: number;
  section: string;
  selector: string;
}

function decisionHeadings(body: Element | undefined): ExtractedDecisionHeading[] {
  const topBlocks = new Set(children(body));
  const nodes = desc(body, 'heading');
  const containers = new Set(nodes.map((node) => node.parentElement));
  return nodes.flatMap((heading, i) => {
    const container = heading.parentElement;
    if (!container || container === body) return [];
    let level = 1;
    let section = topBlocks.has(container) ? (container.localName ?? container.tagName) : '';
    for (
      let parent = container.parentElement;
      parent && parent !== body;
      parent = parent.parentElement
    ) {
      if (topBlocks.has(parent)) {
        section = parent.localName ?? parent.tagName;
        break;
      }
      if (containers.has(parent)) level++;
    }
    if (!section) return [];
    return [
      {
        container,
        selector: `heading-${i + 1}`,
        heading: plain(heading),
        level,
        section,
        characters: [...plain(container)].length,
      },
    ];
  });
}

function hasBodyContent(body: Element | undefined, uri: string): boolean {
  return children(body).some(
    (node) =>
      (node.localName ?? node.tagName) !== 'introduction' &&
      (plain(node).length > 0 || markdown(node, uri).trim().length > 0),
  );
}

function counterpartExpression(path: string, language: Language) {
  const otherLanguage: Language = language === 'swe' ? 'fin' : 'swe';
  return {
    otherLanguage,
    path: `${path.slice(0, -(language.length + 1))}${otherLanguage}@`,
  };
}

async function probeCounterpartHasBody(path: string, signal: AbortSignal): Promise<boolean> {
  try {
    const root = await getDocument(path, signal, {
      retries: 0,
      attemptTimeoutMs: counterpartProbeTimeoutMs,
    });
    if (!root) return false;
    return hasBodyContent(first(root, 'judgmentBody'), expressionUri(root));
  } catch (error) {
    if (
      signal.aborted ||
      (error instanceof Error && error.name === 'AbortError') ||
      (error instanceof McpError && error.code === JsonRpcErrorCode.RequestCancelled)
    ) {
      throw error;
    }
    return false;
  }
}

/** Return the full published decision body, an outline, or selected sections/parts. */
export const getDecisionTool = tool('filaw_get_decision', {
  title: 'Read Finnish Court Decisions',
  description:
    'Read up to ten KKO, KHO, TT or MAO decisions by Finlex URI, court citation, ECLI, or collection and number. A URI selects its own expression language. Set outline to inspect headings and section sizes, pass sections for body blocks, or pass parts for specific headings on a single decision. Omit all three for the full published body. Early KKO records may contain a short summary only.',
  annotations: { readOnlyHint: true, openWorldHint: true },
  input: z.object({
    decisions: z
      .array(selectionInput)
      .min(1)
      .describe(
        'Processes the first ten decision selectors in request order and returns the rest in deferred.',
      ),
    language: inputLanguage.describe('Finnish (fin) or Swedish (swe).'),
    sections: blankStringArray(z.array(z.enum(sectionNames)).min(1).optional()).describe(
      'Selected published sections. Omit to include every body block.',
    ),
    outline: blankBoolean(z.boolean().optional()).describe(
      'Return headings and section sizes without body text. Omit or set false to read text.',
    ),
    parts: blankStringArray(z.array(z.string().trim().min(1)).min(1).optional()).describe(
      'Heading selectors (such as heading-1) or exact headings from an outline. Single decision only.',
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
                        selector: z
                          .string()
                          .optional()
                          .describe('Heading selector when returned via parts selection.'),
                        heading: z
                          .string()
                          .optional()
                          .describe('Published heading when returned via parts selection.'),
                        text: z.string().describe('Published section or part text in Markdown.'),
                      })
                      .describe('One decision body block or selected part.'),
                  )
                  .describe('Selected blocks or parts in source order.'),
                missing_sections: z
                  .array(z.string())
                  .describe('Requested section names absent from this expression.'),
                headings: z
                  .array(decisionHeadingSchema)
                  .optional()
                  .describe('Selectable headings in document order when outline is true.'),
                section_sizes: z
                  .array(sectionSizeSchema)
                  .optional()
                  .describe('Direct judgmentBody block sizes when outline is true.'),
                missing_parts: z
                  .array(z.string())
                  .optional()
                  .describe('Requested part selectors or headings absent from this expression.'),
                part_candidates: z
                  .array(partCandidatesSchema)
                  .optional()
                  .describe(
                    'Requested part headings that matched multiple headings in this expression.',
                  ),
                notice: z
                  .string()
                  .optional()
                  .describe(
                    'Coverage limitation for a historical, headnote-only, or bodyless decision (no decision text), or a difference between the citation and published decision number or date.',
                  ),
              })
              .describe('Published decision and its selected sections, parts, or outline.'),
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
    {
      reason: 'parts_requires_single_decision',
      code: JsonRpcErrorCode.ValidationError,
      when: 'parts was supplied with more than one decision selector.',
      recovery: 'Pass a single decision selector when using parts, or omit parts for batch reads.',
    },
    {
      reason: 'conflicting_decision_selectors',
      code: JsonRpcErrorCode.ValidationError,
      when: 'More than one of outline: true, parts, and sections was supplied.',
      recovery: 'Use at most one of outline, parts, or sections per call.',
    },
  ],
  async handler({ decisions, language, sections, outline, parts: requestedParts }, ctx) {
    const wantOutline = outline === true;
    const selectorCount =
      Number(wantOutline) + Number(requestedParts !== undefined) + Number(sections !== undefined);
    if (selectorCount > 1) throw ctx.fail('conflicting_decision_selectors');
    if (requestedParts !== undefined && decisions.length > 1) {
      throw ctx.fail('parts_requires_single_decision');
    }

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

    type CounterpartProbe = {
      key: string;
      path: string;
      language: Language;
      otherLanguage: Language;
      hasHeadnote: boolean;
    };

    const primaryResults = await Promise.all(
      prepared.map(async (item) => {
        const { selector } = item;
        const miss = (stage: 'parse' | 'lookup') => ({
          result: {
            status: 'not_found' as const,
            found: false as const,
            selector,
            stage,
            guidance:
              stage === 'parse'
                ? 'Supply a published decision number, a numeric Finnish ECLI, or an exact Finlex decision URI.'
                : 'Use filaw_search_decisions with the court, type, and year, or try the other language.',
          },
          counterpartProbe: undefined as CounterpartProbe | undefined,
        });
        if (item.reason) {
          return {
            result: {
              ...miss('parse').result,
              reason: item.reason,
              guidance: item.guidance,
            },
            counterpartProbe: undefined as CounterpartProbe | undefined,
          };
        }
        if (!item.path) return miss('parse');
        const root = await fetchDocument(item.path);
        if (!root) return miss('lookup');
        const summary = decisionSummary(root);
        if (item.ecli && summary.ecli && summary.ecli.toUpperCase() !== item.ecli)
          return miss('lookup');
        const body = first(root, 'judgmentBody'),
          intro = first(body, 'introduction');
        const bodyBlocks = children(body);
        const published = bodyBlocks.map((node) => ({
          name: node.localName ?? node.tagName,
          text: markdown(node, summary.uri),
        }));
        const headnote = intro ? markdown(intro, summary.uri) : undefined;
        const hasHeadnote = Boolean(headnote && headnote.trim().length > 0);
        const hasBody = published.some(
          (row) => row.name !== 'introduction' && row.text.trim().length > 0,
        );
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
        const introOnlyWithHeadnote =
          requested !== undefined &&
          requested.size === 1 &&
          requested.has('introduction') &&
          hasHeadnote;
        const shouldProbeBody =
          !hasBody && item.type !== 'summary_archive' && !limited && !introOnlyWithHeadnote;
        let counterpartProbe: CounterpartProbe | undefined;
        if (shouldProbeBody) {
          const other = counterpartExpression(item.path, item.language);
          counterpartProbe = {
            key: expressionKey(other.path),
            path: other.path,
            language: item.language,
            otherLanguage: other.otherLanguage,
            hasHeadnote,
          };
        }

        const baseFound = {
          ...summary,
          status: 'found' as const,
          selector,
          collection: item.type,
          headnote,
          cited_provisions: citations(intro, summary.uri, item.language, summary.date),
          notice: notices.length > 0 ? notices.join(' ') : undefined,
        };

        if (wantOutline) {
          const extracted = decisionHeadings(body);
          return {
            result: {
              ...baseFound,
              sections: [] as {
                name: string;
                selector?: string;
                heading?: string;
                text: string;
              }[],
              missing_sections: [] as string[],
              headings: extracted.map(({ container: _, ...meta }) => meta),
              section_sizes: bodyBlocks.map((node) => ({
                name: node.localName ?? node.tagName,
                characters: [...plain(node)].length,
              })),
            },
            counterpartProbe,
          };
        }

        if (requestedParts !== undefined) {
          const extracted = decisionHeadings(body);
          const matchedSelectors = new Set<string>();
          const missingParts: string[] = [];
          const seenMissing = new Set<string>();
          const partCandidates: z.infer<typeof partCandidatesSchema>[] = [];
          const seenAmbiguous = new Set<string>();
          for (const rawPart of requestedParts) {
            const normalized = rawPart.normalize('NFC');
            const matches = extracted.filter(
              (h) => h.selector === normalized || h.heading.normalize('NFC') === normalized,
            );
            if (matches.length === 1 && matches[0]) {
              matchedSelectors.add(matches[0].selector);
            } else if (matches.length > 1) {
              if (!seenAmbiguous.has(rawPart)) {
                seenAmbiguous.add(rawPart);
                partCandidates.push({
                  part: rawPart,
                  candidates: matches.map(({ container: _, ...meta }) => meta),
                });
              }
            } else if (!seenMissing.has(rawPart)) {
              seenMissing.add(rawPart);
              missingParts.push(rawPart);
            }
          }
          return {
            result: {
              ...baseFound,
              sections: extracted
                .filter((h) => matchedSelectors.has(h.selector))
                .map((h) => ({
                  name: h.section,
                  selector: h.selector,
                  heading: h.heading,
                  text: markdown(h.container, summary.uri),
                })),
              missing_sections: [] as string[],
              ...(missingParts.length > 0 && { missing_parts: missingParts }),
              ...(partCandidates.length > 0 && { part_candidates: partCandidates }),
            },
            counterpartProbe,
          };
        }

        return {
          result: {
            ...baseFound,
            sections: published.filter((row) => !requested || requested.has(row.name)),
            missing_sections: (sections ?? []).filter(
              (name) => !published.some((row) => row.name === name),
            ),
          },
          counterpartProbe,
        };
      }),
    );

    // Run optional counterpart-language probes only after all primary reads settle.
    const uniqueProbes = new Map<string, string>();
    for (const entry of primaryResults) {
      if (entry.counterpartProbe && !uniqueProbes.has(entry.counterpartProbe.key)) {
        uniqueProbes.set(entry.counterpartProbe.key, entry.counterpartProbe.path);
      }
    }
    const probeResults = new Map<string, boolean>();
    if (uniqueProbes.size > 0) {
      const settled = await Promise.all(
        [...uniqueProbes.entries()].map(
          async ([key, path]) => [key, await probeCounterpartHasBody(path, ctx.signal)] as const,
        ),
      );
      for (const [key, hasCounterpartBody] of settled) probeResults.set(key, hasCounterpartBody);
    }

    const results = primaryResults.map(({ result, counterpartProbe }) => {
      if (!counterpartProbe || result.status !== 'found') return result;
      const languageName = counterpartProbe.language === 'swe' ? 'Swedish' : 'Finnish';
      const baseNotice = counterpartProbe.hasHeadnote
        ? `Finlex publishes only the headnote in ${languageName}.`
        : `Finlex publishes no decision text in ${languageName}.`;
      const bodyNotice = probeResults.get(counterpartProbe.key)
        ? `${baseNotice} Read language ${counterpartProbe.otherLanguage} for the decision text.`
        : baseNotice;
      return {
        ...result,
        notice: result.notice ? `${result.notice} ${bodyNotice}` : bodyNotice,
      };
    });

    return { source: credit, decisions: results, ...continuation };
  },
});
