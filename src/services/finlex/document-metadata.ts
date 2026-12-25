/**
 * @fileoverview Fields shared by Finlex search rows and individual reads.
 * @module services/finlex/document-metadata
 */
import { z } from '@cyanheads/mcp-ts-core';
import type { Element } from '@xmldom/xmldom';
import { finlexPageUrl } from './routes.js';
import { attr, children, desc, expressionUri, first, plain } from './xml.js';

export const credit =
  'Lähde: Finlex, oikeusministeriö / Oikeusrekisterikeskus, CC BY 4.0. This server reformats Finlex material.';

function issueDate(root: Element) {
  return attr(
    desc(first(root, 'FRBRWork'), 'FRBRdate').find((date) => attr(date, 'name') === 'dateIssued'),
    'date',
  );
}

/** Return the title recorded in a Finlex XML document, where supplied. */
export function documentTitle(doc: Element): string | undefined {
  return plain(first(doc, 'docTitle')) || undefined;
}

/** Source keyword labels accepted by the case-sensitive keyword filter. */
export function keywords(root: Element): string[] {
  return desc(first(root, 'meta'), 'keyword').flatMap((node) => attr(node, 'showAs') ?? []);
}

/** Resolve a Finlex proprietary metadata reference against the document vocabulary. */
export function referencedLabel(root: Element, tag: string): string | undefined {
  const ref = attr(first(root, tag), 'refersTo')?.replace(/^#/u, '');
  if (!ref) return undefined;
  const reference = Array.from(first(root, 'references')?.children ?? []).find(
    (el) => attr(el, 'eId') === ref,
  );
  return attr(reference, 'showAs') ?? ref;
}

export const decisionSummarySchema = z.object({
  uri: z.string().describe('Canonical decision expression URI.'),
  page_url: z.string().optional().describe('Human-readable Finlex web page URL for this decision.'),
  number: z.string().describe('Published decision number or its year and identifier.'),
  ecli: z.string().optional().describe('European Case Law Identifier when published.'),
  date: z.string().optional().describe('Issue date from the court.'),
  diary_number: z.string().optional().describe('Diary number assigned by the court.'),
  keywords: z.array(z.string()).describe('Exact Finlex keyword labels.'),
  first_paragraph: z.string().optional().describe('First published paragraph of the headnote.'),
});

/** Return the published `<header><docNumber>` text when present, without falling back to the URI. */
export function publishedDecisionNumber(root: Element): string | undefined {
  return plain(first(first(root, 'header'), 'docNumber')) || undefined;
}

/** Shared case metadata without synthesizing a missing ECLI. */
export function decisionSummary(root: Element): z.infer<typeof decisionSummarySchema> {
  const aliases = desc(first(root, 'FRBRWork'), 'FRBRalias');
  const alias = (name: string) =>
    attr(
      aliases.find((a) => attr(a, 'name') === name),
      'value',
    );
  const uri = expressionUri(root);
  const page_url = finlexPageUrl(uri);
  const introduction = first(first(root, 'judgmentBody'), 'introduction');
  return {
    uri,
    ...(page_url && { page_url }),
    number: publishedDecisionNumber(root) || uri.split('/').slice(-3, -1).join('/'),
    ecli: alias('ecli'),
    date: issueDate(root),
    diary_number: alias('diaryNumber'),
    keywords: keywords(root),
    first_paragraph: plain(first(introduction, 'p')) || undefined,
  };
}

export const proposalSummarySchema = z.object({
  uri: z.string().describe('Canonical expression URI.'),
  page_url: z
    .string()
    .optional()
    .describe('Human-readable Finlex web page URL for this government proposal.'),
  number: z.string().describe('Government proposal identifier in HE number/year form.'),
  title: z.string().optional().describe('Title in the selected language.'),
  date: z.string().optional().describe('Issue date recorded by Finlex.'),
  state: z.string().optional().describe('State as recorded by Finlex.'),
  ministry: z.string().optional().describe('Responsible administrative branch.'),
  affected_statutes: z
    .array(
      z
        .object({
          number: z.string().describe('Statute number as cited in the proposal.'),
          uri: z.string().describe('Finlex statute reference as published.'),
        })
        .describe('One affected statute.'),
    )
    .describe('Statutes linked by the proposal.'),
  text_availability: z
    .enum(['xml', 'pdf_only', 'unknown'])
    .describe('Availability of proposal text in this manifestation.'),
});

/** Proposal rows and detail views use the same manifestation and affected-statute evidence. */
export function proposalSummary(
  root: Element,
  options: { fromPage?: boolean } = {},
): z.infer<typeof proposalSummarySchema> {
  const uri = expressionUri(root);
  const page_url = finlexPageUrl(uri);
  const [year, number] = uri.split('/').slice(-3);
  const main = first(root, 'mainBody');
  const hasText = children(main).some((node) => node.localName !== 'componentRef' && plain(node));
  const pdfManifestation = attr(first(root, 'FRBRformat'), 'value')?.toLowerCase() === 'pdf';
  return {
    uri,
    ...(page_url && { page_url }),
    number: `HE ${number}/${year}`,
    title: documentTitle(root),
    date: issueDate(root),
    state: attr(first(root, 'state'), 'value'),
    ministry: referencedLabel(root, 'administrativeBranch'),
    affected_statutes: desc(first(root, 'affects'), 'ref').flatMap((ref) => {
      const href = attr(ref, 'href');
      return href ? [{ number: plain(ref), uri: href }] : [];
    }),
    text_availability: hasText
      ? 'xml'
      : !(options.fromPage && pdfManifestation) &&
          desc(main, 'componentRef').some((ref) => attr(ref, 'src') === 'main.pdf')
        ? 'pdf_only'
        : 'unknown',
  };
}
