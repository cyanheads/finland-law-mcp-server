/**
 * @fileoverview Identify proven provision or chapter scope in Finnish Statute Book amendments.
 * @module services/finlex/enacted-chapter-scope
 */

import type { Element, Node } from '@xmldom/xmldom';
import { normalizeIdentifier, provisionIdentifier } from './citation-grammar.js';
import { attr, children, first, plain } from './xml.js';

/**
 * One proven affected scope entry from an amending act's enacting clause.
 * - `{ chapter, section }`: exact section within `chapter`.
 * - `{ chapter }`: whole `chapter`.
 * - `{ chapter, through }`: inclusive chapter range in chapter order (so `2c` sits inside `2..4`).
 */
export type EnactedScope = {
  chapter: string;
  through?: string | undefined;
  section?: string | undefined;
};

type OperationName = 'repeals' | 'substitutions' | 'insertions';
type LinkedSpan = { href: string | undefined; text: string; start: number; end: number };
type ParsedBlock = {
  operation: OperationName;
  operative: string;
  strictCandidate: boolean;
};

const operationVerbs = new Map<OperationName, readonly string[]>([
  ['repeals', ['kumotaan', 'upphävs']],
  ['substitutions', ['muutetaan', 'ändras']],
  ['insertions', ['lisätään', 'fogas']],
]);
const introParagraphs = new Set([
  'Eduskunnan päätöksen mukaisesti',
  'I enlighet med riksdagens beslut',
]);
const auxiliaryBodyContainers = new Set(['entryIntoForceStart', 'entryIntoForce', 'conclusions']);

const sectionReference = new RegExp(
  String.raw`^(?:(${provisionIdentifier}) luvun )?(${provisionIdentifier}) ?§(?::(?:n|ään))?(?: \d+(?:(?:, | ja )\d+)* moment(?:tiin|tia|tin|ti|in))?(?: \d+ (?:koht(?:aan|aa?)|kohdan))?`,
  'iu',
);
const chapterReference = new RegExp(String.raw`^(${provisionIdentifier}) luku\b`, 'iu');
const chapterNumber = new RegExp(String.raw`^(${provisionIdentifier}) (?:luku|kap\.?)$`, 'iu');
const sectionNumber = new RegExp(`^(${provisionIdentifier}) ?§$`, 'iu');

const scopeTerms =
  /\b(?:kumotaan|muutetaan|lisätään|korvataan|poistetaan|upphävs|ändras|fogas|luvun|luku|lukuun|luvut|lukujen|luvussa|luvusta|kap|kapitel|kapitlet)\b/u;
const operativeVerb =
  /\b(?:kumotaan|muutetaan|lisätään|korvataan|poistetaan|upphävs|ändras|fogas)\b/u;
const operativeVerbWords = new Set([
  'kumotaan',
  'muutetaan',
  'lisätään',
  'korvataan',
  'poistetaan',
  'upphävs',
  'ändras',
  'fogas',
]);
const otherStatuteWord =
  /(?:lain|laissa|laista|lakiin|lakia|laeissa|laiksi|laki|kaaren|kaaressa|kaaresta|kaareen|kaari|asetuksen|asetuksessa|asetuksesta|asetukseen|asetus|päätöksen|päätöksessä|päätös|säädöksen|säädös|annetun|annetussa|annettu|lagens|lagen|lagar|lag|balkens|balken|balk|förordningens|förordningen|förordning|beslutets|beslutet|beslut)$/u;

const historicIntro =
  /^(?:sellais(?:ena|ina) kuin (?:se on|ne ovat),? |sådan(?:t|a)? (?:det|de|detta lagrum|dessa lagrum) lyd(?:er|a),? )/u;
const inlineHistoricStart =
  /, (?:sellais(?:ena|ina) kuin (?:se on|ne ovat)|sådan(?:t|a)? (?:det|de|detta lagrum|dessa lagrum) lyd(?:er|a))\b/gu;
