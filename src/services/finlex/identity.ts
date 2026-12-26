/**
 * @fileoverview Resolve statute identities against the requested Finlex collection and language.
 * @module services/finlex/identity
 */

import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import type { Element } from '@xmldom/xmldom';
import {
  isActWord,
  isTreatyOrEuPrefix,
  parseParenthesizedStatute,
  parsePrefixedStatute,
  parseStatuteNumber,
} from './citation-grammar.js';
import { getDocument, listDocuments, pageDocuments } from './client.js';
import { documentTitle } from './document-metadata.js';
import { documentPath, expressionKey, type Filters, finlexPageUrl } from './routes.js';
import { sourceShapeError } from './source-shape-error.js';
import { helsinkiToday, statuteForce } from './statute-metadata.js';
import {
  knownShortNameTitles,
  knownStatuteNumber,
  type Language,
  modernStatuteStartYear,
  type StatuteCollection,
  statuteSlugs,
} from './vocabulary.js';
import { attr, children, expressionUri, first, plain } from './xml.js';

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
const genitiveSuffixes = [
  ['lain', 'laki'],
  ['kaaren', 'kaari'],
  ['asetuksen', 'asetus'],
] as const;
const trailingShortLawPattern = /^[^\s]*\p{Ll}L$/u;
const leadingVnaPattern = /^VNA\s+/i;
const angTokenPattern = /(^|\s)ang\.(?=\s|$)/giu;
const looksLikeDatedNumberPattern = /^\d+\.\d+\.\d+\//u;
const swedishLeadingArticles = [
  ['lagen ', 3, 5],
  ['förordningen ', 10, 12],
] as const;
const swedishDefiniteSuffixes = [
  ['lagens', 'lag'],
  ['lagen', 'lag'],
  ['balkens', 'balk'],
  ['balken', 'balk'],
  ['förordningens', 'förordning'],
  ['förordningen', 'förordning'],
] as const;
const renamedActNotePattern = /^(?:nimike\s+muutettu|rubrik\s+ändrats)\b/iu;
const asEnactedOverflowWarning =
  'The Statute Book fallback exceeded 30 candidates, so consolidated acts whose titles contain embedded line breaks or non-breaking spaces may be missing. Use a statute number or search with filaw_search_statutes (collection: "as_enacted").';
const asEnactedFailureWarning =
  'The secondary Statute Book (as_enacted) title fallback failed, so only consolidated titles were checked; consolidated acts whose titles contain embedded line breaks or non-breaking spaces may be missing. Use a statute number or search with filaw_search_statutes (collection: "as_enacted").';

function rethrowIfAborted(error: unknown, signal: AbortSignal): void {
  signal.throwIfAborted();
  if (
    (error instanceof Error && error.name === 'AbortError') ||
    (error instanceof McpError && error.code === JsonRpcErrorCode.RequestCancelled)
  ) {
    throw error;
  }
}

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/gu, ' ').trim();
}

function joinNotices(...parts: (string | undefined)[]): string | undefined {
  const present = parts.filter((part): part is string => Boolean(part));
  return present.length > 0 ? present.join(' ') : undefined;
}

function isPdfManifestation(node: Element): boolean {
  return attr(first(node, 'FRBRformat'), 'value')?.toLowerCase() === 'pdf';
}

/**
 * Detect whether Finlex marks a consolidated act as renamed via a direct
 * `<proprietary><finlex:noteEditorial>` child starting with `nimike muutettu` or `rubrik ändrats`.
 */
export function isRenamedAct(doc: Element): boolean {
  const meta = first(doc, 'meta');
  return children(meta, 'proprietary').some((prop) =>
    children(prop, 'noteEditorial').some((note) => renamedActNotePattern.test(plain(note))),
  );
}

/**
 * Strip a single balanced trailing parenthetical (such as `Maankäyttö- ja rakennuslaki (Alueidenkäyttölaki)`)
 * when both the base title and parenthetical content are non-empty.
 */
export function stripTrailingParenthetical(title: string): string | undefined {
  const trimmed = title.trimEnd();
  if (!trimmed.endsWith(')')) return undefined;
  const open = trimmed.lastIndexOf('(');
  if (open <= 0) return undefined;
  const base = trimmed.slice(0, open).trim();
  const inner = trimmed.slice(open + 1, -1).trim();
  if (!base || !inner || inner.includes('(') || inner.includes(')')) return undefined;
  return base;
}

