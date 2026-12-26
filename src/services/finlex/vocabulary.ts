/**
 * @fileoverview Finlex collection slugs and shared citation vocabulary.
 * @module services/finlex/vocabulary
 */

import { z } from '@cyanheads/mcp-ts-core';
import { blankAsUndefined } from '../../mcp-server/tools/definitions/input-helpers.js';

/** Original languages available to the retrieval tools. */
export const languages = ['fin', 'swe'] as const;
export type Language = (typeof languages)[number];

/** Request language. A blank or whitespace value, as form clients send for an unset choice, defaults to Finnish. */
export const inputLanguage = blankAsUndefined(z.enum(languages).default('fin')).describe(
  'Finnish fin or Swedish swe.',
);

/** Map public statute selectors to Finlex act collection slugs. */
export const statuteSlugs = {
  consolidated: 'statute-consolidated',
  as_enacted: 'statute',
} as const;
export type StatuteCollection = keyof typeof statuteSlugs;

export const decisionCourts = ['KKO', 'KHO', 'TT', 'MAO'] as const;
export type DecisionCourt = (typeof decisionCourts)[number];
/** Swedish citation prefixes for courts whose collection keys remain Finnish. */
export const swedishDecisionPrefixes: ReadonlyMap<string, DecisionCourt> = new Map([
  ['HD', 'KKO'],
  ['HFD', 'KHO'],
]);
export const decisionTypes = [
  'precedent',
  'other_decision',
  'summary_archive',
  'decision',
] as const;
export type DecisionType = (typeof decisionTypes)[number];

/** Decision types with a served collection for each supported court. */
export const decisionSlugs = {
  KKO: {
    precedent: 'supreme-court-precedent',
    other_decision: 'supreme-court-other-decision',
  },
  KHO: {
    precedent: 'supreme-administrative-court-precedent',
    other_decision: 'supreme-administrative-court-other-decision',
    summary_archive: 'supreme-administrative-court-decision-summary',
  },
  TT: { decision: 'labour-court-decision' },
  MAO: { decision: 'market-court-decision' },
} as const satisfies Record<DecisionCourt, Partial<Record<DecisionType, string>>>;

/** Resolve an omitted collection to the court's primary collection. */
export function decisionType(court: DecisionCourt): DecisionType {
  return court === 'KKO' || court === 'KHO' ? 'precedent' : 'decision';
}

/** Return a route only for a collection published by the selected court. */
export function decisionSlug(court: DecisionCourt, type: DecisionType): string | undefined {
  const collections: Partial<Record<DecisionType, string>> = decisionSlugs[court];
  return collections[type];
}

/** Government proposal and foreign-language translation collection slugs. */
export const proposalSlug = 'government-proposal';
export const translationSlug = 'statute-foreign-language-translation';

/** First year in the Finlex open-data government proposal archive. */
export const proposalArchiveStartYear = 1992;

/** Finlex stopped publishing suffixed statute numbers (e.g. `39-001/1889`) after 1919. */
export const modernStatuteStartYear = 1920;

/** Finlex statute type filters and Finnish aliases. */
export const statuteTypes = [
  { slug: 'act', label: 'Laki' },
  { slug: 'decree', label: 'Asetus' },
  { slug: 'decision', label: 'Päätös' },
  { slug: 'announcement', label: 'Ilmoitus' },
] as const;

/** Known Statute Book categories recorded in Finlex metadata. */
export const statuteCategories = {
  new_statute: { slug: 'new-statute', label: 'Uusi säädös' },
  amending_statute: { slug: 'amending-statute', label: 'Muutossäädös' },
} as const;

/** Server-maintained act abbreviations and common inflected forms. */
export const statuteAliases = [
  { abbreviation: 'TSL', aliases: ['työsopimuslain', 'ArbetsavtalsL'], number: '55/2001' },
  { abbreviation: 'RL', aliases: ['rikoslain', 'SL'], number: '39-001/1889' },
  { abbreviation: 'OK', aliases: ['oikeudenkäymiskaaren', 'RB'], number: '4-000/1734' },
  {
    abbreviation: 'PL',
    aliases: [
      'perustuslain',
      'suomen perustuslain',
      'perustuslaki',
      'suomen perustuslaki',
      'finlands grundlag',
      'grundlagen',
      'grundlagens',
      'GL',
    ],
    number: '731/1999',
  },
  { abbreviation: 'HL', aliases: ['hallintolain'], number: '434/2003' },
  { abbreviation: 'OYL', aliases: ['osakeyhtiölain', 'ABL'], number: '624/2006' },
] as const;

