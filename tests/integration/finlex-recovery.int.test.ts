/**
 * @fileoverview Finlex search vocabulary, batch continuation, and declared recovery.
 * @module tests/integration/finlex-recovery.int.test
 */
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { getDecisionTool } from '@/mcp-server/tools/definitions/filaw-get-decision.tool.js';
import { filawGetProvision } from '@/mcp-server/tools/definitions/filaw-get-provision.tool.js';
import { filawGetStatute } from '@/mcp-server/tools/definitions/filaw-get-statute.tool.js';
import { filawListAmendments } from '@/mcp-server/tools/definitions/filaw-list-amendments.tool.js';
import { listReferenceTool } from '@/mcp-server/tools/definitions/filaw-list-reference.tool.js';
import { lookupCitationTool } from '@/mcp-server/tools/definitions/filaw-lookup-citation.tool.js';
import { searchDecisionsTool } from '@/mcp-server/tools/definitions/filaw-search-decisions.tool.js';
import { searchGovernmentProposalsTool } from '@/mcp-server/tools/definitions/filaw-search-government-proposals.tool.js';
import { searchStatutesTool } from '@/mcp-server/tools/definitions/filaw-search-statutes.tool.js';
import { responseLimits } from '@/services/finlex/request.js';
import { courtRoot, expectTextParity, expression, page, stubFinlex } from './document-fixtures.js';

let http: ReturnType<typeof stubFinlex>;
beforeEach(() => {
  http = stubFinlex();
});
afterEach(() => http.restore());

it.each([
  ['custom-type', 'custom-type'],
  ['PÄÄTÖS', 'decision'],
  ['Ilmoitus', 'announcement'],
])('sends %s as %s and keeps successful matches', async (input, slug) => {
  const uri = '/akn/fi/act/statute-consolidated/2024/987/fin@20240987';
  http.route(
    {
      match: new RegExp(`/list\\?.*typeStatute=${slug}$`),
      respond: Response.json([{ akn_uri: uri }]),
    },
    {
      match: new RegExp(`/statute-consolidated\\?.*typeStatute=${slug}$`),
      respond: page(expression(uri, '<body><p>Text.</p></body>')),
    },
  );
  const result = await runToolContract(searchStatutesTool, { statute_type: input });
  expectTextParity(result);
  expect(result.structuredContent).toMatchObject({ items: [{ number: '987/2024' }] });
  expect(result.structuredContent).not.toHaveProperty('notices');
});

it('publishes both Finlex types and their aliases in the reference vocabulary', async () => {
  const result = await runToolContract(listReferenceTool, {});
  expectTextParity(result);
  expect(result.structuredContent).toMatchObject({
    statute_types: [
      { slug: 'act', label: 'Laki' },
      { slug: 'decree', label: 'Asetus' },
      { slug: 'decision', label: 'Päätös' },
      { slug: 'announcement', label: 'Ilmoitus' },
    ],
  });
});

it('names the statute type when an unlisted slug produces no matches', async () => {
  http.route({ match: /\/list\?.*typeStatute=unknown-type$/, respond: Response.json([]) });
  const result = await runToolContract(searchStatutesTool, { statute_type: 'unknown-type' });
  expectTextParity(result);
  expect(result.structuredContent).toMatchObject({
    items: [],
    notices: [expect.stringContaining('statute_type')],
  });
});

function expectReason(
  result: Awaited<ReturnType<typeof runToolContract>>,
  code: number,
  reason: string,
) {
  expect(result).toMatchObject({
    isError: true,
    structuredContent: {
      error: { code, data: { reason, recovery: { hint: expect.any(String) } } },
    },
  });
  expect(JSON.stringify(result.content)).toContain(reason);
}

it.each([
  [searchStatutesTool, {}],
  [searchDecisionsTool, { court: 'KKO' }],
  [searchGovernmentProposalsTool, {}],
] as const)('advertises and renders search validation recovery for $name', async (tool, input) => {
  expectReason(
    await runToolContract(tool, { ...input, start_year: 2025, end_year: 2024 }),
    JsonRpcErrorCode.ValidationError,
    'invalid_year_range',
  );
  expectReason(
    await runToolContract(tool, { ...input, cursor: 'invalid' }),
    JsonRpcErrorCode.ValidationError,
    'cursor_mismatch',
  );
  expect(http.calls).toHaveLength(0);
});

it('distinguishes incompatible statute selectors and date ranges', async () => {
  const statute = '55/2001';
  const inputs = [
    [
      filawGetProvision,
      { statute, collection: 'as_enacted', asof: '2024-01-01', provisions: ['7:2'] },
      'asof_with_as_enacted',
    ],
    [
      filawGetStatute,
      { statute, asof: '2024-01-01', version: '20240001' },
      'conflicting_statute_selectors',
    ],
    [filawGetStatute, { statute, part: 'chapter seven' }, 'invalid_statute_part'],
    [
      filawListAmendments,
      { statute, effective_from: '2025-01-01', effective_to: '2024-01-01' },
      'invalid_effective_date_range',
    ],
  ] as const;
  for (const [tool, input, reason] of inputs) {
    expectReason(await runToolContract(tool, input), JsonRpcErrorCode.ValidationError, reason);
  }
  expect(http.calls).toHaveLength(0);
});

it('reports malformed upstream expression URIs on the caller error surfaces', async () => {
  http.route({
    match: /\/supreme-court-precedent\/list\?/,
    respond: Response.json([{ akn_uri: `${courtRoot}/1989/invalid*/fin@` }]),
  });
  expectReason(
    await runToolContract(searchDecisionsTool, { court: 'KKO', start_year: 1989 }),
    JsonRpcErrorCode.SerializationError,
    'unexpected_source_shape',
  );
});