const inlineAdditionMarker = /, (?:uusi|uudet|ett nytt|en ny|nya) /gu;
const pastActKeyword = /\b(?:laissa|laeissa|muutoksineen|lagarna|lag|ändringar)\b/gu;
const finnishDatedPrefix = /^\d{1,2} päivänä \p{L}+ \d{4} annetun /u;
const swedishDatedSuffix = / av den \d{1,2} \p{L}+ \d{4}$/u;
const swedishPreposition = /^(?:i|till|av) /u;
const statuteNamePattern = /^[\p{L}]+(?:[ -][\p{L}]+)*$/u;

const chapterWords = new Set([
  'luku',
  'luvun',
  'lukuun',
  'luvut',
  'lukujen',
  'luvussa',
  'luvusta',
  'lukua',
  'luvuissa',
  'luvuista',
  'lukuihin',
  'kap',
  'kap.',
  'kapitel',
  'kapitlet',
  'kapitlets',
  'kapitlen',
  'kapitlens',
]);
const listSeparators = new Set(['ja', 'sekä', 'och', 'samt']);
const historicGapWords = new Set([
  ...chapterWords,
  ...listSeparators,
  'tai',
  'eller',
  'osittain',
  'delvis',
  'momentti',
  'momentin',
  'momenttiin',
  'momenttia',
  'momentit',
  'momenttien',
  'mom',
  'mom.',
  'stycke',
  'stycket',
  'st',
  'st.',
  'kohta',
  'kohdan',
  'kohtaan',
  'kohtaa',
  'kohdat',
  'kohtien',
  'punkt',
  'punkten',
  'punkter',
  'alakohta',
  'alakohdan',
  'johdantokappale',
  'johdantokappaleen',
  'otsikko',
  'otsikon',
  'väliotsikko',
  'väliotsikon',
  'rubrik',
  'rubriken',
  'n',
  'ään',
  'ää',
  't',
  'ssä',
  'stä',
]);

function normalizeSpace(text: string): string {
  return text.replace(/\s+/gu, ' ').trim();
}

function textOf(node: Element | undefined): string {
  return normalizeSpace(plain(node));
}

function isAsciiDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isAsciiLower(code: number): boolean {
  return code >= 97 && code <= 122;
}

function isLetterCode(code: number): boolean {
  return (
    (code >= 97 && code <= 122) || (code >= 0xc0 && code <= 0x24f && code !== 0xd7 && code !== 0xf7)
  );
}

function isDashCode(code: number): boolean {
  return code === 45 || code === 0x2013 || code === 0x2014 || code === 0x2015;
}

/** Order canonical chapter identifiers numerically, with letter suffixes between consecutive integers (`2 < 2c < 3`). */
function compareChapter(a: string, b: string): number {
  const aDigits = a.replace(/[a-z]$/u, '');
  const bDigits = b.replace(/[a-z]$/u, '');
  return (
    aDigits.length - bDigits.length ||
    (aDigits < bDigits ? -1 : aDigits > bDigits ? 1 : a < b ? -1 : a > b ? 1 : 0)
  );
}

/** Check whether any proven scope entry covers the target chapter (and optional section). */
export function enactedScopeCovers(
  scope: readonly EnactedScope[],
  target: { chapter: string; section?: string | undefined },
): boolean {
  const chapter = normalizeIdentifier(target.chapter);
  const section = target.section ? normalizeIdentifier(target.section) : undefined;
  return scope.some((entry) => {
    if (entry.through !== undefined) {
      return (
        compareChapter(entry.chapter, chapter) <= 0 && compareChapter(chapter, entry.through) <= 0
      );
    }
    return entry.chapter === chapter && (!entry.section || !section || entry.section === section);
  });
}

function isOperationName(value: string | undefined): value is OperationName {
  return value === 'repeals' || value === 'substitutions' || value === 'insertions';
}

function isElement(node: Node): node is Element {
  return node.nodeType === 1;
}

