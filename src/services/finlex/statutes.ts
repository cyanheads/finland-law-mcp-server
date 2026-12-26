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
import { finlexPageUrl } from './routes.js';
import {
  type AnnexResolution,
  type Evidence,
  elementPath,
  logicalSiblings,
  type SnapshotAnnex,
  statuteHistory,
  statuteSnapshot,
  type VersionBranch,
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
  first,
  firstUnprovenSubsectionRepeat,
  isNoteAuthorial,
  isOmission,
  markdown,
  plain,
  sourceLink,
  subsectionNumber,
  type UnprovenSubsectionRepeat,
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

function unprovenRepeatGuidance(number: number, path: string): string {
  return `Subsection numbering from ${number} onward is not established because Finlex repeats subsec_${number} (${path}) without a linked prior-wording or repeal marker. Request the whole section without a subsection to read every printed subsection.`;
}

function unprovenRepeatFor(sections: Element[], address: Address) {
  if (address.subsection === undefined) return;
  for (const { node } of resolveAddress(sections, {
    section: address.section,
    chapter: address.chapter,
  })) {
    const repeat = firstUnprovenSubsectionRepeat(node);
    if (repeat && address.subsection >= repeat.number) return repeat;
  }
  return;
}
const identityGuidance =
  'Use filaw_lookup_citation or filaw_search_statutes to confirm the statute. Try the other language if the expression is missing.';
const credit = { source_credit: finlexCredit };

const versionCatalogs = new Map<
  string,
  { uris: readonly string[]; seen: ReadonlySet<string>; expiresAt: number }
>();
const versionCatalogTtlMs = 10 * 60_000;
const maxVersionCatalogs = 64;
const autoChaptersSectionThreshold = 300;

function mergeNotices(...groups: (readonly string[] | string | undefined)[]): string[] | undefined {
  const merged: string[] = [];
  for (const group of groups) {
    if (!group) continue;
    if (typeof group === 'string') merged.push(group);
    else merged.push(...group);
  }
  return merged.length ? merged : undefined;
}

function labelsForLanguage(uris: readonly string[], work: string, language: Language) {
  return Object.freeze(
    uris
      .filter((entry) => entry.startsWith(`${work}/${language}@`))
      .flatMap((entry) => statuteLabel(entry) ?? [])
      .sort(),
  );
}

async function versionCatalog(uri: string, language: Language, signal: AbortSignal) {
  signal.throwIfAborted();
  const work = statuteWork(uri);
  const cached = versionCatalogs.get(work);
  if (cached) {
    versionCatalogs.delete(work);
    if (cached.expiresAt > Date.now() && (cached.uris.includes(uri) || cached.seen.has(uri))) {
      versionCatalogs.set(work, cached);
      return labelsForLanguage(cached.uris, work, language);
    }
  }

  const uris = Object.freeze(await statuteCatalog(work, signal));
  signal.throwIfAborted();
  versionCatalogs.set(work, {
    uris,
    seen: new Set([uri]),
    expiresAt: Date.now() + versionCatalogTtlMs,
  });
  for (const oldest of versionCatalogs.keys()) {
    if (versionCatalogs.size <= maxVersionCatalogs) break;
    versionCatalogs.delete(oldest);
  }
  return labelsForLanguage(uris, work, language);
}

async function select(
  input: Selection,
  signal: AbortSignal,
  options?: { skipTemporal?: boolean; autoChaptersWhenLarge?: boolean },
) {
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
    input.collection === 'consolidated' && !version && !options?.skipTemporal
      ? (date ?? helsinkiToday())
      : undefined;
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
  if (identity.status === 'ambiguous') return { ...identity, ...selector };
  if (identity.status === 'not_found') {
    const { available_in, number, ...miss } = identity;
    const guidance =
      available_in === 'as_enacted' && number
        ? `Finlex has ${number} in the Statute Book (as_enacted), not in consolidated acts. Retry with collection: "as_enacted"${date || version ? ' and omit asof and version' : ''}.`
        : available_in === 'consolidated' && number
          ? `Finlex has ${number} in consolidated acts, not in the Statute Book (as_enacted). Retry with collection: "consolidated".`
          : miss.guidance;
    return { ...miss, guidance, ...selector };
  }
  const work = statuteWork(identity.uri);
  const consolidated = input.collection === 'consolidated';
  let skipTemporal = Boolean(options?.skipTemporal);
  let autoChaptersSectionCount: number | undefined;
  let identitySnapshot: ReturnType<typeof statuteSnapshot> | undefined;
  if (options?.autoChaptersWhenLarge && !skipTemporal && consolidated && !date && !version) {
    identitySnapshot = statuteSnapshot(identity.doc);
    if (logicalSiblings(identitySnapshot.chapters).length > 0) {
      const sectionCount = logicalSiblings(identitySnapshot.sections).length;
      if (sectionCount > autoChaptersSectionThreshold) {
        skipTemporal = true;
        autoChaptersSectionCount = sectionCount;
      }
    }
  }
  const effectiveAsof = skipTemporal ? undefined : asof;
  const [labels, doc, counterpart] = await Promise.all([
    consolidated && !skipTemporal ? versionCatalog(identity.uri, input.language, signal) : [],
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
  const snapshot =
    doc === identity.doc && identitySnapshot ? identitySnapshot : statuteSnapshot(doc);
  const page_url = finlexPageUrl(snapshot.uri, input.language);
  const title = documentTitle(doc);
  const alternate = counterpart && documentTitle(counterpart);
  const basics = statuteBasics(doc);
  const history = statuteHistory(
    snapshot,
    labels,
    effectiveAsof,
    signal,
    input.language === 'fin' ? title : alternate,
  );
  await history.validateFloor();
  return {
    status: 'found' as const,
    snapshot,
    history,
    autoChaptersSectionCount,
    identity: {
      ...selector,
      asof: effectiveAsof,
      statute: identity.number,
      expression_uri: snapshot.uri,
      ...(page_url && { page_url }),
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

const sectionNoteParents = new Set<string | null>(['chapter', 'part', 'body']);

function enclosingSection(node: Element | undefined): Element | undefined {
  for (let current: Element | null = node ?? null; current; current = current.parentElement) {
    if (current.localName === 'section') return current;
  }
  return undefined;
}

function sectionFamily(section: Element): Element[] {
  const parent = section.parentElement;
  const path = elementPath(section);
  if (!parent || !path) return [section];
  const samePath = children(parent, 'section').filter((item) => elementPath(item) === path);
  const group = versionGroup(samePath);
  return group?.some(({ node }) => node === section) ? group.map(({ node }) => node) : [section];
}

/**
 * Collect Finlex editorial remarks (`noteAuthorial`) attached to the section enclosing `node`,
 * in published document order: descendants inside the section (or all variants in its
 * `versionGroup` family on exact/unselected reads) plus parent siblings between and immediately
 * following the family up to the next non-`noteAuthorial` sibling.
 */
function sectionEditorialNotes(
  node: Element | undefined,
  uri: string,
  includeAllFamilyDescendants: boolean,
): string[] | undefined {
  const section = enclosingSection(node);
  if (!section) return undefined;
  const family = sectionFamily(section);
  const familySet = new Set(family);
  const notes: Element[] = [];
  const parent = section.parentElement;
  const firstMember = family[0];
  const lastMember = family.at(-1);
  if (parent && sectionNoteParents.has(parent.localName) && firstMember && lastMember) {
    const siblings = children(parent);
    const firstIdx = siblings.indexOf(firstMember);
    const lastIdx = siblings.indexOf(lastMember);
    if (firstIdx >= 0 && lastIdx >= firstIdx) {
      for (let i = firstIdx; i <= lastIdx; i++) {
        const sibling = siblings[i];
        if (!sibling) continue;
        if (familySet.has(sibling)) {
          if (includeAllFamilyDescendants || sibling === section) {
            notes.push(...desc(sibling, 'hcontainer').filter(isNoteAuthorial));
          }
        } else if (isNoteAuthorial(sibling)) {
          notes.push(sibling);
        }
      }
      for (let i = lastIdx + 1; i < siblings.length; i++) {
        const sibling = siblings[i];
        if (!sibling || !isNoteAuthorial(sibling)) break;
        notes.push(sibling);
      }
    }
  } else {
    for (const member of includeAllFamilyDescendants ? family : [section]) {
      notes.push(...desc(member, 'hcontainer').filter(isNoteAuthorial));
    }
  }
  const rendered = notes.map((note) => markdown(note, uri)).filter((text) => text.length > 0);
  return rendered.length > 0 ? rendered : undefined;
}

/** Direct `noteAuthorial` children of a chapter that follow a `<section>` and belong to it. */
function sectionAssignedNotes(chapterNode: Element): Set<Element> {
  const assigned = new Set<Element>();
  let afterSection = false;
  for (const child of children(chapterNode)) {
    if (child.localName === 'section') {
      afterSection = true;
    } else if (isNoteAuthorial(child)) {
      if (afterSection) assigned.add(child);
    } else {
      afterSection = false;
    }
  }
  return assigned;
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

const annexAddressHint = /^(?:liite|bilaga|attachment)(?:\b|_)/iu;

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
        const isAnnex = typeof requested === 'string' && annexAddressHint.test(requested.trim());
        return {
          status: 'not_found' as const,
          requested,
          reason: 'invalid_provision_address' as const,
          guidance: isAnnex
            ? 'Annexes are read with filaw_get_statute using part (such as "liite 1", "bilaga 1", "liite", or "attachment_1"). Use filaw_get_provision for numbered sections and subsections.'
            : 'Use a provision address such as 7:3, 7 luku 3 §, or an address object.',
        };
      }
      let matches = resolveAddress(snapshot.sections, address);
      let source = snapshot;
      let branch: VersionBranch | undefined;
      let resolvedParent: ChapterResolution | undefined;
      const unresolvedRepeat = (repeat: UnprovenSubsectionRepeat) => {
        const repeatEvidence = history.evidenceFor(repeat.nodes, source, repeat.path);
        const editorial_notes = sectionEditorialNotes(repeat.nodes[0], source.uri, true);
        return {
          status: 'unresolved' as const,
          requested,
          guidance: unprovenRepeatGuidance(repeat.number, repeat.path),
          ...(editorial_notes && { editorial_notes }),
          expression_versions: [
            ...new Set(repeatEvidence.flatMap((item) => statuteLabel(item.expression_uri) ?? [])),
          ],
          evidence: evidence.rows(repeatEvidence),
          unresolved: [{ path: repeat.path, reason: 'ambiguous_element_identity' as const }],
        };
      };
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
          resolvedParent = parent;
          if (parent.snapshot !== snapshot || group) {
            source = parent.snapshot;
            matches = resolveAddress([parent.node], address, Boolean(group));
            branch = group && parent.variant ? { label: parent.label } : undefined;
          }
          if (group && !matches.length && parent.variant && parent.snapshot_variants?.length) {
            // An active branch can omit a descendant that appears in an adopted replacement.
            const pending = parent.snapshot_variants.toSorted((a, b) =>
              (a.label ?? '').localeCompare(b.label ?? ''),
            );
            for (const { label } of pending) {
              const candidate = group.find((variant) => variant.label === label);
              if (!candidate || candidate.node === parent.node) continue;
              const adopted = resolveAddress([candidate.node], address, true);
              if (!adopted.length) continue;
              source = snapshot;
              matches = adopted;
              branch = { label };
              break;
            }
          }
          if (parent.issues.length && (!matches.length || (group && !parent.variant))) {
            if (!matches.length && address.subsection !== undefined) {
              const repeat = firstUnprovenSubsectionRepeat(parent.node);
              if (repeat && address.subsection >= repeat.number) return unresolvedRepeat(repeat);
            }
            const editorial_notes = sectionEditorialNotes(
              parent.node,
              parent.snapshot.uri,
              !parent.variant,
            );
            return {
              status: 'unresolved' as const,
              requested,
              ...(editorial_notes && { editorial_notes }),
              evidence: evidence.rows(parent.evidence),
              unresolved: parent.issues,
            };
          }
        }
      }
      const match = matches[0];
      if (!match) {
        const repeat =
          resolvedParent?.state === 'absent' || resolvedParent?.state === 'repealed'
            ? undefined
            : unprovenRepeatFor(resolvedParent ? [resolvedParent.node] : source.sections, address);
        if (repeat) return unresolvedRepeat(repeat);
        return {
          status: 'not_found' as const,
          requested,
          guidance:
            (address.subsection || address.item) && printsPart(source.sections, address)
              ? partialSectionGuidance
              : missGuidance,
        };
      }
      const path = elementPath(match.node);
      const samePath = path && matches.every(({ node }) => elementPath(node) === path);
      const versionMatches = samePath && versionGroup(matches.map(({ node }) => node));
      if (matches.length > 1 && !samePath) {
        const candidates = matches.map((item) => item.address);
        // Items in unnumbered subsections share one address, which leaves nothing to choose.
        const repeated =
          new Set(candidates.map((candidate) => JSON.stringify(candidate))).size <
          candidates.length;
        const repeat = repeated
          ? resolveAddress(source.sections, {
              section: address.section,
              chapter: address.chapter,
            })
              .map(({ node }) => firstUnprovenSubsectionRepeat(node))
              .find((entry) => entry !== undefined)
          : undefined;
        return {
          status: 'ambiguous' as const,
          requested,
          candidates,
          guidance:
            repeated && printsPart(source.sections, address)
              ? partialSectionGuidance
              : repeat
                ? unprovenRepeatGuidance(repeat.number, repeat.path)
                : 'Choose a chapter or subsection from the candidates.',
        };
      }
      const resolved = versionMatches
        ? await history.resolveGroup(versionMatches, source)
        : await history.resolve(match.node, source, branch);
      const editorial_notes =
        resolved.state === 'absent' && !resolved.issues.length
          ? undefined
          : sectionEditorialNotes(
              resolved.node,
              resolved.snapshot.uri,
              !(resolved.variant || branch),
            );
      const result = {
        requested,
        address: match.address,
        heading: resolved.heading,
        ...(editorial_notes && { editorial_notes }),
        snapshot_wording:
          source === snapshot &&
          (matches.length === 1 ||
            (versionMatches && identity.asof && resolved.variant && resolved.snapshot === snapshot))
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
  const notices = mergeNotices(identity.notices, history.uncheckedCompetingNotice());
  return {
    status: 'found' as const,
    ...identity,
    ...(notices && { notices }),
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
    snapshot_variants?: { label?: string | undefined; wording?: string | undefined }[] | undefined;
  }[],
): string | undefined {
  if (chapter.snapshot_variants?.length || chapter.state === 'repealed') return chapter.text;
  if (!chapter.text && !chapter.composedParts) return chapter.text;
  const assignedNotes = sectionAssignedNotes(chapter.node);
  const sectionsByPath = Map.groupBy(sections, ({ path }) => path);
  const represented = (node: Element, text: string): boolean => {
    if (chapter.node.localName === 'part' && node.localName === 'chapter') return true;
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
    if (chapter.node.localName === 'part' && node.localName === 'num') {
      return text === plain(children(chapter.node, 'num')[0]);
    }
    return (
      node.localName === 'num' &&
      Boolean(number && /^\d+(?:\s*[a-z])?\s*(?:luku|kap\.?|\.)?$/iu.test(text)) &&
      numberOf(chapter.node, 'chp') === number
    );
  };
  if (chapter.composedParts) {
    const directChildren = children(chapter.node);
    const entries: { index: number; order: number; text: string }[] = [];
    let lastIdx = 0;
    for (const [order, { node, text }] of chapter.composedParts.entries()) {
      if (!text || represented(node, text)) continue;
      let idx = directChildren.indexOf(node);
      if (idx < 0) {
        const path = elementPath(node);
        if (path) idx = directChildren.findIndex((child) => elementPath(child) === path);
      }
      if (idx < 0) {
        idx = directChildren.findIndex(
          (child, i) => i >= lastIdx && child.localName === node.localName,
        );
      }
      if (idx >= 0) lastIdx = Math.max(lastIdx, idx);
      entries.push({ index: idx >= 0 ? idx : directChildren.length + order, order, text });
    }
    for (const [index, child] of directChildren.entries()) {
      if (!isNoteAuthorial(child) || assignedNotes.has(child)) continue;
      const text = markdown(child, chapter.snapshot.uri);
      if (text) entries.push({ index, order: -1, text });
    }
    entries.sort((a, b) => a.index - b.index || a.order - b.order);
    const residual = entries.map(({ text }) => text).join('\n\n');
    return residual || undefined;
  }
  const residual = markdown(chapter.node, chapter.snapshot.uri, false, (node) => {
    if (assignedNotes.has(node)) return true;
    if (chapter.node.localName === 'part' && node.localName === 'chapter') return true;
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

function enactingClause(doc: Element, uri: string): string | undefined {
  const clauses = children(first(doc, 'preamble'), 'formula')
    .filter((node) => attr(node, 'name') === 'enactingClause')
    .map((node) => markdown(node, uri))
    .filter((text) => text.length > 0);
  return clauses.length ? clauses.join('\n\n') : undefined;
}

type ParsedStatutePart =
  | { kind: 'entry_into_force' }
  | { kind: 'chapter_number'; number: string }
  | { kind: 'structural_path'; path: string }
  | { kind: 'annex'; mode: 'sole' }
  | { kind: 'annex'; mode: 'number'; number: number }
  | { kind: 'annex'; mode: 'position'; index: number };

const chapterNumberPart = /^(\d+(?:\s*[a-z])?)\s*(?:luku|kap\.?)?$/iu;
const structuralPathPart = /^(?:body|part_[0-9a-z-]+(?:__chp_[0-9a-z-]+)?|chp_[0-9a-z-]+)$/iu;
const annexNumberPart = /^(?:liite|bilaga)\s+([1-9]\d*)$/iu;
const bareAnnexPart = /^(?:liite|bilaga)$/iu;
const attachmentSelectorPart = /^attachment_([1-9]\d*)$/iu;

function parseStatutePart(part: string): ParsedStatutePart | undefined {
  if (part === 'entry_into_force') return { kind: 'entry_into_force' };
  const chapterMatch = chapterNumberPart.exec(part);
  if (chapterMatch?.[1]) {
    return { kind: 'chapter_number', number: normalizeIdentifier(chapterMatch[1]) };
  }
  const annexNumMatch = annexNumberPart.exec(part);
  if (annexNumMatch?.[1]) {
    const number = Number(annexNumMatch[1]);
    return Number.isSafeInteger(number) ? { kind: 'annex', mode: 'number', number } : undefined;
  }
  if (bareAnnexPart.test(part)) return { kind: 'annex', mode: 'sole' };
  const attachmentMatch = attachmentSelectorPart.exec(part);
  if (attachmentMatch?.[1]) {
    const index = Number(attachmentMatch[1]);
    return Number.isSafeInteger(index) ? { kind: 'annex', mode: 'position', index } : undefined;
  }
  if (structuralPathPart.test(part)) {
    return { kind: 'structural_path', path: part.toLowerCase() };
  }
  return undefined;
}

function formatAnnexList(annexes: readonly SnapshotAnnex[]): string {
  return annexes
    .map((entry) => {
      const label = entry.printedLabel ?? entry.heading;
      return label ? `${entry.selector} (${label})` : entry.selector;
    })
    .join(', ');
}

function annexMediaLinks(node: Element, uri: string) {
  const links: { label: string; url: string }[] = [];
  const seen = new Set<string>();
  for (const anchor of desc(node, 'a')) {
    const href = attr(anchor, 'href');
    if (!href?.startsWith('media/')) continue;
    const url = sourceLink(href, uri);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    links.push({ label: plain(anchor) || href, url });
  }
  return links.length ? links : undefined;
}

function annexWordingFields(state: AnnexResolution['state'] | 'unresolved', res: AnnexResolution) {
  switch (state) {
    case 'unresolved':
      return { ...(res.snapshot_text !== undefined && { snapshot_wording: res.snapshot_text }) };
    case 'effective':
      return {
        ...(res.text !== undefined && { in_force_wording: res.text }),
        ...(res.snapshot_text !== undefined &&
          res.snapshot_text !== res.text && { snapshot_wording: res.snapshot_text }),
      };
    case 'future':
      return {
        ...(res.text !== undefined && { in_force_wording: res.text }),
        ...(res.snapshot_text !== undefined && { snapshot_wording: res.snapshot_text }),
      };
    case 'repealed':
      return { ...(res.text !== undefined && { wording: res.text }) };
    case 'snapshot':
      return res.hasInlinePriorWording
        ? { ...(res.snapshot_text !== undefined && { snapshot_wording: res.snapshot_text }) }
        : { ...(res.text !== undefined && { wording: res.text }) };
    case 'absent':
      return {};
  }
}

function formatAnnexRow(
  annex: SnapshotAnnex,
  res: AnnexResolution,
  evidence: ReturnType<typeof evidenceIndex>,
  detailed: boolean,
  includeEvidence: boolean,
) {
  const state = res.issues.length ? ('unresolved' as const) : res.state;
  const base = {
    selector: annex.selector,
    ...(annex.path !== undefined && { path: annex.path }),
    ...(res.heading !== undefined && { heading: res.heading }),
    state,
    ...(detailed || includeEvidence ? { evidence: evidence.rows(res.evidence) } : {}),
    ...(res.issues.length > 0 && { unresolved: res.issues }),
  };
  if (!detailed) return base;

  const wordingFields = annexWordingFields(state, res);

  const prior_wording = annex.priorWording
    ?.map(({ note, node }) => ({
      note: markdown(note, res.snapshot.uri),
      wording: markdown(node, res.snapshot.uri),
      ...(elementPath(node) !== undefined && { path: elementPath(node) }),
    }))
    .filter(({ note, wording }) => note.length > 0 || wording.length > 0);
  const editorial_notes = annex.editorialNotes
    ?.map((note) => markdown(note, res.snapshot.uri))
    .filter((text) => text.length > 0);
  const mediaSource = state === 'unresolved' ? annex.node : res.annex.node;
  const media_links = annexMediaLinks(mediaSource, res.snapshot.uri);

  return {
    ...base,
    ...wordingFields,
    ...(prior_wording?.length ? { prior_wording } : {}),
    ...(editorial_notes?.length ? { editorial_notes } : {}),
    ...(media_links ? { media_links } : {}),
  };
}

/** Expose the selected statute's outline, chapter, annex, or published commencement blocks. */
export async function getStatute(
  input: Selection & {
    outline?: 'sections' | 'chapters' | undefined;
    part?: string | undefined;
    include_evidence?: boolean | undefined;
    commencement_labels?: string[] | undefined;
  },
  signal: AbortSignal,
) {
  const explicitOutline = input.outline;
  const part = input.part?.trim() || undefined;
  const explicitAsof = input.asof?.trim() || undefined;
  const explicitVersion = input.version?.trim() || undefined;
  if (explicitOutline === 'chapters' && (part || input.include_evidence === true || explicitAsof)) {
    throw validationError(
      'outline: "chapters" cannot be combined with part, include_evidence: true, or asof.',
      { reason: 'chapters_outline_incompatible' },
    );
  }
  const parsedPart = part ? parseStatutePart(part) : undefined;
  if (part && !parsedPart) {
    throw validationError(
      'Select a chapter (7 luku), structural path (part_3__chp_1, chp_7, part_4), annex (liite 1, bilaga 1, liite, attachment_1), or entry_into_force.',
      { reason: 'invalid_statute_part' },
    );
  }
  const commencementLabels = [
    ...new Set((input.commencement_labels ?? []).map((label) => label.trim()).filter(Boolean)),
  ];
  if (commencementLabels.length && parsedPart?.kind !== 'entry_into_force') {
    throw validationError('commencement_labels is only valid with part: "entry_into_force".', {
      reason: 'commencement_labels_without_entry_into_force',
    });
  }
  const autoChaptersWhenLarge =
    explicitOutline === undefined &&
    !part &&
    !explicitAsof &&
    !explicitVersion &&
    input.include_evidence !== true;
  const selected = await select(input, signal, {
    skipTemporal: explicitOutline === 'chapters',
    autoChaptersWhenLarge,
  });
  if (selected.status !== 'found') return selected;
  const { snapshot, identity, history, work, basics, autoChaptersSectionCount } = selected;
  const outlineMode =
    explicitOutline ?? (autoChaptersSectionCount !== undefined ? 'chapters' : 'sections');
  const autoChaptersNotice =
    autoChaptersSectionCount !== undefined
      ? `Returned outline: "chapters" automatically because this statute has ${autoChaptersSectionCount} logical sections (over ${autoChaptersSectionThreshold}). Pass outline: "sections" to date every section (this can exceed a minute on large acts), or pass part to read a specific chapter or structural path.`
      : undefined;
  const { doc, uri } = snapshot;
  const citations = await statuteReferences(doc, work, input.language, signal);
  const base = { ...identity, ...basics, ...citations, part };
  const outlineDecrees = async (): Promise<{
    issued_under_this_act?: Awaited<ReturnType<typeof decreeTitles>>['rows'];
    notices?: string[] | undefined;
  }> => {
    if (part || outlineMode === 'chapters' || !citations.issued_under_this_act.length) return {};
    const { rows, notices } = await decreeTitles(
      citations.issued_under_this_act,
      input.language,
      signal,
    );
    return {
      issued_under_this_act: rows,
      ...(notices.length && { notices: mergeNotices(identity.notices, notices) }),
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
  if (parsedPart?.kind === 'entry_into_force') {
    const amendments = amendmentRows(doc);
    const requested = commencementLabels.length ? new Set(commencementLabels) : undefined;
    const blocks = commencementBlocks(doc).flatMap((block) => {
      const label = attr(block, 'eId')?.match(/^entryIntoForce_(\d{8})$/)?.[1];
      if (requested && (!label || !requested.has(label))) return [];
      const row = label && amendments.get(label);
      return [
        {
          path: elementPath(block),
          label,
          effective_from: row ? row.starts : basics.effective_from ? [basics.effective_from] : [],
          effective_to: row ? row.ends : basics.effective_to ? [basics.effective_to] : [],
          markdown: markdown(block, uri),
        },
      ];
    });
    const matched = new Set(blocks.flatMap((block) => (block.label ? [block.label] : [])));
    const missing = requested ? commencementLabels.filter((label) => !matched.has(label)) : [];
    const notices = missing.length
      ? [
          ...(identity.notices ?? []),
          `Commencement labels not found in ${uri}: ${missing.join(', ')}.`,
        ]
      : identity.notices;
    return {
      ...base,
      ...(notices && { notices }),
      status: 'found' as const,
      commencement: blocks,
      ...(missing.length && { missing_commencement_labels: missing }),
    };
  }
  if (outlineMode === 'chapters') {
    const logicalChapters = logicalSiblings(snapshot.chapters);
    const logicalSections = logicalSiblings(snapshot.sections);
    const logicalChapterSet = new Set(logicalChapters);
    const logicalSectionSet = new Set(logicalSections);
    const chapterNodesByKey = new Map<string | Element, Element>();
    for (const chp of logicalChapters) chapterNodesByKey.set(elementPath(chp) ?? chp, chp);

    type GroupEntry = {
      kind: 'chapter' | 'part' | 'body';
      node?: Element | undefined;
      path: string | undefined;
      sections: Element[];
    };
    const groupsByKey = new Map<string | Element, GroupEntry>();
    const orderedGroups: GroupEntry[] = [];
    const ensureGroup = (
      key: string | Element,
      kind: GroupEntry['kind'],
      node: Element | undefined,
      path: string | undefined,
    ) => {
      let entry = groupsByKey.get(key);
      if (!entry) {
        entry = { kind, node, path, sections: [] };
        groupsByKey.set(key, entry);
        orderedGroups.push(entry);
      }
      return entry;
    };
    const body = first(doc, 'body');
    const collectOrder = (node: Element) => {
      if (attr(node, 'name') === 'entryIntoForce' || attr(node, 'name') === 'attachments') return;
      if (node.localName === 'chapter') {
        if (logicalChapterSet.has(node)) {
          const key = elementPath(node) ?? node;
          ensureGroup(key, 'chapter', node, elementPath(node));
        }
        for (const child of children(node)) collectOrder(child);
        return;
      }
      if (node.localName === 'section') {
        if (!logicalSectionSet.has(node)) return;
        let chp: Element | undefined;
        let partEl: Element | undefined;
        for (let parent = node.parentElement; parent; parent = parent.parentElement) {
          if (!chp && parent.localName === 'chapter') chp = parent;
          if (!partEl && parent.localName === 'part') partEl = parent;
        }
        if (chp) {
          const key = elementPath(chp) ?? chp;
          const canonical = chapterNodesByKey.get(key) ?? chp;
          ensureGroup(key, 'chapter', canonical, elementPath(canonical)).sections.push(node);
        } else if (partEl) {
          const key = elementPath(partEl) ?? partEl;
          ensureGroup(key, 'part', partEl, elementPath(partEl)).sections.push(node);
        } else {
          ensureGroup('body', 'body', undefined, 'body').sections.push(node);
        }
        return;
      }
      for (const child of children(node)) collectOrder(child);
    };
    if (body) collectOrder(body);

    const chapterRows = orderedGroups.map(({ kind, node, path, sections: groupSections }) => {
      const numbers = groupSections.flatMap((sec) => {
        const id = addressOf(sec)?.section;
        return id ? [id] : [];
      });
      const heading =
        node && kind === 'chapter'
          ? plain(children(node, 'heading')[0]) || undefined
          : node && kind === 'part'
            ? plain(children(node, 'heading')[0]) || plain(children(node, 'num')[0]) || undefined
            : undefined;
      const number = node && kind === 'chapter' ? numberOf(node, 'chp') : undefined;
      return {
        ...(path !== undefined && { path }),
        ...(number !== undefined && { number }),
        ...(heading !== undefined && { heading }),
        section_count: groupSections.length,
        ...(numbers[0] !== undefined && { first_section: numbers[0] }),
        ...(numbers.at(-1) !== undefined && { last_section: numbers.at(-1) }),
      };
    });
    const annexSummaries = snapshot.annexes.length
      ? snapshot.annexes.map(({ selector, path, heading }) => ({
          selector,
          ...(path !== undefined && { path }),
          ...(heading !== undefined && { heading }),
        }))
      : undefined;
    const clause = input.collection === 'as_enacted' ? enactingClause(doc, uri) : undefined;
    const notices = mergeNotices(identity.notices, autoChaptersNotice);
    return {
      ...base,
      ...(notices && { notices }),
      status: 'found' as const,
      ...(clause && { enacting_clause: clause }),
      chapters: chapterRows,
      ...(annexSummaries && { annexes: annexSummaries }),
      unnumbered_text:
        !snapshot.chapters.length && !snapshot.sections.length
          ? citations.downloads.akn
          : undefined,
    };
  }

  const evidence = evidenceIndex();
  if (parsedPart?.kind === 'annex') {
    if (snapshot.annexes.length === 0) {
      return {
        ...base,
        status: 'part_not_found' as const,
        guidance: 'This statute has no annexes.',
      };
    }
    const annexList = formatAnnexList(snapshot.annexes);
    let targetAnnex: SnapshotAnnex | undefined;
    if (parsedPart.mode === 'sole') {
      if (snapshot.annexes.length > 1) {
        return {
          ...base,
          status: 'part_not_found' as const,
          guidance: `This statute has ${snapshot.annexes.length} annexes (${annexList}). Specify one such as "liite 1" or "attachment_1", or omit part to read the outline.`,
        };
      }
      targetAnnex = snapshot.annexes[0];
    } else if (parsedPart.mode === 'position') {
      targetAnnex = snapshot.annexes[parsedPart.index - 1];
      if (!targetAnnex) {
        return {
          ...base,
          status: 'part_not_found' as const,
          guidance: `Annex ${parsedPart.index} was not found. Available annexes: ${annexList}.`,
        };
      }
    } else {
      const anyPrinted = snapshot.annexes.some((entry) => entry.printedNumber !== undefined);
      if (anyPrinted) {
        const matches = snapshot.annexes.filter(
          (entry) => entry.printedNumber === parsedPart.number,
        );
        if (matches.length > 1) {
          return {
            ...base,
            status: 'part_not_found' as const,
            guidance: `Multiple annexes carry number ${parsedPart.number}. Use a positional selector instead. Available annexes: ${annexList}.`,
          };
        }
        targetAnnex = matches[0];
      } else {
        targetAnnex = snapshot.annexes[parsedPart.number - 1];
      }
      if (!targetAnnex) {
        return {
          ...base,
          status: 'part_not_found' as const,
          guidance: `Annex ${parsedPart.number} was not found. Available annexes: ${annexList}.`,
        };
      }
    }
    if (!targetAnnex) {
      return {
        ...base,
        status: 'part_not_found' as const,
        guidance: `Available annexes: ${annexList}.`,
      };
    }
    const resolved = await history.resolveAnnex(targetAnnex);
    const notices = mergeNotices(identity.notices, history.uncheckedCompetingNotice());
    return {
      ...base,
      ...(notices && { notices }),
      status: 'found' as const,
      annexes: [formatAnnexRow(targetAnnex, resolved, evidence, true, true)],
      commencement_blocks: evidence.blocks,
    };
  }

  const isDetailedPart = Boolean(parsedPart);
  const summarize = (node: Element, result: ChapterResolution) => ({
    heading: result.heading,
    path: elementPath(node),
    state: result.issues.length ? ('unresolved' as const) : result.state,
    evidence: isDetailedPart || input.include_evidence ? evidence.rows(result.evidence) : undefined,
    unresolved: result.issues,
    wording: isDetailedPart ? result.text : undefined,
    snapshot_variants: isDetailedPart
      ? result.snapshot_variants
      : result.snapshot_variants?.map(({ label, effective_from }) => ({
          ...(label !== undefined && { label }),
          effective_from,
        })),
  });
  const logicalSectionsAll = logicalSiblings(snapshot.sections);
  const sectionsByChapter = Map.groupBy(
    logicalSectionsAll.map((node) => ({ node, address: addressOf(node) })),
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
  }) => {
    const result = await history.resolve(node);
    const editorial_notes =
      isDetailedPart && (result.state !== 'absent' || result.issues.length > 0)
        ? sectionEditorialNotes(result.node, result.snapshot.uri, !result.variant)
        : undefined;
    return { address, ...summarize(node, result), ...(editorial_notes && { editorial_notes }) };
  };
  const summarizeContainer = async (
    node: Element,
    number: string | undefined,
    containerSections: { node: Element; address: Address | undefined }[],
    detailed: boolean,
  ) => {
    const [result, sections] = await Promise.all([
      detailed ? history.resolve(node) : undefined,
      Promise.all(containerSections.map(summarizeSection)),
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
    if (node.localName === 'part' && !details.heading) {
      details.heading = plain(children(node, 'num')[0]) || undefined;
    }
    const sectionEvidence = new Set(
      sections.flatMap((section) => section.evidence?.map((row) => JSON.stringify(row)) ?? []),
    );
    const sectionIssues = new Set(
      sections.flatMap((section) => section.unresolved.map((row) => JSON.stringify(row))),
    );
    details.evidence = details.evidence?.filter((row) => !sectionEvidence.has(JSON.stringify(row)));
    details.unresolved = details.unresolved.filter(
      (row) => !sectionIssues.has(JSON.stringify(row)),
    );
    details.wording = chapterWording(result, number, sections);
    return { ...(number !== undefined && { number }), ...details, sections };
  };

  if (parsedPart?.kind === 'structural_path') {
    const targetPath = parsedPart.path;
    const matchedChapters = logicalSiblings(
      snapshot.chapters.filter((node) => elementPath(node)?.toLowerCase() === targetPath),
    );
    if (matchedChapters.length) {
      const chapterRows = await Promise.all(
        matchedChapters.map((node) =>
          summarizeContainer(
            node,
            numberOf(node, 'chp'),
            sectionsByChapter.get(elementPath(node) ?? node) ?? [],
            true,
          ),
        ),
      );
      const notices = mergeNotices(identity.notices, history.uncheckedCompetingNotice());
      return {
        ...base,
        ...(notices && { notices }),
        status: 'found' as const,
        chapters: chapterRows,
        commencement_blocks: evidence.blocks,
        sections: [],
      };
    }
    const matchedParts = logicalSiblings(
      snapshot.parts.filter((node) => elementPath(node)?.toLowerCase() === targetPath),
    );
    if (matchedParts.length) {
      const partGroups = await Promise.all(
        matchedParts.map(async (partNode) => {
          const partChildren = children(partNode);
          const childChapters = logicalSiblings(children(partNode, 'chapter'));
          const directSections = (sectionsByChapter.get(undefined) ?? []).filter(({ node }) => {
            for (let parent = node.parentElement; parent; parent = parent.parentElement) {
              if (parent === partNode) return true;
              if (parent.localName === 'part') return false;
            }
            return false;
          });
          const firstOwnChildIndex = partChildren.findIndex(
            (child) =>
              child.localName !== 'num' &&
              child.localName !== 'heading' &&
              child.localName !== 'chapter',
          );
          const needPartRow =
            !childChapters.length || directSections.length > 0 || firstOwnChildIndex >= 0;
          const [chapterEntries, partRow] = await Promise.all([
            Promise.all(
              childChapters.map(async (chp) => ({
                index: partChildren.indexOf(chp),
                row: await summarizeContainer(
                  chp,
                  numberOf(chp, 'chp'),
                  sectionsByChapter.get(elementPath(chp) ?? chp) ?? [],
                  true,
                ),
              })),
            ),
            needPartRow ? summarizeContainer(partNode, undefined, directSections, true) : undefined,
          ]);
          const ordered = [...chapterEntries];
          if (partRow && 'state' in partRow) {
            if (chapterEntries.length > 0) {
              const coveredEvidence = new Set(
                chapterEntries.flatMap(({ row }) => [
                  ...('evidence' in row && row.evidence
                    ? row.evidence.map((item) => JSON.stringify(item))
                    : []),
                  ...row.sections.flatMap(
                    (sec) => sec.evidence?.map((item) => JSON.stringify(item)) ?? [],
                  ),
                ]),
              );
              const coveredIssues = new Set(
                chapterEntries.flatMap(({ row }) => [
                  ...('unresolved' in row
                    ? row.unresolved.map((item) => JSON.stringify(item))
                    : []),
                  ...row.sections.flatMap((sec) =>
                    sec.unresolved.map((item) => JSON.stringify(item)),
                  ),
                ]),
              );
              if (partRow.evidence) {
                partRow.evidence = partRow.evidence.filter(
                  (item) => !coveredEvidence.has(JSON.stringify(item)),
                );
              }
              const hadUnresolved = partRow.unresolved.length > 0;
              partRow.unresolved = partRow.unresolved.filter(
                (item) => !coveredIssues.has(JSON.stringify(item)),
              );
              if (
                hadUnresolved &&
                partRow.state === 'unresolved' &&
                partRow.unresolved.length === 0 &&
                !partRow.sections.some((sec) => sec.state === 'unresolved')
              ) {
                partRow.state = identity.asof ? 'effective' : 'snapshot';
              }
            }
            if (!childChapters.length || directSections.length > 0 || partRow.wording) {
              ordered.push({
                index: firstOwnChildIndex >= 0 ? firstOwnChildIndex : partChildren.length,
                row: partRow,
              });
            }
          }
          ordered.sort((a, b) => a.index - b.index);
          return ordered.map(({ row }) => row);
        }),
      );
      const notices = mergeNotices(identity.notices, history.uncheckedCompetingNotice());
      return {
        ...base,
        ...(notices && { notices }),
        status: 'found' as const,
        chapters: partGroups.flat(),
        commencement_blocks: evidence.blocks,
        sections: [],
      };
    }
    if (targetPath === 'body') {
      const topSections = (sectionsByChapter.get(undefined) ?? []).filter(({ node }) => {
        for (let parent = node.parentElement; parent; parent = parent.parentElement) {
          if (parent.localName === 'part') return false;
        }
        return true;
      });
      if (topSections.length) {
        const resolvedSections = await Promise.all(topSections.map(summarizeSection));
        const notices = mergeNotices(identity.notices, history.uncheckedCompetingNotice());
        return {
          ...base,
          ...(notices && { notices }),
          status: 'found' as const,
          chapters: [{ path: 'body', sections: resolvedSections }],
          commencement_blocks: evidence.blocks,
          sections: [],
        };
      }
    }
    return {
      ...base,
      status: 'part_not_found' as const,
      chapters: [],
      sections: [],
      guidance:
        'Omit part (or use outline: "chapters") to read the statute outline and choose an available path.',
    };
  }

  const chapterId = parsedPart?.kind === 'chapter_number' ? parsedPart.number : undefined;
  const chosen = logicalSiblings(
    chapterId
      ? snapshot.chapters.filter((node) => numberOf(node, 'chp') === chapterId)
      : snapshot.chapters,
  );
  const chapterRows = await Promise.all(
    chosen.map((node) =>
      summarizeContainer(
        node,
        numberOf(node, 'chp'),
        sectionsByChapter.get(elementPath(node) ?? node) ?? [],
        Boolean(chapterId),
      ),
    ),
  );
  const sections = chapterId
    ? []
    : await Promise.all((sectionsByChapter.get(undefined) ?? []).map(summarizeSection));
  const annexRows =
    !chapterId && snapshot.annexes.length
      ? await Promise.all(
          snapshot.annexes.map(async (entry) =>
            formatAnnexRow(
              entry,
              await history.resolveAnnex(entry),
              evidence,
              false,
              Boolean(input.include_evidence),
            ),
          ),
        )
      : undefined;
  const status = chapterId && !chosen.length ? ('part_not_found' as const) : ('found' as const);
  const clause =
    status === 'found' && input.collection === 'as_enacted' && !part
      ? enactingClause(doc, uri)
      : undefined;
  const decrees = await outlineDecrees();
  const notices = mergeNotices(
    decrees.notices ?? identity.notices,
    history.uncheckedCompetingNotice(),
  );
  return {
    ...base,
    ...decrees,
    ...(notices && { notices }),
    status,
    ...(clause && { enacting_clause: clause }),
    chapters: chapterRows,
    commencement_blocks: evidence.blocks,
    sections,
    ...(annexRows && { annexes: annexRows }),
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
  if (identity.status === 'ambiguous') return { ...identity, ...selector };
  if (identity.status === 'not_found') {
    const { available_in, number, ...miss } = identity;
    const guidance =
      available_in === 'as_enacted' && number
        ? `Finlex has no consolidated text for ${number} (only Statute Book / as_enacted text). Use filaw_get_statute with collection: "as_enacted" to read it.`
        : miss.guidance;
    return { ...miss, guidance, ...selector };
  }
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
  const byStatus = [...amendmentRows(identity.doc)]
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([label, row]) => {
      const start = row.starts[0];
      const end = row.ends[0];
      const settled = Boolean(row.settled_from && asof >= row.settled_from);
      const status =
        (row.scoped && !settled) || row.starts.length !== 1 || row.ends.length > 1 || !start
          ? ('unknown' as const)
          : asof < start
            ? ('adopted' as const)
            : end && asof > end
              ? ('expired' as const)
              : ('in_force' as const);
      const rowPageUrl = finlexPageUrl(row.uri, input.language);
      return {
        act: row.act,
        uri: row.uri,
        ...(rowPageUrl && { page_url: rowPageUrl }),
        served_version: labels.includes(label) ? label : undefined,
        effective_from: row.starts,
        ...(row.other_starts?.length && { other_starts: row.other_starts }),
        effective_to: row.ends,
        status,
        editorial_note: row.note,
        commencement: row.block,
        preparatory_works: row.preparatory_works,
      };
    })
    .filter((row) => !input.status || input.status === row.status);
  const dateFiltered = Boolean(from || to);
  let undated = 0;
  const candidates = dateFiltered
    ? byStatus.filter((row) => {
        const dates = row.other_starts
          ? [...row.effective_from, ...row.other_starts]
          : row.effective_from;
        if (dates.length === 0) {
          undated++;
          return false;
        }
        return dates.some((date) => (!from || date >= from) && (!to || date <= to));
      })
    : byStatus;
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
  const uri = expressionUri(identity.doc);
  const page_url = finlexPageUrl(uri, input.language);
  return {
    status: 'found' as const,
    ...selector,
    statute: identity.number,
    expression_uri: uri,
    ...(page_url && { page_url }),
    first_served_version: labels[0],
    ...(identity.notice && { notices: [identity.notice] }),
    rows: rows.slice(input.offset, next),
    ...(dateFiltered && { undated_rows: undated }),
    ...(provision && { unscoped_rows: unscoped }),
    limit,
    offset: input.offset,
    total: rows.length,
    next_offset: next < rows.length ? next : undefined,
    limit_clamp: input.limit > limit ? 'The requested limit was reduced to 100.' : undefined,
  };
}
