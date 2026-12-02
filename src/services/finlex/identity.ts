/**
 * @fileoverview Resolve statute identities against the requested Finlex collection and language.
 * @module services/finlex/identity
 */

import type { Element } from '@xmldom/xmldom';
import { parseNumberYear } from './citation-grammar.js';
import { getDocument, listDocuments } from './client.js';
import { documentTitle } from './document-metadata.js';
import { documentPath } from './routes.js';
import { sourceShapeError } from './source-shape-error.js';
import {
  knownStatuteNumber,
  type Language,
  type StatuteCollection,
  statuteSlugs,
} from './vocabulary.js';
import { expressionUri } from './xml.js';

type Found = { status: 'found'; uri: string; number: string; doc: Element };
type Candidate = { number: string; uri: string; title?: string };
type Resolution =
  | Found
  | { status: 'ambiguous'; candidates: Candidate[]; guidance: string }
  | { status: 'not_found'; found: false; guidance: string };

/** Resolve a statute number, exact title, or server-maintained alias. */
export async function resolveStatute(
  statute: string,
  collection: StatuteCollection,
  language: Language,
  signal: AbortSignal,
): Promise<Resolution> {
  const slug = statuteSlugs[collection];
  const langAndVersion = `${language}@${collection === 'consolidated' ? 'latest' : ''}`;
  const selector = statute.trim();
  const normalized = selector.toLowerCase();
  const id = parseNumberYear(knownStatuteNumber(selector) ?? selector);
  const matches = new Map<string, Found>();
  let exact: Found | undefined;
  if (id) {
    const path = `/akn/fi/act/${slug}/${id.year}/${id.number}/${langAndVersion}`;
    const doc = await getDocument(path, signal);
    if (doc)
      exact = {
        status: 'found',
        uri: expressionUri(doc),
        number: `${id.number}/${id.year}`,
        doc,
      };
    if (id.number.includes('-')) return exact ?? miss(language);
    if (exact) matches.set(exact.number, exact);
  }

  const limit = 10;
  let lastSeen: string | undefined;
  // The indexed number filter resolves exact matches quickly. A failed bare number
  // requires a year page scan because the legacy letter/number suffix is part of the number.
  const byYear = id && !exact;
  for (;;) {
    const rows = await listDocuments(
      slug,
      {
        limit,
        lastSeen,
        langAndVersion,
        sortBy: 'number',
        ...(id
          ? { startYear: id.year, endYear: id.year, ...(!byYear && { documentNumber: id.number }) }
          : { titleContains: selector }),
      },
      signal,
    );
    const candidates = rows.flatMap(({ akn_uri }) => {
      const path = documentPath(akn_uri);
      const [, , , family, type, year, number, expression] = path?.split('/') ?? [];
      if (
        family !== 'act' ||
        type !== slug ||
        !year ||
        !number ||
        !expression?.startsWith(`${language}@`)
      ) {
        return [];
      }
      if (id && (year !== id.year || number.split('-')[0] !== id.number)) return [];
      const canonical = `${number}/${year}`;
      return matches.has(canonical) ? [] : [{ uri: akn_uri, number: canonical }];
    });
    const resolved = await Promise.all(
      candidates.map(async ({ uri, number }): Promise<Found | undefined> => {
        const doc = await getDocument(uri, signal);
        if (!doc || (!id && documentTitle(doc)?.toLowerCase() !== normalized)) return;
        return { status: 'found', number, uri: expressionUri(doc), doc };
      }),
    );
    for (const match of resolved) if (match) matches.set(match.number, match);
    const boundary = rows.at(-1)?.akn_uri;
    if (rows.length < limit) break;
    if (!boundary || boundary === lastSeen) {
      throw sourceShapeError('Finlex did not advance the statute lookup cursor.');
    }
    lastSeen = boundary;
  }

  const found = [...matches.values()];
  if (found.length === 1 && found[0]) return found[0];
  if (found.length > 1) {
    return {
      status: 'ambiguous',
      guidance: 'Choose the exact statute number including its suffix from the candidates.',
      candidates: found.map(({ uri, number, doc }) => {
        const title = documentTitle(doc);
        return { uri, number, ...(title && { title }) };
      }),
    };
  }
  return miss(language);
}

function miss(language: Language): Extract<Resolution, { status: 'not_found' }> {
  return {
    status: 'not_found',
    found: false,
    guidance: `Use filaw_search_statutes with title words or try language ${language === 'fin' ? 'swe' : 'fin'}.`,
  };
}