const citationSticky = / (?:\( ?\d+(?:-\d+)?\/\d{2,4} ?\)|\d+(?:-\d+)?\/\d{2,4})/uy;
const bareCitationSticky = /(?:\( ?\d+(?:-\d+)?\/\d{2,4} ?\)|\d+(?:-\d+)?\/\d{2,4})/uy;
const swedishDateSticky = / av den \d{1,2} \p{L}+ \d{4}/uy;
const listSepSticky = /(?:, | (?:ja|sekä|och|samt) )/uy;

/** Flatten a `<block>` into lowercased single-space text while recording exact `<affectedDocument>` spans. */
function extractBlock(block: Element): { text: string; links: LinkedSpan[] } {
  let text = '';
  let pendingSpace = false;
  const links: LinkedSpan[] = [];

  const append = (raw: string, recordLink?: string | undefined, isLink = false) => {
    if (!raw && !isLink) return;
    const collapsed = raw.replace(/\s+/gu, ' ');
    const lead = collapsed.startsWith(' ');
    const trail = collapsed.endsWith(' ');
    const core = collapsed.trim().toLowerCase();
    if (!core) {
      if (text.length > 0) pendingSpace = true;
      if (isLink) links.push({ href: recordLink, text: '', start: text.length, end: text.length });
      return;
    }
    if ((pendingSpace || lead) && text.length > 0) text += ' ';
    const start = text.length;
    text += core;
    pendingSpace = trail;
    if (isLink) links.push({ href: recordLink, text: core, start, end: text.length });
  };

  const visit = (node: Node) => {
    if (node.nodeType === 3 || node.nodeType === 4) {
      append(node.nodeValue ?? '');
      return;
    }
    if (!isElement(node)) return;
    if (node.localName === 'affectedDocument') {
      append(node.textContent ?? '', attr(node, 'href'), true);
      return;
    }
    for (let child = node.firstChild; child; child = child.nextSibling) visit(child);
  };

  for (let child = block.firstChild; child; child = child.nextSibling) visit(child);
  return { text, links };
}

/** Trim optional trailing Finnish/Swedish clause closures (`seuraavasti:`, `sekä`, `ja`, `som följer:`, etc.) in O(1). */
function stripTrailingClosure(text: string): string {
  let out = text.trimEnd();
  if (out.endsWith(':') || out.endsWith(';') || out.endsWith(',')) {
    out = out.slice(0, -1).trimEnd();
  }
  const tail = out.slice(-24);
  const closure =
    /(?:,? (?:seuraavasti|sekä|ja|som följer|samt|och)|^(?:seuraavasti|sekä|ja|som följer|samt|och))$/u.exec(
      tail,
    );
  if (closure) {
    out = out.slice(0, out.length - closure[0].length).trimEnd();
  }
  if (out.endsWith(',') || out.endsWith(';')) {
    out = out.slice(0, -1).trimEnd();
  }
  return out;
}

/** Validate that a gap inside a historical attribution names only provision parts and connectors in O(N). */
function isHistoricProvisionGap(gap: string): boolean {
  const len = gap.length;
  for (let i = 0; i < len; ) {
    const code = gap.charCodeAt(i);
    if (
      code === 32 ||
      code === 44 ||
      code === 58 ||
      code === 0xa7 ||
      isAsciiDigit(code) ||
      isDashCode(code)
    ) {
      i++;
      continue;
    }
    if (isLetterCode(code)) {
      const start = i;
      i++;
      while (i < len && isLetterCode(gap.charCodeAt(i))) i++;
      if (i < len && gap.charCodeAt(i) === 46) i++;
      const word = gap.slice(start, i);
      if (word.length === 1 && isAsciiLower(code)) continue;
      if (historicGapWords.has(word)) continue;
      return false;
    }
    return false;
  }
  return true;
}

/** Consume one parenthesized or bare `num/year` citation starting at `pos`. */
function matchCitationAt(text: string, pos: number): number {
  citationSticky.lastIndex = pos;
  return citationSticky.exec(text) ? citationSticky.lastIndex : -1;
}

