/**
 * @fileoverview Statute reads, address resolution, and amendment history.
 * @module services/finlex/statutes
 */

import { validationError } from '@cyanheads/mcp-ts-core/errors';
import type { Element } from '@xmldom/xmldom';
import { normalizeIdentifier } from './citation-grammar.js';
import { getDocument } from './client.js';
import { credit as finlexCredit } from './document-metadata.js';
import { parseAddress, resolveStatute } from './identity.js';
import { elementPath, statuteHistory, statuteSnapshot } from './statute-history.js';
import {
  actNumber,
  amendmentRows,
  commencementBlocks,
  helsinkiToday,
  originalReference,
  sourceLinks,
  statuteBasics,
  statuteCatalog,
  statuteHasText,
  statuteLabel,
  statuteReferences,
  statuteTitle,
  statuteWork,
} from './statute-metadata.js';
import type { Language, StatuteCollection } from './vocabulary.js';
import { attr, children, desc, expressionUri, markdown, plain } from './xml.js';

type Address = {
  chapter?: string | undefined;
  section: string;
  subsection?: number | undefined;
  item?: number | undefined;
};
type Provision = Address | string;
type Selection = {
  statute: string;
  language: Language;
  collection: StatuteCollection;
  asof?: string | undefined;
  version?: string | undefined;
};
const missGuidance =
  'Use filaw_get_statute for the outline or filaw_list_amendments for other versions.';
const identityGuidance =
  'Use filaw_lookup_citation or filaw_search_statutes to confirm the statute. Try the other language if the expression is missing.';
const credit = { source_credit: finlexCredit };

const versionCatalogs = new Map<string, { labels: readonly string[]; expiresAt: number }>();
const versionCatalogTtlMs = 10 * 60_000;
const maxVersionCatalogs = 64;

async function versionCatalog(uri: string, language: Language, signal: AbortSignal) {
  signal.throwIfAborted();
  const cached = versionCatalogs.get(uri);
  if (cached) {
    versionCatalogs.delete(uri);
    if (cached.expiresAt > Date.now()) {
      versionCatalogs.set(uri, cached);
      return cached.labels;
    }
  }

  const work = statuteWork(uri);
  const uris = await statuteCatalog(work, signal);
  signal.throwIfAborted();
  const labels = Object.freeze(
    uris
      .filter((entry) => entry.startsWith(`${work}/${language}@`))
      .flatMap((entry) => statuteLabel(entry) ?? [])
      .sort(),
  );
  versionCatalogs.set(uri, { labels, expiresAt: Date.now() + versionCatalogTtlMs });
  for (const oldest of versionCatalogs.keys()) {
    if (versionCatalogs.size <= maxVersionCatalogs) break;
    versionCatalogs.delete(oldest);
  }
  return labels;
}

async function select(input: Selection, signal: AbortSignal) {
  const version = input.version?.trim() || undefined;
  const date = input.asof?.trim() || undefined;
  if ((date && version) || (input.collection === 'as_enacted' && (date || version))) {
    throw validationError(
      'Use asof or version with the consolidated collection. Omit both for as_enacted.',
    );
  }
  const asof =
    input.collection === 'consolidated' && !version ? (date ?? helsinkiToday()) : undefined;
  const identity = await resolveStatute(input.statute, input.collection, input.language, signal);
  const selector = {
    collection: input.collection,
    language: input.language,
    asof,
    version,
    ...credit,
  };
  if (identity.status !== 'found') return { ...identity, ...selector };
  const work = statuteWork(identity.uri);
  const consolidated = input.collection === 'consolidated';
  const [labels, doc, counterpart] = await Promise.all([
    consolidated ? versionCatalog(identity.uri, input.language, signal) : [],
    version && statuteLabel(identity.uri) !== version
      ? getDocument(`${work}/${input.language}@${version}`, signal)
      : identity.doc,
    getDocument(
      `${work}/${input.language === 'fin' ? 'swe' : 'fin'}@${consolidated ? (version ?? 'latest') : ''}`,
      signal,
    ),
  ]);
  if (!doc)
    return {
      status: 'not_found' as const,
      found: false as const,
      guidance: identityGuidance,
      ...selector,
    };
  const snapshot = statuteSnapshot(doc);
  const title = statuteTitle(doc);
  const alternate = counterpart && statuteTitle(counterpart);
  const basics = statuteBasics(doc);
  const history = statuteHistory(snapshot, labels, asof, signal);
  await history.validateFloor();
  return {
    status: 'found' as const,
    snapshot,
    history,
    identity: {
      ...selector,
      statute: identity.number,
      expression_uri: snapshot.uri,
      expression_version: snapshot.label,
      latest_version: statuteLabel(identity.uri),
      first_served_version: labels[0],
      title_fin: input.language === 'fin' ? title : alternate,
      title_swe: input.language === 'swe' ? title : alternate,
      authoritative: basics.authoritative,
      as_enacted: consolidated
        ? originalReference(work, input.language, identity.number)
        : undefined,
    },
    work,
    basics,
  };
}

