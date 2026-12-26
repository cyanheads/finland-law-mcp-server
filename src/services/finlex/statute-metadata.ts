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

/** Closed-scope target for an exception clause whose date or path cannot be mapped to a ScopedDate. */
export type UnresolvedScope =
  | {
      kind: 'chapter';
      chapter: string;
      path?: string | undefined;
    }
  | {
      kind: 'section';
      chapter?: string | undefined;
      section: string;
      subsection?: number | undefined;
      path?: string | undefined;
    }
  | {
      kind: 'annex';
      number?: string | undefined;
    };

/** Amendment act metadata, commencement scope, and settled-date summary. */
export type AmendmentRow = {
  act: string;
  uri: string;
  starts: string[];
  ends: string[];
  other_starts?: string[] | undefined;
  note?: string | undefined;
  block?: string | undefined;
  scoped: boolean;
  scoped_dates?: ScopedDate[] | undefined;
  unresolved_scopes?: UnresolvedScope[] | undefined;
  settled_from?: string | undefined;
  preparatory_works: string[];
};

type SectionIndex = {
  hasParts: boolean;
  hasDuplicateSections: boolean;
  byChapter: Map<string, Set<string>>;
  byChapterSection: Map<string, Set<string>>;
  bySection: Map<string, Set<string>>;
  byNumericSection: Map<number, Set<string>>;
  byChapterNumericSection: Map<string, Set<string>>;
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
  String.raw`(?<![\d.])(\d{1,2})\.(\d{1,2})\.(\d{4})(?!\s*\/|\d)|(?<!\d)(\d{1,2})(?: ?päivänä)? (${allMonthPattern}) (\d{4})(?!\d)`,
  'gi',
);
const leadingStartDatePattern = new RegExp(
  String.raw`^(?:(?:kuitenkin|dock) )?(?:(?:jo|vasta|redan|först) )?(?:den )?(?:(\d{1,2})\.(\d{1,2})\.(\d{4})(?!\s*\/|\d)|(\d{1,2})(?: ?päivänä)? (${allMonthPattern}) (\d{4})(?!\d))`,
  'i',
);

const commencementPredicate =
  /\b(?:tulee|tulevat)\b[^.!?]{0,50}(?<![\p{L}\d])voimaan(?![\p{L}])|\bträder\b(?:[^.!?]|(?<=\b(?:avd|kap|mom|st))\.){0,50}\bi kraft(?![\p{L}\d])/giu;
const commencementException = /\b(?:kuitenkin|dock|paitsi|utom)\b/iu;
const finnishSubordinateBefore =
  /\b(?:kunnes|jonka\s+aikana|jolloin|ennen\s+kuin)\b[^.!?,;]{0,80}$/iu;
const finnishSubordinateAfter = /^\s+(?:tullessa|tultua)\b/iu;
const swedishSubordinateBefore =
  /(?:(?<![\p{L}\d])(?:innan|när|då|den dag(?:\s+då)?|under\s+vilket|medan)(?![\p{L}\d])[^.!?,;]{0,50}|\btills\b[^.!?,;]{0,70}|\bsom\s+(?:(?:inte|redan|samtidigt|senare|först|då|nu)\s+){0,2})$/iu;

const finnishDecree =
  /voimaantulosta\s+säädetään|(?<![\p{L}\d])voimaan(?!\p{L}|\s+(?:tullessa|tultua)\b)[^.!?]{0,50}asetuksella/iu;
const swedishDecreeOrder = /\bi kraft\b(?:[^.!?]|(?<=\b(?:avd|kap|mom|st))\.){0,80}förordning/giu;
const swedishSeparateDeferral =
  /\bikraftträdandet?\b(?:[^.!?;]|(?<=\b(?:avd|kap|mom|st))\.){0,120}(?:föreskrivs|utfärdas|bestäms|stadgas|fastställs)\b/giu;
const swedishTemporalPrep =
  /(?<![\p{L}\d])(?:vid|före|efter|från|innan|dagen\s+för)(?![\p{L}\d])[^.!?,;]{0,30}$/iu;

const editorialDateGroup = String.raw`(?:den )?(?:\d{1,2}\.\d{1,2}\.\d{4}|\d{1,2}(?: ?päivänä)? (?:${allMonthPattern}) \d{4})`;
const finEditorialConfirm1 = new RegExp(
  String.raw`^Tämä (?:laki|asetus) on voimassa (?:L:n|A:n|VNA:n) \d{1,4}\/\d{4} mukaisesti (${editorialDateGroup}) alkaen$`,
  'iu',
);
const finEditorialConfirm2 = new RegExp(
  String.raw`^(?:L|A) \d{1,4}\/\d{4} (?:tuli|tulee) (?:voimaan (?:L:n|A:n|VNA:n) \d{1,4}\/\d{4} mukaisesti|(?:L:n|A:n|VNA:n) \d{1,4}\/\d{4} mukaisesti voimaan) (${editorialDateGroup})$`,
  'iu',
);
const sweEditorialConfirm = new RegExp(
  String.raw`^(?:L|F) \d{1,4}\/\d{4} (?:trädde|träder) i kraft (?:(${editorialDateGroup}) enligt (?:F|L) \d{1,4}\/\d{4}|enligt (?:F|L) \d{1,4}\/\d{4} (${editorialDateGroup}))$`,
  'iu',
);
const wholeActDeferralFin =
  /^(?:\d+\.\s+)?(?:Tämä (?:laki|asetus) tulee voimaan [^.!?;]{0,80}asetuksella|Tämän (?:lain|asetuksen) voimaantulosta säädetään\b)/iu;
const wholeActDeferralSwe =
  /^(?:\d+\.\s+)?(?:Denna (?:lag|förordning) träder i kraft [^.!?;]{0,80}(?:förordning|särskilt genom lag)|(?:Bestämmelser )?om (?:ikraftträdandet? av denna (?:lag|förordning)|denna (?:lags|förordnings) ikraftträdande) (?:föreskrivs|utfärdas|bestäms|stadgas|fastställs)\b)/iu;
const deferralProvisionSignal =
  /§|\b(?:luku|luvun|kap\.?|momentti|momentin|mom\.?|liite|liitteen|bilaga|osa|osan|avd\.?)\b/iu;
const editorialCommencementOrRepeal =
  /\b(?:voimaan|voimassa|i kraft|gäller|kumottu|kumotaan|upphävts|upphävs)\b/iu;
