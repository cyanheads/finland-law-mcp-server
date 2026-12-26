/**
 * @fileoverview Government proposal metadata, heading selection and PDF-only records.
 * @module mcp-server/tools/definitions/filaw-get-government-proposal.tool
 */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import type { Element } from '@xmldom/xmldom';
import { parseAddress, parseProposalCitation } from '../../../services/finlex/citation-grammar.js';
import { getDocument } from '../../../services/finlex/client.js';
import {
  credit,
  proposalSummary,
  proposalSummarySchema,
} from '../../../services/finlex/document-metadata.js';
import { pdfAvailability } from '../../../services/finlex/request.js';
import { documentUrl } from '../../../services/finlex/routes.js';
import {
  inputLanguage,
  proposalArchiveStartYear,
  proposalSlug,
} from '../../../services/finlex/vocabulary.js';
import { attr, children, desc, first, markdown, plain } from '../../../services/finlex/xml.js';
import { blankAsUndefined, blankNumber } from './input-helpers.js';

const headingSchema = z
  .object({
    selector: z.string().describe('Unique part selector within this proposal expression.'),
    heading: z.string().describe('Published heading in document order.'),
    num: z.string().optional().describe('Published number of the heading when supplied.'),
    level: z.number().int().positive().describe('One-based nesting depth within an outline group.'),
    characters: z
      .number()
      .describe(
        'Unicode code points of text in the containing part, including subordinate headings.',
      ),
  })
  .describe('One heading selectable as part.');

const ambiguousCandidateSchema = headingSchema
  .extend({
    characters: z
      .number()
      .describe(
        'Unicode code points of text in the containing part (including subordinate headings) for heading ambiguity, or in the matched provision rationale blocks for provision ambiguity.',
      ),
    chapter: z
      .string()
      .optional()
      .describe('Chapter identifier containing the matched provision when available.'),
    provision: z
      .string()
      .optional()
      .describe('Matched section marker as published when multiple provision rationales match.'),
  })
  .describe('One candidate heading or provision rationale.');

type SectionEntry =
  | { kind: 'single'; number: number; suffix: string }
  | {
      kind: 'range';
      startNumber: number;
      startSuffix: string;
      endNumber: number;
      endSuffix: string;
    };

/** Parsed section-rationale opening marker from a government proposal paragraph. */
export interface ProposalSectionMarker {
  label: string;
  matches(sectionId: string): boolean;
}

const uppercaseLetter = /^\p{Lu}$/u;

function isSpaceCode(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 0xa0;
}

function isDigitCode(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isLetterCode(code: number): boolean {
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 0xc5 ||
    code === 0xe5 ||
    code === 0xc4 ||
    code === 0xe4 ||
    code === 0xd6 ||
    code === 0xf6
  );
}

function isDashCode(code: number): boolean {
  return code === 45 || code === 0x2013 || code === 0x2014 || code === 0x2015;
}

function splitNormalizedId(id: string): { number: number; suffix: string } | undefined {
  let i = 0;
  while (i < id.length && isDigitCode(id.charCodeAt(i))) i++;
  if (i === 0 || i > 9) return undefined;
  const number = Number(id.slice(0, i));
  const suffix = id.slice(i);
  if (suffix.length > 1) return undefined;
  return { number, suffix };
}

function entryMatches(entry: SectionEntry, target: { number: number; suffix: string }): boolean {
  if (entry.kind === 'single') {
    return target.number === entry.number && target.suffix === entry.suffix;
  }
  if (entry.endNumber < entry.startNumber) return false;
  if (entry.startNumber === entry.endNumber) {
    if (target.number !== entry.startNumber) return false;
    if (!entry.startSuffix && entry.endSuffix) {
      return target.suffix === '' || (target.suffix >= 'a' && target.suffix <= entry.endSuffix);
    }
    if (entry.startSuffix && entry.endSuffix) {
      return (
        entry.startSuffix <= entry.endSuffix &&
        target.suffix >= entry.startSuffix &&
        target.suffix <= entry.endSuffix
      );
    }
    return target.suffix === '';
  }
  if (target.number < entry.startNumber || target.number > entry.endNumber) return false;
  if (target.number === entry.startNumber) {
    return entry.startSuffix
      ? target.suffix !== '' && target.suffix >= entry.startSuffix
      : target.suffix === '';
  }
  if (target.number === entry.endNumber) {
    return entry.endSuffix
      ? target.suffix === '' || target.suffix <= entry.endSuffix
      : target.suffix === '';
  }
  return target.suffix === '';
}

