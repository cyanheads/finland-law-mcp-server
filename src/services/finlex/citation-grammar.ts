/** Citation and provision selectors accepted by the Finlex tools. */

import { decisionSlugs, provisionGrammar, type StatuteCollection } from './vocabulary.js';

/** A section selector and optional structural scope. */
export type Address = { chapter?: string; section: string; subsection?: number; item?: number };

const numberYear = /^(\d+(?:-\d+)?)\/(?!0000)(\d{4})$/;
const courtNames = Object.keys(decisionSlugs).join('|');
const ecliPattern = new RegExp(String.raw`^ECLI:FI:(${courtNames}):(?!0000)(\d{4}):(\d+)$`, 'i');
const courtPattern = new RegExp(
  String.raw`^(${courtNames})(?:\s*:\s*|\s+)(?!0000)(\d{4})(?:\s*:\s*|\s+)(?:(I{1,3})(?:\s*-\s*|\s+))?(\d+)$`,
  'i',
);
/** Shared regex source for a positive chapter or section identifier with an optional suffix. */
export const provisionIdentifier = String.raw`[1-9]\d*(?:\s*[a-z])?`;

/** Canonicalize spacing and case without changing the identifier itself. */
export function normalizeIdentifier(input: string): string {
  return input.replace(/\s+/gu, '').toLowerCase();
}
const markers = (values: readonly string[]) =>
  values.map((value) => value.replace('.', String.raw`\.?`)).join('|');
const addressSuffix = String.raw`(?:\s+(?<subsection>[1-9]\d*)\s*(?:${markers(provisionGrammar.subsection)}))?(?:\s+(?<item>[1-9]\d*)\s*(?:${markers(provisionGrammar.item)}))?`;
const writtenAddress = new RegExp(
  String.raw`^(?:(?<chapter>${provisionIdentifier})\s+(?:${markers(provisionGrammar.chapter)})\s+)?(?<section>${provisionIdentifier})\s*§${addressSuffix}$`,
  'iu',
);
const compactAddress = new RegExp(
  String.raw`^(?:(?<chapter>${provisionIdentifier})\s*:\s*)?(?<section>${provisionIdentifier})$`,
  'iu',
);

/** Parse a statute number or HE's number and year, preserving suffixes when supplied. */
export function parseNumberYear(input: string): { year: string; number: string } | undefined {
  const match = numberYear.exec(input.trim());
  if (!match?.[1] || !match[2]) return;
  return { year: match[2], number: match[1] };
}

/** Parse an HE selector with an optional HE prefix. */
export function parseProposalCitation(input: string): { year: string; number: string } | undefined {
  const id = parseNumberYear(input.trim().replace(/^HE\s+/i, ''));
  if (!id || id.number.includes('-')) return;
  return id;
}

/** Parse numeric ECLIs and modern or legacy court precedent numbers. */
export function parseDecisionCitation(input: string):
  | {
      court: keyof typeof decisionSlugs;
      year: string;
      number: string;
      ecli?: string;
    }
  | undefined {
  const citation = input.trim().toUpperCase();
  const ecli = ecliPattern.exec(citation);
  if (ecli?.[2] && ecli[3]) {
    const court = ecli[1] === 'KKO' ? 'KKO' : 'KHO';
    return { court, year: ecli[2], number: ecli[3], ecli: citation };
  }
  const match = courtPattern.exec(citation);
  if (!match?.[2] || !match[4]) return;
  const court = match[1] === 'KKO' ? 'KKO' : 'KHO';
  const series = match[3];
  if (series && (court !== 'KKO' || Number(match[2]) >= 1980)) return;
  return { court, year: match[2], number: series ? `${series}-${match[4]}` : match[4] };
}

/** Parse a compact or written address and normalize section/chapter letter suffixes. */
export function parseAddress(input: string): Address | undefined {
  const text = input.trim();
  const groups = (writtenAddress.exec(text) ?? compactAddress.exec(text))?.groups;
  if (!groups?.section) return;
  const { chapter, section, subsection, item } = groups;
  if (
    (subsection && !Number.isSafeInteger(Number(subsection))) ||
    (item && !Number.isSafeInteger(Number(item)))
  )
    return;
  return {
    ...(chapter && { chapter: normalizeIdentifier(chapter) }),
    section: normalizeIdentifier(section),
    ...(subsection && { subsection: Number(subsection) }),
    ...(item && { item: Number(item) }),
  };
}

/** Separate a statute selector, collection prefix and optional provision address. */
export function parseStatuteCitation(input: string):
  | {
      statute: string;
      collection: StatuteCollection;
      address?: Address;
    }
  | undefined {
  const collection = /^SK\s+/i.test(input) ? 'as_enacted' : 'consolidated';
  const body = input.replace(/^(?:SK|L)\s+/i, '').trim();
  if (!body || parseAddress(body)) return;
  for (const match of body.matchAll(/\s+(?=[1-9])/g)) {
    const end = match.index;
    const suffix = body.slice(end).trim();
    if (!/[§:]/.test(suffix)) continue;
    const address = parseAddress(suffix);
    if (address) return { statute: body.slice(0, end).trimEnd(), collection, address };
  }
  if (/[§:/]/.test(body) && !parseNumberYear(body)) return;
  return { statute: body, collection };
}