const transitionalInstrumentEndFin =
  /\bnojalla\s+annett(?:u|ut)\b[^.!?]{0,120}\b(?:määräys|määräykset|päätös|päätökset|lupa|luvat|hyväksyntä|hyväksynnät)\s+(?:on|ovat)\s+voimassa\b/iu;
const transitionalInstrumentEndSwe =
  /^(?:En|Ett)?\s*(?:föreskrift|föreskrifter|beslut|tillstånd|godkännande|godkännanden)\s+som\s+(?:meddelats|utfärdats|beviljats)\b[^.!?]{0,160}\bmed\s+stöd\s+av\b/iu;
const nonStartClauseBoundary =
  /(?<![\p{L}\d])(?:sovelletaan|tillämpas|kumotaan|kumoutuu|kumoutuvat|upphävs|upphäves|upphävas|upphäver|viimeistään|senast|siten,?\s+että|så,?\s+att)(?![\p{L}\d])/giu;
const insidePredicateClosing =
  /^\s*(?:(?:kuitenkin|jo|vasta|dock|redan|först)\s+)?(?:voimaan|i kraft)$/iu;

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

const generalStatementOpener = /^(?:\d+\.\s+)?(?:Tämä (?:laki|asetus)|Denna (?:lag|förordning))\b/i;
const generalRestOpener =
  /^(?:Muilta osin tämä (?:laki|asetus)|(?:Till övriga delar|I övrigt) träder denna (?:lag|förordning))\b/i;
const generalEndOpener =
  /^(?:\d+\.\s+)?(?:Tämä (?:laki|asetus)|Denna (?:lag|förordning)|Se (?:on|tulee)|Den (?:gäller|är|träder))\b/i;
const trailingActCitations = /(?:\s*\(\s*\d{1,2}\.\d{1,2}\.\d{4}\s*\/\s*\d{1,4}\s*\))+\s*$/g;
const trailingApplicationClause =
  /^,?\s*(?:ja|sekä|och|samt) (?:(?:sitä|niitä|den|de) )?(?:sovelletaan|tillämpas)\b/i;
const leadingClauseConjunction = /^,?\s*(?:ja|sekä|och|samt) /i;
const trailingValidityConnector =
  /^,?\s*(?:(?:ja|sekä|och|samt) )?(?:(?:se|ne|den|de) )?(?=(?:on|ovat) (?:kuitenkin )?(?:väliaikaisesti )?voimassa\b|(?:gäller(?: dock)?|är(?: dock)? (?:temporärt )?i kraft)\b)/i;

const provisionOpenerFin =
  /^(?:(?:Lakiin|Asetukseen) väliaikaisesti (?:lisätty|lisätyt|muutettu|muutetut)|(?:Tämän )?(?:lain|asetuksen)|Sen) /i;
const provisionOpenerSwe =
  /^(?:(?:Den|De) till (?:lagen|förordningen) temporärt (?:fogade|ändrade) |(?:Bestämmelserna|Bestämmelsen) i |(?:Denna )?(?:lags|lagens|förordnings|förordningens) |Lagens |Förordningens )/i;
const provisionTrailerSwe = / i denna (?:lag|förordning)$/i;
const provisionListSeparator = /\s*,\s*| (?:ja|sekä|och|samt) /i;
const chapterItemPrefix = new RegExp(String.raw`^(${provisionIdentifier}) (?:luvun|kap\.?) `, 'i');
const wholeChapterItem = new RegExp(
  String.raw`^(${provisionIdentifier}) (?:luku|luvun|kap\.?)$`,
  'i',
);
const sectionRangeItem = /^([1-9]\d*)\s*[–-]\s*([1-9]\d*)\s*§(?::n)?$/i;
const suffixedSectionRangeItem =
  /^([1-9]\d*)\s*([a-z])\s*[–-]\s*(?:([1-9]\d*)\s*)?([a-z])\s*§(?::n)?$/i;
const sectionSubsectionItem = new RegExp(
  String.raw`^(${provisionIdentifier})\s*§(?::n)? ([1-9]\d*)(?: (momentti|momentin|mom\.?))?$`,
  'i',
);
const sectionSubsectionWithItem = new RegExp(
  String.raw`^(${provisionIdentifier})\s*§(?::n)? ([1-9]\d*) (?:momentin|mom\.?) ([1-9]\d*(?:\s*[–-]\s*[1-9]\d*)?)(?: (kohta|kohdat|kohdan|kohtien|punkt|punkten|punkterna))?$`,
  'i',
);
const sectionWithItem = new RegExp(
  String.raw`^(${provisionIdentifier})\s*§(?::n)? ([1-9]\d*(?:\s*[–-]\s*[1-9]\d*)?) (?:kohta|kohdat|kohdan|kohtien|punkt|punkten|punkterna)$`,
  'i',
);
const bareSectionItem = new RegExp(`^(${provisionIdentifier})$`, 'i');
const bareSubsecItem = /^([1-9]\d*)$/;
const closingSubsecItem = /^([1-9]\d*) (?:momentti|momentin|mom\.?)$/i;
const closingItemToken =
  /^([1-9]\d*(?:\s*[–-]\s*[1-9]\d*)?) (?:kohta|kohdat|kohdan|kohtien|punkt|punkten|punkterna)$/i;
const partQualifiedScope = /\b(?:[IVX]+\s+(?:osan|osa|avd\.?)|\d+\s+osan)\b/u;
const finObligationSubject = new RegExp(
  String.raw`^(?:(?:Tämän )?(?:lain|asetuksen)|Sen)\s+(?:(?<chp>${provisionIdentifier})\s+luvun\s+)?(?<sec>${provisionIdentifier})\s*§:ssä(?:\s+(?<subsec>[1-9]\d*)\s+momentissa)?\s+(?:säädetty|tarkoitettu)\b[^.!?]{0,160}\b(?:velvollisuus|oikeus|vaatimus|kielto|rajoitus|menettely)\b[^.!?]{0,120}$`,
  'iu',
);
const sweObligationSubject = new RegExp(
  String.raw`^(?:Den|Det)\s+(?:skyldighet|rätt|krav|förbud|begränsning|förfarande)\b[^.!?]{0,160}\benligt\s+(?:(?<chp>${provisionIdentifier})\s+kap\.?\s+)?(?<sec>${provisionIdentifier})\s*§(?:\s+(?<subsec>[1-9]\d*)\s+mom\.?)?(?:\s+i\s+denna\s+(?:lag|förordning))?$`,
  'iu',
);
const annexWordPattern =
  /(?<![\p{L}\d])(?:(?<finSg>liit(?:e|että|t(?:een|eeseen|eessä|eestä|eellä|eeltä|eelle)))|(?<finPl>liitt(?:eet|eiden|eitten|eitä|eisiin|eissä|eistä|eillä|eiltä|eille))|(?<sweSg>bilag(?:a|an|as|ans))|(?<swePl>bilag(?:or|orna|ors|ornas)))(?![\p{L}\d])/giu;
