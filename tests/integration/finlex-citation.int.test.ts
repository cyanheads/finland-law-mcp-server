/**
 * @fileoverview Finlex citation and reference contracts through the HTTP boundary.
 * @module tests/integration/finlex-citation.int.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createFetchMock, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { describe, expect, it } from 'vitest';
import { listReferenceTool } from '@/mcp-server/tools/definitions/filaw-list-reference.tool.js';
import { lookupCitationTool } from '@/mcp-server/tools/definitions/filaw-lookup-citation.tool.js';
import { parseAddress, parseDecisionCitation } from '@/services/finlex/citation-grammar.js';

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
  it.each([
    ['KKO:1930-II-255', 'KKO', 'precedent', '1930', 'II-255'],
    ['KKO:1981-II-81', 'KKO', 'precedent', '1981', 'II-81'],
    ['KKO:1986-II-6', 'KKO', 'precedent', '1986', 'II-6'],
    ['KHO 1960 I 2', 'KHO', 'precedent', '1960', 'I-2'],
    ['KHO:1950-II-367', 'KHO', 'precedent', '1950', 'II-367'],
    ['KHO:1985-A-II-80', 'KHO', 'precedent', '1985', 'A-II-80'],
    ['KHO:1995-A-1', 'KHO', 'precedent', '1995', 'A-1'],
    ['KKO 16/2024', 'KKO', 'other_decision', '2024', '16'],
    ['KHO 1.10.1946/2489', 'KHO', 'summary_archive', '1946', '2489'],
    ['TT 2025:1', 'TT', 'decision', '2025', '1'],
    ['MAO:1/2025', 'MAO', 'decision', '2025', '1'],
  ])('parses the published decision number %s', (citation, court, type, year, number) => {
    expect(parseDecisionCitation(citation)).toEqual({ court, type, year, number });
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
            guidance: 'Choose the exact statute number including its suffix from the candidates.',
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
});