/**
 * Scan the opening of a proposal paragraph in O(n) time for a chapter heading marker
 * (`6 luku`, `3 luku. Valvontavaltuudet.`, `1 luku Yleiset säännökset`, `1 kap. ...`).
 */
export function parseProposalChapterMarker(text: string): string | undefined {
  const len = text.length;
  let pos = 0;
  while (pos < len && isSpaceCode(text.charCodeAt(pos))) pos++;
  if (pos >= len) return undefined;
  const firstCode = text.charCodeAt(pos);
  if (firstCode < 49 || firstCode > 57) return undefined;
  const numStart = pos;
  pos++;
  while (pos < len && isDigitCode(text.charCodeAt(pos))) pos++;
  if (pos - numStart > 9) return undefined;
  const numPart = text.slice(numStart, pos);

  // Optional single-letter chapter suffix (e.g. "2 a luku").
  const afterNum = pos;
  while (pos < len && isSpaceCode(text.charCodeAt(pos))) pos++;
  let suffix = '';
  if (
    pos < len &&
    isLetterCode(text.charCodeAt(pos)) &&
    (pos + 1 >= len || !isLetterCode(text.charCodeAt(pos + 1)))
  ) {
    suffix = text.charAt(pos).toLowerCase();
    pos++;
  } else {
    pos = afterNum;
  }

  const wsStart = pos;
  while (pos < len && isSpaceCode(text.charCodeAt(pos))) pos++;
  if (pos === wsStart || pos >= len) return undefined;

  // Match whole word "luku" or "kap" (case-insensitive).
  const lower4 = text.slice(pos, pos + 4).toLowerCase();
  const lower3 = text.slice(pos, pos + 3).toLowerCase();
  let keywordLen = 0;
  if (lower4 === 'luku' && (pos + 4 >= len || !isLetterCode(text.charCodeAt(pos + 4)))) {
    keywordLen = 4;
  } else if (lower3 === 'kap' && (pos + 3 >= len || !isLetterCode(text.charCodeAt(pos + 3)))) {
    keywordLen = 3;
  } else {
    return undefined;
  }
  pos += keywordLen;

  if (pos < len && text.charCodeAt(pos) === 46 /* '.' */) pos++;
  if (pos >= len) return `${numPart}${suffix}`;
  if (!isSpaceCode(text.charCodeAt(pos))) return undefined;
  while (pos < len && isSpaceCode(text.charCodeAt(pos))) pos++;
  if (pos >= len) return `${numPart}${suffix}`;
  const nextChar = text[pos];
  return nextChar && uppercaseLetter.test(nextChar) ? `${numPart}${suffix}` : undefined;
}

/**
 * Scan the opening of a proposal paragraph in O(n) time for a section-rationale marker:
 * single with stop (`12 §.`, `10 § .`), single + capitalized heading without stop
 * (`14 § Yleissitovaksi...`), or shared list/range (`6, 7, 9 ja 10 §.`, `13 ja 13 a §.`, `1–3 §.`).
 * Rejects genitive openings (`§:n`) and mid-paragraph citations.
 */
