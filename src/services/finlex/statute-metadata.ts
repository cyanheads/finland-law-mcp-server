/**
 * @fileoverview Finlex statute metadata, amendment evidence, and version catalogs.
 * @module services/finlex/statute-metadata
 */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import type { Element } from '@xmldom/xmldom';
import { normalizeIdentifier, provisionIdentifier } from './citation-grammar.js';
import { getDocument, listDocuments } from './client.js';
import { documentTitle, keywords } from './document-metadata.js';
import { pdfAvailability } from './request.js';
import { documentPath, finlexApiBase } from './routes.js';
import { sourceShapeError } from './source-shape-error.js';
import { type Language, statuteSlugs, translationSlug } from './vocabulary.js';
import { attr, children, desc, elementPath, expressionUri, first, markdown, plain } from './xml.js';

const helsinkiDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Helsinki' });

export function helsinkiToday(): string {
  return helsinkiDate.format(new Date());
}

export function statuteLabel(uri: string): string | undefined {
  return /@(\d{8})$/.exec(uri)?.[1];
}

export function actNumber(label: string): string {
  return `${Number(label.slice(4))}/${label.slice(0, 4)}`;
}

export function statuteWork(uri: string): string {
  return uri.slice(0, uri.lastIndexOf('/'));
}

export function originalReference(work: string, language: Language, number: string) {
  const uri = `${work.replace('/statute-consolidated/', '/statute/')}/${language}@`;
  return { statute: number, collection: 'as_enacted' as const, language, uri };
}

export async function statuteCatalog(work: string, signal: AbortSignal, translations = false) {
  const collection = translations ? translationSlug : statuteSlugs.consolidated;
  const prefix = `${work.replace(/\/act\/[^/]+\//u, `/act/${collection}/`)}/`;
  const [, year, number] = /\/(\d{4})\/([^/]+)$/.exec(work) ?? [];
  if (!year || !number) throw sourceShapeError('Finlex returned an invalid statute work URI.');
  const uris = new Set<string>();
  const limit = 10;
  let lastSeen: string | undefined;
  for (;;) {
    const page = await listDocuments(
      collection,
      {
        documentNumber: number,
        startYear: Number(year),
        endYear: Number(year),
        limit,
        lastSeen,
      },
      signal,
    );
    for (const row of page) {
      const path = documentPath(row.akn_uri);
      if (path?.startsWith(prefix)) uris.add(path);
    }
    if (page.length < limit) return [...uris];
    const next = page.at(-1)?.akn_uri;
    if (!next || next === lastSeen)
      throw sourceShapeError('Finlex statute pagination did not advance.');
    lastSeen = next;
  }
}

/** Finlex can mark title-only expressions on the act or its body. */
export function statuteHasText(doc: Element): boolean {
  const body = first(doc, 'body');
  return (
    body !== undefined &&
    ![doc, body].some(
      (node) =>
        attr(node, 'contentAbsent') === 'true' || attr(node, 'finlex:contentAbsent') === 'true',
    ) &&
    desc(body, 'contentAbsent').length === 0 &&
    plain(body).length > 0
  );
}

const sourceDate = z.iso.date().refine((date) => !date.startsWith('0000-'));

function parseDateNodes(nodes: Element[]) {
  const valid = new Set<string>();
  let invalid = false;
  for (const node of nodes) {
    const parsed = sourceDate.safeParse(attr(node, 'date')).data;
    if (parsed) valid.add(parsed);
    else invalid = true;
  }
  const dates = [...valid];
  return {
    dates,
    invalid,
    single: !invalid && dates.length === 1 ? dates[0] : undefined,
  };
}

/** Validated repeal reference extracted from `finlex:repealedBy`. */
export type RepealReference = {
  act?: string | undefined;
  uri?: string | undefined;
  effective_from?: string | undefined;
};

/** Act-level timing, repeal references, and end-date uncertainty. */
export function statuteTiming(doc: Element) {
  const property = first(first(doc, 'meta'), 'proprietary');
  const force = children(property, 'inForce')[0];
  const readDate = (node: Element | undefined, tag: string) => {
    const value = attr(first(node, tag), 'date');
    return sourceDate.safeParse(value).data;
  };
  const value = attr(first(property, 'isInForce'), 'value');
  const is_in_force = value === 'true' ? true : value === 'false' ? false : undefined;
  const effective_from = readDate(force, 'dateEntryIntoForce');
  const parsedEnds = parseDateNodes(children(force, 'dateInForceEnd'));
  const invalidEnd = parsedEnds.invalid;
  const multiEnd = parsedEnds.dates.length > 1;
  const end = parsedEnds.single;

  const repealedBy = first(property, 'repealedBy');
  const repealNodes = children(repealedBy, 'statuteReference');
  const hasRepealContent =
    repealedBy !== undefined && (children(repealedBy).length > 0 || plain(repealedBy).length > 0);
  const hasRepealNote = desc(repealedBy, 'noteEditorial').some((node) => plain(node).length > 0);

  let anyStaggeredRef = false;
  let anyMissingRepealDate = false;
  const repeals: RepealReference[] = repealNodes.map((reference) => {
    const ref = first(reference, 'ref');
    const href = attr(ref, 'href') ?? '';
    const refMatch = /^\/akn\/fi\/act\/statute(?:-consolidated)?\/(?!0000)(\d{4})\/([\w-]+)$/u.exec(
      href,
    );
    const uri =
      refMatch?.[1] && refMatch[2]
        ? `/akn/fi/act/statute/${refMatch[1]}/${refMatch[2]}`
        : undefined;
    const act =
      plain(ref) || (refMatch?.[1] && refMatch[2] ? `${refMatch[2]}/${refMatch[1]}` : undefined);
    const parsedDates = parseDateNodes(
      children(reference, 'inForce').flatMap((node) => children(node, 'dateEntryIntoForce')),
    );
    if (parsedDates.dates.length > 1) anyStaggeredRef = true;
    if (!parsedDates.single && parsedDates.dates.length <= 1) anyMissingRepealDate = true;
    return { act, uri, effective_from: parsedDates.single };
  });

  const allRepealDates = [
    ...new Set(repeals.flatMap(({ effective_from: date }) => (date ? [date] : []))),
  ];
  const staggeredRepeal = hasRepealNote || anyStaggeredRef || allRepealDates.length > 1;
  let missingRepealDate = (hasRepealContent && repealNodes.length === 0) || anyMissingRepealDate;

  let repealEnd: string | undefined;
  if (repeals.length > 0 && !staggeredRepeal && !missingRepealDate && allRepealDates[0]) {
    const previousDay = new Date(allRepealDates[0]);
    previousDay.setUTCDate(previousDay.getUTCDate() - 1);
    repealEnd = sourceDate.safeParse(previousDay.toISOString().slice(0, 10)).data;
    if (!repealEnd) missingRepealDate = true;
  }

  const conflictingEnds = Boolean(end && repealEnd && end !== repealEnd) || multiEnd;
  const uncertainEnd = conflictingEnds || invalidEnd || staggeredRepeal || missingRepealDate;
  const effective_to = uncertainEnd ? undefined : (end ?? repealEnd);
  const endIssue:
    | 'conflicting_effect'
    | 'staggered_or_conditional_commencement'
    | 'missing_commencement'
    | undefined = conflictingEnds
    ? 'conflicting_effect'
    : staggeredRepeal
      ? 'staggered_or_conditional_commencement'
      : invalidEnd ||
          missingRepealDate ||
          (is_in_force === false &&
            !effective_to &&
            !(effective_from && effective_from > helsinkiToday()))
        ? 'missing_commencement'
        : undefined;

  return {
    is_in_force,
    effective_from,
    effective_to,
    uncertainEnd,
    endIssue,
    repeals,
  };
}