/** Consume optional Swedish date ` av den D month YYYY` starting at `pos`. */
function matchSwedishDateAt(text: string, pos: number): number {
  swedishDateSticky.lastIndex = pos;
  return swedishDateSticky.exec(text) ? swedishDateSticky.lastIndex : pos;
}

/** Consume a list separator (`, `, ` ja `, ` sekä `, ` och `, ` samt `) starting at `pos`. */
function matchListSepAt(text: string, pos: number): number {
  listSepSticky.lastIndex = pos;
  return listSepSticky.exec(text) ? listSepSticky.lastIndex : -1;
}

/** Validate a Finnish or Swedish historical wording attribution in linear time. */
function isHistoricalAttribution(raw: string, allowTrailingClosure: boolean): boolean {
  const intro = historicIntro.exec(raw);
  if (!intro) return false;
  let rest = raw.slice(intro[0].length).trim();
  if (allowTrailingClosure) {
    rest = stripTrailingClosure(rest);
    const tail = rest.slice(-32);
    const addedSub = /, uusi [1-9]\d* momentti$/u.exec(tail);
    if (addedSub) rest = rest.slice(0, rest.length - addedSub[0].length).trimEnd();
    if (rest.endsWith(',')) rest = rest.slice(0, -1).trimEnd();
  }
  if (!rest || operativeVerb.test(rest)) return false;

  pastActKeyword.lastIndex = 0;
  let cursor = 0;
  let matchedAny = false;

  for (let m = pastActKeyword.exec(rest); m; m = pastActKeyword.exec(rest)) {
    const keyword = m[0];
    if (m.index < cursor) continue;
    const windowStart = Math.max(cursor, m.index - 80);
    const before = rest.slice(windowStart, m.index);
    let prefixLen = 0;

    if (keyword === 'laissa') {
      const p = /(?:(?:viimeksi )?mainitussa )?(?:\d{1,2} päivänä \p{L}+ \d{4} annetussa )?$/u.exec(
        before,
      );
      prefixLen = p?.[0].length ?? 0;
    } else if (keyword === 'laeissa') {
      const p = /(?:mainituissa )?$/u.exec(before);
      prefixLen = p?.[0].length ?? 0;
    } else if (keyword === 'muutoksineen') {
      const p = /siihen myöhemmin tehtyine $/u.exec(before);
      if (!p) return false;
      prefixLen = p[0].length;
    } else if (keyword === 'lag' || keyword === 'lagarna') {
      const p = /i (?:nämnda )?$/u.exec(before);
      if (!p) return false;
      prefixLen = p[0].length;
    } else if (keyword === 'ändringar') {
      const p = /med däri senare gjorda $/u.exec(before);
      if (!p) return false;
      prefixLen = p[0].length;
    }

    const spanStart = m.index - prefixLen;
    let gap = rest.slice(cursor, spanStart).trim();
    if (matchedAny) {
      const sep = /^(?:,|ja|sekä|och|samt)(?: |$)/u.exec(gap);
      if (!sep) return false;
      gap = gap.slice(sep[0].length).trim();
    }
    if (!isHistoricProvisionGap(gap)) return false;

    let spanEnd = m.index + keyword.length;
    if (keyword === 'laissa' || keyword === 'lag') {
      if (keyword === 'lag') spanEnd = matchSwedishDateAt(rest, spanEnd);
      const next = matchCitationAt(rest, spanEnd);
      if (next > spanEnd) spanEnd = next;
    } else if (keyword === 'laeissa' || keyword === 'lagarna') {
      const firstCit = matchCitationAt(rest, spanEnd);
      if (firstCit < 0) return false;
      spanEnd = firstCit;
      let count = 1;
      for (;;) {
        const sepEnd = matchListSepAt(rest, spanEnd);
        if (sepEnd < 0) break;
        bareCitationSticky.lastIndex = sepEnd;
        if (!bareCitationSticky.exec(rest)) break;
        spanEnd = bareCitationSticky.lastIndex;
        count++;
      }
      if (count < 2) return false;
    }

    cursor = spanEnd;
    matchedAny = true;
    pastActKeyword.lastIndex = cursor;
  }

  return matchedAny && cursor === rest.length;
}