/**
 * Derive a Finnish nominative or Swedish indefinite statute title from an inflected or definite form.
 * Expects NFC-normalized, whitespace-collapsed input.
 */
export function derivedStatuteTitle(title: string): string | undefined {
  const lower = title.toLowerCase();
  for (const [genitive, nominative] of genitiveSuffixes) {
    if (lower.length > genitive.length && lower.endsWith(genitive)) {
      return `${title.slice(0, -genitive.length)}${nominative}`;
    }
  }
  for (const [prefix, keep, skip] of swedishLeadingArticles) {
    if (lower.startsWith(prefix) && title.length > prefix.length) {
      return `${title.slice(0, keep)}${title.slice(skip)}`;
    }
  }
  if (!lower.includes(' om ') && !lower.includes(' angående ')) {
    for (const [definite, indefinite] of swedishDefiniteSuffixes) {
      if (lower.length > definite.length && lower.endsWith(definite)) {
        return `${title.slice(0, -definite.length)}${indefinite}`;
      }
    }
  }
  return undefined;
}

function matchCandidateTitle(
  doc: Element,
  accepted: ReadonlySet<string>,
): { matched: true; matchedTitle: string } | { matched: false } {
  const title = documentTitle(doc);
  if (!title) return { matched: false };
  if (accepted.has(collapseWhitespace(title).toLowerCase())) {
    return { matched: true, matchedTitle: title };
  }
  if (isRenamedAct(doc)) {
    const stripped = stripTrailingParenthetical(title);
    if (stripped && accepted.has(collapseWhitespace(stripped).toLowerCase())) {
      return { matched: true, matchedTitle: title };
    }
  }
  return { matched: false };
}

function renamedTitleNotice(
  canonical: string,
  matchedTitle: string,
  latestDoc: Element,
  candidateRenamed: boolean,
): string | undefined {
  if (!candidateRenamed && !isRenamedAct(latestDoc)) return undefined;
  const currentTitle = documentTitle(latestDoc);
  if (!currentTitle) return undefined;
  if (
    collapseWhitespace(currentTitle).toLowerCase() ===
    collapseWhitespace(matchedTitle).toLowerCase()
  ) {
    return undefined;
  }
  return `Matched former title "${matchedTitle}". Current title of ${canonical} is "${currentTitle}".`;
}

type TitleCandidate = {
  canonical: string;
  year: string;
  number: string;
  akn_uri: string;
  doc: Element;
  fromPage: boolean;
  matchedTitle: string;
};

function expandAbbreviations(title: string): string {
  const withVna = leadingVnaPattern.test(title)
    ? `Valtioneuvoston asetus ${title.replace(leadingVnaPattern, '')}`
    : title;
  return withVna.replace(angTokenPattern, '$1angående');
}

function expandTrailingShortLaw(token: string, language: Language): string | undefined {
  if (!trailingShortLawPattern.test(token)) return undefined;
  return `${token.slice(0, -1)}${language === 'swe' ? 'lag' : 'laki'}`;
}

type TitleLookupPlan = {
  queries: readonly { query: string; accepted: ReadonlySet<string> }[];
  multiTitle: boolean;
};

function singleTitleQuery(raw: string): { query: string; accepted: ReadonlySet<string> } {
  const derived = derivedStatuteTitle(raw);
  const query = derived ?? raw;
  const accepted = new Set([raw.toLowerCase(), ...(derived ? [derived.toLowerCase()] : [])]);
  return { query, accepted };
}

function buildTitleLookupPlan(rawSelector: string, language: Language): TitleLookupPlan {
  const expanded = expandAbbreviations(rawSelector);
  const directShort = knownShortNameTitles(expanded);
  const suffixExpanded = directShort ? undefined : expandTrailingShortLaw(expanded, language);
  const shortTitles =
    directShort ?? (suffixExpanded ? knownShortNameTitles(suffixExpanded) : undefined);
  if (shortTitles) {
    return {
      queries: shortTitles.map(singleTitleQuery),
      multiTitle: shortTitles.length > 1,
    };
  }
  return {
    queries: [singleTitleQuery(suffixExpanded ?? expanded)],
    multiTitle: false,
  };
}

