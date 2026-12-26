/**
 * @fileoverview Finlex citation and reference contracts through the HTTP boundary.
 * @module tests/integration/finlex-citation.int.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { validateDefinitions } from '@cyanheads/mcp-ts-core/linter';
import { createFetchMock, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { describe, expect, it, vi } from 'vitest';
import { getDecisionTool } from '@/mcp-server/tools/definitions/filaw-get-decision.tool.js';
import { filawGetProvision } from '@/mcp-server/tools/definitions/filaw-get-provision.tool.js';
import { filawGetStatute } from '@/mcp-server/tools/definitions/filaw-get-statute.tool.js';
import { filawListAmendments } from '@/mcp-server/tools/definitions/filaw-list-amendments.tool.js';
import { listReferenceTool } from '@/mcp-server/tools/definitions/filaw-list-reference.tool.js';
import { lookupCitationTool } from '@/mcp-server/tools/definitions/filaw-lookup-citation.tool.js';
import { blankAsUndefined } from '@/mcp-server/tools/definitions/input-helpers.js';
import {
  address,
  addressInput,
  day,
  identityFields,
  provisionSelector,
  provisionSelectorInput,
  selection,
  version,
} from '@/mcp-server/tools/definitions/statute-schemas.js';
import {
  isTreatyOrEuPrefix,
  parseAddress,
  parseDatedStatuteNumber,
  parseDecisionCitation,
  parseParenthesizedStatute,
  parsePrefixedStatute,
  parseProposalCitation,
  parseProvisionList,
  parseStatuteCitation,
  parseStatuteCitationDetailed,
} from '@/services/finlex/citation-grammar.js';
import { resolveStatute } from '@/services/finlex/identity.js';
import { documentPath } from '@/services/finlex/routes.js';
import { expression as document, page, stubFinlex } from './document-fixtures.js';
import { expectLinearScan } from './scan-timing.js';

const base = 'https://opendata.finlex.fi/finlex/avoindata/v1';
const statuteRoot = '/akn/fi/act/statute-consolidated';
const credit =
  'Lähde: Finlex, oikeusministeriö / Oikeusrekisterikeskus, CC BY 4.0. This server reformats Finlex material.';

function expectTextParity(run: Awaited<ReturnType<typeof runToolContract>>) {
  expect(run.isError, JSON.stringify(run.content)).toBeFalsy();
  expect(run.content).toHaveLength(1);
  const block = run.content[0];
  if (block?.type !== 'text') throw new Error('Expected one JSON text block');
  expect(JSON.parse(block.text)).toEqual(run.structuredContent);
}

function expression(uri: string, title?: string, ecli?: string): Response {
  const kind = uri.split('/')[3];
  return new Response(`<akomaNtoso xmlns="http://docs.oasis-open.org/legaldocml/ns/akn/3.0">
    <${kind} name="main"><meta><identification source="#organization_fi.finlex">
      <FRBRWork>${ecli ? `<FRBRalias name="ecli" value="${ecli}"/>` : ''}</FRBRWork>
      <FRBRExpression><FRBRuri value="${uri}"/></FRBRExpression>
      <FRBRManifestation><FRBRformat value="xml"/></FRBRManifestation>
    </identification></meta>${title ? `<preface><p><docTitle>${title}</docTitle></p></preface>` : ''}</${kind}>
  </akomaNtoso>`);
}

describe('Finlex reference and citation contracts', () => {
  it('preserves the original statute title and normalized single address', () => {
    expect(parseStatuteCitation('Suomen perustuslaki 3 §')).toMatchObject({
      statute: 'Suomen perustuslaki',
      collection: 'consolidated',
    });
    expect(parseAddress('7 kap. 3 a § 2 mom. 1 punkten')).toEqual({
      chapter: '7',
      section: '3a',
      subsection: 2,
      item: 1,
    });
  });

  it('parses complete provision lists and compact suffixes', () => {
    expect(parseStatuteCitation('Suomen perustuslaki 3 §, 20 § och 21 § 1 momentti')).toEqual({
      statute: 'Suomen perustuslaki',
      collection: 'consolidated',
      provisions: [{ section: '3' }, { section: '20' }, { section: '21', subsection: 1 }],
    });
    expect(parseStatuteCitation('TSL 7:3 2 mom. 1 kohta')).toMatchObject({
      provisions: [{ chapter: '7', section: '3', subsection: 2, item: 1 }],
    });
    expect(parseStatuteCitation('PL 3 §, RL 4 §')).toBeUndefined();
    expect(parseStatuteCitation('PL 3 § ja 20 §,')).toBeUndefined();
    expect(parseStatuteCitation('Laki 2024 luvista 3 §')).toMatchObject({
      statute: 'Laki 2024 luvista',
      provisions: [{ section: '3' }],
    });
  });

  it('applies written chapters across complete provision lists', async () => {
    const uri = `${statuteRoot}/1889/39-001/swe@20240100`;
    const latest = `${base}${statuteRoot}/1889/39-001/swe@latest`;
    const http = stubFinlex([
      { match: latest, respond: expression(uri, 'Strafflag') },
      { match: /titleContains=/, respond: Response.json([]) },
    ]);
    try {
      const citations = [
        'RL 21 luku 1 §, 2 §',
        'RL 21 luvun 1 ja 2 §',
        'RL 21 kap. 1 och 2 §',
        'RL 21 kap. 1 § 2 mom. 1 punkten, 2 §, 22 kap. 3 och 4 §',
        'RL 21 luku 1 §, PL 2 §',
        'RL 21 luku 1 ja 22 luku 2 §',
        'RL 21 luku 1 §, 2',
      ];
      const run = await runToolContract(lookupCitationTool, { citations, language: 'swe' });
      expectTextParity(run);
      const { results } = lookupCitationTool.output.parse(run.structuredContent);
      for (const result of results.slice(0, 3)) {
        expect(result).toMatchObject({
          status: 'found',
          provision_input: {
            statute: '39-001/1889',
            language: 'swe',
            provisions: [
              { chapter: '21', section: '1' },
              { chapter: '21', section: '2' },
            ],
          },
        });
      }
      expect(results[3]).toMatchObject({
        status: 'found',
        provision_input: {
          provisions: [
            { chapter: '21', section: '1', subsection: 2, item: 1 },
            { chapter: '21', section: '2' },
            { chapter: '22', section: '3' },
            { chapter: '22', section: '4' },
          ],
        },
      });
      expect(results.slice(4)).toEqual(
        citations.slice(4).map((citation) => ({
          citation,
          status: 'not_found',
          found: false,
          stage: 'parse',
          guidance:
            'Use a written or compact provision address such as 7:3, 7 luku 3 §, 27 § 1 ja 2 momentti, or 7 luku 3 § 2 mom. 1 kohta. Provision ranges are not supported.',
        })),
      );
      expect(http.calls.every(({ request }) => request.url === latest)).toBe(true);
    } finally {
      http.restore();
    }
  });

  it('resolves Constitution titles from the same alias table', async () => {
    const uri = `${statuteRoot}/1999/731/swe@20180817`;
    const http = stubFinlex([
      {
        match: `${base}${statuteRoot}/1999/731/swe@latest`,
        respond: expression(uri, 'Finlands grundlag'),
      },
      { match: /titleContains=/, respond: Response.json([]) },
    ]);
    try {
      const names = [
        'Perustuslaki',
        'Suomen perustuslaki',
        'Finlands grundlag',
        'PL',
        'perustuslain',
        'suomen perustuslain',
      ];
      const citations = names.map((name) => `${name} 6 §`);
      const run = await runToolContract(lookupCitationTool, { citations, language: 'swe' });
      expectTextParity(run);
      expect(lookupCitationTool.output.parse(run.structuredContent).results).toEqual(
        citations.map((citation) => ({
          citation,
          status: 'found',
          type: 'statute',
          number: '731/1999',
          title: 'Finlands grundlag',
          uri,
          page_url: 'https://www.finlex.fi/sv/lagstiftning/1999/731',
          provision_input: {
            statute: '731/1999',
            collection: 'consolidated',
            language: 'swe',
            provisions: [{ section: '6' }],
          },
        })),
      );
      expect(http.calls.some(({ request }) => request.url.includes('titleContains='))).toBe(false);
    } finally {
      http.restore();
    }
  });

  it('routes Swedish citation aliases and malformed selectors to their domains', async () => {
    const expressions = [
      '/akn/fi/doc/supreme-court-precedent/2024/12/swe@',
      '/akn/fi/doc/supreme-administrative-court-precedent/2024/101/swe@',
      '/akn/fi/doc/government-proposal/2025/158/swe@',
    ];
    const http = stubFinlex(
      expressions.map((uri) => ({ match: base + uri, respond: expression(uri) })),
    );
    try {
      const run = await runToolContract(lookupCitationTool, {
        citations: [
          'HD:2024:12',
          'HFD:2024:101',
          'RP 158/2025 rd',
          'HD:garbage',
          'RP 157/0000',
          'HE 157/2000 rd',
        ],
        language: 'swe',
      });
      expectTextParity(run);
      expect(run.structuredContent).toMatchObject({
        results: [
          { status: 'found', number: 'KKO:2024:12', uri: expressions[0] },
          { status: 'found', number: 'KHO:2024:101', uri: expressions[1] },
          { status: 'found', number: 'HE 158/2025', uri: expressions[2] },
          {
            status: 'not_found',
            stage: 'parse',
            guidance: expect.stringContaining('filaw_search_decisions'),
          },
          {
            status: 'not_found',
            stage: 'parse',
            guidance: expect.stringContaining('filaw_search_government_proposals'),
          },
          {
            status: 'not_found',
            stage: 'parse',
            guidance: expect.stringContaining('filaw_search_government_proposals'),
          },
        ],
      });
      expect(http.calls).toHaveLength(3);
    } finally {
      http.restore();
    }
  });

  it('uses a dated repeal reference to distinguish exact-title candidates', async () => {
    const title = 'Kaksiosainen testilaki';
    const older = `${statuteRoot}/1970/777/fin@19990001`;
    const newer = `${statuteRoot}/2001/777/fin@20010001`;
    const body = `<preface><p><docTitle>${title}</docTitle></p></preface>`;
    const metadata = (flag: boolean, date: string, extra = '') =>
      `<proprietary><isInForce value="${flag}"/><inForce><dateEntryIntoForce date="${date}"/></inForce>${extra}</proprietary>`;
    const olderXml = document(older, body, {
      meta: metadata(
        false,
        '1971-01-01',
        '<repealedBy><statuteReference><ref href="/akn/fi/act/statute-consolidated/2001/777">777/2001</ref><inForce><dateEntryIntoForce date="2001-06-01"/></inForce></statuteReference></repealedBy>',
      ),
    });
    const newerXml = document(newer, body, { meta: metadata(true, '2001-06-01') });
    const http = stubFinlex([
      {
        match: `${base + statuteRoot}/list?limit=10&langAndVersion=fin%40latest&sortBy=number&titleContains=Kaksiosainen+testilaki`,
        respond: Response.json([{ akn_uri: older }, { akn_uri: newer }]),
      },
      {
        match: `${base + statuteRoot}?limit=10&langAndVersion=fin%40latest&sortBy=number&titleContains=Kaksiosainen+testilaki`,
        respond: () => page(olderXml, newerXml),
      },
      {
        match: `${base}/akn/fi/act/statute/list?limit=10&langAndVersion=fin%40&sortBy=number&titleContains=Kaksiosainen+testilaki&categoryStatute=new-statute`,
        respond: Response.json([]),
      },
      {
        match: `${base + statuteRoot}/1970/777/fin@latest`,
        respond: () => new Response(olderXml),
      },
      {
        match: `${base + statuteRoot}/2001/777/fin@latest`,
        respond: () => new Response(newerXml),
      },
      {
        match: `${base + statuteRoot}/list?documentNumber=777&startYear=2001&endYear=2001&limit=10`,
        respond: Response.json([{ akn_uri: newer }]),
      },
      {
        match: `${base + statuteRoot}/2001/777/swe@latest`,
        respond: new Response(null, { status: 404 }),
      },
    ]);
    try {
      const result = await runToolContract(lookupCitationTool, { citations: [title] });
      expectTextParity(result);
      expect(result.structuredContent).toMatchObject({
        results: [
          {
            status: 'ambiguous',
            candidates: [
              {
                number: '777/1970',
                is_in_force: false,
                effective_from: '1971-01-01',
                effective_to: '2001-05-31',
              },
              { number: '777/2001', is_in_force: true, effective_from: '2001-06-01' },
            ],
          },
        ],
      });
      const signal = new AbortController().signal;
      for (const [date, year] of [
        ['2001-05-31', '1970'],
        ['2001-06-01', '2001'],
      ] as const) {
        expect(await resolveStatute(title, 'consolidated', 'fin', signal, date)).toMatchObject({
          status: 'found',
          number: `777/${year}`,
        });
      }
      const date = '2001-06-01';
      const provisions = Array.from({ length: 11 }, () => ({ section: '1' }));
      const read = await runToolContract(filawGetProvision, {
        statute: title,
        asof: date,
        provisions,
      });
      expectTextParity(read);
      expect(read.structuredContent).toMatchObject({
        status: 'found',
        statute: '777/2001',
        asof: date,
        deferred: [{ section: '1' }],
        notices: [
          'Selected 777/2001 for 2001-06-01. Other title matches: 777/1970.',
          'Processed the first 10 selectors. Send the deferred selectors in another call.',
        ],
      });
    } finally {
      http.restore();
    }
  });

  it('keeps a title collision ambiguous if an out-of-force candidate lacks a repeal date', async () => {
    const title = 'Päivää vailla';
    const first = `${statuteRoot}/1890/911/fin@19990100`;
    const second = `${statuteRoot}/1990/911/fin@20000100`;
    const body = `<preface><p><docTitle>${title}</docTitle></p></preface>`;
    const firstXml = document(first, body, {
      meta: '<proprietary><isInForce value="false"/><inForce><dateEntryIntoForce date="1890-01-01"/></inForce></proprietary>',
    });
    const secondXml = document(second, body, {
      meta: '<proprietary><isInForce value="true"/><inForce><dateEntryIntoForce date="1990-01-01"/></inForce></proprietary>',
    });
    const http = stubFinlex([
      {
        match: `${base + statuteRoot}/list?limit=10&langAndVersion=fin%40latest&sortBy=number&titleContains=P%C3%A4iv%C3%A4%C3%A4+vailla`,
        respond: Response.json([{ akn_uri: first }, { akn_uri: second }]),
      },
      {
        match: `${base + statuteRoot}?limit=10&langAndVersion=fin%40latest&sortBy=number&titleContains=P%C3%A4iv%C3%A4%C3%A4+vailla`,
        respond: () => page(firstXml, secondXml),
      },
      {
        match: `${base}/akn/fi/act/statute/list?limit=10&langAndVersion=fin%40&sortBy=number&titleContains=P%C3%A4iv%C3%A4%C3%A4+vailla&categoryStatute=new-statute`,
        respond: Response.json([]),
      },
      {
        match: `${base + statuteRoot}/1890/911/fin@latest`,
        respond: () => new Response(firstXml),
      },
      {
        match: `${base + statuteRoot}/1990/911/fin@latest`,
        respond: () => new Response(secondXml),
      },
    ]);
    try {
      const read = await runToolContract(filawGetProvision, {
        statute: title,
        asof: '2020-01-01',
        provisions: ['1 §'],
      });
      expectTextParity(read);
      expect(read.structuredContent).toMatchObject({
        status: 'ambiguous',
        candidates: [
          { number: '911/1890', is_in_force: false },
          { number: '911/1990', is_in_force: true },
        ],
      });
      expect(
        filawGetProvision.output.parse(read.structuredContent).candidates?.[0]?.effective_to,
      ).toBeUndefined();
      expect(http.calls).toHaveLength(5);
    } finally {
      http.restore();
    }
  });
  it.each([
    ['KKO:1930-II-255', 'KKO', 'precedent', '1930', 'II-255', undefined],
    ['KKO:1981-II-81', 'KKO', 'precedent', '1981', 'II-81', undefined],
    ['KKO:1986-II-6', 'KKO', 'precedent', '1986', 'II-6', undefined],
    ['KHO 1960 I 2', 'KHO', 'precedent', '1960', 'I-2', undefined],
    ['KHO:1950-II-367', 'KHO', 'precedent', '1950', 'II-367', undefined],
    ['KHO:1985-A-II-80', 'KHO', 'precedent', '1985', 'A-II-80', undefined],
    ['KHO:1995-A-1', 'KHO', 'precedent', '1995', 'A-1', undefined],
    ['KKO 16/2024', 'KKO', 'other_decision', '2024', '16', undefined],
    ['KHO 1.10.1946/2489', 'KHO', 'summary_archive', '1946', '2489', '1946-10-01'],
    ['TT 2025:1', 'TT', 'decision', '2025', '1', undefined],
    ['MAO:1/2025', 'MAO', 'decision', '2025', '1', undefined],
    ['KHO 7.4.2021/H1157', 'KHO', 'summary_archive', '2021', 'H1157', '2021-04-07'],
    ['MAO:H244/2021', 'MAO', 'decision', '2021', 'H244', undefined],
    ['MAO:H19/2021', 'MAO', 'decision', '2021', 'H19', undefined],
    ['MAO:19/21', 'MAO', 'decision', '2021', '19', undefined],
    ['MAO:8/20', 'MAO', 'decision', '2020', '8', undefined],
    ['MAO:3/00', 'MAO', 'decision', '2000', '3', undefined],
  ])('parses the published decision number %s', (citation, court, type, year, number, date) => {
    expect(parseDecisionCitation(citation)).toEqual({
      court,
      type,
      year,
      number,
      ...(date && { date }),
    });
  });

  // A two-digit Market Court year is read against today's date, so each row sets the virtual clock
  // and restores it, keeping time monotonic for the shared pacer.
  it.each([
    ['2026-12-07T12:00:00Z', 'MAO:12/99', '1999'],
    ['2026-12-07T12:00:00Z', 'MAO:5/26', '2026'],
    ['2026-12-31T21:00:00Z', 'MAO:5/27', undefined],
    ['2027-01-01T12:00:00Z', 'MAO:5/27', '2027'],
    ['2026-12-07T12:00:00Z', 'MAO:1/78', undefined],
    ['2078-06-01T12:00:00Z', 'MAO:1/78', '2078'],
    ['2026-12-07T12:00:00Z', 'MAO:1/79', '1979'],
    ['2079-06-01T12:00:00Z', 'MAO:1/79', undefined],
  ])('on %s reads the two-digit year of %s as %s', (now, citation, year) => {
    const current = Date.now();
    vi.setSystemTime(new Date(now));
    try {
      expect(parseDecisionCitation(citation)?.year).toBe(year);
    } finally {
      vi.setSystemTime(current);
    }
  });

  it.each([
    'MAO:H/2021',
    'MAO:HH244/2021',
    'MAO:244H/2021',
    'MAO:A-1/2021',
    'MAO:H244/0000',
    'MAO:1/202',
    'KHO 7.4.2021/HH1157',
    'KHO 7.4.2021/H',
    'KKO:H16/2024',
    'TT H1/2025',
    'ECLI:FI:KHO:2021:H1157',
  ])('refuses the malformed or unpublished decision number %s', (citation) => {
    expect(parseDecisionCitation(citation)).toBeUndefined();
  });

  it('characterizes valid decision aliases, leap dates, and legacy series in parseDecisionCitation', () => {
    expect(parseDecisionCitation('HD 16/2024')).toMatchObject({
      court: 'KKO',
      type: 'other_decision',
      year: '2024',
      number: '16',
    });
    expect(parseDecisionCitation('HFD:2024:100')).toMatchObject({
      court: 'KHO',
      type: 'precedent',
      year: '2024',
      number: '100',
    });
    expect(parseDecisionCitation('HFD 7.4.2021/H1157')).toMatchObject({
      court: 'KHO',
      type: 'summary_archive',
      year: '2021',
      number: 'H1157',
    });
    expect(parseDecisionCitation('KHO 29.2.2020/H1157')).toMatchObject({
      court: 'KHO',
      type: 'summary_archive',
      year: '2020',
      number: 'H1157',
    });
    expect(parseDecisionCitation('KHO 29.2.2000/1')).toMatchObject({
      court: 'KHO',
      type: 'summary_archive',
      year: '2000',
      number: '1',
    });
    expect(parseDecisionCitation('MAO:19/2021')).toEqual(parseDecisionCitation('MAO:19/21'));
    expect(parseDecisionCitation('KHO 1960 I 2')).toEqual(parseDecisionCitation('KHO:1960-I-2'));
    expect(parseDecisionCitation('KKO 2024:12')).toEqual(parseDecisionCitation('KKO:2024:12'));
  });

  it.each([
    'KHO 31.2.2021/H1157',
    'HFD 31.2.2021/H1157',
    'KHO 29.2.2021/H1157',
    'HFD 29.2.2021/H1157',
    'KHO 31.4.2021/H1157',
    'KHO 29.2.1900/1',
  ])('rejects impossible calendar date %s at parse time', (citation) => {
    expect(parseDecisionCitation(citation)).toBeUndefined();
  });

  it('keeps legacy court numbers and refuses letter numbers on statute and proposal routes', () => {
    for (const path of [
      '/akn/fi/judgment/market-court-decision/2021/19/fin@',
      '/akn/fi/judgment/supreme-administrative-court-precedent/1985/A-II-80/swe@',
      '/akn/fi/judgment/supreme-court-precedent/1975/I-1/fin@',
    ]) {
      expect(documentPath(path)).toBe(path);
    }
    for (const number of ['h244', 'HH244', 'H', '244H', 'H244a', 'H-II244', 'AB-1', 'H 244']) {
      expect(documentPath(`/akn/fi/judgment/market-court-decision/2021/${number}/fin@`)).toBe(
        undefined,
      );
    }
    for (const path of [
      '/akn/fi/act/statute/2021/H244/fin@',
      '/akn/fi/act/statute-consolidated/2021/H244/fin@latest',
      '/akn/fi/doc/government-proposal/2021/H244/fin@',
      '/akn/fi/act/statute/2021/A-1/fin@',
    ]) {
      expect(documentPath(path)).toBeUndefined();
    }
  });

  it('accepts letter-prefixed court numbers exactly as Finlex lists them', () => {
    for (const path of [
      '/akn/fi/judgment/market-court-decision/2021/H19/fin@',
      '/akn/fi/judgment/market-court-decision/2021/H244/fin@',
      '/akn/fi/judgment/supreme-administrative-court-decision-summary/2021/H1157/fin@',
      '/akn/fi/doc/supreme-administrative-court-other-decision/2021/H1696/swe@',
    ]) {
      expect(documentPath(path)).toBe(path);
      expect(documentPath(base + path)).toBe(path);
    }
  });

  it('resolves letter-series and two-digit-year court numbers without altering the number', async () => {
    const selections = [
      ['MAO:H244/2021', 'market-court-decision/2021/H244'],
      ['KHO 7.4.2021/H1157', 'supreme-administrative-court-decision-summary/2021/H1157'],
      ['MAO:19/21', 'market-court-decision/2021/19'],
      ['MAO:8/20', 'market-court-decision/2020/8'],
    ] as const;
    const missing = `${base}/akn/fi/doc/market-court-decision/2021/H999999/fin@`;
    const http = createFetchMock([
      ...selections.map(([citation, route]) => ({
        match: `${base}/akn/fi/doc/${route}/fin@`,
        respond: new Response(
          document(
            `/akn/fi/judgment/${route}/fin@`,
            `<header><docNumber>${citation}</docNumber></header>`,
          ),
        ),
      })),
      { match: missing, respond: new Response(null, { status: 404 }) },
    ]);
    http.install();
    try {
      const run = await runToolContract(lookupCitationTool, {
        citations: [
          ...selections.map(([citation]) => citation),
          'MAO:H999999/2021',
          'MAO:H/2021',
          'MAO:HH244/2021',
        ],
      });
      expectTextParity(run);
      expect(run.structuredContent).toMatchObject({
        results: [
          ...selections.map(([citation, route]) => ({
            citation,
            status: 'found',
            type: 'decision',
            number: citation,
            uri: `/akn/fi/judgment/${route}/fin@`,
          })),
          { citation: 'MAO:H999999/2021', status: 'not_found', stage: 'lookup' },
          { citation: 'MAO:H/2021', status: 'not_found', stage: 'parse' },
          { citation: 'MAO:HH244/2021', status: 'not_found', stage: 'parse' },
        ],
      });
      expect(http.calls.map(({ request }) => request.url).sort()).toEqual(
        [...selections.map(([, route]) => `${base}/akn/fi/doc/${route}/fin@`), missing].sort(),
      );
    } finally {
      http.restore();
    }
  });

  it('routes written archive and newer court citations to the published collection', async () => {
    const selections = [
      ['KHO 1.10.1946/2489', 'supreme-administrative-court-decision-summary/1946/2489'],
      ['TT 2025:1', 'labour-court-decision/2025/1'],
      ['MAO:1/2025', 'market-court-decision/2025/1'],
    ] as const;
    const http = createFetchMock(
      selections.map(([, route]) => ({
        match: `${base}/akn/fi/doc/${route}/fin@`,
        respond: expression(`/akn/fi/judgment/${route}/fin@`),
      })),
    );
    http.install();
    try {
      const citations = selections.map(([citation]) => citation);
      const run = await runToolContract(lookupCitationTool, { citations });
      expectTextParity(run);
      expect(run.structuredContent).toMatchObject({
        results: selections.map(([citation, route]) => ({
          citation,
          status: 'found',
          type: 'decision',
          uri: `/akn/fi/judgment/${route}/fin@`,
        })),
      });
      expect(http.calls).toHaveLength(3);
    } finally {
      http.restore();
    }
  });

  it('publishes usable examples and licensing without opening a network connection', async () => {
    const http = createFetchMock([]);
    http.install();
    try {
      const run = await runToolContract(listReferenceTool, {});
      expect(run.isError).toBeFalsy();
      const data = listReferenceTool.output.parse(run.structuredContent);
      expect(data.languages).toEqual(['fin', 'swe']);
      expect(data.numbering.map(({ example }) => example)).toEqual(
        expect.arrayContaining(['HD:2024:12', 'HFD:2024:100', 'RP 158/2025 rd']),
      );
      const decisionForms = [
        'KHO 1.10.1946/2489',
        'KHO 7.4.2021/H1157',
        'MAO:H244/2021',
        'MAO:19/21',
      ];
      const numberingText = JSON.stringify(data.numbering);
      for (const form of decisionForms) {
        expect(numberingText).toContain(form);
        expect(parseDecisionCitation(form)).toBeDefined();
      }
      expect(data.collections).toContainEqual({
        selector: 'summary_archive',
        family: 'doc',
        slug: 'supreme-administrative-court-decision-summary',
        court: 'KHO',
      });
      expect(data.collections).toContainEqual({
        selector: 'decision',
        family: 'doc',
        slug: 'labour-court-decision',
        court: 'TT',
      });
      expect(data.collections).toContainEqual({
        selector: 'decision',
        family: 'doc',
        slug: 'market-court-decision',
        court: 'MAO',
      });
      expect(data.provision_grammar.examples.map(parseAddress)).toEqual([
        { chapter: '21', section: '1' },
        { chapter: '21', section: '1' },
        { chapter: '7', section: '3', subsection: 2, item: 1 },
        { section: '1' },
        { section: '3a' },
        { chapter: '7', section: '3', subsection: 2, item: 1 },
      ]);
      expect(data.source).toBe(credit);
      expectTextParity(run);
      const text = JSON.stringify(run.content);
      for (const value of [credit, 'summary_archive', ...data.provision_grammar.examples]) {
        expect(text).toContain(value);
      }
      expect(http.calls).toHaveLength(0);
    } finally {
      http.restore();
    }
  });

  it('routes mixed Swedish citations and preserves order, duplicates, and source expression identities', async () => {
    const statute = '/akn/fi/act/statute/2001/55/swe@';
    const judgment = '/akn/fi/judgment/supreme-court-precedent/1975/I-1/swe@';
    const kho = '/akn/fi/judgment/supreme-administrative-court-precedent/2024/100/swe@';
    const proposal = '/akn/fi/doc/government-proposal/2000/157/swe@';
    const citations = [
      'SK 55/2001 7 kap. 3 a § 2 mom. 1 punkten',
      'KKO 1975 I 1',
      'ECLI:FI:KHO:2024:100',
      'HE 157/2000',
      'KKO 1987 I 1',
      'HE 1/2000',
      'KKO 1975 I 1',
    ];
    const http = createFetchMock([
      { match: base + statute, respond: expression(statute, 'Arbetsavtalslag') },
      {
        match: `${base}/akn/fi/doc/supreme-court-precedent/1975/I-1/swe@`,
        respond: expression(judgment),
      },
      {
        match: `${base}/akn/fi/doc/supreme-administrative-court-precedent/2024/100/swe@`,
        respond: expression(kho, undefined, 'ECLI:FI:KHO:2024:100'),
      },
      { match: base + proposal, respond: expression(proposal) },
      {
        match: `${base}/akn/fi/doc/government-proposal/2000/1/swe@`,
        respond: new Response(null, { status: 404 }),
      },
    ]);
    http.install();
    try {
      const run = await runToolContract(lookupCitationTool, { citations, language: 'swe' });
      expect(run.isError).toBeFalsy();
      const data = lookupCitationTool.output.parse(run.structuredContent);
      expect(data.results.map((result) => result.citation)).toEqual(citations);
      expect(data.results[0]).toEqual({
        citation: citations[0],
        status: 'found',
        type: 'statute',
        number: '55/2001',
        uri: statute,
        page_url: 'https://www.finlex.fi/sv/lagstiftning/forfattningssamling/2001/55',
        title: 'Arbetsavtalslag',
        provision_input: {
          statute: '55/2001',
          collection: 'as_enacted',
          language: 'swe',
          provisions: [{ chapter: '7', section: '3a', subsection: 2, item: 1 }],
        },
      });
      expect(data.results[1]).toEqual({
        citation: citations[1],
        status: 'found',
        type: 'decision',
        number: 'KKO:1975:I-1',
        uri: judgment,
        page_url: 'https://www.finlex.fi/sv/rattspraxis/hogsta-domstolen/prejudikat/1975/I-1',
      });
      expect(data.results[2]).toMatchObject({
        status: 'found',
        uri: kho,
        ecli: 'ECLI:FI:KHO:2024:100',
      });
      expect(data.results[3]).toMatchObject({
        status: 'found',
        type: 'government_proposal',
        number: 'HE 157/2000',
        uri: proposal,
      });
      expect(data.results[4]).toMatchObject({ status: 'not_found', stage: 'parse', found: false });
      expect(data.results[5]).toMatchObject({ status: 'not_found', stage: 'lookup', found: false });
      expect(data.results[6]).toEqual(data.results[1]);
      expect(data.source).toBe(credit);
      expectTextParity(run);
      const text = JSON.stringify(run.content);
      for (const value of [
        statute,
        judgment,
        kho,
        proposal,
        'Arbetsavtalslag',
        '3a',
        'filaw_search_decisions',
        'filaw_search_government_proposals',
        credit,
      ]) {
        expect(text).toContain(value);
      }
      expect(http.calls).toHaveLength(5);
    } finally {
      http.restore();
    }
  });

  it.each(['39/1889', 'Rikoslaki'])(
    'returns only confirmed candidates for %s across list pages',
    async (citation) => {
      const first = `${statuteRoot}/1889/39-001/fin@20240100`;
      const second = `${statuteRoot}/1889/39-101/fin@20240200`;
      const unmatched = `${statuteRoot}/1889/39-202/fin@20240200`;
      const filler = Array.from({ length: 9 }, (_, index) => ({
        akn_uri: `${statuteRoot}/1889/${index + 1}/swe@20240100`,
      }));
      const boundary = filler[8]?.akn_uri;
      const filter =
        citation === '39/1889' ? 'startYear=1889&endYear=1889' : 'titleContains=Rikoslaki';
      const list = `${base + statuteRoot}/list`;
      const firstXml = document(first, '<preface><p><docTitle>Rikoslaki</docTitle></p></preface>');
      const secondXml = document(
        second,
        '<preface><p><docTitle>RIKOSLAKI</docTitle></p></preface>',
      );
      const unmatchedXml = document(
        unmatched,
        '<preface><p><docTitle>Rikoslain muutos</docTitle></p></preface>',
      );
      const http = createFetchMock([
        {
          match: `${base + statuteRoot}/1889/39/fin@latest`,
          respond: new Response(null, { status: 404 }),
        },
        {
          match: `${list}?limit=10&langAndVersion=fin%40latest&sortBy=number&${filter}`,
          respond: Response.json([{ akn_uri: first }, ...filler]),
        },
        {
          match: `${base + statuteRoot}?limit=10&langAndVersion=fin%40latest&sortBy=number&${filter}`,
          respond: () => page(firstXml),
        },
        {
          match: `${list}?limit=10&lastSeen=${encodeURIComponent(boundary ?? '')}&langAndVersion=fin%40latest&sortBy=number&${filter}`,
          respond: Response.json([{ akn_uri: second }, { akn_uri: unmatched }]),
        },
        {
          match: `${base + statuteRoot}?limit=10&lastSeen=${encodeURIComponent(boundary ?? '')}&langAndVersion=fin%40latest&sortBy=number&${filter}`,
          respond: () => page(secondXml, unmatchedXml),
        },
        { match: base + first, respond: () => new Response(firstXml) },
        { match: base + second, respond: () => new Response(secondXml) },
        {
          match: `${base + statuteRoot}/1889/39-001/fin@latest`,
          respond: () => new Response(firstXml),
        },
        {
          match: `${base + statuteRoot}/1889/39-101/fin@latest`,
          respond: () => new Response(secondXml),
        },
        {
          match: base + unmatched,
          respond:
            citation === '39/1889'
              ? new Response(null, { status: 404 })
              : () => new Response(unmatchedXml),
        },
      ]);
      http.install();
      try {
        const run = await runToolContract(lookupCitationTool, { citations: [citation] });
        expect(run.isError).toBeFalsy();
        expect(lookupCitationTool.output.parse(run.structuredContent).results).toEqual([
          {
            citation,
            status: 'ambiguous',
            candidates: [
              {
                number: '39-001/1889',
                uri: first,
                page_url: 'https://www.finlex.fi/fi/lainsaadanto/1889/39-001',
                title: 'Rikoslaki',
              },
              {
                number: '39-101/1889',
                uri: second,
                page_url: 'https://www.finlex.fi/fi/lainsaadanto/1889/39-101',
                title: 'RIKOSLAKI',
              },
            ],
            guidance: `${citation === 'Rikoslaki' ? '2 acts share this title. ' : ''}Choose the exact statute number including its suffix from the candidates.`,
          },
        ]);
        const text = JSON.stringify(run.content);
        for (const value of [first, second, '39-001/1889', '39-101/1889', 'including its suffix']) {
          expect(text).toContain(value);
        }
        expect(text).not.toContain(unmatched);
      } finally {
        http.restore();
      }
    },
  );

  it('defers citations past the batch limit and rejects empty batches', async () => {
    const run = await runToolContract(lookupCitationTool, {
      citations: [...Array.from({ length: 25 }, () => 'HE 1-2/2000'), 'HE 1/2000'],
    });
    expectTextParity(run);
    expect(lookupCitationTool.output.parse(run.structuredContent).results).toHaveLength(25);
    expect(run.structuredContent).toMatchObject({ deferred: ['HE 1/2000'] });
    expect(JSON.stringify(run.content)).toContain('filaw_search_government_proposals');
    const empty = await runToolContract(lookupCitationTool, { citations: [] });
    expect(empty.isError).toBe(true);
    expect(empty.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.InvalidParams },
    });
    expect(JSON.stringify(empty.content)).toContain('citations');
  });

  it('rejects impossible KHO/HFD archive dates with zero Finlex requests and emits date-mismatch notices', async () => {
    const h1158Fin =
      '/akn/fi/judgment/supreme-administrative-court-decision-summary/2021/H1158/fin@';
    const h1158Swe =
      '/akn/fi/judgment/supreme-administrative-court-decision-summary/2021/H1158/swe@';
    const num1946 = '/akn/fi/judgment/supreme-administrative-court-decision-summary/1946/2490/fin@';
    const sparse2018 = '/akn/fi/judgment/supreme-administrative-court-decision-summary/2018/3/fin@';
    const leap2020 = `${base}/akn/fi/doc/supreme-administrative-court-decision-summary/2020/H1157/fin@`;
    const leap2000 = `${base}/akn/fi/doc/supreme-administrative-court-decision-summary/2000/1/fin@`;
    const http = stubFinlex([
      {
        match: `${base}/akn/fi/doc/supreme-administrative-court-decision-summary/2021/H1158/fin@`,
        respond: new Response(
          document(h1158Fin, '<header><docNumber>KHO 7.4.2021/H1158</docNumber></header>', {
            work: '<FRBRdate name="dateIssued" date="2021-04-07"/>',
          }),
        ),
      },
      {
        match: `${base}/akn/fi/doc/supreme-administrative-court-decision-summary/2021/H1158/swe@`,
        respond: new Response(
          document(h1158Swe, '<header><docNumber>HFD 7.4.2021/H1158</docNumber></header>', {
            work: '<FRBRdate name="dateIssued" date="2021-04-07"/>',
          }),
        ),
      },
      {
        match: `${base}/akn/fi/doc/supreme-administrative-court-decision-summary/1946/2490/fin@`,
        respond: new Response(
          document(num1946, '<header><docNumber>KHO 1.10.1946/2490</docNumber></header>', {
            work: '<FRBRdate name="dateIssued" date="1946-10-01"/>',
          }),
        ),
      },
      {
        match: `${base}/akn/fi/doc/supreme-administrative-court-decision-summary/2018/3/fin@`,
        respond: new Response(
          document(sparse2018, '', {
            work: '<FRBRdate name="dateIssued" date="2018-01-04"/>',
          }),
        ),
      },
      { match: leap2020, respond: new Response(null, { status: 404 }) },
      { match: leap2000, respond: new Response(null, { status: 404 }) },
    ]);
    try {
      const invalidRun = await runToolContract(lookupCitationTool, {
        citations: [
          'KHO 31.2.2021/H1157',
          'HFD 31.2.2021/H1157',
          'KHO 29.2.2021/H1157',
          'KHO 31.4.2021/H1157',
          'KHO 29.2.1900/1',
        ],
      });
      expectTextParity(invalidRun);
      expect(http.calls).toHaveLength(0);
      expect(lookupCitationTool.output.parse(invalidRun.structuredContent).results).toMatchObject(
        Array.from({ length: 5 }, () => ({ status: 'not_found', found: false, stage: 'parse' })),
      );

      const finRun = await runToolContract(lookupCitationTool, {
        citations: [
          'KHO 1.1.2021/H1158',
          'HFD 1.1.2021/H1158',
          'KHO 07.04.2021/H1158',
          'KHO 7.4.2021/H1158',
          'HFD 7.4.2021/H1158',
          'KHO 2.10.1946/2490',
          'KHO 1.10.1946/2490',
          'KHO 5.1.2018/3',
          'KHO 4.1.2018/3',
          'KHO 29.2.2020/H1157',
          'KHO 29.2.2000/1',
        ],
      });
      expectTextParity(finRun);
      const finResults = lookupCitationTool.output.parse(finRun.structuredContent).results;
      expect(finResults[0]).toMatchObject({
        status: 'found',
        number: 'KHO 7.4.2021/H1158',
        notice: expect.stringContaining('KHO 7.4.2021/H1158'),
      });
      expect(finResults[1]).toMatchObject({
        status: 'found',
        number: 'KHO 7.4.2021/H1158',
        notice: expect.stringContaining('KHO 7.4.2021/H1158'),
      });
      for (const index of [2, 3, 4, 6, 8]) {
        const row = finResults[index];
        expect(row?.status).toBe('found');
        expect(row?.status === 'found' ? row.notice : undefined).toBeUndefined();
      }
      expect(finResults[5]).toMatchObject({
        status: 'found',
        number: 'KHO 1.10.1946/2490',
        notice: expect.stringContaining('KHO 1.10.1946/2490'),
      });
      expect(finResults[7]).toMatchObject({
        status: 'found',
        notice: expect.stringContaining('2018-01-04'),
      });
      expect(finResults[9]).toMatchObject({ status: 'not_found', stage: 'lookup' });
      expect(finResults[10]).toMatchObject({ status: 'not_found', stage: 'lookup' });
      // 3 distinct found docs + 2 leap-year 404 lookups (no duplicate fetches for H1158/2490/3).
      expect(http.calls).toHaveLength(5);

      const sweRun = await runToolContract(lookupCitationTool, {
        citations: ['HFD 1.1.2021/H1158', 'HFD 7.4.2021/H1158', 'KHO 7.4.2021/H1158'],
        language: 'swe',
      });
      expectTextParity(sweRun);
      const sweResults = lookupCitationTool.output.parse(sweRun.structuredContent).results;
      expect(sweResults[0]).toMatchObject({
        status: 'found',
        number: 'HFD 7.4.2021/H1158',
        notice: expect.stringContaining('HFD 7.4.2021/H1158'),
      });
      expect(sweResults[1]?.status === 'found' ? sweResults[1].notice : undefined).toBeUndefined();
      expect(sweResults[2]?.status === 'found' ? sweResults[2].notice : undefined).toBeUndefined();
      expect(http.calls).toHaveLength(6);
    } finally {
      http.restore();
    }
  });

  it('attaches a mismatch notice when published decision docNumber differs from written citation', async () => {
    const kko275 = '/akn/fi/judgment/supreme-court-other-decision/2023/275/fin@';
    const kko24 = '/akn/fi/judgment/supreme-court-other-decision/2026/24/fin@';
    const kko16 = '/akn/fi/judgment/supreme-court-other-decision/2024/16/fin@';
    const kko2024Swe = '/akn/fi/judgment/supreme-court-precedent/2024/812/swe@';
    const kko2024Fin = '/akn/fi/judgment/supreme-court-precedent/2024/12/fin@';
    const kho1960 = '/akn/fi/judgment/supreme-administrative-court-precedent/1960/I-2/fin@';
    const mao2021 = '/akn/fi/judgment/market-court-decision/2021/719/fin@';
    const noDocNum = '/akn/fi/judgment/supreme-court-other-decision/2024/991/fin@';
    const http = stubFinlex([
      {
        match: `${base}/akn/fi/doc/supreme-court-other-decision/2023/275/fin@`,
        respond: new Response(
          document(kko275, '<header><docNumber>KKO 275/2026</docNumber></header>'),
        ),
      },
      {
        match: `${base}/akn/fi/doc/supreme-court-other-decision/2026/24/fin@`,
        respond: new Response(
          document(kko24, '<header><docNumber>KKO 1068 6086/2026</docNumber></header>'),
        ),
      },
      {
        match: `${base}/akn/fi/doc/supreme-court-other-decision/2024/16/fin@`,
        respond: new Response(
          document(kko16, '<header><docNumber>KKO 16/2024</docNumber></header>'),
        ),
      },
      {
        match: `${base}/akn/fi/doc/supreme-court-precedent/2024/12/fin@`,
        respond: new Response(
          document(kko2024Fin, '<header><docNumber>KKO:2024:12</docNumber></header>'),
        ),
      },
      {
        match: `${base}/akn/fi/doc/supreme-court-precedent/2024/812/swe@`,
        respond: new Response(
          document(kko2024Swe, '<header><docNumber>HD:2024:812</docNumber></header>'),
        ),
      },
      {
        match: `${base}/akn/fi/doc/supreme-administrative-court-precedent/1960/I-2/fin@`,
        respond: new Response(
          document(kho1960, '<header><docNumber>KHO:1960-I-2</docNumber></header>'),
        ),
      },
      {
        match: `${base}/akn/fi/doc/market-court-decision/2021/719/fin@`,
        respond: new Response(
          document(mao2021, '<header><docNumber>MAO:719/21</docNumber></header>'),
        ),
      },
      {
        match: `${base}/akn/fi/doc/supreme-court-other-decision/2024/991/fin@`,
        respond: expression(noDocNum),
      },
      {
        match: `${base}/akn/fi/doc/supreme-court-other-decision/2026/275/fin@`,
        respond: new Response(null, { status: 404 }),
      },
    ]);
    try {
      const finRun = await runToolContract(lookupCitationTool, {
        citations: [
          'KKO 275/2023',
          'HD 275/2023',
          'KKO 24/2026',
          'KKO 275/2026',
          'KKO 1068 6086/2026',
          'KKO 16/2024',
          'HD 16/2024',
          'KKO 2024:12',
          'MAO:719/2021',
          'KHO 1960 I 2',
          'KKO 991/2024',
        ],
      });
      expectTextParity(finRun);
      const finResults = lookupCitationTool.output.parse(finRun.structuredContent).results;
      expect(finResults[0]).toMatchObject({
        status: 'found',
        number: 'KKO 275/2026',
        notice: expect.stringContaining('KKO 275/2026'),
      });
      expect(finResults[1]).toMatchObject({
        status: 'found',
        number: 'KKO 275/2026',
        notice: expect.stringContaining('KKO 275/2026'),
      });
      expect(finResults[2]).toMatchObject({
        status: 'found',
        number: 'KKO 1068 6086/2026',
        notice: expect.stringContaining('KKO 1068 6086/2026'),
      });
      expect(finResults[3]).toMatchObject({ status: 'not_found', found: false, stage: 'lookup' });
      expect(finResults[4]).toMatchObject({ status: 'not_found', found: false, stage: 'parse' });
      for (const index of [5, 6, 7, 8, 9, 10]) {
        const row = finResults[index];
        expect(row?.status).toBe('found');
        expect(row?.status === 'found' ? row.notice : undefined).toBeUndefined();
      }

      const sweRun = await runToolContract(lookupCitationTool, {
        citations: ['KKO:2024:812'],
        language: 'swe',
      });
      expectTextParity(sweRun);
      const sweResults = lookupCitationTool.output.parse(sweRun.structuredContent).results;
      expect(sweResults[0]).toMatchObject({ status: 'found', number: 'KKO:2024:812' });
      expect(sweResults[0]?.status === 'found' ? sweResults[0].notice : undefined).toBeUndefined();
    } finally {
      http.restore();
    }
  });
});

describe('decision identifier scan timing', () => {
  const route = '/akn/fi/judgment/market-court-decision/2021/';
  const structured = (number: string) =>
    getDecisionTool.input.safeParse({ decisions: [{ court: 'MAO', year: 2021, number }] });
  it.each<[string, (size: number) => string, (text: string) => unknown]>([
    ['a URI letter number', (n) => `${route}H${'1'.repeat(n)}x/fin@`, documentPath],
    ['URI repeated letters', (n) => `${route}${'H'.repeat(n)}1/fin@`, documentPath],
    ['URI repeated series', (n) => `${route}${'I-'.repeat(n / 2)}1/fin@`, documentPath],
    ['a URI long line', (n) => `${route}H${'§1 x'.repeat(n / 4)}\ny/fin@`, documentPath],
    ['URI line breaks', (n) => `${route}H1${'  \r\n'.repeat(n / 4)}/fin@`, documentPath],
    ['a structured letter number', (n) => `H${'1'.repeat(n)}x`, structured],
    ['structured repeated letters', (n) => `${'H'.repeat(n)}1`, structured],
    ['a Market Court number', (n) => `MAO:H${'1'.repeat(n)}/202`, parseDecisionCitation],
    ['a Market Court year', (n) => `MAO:1/${'2'.repeat(n)}`, parseDecisionCitation],
    ['Market Court repeated letters', (n) => `MAO:${'H'.repeat(n)}1/2021`, parseDecisionCitation],
    ['a KHO archive number', (n) => `KHO 7.4.2021/H${'1'.repeat(n)}x`, parseDecisionCitation],
    [
      'a KHO impossible archive date',
      (n) => `KHO 31.2.2021/H${'1'.repeat(n)}`,
      parseDecisionCitation,
    ],
    [
      'a KHO archive repeated dots',
      (n) => `KHO ${'1.'.repeat(n / 2)}2021/1`,
      parseDecisionCitation,
    ],
    ['a citation long line', (n) => `MAO:H${'§1 x'.repeat(n / 4)}\ny`, parseDecisionCitation],
    ['citation line breaks', (n) => `MAO:1${'  \r\n'.repeat(n / 4)}/21`, parseDecisionCitation],
  ])('scans %s in linear time', (_, make, scan) => expectLinearScan(make, scan), 0);
});

describe('proposal suffix, inflected statute citations, and fast statute misses (#72, #73, #75, #76)', () => {
  it('parses HE with optional vp case-insensitively and rejects mixed or malformed suffixes (#72)', async () => {
    for (const input of ['HE 158/2025', 'HE 158/2025 vp', 'he 158/2025 VP', 'He 158/2025 Vp']) {
      expect(parseProposalCitation(input)).toEqual({ year: '2025', number: '158' });
    }
    for (const input of ['RP 158/2025', 'RP 158/2025 rd', 'rp 158/2025 RD', '158/2025']) {
      expect(parseProposalCitation(input)).toEqual({ year: '2025', number: '158' });
    }
    for (const bad of [
      'HE 158/2025 rd',
      'RP 158/2025 vp',
      '158/2025 vp',
      '158/2025 rd',
      'HE 158/2025 vp.',
      'HE 158/2025vp',
      'HE 158/2025 vp vp',
      'HE 158/0000 vp',
      'HE 1-2/2025 vp',
    ]) {
      expect(parseProposalCitation(bad), bad).toBeUndefined();
    }

    const finUri = '/akn/fi/doc/government-proposal/2025/158/fin@';
    const http = stubFinlex([
      {
        match: base + finUri,
        respond: expression(
          finUri,
          'Hallituksen esitys eduskunnalle työntekijän henkilöön liittyvää irtisanomisperustetta koskevan lainsäädännön muuttamiseksi',
        ),
      },
    ]);
    try {
      const run = await runToolContract(lookupCitationTool, {
        citations: [
          'HE 158/2025 vp',
          'he 158/2025 VP',
          'RP 158/2025 rd',
          'HE 158/2025 rd',
          'RP 158/2025 vp',
          '158/2025 vp',
          'HE 158/2025 vp.',
        ],
        language: 'fin',
      });
      expectTextParity(run);
      const { results } = lookupCitationTool.output.parse(run.structuredContent);
      expect(results.slice(0, 3)).toMatchObject([
        {
          status: 'found',
          type: 'government_proposal',
          number: 'HE 158/2025',
          uri: finUri,
        },
        {
          status: 'found',
          type: 'government_proposal',
          number: 'HE 158/2025',
          uri: finUri,
        },
        {
          status: 'found',
          type: 'government_proposal',
          number: 'HE 158/2025',
          uri: finUri,
        },
      ]);
      expect(results.slice(3)).toMatchObject([
        { status: 'not_found', found: false, stage: 'parse' },
        { status: 'not_found', found: false, stage: 'parse' },
        { status: 'not_found', found: false, stage: 'parse' },
        { status: 'not_found', found: false, stage: 'parse' },
      ]);
      expect(http.calls).toHaveLength(1);
    } finally {
      http.restore();
    }
  });

  it('parses §:n genitive addresses, compact § addresses, and parenthesized statute numbers (#73)', () => {
    expect(parseAddress('7 luvun 2 §:n 1 momentti')).toEqual({
      chapter: '7',
      section: '2',
      subsection: 1,
    });
    expect(parseAddress('7 luvun 2 §:n 2 momentin 1 kohta')).toEqual({
      chapter: '7',
      section: '2',
      subsection: 2,
      item: 1,
    });
    expect(parseAddress('2 a §:n 1 kohta')).toEqual({ section: '2a', item: 1 });
    expect(parseAddress('7:2 §')).toEqual({ chapter: '7', section: '2' });
    expect(parseAddress('7:2a §')).toEqual({ chapter: '7', section: '2a' });
    expect(parseAddress('7:2 § 1 momentti')).toEqual({
      chapter: '7',
      section: '2',
      subsection: 1,
    });
    expect(parseAddress('7:2 §:n 1 momentti')).toEqual({
      chapter: '7',
      section: '2',
      subsection: 1,
    });
    expect(parseAddress('7:2 §:n 2 momentin 1 kohta')).toEqual({
      chapter: '7',
      section: '2',
      subsection: 2,
      item: 1,
    });
    expect(parseAddress('7:2 §:n 1 kohta')).toEqual({ chapter: '7', section: '2', item: 1 });
    // Bare genitive without subsection or item is rejected.
    for (const bad of ['2 §:n', '7 luvun 2 §:n', '7:2 §:n', '7:2:n 1 momentti']) {
      expect(parseAddress(bad), bad).toBeUndefined();
    }

    expect(parseStatuteCitation('työsopimuslaki (55/2001)')).toEqual({
      statute: 'työsopimuslaki (55/2001)',
      collection: 'consolidated',
    });
    expect(parseStatuteCitation('työsopimuslain (55/2001) 7 luvun 2 §')).toEqual({
      statute: 'työsopimuslain (55/2001)',
      collection: 'consolidated',
      provisions: [{ chapter: '7', section: '2' }],
    });
    expect(parseStatuteCitation('TSL 7 luvun 2 §:n 2 momentin 1 kohta')).toEqual({
      statute: 'TSL',
      collection: 'consolidated',
      provisions: [{ chapter: '7', section: '2', subsection: 2, item: 1 }],
    });
    expect(parseStatuteCitation('TSL 7:2 §')).toEqual({
      statute: 'TSL',
      collection: 'consolidated',
      provisions: [{ chapter: '7', section: '2' }],
    });
    expect(parseStatuteCitation('SK työsopimuslain (55/2001) 7:2 §:n 1 momentti')).toEqual({
      statute: 'työsopimuslain (55/2001)',
      collection: 'as_enacted',
      provisions: [{ chapter: '7', section: '2', subsection: 1 }],
    });
    expect(parseStatuteCitation('rikoslain (39-001/1889) 21:1 §')).toEqual({
      statute: 'rikoslain (39-001/1889)',
      collection: 'consolidated',
      provisions: [{ chapter: '21', section: '1' }],
    });
    for (const bad of [
      '(55/2001)',
      '   (55/2001)',
      '((55/2001)',
      '() (55/2001)',
      '55/2001 (55/2001)',
      'työsopimuslaki (55/0000)',
      '(55/2001) 7 luvun 2 §',
      'TSL 7:2 §:n',
      'TSL 7 luvun 2 §:n',
    ]) {
      expect(parseStatuteCitation(bad), bad).toBeUndefined();
    }
  });

  it('resolves inflected citations, parenthesized numbers, and provision/amendment reads (#73)', async () => {
    const uri = `${statuteRoot}/2001/55/fin@20250100`;
    const body = `<preface><p><docTitle>Työsopimuslaki</docTitle></p></preface>
      <body><chapter eId="chp_7"><num>7 luku</num><section eId="chp_7__sec_2"><num>2 §</num>
        <subsection eId="chp_7__sec_2__subsec_1"><content><p>Ensimmäinen momentti.</p></content></subsection>
      </section></chapter></body>`;
    const meta = `<proprietary xmlns:finlex="http://data.finlex.fi/schema/finlex">
      <finlex:isInForce value="true"/>
      <finlex:inForce><finlex:dateEntryIntoForce date="2001-06-01"/></finlex:inForce>
      <finlex:amendedBy><finlex:statuteReference>
        <finlex:ref href="/akn/fi/act/statute/2025/100">100/2025</finlex:ref>
        <finlex:inForce><finlex:dateEntryIntoForce date="2025-01-01"/></finlex:inForce>
        <finlex:noteEditorial>muutt. 7 luvun 2 §</finlex:noteEditorial>
      </finlex:statuteReference></finlex:amendedBy>
    </proprietary>`;
    const http = stubFinlex([
      {
        match: `${base + statuteRoot}/2001/55/fin@latest`,
        respond: () => new Response(document(uri, body, { meta })),
      },
      {
        match: `${base + statuteRoot}/2001/55/swe@latest`,
        respond: new Response(null, { status: 404 }),
      },
      {
        match: `${base + statuteRoot}/list?documentNumber=55&startYear=2001&endYear=2001&limit=10`,
        respond: Response.json([{ akn_uri: uri }]),
      },
    ]);
    try {
      const lookup = await runToolContract(lookupCitationTool, {
        citations: [
          'työsopimuslaki (55/2001)',
          'työsopimuslain (55/2001) 7 luvun 2 §',
          'TSL 7 luvun 2 §:n 2 momentin 1 kohta',
          'TSL 7:2 §',
          'rikoslain (55/2001)',
        ],
      });
      expectTextParity(lookup);
      expect(lookupCitationTool.output.parse(lookup.structuredContent).results).toEqual([
        {
          citation: 'työsopimuslaki (55/2001)',
          status: 'found',
          type: 'statute',
          number: '55/2001',
          title: 'Työsopimuslaki',
          uri,
          page_url: 'https://www.finlex.fi/fi/lainsaadanto/2001/55',
        },
        {
          citation: 'työsopimuslain (55/2001) 7 luvun 2 §',
          status: 'found',
          type: 'statute',
          number: '55/2001',
          title: 'Työsopimuslaki',
          uri,
          page_url: 'https://www.finlex.fi/fi/lainsaadanto/2001/55',
          provision_input: {
            statute: '55/2001',
            collection: 'consolidated',
            language: 'fin',
            provisions: [{ chapter: '7', section: '2' }],
          },
        },
        {
          citation: 'TSL 7 luvun 2 §:n 2 momentin 1 kohta',
          status: 'found',
          type: 'statute',
          number: '55/2001',
          title: 'Työsopimuslaki',
          uri,
          page_url: 'https://www.finlex.fi/fi/lainsaadanto/2001/55',
          provision_input: {
            statute: '55/2001',
            collection: 'consolidated',
            language: 'fin',
            provisions: [{ chapter: '7', section: '2', subsection: 2, item: 1 }],
          },
        },
        {
          citation: 'TSL 7:2 §',
          status: 'found',
          type: 'statute',
          number: '55/2001',
          title: 'Työsopimuslaki',
          uri,
          page_url: 'https://www.finlex.fi/fi/lainsaadanto/2001/55',
          provision_input: {
            statute: '55/2001',
            collection: 'consolidated',
            language: 'fin',
            provisions: [{ chapter: '7', section: '2' }],
          },
        },
        {
          citation: 'rikoslain (55/2001)',
          status: 'found',
          type: 'statute',
          number: '55/2001',
          title: 'Työsopimuslaki',
          uri,
          page_url: 'https://www.finlex.fi/fi/lainsaadanto/2001/55',
        },
      ]);
      // Only 1 request for all five 55/2001 lookups (cached after first fetch, no listDocuments call).
      expect(http.calls).toHaveLength(1);

      const prov = await runToolContract(filawGetProvision, {
        statute: '55/2001',
        provisions: ['7 luvun 2 §:n 1 momentti', '7:2 §'],
      });
      expectTextParity(prov);
      expect(filawGetProvision.output.parse(prov.structuredContent).provisions).toMatchObject([
        {
          status: 'found',
          address: { chapter: '7', section: '2', subsection: 1 },
        },
        {
          status: 'found',
          address: { chapter: '7', section: '2' },
        },
      ]);

      const amend = await runToolContract(filawListAmendments, {
        statute: '55/2001',
        provision: '7:2 §',
      });
      expectTextParity(amend);
      expect(filawListAmendments.output.parse(amend.structuredContent)).toMatchObject({
        status: 'found',
        statute: '55/2001',
        total: 1,
      });

      const badAmend = await runToolContract(filawListAmendments, {
        statute: '55/2001',
        provision: '7:2 §:n 1 momentti',
      });
      expect(badAmend.isError).toBe(true);
      expect(badAmend.structuredContent).toMatchObject({
        error: { data: { reason: 'invalid_amendment_provision' } },
      });
    } finally {
      http.restore();
    }
  });

  it('disambiguates suffixed parenthesized records by alias or title and keeps unmatched ambiguous (#73)', async () => {
    const fin001 = `${statuteRoot}/1889/39-001/fin@20261331`;
    const fin087 = `${statuteRoot}/1889/39-087/fin@20050984`;
    const fin101 = `${statuteRoot}/1889/39-101/fin@20030539`;
    const swe001 = `${statuteRoot}/1889/39-001/swe@20261331`;
    const swe087 = `${statuteRoot}/1889/39-087/swe@20050984`;
    const http = stubFinlex([
      {
        match: `${base + statuteRoot}/1889/39/fin@latest`,
        respond: new Response(null, { status: 404 }),
      },
      {
        match: `${base + statuteRoot}/1889/39/swe@latest`,
        respond: new Response(null, { status: 404 }),
      },
      {
        match: `${base + statuteRoot}/list?limit=10&langAndVersion=fin%40latest&sortBy=number&startYear=1889&endYear=1889`,
        respond: Response.json([{ akn_uri: fin001 }, { akn_uri: fin087 }, { akn_uri: fin101 }]),
      },
      {
        match: `${base + statuteRoot}/list?limit=10&langAndVersion=swe%40latest&sortBy=number&startYear=1889&endYear=1889`,
        respond: Response.json([{ akn_uri: swe001 }, { akn_uri: swe087 }]),
      },
      { match: base + fin001, respond: expression(fin001, 'Rikoslaki') },
      { match: base + fin087, respond: expression(fin087, 'Asetus rikoslain voimaanpanemisesta') },
      {
        match: base + fin101,
        respond: expression(fin101, 'Asetus rangaistusten täytäntöönpanosta'),
      },
      { match: base + swe001, respond: expression(swe001, 'Strafflag') },
      {
        match: base + swe087,
        respond: expression(swe087, 'Förordning om införande av strafflagen'),
      },
    ]);
    try {
      const finRun = await runToolContract(lookupCitationTool, {
        citations: [
          'rikoslain (39/1889)',
          'rikoslaki (39/1889)',
          'tuntematon laki (39/1889)',
          'työsopimuslain (39/1889)',
        ],
        language: 'fin',
      });
      expectTextParity(finRun);
      expect(lookupCitationTool.output.parse(finRun.structuredContent).results).toMatchObject([
        { status: 'found', number: '39-001/1889', uri: fin001, title: 'Rikoslaki' },
        { status: 'found', number: '39-001/1889', uri: fin001, title: 'Rikoslaki' },
        {
          status: 'ambiguous',
          candidates: [
            { number: '39-001/1889' },
            { number: '39-087/1889' },
            { number: '39-101/1889' },
          ],
        },
        {
          status: 'ambiguous',
          candidates: [
            { number: '39-001/1889' },
            { number: '39-087/1889' },
            { number: '39-101/1889' },
          ],
        },
      ]);

      const sweRun = await runToolContract(lookupCitationTool, {
        citations: ['strafflag (39/1889)', 'okänd lag (39/1889)'],
        language: 'swe',
      });
      expectTextParity(sweRun);
      expect(lookupCitationTool.output.parse(sweRun.structuredContent).results).toMatchObject([
        { status: 'found', number: '39-001/1889', uri: swe001, title: 'Strafflag' },
        {
          status: 'ambiguous',
          candidates: [{ number: '39-001/1889' }, { number: '39-087/1889' }],
        },
      ]);
    } finally {
      http.restore();
    }
  });

  it('normalizes numberless Finnish genitive titles before lookup and returns only exact docTitle matches (#73)', async () => {
    const ksl = `${statuteRoot}/1978/38/fin@20261108`;
    const kslExtra = `${statuteRoot}/2000/12/fin@20260101`;
    const mkOld = `${statuteRoot}/1734/1-000/fin@19941083`;
    const mkNew = `${statuteRoot}/1995/540/fin@20260819`;
    const mkOther = `${statuteRoot}/2001/88/fin@20260101`;
    const dec = `${statuteRoot}/2010/77/fin@20260101`;
    const kslXml = document(
      ksl,
      '<preface><p><docTitle>Kuluttajansuojalaki</docTitle></p></preface>',
    );
    const kslExtraXml = document(
      kslExtra,
      '<preface><p><docTitle>Kuluttajansuojalaki 2</docTitle></p></preface>',
    );
    const mkOldXml = document(mkOld, '<preface><p><docTitle>Maakaari</docTitle></p></preface>');
    const mkNewXml = document(mkNew, '<preface><p><docTitle>Maakaari</docTitle></p></preface>');
    const mkOtherXml = document(
      mkOther,
      '<preface><p><docTitle>Maakaari ja lisäys</docTitle></p></preface>',
    );
    const decXml = document(
      dec,
      '<preface><p><docTitle>Arvonlisäveroasetus</docTitle></p></preface>',
    );
    const http = stubFinlex([
      {
        match: `${base + statuteRoot}/list?limit=10&langAndVersion=fin%40latest&sortBy=number&titleContains=kuluttajansuojalaki`,
        respond: Response.json([{ akn_uri: ksl }, { akn_uri: kslExtra }]),
      },
      {
        match: `${base + statuteRoot}?limit=10&langAndVersion=fin%40latest&sortBy=number&titleContains=kuluttajansuojalaki`,
        respond: () => page(kslXml, kslExtraXml),
      },
      {
        match: `${base + statuteRoot}/list?limit=10&langAndVersion=fin%40latest&sortBy=number&titleContains=maakaari`,
        respond: Response.json([{ akn_uri: mkOld }, { akn_uri: mkNew }, { akn_uri: mkOther }]),
      },
      {
        match: `${base + statuteRoot}?limit=10&langAndVersion=fin%40latest&sortBy=number&titleContains=maakaari`,
        respond: () => page(mkOldXml, mkNewXml, mkOtherXml),
      },
      {
        match: `${base + statuteRoot}/list?limit=10&langAndVersion=fin%40latest&sortBy=number&titleContains=arvonlis%C3%A4veroasetus`,
        respond: Response.json([{ akn_uri: dec }]),
      },
      {
        match: `${base + statuteRoot}?limit=10&langAndVersion=fin%40latest&sortBy=number&titleContains=arvonlis%C3%A4veroasetus`,
        respond: () => page(decXml),
      },
      {
        match: `${base + statuteRoot}/list?limit=10&langAndVersion=fin%40latest&sortBy=number&titleContains=lain`,
        respond: Response.json([]),
      },
      { match: `${base + statuteRoot}/1978/38/fin@latest`, respond: () => new Response(kslXml) },
      {
        match: `${base + statuteRoot}/1734/1-000/fin@latest`,
        respond: () => new Response(mkOldXml),
      },
      { match: `${base + statuteRoot}/1995/540/fin@latest`, respond: () => new Response(mkNewXml) },
      { match: `${base + statuteRoot}/2010/77/fin@latest`, respond: () => new Response(decXml) },
    ]);
    try {
      const run = await runToolContract(lookupCitationTool, {
        citations: ['kuluttajansuojalain', 'maakaaren', 'arvonlisäveroasetuksen', 'lain'],
      });
      expectTextParity(run);
      expect(lookupCitationTool.output.parse(run.structuredContent).results).toMatchObject([
        {
          status: 'found',
          number: '38/1978',
          uri: ksl,
          title: 'Kuluttajansuojalaki',
        },
        {
          status: 'ambiguous',
          candidates: [
            { number: '1-000/1734', uri: mkOld, title: 'Maakaari' },
            { number: '540/1995', uri: mkNew, title: 'Maakaari' },
          ],
        },
        {
          status: 'found',
          number: '77/2010',
          uri: dec,
          title: 'Arvonlisäveroasetus',
        },
        {
          status: 'not_found',
          found: false,
          stage: 'lookup',
        },
      ]);
      // Bare 'lain' must not be rewritten to 'laki'.
      expect(http.calls.some(({ request }) => request.url.includes('titleContains=laki'))).toBe(
        false,
      );
    } finally {
      http.restore();
    }
  });

  it('skips year scans and redundant list calls for >= 1920 while preserving <= 1919 scans (#75)', async () => {
    const hit1920 = `${statuteRoot}/1920/2/fin@19200002`;
    const hit1919 = `${statuteRoot}/1919/1-001/fin@19190001`;
    const http = stubFinlex([
      {
        match: `${base + statuteRoot}/1920/2/fin@latest`,
        respond: expression(hit1920, 'Laki 1920'),
      },
      {
        match: `${base + statuteRoot}/2024/9999/fin@latest`,
        respond: new Response(null, { status: 404 }),
      },
      {
        match: `${base}/akn/fi/act/statute/list?documentNumber=9999&startYear=2024&endYear=2024&langAndVersion=fin%40&limit=10`,
        respond: Response.json([]),
      },
      {
        match: `${base}/akn/fi/act/statute/2024/1999/fin@`,
        respond: new Response(null, { status: 404 }),
      },
      {
        match: `${base + statuteRoot}/list?documentNumber=1999&startYear=2024&endYear=2024&langAndVersion=fin%40latest&limit=10`,
        respond: Response.json([]),
      },
      {
        match: `${base + statuteRoot}/1919/1/fin@latest`,
        respond: new Response(null, { status: 404 }),
      },
      {
        match: `${base + statuteRoot}/list?limit=10&langAndVersion=fin%40latest&sortBy=number&startYear=1919&endYear=1919`,
        respond: Response.json([{ akn_uri: hit1919 }]),
      },
      { match: base + hit1919, respond: expression(hit1919, 'Laki 1919') },
    ]);
    try {
      const signal = new AbortController().signal;
      const found1920 = await resolveStatute('2/1920', 'consolidated', 'fin', signal);
      expect(found1920).toMatchObject({ status: 'found', number: '2/1920', uri: hit1920 });
      expect(http.calls).toHaveLength(1);

      const missCons = await resolveStatute('9999/2024', 'consolidated', 'fin', signal);
      expect(missCons).toEqual({
        status: 'not_found',
        found: false,
        guidance: 'Use filaw_search_statutes with title words or try language swe.',
      });
      expect(http.calls).toHaveLength(3); // +2 requests (1 getDocument 404 + 1 cross-collection list)

      const missEnacted = await resolveStatute('1999/2024', 'as_enacted', 'fin', signal);
      expect(missEnacted).toEqual({
        status: 'not_found',
        found: false,
        guidance: 'Use filaw_search_statutes with title words or try language swe.',
      });
      expect(http.calls).toHaveLength(5); // +2 requests (1 getDocument 404 + 1 cross-collection list)

      const found1919 = await resolveStatute('1/1919', 'consolidated', 'fin', signal);
      expect(found1919).toMatchObject({ status: 'found', number: '1-001/1919', uri: hit1919 });
    } finally {
      http.restore();
    }
  });

  it('probes the other collection once on statute-number misses and guides without switching (#76)', async () => {
    const enacted412 = `${base}/akn/fi/act/statute/2026/412/fin@`;
    const cons1920 = `${base + statuteRoot}/1920/1/fin@`;
    const enacted39 = `${base}/akn/fi/act/statute/1889/39-002/fin@`;
    const sweOnly = `${base}/akn/fi/act/statute/2026/413/swe@`;
    const wrongNum = `${base}/akn/fi/act/statute/2026/4140/fin@`;
    const http = stubFinlex([
      // 412/2026: absent in consolidated, present in as_enacted (fin@)
      {
        match: `${base + statuteRoot}/2026/412/fin@latest`,
        respond: new Response(null, { status: 404 }),
      },
      {
        match: `${base}/akn/fi/act/statute/list?documentNumber=412&startYear=2026&endYear=2026&langAndVersion=fin%40&limit=10`,
        respond: Response.json([{ akn_uri: enacted412 }]),
      },
      // 1/1920: absent in as_enacted, present in consolidated (fin@)
      {
        match: `${base}/akn/fi/act/statute/1920/1/fin@`,
        respond: new Response(null, { status: 404 }),
      },
      {
        match: `${base + statuteRoot}/list?documentNumber=1&startYear=1920&endYear=1920&langAndVersion=fin%40latest&limit=10`,
        respond: Response.json([{ akn_uri: cons1920 }]),
      },
      // 39-002/1889 (suffixed): absent in consolidated, present in as_enacted (fin@)
      {
        match: `${base + statuteRoot}/1889/39-002/fin@latest`,
        respond: new Response(null, { status: 404 }),
      },
      {
        match: `${base}/akn/fi/act/statute/list?documentNumber=39-002&startYear=1889&endYear=1889&langAndVersion=fin%40&limit=10`,
        respond: Response.json([{ akn_uri: enacted39 }]),
      },
      // 413/2026: other collection returns only swe@ when fin requested -> must NOT misdirect
      {
        match: `${base + statuteRoot}/2026/413/fin@latest`,
        respond: new Response(null, { status: 404 }),
      },
      {
        match: `${base}/akn/fi/act/statute/list?documentNumber=413&startYear=2026&endYear=2026&langAndVersion=fin%40&limit=10`,
        respond: Response.json([{ akn_uri: sweOnly }]),
      },
      // 414/2026: other collection returns different number 4140 -> exact (year, number) check rejects it
      {
        match: `${base + statuteRoot}/2026/414/fin@latest`,
        respond: new Response(null, { status: 404 }),
      },
      {
        match: `${base}/akn/fi/act/statute/list?documentNumber=414&startYear=2026&endYear=2026&langAndVersion=fin%40&limit=10`,
        respond: Response.json([{ akn_uri: wrongNum }]),
      },
      // Title-only miss: consolidated + as_enacted fallback return empty, zero cross-collection number probes
      {
        match: `${base + statuteRoot}/list?limit=10&langAndVersion=fin%40latest&sortBy=number&titleContains=Tuntematon+laki`,
        respond: Response.json([]),
      },
      {
        match: `${base}/akn/fi/act/statute/list?limit=10&langAndVersion=fin%40&sortBy=number&titleContains=Tuntematon+laki&categoryStatute=new-statute`,
        respond: Response.json([]),
      },
      {
        match: `${base}/akn/fi/act/statute/list?limit=10&langAndVersion=fin%40&sortBy=number&titleContains=Tuntematon+laki`,
        respond: Response.json([]),
      },
    ]);
    try {
      const signal = new AbortController().signal;
      const res412 = await resolveStatute('412/2026', 'consolidated', 'fin', signal);
      expect(res412).toMatchObject({
        status: 'not_found',
        found: false,
        available_in: 'as_enacted',
        number: '412/2026',
      });
      expect(http.calls).toHaveLength(2);

      const res1920 = await resolveStatute('1/1920', 'as_enacted', 'fin', signal);
      expect(res1920).toMatchObject({
        status: 'not_found',
        found: false,
        available_in: 'consolidated',
        number: '1/1920',
      });
      expect(http.calls).toHaveLength(4);

      const res39 = await resolveStatute('39-002/1889', 'consolidated', 'fin', signal);
      expect(res39).toMatchObject({
        status: 'not_found',
        found: false,
        available_in: 'as_enacted',
        number: '39-002/1889',
      });
      expect(http.calls).toHaveLength(6);

      const resSweOnly = await resolveStatute('413/2026', 'consolidated', 'fin', signal);
      expect(resSweOnly).not.toHaveProperty('available_in');
      const resWrongNum = await resolveStatute('414/2026', 'consolidated', 'fin', signal);
      expect(resWrongNum).not.toHaveProperty('available_in');

      const run = await runToolContract(lookupCitationTool, {
        citations: ['412/2026', 'SK 1/1920', '39-002/1889', '413/2026', 'Tuntematon laki'],
      });
      expectTextParity(run);
      const parsed = lookupCitationTool.output.parse(run.structuredContent);
      expect(parsed.results[0]).toEqual({
        citation: '412/2026',
        status: 'not_found',
        found: false,
        stage: 'lookup',
        guidance: expect.stringContaining('SK 412/2026'),
      });
      expect(parsed.results[0]?.status === 'not_found' && parsed.results[0].guidance).not.toMatch(
        /amending/i,
      );
      expect(parsed.results[1]).toEqual({
        citation: 'SK 1/1920',
        status: 'not_found',
        found: false,
        stage: 'lookup',
        guidance: expect.stringMatching(/1\/1920.*without SK/i),
      });
      expect(parsed.results[2]).toEqual({
        citation: '39-002/1889',
        status: 'not_found',
        found: false,
        stage: 'lookup',
        guidance: expect.stringContaining('SK 39-002/1889'),
      });
      expect(parsed.results[3]).toEqual({
        citation: '413/2026',
        status: 'not_found',
        found: false,
        stage: 'lookup',
        guidance: 'Use filaw_search_statutes with title words or try language swe.',
      });
      expect(parsed.results[4]).toEqual({
        citation: 'Tuntematon laki',
        status: 'not_found',
        found: false,
        stage: 'lookup',
        guidance: 'Use filaw_search_statutes with title words or try language swe.',
      });
      // Internal available_in must never leak onto tool output or content.
      expect(JSON.stringify(run.structuredContent)).not.toContain('available_in');
      expect(JSON.stringify(run.content)).not.toContain('available_in');
    } finally {
      http.restore();
    }
  });

  it('degrades cleanly on all secondary-probe failures with single attempt, rethrows caller abort, isolates batch misses, and deduplicates concurrent probes (#76)', async () => {
    const failureModes: {
      name: string;
      respond: (request: Request) => Response | Promise<Response>;
    }[] = [
      { name: '404', respond: () => new Response(null, { status: 404 }) },
      { name: '403', respond: () => new Response('Forbidden', { status: 403 }) },
      { name: '422', respond: () => new Response('Unprocessable', { status: 422 }) },
      {
        name: '429',
        respond: () => new Response(null, { status: 429, headers: { 'Retry-After': '1' } }),
      },
      { name: '500', respond: () => new Response('Server Error', { status: 500 }) },
      { name: '503', respond: () => new Response('Unavailable', { status: 503 }) },
      {
        name: 'Timeout',
        respond: () => Promise.reject(new DOMException('timed out', 'TimeoutError')),
      },
      {
        name: 'network TypeError',
        respond: () => Promise.reject(new TypeError('fetch failed')),
      },
      {
        name: 'malformed JSON',
        respond: () => new Response('[{"akn_uri":', { status: 200 }),
      },
      {
        name: 'invalid list shape',
        respond: () => new Response('{"bad":true}', { status: 200 }),
      },
      {
        name: 'HTML error page',
        respond: () =>
          new Response('<!DOCTYPE html><html><body>502</body></html>', { status: 200 }),
      },
    ];

    let num = 9101;
    for (const mode of failureModes) {
      const id = String(num++);
      const http = stubFinlex([
        {
          match: `${base + statuteRoot}/2025/${id}/fin@latest`,
          respond: () => new Response(null, { status: 404 }),
        },
        {
          match: `${base}/akn/fi/act/statute/list?documentNumber=${id}&startYear=2025&endYear=2025&langAndVersion=fin%40&limit=10`,
          respond: mode.respond,
        },
      ]);
      try {
        const res = await resolveStatute(
          `${id}/2025`,
          'consolidated',
          'fin',
          new AbortController().signal,
        );
        expect(res, mode.name).toEqual({
          status: 'not_found',
          found: false,
          guidance: 'Use filaw_search_statutes with title words or try language swe.',
        });
        // Single primary GET + single secondary probe attempt (zero retries on advisory probe).
        expect(http.calls, mode.name).toHaveLength(2);
      } finally {
        http.restore();
      }
    }

    // Attempt timeout driven via AbortSignal.timeout (3s advisory budget) must degrade cleanly in one attempt.
    {
      const origTimeout = AbortSignal.timeout.bind(AbortSignal);
      const timeoutSpy = vi
        .spyOn(AbortSignal, 'timeout')
        .mockImplementation((ms) =>
          ms === 3_000
            ? AbortSignal.abort(new DOMException('timeout', 'TimeoutError'))
            : origTimeout(ms),
        );
      const http = stubFinlex([
        {
          match: `${base + statuteRoot}/2025/9199/fin@latest`,
          respond: () => new Response(null, { status: 404 }),
        },
        {
          match: `${base}/akn/fi/act/statute/list?documentNumber=9199&startYear=2025&endYear=2025&langAndVersion=fin%40&limit=10`,
          respond: (request) => {
            if (request.signal.aborted) return Promise.reject(request.signal.reason);
            return Response.json([]);
          },
        },
      ]);
      try {
        const res = await resolveStatute(
          '9199/2025',
          'consolidated',
          'fin',
          new AbortController().signal,
        );
        expect(res).toEqual({
          status: 'not_found',
          found: false,
          guidance: 'Use filaw_search_statutes with title words or try language swe.',
        });
        expect(timeoutSpy).toHaveBeenCalledWith(3_000);
        expect(http.calls).toHaveLength(2);
      } finally {
        timeoutSpy.mockRestore();
        http.restore();
      }
    }

    // Caller AbortError during secondary probe MUST be rethrown, never swallowed.
    {
      const ac = new AbortController();
      const http = stubFinlex([
        {
          match: `${base + statuteRoot}/2025/9190/fin@latest`,
          respond: () => new Response(null, { status: 404 }),
        },
        {
          match: `${base}/akn/fi/act/statute/list?documentNumber=9190&startYear=2025&endYear=2025&langAndVersion=fin%40&limit=10`,
          respond: () => {
            ac.abort(new DOMException('Caller cancelled', 'AbortError'));
            return Promise.reject(ac.signal.reason);
          },
        },
      ]);
      try {
        await expect(
          resolveStatute('9190/2025', 'consolidated', 'fin', ac.signal),
        ).rejects.toThrow();
      } finally {
        http.restore();
      }
    }

    // Batch isolation: a failing secondary probe for one missing citation must not fail sibling hits.
    {
      const okUri = `${statuteRoot}/2025/10/fin@20250010`;
      const http = stubFinlex([
        {
          match: `${base + statuteRoot}/2025/10/fin@latest`,
          respond: () => expression(okUri, 'Hyvä laki'),
        },
        {
          match: `${base + statuteRoot}/2025/9988/fin@latest`,
          respond: () => new Response(null, { status: 404 }),
        },
        {
          match: `${base}/akn/fi/act/statute/list?documentNumber=9988&startYear=2025&endYear=2025&langAndVersion=fin%40&limit=10`,
          respond: () => new Response('Unavailable', { status: 503 }),
        },
      ]);
      try {
        const run = await runToolContract(lookupCitationTool, {
          citations: ['10/2025', '9988/2025'],
        });
        expectTextParity(run);
        const parsed = lookupCitationTool.output.parse(run.structuredContent);
        expect(parsed.results).toMatchObject([
          { citation: '10/2025', status: 'found', number: '10/2025', uri: okUri },
          {
            citation: '9988/2025',
            status: 'not_found',
            found: false,
            stage: 'lookup',
            guidance: 'Use filaw_search_statutes with title words or try language swe.',
          },
        ]);
        expect(http.calls).toHaveLength(3);
      } finally {
        http.restore();
      }
    }

    // Batch dedup: concurrent citations targeting the same missing statute make at most 2 requests total.
    {
      const http = stubFinlex([
        {
          match: `${base + statuteRoot}/2026/415/fin@latest`,
          respond: () => new Response(null, { status: 404 }),
        },
        {
          match: `${base}/akn/fi/act/statute/list?documentNumber=415&startYear=2026&endYear=2026&langAndVersion=fin%40&limit=10`,
          respond: () => Response.json([{ akn_uri: `${base}/akn/fi/act/statute/2026/415/fin@` }]),
        },
      ]);
      try {
        const run = await runToolContract(lookupCitationTool, {
          citations: ['415/2026', '415/2026 1 §', '415/2026 2 §'],
        });
        expectTextParity(run);
        const parsed = lookupCitationTool.output.parse(run.structuredContent);
        expect(parsed.results).toHaveLength(3);
        for (const item of parsed.results) {
          expect(item).toMatchObject({
            status: 'not_found',
            found: false,
            stage: 'lookup',
            guidance: expect.stringContaining('SK 415/2026'),
          });
        }
        expect(http.calls).toHaveLength(2);
      } finally {
        http.restore();
      }
    }
  });

  it('populates page_url on found citations and ambiguous statute candidates (#78)', async () => {
    const finStatute = `${statuteRoot}/2001/778/fin@20250100`;
    const sweEnacted = '/akn/fi/act/statute/2026/778/swe@';
    const finProposal = '/akn/fi/doc/government-proposal/2025/778/fin@';
    const sweProposal = '/akn/fi/doc/government-proposal/2025/778/swe@';
    const finDecision = '/akn/fi/judgment/supreme-court-precedent/2024/778/fin@';
    const sweDecision = '/akn/fi/judgment/supreme-court-precedent/2024/778/swe@';
    const khoSummary =
      '/akn/fi/judgment/supreme-administrative-court-decision-summary/2021/H778/fin@';
    const maoDecision = '/akn/fi/judgment/market-court-decision/2021/H778/fin@';
    const legacyFirst = `${statuteRoot}/1889/39-001/fin@20240100`;
    const legacySecond = `${statuteRoot}/1889/39-101/fin@20240200`;
    const http = stubFinlex([
      {
        match: `${base + statuteRoot}/2001/778/fin@latest`,
        respond: expression(finStatute, 'Testilaki'),
      },
      {
        match: `${base}/akn/fi/act/statute/2026/778/swe@`,
        respond: expression(sweEnacted, 'Testlag'),
      },
      { match: base + finProposal, respond: expression(finProposal, 'HE 778/2025') },
      { match: base + sweProposal, respond: expression(sweProposal, 'RP 778/2025') },
      {
        match: `${base}/akn/fi/doc/supreme-court-precedent/2024/778/fin@`,
        respond: expression(finDecision),
      },
      {
        match: `${base}/akn/fi/doc/supreme-court-precedent/2024/778/swe@`,
        respond: expression(sweDecision),
      },
      {
        match: `${base}/akn/fi/doc/supreme-administrative-court-decision-summary/2021/H778/fin@`,
        respond: expression(khoSummary),
      },
      {
        match: `${base}/akn/fi/doc/market-court-decision/2021/H778/fin@`,
        respond: expression(maoDecision),
      },
      {
        match: `${base + statuteRoot}/1889/39/fin@latest`,
        respond: new Response(null, { status: 404 }),
      },
      {
        match: `${base + statuteRoot}/list?limit=10&langAndVersion=fin%40latest&sortBy=number&startYear=1889&endYear=1889`,
        respond: Response.json([{ akn_uri: legacyFirst }, { akn_uri: legacySecond }]),
      },
      { match: base + legacyFirst, respond: expression(legacyFirst, 'Rikoslaki') },
      { match: base + legacySecond, respond: expression(legacySecond, 'Rikoslaki II') },
    ]);
    try {
      const finRun = await runToolContract(lookupCitationTool, {
        citations: [
          '778/2001',
          'HE 778/2025 vp',
          'KKO:2024:778',
          'KHO 7.4.2021/H778',
          'MAO:H778/2021',
          '39/1889',
        ],
        language: '   ',
      });
      expectTextParity(finRun);
      expect(lookupCitationTool.output.parse(finRun.structuredContent).results).toMatchObject([
        {
          status: 'found',
          type: 'statute',
          uri: finStatute,
          page_url: 'https://www.finlex.fi/fi/lainsaadanto/2001/778',
        },
        {
          status: 'found',
          type: 'government_proposal',
          uri: finProposal,
          page_url: 'https://www.finlex.fi/fi/hallituksen-esitykset/2025/778',
        },
        {
          status: 'found',
          type: 'decision',
          uri: finDecision,
          page_url:
            'https://www.finlex.fi/fi/oikeuskaytanto/korkein-oikeus/ennakkopaatokset/2024/778',
        },
        {
          status: 'found',
          type: 'decision',
          uri: khoSummary,
          page_url:
            'https://www.finlex.fi/fi/oikeuskaytanto/korkein-hallinto-oikeus/lyhyet-ratkaisuselosteet/2021/H778',
        },
        {
          status: 'found',
          type: 'decision',
          uri: maoDecision,
          page_url: 'https://www.finlex.fi/fi/oikeuskaytanto/markkinaoikeus/2021/H778',
        },
        {
          status: 'ambiguous',
          candidates: [
            {
              number: '39-001/1889',
              uri: legacyFirst,
              page_url: 'https://www.finlex.fi/fi/lainsaadanto/1889/39-001',
            },
            {
              number: '39-101/1889',
              uri: legacySecond,
              page_url: 'https://www.finlex.fi/fi/lainsaadanto/1889/39-101',
            },
          ],
        },
      ]);

      const sweRun = await runToolContract(lookupCitationTool, {
        citations: ['SK 778/2026', 'RP 778/2025 rd', 'HD:2024:778'],
        language: 'swe',
      });
      expectTextParity(sweRun);
      expect(lookupCitationTool.output.parse(sweRun.structuredContent).results).toMatchObject([
        {
          status: 'found',
          type: 'statute',
          uri: sweEnacted,
          page_url: 'https://www.finlex.fi/sv/lagstiftning/forfattningssamling/2026/778',
        },
        {
          status: 'found',
          type: 'government_proposal',
          uri: sweProposal,
          page_url: 'https://www.finlex.fi/sv/regeringspropositioner/2025/778',
        },
        {
          status: 'found',
          type: 'decision',
          uri: sweDecision,
          page_url: 'https://www.finlex.fi/sv/rattspraxis/hogsta-domstolen/prejudikat/2024/778',
        },
      ]);
      expect(identityFields.page_url.description).toMatch(/finlex\.fi.*latest consolidation/i);
    } finally {
      http.restore();
    }
  });

  it('normalizes blank/whitespace statute selection and addressInput schemas without anyOf bloat (#74)', () => {
    expect(selection.collection.parse('')).toBe('consolidated');
    expect(selection.collection.parse('   ')).toBe('consolidated');
    expect(selection.collection.parse(undefined)).toBe('consolidated');
    expect(selection.collection.parse('as_enacted')).toBe('as_enacted');
    expect(selection.collection.safeParse('unknown').success).toBe(false);

    expect(selection.asof.parse('')).toBeUndefined();
    expect(selection.asof.parse('   ')).toBeUndefined();
    expect(selection.asof.parse(undefined)).toBeUndefined();
    expect(selection.asof.parse('2025-01-15')).toBe('2025-01-15');
    expect(selection.asof.safeParse('0000-01-01').success).toBe(false);
    expect(selection.asof.safeParse('2025-02-30').success).toBe(false);
    expect(day.optional().parse('')).toBeUndefined();
    expect(day.optional().parse('   ')).toBeUndefined();

    expect(selection.version.parse('')).toBeUndefined();
    expect(selection.version.parse('   ')).toBeUndefined();
    expect(selection.version.parse(undefined)).toBeUndefined();
    expect(selection.version.parse('20240100')).toBe('20240100');
    expect(selection.version.safeParse('00001234').success).toBe(false);
    expect(selection.version.safeParse('2024').success).toBe(false);
    expect(version.optional().parse('   ')).toBeUndefined();

    // addressInput: blank/whitespace optional fields act as omitted; spelled positive numbers parse.
    expect(addressInput.parse({ section: '3', chapter: '', subsection: '', item: '   ' })).toEqual({
      section: '3',
      chapter: undefined,
      subsection: undefined,
      item: undefined,
    });
    expect(
      addressInput.parse({ section: ' 3a ', chapter: ' 7 ', subsection: '2', item: '1' }),
    ).toEqual({ section: '3a', chapter: '7', subsection: 2, item: 1 });
    expect(addressInput.parse({ section: '3', subsection: 2, item: 1 })).toEqual({
      section: '3',
      subsection: 2,
      item: 1,
    });
    for (const bad of [
      { section: '' },
      { section: '   ' },
      { section: '3', subsection: '0' },
      { section: '3', subsection: '01' },
      { section: '3', subsection: 'abc' },
      { section: '3', subsection: 0 },
      { section: '3', item: '0' },
      { section: '3', item: '01' },
      { section: '3', item: 'abc' },
      { section: '3', extra: true },
    ]) {
      expect(addressInput.safeParse(bad).success).toBe(false);
    }

    // provisionSelectorInput & optional blank wrapper (for filaw_list_amendments.provision).
    expect(provisionSelectorInput.parse('7:3')).toBe('7:3');
    expect(provisionSelectorInput.parse({ section: '3', subsection: '', item: '2' })).toEqual({
      section: '3',
      subsection: undefined,
      item: 2,
    });
    expect(provisionSelectorInput.safeParse('').success).toBe(false);
    expect(provisionSelectorInput.safeParse('   ').success).toBe(false);
    const optionalProvision = blankAsUndefined(provisionSelectorInput.optional());
    expect(optionalProvision.parse('')).toBeUndefined();
    expect(optionalProvision.parse('   ')).toBeUndefined();
    expect(optionalProvision.parse({ section: '3', subsection: '   ' })).toEqual({
      section: '3',
      subsection: undefined,
    });

    // Pure output variants remain transform-free and accept normalized output.
    expect(address.parse({ section: '3', subsection: 2 })).toEqual({ section: '3', subsection: 2 });
    expect(provisionSelector.parse({ section: '3' })).toEqual({ section: '3' });

    const selectionSchema = z.toJSONSchema(z.object(selection), {
      io: 'input',
      target: 'draft-2020-12',
    });
    expect(JSON.stringify(selectionSchema)).not.toContain('anyOf');
    const addressSchema = z.toJSONSchema(addressInput, {
      io: 'input',
      target: 'draft-2020-12',
    });
    expect(JSON.stringify(addressSchema)).not.toContain('anyOf');
    expect(addressSchema.properties).toMatchObject({
      subsection: { type: 'integer' },
      item: { type: 'integer' },
    });

    const lookupSchema = z.toJSONSchema(lookupCitationTool.input, {
      io: 'input',
      target: 'draft-2020-12',
    });
    expect(JSON.stringify(lookupSchema)).not.toContain('anyOf');
    const lint = validateDefinitions({ tools: [lookupCitationTool] });
    expect(lint.errors).toEqual([]);
    expect(lint.warnings).toEqual([]);
  });
});

describe('proposal and statute grammar scan timing', () => {
  it.each<[string, (size: number) => string, (text: string) => unknown]>([
    [
      'proposal repeated spaces before suffix',
      (n) => `HE 158/2025${' '.repeat(n)}x`,
      parseProposalCitation,
    ],
    ['proposal repeated digits', (n) => `HE ${'1'.repeat(n)}/2025 vp`, parseProposalCitation],
    [
      'proposal long line ending in break',
      (n) => `HE ${'§1 x'.repeat(n / 4)}\ny`,
      parseProposalCitation,
    ],
    [
      'proposal line breaks throughout',
      (n) => `HE 158/2025${'  \r\n'.repeat(n / 4)}vp`,
      parseProposalCitation,
    ],
    [
      'written address repeated digits',
      (n) => `${'1'.repeat(n)} luvun 2 §:n 1 momentti`,
      parseAddress,
    ],
    ['compact address repeated spaces', (n) => `7:${' '.repeat(n)}2 §:n 1 momentti`, parseAddress],
    ['address long line ending in break', (n) => `${'§1 x'.repeat(n / 4)}\ny`, parseAddress],
    ['address line breaks throughout', (n) => `7:2 §${'  \r\n'.repeat(n / 4)}`, parseAddress],
    ['statute citation unclosed openers', (n) => `${'('.repeat(n)}55/2001)`, parseStatuteCitation],
    [
      'statute citation nested openers',
      (n) => `${'a('.repeat(n / 2)}55/2001${')'.repeat(n / 2)}`,
      parseStatuteCitation,
    ],
    [
      'statute citation overlapping prefixes',
      (n) => `${'SK '.repeat(n / 3)}55/2001`,
      parseStatuteCitation,
    ],
    [
      'statute citation long line ending in break',
      (n) => `${'§1 x'.repeat(n / 4)}\ny`,
      parseStatuteCitation,
    ],
    [
      'statute citation line breaks throughout',
      (n) => `TSL${'  \r\n'.repeat(n / 4)}7:2 §`,
      parseStatuteCitation,
    ],
  ])('scans %s in linear time', (_, make, scan) => expectLinearScan(make, scan), 0);
});

describe('provision lists, dated/titled statute numbers, and short names (#98, #99, #101)', () => {
  it('parses shared subsection/item markers, carry-over, sekä/samt, and amending-act parentheticals (#98)', async () => {
    expect(parseStatuteCitation('Hallintolaki 27 § 1 ja 2 momentti')).toEqual({
      statute: 'Hallintolaki',
      collection: 'consolidated',
      provisions: [
        { section: '27', subsection: 1 },
        { section: '27', subsection: 2 },
      ],
    });
    expect(parseStatuteCitation('RL 10 luku 5 § 2 mom 1 ja 2 kohta')).toEqual({
      statute: 'RL',
      collection: 'consolidated',
      provisions: [
        { chapter: '10', section: '5', subsection: 2, item: 1 },
        { chapter: '10', section: '5', subsection: 2, item: 2 },
      ],
    });
    expect(
      parseStatuteCitation('Ympäristönsuojelulaki 27 § 1 momentti ja 2 momentti 3 kohta'),
    ).toEqual({
      statute: 'Ympäristönsuojelulaki',
      collection: 'consolidated',
      provisions: [
        { section: '27', subsection: 1 },
        { section: '27', subsection: 2, item: 3 },
      ],
    });
    expect(parseStatuteCitation('Ennakkoperintälaki 9 § 1 momentti sekä 13 § 1 momentti')).toEqual({
      statute: 'Ennakkoperintälaki',
      collection: 'consolidated',
      provisions: [
        { section: '9', subsection: 1 },
        { section: '13', subsection: 1 },
      ],
    });
    expect(parseStatuteCitation('Klimatlag 17 § 1 och 2 mom.')).toEqual({
      statute: 'Klimatlag',
      collection: 'consolidated',
      provisions: [
        { section: '17', subsection: 1 },
        { section: '17', subsection: 2 },
      ],
    });
    expect(
      parseStatuteCitation('Klimatlag 17 § 1 mom. samt 18 § 2 mom. 1 och 2 punkterna'),
    ).toEqual({
      statute: 'Klimatlag',
      collection: 'consolidated',
      provisions: [
        { section: '17', subsection: 1 },
        { section: '18', subsection: 2, item: 1 },
        { section: '18', subsection: 2, item: 2 },
      ],
    });
    // Live KHO:2015:186 & KHO:2024:22 headnote lines
    expect(
      parseStatuteCitation(
        'Ajoneuvoverolaki 4 a §:n 2 momentti, 5 §:n 1 ja 2 momentit, 47 §:n 1 momentti ja 47 a §',
      ),
    ).toEqual({
      statute: 'Ajoneuvoverolaki',
      collection: 'consolidated',
      provisions: [
        { section: '4a', subsection: 2 },
        { section: '5', subsection: 1 },
        { section: '5', subsection: 2 },
        { section: '47', subsection: 1 },
        { section: '47a' },
      ],
    });
    expect(
      parseStatuteCitation('Hallintolaki 46 § 1 ja 3 momentti ja 49 § 2 ja 3 momentti'),
    ).toEqual({
      statute: 'Hallintolaki',
      collection: 'consolidated',
      provisions: [
        { section: '46', subsection: 1 },
        { section: '46', subsection: 3 },
        { section: '49', subsection: 2 },
        { section: '49', subsection: 3 },
      ],
    });
    // Amending-act parentheticals (simple, suffixed, dated)
    expect(parseStatuteCitation('RL 20 luku 10 § 1 mom (509/2014)')).toEqual({
      statute: 'RL',
      collection: 'consolidated',
      provisions: [{ chapter: '20', section: '10', subsection: 1 }],
      amendingActs: ['509/2014'],
    });
    expect(parseStatuteCitation('Autoverolaki (1482/1994) 1 § (5/2009) 1 momentti')).toEqual({
      statute: 'Autoverolaki (1482/1994)',
      collection: 'consolidated',
      provisions: [{ section: '1', subsection: 1 }],
      amendingActs: ['5/2009'],
    });
    expect(parseStatuteCitation('TSL 7 luku 3 § (22.12.2025/1390) 1 ja 2 momenttia')).toEqual({
      statute: 'TSL',
      collection: 'consolidated',
      provisions: [
        { chapter: '7', section: '3', subsection: 1 },
        { chapter: '7', section: '3', subsection: 2 },
      ],
      amendingActs: ['22.12.2025/1390'],
    });

    // Negative controls stay rejected
    for (const bad of [
      'TSL 7:1–3',
      'Hallintolaki 1–3 §',
      'RL 24 luku 9 § 3',
      'RL 10 luku 5 § 2 mom 1 ja 3 momentti',
      'Hallintolaki 5 § 1 ja 6 §',
      'RL 21 luku 1 §, 2',
      'RL 21 luku 1 ja 22 luku 2 §',
      'Hallintolaki (509/2014) 1 § (not-an-act)',
      'Hallintolaki 1 § (31.2.2001/55)',
      'Hallintolaki 1 § (SopS 19/1990)',
    ]) {
      expect(parseStatuteCitation(bad), bad).toBeUndefined();
    }
    expect(parseProvisionList('1 ja 2 momentti')).toBeUndefined();
    expect(parseProvisionList('1 ja 2 kohta')).toBeUndefined();

    // End-to-end: amending-act notice + address-format guidance on address parse misses
    const rlUri = `${statuteRoot}/1889/39-001/fin@20250100`;
    const autoUri = `${statuteRoot}/1994/1482/fin@20250100`;
    const http = stubFinlex([
      {
        match: `${base + statuteRoot}/1889/39-001/fin@latest`,
        respond: () => expression(rlUri, 'Rikoslaki'),
      },
      {
        match: `${base + statuteRoot}/1994/1482/fin@latest`,
        respond: () => expression(autoUri, 'Autoverolaki'),
      },
    ]);
    try {
      const run = await runToolContract(lookupCitationTool, {
        citations: [
          'RL 20 luku 10 § 1 mom (509/2014)',
          'Autoverolaki (1482/1994) 1 § (5/2009) 1 momentti',
          'RL 24 luku 9 § 3',
          'TSL 7:1–3',
          'RL 21 luku 1 §, 2',
        ],
      });
      expectTextParity(run);
      const { results } = lookupCitationTool.output.parse(run.structuredContent);
      expect(results[0]).toMatchObject({
        status: 'found',
        number: '39-001/1889',
        provision_input: {
          statute: '39-001/1889',
          provisions: [{ chapter: '20', section: '10', subsection: 1 }],
        },
        notice: expect.stringContaining('509/2014'),
      });
      expect(results[1]).toMatchObject({
        status: 'found',
        number: '1482/1994',
        provision_input: {
          statute: '1482/1994',
          provisions: [{ section: '1', subsection: 1 }],
        },
        notice: expect.stringContaining('5/2009'),
      });
      for (const row of results.slice(2)) {
        expect(row).toMatchObject({
          status: 'not_found',
          found: false,
          stage: 'parse',
          guidance: expect.stringMatching(/7:3.*7 luku 3 §/),
        });
        expect(row.status === 'not_found' && row.guidance).not.toMatch(/address object/i);
      }
      // Only 1 request for 1482/1994 (39-001/1889 already cached or 1 req); zero for parse misses.
      expect(http.calls.length).toBeLessThanOrEqual(2);
    } finally {
      http.restore();
    }
  });

  it('resolves dated statute numbers and unparenthesized titles while keeping KKO/treaty/EU guards intact (#99)', async () => {
    const uri55Fin = `${statuteRoot}/2001/550/fin@20260412`;
    const uri55Swe = `${statuteRoot}/2001/550/swe@20260412`;
    const uri318 = '/akn/fi/act/statute/2024/318/fin@';
    const body55Fin = `<preface><p><docTitle>Työsopimuslaki</docTitle></p></preface>
      <body><chapter eId="chp_7"><num>7 luku</num><section eId="chp_7__sec_3"><num>3 §</num>
        <subsection eId="chp_7__sec_3__subsec_1"><content><p>Taloudelliset perusteet.</p></content></subsection>
      </section></chapter></body>`;
    const body55Swe = `<preface><p><docTitle>Arbetsavtalslag</docTitle></p></preface><body><p>1 §</p></body>`;
    const http = stubFinlex([
      {
        match: `${base + statuteRoot}/2001/550/fin@latest`,
        respond: () => new Response(document(uri55Fin, body55Fin)),
      },
      {
        match: `${base + statuteRoot}/2001/550/swe@latest`,
        respond: () => new Response(document(uri55Swe, body55Swe)),
      },
      {
        match: `${base + statuteRoot}/2001/55/fin@latest`,
        respond: () => new Response(document(`${statuteRoot}/2001/55/fin@20250100`, body55Fin)),
      },
      {
        match: base + uri318,
        respond: () => expression(uri318, 'Laki eräiden lakien muuttamisesta'),
      },
      {
        match: `${base + statuteRoot}/list?documentNumber=550&startYear=2001&endYear=2001&limit=10`,
        respond: () => Response.json([{ akn_uri: uri55Fin }]),
      },
      {
        match: `${base}/akn/fi/act/statute-foreign-language-translation/list?documentNumber=550&startYear=2001&endYear=2001&limit=10`,
        respond: () => Response.json([]),
      },
      {
        match: `${base}/akn/fi/act/statute/2001/550/fin@`,
        respond: () => new Response(null, { status: 404 }),
      },
    ]);
    try {
      // Invalid dates and treaty/EU forms fail at parse with zero requests.
      const badRun = await runToolContract(lookupCitationTool, {
        citations: [
          '31.2.2001/55',
          '29.2.2001/55',
          '1.1.0000/1',
          'KKO 26.1.2001/55',
          'Direktiivi 2006/112/EY 9 §',
          'Sopimus SopS 63/1999 6 §',
          'Sopimus (SopS 63/1999) 6 §',
          'Neuvoston asetus 44/2001 5 §',
          'Komission asetus (123/2020) 1 §',
        ],
      });
      expectTextParity(badRun);
      expect(lookupCitationTool.output.parse(badRun.structuredContent).results).toMatchObject(
        Array.from({ length: 9 }, () => ({ status: 'not_found', found: false, stage: 'parse' })),
      );
      expect(http.calls).toHaveLength(0);

      // Leap day 29.2.2024/1 parses; KHO archive stays decision; KKO dated stays rejected.
      expect(parseStatuteCitation('29.2.2024/1')).toEqual({
        statute: '29.2.2024/1',
        collection: 'consolidated',
      });
      expect(parseDecisionCitation('KHO 7.4.2021/H1157')).toMatchObject({
        court: 'KHO',
        type: 'summary_archive',
        year: '2021',
        number: 'H1157',
      });
      expect(parseDecisionCitation('KKO 26.1.2001/55')).toBeUndefined();
      // Positive controls: Valtioneuvoston asetus and Laki EU-ympäristömerkistä are not treaty/EU.
      expect(parseParenthesizedStatute('Valtioneuvoston asetus (713/2014)')).toEqual({
        title: 'Valtioneuvoston asetus',
        year: '2014',
        number: '713',
      });
      expect(parseParenthesizedStatute('Laki EU-ympäristömerkistä (832/2014)')).toEqual({
        title: 'Laki EU-ympäristömerkistä',
        year: '2014',
        number: '832',
      });

      // All 5 issue-#99 inputs + mismatch control + Swedish definite unparenthesized
      const finRun = await runToolContract(lookupCitationTool, {
        citations: [
          '26.1.2001/550',
          'SK 13.6.2024/318',
          'työsopimuslain (26.1.2001/550) 7 luvun 3 §',
          'Työsopimuslaki 550/2001 7:3',
          'Laki 550/2001 7:3',
          'työsopimuslain 550/2001 7:3',
          'TSL 55/2001 7:3',
          'Väärä laki 550/2001',
          'rikoslain (550/2001)',
        ],
      });
      expectTextParity(finRun);
      const finResults = lookupCitationTool.output.parse(finRun.structuredContent).results;
      expect(finResults[0]).toMatchObject({ status: 'found', number: '550/2001', uri: uri55Fin });
      expect(finResults[1]).toMatchObject({ status: 'found', number: '318/2024', uri: uri318 });
      for (const idx of [2, 3, 4, 5]) {
        expect(finResults[idx]).toMatchObject({
          status: 'found',
          number: '550/2001',
          provision_input: {
            statute: '550/2001',
            collection: 'consolidated',
            language: 'fin',
            provisions: [{ chapter: '7', section: '3' }],
          },
        });
      }
      expect(finResults[6]).toMatchObject({
        status: 'found',
        number: '55/2001',
        provision_input: {
          statute: '55/2001',
          collection: 'consolidated',
          language: 'fin',
          provisions: [{ chapter: '7', section: '3' }],
        },
      });
      // Unparenthesized mismatch returns not_found guiding bare number; parenthesized preserves #73.
      expect(finResults[7]).toMatchObject({
        status: 'not_found',
        found: false,
        stage: 'lookup',
        guidance: expect.stringContaining('550/2001'),
      });
      expect(finResults[8]).toMatchObject({ status: 'found', number: '550/2001' });

      const sweRun = await runToolContract(lookupCitationTool, {
        language: 'swe',
        citations: ['Arbetsavtalslagen 550/2001', 'Lag 550/2001', 'Fel lag 550/2001'],
      });
      expectTextParity(sweRun);
      expect(lookupCitationTool.output.parse(sweRun.structuredContent).results).toMatchObject([
        { status: 'found', number: '550/2001', uri: uri55Swe },
        { status: 'found', number: '550/2001', uri: uri55Swe },
        { status: 'not_found', stage: 'lookup', guidance: expect.stringContaining('550/2001') },
      ]);

      // All three statute tools accept dated and unparenthesized selectors through resolveStatute.
      const prov = await runToolContract(filawGetProvision, {
        statute: '26.1.2001/550',
        provisions: ['7:3'],
      });
      expectTextParity(prov);
      expect(prov.structuredContent).toMatchObject({ status: 'found', statute: '550/2001' });

      const stat = await runToolContract(filawGetStatute, {
        statute: 'Työsopimuslaki 550/2001',
        outline: 'chapters',
      });
      expectTextParity(stat);
      expect(stat.structuredContent).toMatchObject({ status: 'found', statute: '550/2001' });

      const amend = await runToolContract(filawListAmendments, {
        statute: 'Laki 550/2001',
      });
      expectTextParity(amend);
      expect(amend.structuredContent).toMatchObject({ status: 'found', statute: '550/2001' });
    } finally {
      http.restore();
    }
  });

  it('resolves court short names, L/VNA/ang., …L suffix, trailing parenthetical fallback, and batch case dedup (#101)', async () => {
    const vahl = `${statuteRoot}/1974/412/fin@20260001`;
    const perinta = `${statuteRoot}/1999/513/fin@20260001`;
    const julkisuus = `${statuteRoot}/1999/621/fin@20251079`;
    const tasaArvo = `${statuteRoot}/1986/609/fin@20250001`;
    const poliisi = `${statuteRoot}/2011/872/fin@20250001`;
    const vna = `${statuteRoot}/2014/713/fin@20240001`;
    const grann = `${statuteRoot}/1920/26/swe@20240001`;
    const hank1992 = `${statuteRoot}/1992/1505/fin@20060001`;
    const hank2007 = `${statuteRoot}/2007/348/fin@20160001`;
    const hank2016 = `${statuteRoot}/2016/1397/fin@20250001`;
    const tsl = `${statuteRoot}/2001/55/fin@20260412`;

    const metaForce = (inForce: boolean, from: string, to?: string) =>
      `<proprietary xmlns:finlex="http://data.finlex.fi/schema/finlex"><finlex:isInForce value="${inForce}"/><finlex:inForce><finlex:dateEntryIntoForce date="${from}"/></finlex:inForce>${
        to
          ? `<finlex:repealedBy><finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2020/1">1/2020</finlex:ref><finlex:inForce><finlex:dateEntryIntoForce date="${to}"/></finlex:inForce></finlex:statuteReference></finlex:repealedBy>`
          : ''
      }</proprietary>`;

    const docXml = (uri: string, title: string, meta = '') =>
      document(uri, `<preface><p><docTitle>${title}</docTitle></p></preface>`, { meta });

    const q = (s: string) => new URLSearchParams({ titleContains: s }).toString();
    const titleRoutes = (
      title: string,
      entries: { uri: string; xml: string; latestPath: string }[],
      lang: 'fin' | 'swe' = 'fin',
    ) => [
      {
        match: `${base + statuteRoot}/list?limit=10&langAndVersion=${lang}%40latest&sortBy=number&${q(title)}`,
        respond: () => Response.json(entries.map(({ uri }) => ({ akn_uri: uri }))),
      },
      {
        match: `${base + statuteRoot}?limit=10&langAndVersion=${lang}%40latest&sortBy=number&${q(title)}`,
        respond: () => page(...entries.map(({ xml }) => xml)),
      },
      ...(title.includes(' ')
        ? [
            {
              match: `${base}/akn/fi/act/statute/list?limit=10&langAndVersion=${lang}%40&sortBy=number&${q(title)}&categoryStatute=new-statute`,
              respond: () => Response.json([]),
            },
            ...(entries.length === 0
              ? [
                  {
                    match: `${base}/akn/fi/act/statute/list?limit=10&langAndVersion=${lang}%40&sortBy=number&${q(title)}`,
                    respond: () => Response.json([]),
                  },
                ]
              : []),
          ]
        : []),
      ...entries.map(({ latestPath, xml }) => ({
        match: base + latestPath,
        respond: () => new Response(xml),
      })),
    ];

    const http = stubFinlex([
      ...titleRoutes('Vahingonkorvauslaki', [
        {
          uri: vahl,
          xml: docXml(vahl, 'Vahingonkorvauslaki'),
          latestPath: `${statuteRoot}/1974/412/fin@latest`,
        },
      ]),
      ...titleRoutes('Laki saatavien perinnästä', [
        {
          uri: perinta,
          xml: docXml(perinta, 'Laki saatavien perinnästä'),
          latestPath: `${statuteRoot}/1999/513/fin@latest`,
        },
      ]),
      ...titleRoutes('Laki viranomaisten toiminnan julkisuudesta (julkisuuslaki)', []),
      ...titleRoutes('Laki viranomaisten toiminnan julkisuudesta', [
        {
          uri: julkisuus,
          xml: docXml(julkisuus, 'Laki viranomaisten toiminnan julkisuudesta'),
          latestPath: `${statuteRoot}/1999/621/fin@latest`,
        },
      ]),
      ...titleRoutes('Laki naisten ja miesten välisestä tasa-arvosta', [
        {
          uri: tasaArvo,
          xml: docXml(tasaArvo, 'Laki naisten ja miesten välisestä tasa-arvosta'),
          latestPath: `${statuteRoot}/1986/609/fin@latest`,
        },
      ]),
      ...titleRoutes('Poliisilaki', [
        {
          uri: poliisi,
          xml: docXml(poliisi, 'Poliisilaki'),
          latestPath: `${statuteRoot}/2011/872/fin@latest`,
        },
      ]),
      ...titleRoutes('poliisil', []),
      ...titleRoutes('Laki Työsopimuslaki', []),
      ...titleRoutes('Työsopimuslaki', [
        {
          uri: tsl,
          xml: docXml(tsl, 'Työsopimuslaki'),
          latestPath: `${statuteRoot}/2001/55/fin@latest`,
        },
      ]),
      ...titleRoutes('Valtioneuvoston asetus ympäristönsuojelusta', [
        {
          uri: vna,
          xml: docXml(vna, 'Valtioneuvoston asetus ympäristönsuojelusta'),
          latestPath: `${statuteRoot}/2014/713/fin@latest`,
        },
      ]),
      ...titleRoutes(
        'Lag angående vissa grannskapsförhållanden',
        [
          {
            uri: grann,
            xml: docXml(grann, 'Lag angående vissa grannskapsförhållanden'),
            latestPath: `${statuteRoot}/1920/26/swe@latest`,
          },
        ],
        'swe',
      ),
      ...titleRoutes('Laki julkisista hankinnoista ja käyttöoikeussopimuksista', [
        {
          uri: hank2016,
          xml: docXml(
            hank2016,
            'Laki julkisista hankinnoista ja käyttöoikeussopimuksista',
            metaForce(true, '2017-01-01'),
          ),
          latestPath: `${statuteRoot}/2016/1397/fin@latest`,
        },
      ]),
      ...titleRoutes('Laki julkisista hankinnoista', [
        {
          uri: hank1992,
          xml: docXml(
            hank1992,
            'Laki julkisista hankinnoista',
            metaForce(false, '1994-01-01', '2007-06-01'),
          ),
          latestPath: `${statuteRoot}/1992/1505/fin@latest`,
        },
        {
          uri: hank2007,
          xml: docXml(
            hank2007,
            'Laki julkisista hankinnoista',
            metaForce(false, '2007-06-01', '2017-01-01'),
          ),
          latestPath: `${statuteRoot}/2007/348/fin@latest`,
        },
      ]),
    ]);
    try {
      const finRun = await runToolContract(lookupCitationTool, {
        citations: [
          'VahL 2:1',
          'L saatavien perinnästä 4 §',
          'Julkisuuslaki 24 §',
          'julkisuuslain 24 §',
          'Tasa-arvoL 7 §',
          'Laki viranomaisten toiminnan julkisuudesta (julkisuuslaki) 24 §',
          'VNA ympäristönsuojelusta 1 §',
          'L TSL 7:3',
          'L 55/2001 7:3',
          'L Työsopimuslaki 7:3',
          'PoliisiL 1 §',
          'poliisil 1 §',
          'Hankintalaki 14 §',
        ],
      });
      expectTextParity(finRun);
      const finResults = lookupCitationTool.output.parse(finRun.structuredContent).results;
      expect(finResults[0]).toMatchObject({ status: 'found', number: '412/1974' });
      expect(finResults[1]).toMatchObject({ status: 'found', number: '513/1999' });
      expect(finResults[2]).toMatchObject({ status: 'found', number: '621/1999' });
      expect(finResults[3]).toMatchObject({ status: 'found', number: '621/1999' });
      expect(finResults[4]).toMatchObject({ status: 'found', number: '609/1986' });
      expect(finResults[5]).toMatchObject({ status: 'found', number: '621/1999' });
      expect(finResults[6]).toMatchObject({ status: 'found', number: '713/2014' });
      expect(finResults[7]).toMatchObject({ status: 'found', number: '55/2001' });
      expect(finResults[8]).toMatchObject({ status: 'found', number: '55/2001' });
      expect(finResults[9]).toMatchObject({ status: 'found', number: '55/2001' });
      // Batch dedup preserves case for …L so PoliisiL resolves while lowercase poliisil misses.
      expect(finResults[10]).toMatchObject({ status: 'found', number: '872/2011' });
      expect(finResults[11]).toMatchObject({ status: 'not_found', stage: 'lookup' });
      // Multi-title short name Hankintalaki returns 3 candidates with "match this name." wording.
      expect(finResults[12]).toMatchObject({
        status: 'ambiguous',
        guidance: expect.stringContaining('3 acts match this name.'),
        candidates: [{ number: '1397/2016' }, { number: '1505/1992' }, { number: '348/2007' }],
      });

      // Explicit asof disambiguates Hankintalaki to the single act in force on that date.
      const signal = new AbortController().signal;
      expect(
        await resolveStatute('Hankintalaki', 'consolidated', 'fin', signal, '2024-01-01'),
      ).toMatchObject({ status: 'found', number: '1397/2016' });
      expect(
        await resolveStatute('Hankintalain', 'consolidated', 'fin', signal, '2010-01-01'),
      ).toMatchObject({ status: 'found', number: '348/2007' });

      // Swedish L + ang. expansion
      const sweRun = await runToolContract(lookupCitationTool, {
        language: 'swe',
        citations: ['L ang. vissa grannskapsförhållanden 17 §'],
      });
      expectTextParity(sweRun);
      expect(lookupCitationTool.output.parse(sweRun.structuredContent).results[0]).toMatchObject({
        status: 'found',
        number: '26/1920',
      });

      // filaw_list_reference stays offline, preserves abbreviations shape, adds Swedish aliases & 21 short_names.
      const beforeRef = http.calls.length;
      const refRun = await runToolContract(listReferenceTool, {});
      expectTextParity(refRun);
      const refData = listReferenceTool.output.parse(refRun.structuredContent);
      expect(http.calls).toHaveLength(beforeRef);
      expect(refData.abbreviations).toHaveLength(6);
      expect(refData.abbreviations.find((a) => a.abbreviation === 'RL')?.aliases).toContain('SL');
      expect(refData.abbreviations.find((a) => a.abbreviation === 'OK')?.aliases).toContain('RB');
      expect(refData.abbreviations.find((a) => a.abbreviation === 'PL')?.aliases).toContain('GL');
      expect(refData.abbreviations.find((a) => a.abbreviation === 'OYL')?.aliases).toContain('ABL');
      expect(refData.abbreviations.find((a) => a.abbreviation === 'TSL')?.aliases).toContain(
        'ArbetsavtalsL',
      );
      expect(refData.short_names).toHaveLength(21);
      expect(refData.short_names.find((s) => s.name === 'Hankintalaki')?.titles).toEqual([
        'Laki julkisista hankinnoista ja käyttöoikeussopimuksista',
        'Laki julkisista hankinnoista',
      ]);
      const lint = validateDefinitions({ tools: [listReferenceTool, lookupCitationTool] });
      expect(lint.errors).toEqual([]);
      expect(lint.warnings).toEqual([]);
    } finally {
      http.restore();
    }
  });

  it('preserves v0.6.0 citation-grammar replay matrix and handles combined #97/#98/#99/#101 forms', () => {
    // 1. Collection prefixes
    expect(parseStatuteCitation('SK 55/2001 7:3')).toEqual({
      statute: '55/2001',
      collection: 'as_enacted',
      provisions: [{ chapter: '7', section: '3' }],
    });
    expect(parseStatuteCitation('L 55/2001 7:3')).toEqual({
      statute: '55/2001',
      collection: 'consolidated',
      provisions: [{ chapter: '7', section: '3' }],
    });
    expect(parseStatuteCitation('L TSL 7:3')).toEqual({
      statute: 'TSL',
      collection: 'consolidated',
      provisions: [{ chapter: '7', section: '3' }],
    });
    expect(parseStatuteCitation('L VahL 2:1')).toEqual({
      statute: 'VahL',
      collection: 'consolidated',
      provisions: [{ chapter: '2', section: '1' }],
    });
    expect(parseStatuteCitation('L saatavien perinnästä 4 §')).toEqual({
      statute: 'L saatavien perinnästä',
      collection: 'consolidated',
      provisions: [{ section: '4' }],
    });
    // 2. Combined #97 + #98 + #99 + #101 forms
    expect(
      parseStatuteCitation(
        'Luonnonsuojelulaki (SSK 20.12.1996/1096) 65 § (5/2009) 1 ja 2 momentti sekä 66 § 1 momentti',
      ),
    ).toEqual({
      statute: 'Luonnonsuojelulaki (SSK 20.12.1996/1096)',
      collection: 'consolidated',
      provisions: [
        { section: '65', subsection: 1 },
        { section: '65', subsection: 2 },
        { section: '66', subsection: 1 },
      ],
      amendingActs: ['5/2009'],
    });
    expect(
      parseStatuteCitation(
        'Laki porovahinkojen korvaamisesta (porovahinkolaki, 987/2011) 1 § 1 ja 2 kohta',
      ),
    ).toEqual({
      statute: 'Laki porovahinkojen korvaamisesta (porovahinkolaki, 987/2011)',
      collection: 'consolidated',
      provisions: [
        { section: '1', item: 1 },
        { section: '1', item: 2 },
      ],
    });
    expect(
      parseStatuteCitation(
        'Työsopimuslaki 26.1.2001/55 7 luku 3 § (22.12.2025/1390) 1 ja 2 momenttia',
      ),
    ).toEqual({
      statute: 'Työsopimuslaki 26.1.2001/55',
      collection: 'consolidated',
      provisions: [
        { chapter: '7', section: '3', subsection: 1 },
        { chapter: '7', section: '3', subsection: 2 },
      ],
      amendingActs: ['22.12.2025/1390'],
    });
    // 3. Detailed parse diagnosis: statute vs address misses
    expect(parseStatuteCitationDetailed('RL 24 luku 9 § 3')).toEqual({
      ok: false,
      reason: 'address',
    });
    expect(parseStatuteCitationDetailed('TSL 7:1–3')).toEqual({
      ok: false,
      reason: 'address',
    });
    expect(parseStatuteCitationDetailed('Direktiivi 2006/112/EY 9 §')).toEqual({
      ok: false,
      reason: 'statute',
    });
    expect(parseStatuteCitationDetailed('Työsopimuslaki 31.2.2001/55 7:3')).toEqual({
      ok: false,
      reason: 'statute',
    });
    expect(parseStatuteCitationDetailed('(55/2001) 7 luvun 2 §')).toEqual({
      ok: false,
      reason: 'statute',
    });
  });

  it('separates case-sensitive …L tokens with prefixes/parentheticals in lookup_citation batch dedup (V2-F6)', async () => {
    const poliisi = `${statuteRoot}/2011/872/fin@20250001`;
    const oyl = `${statuteRoot}/2006/624/fin@20260001`;
    const docXml = (uri: string, title: string) =>
      document(uri, `<preface><p><docTitle>${title}</docTitle></p></preface>`);
    const q = (s: string) => new URLSearchParams({ titleContains: s }).toString();
    const http = stubFinlex([
      {
        match: `${base + statuteRoot}/list?limit=10&langAndVersion=fin%40latest&sortBy=number&${q('Poliisilaki')}`,
        respond: () => Response.json([{ akn_uri: poliisi }]),
      },
      {
        match: `${base + statuteRoot}?limit=10&langAndVersion=fin%40latest&sortBy=number&${q('Poliisilaki')}`,
        respond: () => page(docXml(poliisi, 'Poliisilaki')),
      },
      {
        match: `${base + statuteRoot}/2011/872/fin@latest`,
        respond: () => new Response(docXml(poliisi, 'Poliisilaki')),
      },
      {
        match: `${base + statuteRoot}/list?limit=10&langAndVersion=fin%40latest&sortBy=number&${q('Osakeyhtiölaki')}`,
        respond: () => Response.json([{ akn_uri: oyl }]),
      },
      {
        match: `${base + statuteRoot}?limit=10&langAndVersion=fin%40latest&sortBy=number&${q('Osakeyhtiölaki')}`,
        respond: () => page(docXml(oyl, 'Osakeyhtiölaki')),
      },
      {
        match: `${base + statuteRoot}/2006/624/fin@latest`,
        respond: () => new Response(docXml(oyl, 'Osakeyhtiölaki')),
      },
      { match: /titleContains=/, respond: () => Response.json([]) },
    ]);
    try {
      const run = await runToolContract(lookupCitationTool, {
        citations: [
          'poliisil',
          'PoliisiL',
          'PoliisiL 1 §',
          'L poliisil',
          'L PoliisiL',
          'poliisil (vanha)',
          'PoliisiL (vanha)',
          'Osakeyhtiölaki',
          'osakeyhtiölaki',
        ],
      });
      expectTextParity(run);
      const { results } = lookupCitationTool.output.parse(run.structuredContent);
      expect(results.map((r) => (r.status === 'found' ? r.number : r.status))).toEqual([
        'not_found',
        '872/2011',
        '872/2011',
        'not_found',
        '872/2011',
        'not_found',
        '872/2011',
        '624/2006',
        '624/2006',
      ]);
      // Mixed-case ordinary titles still dedup to one /list call for Osakeyhtiölaki.
      const oylLists = http.calls.filter(
        ({ request }) =>
          request.url.includes('/statute-consolidated/list?') &&
          request.url.includes('titleContains=Osakeyhti'),
      );
      expect(oylLists).toHaveLength(1);
    } finally {
      http.restore();
    }
  });

  it('rejects EU/EC/EEC/Euratom and treaty prefixes (including nr/N:o/no./nro) at parse while keeping genuine Finnish and Swedish acts (V2-F7)', async () => {
    const rejected = [
      'Förordning (EG) nr 44/2001',
      'Förordning (EG) nr 44/2001 1 §',
      'Asetus (EU) nr 650/2012',
      'Asetus (EY) N:o 44/2001',
      'Asetus (ETY) N:o 3821/1985',
      'Förordning (EEG) nr 1408/1971',
      'Direktiivi (EU) 2016/680',
      'Komission täytäntöönpanoasetus (EU) N:o 123/2014',
      'Komission delegoitu asetus (EU) 2015/2446',
      'Kommissionens genomförandeförordning (EU) nr 123/2014',
      'Europaparlamentets och rådets förordning (EU) nr 650/2012',
      'Euroopan parlamentin ja neuvoston asetus (EU, Euratom) 2018/1046',
      'Asetus (Euratom) N:o 123/2014',
      'SopS 18/1990',
      'FördrS 18/1990',
      'SopS N:o 18/1990',
      'EU-asetus 650/2012',
      'EG-förordning 44/2001',
    ];
    const http = stubFinlex([]);
    try {
      const run = await runToolContract(lookupCitationTool, { citations: rejected });
      expectTextParity(run);
      const { results } = lookupCitationTool.output.parse(run.structuredContent);
      expect(results).toMatchObject(
        rejected.map((citation) => ({
          citation,
          status: 'not_found',
          found: false,
          stage: 'parse',
        })),
      );
      expect(http.calls).toHaveLength(0);
    } finally {
      http.restore();
    }

    // Positive controls: genuine Finnish/Swedish acts must STILL parse cleanly!
    const accepted = [
      ['Laki EU-ympäristömerkistä 832/2014', '832', '2014'],
      ['Valtioneuvoston asetus 123/2020', '123', '2020'],
      ['Asetus 123/2020', '123', '2020'],
      ['Förordning 123/2020', '123', '2020'],
      ['Statsrådets förordning 123/2020', '123', '2020'],
      [
        'Laki Euroopan unionin yhteisen kalastuspolitiikan kansallisesta täytäntöönpanosta 1048/2014',
        '1048',
        '2014',
      ],
    ] as const;
    for (const [text, number, year] of accepted) {
      expect(parsePrefixedStatute(text), text).toMatchObject({ number, year });
      expect(parseStatuteCitation(text), text).toEqual({
        statute: text,
        collection: 'consolidated',
      });
    }
  });
});

describe('new citation scanner linear timing (#97, #98, #99)', () => {
  it.each<[string, (size: number) => string, (text: string) => unknown]>([
    [
      'provision list repeated separators and numbers',
      (n) => `${'1, '.repeat(Math.ceil(n / 3)).slice(0, n)}x`,
      parseProvisionList,
    ],
    [
      'provision list unclosed amending parenthetical',
      (n) => `1 § ${'('.repeat(n)}509/2014`,
      parseProvisionList,
    ],
    [
      'provision list repeated whitespace without separator',
      (n) => `1 §${' '.repeat(n)}x`,
      parseProvisionList,
    ],
    [
      'provision list long line ending in break',
      (n) => `${'§1 x'.repeat(Math.ceil(n / 4)).slice(0, n)}\ny`,
      parseProvisionList,
    ],
    [
      'provision list line breaks throughout',
      (n) => `1 §${'  \r\n'.repeat(Math.ceil(n / 4)).slice(0, n)}1 momentti`,
      parseProvisionList,
    ],
    [
      'dated statute number repeated dots',
      (n) => `${'1.'.repeat(Math.ceil(n / 2)).slice(0, n)}2001/55`,
      parseDatedStatuteNumber,
    ],
    [
      'dated statute number long line ending in break',
      (n) => `${'§1 x'.repeat(Math.ceil(n / 4)).slice(0, n)}\ny`,
      parseDatedStatuteNumber,
    ],
    [
      'parenthesized statute unclosed openers',
      (n) => `Laki ${'('.repeat(n)}55/2001)`,
      parseParenthesizedStatute,
    ],
    [
      'parenthesized statute repeated commas inside parens',
      (n) => `Laki (${'a, '.repeat(Math.ceil(n / 3)).slice(0, n)}55/2001)`,
      parseParenthesizedStatute,
    ],
    [
      'parenthesized statute line breaks throughout',
      (n) => `Laki${'  \r\n'.repeat(Math.ceil(n / 4)).slice(0, n)}(55/2001)`,
      parseParenthesizedStatute,
    ],
    [
      'prefixed statute repeated spaces and words',
      (n) => `${'neuvoston '.repeat(Math.ceil(n / 10)).slice(0, n)}55/2001`,
      parsePrefixedStatute,
    ],
    [
      'prefixed statute line breaks throughout',
      (n) => `Laki${'  \r\n'.repeat(Math.ceil(n / 4)).slice(0, n)}55/2001`,
      parsePrefixedStatute,
    ],
    [
      'statute citation repeated numeric tokens before §',
      (n) => `${'a 1 '.repeat(Math.ceil(n / 4)).slice(0, n)}§`,
      parseStatuteCitationDetailed,
    ],
    [
      'treaty/EU prefix repeated openers with no closer',
      (n) => `${'('.repeat(n)}EU`,
      isTreatyOrEuPrefix,
    ],
    [
      'treaty/EU prefix nested openers',
      (n) => `${'('.repeat(Math.ceil(n / 2))}EU${')'.repeat(Math.floor(n / 2))}`,
      isTreatyOrEuPrefix,
    ],
    [
      'treaty/EU prefix overlapping multi-word prefixes',
      (n) => `${'komission delegoitu '.repeat(Math.ceil(n / 20)).slice(0, n)}asetus nr`,
      isTreatyOrEuPrefix,
    ],
    [
      'treaty/EU prefix long line ending in break',
      (n) => `${'§1 x'.repeat(Math.ceil(n / 4)).slice(0, n)}\ny`,
      isTreatyOrEuPrefix,
    ],
    [
      'treaty/EU prefix line breaks throughout',
      (n) => `${'  \r\n'.repeat(Math.ceil(n / 4)).slice(0, n)}asetus (EU) nr`,
      isTreatyOrEuPrefix,
    ],
  ])('scans %s in linear time', (_, make, scan) => expectLinearScan(make, scan), 0);
});
