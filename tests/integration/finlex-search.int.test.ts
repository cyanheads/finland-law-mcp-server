/**
 * @fileoverview Search tool contracts over Finlex list and expression responses.
 * @module tests/integration/finlex-search.int.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { validateDefinitions } from '@cyanheads/mcp-ts-core/linter';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getDecisionTool } from '@/mcp-server/tools/definitions/filaw-get-decision.tool.js';
import { getGovernmentProposalTool } from '@/mcp-server/tools/definitions/filaw-get-government-proposal.tool.js';
import { filawGetStatute } from '@/mcp-server/tools/definitions/filaw-get-statute.tool.js';
import { listReferenceTool } from '@/mcp-server/tools/definitions/filaw-list-reference.tool.js';
import { searchDecisionsTool } from '@/mcp-server/tools/definitions/filaw-search-decisions.tool.js';
import { searchGovernmentProposalsTool } from '@/mcp-server/tools/definitions/filaw-search-government-proposals.tool.js';
import { searchStatutesTool } from '@/mcp-server/tools/definitions/filaw-search-statutes.tool.js';
import {
  blankAsUndefined,
  blankBoolean,
  blankNumber,
  blankPositiveDate,
  blankStringArray,
} from '@/mcp-server/tools/definitions/input-helpers.js';
import { collectionUrl, finlexPageUrl } from '@/services/finlex/routes.js';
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
        page_url: 'https://www.finlex.fi/fi/oikeuskaytanto/korkein-oikeus/ennakkopaatokset/2020/40',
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
      page_url: 'https://www.finlex.fi/fi/lainsaadanto/2003/76',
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
    const searchData = searchStatutesTool.output.parse(search.structuredContent);
    expect(searchData.items).toHaveLength(1);
    expect(searchData.items[0]?.has_text).toBeUndefined();
    expect(Object.hasOwn(searchData.items[0] ?? {}, 'has_text')).toBe(false);
    expect(searchData.notices).toBeUndefined();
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

  it('characterizes real contentAbsent XML rows and direct getDocument PDF-only rows as has_text: false with title-only notice', async () => {
    const consolidatedRoot = '/akn/fi/act/statute-consolidated';
    const titleOnlyUri = `${consolidatedRoot}/2003/24/fin@`;
    // Grounded in live Finlex capture for consolidated 24/2003 (FRBRformat="xml", <hcontainer name="contentAbsent"/>).
    const liveTitleOnlyXml = `<akomaNtoso xmlns="http://docs.oasis-open.org/legaldocml/ns/akn/3.0" xmlns:finlex="http://data.finlex.fi/schema/finlex"><act contains="multipleVersions" name="main"><meta><identification source="#organization_fi.finlex"><FRBRWork><FRBRuri value="/akn/fi/act/statute-consolidated/2003/24"/><FRBRnumber value="24"/></FRBRWork><FRBRExpression><FRBRuri value="${titleOnlyUri}"/><FRBRversionNumber value="20030024"/><FRBRlanguage language="fin"/></FRBRExpression><FRBRManifestation><FRBRformat value="xml"/></FRBRManifestation></identification><references source="#organization_fi.finlex"><TLCConcept eId="decree" href="/akn/ontology/concept/statute/type-statute.decree" showAs="Asetus"/></references><proprietary source="#organization_fi.finlex"><finlex:typeStatute refersTo="#decree"/><finlex:isInForce value="true"/></proprietary></meta><preface><p><docNumber>24/2003</docNumber><docTitle>Valtioneuvoston asetus vuonna 2003 kertyvien työnantajan sosiaaliturvamaksujen jakautumasta</docTitle></p></preface><body><hcontainer name="contentAbsent"/></body></act></akomaNtoso>`;
    const consFilters =
      'limit=1&langAndVersion=fin%40latest&sortBy=number&startYear=2003&endYear=2003';
    http.route(
      {
        match: `${base + consolidatedRoot}/list?${consFilters}`,
        respond: Response.json([{ akn_uri: titleOnlyUri }]),
      },
      {
        match: `${base + consolidatedRoot}?${consFilters}`,
        respond: page(liveTitleOnlyXml),
      },
    );

    const consRun = await runToolContract(searchStatutesTool, {
      collection: 'consolidated',
      start_year: 2003,
      end_year: 2003,
      limit: 1,
    });
    expectTextParity(consRun);
    const consData = searchStatutesTool.output.parse(consRun.structuredContent);
    expect(consData.items).toEqual([
      {
        number: '24/2003',
        uri: titleOnlyUri,
        page_url: 'https://www.finlex.fi/fi/lainsaadanto/2003/24',
        title:
          'Valtioneuvoston asetus vuonna 2003 kertyvien työnantajan sosiaaliturvamaksujen jakautumasta',
        type: 'Asetus',
        is_in_force: true,
        keywords: [],
        has_text: false,
      },
    ]);
    expect(consData.notices).toEqual([expect.stringContaining('title-only records')]);
    expect(http.calls).toHaveLength(2);
  });

  it('omits has_text without extra fetches or title-only notice for page-sourced PDF stubs, while keeping confirmed false rows', async () => {
    const root = '/akn/fi/act/statute';
    const uri1 = `${root}/2025/1/fin@`;
    const uri2 = `${root}/2025/2/fin@`;
    const uri3 = `${root}/2025/3/fin@`;
    const uri4 = `${root}/2025/4/fin@`;
    const uri5 = `${root}/2025/5/fin@`;
    // Grounded in live Finlex capture for as_enacted 3/2025 page PDF stub and full XML expression.
    const livePdfStub3 = `<akomaNtoso xmlns="http://docs.oasis-open.org/legaldocml/ns/akn/3.0" xmlns:finlex="http://data.finlex.fi/schema/finlex"><act contains="originalVersion" name="main"><meta><identification source="#organization_fi.finlex"><FRBRWork><FRBRuri value="/akn/fi/act/statute/2025/3"/><FRBRnumber value="3"/></FRBRWork><FRBRExpression><FRBRuri value="${uri3}"/><FRBRlanguage language="fin"/></FRBRExpression><FRBRManifestation><FRBRformat value="pdf"/></FRBRManifestation></identification><references source="#organization_fi.finlex"><TLCConcept eId="decision" href="/akn/ontology/concept/statute/type-statute.decision" showAs="Päätös"/></references><proprietary source="#organization_fi.finlex"><finlex:typeStatute refersTo="#decision"/></proprietary></meta><preface><p><docNumber>3/2025</docNumber><docTitle>Verohallinnon päätös yksityisten apteekkien liikevaihdon keskiarvosta vuonna 2023</docTitle></p></preface><body><componentRef showAs="main.pdf" src="main.pdf"/></body></act></akomaNtoso>`;
    const liveXml3 = `<akomaNtoso xmlns="http://docs.oasis-open.org/legaldocml/ns/akn/3.0" xmlns:finlex="http://data.finlex.fi/schema/finlex"><act contains="originalVersion" name="main"><meta><identification source="#organization_fi.finlex"><FRBRWork><FRBRuri value="/akn/fi/act/statute/2025/3"/><FRBRnumber value="3"/></FRBRWork><FRBRExpression><FRBRuri value="${uri3}"/><FRBRlanguage language="fin"/></FRBRExpression><FRBRManifestation><FRBRformat value="xml"/></FRBRManifestation></identification><references source="#organization_fi.finlex"><TLCConcept eId="decision" href="/akn/ontology/concept/statute/type-statute.decision" showAs="Päätös"/></references><proprietary source="#organization_fi.finlex"><finlex:typeStatute refersTo="#decision"/></proprietary></meta><preface><p><docNumber>3/2025</docNumber><docTitle>Verohallinnon päätös yksityisten apteekkien liikevaihdon keskiarvosta vuonna 2023</docTitle></p></preface><body><section eId="sec_1"><num>1 §</num><subsection eId="sec_1__subsec_1"><content><p>Yksityisten apteekkien liikevaihdon keskiarvo on 4 200 000 euroa.</p></content></subsection></section></body></act></akomaNtoso>`;
    const limit5Filters = 'limit=5&langAndVersion=fin%40&sortBy=number&startYear=2025&endYear=2025';
    http.route(
      {
        match: `${base + root}/list?${limit5Filters}`,
        respond: Response.json([uri1, uri2, uri3, uri4, uri5].map((akn_uri) => ({ akn_uri }))),
      },
      {
        // Page carries 5 manifestations: 1 (pdf+xml), 2 (pdf+xml), 3 (trailing pdf stub only).
        match: `${base + root}?${limit5Filters}`,
        respond: page(
          expression(
            uri1,
            '<preface><docTitle>Säädös 1</docTitle></preface><body><componentRef src="main.pdf"/></body>',
            {
              format: 'pdf',
            },
          ),
          expression(
            uri1,
            '<preface><docTitle>Säädös 1</docTitle></preface><body><p>Teksti 1.</p></body>',
          ),
          expression(
            uri2,
            '<preface><docTitle>Säädös 2</docTitle></preface><body><componentRef src="main.pdf"/></body>',
            {
              format: 'pdf',
            },
          ),
          expression(
            uri2,
            '<preface><docTitle>Säädös 2</docTitle></preface><body><p>Teksti 2.</p></body>',
          ),
          livePdfStub3,
        ),
      },
      {
        match: base + uri4,
        respond: new Response(
          expression(
            uri4,
            '<preface><docTitle>Säädös 4</docTitle></preface><body><p>Teksti 4.</p></body>',
          ),
        ),
      },
      {
        match: base + uri5,
        respond: new Response(
          expression(
            uri5,
            '<preface><docTitle>Säädös 5</docTitle></preface><body><p>Teksti 5.</p></body>',
          ),
        ),
      },
      { match: base + uri3, respond: new Response(liveXml3) },
      { match: /\/statute\/list\?.*&documentNumber=/, respond: Response.json([]) },
      { match: `${base + root}/2025/3/swe@`, respond: new Response(null, { status: 404 }) },
      { match: /\/statute-foreign-language-translation\/list\?/, respond: Response.json([]) },
    );

    const search5 = await runToolContract(searchStatutesTool, {
      collection: 'as_enacted',
      start_year: 2025,
      end_year: 2025,
      limit: 5,
    });
    expectTextParity(search5);
    const data5 = searchStatutesTool.output.parse(search5.structuredContent);
    expect(data5.items.map(({ number, has_text }) => ({ number, has_text }))).toEqual([
      { number: '1/2025', has_text: true },
      { number: '2/2025', has_text: true },
      { number: '3/2025', has_text: undefined },
      { number: '4/2025', has_text: true },
      { number: '5/2025', has_text: true },
    ]);
    expect(Object.hasOwn(data5.items[2] ?? {}, 'has_text')).toBe(false);
    expect(data5.items[2]).toMatchObject({
      number: '3/2025',
      uri: uri3,
      title: 'Verohallinnon päätös yksityisten apteekkien liikevaihdon keskiarvosta vuonna 2023',
      type: 'Päätös',
    });
    expect(data5.notices).toBeUndefined();
    // 4 requests: /list, XML page, getDocument(4/2025), getDocument(5/2025); zero extra fetch for 3/2025.
    expect(http.calls).toHaveLength(4);
    expect(http.calls.some(({ request }) => request.url === base + uri3)).toBe(false);

    // Follow-up detail read fetches full XML for 3/2025 cleanly.
    const detail3 = await runToolContract(filawGetStatute, {
      statute: '3/2025',
      collection: 'as_enacted',
    });
    expectTextParity(detail3);
    expect(detail3.structuredContent).toMatchObject({
      status: 'found',
      expression_uri: uri3,
      title_fin:
        'Verohallinnon päätös yksityisten apteekkien liikevaihdon keskiarvosta vuonna 2023',
    });

    // Mixed page: page-sourced PDF stub (omitted) + real contentAbsent XML (false) + normal XML (true) + direct getDocument PDF-only (false).
    const mixStart = http.calls.length;
    const mixFilters = 'limit=4&langAndVersion=fin%40&sortBy=number&startYear=2024&endYear=2024';
    const mixPdfPage = `${root}/2024/10/fin@`;
    const mixAbsentXml = `${root}/2024/11/fin@`;
    const mixTextXml = `${root}/2024/12/fin@`;
    const mixDirectPdf = `${root}/2024/13/fin@`;
    http.route(
      {
        match: `${base + root}/list?${mixFilters}`,
        respond: Response.json(
          [mixPdfPage, mixAbsentXml, mixTextXml, mixDirectPdf].map((akn_uri) => ({ akn_uri })),
        ),
      },
      {
        match: `${base + root}?${mixFilters}`,
        respond: page(
          expression(
            mixPdfPage,
            '<preface><docTitle>Sivu-PDF</docTitle></preface><body><componentRef src="main.pdf"/></body>',
            { format: 'pdf' },
          ),
          expression(
            mixAbsentXml,
            '<preface><docTitle>Otsikkotieto</docTitle></preface><body><hcontainer name="contentAbsent"/></body>',
          ),
          expression(
            mixTextXml,
            '<preface><docTitle>Tekstilaki</docTitle></preface><body><p>Sisältöä.</p></body>',
          ),
        ),
      },
      {
        match: base + mixDirectPdf,
        respond: new Response(
          expression(
            mixDirectPdf,
            '<preface><docTitle>Suora PDF</docTitle></preface><body><componentRef src="main.pdf"/></body>',
            { format: 'pdf' },
          ),
        ),
      },
    );

    const mixed = await runToolContract(searchStatutesTool, {
      collection: 'as_enacted',
      start_year: 2024,
      end_year: 2024,
      limit: 4,
    });
    expectTextParity(mixed);
    const mixedData = searchStatutesTool.output.parse(mixed.structuredContent);
    expect(mixedData.items.map(({ number, has_text }) => ({ number, has_text }))).toEqual([
      { number: '10/2024', has_text: undefined },
      { number: '11/2024', has_text: false },
      { number: '12/2024', has_text: true },
      { number: '13/2024', has_text: false },
    ]);
    expect(Object.hasOwn(mixedData.items[0] ?? {}, 'has_text')).toBe(false);
    expect(mixedData.notices).toEqual([expect.stringContaining('title-only records')]);
    // 3 requests: /list, XML page, and direct getDocument for 13/2024 (zero fetch for 10/2024).
    expect(http.calls.slice(mixStart)).toHaveLength(3);
    expect(
      http.calls.slice(mixStart).some(({ request }) => request.url === base + mixPdfPage),
    ).toBe(false);
  });

  it('paginates recently_changed across shared timestamps, forwards issued_on, and binds both to the cursor', async () => {
    const p1 = `${proposalRoot}/2026/70/fin@`;
    const p2 = `${proposalRoot}/2026/355/fin@`;
    const p3 = `${proposalRoot}/2026/174/fin@`;
    const sharedModified = '2026-12-23T11:05:58+02:00';
    const nextModified = '2026-12-18T07:44:19+02:00';
    const url = base + proposalRoot;
    const baseQuery = 'limit=2&langAndVersion=fin%40&sortBy=modified&dateIssued=2026-12-23';
    const page2Query = `${baseQuery}&lastSeen=${encodeURIComponent(p2)}&lastSeenModified=${encodeURIComponent(sharedModified)}`;
    http.route(
      {
        match: `${url}/list?${baseQuery}`,
        respond: Response.json([
          { akn_uri: base + p1, modified: sharedModified, status: 'MODIFIED' },
          { akn_uri: base + p2, modified: sharedModified, status: 'NEW' },
        ]),
      },
      {
        match: `${url}?${baseQuery}`,
        respond: page(
          expression(
            p1,
            '<preface><docTitle>Esitys 70</docTitle></preface><mainBody><p>A</p></mainBody>',
          ),
          expression(
            p2,
            '<preface><docTitle>Esitys 355</docTitle></preface><mainBody><p>B</p></mainBody>',
          ),
        ),
      },
      {
        match: `${url}/list?${page2Query}`,
        respond: Response.json([
          { akn_uri: base + p3, modified: nextModified, status: 'MODIFIED' },
        ]),
      },
      {
        match: `${url}?${page2Query}`,
        respond: page(
          expression(
            p3,
            '<preface><docTitle>Esitys 174</docTitle></preface><mainBody><p>C</p></mainBody>',
          ),
        ),
      },
    );

    const first = await runToolContract(searchGovernmentProposalsTool, {
      order: 'recently_changed',
      issued_on: '2026-12-23',
      limit: 2,
    });
    expectTextParity(first);
    const firstData = searchGovernmentProposalsTool.output.parse(first.structuredContent);
    expect(
      firstData.items.map(({ uri, page_url, modified }) => ({ uri, page_url, modified })),
    ).toEqual([
      {
        uri: p1,
        page_url: 'https://www.finlex.fi/fi/hallituksen-esitykset/2026/70',
        modified: sharedModified,
      },
      {
        uri: p2,
        page_url: 'https://www.finlex.fi/fi/hallituksen-esitykset/2026/355',
        modified: sharedModified,
      },
    ]);
    expect(firstData.next_cursor).toEqual(expect.any(String));

    const orderChanged = await runToolContract(searchGovernmentProposalsTool, {
      order: 'number',
      issued_on: '2026-12-23',
      limit: 2,
      cursor: firstData.next_cursor,
    });
    expect(orderChanged.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.ValidationError, data: { reason: 'cursor_mismatch' } },
    });

    const dateChanged = await runToolContract(searchGovernmentProposalsTool, {
      order: 'recently_changed',
      issued_on: '2026-12-22',
      limit: 2,
      cursor: firstData.next_cursor,
    });
    expect(dateChanged.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.ValidationError, data: { reason: 'cursor_mismatch' } },
    });

    const second = await runToolContract(searchGovernmentProposalsTool, {
      order: 'recently_changed',
      issued_on: '2026-12-23',
      limit: 2,
      cursor: firstData.next_cursor,
    });
    expectTextParity(second);
    const secondData = searchGovernmentProposalsTool.output.parse(second.structuredContent);
    expect(secondData.items).toMatchObject([
      {
        uri: p3,
        page_url: 'https://www.finlex.fi/fi/hallituksen-esitykset/2026/174',
        modified: nextModified,
      },
    ]);
    expect(secondData.next_cursor).toBeUndefined();
    expect(http.calls).toHaveLength(4);
  });

  it('supports recently_changed and issued_on on statute and decision searches with page_url and modified', async () => {
    const statuteRoot = '/akn/fi/act/statute-consolidated';
    const statuteUri = `${statuteRoot}/2001/55/fin@20260412`;
    const statuteMod = '2026-10-16T13:47:36+03:00';
    const statuteQuery =
      'limit=1&langAndVersion=fin%40latest&sortBy=modified&dateIssued=2001-01-26';
    const decisionUri = `${courtRoot}/2024/12/fin@`;
    const decisionMod = '2026-05-12T10:15:00+03:00';
    const decisionQuery = 'limit=1&langAndVersion=fin%40&sortBy=modified&dateIssued=2024-02-13';
    http.route(
      {
        match: `${base + statuteRoot}/list?${statuteQuery}`,
        respond: Response.json([{ akn_uri: base + statuteUri, modified: statuteMod }]),
      },
      {
        match: `${base + statuteRoot}?${statuteQuery}`,
        respond: page(
          expression(
            statuteUri,
            '<preface><docTitle>Työsopimuslaki</docTitle></preface><body><p>Laki.</p></body>',
          ),
        ),
      },
      {
        match: `${base + courtRoot}/list?${decisionQuery}`,
        respond: Response.json([{ akn_uri: base + decisionUri, modified: decisionMod }]),
      },
      {
        match: `${base + courtRoot}?${decisionQuery}`,
        respond: page(
          expression(decisionUri, '<header><docNumber>KKO:2024:12</docNumber></header>', {
            work: '<FRBRdate name="dateIssued" date="2024-02-13"/>',
          }),
        ),
      },
    );

    const statuteRun = await runToolContract(searchStatutesTool, {
      order: 'recently_changed',
      issued_on: '2001-01-26',
      limit: 1,
    });
    expectTextParity(statuteRun);
    const statuteData = searchStatutesTool.output.parse(statuteRun.structuredContent);
    expect(statuteData.items).toMatchObject([
      {
        number: '55/2001',
        uri: statuteUri,
        page_url: 'https://www.finlex.fi/fi/lainsaadanto/2001/55',
        modified: statuteMod,
      },
    ]);
    expect(statuteData.next_cursor).toEqual(expect.any(String));

    const decisionRun = await runToolContract(searchDecisionsTool, {
      court: 'KKO',
      order: 'recently_changed',
      issued_on: '2024-02-13',
      limit: 1,
    });
    expectTextParity(decisionRun);
    const decisionData = searchDecisionsTool.output.parse(decisionRun.structuredContent);
    expect(decisionData.items).toMatchObject([
      {
        uri: decisionUri,
        page_url: 'https://www.finlex.fi/fi/oikeuskaytanto/korkein-oikeus/ennakkopaatokset/2024/12',
        number: 'KKO:2024:12',
        date: '2024-02-13',
        modified: decisionMod,
      },
    ]);
    expect(decisionData.next_cursor).toEqual(expect.any(String));
    expect(http.calls).toHaveLength(4);
  });

  it('rejects impossible issued_on dates pre-I/O and rejects missing modified on recently_changed full pages', async () => {
    for (const badDate of ['2026-02-30', '0000-01-01', '2026-13-01']) {
      const rejected = await runToolContract(searchStatutesTool, { issued_on: badDate });
      expect(rejected).toMatchObject({
        isError: true,
        structuredContent: { error: { code: JsonRpcErrorCode.InvalidParams } },
      });
    }
    expect(http.calls).toHaveLength(0);

    const uri = '/akn/fi/act/statute-consolidated/2018/1329/fin@20261194';
    http.route({
      match: `${base}/akn/fi/act/statute-consolidated/list?limit=1&langAndVersion=fin%40latest&sortBy=modified`,
      respond: Response.json([{ akn_uri: base + uri }]),
    });
    const missingMod = await runToolContract(searchStatutesTool, {
      order: 'recently_changed',
      limit: 1,
    });
    expect(missingMod).toMatchObject({
      isError: true,
      structuredContent: {
        error: {
          code: JsonRpcErrorCode.SerializationError,
          data: { reason: 'unexpected_source_shape' },
        },
      },
    });
    expect(http.calls).toHaveLength(1);
  });

  it('propagates modified on diary_number decision searches without adding modified to read schemas', async () => {
    const uri = `${courtRoot}/2024/12/fin@`;
    const modified = '2026-05-12T10:15:00+03:00';
    http.route(
      {
        match: `${base + courtRoot}/list?limit=5&langAndVersion=fin%40&sortBy=number&diaryNumber=S2023%2F12`,
        respond: Response.json([{ akn_uri: base + uri, modified }]),
      },
      {
        match: base + uri,
        respond: new Response(
          expression(uri, '<header><docNumber>KKO:2024:12</docNumber></header>', {
            work: '<FRBRalias name="diaryNumber" value="S2023/12"/><FRBRdate name="dateIssued" date="2024-02-13"/>',
          }),
        ),
      },
    );
    const run = await runToolContract(searchDecisionsTool, {
      court: 'KKO',
      diary_number: 'S2023/12',
    });
    expectTextParity(run);
    const data = searchDecisionsTool.output.parse(run.structuredContent);
    expect(data.items[0]).toMatchObject({
      uri,
      page_url: 'https://www.finlex.fi/fi/oikeuskaytanto/korkein-oikeus/ennakkopaatokset/2024/12',
      date: '2024-02-13',
      modified,
    });
    // Shared read schemas must not carry modified.
    const decisionFound = getDecisionTool.output.shape.decisions.element.options[1];
    expect(Object.hasOwn(decisionFound.shape, 'modified')).toBe(false);
    const proposalOutline = getGovernmentProposalTool.output.shape.result.options[1];
    expect(Object.hasOwn(proposalOutline.shape, 'modified')).toBe(false);
  });

  it('treats blank, whitespace, and null optional search inputs as unset while preserving spelled values and rejecting invalid ones', async () => {
    const statuteRoot = '/akn/fi/act/statute-consolidated';
    http.route(
      {
        match: `${base + statuteRoot}/list?limit=5&langAndVersion=fin%40latest&sortBy=number`,
        respond: Response.json([]),
      },
      {
        match: `${base + statuteRoot}/list?limit=10&langAndVersion=swe%40latest&sortBy=number&startYear=2020&endYear=2024&isInForce=true`,
        respond: Response.json([]),
      },
      {
        match: `${base + courtRoot}/list?limit=5&langAndVersion=fin%40&sortBy=number`,
        respond: Response.json([]),
      },
      {
        match: `${base + proposalRoot}/list?limit=5&langAndVersion=fin%40&sortBy=number`,
        respond: Response.json([]),
      },
    );

    for (const blank of ['', '   ', null]) {
      const statuteRun = await runToolContract(searchStatutesTool, {
        language: blank,
        order: blank,
        start_year: blank,
        end_year: blank,
        issued_on: blank,
        published_since: blank,
        limit: blank,
        collection: blank,
        category: blank,
        statute_type: blank,
        in_force: blank,
        title: blank,
        keyword: blank,
      } as Record<string, unknown>);
      expectTextParity(statuteRun);
      expect(statuteRun.isError).toBeFalsy();
      expect(statuteRun.structuredContent).toMatchObject({ items: [], limit: 5 });

      const decisionRun = await runToolContract(searchDecisionsTool, {
        court: 'KKO',
        language: blank,
        order: blank,
        type: blank,
        start_year: blank,
        end_year: blank,
        issued_on: blank,
        published_since: blank,
        limit: blank,
        keyword: blank,
        diary_number: blank,
      } as never);
      expect(decisionRun.isError).toBeFalsy();

      const proposalRun = await runToolContract(searchGovernmentProposalsTool, {
        language: blank,
        order: blank,
        start_year: blank,
        end_year: blank,
        issued_on: blank,
        published_since: blank,
        limit: blank,
        title: blank,
      } as Record<string, unknown>);
      expect(proposalRun.isError).toBeFalsy();
    }

    // Spelled numbers and booleans still parse.
    const spelled = await runToolContract(searchStatutesTool, {
      language: 'swe',
      start_year: '2020',
      end_year: '2024',
      limit: '50',
      in_force: 'true',
    } as Record<string, unknown>);
    expect(spelled.isError).toBeFalsy();
    expect(spelled.structuredContent).toMatchObject({ items: [], limit: 10 });

    // Invalid nonblank inputs still reject with InvalidParams and zero HTTP calls.
    const callsBefore = http.calls.length;
    for (const bad of [
      { limit: '01' },
      { limit: '0' },
      { start_year: 'abc' },
      { in_force: 'yes' },
      { order: 'newest' },
      { collection: 'unknown' },
      { category: 'bad_cat' },
      { language: 'eng' },
    ]) {
      const rejected = await runToolContract(searchStatutesTool, bad as Record<string, unknown>);
      expect(rejected).toMatchObject({
        isError: true,
        structuredContent: { error: { code: JsonRpcErrorCode.InvalidParams } },
      });
    }
    const badDecisionType = await runToolContract(searchDecisionsTool, {
      court: 'KKO',
      type: 'bogus',
    });
    expect(badDecisionType).toMatchObject({
      isError: true,
      structuredContent: { error: { code: JsonRpcErrorCode.InvalidParams } },
    });
    expect(http.calls).toHaveLength(callsBefore);
  });

  it('documents recently_changed order, issued_on, and Finnish proposal vp suffix in filaw_list_reference', async () => {
    const run = await runToolContract(listReferenceTool, {});
    expectTextParity(run);
    const data = listReferenceTool.output.parse(run.structuredContent);
    expect(data.search.order).toContain('recently_changed');
    expect(data.search.order).toContain('issued_on');
    expect(data.search.order).toContain('modified');
    expect(data.numbering).toContainEqual(
      expect.objectContaining({
        kind: 'government proposal',
        example: 'HE 157/2000 vp',
      }),
    );
    expect(data.numbering).toContainEqual(
      expect.objectContaining({
        kind: 'Swedish government proposal',
        example: 'RP 158/2025 rd',
      }),
    );
  });

  it('rejects unsupported sortBy values in collectionUrl while allowing number and modified', () => {
    expect(
      collectionUrl('statute-consolidated', { sortBy: 'modified', dateIssued: '2001-01-26' }, true)
        .search,
    ).toBe('?sortBy=modified&dateIssued=2001-01-26');
    expect(
      collectionUrl(
        'government-proposal',
        { sortBy: 'modified', lastSeenModified: '2026-12-23T11:05:58+02:00' },
        false,
      ).search,
    ).toBe('?sortBy=modified&lastSeenModified=2026-12-23T11%3A05%3A58%2B02%3A00');
    expect(() => collectionUrl('statute-consolidated', { sortBy: 'title' }, true)).toThrow(
      'number and modified',
    );
  });

  it('maps all 20 Finnish and Swedish Finlex page URLs, special numbers, work URIs, and rejects translations', () => {
    const cases: readonly [string, string][] = [
      [
        '/akn/fi/act/statute-consolidated/2001/55/fin@20260412',
        'https://www.finlex.fi/fi/lainsaadanto/2001/55',
      ],
      [
        '/akn/fi/act/statute-consolidated/2001/55/swe@latest',
        'https://www.finlex.fi/sv/lagstiftning/2001/55',
      ],
      [
        '/akn/fi/act/statute/2026/412/fin@',
        'https://www.finlex.fi/fi/lainsaadanto/saadoskokoelma/2026/412',
      ],
      [
        '/akn/fi/act/statute/2026/412/swe@',
        'https://www.finlex.fi/sv/lagstiftning/forfattningssamling/2026/412',
      ],
      [
        '/akn/fi/doc/government-proposal/2025/199/fin@',
        'https://www.finlex.fi/fi/hallituksen-esitykset/2025/199',
      ],
      [
        '/akn/fi/doc/government-proposal/2025/199/swe@',
        'https://www.finlex.fi/sv/regeringspropositioner/2025/199',
      ],
      [
        '/akn/fi/judgment/supreme-court-precedent/2024/12/fin@',
        'https://www.finlex.fi/fi/oikeuskaytanto/korkein-oikeus/ennakkopaatokset/2024/12',
      ],
      [
        '/akn/fi/doc/supreme-court-precedent/2024/12/swe@',
        'https://www.finlex.fi/sv/rattspraxis/hogsta-domstolen/prejudikat/2024/12',
      ],
      [
        '/akn/fi/judgment/supreme-court-other-decision/2023/1061/fin@',
        'https://www.finlex.fi/fi/oikeuskaytanto/korkein-oikeus/muut-paatokset/2023/1061',
      ],
      [
        '/akn/fi/doc/supreme-court-other-decision/2023/1061/swe@',
        'https://www.finlex.fi/sv/rattspraxis/hogsta-domstolen/andra-avgoranden/2023/1061',
      ],
      [
        '/akn/fi/judgment/supreme-administrative-court-precedent/2023/62/fin@',
        'https://www.finlex.fi/fi/oikeuskaytanto/korkein-hallinto-oikeus/ennakkopaatokset/2023/62',
      ],
      [
        '/akn/fi/doc/supreme-administrative-court-precedent/2023/62/swe@',
        'https://www.finlex.fi/sv/rattspraxis/hogsta-forvaltningsdomstolen/prejudikat/2023/62',
      ],
      [
        '/akn/fi/judgment/supreme-administrative-court-other-decision/2023/120/fin@',
        'https://www.finlex.fi/fi/oikeuskaytanto/korkein-hallinto-oikeus/muut-paatokset/2023/120',
      ],
      [
        '/akn/fi/doc/supreme-administrative-court-other-decision/2023/120/swe@',
        'https://www.finlex.fi/sv/rattspraxis/hogsta-forvaltningsdomstolen/andra-beslut/2023/120',
      ],
      [
        '/akn/fi/judgment/supreme-administrative-court-decision-summary/2021/H1157/fin@',
        'https://www.finlex.fi/fi/oikeuskaytanto/korkein-hallinto-oikeus/lyhyet-ratkaisuselosteet/2021/H1157',
      ],
      [
        '/akn/fi/doc/supreme-administrative-court-decision-summary/2021/H1157/swe@',
        'https://www.finlex.fi/sv/rattspraxis/hogsta-forvaltningsdomstolen/korta-referat/2021/H1157',
      ],
      [
        '/akn/fi/judgment/labour-court-decision/2024/5/fin@',
        'https://www.finlex.fi/fi/oikeuskaytanto/tyotuomioistuin/2024/5',
      ],
      [
        '/akn/fi/doc/labour-court-decision/2024/5/swe@',
        'https://www.finlex.fi/sv/rattspraxis/arbetsdomstolen/2024/5',
      ],
      [
        '/akn/fi/judgment/market-court-decision/2021/H244/fin@',
        'https://www.finlex.fi/fi/oikeuskaytanto/markkinaoikeus/2021/H244',
      ],
      [
        '/akn/fi/doc/market-court-decision/2021/H244/swe@',
        'https://www.finlex.fi/sv/rattspraxis/marknadsdomstolen/2021/H244',
      ],
    ];
    for (const [uri, expected] of cases) {
      expect(finlexPageUrl(uri)).toBe(expected);
      expect(finlexPageUrl(base + uri)).toBe(expected);
    }

    // Legacy and suffixed identifiers preserve exact year/number segments.
    expect(finlexPageUrl('/akn/fi/act/statute-consolidated/1889/39-001/fin@')).toBe(
      'https://www.finlex.fi/fi/lainsaadanto/1889/39-001',
    );
    expect(finlexPageUrl('/akn/fi/judgment/supreme-court-precedent/1981/II-81/fin@')).toBe(
      'https://www.finlex.fi/fi/oikeuskaytanto/korkein-oikeus/ennakkopaatokset/1981/II-81',
    );
    expect(
      finlexPageUrl('/akn/fi/judgment/supreme-administrative-court-precedent/1985/A-II-80/swe@'),
    ).toBe(
      'https://www.finlex.fi/sv/rattspraxis/hogsta-forvaltningsdomstolen/prejudikat/1985/A-II-80',
    );
    expect(finlexPageUrl('/akn/fi/judgment/supreme-court-precedent/1975/I-1/fin@')).toBe(
      'https://www.finlex.fi/fi/oikeuskaytanto/korkein-oikeus/ennakkopaatokset/1975/I-1',
    );

    // Expression URI language wins over a fallback language argument.
    expect(finlexPageUrl('/akn/fi/judgment/supreme-court-precedent/2024/12/swe@', 'fin')).toBe(
      'https://www.finlex.fi/sv/rattspraxis/hogsta-domstolen/prejudikat/2024/12',
    );

    // Work-level Statute Book URIs require an explicit language.
    expect(finlexPageUrl('/akn/fi/act/statute/2026/412')).toBeUndefined();
    expect(finlexPageUrl('/akn/fi/act/statute/2026/412', 'fin')).toBe(
      'https://www.finlex.fi/fi/lainsaadanto/saadoskokoelma/2026/412',
    );
    expect(finlexPageUrl('/akn/fi/act/statute/2026/412', 'swe')).toBe(
      'https://www.finlex.fi/sv/lagstiftning/forfattningssamling/2026/412',
    );
    expect(finlexPageUrl('/akn/fi/act/statute/1889/39-001', 'fin')).toBe(
      'https://www.finlex.fi/fi/lainsaadanto/saadoskokoelma/1889/39-001',
    );

    // Translations, untrusted hosts, and malformed URIs return undefined.
    expect(
      finlexPageUrl('/akn/fi/act/statute-foreign-language-translation/2001/55/eng@'),
    ).toBeUndefined();
    expect(
      finlexPageUrl('/akn/fi/act/statute-foreign-language-translation/2001/55/fin@'),
    ).toBeUndefined();
    expect(finlexPageUrl('https://evil.example/akn/fi/act/statute/2001/55/fin@')).toBeUndefined();
    expect(finlexPageUrl('/akn/fi/act/statute/2026/412\n', 'fin')).toBeUndefined();
    expect(finlexPageUrl('/akn/fi/doc/unknown/2026/1/fin@')).toBeUndefined();
  });

  it('coerces spelled arrays/numbers/booleans in input helpers and emits native JSON Schema without anyOf bloat', () => {
    const arr = blankStringArray(
      z
        .array(z.enum(['decision', 'motivation']))
        .min(1)
        .optional(),
    );
    expect(arr.parse('')).toBeUndefined();
    expect(arr.parse('   ')).toBeUndefined();
    expect(arr.parse('decision')).toEqual(['decision']);
    expect(arr.parse('["decision","motivation"]')).toEqual(['decision', 'motivation']);
    expect(arr.safeParse([]).success).toBe(false);
    expect(arr.safeParse('decision,motivation').success).toBe(false);
    expect(arr.safeParse('decision\nmotivation').success).toBe(false);
    expect(arr.safeParse('{"a":1}').success).toBe(false);
    expect(arr.safeParse('[invalid').success).toBe(false);

    const num = blankNumber(z.number().int().positive().optional());
    expect(num.parse('')).toBeUndefined();
    expect(num.parse('   ')).toBeUndefined();
    expect(num.parse('50')).toBe(50);
    expect(num.safeParse('01').success).toBe(false);
    expect(num.safeParse('0').success).toBe(false);
    expect(num.safeParse('-0').success).toBe(false);
    expect(num.safeParse('1e2').success).toBe(false);

    const flag = blankBoolean(z.boolean().optional());
    expect(flag.parse('')).toBeUndefined();
    expect(flag.parse('   ')).toBeUndefined();
    expect(flag.parse('true')).toBe(true);
    expect(flag.parse('false')).toBe(false);
    expect(flag.safeParse('TRUE').success).toBe(false);

    const dt = blankPositiveDate;
    expect(dt.parse('')).toBeUndefined();
    expect(dt.parse('   ')).toBeUndefined();
    expect(dt.parse('2024-02-29')).toBe('2024-02-29');
    expect(dt.safeParse('2026-02-29').success).toBe(false);
    expect(dt.safeParse('0000-01-01').success).toBe(false);

    const enumField = blankAsUndefined(z.enum(['a', 'b']).default('a'));
    expect(enumField.parse('')).toBe('a');
    expect(enumField.parse('   ')).toBe('a');
    expect(enumField.parse('b')).toBe('b');

    // Verify all owned tools emit clean native JSON Schema with zero anyOf bloat and pass lint:mcp cleanly.
    const ownedTools = [
      searchStatutesTool,
      searchDecisionsTool,
      searchGovernmentProposalsTool,
      listReferenceTool,
    ];
    for (const def of ownedTools) {
      const schema = z.toJSONSchema(def.input, { io: 'input', target: 'draft-2020-12' });
      expect(JSON.stringify(schema)).not.toContain('anyOf');
    }
    const lint = validateDefinitions({ tools: ownedTools });
    expect(lint.errors).toEqual([]);
    expect(lint.warnings).toEqual([]);
  });
});