const annexTokenSticky = /[1-9]\d*(?:\.\d+)*[a-z]?(?=$|[\s.,:;–—-])/iuy;
const annexRangeDashSticky = /[ \t]*[-–—][ \t]*/uy;
const annexListSepSticky = /(?:[ \t]*,[ \t]*|[ \t]+(?:ja|sekä|och|samt)[ \t]+)/iuy;
const annexFailClosedTrailerSticky =
  /(?:[ \t]+(?:tai|eller|ym|jne|etc|osv)(?![\p{L}\d])|[ \t]+m\.?[ \t]*fl\.?(?![\p{L}\d])|[ \t]*[-–—])/iuy;
const plainPositiveInteger = /^[1-9]\d*$/;
const maxAnnexRangeSpan = 50;
const nonAnnexProvisionWord = /§|\b(?:luku|luvun|kap\.?|osa|osan|avd\.?)\b/iu;
const finSeparateDeferralSubject = /^(.*)\bvoimaantulosta\s+säädetään\b/iu;
const sweSeparateDeferralSubject =
  /^(?:Bestämmelser\s+)?om\s+ikraftträdandet?\s+av\s+(.+?)\s+(?:föreskrivs|utfärdas|bestäms|stadgas|fastställs)\b/iu;

function parseWholeSectionRange(
  text: string,
  start: number,
  end: number,
  allowGenitive = false,
): string | undefined {
  let e = end;
  if (
    allowGenitive &&
    e - start >= 2 &&
    text.charCodeAt(e - 2) === 58 &&
    (text.charCodeAt(e - 1) === 110 || text.charCodeAt(e - 1) === 78)
  ) {
    e -= 2;
  }
  const sectionMarkEnd = e;
  while (e > start && text.charCodeAt(e - 1) === 167) e--;
  if (e === sectionMarkEnd || sectionMarkEnd - e > 2) return undefined;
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
  return normalized ? normalized.split(/(?<=[.!?]) (?=\(?[A-ZÅÄÖ])/u) : [];
}

function commencementStatements(block: Element): string[] {
  return desc(block, 'p').flatMap((paragraph) => splitCommencementStatements(plain(paragraph)));
}

function commencementEditorialNotes(block: Element): string[] {
  return desc(block, 'block').flatMap((node) => splitCommencementStatements(plain(node)));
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
  if (
    lower.includes('voimaan') &&
    (lower.includes('säädetään') || lower.includes('asetuksella')) &&
    finnishDecree.test(normalized)
  )
    return true;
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
  if (
    normalized.length <= 400 &&
    ((lower.includes('nojalla') && transitionalInstrumentEndFin.test(normalized)) ||
      (lower.includes('med stöd av') && transitionalInstrumentEndSwe.test(normalized)))
  ) {
    return [];
  }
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
  const byNumericSection = new Map<number, Set<string>>();
  const byChapterNumericSection = new Map<string, Set<string>>();
  let hasParts = false;
  const add = <K>(map: Map<K, Set<string>>, key: K, value: string) => {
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
        const numPrefix = /^(\d+)/.exec(secId)?.[1];
        const chp = /(?:^|__)chp_([^_]+)__/iu.exec(path)?.[1];
        const chpId = chp ? normalizeIdentifier(chp) : undefined;
        if (chpId) add(byChapterSection, `${chpId}:${secId}`, path);
        if (numPrefix) {
          const num = Number(numPrefix);
          add(byNumericSection, num, secId);
          if (chpId) add(byChapterNumericSection, `${chpId}:${num}`, secId);
        }
      }
    }
    for (const child of children(node)) visit(child);
  };
  if (body) visit(body);
  let hasDuplicateSections = false;
  for (const paths of bySection.values()) {
    if (paths.size > 1) {
      hasDuplicateSections = true;
      break;
    }
  }
  return {
    hasParts,
    hasDuplicateSections,
    byChapter,
    byChapterSection,
    bySection,
    byNumericSection,
    byChapterNumericSection,
  };
}

/** Return resolved path string, `null` when absent-but-unambiguous, or `undefined` when ambiguous. */
function resolveChapterPath(
  chapter: string,
  index: SectionIndex | undefined,
): string | null | undefined {
  if (!index) return `chp_${chapter}`;
  const chapters = index.byChapter.get(chapter);
  if (chapters && chapters.size > 1) return undefined;
  if (chapters && chapters.size === 1) {
    return chapters.values().next().value;
  }
  if (!index.hasParts && index.byChapter.size > 0) {
    return `chp_${chapter}`;
  }
  return index.hasParts ? undefined : null;
}

/** Return resolved path string, `null` when absent-but-unambiguous, or `undefined` when ambiguous. */
function resolveScopedTarget(
  chapter: string | undefined,
  section: string,
  subsection: number | undefined,
  index: SectionIndex | undefined,
): string | null | undefined {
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
      if (chapters && chapters.size > 1) return undefined;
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
        return index.hasParts ? undefined : null;
      }
    }
  } else {
    const matches = index.bySection.get(section);
    if (matches && matches.size > 1) return undefined;
    if (matches && matches.size === 1) {
      sectionPath = matches.values().next().value;
    } else {
      return index.hasDuplicateSections ? undefined : null;
    }
  }
  if (!sectionPath) return undefined;
  return subsection !== undefined ? `${sectionPath}__subsec_${subsection}` : sectionPath;
}

type ScopeHandlers = {
  onChapter: (chapter: string) => boolean;
  onSection: (
    chapter: string | undefined,
    section: string,
    subsection: number | undefined,
    isItem: boolean,
  ) => boolean;
};

const hasConjunctionSeparator = / (?:ja|sekä|och|samt) /i;
const maxSectionRangeSpan = 100;

function hasPartQualifiedScope(text: string): boolean {
  return (
    (text.includes('osa') ||
      text.includes('avd') ||
      text.includes('OSA') ||
      text.includes('AVD')) &&
    partQualifiedScope.test(text)
  );
}