/** Validate the target-statute prefix preceding an operative `<affectedDocument>` link. */
function matchesTargetStatute(preface: string, href: string | undefined, work: string): boolean {
  if (!preface) return false;
  let name = preface;
  const fiDated = finnishDatedPrefix.exec(name);
  if (fiDated) {
    name = name.slice(fiDated[0].length);
  } else {
    const svPrep = swedishPreposition.exec(name);
    if (svPrep) name = name.slice(svPrep[0].length);
    const svDated = swedishDatedSuffix.exec(name);
    if (svDated) name = name.slice(0, name.length - svDated[0].length);
  }
  name = name.trim();
  if (!name || !statuteNamePattern.test(name) || scopeTerms.test(name)) return false;
  const original = work.replace('/statute-consolidated/', '/statute/');
  // The original Criminal Code work is cited as 39/1889, with its main consolidation at 39-001.
  const originalCriminalCode =
    original === '/akn/fi/act/statute/1889/39-001' &&
    href === '/akn/fi/act/statute/1889/39' &&
    (name === 'rikoslain' ||
      name.endsWith(' rikoslain') ||
      name === 'strafflagen' ||
      name.endsWith(' strafflagen'));
  return href === original || originalCriminalCode;
}

/** Extract the verified operative text of one enacting-clause block, stripping validated historical attributions. */
function parseOperativeBlock(
  block: Element,
  operation: OperationName,
  work: string,
  targetTitle?: string,
): ParsedBlock | undefined {
  const { text, links } = extractBlock(block);
  const verbs = operationVerbs.get(operation);
  const verb = verbs?.find((v) => text.startsWith(`${v} `));
  if (!verb) return undefined;
  const opOffset = verb.length + 1;
  const isFinnish = verb === 'kumotaan' || verb === 'muutetaan' || verb === 'lisätään';

  // Locate and validate inline and trailing historical attributions in one forward pass.
  const strippedSpans: { start: number; end: number }[] = [];
  if (text.indexOf(', sellais', opOffset) !== -1 || text.indexOf(', sådan', opOffset) !== -1) {
    let scanPos = opOffset;
    for (;;) {
      inlineHistoricStart.lastIndex = scanPos;
      const match = inlineHistoricStart.exec(text);
      if (!match) break;
      const qStart = match.index;

      inlineHistoricStart.lastIndex = qStart + match[0].length;
      const nextQual = inlineHistoricStart.exec(text);
      const qualBound = nextQual ? nextQual.index : text.length;

      inlineAdditionMarker.lastIndex = qStart + match[0].length;
      const addition = inlineAdditionMarker.exec(text);
      if (addition && addition.index < qualBound) {
        const candidate = text.slice(qStart + 2, addition.index).trim();
        if (!isHistoricalAttribution(candidate, false)) return undefined;
        strippedSpans.push({ start: qStart, end: addition.index });
        scanPos = addition.index + 2;
      } else {
        const candidate = text.slice(qStart + 2).trim();
        if (!isHistoricalAttribution(candidate, true)) return undefined;
        strippedSpans.push({ start: qStart, end: text.length });
        break;
      }
    }
  }

  // Classify `<affectedDocument>` links against stripped historical spans.
  const operativeLinks: LinkedSpan[] = [];
  for (const link of links) {
    const insideHistoric = strippedSpans.some(
      (span) => link.start >= span.start && link.end <= span.end,
    );
    if (insideHistoric) continue;
    const partialOverlap = strippedSpans.some(
      (span) => link.start < span.end && link.end > span.start,
    );
    if (partialOverlap) return undefined;
    operativeLinks.push(link);
  }

  let refStart = opOffset;
  const firstHistoricStart = strippedSpans[0]?.start ?? text.length;
  if (operativeLinks.length > 1) return undefined;
  const [link] = operativeLinks;
  if (link) {
    if (!link.text || link.end > firstHistoricStart) return undefined;
    let openParen = link.start - 1;
    while (openParen >= opOffset && text[openParen] === ' ') openParen--;
    let closeParen = link.end;
    while (closeParen < firstHistoricStart && text[closeParen] === ' ') closeParen++;
    if (text[openParen] !== '(' || text[closeParen] !== ')') return undefined;
    const preface = text.slice(opOffset, openParen).trim();
    if (!matchesTargetStatute(preface, link.href, work)) return undefined;
    refStart = closeParen + 1;
    if (text[refStart] === ' ') refStart++;
  } else {
    const target = targetTitle
      ? normalizeSpace(targetTitle)
          .toLowerCase()
          .replace(/laki$/u, 'lain')
          .replace(/kaari$/u, 'kaaren')
      : undefined;
    if (target && text.startsWith(`${target} `, opOffset)) {
      refStart = opOffset + target.length + 1;
    }
  }

  // Reassemble the operative text excluding stripped historical spans.
  let operative: string;
  if (!strippedSpans.length) {
    operative = text.slice(refStart).trim();
  } else {
    let assembled = '';
    let pieceStart = refStart;
    for (const span of strippedSpans) {
      if (span.start > pieceStart) assembled += text.slice(pieceStart, span.start);
      pieceStart = span.end;
    }
    if (pieceStart < text.length) assembled += text.slice(pieceStart);
    operative = normalizeSpace(assembled);
  }
  if (!operative) return undefined;

  return { operation, operative, strictCandidate: isFinnish };
}

