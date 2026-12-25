/**
 * @fileoverview Resolve statute identities against the requested Finlex collection and language.
 * @module services/finlex/identity
 */

import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import type { Element } from '@xmldom/xmldom';
import { parseNumberYear, parseParenthesizedStatute } from './citation-grammar.js';
import { getDocument, listDocuments } from './client.js';
import { documentTitle } from './document-metadata.js';
import { documentPath, finlexPageUrl } from './routes.js';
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
> & { number: string; uri: string; page_url?: string; title?: string };
export type StatuteResolution =
  | Found
  | { status: 'ambiguous'; candidates: Candidate[]; guidance: string }
  | {
      status: 'not_found';
      found: false;
      guidance: string;
      /** Populated when a statute-number miss exists in the other Finlex collection. */
      available_in?: StatuteCollection;
      /** Canonical `number/year` confirmed in `available_in`. */
      number?: string;
    };

const maxTitleCandidates = 30;
/** Finlex stopped publishing suffixed statute numbers (e.g. `39-001/1889`) after 1919. */
const modernStatuteStartYear = 1920;
const genitiveSuffixes = [
  ['lain', 'laki'],
  ['kaaren', 'kaari'],
  ['asetuksen', 'asetus'],
] as const;

function finnishNominativeTitle(title: string): string | undefined {
  const lower = title.toLowerCase();
  for (const [genitive, nominative] of genitiveSuffixes) {
    if (lower.length > genitive.length && lower.endsWith(genitive)) {
      return `${title.slice(0, -genitive.length)}${nominative}`;
    }
  }
  return undefined;
}

/** Resolve a statute number, exact title, or server-maintained alias. */
export async function resolveStatute(
  statute: string,
  collection: StatuteCollection,
  language: Language,
  signal: AbortSignal,
  asof?: string,
  fetchDocument: (uri: string, signal: AbortSignal) => Promise<Element | undefined> = getDocument,
  fetchList: typeof listDocuments = listDocuments,
): Promise<StatuteResolution> {
  const slug = statuteSlugs[collection];
  const langAndVersion = `${language}@${collection === 'consolidated' ? 'latest' : ''}`;
  const selector = statute.trim();
  const parenthesized = parseParenthesizedStatute(selector);
  const id = parenthesized
    ? { year: parenthesized.year, number: parenthesized.number }
    : parseNumberYear(knownStatuteNumber(selector) ?? selector);
  const titleQuery = id ? selector : (finnishNominativeTitle(selector) ?? selector);
  const normalized = titleQuery.toLowerCase();
  const matches = new Map<string, Found>();
  if (id) {
    const { year, number } = id;
    const path = `/akn/fi/act/${slug}/${year}/${number}/${langAndVersion}`;
    const doc = await fetchDocument(path, signal);
    const canonical = `${number}/${year}`;
    const exact = doc && {
      status: 'found' as const,
      uri: expressionUri(doc),
      number: canonical,
      doc,
    };
    if (number.includes('-') || Number(year) >= modernStatuteStartYear) {
      return exact ?? (await statuteMiss(id, collection, language, signal, fetchList));
    }
    if (exact) matches.set(canonical, exact);
  }

  const limit = 10;
  const titlePages: { akn_uri: string }[][] = [];
  let titleRows = 0;
  let lastSeen: string | undefined;
  // Pre-1920 bare numbers require a year page scan because legacy suffixes are part of the number.
  const filters = id
    ? { startYear: id.year, endYear: id.year, ...(matches.size && { documentNumber: id.number }) }
    : { titleContains: titleQuery };
  for (;;) {
    const rows = await fetchList(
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
        const doc = await fetchDocument(akn_uri, signal);
        if (!doc || (!id && documentTitle(doc)?.toLowerCase() !== normalized)) return;
        return { status: 'found', number: canonical, uri: expressionUri(doc), doc };
      }),
    );
    for (const match of resolved) if (match) matches.set(match.number, match);
  }

  const found = [...matches.values()];
  if (found.length < 2) {
    return (
      found[0] ??
      (id ? await statuteMiss(id, collection, language, signal, fetchList) : miss(language))
    );
  }
  if (parenthesized) {
    const picked = matchParenthesizedCandidate(found, parenthesized.title);
    if (picked) return picked;
  }
  const rows = found.map((identity) => {
    const { uri, number, doc } = identity;
    const title = documentTitle(doc);
    const page_url = finlexPageUrl(uri);
    const { uncertainEnd, ...force } = statuteForce(doc);
    return {
      identity,
      uncertainEnd,
      candidate: {
        uri,
        ...(page_url && { page_url }),
        number,
        ...(title && { title }),
        ...force,
      },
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

function matchParenthesizedCandidate(found: Found[], title: string): Found | undefined {
  const aliased = knownStatuteNumber(title);
  if (aliased) {
    const byAlias = found.find(({ number }) => number === aliased);
    if (byAlias) return byAlias;
  }
  const lower = title.toLowerCase();
  const nominative = finnishNominativeTitle(title)?.toLowerCase();
  const byTitle = found.filter(({ doc }) => {
    const docTitle = documentTitle(doc)?.toLowerCase();
    return docTitle !== undefined && (docTitle === lower || docTitle === nominative);
  });
  return byTitle.length === 1 ? byTitle[0] : undefined;
}

async function statuteMiss(
  id: { year: string; number: string },
  collection: StatuteCollection,
  language: Language,
  signal: AbortSignal,
  fetchList: typeof listDocuments = listDocuments,
): Promise<Extract<StatuteResolution, { status: 'not_found' }>> {
  const other: StatuteCollection = collection === 'consolidated' ? 'as_enacted' : 'consolidated';
  const otherSlug = statuteSlugs[other];
  const otherLangAndVersion = `${language}@${other === 'consolidated' ? 'latest' : ''}`;
  let rows: { akn_uri: string }[];
  try {
    rows = await fetchList(
      otherSlug,
      {
        documentNumber: id.number,
        startYear: id.year,
        endYear: id.year,
        langAndVersion: otherLangAndVersion,
        limit: 10,
      },
      signal,
      { retries: 0, attemptTimeoutMs: 3_000 },
    );
  } catch (error) {
    if (
      signal.aborted ||
      (error instanceof Error && error.name === 'AbortError') ||
      (error instanceof McpError && error.code === JsonRpcErrorCode.RequestCancelled)
    ) {
      throw error;
    }
    return miss(language);
  }
  const available = rows.some(({ akn_uri }) => {
    const path = documentPath(akn_uri);
    const [, , , family, type, year, number, expression] = path?.split('/') ?? [];
    return (
      family === 'act' &&
      type === otherSlug &&
      year === id.year &&
      number === id.number &&
      expression?.startsWith(`${language}@`)
    );
  });
  if (!available) return miss(language);
  return {
    ...miss(language),
    available_in: other,
    number: `${id.number}/${id.year}`,
  };
}

function miss(language: Language): Extract<StatuteResolution, { status: 'not_found' }> {
  return {
    status: 'not_found',
    found: false,
    guidance: `Use filaw_search_statutes with title words or try language ${language === 'fin' ? 'swe' : 'fin'}.`,
  };
}
