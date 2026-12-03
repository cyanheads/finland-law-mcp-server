/**
 * @fileoverview Identify proven provision scope in Finnish Statute Book amendments.
 */

import type { Element } from '@xmldom/xmldom';
import { normalizeIdentifier, provisionIdentifier } from './citation-grammar.js';
import { attr, children, first, plain } from './xml.js';

const operations = new Map([
  ['repeals', 'kumotaan'],
  ['substitutions', 'muutetaan'],
  ['insertions', 'lisätään'],
]);
const sectionReference = new RegExp(
  String.raw`^(?:(${provisionIdentifier})\s+luvun\s+)?(${provisionIdentifier})\s*§(?::(?:n|ään))?(?:\s+\d+(?:\s*(?:,|ja)\s*\d+)*\s+moment(?:tiin|tia|tin|ti|in)(?:\s+\d+\s+(?:koht(?:aan|aa?)|kohdan))?)?`,
  'iu',
);
const chapterReference = new RegExp(String.raw`^(${provisionIdentifier})\s+luku\b`, 'iu');
const chapterNumber = new RegExp(String.raw`^(${provisionIdentifier})\s+luku$`, 'iu');
const sectionNumber = new RegExp(String.raw`^(${provisionIdentifier})\s*§$`, 'iu');
const historicQualifier = /,\s*sellais\w*\s+kuin\b/u;
const pastAct = String.raw`(?:mainitussa )?(?:\d{1,2} päivänä \p{L}+ \d{4} annetussa )?laissa(?:\s*(?:\(\s*\d+\/\d{2,4}\s*\)|\d+\/\d{2,4}))?`;
const pastProvision = String.raw`(?:${provisionIdentifier} §(?::n)?(?: \d+ moment(?:ti|in|in \d+ kohta))?|\d+ momentti)`;
const attribution = `(?:${pastProvision} )?${pastAct}`;
// Historical attributions can repeat section numbers. Consume the whole attribution before excluding it from the operative scope.
const historicalAttribution = new RegExp(
  String.raw`^sellais(?:ena kuin se on|ina kuin ne ovat),? ${attribution}(?: (?:ja|sekä) ${attribution})*(?:, uusi \d+ momentti)?(?:,? (?:seuraavasti:?|sekä)|,)?$`,
  'iu',
);
const scopeTerms =
  /\b(?:kumotaan|muutetaan|lisätään|korvataan|poistetaan|luvun|luku|luvut|lukujen)\b/u;
const auxiliaryBodyContainers = new Set(['entryIntoForceStart', 'entryIntoForce', 'conclusions']);

/** A chapter without a section covers every path in that chapter. */
export type EnactedScope = { chapter: string; section?: string };

function parseReferences(text: string): EnactedScope[] | undefined {
  let remaining = text;
  const boundary = /,\s*sellais\w*\s+kuin\b|\s+seuraavasti\s*:?$/u.exec(remaining);
  if (boundary) {
    const tail = remaining.slice(boundary.index);
    if (tail.startsWith(',') && !historicalAttribution.test(tail.slice(1).trim())) return undefined;
    remaining = remaining.slice(0, boundary.index);
  }
  remaining = remaining.replace(/(?:,?\s+sekä|[,;:])\s*$/u, '').trim();
  let chapter: string | undefined;
  const scope: EnactedScope[] = [];
  while (remaining) {
    const match = sectionReference.exec(remaining) ?? chapterReference.exec(remaining);
    if (!match) return;
    if (match[1]) chapter = normalizeIdentifier(match[1]);
    if (!chapter) return undefined;
    scope.push(match[2] ? { chapter, section: normalizeIdentifier(match[2]) } : { chapter });
    remaining = remaining.slice(match[0].length).trimStart();
    if (!remaining) break;
    const conjunction = /^(?:,\s*|(?:ja|sekä)\s+)/u.exec(remaining);
    if (!conjunction) return undefined;
    remaining = remaining.slice(conjunction[0].length);
    if (!remaining) return undefined;
  }
  return scope.length ? scope : undefined;
}