/** Act-level timing, keeping a repeal's first excluded day distinct from an inclusive end. */
export function statuteForce(doc: Element) {
  const { is_in_force, effective_from, effective_to, uncertainEnd } = statuteTiming(doc);
  return { is_in_force, effective_from, effective_to, uncertainEnd };
}

export function statuteBasics(doc: Element) {
  const meta = first(doc, 'meta');
  const property = first(meta, 'proprietary');
  const references = children(first(meta, 'references'));
  const resolve = (tag: string) => {
    const id = attr(first(property, tag), 'refersTo')?.slice(1);
    return id
      ? attr(
          references.find((node) => attr(node, 'eId') === id),
          'showAs',
        )
      : undefined;
  };
  const authoritative = attr(first(meta, 'FRBRauthoritative'), 'value');
  const { is_in_force, effective_from, effective_to } = statuteForce(doc);
  return {
    type: resolve('typeStatute'),
    administrative_branch: resolve('administrativeBranch'),
    authoritative: authoritative === undefined ? undefined : authoritative === 'true',
    is_in_force,
    effective_from,
    effective_to,
    keywords: keywords(doc),
  };
}

/** The original commencement section/chapter and each later amendment block. */
export function commencementBlocks(doc: Element) {
  const body = first(doc, 'body');
  if (!body) return [];
  const original = ['chapter', 'section', 'hcontainer'].flatMap((tag) =>
    desc(body, tag).filter((node) => attr(node, 'finlex:entryIntoForce') === 'true'),
  );
  const amendments = desc(body, 'hcontainer').filter(
    (node) => attr(node, 'name') === 'entryIntoForce',
  );
  return [...original, ...amendments];
}

/** Scoped commencement date (and optional temporary end date) for one structural path. */
export type ScopedDate = {
  path: string;
  date: string;
  end?: string | undefined;
};

/** Amendment act metadata, commencement scope, and settled-date summary. */
export type AmendmentRow = {
  act: string;
  uri: string;
  starts: string[];
  ends: string[];
  note?: string | undefined;
  block?: string | undefined;
  scoped: boolean;
  scoped_dates?: ScopedDate[] | undefined;
  settled_from?: string | undefined;
  preparatory_works: string[];
};

type SectionIndex = {
  hasParts: boolean;
  byChapter: Map<string, Set<string>>;
  byChapterSection: Map<string, Set<string>>;
  bySection: Map<string, Set<string>>;
};

const monthsFin =
  'tammikuuta helmikuuta maaliskuuta huhtikuuta toukokuuta kesäkuuta heinäkuuta elokuuta syyskuuta lokakuuta marraskuuta joulukuuta'.split(
    ' ',
  );
const monthsSwe =
  'januari februari mars april maj juni juli augusti september oktober november december'.split(
    ' ',
  );
const monthNumbers = new Map<string, number>([
  ...monthsFin.map((name, idx) => [name, idx + 1] as const),
  ...monthsSwe.map((name, idx) => [name, idx + 1] as const),
]);
const finMonthPattern = monthsFin.join('|');
const sweMonthPattern = monthsSwe.join('|');
const allMonthPattern = `${finMonthPattern}|${sweMonthPattern}`;

const calendarDatePattern = new RegExp(
  String.raw`(?<![\d.])(\d{1,2})\.(\d{1,2})\.(\d{4})(?!\s*\/|\d)|(?<!\d)(\d{1,2}) (?:päivänä )?(${allMonthPattern}) (\d{4})(?!\d)`,
  'gi',
);
const leadingStartDatePattern = new RegExp(
  String.raw`^(?:(?:kuitenkin|dock) )?(?:(?:jo|vasta|redan|först) )?(?:den )?(?:(\d{1,2})\.(\d{1,2})\.(\d{4})(?!\s*\/|\d)|(\d{1,2}) (?:päivänä )?(${allMonthPattern}) (\d{4})(?!\d))`,
  'i',
);

const commencementPredicate =
  /\b(?:tulee|tulevat)\b[^.!?]{0,50}(?<![\p{L}\d])voimaan(?![\p{L}])|\bträder\b(?:[^.!?]|(?<=\b(?:kap|mom|st))\.){0,50}\bi kraft(?![\p{L}\d])/giu;
const commencementException = /\b(?:kuitenkin|dock|paitsi|utom)\b/iu;
const finnishSubordinateBefore =
  /\b(?:kunnes|jonka\s+aikana|jolloin|ennen\s+kuin)\b[^.!?,;]{0,80}$/iu;
const finnishSubordinateAfter = /^\s+(?:tullessa|tultua)\b/iu;
const swedishSubordinateBefore =
  /(?:(?<![\p{L}\d])(?:innan|när|då|den dag(?:\s+då)?|under\s+vilket|medan)(?![\p{L}\d])[^.!?,;]{0,50}|\btills\b[^.!?,;]{0,70}|\bsom\s+(?:(?:inte|redan|samtidigt|senare|först|då|nu)\s+){0,2})$/iu;

const finnishDecree =
  /voimaantulosta\s+säädetään|(?<![\p{L}\d])voimaan(?!\p{L}|\s+(?:tullessa|tultua)\b)[^.!?]{0,50}asetuksella/iu;
const swedishDecreeOrder = /\bi kraft\b[^.!?]{0,50}förordning/giu;
const swedishSeparateDeferral =
  /\bikraftträdandet?\b[^.!?,;]{0,50}(?:föreskrivs|utfärdas|bestäms|stadgas)\b/giu;
const swedishTemporalPrep = /(?<![\p{L}\d])(?:vid|före|efter)(?![\p{L}\d])[^.!?,;]{0,30}$/iu;

