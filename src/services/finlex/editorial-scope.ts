/** @fileoverview Conservative section matching against Finlex editorial notes. */

import { type Address, normalizeIdentifier, provisionIdentifier } from './citation-grammar.js';

type Operation = 'amended' | 'added' | 'repealed';
const operations = new Map<string, Operation>([
  ['muutt.', 'amended'],
  ['ändrar', 'amended'],
  ['lis.', 'added'],
  ['fogas till', 'added'],
  ['kum.', 'repealed'],
  ['upphäv.', 'repealed'],
]);
const operationMarker =
  /(?<![\p{L}\d])(?:muutt\.|ändrar|lis\.|fogas till|kum\.|upphäv\.)(?=\s|$)/giu;
const operationSeparator = /(?:[,;]|\s(?:ja|sekä|och(?:\s+även)?))\s*$/iu;
const separator = /\s*[,;]\s*|\s+(?:ja|sekä|och(?:\s+även)?)\s+/iu;
const chapterOnly = new RegExp(String.raw`^(${provisionIdentifier})\s+(?:luku|kap\.?)$`, 'iu');
const sectionRef = new RegExp(
  String.raw`^(?:(?<chapter>${provisionIdentifier})\s+(?:luvun|kap\.?)\s+)?(?<start>${provisionIdentifier})(?:\s*[-–]\s*(?<end>${provisionIdentifier}))?(?<marker>\s*§(?::(?:ää|iä))?(?:\s+delvis)?|\s*§(?::[ns])?\s+(?<subpart>[1-9]\d*\s*(?:mom\.?|moment(?:tiin|tia|tin|ti|in)|st\.?|stycket|koht(?:aan|aa?)|punkten)(?:\s+[1-9]\d*\s*(?:koht(?:aan|aa?)|punkten))?))?$`,
  'iu',
);

function order(a: string, b: string) {
  const aDigits = a.replace(/[a-z]$/u, '');
  const bDigits = b.replace(/[a-z]$/u, '');
  return (
    aDigits.length - bDigits.length ||
    (aDigits < bDigits ? -1 : aDigits > bDigits ? 1 : a.localeCompare(b))
  );
}

function contains(start: string, end: string, section: string) {
  if (section === start || section === end) return true;
  const suffixed = /[a-z]$/u;
  // Numeric ranges enumerate unsuffixed sections, e.g. 1–3 does not include a newly added 2a.
  return (
    suffixed.test(section) === (suffixed.test(start) || suffixed.test(end)) &&
    order(start, section) < 0 &&
    order(section, end) < 0
  );
}

/** Return a proven section match, an uncertain exclusion, or a recognized nonmatch. */
export function editorialScope(note: string | undefined, address: Address) {
  const operationsAtSection = new Set<Operation | undefined>();
  if (!note) return { match: false, uncertain: true };
  const markers = [...note.matchAll(operationMarker)];
  let uncertain = !markers.length || note.slice(0, markers[0]?.index).trim().length > 0;
  for (const [index, marker] of markers.entries()) {
    const previous = markers[index - 1];
    const before = note.slice(previous ? previous.index + previous[0].length : 0, marker.index);
    if (previous ? !operationSeparator.test(before) : before.trim()) {
      uncertain = true;
      continue;
    }
    const operation = operations.get(marker[0].toLowerCase());
    const clause = note
      .slice(marker.index + marker[0].length, markers[index + 1]?.index)
      .trim()
      .replace(/(?:\s*[,;]|\s+(?:ja|sekä|och(?:\s+även)?))$/iu, '')
      .trim();
    const wholeChapter = chapterOnly.exec(clause)?.[1];
    if (wholeChapter) {
      if (normalizeIdentifier(wholeChapter) === address.chapter) operationsAtSection.add(operation);
      continue;
    }
    let chapter: string | undefined;
    const pending: { chapter: string | undefined; start: string; end: string }[] = [];
    for (const entry of clause.split(separator)) {
      const groups = sectionRef.exec(entry)?.groups;
      if (!groups?.start) {
        uncertain = true;
        pending.length = 0;
        chapter = undefined;
        continue;
      }
      chapter = groups.chapter ? normalizeIdentifier(groups.chapter) : chapter;
      const start = normalizeIdentifier(groups.start);
      const end = groups.end ? normalizeIdentifier(groups.end) : start;
      if (order(start, end) > 0) {
        uncertain = true;
        pending.length = 0;
        continue;
      }
      pending.push({ chapter, start, end });
      if (!groups.marker) continue;
      for (const range of pending) {
        if (!contains(range.start, range.end, address.section)) continue;
        if (address.chapter === range.chapter) {
          // A note naming a subpart can establish a section match without classifying the whole section.
          operationsAtSection.add(groups.subpart ? undefined : operation);
        } else if (!range.chapter) {
          uncertain = true;
        }
      }
      pending.length = 0;
    }
    if (pending.length) uncertain = true;
  }
  const change =
    operationsAtSection.size === 1 ? operationsAtSection.values().next().value : undefined;
  return { match: operationsAtSection.size > 0, uncertain, change };
}