function operativeReferences(
  block: Element,
  operation: string,
  work: string,
  targetTitle?: string,
) {
  const text = plain(block).toLowerCase();
  if (!text.startsWith(`${operation} `)) return;
  const references = text.slice(operation.length + 1);
  const historic = historicQualifier.exec(references);
  const operative = historic ? references.slice(0, historic.index) : references;
  const linked = children(block, 'affectedDocument').filter((link) =>
    operative.includes(plain(link)),
  );
  const target = targetTitle?.toLowerCase().replace(/laki$/u, 'lain');
  if (!linked.length)
    return target && references.startsWith(`${target} `)
      ? references.slice(target.length + 1)
      : references;
  const [link] = linked;
  if (linked.length !== 1) return;
  const href = attr(link, 'href');
  const original = work.replace('/statute-consolidated/', '/statute/');
  const citation = /\(\s*(\d+(?:-\d+)?\/\d+)\s*\)/u.exec(references);
  if (!citation || citation[1] !== plain(link)) return;
  const preface = references.slice(0, citation.index).trimEnd();
  if (!/^\d+ päivänä \p{L}+ \d{4} annetun [\p{L}\s-]+$/u.test(preface) || scopeTerms.test(preface))
    return;
  // The original Criminal Code work is cited as 39/1889, with its main consolidation at 39-001.
  const originalCriminalCode =
    original === '/akn/fi/act/statute/1889/39-001' &&
    href === '/akn/fi/act/statute/1889/39' &&
    preface.endsWith('rikoslain');
  if (href !== original && !originalCriminalCode) return;
  return references.slice(citation.index + citation[0].length).trimStart();
}

/** Return a closed affected scope only when the enacted clause and replacement structure agree. */
export function enactedScope(
  doc: Element,
  work: string,
  targetTitle?: string,
): readonly EnactedScope[] | undefined {
  const clauses = children(first(doc, 'preamble'), 'formula').filter(
    (node) => attr(node, 'name') === 'enactingClause',
  );
  if (clauses.length !== 1) return undefined;
  const [clause] = clauses;
  const parts = children(clause).filter(
    (node) => node.localName !== 'p' || plain(node) !== 'Eduskunnan päätöksen mukaisesti',
  );
  if (!parts.length) return undefined;
  const scope: EnactedScope[] = [];
  const replacementScope: EnactedScope[] = [];
  for (const part of parts) {
    const [block, originals, extra] = children(part);
    const operationName = attr(block, 'name') ?? '';
    const operation = operations.get(operationName);
    if (part.localName !== 'blockContainer' || block?.localName !== 'block' || extra || !operation)
      return;
    if (originals) {
      const historic = plain(originals).toLowerCase();
      if (
        originals.localName !== 'block' ||
        attr(originals, 'name') !== `${operationName}-originals` ||
        !historicalAttribution.test(historic)
      )
        return;
    }
    const references = operativeReferences(block, operation, work, targetTitle);
    const known = references && parseReferences(references);
    if (!known) return undefined;
    scope.push(...known);
    if (operation !== 'kumotaan') replacementScope.push(...known);
  }
  const body = children(first(doc, 'body'));
  const wrappers = body.filter(
    (node) => node.localName === 'hcontainer' && attr(node, 'name') === 'statuteProvisionsWrapper',
  );
  if (
    wrappers.length > 1 ||
    body.some(
      (node) =>
        node !== wrappers[0] &&
        (node.localName !== 'hcontainer' || !auxiliaryBodyContainers.has(attr(node, 'name') ?? '')),
    )
  )
    return undefined;
  const [wrapper] = wrappers;
  const replacements = children(wrapper);
  if (replacementScope.length > 0 && !replacements.length) return;
  for (const node of replacements) {
    const heading = chapterNumber.exec(plain(children(node, 'num')[0]))?.[1];
    if (node.localName !== 'chapter' || !heading) return;
    const chapter = normalizeIdentifier(heading);
    const allowedSections = new Set(
      replacementScope.filter((entry) => entry.chapter === chapter).map((entry) => entry.section),
    );
    if (!allowedSections.size) return;
    if (allowedSections.has(undefined)) continue;
    const sections = children(node).filter(
      (child) => !['num', 'heading'].includes(child.localName ?? ''),
    );
    if (!sections.length) return;
    for (const child of sections) {
      const section = sectionNumber.exec(plain(children(child, 'num')[0]))?.[1];
      if (
        child.localName !== 'section' ||
        !section ||
        !allowedSections.has(normalizeIdentifier(section))
      )
        return;
    }
  }
  return scope;
}