/** Strict Finnish section/chapter parser preserving exact section-level exclusions (#32). */
function parseStrictReferences(text: string, operation: OperationName): EnactedScope[] | undefined {
  let remaining = stripTrailingClosure(text);
  if (operation === 'insertions') {
    const tail = remaining.slice(-32);
    const addedSub = /,? uusi [1-9]\d* momentti$/u.exec(tail);
    if (addedSub) remaining = remaining.slice(0, remaining.length - addedSub[0].length).trimEnd();
  }
  let chapter: string | undefined;
  const scope: EnactedScope[] = [];
  while (remaining) {
    const match = sectionReference.exec(remaining) ?? chapterReference.exec(remaining);
    if (!match) return undefined;
    if (match[1]) chapter = normalizeIdentifier(match[1]);
    if (!chapter) return undefined;
    scope.push(match[2] ? { chapter, section: normalizeIdentifier(match[2]) } : { chapter });
    remaining = remaining.slice(match[0].length).trimStart();
    if (!remaining) break;
    const conjunction = /^(?:, |(ja|sekä) )/u.exec(remaining);
    if (!conjunction) return undefined;
    remaining = remaining.slice(conjunction[0].length);
    if (!remaining) return undefined;
  }
  return scope.length ? scope : undefined;
}

/**
 * Single-pass O(N) chapter scanner for the conservative chapter-only fallback.
 * Rejects blocks that name another statute, have a chapterless `§` before the first chapter,
 * contain an unnumbered chapter keyword or inverted range, or name no chapter.
 */