const finValidityEndPattern = new RegExp(
  String.raw`(?<![\p{L}\d])(?:on|ovat)\s+(?:kuitenkin\s+)?(?:väliaikaisesti\s+)?voimassa\s+(?:(?<day>\d{1,2})\s+päivään\s+(?<month>${finMonthPattern})\s+(?<year>\d{4})|(?<numDay>\d{1,2})\.(?<numMonth>\d{1,2})\.(?<numYear>\d{4})(?!\s*\/|\d)|vuoden\s+(?<endYear>\d{4})\s+loppuun)(?:\s+(?:saakka|asti))?(?!\p{L})`,
  'giu',
);
const sweValidityEndPattern = new RegExp(
  String.raw`(?<![\p{L}\d])(?:gäller(?:\s+dock)?|är(?:\s+dock)?\s+(?:temporärt\s+)?i\s+kraft)\s+(?:(?:till(?:\s+och\s+med)?|t\.o\.m\.)\s+(?:den\s+)?(?:(?<day>\d{1,2})\s+(?<month>${sweMonthPattern})\s+(?<year>\d{4})|(?<numDay>\d{1,2})\.(?<numMonth>\d{1,2})\.(?<numYear>\d{4})(?!\s*\/|\d))|till\s+utgången\s+av\s+(?:år\s+)?(?<endYear>\d{4}))(?!\p{L})`,
  'giu',
);
const elidedValidityEndPattern = new RegExp(
  String.raw`(?:(?<day>\d{1,2})\s+päivään\s+(?<finMonth>${finMonthPattern})\s+(?<year>\d{4})|(?<numDay>\d{1,2})\.(?<numMonth>\d{1,2})\.(?<numYear>\d{4})(?!\s*\/|\d)|vuoden\s+(?<endYear>\d{4})\s+loppuun|(?:till(?:\s+och\s+med)?|t\.o\.m\.)\s+(?:den\s+)?(?:(?<sweDay>\d{1,2})\s+(?<sweMonth>${sweMonthPattern})\s+(?<sweYear>\d{4})|(?<sweNumDay>\d{1,2})\.(?<sweNumMonth>\d{1,2})\.(?<sweNumYear>\d{4})(?!\s*\/|\d))|till\s+utgången\s+av\s+(?:år\s+)?(?<sweEndYear>\d{4}))(?:\s+(?:saakka|asti))?(?!\p{L})`,
  'giu',
);

const generalStatementOpener = /^(?:Tämä (?:laki|asetus)|Denna (?:lag|förordning))\b/i;
const generalEndOpener = /^(?:Tämä (?:laki|asetus)|Denna (?:lag|förordning)|Se|Den)\b/i;
const trailingActCitations = /(?:\s*\(\s*\d{1,2}\.\d{1,2}\.\d{4}\s*\/\s*\d{1,4}\s*\))+\s*$/g;
const trailingApplicationClause =
  /^,?\s*(?:ja|sekä|och|samt) (?:(?:sitä|niitä|den|de) )?(?:sovelletaan|tillämpas)\b/i;
const leadingClauseConjunction = /^,?\s*(?:ja|sekä|och|samt) /i;
const trailingValidityConnector =
  /^,?\s*(?:(?:ja|sekä|och|samt) )?(?:(?:se|ne|den|de) )?(?=(?:on|ovat) (?:kuitenkin )?(?:väliaikaisesti )?voimassa\b|(?:gäller(?: dock)?|är(?: dock)? (?:temporärt )?i kraft)\b)/i;

const provisionOpenerFin = /^(?:(?:Tämän )?(?:lain|asetuksen)|Sen) /i;
const provisionOpenerSwe =
  /^(?:(?:Bestämmelserna|Bestämmelsen) i |(?:Denna )?(?:lags|lagens|förordnings|förordningens) |Lagens |Förordningens )/i;
const provisionTrailerSwe = / i denna (?:lag|förordning)$/i;
const provisionListSeparator = /\s*,\s*| (?:ja|sekä|och|samt) /i;
const chapterItemPrefix = new RegExp(String.raw`^(${provisionIdentifier}) (?:luvun|kap\.?) `, 'i');
const sectionSubsectionItem = new RegExp(
  String.raw`^(${provisionIdentifier})\s*§(?::n)? ([1-9]\d*)(?: (momentti|mom\.?))?$`,
  'i',
);
const bareSectionItem = new RegExp(`^(${provisionIdentifier})$`, 'i');
const bareSubsecItem = /^([1-9]\d*)$/;
const closingSubsecItem = /^([1-9]\d*) (?:momentti|mom\.?)$/i;

function parseWholeSectionRange(text: string, start: number, end: number): string | undefined {
  let e = end;
  while (e > start && text.charCodeAt(e - 1) === 167) e--;
  if (e === end || end - e > 2) return undefined;
  while (e > start && text.charCodeAt(e - 1) === 32) e--;
  if (e === start) return undefined;
  const first = text.charCodeAt(start);
  if (first < 49 || first > 57) return undefined;
  let i = start + 1;
  while (i < e && text.charCodeAt(i) >= 48 && text.charCodeAt(i) <= 57) i++;
  if (i === e) return text.slice(start, e);
  const digitsEnd = i;
  while (i < e && text.charCodeAt(i) === 32) i++;
  if (i !== e - 1) return undefined;
  const letter = text.charCodeAt(i);
  if (letter >= 97 && letter <= 122)
    return digitsEnd === i ? text.slice(start, e) : text.slice(start, digitsEnd) + text[i];
  if (letter >= 65 && letter <= 90)
    return text.slice(start, digitsEnd) + String.fromCharCode(letter + 32);
  return undefined;
}

function fastNormalizeId(input: string): string {
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    if (!((c >= 48 && c <= 57) || (c >= 97 && c <= 122))) return normalizeIdentifier(input);
  }
  return input;
}

function normalizeCommencementText(text: string): string {
  const folded = /[\u00a0\t\r\n]/u.test(text) ? text.replace(/[\u00a0\t\r\n]+/gu, ' ') : text;
  return (folded.includes('  ') ? folded.replace(/ {2,}/gu, ' ') : folded).trim();
}

function splitCommencementStatements(paragraph: string): string[] {
  const normalized = normalizeCommencementText(paragraph);
  return normalized ? normalized.split(/(?<=[.!?]) (?=[A-ZÅÄÖ])/u) : [];
}

function commencementStatements(block: Element): string[] {
  return desc(block, 'p').flatMap((paragraph) => splitCommencementStatements(plain(paragraph)));
}

const monthDays = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

function parseCalendarDate(year: string, month: number, day: string): string | undefined {
  const y = Number(year);
  const d = Number(day);
  if (!y || month < 1 || month > 12 || d < 1) return undefined;
  const maxDay =
    month === 2 && y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0) ? 29 : monthDays[month - 1];
  if (!maxDay || d > maxDay) return undefined;
  return `${year}-${String(month).padStart(2, '0')}-${day.padStart(2, '0')}`;
}

function dateFromGroups(
  groups: Record<string, string | undefined> | undefined,
): string | undefined {
  if (!groups) return undefined;
  if (groups.endYear) return parseCalendarDate(groups.endYear, 12, '31');
  if (groups.sweEndYear) return parseCalendarDate(groups.sweEndYear, 12, '31');
  if (groups.numYear && groups.numMonth && groups.numDay)
    return parseCalendarDate(groups.numYear, Number(groups.numMonth), groups.numDay);
  if (groups.sweNumYear && groups.sweNumMonth && groups.sweNumDay)
    return parseCalendarDate(groups.sweNumYear, Number(groups.sweNumMonth), groups.sweNumDay);
  const word = (groups.month ?? groups.finMonth ?? groups.sweMonth)?.toLowerCase();
  const month = word ? (monthNumbers.get(word) ?? 0) : 0;
  const year = groups.year ?? groups.sweYear;
  const day = groups.day ?? groups.sweDay;
  if (year && day && month) return parseCalendarDate(year, month, day);
  return undefined;
}

