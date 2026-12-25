/**
 * @fileoverview Resolve statute text by structural path and legal commencement.
 * @module services/finlex/statute-history
 */

import { McpError, validationError } from '@cyanheads/mcp-ts-core/errors';
import type { Element } from '@xmldom/xmldom';
import { normalizeIdentifier, parseAddress, provisionIdentifier } from './citation-grammar.js';
import { getDocument } from './client.js';
import { editorialScope } from './editorial-scope.js';
import { type EnactedScope, enactedScope } from './enacted-chapter-scope.js';
import {
  actNumber,
  amendmentRows,
  statuteLabel,
  statuteTiming,
  statuteWork,
} from './statute-metadata.js';
import {
  attr,
  children,
  desc,
  elementPath,
  elementVersion,
  expressionUri,
  first,
  isPriorWordingNote,
  isProvenAlternativeGroup,
  isProvenSubsectionAlternatives,
  isSubsectionRepeal,
  markdown,
  plain,
  repealedSubsectionNumber,
  repealNoticeTarget,
  soleContent,
  subsectionMarker,
} from './xml.js';

export { elementPath, isSubsectionRepeal, repealedSubsectionNumber, repealNoticeTarget };

type ElementVersion = { label: string | undefined; conflict: boolean };

/** Selected variant branch within a version group (`{ label: undefined }` for original wording). */
export type VersionBranch = { label: string | undefined };

type Snapshot = ReturnType<typeof statuteSnapshot>;
/** Source facts attached to one resolved or unresolved structural path. */
export type Evidence = {
  path: string;
  expression_uri: string;
  label?: string | undefined;
  act?: string | undefined;
  act_uri?: string | undefined;
  effective_from?: string | undefined;
  effective_to?: string | undefined;
  commencement?: string | undefined;
};

type Issue = {
  path: string;
  reason:
    | 'missing_commencement'
    | 'staggered_or_conditional_commencement'
    | 'missing_predecessor'
    | 'ambiguous_element_identity'
    | 'conflicting_effect'
    | 'unconfirmed_restoration';
};

type SnapshotVariant = {
  label?: string | undefined;
  effective_from?: string | undefined;
  wording: string;
};

type Resolution = {
  snapshot: Snapshot;
  node: Element;
  text?: string | undefined;
  heading?: string | undefined;
  label?: string | undefined;
  snapshot_variants?: SnapshotVariant[] | undefined;
  composedParts?: Resolution[] | undefined;
  evidence: Evidence[];
  issues: Issue[];
  state: 'effective' | 'future' | 'absent' | 'repealed' | 'snapshot';
};