it.each([
  ['<not-an-expression/>', 'invalid_finlex_xml'],
  [
    '<akomaNtoso xmlns="http://docs.oasis-open.org/legaldocml/ns/akn/3.0"><doc/></akomaNtoso>',
    'missing_expression_uri',
  ],
])('preserves the existing source reason for %s and adds recovery', async (body, reason) => {
  http.route({ match: /\/2024\/13\/fin@$/, respond: new Response(body) });
  const result = await runToolContract(getDecisionTool, { decisions: ['KKO:2024:13'] });
  expectReason(result, JsonRpcErrorCode.SerializationError, reason);
  expect(JSON.stringify(result.content)).toContain('directly in Finlex');
});

it('preserves the non-retryable source-size error and adds recovery', async () => {
  http.route({
    match: /\/government-proposal\/list\?/,
    respond: new Response(new Uint8Array(responseLimits.list + 1)),
  });
  const result = await runToolContract(searchGovernmentProposalsTool, {});
  expectReason(result, JsonRpcErrorCode.SerializationError, 'finlex_response_too_large');
  expect(result.structuredContent).toMatchObject({
    error: { data: { retryable: false, limitBytes: responseLimits.list } },
  });
  expect(http.calls).toHaveLength(1);
});

it('keeps unparseable citations as per-item results', async () => {
  const result = await runToolContract(lookupCitationTool, { citations: ['KKO:invalid'] });
  expectTextParity(result);
  expect(result.structuredContent).toMatchObject({
    results: [{ status: 'not_found', stage: 'parse' }],
  });
});

it.each([25, 26])('processes exactly the eligible citations from a batch of %d', async (size) => {
  const citations = [...Array.from({ length: 25 }, () => 'KKO:invalid'), 'KKO:2024:12'].slice(
    0,
    size,
  );
  const result = await runToolContract(lookupCitationTool, { citations });
  expectTextParity(result);
  expect(lookupCitationTool.output.parse(result.structuredContent).results).toHaveLength(25);
  if (size > 25)
    expect(result.structuredContent).toMatchObject({
      deferred: ['KKO:2024:12'],
      notices: [expect.stringContaining('25')],
    });
  else expect(result.structuredContent).not.toHaveProperty('deferred');
  expect(http.calls).toHaveLength(0);
});

it('keeps valid decisions beside an unsupported selector and defers the excess', async () => {
  const uri = `${courtRoot}/2024/12/fin@`;
  http.route({
    match: /\/2024\/12\/fin@$/,
    respond: new Response(
      expression(uri, '<judgmentBody><decision><p>Ratkaisu.</p></decision></judgmentBody>'),
    ),
  });
  const unsupported = { court: 'KKO', type: 'summary_archive', year: 2024, number: '12' } as const;
  const result = await runToolContract(getDecisionTool, {
    decisions: [
      'KKO:2024:12',
      unsupported,
      ...Array.from({ length: 8 }, () => 'KKO:invalid'),
      'KKO:2024:13',
    ],
  });
  expectTextParity(result);
  expect(result.structuredContent).toMatchObject({
    decisions: [
      { status: 'found' },
      { reason: 'unsupported_decision_type', guidance: expect.any(String) },
      ...Array.from({ length: 8 }, () => ({ status: 'not_found' })),
    ],
    deferred: ['KKO:2024:13'],
    notices: [expect.stringContaining('10')],
  });
  expect(http.calls).toHaveLength(1);
});

it.each([10, 11])(
  'keeps valid provisions beside an unparseable address in a batch of %d',
  async (size) => {
    const uri = '/akn/fi/act/statute/2001/987/fin@';
    http.route(
      {
        match: /\/2001\/987\/fin@$/,
        respond: new Response(
          expression(
            uri,
            '<body><chapter eId="chp_7"><num>7 luku</num><section eId="chp_7__sec_2"><num>2 §</num><content><p>Text.</p></content></section></chapter></body>',
          ),
        ),
      },
      { match: /\/2001\/987\/swe@$/, respond: new Response(null, { status: 404 }) },
      { match: /\/statute\/list\?/, respond: Response.json([]) },
    );
    const provisions = [
      '7:2',
      'seitsemäs luku',
      ...Array.from({ length: 8 }, () => '7:2'),
      '7:3',
    ].slice(0, size);
    const result = await runToolContract(filawGetProvision, {
      statute: '987/2001',
      collection: 'as_enacted',
      provisions,
    });
    expectTextParity(result);
    expect(result.structuredContent).toMatchObject({
      provisions: [
        { status: 'found', requested: '7:2', markdown: expect.stringContaining('Text.') },
        {
          status: 'not_found',
          requested: 'seitsemäs luku',
          reason: 'invalid_provision_address',
          guidance: expect.any(String),
        },
        ...Array.from({ length: 8 }, () => ({ status: 'found', requested: '7:2' })),
      ],
    });
    if (size > 10)
      expect(result.structuredContent).toMatchObject({
        deferred: ['7:3'],
        notices: [expect.stringContaining('10')],
      });
    else expect(result.structuredContent).not.toHaveProperty('deferred');
  },
);

it('still rejects empty batch input before any Finlex request', async () => {
  expectReason(
    await runToolContract(lookupCitationTool, { citations: [] }),
    JsonRpcErrorCode.InvalidParams,
    'invalid_arguments',
  );
  expectReason(
    await runToolContract(filawGetProvision, { statute: '55/2001', provisions: [] }),
    JsonRpcErrorCode.InvalidParams,
    'invalid_arguments',
  );
  expectReason(
    await runToolContract(getDecisionTool, { decisions: [] }),
    JsonRpcErrorCode.InvalidParams,
    'invalid_arguments',
  );
  expect(http.calls).toHaveLength(0);
});