function numberOf(node: Element, tag: string): string | undefined {
  const display = plain(children(node, 'num')[0]);
  const match = /^(\d+(?:\s*[a-z])?)(?=\s*(?:§|luku|kap\.?|\)|\.|$))/iu.exec(display);
  if (match?.[1]) return normalizeIdentifier(match[1]);
  return new RegExp(`(?:^|__)${tag}_([\\w-]+)$`).exec(elementPath(node) ?? '')?.[1];
}

function addressOf(section: Element): Address | undefined {
  const sectionId = numberOf(section, 'sec');
  if (!sectionId) return undefined;
  const chapter = /(?:^|__)chp_([^_]+)/.exec(elementPath(section) ?? '')?.[1];
  return { section: sectionId, ...(chapter ? { chapter } : {}) };
}

function resolveAddress(
  sections: Element[],
  address: Address,
): { node: Element; address: Address }[] {
  const sectionId = normalizeIdentifier(address.section);
  const chapter = address.chapter && normalizeIdentifier(address.chapter);
  return sections.flatMap<{ node: Element; address: Address }>((section) => {
    const canonical = addressOf(section);
    if (canonical?.section !== sectionId || (chapter && canonical.chapter !== chapter)) return [];
    const moments = children(section, 'subsection');
    const scopes = address.subsection
      ? moments.filter(
          (moment, index) => Number(numberOf(moment, 'subsec') ?? index + 1) === address.subsection,
        )
      : moments;
    if (!address.item) {
      return address.subsection
        ? scopes.map((node) => ({
            node,
            address: { ...canonical, subsection: address.subsection },
          }))
        : [{ node: section, address: canonical }];
    }
    const parents = address.subsection || moments.length ? scopes : [section];
    return parents.flatMap((scope) => {
      const items = ['paragraph', 'point', 'item'].flatMap((tag) => desc(scope, tag));
      return items
        .filter((item) => {
          const path = elementPath(item) ?? '';
          const tag = item.localName === 'paragraph' ? 'para' : item.nodeName;
          return !path.includes('__subpara_') && Number(numberOf(item, tag)) === address.item;
        })
        .map((node) => ({
          node,
          address: {
            ...canonical,
            ...(scope !== section
              ? { subsection: Number(numberOf(scope, 'subsec') ?? moments.indexOf(scope) + 1) }
              : {}),
            item: address.item,
          },
        }));
    });
  });
}