export function parseProposalSectionMarker(text: string): ProposalSectionMarker | undefined {
  const len = text.length;
  let pos = 0;
  const skipSpaces = () => {
    while (pos < len && isSpaceCode(text.charCodeAt(pos))) pos++;
  };
  const readSectionId = (): { number: number; suffix: string } | undefined => {
    if (pos >= len) return undefined;
    const firstCode = text.charCodeAt(pos);
    if (firstCode < 49 || firstCode > 57) return undefined;
    const numStart = pos;
    pos++;
    while (pos < len && isDigitCode(text.charCodeAt(pos))) pos++;
    if (pos - numStart > 9) return undefined;
    const number = Number(text.slice(numStart, pos));
    const afterNum = pos;
    skipSpaces();
    let suffix = '';
    if (
      pos < len &&
      isLetterCode(text.charCodeAt(pos)) &&
      (pos + 1 >= len || !isLetterCode(text.charCodeAt(pos + 1)))
    ) {
      suffix = text.charAt(pos).toLowerCase();
      pos++;
    } else {
      pos = afterNum;
    }
    return { number, suffix };
  };
  const matchConnectorWord = (word: 'ja' | 'och'): boolean => {
    const end = pos + word.length;
    if (end >= len) return false;
    if (text.slice(pos, end).toLowerCase() !== word) return false;
    if (!isSpaceCode(text.charCodeAt(end))) return false;
    pos = end;
    return true;
  };

  skipSpaces();
  const start = pos;
  const firstId = readSectionId();
  if (!firstId) return undefined;

  const entries: SectionEntry[] = [];
  let current = firstId;
  let rangeCommitted = false;

  for (;;) {
    skipSpaces();
    if (pos >= len) return undefined;
    const ch = text.charCodeAt(pos);
    if (isDashCode(ch)) {
      if (rangeCommitted) return undefined;
      pos++;
      skipSpaces();
      const right = readSectionId();
      if (right) {
        entries.push({
          kind: 'range',
          startNumber: current.number,
          startSuffix: current.suffix,
          endNumber: right.number,
          endSuffix: right.suffix,
        });
        rangeCommitted = true;
        continue;
      }
      if (
        current.suffix &&
        pos < len &&
        isLetterCode(text.charCodeAt(pos)) &&
        (pos + 1 >= len || !isLetterCode(text.charCodeAt(pos + 1)))
      ) {
        entries.push({
          kind: 'range',
          startNumber: current.number,
          startSuffix: current.suffix,
          endNumber: current.number,
          endSuffix: text.charAt(pos).toLowerCase(),
        });
        pos++;
        rangeCommitted = true;
        continue;
      }
      return undefined;
    }
    if (!rangeCommitted) {
      entries.push({ kind: 'single', number: current.number, suffix: current.suffix });
    }
    if (ch === 0xa7 /* '§' */) {
      pos++;
      break;
    }
    if (ch === 44 /* ',' */) {
      pos++;
      skipSpaces();
      const nextId = readSectionId();
      if (!nextId) return undefined;
      current = nextId;
      rangeCommitted = false;
      continue;
    }
    if (matchConnectorWord('ja') || matchConnectorWord('och')) {
      skipSpaces();
      const nextId = readSectionId();
      if (!nextId) return undefined;
      current = nextId;
      rangeCommitted = false;
      continue;
    }
    return undefined;
  }

  const markerEnd = pos;
  // Reject inflected/genitive section references (e.g. "§:n", "§:ssä").
  if (pos < len && text.charCodeAt(pos) === 58 /* ':' */) return undefined;
  skipSpaces();
  if (pos < len && text.charCodeAt(pos) === 46 /* '.' */) {
    pos++;
    if (pos < len && !isSpaceCode(text.charCodeAt(pos))) return undefined;
  } else if (pos < len) {
    if (pos === markerEnd) return undefined;
    const nextChar = text[pos];
    if (!nextChar || !uppercaseLetter.test(nextChar)) return undefined;
  }

  const label = text
    .slice(start, markerEnd)
    .replace(/[\t\r\n ]+/gu, ' ')
    .trim();
  return {
    label,
    matches(sectionId: string): boolean {
      const target = splitNormalizedId(sectionId);
      if (!target) return false;
      return entries.some((entry) => entryMatches(entry, target));
    },
  };
}

function isInsideBills(node: Element, body: Element | undefined): boolean {
  for (let cur: Element | null = node; cur && cur !== body; cur = cur.parentElement) {
    if (cur.localName === 'hcontainer') {
      const name = attr(cur, 'name');
      if (name === 'bills' || name === 'bill') return true;
    }
  }
  return false;
}

function ownFlowBlocks(container: Element, headingSections: ReadonlySet<Element>): Element[] {
  const blocks: Element[] = [];
  for (const child of children(container)) {
    const tag = child.localName;
    if (tag === 'num' || tag === 'heading') continue;
    if (tag === 'content' && !headingSections.has(child)) {
      blocks.push(...ownFlowBlocks(child, headingSections));
      continue;
    }
    blocks.push(child);
  }
  return blocks;
}

function headings(root: Element) {
  const body = first(root, 'mainBody');
  const nodes = desc(body, 'heading');
  const sections = new Set(nodes.map((node) => node.parentElement));
  return nodes.flatMap((heading, i) => {
    const section = heading.parentElement;
    if (!section) return [];
    let level = 1;
    for (
      let parent = section.parentElement;
      parent && parent !== body;
      parent = parent.parentElement
    ) {
      if (parent.localName === 'hcontainer' && parent.parentElement === body) break;
      if (sections.has(parent)) level++;
    }
    return [
      {
        section,
        selector: `heading-${i + 1}`,
        heading: plain(heading),
        num: plain(children(section, 'num')[0]) || undefined,
        level,
      },
    ];
  });
}

