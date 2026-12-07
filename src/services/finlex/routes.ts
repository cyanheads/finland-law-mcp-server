/**
 * @fileoverview Validate Finlex expression identities and construct supported API routes.
 * @module services/finlex/routes
 */

import { invalidParams } from '@cyanheads/mcp-ts-core/errors';
import {
  decisionCourts,
  decisionSlug,
  decisionSlugs,
  decisionTypes,
  languages,
  proposalSlug,
  statuteSlugs,
  translationSlug,
} from './vocabulary.js';

/**
 * Finlex's unversioned decision path identifier: digits after an optional historical series
 * (`A-II-80`, `II-81`) or a single letter (`H244`). The letter is part of the identity.
 */
export const decisionNumber = '(?:(?:[A-Z](?:-I{1,3})?|I{1,3})-|[A-Z])?[0-9]+';

/**
 * The structured decision selector's advertised `number` pattern, as released: digits after an
 * optional historical series only. Letter-prefixed numbers (`H244`) resolve through a decision URI
 * or published citation, so the tool's advertised input schema stays unchanged.
 */
export const seriesDecisionNumber = '(?:(?:[A-Z](?:-I{1,3})?|I{1,3})-)?[0-9]+';

/** Base URL for Finlex's open-data API and source links. */
export const finlexApiBase = 'https://opendata.finlex.fi/finlex/avoindata/v1';
const acts = new Set<string>([...Object.values(statuteSlugs), translationSlug]);
const courts = new Set<string>(Object.values(decisionSlugs).flatMap(Object.values));
const originalLanguages = new Set<string>(languages);
const absolutePrefix =
  /^https?:\/\/(?:opendata\.finlex\.fi(?:\/finlex\/avoindata\/v1)?|data\.finlex\.fi|www\.finlex\.fi|finlex\.fi)(?=\/akn\/)/;
const documentPattern = new RegExp(
  String.raw`^/akn/fi/(act|doc|judgment)/([a-z-]+)/(\d{4})/(\d+(?:-\d+)?|${decisionNumber})/([a-z]{3})@(latest|\d{8})?$`,
);
const seriesNumber = /[A-Z]/u;
const commonFilters = new Set([
  'limit',
  'lastSeen',
  'sortBy',
  'startYear',
  'endYear',
  'langAndVersion',
  'publishedSince',
]);

export type Filters = Record<string, string | number | boolean | undefined>;

/** Return the AKN path of a supported expression URI without changing its identity. */
export function documentPath(uri: string): string | undefined {
  const path = uri.replace(absolutePrefix, '');
  const match = documentPattern.exec(path);
  // The JavaScript end anchor also accepts a match before a terminal newline.
  if (!match || match[0] !== path) return undefined;
  const [, family, type, , number, language, version] = match;
  if (
    !type ||
    !language ||
    (family === 'act'
      ? !acts.has(type)
      : !(courts.has(type) || (family === 'doc' && type === proposalSlug)))
  ) {
    return undefined;
  }
  if (number && seriesNumber.test(number) && !courts.has(type)) return undefined;
  if (type === translationSlug) {
    return version === 'latest' ? undefined : path;
  }
  if (!originalLanguages.has(language)) return undefined;
  return version && type !== statuteSlugs.consolidated ? undefined : path;
}

/** Read only a supported decision expression URI, retaining the path's language and collection. */
export function decisionExpression(uri: string) {
  const path = documentPath(uri);
  if (!path) return;
  const [, , , , slug, year] = path.split('/');
  const language = languages.find((value) => path.endsWith(`/${value}@`));
  if (!slug || !year || !language) return;
  for (const court of decisionCourts) {
    const type = decisionTypes.find((value) => decisionSlug(court, value) === slug);
    if (type !== undefined) return { court, type, path, year, language };
  }
  return;
}

/** Convert Finlex judgment identities to their equivalent document transport path. */
export function expressionKey(path: string): string {
  return path.replace(/^\/akn\/fi\/judgment\//, '/akn/fi/doc/');
}

/** Construct the fixed-origin request URL for a single validated expression. */
export function documentUrl(path: string): URL {
  return new URL(finlexApiBase + expressionKey(path));
}

function supportsFilter(type: string, key: string, list: boolean): boolean {
  if (commonFilters.has(key)) return true;
  switch (key) {
    case 'documentNumber':
      return list;
    case 'keyword':
      return type !== proposalSlug && type !== translationSlug;
    case 'titleContains':
      return acts.has(type) || type === proposalSlug;
    case 'typeStatute':
      return type === statuteSlugs.as_enacted || type === statuteSlugs.consolidated;
    case 'categoryStatute':
      return type === statuteSlugs.as_enacted;
    case 'diaryNumber':
      return list && courts.has(type);
    case 'isInForce':
      return type === statuteSlugs.consolidated;
    default:
      return false;
  }
}

/** Build a list or multi-document URL with only supported filters. */
export function collectionUrl(type: string, filters: Filters, list: boolean): URL {
  const family = acts.has(type) ? 'act' : 'doc';
  if (family === 'doc' && type !== proposalSlug && !courts.has(type)) {
    throw invalidParams('Unsupported Finlex document collection.');
  }
  const url = new URL(`${finlexApiBase}/akn/fi/${family}/${type}${list ? '/list' : ''}`);
  for (const [key, value] of Object.entries(filters)) {
    if (value === undefined) continue;
    // Finlex exposes this filter only on the JSON list endpoint.
    if (key === 'documentNumber' && !list) continue;
    if (!supportsFilter(type, key, list))
      throw invalidParams('Unsupported filter for the Finlex collection.');
    if (key === 'lastSeen') {
      const path = typeof value === 'string' ? documentPath(value) : undefined;
      if (!path || path.split('/')[4] !== type) {
        throw invalidParams(
          'The Finlex continuation must identify an expression in this collection.',
        );
      }
      // Finlex returns absolute list URIs but silently ends the set for an absolute lastSeen.
      url.searchParams.set(key, path);
      continue;
    }
    if (key === 'sortBy' && value !== 'number') {
      throw invalidParams('Finlex search supports only the number sort order.');
    }
    url.searchParams.set(key, String(value));
  }
  return url;
}