/** Read one or more address selectors from the same source snapshot and history. */
export async function getProvision(
  input: Selection & { provisions: Provision[] },
  signal: AbortSignal,
) {
  const addresses = input.provisions.map((requested) => {
    const address = typeof requested === 'string' ? parseAddress(requested) : requested;
    if (!address)
      throw validationError(
        'Use a provision address such as 7:3, 7 luku 3 §, or an address object.',
      );
    return { address, requested };
  });
  const selected = await select(input, signal);
  if (selected.status !== 'found') return selected;
  const { snapshot, identity, history } = selected;
  const provisions = await Promise.all(
    addresses.map(async ({ address, requested }) => {
      let matches = resolveAddress(snapshot.sections, address);
      let source = snapshot;
      if (!matches.length && identity.asof && (address.subsection || address.item)) {
        const candidates = resolveAddress(snapshot.sections, {
          section: address.section,
          chapter: address.chapter,
        });
        if (candidates.length === 1 && candidates[0]) {
          const parent = await history.resolve(candidates[0].node);
          if (parent.snapshot !== snapshot) {
            source = parent.snapshot;
            matches = resolveAddress([parent.node], address);
          }
          if (!matches.length && parent.issues.length) {
            return {
              status: 'unresolved' as const,
              requested,
              evidence: parent.evidence,
              unresolved: parent.issues,
            };
          }
        }
      }
      if (matches.length > 1)
        return {
          status: 'ambiguous' as const,
          requested,
          candidates: matches.map((item) => item.address),
          guidance: 'Choose a chapter or subsection from the candidates.',
        };
      const match = matches[0];
      if (!match) return { status: 'not_found' as const, requested, guidance: missGuidance };
      const resolved = await history.resolve(match.node, source);
      const result = {
        requested,
        address: match.address,
        heading: resolved.heading,
        snapshot_wording: source === snapshot ? markdown(match.node, snapshot.uri) : undefined,
        expression_versions: [
          ...new Set(resolved.evidence.flatMap((item) => statuteLabel(item.expression_uri) ?? [])),
        ],
        evidence: resolved.evidence,
      };
      if (resolved.state === 'future')
        return {
          ...result,
          status: 'not_yet_in_force' as const,
          in_force_wording: resolved.issues.length ? undefined : resolved.text || undefined,
          predecessor: resolved.issues.length
            ? ('unresolved' as const)
            : resolved.text
              ? ('established' as const)
              : ('absent' as const),
          unresolved: resolved.issues.length ? resolved.issues : undefined,
          proven_wording: resolved.issues.length ? resolved.text : undefined,
        };
      if (resolved.issues.length)
        return {
          ...result,
          status: 'unresolved' as const,
          unresolved: resolved.issues,
          proven_wording: resolved.text || undefined,
        };
      if (resolved.state === 'absent')
        return { ...result, status: 'not_found' as const, guidance: missGuidance };
      if (resolved.state === 'repealed')
        return { ...result, status: 'repealed' as const, markdown: resolved.text };
      return {
        ...result,
        status: 'found' as const,
        markdown: resolved.text,
        in_force_wording: identity.asof ? resolved.text : undefined,
      };
    }),
  );
  return { status: 'found' as const, ...identity, provisions };
}