function dateFromMatch(match: RegExpExecArray | RegExpMatchArray | null): string | undefined {
  if (!match) return undefined;
  if (match[3] && match[2] && match[1])
    return parseCalendarDate(match[3], Number(match[2]), match[1]);
  const month = match[5] ? (monthNumbers.get(match[5].toLowerCase()) ?? 0) : 0;
  if (match[6] && match[4] && month) return parseCalendarDate(match[6], month, match[4]);
  return undefined;
}

type DateMatch = { date: string; index: number; end: number };

function extractDateMatches(normalized: string): DateMatch[] {
  const matches: DateMatch[] = [];
  calendarDatePattern.lastIndex = 0;
  for (
    let match = calendarDatePattern.exec(normalized);
    match;
    match = calendarDatePattern.exec(normalized)
  ) {
    const date = dateFromMatch(match);
    if (date) {
      matches.push({ date, index: match.index, end: match.index + match[0].length });
    }
  }
  return matches;
}

/** Extract all valid calendar dates from a commencement statement, ignoring act citations like `(8.11.2024/602)`. */
export function textDates(statement: string): string[] {
  return extractDateMatches(normalizeCommencementText(statement)).map(({ date }) => date);
}

type PredicateMatch = { index: number; end: number; text: string; language: 'fin' | 'swe' };

function realCommencementMatches(normalized: string, lower: string): PredicateMatch[] {
  if (!lower.includes('voimaan') && !lower.includes('i kraft')) return [];
  const matches: PredicateMatch[] = [];
  for (const match of normalized.matchAll(commencementPredicate)) {
    const start = match.index;
    if (start === undefined) continue;
    const text = match[0];
    const end = start + text.length;
    const before = normalized.slice(Math.max(0, start - 80), start);
    const after = normalized.slice(end, end + 24);
    if (/^tule/iu.test(text)) {
      if (
        finnishSubordinateAfter.test(after) ||
        /\btultua\s+voimaan$/iu.test(text) ||
        finnishSubordinateBefore.test(before)
      )
        continue;
      matches.push({ index: start, end, text, language: 'fin' });
    } else {
      if (swedishSubordinateBefore.test(before)) continue;
      matches.push({ index: start, end, text, language: 'swe' });
    }
  }
  return matches;
}

function isDecreeCommencement(normalized: string, lower: string): boolean {
  if (lower.includes('voimaan') && finnishDecree.test(normalized)) return true;
  if (lower.includes('förordning')) {
    for (const match of normalized.matchAll(swedishDecreeOrder)) {
      const start = match.index ?? 0;
      const before = normalized.slice(Math.max(0, start - 60), start);
      if (!swedishSubordinateBefore.test(before)) return true;
    }
  }
  if (lower.includes('ikraftträdande')) {
    for (const match of normalized.matchAll(swedishSeparateDeferral)) {
      const start = match.index ?? 0;
      const before = normalized.slice(Math.max(0, start - 40), start);
      if (!swedishTemporalPrep.test(before)) return true;
    }
  }
  return false;
}

type ValidityEndMatch = { index: number; end: number; date: string | undefined };

function extractValidityEnds(normalized: string, lower: string): ValidityEndMatch[] {
  const matches: ValidityEndMatch[] = [];
  if (lower.includes('voimassa')) {
    for (const match of normalized.matchAll(finValidityEndPattern)) {
      if (match.index === undefined) continue;
      matches.push({
        index: match.index,
        end: match.index + match[0].length,
        date: dateFromGroups(match.groups),
      });
    }
  }
  if (lower.includes('gäller') || lower.includes('i kraft')) {
    for (const match of normalized.matchAll(sweValidityEndPattern)) {
      if (match.index === undefined) continue;
      matches.push({
        index: match.index,
        end: match.index + match[0].length,
        date: dateFromGroups(match.groups),
      });
    }
  }
  return matches.sort((a, b) => a.index - b.index);
}

function buildSectionIndex(doc: Element): SectionIndex {
  const body = first(doc, 'body');
  const byChapter = new Map<string, Set<string>>();
  const byChapterSection = new Map<string, Set<string>>();
  const bySection = new Map<string, Set<string>>();
  let hasParts = false;
  const add = (map: Map<string, Set<string>>, key: string, value: string) => {
    const set = map.get(key);
    if (set) set.add(value);
    else map.set(key, new Set([value]));
  };
  const visit = (node: Element) => {
    if (attr(node, 'name') === 'entryIntoForce') return;
    const path = elementPath(node);
    if (node.localName === 'part') hasParts = true;
    if (node.localName === 'chapter' && path) {
      const chp = /(?:^|__)chp_([^_]+)$/iu.exec(path)?.[1];
      if (chp) add(byChapter, normalizeIdentifier(chp), path);
    }
    if (node.localName === 'section' && path) {
      const sec = /(?:^|__)sec_([^_]+)$/iu.exec(path)?.[1];
      if (sec) {
        const secId = normalizeIdentifier(sec);
        add(bySection, secId, path);
        const chp = /(?:^|__)chp_([^_]+)__/iu.exec(path)?.[1];
        if (chp) add(byChapterSection, `${normalizeIdentifier(chp)}:${secId}`, path);
      }
    }
    for (const child of children(node)) visit(child);
  };
  if (body) visit(body);
  return { hasParts, byChapter, byChapterSection, bySection };
}

function resolveScopedPath(
  chapter: string | undefined,
  section: string,
  subsection: number | undefined,
  index: SectionIndex | undefined,
): string | undefined {
  let sectionPath: string | undefined;
  if (!index) {
    if (!chapter) return undefined;
    sectionPath = `chp_${chapter}__sec_${section}`;
  } else if (chapter) {
    const exact = index.byChapterSection.get(`${chapter}:${section}`);
    if (exact && exact.size > 1) return undefined;
    if (exact && exact.size === 1) {
      sectionPath = exact.values().next().value;
    } else {
      const chapters = index.byChapter.get(chapter);
      if (chapters && chapters.size === 1) {
        const chpPath = chapters.values().next().value;
        sectionPath = chpPath ? `${chpPath}__sec_${section}` : undefined;
      } else if (
        (!chapters || chapters.size === 0) &&
        !index.hasParts &&
        index.byChapter.size > 0
      ) {
        sectionPath = `chp_${chapter}__sec_${section}`;
      } else {
        return undefined;
      }
    }
  } else {
    const matches = index.bySection.get(section);
    if (matches?.size !== 1) return undefined;
    sectionPath = matches.values().next().value;
  }
  if (!sectionPath) return undefined;
  return subsection !== undefined ? `${sectionPath}__subsec_${subsection}` : sectionPath;
}

