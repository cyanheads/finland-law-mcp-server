/**
 * @fileoverview Citation and provision selectors accepted by the Finlex tools.
 * @module services/finlex/citation-grammar
 */

import {
  type DecisionCourt,
  type DecisionType,
  decisionCourts,
  decisionType,
  knownShortNameTitles,
  knownStatuteNumber,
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

/** Parsed statute citation with optional provision addresses and skipped amending acts. */
export type ParsedStatuteCitation = {
  statute: string;
  collection: StatuteCollection;
  provisions?: Address[];
  amendingActs?: string[];
};

const numberYear = /^(\d+(?:-\d+)?)\/(?!0000)(\d{4})$/;
const datedStatuteNumber =
  /^(0?[1-9]|[12]\d|3[01])\.(0?[1-9]|1[0-2])\.(?!0000)(\d{4})\/(\d+(?:-\d+)?)$/u;
const ecliPattern = /^ECLI:FI:(KKO|KHO):(?!0000)(\d{4}):(\d+)$/;
const courtPrefix = new RegExp(
  String.raw`^(${[...decisionCourts, ...swedishDecisionPrefixes.keys()].join('|')})(?:\s*:\s*|\s+|$)(.*)$`,
  'i',
);
const embeddedDecisionRef = new RegExp(
  String.raw`(?:^|\s)(?:${[...decisionCourts, ...swedishDecisionPrefixes.keys()].join('|')})(?:\s*:\s*|\s+)(?:\d{4}\s*[:-]\s*\d|\d{1,2}\.\d{1,2}\.\d{4}\/|[A-Z]?\d+\/)|\bECLI:`,
  'iu',
);
const proposalPrefix = /^(?:HE|RP)(?=\s|$)/iu;
const proposalNumber = /^(?:(HE)\s+|(RP)\s+)?(\d+)\/(?!0000)(\d{4})(?:(\s+vp)|(\s+rd))?$/iu;
const yearFirst =
  /^(?!0000)(\d{4})(?:\s*[:-]\s*|\s+)(?:(?:([A-Z](?:\s*-\s*I{1,3})?|I{1,3})(?:\s*-\s*|\s+)))?(\d+)$/u;
const archiveIdentifier =
  /^(0?[1-9]|[12]\d|3[01])\.(0?[1-9]|1[0-2])\.(?!0000)(\d{4})\/([A-Z]?\d+)$/u;
const isoDatePattern = /^(?!0000)(\d{4})-(\d{2})-(\d{2})$/;
const marketCourtNumber = /^([A-Z]?\d+)\/(?:(?!0000)(\d{4})|(\d{2}))$/u;
const actWords = new Set(['laki', 'l', 'asetus', 'lag', 'förordning']);
const euNumberTokens = new Set(['nr', 'nr.', 'n:o', 'no', 'no.', 'nro', 'nro.']);
const euOrgCodes = new Set(['eu', 'ey', 'ety', 'eg', 'eeg', 'euratom']);
const treatyOrEuSingleWords = new Set([
  'sops',
  'fördrs',
  'direktiivi',
  'direktiv',
  ...euOrgCodes,
  'eu-asetus',
  'ey-asetus',
  'ety-asetus',
  'eu-direktiivi',
  'ey-direktiivi',
  'ety-direktiivi',
  'eu-förordning',
  'eg-förordning',
  'eeg-förordning',
  'eu-direktiv',
  'eg-direktiv',
  'eeg-direktiv',
]);
const treatyOrEuTwoWordPrefix = new Map<string, ReadonlySet<string>>([
  ['asetus', new Set(['neuvoston', 'komission'])],
  ['asetuksen', new Set(['neuvoston', 'komission'])],
  ['täytäntöönpanoasetus', new Set(['neuvoston', 'komission'])],
  ['förordning', new Set(['rådets', 'kommissionens'])],
  ['förordningens', new Set(['rådets', 'kommissionens'])],
  ['genomförandeförordning', new Set(['rådets', 'kommissionens'])],
  ['puitepäätös', new Set(['neuvoston'])],
  ['rambeslut', new Set(['rådets'])],
]);
const treatyOrEuThreeWordPrefix = new Map<string, readonly [string, string]>([
  ['asetus', ['komission', 'delegoitu']],
  ['asetuksen', ['komission', 'delegoidun']],
  ['förordning', ['kommissionens', 'delegerade']],
  ['förordningens', ['kommissionens', 'delegerade']],
]);
const treatyOrEuStart =
  /^(?:sops|fördrs|direktiivi|direktiv|(?:neuvoston|komission)\s+(?:asetus|asetuksen|täytäntöönpanoasetus|puitepäätös)|komission\s+delegoitu\s+asetus|komission\s+delegoidun\s+asetuksen|(?:rådets|kommissionens)\s+(?:förordning|förordningens|genomförandeförordning|rambeslut)|kommissionens\s+delegerade\s+förordning(?:ens)?|(?:eu|ey|ety|eg|eeg|euratom)-(?:asetus|direktiivi|förordning|direktiv)|(?:eu|ey|ety|eg|eeg|euratom)(?=\s|$|[)/]))(?=\s|$|[.,:)/])/iu;
