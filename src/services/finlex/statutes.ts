/**
 * @fileoverview Statute reads, address resolution, and amendment history.
 * @module services/finlex/statutes
 */

import { validationError } from '@cyanheads/mcp-ts-core/errors';
import type { Element } from '@xmldom/xmldom';
import { type Address, normalizeIdentifier, parseAddress } from './citation-grammar.js';
import { getDocument } from './client.js';
import { documentTitle, credit as finlexCredit } from './document-metadata.js';
import { editorialScope } from './editorial-scope.js';
import { resolveStatute } from './identity.js';
import {
  type Evidence,
  elementPath,
  logicalSiblings,
  statuteHistory,
  statuteSnapshot,
  versionGroup,
} from './statute-history.js';
import {
  amendmentRows,
  commencementBlocks,
  decreeTitles,
  helsinkiToday,
  originalReference,
  statuteBasics,
  statuteCatalog,
  statuteHasText,
  statuteLabel,
  statuteReferences,
  statuteWork,
} from './statute-metadata.js';
import type { Language, StatuteCollection } from './vocabulary.js';
import {
  attr,
  children,
  desc,
  expressionUri,
  isOmission,
  markdown,
  plain,
  subsectionNumber,
} from './xml.js';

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
const partialSectionGuidance =
  'This text prints only part of the section. Omitted parts show as – – –, and a subsection after an omission has no stated number. Request the section without a subsection or item to read every printed part.';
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
  if (input.collection === 'as_enacted' && (date || version)) {
    throw validationError(
      'Use asof or version with the consolidated collection. Omit both for as_enacted.',
      { reason: 'asof_with_as_enacted' },
    );
  }
  if (date && version) {
    throw validationError('Use either asof or version for consolidated wording.', {
      reason: 'conflicting_statute_selectors',
    });
  }
  const asof =
    input.collection === 'consolidated' && !version ? (date ?? helsinkiToday()) : undefined;
  const identity = await resolveStatute(
    input.statute,
    input.collection,
    input.language,
    signal,
    date,
  );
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
      guidance: version
        ? 'Use filaw_list_amendments with this statute and language to find served version labels.'
        : identityGuidance,
      ...selector,
    };
  const snapshot = statuteSnapshot(doc);
  const title = documentTitle(doc);
  const alternate = counterpart && documentTitle(counterpart);
  const basics = statuteBasics(doc);
  const history = statuteHistory(
    snapshot,
    labels,
    asof,
    signal,
    input.language === 'fin' ? title : alternate,
  );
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
      ...(identity.notice && { notices: [identity.notice] }),
      as_enacted: consolidated
        ? originalReference(work, input.language, identity.number)
        : undefined,
    },
    work,
    basics,
  };
}

function numberOf(node: Element, tag: string, allowPath = true): string | undefined {
  const display = plain(children(node, 'num')[0]);
  const match = /^(\d+(?:\s*[a-z])?)(?=\s*(?:§|luku|kap\.?|\)|\.|$))/iu.exec(display);
  if (match?.[1]) return normalizeIdentifier(match[1]);
  if (!allowPath) return;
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
  numberedItems = false,
): { node: Element; address: Address }[] {
  const sectionId = normalizeIdentifier(address.section);
  const chapter = address.chapter && normalizeIdentifier(address.chapter);
  return sections.flatMap<{ node: Element; address: Address }>((section) => {
    const canonical = addressOf(section);
    if (canonical?.section !== sectionId || (chapter && canonical.chapter !== chapter)) return [];
    const moments = children(section, 'subsection');
    const scopes = address.subsection
      ? moments.filter((moment) => subsectionNumber(moment) === address.subsection)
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
      const subsection = scope === section ? undefined : subsectionNumber(scope);
      const items = ['paragraph', 'point', 'item'].flatMap((tag) => desc(scope, tag));
      return items
        .filter((item) => {
          const path = elementPath(item) ?? '';
          const tag = item.localName === 'paragraph' ? 'para' : item.nodeName;
          return (
            !path.includes('__subpara_') &&
            Number(numberOf(item, tag, !numberedItems)) === address.item
          );
        })
        .map((node) => ({
          node,
          address: {
            ...canonical,
            ...(subsection !== undefined && { subsection }),
            item: address.item,
          },
        }));
    });
  });
}