function scanChapterScopes(operative: string): EnactedScope[] | undefined {
  const len = operative.length;
  const found: EnactedScope[] = [];
  let seenChapter = false;
  const pending: { start: string; end: string }[] = [];
  let invalidPending = false;
  let state: 'idle' | 'after_id' | 'after_dash' | 'after_sep' = 'idle';

  const resetPending = () => {
    pending.length = 0;
    invalidPending = false;
    state = 'idle';
  };

  for (let i = 0; i < len; ) {
    const code = operative.charCodeAt(i);
    if (code === 32) {
      i++;
      continue;
    }

    if (code === 0xa7) {
      if (!seenChapter) return undefined;
      resetPending();
      i++;
      continue;
    }

    if (code === 44) {
      if (state === 'after_id') state = 'after_sep';
      else resetPending();
      i++;
      continue;
    }

    if (isDashCode(code)) {
      const last = pending.at(-1);
      if (state === 'after_id' && last && last.start === last.end) {
        state = 'after_dash';
      } else {
        resetPending();
      }
      i++;
      continue;
    }

    if (isAsciiDigit(code)) {
      const numStart = i;
      i++;
      while (i < len && isAsciiDigit(operative.charCodeAt(i))) i++;
      if (
        i + 1 < len &&
        operative.charCodeAt(i) === 47 &&
        isAsciiDigit(operative.charCodeAt(i + 1))
      ) {
        return undefined;
      }
      if (code === 48) {
        while (i < len && isLetterCode(operative.charCodeAt(i))) i++;
        resetPending();
        continue;
      }

      const digits = operative.slice(numStart, i);
      let id: string | undefined;
      if (i < len && isLetterCode(operative.charCodeAt(i))) {
        const suffixCode = operative.charCodeAt(i);
        const afterSuffix = i + 1 < len ? operative.charCodeAt(i + 1) : 0;
        if (isAsciiLower(suffixCode) && !isLetterCode(afterSuffix) && !isAsciiDigit(afterSuffix)) {
          id = `${digits}${operative[i]}`;
          i++;
        } else {
          while (
            i < len &&
            (isLetterCode(operative.charCodeAt(i)) || isAsciiDigit(operative.charCodeAt(i)))
          ) {
            i++;
          }
          resetPending();
          continue;
        }
      } else if (
        i + 1 < len &&
        operative.charCodeAt(i) === 32 &&
        isAsciiLower(operative.charCodeAt(i + 1)) &&
        (i + 2 >= len ||
          (!isLetterCode(operative.charCodeAt(i + 2)) &&
            !isAsciiDigit(operative.charCodeAt(i + 2))))
      ) {
        id = `${digits}${operative[i + 1]}`;
        i += 2;
      } else {
        id = digits;
      }

      const last = pending.at(-1);
      if (state === 'after_dash' && last) {
        if (compareChapter(last.start, id) > 0) {
          invalidPending = true;
        } else {
          last.end = id;
        }
        state = 'after_id';
      } else if (state === 'after_sep') {
        pending.push({ start: id, end: id });
        state = 'after_id';
      } else {
        pending.length = 0;
        pending.push({ start: id, end: id });
        invalidPending = false;
        state = 'after_id';
      }
      continue;
    }

    if (isLetterCode(code)) {
      const wordStart = i;
      i++;
      while (i < len && isLetterCode(operative.charCodeAt(i))) i++;
      if (
        i < len &&
        operative.charCodeAt(i) === 46 &&
        i - wordStart === 3 &&
        operative.slice(wordStart, i) === 'kap'
      ) {
        i++;
      }
      const word = operative.slice(wordStart, i);
      if (operativeVerbWords.has(word) || otherStatuteWord.test(word)) return undefined;
      if (chapterWords.has(word)) {
        if (state !== 'after_id' || !pending.length || invalidPending) return undefined;
        seenChapter = true;
        for (const { start, end } of pending) {
          found.push(start === end ? { chapter: start } : { chapter: start, through: end });
        }
        resetPending();
        continue;
      }
      if (listSeparators.has(word)) {
        if (state === 'after_id') state = 'after_sep';
        else resetPending();
        continue;
      }
      resetPending();
      continue;
    }

    resetPending();
    i++;
  }

  return found.length ? found : undefined;
}

