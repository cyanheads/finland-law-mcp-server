/**
 * @fileoverview Identify proven provision or chapter scope in Finnish Statute Book amendments.
 * @module services/finlex/enacted-chapter-scope
 */

import type { Element, Node } from '@xmldom/xmldom';
import { normalizeIdentifier, provisionIdentifier } from './citation-grammar.js';
import { attr, children, first, isOmission, plain } from './xml.js';

/**
 * One proven affected scope entry from an amending act's enacting clause.
 * - `{ chapter, section }`: exact section within `chapter`.
 * - `{ chapter, section, through }`: inclusive section range within `chapter`.
 * - `{ chapter }`: whole `chapter`.
 * - `{ chapter, through }`: inclusive chapter range in identifier order (so `2c` sits inside `2..4`).
 * - `{ section }`: section number in any chapter (chapterless clause).
 * - `{ section, through }`: inclusive chapterless section range (so `95b` sits inside `95a..95c`).
 * - `{ annex: true }`: annex (`liite` / `bilaga`) mentioned in the clause.
 */
export type EnactedScope = {
  chapter?: string | undefined;
  through?: string | undefined;
  section?: string | undefined;
  annex?: true | undefined;
};

/** Target provision, chapter, or annex checked against a proven enacting-clause scope. */
export type EnactedTarget = {
  chapter?: string | undefined;
  section?: string | undefined;
  annex?: boolean | undefined;
};

