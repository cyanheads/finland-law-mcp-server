/**
 * @fileoverview Finlex statute metadata, amendment evidence, and version catalogs.
 * @module services/finlex/statute-metadata
 */

import { serializationError } from '@cyanheads/mcp-ts-core/errors';
import type { Element } from '@xmldom/xmldom';
import { documentPath, getDocument, listDocuments } from './client.js';
import { attr, children, desc, expressionUri, first, markdown, plain } from './xml.js';

export type StatuteLanguage = 'fin' | 'swe';

const api = 'https://opendata.finlex.fi/finlex/avoindata/v1';
export const finlexCredit =
  'Lähde: Finlex, oikeusministeriö / Oikeusrekisterikeskus, CC BY 4.0. This server reformats Finlex material.';

export function helsinkiToday(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Helsinki' }).format(new Date());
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

export function originalReference(work: string, language: StatuteLanguage, number: string) {
  const uri = `${work.replace('/statute-consolidated/', '/statute/')}/${language}@`;
  return { statute: number, collection: 'as_enacted' as const, language, uri };
}

export async function statuteCatalog(work: string, signal: AbortSignal, translations = false) {
  const collection = translations ? 'statute-foreign-language-translation' : 'statute-consolidated';
  const prefix = `${work.replace(/\/act\/[^/]+\//u, `/act/${collection}/`)}/`;
  const [, year, number] = /\/(\d{4})\/([^/]+)$/.exec(work) ?? [];
  if (!year || !number) throw serializationError('Finlex returned an invalid statute work URI.');
  const uris = new Set<string>();
  let lastSeen: string | undefined;
  for (;;) {
    const page = await listDocuments(
      collection,
      {
        documentNumber: number,
        startYear: Number(year),
        endYear: Number(year),
        limit: 10,
        lastSeen,
      },
      signal,
    );
    for (const row of page) {
      const path = documentPath(row.akn_uri);
      if (path?.startsWith(prefix)) uris.add(path);
    }
    if (page.length < 10) return [...uris];
    const next = page.at(-1)?.akn_uri;
    if (!next || next === lastSeen)
      throw serializationError('Finlex statute pagination did not advance.');
    lastSeen = next;
  }
}

export function statuteTitle(doc: Element): string | undefined {
  return plain(first(doc, 'docTitle')) || undefined;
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

export function statuteBasics(doc: Element) {
  const meta = first(doc, 'meta');
  const property = meta && first(meta, 'proprietary');
  const force = property && children(property, 'inForce')[0];
  const references = meta && first(meta, 'references');
  const resolve = (tag: string) => {
    const id = attr(property && first(property, tag), 'refersTo')?.slice(1);
    return id && references
      ? attr(
          children(references).find((node) => attr(node, 'eId') === id),
          'showAs',
        )
      : undefined;
  };
  const authoritative = attr(meta && first(meta, 'FRBRauthoritative'), 'value');
  const inForce = attr(property && first(property, 'isInForce'), 'value');
  return {
    type: resolve('typeStatute'),
    administrative_branch: resolve('administrativeBranch'),
    authoritative: authoritative === undefined ? undefined : authoritative === 'true',
    is_in_force: inForce === undefined ? undefined : inForce === 'true',
    effective_from: attr(force && first(force, 'dateEntryIntoForce'), 'date'),
    effective_to: attr(force && first(force, 'dateInForceEnd'), 'date'),
    keywords: meta ? desc(meta, 'keyword').flatMap((node) => attr(node, 'showAs') ?? []) : [],
  };
}

export function sourceLinks(doc: Element) {
  const uri = expressionUri(doc);
  return { akn: `${api}${uri}/main.akn`, pdf: `${api}${uri}/main.pdf` };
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

function hasScopedCommencement(block: Element): boolean {
  // An explicit exception, separate commencement, or decree can defeat the row-level date.
  // A transition that only applies previous wording to earlier facts leaves the start date intact.
  const sentences = desc(block, 'p').map(plain).join(' ');
  const starts = sentences.match(
    /(?:tulevat?|tulee)\b[^.!?]{0,30}\bvoimaan|träder\b[^.!?]{0,30}\bi kraft/giu,
  );
  return (
    (starts?.length ?? 0) > 1 ||
    /(?:voimaantulosta säädetään|ikraftträdandet föreskrivs|voimaan.{0,50}asetuksella|i kraft.{0,50}förordning|(?:kuitenkin|dock|paitsi|utom)[^.!?]{0,100}(?:voimaan|i kraft)|(?:voimaan|i kraft)[^.!?]{0,70}(?:kuitenkin|dock|paitsi|utom))/iu.test(
      sentences,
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
  const statements = desc(block, 'p').flatMap((paragraph) =>
    plain(paragraph).split(/(?<=\.)\s+(?=[A-ZÅÄÖ])/u),
  );
  const scoped = statements.filter((statement) =>
    /\b(?:tulee|tulevat|träder)\b[^.!?]{0,50}\b(?:voimaan|i kraft)\b/iu.test(statement),
  );
  if (!scoped.length) return;
  const [general, ...exceptions] = scoped;
  if (
    !general ||
    !/^(?:Tämä laki|Denna lag)\b/iu.test(general) ||
    /\b(?:kuitenkin|paitsi|dock|utom)\b/iu.test(general)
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
    const id = (value: string) => value.toLowerCase().replace(/\s+/gu, '');
    result.push({ path: `chp_${id(scope[1])}__sec_${id(scope[2])}`, date });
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
  const meta = first(doc, 'meta');
  const amendedBy = meta && first(meta, 'amendedBy');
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
  for (const node of amendedBy ? children(amendedBy, 'statuteReference') : []) {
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
      note: plain(first(node, 'noteEditorial')) || undefined,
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

export async function statuteReferences(
  doc: Element,
  work: string,
  language: StatuteLanguage,
  signal: AbortSignal,
) {
  const uri = expressionUri(doc);
  const meta = first(doc, 'meta');
  const issued = meta && first(meta, 'issuedUnderThisAct');
  const corrigenda = meta
    ? desc(meta, 'corrigendum').flatMap((node) => {
        const expression = attr(node, 'href');
        const path = attr(first(node, 'ref'), 'href');
        return expression && path && /^[\w./-]+$/.test(path) && !path.split('/').includes('..')
          ? [
              {
                uri: expression,
                url: `${api}${expression}/${path}`,
                published: attr(first(node, 'datePublished'), 'date'),
              },
            ]
          : [];
      })
    : [];
  const preliminary = (source: Element) =>
    desc(source, 'hcontainer').find((node) => attr(node, 'name') === 'preliminaryWork');
  const preliminaryBlock = preliminary(doc);
  const [issuedUnder, translationUris, original] = await Promise.all([
    Promise.all(
      (issued ? desc(issued, 'ref') : []).flatMap((ref) => {
        const reference = attr(ref, 'href');
        if (!reference?.match(/^\/akn\/fi\/act\/statute-consolidated\/\d{4}\/[\w-]+$/)) return [];
        return [
          getDocument(`${reference}/${language}@latest`, signal).then((linked) => ({
            number: plain(ref),
            uri: linked ? expressionUri(linked) : reference,
            title: linked && statuteTitle(linked),
          })),
        ];
      }),
    ),
    statuteCatalog(work, signal, true),
    !preliminaryBlock && work.includes('/statute-consolidated/')
      ? getDocument(originalReference(work, language, '').uri, signal)
      : undefined,
  ]);
  const translations = await Promise.all(
    translationUris.map(async (translationUri) => {
      const translation = await getDocument(translationUri, signal);
      const label = statuteLabel(translationUri);
      return {
        uri: translationUri,
        language: /\/([a-z]{3})@/.exec(translationUri)?.[1],
        translated:
          attr(first(translation, 'dateTranslated'), 'date') ??
          (plain(first(translation, 'dateTranslated')) || undefined),
        last_amendment: label && actNumber(label),
        url: `${api}${translationUri}/main.pdf`,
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
  return {
    issued_under_this_act: issuedUnder,
    corrigenda,
    translations,
    preparatory_works: works,
    downloads: sourceLinks(doc),
  };
}
