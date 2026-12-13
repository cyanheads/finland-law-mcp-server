/** @fileoverview Finlex discovery and proposal outline contracts across the HTTP boundary. */
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getGovernmentProposalTool } from '@/mcp-server/tools/definitions/filaw-get-government-proposal.tool.js';
import { listReferenceTool } from '@/mcp-server/tools/definitions/filaw-list-reference.tool.js';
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

describe('Proposal discovery', () => {
  it.each([
    [199, 200, 'application/pdf', 'pdf_only', 'Finlex supplies this proposal as a PDF.'],
    [198, 200, 'text/html', 'text_unavailable', 'Finlex PDF availability could not be confirmed.'],
  ])(
    'probes an unidentified PDF for proposal %s',
    async (number, status, type, outcome, notice) => {
      const uri = `${proposalRoot}/2025/${number}/swe@`;
      const pdf = `${base}${uri}/main.pdf`;
      http.route(
        { match: base + uri, respond: new Response(expression(uri, '<mainBody/>')) },
        { match: pdf, respond: new Response(null, { status, headers: { 'Content-Type': type } }) },
      );
      const result = await runToolContract(getGovernmentProposalTool, {
        proposal: `HE ${number}/2025`,
        language: 'swe',
      });
      expectTextParity(result);
      expect(result.structuredContent).toMatchObject({
        result: {
          status: outcome,
          notice,
          text_availability: outcome === 'pdf_only' ? 'pdf_only' : 'unknown',
        },
      });
      const data = getGovernmentProposalTool.output.parse(result.structuredContent).result;
      expect('url' in data ? data.url : undefined).toBe(outcome === 'pdf_only' ? pdf : undefined);
      expect(http.calls).toHaveLength(2);
    },
  );

  it('propagates cancellation during the availability probe', async () => {
    const uri = `${proposalRoot}/2025/197/swe@`;
    const caller = new AbortController();
    http.route(
      { match: base + uri, respond: new Response(expression(uri, '<mainBody/>')) },
      {
        match: `${base}${uri}/main.pdf`,
        respond: () => {
          caller.abort(new DOMException('Proposal caller stopped', 'AbortError'));
          return new Response(null, { status: 404 });
        },
      },
    );
    const result = await runToolContract(
      getGovernmentProposalTool,
      { proposal: 'HE 197/2025', language: 'swe' },
      { context: { signal: caller.signal } },
    );
    expect(result.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.RequestCancelled },
    });
    expect(JSON.stringify(result.content)).toContain('Proposal caller stopped');
  });

  it('reports the archive floor only after the older expression is missing', async () => {
    http.route({
      match: `${base}${proposalRoot}/1980/1/fin@`,
      respond: new Response(null, { status: 404 }),
    });
    const missing = await runToolContract(getGovernmentProposalTool, { proposal: 'HE 1/1980' });
    expectTextParity(missing);
    expect(missing.structuredContent).toMatchObject({
      result: { status: 'not_found', guidance: expect.stringContaining('1992') },
    });
    expect(http.calls).toHaveLength(1);
    const reference = await runToolContract(listReferenceTool, {});
    expectTextParity(reference);
    expect(reference.structuredContent).toMatchObject({
      coverage: expect.arrayContaining([
        expect.stringContaining('proposal archive starts in 1992'),
      ]),
    });
  });

  it('filters the original outline by depth and strict ancestry across a level reset', async () => {
    const proposal = 'HE 18/2006';
    const uri = `${proposalRoot}/2006/18/fin@`;
    const body =
      '<mainBody><hcontainer><heading>Group</heading><content><tblock><num>2.</num><heading>Branch</heading><tblock><heading>Leaf</heading><p>Text.</p></tblock></tblock></content></hcontainer><section><heading>Neighbor</heading></section></mainBody>';
    http.route({ match: base + uri, respond: new Response(expression(uri, body)) });
    const outline = async (
      filters: { max_level?: number; parent?: string; part?: string } = {},
    ) => {
      const result = await runToolContract(getGovernmentProposalTool, { proposal, ...filters });
      expectTextParity(result);
      const data = getGovernmentProposalTool.output.parse(result.structuredContent).result;
      if (data.status !== 'outline') throw new Error('Expected an outline');
      return data.headings;
    };
    const full = await outline();
    expect(full.map(({ selector, level }) => [selector, level])).toEqual([
      ['heading-1', 1],
      ['heading-2', 1],
      ['heading-3', 2],
      ['heading-4', 1],
    ]);
    expect(await outline({ max_level: 1 })).toEqual([full[0], full[1], full[3]]);
    expect(await outline({ parent: 'heading-1' })).toEqual([full[1], full[2]]);
    expect(await outline({ parent: 'heading-1', max_level: 1, part: ' ' })).toEqual([full[1]]);
    expect(await outline({ parent: 'heading-3' })).toEqual([]);
    for (const [params, reason, hint] of [
      [{ parent: 'heading-99' }, 'unknown_outline_parent', 'Omit parent'],
      [{ parent: 'heading-1', part: 'heading-2' }, 'outline_filters_with_part', 'Omit part'],
    ] as const) {
      const result = await runToolContract(getGovernmentProposalTool, { proposal, ...params });
      expect(result.structuredContent).toMatchObject({
        error: { data: { reason, recovery: { hint: expect.stringContaining(hint) } } },
      });
      expect(JSON.stringify(result.content)).toContain(hint);
    }
    const invalid = await runToolContract(getGovernmentProposalTool, { proposal, max_level: 0 });
    expect(invalid.isError).toBe(true);
    expect(http.calls).toHaveLength(1);
  });

  it('reports unknown on a page-sourced proposal PDF manifestation and fetches real XML on read', async () => {
    const cutUri = `${proposalRoot}/2025/891/fin@`;
    const bothUri = `${proposalRoot}/2025/892/fin@`;
    const url = base + proposalRoot;
    const limit1 =
      'limit=1&langAndVersion=fin%40&sortBy=number&startYear=2025&endYear=2025&titleContains=ty%C3%B6sopimuslain';
    const limit5 =
      'limit=5&langAndVersion=fin%40&sortBy=number&startYear=2025&endYear=2025&titleContains=ty%C3%B6sopimuslain';
    const pdfBody =
      '<preface><docTitle>Hallituksen esitys</docTitle></preface><mainBody><componentRef showAs="main.pdf" src="main.pdf"/></mainBody>';
    const xmlBody = (heading: string) =>
      `<preface><docTitle>Hallituksen esitys</docTitle></preface><mainBody><hcontainer name="bills"><heading>${heading}</heading><p>Lakiteksti.</p></hcontainer></mainBody>`;
    http.route(
      { match: `${url}/list?${limit1}`, respond: Response.json([{ akn_uri: cutUri }]) },
      { match: `${url}?${limit1}`, respond: page(expression(cutUri, pdfBody, { format: 'pdf' })) },
      {
        match: base + cutUri,
        respond: new Response(expression(cutUri, xmlBody('Laki työsopimuslain muuttamisesta'))),
      },
      { match: `${url}/list?${limit5}`, respond: Response.json([{ akn_uri: bothUri }]) },
      {
        match: `${url}?${limit5}`,
        respond: page(
          expression(bothUri, pdfBody, { format: 'pdf' }),
          expression(bothUri, xmlBody('Laki työsopimuslain muuttamisesta')),
        ),
      },
    );

    const searchCut = await runToolContract(searchGovernmentProposalsTool, {
      title: 'työsopimuslain',
      start_year: 2025,
      end_year: 2025,
      limit: 1,
    });
    expectTextParity(searchCut);
    expect(searchGovernmentProposalsTool.output.parse(searchCut.structuredContent)).toMatchObject({
      items: [{ uri: cutUri, number: 'HE 891/2025', text_availability: 'unknown' }],
    });
    // Zero extra document requests during search (/list + XML page = 2).
    expect(http.calls).toHaveLength(2);

    const readCut = await runToolContract(getGovernmentProposalTool, {
      proposal: 'HE 891/2025',
      part: 'heading-1',
    });
    expectTextParity(readCut);
    expect(getGovernmentProposalTool.output.parse(readCut.structuredContent)).toMatchObject({
      result: {
        status: 'part',
        text_availability: 'xml',
        selector: 'heading-1',
        heading: 'Laki työsopimuslain muuttamisesta',
        text: expect.stringContaining('Lakiteksti.'),
      },
    });
    // Follow-up read fetched the real XML expression (3rd request).
    expect(http.calls).toHaveLength(3);

    const searchBoth = await runToolContract(searchGovernmentProposalsTool, {
      title: 'työsopimuslain',
      start_year: 2025,
      end_year: 2025,
      limit: 5,
    });
    expectTextParity(searchBoth);
    expect(searchGovernmentProposalsTool.output.parse(searchBoth.structuredContent)).toMatchObject({
      items: [{ uri: bothUri, number: 'HE 892/2025', text_availability: 'xml' }],
    });
    expect(http.calls).toHaveLength(5);

    const readBoth = await runToolContract(getGovernmentProposalTool, {
      proposal: 'HE 892/2025',
      part: 'heading-1',
    });
    expectTextParity(readBoth);
    expect(getGovernmentProposalTool.output.parse(readBoth.structuredContent)).toMatchObject({
      result: { status: 'part', text_availability: 'xml', selector: 'heading-1' },
    });
    // Cached XML from the limit=5 page served without an extra upstream call.
    expect(http.calls).toHaveLength(5);
  });
});

