/**
 * @fileoverview Offline reference for supported Finlex identifiers, filters, and coverage.
 * @module mcp-server/tools/definitions/filaw-list-reference
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { credit } from '../../../services/finlex/document-metadata.js';
import {
  decisionCourts,
  decisionSlugs,
  languages,
  proposalArchiveStartYear,
  proposalSlug,
  provisionGrammar,
  statuteAliases,
  statuteCategories,
  statuteShortNames,
  statuteSlugs,
  statuteTypes,
  swedishDecisionPrefixes,
  translationSlug,
} from '../../../services/finlex/vocabulary.js';

const terms = z.array(
  z
    .object({
      slug: z.string().describe('Finlex filter or category slug.'),
      label: z.string().describe('Finnish term.'),
    })
    .describe('One Finlex slug and its Finnish label.'),
);
const markers = z.array(z.string());

/** List the vocabulary and retrieval rules used by the Finlex tools. */
export const listReferenceTool = tool('filaw_list_reference', {
  title: 'List Finlex Reference',
  description:
    'List supported Finlex collections, statute filters, citation and provision formats, version labels, and search and coverage rules. Use this to check abbreviations, court types, or historical coverage before a lookup.',
  annotations: { readOnlyHint: true, openWorldHint: false },
  input: z.object({}),
  output: z.object({
    languages: z.array(z.enum(languages)).describe('Supported source languages.'),
    collections: z
      .array(
        z
          .object({
            selector: z.string().describe('Document or tool collection name.'),
            family: z.enum(['act', 'doc']).describe('Finlex act or document family.'),
            slug: z.string().describe('Finlex collection slug.'),
            court: z.enum(decisionCourts).optional().describe('Court for decision collections.'),
          })
          .describe('One Finlex collection.'),
      )
      .describe('Supported Finlex collections and court/type combinations.'),
    statute_types: terms.describe('Statute type filters, including Finnish aliases.'),
    statute_categories: terms.describe('Finlex slugs for the as_enacted statute category filter.'),
    numbering: z
      .array(
        z
          .object({
            kind: z.string().describe('Document or identifier kind.'),
            example: z.string().describe('Example selector.'),
            rule: z.string().describe('Number format.'),
          })
          .describe('Numbering rules for one identifier kind.'),
      )
      .describe('Document numbers and version labels.'),
    provision_grammar: z
      .object({
        chapter: markers.describe('Chapter markers.'),
        section: markers.describe('Section markers.'),
        subsection: markers.describe('Subsection markers.'),
        item: markers.describe('Item markers.'),
        examples: markers.describe('Valid provision selectors.'),
      })
      .describe('Finnish, Swedish, and compact provision address syntax.'),
    abbreviations: z
      .array(
        z
          .object({
            abbreviation: z.string().describe('Act abbreviation.'),
            aliases: z.array(z.string()).describe('Accepted titles and inflected forms.'),
            number: z.string().describe('Canonical statute number.'),
          })
          .describe('One recognized act abbreviation.'),
      )
      .describe('Server-maintained abbreviations and inflections.'),
    short_names: z
      .array(
        z
          .object({
            name: z.string().describe('Recognized court abbreviation or common statute name.'),
            titles: z
              .array(z.string())
              .describe('Exact Finlex titles searched when resolving this name.'),
          })
          .describe('One recognized short name and the exact Finlex titles it expands to.'),
      )
      .describe(
        'Short names and common names resolved by exact-title lookup across matching acts.',
      ),
    ecli: z
      .array(
        z
          .object({
            court: z.enum(['KKO', 'KHO']).describe('ECLI court code.'),
            pattern: z.string().describe('Accepted ECLI form.'),
            slug: z.string().describe('Finlex precedent collection.'),
          })
          .describe('Numeric Finnish ECLI form for one court.'),
      )
      .describe('Mappings from numeric Finnish ECLIs to precedents.'),
    search: z
      .object({
        keywords: z.string().describe('Keyword matching and recovery.'),
        order: z.string().describe('Search result order.'),
        cursor: z.string().describe('Continuation and availability of totals.'),
      })
      .describe('Search behavior across tools.'),
    coverage: z
      .array(z.string())
      .describe('Coverage limits and interpretation of source versions.'),
    errors: z.array(z.string()).describe('Finlex miss, availability, and request error behavior.'),
    source: z.string().describe('Source and licensing attribution.'),
  }),
  handler() {
    return {
      languages: [...languages],
      collections: [
        ...Object.entries(statuteSlugs).map(([selector, slug]) => ({
          selector,
          slug,
          family: 'act' as const,
        })),
        { selector: 'statute_translation', family: 'act' as const, slug: translationSlug },
        { selector: 'government_proposal', family: 'doc' as const, slug: proposalSlug },
        ...decisionCourts.flatMap((court) =>
          Object.entries(decisionSlugs[court]).map(([selector, slug]) => ({
            selector,
            slug,
            court,
            family: 'doc' as const,
          })),
        ),
      ],
      statute_types: [...statuteTypes],
      statute_categories: Object.values(statuteCategories),
      numbering: [
        {
          kind: 'statute',
          example: '55/2001',
          rule: 'Number/year or dated D.M.YYYY/N (such as 26.1.2001/55). L selects consolidated text, and SK selects the Statute Book text.',
        },
        {
          kind: 'legacy statute',
          example: '39-001/1889',
          rule: 'Retain the suffix when a bare number can select several records.',
        },
        {
          kind: 'government proposal',
          example: 'HE 157/2000 vp',
          rule: 'HE followed by number/year and optional vp.',
        },
        {
          kind: 'Swedish government proposal',
          example: 'RP 158/2025 rd',
          rule: 'RP followed by number/year and optional rd.',
        },
        {
          kind: 'precedent',
          example: 'KKO:2024:12',
          rule: 'Court, year, and number separated by colons or spaces.',
        },
        ...Array.from(swedishDecisionPrefixes, ([prefix, court]) => ({
          kind: 'Swedish precedent',
          example: `${prefix}:2024:${court === 'KKO' ? 12 : 100}`,
          rule: `${prefix} selects the same court as ${court}.`,
        })),
        {
          kind: 'legacy precedent',
          example: 'KKO:1975:I-1',
          rule: 'Retain the published series, for example KKO:1981-II-81 or KHO:1985-A-II-80.',
        },
        {
          kind: 'Labour Court decision',
          example: 'TT 2025:1',
          rule: 'TT followed by year and number.',
        },
        {
          kind: 'Market Court decision',
          example: 'MAO:1/2025',
          rule: 'MAO followed by number/year, keeping any letter prefix, as in MAO:H244/2021. A two-digit year, as in MAO:19/21, means the Market Court year since 1979 that ends in those digits.',
        },
        {
          kind: 'KHO summary archive decision',
          example: 'KHO 1.10.1946/2489',
          rule: 'KHO followed by issue date and archive number, keeping any letter prefix, as in KHO 7.4.2021/H1157. The date form selects summary_archive.',
        },
        {
          kind: 'consolidated expression',
          example: '20240248',
          rule: 'YYYYNNNN identifies the adoption snapshot, here amendment 248/2024. Select it exactly with version or ask for effective text with asof.',
        },
      ],
      provision_grammar: {
        chapter: [...provisionGrammar.chapter],
        section: [...provisionGrammar.section],
        subsection: [...provisionGrammar.subsection],
        item: [...provisionGrammar.item],
        examples: [...provisionGrammar.examples],
      },
      abbreviations: statuteAliases.map(({ abbreviation, aliases, number }) => ({
        abbreviation,
        aliases: [...aliases],
        number,
      })),
      short_names: statuteShortNames.map(({ name, titles }) => ({
        name,
        titles: [...titles],
      })),
      ecli: (['KKO', 'KHO'] as const).map((court) => ({
        court,
        pattern: `ECLI:FI:${court}:YYYY:N`,
        slug: decisionSlugs[court].precedent,
      })),
      search: {
        keywords:
          'Finlex keywords are exact labels; write å, ä, and ö as published in both titles and keywords. Find a label on a related document. Statute and decision searches also try initial capitalization if the lowercase query is empty.',
        order:
          'Default order is number (oldest first by year and number). Set order to recently_changed for newest Finlex record changes first; modified records when Finlex last changed the entry, not when the document was decided or issued. Filter by exact issue date with issued_on (YYYY-MM-DD).',
        cursor:
          'Pass next_cursor back with the same search inputs. A short page ends the list. Finlex supplies no total.',
      },
      coverage: [
        'Each consolidated statute and language has its own first served version. Dated wording depends on available snapshots and commencement evidence.',
        'Consolidated snapshots may contain adopted wording before its effective date. Statute Book expressions carry enacted wording.',
        'Finlex publishes KKO summaries before 1980 and full decision text from 1980.',
        'The KHO decision summary archive starts in 1946.',
        `The government proposal archive starts in ${proposalArchiveStartYear}.`,
        'Foreign-language translations are PDFs when Finlex serves a file component (other entries are title-only records without a PDF download) and can reflect an earlier amendment than the original Finnish or Swedish text.',
        'Search covers document metadata and exact keywords. Finlex provides no full-text search through this API.',
      ],
      errors: [
        'An empty list is a successful search. A missing document expression can return HTTP 404.',
        'A missing supported list route is a service availability error.',
        'A rejected filter can return an XML error even when list results are otherwise JSON.',
      ],
      source: credit,
    };
  },
});
