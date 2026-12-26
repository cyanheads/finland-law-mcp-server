/**
 * @fileoverview Ordered Akoma Ntoso elements and legal text as published by Finlex.
 * @module services/finlex/xml
 */
import { serializationError } from '@cyanheads/mcp-ts-core/errors';
import { DOMParser, type Element, type Node, onWarningStopParsing } from '@xmldom/xmldom';
import { normalizeIdentifier } from './citation-grammar.js';
import { documentUrl } from './routes.js';

const finlexNamespace = 'http://data.finlex.fi/schema/finlex';
const aknNamespace = 'http://docs.oasis-open.org/legaldocml/ns/akn/3.0';

/** Direct AKN children in reading order. Namespace prefixes need not be stable. */
export function children(node: Element | undefined, tag?: string): Element[] {
  if (!node) return [];
  return Array.from(node.children).filter((child) => !tag || child.localName === tag);
}

/** Descendants with the given local name, including Finlex metadata extensions. */
export function desc(node: Element | undefined, tag: string): Element[] {
  return node ? Array.from(node.getElementsByTagNameNS('*', tag)) : [];
}

/** First matching descendant in document order. */
export function first(node: Element | undefined, tag: string): Element | undefined {
  return node?.getElementsByTagNameNS('*', tag).item(0) ?? undefined;
}

/** Read a plain attribute or a Finlex extension attribute by namespace. */
export function attr(node: Element | undefined, name: string): string | undefined {
  if (!node) return undefined;
  return (
    (name.startsWith('finlex:')
      ? node.getAttributeNS(finlexNamespace, name.slice(7))
      : node.getAttribute(name)) ?? undefined
  );
}

/** Inline text with XML indentation folded into spaces. */
export function plain(node: Element | undefined): string {
  return (node?.textContent ?? '').replace(/[\t\r\n ]+/gu, ' ').trim();
}

/** Parse the single expression or the full sequence of manifestations in an AknXmlList. */
export function parseDocuments(xml: string): Element[] {
  if (/<!DOCTYPE\s/iu.test(xml))
    throw serializationError('Unexpected document type declaration in Finlex XML.', {
      reason: 'invalid_finlex_xml',
    });
  let root: Element | null;
  try {
    root = new DOMParser({ locator: false, onError: onWarningStopParsing }).parseFromString(
      xml,
      'application/xml',
    ).documentElement;
  } catch (cause) {
    throw serializationError(
      'Finlex returned malformed XML.',
      { reason: 'invalid_finlex_xml' },
      { cause },
    );
  }
  if (!root)
    throw serializationError('Finlex returned an empty XML document.', {
      reason: 'invalid_finlex_xml',
    });
  const results = children(root, 'Results')[0];
  const wrappers = root.localName === 'AknXmlList' && results ? children(results) : [root];
  return wrappers.map((wrapper) => {
    const document = children(wrapper)[0];
    if (
      wrapper.localName !== 'akomaNtoso' ||
      wrapper.namespaceURI !== aknNamespace ||
      !document?.localName ||
      !['act', 'doc', 'judgment'].includes(document.localName)
    ) {
      throw serializationError('Finlex returned an unrecognized legal document.', {
        reason: 'invalid_finlex_xml',
      });
    }
    return document;
  });
}

/** The expression URI identifies the language and adopted version. */
export function expressionUri(node: Element): string {
  const value = attr(first(first(node, 'FRBRExpression'), 'FRBRuri'), 'value');
  if (!value)
    throw serializationError('Finlex omitted the expression identifier.', {
      reason: 'missing_expression_uri',
    });
  return value;
}

/** Resolve AKN references and media without following links in source documents. */
export function sourceLink(href: string, expression: string): string | undefined {
  let url: URL;
  try {
    if (href.startsWith('/akn/fi/')) url = documentUrl(href);
    else {
      const base = documentUrl(expression).href;
      url = new URL(href, href.startsWith('#') ? base : `${base}/`);
    }
  } catch {
    return undefined;
  }
  return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password
    ? url.href
    : undefined;
}

function element(node: Node): node is Element {
  return node.nodeType === 1;
}