/** Court abbreviations and common names expanded to exact Finlex titles for live title lookup. */
export const statuteShortNames = [
  { name: 'VahL', titles: ['Vahingonkorvauslaki'] },
  { name: 'KSL', titles: ['Kuluttajansuojalaki'] },
  { name: 'PK', titles: ['Perintökaari'] },
  { name: 'AL', titles: ['Avioliittolaki'] },
  { name: 'MK', titles: ['Maakaari'] },
  { name: 'UK', titles: ['Ulosottokaari'] },
  { name: 'KonkL', titles: ['Konkurssilaki'] },
  { name: 'AsOYL', titles: ['Asunto-osakeyhtiölaki'] },
  { name: 'ROL', titles: ['Laki oikeudenkäynnistä rikosasioissa'] },
  { name: 'OikTL', titles: ['Laki varallisuusoikeudellisista oikeustoimista'] },
  { name: 'AHVL', titles: ['Laki asuinhuoneiston vuokrauksesta'] },
  { name: 'ÄB', titles: ['Ärvdabalk'] },
  { name: 'ÄL', titles: ['Äktenskapslag'] },
  { name: 'UB', titles: ['Utsökningsbalk'] },
  { name: 'JB', titles: ['Jordabalk'] },
  {
    name: 'Hankintalaki',
    titles: [
      'Laki julkisista hankinnoista ja käyttöoikeussopimuksista',
      'Laki julkisista hankinnoista',
    ],
  },
  {
    name: 'YT-laki',
    titles: ['Yhteistoimintalaki', 'Laki yhteistoiminnasta yrityksissä'],
  },
  { name: 'Julkisuuslaki', titles: ['Laki viranomaisten toiminnan julkisuudesta'] },
  { name: 'Tasa-arvolaki', titles: ['Laki naisten ja miesten välisestä tasa-arvosta'] },
  { name: 'Lapsenhuoltolaki', titles: ['Laki lapsen huollosta ja tapaamisoikeudesta'] },
  {
    name: 'Tilaajavastuulaki',
    titles: [
      'Laki tilaajan selvitysvelvollisuudesta ja vastuusta ulkopuolista työvoimaa käytettäessä',
    ],
  },
] as const;

const canonicalStatutes = new Map<string, string>();
for (const { abbreviation, aliases, number } of statuteAliases) {
  for (const selector of [number, abbreviation, ...aliases]) {
    canonicalStatutes.set(selector.normalize('NFC').toLowerCase(), number);
  }
}

const shortNameTitles = new Map<string, readonly string[]>();
for (const { name, titles } of statuteShortNames) {
  shortNameTitles.set(name.normalize('NFC').toLowerCase(), titles);
}

const finnishGenitiveEndings = [
  ['lain', 'laki'],
  ['kaaren', 'kaari'],
  ['asetuksen', 'asetus'],
] as const;

/** Find a vetted statute identity using a curated number, abbreviation, or inflected title. */
export function knownStatuteNumber(selector: string): string | undefined {
  return canonicalStatutes.get(
    selector.normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase(),
  );
}

/** Expand a recognized court short name or common name (including Finnish genitives) to exact Finlex titles. */
export function knownShortNameTitles(selector: string): readonly string[] | undefined {
  const normalized = selector.normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase();
  const direct = shortNameTitles.get(normalized);
  if (direct) return direct;
  for (const [genitive, nominative] of finnishGenitiveEndings) {
    if (normalized.length > genitive.length && normalized.endsWith(genitive)) {
      const nominativeHit = shortNameTitles.get(
        `${normalized.slice(0, -genitive.length)}${nominative}`,
      );
      if (nominativeHit) return nominativeHit;
    }
  }
  return undefined;
}

/** Provision markers shared by the parser and reference output. */
export const provisionGrammar = {
  chapter: ['luku', 'luvun', 'kap.'],
  section: ['§'],
  subsection: ['mom.', 'momentti', 'momentin', 'momentit', 'momenttia'],
  item: ['kohta', 'kohdan', 'kohdat', 'kohtaa', 'punkt', 'punkten', 'punkter', 'punkterna'],
  examples: [
    '21:1',
    '21 luvun 1 §',
    '7 luku 3 § 2 mom. 1 kohta',
    '1 §',
    '3 a §',
    '7 kap. 3 § 2 mom. 1 punkten',
  ],
} as const;