/** First year of the Market Court collection, which bounds its two-digit published years. */
const marketCourtStartYear = 1979;
/** Shared regex source for a positive chapter or section identifier with an optional suffix. */
export const provisionIdentifier = String.raw`[1-9]\d*(?:\s*[a-z])?`;

/** Canonicalize spacing and case without changing the identifier itself. */
export function normalizeIdentifier(input: string): string {
  return input.replace(/\s+/gu, '').toLowerCase();
}
const markers = (values: readonly string[]) =>
  [...values]
    .sort((a, b) => b.length - a.length)
    .map((value) => value.replaceAll('.', String.raw`\.?`))
    .join('|');
const chapterMarkers = markers(provisionGrammar.chapter);
const subsectionMarkers = markers(provisionGrammar.subsection);
const itemMarkers = markers(provisionGrammar.item);
const addressSuffix = String.raw`(?:\s+(?<subsection>[1-9]\d*)\s*(?:${subsectionMarkers}))?(?:\s+(?<item>[1-9]\d*)\s*(?:${itemMarkers}))?`;
const chapterMarker = String.raw`(?<chapter>${provisionIdentifier})\s+(?:${chapterMarkers})(?:\s+|$)`;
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
const provisionListStart = new RegExp(
  String.raw`^[1-9]\d*(?:\s*[a-z])?(?:\s*(?:§|:|,)|\s+(?:${chapterMarkers}|ja|och|sekä|samt)(?=\s|$))`,
  'iu',
);
const stickyChapter = new RegExp(
  String.raw`(?<chapter>${provisionIdentifier})\s+(?:${chapterMarkers})(?=\s|$)`,
  'iuy',
);
const stickyCompact = new RegExp(
  String.raw`(?<chapter>${provisionIdentifier})\s*:\s*(?<section>${provisionIdentifier})(?:\s*§(?<genitive>:n)?)?(?=\s|\(|$)`,
  'iuy',
);
const stickyWrittenSection = new RegExp(
  String.raw`(?<section>${provisionIdentifier})\s*§(?<genitive>:n)?(?=\s|\(|$)`,
  'iuy',
);
const stickySubsection = new RegExp(
  String.raw`(?<subsection>[1-9]\d*)\s*(?:${subsectionMarkers})(?=\s|\(|$)`,
  'iuy',
);
const stickyItem = new RegExp(String.raw`(?<item>[1-9]\d*)\s*(?:${itemMarkers})(?=\s|\(|$)`, 'iuy');
const stickyBare = new RegExp(`(?<section>${provisionIdentifier})$`, 'iuy');
const stickyPendingInt = /(?<pending>[1-9]\d*)$/uy;

/** True when a word is one of the five Finnish/Swedish generic act words allowed before a bare number. */
export function isActWord(input: string): boolean {
  return actWords.has(input.trim().toLowerCase());
}

function isTrailingEuOrgGroup(text: string): boolean {
  if (!text.endsWith(')')) return false;
  const open = text.lastIndexOf('(');
  if (open < 0) return false;
  if (open > 0 && !isSpaceCode(text.charCodeAt(open - 1))) return false;
  const inner = text.slice(open + 1, -1).trim();
  if (!inner || inner.length > 32) return false;
  const codes = inner.split(/[\s,/]+/u).filter(Boolean);
  return codes.length > 0 && codes.every((code) => euOrgCodes.has(code.toLowerCase()));
}

