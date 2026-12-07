/**
 * @fileoverview Citation and provision selectors accepted by the Finlex tools.
 * @module services/finlex/citation-grammar
 */

import {
  type DecisionCourt,
  type DecisionType,
  decisionCourts,
  decisionType,
  provisionGrammar,
  type StatuteCollection,
  swedishDecisionPrefixes,
} from './vocabulary.js';

/** A section selector and optional structural scope. */
export type Address = {
  chapter?: string | undefined;
  section: string;
  subsection?: number | undefined;
  item?: number | undefined;
};

const numberYear = /^(\d+(?:-\d+)?)\/(?!0000)(\d{4})$/;
const ecliPattern = /^ECLI:FI:(KKO|KHO):(?!0000)(\d{4}):(\d+)$/;
const courtPrefix = new RegExp(
  String.raw`^(${[...decisionCourts, ...swedishDecisionPrefixes.keys()].join('|')})(?:\s*:\s*|\s+|$)(.*)$`,
  'i',
);
const proposalPrefix = /^(?:HE|RP)(?=\s|$)/iu;
const yearFirst =
  /^(?!0000)(\d{4})(?:\s*[:-]\s*|\s+)(?:(?:([A-Z](?:\s*-\s*I{1,3})?|I{1,3})(?:\s*-\s*|\s+)))?(\d+)$/u;
const archiveIdentifier =
  /^(?:0?[1-9]|[12]\d|3[01])\.(?:0?[1-9]|1[0-2])\.(?!0000)(\d{4})\/([A-Z]?\d+)$/u;
const marketCourtNumber = /^([A-Z]?\d+)\/(?:(?!0000)(\d{4})|(\d{2}))$/u;
/** First year of the Market Court collection, which bounds its two-digit published years. */
const marketCourtStartYear = 1979;
/** Shared regex source for a positive chapter or section identifier with an optional suffix. */
export const provisionIdentifier = String.raw`[1-9]\d*(?:\s*[a-z])?`;

/** Canonicalize spacing and case without changing the identifier itself. */
export function normalizeIdentifier(input: string): string {
  return input.replace(/\s+/gu, '').toLowerCase();
}
const markers = (values: readonly string[]) =>
  values.map((value) => value.replace('.', String.raw`\.?`)).join('|');
const addressSuffix = String.raw`(?:\s+(?<subsection>[1-9]\d*)\s*(?:${markers(provisionGrammar.subsection)}))?(?:\s+(?<item>[1-9]\d*)\s*(?:${markers(provisionGrammar.item)}))?`;
const chapterMarker = String.raw`(?<chapter>${provisionIdentifier})\s+(?:${markers(provisionGrammar.chapter)})(?:\s+|$)`;
const chapterPrefix = new RegExp(`^${chapterMarker}`, 'iu');
const writtenAddress = new RegExp(
  String.raw`^(?:${chapterMarker})?(?<section>${provisionIdentifier})\s*§${addressSuffix}$`,
  'iu',
);
const compactAddress = new RegExp(
  String.raw`^(?<chapter>${provisionIdentifier})\s*:\s*(?<section>${provisionIdentifier})${addressSuffix}$`,
  'iu',
);
const bareAddress = new RegExp(`^(?<section>${provisionIdentifier})$`, 'iu');
const listSeparator = /\s*,\s*|\s+(?:ja|och)\s+/iu;

/** Parse a statute number or HE's number and year, preserving suffixes when supplied. */
export function parseNumberYear(input: string): { year: string; number: string } | undefined {
  const match = numberYear.exec(input.trim());
  if (!match?.[1] || !match[2]) return;
  return { year: match[2], number: match[1] };
}

/** Detect a proposal citation before falling through to statute lookup. */
export function isProposalCitation(input: string): boolean {
  return proposalPrefix.test(input);
}

/** Parse bare number/year, HE, or RP with its optional parliamentary suffix. */
export function parseProposalCitation(input: string): { year: string; number: string } | undefined {
  const text = input.trim();
  const prefix = proposalPrefix.exec(text)?.[0];
  const identifier = text.slice(prefix?.length ?? 0);
  const id = parseNumberYear(
    prefix?.toUpperCase() === 'RP' ? identifier.replace(/\s+rd$/iu, '') : identifier,
  );
  if (!id || id.number.includes('-')) return;
  return id;
}

/** Detect a decision citation before falling through to statute title search. */
export function isDecisionCitation(input: string): boolean {
  return /^ECLI(?=[:\s]|$)/iu.test(input) || courtPrefix.test(input);
}

/** Expand a two-digit Market Court year (`MAO:19/21`) to the one collection year ending in it. */
function marketCourtYear(digits: string): string | undefined {
  const current = new Date().getUTCFullYear();
  const years = [1900, 2000]
    .map((century) => century + Number(digits))
    .filter((year) => year >= marketCourtStartYear && year <= current);
  return years.length === 1 ? String(years[0]) : undefined;
}

