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
import { helsinkiToday, statuteForce } from './statute-metadata.js';
import {
  knownStatuteNumber,
  type Language,
  type StatuteCollection,
  statuteSlugs,
} from './vocabulary.js';
import { expressionUri } from './xml.js';

type Found = { status: 'found'; uri: string; number: string; doc: Element; notice?: string };
type Candidate = Pick<
  ReturnType<typeof statuteForce>,
  'is_in_force' | 'effective_from' | 'effective_to'
> & { number: string; uri: string; title?: string };
type Resolution =
  | Found
  | { status: 'ambiguous'; candidates: Candidate[]; guidance: string }
  | { status: 'not_found'; found: false; guidance: string };

const maxTitleCandidates = 30;

/** Resolve a statute number, exact title, or server-maintained alias. */
export async function resolveStatute(
  statute: string,
  collection: StatuteCollection,
  language: Language,
  signal: AbortSignal,
  asof?: string,
): Promise<Resolution> {
  const slug = statuteSlugs[collection];
  const langAndVersion = `${language}@${collection === 'consolidated' ? 'latest' : ''}`;
  const selector = statute.trim();
  const normalized = selector.toLowerCase();
  const id = parseNumberYear(knownStatuteNumber(selector) ?? selector);
  const matches = new Map<string, Found>();
  if (id) {
    const { year, number } = id;
    const path = `/akn/fi/act/${slug}/${year}/${number}/${langAndVersion}`;
    const doc = await getDocument(path, signal);
    const canonical = `${number}/${year}`;
    const exact = doc && {
      status: 'found' as const,
      uri: expressionUri(doc),
      number: canonical,
      doc,
    };
    if (number.includes('-')) return exact ?? miss(language);
    if (exact) matches.set(canonical, exact);
  }

  const limit = 10;
  const titlePages: { akn_uri: string }[][] = [];
  let titleRows = 0;
  let lastSeen: string | undefined;
  // The indexed number filter resolves exact matches quickly. A failed bare number
  // requires a year page scan because the legacy letter/number suffix is part of the number.
  const filters = id
    ? { startYear: id.year, endYear: id.year, ...(matches.size && { documentNumber: id.number }) }
    : { titleContains: selector };
  for (;;) {
    const rows = await listDocuments(
      slug,
      {
        limit,
        lastSeen,
        langAndVersion,
        sortBy: 'number',
        ...filters,
      },
      signal,
    );
    // Establish that the title set is complete before spending paced requests on expressions.
    if (id) {
      await collectMatches(rows);
    } else {
      titleRows += rows.length;
      if (titleRows > maxTitleCandidates)
        return {
          status: 'not_found',
          found: false,
          guidance: `This title is too broad for exact lookup (more than ${maxTitleCandidates} candidates). Use a statute number or narrow the search with filaw_search_statutes.`,
        };
      titlePages.push(rows);
    }
    const boundary = rows.at(-1)?.akn_uri;
    if (rows.length < limit) break;
    if (!boundary || boundary === lastSeen) {
      throw sourceShapeError('Finlex did not advance the statute lookup cursor.');
    }
    lastSeen = boundary;
  }
  for (const page of titlePages) await collectMatches(page);

  async function collectMatches(page: { akn_uri: string }[]) {
    const resolved = await Promise.all(
      page.map(async ({ akn_uri }): Promise<Found | undefined> => {
        const path = documentPath(akn_uri);
        const [, , , family, type, year, number, expression] = path?.split('/') ?? [];
        if (
          family !== 'act' ||
          type !== slug ||
          !year ||
          !number ||
          !expression?.startsWith(`${language}@`)
        ) {
          return;
        }
        if (id && (year !== id.year || number.split('-')[0] !== id.number)) return;
        const canonical = `${number}/${year}`;
        if (matches.has(canonical)) return;
        const doc = await getDocument(akn_uri, signal);
        if (!doc || (!id && documentTitle(doc)?.toLowerCase() !== normalized)) return;
        return { status: 'found', number: canonical, uri: expressionUri(doc), doc };
      }),
    );
    for (const match of resolved) if (match) matches.set(match.number, match);
  }

  const found = [...matches.values()];
  if (found.length < 2) return found[0] ?? miss(language);
  const rows = found.map((identity) => {
    const { uri, number, doc } = identity;
    const title = documentTitle(doc);
    const { uncertainEnd, ...force } = statuteForce(doc);
    return {
      identity,
      uncertainEnd,
      candidate: { uri, number, ...(title && { title }), ...force },
    };
  });
  if (!id && asof && collection === 'consolidated') {
    const today = helsinkiToday();
    const eligible = rows
      .map(({ candidate, uncertainEnd, identity }) => ({
        identity,
        inForce: inForceOn(candidate, uncertainEnd, asof, today),
      }))
      .filter(({ inForce }) => inForce !== false);
    const [match] = eligible;
    if (eligible.length === 1 && match?.inForce) {
      const others = found
        .filter((candidate) => candidate !== match.identity)
        .map(({ number }) => number);
      return {
        ...match.identity,
        notice: `Selected ${match.identity.number} for ${asof}. Other title matches: ${others.join(', ')}.`,
      };
    }
  }
  const candidates = rows.map(({ candidate }) => candidate);
  const known = candidates.every(({ is_in_force }) => is_in_force !== undefined);
  const forceCount = known
    ? `In force: ${candidates.filter(({ is_in_force }) => is_in_force === true).length}. `
    : '';
  const collision = id ? '' : `${candidates.length} acts share this title. ${forceCount}`;
  return {
    status: 'ambiguous',
    guidance: `${collision}Choose the exact statute number including its suffix from the candidates.`,
    candidates,
  };
}

function inForceOn(candidate: Candidate, uncertainEnd: boolean, asof: string, today: string) {
  const { effective_from: start, effective_to: end, is_in_force: current } = candidate;
  if (
    uncertainEnd ||
    (start && end && start > end) ||
    (current === true && ((start && start > today) || (end && end < today))) ||
    (current === false && start && end && start <= today && today <= end)
  ) {
    return;
  }
  if (asof === today && current !== undefined) return current;
  if ((start && asof < start) || (end && asof > end)) return false;
  if (start && (end || (current === true && start <= today && asof <= today))) return true;
  return;
}

function miss(language: Language): Extract<Resolution, { status: 'not_found' }> {
  return {
    status: 'not_found',
    found: false,
    guidance: `Use filaw_search_statutes with title words or try language ${language === 'fin' ? 'swe' : 'fin'}.`,
  };
}
