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
const proposalNumber = /^(?:(HE)\s+|(RP)\s+)?(\d+)\/(?!0000)(\d{4})(?:(\s+vp)|(\s+rd))?$/iu;
const yearFirst =
  /^(?!0000)(\d{4})(?:\s*[:-]\s*|\s+)(?:(?:([A-Z](?:\s*-\s*I{1,3})?|I{1,3})(?:\s*-\s*|\s+)))?(\d+)$/u;
const archiveIdentifier =
  /^(0?[1-9]|[12]\d|3[01])\.(0?[1-9]|1[0-2])\.(?!0000)(\d{4})\/([A-Z]?\d+)$/u;
const isoDatePattern = /^(?!0000)(\d{4})-(\d{2})-(\d{2})$/;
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
  String.raw`^(?:${chapterMarker})?(?<section>${provisionIdentifier})\s*§(?<genitive>:n)?${addressSuffix}$`,
  'iu',
);
const compactAddress = new RegExp(
  String.raw`^(?<chapter>${provisionIdentifier})\s*:\s*(?<section>${provisionIdentifier})(?:\s*§(?<genitive>:n)?)?${addressSuffix}$`,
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

/** Parse `Title (N/YYYY)` or `Title (N-S/YYYY)`, rejecting empty or malformed titles. */
export function parseParenthesizedStatute(
  input: string,
): { title: string; year: string; number: string } | undefined {
  const text = input.trim();
  if (!text.endsWith(')')) return;
  const open = text.lastIndexOf('(');
  if (open <= 0) return;
  const title = text.slice(0, open).trim();
  if (!title || title.includes('/') || !/\p{L}/u.test(title)) return;
  const id = parseNumberYear(text.slice(open + 1, -1));
  if (!id) return;
  return { title, ...id };
}

/** Detect a proposal citation before falling through to statute lookup. */
export function isProposalCitation(input: string): boolean {
  return proposalPrefix.test(input);
}

/** Parse bare number/year, HE (optional vp), or RP (optional rd). */
export function parseProposalCitation(input: string): { year: string; number: string } | undefined {
  const match = proposalNumber.exec(input.trim());
  if (!match?.[3] || !match[4]) return;
  const [, he, rp, number, year, vp, rd] = match;
  if ((vp && !he) || (rd && !rp)) return;
  return { year, number };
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

/** Parsed identity of a written decision citation or numeric ECLI. */
export type ParsedDecisionCitation = {
  court: DecisionCourt;
  type: DecisionType;
  year: string;
  number: string;
  ecli?: string;
  date?: string;
};

/** Validate a Gregorian calendar date and return its canonical `YYYY-MM-DD` form. */
function calendarDate(year: string, month: string, day: string): string | undefined {
  const y = Number(year);
  const m = Number(month);
  const d = Number(day);
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
  if (!days || d < 1 || d > days) return undefined;
  return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
}

/** Parse published decision numbers and numeric ECLIs into court-specific collection identities. */
export function parseDecisionCitation(input: string): ParsedDecisionCitation | undefined {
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
    if (archive?.[1] && archive[2] && archive[3] && archive[4]) {
      const date = calendarDate(archive[3], archive[2], archive[1]);
      return date
        ? { court, type: 'summary_archive', year: archive[3], number: archive[4], date }
        : undefined;
    }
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

/**
 * Compare a requested decision identity against the document's published `<header><docNumber>`
 * (falling back to `FRBRdate[@name="dateIssued"]` for archive dates when `<docNumber>` is absent).
 * Returns a caller-facing notice when the published citation or archive date differs.
 */
export function decisionCitationNotice(
  requested: {
    court: DecisionCourt;
    type: DecisionType;
    year: string;
    number: string;
    date?: string | undefined;
  },
  published: { docNumber?: string | undefined; date?: string | undefined },
): string | undefined {
  if (published.docNumber) {
    const parsed = parseDecisionCitation(published.docNumber);
    const sameType =
      parsed !== undefined &&
      (parsed.type === requested.type ||
        (requested.court === 'KHO' &&
          requested.type === 'other_decision' &&
          parsed.type === 'summary_archive'));
    const matches =
      sameType &&
      parsed.court === requested.court &&
      parsed.year === requested.year &&
      parsed.number === requested.number &&
      (!requested.date || !parsed.date || parsed.date === requested.date);
    return matches ? undefined : `Finlex publishes this expression as ${published.docNumber}.`;
  }
  if (requested.date && published.date) {
    const match = isoDatePattern.exec(published.date);
    const publishedDate =
      match?.[1] && match[2] && match[3] ? calendarDate(match[1], match[2], match[3]) : undefined;
    if (publishedDate && publishedDate !== requested.date) {
      return `Finlex records this expression with issue date ${publishedDate}.`;
    }
  }
  return undefined;
}

/** Parse a compact or written address and normalize section/chapter letter suffixes. */
export function parseAddress(input: string): Address | undefined {
  const text = input.trim();
  const groups = (writtenAddress.exec(text) ?? compactAddress.exec(text) ?? bareAddress.exec(text))
    ?.groups;
  if (!groups?.section) return;
  const { chapter, section, genitive, subsection, item } = groups;
  if (genitive && !subsection && !item) return;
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

function hasStatuteId(statute: string): boolean {
  return Boolean(parseNumberYear(statute) ?? parseParenthesizedStatute(statute));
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
    if (!body.includes('/') || hasStatuteId(body)) return { statute: body, collection };
    return;
  }
  for (const match of body.matchAll(/\s+(?=[1-9])/g)) {
    const end = match.index;
    const statute = body.slice(0, end).trimEnd();
    if (
      /[§:]|,\s*$|\d\s+(?:ja|och)$/iu.test(statute) ||
      (statute.includes('/') && !hasStatuteId(statute))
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