/** Read a proposal outline, select a published part, or extract a section rationale. */
export const getGovernmentProposalTool = tool('filaw_get_government_proposal', {
  title: 'Read Finnish Government Proposal',
  description:
    'Read a Finnish government proposal by HE or RP number. Filter the outline by maximum depth or a parent heading, pass a heading selector as part to read its text, or pass provision (optionally scoped by part) to read one section rationale in Finnish or Swedish. PDF-only proposals include a download link.',
  annotations: { readOnlyHint: true, openWorldHint: true },
  input: z.object({
    proposal: z
      .string()
      .trim()
      .min(1)
      .describe(
        'Proposal number such as HE 157/2000, HE 158/2025 vp, RP 157/2000 rd, or 157/2000.',
      ),
    language: inputLanguage.describe('Finnish (fin) or Swedish (swe).'),
    part: blankAsUndefined(z.string().trim().optional()).describe(
      'Selector from the outline or exact unique heading. Omit for the outline or to search all rationale headings with provision.',
    ),
    provision: blankAsUndefined(z.string().trim().optional()).describe(
      'Section rationale to extract (such as 12 §, 11 b §, 7:2, or 7 luku 2 §). Combine with part to scope to one act or chapter; omit max_level and parent.',
    ),
    max_level: blankNumber(z.number().int().positive().optional()).describe(
      'Include headings at or above this outline depth. Omit when reading a part or provision.',
    ),
    parent: blankAsUndefined(
      z
        .string()
        .trim()
        .regex(/^heading-[1-9][0-9]*$/u)
        .optional(),
    ).describe(
      'Heading selector whose descendants to list. Omit when reading a part or provision.',
    ),
  }),
  output: z.object({
    source: z.string().describe('Finlex attribution and transformation notice.'),
    result: z
      .discriminatedUnion('status', [
        z
          .object({
            status: z
              .literal('not_found')
              .describe('The requested proposal expression is unavailable.'),
            found: z.literal(false).describe('No matching proposal was confirmed.'),
            guidance: z.string().describe('How to continue the proposal lookup.'),
          })
          .describe('Unresolved proposal identity.'),
        proposalSummarySchema
          .extend({
            status: z.literal('outline').describe('Proposal headings are available.'),
            headings: z.array(headingSchema).describe('Selectable headings in document order.'),
          })
          .describe('Proposal metadata and outline.'),
        proposalSummarySchema
          .extend({
            status: z
              .literal('part')
              .describe('The selected part or provision rationale was retrieved.'),
            selector: headingSchema.shape.selector,
            heading: headingSchema.shape.heading,
            provision: z
              .string()
              .optional()
              .describe('Matched section marker as published when reading a provision rationale.'),
            text: z.string().describe('Published part or provision rationale text in Markdown.'),
          })
          .describe('Proposal metadata and selected part or provision rationale.'),
        proposalSummarySchema
          .extend({
            status: z
              .literal('part_not_found')
              .describe('No published heading or rationale matched the selection.'),
            guidance: z.string().describe('How to find a valid heading selector or provision.'),
          })
          .describe('Proposal found, requested part or provision missing.'),
        proposalSummarySchema
          .extend({
            status: z
              .literal('ambiguous')
              .describe('Several headings or provision rationales matched the selection.'),
            candidates: z
              .array(ambiguousCandidateSchema)
              .describe(
                'Matching headings or provision rationales. Pass a candidate selector as part (and include a chapter in provision when needed).',
              ),
          })
          .describe('Proposal found, selection matches multiple targets.'),
        proposalSummarySchema
          .extend({
            status: z.literal('pdf_only').describe('Finlex supplies this expression as a PDF.'),
            url: z.string().describe('Finlex PDF download URL.'),
            notice: z.string().describe('Why a selectable text outline is unavailable.'),
          })
          .describe('Proposal metadata and PDF link.'),
        proposalSummarySchema
          .extend({
            status: z
              .literal('text_unavailable')
              .describe('This expression has no identified text or PDF.'),
            notice: z.string().describe('Source text availability for this expression.'),
          })
          .describe('Proposal metadata with unavailable body.'),
      ])
      .describe('Proposal metadata, selected text, or a recoverable lookup outcome.'),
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
    {
      reason: 'invalid_proposal',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The proposal number does not contain a number and four-digit year.',
      recovery: 'Supply a number and year, such as HE 157/2000, HE 158/2025 vp, or RP 157/2000 rd.',
    },
    {
      reason: 'invalid_provision',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The provision selector is unparseable or targets a subsection or item instead of a section.',
      recovery:
        'Supply a chapter and/or section address such as 12 §, 11 b §, 7:2, or 7 luku 2 § without subsections or items.',
    },
    {
      reason: 'outline_filters_with_part',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A part or provision read also specifies an outline filter.',
      recovery:
        'Omit part and provision to filter the outline, or omit the outline filters to read the part or provision.',
    },
    {
      reason: 'unknown_outline_parent',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The parent selector is absent from the proposal outline.',
      recovery: 'Omit parent to get the outline, then use a returned heading selector.',
    },
  ],
  async handler({ proposal, language, part, provision, max_level, parent }, ctx) {
    const id = parseProposalCitation(proposal);
    if (!id) throw ctx.fail('invalid_proposal');
    const normalizedPart = part?.normalize('NFC');
    const normalizedProvision = provision?.normalize('NFC');
    let targetProvision: { chapter?: string; section: string } | undefined;
    if (normalizedProvision !== undefined) {
      const parsed = parseAddress(normalizedProvision);
      if (!parsed || parsed.subsection !== undefined || parsed.item !== undefined) {
        throw ctx.fail('invalid_provision');
      }
      targetProvision = {
        ...(parsed.chapter && { chapter: parsed.chapter }),
        section: parsed.section,
      };
    }
    if (
      (normalizedPart !== undefined || targetProvision !== undefined) &&
      (max_level !== undefined || parent !== undefined)
    ) {
      throw ctx.fail('outline_filters_with_part');
    }
    const path = `/akn/fi/doc/${proposalSlug}/${id.year}/${id.number}/${language}@`;
    const root = await getDocument(path, ctx.signal);
    if (!root)
      return {
        source: credit,
        result: {
          status: 'not_found' as const,
          found: false as const,
          guidance:
            Number(id.year) < proposalArchiveStartYear
              ? `Finlex's government proposal archive starts in ${proposalArchiveStartYear}. Check the year or use filaw_search_government_proposals.`
              : 'Try the other language or use filaw_search_government_proposals with title words or year.',
        },
      };
    const summary = proposalSummary(root);
    if (summary.text_availability !== 'xml') {
      const pdf = documentUrl(`${path}/main.pdf`);
      const availability =
        summary.text_availability === 'pdf_only'
          ? 'available'
          : await pdfAvailability(pdf, ctx.signal);
      return {
        source: credit,
        result:
          availability === 'available'
            ? {
                ...summary,
                status: 'pdf_only' as const,
                text_availability: 'pdf_only' as const,
                url: pdf.href,
                notice: 'Finlex supplies this proposal as a PDF.',
              }
            : {
                ...summary,
                status: 'text_unavailable' as const,
                notice:
                  availability === 'unknown'
                    ? 'Finlex PDF availability could not be confirmed.'
                    : 'Finlex did not supply an identifiable text or PDF body for this expression.',
              },
      };
    }
    const outline = headings(root);
    const describe = ({ section, ...metadata }: (typeof outline)[number]) => ({
      ...metadata,
      characters: [...plain(section)].length,
    });
    let scopedRow: (typeof outline)[number] | undefined;
    if (normalizedPart !== undefined) {
      const matches = outline.filter(
        (row) => row.selector === normalizedPart || row.heading.normalize('NFC') === normalizedPart,
      );
      if (matches.length > 1)
        return {
          source: credit,
          result: { ...summary, status: 'ambiguous' as const, candidates: matches.map(describe) },
        };
      scopedRow = matches[0];
      if (!scopedRow)
        return {
          source: credit,
          result: {
            ...summary,
            status: 'part_not_found' as const,
            guidance: 'Omit part to get the outline, then use a returned selector.',
          },
        };
    }

    if (targetProvision === undefined) {
      if (scopedRow) {
        return {
          source: credit,
          result: {
            ...summary,
            status: 'part' as const,
            selector: scopedRow.selector,
            heading: scopedRow.heading,
            text: markdown(scopedRow.section, summary.uri),
          },
        };
      }
      const section = parent && outline.find((row) => row.selector === parent)?.section;
      if (parent !== undefined && !section) throw ctx.fail('unknown_outline_parent');
      const selected = outline.filter(
        (row) =>
          (max_level === undefined || row.level <= max_level) &&
          (!section || (section !== row.section && section.contains(row.section))),
      );
      return {
        source: credit,
        result: { ...summary, status: 'outline' as const, headings: selected.map(describe) },
      };
    }

    // Provision rationale extraction outside <hcontainer name="bills">.
    const body = first(root, 'mainBody');
    const headingSections = new Set(outline.map((row) => row.section));
    const sectionToRow = new Map(outline.map((row) => [row.section, row]));
    const scopeRows = (
      scopedRow
        ? outline.filter(
            (row) => row.section === scopedRow.section || scopedRow.section.contains(row.section),
          )
        : outline
    ).filter((row) => !isInsideBills(row.section, body));

    const inheritedChapter = (row: (typeof outline)[number]): string | undefined => {
      for (
        let current: Element | null = row.section;
        current && current !== body;
        current = current.parentElement
      ) {
        if (current.localName === 'hcontainer' && current.parentElement === body) break;
        const candidate = sectionToRow.get(current);
        if (!candidate) continue;
        const combined = candidate.num
          ? `${candidate.num} ${candidate.heading}`
          : candidate.heading;
        const chap =
          parseProposalChapterMarker(combined) ?? parseProposalChapterMarker(candidate.heading);
        if (chap !== undefined) return chap;
      }
      return undefined;
    };

    const matches: {
      row: (typeof outline)[number];
      chapter?: string;
      provision: string;
      blocks: Element[];
    }[] = [];

    for (const row of scopeRows) {
      let activeChapter = inheritedChapter(row);
      const flow = ownFlowBlocks(row.section, headingSections);
      for (let i = 0; i < flow.length; i++) {
        const el = flow[i];
        if (!el) continue;
        if (headingSections.has(el) || desc(el, 'heading').length > 0) continue;
        if (el.localName !== 'p') continue;
        const text = plain(el);
        const chapter = parseProposalChapterMarker(text);
        if (chapter !== undefined) {
          activeChapter = chapter;
          continue;
        }
        const marker = parseProposalSectionMarker(text);
        if (!marker) continue;
        const collected: Element[] = [el];
        let j = i + 1;
        while (j < flow.length) {
          const next = flow[j];
          if (!next) break;
          if (
            next.localName === 'heading' ||
            next.localName === 'num' ||
            headingSections.has(next) ||
            desc(next, 'heading').length > 0
          ) {
            break;
          }
          if (next.localName === 'p') {
            const nextText = plain(next);
            if (
              parseProposalChapterMarker(nextText) !== undefined ||
              parseProposalSectionMarker(nextText) !== undefined
            ) {
              break;
            }
          }
          collected.push(next);
          j++;
        }
        if (
          marker.matches(targetProvision.section) &&
          (targetProvision.chapter === undefined || activeChapter === targetProvision.chapter)
        ) {
          matches.push({
            row,
            ...(activeChapter !== undefined && { chapter: activeChapter }),
            provision: marker.label,
            blocks: collected,
          });
        }
        i = j - 1;
      }
    }

    if (matches.length === 0) {
      return {
        source: credit,
        result: {
          ...summary,
          status: 'part_not_found' as const,
          guidance: scopedRow
            ? 'No matching section rationale was found in the selected part. Omit provision to read the full part, or omit both to get the outline.'
            : 'No matching section rationale was found in this proposal. Omit provision to get the outline, then select a rationale heading.',
        },
      };
    }

    if (matches.length > 1) {
      return {
        source: credit,
        result: {
          ...summary,
          status: 'ambiguous' as const,
          candidates: matches.map(({ row, chapter, provision: label, blocks }) => ({
            selector: row.selector,
            heading: row.heading,
            ...(row.num !== undefined && { num: row.num }),
            level: row.level,
            characters: [...blocks.map(plain).filter(Boolean).join(' ')].length,
            ...(chapter !== undefined && { chapter }),
            provision: label,
          })),
        },
      };
    }

    const [found] = matches;
    if (!found) {
      return {
        source: credit,
        result: {
          ...summary,
          status: 'part_not_found' as const,
          guidance:
            normalizedPart !== undefined
              ? 'No matching section rationale was found in the selected part. Omit provision to read the full part, or omit both to get the outline.'
              : 'No matching section rationale was found in this proposal. Omit provision to get the outline, then select a rationale heading.',
        },
      };
    }
    return {
      source: credit,
      result: {
        ...summary,
        status: 'part' as const,
        selector: found.row.selector,
        heading: found.row.heading,
        provision: found.provision,
        text: found.blocks
          .map((block) => markdown(block, summary.uri))
          .filter(Boolean)
          .join('\n\n'),
      },
    };
  },
});
