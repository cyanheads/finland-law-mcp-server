/**
 * @fileoverview Search tool contracts over Finlex list and expression responses.
 * @module tests/integration/finlex-search.int.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { filawGetStatute } from '@/mcp-server/tools/definitions/filaw-get-statute.tool.js';
import { searchDecisionsTool } from '@/mcp-server/tools/definitions/filaw-search-decisions.tool.js';
import { searchGovernmentProposalsTool } from '@/mcp-server/tools/definitions/filaw-search-government-proposals.tool.js';
import { searchStatutesTool } from '@/mcp-server/tools/definitions/filaw-search-statutes.tool.js';
import {
  base,
  courtRoot,
  expectTextParity,
  expression,
  page,
  proposalRoot,
  stubFinlex,
} from './document-fixtures.js';

let http: ReturnType<typeof stubFinlex>;
beforeEach(() => {
  http = stubFinlex();
});
afterEach(() => http.restore());

describe('Finlex search contracts', () => {
  it('classifies the same statute expression consistently in search and detail', async () => {
    const root = '/akn/fi/act/statute';
    const collection = 'as_enacted';
    const title = '<preface><docTitle>Testilaki</docTitle></preface>';
    const mark = 'xmlns:finlex="http://data.finlex.fi/schema/finlex" finlex:contentAbsent="true"';
    const rows = [
      { body: '', hasText: false },
      { body: '<body>   </body>', hasText: false },
      { body: '<body contentAbsent="true"><p>Paikkamerkki.</p></body>', hasText: false },
      { body: `<body ${mark}><p>Paikkamerkki.</p></body>`, hasText: false },
      { body: '<body><p>Paikkamerkki.</p></body>', act: 'contentAbsent="true"', hasText: false },
      { body: '<body><p>Paikkamerkki.</p></body>', act: mark, hasText: false },
      {
        body: '<body><section><contentAbsent/><p>Paikkamerkki.</p></section></body>',
        hasText: false,
      },
      { body: '<body><p>Julkaistu teksti.</p></body>', hasText: true },
    ].map(({ body, act, hasText }, index) => {
      const number = 201 + index;
      const uri = `${root}/2004/${number}/fin@`;
      const xml = expression(uri, title + body).replace(
        '<act name="main">',
        act ? `<act name="main" ${act}>` : '<act name="main">',
      );
      return { number, uri, xml, hasText };
    });
    const filters = 'limit=10&langAndVersion=fin%40&sortBy=number';
    http.route(
      {
        match: `${base + root}/list?${filters}`,
        respond: Response.json(rows.map(({ uri }) => ({ akn_uri: uri }))),
      },
      { match: `${base + root}?${filters}`, respond: page(...rows.map(({ xml }) => xml)) },
      { match: /\/statute\/list\?.*&documentNumber=/, respond: Response.json([]) },
      { match: /\/2004\/20[1-8]\/swe@$/, respond: new Response(null, { status: 404 }) },
      { match: /\/statute-foreign-language-translation\/list\?/, respond: Response.json([]) },
    );
    const search = await runToolContract(searchStatutesTool, { collection, limit: 10 });
    expectTextParity(search);
    const data = searchStatutesTool.output.parse(search.structuredContent);
    expect
      .soft(data.items.map(({ uri, has_text }) => ({ uri, has_text })))
      .toEqual(rows.map(({ uri, hasText }) => ({ uri, has_text: hasText })));
    for (const { number, uri, hasText } of rows) {
      const detail = await runToolContract(filawGetStatute, {
        statute: `${number}/2004`,
        collection,
      });
      expectTextParity(detail);
      expect(detail.structuredContent).toMatchObject({
        status: hasText ? 'found' : 'title_only',
        expression_uri: uri,
        title_fin: 'Testilaki',
        source_credit: expect.stringContaining('CC BY 4.0'),
        ...(hasText
          ? { unnumbered_text: `${base + uri}/main.akn` }
          : { guidance: expect.stringContaining('serves the title only') }),
      });
    }
    expect(data.source).toContain('CC BY 4.0');
  });

  it('keeps proposal list order, prefers XML, and fetches a missing expression', async () => {
    const older = `${proposalRoot}/2000/8/fin@`;
    const newer = `${proposalRoot}/2001/1/fin@`;
    const exact = base + newer;
    const partial = `${proposalRoot}/2001/2/fin@`;
    const url = base + proposalRoot;
    const filters = 'limit=2&langAndVersion=fin%40&sortBy=number&titleContains=ty%C3%B6';
    const since = '2000-01-01T00:00:00Z';
    const withCutoff = filters.replace(
      '&titleContains=',
      '&publishedSince=2000-01-01T00%3A00%3A00Z&titleContains=',
    );
    const next = `${withCutoff}&lastSeen=${encodeURIComponent(newer)}`;
    const pdf = '<mainBody><componentRef src="main.pdf"/></mainBody>';
    http.route(
      {
        match: `${url}/list?${withCutoff}`,
        respond: Response.json([
          { akn_uri: older, status: 'MODIFIED' },
          { akn_uri: exact, status: 'NEW' },
        ]),
      },
      {
        match: `${url}?${withCutoff}`,
        respond: page(
          expression(newer, '<mainBody><p>Published text</p></mainBody>'),
          expression(newer, pdf, { format: 'pdf' }),
        ),
      },
      { match: base + older, respond: new Response(expression(older, pdf, { format: 'pdf' })) },
      {
        match: `${url}/list?${next}`,
        respond: Response.json([{ akn_uri: partial, status: 'UNRECOGNIZED' }]),
      },
      { match: `${url}?${next}`, respond: page(expression(partial, '<mainBody/>')) },
    );

    const input = { title: 'työ', published_since: since, limit: 2 };
    const first = await runToolContract(searchGovernmentProposalsTool, input);
    expectTextParity(first);
    const data = searchGovernmentProposalsTool.output.parse(first.structuredContent);
    expect(
      data.items.map(({ uri, number, text_availability, change_status }) => ({
        uri,
        number,
        text_availability,
        change_status,
      })),
    ).toEqual([
      { uri: older, number: 'HE 8/2000', text_availability: 'pdf_only', change_status: 'MODIFIED' },
      { uri: newer, number: 'HE 1/2001', text_availability: 'xml', change_status: 'NEW' },
    ]);
    expect(data.next_cursor).toEqual(expect.any(String));

    const second = await runToolContract(searchGovernmentProposalsTool, {
      ...input,
      cursor: data.next_cursor,
    });
    expectTextParity(second);
    expect(searchGovernmentProposalsTool.output.parse(second.structuredContent)).toMatchObject({
      items: [{ uri: partial, text_availability: 'unknown' }],
      limit: 2,
    });
    const partialData = searchGovernmentProposalsTool.output.parse(second.structuredContent);
    expect(partialData.next_cursor).toBeUndefined();
    expect(partialData.items[0]?.change_status).toBeUndefined();

    const invalid = await runToolContract(searchGovernmentProposalsTool, {
      ...input,
      language: 'swe',
      cursor: data.next_cursor,
    });
    expect(invalid.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.ValidationError },
    });
    expect(JSON.stringify(invalid.content)).toContain('preceding page of this search');
    expect(http.calls).toHaveLength(5);
  });

  it('persists a capitalized decision keyword through a full page and an empty continuation', async () => {
    const uri = '/akn/fi/judgment/supreme-court-precedent/2020/40/fin@';
    const url = base + courtRoot;
    const filter = 'limit=1&langAndVersion=fin%40&sortBy=number';
    http.route(
      { match: `${url}/list?${filter}&keyword=ty%C3%B6`, respond: Response.json([]) },
      {
        match: `${url}/list?${filter}&keyword=Ty%C3%B6`,
        respond: Response.json([{ akn_uri: uri, status: 'NEW' }]),
      },
      {
        match: `${url}?${filter}&keyword=Ty%C3%B6`,
        respond: page(
          expression(
            uri,
            '<header><docNumber>KKO:2020:40</docNumber></header><judgmentBody><introduction><p>Ensimmäinen kappale.</p><p>Toinen kappale.</p></introduction></judgmentBody>',
            {
              meta: '<classification><keyword showAs="Työ"/></classification>',
              work: '<FRBRalias name="ecli" value="ECLI:FI:KKO:2020:40"/><FRBRdate name="dateIssued" date="2020-04-01"/>',
            },
          ),
        ),
      },
      {
        match: `${url}/list?${filter}&lastSeen=${encodeURIComponent(uri)}&keyword=Ty%C3%B6`,
        respond: Response.json([]),
      },
    );
    const input = { court: 'KKO', keyword: 'työ', limit: 1 } as const;
    const first = await runToolContract(searchDecisionsTool, input);
    expectTextParity(first);
    const data = searchDecisionsTool.output.parse(first.structuredContent);
    expect(data.items).toEqual([
      {
        uri,
        number: 'KKO:2020:40',
        ecli: 'ECLI:FI:KKO:2020:40',
        date: '2020-04-01',
        keywords: ['Työ'],
        first_paragraph: 'Ensimmäinen kappale.',
      },
    ]);
    expect(JSON.stringify(first.structuredContent)).toContain('capitalizing its first letter');
    expect(JSON.stringify(first.content)).toContain('capitalizing its first letter');

    const last = await runToolContract(searchDecisionsTool, { ...input, cursor: data.next_cursor });
    expectTextParity(last);
    expect(last.structuredContent).toMatchObject({ items: [], limit: 1 });
    expect(searchDecisionsTool.output.parse(last.structuredContent).next_cursor).toBeUndefined();
    expect(JSON.stringify(last.structuredContent)).toContain('no further matches');
    expect(JSON.stringify(last.content)).toContain('no further matches');
    expect(http.calls).toHaveLength(4);
  });

  it('clamps statute pages and forwards type and force filters while preserving stub metadata', async () => {
    const root = '/akn/fi/act/statute-consolidated';
    const uri = `${root}/2003/76/fin@20260103`;
    const remaining = Array.from(
      { length: 9 },
      (_, index) => `${root}/2003/${77 + index}/fin@20260103`,
    );
    const filter =
      'limit=10&langAndVersion=fin%40latest&sortBy=number&titleContains=Ty%C3%B6&typeStatute=act&isInForce=false';
    http.route(
      {
        match: `${base + root}/list?${filter}`,
        respond: Response.json([uri, ...remaining].map((akn_uri) => ({ akn_uri }))),
      },
      {
        match: `${base + root}?${filter}`,
        respond: page(
          expression(
            uri,
            '<preface><docTitle>Työlaki</docTitle></preface><body contentAbsent="true"/>',
            {
              meta: '<references><TLCConcept eId="act" showAs="Laki"/></references><proprietary><typeStatute refersTo="#act"/><isInForce value="false"/></proprietary>',
            },
          ),
          ...remaining.map((item) => expression(item, '<body><p>Lain teksti.</p></body>')),
        ),
      },
    );
    const result = await runToolContract(searchStatutesTool, {
      title: 'Työ',
      statute_type: 'Laki',
      in_force: false,
      limit: 19,
    });
    expectTextParity(result);
    const data = searchStatutesTool.output.parse(result.structuredContent);
    expect(data.limit).toBe(10);
    expect(data.next_cursor).toEqual(expect.any(String));
    expect(data.items.map((item) => item.uri)).toEqual([uri, ...remaining]);
    expect(data.items[0]).toEqual({
      number: '76/2003',
      uri,
      title: 'Työlaki',
      has_text: false,
      is_in_force: false,
      type: 'Laki',
      latest_served_version: '20260103',
      keywords: [],
    });
    expect(data.items.slice(1).every((item) => item.has_text)).toBe(true);
    expect(JSON.stringify(result.structuredContent)).toContain('clamped to 10');
    expect(JSON.stringify(result.content)).toContain('clamped to 10');
    expect(JSON.stringify(result.structuredContent)).toContain('title-only records');
    expect(JSON.stringify(result.content)).toContain('title-only records');
    expect(http.calls).toHaveLength(2);
  });

  it('rejects incompatible filters and reversed years before contacting Finlex', async () => {
    const [statute, decision, years] = await Promise.all([
      runToolContract(searchStatutesTool, { collection: 'as_enacted', in_force: false }),
      runToolContract(searchDecisionsTool, { court: 'KKO', type: 'summary_archive' }),
      runToolContract(searchGovernmentProposalsTool, { start_year: 2025, end_year: 2024 }),
    ]);
    for (const [result, reason, hint] of [
      [statute, 'unsupported_in_force_filter', 'Omit in_force or set collection to consolidated.'],
      [
        decision,
        'unsupported_decision_type',
        'Use KHO for summary_archive or select precedent or other_decision.',
      ],
    ] as const) {
      expect(result).toMatchObject({
        isError: true,
        structuredContent: {
          error: {
            code: JsonRpcErrorCode.ValidationError,
            data: { reason, recovery: { hint } },
          },
        },
      });
      expect(JSON.stringify(result.content)).toContain(hint);
    }
    const yearMessage = 'start_year must be less than or equal to end_year';
    expect(years).toMatchObject({
      isError: true,
      structuredContent: {
        error: {
          code: JsonRpcErrorCode.ValidationError,
          message: expect.stringContaining(yearMessage),
        },
      },
    });
    expect(JSON.stringify(years.content)).toContain(yearMessage);
    const invalidLimit = await runToolContract(searchStatutesTool, { limit: 0 });
    expect(invalidLimit).toMatchObject({
      isError: true,
      structuredContent: { error: { code: JsonRpcErrorCode.InvalidParams } },
    });
    expect(JSON.stringify(invalidLimit.content)).toContain('limit');
    expect(http.calls).toHaveLength(0);
  });

  it('rejects a continuation that repeats its boundary and a listed expression that disappears', async () => {
    const uri = `${proposalRoot}/2002/11/fin@`;
    const missing = `${proposalRoot}/2002/12/fin@`;
    const url = base + proposalRoot;
    const filter = 'limit=1&langAndVersion=fin%40&sortBy=number';
    http.route(
      { match: `${url}/list?${filter}`, respond: Response.json([{ akn_uri: uri }]) },
      { match: `${url}?${filter}`, respond: page(expression(uri, '<mainBody/>')) },
      {
        match: `${url}/list?${filter}&lastSeen=${encodeURIComponent(uri)}`,
        respond: Response.json([{ akn_uri: uri }]),
      },
      {
        match: `${url}/list?${filter}&titleContains=missing`,
        respond: Response.json([{ akn_uri: missing }]),
      },
      { match: `${url}?${filter}&titleContains=missing`, respond: page() },
      { match: base + missing, respond: new Response(null, { status: 404 }) },
    );
    const full = await runToolContract(searchGovernmentProposalsTool, { limit: 1 });
    expectTextParity(full);
    const { next_cursor: cursor } = searchGovernmentProposalsTool.output.parse(
      full.structuredContent,
    );
    expect(cursor).toEqual(expect.any(String));
    const repeated = await runToolContract(searchGovernmentProposalsTool, { limit: 1, cursor });
    const disappeared = await runToolContract(searchGovernmentProposalsTool, {
      limit: 1,
      title: 'missing',
    });
    for (const [result, message] of [
      [repeated, 'Finlex search pagination did not advance.'],
      [disappeared, 'Finlex listed an expression that could not be retrieved.'],
    ] as const) {
      expect(result).toMatchObject({ isError: true, structuredContent: { error: { message } } });
      expect(JSON.stringify(result.content)).toContain(message);
    }
    expect(http.calls).toHaveLength(6);
  });

  it('provides collection-specific recovery for empty initial searches', async () => {
    const statute = '/akn/fi/act/statute-consolidated';
    http.route(
      {
        match: `${base + statute}/list?limit=5&langAndVersion=fin%40latest&sortBy=number`,
        respond: Response.json([]),
      },
      {
        match: `${base + proposalRoot}/list?limit=5&langAndVersion=fin%40&sortBy=number`,
        respond: Response.json([]),
      },
      {
        match: `${base + courtRoot}/list?limit=5&langAndVersion=fin%40&sortBy=number`,
        respond: Response.json([]),
      },
    );
    const statutes = await runToolContract(searchStatutesTool, {});
    const proposals = await runToolContract(searchGovernmentProposalsTool, {});
    const decisions = await runToolContract(searchDecisionsTool, { court: 'KKO' });
    for (const [result, hint] of [
      [statutes, 'filaw_lookup_citation'],
      [proposals, 'filaw_get_statute'],
      [decisions, 'filaw_get_decision'],
    ] as const) {
      expectTextParity(result);
      expect(result.structuredContent).toMatchObject({ items: [], limit: 5 });
      expect(JSON.stringify(result.structuredContent)).toContain(hint);
      expect(JSON.stringify(result.content)).toContain(hint);
    }
    expect(http.calls).toHaveLength(3);
  });

  it('does not poison getDocument cache when an as_enacted statute search page ends on a PDF manifestation', async () => {
    const root = '/akn/fi/act/statute';
    const uri = `${root}/2025/391/fin@`;
    const filters = 'limit=1&langAndVersion=fin%40&sortBy=number&startYear=2025&endYear=2025';
    const pdfStub = expression(
      uri,
      '<preface><docTitle>Testiasetus</docTitle></preface><body><componentRef src="main.pdf"/></body>',
      { format: 'pdf' },
    );
    const fullXml = expression(
      uri,
      '<preface><docTitle>Testiasetus</docTitle></preface><body><section><num>1 §</num><p>Julkaistu teksti.</p></section></body>',
    );
    http.route(
      { match: `${base + root}/list?${filters}`, respond: Response.json([{ akn_uri: uri }]) },
      { match: `${base + root}?${filters}`, respond: page(pdfStub) },
      { match: base + uri, respond: new Response(fullXml) },
      { match: /\/statute\/list\?.*&documentNumber=/, respond: Response.json([]) },
      { match: `${base + root}/2025/391/swe@`, respond: new Response(null, { status: 404 }) },
      { match: /\/statute-foreign-language-translation\/list\?/, respond: Response.json([]) },
    );

    const search = await runToolContract(searchStatutesTool, {
      collection: 'as_enacted',
      start_year: 2025,
      end_year: 2025,
      limit: 1,
    });
    expectTextParity(search);
    expect(http.calls).toHaveLength(2);

    const detail = await runToolContract(filawGetStatute, {
      statute: '391/2025',
      collection: 'as_enacted',
    });
    expectTextParity(detail);
    expect(detail.structuredContent).toMatchObject({
      status: 'found',
      expression_uri: uri,
      title_fin: 'Testiasetus',
    });
    expect(http.calls.some(({ request }) => request.url === base + uri)).toBe(true);
  });
});