/** Parse published decision numbers and numeric ECLIs into court-specific collection identities. */
export function parseDecisionCitation(input: string):
  | {
      court: DecisionCourt;
      type: DecisionType;
      year: string;
      number: string;
      ecli?: string;
    }
  | undefined {
  const citation = input.trim().toUpperCase();
  const ecli = ecliPattern.exec(citation);
  if (ecli?.[2] && ecli[3]) {
    const court = ecli[1] === 'KKO' ? 'KKO' : 'KHO';
    return { court, type: 'precedent', year: ecli[2], number: ecli[3], ecli: citation };
  }
  const prefix = courtPrefix.exec(citation);
  const [, code, identifier] = prefix ?? [];
  const court =
    code && (swedishDecisionPrefixes.get(code) ?? decisionCourts.find((value) => value === code));
  if (!court || !identifier) return;
  if (court === 'KHO') {
    const archive = archiveIdentifier.exec(identifier);
    if (archive?.[1] && archive[2])
      return { court, type: 'summary_archive', year: archive[1], number: archive[2] };
  }
  if (court === 'MAO') {
    const [, number, year, shortYear] = marketCourtNumber.exec(identifier) ?? [];
    const published = year ?? (shortYear && marketCourtYear(shortYear));
    if (number && published) return { court, type: 'decision', year: published, number };
  }
  if (court === 'KKO') {
    const id = parseNumberYear(identifier);
    if (id && !id.number.includes('-')) return { court, type: 'other_decision', ...id };
  }
  const match = yearFirst.exec(identifier);
  if (!match?.[1] || !match[3]) return;
  const [, year, series, number] = match;
  if (
    series &&
    (court === 'TT' ||
      court === 'MAO' ||
      (court === 'KKO' && (Number(year) >= 1987 || !/^I{1,3}$/u.test(series))))
  )
    return;
  return {
    court,
    type: decisionType(court),
    year,
    number: series ? `${series.replace(/\s+/gu, '')}-${number}` : number,
  };
}

/** Parse a compact or written address and normalize section/chapter letter suffixes. */
export function parseAddress(input: string): Address | undefined {
  const text = input.trim();
  const groups = (writtenAddress.exec(text) ?? compactAddress.exec(text) ?? bareAddress.exec(text))
    ?.groups;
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

/** Parse a complete ordered list of written or compact addresses without accepting fragments. */
export function parseProvisionList(input: string): Address[] | undefined {
  const entries = input.split(listSeparator);
  const provisions: Address[] = [];
  let chapter: string | undefined;
  let shorthand = false;
  for (const entry of entries) {
    const text = entry.trim();
    const prefix = chapterPrefix.exec(text);
    if (prefix?.groups?.chapter) {
      if (shorthand) return undefined;
      chapter = normalizeIdentifier(prefix.groups.chapter);
    }
    const address = parseAddress(text.slice(prefix?.[0].length ?? 0));
    if (!address) return undefined;
    if (/[§:]/u.test(text)) {
      if (shorthand && (address.chapter || address.subsection || address.item)) return undefined;
      shorthand = false;
    } else {
      shorthand = true;
    }
    if (address.chapter) {
      if (prefix) return undefined;
      chapter = undefined;
    }
    provisions.push(chapter ? { ...address, chapter } : address);
  }
  return shorthand ? undefined : provisions;
}

/** Separate a statute selector, collection prefix and optional provision addresses. */
export function parseStatuteCitation(input: string):
  | {
      statute: string;
      collection: StatuteCollection;
      provisions?: Address[];
    }
  | undefined {
  const collection = /^SK\s+/i.test(input) ? 'as_enacted' : 'consolidated';
  const body = input.replace(/^(?:SK|L)\s+/i, '').trim();
  if (!body || chapterPrefix.test(body) || parseAddress(body)) return;
  if (!/[§:]/u.test(body)) {
    if (!body.includes('/') || parseNumberYear(body)) return { statute: body, collection };
    return;
  }
  for (const match of body.matchAll(/\s+(?=[1-9])/g)) {
    const end = match.index;
    const statute = body.slice(0, end).trimEnd();
    if (
      /[§:]|,\s*$|\d\s+(?:ja|och)$/iu.test(statute) ||
      (statute.includes('/') && !parseNumberYear(statute))
    )
      break;
    const suffix = body.slice(end).trim();
    const provisions = parseProvisionList(suffix);
    if (provisions) return { statute, collection, provisions };
    if (chapterPrefix.test(suffix)) return;
    const [first] = suffix.split(listSeparator, 1);
    if (first && parseAddress(first)) return;
  }
  return undefined;
}
