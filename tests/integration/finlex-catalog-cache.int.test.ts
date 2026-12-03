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

function catalogFixture(number: number, notes = new Map<number, string>()) {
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
      ${notes.has(act) ? `<finlex:noteEditorial>${notes.get(act)}</finlex:noteEditorial>` : ''}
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

it('counts unresolved rows and pages matching amendments across a reused version catalog', async () => {
  const { statute, catalogRequests } = catalogFixture(
    213,
    new Map([
      [10, 'muutt. 1 §:ää'],
      [11, 'lis. 1–2 §'],
    ]),
  );
  for (const [offset, expected] of [
    [0, { rows: [expect.objectContaining({ act: '11/2024', change: 'added' })], next_offset: 1 }],
    [1, { rows: [expect.objectContaining({ act: '10/2024', change: 'amended' })] }],
    [2, { rows: [] }],
  ] as const) {
    const run = await runToolContract(filawListAmendments, {
      statute,
      offset,
      limit: 1,
      provision: '1 §',
    });
    expectTextParity(run);
    expect(run.structuredContent).toMatchObject({ total: 2, unscoped_rows: 1, ...expected });
    if (offset > 0)
      expect(filawListAmendments.output.parse(run.structuredContent).next_offset).toBeUndefined();
  }
  expect(catalogRequests).toHaveLength(2);
});

it.each(['fin', 'swe'] as const)(
  'matches %s editorial address runs and operations',
  async (language) => {
    const work = '/akn/fi/act/statute-consolidated/2001/55';
    const latest = `${work}/${language}@20260412`;
    const notes = [
      [
        2026,
        412,
        'muutt. 1 luvun 3 § ja 3 a §:ää, 2 luvun 4 ja 6 §:ää, 5 luvun 4 § ja 7 §:ää, 6 luvun 1 ja 6 §:ää sekä 7 luvun 13 §:ää',
        'ändrar 1 kap. 3 § och 3 a § delvis, 2 kap. 4 och 6 § delvis, 5 kap. 4 § och 7 § delvis, 6 kap. 1 och 6 § delvis och även 7 kap. 13 § delvis',
      ],
      [
        2025,
        1390,
        'kum. 7 luvun 1 §; muutt. 7 luvun 2 § sekä 7 luvun 3 §:ää; lis. 7 luvun 2 a §',
        'upphäv. 7 kap. 1 §; ändrar 7 kap. 2 § och även 7 kap. 3 § delvis; fogas till 7 kap. 2 a §',
      ],
      [
        2024,
        942,
        'muutt. 2 luvun 9 §:ää sekä 13 luvun 3, 7 ja 12 §:ää sekä 8 ja 10 §; lis. 2 luvun 7 a–7 d §',
        'ändrar 2 kap. 9 § delvis och även 13 kap. 3, 7 och 12 § delvis och även 8 och 10 §; fogas till 2 kap. 7 a–7 d §',
      ],
      [
        2022,
        32,
        'muutt. 2 luvun 3 §:ää; 4 luvun 1-3 ja 3 a §:ää sekä 7 luvun 9 §:ää; lis. 4 luvun 2 a ja 7 b §',
        'ändrar 2 kap. 3 § delvis; 4 kap. 1-3 och 3 a § delvis och även 7 kap. 9 § delvis; fogas till 4 kap. 2 a och 7 b §',
      ],
      [2016, 448, 'muutt. 11 luku', 'ändrar 11 kap.'],
      [2015, 1, 'muutt. 7 luvun säännöksiä', 'ändrar bestämmelser i 7 kap.'],
      [2014, 1, '', ''],
      [2013, 1, 'muutt. 7 luvun 3 §; lis. 7 luvun 3 §', 'ändrar 7 kap. 3 §; fogas till 7 kap. 3 §'],
      [2012, 1, 'kum. 7 luku', 'upphäv. 7 kap.'],
      [2011, 1, 'muutt. 7 luvun 3 §:tuntematon', 'ändrar 7 kap. 3 § okänt'],
      [2010, 1, 'lis. 7 luvun 3 §:n', 'fogas till 7 kap. 3 §:s'],
      [2009, 1, 'muutt. 7 luvun 3 §:n 1 momenttia', 'ändrar 7 kap. 3 §:s 1 mom.'],
      [
        2008,
        1,
        'muutt. 7 luvun 2 §; ei muutt. 7 luvun 3 §',
        'ändrar 7 kap. 2 §; inte ändrar 7 kap. 3 §',
      ],
    ] as const;
    const amendedBy = notes
      .map(([year, number, fin, swe]) => {
        const note = language === 'fin' ? fin : swe;
        return `<finlex:statuteReference>
      <finlex:ref href="/akn/fi/act/statute/${year}/${number}"/>
      <finlex:inForce><finlex:dateEntryIntoForce date="${year}-01-01"/></finlex:inForce>
      ${note ? `<finlex:noteEditorial>${note}</finlex:noteEditorial>` : ''}
    </finlex:statuteReference>`;
      })
      .join('');
    http = stubFinlex([
      {
        match: `${base}${work}/${language}@latest`,
        respond: () =>
          new Response(
            expression(
              latest,
              '<body><chapter eId="chp_7"><section eId="chp_7__sec_3"><num>3 §</num></section></chapter><chapter eId="chp_8"><section eId="chp_8__sec_3"><num>3 §</num></section></chapter></body>',
              {
                meta: `<proprietary xmlns:finlex="http://data.finlex.fi/schema/finlex"><finlex:amendedBy>${amendedBy}</finlex:amendedBy></proprietary>`,
              },
            ),
          ),
      },
      {
        match: /\/statute-consolidated\/list\?/,
        respond: () => Response.json([{ akn_uri: latest }]),
      },
    ]);
    for (const [provision, expected] of [
      [
        '7:3',
        [
          ['1390/2025', 'amended'],
          ['1/2013', undefined],
          ['1/2012', 'repealed'],
          ['1/2009', undefined],
        ],
      ],
      [
        '7:13',
        [
          ['412/2026', 'amended'],
          ['1/2012', 'repealed'],
        ],
      ],
      [
        '7:1',
        [
          ['1390/2025', 'repealed'],
          ['1/2012', 'repealed'],
        ],
      ],
      [
        { chapter: '7', section: '2 A' },
        [
          ['1390/2025', 'added'],
          ['1/2012', 'repealed'],
        ],
      ],
      ['4:2', [['32/2022', 'amended']]],
      ['4:2a', [['32/2022', 'added']]],
      ['2:7b', [['942/2024', 'added']]],
      ['11:4', [['448/2016', 'amended']]],
      ['8:8', []],
    ] as const) {
      const run = await runToolContract(filawListAmendments, {
        statute: '55/2001',
        provision,
        language,
        limit: 101,
      });
      expectTextParity(run);
      const data = filawListAmendments.output.parse(run.structuredContent);
      expect(data.rows?.map(({ act, change }) => [act, change])).toEqual(expected);
      expect(data).toMatchObject({ total: expected.length, unscoped_rows: 5, limit: 100 });
    }
    const dateFiltered = await runToolContract(filawListAmendments, {
      statute: '55/2001',
      provision: '7:3',
      language,
      effective_from: '2020-01-01',
    });
    expectTextParity(dateFiltered);
    expect(dateFiltered.structuredContent).toMatchObject({
      unscoped_rows: 0,
      rows: [expect.objectContaining({ act: '1390/2025' })],
    });
    for (const [provision, reason] of [
      ['3 §', 'ambiguous_amendment_provision'],
      ['7:3 2 mom.', 'invalid_amendment_provision'],
      ['no section', 'invalid_amendment_provision'],
    ] as const) {
      const run = await runToolContract(filawListAmendments, {
        statute: '55/2001',
        provision,
        language,
      });
      expect(run.isError).toBe(true);
      expect(run.structuredContent).toMatchObject({
        error: { data: { reason, recovery: { hint: expect.stringContaining('7:3') } } },
      });
      expect(JSON.stringify(run.content)).toContain(reason);
    }
  },
);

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
