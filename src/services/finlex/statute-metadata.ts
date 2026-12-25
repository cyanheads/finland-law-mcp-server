/**
 * @fileoverview Finlex statute metadata, amendment evidence, and version catalogs.
 * @module services/finlex/statute-metadata
 */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import type { Element } from '@xmldom/xmldom';
import { normalizeIdentifier } from './citation-grammar.js';
import { getDocument, listDocuments } from './client.js';
import { documentTitle, keywords } from './document-metadata.js';
import { pdfAvailability } from './request.js';
import { documentPath, finlexApiBase } from './routes.js';
import { sourceShapeError } from './source-shape-error.js';
import { type Language, statuteSlugs, translationSlug } from './vocabulary.js';
import { attr, children, desc, expressionUri, first, markdown, plain } from './xml.js';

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

const commencementPredicate =
  /\b(?:tulee|tulevat)\b[^.!?]{0,50}\bvoimaan\b|\bträder\b[^.!?]{0,50}\bi kraft\b/iu;
const commencementException = /\b(?:kuitenkin|dock|paitsi|utom)\b/iu;
const decreeCommencement =
  /(?:voimaantulosta säädetään|ikraftträdandet föreskrivs|\bvoimaan\b[^.!?]{0,50}asetuksella|\bi kraft\b[^.!?]{0,50}förordning)/iu;

function commencementStatements(block: Element): string[] {
  return desc(block, 'p').flatMap((paragraph) =>
    plain(paragraph).split(/(?<=[.!?])\s+(?=[A-ZÅÄÖ])/u),
  );
}

function hasScopedCommencement(block: Element): boolean {
  // An explicit exception, separate commencement, or decree can defeat the row-level date.
  // A transition that only applies previous wording to earlier facts leaves the start date intact.
  const statements = commencementStatements(block);
  const predicates = new RegExp(commencementPredicate.source, 'giu');
  const startCount = statements.reduce(
    (count, statement) => count + (statement.match(predicates)?.length ?? 0),
    0,
  );
  return (
    startCount > 1 ||
    statements.some(
      (statement) =>
        (commencementPredicate.test(statement) && commencementException.test(statement)) ||
        decreeCommencement.test(statement),
    )
  );
}

const monthsFin =
  'tammikuuta helmikuuta maaliskuuta huhtikuuta toukokuuta kesäkuuta heinäkuuta elokuuta syyskuuta lokakuuta marraskuuta joulukuuta'.split(
    ' ',
  );
const monthsSwe =
  'januari februari mars april maj juni juli augusti september oktober november december'.split(
    ' ',
  );

function textDate(statement: string): string | undefined {
  const numeric = /\b(\d{1,2})\.(\d{1,2})\.(\d{4})\b/u.exec(statement);
  const written = /\b(\d{1,2})\s+(?:päivänä\s+)?(\p{L}+)\s+(\d{4})\b/iu.exec(statement);
  const word = written?.[2]?.toLowerCase();
  const month = word ? Math.max(monthsFin.indexOf(word), monthsSwe.indexOf(word)) + 1 : 0;
  const value = numeric ?? written;
  const monthNumber = numeric?.[2] ? Number(numeric[2]) : month;
  if (!value?.[3] || !value[1] || !monthNumber) return;
  const date = `${value[3]}-${String(monthNumber).padStart(2, '0')}-${value[1].padStart(2, '0')}`;
  const parsed = Date.parse(date);
  if (Number.isFinite(parsed) && new Date(parsed).toISOString().startsWith(date)) return date;
  return undefined;
}

function scopedDates(block: Element): { path: string; date: string }[] | undefined {
  const scoped = commencementStatements(block).filter((statement) =>
    commencementPredicate.test(statement),
  );
  if (!scoped.length) return;
  const [general, ...exceptions] = scoped;
  if (
    !general ||
    !/^(?:Tämä laki|Denna lag)\b/iu.test(general) ||
    commencementException.test(general)
  )
    return;
  const result: { path: string; date: string }[] = [];
  for (const statement of exceptions) {
    const scope =
      /^(?:Lain\s+)?(\d+(?:\s*[a-z])?)\s+(?:luvun|kap\.)\s+(\d+(?:\s*[a-z])?)\s*§\s+(?:tulee|träder)\b/iu.exec(
        statement,
      );
    const date = textDate(statement);
    if (!scope?.[1] || !scope[2] || !date) return;
    result.push({
      path: `chp_${normalizeIdentifier(scope[1])}__sec_${normalizeIdentifier(scope[2])}`,
      date,
    });
  }
  return result.length ? result : undefined;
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
export function amendmentRows(doc: Element) {
  const uri = expressionUri(doc);
  const amendedBy = first(first(doc, 'meta'), 'amendedBy');
  const blocks = new Map(
    commencementBlocks(doc).map((block) => [
      attr(block, 'eId')?.match(/^entryIntoForce_(\d{8})$/)?.[1],
      block,
    ]),
  );
  const rows = new Map<
    string,
    {
      act: string;
      uri: string;
      starts: string[];
      ends: string[];
      note?: string | undefined;
      block?: string | undefined;
      scoped: boolean;
      scoped_dates?: { path: string; date: string }[] | undefined;
      preparatory_works: string[];
    }
  >();
  for (const node of children(amendedBy, 'statuteReference')) {
    const ref = first(node, 'ref');
    const actUri = attr(ref, 'href');
    const id = actUri?.match(/^\/akn\/fi\/act\/statute\/(\d{4})\/(\d{1,4})$/);
    if (!id?.[1] || !id[2] || !actUri) continue;
    const label = `${id[1]}${id[2].padStart(4, '0')}`;
    const block = blocks.get(label);
    const row = rows.get(label) ?? {
      act: plain(ref) || actNumber(label),
      uri: actUri,
      starts: [],
      ends: [],
      // `inForce` can hold an empty noteEditorial ahead of the reference's own note.
      note: plain(children(node, 'noteEditorial')[0]) || undefined,
      block: block && markdown(block, uri),
      scoped: Boolean(block && hasScopedCommencement(block)),
      scoped_dates: block && scopedDates(block),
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
    rows.set(label, {
      act,
      uri: `/akn/fi/act/statute/${year}/${number}`,
      starts: [],
      ends: [],
      block: markdown(block, uri),
      scoped: hasScopedCommencement(block),
      scoped_dates: scopedDates(block),
      preparatory_works: preparatoryWorks(block, uri),
    });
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