/** True when a prefix or parenthetical names a treaty (SopS/FördrS) or EU instrument. */
export function isTreatyOrEuPrefix(input: string): boolean {
  const trimmed = input.trim();
  if (!trimmed) return false;
  if (treatyOrEuStart.test(trimmed)) return true;

  // Strip one optional trailing instrument number token (`nr`, `n:o`, `no.`, `nro`) before inspecting the tail.
  let head = trimmed;
  let split = lastTokenSplit(head);
  if (split && euNumberTokens.has(split[1].toLowerCase())) {
    head = split[0];
    split = lastTokenSplit(head);
  }

  if (isTrailingEuOrgGroup(head)) return true;

  const rawLast = split ? split[1] : head;
  const strippedLast = rawLast.replace(/^\(/u, '').replace(/\)$/u, '').toLowerCase();
  if (treatyOrEuSingleWords.has(strippedLast)) return true;
  if (split) {
    const prevSplit = lastTokenSplit(split[0]);
    const prevWord = (prevSplit ? prevSplit[1] : split[0]).replace(/^\(/u, '').toLowerCase();
    const allowedFirst = treatyOrEuTwoWordPrefix.get(strippedLast);
    if (allowedFirst?.has(prevWord)) return true;
    const expectedThree = treatyOrEuThreeWordPrefix.get(strippedLast);
    if (expectedThree && prevSplit && prevWord === expectedThree[1]) {
      const prevPrevSplit = lastTokenSplit(prevSplit[0]);
      const prevPrevWord = (prevPrevSplit ? prevPrevSplit[1] : prevSplit[0])
        .replace(/^\(/u, '')
        .toLowerCase();
      if (prevPrevWord === expectedThree[0]) return true;
    }
  }
  return false;
}

/** True when text contains an unlinked court decision citation or ECLI. */
export function containsDecisionReference(input: string): boolean {
  return embeddedDecisionRef.test(input);
}

function isSpaceCode(code: number): boolean {
  return (
    code === 32 ||
    (code >= 9 && code <= 13) ||
    code === 160 ||
    (code > 160 && /\s/u.test(String.fromCharCode(code)))
  );
}

/** Split a trimmed string at its final whitespace run in linear time without regex backtracking. */
function lastTokenSplit(text: string): [string, string] | undefined {
  let end = text.length;
  while (end > 0 && !isSpaceCode(text.charCodeAt(end - 1))) end--;
  if (end <= 0) return undefined;
  const token = text.slice(end);
  let headEnd = end;
  while (headEnd > 0 && isSpaceCode(text.charCodeAt(headEnd - 1))) headEnd--;
  if (headEnd <= 0) return undefined;
  return [text.slice(0, headEnd), token];
}

/** Split a provision list on `,` or whitespace-bounded `ja`/`och`/`sekä`/`samt` in one linear pass. */
function splitProvisionList(input: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let i = 0;
  const len = input.length;
  while (i < len) {
    const code = input.charCodeAt(i);
    if (code === 44) {
      parts.push(input.slice(start, i));
      i++;
      start = i;
      continue;
    }
    if (isSpaceCode(code)) {
      const wsStart = i;
      while (i < len && isSpaceCode(input.charCodeAt(i))) i++;
      const wordStart = i;
      while (i < len && !isSpaceCode(input.charCodeAt(i)) && input.charCodeAt(i) !== 44) i++;
      const wordLen = i - wordStart;
      if (
        i < len &&
        isSpaceCode(input.charCodeAt(i)) &&
        (wordLen === 2 || wordLen === 3 || wordLen === 4)
      ) {
        const word = input.slice(wordStart, i).toLowerCase();
        if (word === 'ja' || word === 'och' || word === 'sekä' || word === 'samt') {
          parts.push(input.slice(start, wsStart));
          while (i < len && isSpaceCode(input.charCodeAt(i))) i++;
          start = i;
          continue;
        }
      }
      continue;
    }
    i++;
  }
  parts.push(input.slice(start));
  return parts;
}

/** Find the first entry of a provision list without scanning past the first separator. */
function firstProvisionListEntry(input: string): string {
  const len = input.length;
  let i = 0;
  while (i < len) {
    const code = input.charCodeAt(i);
    if (code === 44) return input.slice(0, i).trim();
    if (isSpaceCode(code)) {
      const wsStart = i;
      while (i < len && isSpaceCode(input.charCodeAt(i))) i++;
      const wordStart = i;
      while (i < len && !isSpaceCode(input.charCodeAt(i)) && input.charCodeAt(i) !== 44) i++;
      const wordLen = i - wordStart;
      if (
        i < len &&
        isSpaceCode(input.charCodeAt(i)) &&
        (wordLen === 2 || wordLen === 3 || wordLen === 4)
      ) {
        const word = input.slice(wordStart, i).toLowerCase();
        if (word === 'ja' || word === 'och' || word === 'sekä' || word === 'samt') {
          return input.slice(0, wsStart).trim();
        }
      }
      continue;
    }
    i++;
  }
  return input.trim();
}

function isPurePositiveDigits(text: string): boolean {
  if (!text) return false;
  const first = text.charCodeAt(0);
  if (first < 49 || first > 57) return false;
  for (let i = 1; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 48 || c > 57) return false;
  }
  return true;
}

/** Parse a strict `N/YYYY` or `N-S/YYYY` number and year, preserving suffixes when supplied. */
export function parseNumberYear(input: string): { year: string; number: string } | undefined {
  const match = numberYear.exec(input.trim());
  if (!match?.[1] || !match[2]) return;
  return { year: match[2], number: match[1] };
}

/** Parse a dated statute number `D.M.YYYY/N` or `D.M.YYYY/N-S` with Gregorian date validation. */
export function parseDatedStatuteNumber(
  input: string,
): { year: string; number: string; date: string } | undefined {
  const match = datedStatuteNumber.exec(input.trim());
  if (!match?.[1] || !match[2] || !match[3] || !match[4]) return;
  const date = calendarDate(match[3], match[2], match[1]);
  if (!date) return;
  return { year: match[3], number: match[4], date };
}

/** Parse a statute number in either `N/YYYY` (`N-S/YYYY`) or dated `D.M.YYYY/N` (`D.M.YYYY/N-S`) form. */
export function parseStatuteNumber(
  input: string,
): { year: string; number: string; date?: string } | undefined {
  return parseNumberYear(input) ?? parseDatedStatuteNumber(input);
}

/**
 * Parse `Title (N/YYYY)`, `Title (N-S/YYYY)`, `Title (D.M.YYYY/N)`, `Title (SK/SSK ...)`, or
 * `Title (name, ...)`, rejecting empty/malformed titles and treaty/EU prefixes.
 */
export function parseParenthesizedStatute(
  input: string,
): { title: string; year: string; number: string; date?: string } | undefined {
  const text = input.trim();
  if (!text.endsWith(')')) return;
  const open = text.lastIndexOf('(');
  if (open <= 0) return;
  const title = text.slice(0, open).trim();
  if (!title || title.includes('/') || !/\p{L}/u.test(title) || isTreatyOrEuPrefix(title)) return;
  const inner = text.slice(open + 1, -1).trim();
  if (!inner || inner.includes('(') || inner.includes(')') || isTreatyOrEuPrefix(inner)) return;
  let numberPart = inner;
  const comma = inner.lastIndexOf(',');
  if (comma >= 0) {
    const alias = inner.slice(0, comma).trim();
    if (!alias || alias.includes('/') || !/\p{L}/u.test(alias) || isTreatyOrEuPrefix(alias)) return;
    numberPart = inner.slice(comma + 1).trim();
  }
  if (isTreatyOrEuPrefix(numberPart)) return;
  const stripped = numberPart.replace(/^(?:SK|SSK)\s+/i, '').trim();
  const id = parseStatuteNumber(stripped);
  if (!id) return;
  return { title, ...id };
}

/**
 * Parse an unparenthesized `Title N/YYYY` or `Title D.M.YYYY/N` statute selector, rejecting
 * decision/proposal prefixes, treaty/EU prefixes, and malformed titles.
 */
export function parsePrefixedStatute(
  input: string,
): { title: string; year: string; number: string; date?: string } | undefined {
  const text = input.trim();
  if (!text || isDecisionCitation(text) || isProposalCitation(text)) return;
  const split = lastTokenSplit(text);
  if (!split) return;
  const [title, token] = split;
  if (
    !title ||
    title.includes('/') ||
    !/\p{L}/u.test(title) ||
    isTreatyOrEuPrefix(title) ||
    /^(?:SK|SSK)$/i.test(title)
  ) {
    return;
  }
  const id = parseStatuteNumber(token);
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

type ParsedEntry =
  | {
      kind: 'section';
      chapter?: string | undefined;
      compactChapter?: string | undefined;
      section: string;
      subsection?: number | undefined;
      item?: number | undefined;
      pending?: number | undefined;
      pendingKind?: 'subsection_or_item' | 'item' | undefined;
      acts: string[];
    }
  | {
      kind: 'subsection';
      subsection: number;
      item?: number | undefined;
      pending?: number | undefined;
      acts: string[];
    }
  | {
      kind: 'item';
      item: number;
      acts: string[];
    }
  | {
      kind: 'bare';
      chapter?: string | undefined;
      section: string;
      integer?: number | undefined;
      acts: string[];
    };

function safePositiveInt(digits: string): number | undefined {
  const value = Number(digits);
  return Number.isSafeInteger(value) && value >= 1 ? value : undefined;
}

function execSticky(pattern: RegExp, text: string, pos: number): RegExpExecArray | null {
  pattern.lastIndex = pos;
  return pattern.exec(text);
}

/** Single-pass linear parser for one entry in a provision list. */
function parseProvisionEntry(text: string): ParsedEntry | undefined {
  if (!text) return undefined;
  if (isPurePositiveDigits(text)) {
    const integer = safePositiveInt(text);
    return integer !== undefined ? { kind: 'bare', section: text, integer, acts: [] } : undefined;
  }
  let pos = 0;
  const acts: string[] = [];

  const skipSpaces = () => {
    while (pos < text.length && isSpaceCode(text.charCodeAt(pos))) pos++;
  };

  const tryAmendingAct = (): boolean => {
    skipSpaces();
    if (text[pos] !== '(') return false;
    const close = text.indexOf(')', pos + 1);
    if (close < 0) return false;
    const inner = text.slice(pos + 1, close).trim();
    if (!inner || inner.includes('(') || !parseStatuteNumber(inner)) return false;
    acts.push(inner);
    pos = close + 1;
    return true;
  };

  const finishSectionEntry = (state: {
    chapter?: string | undefined;
    compactChapter?: string | undefined;
    section: string;
    hasGenitive: boolean;
  }): ParsedEntry | undefined => {
    skipSpaces();
    let subsection: number | undefined;
    let item: number | undefined;
    let pending: number | undefined;
    let pendingKind: 'subsection_or_item' | 'item' | undefined;

    if (pos < text.length) {
      const subMatch = execSticky(stickySubsection, text, pos);
      if (subMatch?.groups?.subsection) {
        subsection = safePositiveInt(subMatch.groups.subsection);
        if (subsection === undefined) return undefined;
        pos += subMatch[0].length;
        tryAmendingAct();
        skipSpaces();
      }
    }
    if (pos < text.length) {
      const itemMatch = execSticky(stickyItem, text, pos);
      if (itemMatch?.groups?.item) {
        item = safePositiveInt(itemMatch.groups.item);
        if (item === undefined) return undefined;
        pos += itemMatch[0].length;
        tryAmendingAct();
        skipSpaces();
      } else {
        const pendingMatch = execSticky(stickyPendingInt, text, pos);
        if (pendingMatch?.groups?.pending) {
          pending = safePositiveInt(pendingMatch.groups.pending);
          if (pending === undefined) return undefined;
          pendingKind = subsection !== undefined ? 'item' : 'subsection_or_item';
          pos = text.length;
        }
      }
    }

    if (pos !== text.length) return undefined;
    if (
      state.hasGenitive &&
      subsection === undefined &&
      item === undefined &&
      pending === undefined
    ) {
      return undefined;
    }
    return {
      kind: 'section',
      chapter: state.chapter,
      compactChapter: state.compactChapter,
      section: state.section,
      subsection,
      item,
      pending,
      pendingKind,
      acts,
    };
  };

  let chapter: string | undefined;
  const chapMatch = execSticky(stickyChapter, text, pos);
  if (chapMatch?.groups?.chapter) {
    chapter = normalizeIdentifier(chapMatch.groups.chapter);
    pos += chapMatch[0].length;
    tryAmendingAct();
    skipSpaces();
  }

  // Branch A: compact `chapter:section [§[:n]]` (only without a preceding chapter prefix).
  const compactMatch = chapter ? null : execSticky(stickyCompact, text, pos);
  if (compactMatch?.groups?.chapter && compactMatch.groups.section) {
    const compactChapter = normalizeIdentifier(compactMatch.groups.chapter);
    const section = normalizeIdentifier(compactMatch.groups.section);
    const hasGenitive = Boolean(compactMatch.groups.genitive);
    pos += compactMatch[0].length;
    tryAmendingAct();
    return finishSectionEntry({
      chapter: undefined,
      compactChapter,
      section,
      hasGenitive,
    });
  }

  // Branch B: written `[chapter] section §[:n]`.
  const secMatch = execSticky(stickyWrittenSection, text, pos);
  if (secMatch?.groups?.section) {
    const section = normalizeIdentifier(secMatch.groups.section);
    const hasGenitive = Boolean(secMatch.groups.genitive);
    pos += secMatch[0].length;
    tryAmendingAct();
    return finishSectionEntry({
      chapter,
      compactChapter: undefined,
      section,
      hasGenitive,
    });
  }

  // Branch C: subsection-starting continuation (`2 momentti`, `2 momentti 3 kohta`, `2 momentti 1`).
  if (!chapter) {
    const subMatch = execSticky(stickySubsection, text, pos);
    if (subMatch?.groups?.subsection) {
      const subsection = safePositiveInt(subMatch.groups.subsection);
      if (subsection === undefined) return undefined;
      pos += subMatch[0].length;
      tryAmendingAct();
      skipSpaces();
      if (pos === text.length) return { kind: 'subsection', subsection, acts };
      const itemMatch = execSticky(stickyItem, text, pos);
      if (itemMatch?.groups?.item) {
        const item = safePositiveInt(itemMatch.groups.item);
        if (item === undefined) return undefined;
        pos += itemMatch[0].length;
        tryAmendingAct();
        skipSpaces();
        return pos === text.length ? { kind: 'subsection', subsection, item, acts } : undefined;
      }
      const pendingMatch = execSticky(stickyPendingInt, text, pos);
      if (pendingMatch?.groups?.pending) {
        const pending = safePositiveInt(pendingMatch.groups.pending);
        if (pending === undefined) return undefined;
        return { kind: 'subsection', subsection, pending, acts };
      }
      return undefined;
    }

    // Branch D: item-starting continuation (`2 kohta`, `2 punkten`).
    const itemMatch = execSticky(stickyItem, text, pos);
    if (itemMatch?.groups?.item) {
      const item = safePositiveInt(itemMatch.groups.item);
      if (item === undefined) return undefined;
      pos += itemMatch[0].length;
      tryAmendingAct();
      skipSpaces();
      return pos === text.length ? { kind: 'item', item, acts } : undefined;
    }
  }

  // Branch E: bare section or bare positive integer (`1`, `21 luvun 1`, `4 a`).
  const bareMatch = execSticky(stickyBare, text, pos);
  if (bareMatch?.groups?.section) {
    const raw = bareMatch.groups.section;
    const section = normalizeIdentifier(raw);
    const integer = !chapter && /^[1-9]\d*$/u.test(raw) ? safePositiveInt(raw) : undefined;
    return { kind: 'bare', chapter, section, integer, acts };
  }
  return undefined;
}

/**
 * Parse a complete ordered list of written or compact addresses along with any skipped
 * parenthesized amending-act numbers after sections or structural markers.
 */
export function parseProvisionListDetailed(
  input: string,
): { provisions: Address[]; amendingActs: string[] } | undefined {
  const entries = splitProvisionList(input);
  const provisions: Address[] = [];
  const amendingActs: string[] = [];
  const seenActs = new Set<string>();
  let carryChapter: string | undefined;
  let currentSection: { chapter?: string | undefined; section: string } | undefined;
  let currentSubsection: number | undefined;
  type PendingState =
    | { kind: 'section'; chapter?: string | undefined; items: string[] }
    | {
        kind: 'subsection_or_item';
        base: { chapter?: string | undefined; section: string };
        items: number[];
      }
    | {
        kind: 'item';
        base: { chapter?: string | undefined; section: string; subsection: number };
        items: number[];
      }
    | {
        kind: 'any_bare';
        chapter?: string | undefined;
        sectionBase: { chapter?: string | undefined; section: string };
        subsectionBase?: number | undefined;
        allowSubsection: boolean;
        allowItem: boolean;
        items: number[];
      };
  let pending: PendingState | undefined;
  let lastHadSubsection = false;
  let lastHadItem = false;

  const recordActs = (acts: readonly string[]) => {
    for (const act of acts) {
      if (!seenActs.has(act)) {
        seenActs.add(act);
        amendingActs.push(act);
      }
    }
  };

  for (const rawEntry of entries) {
    const parsed = parseProvisionEntry(rawEntry.trim());
    if (!parsed) return undefined;
    recordActs(parsed.acts);

    if (parsed.kind === 'bare') {
      if (parsed.chapter) {
        if (pending) return undefined;
        carryChapter = parsed.chapter;
        currentSection = undefined;
        currentSubsection = undefined;
        lastHadSubsection = false;
        lastHadItem = false;
        pending = { kind: 'section', chapter: carryChapter, items: [parsed.section] };
        continue;
      }
      if (pending) {
        if (pending.kind === 'section') {
          pending.items.push(parsed.section);
        } else {
          if (parsed.integer === undefined) return undefined;
          pending.items.push(parsed.integer);
        }
        continue;
      }
      if (parsed.integer !== undefined && currentSection && (lastHadSubsection || lastHadItem)) {
        pending = {
          kind: 'any_bare',
          chapter: carryChapter,
          sectionBase: currentSection,
          subsectionBase: currentSubsection,
          allowSubsection: lastHadSubsection || currentSubsection !== undefined,
          allowItem: lastHadItem,
          items: [parsed.integer],
        };
      } else {
        pending = { kind: 'section', chapter: carryChapter, items: [parsed.section] };
      }
      continue;
    }

    if (parsed.kind === 'section') {
      if (pending) {
        if (pending.kind !== 'section' && pending.kind !== 'any_bare') return undefined;
        if (
          parsed.chapter ||
          parsed.compactChapter ||
          parsed.subsection !== undefined ||
          parsed.item !== undefined ||
          parsed.pending !== undefined
        ) {
          return undefined;
        }
        for (const sec of pending.items) {
          provisions.push(
            pending.chapter
              ? { chapter: pending.chapter, section: String(sec) }
              : { section: String(sec) },
          );
        }
        pending = undefined;
      }

      if (parsed.chapter) carryChapter = parsed.chapter;
      else if (parsed.compactChapter) carryChapter = undefined;
      const effectiveChapter = parsed.compactChapter ?? carryChapter;
      currentSection = {
        ...(effectiveChapter && { chapter: effectiveChapter }),
        section: parsed.section,
      };
      currentSubsection = parsed.subsection;

      if (parsed.pending !== undefined) {
        if (parsed.pendingKind === 'item' && parsed.subsection !== undefined) {
          pending = {
            kind: 'item',
            base: { ...currentSection, subsection: parsed.subsection },
            items: [parsed.pending],
          };
        } else {
          pending = {
            kind: 'subsection_or_item',
            base: currentSection,
            items: [parsed.pending],
          };
        }
        lastHadSubsection = false;
        lastHadItem = false;
      } else {
        provisions.push({
          ...currentSection,
          ...(parsed.subsection !== undefined && { subsection: parsed.subsection }),
          ...(parsed.item !== undefined && { item: parsed.item }),
        });
        lastHadSubsection = parsed.subsection !== undefined;
        lastHadItem = parsed.item !== undefined;
      }
      continue;
    }

    if (parsed.kind === 'subsection') {
      if (!currentSection) return undefined;
      if (pending) {
        if (pending.kind === 'subsection_or_item') {
          for (const sub of pending.items) {
            provisions.push({ ...pending.base, subsection: sub });
          }
          pending = undefined;
        } else if (pending.kind === 'any_bare' && pending.allowSubsection) {
          for (const sub of pending.items) {
            provisions.push({ ...pending.sectionBase, subsection: sub });
          }
          pending = undefined;
        } else {
          return undefined;
        }
      }
      currentSubsection = parsed.subsection;
      if (parsed.pending !== undefined) {
        pending = {
          kind: 'item',
          base: { ...currentSection, subsection: parsed.subsection },
          items: [parsed.pending],
        };
        lastHadSubsection = false;
        lastHadItem = false;
      } else {
        provisions.push({
          ...currentSection,
          subsection: parsed.subsection,
          ...(parsed.item !== undefined && { item: parsed.item }),
        });
        lastHadSubsection = true;
        lastHadItem = parsed.item !== undefined;
      }
      continue;
    }

    // parsed.kind === 'item'
    if (!currentSection) return undefined;
    if (pending) {
      let base: Address;
      if (pending.kind === 'item') {
        base = pending.base;
        currentSubsection = pending.base.subsection;
      } else if (pending.kind === 'subsection_or_item') {
        base = pending.base;
        currentSubsection = undefined;
      } else if (pending.kind === 'any_bare' && pending.allowItem) {
        base = {
          ...pending.sectionBase,
          ...(pending.subsectionBase !== undefined && { subsection: pending.subsectionBase }),
        };
      } else {
        return undefined;
      }
      for (const itm of pending.items) provisions.push({ ...base, item: itm });
      provisions.push({ ...base, item: parsed.item });
      pending = undefined;
    } else {
      provisions.push({
        ...currentSection,
        ...(currentSubsection !== undefined && { subsection: currentSubsection }),
        item: parsed.item,
      });
    }
    lastHadSubsection = currentSubsection !== undefined;
    lastHadItem = true;
  }

  return pending || provisions.length === 0 ? undefined : { provisions, amendingActs };
}

/** Parse a complete ordered list of written or compact addresses without accepting fragments. */
export function parseProvisionList(input: string): Address[] | undefined {
  return parseProvisionListDetailed(input)?.provisions;
}

function hasStatuteId(statute: string): boolean {
  return Boolean(
    parseStatuteNumber(statute) ??
      parseParenthesizedStatute(statute) ??
      parsePrefixedStatute(statute),
  );
}

function isConsolidatedShortSelector(statute: string): boolean {
  return Boolean(
    hasStatuteId(statute) || knownStatuteNumber(statute) || knownShortNameTitles(statute),
  );
}

function restoreLeadingL(statute: string, hadLPrefix: boolean): string {
  if (!hadLPrefix) return statute;
  return isConsolidatedShortSelector(statute) ? statute : `L ${statute}`;
}

function endsWithListTail(body: string, end: number): boolean {
  let pos = end;
  while (pos > 0 && isSpaceCode(body.charCodeAt(pos - 1))) pos--;
  if (pos === 0) return false;
  const last = body.charCodeAt(pos - 1);
  if (last === 44) return true;
  // Conjunctions ja / och / sekä / samt preceded by whitespace and a digit.
  let wordStart = pos;
  while (wordStart > 0 && !isSpaceCode(body.charCodeAt(wordStart - 1))) wordStart--;
  const wordLen = pos - wordStart;
  if (wordStart === 0 || (wordLen !== 2 && wordLen !== 3 && wordLen !== 4)) return false;
  const word = body.slice(wordStart, pos).toLowerCase();
  if (word !== 'ja' && word !== 'och' && word !== 'sekä' && word !== 'samt') return false;
  let beforeWord = wordStart;
  while (beforeWord > 0 && isSpaceCode(body.charCodeAt(beforeWord - 1))) beforeWord--;
  if (beforeWord === 0) return false;
  const prevDigit = body.charCodeAt(beforeWord - 1);
  return prevDigit >= 48 && prevDigit <= 57;
}

/** Fast char-code pre-check before testing provisionListStart/chapterPrefix at `suffixStart`. */
function mayStartProvisionAt(body: string, suffixStart: number): boolean {
  let i = suffixStart;
  const len = body.length;
  while (i < len) {
    const c = body.charCodeAt(i);
    if (c < 48 || c > 57) break;
    i++;
  }
  let j = i;
  while (j < len && isSpaceCode(body.charCodeAt(j))) j++;
  if (j < len) {
    const next = body.charCodeAt(j);
    if (next === 167 || next === 58 || next === 44) return true;
    // Optional single ASCII letter suffix (`3 a §`, `3a §`, `3 a,`) followed by marker or separator.
    if ((next >= 97 && next <= 122) || (next >= 65 && next <= 90)) {
      let k = j + 1;
      if (
        k < len &&
        (isSpaceCode(body.charCodeAt(k)) ||
          body.charCodeAt(k) === 167 ||
          body.charCodeAt(k) === 58 ||
          body.charCodeAt(k) === 44)
      ) {
        while (k < len && isSpaceCode(body.charCodeAt(k))) k++;
        if (k < len) {
          const afterLetter = body.charCodeAt(k);
          if (afterLetter === 167 || afterLetter === 58 || afterLetter === 44) return true;
          const lower = afterLetter | 32;
          if (lower === 108 || lower === 107 || lower === 106 || lower === 111 || lower === 115) {
            return true;
          }
        }
        return false;
      }
      // Multi-letter word immediately after digits (luku/luvun/kap./ja/och/sekä/samt).
      const lower = next | 32;
      return lower === 108 || lower === 107 || lower === 106 || lower === 111 || lower === 115;
    }
  }
  return false;
}

/**
 * Separate a statute selector, collection prefix, and optional provision addresses, distinguishing
 * between malformed statute selectors and malformed provision addresses when parsing fails.
 */
export function parseStatuteCitationDetailed(
  input: string,
): { ok: true; citation: ParsedStatuteCitation } | { ok: false; reason: 'statute' | 'address' } {
  const trimmed = input.trim();
  const isSk = /^SK\s+/i.test(trimmed);
  const hadL = !isSk && /^L\s+/i.test(trimmed);
  const collection: StatuteCollection = isSk ? 'as_enacted' : 'consolidated';
  const body = isSk
    ? trimmed.replace(/^SK\s+/i, '').trim()
    : hadL
      ? trimmed.replace(/^L\s+/i, '').trim()
      : trimmed;
  if (!body || chapterPrefix.test(body) || parseAddress(body)) {
    return { ok: false, reason: 'statute' };
  }
  const firstSec = body.indexOf('§');
  const firstCol = body.indexOf(':');
  const firstMarker =
    firstSec >= 0 && firstCol >= 0 ? Math.min(firstSec, firstCol) : Math.max(firstSec, firstCol);
  if (firstMarker < 0) {
    if ((!body.includes('/') && !isTreatyOrEuPrefix(body)) || hasStatuteId(body)) {
      return { ok: true, citation: { statute: restoreLeadingL(body, hadL), collection } };
    }
    return { ok: false, reason: 'statute' };
  }
  const lastMarker = Math.max(body.lastIndexOf('§'), body.lastIndexOf(':'));
  const firstSlash = body.indexOf('/');
  let candidateStatuteEnd = -1;
  let sawInvalidStatuteId = false;
  let parenDepth = 0;
  const limit = Math.min(body.length, firstMarker);
  let i = 0;
  while (i < limit) {
    const ch = body.charCodeAt(i);
    if (ch === 40) {
      parenDepth++;
      i++;
      continue;
    }
    if (ch === 41) {
      if (parenDepth > 0) parenDepth--;
      i++;
      continue;
    }
    if (!isSpaceCode(ch)) {
      i++;
      continue;
    }
    const end = i;
    while (i < body.length && isSpaceCode(body.charCodeAt(i))) i++;
    const nextCode = i < body.length ? body.charCodeAt(i) : 0;
    if (parenDepth > 0 || nextCode < 49 || nextCode > 57) continue;
    const suffixStart = i;
    if (endsWithListTail(body, end)) break;
    const hasSlash = firstSlash >= 0 && firstSlash < end;
    if (hasSlash && !hasStatuteId(body.slice(0, end).trimEnd())) {
      sawInvalidStatuteId = true;
      break;
    }
    if (mayStartProvisionAt(body, suffixStart)) {
      const suffixHead = body.slice(suffixStart, suffixStart + 32);
      const startsList = provisionListStart.test(suffixHead);
      const startsChapter = chapterPrefix.test(suffixHead);
      if (startsList) {
        const statute = body.slice(0, end).trimEnd();
        const suffix = body.slice(suffixStart);
        const detailed = parseProvisionListDetailed(suffix);
        if (detailed) {
          if (isTreatyOrEuPrefix(statute)) return { ok: false, reason: 'statute' };
          return {
            ok: true,
            citation: {
              statute: restoreLeadingL(statute, hadL),
              collection,
              provisions: detailed.provisions,
              ...(detailed.amendingActs.length > 0 && { amendingActs: detailed.amendingActs }),
            },
          };
        }
        if (startsChapter) {
          return { ok: false, reason: isTreatyOrEuPrefix(statute) ? 'statute' : 'address' };
        }
        const first = firstProvisionListEntry(suffix);
        if (first && parseAddress(first)) {
          return { ok: false, reason: isTreatyOrEuPrefix(statute) ? 'statute' : 'address' };
        }
        candidateStatuteEnd = end;
        continue;
      }
      if (startsChapter) {
        const statute = body.slice(0, end).trimEnd();
        return { ok: false, reason: isTreatyOrEuPrefix(statute) ? 'statute' : 'address' };
      }
    }
    if (lastMarker >= suffixStart) {
      candidateStatuteEnd = end;
    }
  }
  if (candidateStatuteEnd > 0 && !sawInvalidStatuteId) {
    const statute = body.slice(0, candidateStatuteEnd).trimEnd();
    if (!isTreatyOrEuPrefix(statute)) return { ok: false, reason: 'address' };
  }
  return { ok: false, reason: 'statute' };
}

/** Separate a statute selector, collection prefix and optional provision addresses. */
export function parseStatuteCitation(input: string): ParsedStatuteCitation | undefined {
  const result = parseStatuteCitationDetailed(input);
  return result.ok ? result.citation : undefined;
}

/**
 * Extract the pre-address statute prefix from an unlinked headnote line containing `§` whose
 * provision list could not be parsed (such as a section range `1–3 §`), never crossing past `§`.
 */
export function extractPreAddressStatute(
  input: string,
): { statute: string; collection: StatuteCollection } | undefined {
  const trimmed = input.trim();
  const isSk = /^SK\s+/i.test(trimmed);
  const hadL = !isSk && /^L\s+/i.test(trimmed);
  const collection: StatuteCollection = isSk ? 'as_enacted' : 'consolidated';
  const body = isSk
    ? trimmed.replace(/^SK\s+/i, '').trim()
    : hadL
      ? trimmed.replace(/^L\s+/i, '').trim()
      : trimmed;
  const firstSec = body.indexOf('§');
  if (!body || firstSec < 0) return undefined;
  const firstCol = body.indexOf(':');
  const firstMarker = firstCol >= 0 ? Math.min(firstSec, firstCol) : firstSec;
  const firstSlash = body.indexOf('/');
  if (firstSlash < 0 || firstSlash >= firstMarker) return undefined;
  let candidate: string | undefined;
  for (const match of body.matchAll(/\s+(?=[1-9])/g)) {
    const end = match.index;
    if (firstMarker < end) break;
    if (firstSlash >= end) continue;
    const prefix = body.slice(0, end).trimEnd();
    if (parseParenthesizedStatute(prefix) || parseStatuteNumber(prefix)) {
      candidate = prefix;
    }
  }
  return candidate ? { statute: restoreLeadingL(candidate, hadL), collection } : undefined;
}