const hasConjunctionSeparator = / (?:ja|sekä|och|samt) /i;

function parseProvisionScope(
  subject: string,
  index: SectionIndex | undefined,
  onPath: (path: string) => boolean,
): boolean {
  let stripped = subject.trim();
  if (!stripped) return false;
  const firstCode = stripped.charCodeAt(0);
  if (firstCode < 48 || firstCode > 57) {
    stripped = stripped.replace(provisionOpenerFin, '').replace(provisionOpenerSwe, '').trim();
  }
  if (stripped.length > 10 && stripped.includes(' i ')) {
    stripped = stripped.replace(provisionTrailerSwe, '').trim();
  }
  if (!stripped) return false;

  let chapter: string | undefined;
  const pendingSections: { chapter: string | undefined; section: string }[] = [];
  let pendingSubsecOwner: { chapter: string | undefined; section: string } | undefined;
  const pendingSubsecs: number[] = [];
  let emitted = 0;

  const emit = (itemChapter: string | undefined, section: string, subsection?: number): boolean => {
    const path = resolveScopedPath(itemChapter, section, subsection, index);
    if (!path || !onPath(path)) return false;
    emitted++;
    return true;
  };

  const handleSegment = (text: string, segStart: number, segEnd: number): boolean => {
    let start = segStart;
    let end = segEnd;
    while (start < end && text.charCodeAt(start) === 32) start++;
    while (end > start && text.charCodeAt(end - 1) === 32) end--;
    if (start >= end) return false;

    if (pendingSubsecOwner) {
      const part = text.slice(start, end);
      const closing = closingSubsecItem.exec(part);
      if (closing?.[1]) {
        const num = Number(closing[1]);
        if (!Number.isSafeInteger(num)) return false;
        pendingSubsecs.push(num);
        for (const subsection of pendingSubsecs) {
          if (!emit(pendingSubsecOwner.chapter, pendingSubsecOwner.section, subsection))
            return false;
        }
        pendingSubsecOwner = undefined;
        pendingSubsecs.length = 0;
        return true;
      }
      const bare = bareSubsecItem.exec(part);
      if (bare?.[1]) {
        const num = Number(bare[1]);
        if (!Number.isSafeInteger(num)) return false;
        pendingSubsecs.push(num);
        return true;
      }
      return false;
    }

    // Fast path for plain `<section> §` segments without a chapter prefix.
    if (text.charCodeAt(end - 1) === 167 && end - start <= 10) {
      const fastSection = parseWholeSectionRange(text, start, end);
      if (fastSection) {
        for (const pending of pendingSections) {
          if (!emit(pending.chapter, pending.section)) return false;
        }
        pendingSections.length = 0;
        return emit(chapter, fastSection);
      }
    }

    const part = text.slice(start, end);
    const chpMatch =
      part.length > 5 && /luvun|kap/i.test(part) ? chapterItemPrefix.exec(part) : null;
    if (chpMatch?.[1]) {
      if (pendingSections.length > 0) return false;
      chapter = fastNormalizeId(chpMatch[1]);
    }
    const rest = chpMatch ? part.slice(chpMatch[0].length).trim() : part;

    if (rest.charCodeAt(rest.length - 1) === 167) {
      const section = parseWholeSectionRange(rest, 0, rest.length);
      if (!section) return false;
      for (const pending of pendingSections) {
        if (!emit(pending.chapter, pending.section)) return false;
      }
      pendingSections.length = 0;
      return emit(chapter, section);
    }

    const subsecMatch = sectionSubsectionItem.exec(rest);
    if (subsecMatch?.[1] && subsecMatch[2]) {
      if (pendingSections.length > 0) return false;
      const section = fastNormalizeId(subsecMatch[1]);
      const subsection = Number(subsecMatch[2]);
      if (!Number.isSafeInteger(subsection)) return false;
      if (subsecMatch[3]) {
        return emit(chapter, section, subsection);
      }
      pendingSubsecOwner = { chapter, section };
      pendingSubsecs.push(subsection);
      return true;
    }

    const bareSec = bareSectionItem.exec(rest);
    if (bareSec?.[1]) {
      pendingSections.push({ chapter, section: fastNormalizeId(bareSec[1]) });
      return true;
    }

    return false;
  };

  if (hasConjunctionSeparator.test(stripped)) {
    const parts = stripped.split(provisionListSeparator);
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (!part || !handleSegment(part, 0, part.length)) return false;
    }
  } else {
    let pos = 0;
    while (pos <= stripped.length) {
      const comma = stripped.indexOf(',', pos);
      const end = comma === -1 ? stripped.length : comma;
      if (!handleSegment(stripped, pos, end)) return false;
      if (comma === -1) break;
      pos = comma + 1;
    }
  }

  return pendingSections.length === 0 && pendingSubsecOwner === undefined && emitted > 0;
}

function stripTrailingActCitations(statement: string): string {
  return statement.replace(trailingActCitations, '').trim();
}

function skipSpaces(text: string, offset: number): number {
  let i = offset;
  while (i < text.length && text.charCodeAt(i) === 32) i++;
  return i;
}

type AnalyzedStatement = {
  text: string;
  predicates: PredicateMatch[];
  decree: boolean;
  validityEnds: ValidityEndMatch[];
  dates?: DateMatch[] | undefined;
};

function analyzeStatements(statements: readonly string[]): AnalyzedStatement[] {
  return statements.map((text) => {
    const lower = text.toLowerCase();
    return {
      text,
      predicates: realCommencementMatches(text, lower),
      decree: isDecreeCommencement(text, lower),
      validityEnds: extractValidityEnds(text, lower),
    };
  });
}

function datesFor(analyzed: AnalyzedStatement): DateMatch[] {
  if (!analyzed.dates) analyzed.dates = extractDateMatches(analyzed.text);
  return analyzed.dates;
}