function uniqueIssues(issues: Issue[]): Issue[] {
  const seen = new Set<string>();
  return issues.filter(({ path, reason }) => {
    const key = `${path}\0${reason}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const structural = new Set<string | null>([
  'chapter',
  'section',
  'subsection',
  'paragraph',
  'subparagraph',
  'point',
  'item',
]);
const fragments = new Set<string | null>([
  'heading',
  'crossHeading',
  'subheading',
  'num',
  'content',
  'intro',
  'wrapUp',
  'list',
  'blockList',
  'block',
  'hcontainer',
  'tblock',
  'p',
]);

/** Document-unique structural path: stripped `eId`, or ancestor-anchored same-tag sibling indices. */
export function nodePath(node: Element): string {
  const direct = elementPath(node);
  if (direct) return direct;
  if (node.localName === 'body') return 'body';
  const segments: string[] = [];
  let current: Element | null = node;
  while (current) {
    const id = elementPath(current);
    if (id) return `${id}/${segments.reverse().join('/')}`;
    if (current.localName === 'body') return `body/${segments.reverse().join('/')}`;
    const parent: Element | null = current.parentElement;
    const tag = current.localName ?? current.nodeName;
    if (!parent) return segments.length ? `${tag}/${segments.reverse().join('/')}` : tag;
    const index = children(parent, current.localName ?? undefined).indexOf(current) + 1;
    segments.push(`${tag}[${index}]`);
    current = parent;
  }
  return segments.reverse().join('/');
}

/** Recognize distinct version branches while preserving unrelated address collisions. */
export function versionGroup(
  nodes: Element[],
): { node: Element; label: string | undefined }[] | undefined {
  if (nodes.length < 2) return undefined;
  let roots = nodes;
  for (;;) {
    const anchor = roots[0];
    if (!anchor) return undefined;
    const path = elementPath(anchor);
    if (
      !path ||
      !roots.every((node) => node.localName === anchor.localName && elementPath(node) === path)
    )
      return undefined;
    if (roots.every((node) => node.parentElement === anchor.parentElement)) break;
    const parents = roots.flatMap((node) => node.parentElement ?? []);
    if (parents.length !== nodes.length || new Set(parents).size !== nodes.length) return undefined;
    roots = parents;
  }
  const firstRoot = roots[0];
  const parent = firstRoot?.parentElement;
  const tag = firstRoot?.localName;
  if (!firstRoot || !parent || !tag) return undefined;
  const sameTag = children(parent, tag);
  const start = sameTag.indexOf(firstRoot);
  if (start < 0 || !roots.every((root, index) => sameTag[start + index] === root)) return undefined;
  const hasUnversioned = roots.some((root) => !elementVersion(root).label);
  if (tag === 'subsection') {
    if (!isProvenSubsectionAlternatives(roots)) return undefined;
  } else if (
    hasUnversioned &&
    !isProvenAlternativeGroup(roots, (current) => {
      if (isRepeal(current)) return true;
      const content = soleContent(current);
      return Boolean(content && isPriorWordingNote(plain(content)));
    })
  ) {
    return undefined;
  }
  const labels = new Set<string>();
  const group: { node: Element; label: string | undefined }[] = [];
  let previousLabel: string | undefined;
  for (const [index, node] of nodes.entries()) {
    const root = roots[index];
    if (!root) return undefined;
    const { label, conflict } = controllingVersion(root);
    if (conflict) return undefined;
    if (label === undefined) {
      if (index !== nodes.length - 1) return undefined;
    } else {
      if (labels.has(label)) return undefined;
      if (hasUnversioned && previousLabel !== undefined && previousLabel <= label) return undefined;
      labels.add(label);
      previousLabel = label;
    }
    group.push({ node, label });
  }
  return group;
}

/** Keep one representative of each proven same-address version family in source order. */
export function logicalSiblings(nodes: Element[]): Element[] {
  if (nodes.length < 2) return nodes;
  const hidden = new Set<Element>();
  for (const group of Map.groupBy(nodes, (node) => elementPath(node) || node).values()) {
    if (!versionGroup(group)) continue;
    for (const node of group.slice(1)) hidden.add(node);
  }
  return nodes.filter((node) => !hidden.has(node));
}

export function statuteSnapshot(doc: Element) {
  const uri = expressionUri(doc);
  const body = first(doc, 'body');
  const paths = new Map<string, Element[]>();
  const chapters: Element[] = [];
  const sections: Element[] = [];
  const visit = (node: Element) => {
    if (attr(node, 'name') === 'entryIntoForce') return;
    const path = elementPath(node);
    if (path) {
      const indexed = paths.get(path);
      if (indexed) indexed.push(node);
      else paths.set(path, [node]);
    }
    if (node.localName === 'chapter') chapters.push(node);
    if (node.localName === 'section') sections.push(node);
    for (const child of children(node)) visit(child);
  };
  if (body) visit(body);
  return { doc, uri, label: statuteLabel(uri), paths, chapters, sections };
}

function controllingVersion(node: Element): ElementVersion {
  const version = elementVersion(node);
  if (version.label) return version;
  const parent = node.parentElement;
  return parent && (structural.has(parent.localName) || fragments.has(parent.localName))
    ? controllingVersion(parent)
    : version;
}

function sectionNumber(node: Element): string | undefined {
  const display = plain(children(node, 'num')[0]);
  const printed = /^(\d+(?:\s*[a-z])?)(?=\s*(?:§|$))/iu.exec(display)?.[1];
  if (printed) return normalizeIdentifier(printed);
  const pathId = /(?:^|__)sec_(\d+[a-z]?)$/iu.exec(elementPath(node) ?? '')?.[1];
  return pathId ? normalizeIdentifier(pathId) : undefined;
}

function soleSectionBody(section: Element): Element | undefined {
  const rest = children(section).filter(
    (child) => child.localName !== 'num' && child.localName !== 'heading',
  );
  return rest.length === 1 ? rest[0] : undefined;
}

/** Return the `<content>` element carrying a recognized section or subsection repeal notice. */
function repealContent(node: Element): Element | undefined {
  if (node.localName === 'section') {
    const only = soleSectionBody(node);
    if (!only) return undefined;
    const content =
      only.localName === 'content'
        ? only
        : only.localName === 'subsection'
          ? soleContent(only)
          : undefined;
    if (!content) return undefined;
    const target = repealNoticeTarget(plain(content));
    if (target?.kind !== 'section') return undefined;
    const expected = sectionNumber(node);
    return only.localName === 'content'
      ? !expected || target.number === expected
        ? content
        : undefined
      : expected !== undefined && target.number === expected
        ? content
        : undefined;
  }
  if (node.localName === 'subsection') {
    const content = soleContent(node);
    if (!content) return undefined;
    if (isSubsectionRepeal(node)) return content;
    const target = repealNoticeTarget(plain(content));
    if (target?.kind !== 'section') return undefined;
    const parent = node.parentElement;
    if (parent?.localName !== 'section') return content;
    return soleSectionBody(parent) === node && sectionNumber(parent) === target.number
      ? content
      : undefined;
  }
  return undefined;
}

function isRepeal(node: Element): boolean {
  return repealContent(node) !== undefined;
}

function refMatchesAct(text: string, label: string): boolean {
  const expected = actNumber(label);
  const trimmed = text.trim();
  const dated = /^\d{1,2}\.\d{1,2}\.(\d{4})\/(\d{1,4})(?:\s+v\.\s+(\d{4}))?$/u.exec(trimmed);
  if (dated?.[1] && dated[2]) return `${Number(dated[2])}/${dated[3] ?? dated[1]}` === expected;
  const plainAct = /^(\d{1,4})\/(\d{4})$/u.exec(trimmed);
  if (plainAct?.[1] && plainAct[2]) return `${Number(plainAct[1])}/${plainAct[2]}` === expected;
  return false;
}

function structuralParts(node: Element): Element[] {
  return children(node).filter(
    (child) => structural.has(child.localName) || fragments.has(child.localName),
  );
}

function independentlyDatedParts(node: Element): Element[] {
  if (structural.has(node.localName)) return structuralParts(node);
  const parts = children(node);
  return parts.some(
    (child) => Boolean(elementVersion(child).label) || independentlyDatedParts(child).length > 0,
  )
    ? parts.filter((child) => fragments.has(child.localName) || structural.has(child.localName))
    : [];
}

function equivalentParent(node: Element, other: Element): boolean {
  const parent = node.parentElement;
  const otherParent = other.parentElement;
  return (
    parent?.localName === otherParent?.localName &&
    (parent && elementPath(parent)) === (otherParent && elementPath(otherParent))
  );
}

function predecessorMatches(node: Element, candidate: Element): boolean {
  const number = (element: Element) =>
    normalizeIdentifier(
      plain(children(element, 'num')[0]).replace(/^\(|\s*(?:§|luku|kap\.?|[.)])$/giu, ''),
    );
  return (
    candidate.localName === node.localName &&
    equivalentParent(node, candidate) &&
    number(candidate) === number(node)
  );
}

const chapterNumber = new RegExp(String.raw`^(${provisionIdentifier})\s+(?:luku|kap\.?)$`, 'iu');

function enactedTarget(node: Element, path: string): EnactedScope | undefined {
  const chapter = /(?:^|__)chp_([^_/]+)/u.exec(path)?.[1];
  if (!chapter) return undefined;
  const section = /(?:^|__)sec_([^_/]+)/u.exec(path)?.[1];
  let printedSection: string | undefined;
  for (let current: Element | null = node; current; current = current.parentElement) {
    const number = plain(children(current, 'num')[0]);
    if (current.localName === 'section') printedSection = parseAddress(number)?.section;
    if (current.localName === 'chapter') {
      const printedChapter = chapterNumber.exec(number)?.[1];
      if (printedChapter && normalizeIdentifier(printedChapter) !== chapter) return undefined;
      break;
    }
  }
  return printedSection && printedSection === section ? { chapter, section } : { chapter };
}

function previousNode(
  snapshot: Snapshot,
  node: Element,
  branch?: VersionBranch,
): Element | undefined {
  const path = elementPath(node);
  if (path) {
    const matches = snapshot.paths
      .get(path)
      ?.filter((candidate) => !branch || controllingVersion(candidate).label === branch.label);
    const candidate = matches?.length === 1 ? matches[0] : undefined;
    return candidate && predecessorMatches(node, candidate) ? candidate : undefined;
  }
  const parent = node.parentElement;
  const oldParent = parent && previousNode(snapshot, parent, branch);
  if (!parent || !oldParent || !node.localName) return undefined;
  const siblings = children(parent, node.localName);
  const older = children(oldParent, node.localName);
  const candidate = siblings.length === older.length ? older[siblings.indexOf(node)] : undefined;
  return candidate && predecessorMatches(node, candidate) ? candidate : undefined;
}

function sameWording(node: Element, candidate: Element, expression: string): boolean {
  function sameStructure(left: Element, right: Element): boolean {
    if (left.localName !== right.localName) return false;
    const leftChildren = children(left);
    const rightChildren = children(right);
    return (
      leftChildren.length === rightChildren.length &&
      leftChildren.every((child, index) => {
        const other = rightChildren[index];
        return other !== undefined && sameStructure(child, other);
      })
    );
  }
  // Link destinations can change through an editorial migration without changing legal wording.
  return (
    sameStructure(node, candidate) &&
    markdown(node, expression, true) === markdown(candidate, expression, true)
  );
}

/** A single request shares its parsed predecessors between all selected paths. */
export function statuteHistory(
  latest: Snapshot,
  labels: readonly string[],
  asof: string | undefined,
  signal: AbortSignal,
  finnishTitle?: string,
) {
  const amendments = amendmentRows(latest.doc);
  const timing = statuteTiming(latest.doc);
  const repealEvidence: Evidence[] = timing.repeals.map(({ act, uri, effective_from }) => ({
    path: 'body',
    expression_uri: latest.uri,
    act,
    act_uri: uri,
    effective_from,
  }));
  const [, year, number, language] = /\/(\d{4})\/([^/]+)\/(fin|swe)@/.exec(latest.uri) ?? [];
  const expressionPrefix = latest.uri.slice(0, latest.uri.lastIndexOf('@') + 1);
  const cache = new Map<string, Promise<Snapshot | undefined>>();
  const enactedScopes = new Map<string, Promise<readonly EnactedScope[] | undefined>>();
  const sectionChapterCache = new Map<string, string | undefined>();
  if (latest.label) cache.set(latest.label, Promise.resolve(latest));

  function sectionAddress(node: Element): { chapter?: string; section: string } | undefined {
    let secNode: Element | undefined;
    let chpNode: Element | undefined;
    for (let current: Element | null = node; current; current = current.parentElement) {
      if (!secNode && current.localName === 'section') secNode = current;
      if (!chpNode && current.localName === 'chapter') chpNode = current;
    }
    if (!secNode) return undefined;
    const section = sectionNumber(secNode);
    if (!section) return undefined;
    const chpDisplay = chpNode ? plain(children(chpNode, 'num')[0]) : '';
    const printedChp = chapterNumber.exec(chpDisplay)?.[1];
    const pathChp = /(?:^|__)chp_([^_]+)/u.exec(elementPath(secNode) ?? '')?.[1];
    const chapter = printedChp ? normalizeIdentifier(printedChp) : pathChp;
    return chapter ? { chapter, section } : { section };
  }

  function uniqueChapterForSection(section: string): string | undefined {
    if (!latest.chapters.length) return undefined;
    if (sectionChapterCache.has(section)) return sectionChapterCache.get(section);
    const chapters = new Set<string | undefined>();
    for (const sec of latest.sections) {
      const addr = sectionAddress(sec);
      if (addr?.section === section) chapters.add(addr.chapter);
    }
    const unique = chapters.size === 1 ? chapters.values().next().value : undefined;
    sectionChapterCache.set(section, unique);
    return unique;
  }

  function actForceResolution(
    base: Omit<Resolution, 'state'>,
    path: string,
  ): Resolution | undefined {
    if (!asof) return undefined;
    if (timing.effective_from && asof < timing.effective_from) {
      return { ...base, state: 'absent' };
    }
    if (timing.endIssue) {
      return {
        ...base,
        evidence: [...base.evidence, ...repealEvidence],
        issues: [{ path, reason: timing.endIssue }],
        state: 'snapshot',
      };
    }
    if (timing.effective_to && asof > timing.effective_to) {
      return timing.repeals.length
        ? { ...base, evidence: [...repealEvidence, ...base.evidence], state: 'repealed' }
        : { ...base, state: 'absent' };
    }
    return undefined;
  }

  async function resolveRepealVersion(
    snapshot: Snapshot,
    node: Element,
    content: Element,
    baseVersion: ElementVersion,
    branch?: VersionBranch,
  ): Promise<{
    version: ElementVersion;
    adopted: boolean;
    issue?: Issue['reason'] | undefined;
  }> {
    const keep = (issue?: Issue['reason']) => ({ version: baseVersion, adopted: false, issue });
    const entryRefs = desc(content, 'ref').filter((ref) =>
      attr(ref, 'href')?.startsWith('#entryIntoForce_'),
    );
    if (!entryRefs.length) return keep();

    const { explicit, marker } = elementVersion(node);
    const parsed = entryRefs.map((ref) => {
      const href = attr(ref, 'href') ?? '';
      const label = /^#entryIntoForce_(\d{8})$/.exec(href)?.[1];
      return { ref, label };
    });

    const invalidRefs = parsed.filter(({ label }) => !label);
    if (invalidRefs.length) {
      const baseLabel = baseVersion.label;
      if (
        asof &&
        (!baseLabel ||
          (!explicit && invalidRefs.some(({ ref }) => !refMatchesAct(plain(ref), baseLabel))))
      ) {
        return keep('missing_commencement');
      }
      return keep();
    }

    const uniqueLabels = [...new Set(parsed.flatMap(({ label }) => (label ? [label] : [])))];
    const [linkedLabel] = uniqueLabels;
    if (uniqueLabels.length !== 1 || !linkedLabel) {
      return keep(asof ? 'ambiguous_element_identity' : undefined);
    }

    if (explicit && explicit !== linkedLabel) return keep('ambiguous_element_identity');
    if (marker && marker >= linkedLabel) return keep();

    const row = amendments.get(linkedLabel);
    const refOk = parsed.every(({ ref }) => refMatchesAct(plain(ref), linkedLabel));
    let corroborated = false;
    if (refOk && row?.block) {
      const addr = sectionAddress(node);
      const scope = addr
        ? editorialScope(row.note, addr, uniqueChapterForSection(addr.section))
        : { match: false, uncertain: true };
      if (scope.match) {
        corroborated = true;
      } else if (scope.uncertain && asof) {
        const olderLabel = labels.findLast(
          (label) => label < linkedLabel && (!snapshot.label || label < snapshot.label),
        );
        if (olderLabel) {
          const older = await fetchVersion(olderLabel);
          const candidate = older && previousNode(older, node, branch);
          if (candidate && !isRepeal(candidate)) corroborated = true;
        }
      }
    }

    if (corroborated) {
      return { version: { label: linkedLabel, conflict: false }, adopted: true };
    }
    return keep(asof ? 'missing_commencement' : undefined);
  }

  function amendmentScope(uri: string) {
    let scope = enactedScopes.get(uri);
    if (!scope && enactedScopes.size < 6) {
      scope = getDocument(`${uri}/fin@`, signal, { attemptTimeoutMs: 6_000 })
        .then((doc) => doc && enactedScope(doc, statuteWork(latest.uri), finnishTitle))
        .catch((error: unknown): undefined => {
          signal.throwIfAborted();
          // Only a validated enactment can disprove overlap. Retain conflicting_effect on source failures.
          if (error instanceof McpError) return;
          throw error;
        });
      enactedScopes.set(uri, scope);
    }
    return scope;
  }

  function fetchVersion(label: string): Promise<Snapshot | undefined> {
    let cached = cache.get(label);
    if (!cached) {
      cached = getDocument(`${expressionPrefix}${label}`, signal).then((doc) =>
        doc ? statuteSnapshot(doc) : undefined,
      );
      cache.set(label, cached);
    }
    return cached;
  }

  function cite(snapshot: Snapshot, path: string, label: string | undefined): Evidence {
    const row = label ? amendments.get(label) : undefined;
    const act = label ? actNumber(label) : year && number ? `${number}/${year}` : undefined;
    const [actId, actYear] = act?.split('/') ?? [];
    return {
      path,
      expression_uri: snapshot.uri,
      label,
      act,
      act_uri:
        row?.uri ??
        (actId && actYear ? `/akn/fi/act/statute/${actYear}/${actId}/${language}@` : undefined),
      effective_from: row
        ? (row.scoped_dates?.find(
            (scope) =>
              path === scope.path ||
              path.startsWith(`${scope.path}__`) ||
              path.startsWith(`${scope.path}/`),
          )?.date ?? (row.starts.length === 1 ? row.starts[0] : undefined))
        : label
          ? undefined
          : timing.effective_from,
      effective_to: row
        ? row.ends.length === 1
          ? row.ends[0]
          : undefined
        : label
          ? undefined
          : timing.effective_to,
      commencement: row?.block,
    };
  }

  const firstLabel = labels[0];
  const firstEvidence = firstLabel ? cite(latest, 'body', firstLabel) : undefined;
  const firstStart = firstEvidence?.effective_from;

  async function checkUnmarked(
    snapshot: Snapshot,
    node: Element,
    path: string,
    asof: string,
    version: ElementVersion,
    parts: Element[],
    branch?: VersionBranch,
  ): Promise<{ reason: Issue['reason']; evidence: Evidence[] } | undefined> {
    if (
      elementVersion(node).label ||
      parts.length ||
      !snapshot.label ||
      snapshot.label === version.label
    )
      return;
    const snapshotEffect = cite(snapshot, path, snapshot.label).effective_from;
    const beforeFloor = Boolean(firstStart && asof < firstStart);
    if (snapshot !== latest && (!snapshotEffect || asof >= snapshotEffect) && !beforeFloor) return;
    const olderLabel = labels.findLast((label) =>
      Boolean(snapshot.label && label < snapshot.label),
    );
    if (!olderLabel && !beforeFloor && (!snapshotEffect || asof >= snapshotEffect)) return;
    const older = olderLabel ? await fetchVersion(olderLabel) : undefined;
    const candidate = older && previousNode(older, node, branch);
    const earlierEvidence =
      candidate && older ? cite(older, path, controllingVersion(candidate).label) : undefined;
    if (
      version.label &&
      olderLabel &&
      olderLabel < version.label &&
      earlierEvidence?.label !== version.label
    ) {
      return undefined;
    }
    if (!candidate) {
      // In an explicit version family, the selected source branch supplies its own fragments.
      const start = branch && cite(snapshot, path, branch.label).effective_from;
      if (start && asof >= start && !beforeFloor) return undefined;
      return { reason: 'missing_predecessor', evidence: [] };
    }
    if (!sameWording(node, candidate, snapshot.uri)) {
      return { reason: 'missing_commencement', evidence: earlierEvidence ? [earlierEvidence] : [] };
    }
    if (beforeFloor && !version.label && !earlierEvidence?.label) {
      return { reason: 'missing_predecessor', evidence: earlierEvidence ? [earlierEvidence] : [] };
    }
    return undefined;
  }

  type Overlay = { wording: Map<string, Element>; source: Snapshot };

  function futureOverlay(snapshot: Snapshot, node: Element, label: string, asof: string): Overlay {
    const wording = new Map<string, Element>();
    const visit = (part: Element) => {
      const version = elementVersion(part);
      const path = elementPath(part);
      if (path && version.label && version.label !== label) {
        const start = cite(snapshot, path, version.label).effective_from;
        if (!start || start <= asof) {
          wording.set(path, part);
          return;
        }
      }
      for (const child of independentlyDatedParts(part)) visit(child);
    };
    for (const child of independentlyDatedParts(node)) visit(child);
    return { wording, source: snapshot };
  }

  async function resolveVersions(
    snapshot: Snapshot,
    group: NonNullable<ReturnType<typeof versionGroup>>,
    path: string,
    overlay?: Overlay,
  ): Promise<Resolution> {
    const candidates = group.map(({ node, label }) => ({
      node,
      label,
      evidence: cite(snapshot, path, label),
      row: label ? amendments.get(label) : undefined,
    }));
    const first = candidates[0];
    if (!first) throw new Error('A version group requires at least two candidates.');
    const variants = (matches: typeof candidates): SnapshotVariant[] =>
      matches.map(({ label, evidence, node }) => ({
        ...(label !== undefined && { label }),
        effective_from: evidence.effective_from,
        wording: markdown(node, snapshot.uri),
      }));
    const snapshotResult = () => ({
      snapshot,
      node: first.node,
      state: 'snapshot' as const,
      evidence: candidates.map(({ evidence }) => evidence),
      snapshot_variants: variants(candidates),
      issues: [],
    });
    if (!asof) {
      const result = snapshotResult();
      return {
        ...result,
        text: result.snapshot_variants.map(({ wording }) => wording).join('\n\n'),
      };
    }
    const actLevel = actForceResolution(
      {
        snapshot,
        node: first.node,
        heading: plain(children(first.node, 'heading')[0]) || undefined,
        evidence: candidates.map(({ evidence }) => evidence),
        issues: [],
      },
      path,
    );
    if (actLevel) return actLevel;
    const ordered = candidates.toSorted((a, b) =>
      a.label === b.label
        ? 0
        : a.label === undefined
          ? -1
          : b.label === undefined
            ? 1
            : a.label.localeCompare(b.label),
    );
    const known = ordered.every(({ evidence, row }, index) => {
      const previous = ordered[index - 1]?.evidence.effective_from;
      return (
        evidence.effective_from &&
        (!previous || previous < evidence.effective_from) &&
        (!row?.scoped || row.scoped_dates) &&
        (row?.starts.length ?? 0) <= 1 &&
        (row?.ends.length ?? 0) <= 1
      );
    });
    if (!known)
      return { ...snapshotResult(), issues: [{ path, reason: 'ambiguous_element_identity' }] };
    // A newer sibling supersedes an older one when both adoption and commencement order agree.
    const selected = ordered.findLast(
      ({ evidence }) => evidence.effective_from && evidence.effective_from <= asof,
    );
    const pending = candidates.filter(
      ({ evidence }) => evidence.effective_from && evidence.effective_from > asof,
    );
    const chosen = selected ?? ordered[0] ?? first;
    const resolved = await resolve(snapshot, chosen.node, path, overlay, true, {
      label: chosen.label,
    });
    return {
      ...resolved,
      snapshot_variants: pending.length ? variants(pending) : undefined,
    };
  }

  async function resolve(
    snapshot: Snapshot,
    node: Element,
    path = nodePath(node),
    overlay?: Overlay,
    selectedVariant = false,
    branch?: VersionBranch,
  ): Promise<Resolution> {
    const replaced = overlay?.wording.get(path);
    if (
      replaced &&
      overlay &&
      equivalentParent(node, replaced) &&
      replaced.localName === node.localName
    ) {
      overlay.wording.delete(path);
      return resolve(overlay.source, replaced, path);
    }
    const baseVersion = controllingVersion(node);
    const repealNode = repealContent(node);
    const repeal = repealNode !== undefined;
    const repealVersion = repealNode
      ? await resolveRepealVersion(snapshot, node, repealNode, baseVersion, branch)
      : { version: baseVersion, adopted: false, issue: undefined };
    const version = repealVersion.version;
    const evidence = cite(snapshot, path, version.label);
    const row = version.label ? amendments.get(version.label) : undefined;
    const raw = () => markdown(node, snapshot.uri);
    const heading = plain(children(node, 'heading')[0]) || undefined;
    const base = {
      snapshot,
      node,
      heading,
      label: version.label,
      evidence: [evidence],
      issues: [],
    };
    const issue = (reason: Issue['reason'], extra: Evidence[] = []): Resolution => ({
      ...base,
      evidence: [evidence, ...extra],
      issues: [{ path, reason }],
      state: 'snapshot',
    });
    const originalParts = independentlyDatedParts(node);
    const parts = logicalSiblings(originalParts);
    const indexed = snapshot.paths.get(path) ?? [];
    const siblings = indexed.filter((candidate) => candidate.parentElement === node.parentElement);
    if (!selectedVariant) {
      const group = versionGroup(siblings);
      if (group) return resolveVersions(snapshot, group, path, overlay);
    }

    if (version.conflict || (!selectedVariant && (branch ? siblings : indexed).length > 1))
      return issue('ambiguous_element_identity');
    if (repealVersion.issue) return issue(repealVersion.issue);
    if (asof) {
      const actLevel = actForceResolution(base, path);
      if (actLevel) return actLevel;
      if (
        (row?.scoped && !row.scoped_dates) ||
        (row?.starts.length ?? 0) > 1 ||
        (row?.ends.length ?? 0) > 1
      ) {
        return issue('staggered_or_conditional_commencement');
      }
      if (!evidence.effective_from) return issue('missing_commencement');
      const unmarked =
        overlay || repealVersion.adopted
          ? undefined
          : await checkUnmarked(
              snapshot,
              node,
              path,
              asof,
              version,
              parts,
              branch?.label === version.label ? branch : undefined,
            );
      if (unmarked) return issue(unmarked.reason, unmarked.evidence);
      if (repealNode && !repealVersion.adopted && !elementVersion(node).label && !overlay) {
        const unmarkedRepeal = await checkUnmarked(
          snapshot,
          repealNode,
          nodePath(repealNode),
          asof,
          version,
          [],
          branch?.label === version.label ? branch : undefined,
        );
        if (unmarkedRepeal) return issue(unmarkedRepeal.reason, unmarkedRepeal.evidence);
      }
      if (evidence.effective_to && asof > evidence.effective_to) {
        const previousLabel = labels.findLast((label) =>
          Boolean(version.label && label < version.label),
        );
        const older = previousLabel ? await fetchVersion(previousLabel) : undefined;
        const predecessor = older?.paths.get(path);
        const candidate = predecessor?.length === 1 ? predecessor[0] : undefined;
        return issue(
          'unconfirmed_restoration',
          older && candidate && predecessorMatches(node, candidate)
            ? [cite(older, path, controllingVersion(candidate).label)]
            : [],
        );
      }
      if (asof < evidence.effective_from) {
        if (!version.label) return { ...base, state: 'absent' };
        const predecessorLabel = labels.findLast(
          (label) =>
            version.label !== undefined &&
            label < version.label &&
            (snapshot.label === undefined || label < snapshot.label),
        );
        if (!predecessorLabel) return { ...issue('missing_predecessor'), state: 'future' };
        const older = await fetchVersion(predecessorLabel);
        if (!older) return { ...issue('missing_predecessor'), state: 'future' };
        const candidates = older.paths.get(path);
        if (candidates?.length === 1 && candidates[0] && predecessorMatches(node, candidates[0])) {
          const currentOverlay = overlay ?? futureOverlay(snapshot, node, version.label, asof);
          const predecessor = await resolve(older, candidates[0], path, currentOverlay);
          const remaining = overlay ? [] : [...currentOverlay.wording.entries()];
          const unresolved = remaining.map(([affected, element]) => ({
            path: affected,
            version: elementVersion(element).label,
          }));
          return {
            ...predecessor,
            evidence: [
              evidence,
              ...predecessor.evidence,
              ...unresolved.map((entry) => cite(currentOverlay.source, entry.path, entry.version)),
            ],
            issues: uniqueIssues([
              ...predecessor.issues,
              ...unresolved.map((entry) => ({
                path: entry.path,
                reason: 'ambiguous_element_identity' as const,
              })),
            ]),
            state: repeal && predecessor.state === 'effective' ? 'effective' : 'future',
          };
        }
        if (candidates?.length) return { ...issue('ambiguous_element_identity'), state: 'future' };
        const parent = node.parentElement;
        const parentPath = parent && elementPath(parent);
        const parentCorresponds = parentPath
          ? older.paths.get(parentPath)?.length === 1
          : node.localName === 'chapter' || node.localName === 'section';
        const expresslyAdded = evidenceOfAddition(row?.note, path);
        if (parentCorresponds && expresslyAdded) return { ...base, state: 'future' };
        return { ...issue('missing_predecessor', [cite(older, path, undefined)]), state: 'future' };
      }
      if (version.label && (elementVersion(node).label || repealVersion.adopted)) {
        const competing = [...amendments].filter(
          ([label, amendment]) =>
            version.label &&
            label < version.label &&
            amendment.starts.some(
              (start) =>
                evidence.effective_from && start > evidence.effective_from && start <= asof,
            ),
        );
        for (const [label, amendment] of competing) {
          const candidate = labels.includes(label) ? await fetchVersion(label) : undefined;
          if (!candidate) {
            const target = enactedTarget(node, path);
            if (target && !labels.includes(label)) {
              const scope = await amendmentScope(amendment.uri);
              if (
                scope &&
                !scope.some(
                  (entry) =>
                    entry.chapter === target.chapter &&
                    (!entry.section || !target.section || entry.section === target.section),
                )
              )
                continue;
            }
            const recorded = cite(snapshot, path, label);
            return issue('conflicting_effect', [
              {
                ...recorded,
                expression_uri: labels.includes(label)
                  ? `${expressionPrefix}${label}`
                  : snapshot.uri,
              },
            ]);
          }
          const nodes = candidate.paths.get(path);
          const other = nodes?.length === 1 ? nodes[0] : undefined;
          if (nodes?.length && (!other || !equivalentParent(node, other))) {
            return issue('conflicting_effect', [cite(candidate, path, label)]);
          }
          if (!other || controllingVersion(other).label !== label) continue;
          const otherEvidence = cite(candidate, path, label);
          if (!otherEvidence.effective_to || asof <= otherEvidence.effective_to) {
            return issue('conflicting_effect', [otherEvidence]);
          }
        }
      }
      if (repeal) return { ...base, text: raw(), state: 'repealed' };
    } else if (repeal) {
      return { ...base, text: raw(), state: 'repealed' };
    }

    if (parts.length === 0) return { ...base, text: raw(), state: asof ? 'effective' : 'snapshot' };
    const resolved = await Promise.all(
      parts.map((part) => resolve(snapshot, part, nodePath(part), overlay, false, branch)),
    );
    const issueList = uniqueIssues(resolved.flatMap((part) => part.issues));
    const childEvidence = resolved
      .flatMap((part) => part.evidence)
      .filter(
        (item) =>
          item.label !== evidence.label ||
          item.expression_uri !== evidence.expression_uri ||
          item.effective_from !== evidence.effective_from ||
          item.effective_to !== evidence.effective_to ||
          issueList.some(({ path: issuePath }) => issuePath === item.path),
      );
    const selectedHeading = resolved.find((part) => part.node.localName === 'heading');
    const altered =
      parts.length !== originalParts.length ||
      resolved.some(
        (part, index) =>
          part.state === 'future' ||
          part.state === 'absent' ||
          part.node !== parts[index] ||
          part.issues.length > 0 ||
          part.text !== markdown(part.node, snapshot.uri),
      );
    const composed = altered ? resolved.flatMap((part) => part.text || []).join('\n\n') : undefined;
    return {
      ...base,
      heading: selectedHeading
        ? selectedHeading.text && (plain(selectedHeading.node) || undefined)
        : heading,
      text:
        composed === undefined
          ? raw()
          : composed && node.localName === 'subsection'
            ? subsectionMarker(node) + composed
            : composed,
      composedParts: altered && node.localName === 'chapter' ? resolved : undefined,
      evidence: [evidence, ...childEvidence],
      issues: issueList,
      state: asof ? 'effective' : 'snapshot',
    };
  }

  return {
    resolve(node: Element, snapshot = latest, branch?: VersionBranch) {
      const path = elementPath(node);
      const matches = path && snapshot.paths.get(path);
      const group = matches && versionGroup(matches);
      return !branch && group
        ? resolveVersions(snapshot, group, path)
        : resolve(snapshot, node, path, undefined, false, branch);
    },
    resolveGroup: (group: NonNullable<ReturnType<typeof versionGroup>>, snapshot: Snapshot) => {
      const node = group[0]?.node;
      if (!node) throw new Error('A version group requires at least two candidates.');
      return resolveVersions(snapshot, group, nodePath(node));
    },
    evidenceFor(nodes: readonly Element[], snapshot = latest, path?: string): Evidence[] {
      const seen = new Set<string>();
      const rows: Evidence[] = [];
      for (const node of nodes) {
        const row = cite(snapshot, path ?? nodePath(node), controllingVersion(node).label);
        const key = JSON.stringify(row);
        if (!seen.has(key)) {
          seen.add(key);
          rows.push(row);
        }
      }
      return rows;
    },
    async validateFloor() {
      if (
        !asof ||
        !firstLabel ||
        !firstEvidence?.effective_from ||
        asof >= firstEvidence.effective_from ||
        (timing.effective_from && asof < timing.effective_from)
      )
        return;
      if (amendments.get(firstLabel)?.scoped) return;
      const earliest = await fetchVersion(firstLabel);
      if (!earliest?.sections.length) return;
      const governedByFloor = (node: Element): boolean => {
        const version = controllingVersion(node);
        return (
          !version.conflict &&
          version.label === firstLabel &&
          independentlyDatedParts(node).every(governedByFloor)
        );
      };
      if (earliest.sections.every(governedByFloor)) {
        throw validationError(
          'The requested date precedes the earliest served wording for this statute.',
          {
            reason: 'before_earliest_served_wording',
            first_served_version: firstLabel,
            evidence: { ...firstEvidence, expression_uri: earliest.uri },
          },
        );
      }
    },
  };
}

function evidenceOfAddition(note: string | undefined, path: string): boolean {
  const added = note && /(?:^|[;,.]\s*)(?:lis\.|lisätään\b|fogas\b)([^;]+)/iu.exec(note)?.[1];
  const [, chapter, section] = /(?:^|__)chp_(\d+[a-z]?)__sec_(\d+[a-z]?)$/iu.exec(path) ?? [];
  if (!added || !chapter || !section) return false;
  const id = (value: string) => value.replace(/(\d)([a-z])$/iu, '$1\\s*$2');
  return new RegExp(
    String.raw`\b${id(chapter)}\s*(?:luvun|kap\.?)\s*${id(section)}\s*§`,
    'iu',
  ).test(added);
}
