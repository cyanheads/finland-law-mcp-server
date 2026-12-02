/** Finlex collection slugs and shared citation vocabulary. */

/** Original languages available to the retrieval tools. */
export const languages = ['fin', 'swe'] as const;
export type Language = (typeof languages)[number];

/** Map public statute selectors to Finlex act collection slugs. */
export const statuteSlugs = {
  consolidated: 'statute-consolidated',
  as_enacted: 'statute',
} as const;
export type StatuteCollection = keyof typeof statuteSlugs;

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
} as const;

/** Government proposal and foreign-language translation collection slugs. */
export const proposalSlug = 'government-proposal';
export const translationSlug = 'statute-foreign-language-translation';

/** Finlex statute type filters and Finnish aliases. */
export const statuteTypes = [
  { slug: 'act', label: 'Laki' },
  { slug: 'decree', label: 'Asetus' },
] as const;

/** Known Statute Book categories recorded in Finlex metadata. */
export const statuteCategories = [
  { slug: 'new-statute', label: 'Uusi säädös' },
  { slug: 'amending-statute', label: 'Muutossäädös' },
] as const;

/** Server-maintained act abbreviations and common inflected forms. */
export const statuteAliases = [
  { abbreviation: 'TSL', aliases: ['työsopimuslain'], number: '55/2001' },
  { abbreviation: 'RL', aliases: ['rikoslain'], number: '39-001/1889' },
  { abbreviation: 'OK', aliases: ['oikeudenkäymiskaaren'], number: '4-000/1734' },
  { abbreviation: 'PL', aliases: ['perustuslain', 'suomen perustuslain'], number: '731/1999' },
  { abbreviation: 'HL', aliases: ['hallintolain'], number: '434/2003' },
  { abbreviation: 'OYL', aliases: ['osakeyhtiölain'], number: '624/2006' },
] as const;

const canonicalStatutes = new Map<string, string>();
for (const { abbreviation, aliases, number } of statuteAliases) {
  for (const selector of [number, abbreviation, ...aliases]) {
    canonicalStatutes.set(selector.toLowerCase(), number);
  }
}

/** Find a vetted statute identity using a curated number, abbreviation, or inflected title. */
export function knownStatuteNumber(selector: string): string | undefined {
  return canonicalStatutes.get(selector.trim().toLowerCase());
}

/** Provision markers shared by the parser and reference output. */
export const provisionGrammar = {
  chapter: ['luku', 'luvun', 'kap.'],
  section: ['§'],
  subsection: ['mom.', 'momentti', 'momentin'],
  item: ['kohta', 'kohdan', 'punkt', 'punkten'],
  examples: [
    '21:1',
    '21 luvun 1 §',
    '7 luku 3 § 2 mom. 1 kohta',
    '1 §',
    '3 a §',
    '7 kap. 3 § 2 mom. 1 punkten',
  ],
} as const;