function matchesUnparenthesizedPrefix(
  prefix: string,
  doc: Element,
  canonicalNumber: string,
  language: Language,
): boolean {
  const normalized = collapseWhitespace(prefix.normalize('NFC'));
  if (isActWord(normalized)) return true;
  if (knownStatuteNumber(normalized) === canonicalNumber) return true;
  const expanded = expandAbbreviations(normalized);
  const accepted = new Set<string>([normalized.toLowerCase(), expanded.toLowerCase()]);
  const derived = derivedStatuteTitle(expanded);
  if (derived) accepted.add(derived.toLowerCase());
  const shortTitles = knownShortNameTitles(expanded);
  if (shortTitles) {
    for (const title of shortTitles) accepted.add(title.toLowerCase());
  }
  const suffixExpanded = expandTrailingShortLaw(expanded, language);
  if (suffixExpanded) {
    accepted.add(suffixExpanded.toLowerCase());
    const mapped = knownShortNameTitles(suffixExpanded);
    if (mapped) {
      for (const title of mapped) accepted.add(title.toLowerCase());
    }
  }
  return matchCandidateTitle(doc, accepted).matched;
}

function prefixMismatchMiss(
  prefix: string,
  canonicalNumber: string,
  doc?: Element,
): Extract<StatuteResolution, { status: 'not_found' }> {
  const docTitle = doc ? documentTitle(doc) : undefined;
  const titleDetail = docTitle ? ` (${docTitle})` : '';
  return {
    status: 'not_found',
    found: false,
    guidance: `The title prefix "${prefix}" does not match statute ${canonicalNumber}${titleDetail}. Retry with the bare statute number ${canonicalNumber} alone.`,
  };
}