/** The section at this address prints only some of its parts, so a narrower miss is not final. */
function printsPart(sections: Element[], address: Address): boolean {
  return resolveAddress(sections, { section: address.section, chapter: address.chapter }).some(
    ({ node }) => desc(node, 'hcontainer').some(isOmission),
  );
}

/** Index only commencement blocks cited by evidence actually returned to the caller. */
function evidenceIndex() {
  const blocks = new Map<string, string>();
  return {
    rows(evidence: Evidence[]) {
      return evidence.map(({ commencement, ...row }) => {
        if (!commencement || !row.label) return row;
        blocks.set(row.label, commencement);
        return { ...row, commencement_label: row.label };
      });
    },
    get blocks() {
      return blocks.size ? Object.fromEntries(blocks) : undefined;
    },
  };
}

/** Read one or more address selectors from the same source snapshot and history. */
export async function getProvision(
  input: Selection & { provisions: Provision[] },
  signal: AbortSignal,
) {
  const addresses = input.provisions.map((requested) => {
    const address = typeof requested === 'string' ? parseAddress(requested) : requested;
    return { address, requested };
  });
  const selected = await select(input, signal);
  if (selected.status !== 'found') return selected;
  const { snapshot, identity, history } = selected;
  const evidence = evidenceIndex();
  const provisions = await Promise.all(
    addresses.map(async ({ address, requested }) => {
      if (!address) {
        return {
          status: 'not_found' as const,
          requested,
          reason: 'invalid_provision_address' as const,
          guidance: 'Use a provision address such as 7:3, 7 luku 3 §, or an address object.',
        };
      }
      let matches = resolveAddress(snapshot.sections, address);
      let source = snapshot;
      let branch: string | undefined;
      if (identity.asof && (address.subsection || address.item)) {
        const candidates = resolveAddress(snapshot.sections, {
          section: address.section,
          chapter: address.chapter,
        });
        const group = versionGroup(candidates.map(({ node }) => node));
        // A structural paragraph ID can belong to an unnumbered clause following a list.
        // It must not shadow a numbered item in another branch.
        if (group && address.item) {
          matches = resolveAddress(
            candidates.map(({ node }) => node),
            address,
            true,
          );
        }
        const first = candidates[0];
        if (
          matches.length < 2 &&
          first &&
          (group || (!matches.length && candidates.length === 1))
        ) {
          const parent = await history.resolve(first.node);
          if (parent.snapshot !== snapshot || group) {
            source = parent.snapshot;
            matches = resolveAddress([parent.node], address, Boolean(group));
            branch = group && parent.label;
          }
          if (
            group &&
            !matches.length &&
            parent.label &&
            parent.state !== 'snapshot' &&
            parent.snapshot_variants?.length
          ) {
            // An active branch can omit a descendant that appears in an adopted replacement.
            const pending = parent.snapshot_variants.toSorted((a, b) =>
              a.label.localeCompare(b.label),
            );
            for (const { label } of pending) {
              const candidate = group.find((variant) => variant.label === label);
              if (!candidate || candidate.node === parent.node) continue;
              const adopted = resolveAddress([candidate.node], address, true);
              if (!adopted.length) continue;
              source = snapshot;
              matches = adopted;
              branch = label;
              break;
            }
          }
          if (parent.issues.length && (!matches.length || (group && !parent.label))) {
            return {
              status: 'unresolved' as const,
              requested,
              evidence: evidence.rows(parent.evidence),
              unresolved: parent.issues,
            };
          }
        }
      }
      const match = matches[0];
      if (!match)
        return {
          status: 'not_found' as const,
          requested,
          guidance:
            (address.subsection || address.item) && printsPart(source.sections, address)
              ? partialSectionGuidance
              : missGuidance,
        };
      const path = elementPath(match.node);
      const samePath = path && matches.every(({ node }) => elementPath(node) === path);
      const versionMatches = samePath && versionGroup(matches.map(({ node }) => node));
      if (matches.length > 1 && !samePath) {
        const candidates = matches.map((item) => item.address);
        // Items in unnumbered subsections share one address, which leaves nothing to choose.
        const repeated =
          new Set(candidates.map((candidate) => JSON.stringify(candidate))).size <
          candidates.length;
        return {
          status: 'ambiguous' as const,
          requested,
          candidates,
          guidance:
            repeated && printsPart(source.sections, address)
              ? partialSectionGuidance
              : 'Choose a chapter or subsection from the candidates.',
        };
      }
      const resolved = versionMatches
        ? await history.resolveGroup(versionMatches, source)
        : await history.resolve(match.node, source, branch);
      const result = {
        requested,
        address: match.address,
        heading: resolved.heading,
        snapshot_wording:
          source === snapshot &&
          (matches.length === 1 ||
            (versionMatches && identity.asof && resolved.label && resolved.snapshot === snapshot))
            ? markdown(versionMatches ? resolved.node : match.node, snapshot.uri)
            : undefined,
        snapshot_variants: resolved.snapshot_variants,
        expression_versions: [
          ...new Set(resolved.evidence.flatMap((item) => statuteLabel(item.expression_uri) ?? [])),
        ],
        evidence: evidence.rows(resolved.evidence),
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
        markdown: !identity.asof && !versionMatches ? resolved.text : undefined,
        in_force_wording: identity.asof ? resolved.text : undefined,
        snapshot_wording:
          identity.asof && result.snapshot_wording === resolved.text
            ? undefined
            : result.snapshot_wording,
      };
    }),
  );
  return {
    status: 'found' as const,
    ...identity,
    provisions,
    commencement_blocks: evidence.blocks,
  };
}