function deduplicateScopes(entries: readonly EnactedScope[]): EnactedScope[] {
  const seen = new Set<string>();
  const unique: EnactedScope[] = [];
  for (const entry of entries) {
    const key = `${entry.chapter}\0${entry.through ?? ''}\0${entry.section ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(entry);
  }
  return unique;
}

/** Validate `<body>` containers and return replacement elements inside `statuteProvisionsWrapper`. */
function bodyReplacements(doc: Element): Element[] | undefined {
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
  ) {
    return undefined;
  }
  return children(wrappers[0]);
}

function validateStrictBody(
  replacements: readonly Element[],
  replacementScope: readonly EnactedScope[],
): boolean {
  if (replacementScope.length > 0 && !replacements.length) return false;
  for (const node of replacements) {
    const heading = chapterNumber.exec(textOf(children(node, 'num')[0]))?.[1];
    if (node.localName !== 'chapter' || !heading) return false;
    const chapter = normalizeIdentifier(heading);
    const allowedSections = new Set(
      replacementScope.filter((entry) => entry.chapter === chapter).map((entry) => entry.section),
    );
    if (!allowedSections.size) return false;
    if (allowedSections.has(undefined)) continue;
    const sections = children(node).filter(
      (child) => !['num', 'heading'].includes(child.localName ?? ''),
    );
    if (!sections.length) return false;
    for (const child of sections) {
      const section = sectionNumber.exec(textOf(children(child, 'num')[0]))?.[1];
      if (
        child.localName !== 'section' ||
        !section ||
        !allowedSections.has(normalizeIdentifier(section))
      ) {
        return false;
      }
    }
  }
  return true;
}

function validateChapterBody(
  replacements: readonly Element[],
  replacementScope: readonly EnactedScope[],
): boolean {
  if (replacementScope.length > 0 && !replacements.length) return false;
  for (const node of replacements) {
    const heading = chapterNumber.exec(textOf(children(node, 'num')[0]))?.[1];
    if (node.localName !== 'chapter' || !heading) return false;
    const chapter = normalizeIdentifier(heading);
    if (!enactedScopeCovers(replacementScope, { chapter })) return false;
  }
  return true;
}

/**
 * Return a closed affected scope only when the enacted clause and replacement structure agree.
 * Tries strict section-level parsing first (preserving same-chapter exclusions), then falls back
 * to a conservative chapter-only scope when every operative block and body container qualifies.
 */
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
    (node) => node.localName !== 'p' || !introParagraphs.has(textOf(node)),
  );
  if (!parts.length) return undefined;

  const parsedBlocks: ParsedBlock[] = [];
  for (const part of parts) {
    const [block, originals, extra] = children(part);
    const opName = attr(block, 'name');
    if (
      part.localName !== 'blockContainer' ||
      block?.localName !== 'block' ||
      extra ||
      !isOperationName(opName)
    ) {
      return undefined;
    }
    if (originals) {
      const historic = textOf(originals).toLowerCase();
      if (
        originals.localName !== 'block' ||
        attr(originals, 'name') !== `${opName}-originals` ||
        !isHistoricalAttribution(historic, true)
      ) {
        return undefined;
      }
    }
    const parsed = parseOperativeBlock(block, opName, work, targetTitle);
    if (!parsed) return undefined;
    parsedBlocks.push(parsed);
  }

  const replacements = bodyReplacements(doc);
  if (!replacements) return undefined;

  // Pass 1: strict section-level scope (preserves same-chapter exclusions).
  let strictValid = true;
  const strictScope: EnactedScope[] = [];
  const strictReplacements: EnactedScope[] = [];
  for (const block of parsedBlocks) {
    const known = block.strictCandidate
      ? parseStrictReferences(block.operative, block.operation)
      : undefined;
    if (!known) {
      strictValid = false;
      break;
    }
    strictScope.push(...known);
    if (block.operation !== 'repeals') strictReplacements.push(...known);
  }
  if (strictValid && validateStrictBody(replacements, strictReplacements)) {
    return strictScope;
  }

  // Pass 2: conservative chapter-only fallback.
  const chapterScope: EnactedScope[] = [];
  const chapterReplacements: EnactedScope[] = [];
  for (const block of parsedBlocks) {
    const chapters = scanChapterScopes(block.operative);
    if (!chapters) return undefined;
    chapterScope.push(...chapters);
    if (block.operation !== 'repeals') chapterReplacements.push(...chapters);
  }
  const uniqueReplacements = deduplicateScopes(chapterReplacements);
  if (!validateChapterBody(replacements, uniqueReplacements)) return undefined;
  return deduplicateScopes(chapterScope);
}
