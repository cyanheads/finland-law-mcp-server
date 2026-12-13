/**
 * @fileoverview Finlex citation and reference contracts through the HTTP boundary.
 * @module tests/integration/finlex-citation.int.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createFetchMock, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { describe, expect, it, vi } from 'vitest';
import { getDecisionTool } from '@/mcp-server/tools/definitions/filaw-get-decision.tool.js';
import { filawGetProvision } from '@/mcp-server/tools/definitions/filaw-get-provision.tool.js';
import { listReferenceTool } from '@/mcp-server/tools/definitions/filaw-list-reference.tool.js';
import { lookupCitationTool } from '@/mcp-server/tools/definitions/filaw-lookup-citation.tool.js';
import {
  parseAddress,
  parseDecisionCitation,
  parseStatuteCitation,
} from '@/services/finlex/citation-grammar.js';
import { resolveStatute } from '@/services/finlex/identity.js';
import { documentPath } from '@/services/finlex/routes.js';
import { expression as document, stubFinlex } from './document-fixtures.js';
import { expectLinearScan } from './scan-timing.js';

const base = 'https://opendata.finlex.fi/finlex/avoindata/v1';
const statuteRoot = '/akn/fi/act/statute-consolidated';
const credit =
  'Lähde: Finlex, oikeusministeriö / Oikeusrekisterikeskus, CC BY 4.0. This server reformats Finlex material.';

function expectTextParity(run: Awaited<ReturnType<typeof runToolContract>>) {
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
          guidance: 'Use filaw_search_statutes with Finnish or Swedish title words.',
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
      { match: /documentNumber=731/, respond: Response.json([{ akn_uri: uri }]) },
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
    const http = stubFinlex([
      {
        match: `${base + statuteRoot}/list?limit=10&langAndVersion=fin%40latest&sortBy=number&titleContains=Kaksiosainen+testilaki`,
        respond: Response.json([{ akn_uri: older }, { akn_uri: newer }]),
      },
      {
        match: base + older,
        respond: new Response(
          document(older, body, {
            meta: metadata(
              false,
              '1971-01-01',
              '<repealedBy><statuteReference><ref href="/akn/fi/act/statute-consolidated/2001/777">777/2001</ref><inForce><dateEntryIntoForce date="2001-06-01"/></inForce></statuteReference></repealedBy>',
            ),
          }),
        ),
      },
      {
        match: base + newer,
        respond: new Response(document(newer, body, { meta: metadata(true, '2001-06-01') })),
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
    const http = stubFinlex([
      {
        match: `${base + statuteRoot}/list?limit=10&langAndVersion=fin%40latest&sortBy=number&titleContains=P%C3%A4iv%C3%A4%C3%A4+vailla`,
        respond: Response.json([{ akn_uri: first }, { akn_uri: second }]),
      },
      {
        match: base + first,
        respond: new Response(
          document(first, body, {
            meta: '<proprietary><isInForce value="false"/><inForce><dateEntryIntoForce date="1890-01-01"/></inForce></proprietary>',
          }),
        ),
      },
      {
        match: base + second,
        respond: new Response(
          document(second, body, {
            meta: '<proprietary><isInForce value="true"/><inForce><dateEntryIntoForce date="1990-01-01"/></inForce></proprietary>',
          }),
        ),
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
      expect(http.calls).toHaveLength(3);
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
        match: `${base}/akn/fi/act/statute/list?limit=10&langAndVersion=swe%40&sortBy=number&startYear=2001&endYear=2001&documentNumber=55`,
        respond: Response.json([{ akn_uri: statute }]),
      },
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
      expect(http.calls).toHaveLength(6);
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
          match: `${list}?limit=10&lastSeen=${encodeURIComponent(boundary ?? '')}&langAndVersion=fin%40latest&sortBy=number&${filter}`,
          respond: Response.json([{ akn_uri: second }, { akn_uri: unmatched }]),
        },
        { match: base + first, respond: expression(first, 'Rikoslaki') },
        { match: base + second, respond: expression(second, 'RIKOSLAKI') },
        {
          match: base + unmatched,
          respond:
            citation === '39/1889'
              ? new Response(null, { status: 404 })
              : expression(unmatched, 'Rikoslain muutos'),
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
              { number: '39-001/1889', uri: first, title: 'Rikoslaki' },
              { number: '39-101/1889', uri: second, title: 'RIKOSLAKI' },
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