type ChapterResolution = Awaited<ReturnType<ReturnType<typeof statuteHistory>['resolve']>>;

function chapterWording(
  chapter: ChapterResolution,
  number: string | undefined,
  sections: {
    path?: string | undefined;
    wording?: string | undefined;
    snapshot_variants?: { label: string; wording?: string | undefined }[] | undefined;
  }[],
): string | undefined {
  if (!chapter.text || chapter.snapshot_variants?.length || chapter.state === 'repealed')
    return chapter.text;
  const sectionsByPath = Map.groupBy(sections, ({ path }) => path);
  const represented = (node: Element, text: string): boolean => {
    if (node.localName === 'section') {
      const path = elementPath(node);
      return Boolean(
        path &&
          sectionsByPath
            .get(path)
            ?.some(
              ({ wording, snapshot_variants }) =>
                wording === text || snapshot_variants?.some((variant) => variant.wording === text),
            ),
      );
    }
    if (node.localName === 'heading') return text === chapter.heading;
    return (
      node.localName === 'num' &&
      Boolean(number && /^\d+(?:\s*[a-z])?\s*(?:luku|kap\.?|\.)?$/iu.test(text)) &&
      numberOf(chapter.node, 'chp') === number
    );
  };
  if (chapter.composedParts) {
    const residual = chapter.composedParts
      .flatMap(({ node, text }) => (text && !represented(node, text) ? [text] : []))
      .join('\n\n');
    return residual || undefined;
  }
  const residual = markdown(chapter.node, chapter.snapshot.uri, false, (node) => {
    const isIdentity =
      node.parentElement === chapter.node &&
      (node.localName === 'heading' || node.localName === 'num');
    const isRepresentedSection =
      node.localName === 'section' && sectionsByPath.has(elementPath(node));
    return (
      (isIdentity || isRepresentedSection) &&
      represented(node, markdown(node, chapter.snapshot.uri))
    );
  });
  return residual || undefined;
}