type OperationName = 'repeals' | 'substitutions' | 'insertions';
type LinkedSpan = { href: string | undefined; text: string; start: number; end: number };
type ParsedBlock = {
  operation: OperationName;
  operative: string;
  strictCandidate: boolean;
  mentionsAnnex: boolean;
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
  /^(?:sellais(?:ena|ina) kuin (?:se on|ne ovat|niistä on|niistä ovat),? |sådan(?:t|a)? (?:det|den|de|detta lagrum|dessa lagrum) lyd(?:er|a),? |av dem )/u;
const inlineHistoricStart =
  /, (?:sellais(?:ena|ina) kuin (?:se on|ne ovat|niistä on|niistä ovat)|sådan(?:t|a)? (?:det|den|de|detta lagrum|dessa lagrum) lyd(?:er|a)|av dem)\b/gu;
const inlineAdditionMarker = /, (?:uusi|uudet|ett nytt|en ny|nya) /gu;
const pastActKeyword = /\b(?:laissa|laeissa|muutoksineen|lagarna|lag|ändringar)\b/gu;
const finnishDatedPrefix = /^\d{1,2} päivänä \p{L}+ \d{4} annet(?:un|tuun|usta|ussa) /u;
const swedishDatedPhrase = / av den \d{1,2} \p{L}+ \d{4}(?=$| )/u;
const swedishPreposition = /^(?:i|till|av) /u;
const statuteNamePattern = /^[\p{L}]+(?:[ -][\p{L}]+)*$/u;

const wholeChapterWords = new Set(['luku', 'luvut', 'lukua']);
const swedishChapterWords = new Set([
  'kap',
  'kap.',
  'kapitel',
  'kapitlet',
  'kapitlets',
  'kapitlen',
  'kapitlens',
]);
const chapterWords = new Set([
  ...wholeChapterWords,
  'luvun',
  'lukuun',
  'lukujen',
  'luvussa',
  'luvusta',
  'luvuissa',
  'luvuista',
  'lukuihin',
  ...swedishChapterWords,
]);
const listSeparators = new Set(['ja', 'sekä', 'och', 'samt']);
const sectionCaseSuffixes = new Set(['n', 'ään', 'ää', 'ssä', 'stä', 't', 'ien', 'iä', 'iin']);
const subLetterUnits = new Set([
  'alakohta',
  'alakohdan',
  'alakohtaa',
  'alakohtaan',
  'alakohdat',
  'alakohtien',
  'alakohtia',
  'underpunkt',
  'underpunkten',
  'underpunkter',
  'underpunkterna',
]);
const subpartWords = new Set([
  'momentti',
  'momentin',
  'momenttia',
  'momenttiin',
  'momentit',
  'momenttien',
  'momentteja',
  'momentissa',
  'momentista',
  'kohta',
  'kohdan',
  'kohtaa',
  'kohtaan',
  'kohdat',
  'kohtien',
  'kohtia',
  'kohdassa',
  'kohdasta',
  ...subLetterUnits,
  'kappale',
  'kappaleen',
  'kappaletta',
  'kappaleeseen',
  'johdantokappale',
  'johdantokappaleen',
  'johdantokappaletta',
  'johdantokappaleeseen',
  'virke',
  'virkkeen',
  'virkettä',
  'virkkeet',
  'virkkeiden',
  'luetelmakohta',
  'luetelmakohdan',
  'luetelmakohdat',
  'mom',
  'mom.',
  'moment',
  'momentet',
  'stycke',
  'stycket',
  'stycken',
  'styckena',
  'punkt',
  'punkten',
  'punkter',
  'punkterna',
  'mening',
  'meningen',
  'meningar',
  'meningarna',
  'inledande',
  'inledningen',
]);
const newQualifierWords = new Set([
  'uusi',
  'uudet',
  'uutta',
  'uuden',
  'uusia',
  'uudeksi',
  'en',
  'ett',
  'ny',
  'nytt',
  'nya',
]);
const anaphoricStatuteWords = new Set([
  'lakiin',
  'lain',
  'laista',
  'asetukseen',
  'asetuksen',
  'asetuksesta',
  'kaareen',
  'kaaren',
  'kaaresta',
  'säädökseen',
  'säädöksen',
  'lagen',
  'lagens',
  'förordningen',
  'förordningens',
  'balken',
  'balkens',
]);
const swedishItemPreps = new Set(['till', 'i', 'av']);
const provisionModifierWords = new Set([
  'väliaikaisesti',
  'temporärt',
  'tillfälligt',
  'otsikko',
  'otsikon',
  'otsikkoa',
  'otsikkoon',
  'otsikot',
  'otsikoiden',
  'otsikoita',
  'väliotsikko',
  'väliotsikon',
  'väliotsikkoa',
  'väliotsikkoon',
  'väliotsikot',
  'väliotsikoiden',
  'edellä',
  'edelle',
  'oleva',
  'olevan',
  'olevat',
  'sen',
  'niiden',
  'siihen',
  'siitä',
  'tilalle',
  'määräykset',
  'säännökset',
  'suomenkielinen',
  'ruotsinkielinen',
  'sanamuoto',
  'nimike',
  'osittain',
  'rubrik',
  'rubriken',
  'rubriker',
  'rubrikerna',
  'mellanrubrik',
  'mellanrubriken',
  'mellanrubriker',
  'mellanrubrikerna',
  'före',
  'för',
  'den',
  'det',
  'de',
  'dem',
  'stället',
  'som',
  'finns',
  'delvis',
  'finska',
  'svenska',
  'lydelse',
  'lydelsen',
  'bestämmelser',
  'bestämmelserna',
  'myöhemmin',
  'tehtyine',
  'muutoksineen',
  'med',
  'däri',
  'senare',
  'gjorda',
  'ändringar',
]);
const finnishShiftAdjectives = new Set([
  'nykyinen',
  'nykyiset',
  'muutettu',
  'muutetut',
  'entinen',
  'entiset',
]);
const finnishShiftParentUnits = new Set(['momentin', 'kohdan']);
const finnishShiftSourceUnits = new Set([
  'momentti',
  'momentit',
  'kohta',
  'kohdat',
  'alakohta',
  'alakohdat',
]);
const finnishShiftTargetUnits = new Set(['momentiksi', 'kohdaksi', 'alakohdaksi']);
const swedishShiftArticles = new Set(['det', 'de', 'den']);
const swedishShiftAdjectives = new Set(['nuvarande', 'ändrade', 'tidigare']);
const swedishShiftUnits = new Set([
  'mom.',
  'mom',
  'stycket',
  'styckena',
  'punkten',
  'punkterna',
  'underpunkten',
  'underpunkterna',
]);
const historicGapWords = new Set([
  ...chapterWords,
  ...listSeparators,
  'tai',
  'eller',
  'osittain',
  'osaksi',
  'delvis',
  'sådan',
  'sådant',
  'sådana',
  'det',
  'den',
  'de',
  'detta',
  'dessa',
  'lagrum',
  'lyder',
  'lyda',
  'ändrad',
  'ändrade',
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

/** Order canonical chapter or section identifiers numerically, with letter suffixes between consecutive integers (`2 < 2c < 3`). */
function compareIdentifier(a: string, b: string): number {
  if (a === b) return 0;
  const aLen = isAsciiLower(a.charCodeAt(a.length - 1)) ? a.length - 1 : a.length;
  const bLen = isAsciiLower(b.charCodeAt(b.length - 1)) ? b.length - 1 : b.length;
  if (aLen !== bLen) return aLen - bLen;
  for (let i = 0; i < aLen; i++) {
    const diff = a.charCodeAt(i) - b.charCodeAt(i);
    if (diff !== 0) return diff;
  }
  return a < b ? -1 : 1;
}

function inIdentifierRange(start: string, through: string | undefined, value: string): boolean {
  if (through === undefined) return start === value;
  return compareIdentifier(start, value) <= 0 && compareIdentifier(value, through) <= 0;
}

/** Check whether any proven scope entry covers the target chapter, section, or annex. */
export function enactedScopeCovers(scope: readonly EnactedScope[], target: EnactedTarget): boolean {
  if (target.annex) {
    return scope.some((entry) => entry.annex === true);
  }
  const chapter = target.chapter ? normalizeIdentifier(target.chapter) : undefined;
  const section = target.section ? normalizeIdentifier(target.section) : undefined;
  if (!chapter && !section) return true;
  return scope.some((entry) => {
    if (entry.annex) return false;
    if (entry.chapter !== undefined && entry.section === undefined) {
      return chapter === undefined || inIdentifierRange(entry.chapter, entry.through, chapter);
    }
    if (entry.chapter !== undefined && entry.section !== undefined) {
      if (chapter !== undefined && entry.chapter !== chapter) return false;
      return section === undefined || inIdentifierRange(entry.section, entry.through, section);
    }
    if (entry.section !== undefined) {
      return section === undefined || inIdentifierRange(entry.section, entry.through, section);
    }
    return true;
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

/** Consume two or more citations separated by list separators starting at `pos`. */
function matchCitationListAt(text: string, pos: number): number {
  const first = matchCitationAt(text, pos);
  if (first < 0) return -1;
  let cur = first;
  let count = 1;
  for (;;) {
    const sepEnd = matchListSepAt(text, cur);
    if (sepEnd < 0) break;
    bareCitationSticky.lastIndex = sepEnd;
    if (!bareCitationSticky.exec(text)) break;
    cur = bareCitationSticky.lastIndex;
    count++;
  }
  return count >= 2 ? cur : -1;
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
      const p = /i (?:(?:sist)?nämnda )?$/u.exec(before);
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
      const listEnd = matchCitationListAt(rest, spanEnd);
      if (listEnd < 0) return false;
      spanEnd = listEnd;
    }

    cursor = spanEnd;
    matchedAny = true;
    pastActKeyword.lastIndex = cursor;
  }

  return matchedAny && cursor === rest.length;
}

/** Identify Finnish (`liite`, `liitteen`, `liitteitä`, ...) and Swedish (`bilaga`, `bilagor`, ...) annex nouns. */
function isAnnexWord(word: string): boolean {
  return (
    word.endsWith('liite') ||
    word.endsWith('liitettä') ||
    word.includes('liittee') ||
    word.includes('liittei') ||
    word.endsWith('bilaga') ||
    word.endsWith('bilagan') ||
    word.endsWith('bilagas') ||
    word.endsWith('bilagans') ||
    word.endsWith('bilagor') ||
    word.endsWith('bilagorna') ||
    word.endsWith('bilagors') ||
    word.endsWith('bilagornas')
  );
}

/** Identify commencement or transitional provision terms that invalidate closed section-level scope. */
function isCommencementWord(word: string): boolean {
  return (
    word.startsWith('voimaantulo') ||
    word.startsWith('siirtymäsäännö') ||
    word.startsWith('soveltamissäännö') ||
    word.startsWith('ikraftträdandebestämmels') ||
    word.startsWith('övergångsbestämmels')
  );
}

/** Identify renumbering terms that remain after stripping validated intra-section subsection shifts. */
function isRenumberingWord(word: string): boolean {
  return (
    word === 'jolloin' ||
    word === 'siirtyy' ||
    word === 'siirtyvät' ||
    word === 'siirretään' ||
    word.startsWith('uudelleennumeroi') ||
    word.startsWith('numeroi') ||
    word === 'varvid' ||
    word === 'blir' ||
    word.startsWith('omnumrer') ||
    word === 'numreras'
  );
}

/** Single-pass O(N) word scan checking whether lowercased text mentions an annex (`liite`/`bilaga`). */
function textMentionsAnnex(text: string): boolean {
  if (!text.includes('liit') && !text.includes('bilag')) return false;
  const len = text.length;
  for (let i = 0; i < len; ) {
    if (!isLetterCode(text.charCodeAt(i))) {
      i++;
      continue;
    }
    const start = i;
    i++;
    while (i < len && isLetterCode(text.charCodeAt(i))) i++;
    if (isAnnexWord(text.slice(start, i))) return true;
  }
  return false;
}

const forbiddenWordHint =
  /voimaantulo|siirtymäsäännö|soveltamissäännö|ikraftträdandebestämmels|övergångsbestämmels|jolloin|siirty|siirretään|numeroi|varvid|blir|omnumrer|numreras/u;

/** Single-pass O(N) word scan rejecting commencement/transitional terms and unstripped renumbering words. */
function hasForbiddenOperativeWord(text: string): boolean {
  if (!forbiddenWordHint.test(text)) return false;
  const len = text.length;
  for (let i = 0; i < len; ) {
    if (!isLetterCode(text.charCodeAt(i))) {
      i++;
      continue;
    }
    const start = i;
    i++;
    while (i < len && isLetterCode(text.charCodeAt(i))) i++;
    const word = text.slice(start, i);
    if (isCommencementWord(word) || isRenumberingWord(word)) return true;
  }
  return false;
}

function skipSpaces(text: string, pos: number): number {
  let i = pos;
  while (i < text.length && text.charCodeAt(i) === 32) i++;
  return i;
}

function readWordToken(text: string, pos: number): { word: string; end: number } | undefined {
  const len = text.length;
  if (pos >= len || !isLetterCode(text.charCodeAt(pos))) return undefined;
  let end = pos + 1;
  while (end < len && isLetterCode(text.charCodeAt(end))) end++;
  if (
    end < len &&
    text.charCodeAt(end) === 46 &&
    end - pos === 3 &&
    text.slice(pos, end) === 'mom'
  ) {
    end++;
  }
  return { word: text.slice(pos, end), end };
}

/** Consume a positive integer list/range (`3`, `3 ja 4`, `3–5`, `3, 4 ja 5`) for intra-section shifts. */
function readShiftNumberList(text: string, pos: number, swedish: boolean): number {
  const len = text.length;
  let i = skipSpaces(text, pos);
  if (i >= len || !isAsciiDigit(text.charCodeAt(i)) || text.charCodeAt(i) === 48) return -1;
  while (i < len && isAsciiDigit(text.charCodeAt(i))) i++;
  // Reject letter-suffixed or §-attached tokens inside a shift number list.
  if (i < len && isLetterCode(text.charCodeAt(i))) return -1;

  for (;;) {
    const beforeSep = i;
    const afterSpace = skipSpaces(text, i);
    if (afterSpace >= len) return i;
    const ch = text.charCodeAt(afterSpace);
    let nextPos = -1;
    if (isDashCode(ch) || ch === 44) {
      nextPos = skipSpaces(text, afterSpace + 1);
    } else if (isLetterCode(ch)) {
      const tok = readWordToken(text, afterSpace);
      const isConj =
        tok &&
        (swedish
          ? tok.word === 'och' || tok.word === 'samt'
          : tok.word === 'ja' || tok.word === 'sekä');
      if (isConj) nextPos = skipSpaces(text, tok.end);
    }
    if (nextPos < 0 || nextPos >= len) return beforeSep;
    const nextCode = text.charCodeAt(nextPos);
    if (!isAsciiDigit(nextCode) || nextCode === 48) return beforeSep;
    let numEnd = nextPos + 1;
    while (numEnd < len && isAsciiDigit(text.charCodeAt(numEnd))) numEnd++;
    if (numEnd < len && isLetterCode(text.charCodeAt(numEnd))) return beforeSep;
    i = numEnd;
  }
}

/** Parse one Finnish intra-section shift atom (`nykyinen 3 momentti siirtyy 4 momentiksi`). */
function matchFinnishShiftAtom(text: string, pos: number, requireVerb: boolean): number {
  let i = skipSpaces(text, pos);
  const firstWord = readWordToken(text, i);
  if (firstWord && finnishShiftAdjectives.has(firstWord.word)) {
    i = skipSpaces(text, firstWord.end);
  }
  const num1End = readShiftNumberList(text, i, false);
  if (num1End < 0) return -1;
  i = skipSpaces(text, num1End);
  let unit = readWordToken(text, i);
  if (!unit) return -1;
  if (finnishShiftParentUnits.has(unit.word)) {
    const numSubEnd = readShiftNumberList(text, unit.end, false);
    if (numSubEnd < 0) return -1;
    i = skipSpaces(text, numSubEnd);
    unit = readWordToken(text, i);
    if (!unit) return -1;
  }
  if (!finnishShiftSourceUnits.has(unit.word)) return -1;
  i = skipSpaces(text, unit.end);
  const maybeVerb = readWordToken(text, i);
  if (maybeVerb && (maybeVerb.word === 'siirtyy' || maybeVerb.word === 'siirtyvät')) {
    i = skipSpaces(text, maybeVerb.end);
  } else if (requireVerb) {
    return -1;
  }
  const num2End = readShiftNumberList(text, i, false);
  if (num2End < 0) return -1;
  i = skipSpaces(text, num2End);
  const targetUnit = readWordToken(text, i);
  if (!targetUnit || !finnishShiftTargetUnits.has(targetUnit.word)) return -1;
  return targetUnit.end;
}

/** Parse one Swedish intra-section shift atom (`det nuvarande 3 mom. blir 4 mom.`). */
function matchSwedishShiftAtom(text: string, pos: number, requireVerb: boolean): number {
  let i = skipSpaces(text, pos);
  const maybeArt = readWordToken(text, i);
  if (maybeArt && swedishShiftArticles.has(maybeArt.word)) {
    i = skipSpaces(text, maybeArt.end);
  }
  const maybeAdj = readWordToken(text, i);
  if (maybeAdj && swedishShiftAdjectives.has(maybeAdj.word)) {
    i = skipSpaces(text, maybeAdj.end);
  }
  const num1End = readShiftNumberList(text, i, true);
  if (num1End < 0) return -1;
  i = skipSpaces(text, num1End);
  let unit = readWordToken(text, i);
  if (!unit || !swedishShiftUnits.has(unit.word)) return -1;
  i = skipSpaces(text, unit.end);
  // Optional nested subpart (`1 mom. 3 punkten`).
  const nestedNum = readShiftNumberList(text, i, true);
  if (nestedNum > 0) {
    const nestedUnit = readWordToken(text, skipSpaces(text, nestedNum));
    if (nestedUnit && swedishShiftUnits.has(nestedUnit.word)) {
      unit = nestedUnit;
      i = skipSpaces(text, nestedUnit.end);
    }
  }
  const maybeVerb = readWordToken(text, i);
  if (maybeVerb && maybeVerb.word === 'blir') {
    i = skipSpaces(text, maybeVerb.end);
  } else if (requireVerb) {
    return -1;
  }
  const num2End = readShiftNumberList(text, i, true);
  if (num2End < 0) return -1;
  i = skipSpaces(text, num2End);
  const targetUnit = readWordToken(text, i);
  if (!targetUnit || !swedishShiftUnits.has(targetUnit.word)) return -1;
  return targetUnit.end;
}

/**
 * Strip validated intra-section subsection/item shift clauses in O(N), leaving section/chapter
 * renumbering intact so the renumbering guard rejects it.
 */
function stripIntraSectionShifts(text: string): string {
  const hasFi = text.includes(', jolloin ');
  const hasSv = text.includes(', varvid ');
  if (!hasFi && !hasSv) return text;

  let out = '';
  let cursor = 0;
  const len = text.length;

  while (cursor < len) {
    const fiIdx = hasFi ? text.indexOf(', jolloin ', cursor) : -1;
    const svIdx = hasSv ? text.indexOf(', varvid ', cursor) : -1;
    const hit = fiIdx === -1 ? svIdx : svIdx === -1 ? fiIdx : Math.min(fiIdx, svIdx);
    if (hit === -1) {
      out += text.slice(cursor);
      break;
    }
    const isSwedish = hit === svIdx;
    const introLen = isSwedish ? 9 : 10;
    const firstEnd = isSwedish
      ? matchSwedishShiftAtom(text, hit + introLen, true)
      : matchFinnishShiftAtom(text, hit + introLen, true);
    if (firstEnd < 0) {
      out += text.slice(cursor, hit + introLen);
      cursor = hit + introLen;
      continue;
    }

    let end = firstEnd;
    for (;;) {
      let sepPos = end;
      if (text.charCodeAt(sepPos) === 44) {
        sepPos = skipSpaces(text, sepPos + 1);
      } else {
        const afterSpace = skipSpaces(text, sepPos);
        const conj = readWordToken(text, afterSpace);
        const ok =
          conj &&
          (isSwedish
            ? conj.word === 'och' || conj.word === 'samt'
            : conj.word === 'ja' || conj.word === 'sekä');
        if (!ok) break;
        sepPos = skipSpaces(text, conj.end);
      }
      const nextEnd = isSwedish
        ? matchSwedishShiftAtom(text, sepPos, false)
        : matchFinnishShiftAtom(text, sepPos, false);
      if (nextEnd < 0) break;
      end = nextEnd;
    }

    out += text.slice(cursor, hit);
    cursor = end;
  }

  return normalizeSpace(out);
}

/** Check word boundary around `text.slice(start, end)`. */
function isWordBoundary(text: string, start: number, end: number): boolean {
  const before = start > 0 ? text.charCodeAt(start - 1) : 0;
  const after = end < text.length ? text.charCodeAt(end) : 0;
  return !isLetterCode(before) && !isLetterCode(after);
}

/**
 * Locate validated historical repeal-slot attributions inside `insertions` blocks in O(N):
 * - Finnish: `(siitä )?(lailla <cit> )?kumot(un|tujen)` before `... tilalle`
 * - Swedish: `som upphävts( genom lag(en)? <cit>| genom lagarna <citList>)?` after `i stället för `
 */
function findRepealSlotHistoricSpans(
  text: string,
  opOffset: number,
  existingSpans: readonly { start: number; end: number }[],
): { start: number; end: number }[] {
  const extra: { start: number; end: number }[] = [];
  const insideExisting = (start: number, end: number) =>
    existingSpans.some((span) => start < span.end && end > span.start);

  // Finnish: `kumotun` / `kumottujen` followed shortly by `tilalle`.
  for (const keyword of ['kumotun', 'kumottujen'] as const) {
    let pos = opOffset;
    for (;;) {
      const hit = text.indexOf(keyword, pos);
      if (hit === -1) break;
      const hitEnd = hit + keyword.length;
      pos = hitEnd;
      if (!isWordBoundary(text, hit, hitEnd) || insideExisting(hit, hitEnd)) continue;

      const lookahead = text.slice(hitEnd, Math.min(text.length, hitEnd + 80));
      const tilalleIdx = lookahead.indexOf(' tilalle');
      if (tilalleIdx === -1) continue;
      const between = lookahead.slice(0, tilalleIdx);
      if (between.includes(',') || between.includes(';') || between.includes(' sekä ')) continue;

      const minStart = Math.max(opOffset, hit - 96);
      const before = text.slice(minStart, hit);
      let spanStart = hit;
      const laillaIdx = before.lastIndexOf('lailla ');
      const laeillaIdx = before.lastIndexOf('laeilla ');
      const actWordIdx = Math.max(laillaIdx, laeillaIdx);
      if (actWordIdx !== -1) {
        const isPlural = actWordIdx === laeillaIdx;
        const kwStart = minStart + actWordIdx;
        if (isWordBoundary(text, kwStart, kwStart + (isPlural ? 7 : 6))) {
          const citEnd = isPlural
            ? matchCitationListAt(text, kwStart + 7)
            : matchCitationAt(text, kwStart + 6);
          if (citEnd > 0 && skipSpaces(text, citEnd) === hit) {
            spanStart = kwStart;
          }
          if (spanStart === kwStart) {
            const pre = text.slice(Math.max(opOffset, kwStart - 64), kwStart);
            const dated =
              /(?:siitä )?(?:(?:viimeksi )?mainitulla )?(?:\d{1,2} päivänä \p{L}+ \d{4} annetulla )?$/u.exec(
                pre,
              );
            if (dated) spanStart = kwStart - dated[0].length;
          }
        }
      }
      if (!insideExisting(spanStart, hitEnd)) {
        extra.push({ start: spanStart, end: hitEnd });
      }
    }
  }

  // Swedish: `som upphävts(?: genom lag ...)` preceded shortly by `i stället för `.
  let svPos = opOffset;
  for (;;) {
    const hit = text.indexOf('som upphävts', svPos);
    if (hit === -1) break;
    const kwEnd = hit + 'som upphävts'.length;
    svPos = kwEnd;
    if (!isWordBoundary(text, hit, kwEnd) || insideExisting(hit, kwEnd)) continue;

    const lookbehind = text.slice(Math.max(opOffset, hit - 64), hit);
    const insteadIdx = lookbehind.lastIndexOf('i stället för ');
    if (insteadIdx === -1) continue;
    const between = lookbehind.slice(insteadIdx);
    if (between.includes(',') || between.includes(';')) continue;

    let spanEnd = kwEnd;
    if (text.startsWith(' genom lagarna', spanEnd)) {
      const listEnd = matchCitationListAt(text, spanEnd + ' genom lagarna'.length);
      if (listEnd > 0) spanEnd = listEnd;
    } else if (text.startsWith(' genom lagen', spanEnd) || text.startsWith(' genom lag', spanEnd)) {
      const baseLen = text.startsWith(' genom lagen', spanEnd) ? 12 : 10;
      let cur = spanEnd + baseLen;
      cur = matchSwedishDateAt(text, cur);
      const cit = matchCitationAt(text, cur);
      if (cit > cur) cur = cit;
      spanEnd = cur;
    }

    if (!insideExisting(hit, spanEnd)) {
      extra.push({ start: hit, end: spanEnd });
      svPos = spanEnd;
    }
  }

  return extra;
}

/** Validate the target-statute prefix preceding an operative `<affectedDocument>` link. */
function matchesTargetStatute(
  preface: string,
  href: string | undefined,
  work: string,
  amendingActs?: ReadonlySet<string>,
): boolean {
  if (!preface) return false;
  let name = preface;
  const fiDated = finnishDatedPrefix.exec(name);
  if (fiDated) {
    name = name.slice(fiDated[0].length);
  } else {
    const svPrep = swedishPreposition.exec(name);
    if (svPrep) name = name.slice(svPrep[0].length);
    const svDated = swedishDatedPhrase.exec(name);
    if (svDated) {
      name = `${name.slice(0, svDated.index)}${name.slice(svDated.index + svDated[0].length)}`;
    }
  }
  name = normalizeSpace(name);
  if (!name || !statuteNamePattern.test(name) || scopeTerms.test(name)) return false;
  const original = work.replace('/statute-consolidated/', '/statute/');
  // The original Criminal Code work is cited as 39/1889, with its main consolidation at 39-001.
  const originalCriminalCode =
    original === '/akn/fi/act/statute/1889/39-001' &&
    href === '/akn/fi/act/statute/1889/39' &&
    (name === 'rikoslain' ||
      name.endsWith(' rikoslain') ||
      name === 'rikoslakiin' ||
      name.endsWith(' rikoslakiin') ||
      name === 'rikoslaista' ||
      name.endsWith(' rikoslaista') ||
      name === 'strafflagen' ||
      name.endsWith(' strafflagen'));
  return href === original || originalCriminalCode || Boolean(href && amendingActs?.has(href));
}

function targetTitlePrefixes(targetTitle: string): string[] {
  const base = normalizeSpace(targetTitle).toLowerCase();
  if (!base) return [];
  const forms = new Set<string>([base]);
  if (base.endsWith('laki')) {
    const stem = base.slice(0, -4);
    forms.add(`${stem}lain`);
    forms.add(`${stem}lakiin`);
    forms.add(`${stem}laista`);
  } else if (base.endsWith('kaari')) {
    const stem = base.slice(0, -5);
    forms.add(`${stem}kaaren`);
    forms.add(`${stem}kaareen`);
    forms.add(`${stem}kaaresta`);
  } else if (base.endsWith('asetus')) {
    const stem = base.slice(0, -6);
    forms.add(`${stem}asetuksen`);
    forms.add(`${stem}asetukseen`);
    forms.add(`${stem}asetuksesta`);
  } else if (base.endsWith('lag')) {
    forms.add(`${base}en`);
    forms.add(`${base}ens`);
    forms.add(`i ${base}en`);
    forms.add(`till ${base}en`);
    forms.add(`av ${base}en`);
  }
  return [...forms];
}

/** Extract the verified operative text of one enacting-clause block, stripping validated historical attributions. */
function parseOperativeBlock(
  block: Element,
  operation: OperationName,
  work: string,
  targetTitle?: string,
  amendingActs?: ReadonlySet<string>,
): ParsedBlock | undefined {
  const { text, links } = extractBlock(block);
  const verbs = operationVerbs.get(operation);
  const verb = verbs?.find((v) => text.startsWith(`${v} `));
  if (!verb) return undefined;
  const opOffset = verb.length + 1;
  const isFinnish = verb === 'kumotaan' || verb === 'muutetaan' || verb === 'lisätään';
  const mentionsAnnex = textMentionsAnnex(text);

  // Locate and validate inline and trailing historical attributions in one forward pass.
  const strippedSpans: { start: number; end: number }[] = [];
  if (
    text.indexOf(', sellais', opOffset) !== -1 ||
    text.indexOf(', sådan', opOffset) !== -1 ||
    text.indexOf(', av dem', opOffset) !== -1
  ) {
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

  if (operation === 'insertions') {
    const repealSpans = findRepealSlotHistoricSpans(text, opOffset, strippedSpans);
    if (repealSpans.length) {
      strippedSpans.push(...repealSpans);
      strippedSpans.sort((a, b) => a.start - b.start);
      for (let idx = 1; idx < strippedSpans.length; idx++) {
        const prev = strippedSpans[idx - 1];
        const curr = strippedSpans[idx];
        if (prev && curr && curr.start < prev.end) return undefined;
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
    if (!matchesTargetStatute(preface, link.href, work, amendingActs)) return undefined;
    refStart = closeParen + 1;
    if (text[refStart] === ' ') refStart++;
  } else if (targetTitle) {
    const matched = targetTitlePrefixes(targetTitle).find((prefix) =>
      text.startsWith(`${prefix} `, opOffset),
    );
    if (matched) refStart = opOffset + matched.length + 1;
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
  operative = stripIntraSectionShifts(operative);
  if (!operative || hasForbiddenOperativeWord(operative)) return undefined;

  return { operation, operative, strictCandidate: isFinnish, mentionsAnnex };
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
  if (!operative.includes('luku') && !operative.includes('luvu') && !operative.includes('kap')) {
    return undefined;
  }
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
        if (compareIdentifier(last.start, id) > 0) {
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

/**
 * Single-pass O(N) allowlist scanner supporting chapterless section lists/ranges, mixed
 * chaptered and chapterless references, new chapters (`lakiin uusi 12 a luku`), and annex mentions.
 * Rejects any unrecognized word, stray citation, dangling number, or inverted range.
 */
function scanProvisionScopes(rawOperative: string): EnactedScope[] | undefined {
  const operative = stripTrailingClosure(rawOperative);
  if (!operative) return undefined;
  const len = operative.length;
  const found: EnactedScope[] = [];
  const pending: { start: string; end: string }[] = [];
  let invalidPending = false;
  let state: 'idle' | 'after_id' | 'after_dash' | 'after_sep' = 'idle';
  let activeChapter: string | undefined;
  let activeChapterUsed = false;
  let sawNewQualifier = false;
  let atItemStart = true;
  let pendingIsAnnex = false;
  let pendingSubLetters = false;

  const resetPending = () => {
    pending.length = 0;
    invalidPending = false;
    state = 'idle';
  };

  const flushUnusedChapter = () => {
    if (activeChapter !== undefined && !activeChapterUsed) {
      found.push({ chapter: activeChapter });
    }
    activeChapter = undefined;
    activeChapterUsed = false;
  };

  for (let i = 0; i < len; ) {
    const code = operative.charCodeAt(i);
    if (code === 32) {
      i++;
      continue;
    }

    if (code === 44) {
      if (pendingSubLetters) {
        i++;
        continue;
      }
      if (pendingIsAnnex) {
        if (state === 'after_dash') return undefined;
        resetPending();
        pendingIsAnnex = false;
        atItemStart = true;
        sawNewQualifier = false;
        i++;
        continue;
      }
      if (state === 'after_id') {
        state = 'after_sep';
      } else if (state === 'idle') {
        atItemStart = true;
        sawNewQualifier = false;
      } else {
        return undefined;
      }
      i++;
      continue;
    }

    if (code === 59) {
      if (pending.length > 0 && !pendingIsAnnex) return undefined;
      if (pendingSubLetters || state === 'after_dash') return undefined;
      resetPending();
      flushUnusedChapter();
      pendingIsAnnex = false;
      atItemStart = true;
      sawNewQualifier = false;
      i++;
      continue;
    }

    if (isDashCode(code)) {
      const last = pending.at(-1);
      if (state === 'after_id' && last && last.start === last.end) {
        state = 'after_dash';
        i++;
        continue;
      }
      if (pendingSubLetters) {
        i++;
        continue;
      }
      return undefined;
    }

    if (code === 0xa7) {
      if (
        state !== 'after_id' ||
        !pending.length ||
        invalidPending ||
        pendingIsAnnex ||
        pendingSubLetters
      ) {
        return undefined;
      }
      for (const { start, end } of pending) {
        if (activeChapter !== undefined) {
          found.push(
            start === end
              ? { chapter: activeChapter, section: start }
              : { chapter: activeChapter, section: start, through: end },
          );
          activeChapterUsed = true;
        } else {
          found.push(start === end ? { section: start } : { section: start, through: end });
        }
      }
      resetPending();
      sawNewQualifier = false;
      atItemStart = false;
      i++;
      if (i < len && operative.charCodeAt(i) === 58) {
        i++;
        const suffixStart = i;
        while (i < len && isLetterCode(operative.charCodeAt(i))) i++;
        const suffix = operative.slice(suffixStart, i);
        if (!sectionCaseSuffixes.has(suffix)) return undefined;
      }
      continue;
    }

    if (isAsciiDigit(code)) {
      if (pendingSubLetters) return undefined;
      const numStart = i;
      i++;
      while (i < len && isAsciiDigit(operative.charCodeAt(i))) i++;
      // Reject inline act citations (`915/2001`) and decimal annex identifiers (`3.8`).
      if (
        i + 1 < len &&
        (operative.charCodeAt(i) === 47 || operative.charCodeAt(i) === 46) &&
        isAsciiDigit(operative.charCodeAt(i + 1))
      ) {
        return undefined;
      }
      if (code === 48) return undefined;

      const digits = operative.slice(numStart, i);
      let id: string;
      if (i < len && isLetterCode(operative.charCodeAt(i))) {
        const suffixCode = operative.charCodeAt(i);
        const afterSuffix = i + 1 < len ? operative.charCodeAt(i + 1) : 0;
        if (isAsciiLower(suffixCode) && !isLetterCode(afterSuffix) && !isAsciiDigit(afterSuffix)) {
          id = `${digits}${operative[i]}`;
          i++;
        } else {
          return undefined;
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
        if (compareIdentifier(last.start, id) > 0) {
          invalidPending = true;
        } else {
          last.end = id;
        }
        state = 'after_id';
      } else if (state === 'after_sep') {
        pending.push({ start: id, end: id });
        state = 'after_id';
      } else if (state === 'idle') {
        pending.push({ start: id, end: id });
        invalidPending = false;
        state = 'after_id';
      } else {
        return undefined;
      }
      atItemStart = false;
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
        (operative.slice(wordStart, i) === 'kap' || operative.slice(wordStart, i) === 'mom')
      ) {
        i++;
      }
      const word = operative.slice(wordStart, i);
      if (operativeVerbWords.has(word)) return undefined;

      if (chapterWords.has(word)) {
        if (
          state !== 'after_id' ||
          !pending.length ||
          invalidPending ||
          pendingIsAnnex ||
          pendingSubLetters
        ) {
          return undefined;
        }
        flushUnusedChapter();
        const nextNonSpace = skipSpaces(operative, i);
        const nextChar = nextNonSpace < len ? operative.charCodeAt(nextNonSpace) : 0;
        const single = pending.length === 1 && pending[0]?.start === pending[0]?.end;
        const isWholeChapter =
          !single ||
          wholeChapterWords.has(word) ||
          sawNewQualifier ||
          (swedishChapterWords.has(word) && (nextChar === 0 || nextChar === 44 || nextChar === 59));
        if (isWholeChapter) {
          for (const { start, end } of pending) {
            found.push(start === end ? { chapter: start } : { chapter: start, through: end });
          }
          activeChapter = undefined;
          activeChapterUsed = false;
        } else if (pending[0]) {
          activeChapter = pending[0].start;
          activeChapterUsed = false;
        }
        resetPending();
        sawNewQualifier = false;
        atItemStart = false;
        continue;
      }

      if (subpartWords.has(word)) {
        if (invalidPending || pendingIsAnnex || state === 'after_dash' || state === 'after_sep') {
          return undefined;
        }
        if (pendingSubLetters && !subLetterUnits.has(word)) return undefined;
        resetPending();
        pendingSubLetters = false;
        sawNewQualifier = false;
        atItemStart = false;
        continue;
      }

      if (isAnnexWord(word)) {
        if (pending.length > 0 || pendingSubLetters) return undefined;
        flushUnusedChapter();
        pendingIsAnnex = true;
        sawNewQualifier = false;
        atItemStart = false;
        continue;
      }

      if (anaphoricStatuteWords.has(word)) {
        if (pending.length > 0 || pendingSubLetters || !atItemStart) return undefined;
        const nextPos = skipSpaces(operative, i);
        if (nextPos < len && operative.charCodeAt(nextPos) === 40) return undefined;
        flushUnusedChapter();
        pendingIsAnnex = false;
        sawNewQualifier = false;
        atItemStart = false;
        continue;
      }

      if (listSeparators.has(word)) {
        if (pendingSubLetters) continue;
        if (state === 'after_id') {
          state = 'after_sep';
          continue;
        }
        if (state === 'idle') {
          pendingIsAnnex = false;
          atItemStart = true;
          sawNewQualifier = false;
          continue;
        }
        return undefined;
      }

      if (newQualifierWords.has(word)) {
        if (pending.length > 0 || pendingSubLetters) return undefined;
        pendingIsAnnex = false;
        sawNewQualifier = true;
        atItemStart = false;
        continue;
      }

      if (swedishItemPreps.has(word)) {
        if (pending.length > 0 || pendingSubLetters) return undefined;
        pendingIsAnnex = false;
        continue;
      }

      if (provisionModifierWords.has(word)) {
        if (pending.length > 0 || pendingSubLetters) return undefined;
        pendingIsAnnex = false;
        sawNewQualifier = false;
        atItemStart = false;
        continue;
      }

      if (word.length === 1 && isAsciiLower(code) && pending.length === 0 && !pendingIsAnnex) {
        pendingSubLetters = true;
        atItemStart = false;
        continue;
      }

      return undefined;
    }

    return undefined;
  }

  if (pendingSubLetters || state === 'after_dash' || state === 'after_sep') return undefined;
  if (pending.length > 0 && (!pendingIsAnnex || invalidPending)) return undefined;
  flushUnusedChapter();
  return found.length ? found : undefined;
}

function deduplicateScopes(entries: readonly EnactedScope[]): EnactedScope[] {
  const seen = new Set<string>();
  const unique: EnactedScope[] = [];
  for (const entry of entries) {
    const key = `${entry.chapter ?? ''}\0${entry.through ?? ''}\0${entry.section ?? ''}\0${entry.annex ? '1' : ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(entry);
  }
  return unique;
}

function isAttachmentContainer(node: Element): boolean {
  if (node.localName === 'attachments' || node.localName === 'attachment') return true;
  if (node.localName !== 'hcontainer') return false;
  const name = attr(node, 'name');
  return name === 'attachments' || name === 'attachment';
}

/** Check iteratively whether the document contains any attachment/annex container. */
function hasDocumentAttachments(doc: Element): boolean {
  const stack: Element[] = [doc];
  while (stack.length) {
    const current = stack.pop();
    if (!current) continue;
    if (isAttachmentContainer(current)) return true;
    for (let child = current.firstChild; child; child = child.nextSibling) {
      if (isElement(child)) stack.push(child);
    }
  }
  return false;
}

/** Validate `<body>` containers and return replacement elements inside `statuteProvisionsWrapper`. */
function bodyReplacements(doc: Element, allowAttachments: boolean): Element[] | undefined {
  const body = children(first(doc, 'body'));
  const wrappers = body.filter(
    (node) => node.localName === 'hcontainer' && attr(node, 'name') === 'statuteProvisionsWrapper',
  );
  if (
    wrappers.length > 1 ||
    body.some(
      (node) =>
        node !== wrappers[0] &&
        !(allowAttachments && isAttachmentContainer(node)) &&
        (node.localName !== 'hcontainer' || !auxiliaryBodyContainers.has(attr(node, 'name') ?? '')),
    )
  ) {
    return undefined;
  }
  return children(wrappers[0]);
}

function coversWholeChapter(scope: readonly EnactedScope[], chapter: string): boolean {
  return scope.some(
    (entry) =>
      !entry.annex &&
      entry.chapter !== undefined &&
      entry.section === undefined &&
      inIdentifierRange(entry.chapter, entry.through, chapter),
  );
}

function coversChapterlessSection(scope: readonly EnactedScope[], section: string): boolean {
  return scope.some(
    (entry) =>
      !entry.annex &&
      entry.chapter === undefined &&
      entry.section !== undefined &&
      inIdentifierRange(entry.section, entry.through, section),
  );
}

function coversSectionInChapter(
  scope: readonly EnactedScope[],
  chapter: string,
  section: string,
): boolean {
  return scope.some((entry) => {
    if (entry.annex || entry.section === undefined) return false;
    if (entry.chapter !== undefined && entry.chapter !== chapter) return false;
    return inIdentifierRange(entry.section, entry.through, section);
  });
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
    if (!coversWholeChapter(replacementScope, chapter)) return false;
  }
  return true;
}

function validateChapterElement(node: Element, replacementScope: readonly EnactedScope[]): boolean {
  const heading = chapterNumber.exec(textOf(children(node, 'num')[0]))?.[1];
  if (!heading) return false;
  const chapter = normalizeIdentifier(heading);
  if (coversWholeChapter(replacementScope, chapter)) return true;

  let sectionCount = 0;
  for (const child of children(node)) {
    const name = child.localName;
    if (name === 'num' || name === 'heading' || name === 'crossHeading' || isOmission(child)) {
      continue;
    }
    if (name !== 'section') return false;
    const secHeading = sectionNumber.exec(textOf(children(child, 'num')[0]))?.[1];
    if (
      !secHeading ||
      !coversSectionInChapter(replacementScope, chapter, normalizeIdentifier(secHeading))
    ) {
      return false;
    }
    sectionCount++;
  }
  return sectionCount > 0;
}

/**
 * Validate `statuteProvisionsWrapper` holding `<section>`, `<crossHeading>`, `<chapter>`, or `<part>`
 * wrappers against the parsed clause replacement scope.
 */
function validateFlexibleBody(
  replacements: readonly Element[],
  replacementScope: readonly EnactedScope[],
): boolean {
  let substantiveCount = 0;
  for (const node of replacements) {
    const name = node.localName;
    if (name === 'crossHeading' || isOmission(node)) continue;
    if (name === 'section') {
      const secHeading = sectionNumber.exec(textOf(children(node, 'num')[0]))?.[1];
      if (
        !secHeading ||
        !coversChapterlessSection(replacementScope, normalizeIdentifier(secHeading))
      ) {
        return false;
      }
      substantiveCount++;
      continue;
    }
    if (name === 'chapter') {
      if (!validateChapterElement(node, replacementScope)) return false;
      substantiveCount++;
      continue;
    }
    if (name === 'part') {
      let partSubstantive = 0;
      for (const child of children(node)) {
        const childName = child.localName;
        if (
          childName === 'num' ||
          childName === 'heading' ||
          childName === 'crossHeading' ||
          isOmission(child)
        ) {
          continue;
        }
        if (childName === 'section') {
          const secHeading = sectionNumber.exec(textOf(children(child, 'num')[0]))?.[1];
          if (
            !secHeading ||
            !coversChapterlessSection(replacementScope, normalizeIdentifier(secHeading))
          ) {
            return false;
          }
          partSubstantive++;
          continue;
        }
        if (childName === 'chapter') {
          if (!validateChapterElement(child, replacementScope)) return false;
          partSubstantive++;
          continue;
        }
        return false;
      }
      if (partSubstantive === 0) return false;
      substantiveCount += partSubstantive;
      continue;
    }
    return false;
  }
  if (replacementScope.length > 0 && substantiveCount === 0) return false;
  return true;
}

/**
 * Return a closed affected scope only when the enacted clause and replacement structure agree.
 * Tries strict chaptered section-level parsing first (preserving same-chapter exclusions), then
 * falls back to chapter-only scanning for purely chaptered clauses, and finally to the allowlist
 * provision scanner supporting chapterless sections, mixed chapter/section clauses, `<part>` and
 * `<crossHeading>` wrappers, amending-act targets, and annex checks.
 */
export function enactedScope(
  doc: Element,
  work: string,
  targetTitle?: string,
  amendingActs?: ReadonlySet<string>,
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

  let mentionsAnnex = false;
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
      if (textMentionsAnnex(historic)) mentionsAnnex = true;
    }
    const parsed = parseOperativeBlock(block, opName, work, targetTitle, amendingActs);
    if (!parsed) return undefined;
    if (parsed.mentionsAnnex) mentionsAnnex = true;
    parsedBlocks.push(parsed);
  }

  const docHasAttachments = hasDocumentAttachments(doc);
  if (docHasAttachments && !mentionsAnnex) return undefined;

  const replacements = bodyReplacements(doc, mentionsAnnex);
  if (!replacements) return undefined;

  const finalize = (entries: readonly EnactedScope[]): readonly EnactedScope[] =>
    mentionsAnnex ? [...entries, { annex: true }] : entries;

  // Pass 1: strict chaptered section-level scope (preserves same-chapter exclusions).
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
    return finalize(strictScope);
  }

  // Pass 2: conservative chapter-only fallback for purely chaptered clauses.
  let chapterValid = true;
  const chapterScope: EnactedScope[] = [];
  const chapterReplacements: EnactedScope[] = [];
  for (const block of parsedBlocks) {
    const chapters = scanChapterScopes(block.operative);
    if (!chapters) {
      chapterValid = false;
      break;
    }
    chapterScope.push(...chapters);
    if (block.operation !== 'repeals') chapterReplacements.push(...chapters);
  }
  if (chapterValid) {
    const uniqueChapterReplacements = deduplicateScopes(chapterReplacements);
    if (validateChapterBody(replacements, uniqueChapterReplacements)) {
      return finalize(deduplicateScopes(chapterScope));
    }
  }

  // Pass 3: allowlist provision scanner (chapterless sections, ranges, mixed clauses, <part>/<crossHeading>).
  const provisionScope: EnactedScope[] = [];
  const provisionReplacements: EnactedScope[] = [];
  for (const block of parsedBlocks) {
    const entries = scanProvisionScopes(block.operative);
    if (!entries) return undefined;
    provisionScope.push(...entries);
    if (block.operation !== 'repeals') provisionReplacements.push(...entries);
  }
  const uniqueProvisionReplacements = deduplicateScopes(provisionReplacements);
  if (!validateFlexibleBody(replacements, uniqueProvisionReplacements)) return undefined;
  return finalize(deduplicateScopes(provisionScope));
}