function parseScopedStartClauses(
  clauseText: string,
  predicates: readonly PredicateMatch[],
  dates: readonly DateMatch[],
  ends: readonly ValidityEndMatch[],
  index: SectionIndex | undefined,
  record: (path: string, date: string, end: string | undefined, fromEndOnly: boolean) => boolean,
): boolean {
  const hasApplication = /sovelletaan|tillämpas/i.test(clauseText);
  let offset = skipSpaces(clauseText, 0);
  let pIdx = 0;
  let dIdx = 0;
  let eIdx = 0;
  let isFirst = true;
  let matchedAny = false;

  while (offset < clauseText.length) {
    const prevOffset = offset;
    let subject: string;
    let afterVerbOffset: number;
    let startDate: string | undefined;
    let tailOffset: number;

    const firstChar = clauseText.charCodeAt(offset);
    const invertedSwe =
      firstChar === 68 || firstChar === 100
        ? /^Dock\s+träder\s+/i.exec(clauseText.slice(offset, offset + 20))
        : null;
    if (invertedSwe) {
      const searchStart = offset + invertedSwe[0].length;
      while (pIdx < predicates.length && (predicates[pIdx]?.index ?? 0) < offset) pIdx++;
      const pred = predicates[pIdx];
      if (!pred || pred.index < offset) return false;
      const iKraftStart = pred.end - 'i kraft'.length;
      if (iKraftStart < searchStart) return false;
      subject = clauseText.slice(searchStart, iKraftStart).trim();
      afterVerbOffset = skipSpaces(clauseText, pred.end);
      const startMatch = leadingStartDatePattern.exec(
        clauseText.slice(afterVerbOffset, afterVerbOffset + 80),
      );
      startDate = dateFromMatch(startMatch);
      if (!startMatch || !startDate) return false;
      tailOffset = skipSpaces(clauseText, afterVerbOffset + startMatch[0].length);
    } else {
      while (pIdx < predicates.length && (predicates[pIdx]?.index ?? 0) < offset) pIdx++;
      const nextPred = predicates[pIdx];
      while (dIdx < dates.length && (dates[dIdx]?.index ?? 0) < offset) dIdx++;
      const nextDate = dates[dIdx];
      if (nextPred && (!nextDate || nextPred.index < nextDate.index)) {
        subject = clauseText.slice(offset, nextPred.index).trim();
        afterVerbOffset = skipSpaces(clauseText, nextPred.end);
        const startMatch = leadingStartDatePattern.exec(
          clauseText.slice(afterVerbOffset, afterVerbOffset + 80),
        );
        startDate = dateFromMatch(startMatch);
        if (!startMatch || !startDate) return false;
        tailOffset = skipSpaces(clauseText, afterVerbOffset + startMatch[0].length);
      } else if (!isFirst && nextDate) {
        // Elided start verb in a multi-date sentence (e.g. `ja 4 luvun 8 §:n 2 momentti vasta 1.1.2027`).
        const rawSubject = clauseText.slice(offset, nextDate.index).trim();
        subject =
          rawSubject.charCodeAt(rawSubject.length - 1) === 167
            ? rawSubject
            : rawSubject.replace(/(?:\s+(?:jo|vasta|redan|först))?(?:\s+den)?\s*$/i, '').trim();
        startDate = nextDate.date;
        tailOffset = skipSpaces(clauseText, nextDate.end);
      } else {
        return false;
      }
    }

    let endDate: string | undefined;
    if (eIdx < ends.length) {
      const tailWindow = clauseText.slice(tailOffset, tailOffset + 96);
      const endConn = trailingValidityConnector.exec(tailWindow);
      if (endConn) {
        const endStart = tailOffset + endConn[0].length;
        while (eIdx < ends.length && (ends[eIdx]?.index ?? 0) < endStart) eIdx++;
        const matchedEnd = ends[eIdx];
        if (!matchedEnd || matchedEnd.index !== endStart || !matchedEnd.date) return false;
        endDate = matchedEnd.date;
        tailOffset = skipSpaces(clauseText, matchedEnd.end);
      }
    }

    const scopeOk = parseProvisionScope(subject, index, (path) =>
      record(path, startDate, endDate, false),
    );
    if (!scopeOk) return false;
    matchedAny = true;

    if (tailOffset >= clauseText.length) break;
    const nextWindow = clauseText.slice(tailOffset, tailOffset + 48);
    if (hasApplication && trailingApplicationClause.test(nextWindow)) break;
    const conj = leadingClauseConjunction.exec(nextWindow);
    if (!conj) return false;
    offset = skipSpaces(clauseText, tailOffset + conj[0].length);
    if (offset <= prevOffset) return false;
    isFirst = false;
  }

  return matchedAny;
}

function parseScopedEndClauses(
  clauseText: string,
  explicitEnds: readonly ValidityEndMatch[],
  generalDate: string,
  index: SectionIndex | undefined,
  record: (path: string, date: string, end: string | undefined, fromEndOnly: boolean) => boolean,
): boolean {
  const hasApplication = /sovelletaan|tillämpas/i.test(clauseText);
  let elidedEnds: ValidityEndMatch[] | undefined;
  let offset = skipSpaces(clauseText, 0);
  let eIdx = 0;
  let elIdx = 0;
  let isFirst = true;
  let matchedAny = false;

  while (offset < clauseText.length) {
    const prevOffset = offset;
    let subject: string;
    let endDate: string | undefined;
    let tailOffset: number;

    while (eIdx < explicitEnds.length && (explicitEnds[eIdx]?.index ?? 0) < offset) eIdx++;
    const nextExplicit = explicitEnds[eIdx];
    if (nextExplicit) {
      subject = clauseText.slice(offset, nextExplicit.index).trim();
      endDate = nextExplicit.date;
      tailOffset = skipSpaces(clauseText, nextExplicit.end);
    } else if (!isFirst) {
      if (!elidedEnds) {
        elidedEnds = [];
        for (const match of clauseText.matchAll(elidedValidityEndPattern)) {
          if (match.index === undefined) continue;
          elidedEnds.push({
            index: match.index,
            end: match.index + match[0].length,
            date: dateFromGroups(match.groups),
          });
        }
      }
      while (elIdx < elidedEnds.length && (elidedEnds[elIdx]?.index ?? 0) < offset) elIdx++;
      const nextElided = elidedEnds[elIdx];
      if (!nextElided) return false;
      subject = clauseText.slice(offset, nextElided.index).trim();
      endDate = nextElided.date;
      tailOffset = skipSpaces(clauseText, nextElided.end);
    } else {
      return false;
    }

    if (!endDate) return false;
    const scopeOk = parseProvisionScope(subject, index, (path) =>
      record(path, generalDate, endDate, true),
    );
    if (!scopeOk) return false;
    matchedAny = true;

    if (tailOffset >= clauseText.length) break;
    const nextWindow = clauseText.slice(tailOffset, tailOffset + 48);
    if (hasApplication && trailingApplicationClause.test(nextWindow)) break;
    const conj = leadingClauseConjunction.exec(nextWindow);
    if (!conj) return false;
    offset = skipSpaces(clauseText, tailOffset + conj[0].length);
    if (offset <= prevOffset) return false;
    isFirst = false;
  }

  return matchedAny;
}

function hasScopedCommencementAnalyzed(analyzed: readonly AnalyzedStatement[]): boolean {
  // An explicit exception, separate commencement, decree, or scoped temporary end can defeat the row-level date.
  // A transition that only applies previous wording to earlier facts leaves the start date intact.
  let startCount = 0;
  for (const statement of analyzed) {
    startCount += statement.predicates.length;
    if (
      startCount > 1 ||
      (statement.predicates.length > 0 && commencementException.test(statement.text)) ||
      statement.decree ||
      (statement.validityEnds.length > 0 && !generalEndOpener.test(statement.text))
    )
      return true;
  }
  return false;
}

/** True when a commencement block has staggered, conditional, decree-deferred, or scoped-temporary timing. */
export function hasScopedCommencement(block: Element): boolean {
  return hasScopedCommencementAnalyzed(analyzeStatements(commencementStatements(block)));
}