/** Expose the selected statute's outline, chapter, or published commencement blocks. */
export async function getStatute(
  input: Selection & { part?: string | undefined },
  signal: AbortSignal,
) {
  const part = input.part?.trim() || undefined;
  const chapter =
    part && part !== 'entry_into_force'
      ? /^(\d+(?:\s*[a-z])?)\s*(?:luku|kap\.?)?$/iu.exec(part)?.[1]
      : undefined;
  if (part && part !== 'entry_into_force' && !chapter) {
    throw validationError('Select a chapter such as 7 luku or use entry_into_force.');
  }
  const selected = await select(input, signal);
  if (selected.status !== 'found') return selected;
  const { snapshot, identity, history, work, basics } = selected;
  const { doc, uri } = snapshot;
  const citations = await statuteReferences(doc, work, input.language, signal);
  const base = { ...identity, ...basics, ...citations, part };
  if (!statuteHasText(doc)) {
    return {
      ...base,
      status: 'title_only' as const,
      guidance: 'Finlex serves the title only. Consult the available manifestation links.',
    };
  }
  if (part === 'entry_into_force') {
    const amendments = amendmentRows(doc);
    const blocks = commencementBlocks(doc).map((block) => {
      const label = attr(block, 'eId')?.match(/^entryIntoForce_(\d{8})$/)?.[1];
      const row = label && amendments.get(label);
      return {
        path: elementPath(block),
        label,
        effective_from: row ? row.starts : basics.effective_from ? [basics.effective_from] : [],
        effective_to: row ? row.ends : basics.effective_to ? [basics.effective_to] : [],
        markdown: markdown(block, uri),
      };
    });
    return { ...base, status: 'found' as const, commencement: blocks };
  }
  const summarize = async (node: Element) => {
    const result = await history.resolve(node);
    return {
      heading: result.heading,
      path: elementPath(node),
      state: result.issues.length ? ('unresolved' as const) : result.state,
      evidence: result.evidence,
      unresolved: result.issues,
      wording: chapter ? result.text : undefined,
    };
  };
  const chapterId = chapter && normalizeIdentifier(chapter);
  const chosen = chapterId
    ? snapshot.chapters.filter((node) => numberOf(node, 'chp') === chapterId)
    : snapshot.chapters;
  const sectionsByChapter = Map.groupBy(
    snapshot.sections.map((node) => ({ node, address: addressOf(node) })),
    ({ address }) => address?.chapter,
  );
  const summarizeSection = async ({
    node,
    address,
  }: {
    node: Element;
    address: Address | undefined;
  }) => ({ address, ...(await summarize(node)) });
  const chapterRows = await Promise.all(
    chosen.map(async (node) => {
      const number = numberOf(node, 'chp');
      const [details, sections] = await Promise.all([
        chapter
          ? summarize(node)
          : Promise.resolve({
              heading: plain(children(node, 'heading')[0]) || undefined,
              path: elementPath(node),
            }),
        Promise.all((sectionsByChapter.get(number) ?? []).map(summarizeSection)),
      ]);
      return { number, ...details, sections };
    }),
  );
  const sections = chapter
    ? []
    : await Promise.all((sectionsByChapter.get(undefined) ?? []).map(summarizeSection));
  const status = chapter && !chosen.length ? ('part_not_found' as const) : ('found' as const);
  return {
    ...base,
    status,
    chapters: chapterRows,
    sections,
    guidance:
      status === 'part_not_found'
        ? 'Omit part to read the statute outline and choose an available chapter.'
        : undefined,
    unnumbered_text:
      !snapshot.chapters.length && !snapshot.sections.length ? sourceLinks(doc).akn : undefined,
  };
}

/** List amendment acts and filter on recorded commencement or current legal status. */
export async function listAmendments(
  input: {
    statute: string;
    language: Language;
    effective_from?: string | undefined;
    effective_to?: string | undefined;
    status?: string | undefined;
    limit: number;
    offset: number;
  },
  signal: AbortSignal,
) {
  const from = input.effective_from?.trim() || undefined;
  const to = input.effective_to?.trim() || undefined;
  if (from && to && from > to)
    throw validationError('Set effective_from on or before effective_to.');
  const asof = helsinkiToday();
  const selector = { language: input.language, asof, ...credit };
  const identity = await resolveStatute(input.statute, 'consolidated', input.language, signal);
  if (identity.status !== 'found') return { ...identity, ...selector };
  const labels = await versionCatalog(identity.uri, input.language, signal);
  const rows = [...amendmentRows(identity.doc)]
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([label, row]) => {
      const start = row.starts[0];
      const end = row.ends[0];
      const status =
        row.scoped || row.starts.length !== 1 || row.ends.length > 1 || !start
          ? ('unknown' as const)
          : asof < start
            ? ('adopted' as const)
            : end && asof > end
              ? ('expired' as const)
              : ('in_force' as const);
      return {
        act: row.act || actNumber(label),
        uri: row.uri,
        served_version: labels.includes(label) ? label : undefined,
        effective_from: row.starts,
        effective_to: row.ends,
        status,
        editorial_note: row.note,
        commencement: row.block,
        preparatory_works: row.preparatory_works,
      };
    })
    .filter(
      (row) =>
        (!input.status || input.status === row.status) &&
        ((!from && !to) ||
          row.effective_from.some((date) => (!from || date >= from) && (!to || date <= to))),
    );
  const limit = Math.min(input.limit, 100);
  const next = input.offset + limit;
  return {
    status: 'found' as const,
    ...selector,
    statute: identity.number,
    expression_uri: expressionUri(identity.doc),
    first_served_version: labels[0],
    rows: rows.slice(input.offset, next),
    limit,
    offset: input.offset,
    total: rows.length,
    next_offset: next < rows.length ? next : undefined,
    limit_clamp: input.limit > limit ? 'The requested limit was reduced to 100.' : undefined,
  };
}
