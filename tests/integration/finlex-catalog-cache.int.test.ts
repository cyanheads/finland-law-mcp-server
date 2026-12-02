/** @fileoverview Version catalog reuse and invalidation at the Finlex HTTP boundary. */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { filawGetProvision } from '@/mcp-server/tools/definitions/filaw-get-provision.tool.js';
import { filawListAmendments } from '@/mcp-server/tools/definitions/filaw-list-amendments.tool.js';
import { base, expectTextParity, expression, stubFinlex } from './document-fixtures.js';

let http: ReturnType<typeof stubFinlex> | undefined;
afterEach(() => {
  http?.restore();
});

function catalogFixture(number: number) {
  const work = `/akn/fi/act/statute-consolidated/2001/${number}`;
  const uri = (label: string) => `${work}/fin@${label}`;
  const row = (label: string) => ({ akn_uri: uri(label) });
  const firstPage = Array.from({ length: 10 }, (_, count) =>
    row(`2024${String(count + 1).padStart(4, '0')}`),
  );
  let current = '20240011';
  let finalPage: (request: Request) => Response = () =>
    Response.json([row('20230001'), row(current), ...extra]);
  let extra: ReturnType<typeof row>[] = [];
  const catalogRequests: string[] = [];
  const title = 'Testilaki';
  const snapshot = (label: string) =>
    new Response(
      expression(
        uri(label),
        `<preface><p><docTitle>${title}</docTitle></p></preface>
      <body><section eId="sec_1"><num>1 §</num><content><p>Teksti.</p></content></section></body>`,
        {
          meta: `<proprietary xmlns:finlex="http://data.finlex.fi/schema/finlex">
      <finlex:amendedBy>${[10, 11, 12]
        .map(
          (act) => `<finlex:statuteReference>
      <finlex:ref href="/akn/fi/act/statute/2024/${act}"/>
      <finlex:inForce><finlex:dateEntryIntoForce date="2024-01-01"/></finlex:inForce>
      </finlex:statuteReference>`,
        )
        .join('')}</finlex:amendedBy>
      </proprietary>`,
        },
      ),
    );
  http = stubFinlex([
    { match: base + uri('latest'), respond: () => snapshot(current) },
    { match: base + uri('20240011'), respond: () => snapshot('20240011') },
    { match: base + uri('20240012'), respond: () => snapshot('20240012') },
    { match: /\/swe@/, respond: new Response(null, { status: 404 }) },
    {
      match: /\/statute-consolidated\/list\?/,
      respond: (request) => {
        const query = new URL(request.url).searchParams;
        if (query.has('langAndVersion')) return Response.json([row(current)]);
        const cursor = query.get('lastSeen');
        catalogRequests.push(cursor ?? '');
        return cursor ? finalPage(request) : Response.json(firstPage);
      },
    },
  ]);
  return {
    statute: `${number}/2001`,
    title,
    catalogRequests,
    setLatest(label: string) {
      current = label;
    },
    setExtra(label: string) {
      extra = [row(label)];
    },
    setFinalPage(respond: typeof finalPage) {
      finalPage = respond;
    },
  };
}

it('shares a completed multi-page version catalog across offsets and provision reads', async () => {
  const { statute, catalogRequests } = catalogFixture(208);
  for (const offset of [0, 1, 3]) {
    const run = await runToolContract(filawListAmendments, { statute, limit: 1, offset });
    expectTextParity(run);
    expect(run.structuredContent).toMatchObject({
      first_served_version: '20230001',
      total: 3,
      rows: offset === 3 ? [] : [expect.objectContaining({ act: `${12 - offset}/2024` })],
    });
  }
  const provision = await runToolContract(filawGetProvision, {
    statute,
    version: '20240011',
    provisions: ['1'],
  });
  expectTextParity(provision);
  expect(provision.structuredContent).toMatchObject({ first_served_version: '20230001' });
  expect(catalogRequests).toHaveLength(2);
});

it('reloads a catalog after ten minutes even when the expression label is unchanged', async () => {
  const start = Date.now();
  const fixture = catalogFixture(209);
  const read = async () => {
    const run = await runToolContract(filawListAmendments, {
      statute: fixture.statute,
      limit: 100,
    });
    expectTextParity(run);
    return run.structuredContent;
  };
  expect(await read()).toMatchObject({ first_served_version: '20230001' });
  fixture.setExtra('20220001');
  vi.setSystemTime(start + 9 * 60_000);
  expect(await read()).toMatchObject({ first_served_version: '20230001' });
  vi.setSystemTime(start + 11 * 60_000);
  expect(await read()).toMatchObject({ first_served_version: '20220001' });
  expect(fixture.catalogRequests).toHaveLength(4);
});

it('loads a new catalog immediately when resolution yields a different expression', async () => {
  const fixture = catalogFixture(210);
  const before = await runToolContract(filawListAmendments, { statute: fixture.title });
  expectTextParity(before);
  expect(before.structuredContent).toMatchObject({
    first_served_version: '20230001',
    rows: [
      expect.objectContaining({ act: '12/2024' }),
      expect.objectContaining({ served_version: '20240011' }),
      expect.objectContaining({ served_version: '20240010' }),
    ],
  });
  fixture.setLatest('20240012');
  fixture.setExtra('20220001');
  const after = await runToolContract(filawListAmendments, { statute: fixture.title });
  expectTextParity(after);
  expect(after.structuredContent).toMatchObject({
    first_served_version: '20220001',
    rows: [
      expect.objectContaining({ served_version: '20240012' }),
      expect.anything(),
      expect.anything(),
    ],
  });
  expect(fixture.catalogRequests).toHaveLength(4);
});

it('starts from the first catalog page after a malformed second page', async () => {
  const fixture = catalogFixture(211);
  fixture.setFinalPage(() => new Response('{broken json'));
  const failed = await runToolContract(filawListAmendments, { statute: fixture.statute });
  expect(failed.isError).toBe(true);
  expect(failed.structuredContent).toMatchObject({
    error: { message: expect.stringContaining('malformed') },
  });
  expect(JSON.stringify(failed.content)).toContain('malformed');
  fixture.setFinalPage(() => Response.json([]));
  const recovered = await runToolContract(filawListAmendments, { statute: fixture.statute });
  expectTextParity(recovered);
  expect(recovered.structuredContent).toMatchObject({ first_served_version: '20240001' });
  expect(fixture.catalogRequests).toEqual(['', expect.any(String), '', expect.any(String)]);
});

it('does not cache a traversal cancelled while reading its terminal page', async () => {
  const fixture = catalogFixture(212);
  const controller = new AbortController();
  fixture.setFinalPage(() => {
    controller.abort();
    return Response.json([]);
  });
  const args = { statute: fixture.statute };
  const options = { context: { signal: controller.signal } };
  const assertCancelled = (result: Awaited<ReturnType<typeof runToolContract>>) => {
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.RequestCancelled },
    });
    expect(JSON.stringify(result.content)).toMatch(/aborted|cancelled/i);
  };
  assertCancelled(await runToolContract(filawListAmendments, args, options));
  fixture.setFinalPage(() => Response.json([]));
  const recovered = await runToolContract(filawListAmendments, args);
  expectTextParity(recovered);
  expect(recovered.structuredContent).toMatchObject({ first_served_version: '20240001' });
  assertCancelled(await runToolContract(filawListAmendments, args, options));
  expect(fixture.catalogRequests).toEqual(['', expect.any(String), '', expect.any(String)]);
});
