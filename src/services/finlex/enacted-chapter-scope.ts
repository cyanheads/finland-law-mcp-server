/**
 * @fileoverview Identify proven chapter scope in Finnish Statute Book amendments.
 */

import type { Element } from '@xmldom/xmldom';
import { attr, children, first, plain } from './xml.js';

const operations = new Map([
  ['repeals', 'kumotaan'],
  ['substitutions', 'muutetaan'],
  ['insertions', 'lisätään'],
]);
const identifier = String.raw`\d+(?:\s*[a-z])?`;
const reference = new RegExp(
  String.raw`^(?:(${identifier})\s+luvun\s+)?${identifier}\s*§(?::(?:n|ään))?(?:\s+\d+(?:\s*(?:,|ja)\s*\d+)*\s+momentti(?:n|a|in)?)?`,
  'iu',
);
const chapterNumber = new RegExp(String.raw`^(${identifier})\s+luku$`, 'iu');
const normalize = (value: string) => value.replace(/\s+/gu, '').toLowerCase();

function parseReferences(text: string, targetTitle?: string): string[] | undefined {
  let remaining = text.trim().toLowerCase();
  const target = targetTitle?.toLowerCase().replace(/laki$/u, 'lain');
  if (target && remaining.startsWith(`${target} `)) remaining = remaining.slice(target.length + 1);
  const boundary = /,\s*sellais\w*\s+kuin\b|\s+seuraavasti\s*:?$/u.exec(remaining);
  if (boundary) {
    const trailing = remaining.slice(boundary.index);
    if (
      /\b(?:kumotaan|muutetaan|lisätään|korvataan|poistetaan|luvun|luku|luvut|lukujen)\b/u.test(
        trailing,
      )
    )
      return undefined;
    remaining = remaining.slice(0, boundary.index);
  }
  remaining = remaining.replace(/(?:,?\s+sekä|[,;:])\s*$/u, '').trim();
  let chapter: string | undefined;
  const chapters: string[] = [];
  while (remaining) {
    const match = reference.exec(remaining);
    if (!match) return undefined;
    if (match[1]) chapter = normalize(match[1]);
    if (!chapter) return undefined;
    chapters.push(chapter);
    remaining = remaining.slice(match[0].length).trimStart();
    if (!remaining) break;
    const conjunction = /^(?:,\s*|(?:ja|sekä)\s+)/u.exec(remaining);
    if (!conjunction) return undefined;
    remaining = remaining.slice(conjunction[0].length);
    if (!remaining) return undefined;
  }
  return chapters.length ? chapters : undefined;
}

/** Return the affected chapters only when the enacted clause identifies a closed scope. */
export function enactedChapterScope(
  doc: Element,
  targetTitle?: string,
): ReadonlySet<string> | undefined {
  const clause = children(first(doc, 'preamble'), 'formula').find(
    (node) => attr(node, 'name') === 'enactingClause',
  );
  const parts = children(clause).filter(
    (node) => node.localName !== 'p' || plain(node) !== 'Eduskunnan päätöksen mukaisesti',
  );
  if (!parts.length) return undefined;
  const chapters = new Set<string>();
  let includesReplacement = false;
  for (const part of parts) {
    const [block, other] = children(part);
    const operation = operations.get(attr(block, 'name') ?? '');
    if (part.localName !== 'blockContainer' || block?.localName !== 'block' || other || !operation)
      return undefined;
    const text = plain(block);
    if (!text.startsWith(`${operation} `)) return undefined;
    const known = parseReferences(text.slice(operation.length), targetTitle);
    if (!known) return undefined;
    for (const chapter of known) chapters.add(chapter);
    includesReplacement ||= operation !== 'kumotaan';
  }
  const wrapper = children(first(doc, 'body'), 'hcontainer').find(
    (node) => attr(node, 'name') === 'statuteProvisionsWrapper',
  );
  const replacements = children(wrapper);
  if (includesReplacement && !replacements.length) return undefined;
  for (const node of replacements) {
    const number = chapterNumber.exec(plain(children(node, 'num')[0]))?.[1];
    if (node.localName !== 'chapter' || !number || !chapters.has(normalize(number)))
      return undefined;
  }
  return chapters;
}
