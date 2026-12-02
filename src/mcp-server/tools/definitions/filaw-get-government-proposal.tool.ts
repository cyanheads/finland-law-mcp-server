/**
 * @fileoverview Government proposal metadata, heading selection and PDF-only records.
 * @module mcp-server/tools/definitions/filaw-get-government-proposal.tool
 */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import type { Element } from '@xmldom/xmldom';
import { parseProposalCitation } from '../../../services/finlex/citation-grammar.js';
import { getDocument } from '../../../services/finlex/client.js';
import {
  credit,
  proposalSummary,
  proposalSummarySchema,
} from '../../../services/finlex/document-metadata.js';
import { documentUrl } from '../../../services/finlex/routes.js';
import { inputLanguage, proposalSlug } from '../../../services/finlex/vocabulary.js';
import { children, desc, first, markdown, plain } from '../../../services/finlex/xml.js';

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

/** Read one proposal expression as an outline, a selected part, or a recoverable outcome. */
async function readProposal(path: string, part: string | undefined, signal: AbortSignal) {
  const root = await getDocument(path, signal);
  if (!root)
    return {
      status: 'not_found' as const,
      found: false as const,
      guidance:
        'Try the other language or use filaw_search_government_proposals with title words or year.',
    };
  const summary = proposalSummary(root);
  if (summary.text_availability === 'pdf_only')
    return {
      ...summary,
      status: 'pdf_only' as const,
      url: documentUrl(`${path}/main.pdf`).href,
      notice: 'Finlex supplies this proposal as a PDF.',
    };
  if (summary.text_availability === 'unknown')
    return {
      ...summary,
      status: 'text_unavailable' as const,
      notice: 'Finlex did not supply an identifiable text or PDF body for this expression.',
    };
  const outline = headings(root);
  const describe = ({ section, ...metadata }: (typeof outline)[number]) => ({
    ...metadata,
    characters: [...plain(section)].length,
  });
  if (!part) return { ...summary, status: 'outline' as const, headings: outline.map(describe) };
  const matches = outline.filter((row) => row.selector === part || row.heading === part);
  if (matches.length > 1)
    return { ...summary, status: 'ambiguous' as const, candidates: matches.map(describe) };
  const match = matches[0];
  if (!match)
    return {
      ...summary,
      status: 'part_not_found' as const,
      guidance: 'Omit part to get the outline, then use a returned selector.',
    };
  return {
    ...summary,
    status: 'part' as const,
    selector: match.selector,
    heading: match.heading,
    text: markdown(match.section, summary.uri),
  };
}

/** Read a proposal outline or select one of its published parts. */
export const getGovernmentProposalTool = tool('filaw_get_government_proposal', {
  title: 'Read Finnish Government Proposal',
  description:
    'Read a Finnish government proposal by HE number. Start with the outline, then pass a heading selector as part to read its text in Finnish or Swedish. PDF-only proposals include a download link.',
  annotations: { readOnlyHint: true, openWorldHint: true },
  input: z.object({
    proposal: z.string().trim().min(1).describe('HE number, for example HE 157/2000 or 157/2000.'),
    language: inputLanguage.describe('Finnish (fin) or Swedish (swe).'),
    part: z
      .string()
      .trim()
      .optional()
      .describe('Selector from the outline or exact unique heading. Omit for the outline.'),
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
            status: z.literal('part').describe('The selected part was retrieved.'),
            selector: headingSchema.shape.selector,
            heading: headingSchema.shape.heading,
            text: z.string().describe('Published part text in Markdown.'),
          })
          .describe('Proposal metadata and selected part.'),
        proposalSummarySchema
          .extend({
            status: z.literal('part_not_found').describe('No published heading matched the part.'),
            guidance: z.string().describe('How to find a valid heading selector.'),
          })
          .describe('Proposal found, requested part missing.'),
        proposalSummarySchema
          .extend({
            status: z.literal('ambiguous').describe('Several headings matched the part.'),
            candidates: z
              .array(headingSchema)
              .describe('Matching headings. Pass a candidate selector as part.'),
          })
          .describe('Proposal found, part matches multiple headings.'),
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
      recovery: 'Supply the proposal number in HE 157/2000 form.',
    },
  ],
  async handler({ proposal, language, part }, ctx) {
    const id = parseProposalCitation(proposal);
    if (!id) throw ctx.fail('invalid_proposal');
    const path = `/akn/fi/doc/${proposalSlug}/${id.year}/${id.number}/${language}@`;
    return { source: credit, result: await readProposal(path, part, ctx.signal) };
  },
});