const blocks = new Set([
  'p',
  'block',
  'caption',
  'tblock',
  'hcontainer',
  'content',
  'section',
  'chapter',
  'paragraph',
  'subparagraph',
  'intro',
  'wrapUp',
  'li',
  'tr',
  'introduction',
  'background',
  'arguments',
  'motivation',
  'decision',
]);

const textBlocks = new Set(['p', 'block', 'li', 'heading', 'crossHeading', 'num', 'caption']);
const closingPunctuation = /^[\s.,;:!?)\]]/u;

function literalMarkdown(text: string): string {
  return text
    .replace(/[\\!*_~`|[\]<>]/gu, '\\$&')
    .replace(/&(?=(?:#\d+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z\d]*);)/gu, '\\&');
}

/** A marker where an amending act leaves out unchanged parts of a provision. */
export function isOmission(node: Element): boolean {
  return node.localName === 'hcontainer' && attr(node, 'name') === 'omission';
}

const sectionRepealPattern = /^\s*(\d+(?:\s*[a-z])?)\s*§\s+(?:on kumottu|har upphävts)\b/iu;
const subsectionRepealPattern =
  /^\s*([1-9]\d*)\s+(?:momentti|mom\.?|momentet)\s+(?:on kumottu|har upphävts)\b/iu;
const paragraphRepealPattern =
  /^\s*([1-9]\d*(?:\s*[a-z])?)\s+(?:kohta|punkten|punkt)\s+(?:on kumottu|har upphävts)\b/iu;
const annexRepealPattern =
  /^\s*(?:liite|bilagan?)\s+(?:([1-9]\d*)\s+)?(?:on kumottu|har upphävts)\b/iu;

/** Parse a Finlex section, subsection, paragraph, or annex repeal notice into its target kind and identifier. */
export function repealNoticeTarget(
  text: string,
):
  | { kind: 'section'; number: string }
  | { kind: 'subsection'; number: number }
  | { kind: 'paragraph'; number: string }
  | { kind: 'annex'; number?: number | undefined }
  | undefined {
  const sectionMatch = sectionRepealPattern.exec(text);
  if (sectionMatch?.[1]) {
    return { kind: 'section', number: normalizeIdentifier(sectionMatch[1]) };
  }
  const subsectionMatch = subsectionRepealPattern.exec(text);
  if (subsectionMatch?.[1]) {
    const number = Number(subsectionMatch[1]);
    if (Number.isSafeInteger(number)) return { kind: 'subsection', number };
  }
  const paragraphMatch = paragraphRepealPattern.exec(text);
  if (paragraphMatch?.[1]) {
    return { kind: 'paragraph', number: normalizeIdentifier(paragraphMatch[1]) };
  }
  const annexMatch = annexRepealPattern.exec(text);
  if (annexMatch) {
    if (!annexMatch[1]) return { kind: 'annex' };
    const number = Number(annexMatch[1]);
    if (Number.isSafeInteger(number)) return { kind: 'annex', number };
  }
  return undefined;
}

/** Return the sole `<content>` child when a node holds only optional `<num>` and one `<content>`. */
export function soleContent(node: Element): Element | undefined {
  const kids = children(node);
  if (!kids.every((child) => child.localName === 'num' || child.localName === 'content'))
    return undefined;
  const contents = kids.filter((child) => child.localName === 'content');
  return contents.length === 1 ? contents[0] : undefined;
}

/** Return the repealed subsection number stated by a `<subsection>` repeal notice, if any. */
export function repealedSubsectionNumber(node: Element): number | undefined {
  if (node.localName !== 'subsection') return undefined;
  const content = soleContent(node);
  if (!content) return undefined;
  const target = repealNoticeTarget(plain(content));
  return target?.kind === 'subsection' ? target.number : undefined;
}

/** True when `<subsection>` holds a repeal notice matching `expectedNumber` (or its own number when known). */
export function isSubsectionRepeal(node: Element, expectedNumber?: number): boolean {
  const number = repealedSubsectionNumber(node);
  if (number === undefined) return false;
  const expected = expectedNumber ?? subsectionNumber(node);
  return expected === undefined || number === expected;
}

/** Strip trailing or segment-embedded 8-digit version markers from an element's `eId`. */
export function elementPath(node: Element): string | undefined {
  return attr(node, 'eId')?.replace(/v\d{8}(?=__|$)/g, '');
}

/** Read explicit `finlex:originalVersion` and trailing `eId` version marker. */
export function elementVersion(node: Element) {
  const explicit = attr(node, 'finlex:originalVersion')?.match(/@(\d{8})$/)?.[1];
  const marker = attr(node, 'eId')?.match(/v(\d{8})$/)?.[1];
  return {
    label: explicit ?? marker,
    explicit,
    marker,
    conflict: Boolean(explicit && marker && explicit !== marker),
  };
}

const subsecIdPattern = /(?:^|__)subsec_(\d+)(?:v\d{8})?$/u;
const priorWordingNotePattern =
  /\b(?:aiempi sanamuoto kuuluu|den tidigare (?:formen|lydelsen) lyder)\b/iu;

/** True when an authorial note announces that the following sibling carries prior wording. */
export function isPriorWordingNote(text: string): boolean {
  return priorWordingNotePattern.test(text);
}

/** True when an element is a Finlex editorial `<hcontainer name="noteAuthorial">` note. */
export function isNoteAuthorial(node: Element): boolean {
  return node.localName === 'hcontainer' && attr(node, 'name') === 'noteAuthorial';
}

const fiAdditionNotePattern =
  /^(?:L|A):lla ([0-9./]+) (?:väliaikaisesti )?lisätty ([1-9]\d*(?: ?[a-z])?)(?: ?(§)| (luku|momentti|mom\.?|kohta))(?=$|[.,;:]| (?!ja\b|sekä\b))/iu;
const svAdditionNotePattern =
  /^([1-9]\d*(?: ?[a-z])?)(?: ?(§)| (kap\.?|kapitlet|mom\.?|momentet|punkten|punkt)) har (?:temporärt )?(?:tillfogats|fogats till) genom (?:L|F) ([0-9./]+)(?=$|[ .,;:])/iu;

function additionUnitKind(
  unit: string,
): 'chapter' | 'section' | 'subsection' | 'paragraph' | undefined {
  if (unit === '§') return 'section';
  if (unit === 'luku' || unit === 'kap' || unit === 'kap.' || unit === 'kapitlet') return 'chapter';
  if (unit === 'momentti' || unit === 'mom' || unit === 'mom.' || unit === 'momentet')
    return 'subsection';
  if (unit === 'kohta' || unit === 'punkten' || unit === 'punkt') return 'paragraph';
  return undefined;
}

/**
 * Parse a Finlex authorial addition remark into its adding act, element kind, and identifier.
 * Remarks carrying a prior-wording clause are rejected so replacements are never treated as additions.
 */
export function additionNoteTarget(
  text: string,
):
  | { act: string; kind: 'chapter' | 'section' | 'subsection' | 'paragraph'; number: string }
  | undefined {
  if (isPriorWordingNote(text)) return undefined;
  const folded = text.replace(/\s+/gu, ' ').trim();
  const fi = fiAdditionNotePattern.exec(folded);
  if (fi?.[1] && fi[2]) {
    const kind = additionUnitKind((fi[3] ?? fi[4] ?? '').toLowerCase());
    if (kind) {
      return {
        act: fi[1].replace(/\.+$/u, ''),
        kind,
        number: normalizeIdentifier(fi[2]),
      };
    }
  }
  const sv = svAdditionNotePattern.exec(folded);
  if (sv?.[1] && sv[4]) {
    const kind = additionUnitKind((sv[2] ?? sv[3] ?? '').toLowerCase());
    if (kind) {
      return {
        act: sv[4].replace(/\.+$/u, ''),
        kind,
        number: normalizeIdentifier(sv[1]),
      };
    }
  }
  return undefined;
}

/** Return the wrapped `<intro>` or `<wrapUp>` when `node` is a sole-child `<level>` container. */
export function unwrapSoleLevelChild(node: Element): Element | undefined {
  if (node.localName !== 'level') return undefined;
  const kids = children(node);
  const only = kids.length === 1 ? kids[0] : undefined;
  return only && (only.localName === 'intro' || only.localName === 'wrapUp') ? only : undefined;
}

/** True when `node` is an `<intro>` or `<wrapUp>` wrapped inside a sole-child `<level>` container. */
export function isSoleLevelWrapped(node: Element): boolean {
  if (node.localName !== 'intro' && node.localName !== 'wrapUp') return false;
  const parent = node.parentElement;
  return Boolean(parent && unwrapSoleLevelChild(parent) === node);
}

/** Slot occupied by `node` inside its logical parent: its sole-child `<level>` wrapper if any, else `node`. */
export function logicalSlot(node: Element): Element {
  return isSoleLevelWrapped(node) && node.parentElement ? node.parentElement : node;
}

/** Logical parent element, stepping transparently through a sole-child `<level>` around `<intro>` or `<wrapUp>`. */
export function logicalParent(node: Element): Element | null {
  return logicalSlot(node).parentElement;
}

/**
 * True when repeated siblings in `group` are proven version alternatives: contiguous in their
 * parent (`<hcontainer name="noteAuthorial">` allowed between them), strictly descending adoption
 * order (an unversioned original may appear only last), and every adjacent pair linked by a
 * prior-wording `noteAuthorial` or `isLinked(current, next, between)`.
 */
export function isProvenAlternativeGroup(
  group: readonly Element[],
  isLinked: (current: Element, next: Element, between: readonly Element[]) => boolean,
): boolean {
  if (group.length < 2) return false;
  const firstNode = group[0];
  const parent = firstNode && logicalParent(firstNode);
  if (!firstNode || !parent) return false;
  const allChildren = children(parent);
  const indices = group.map((node) => allChildren.indexOf(logicalSlot(node)));
  if (indices.some((idx) => idx < 0)) return false;

  for (let i = 0; i < group.length - 1; i++) {
    const current = group[i];
    const next = group[i + 1];
    const start = indices[i];
    const end = indices[i + 1];
    if (!current || !next || start === undefined || end === undefined || end <= start) return false;

    const between = allChildren.slice(start + 1, end);
    if (!between.every(isNoteAuthorial)) return false;

    const currentVersion = elementVersion(current);
    const nextVersion = elementVersion(next);
    if (!currentVersion.label) return false;
    if (nextVersion.label && currentVersion.label <= nextVersion.label) return false;

    const hasPriorNote = between.some((el) => isPriorWordingNote(plain(el)));
    if (!hasPriorNote && !isLinked(current, next, between)) return false;
  }
  return true;
}

/**
 * True when repeated `<subsection>` siblings sharing `subsec_<k>` are proven version alternatives:
 * contiguous among `<subsection>` siblings (`<hcontainer name="noteAuthorial">` allowed between
 * them), strictly descending adoption order (an unversioned original may appear only last), and
 * every adjacent pair linked by a prior-wording `noteAuthorial` or a repeal placeholder for `k`.
 */
export function isProvenSubsectionAlternatives(
  group: readonly Element[],
  expectedNumber?: number,
): boolean {
  const firstNode = group[0];
  if (!firstNode) return false;
  const number =
    expectedNumber ?? Number(subsecIdPattern.exec(attr(firstNode, 'eId') ?? '')?.[1] ?? Number.NaN);
  if (!Number.isSafeInteger(number) || number < 1) return false;
  return isProvenAlternativeGroup(
    group,
    (current, next) =>
      repealedSubsectionNumber(current) === number || repealedSubsectionNumber(next) === number,
  );
}

/** First unproven repeated `subsec_<k>` group inside a section, invalidating `eId` numbering from there onward. */
export type UnprovenSubsectionRepeat = {
  number: number;
  index: number;
  path: string;
  nodes: Element[];
};

/**
 * Find the earliest unproven repeated `subsec_<k>` group in `parent`, or `undefined` when every
 * repeated `subsec_<k>` group is a proven alternative family.
 */
export function firstUnprovenSubsectionRepeat(
  parent: Element,
): UnprovenSubsectionRepeat | undefined {
  const subsecs = children(parent, 'subsection');
  if (subsecs.length < 2) return undefined;
  const groups = new Map<number, { index: number; nodes: Element[] }>();
  for (const [index, node] of subsecs.entries()) {
    const match = subsecIdPattern.exec(attr(node, 'eId') ?? '');
    if (!match?.[1]) continue;
    const number = Number(match[1]);
    const existing = groups.get(number);
    if (existing) existing.nodes.push(node);
    else groups.set(number, { index, nodes: [node] });
  }
  for (const [number, { index, nodes }] of groups) {
    if (nodes.length < 2) continue;
    if (isProvenSubsectionAlternatives(nodes, number)) continue;
    const first = nodes[0];
    const path = (first && elementPath(first)) ?? '';
    return { number, index, path, nodes };
  }
  return undefined;
}

/**
 * A subsection's number: its printed `<num>`, else the number in its `eId` (unless an unproven
 * repeated `subsec_<k>` precedes or includes it), else its position when no omission precedes it
 * in its section. Amending acts print a changed subsection after an omission with neither, so its
 * number is unknown.
 */
export function subsectionNumber(node: Element): number | undefined {
  const printed = /^\(?(\d+)(?=[\s).]|$)/u.exec(plain(children(node, 'num')[0]))?.[1];
  if (printed) return Number(printed);
  const parent = node.parentElement;
  if (parent) {
    const repeat = firstUnprovenSubsectionRepeat(parent);
    if (repeat && children(parent, 'subsection').indexOf(node) >= repeat.index) return undefined;
  }
  const identified = subsecIdPattern.exec(attr(node, 'eId') ?? '')?.[1];
  if (identified) return Number(identified);
  const siblings = children(parent ?? undefined);
  const preceding = siblings.slice(0, siblings.indexOf(node));
  if (preceding.some(isOmission)) return undefined;
  return preceding.filter((sibling) => sibling.localName === 'subsection').length + 1;
}

/** Label an implicitly numbered subsection with its number when the source establishes it. */
export function subsectionMarker(node: Element): string {
  const number = children(node, 'num').length ? undefined : subsectionNumber(node);
  return number === undefined ? '' : `(${number}) `;
}

/** Prefix a rendered subsection body with its marker, placing the marker on its own block before a pipe table. */
export function prefixSubsectionMarker(marker: string, body: string): string {
  const trimmed = marker.trim();
  if (!trimmed) return body;
  if (!body) return trimmed;
  return body.startsWith('| ') ? `${trimmed}\n\n${body}` : `${trimmed} ${body}`;
}

function trimSpaces(text: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && text.charCodeAt(start) === 32) start++;
  while (end > start && text.charCodeAt(end - 1) === 32) end--;
  return start === 0 && end === text.length ? text : text.slice(start, end);
}

function trimEndSpaces(parts: string[]): void {
  while (parts.length > 0) {
    const last = parts[parts.length - 1] ?? '';
    let end = last.length;
    while (end > 0 && last.charCodeAt(end - 1) === 32) end--;
    if (end === last.length) return;
    if (end === 0) parts.pop();
    else {
      parts[parts.length - 1] = last.slice(0, end);
      return;
    }
  }
}

function collapseCellLines(text: string): string {
  const lines: string[] = [];
  let start = 0;
  for (let i = 0; i <= text.length; i++) {
    if (i < text.length && text.charCodeAt(i) !== 10) continue;
    const trimmed = trimSpaces(text.slice(start, i));
    if (trimmed) lines.push(trimmed);
    start = i + 1;
  }
  return lines.join('<br>');
}

function finalizeBlocks(text: string): string {
  return text
    .split('\n')
    .map(trimSpaces)
    .join('\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim();
}

function spanCount(node: Element, name: 'colspan' | 'rowspan'): number {
  const raw = attr(node, name)?.trim();
  if (!raw || !/^[1-9]\d*$/u.test(raw)) return 1;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) ? parsed : 1;
}

/** Preserve mixed-content order, numbered structures, emphasis, tables, footnotes, and source references. */
export function markdown(
  node: Element | undefined,
  expression: string,
  compareWording = false,
  omit?: (node: Element) => boolean,
): string {
  function formatNote(note: Element): string {
    const rawMarker = attr(note, 'marker')?.trim();
    const marker = rawMarker ? literalMarkdown(rawMarker) : '';
    const body = finalizeBlocks(renderChildren(note, undefined, false));
    if (!marker) return body;
    if (!body) return `<sup>${marker}</sup>`;
    return body.startsWith('| ')
      ? `<sup>${marker}</sup>\n\n${body}`
      : `<sup>${marker}</sup> ${body}`;
  }

  function renderInlineNote(note: Element, notes: string[]): string {
    const rawMarker = attr(note, 'marker')?.trim();
    const marker = rawMarker ? literalMarkdown(rawMarker) : '';
    const formatted = formatNote(note);
    if (formatted) notes.push(formatted);
    return marker ? `<sup>${marker}</sup>` : '';
  }

  function renderChildren(parent: Element, notes: string[] | undefined, inTable: boolean): string {
    const parts: string[] = [];
    let pendingSpaceTrim = false;
    for (let child = parent.firstChild; child; child = child.nextSibling) {
      if (element(child) && child.localName === 'authorialNote' && !omit?.(child) && notes) {
        const inline = renderInlineNote(child, notes);
        if (inline) {
          trimEndSpaces(parts);
          parts.push(inline);
          pendingSpaceTrim = false;
        } else {
          pendingSpaceTrim = true;
        }
        continue;
      }
      const rendered = render(child, notes, inTable);
      if (!rendered) continue;
      if (pendingSpaceTrim) {
        if (closingPunctuation.test(rendered)) trimEndSpaces(parts);
        pendingSpaceTrim = false;
      }
      parts.push(rendered);
    }
    return parts.length === 1 ? (parts[0] ?? '') : parts.join('');
  }

  function renderCell(cell: Element, notes: string[] | undefined): string {
    return collapseCellLines(renderChildren(cell, notes, true));
  }

  function renderTable(
    table: Element,
    parentNotes: string[] | undefined,
    inTable: boolean,
  ): string {
    const captions: Element[] = [];
    const rowGroups: Element[][] = [];
    let looseRows: Element[] = [];
    const flushLoose = () => {
      if (looseRows.length) {
        rowGroups.push(looseRows);
        looseRows = [];
      }
    };
    for (let child = table.firstChild; child; child = child.nextSibling) {
      if (!element(child) || omit?.(child)) continue;
      if (child.localName === 'caption') captions.push(child);
      else if (child.localName === 'tr') looseRows.push(child);
      else if (
        child.localName === 'thead' ||
        child.localName === 'tbody' ||
        child.localName === 'tfoot'
      ) {
        flushLoose();
        const sectionRows: Element[] = [];
        for (let row = child.firstChild; row; row = row.nextSibling) {
          if (element(row) && row.localName === 'tr' && !omit?.(row)) sectionRows.push(row);
        }
        if (sectionRows.length) rowGroups.push(sectionRows);
      }
    }
    flushLoose();

    if (inTable) {
      const lines: string[] = [];
      for (const caption of captions) {
        const text = renderCell(caption, parentNotes);
        if (text) lines.push(text);
      }
      for (const group of rowGroups) {
        for (const row of group) {
          const cells: string[] = [];
          for (let cell = row.firstChild; cell; cell = cell.nextSibling) {
            if (
              !element(cell) ||
              (cell.localName !== 'td' && cell.localName !== 'th') ||
              omit?.(cell)
            )
              continue;
            const text = renderCell(cell, parentNotes);
            if (text) cells.push(text);
          }
          if (cells.length) lines.push(cells.join(' '));
        }
      }
      return lines.length ? `\n${lines.join('\n')}\n` : '';
    }

    const tableNotes: string[] = [];
    const renderedCaptions = captions
      .map((caption) => finalizeBlocks(renderChildren(caption, tableNotes, true)))
      .filter(Boolean);

    const grid: (string | undefined)[][] = [];
    let width = 0;
    for (const rows of rowGroups) {
      const groupGrid: (string | undefined)[][] = Array.from({ length: rows.length }, () => []);
      for (let r = 0; r < rows.length; r++) {
        const row = rows[r];
        if (!row) continue;
        const currentRow = groupGrid[r];
        if (!currentRow) continue;
        let col = 0;
        for (let cell = row.firstChild; cell; cell = cell.nextSibling) {
          if (
            !element(cell) ||
            (cell.localName !== 'td' && cell.localName !== 'th') ||
            omit?.(cell)
          )
            continue;
          while (currentRow[col] !== undefined) col++;
          const cellText = renderCell(cell, tableNotes);
          const colSpan = spanCount(cell, 'colspan');
          const rowSpan = Math.min(spanCount(cell, 'rowspan'), rows.length - r);
          for (let dr = 0; dr < rowSpan; dr++) {
            const targetRow = groupGrid[r + dr];
            if (!targetRow) continue;
            for (let dc = 0; dc < colSpan; dc++) {
              if (targetRow[col + dc] === undefined) {
                targetRow[col + dc] = dr === 0 && dc === 0 ? cellText : '';
              }
            }
          }
          col += colSpan;
        }
        if (currentRow.length > width) width = currentRow.length;
      }
      for (const row of groupGrid) grid.push(row);
    }

    const parts: string[] = [...renderedCaptions];
    if (width > 0) {
      const formatRow = (row: readonly (string | undefined)[]) => {
        let line = '|';
        for (let index = 0; index < width; index++) {
          const cell = row[index];
          line += cell ? ` ${cell} |` : ' |';
        }
        return line;
      };
      const tableLines: string[] = [
        formatRow(grid[0] ?? []),
        `| ${Array.from({ length: width }, () => '---').join(' | ')} |`,
      ];
      for (let r = 1; r < grid.length; r++) tableLines.push(formatRow(grid[r] ?? []));
      parts.push(tableLines.join('\n'));
    }
    parts.push(...tableNotes);
    return parts.length ? `\n\n${parts.join('\n\n')}\n\n` : '';
  }

  function render(current: Node, notes: string[] | undefined, inTable: boolean): string {
    if (!element(current))
      return current.nodeType === 3 || current.nodeType === 4
        ? literalMarkdown((current.nodeValue ?? '').replace(/[\t\n\r ]+/gu, ' '))
        : '';
    if (omit?.(current)) return '';
    if (isOmission(current)) return '\n\n– – –\n\n';
    const tag = current.localName;
    if (tag === 'br') return '\n';
    if (tag === 'table') return renderTable(current, notes, inTable);
    if (tag === 'authorialNote') {
      const formatted = formatNote(current);
      return formatted ? `\n\n${formatted}\n\n` : '';
    }
    const ownNotes = !inTable && tag && textBlocks.has(tag) ? [] : undefined;
    const activeNotes = ownNotes ?? notes;
    const content = renderChildren(current, activeNotes, inTable);
    const inner = content.trim();
    const suffix = ownNotes?.length ? `\n\n${ownNotes.join('\n\n')}` : '';
    if (tag === 'i' || tag === 'em') return inner ? `*${inner}*` : '';
    if (tag === 'b' || tag === 'strong') return inner ? `**${inner}**` : '';
    if (tag === 'sup' || tag === 'sub') return inner ? `<${tag}>${inner}</${tag}>` : '';
    if (tag === 'ref' || tag === 'a' || tag === 'affectedDocument' || tag === 'img') {
      const href = attr(current, tag === 'img' ? 'src' : 'href');
      const target = href && sourceLink(href, expression);
      const label = inner || literalMarkdown(attr(current, 'alt') || href || '');
      if (compareWording && tag !== 'img') return label;
      return target ? `${tag === 'img' ? '!' : ''}[${label}](<${target}>)` : label;
    }
    if (tag === 'subsection') {
      const body = finalizeBlocks(content);
      return `\n\n${prefixSubsectionMarker(subsectionMarker(current), body)}\n\n`;
    }
    if (tag === 'heading' || tag === 'crossHeading' || tag === 'num')
      return `\n\n${inner}${suffix}\n\n`;
    if (tag === 'td' || tag === 'th') return `${inner}  `;
    return tag && blocks.has(tag) ? `\n\n${inner}${suffix}\n\n` : content;
  }

  // Block markers are only meaningful once XML layout has established Markdown line starts.
  return node
    ? finalizeBlocks(render(node, undefined, false))
        .replace(
          /^(#{1,6}(?=[ \t]|$)|[+-](?=[ \t]|$)|=(?==*$)|-(?=(?:[ \t]*-)+[ \t]*$))/gmu,
          '\\$&',
        )
        .replace(/^(\d{1,9})([.)])(?=[ \t]|$)/gmu, '$1\\$2')
    : '';
}