/** Expose the selected statute's outline, chapter, or published commencement blocks. */
export async function getStatute(
  input: Selection & { part?: string | undefined; include_evidence?: boolean | undefined },
  signal: AbortSignal,
) {
  const part = input.part?.trim() || undefined;
  const chapter =
    part && part !== 'entry_into_force'
      ? /^(\d+(?:\s*[a-z])?)\s*(?:luku|kap\.?)?$/iu.exec(part)?.[1]
      : undefined;
  if (part && part !== 'entry_into_force' && !chapter) {
    throw validationError('Select a chapter such as 7 luku or use entry_into_force.', {
      reason: 'invalid_statute_part',
    });
  }
  const selected = await select(input, signal);
  if (selected.status !== 'found') return selected;
  const { snapshot, identity, history, work, basics } = selected;
  const { doc, uri } = snapshot;
  const citations = await statuteReferences(doc, work, input.language, signal);
  const base = { ...identity, ...basics, ...citations, part };
  const outlineDecrees = async () => {
    if (part || !citations.issued_under_this_act.length) return {};
    const { rows, notices } = await decreeTitles(
      citations.issued_under_this_act,
      input.language,
      signal,
    );
    return {
      issued_under_this_act: rows,
      ...(notices.length && { notices: [...(identity.notices ?? []), ...notices] }),
    };
  };
  if (!statuteHasText(doc)) {
    return {
      ...base,
      ...(await outlineDecrees()),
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
  const evidence = evidenceIndex();
  const summarize = (node: Element, result: ChapterResolution) => ({
    heading: result.heading,
    path: elementPath(node),
    state: result.issues.length ? ('unresolved' as const) : result.state,
    evidence: chapter || input.include_evidence ? evidence.rows(result.evidence) : undefined,
    unresolved: result.issues,
    wording: chapter ? result.text : undefined,
    snapshot_variants: chapter
      ? result.snapshot_variants
      : result.snapshot_variants?.map(({ label, effective_from }) => ({ label, effective_from })),
  });
  const chapterId = chapter && normalizeIdentifier(chapter);
  const chosen = logicalSiblings(
    chapterId
      ? snapshot.chapters.filter((node) => numberOf(node, 'chp') === chapterId)
      : snapshot.chapters,
  );
  const sectionsByChapter = Map.groupBy(
    logicalSiblings(snapshot.sections).map((node) => ({ node, address: addressOf(node) })),
    ({ node }) => {
      for (let parent = node.parentElement; parent; parent = parent.parentElement) {
        if (parent.localName === 'chapter') return elementPath(parent) ?? parent;
      }
      return;
    },
  );
  const summarizeSection = async ({
    node,
    address,
  }: {
    node: Element;
    address: Address | undefined;
  }) => ({ address, ...summarize(node, await history.resolve(node)) });
  const chapterRows = await Promise.all(
    chosen.map(async (node) => {
      const number = numberOf(node, 'chp');
      const [result, sections] = await Promise.all([
        chapter ? history.resolve(node) : undefined,
        Promise.all((sectionsByChapter.get(elementPath(node) ?? node) ?? []).map(summarizeSection)),
      ]);
      if (!result) {
        return {
          number,
          heading: plain(children(node, 'heading')[0]) || undefined,
          path: elementPath(node),
          sections,
        };
      }
      const details = summarize(node, result);
      const sectionEvidence = new Set(
        sections.flatMap((section) => section.evidence?.map((row) => JSON.stringify(row)) ?? []),
      );
      const sectionIssues = new Set(
        sections.flatMap((section) => section.unresolved.map((row) => JSON.stringify(row))),
      );
      details.evidence = details.evidence?.filter(
        (row) => !sectionEvidence.has(JSON.stringify(row)),
      );
      details.unresolved = details.unresolved.filter(
        (row) => !sectionIssues.has(JSON.stringify(row)),
      );
      details.wording = chapterWording(result, number, sections);
      return { number, ...details, sections };
    }),
  );
  const sections = chapter
    ? []
    : await Promise.all((sectionsByChapter.get(undefined) ?? []).map(summarizeSection));
  const status = chapter && !chosen.length ? ('part_not_found' as const) : ('found' as const);
  return {
    ...base,
    ...(await outlineDecrees()),
    status,
    chapters: chapterRows,
    commencement_blocks: evidence.blocks,
    sections,
    guidance:
      status === 'part_not_found'
        ? 'Omit part to read the statute outline and choose an available chapter.'
        : undefined,
    unnumbered_text:
      !snapshot.chapters.length && !snapshot.sections.length ? citations.downloads.akn : undefined,
  };
}

/** List amendment acts with filters for recorded dates, status, and editorial section scope. */
export async function listAmendments(
  input: {
    statute: string;
    language: Language;
    effective_from?: string | undefined;
    effective_to?: string | undefined;
    status?: string | undefined;
    provision?: Provision | undefined;
    limit: number;
    offset: number;
  },
  signal: AbortSignal,
) {
  const requested = input.provision;
  let provision = typeof requested === 'string' ? parseAddress(requested) : requested;
  if (
    requested &&
    (!provision || provision.subsection !== undefined || provision.item !== undefined)
  )
    throw validationError('Select a section without a subsection or item.', {
      reason: 'invalid_amendment_provision',
    });
  if (provision) {
    const chapter = provision.chapter && normalizeIdentifier(provision.chapter);
    provision = { section: normalizeIdentifier(provision.section), ...(chapter && { chapter }) };
  }
  const from = input.effective_from?.trim() || undefined;
  const to = input.effective_to?.trim() || undefined;
  if (from && to && from > to)
    throw validationError('Set effective_from on or before effective_to.', {
      reason: 'invalid_effective_date_range',
    });
  const asof = helsinkiToday();
  const selector = { language: input.language, asof, ...credit };
  const identity = await resolveStatute(input.statute, 'consolidated', input.language, signal);
  if (identity.status !== 'found') return { ...identity, ...selector };
  // The one chapter holding the section number in the current text, which chapterless notes name.
  let sectionChapter: string | undefined;
  if (provision && desc(identity.doc, 'chapter').length) {
    const section = provision.section;
    const chapters = new Set(
      desc(identity.doc, 'section').flatMap((node) => {
        const address = addressOf(node);
        return address?.section === section ? [address.chapter] : [];
      }),
    );
    if (chapters.size === 1) sectionChapter = chapters.values().next().value;
    else if (!provision.chapter)
      throw validationError('Specify a chapter to identify the requested section.', {
        reason: 'ambiguous_amendment_provision',
      });
    if (!provision.chapter && sectionChapter) provision = { ...provision, chapter: sectionChapter };
  }
  const labels = await versionCatalog(identity.uri, input.language, signal);
  const candidates = [...amendmentRows(identity.doc)]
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
        act: row.act,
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
  let unscoped = 0;
  const rows = provision
    ? candidates.flatMap((row) => {
        const scope = editorialScope(row.editorial_note, provision, sectionChapter);
        if (scope.match) return [{ ...row, change: scope.change }];
        if (scope.uncertain) unscoped++;
        return [];
      })
    : candidates;
  const limit = Math.min(input.limit, 100);
  const next = input.offset + limit;
  return {
    status: 'found' as const,
    ...selector,
    statute: identity.number,
    expression_uri: expressionUri(identity.doc),
    first_served_version: labels[0],
    rows: rows.slice(input.offset, next),
    ...(provision && { unscoped_rows: unscoped }),
    limit,
    offset: input.offset,
    total: rows.length,
    next_offset: next < rows.length ? next : undefined,
    limit_clamp: input.limit > limit ? 'The requested limit was reduced to 100.' : undefined,
  };
}