function scopedDatesFromAnalyzed(
  analyzed: readonly AnalyzedStatement[],
  index: SectionIndex | undefined,
): ScopedDate[] | undefined {
  if (analyzed.some((statement) => statement.decree)) return undefined;
  const relevant = analyzed.filter(
    (statement) => statement.predicates.length > 0 || statement.validityEnds.length > 0,
  );
  if (relevant.length < 2) return undefined;
  const [general, ...exceptions] = relevant;
  if (
    !general ||
    !generalStatementOpener.test(general.text) ||
    commencementException.test(general.text) ||
    general.predicates.length !== 1 ||
    general.validityEnds.length > 0
  )
    return undefined;

  const generalDates = datesFor(general);
  const generalDate = generalDates[0]?.date;
  if (!generalDate || generalDates.length !== 1) return undefined;

  const byPath = new Map<string, ScopedDate>();
  const record = (
    path: string,
    date: string,
    end: string | undefined,
    fromEndOnly: boolean,
  ): boolean => {
    const existing = byPath.get(path);
    if (!existing) {
      if (end && end < date) return false;
      byPath.set(path, end ? { path, date, end } : { path, date });
      return true;
    }
    if (fromEndOnly) {
      if (end && end < existing.date) return false;
      if (existing.end && existing.end !== end) return false;
      existing.end = end;
      return true;
    }
    if (existing.date !== date) return false;
    if (end) {
      if (end < existing.date) return false;
      if (existing.end && existing.end !== end) return false;
      existing.end = end;
    }
    return true;
  };

  for (const statement of exceptions) {
    if (generalStatementOpener.test(statement.text)) return undefined;
    const clean = stripTrailingActCitations(statement.text)
      .replace(/[.!?]\s*$/u, '')
      .trim();
    const limit = clean.length;
    const hasStart = statement.predicates.length > 0;
    const ok = hasStart
      ? parseScopedStartClauses(
          clean,
          statement.predicates.filter((item) => item.end <= limit),
          datesFor(statement).filter((item) => item.end <= limit),
          statement.validityEnds.filter((item) => item.end <= limit),
          index,
          record,
        )
      : parseScopedEndClauses(
          clean,
          statement.validityEnds.filter((item) => item.end <= limit),
          generalDate,
          index,
          record,
        );
    if (!ok) return undefined;
  }

  return byPath.size ? [...byPath.values()] : undefined;
}

/** Resolve per-provision commencement exceptions and temporary end dates against `doc`'s paths. */
export function scopedDates(block: Element, doc?: Element): ScopedDate[] | undefined {
  return scopedDatesFromAnalyzed(
    analyzeStatements(commencementStatements(block)),
    doc ? buildSectionIndex(doc) : undefined,
  );
}

function settledDateFromAnalyzed(
  analyzed: readonly AnalyzedStatement[],
  starts: readonly string[] = [],
  ends: readonly string[] = [],
): string | undefined {
  if (ends.length > 0) return undefined;
  if (analyzed.some((statement) => statement.decree || statement.validityEnds.length > 0))
    return undefined;

  let latest: string | undefined;
  let sawCommencement = false;
  for (const statement of analyzed) {
    if (!statement.predicates.length) continue;
    sawCommencement = true;
    const dates = datesFor(statement);
    if (dates.length < statement.predicates.length) return undefined;
    for (const { date } of dates) {
      if (!latest || date > latest) latest = date;
    }
  }
  if (!sawCommencement) return undefined;

  for (const start of starts) {
    const valid = sourceDate.safeParse(start).data;
    if (valid && (!latest || valid > latest)) latest = valid;
  }
  return latest;
}

/**
 * Latest calendar commencement date across all real commencement statements and recorded `starts`,
 * or `undefined` when any clause is undated, decree-deferred, or ends temporary validity.
 */
export function settledDate(
  block: Element,
  starts: readonly string[] = [],
  ends: readonly string[] = [],
): string | undefined {
  return settledDateFromAnalyzed(analyzeStatements(commencementStatements(block)), starts, ends);
}

/** Pure text-level commencement analysis used by DOM wrappers and linear-time scanner checks. */
export function analyzeCommencementParagraphs(
  paragraphs: readonly string[],
  starts: readonly string[] = [],
  ends: readonly string[] = [],
) {
  const analyzed = analyzeStatements(paragraphs.flatMap(splitCommencementStatements));
  return {
    scoped: hasScopedCommencementAnalyzed(analyzed),
    scoped_dates: scopedDatesFromAnalyzed(analyzed, undefined),
    settled_from: settledDateFromAnalyzed(analyzed, starts, ends),
  };
}

function preparatoryWorks(block: Element, uri: string) {
  return desc(block, 'p').flatMap((paragraph) => {
    if (!/\b(?:HE|RP|EV|RSv|[\p{L}]+VM|[\p{L}]+UB)\s+\d+\s*\/\s*\d{4}/iu.test(plain(paragraph)))
      return [];
    const text = markdown(paragraph, uri);
    return text ? [text] : [];
  });
}

/** Rows are keyed by the amending act's adoption label, independently of served versions. */
export function amendmentRows(doc: Element): Map<string, AmendmentRow> {
  const uri = expressionUri(doc);
  const amendedBy = first(first(doc, 'meta'), 'amendedBy');
  const index = buildSectionIndex(doc);
  const blocks = new Map(
    commencementBlocks(doc).map((block) => [
      attr(block, 'eId')?.match(/^entryIntoForce_(\d{8})$/)?.[1],
      block,
    ]),
  );
  const blockAnalyzed = new Map<string, AnalyzedStatement[]>();
  const analyzedFor = (label: string, block: Element | undefined) => {
    if (!block) return;
    let analyzed = blockAnalyzed.get(label);
    if (!analyzed) {
      analyzed = analyzeStatements(commencementStatements(block));
      blockAnalyzed.set(label, analyzed);
    }
    return analyzed;
  };
  const rows = new Map<string, AmendmentRow>();
  for (const node of children(amendedBy, 'statuteReference')) {
    const ref = first(node, 'ref');
    const actUri = attr(ref, 'href');
    const id = actUri?.match(/^\/akn\/fi\/act\/statute\/(\d{4})\/(\d{1,4})$/);
    if (!id?.[1] || !id[2] || !actUri) continue;
    const label = `${id[1]}${id[2].padStart(4, '0')}`;
    const block = blocks.get(label);
    const analyzed = analyzedFor(label, block);
    const row = rows.get(label) ?? {
      act: plain(ref) || actNumber(label),
      uri: actUri,
      starts: [],
      ends: [],
      // `inForce` can hold an empty noteEditorial ahead of the reference's own note.
      note: plain(children(node, 'noteEditorial')[0]) || undefined,
      block: block && markdown(block, uri),
      scoped: Boolean(analyzed && hasScopedCommencementAnalyzed(analyzed)),
      scoped_dates: analyzed && scopedDatesFromAnalyzed(analyzed, index),
      preparatory_works: block ? preparatoryWorks(block, uri) : [],
    };
    for (const [tag, dates] of [
      ['dateEntryIntoForce', row.starts],
      ['dateInForceEnd', row.ends],
    ] as const) {
      for (const child of desc(node, tag)) {
        const date = attr(child, 'date');
        if (date && !dates.includes(date)) dates.push(date);
      }
    }
    rows.set(label, row);
  }
  for (const [label, block] of blocks) {
    if (!label || rows.has(label)) continue;
    const act = actNumber(label);
    const [number, year] = act.split('/');
    const analyzed = analyzedFor(label, block) ?? [];
    rows.set(label, {
      act,
      uri: `/akn/fi/act/statute/${year}/${number}`,
      starts: [],
      ends: [],
      block: markdown(block, uri),
      scoped: hasScopedCommencementAnalyzed(analyzed),
      scoped_dates: scopedDatesFromAnalyzed(analyzed, index),
      preparatory_works: preparatoryWorks(block, uri),
    });
  }
  for (const [label, row] of rows) {
    const analyzed = blockAnalyzed.get(label);
    if (analyzed) {
      row.settled_from = settledDateFromAnalyzed(analyzed, row.starts, row.ends);
    }
  }
  return rows;
}