describe('Finlex search filters', () => {
  it('binds statute category and capitalized keyword to the cursor', async () => {
    const root = '/akn/fi/act/statute';
    const uri = `${root}/2025/7/fin@`;
    const query = 'limit=1&langAndVersion=fin%40&sortBy=number&categoryStatute=new-statute';
    http.route(
      { match: `${base + root}/list?${query}&keyword=ty%C3%B6`, respond: Response.json([]) },
      {
        match: `${base + root}/list?${query}&keyword=Ty%C3%B6`,
        respond: Response.json([{ akn_uri: uri }]),
      },
      {
        match: `${base + root}?${query}&keyword=Ty%C3%B6`,
        respond: page(expression(uri, '<body><p>Text</p></body>')),
      },
      {
        match: `${base + root}/list?${query}&lastSeen=${encodeURIComponent(uri)}&keyword=Ty%C3%B6`,
        respond: Response.json([]),
      },
    );
    const input = {
      collection: 'as_enacted',
      category: 'new_statute',
      keyword: 'työ',
      limit: 1,
    } as const;
    const first = await runToolContract(searchStatutesTool, input);
    expectTextParity(first);
    const data = searchStatutesTool.output.parse(first.structuredContent);
    expect(data.items).toMatchObject([{ number: '7/2025' }]);
    expect(data.notices).toEqual([expect.stringContaining('capitalizing')]);
    expect(data.next_cursor).toEqual(expect.any(String));
    const mismatch = await runToolContract(searchStatutesTool, {
      ...input,
      category: 'amending_statute',
      cursor: data.next_cursor,
    });
    expect(mismatch.structuredContent).toMatchObject({
      error: { data: { reason: 'cursor_mismatch' } },
    });
    const next = await runToolContract(searchStatutesTool, { ...input, cursor: data.next_cursor });
    expectTextParity(next);
    expect(next.structuredContent).toMatchObject({ items: [] });
    const invalid = await runToolContract(searchStatutesTool, { category: 'new_statute' });
    expect(invalid.structuredContent).toMatchObject({
      error: { data: { reason: 'unsupported_category_filter' } },
    });
    expect(JSON.stringify(invalid.content)).toContain('as_enacted');
    expect(http.calls).toHaveLength(4);
  });

  it('hydrates diary matches alone and binds the original diary number to the cursor', async () => {
    const uri = `${courtRoot}/2024/9/fin@`;
    const query = 'limit=1&langAndVersion=fin%40&sortBy=number&diaryNumber=S2022%2F77';
    http.route(
      { match: `${base + courtRoot}/list?${query}`, respond: Response.json([{ akn_uri: uri }]) },
      {
        match: base + uri,
        respond: new Response(
          expression(uri, '<header><docNumber>KKO:2024:9</docNumber></header>', {
            work: '<FRBRalias name="diaryNumber" value="S2022/77"/>',
          }),
        ),
      },
      {
        match: `${base + courtRoot}/list?${query}&lastSeen=${encodeURIComponent(uri)}`,
        respond: Response.json([]),
      },
    );
    const input = { court: 'KKO', diary_number: ' S2022/77 ', limit: 1 } as const;
    const first = await runToolContract(searchDecisionsTool, input);
    expectTextParity(first);
    const data = searchDecisionsTool.output.parse(first.structuredContent);
    expect(data.items).toMatchObject([{ number: 'KKO:2024:9', diary_number: 'S2022/77' }]);
    expect(data.next_cursor).toEqual(expect.any(String));
    const mismatch = await runToolContract(searchDecisionsTool, {
      ...input,
      diary_number: 'S2022/78',
      cursor: data.next_cursor,
    });
    expect(mismatch.structuredContent).toMatchObject({
      error: { data: { reason: 'cursor_mismatch' } },
    });
    const next = await runToolContract(searchDecisionsTool, { ...input, cursor: data.next_cursor });
    expectTextParity(next);
    expect(next.structuredContent).toMatchObject({
      items: [],
      notices: ['This continuation page has no further matches.'],
    });
    expect(http.calls).toHaveLength(3);
  });
});