/** Resolve a statute number, exact title, or server-maintained alias. */
export async function resolveStatute(
  statute: string,
  collection: StatuteCollection,
  language: Language,
  signal: AbortSignal,
  asof?: string,
  fetchDocument: (
    uri: string,
    signal: AbortSignal,
    options?: { minVersion?: string; retries?: number; attemptTimeoutMs?: number },
  ) => Promise<Element | undefined> = getDocument,
  fetchList: typeof listDocuments = listDocuments,
  fetchPage: typeof pageDocuments = pageDocuments,
): Promise<StatuteResolution> {
  const slug = statuteSlugs[collection];
  const langAndVersion = `${language}@${collection === 'consolidated' ? 'latest' : ''}`;
  const rawSelector = collapseWhitespace(statute.normalize('NFC'));
  const hasLeadingL = /^L\s+/i.test(rawSelector);
  const afterL = hasLeadingL ? rawSelector.replace(/^L\s+/i, '') : undefined;
  const stripLeadingL =
    afterL !== undefined &&
    Boolean(
      parseStatuteNumber(afterL) ??
        parseParenthesizedStatute(afterL) ??
        parsePrefixedStatute(afterL) ??
        knownStatuteNumber(afterL) ??
        knownShortNameTitles(afterL) ??
        expandTrailingShortLaw(afterL, language),
    );
  const selector = stripLeadingL && afterL ? afterL : rawSelector;
  const parenthesized = parseParenthesizedStatute(selector);
  const prefixed = parenthesized ? undefined : parsePrefixedStatute(selector);
  const matchedId =
    parenthesized ?? prefixed ?? parseStatuteNumber(knownStatuteNumber(selector) ?? selector);
  const id = matchedId ? { year: matchedId.year, number: matchedId.number } : undefined;
  const matches = new Map<string, Found>();
  let asEnactedOverflowed = false;
  let asEnactedFallbackFailed = false;
  const unrefreshedLatest = new Set<string>();
  let multiTitleLookup = false;

  if (!id && (isTreatyOrEuPrefix(selector) || looksLikeDatedNumberPattern.test(selector))) {
    return miss(language);
  }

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
      if (!exact) return await statuteMiss(id, collection, language, signal, fetchList);
      if (
        prefixed &&
        !matchesUnparenthesizedPrefix(prefixed.title, exact.doc, exact.number, language)
      ) {
        return prefixMismatchMiss(prefixed.title, exact.number, exact.doc);
      }
      return exact;
    }
    if (exact) matches.set(canonical, exact);

    const limit = 10;
    let lastSeen: string | undefined;
    // Pre-1920 bare numbers require a year page scan because legacy suffixes are part of the number.
    const filters = {
      startYear: id.year,
      endYear: id.year,
      ...(matches.size && { documentNumber: id.number }),
    };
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
      const resolved = await Promise.all(
        rows.map(async ({ akn_uri }): Promise<Found | undefined> => {
          const parsed = documentPath(akn_uri);
          const [, , , family, type, rowYear, rowNumber, expression] = parsed?.split('/') ?? [];
          if (
            family !== 'act' ||
            type !== slug ||
            !rowYear ||
            !rowNumber ||
            !expression?.startsWith(`${language}@`)
          ) {
            return;
          }
          if (rowYear !== id.year || rowNumber.split('-')[0] !== id.number) return;
          const rowCanonical = `${rowNumber}/${rowYear}`;
          if (matches.has(rowCanonical)) return;
          const rowDoc = await fetchDocument(akn_uri, signal);
          if (!rowDoc) return;
          return { status: 'found', number: rowCanonical, uri: expressionUri(rowDoc), doc: rowDoc };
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
  } else {
    async function scanTitleCollection(
      titleQuery: string,
      acceptedTitles: ReadonlySet<string>,
      targetSlug: string,
      targetLangAndVersion: string,
      extraFilters: Filters = {},
    ): Promise<{ overflowed: true } | { overflowed: false; candidates: TitleCandidate[] }> {
      const limit = 10;
      const pages: { lastSeen: string | undefined; rows: { akn_uri: string }[] }[] = [];
      let totalRows = 0;
      let lastSeen: string | undefined;
      for (;;) {
        const rows = await fetchList(
          targetSlug,
          {
            limit,
            lastSeen,
            langAndVersion: targetLangAndVersion,
            sortBy: 'number',
            titleContains: titleQuery,
            ...extraFilters,
          },
          signal,
        );
        totalRows += rows.length;
        if (totalRows > maxTitleCandidates) return { overflowed: true };
        if (rows.length > 0) pages.push({ lastSeen, rows });
        const boundary = rows.at(-1)?.akn_uri;
        if (rows.length < limit) break;
        if (!boundary || boundary === lastSeen) {
          throw sourceShapeError('Finlex did not advance the statute lookup cursor.');
        }
        lastSeen = boundary;
      }

      const candidates: TitleCandidate[] = [];
      const seen = new Set<string>();
      for (const { lastSeen: pageLastSeen, rows } of pages) {
        let pageNodes: Element[];
        try {
          pageNodes = await fetchPage(
            targetSlug,
            {
              limit,
              lastSeen: pageLastSeen,
              langAndVersion: targetLangAndVersion,
              sortBy: 'number',
              titleContains: titleQuery,
              ...extraFilters,
            },
            signal,
          );
        } catch (error) {
          rethrowIfAborted(error, signal);
          pageNodes = [];
        }
        const byKey = new Map<string, Element>();
        for (const node of pageNodes) {
          const parsed = documentPath(expressionUri(node));
          if (!parsed) continue;
          const key = expressionKey(parsed);
          if (!byKey.has(key) || !isPdfManifestation(node)) byKey.set(key, node);
        }

        const pageMatches = await Promise.all(
          rows.map(async ({ akn_uri }): Promise<TitleCandidate | undefined> => {
            const parsed = documentPath(akn_uri);
            const [, , , family, type, year, number, expression] = parsed?.split('/') ?? [];
            if (
              family !== 'act' ||
              type !== targetSlug ||
              !year ||
              !number ||
              !expression?.startsWith(`${language}@`)
            ) {
              return;
            }
            const canonical = `${number}/${year}`;
            if (seen.has(canonical)) return;
            seen.add(canonical);
            const pageNode = parsed ? byKey.get(expressionKey(parsed)) : undefined;
            const doc = pageNode ?? (await fetchDocument(akn_uri, signal));
            if (!doc) return;
            const matched = matchCandidateTitle(doc, acceptedTitles);
            if (!matched.matched) return;
            return {
              canonical,
              year,
              number,
              akn_uri,
              doc,
              fromPage: pageNode !== undefined,
              matchedTitle: matched.matchedTitle,
            };
          }),
        );
        for (const candidate of pageMatches) if (candidate) candidates.push(candidate);
      }
      return { overflowed: false, candidates };
    }

    async function runTitlePlan(plan: TitleLookupPlan): Promise<'overflow' | 'ok'> {
      for (const { query: titleQuery, accepted: acceptedTitles } of plan.queries) {
        if (collection === 'consolidated') {
          const consScan = await scanTitleCollection(
            titleQuery,
            acceptedTitles,
            statuteSlugs.consolidated,
            `${language}@latest`,
          );
          if (consScan.overflowed) return 'overflow';

          let enactedCandidates: TitleCandidate[] = [];
          if (/\s/u.test(titleQuery)) {
            try {
              const newStatuteScan = await scanTitleCollection(
                titleQuery,
                acceptedTitles,
                statuteSlugs.as_enacted,
                `${language}@`,
                { categoryStatute: 'new-statute' },
              );
              if (newStatuteScan.overflowed) {
                asEnactedOverflowed = true;
              } else if (
                consScan.candidates.length === 0 &&
                newStatuteScan.candidates.length === 0
              ) {
                const unfilteredScan = await scanTitleCollection(
                  titleQuery,
                  acceptedTitles,
                  statuteSlugs.as_enacted,
                  `${language}@`,
                );
                if (unfilteredScan.overflowed) asEnactedOverflowed = true;
                else enactedCandidates = unfilteredScan.candidates;
              } else {
                enactedCandidates = newStatuteScan.candidates;
              }
            } catch (error) {
              rethrowIfAborted(error, signal);
              asEnactedFallbackFailed = true;
            }
          }

          const resolveToLatest = async (
            candidate: TitleCandidate,
            source: 'consolidated' | 'as_enacted',
            candidateRenamed: boolean,
          ): Promise<Found | undefined> => {
            const latestPath = `/akn/fi/act/${statuteSlugs.consolidated}/${candidate.year}/${candidate.number}/${language}@latest`;
            const at = candidate.akn_uri.lastIndexOf('@');
            const observedLabel = at >= 0 ? candidate.akn_uri.slice(at + 1) : '';
            const fetchOptions = {
              ...(/^\d{8}$/.test(observedLabel) && { minVersion: observedLabel }),
              retries: 0,
            };
            let latestDoc: Element | undefined;
            let failed = false;
            try {
              latestDoc = await fetchDocument(latestPath, signal, fetchOptions);
            } catch (error) {
              rethrowIfAborted(error, signal);
              failed = true;
            }
            if (!latestDoc) {
              if (source === 'consolidated' && !isPdfManifestation(candidate.doc)) {
                unrefreshedLatest.add(candidate.canonical);
                const fallbackNotice = candidateRenamed
                  ? `Could not refresh @latest for renamed act ${candidate.canonical}; returning the matched list version rather than a verified @latest expression.`
                  : `Could not refresh @latest for ${candidate.canonical}; returning the matched list version rather than a verified @latest expression.`;
                return {
                  status: 'found',
                  number: candidate.canonical,
                  uri: expressionUri(candidate.doc),
                  doc: candidate.doc,
                  notice: fallbackNotice,
                };
              }
              if (source === 'as_enacted' && failed) asEnactedFallbackFailed = true;
              return;
            }
            const notice = renamedTitleNotice(
              candidate.canonical,
              candidate.matchedTitle,
              latestDoc,
              candidateRenamed,
            );
            return {
              status: 'found',
              number: candidate.canonical,
              uri: expressionUri(latestDoc),
              doc: latestDoc,
              ...(notice && { notice }),
            };
          };

          const consResolved = await Promise.all(
            consScan.candidates.map((candidate) =>
              resolveToLatest(candidate, 'consolidated', isRenamedAct(candidate.doc)),
            ),
          );
          for (const match of consResolved) if (match) matches.set(match.number, match);

          const newEnacted = enactedCandidates.filter(({ canonical }) => !matches.has(canonical));
          const enactedResolved = await Promise.all(
            newEnacted.map((candidate) => resolveToLatest(candidate, 'as_enacted', false)),
          );
          for (const match of enactedResolved) if (match) matches.set(match.number, match);
        } else {
          const enactedScan = await scanTitleCollection(
            titleQuery,
            acceptedTitles,
            statuteSlugs.as_enacted,
            `${language}@`,
          );
          if (enactedScan.overflowed) return 'overflow';
          const enactedResolved = await Promise.all(
            enactedScan.candidates.map(async (candidate): Promise<Found | undefined> => {
              const doc =
                candidate.fromPage && isPdfManifestation(candidate.doc)
                  ? await fetchDocument(candidate.akn_uri, signal)
                  : candidate.doc;
              if (!doc) return;
              return {
                status: 'found',
                number: candidate.canonical,
                uri: expressionUri(doc),
                doc,
              };
            }),
          );
          for (const match of enactedResolved) if (match) matches.set(match.number, match);
        }
      }
      return 'ok';
    }

    const runWithParenFallback = async (candidateSelector: string): Promise<'overflow' | 'ok'> => {
      const plan = buildTitleLookupPlan(candidateSelector, language);
      multiTitleLookup = plan.multiTitle;
      const primary = await runTitlePlan(plan);
      if (primary === 'overflow') return 'overflow';
      if (matches.size > 0) return 'ok';
      const stripped = !candidateSelector.includes('/')
        ? stripTrailingParenthetical(candidateSelector)
        : undefined;
      if (!stripped) return 'ok';
      const fallbackPlan = buildTitleLookupPlan(stripped, language);
      multiTitleLookup = fallbackPlan.multiTitle;
      return await runTitlePlan(fallbackPlan);
    };

    const overflowResponse = {
      status: 'not_found' as const,
      found: false as const,
      guidance: `This title is too broad for exact lookup (more than ${maxTitleCandidates} candidates). Use a statute number or narrow the search with filaw_search_statutes.`,
    };

    if (hasLeadingL && !stripLeadingL && afterL) {
      const expandedL = `${language === 'swe' ? 'Lag' : 'Laki'} ${afterL}`;
      const primaryStatus = await runWithParenFallback(expandedL);
      if (primaryStatus === 'overflow') return overflowResponse;
      if (matches.size === 0) {
        const fallbackStatus = await runWithParenFallback(afterL);
        if (fallbackStatus === 'overflow') return overflowResponse;
      }
    } else {
      const status = await runWithParenFallback(selector);
      if (status === 'overflow') return overflowResponse;
    }
  }

  const fallbackWarning = joinNotices(
    asEnactedOverflowed ? asEnactedOverflowWarning : undefined,
    asEnactedFallbackFailed ? asEnactedFailureWarning : undefined,
  );
  let found = [...matches.values()];
  if (prefixed && found.length > 0 && !isActWord(prefixed.title)) {
    const verified = found.filter((item) =>
      matchesUnparenthesizedPrefix(prefixed.title, item.doc, item.number, language),
    );
    if (verified.length === 0) {
      const bare = `${id?.number}/${id?.year}`;
      return prefixMismatchMiss(
        prefixed.title,
        bare,
        found.length === 1 ? found[0]?.doc : undefined,
      );
    }
    found = verified;
  }
  if (found.length < 2) {
    const single = found[0];
    if (single) {
      const notice = joinNotices(single.notice, fallbackWarning);
      return notice ? { ...single, notice } : single;
    }
    if (id) return await statuteMiss(id, collection, language, signal, fetchList);
    const notFound = miss(language);
    return fallbackWarning
      ? { ...notFound, guidance: `${notFound.guidance} ${fallbackWarning}` }
      : notFound;
  }
  if (parenthesized) {
    const picked = matchParenthesizedCandidate(found, parenthesized.title);
    if (picked) {
      const notice = joinNotices(picked.notice, fallbackWarning);
      return notice ? { ...picked, notice } : picked;
    }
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
      const selectedNotice = `Selected ${match.identity.number} for ${asof}. Other title matches: ${others.join(', ')}.`;
      const notice = joinNotices(match.identity.notice, selectedNotice, fallbackWarning);
      return {
        ...match.identity,
        ...(notice && { notice }),
      };
    }
  }
  const candidates = rows.map(({ candidate }) => candidate);
  const known = candidates.every(({ is_in_force }) => is_in_force !== undefined);
  const forceCount = known
    ? `In force: ${candidates.filter(({ is_in_force }) => is_in_force === true).length}. `
    : '';
  const collision = id
    ? ''
    : `${candidates.length} acts ${multiTitleLookup ? 'match this name' : 'share this title'}. ${forceCount}`;
  const unrefreshedNumbers = candidates
    .map(({ number }) => number)
    .filter((number) => unrefreshedLatest.has(number));
  const unrefreshedWarning =
    unrefreshedNumbers.length > 0
      ? `Could not refresh @latest for ${unrefreshedNumbers.join(', ')}; listed expression metadata reflects the matched list version rather than a verified @latest expression.`
      : undefined;
  const baseGuidance = `${collision}Choose the exact statute number including its suffix from the candidates.`;
  const guidance = joinNotices(baseGuidance, unrefreshedWarning, fallbackWarning) ?? baseGuidance;
  return {
    status: 'ambiguous',
    guidance,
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
  const normalized = collapseWhitespace(title.normalize('NFC'));
  const aliased = knownStatuteNumber(normalized);
  if (aliased) {
    const byAlias = found.find(({ number }) => number === aliased);
    if (byAlias) return byAlias;
  }
  const derived = derivedStatuteTitle(normalized);
  const accepted = new Set([normalized.toLowerCase(), ...(derived ? [derived.toLowerCase()] : [])]);
  const byTitle = found.filter(({ doc }) => matchCandidateTitle(doc, accepted).matched);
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