function isSafeRelativePath(path: string | undefined): path is string {
  return (
    path !== undefined &&
    /^[\w./-]+$/.test(path) &&
    !path.startsWith('/') &&
    !path.endsWith('/') &&
    !path.split('/').some((segment) => segment === '' || segment === '.' || segment === '..')
  );
}

export async function statuteReferences(
  doc: Element,
  work: string,
  language: Language,
  signal: AbortSignal,
) {
  const uri = expressionUri(doc);
  const meta = first(doc, 'meta');
  const issuedUnder = desc(first(meta, 'issuedUnderThisAct'), 'ref').flatMap((ref) => {
    const uri = attr(ref, 'href');
    return uri?.startsWith('/akn/fi/act/statute-consolidated/') &&
      documentPath(`${uri}/${language}@latest`)
      ? [{ number: plain(ref), uri }]
      : [];
  });
  const corrigenda = desc(meta, 'corrigendum').flatMap((node) => {
    const expression = attr(node, 'href');
    const path = attr(first(node, 'ref'), 'href');
    return expression && isSafeRelativePath(path)
      ? [
          {
            uri: expression,
            url: `${finlexApiBase}${expression}/${path}`,
            published: attr(first(node, 'datePublished'), 'date'),
          },
        ]
      : [];
  });
  const preliminary = (source: Element) =>
    desc(source, 'hcontainer').find((node) => attr(node, 'name') === 'preliminaryWork');
  const preliminaryBlock = preliminary(doc);
  const [translationUris, original] = await Promise.all([
    statuteCatalog(work, signal, true),
    !preliminaryBlock && work.includes('/statute-consolidated/')
      ? getDocument(originalReference(work, language, '').uri, signal)
      : undefined,
  ]);
  const translations = await Promise.all(
    translationUris.map(async (translationUri) => {
      const translation = await getDocument(translationUri, signal);
      const label = statuteLabel(translationUri);
      const dateNode = desc(first(translation, 'FRBRExpression'), 'FRBRdate').find(
        (node) => attr(node, 'name') === 'dateTranslated',
      );
      const translated = sourceDate.safeParse(attr(dateNode, 'date')).data;
      const lastAmendment = label && actNumber(label);
      const translationType =
        attr(first(first(translation, 'proprietary'), 'translationType'), 'value')?.trim() ||
        undefined;
      const componentSrc = desc(first(translation, 'body'), 'componentRef')
        .map((node) => attr(node, 'src'))
        .find(isSafeRelativePath);
      const url =
        translationType !== 'titleOnly' && componentSrc
          ? `${finlexApiBase}${translationUri}/${componentSrc}`
          : undefined;
      return {
        uri: translationUri,
        language: /\/([a-z]{3})@/.exec(translationUri)?.[1],
        ...(translated && { translated }),
        ...(lastAmendment && { last_amendment: lastAmendment }),
        ...(translationType && { translation_type: translationType }),
        ...(url && { url }),
      };
    }),
  );
  const originalBlocks = commencementBlocks(doc).filter(
    (node) => attr(node, 'name') !== 'entryIntoForce',
  );
  const originalBlock = original && preliminary(original);
  const works = preliminaryBlock
    ? children(first(preliminaryBlock, 'content'), 'p').map((node) => markdown(node, uri))
    : original && originalBlock
      ? children(first(originalBlock, 'content'), 'p').map((node) =>
          markdown(node, expressionUri(original)),
        )
      : originalBlocks.flatMap((node) => preparatoryWorks(node, uri));
  const pdf = new URL(`${finlexApiBase}${uri}/main.pdf`);
  const availability = await pdfAvailability(pdf, signal);
  return {
    issued_under_this_act: issuedUnder,
    corrigenda,
    translations,
    preparatory_works: works,
    downloads: {
      akn: `${finlexApiBase}${uri}/main.akn`,
      pdf: availability === 'available' ? pdf.href : undefined,
      pdf_notice:
        availability === 'unknown' ? 'Finlex PDF availability could not be confirmed.' : undefined,
    },
  };
}

const decreeTitleBudgetMs = 8_000;

/** Enrich an outline's decree list within one budget, including wait and retry time. */
export async function decreeTitles(
  references: { number: string; uri: string }[],
  language: Language,
  signal: AbortSignal,
) {
  const rows: { number: string; uri: string; title?: string | undefined }[] = [];
  const budget = new AbortController();
  const lookupSignal = AbortSignal.any([signal, budget.signal]);
  const timer = setTimeout(() => budget.abort(), decreeTitleBudgetMs);
  let unavailable = 0;
  try {
    for (const row of references) {
      signal.throwIfAborted();
      if (budget.signal.aborted) break;
      let linked: Element | undefined;
      try {
        linked = await getDocument(`${row.uri}/${language}@latest`, lookupSignal);
      } catch (error) {
        signal.throwIfAborted();
        if (
          !budget.signal.aborted &&
          (!(error instanceof McpError) ||
            (!error.data?.status &&
              error.code !== JsonRpcErrorCode.SerializationError &&
              error.code !== JsonRpcErrorCode.ServiceUnavailable &&
              error.code !== JsonRpcErrorCode.RateLimited &&
              error.code !== JsonRpcErrorCode.Timeout))
        )
          throw error;
      }
      const title = linked && documentTitle(linked);
      if (!title) unavailable++;
      rows.push(linked ? { ...row, uri: expressionUri(linked), title } : row);
    }
    signal.throwIfAborted();
  } finally {
    clearTimeout(timer);
  }
  const skipped = references.length - rows.length;
  const notices = [
    ...(unavailable ? [`Decree titles unavailable after lookup (${unavailable}).`] : []),
    ...(skipped ? [`The lookup budget prevented ${skipped} decree title lookups.`] : []),
  ];
  return { rows: [...rows, ...references.slice(rows.length)], notices };
}