function parseProvisionScope(
  subject: string,
  index: SectionIndex | undefined,
  handlers: ScopeHandlers,
  options: { allowGenitive?: boolean; allowUnresolvedShapes?: boolean } = {},
): boolean {
  let stripped = subject.trim();
  if (!stripped || hasPartQualifiedScope(stripped)) return false;
  const firstCode = stripped.charCodeAt(0);
  if (firstCode < 48 || firstCode > 57) {
    stripped = stripped.replace(provisionOpenerFin, '').replace(provisionOpenerSwe, '').trim();
  }
  if (stripped.length > 10 && stripped.includes(' i ')) {
    stripped = stripped.replace(provisionTrailerSwe, '').trim();
  }
  if (!stripped) return false;

  const allowGenitive = Boolean(options.allowGenitive);
  const allowUnresolvedShapes = Boolean(options.allowUnresolvedShapes);
  let chapter: string | undefined;
  const pendingSections: { chapter: string | undefined; section: string }[] = [];
  let pendingSubsecOwner: { chapter: string | undefined; section: string } | undefined;
  const pendingSubsecs: number[] = [];
  let pendingItemOwner:
    | { chapter: string | undefined; section: string; subsection?: number | undefined }
    | undefined;
  let emitted = 0;
  let lastFastChapter: string | undefined;
  let lastFastSection: string | undefined;

  const emitChapter = (itemChapter: string): boolean => {
    lastFastSection = undefined;
    if (!handlers.onChapter(itemChapter)) return false;
    emitted++;
    return true;
  };

  const emitSection = (
    itemChapter: string | undefined,
    section: string,
    subsection?: number,
    isItem = false,
  ): boolean => {
    if (!handlers.onSection(itemChapter, section, subsection, isItem)) return false;
    emitted++;
    return true;
  };

  const flushPendingSections = (): boolean => {
    for (const pending of pendingSections) {
      if (!emitSection(pending.chapter, pending.section)) return false;
    }
    pendingSections.length = 0;
    return true;
  };

  const emitNumericRange = (
    itemChapter: string | undefined,
    startNum: number,
    endNum: number,
  ): boolean => {
    if (
      !Number.isSafeInteger(startNum) ||
      !Number.isSafeInteger(endNum) ||
      startNum < 1 ||
      endNum < startNum ||
      endNum - startNum > maxSectionRangeSpan
    )
      return false;
    for (let n = startNum; n <= endNum; n++) {
      if (!emitSection(itemChapter, String(n))) return false;
      if (n < endNum && index) {
        const suffixed = itemChapter
          ? index.byChapterNumericSection.get(`${itemChapter}:${n}`)
          : index.byNumericSection.get(n);
        if (suffixed) {
          const base = String(n);
          for (const secId of suffixed) {
            if (secId !== base && !emitSection(itemChapter, secId)) return false;
          }
        }
      }
    }
    return true;
  };

  const handleSegment = (text: string, segStart: number, segEnd: number): boolean => {
    let start = segStart;
    let end = segEnd;
    while (start < end && text.charCodeAt(start) === 32) start++;
    while (end > start && text.charCodeAt(end - 1) === 32) end--;
    if (start >= end) return false;

    // Strip Swedish repeated preposition `i ` on subsequent segments (e.g. `samt i 17 och 262 a §`).
    if (
      end - start >= 3 &&
      (text.charCodeAt(start) === 105 || text.charCodeAt(start) === 73) &&
      text.charCodeAt(start + 1) === 32 &&
      text.charCodeAt(start + 2) >= 49 &&
      text.charCodeAt(start + 2) <= 57
    ) {
      start += 2;
    }

    if (pendingItemOwner) {
      const part = text.slice(start, end);
      if (closingItemToken.test(part)) {
        const owner = pendingItemOwner;
        pendingItemOwner = undefined;
        return emitSection(owner.chapter, owner.section, owner.subsection, true);
      }
      if (bareSubsecItem.test(part)) return true;
      return false;
    }

    if (pendingSubsecOwner) {
      const part = text.slice(start, end);
      const closing = closingSubsecItem.exec(part);
      if (closing?.[1]) {
        const num = Number(closing[1]);
        if (!Number.isSafeInteger(num)) return false;
        pendingSubsecs.push(num);
        for (const subsection of pendingSubsecs) {
          if (!emitSection(pendingSubsecOwner.chapter, pendingSubsecOwner.section, subsection))
            return false;
        }
        pendingSubsecOwner = undefined;
        pendingSubsecs.length = 0;
        return true;
      }
      if (allowUnresolvedShapes && closingItemToken.test(part)) {
        const owner = pendingSubsecOwner;
        pendingSubsecOwner = undefined;
        pendingSubsecs.length = 0;
        return emitSection(owner.chapter, owner.section, undefined, true);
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
        if (pendingSections.length > 0 && !flushPendingSections()) return false;
        if (fastSection === lastFastSection && chapter === lastFastChapter) return true;
        lastFastChapter = chapter;
        lastFastSection = fastSection;
        return emitSection(chapter, fastSection);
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

    if (allowUnresolvedShapes && !chpMatch) {
      const wholeChp = wholeChapterItem.exec(rest);
      if (wholeChp?.[1]) {
        if (pendingSections.length > 0) return false;
        const chpId = fastNormalizeId(wholeChp[1]);
        chapter = chpId;
        return emitChapter(chpId);
      }
    }

    const lastChar = rest.charCodeAt(rest.length - 1);
    const endsWithSectionOrGenitive =
      lastChar === 167 ||
      (allowGenitive &&
        rest.length >= 3 &&
        rest.charCodeAt(rest.length - 3) === 167 &&
        rest.charCodeAt(rest.length - 2) === 58 &&
        (lastChar === 110 || lastChar === 78));

    if (endsWithSectionOrGenitive) {
      const section = parseWholeSectionRange(rest, 0, rest.length, allowGenitive);
      if (section) {
        if (!flushPendingSections()) return false;
        return emitSection(chapter, section);
      }
      if (allowUnresolvedShapes) {
        const numRange = sectionRangeItem.exec(rest);
        if (numRange?.[1] && numRange[2]) {
          if (!flushPendingSections()) return false;
          return emitNumericRange(chapter, Number(numRange[1]), Number(numRange[2]));
        }
        const sufRange = suffixedSectionRangeItem.exec(rest);
        if (sufRange?.[1] && sufRange[2] && sufRange[4]) {
          if (sufRange[3] && sufRange[3] !== sufRange[1]) return false;
          const fromCode = sufRange[2].toLowerCase().charCodeAt(0);
          const toCode = sufRange[4].toLowerCase().charCodeAt(0);
          if (toCode < fromCode) return false;
          if (!flushPendingSections()) return false;
          for (let code = fromCode; code <= toCode; code++) {
            if (!emitSection(chapter, `${sufRange[1]}${String.fromCharCode(code)}`)) return false;
          }
          return true;
        }
      }
      return false;
    }

    if (allowUnresolvedShapes) {
      const subItemMatch = sectionSubsectionWithItem.exec(rest);
      if (subItemMatch?.[1] && subItemMatch[2]) {
        if (!flushPendingSections()) return false;
        const section = fastNormalizeId(subItemMatch[1]);
        const subsection = Number(subItemMatch[2]);
        if (!Number.isSafeInteger(subsection)) return false;
        if (subItemMatch[4]) {
          return emitSection(chapter, section, subsection, true);
        }
        pendingItemOwner = { chapter, section, subsection };
        return true;
      }
      const secItemMatch = sectionWithItem.exec(rest);
      if (secItemMatch?.[1]) {
        if (!flushPendingSections()) return false;
        return emitSection(chapter, fastNormalizeId(secItemMatch[1]), undefined, true);
      }
    }

    const subsecMatch = sectionSubsectionItem.exec(rest);
    if (subsecMatch?.[1] && subsecMatch[2]) {
      if (!flushPendingSections()) return false;
      const section = fastNormalizeId(subsecMatch[1]);
      const subsection = Number(subsecMatch[2]);
      if (!Number.isSafeInteger(subsection)) return false;
      if (subsecMatch[3]) {
        return emitSection(chapter, section, subsection);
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

  return (
    pendingSections.length === 0 &&
    pendingSubsecOwner === undefined &&
    pendingItemOwner === undefined &&
    emitted > 0
  );
}

function parseExactDate(raw: string): string | undefined {
  const trimmed = raw.trim().replace(/^den /i, '');
  if (trimmed.length > 40) return undefined;
  const matches = extractDateMatches(trimmed);
  return matches.length === 1 && matches[0]?.index === 0 && matches[0].end === trimmed.length
    ? matches[0].date
    : undefined;
}

function parseWholeActEditorialConfirmation(rawText: string): string | undefined {
  const trimmed = rawText.trim();
  if (trimmed.length > 180) return undefined;
  const unwrapped =
    trimmed.startsWith('(') && trimmed.endsWith(')') ? trimmed.slice(1, -1).trim() : trimmed;
  const clean = unwrapped.endsWith('.') ? unwrapped.slice(0, -1).trim() : unwrapped;
  const m1 = finEditorialConfirm1.exec(clean);
  if (m1?.[1]) return parseExactDate(m1[1]);
  const m2 = finEditorialConfirm2.exec(clean);
  if (m2?.[1]) return parseExactDate(m2[1]);
  const m3 = sweEditorialConfirm.exec(clean);
  if (m3?.[1] || m3?.[2]) return parseExactDate(m3[1] ?? m3[2] ?? '');
  return undefined;
}

function isWholeActDeferral(statement: AnalyzedStatement): boolean {
  if (!statement.decree) return false;
  if (statement.validityEnds.length > 0) return false;
  if (statement.predicates.length > 1) return false;
  if (commencementException.test(statement.text)) return false;
  if (datesFor(statement).length > 0) return false;
  if (deferralProvisionSignal.test(statement.text)) return false;
  return wholeActDeferralFin.test(statement.text) || wholeActDeferralSwe.test(statement.text);
}

function canResolveWholeActDeferral(
  analyzed: readonly AnalyzedStatement[],
  editorialNotes: readonly string[],
  starts: readonly string[],
  ends: readonly string[],
): boolean {
  if (starts.length !== 1 || ends.length > 0) return false;
  if (!analyzed.some((statement) => statement.decree)) return false;
  const recordedStart = sourceDate.safeParse(starts[0]).data;
  if (!recordedStart) return false;
  let deferralCount = 0;
  for (const statement of analyzed) {
    const editorialDate = parseWholeActEditorialConfirmation(statement.text);
    if (editorialDate) {
      if (editorialDate !== recordedStart) return false;
      continue;
    }
    if (statement.validityEnds.length > 0) return false;
    if (statement.predicates.length > 0 || statement.decree) {
      if (!isWholeActDeferral(statement)) return false;
      deferralCount++;
    }
  }
  if (deferralCount !== 1) return false;
  for (const note of editorialNotes) {
    const editorialDate = parseWholeActEditorialConfirmation(note);
    if (editorialDate) {
      if (editorialDate !== recordedStart) return false;
      continue;
    }
    if (editorialCommencementOrRepeal.test(note)) return false;
  }
  return true;
}

function readSticky(pattern: RegExp, text: string, pos: number): RegExpExecArray | null {
  pattern.lastIndex = pos;
  return pattern.exec(text);
}

/**
 * Parse every annex number (including lists and contiguous integer ranges) following each
 * Finnish/Swedish annex word in a fallback subject, returning `undefined` (fail closed) on
 * any unbounded, non-integer-range, oversized-range, or incomplete plural reference.
 */
function parseAnnexScopes(subject: string): string[] | undefined {
  const words = [...subject.matchAll(annexWordPattern)];
  if (!words.length) return undefined;
  const numbers: string[] = [];

  for (let w = 0; w < words.length; w++) {
    const word = words[w];
    if (!word || word.index === undefined) return undefined;
    const isPlural = Boolean(word.groups?.finPl || word.groups?.swePl);
    const nextWordIndex = words[w + 1]?.index;

    let pos = word.index + word[0].length;
    const wsStart = pos;
    while (pos < subject.length && subject.charCodeAt(pos) === 32) pos++;
    if (pos === wsStart) return undefined;

    let countForWord = 0;
    for (;;) {
      const tokMatch = readSticky(annexTokenSticky, subject, pos);
      if (!tokMatch) return undefined;
      const startTok = tokMatch[0];
      pos += startTok.length;

      const dashMatch = readSticky(annexRangeDashSticky, subject, pos);
      if (dashMatch) {
        pos += dashMatch[0].length;
        const endMatch = readSticky(annexTokenSticky, subject, pos);
        if (!endMatch) return undefined;
        const endTok = endMatch[0];
        if (!plainPositiveInteger.test(startTok) || !plainPositiveInteger.test(endTok)) {
          return undefined;
        }
        const startNum = Number(startTok);
        const endNum = Number(endTok);
        if (endNum < startNum || endNum - startNum > maxAnnexRangeSpan) return undefined;
        pos += endTok.length;
        for (let n = startNum; n <= endNum; n++) {
          numbers.push(String(n));
          countForWord++;
        }
      } else {
        numbers.push(startTok.toLowerCase());
        countForWord++;
      }

      const sepMatch = readSticky(annexListSepSticky, subject, pos);
      if (sepMatch) {
        const afterSep = pos + sepMatch[0].length;
        if (nextWordIndex !== undefined && afterSep === nextWordIndex) {
          break;
        }
        if (readSticky(annexTokenSticky, subject, afterSep)) {
          pos = afterSep;
          continue;
        }
        return undefined;
      }

      if (readSticky(annexFailClosedTrailerSticky, subject, pos)) {
        return undefined;
      }
      break;
    }

    if (isPlural && countForWord < 2) return undefined;
  }

  return numbers.length > 0 ? numbers : undefined;
}

function parseFallbackUnresolvedSubject(
  rawSubject: string,
  index: SectionIndex | undefined,
  addUnresolved: (scope: UnresolvedScope) => void,
): boolean {
  const subject = rawSubject.trim();
  if (!subject || subject.length > 400 || hasPartQualifiedScope(subject)) return false;

  // 1. Obligation-scoped prose subject naming a single provision (e.g. 746/2012 163/2024 FIN + SWE).
  if (subject.includes('§')) {
    const firstSec = subject.indexOf('§');
    if (subject.indexOf('§', firstSec + 1) === -1) {
      const obligation = finObligationSubject.exec(subject) ?? sweObligationSubject.exec(subject);
      if (obligation?.groups?.sec) {
        const chapter = obligation.groups.chp ? fastNormalizeId(obligation.groups.chp) : undefined;
        const section = fastNormalizeId(obligation.groups.sec);
        const subsection = obligation.groups.subsec ? Number(obligation.groups.subsec) : undefined;
        const resolved = resolveScopedTarget(chapter, section, subsection, index);
        if (resolved === undefined) return false;
        addUnresolved({
          kind: 'section',
          ...(chapter !== undefined && { chapter }),
          section,
          ...(subsection !== undefined && { subsection }),
          ...(resolved !== null && { path: resolved }),
        });
        return true;
      }
    }
    return false;
  }

  // 2. Annex-scoped subject (e.g. 729/2018 556/2023 FIN + SWE, 1022/2006 1308/2015 FIN + SWE).
  if (nonAnnexProvisionWord.test(subject)) return false;
  const lower = subject.toLowerCase();
  if (!lower.includes('liit') && !lower.includes('bilag')) return false;

  const annexNumbers = parseAnnexScopes(subject);
  if (!annexNumbers) return false;
  for (const number of annexNumbers) {
    addUnresolved({ kind: 'annex', number });
  }
  return true;
}

function stripTrailingActCitations(statement: string): string {
  const trimmed = statement.trim();
  return trimmed.endsWith(')') ? trimmed.replace(trailingActCitations, '').trim() : trimmed;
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
  startDates?: string[] | undefined;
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

/** Linear two-pointer extraction of real calendar start dates in one commencement statement. */
function startDatesForStatement(statement: AnalyzedStatement): string[] {
  if (statement.startDates) return statement.startDates;
  if (!statement.predicates.length || parseWholeActEditorialConfirmation(statement.text)) {
    statement.startDates = [];
    return statement.startDates;
  }
  const dates = datesFor(statement);
  if (!dates.length) {
    statement.startDates = [];
    return statement.startDates;
  }

  const stopIndices: number[] = [];
  for (const match of statement.text.matchAll(nonStartClauseBoundary)) {
    if (match.index !== undefined) stopIndices.push(match.index);
  }

  const predicates = statement.predicates;
  const validityEnds = statement.validityEnds;
  let pIdx = 0;
  let lastPredStart = -1;
  let lastPredEnd = -1;
  let veIdx = 0;
  let lastVeIndex = -1;
  let stopIdx = 0;
  let lastStopIndex = -1;
  const result: string[] = [];

  for (const d of dates) {
    while (pIdx < predicates.length && (predicates[pIdx]?.index ?? 0) <= d.index) {
      lastPredStart = predicates[pIdx]?.index ?? lastPredStart;
      lastPredEnd = predicates[pIdx]?.end ?? lastPredEnd;
      pIdx++;
    }
    while (veIdx < validityEnds.length && (validityEnds[veIdx]?.index ?? 0) <= d.index) {
      lastVeIndex = validityEnds[veIdx]?.index ?? lastVeIndex;
      veIdx++;
    }
    while (stopIdx < stopIndices.length && (stopIndices[stopIdx] ?? 0) < d.index) {
      lastStopIndex = stopIndices[stopIdx] ?? lastStopIndex;
      stopIdx++;
    }
    if (lastPredStart < 0) continue;
    if (
      d.end <= lastPredEnd &&
      !insidePredicateClosing.test(statement.text.slice(d.end, lastPredEnd))
    ) {
      continue;
    }
    const prevVe = veIdx > 0 ? validityEnds[veIdx - 1] : undefined;
    if (prevVe && d.index >= prevVe.index && d.end <= prevVe.end) continue;
    if (lastVeIndex >= lastPredStart) continue;
    if (lastStopIndex >= lastPredStart) continue;
    result.push(d.date);
  }
  statement.startDates = result;
  return result;
}

function otherStartsFromAnalyzed(
  analyzed: readonly AnalyzedStatement[],
  starts: readonly string[],
): string[] | undefined {
  const recorded = new Set(starts);
  const extra = new Set<string>();
  for (const statement of analyzed) {
    for (const date of startDatesForStatement(statement)) {
      if (!recorded.has(date)) extra.add(date);
    }
  }
  return extra.size ? [...extra].sort() : undefined;
}

type ScopedRecorder = {
  recordChapter: (
    chapter: string,
    date: string,
    end: string | undefined,
    fromEndOnly: boolean,
  ) => boolean;
  recordSection: (
    chapter: string | undefined,
    section: string,
    subsection: number | undefined,
    isItem: boolean,
    date: string,
    end: string | undefined,
    fromEndOnly: boolean,
  ) => boolean;
};

function parseScopedStartClauses(
  clauseText: string,
  predicates: readonly PredicateMatch[],
  dates: readonly DateMatch[],
  ends: readonly ValidityEndMatch[],
  index: SectionIndex | undefined,
  recorder: ScopedRecorder,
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

    const scopeOk = parseProvisionScope(
      subject,
      index,
      {
        onChapter: (chp) => recorder.recordChapter(chp, startDate, endDate, false),
        onSection: (chp, sec, subsec, isItem) =>
          recorder.recordSection(chp, sec, subsec, isItem, startDate, endDate, false),
      },
      { allowUnresolvedShapes: true },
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
  recorder: ScopedRecorder,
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
    const scopeOk = parseProvisionScope(
      subject,
      index,
      {
        onChapter: (chp) => recorder.recordChapter(chp, generalDate, endDate, true),
        onSection: (chp, sec, subsec, isItem) =>
          recorder.recordSection(chp, sec, subsec, isItem, generalDate, endDate, true),
      },
      { allowUnresolvedShapes: true },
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

type ScopedAnalysis = {
  scoped_dates?: ScopedDate[] | undefined;
  unresolved_scopes?: UnresolvedScope[] | undefined;
};

function unresolvedScopeKey(scope: UnresolvedScope): string {
  if (scope.kind === 'annex') return `annex:${scope.number ?? ''}`;
  if (scope.kind === 'chapter') return `chp:${scope.chapter}:${scope.path ?? ''}`;
  return `sec:${scope.chapter ?? ''}:${scope.section}:${scope.subsection ?? ''}:${scope.path ?? ''}`;
}

function scopedAnalysisFromAnalyzed(
  analyzed: readonly AnalyzedStatement[],
  index: SectionIndex | undefined,
): ScopedAnalysis | undefined {
  const relevant = analyzed.filter(
    (statement) =>
      statement.predicates.length > 0 || statement.validityEnds.length > 0 || statement.decree,
  );
  if (relevant.length < 2) return undefined;

  let generalIndex = -1;
  for (let i = 0; i < relevant.length; i++) {
    const stmt = relevant[i];
    if (!stmt) continue;
    const isGeneral =
      (i === 0 && generalStatementOpener.test(stmt.text)) || generalRestOpener.test(stmt.text);
    if (!isGeneral) continue;
    if (generalIndex !== -1) return undefined;
    generalIndex = i;
  }
  if (generalIndex === -1) return undefined;

  const general = relevant[generalIndex];
  if (
    !general ||
    general.decree ||
    commencementException.test(general.text) ||
    general.predicates.length !== 1 ||
    general.validityEnds.length > 0
  )
    return undefined;

  const generalDates = datesFor(general);
  const generalDate = generalDates[0]?.date;
  if (!generalDate || generalDates.length !== 1) return undefined;

  const exceptions = relevant.filter((_, i) => i !== generalIndex);

  const byPath = new Map<string, ScopedDate>();
  const unresolvedByKey = new Map<string, UnresolvedScope>();
  const unresolvedPaths = new Set<string>();

  const addUnresolved = (scope: UnresolvedScope) => {
    const key = unresolvedScopeKey(scope);
    if (!unresolvedByKey.has(key)) unresolvedByKey.set(key, scope);
    if (scope.kind !== 'annex' && scope.path) {
      unresolvedPaths.add(scope.path);
      byPath.delete(scope.path);
    }
  };

  const unresolvedHandlers: ScopeHandlers = {
    onChapter(chapter) {
      const res = resolveChapterPath(chapter, index);
      if (res === undefined) return false;
      addUnresolved({
        kind: 'chapter',
        chapter,
        ...(res !== null && { path: res }),
      });
      return true;
    },
    onSection(chapter, section, subsection) {
      const res = resolveScopedTarget(chapter, section, subsection, index);
      if (res === undefined) return false;
      addUnresolved({
        kind: 'section',
        ...(chapter !== undefined && { chapter }),
        section,
        ...(subsection !== undefined && { subsection }),
        ...(res !== null && { path: res }),
      });
      return true;
    },
  };

  const recordResolved = (
    path: string,
    date: string,
    end: string | undefined,
    fromEndOnly: boolean,
  ): boolean => {
    if (unresolvedPaths.has(path)) return true;
    const existing = byPath.get(path);
    if (!existing) {
      if (end && end < date) return false;
      byPath.set(path, end ? { path, date, end } : { path, date });
      return true;
    }
    if (fromEndOnly) {
      if ((end && end < existing.date) || (existing.end && existing.end !== end)) return false;
      existing.end = end;
      return true;
    }
    if (
      existing.date !== date ||
      (end && (end < existing.date || (existing.end && existing.end !== end)))
    ) {
      return false;
    }
    if (end) existing.end = end;
    return true;
  };

  const scopedRecorder: ScopedRecorder = {
    recordChapter(chapter, date, end, fromEndOnly) {
      const path = resolveChapterPath(chapter, index);
      if (path === undefined) return false;
      if (path === null) {
        addUnresolved({ kind: 'chapter', chapter });
        return true;
      }
      if (!recordResolved(path, date, end, fromEndOnly)) {
        addUnresolved({ kind: 'chapter', chapter, path });
      }
      return true;
    },
    recordSection(chapter, section, subsection, isItem, date, end, fromEndOnly) {
      const path = resolveScopedTarget(chapter, section, subsection, index);
      if (path === undefined) return false;
      if (isItem || path === null) {
        const key = `sec:${chapter ?? ''}:${section}:${subsection ?? ''}:${path ?? ''}`;
        if (!unresolvedByKey.has(key)) {
          addUnresolved({
            kind: 'section',
            ...(chapter !== undefined && { chapter }),
            section,
            ...(subsection !== undefined && { subsection }),
            ...(path !== null && { path }),
          });
        }
        return true;
      }
      if (!recordResolved(path, date, end, fromEndOnly)) {
        const key = `sec:${chapter ?? ''}:${section}:${subsection ?? ''}:${path}`;
        if (!unresolvedByKey.has(key)) {
          addUnresolved({
            kind: 'section',
            ...(chapter !== undefined && { chapter }),
            section,
            ...(subsection !== undefined && { subsection }),
            path,
          });
        }
      }
      return true;
    },
  };

  for (const statement of exceptions) {
    if (
      generalStatementOpener.test(statement.text) ||
      generalRestOpener.test(statement.text) ||
      generalEndOpener.test(statement.text)
    )
      return undefined;
    const clean = stripTrailingActCitations(statement.text)
      .replace(/[.!?]\s*$/u, '')
      .trim();
    const limit = clean.length;

    if (statement.decree) {
      if (isWholeActDeferral(statement)) return undefined;
      let subject: string | undefined;
      if (statement.predicates.length === 1) {
        const pred = statement.predicates[0];
        if (!pred || pred.end > limit) return undefined;
        subject = clean.slice(0, pred.index).trim();
      } else if (statement.predicates.length === 0) {
        const finMatch = finSeparateDeferralSubject.exec(clean);
        const sweMatch = !finMatch ? sweSeparateDeferralSubject.exec(clean) : null;
        subject = (finMatch?.[1] ?? sweMatch?.[1])?.trim();
      } else {
        return undefined;
      }
      if (!subject) return undefined;
      const ok =
        parseProvisionScope(subject, index, unresolvedHandlers, {
          allowGenitive: true,
          allowUnresolvedShapes: true,
        }) || parseFallbackUnresolvedSubject(subject, index, addUnresolved);
      if (!ok) return undefined;
      continue;
    }

    const hasStart = statement.predicates.length > 0;
    if (hasStart) {
      const parsed = parseScopedStartClauses(
        clean,
        statement.predicates.filter((item) => item.end <= limit),
        datesFor(statement).filter((item) => item.end <= limit),
        statement.validityEnds.filter((item) => item.end <= limit),
        index,
        scopedRecorder,
      );
      if (parsed) continue;
      // Fallback for single-predicate undated or obligation/annex-scoped start exceptions.
      if (statement.predicates.length === 1 && statement.validityEnds.length === 0) {
        const pred = statement.predicates[0];
        if (pred && pred.end <= limit) {
          let subject = clean.slice(0, pred.index).trim();
          const inv = /^Dock\s+träder\s+/i.exec(clean);
          if (inv) {
            const iKraftStart = pred.end - 'i kraft'.length;
            if (iKraftStart > inv[0].length) {
              subject = clean.slice(inv[0].length, iKraftStart).trim();
            }
          }
          const ok =
            parseProvisionScope(subject, index, unresolvedHandlers, {
              allowGenitive: false,
              allowUnresolvedShapes: true,
            }) || parseFallbackUnresolvedSubject(subject, index, addUnresolved);
          if (ok) continue;
        }
      }
      return undefined;
    }

    const endParsed = parseScopedEndClauses(
      clean,
      statement.validityEnds.filter((item) => item.end <= limit),
      generalDate,
      index,
      scopedRecorder,
    );
    if (endParsed) continue;
    if (statement.validityEnds.length === 1) {
      const ve = statement.validityEnds[0];
      if (ve && ve.end <= limit) {
        const subject = clean.slice(0, ve.index).trim();
        if (parseFallbackUnresolvedSubject(subject, index, addUnresolved)) continue;
      }
    }
    return undefined;
  }

  if (!byPath.size && !unresolvedByKey.size) return undefined;
  return {
    ...(byPath.size ? { scoped_dates: [...byPath.values()] } : {}),
    ...(unresolvedByKey.size ? { unresolved_scopes: [...unresolvedByKey.values()] } : {}),
  };
}

/** Resolve per-provision commencement exceptions and temporary end dates against `doc`'s paths. */
export function scopedDates(block: Element, doc?: Element): ScopedDate[] | undefined {
  return scopedAnalysisFromAnalyzed(
    analyzeStatements(commencementStatements(block)),
    doc ? buildSectionIndex(doc) : undefined,
  )?.scoped_dates;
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
    if (parseWholeActEditorialConfirmation(statement.text)) continue;
    sawCommencement = true;
    const dates = startDatesForStatement(statement);
    if (dates.length < statement.predicates.length) return undefined;
    for (const date of dates) {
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
  editorialNotes: readonly string[] = [],
) {
  const analyzed = analyzeStatements(paragraphs.flatMap(splitCommencementStatements));
  const resolvedWholeAct = canResolveWholeActDeferral(analyzed, editorialNotes, starts, ends);
  const analysis = resolvedWholeAct ? undefined : scopedAnalysisFromAnalyzed(analyzed, undefined);
  return {
    scoped: resolvedWholeAct ? false : hasScopedCommencementAnalyzed(analyzed),
    scoped_dates: analysis?.scoped_dates,
    unresolved_scopes: analysis?.unresolved_scopes,
    settled_from: settledDateFromAnalyzed(analyzed, starts, ends),
    other_starts: otherStartsFromAnalyzed(analyzed, starts),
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
  const blockAnalyzed = new Map<
    string,
    { statements: AnalyzedStatement[]; editorialNotes: string[] }
  >();
  const analyzedFor = (label: string, block: Element | undefined) => {
    if (!block) return;
    let cached = blockAnalyzed.get(label);
    if (!cached) {
      cached = {
        statements: analyzeStatements(commencementStatements(block)),
        editorialNotes: commencementEditorialNotes(block),
      };
      blockAnalyzed.set(label, cached);
    }
    return cached;
  };
  const rows = new Map<string, AmendmentRow>();
  for (const node of children(amendedBy, 'statuteReference')) {
    const ref = first(node, 'ref');
    const actUri = attr(ref, 'href');
    const id = actUri?.match(/^\/akn\/fi\/act\/statute\/(\d{4})\/(\d{1,4})$/);
    if (!id?.[1] || !id[2] || !actUri) continue;
    const label = `${id[1]}${id[2].padStart(4, '0')}`;
    const block = blocks.get(label);
    analyzedFor(label, block);
    const row = rows.get(label) ?? {
      act: plain(ref) || actNumber(label),
      uri: actUri,
      starts: [],
      ends: [],
      // `inForce` can hold an empty noteEditorial ahead of the reference's own note.
      note: plain(children(node, 'noteEditorial')[0]) || undefined,
      block: block && markdown(block, uri),
      scoped: false,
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
    analyzedFor(label, block);
    rows.set(label, {
      act,
      uri: `/akn/fi/act/statute/${year}/${number}`,
      starts: [],
      ends: [],
      block: markdown(block, uri),
      scoped: false,
      preparatory_works: preparatoryWorks(block, uri),
    });
  }
  for (const [label, row] of rows) {
    const cached = blockAnalyzed.get(label);
    if (!cached) continue;
    const { statements, editorialNotes } = cached;
    const resolvedWholeAct = canResolveWholeActDeferral(
      statements,
      editorialNotes,
      row.starts,
      row.ends,
    );
    row.scoped = resolvedWholeAct ? false : hasScopedCommencementAnalyzed(statements);
    if (row.scoped) {
      const analysis = scopedAnalysisFromAnalyzed(statements, index);
      row.scoped_dates = analysis?.scoped_dates;
      row.unresolved_scopes = analysis?.unresolved_scopes;
    } else {
      row.scoped_dates = undefined;
      row.unresolved_scopes = undefined;
    }
    row.settled_from = settledDateFromAnalyzed(statements, row.starts, row.ends);
    row.other_starts = otherStartsFromAnalyzed(statements, row.starts);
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
