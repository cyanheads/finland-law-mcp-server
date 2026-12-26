/** @fileoverview Version catalog reuse and invalidation at the Finlex HTTP boundary. */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { filawGetProvision } from '@/mcp-server/tools/definitions/filaw-get-provision.tool.js';
import { filawListAmendments } from '@/mcp-server/tools/definitions/filaw-list-amendments.tool.js';
import { editorialScope } from '@/services/finlex/editorial-scope.js';
import { base, expectTextParity, expression, stubFinlex } from './document-fixtures.js';
import { expectLinearScan } from './scan-timing.js';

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
    {
      match: /\/statute-consolidated\?/,
      respond: () => snapshot(current),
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

it('keeps chapterless notes uncertain when a chapter is supplied for an unchaptered statute', async () => {
  const { statute } = catalogFixture(
    214,
    new Map([
      [10, 'muutt. 1 §:ää'],
      [11, 'lis. 1–2 §'],
    ]),
  );
  const run = await runToolContract(filawListAmendments, { statute, provision: '3:1' });
  expectTextParity(run);
  expect(run.structuredContent).toMatchObject({ rows: [], total: 0, unscoped_rows: 3 });
});

/** Amendment rows as `act`, Finnish note, Swedish note, and whether `inForce` holds an empty note. */
type NoteRow = readonly [
  act: string,
  fin: string | undefined,
  swe: string | undefined,
  nested?: true,
];

/** Serve a chaptered consolidated statute whose sections are given as `chapter:section`. */
function chapteredFixture(
  statute: string,
  language: 'fin' | 'swe',
  sections: readonly string[],
  rows: readonly NoteRow[],
) {
  const [number, year] = statute.split('/');
  const work = `/akn/fi/act/statute-consolidated/${year}/${number}`;
  const latest = `${work}/${language}@20260001`;
  const chapters = Map.groupBy(sections, (address) => address.split(':')[0] ?? '');
  const body = [...chapters]
    .map(
      ([chapter, addresses]) =>
        `<chapter eId="chp_${chapter}">${addresses
          .map((address) => {
            const section = address.split(':')[1] ?? '';
            return `<section eId="chp_${chapter}__sec_${section}"><num>${section.replace(/(\d)([a-z])$/u, '$1 $2')} §</num></section>`;
          })
          .join('')}</chapter>`,
    )
    .join('');
  const amendedBy = rows
    .map(([act, fin, swe, nested]) => {
      const [actNumber, actYear] = act.split('/');
      const note = language === 'fin' ? fin : swe;
      return `<finlex:statuteReference>
      <finlex:ref href="/akn/fi/act/statute/${actYear}/${actNumber}">${act}</finlex:ref>
      <finlex:inForce><finlex:dateEntryIntoForce date="${actYear}-01-01"/>${nested ? '<finlex:noteEditorial/>' : ''}</finlex:inForce>
      ${note ? `<finlex:noteEditorial>${note}</finlex:noteEditorial>` : ''}
    </finlex:statuteReference>`;
    })
    .join('');
  http = stubFinlex([
    {
      match: `${base}${work}/${language}@latest`,
      respond: () =>
        new Response(
          expression(latest, `<body>${body}</body>`, {
            meta: `<proprietary xmlns:finlex="http://data.finlex.fi/schema/finlex"><finlex:amendedBy>${amendedBy}</finlex:amendedBy></proprietary>`,
          }),
        ),
    },
    {
      match: /\/statute-consolidated\/list\?/,
      respond: () => Response.json([{ akn_uri: latest }]),
    },
  ]);
}

async function expectProvisionMatches(
  statute: string,
  language: 'fin' | 'swe',
  cases: readonly (readonly [string, readonly (readonly [string, string | undefined])[], number])[],
) {
  for (const [provision, expected, unscoped] of cases) {
    const run = await runToolContract(filawListAmendments, { statute, provision, language });
    expectTextParity(run);
    const data = filawListAmendments.output.parse(run.structuredContent);
    expect(
      data.rows?.map(({ act, change }) => [act, change]),
      provision,
    ).toEqual(expected);
    expect(data, provision).toMatchObject({ total: expected.length, unscoped_rows: unscoped });
  }
}

it.each(['fin', 'swe'] as const)(
  'resolves %s chapterless notes through the chapter holding a continuously numbered section',
  async (language) => {
    chapteredFixture(
      '434/2003',
      language,
      [
        '1:2',
        '1:3a',
        '1:4',
        '1:5',
        '2:7',
        '3:12',
        '5:23a',
        '6:40',
        '6:42',
        '7:45',
        '7:47',
        '7:49',
        '7a:49b',
        '7a:49d',
        '7a:49f',
        '8a:53a',
        '8b:53e',
        '9:58',
        '10:62',
        '10:62a',
        '10:62b',
        '11:66',
      ],
      [
        ['893/2015', 'muutt. 49 b, 49 d ja 49 f §', 'ändrar 49 b, 49 d och 49 f §'],
        ['854/2020', 'muutt. 12, 40, 49 ja 66 §:ää', 'ändrar 12, 40, 49 och 66 § delvis'],
        ['809/2019', 'muutt. 47 §:ää; lis. 3 a §', 'ändrar 47 § delvis; fogas till 3 a §'],
        [
          '432/2019',
          'muutt. 5 ja 62 §:ää; lis. 62 a ja 62 b §',
          'ändrar 5 och 62 § delvis; fogas till 62 a och 62 b §',
        ],
        ['801/2015', 'muutt. 40 §', 'ändrar 40 §'],
        ['637/2021', 'muutt. 2, 45, 58 §:ää', 'ändrar 2, 45, 58 § delvis'],
        ['487/2023', 'lis. 8 b luku', 'fogas till 8 b kap.'],
        ['581/2010', undefined, undefined],
        ['1408/2009', 'muutt. 58 §', 'ändrar 58 §'],
        ['541/2025', 'muutt. 58 §:ää', 'ändrar 58 § delvis'],
        [
          '368/2014',
          'muutt. 4 §:ää ja 7 §, lis. 23 a § ja 8 a luku',
          'ändrar 4 § och 7 §, fogas till 23 a § och 8 a kap.',
        ],
        ['331/2020', 'muutt. 42 §:ää', 'ändrar 42 § delvis'],
      ],
    );
    const section58 = [
      ['541/2025', 'amended'],
      ['637/2021', 'amended'],
      ['1408/2009', 'amended'],
    ] as const;
    await expectProvisionMatches('434/2003', language, [
      ['58', section58, 1],
      ['9:58', section58, 1],
      ['5:58', [], 1],
      ['53a', [['368/2014', 'added']], 1],
      ['23a', [['368/2014', 'added']], 1],
      ['62a', [['432/2019', 'added']], 1],
      ['49d', [['893/2015', 'amended']], 1],
      ['53e', [['487/2023', 'added']], 1],
    ]);
  },
);

it.each(['fin', 'swe'] as const)(
  'reads %s temporary amendments and notes beside an empty in-force note',
  async (language) => {
    const temporary93 = ['muutt. väliaikaisesti 93 §:ää', 'ändrar temporärt 93 § delvis'] as const;
    chapteredFixture(
      '1535/1992',
      language,
      [
        '1:9a',
        '1:127f',
        '1:127g',
        '2:20',
        '2:116b',
        '3:58',
        '4:69',
        '5:93',
        '5:95',
        '6:106',
        '6:125',
      ],
      [
        ['426/2022', ...temporary93],
        ['1479/2025', 'muutt. 93 §:ää', 'ändrar 93 § delvis'],
        [
          '1086/2014',
          'muutt. 58, 64, 93, 101, 124 ja 125 §:ää sekä 106 §, lis. 58 b ja 126 a §',
          'ändrar 58, 64, 93, 101, 124 och 125 § och även 106 §, fogas till 58 b och 126 a §',
          true,
        ],
        ['468/2000', 'muutt. 93, 95 ja 105 a §:iä', 'ändrar 93, 95 och 105 a §:iä'],
        ['1208/2009', 'muutt. 93 §:ää', 'ändrar 93 §'],
        [
          '1194/2023',
          'muutt. 93, 125, 127 a ja 127 f §:ää sekä 106 §; lis. väliaikaisesti 9 a §',
          'ändrar 93, 125, 127 a och 127 f § delvis och även 106 §; fogas till temporärt 9 a §',
          true,
        ],
        ['1477/2025', ...temporary93],
        ['76/2026', 'muutt. 93 §:ää', 'ändrar 93 § delvis'],
        [
          '873/2026',
          'muutt. 69 §:ää sekä väliaikaisesti 93 §:ää sekä 127 f §',
          'ändrar 69 § delvis och även temporärt 93 § delvis och även 127 f §',
          true,
        ],
        ['1013/2022', 'lis. väliaikaisesti 127 g §', 'fogas till temporärt 127 g §'],
        [
          '229/1999',
          'muutt. 20 §:ää, lis. 116 a-116 c §; sovelletaan ensimmäisen kerran vuodelta 1999 toimitettavassa verotuksessa',
          'ändrar 20 §, fogas till 116 a-116 c §; tillämpas första gången år 1999 beskattning',
        ],
        [
          '1024/1997',
          'muutt. 77 §:ää; ks. voimaantulosäännös',
          'ändrar 77 §; Se ikraftträdelsestadgande',
        ],
      ],
    );
    const unfiltered = await runToolContract(filawListAmendments, {
      statute: '1535/1992',
      language,
      limit: 100,
    });
    expectTextParity(unfiltered);
    const notes = new Map(
      filawListAmendments.output
        .parse(unfiltered.structuredContent)
        .rows?.map(({ act, editorial_note }) => [act, editorial_note] as const),
    );
    expect(notes.get('873/2026')).toBe(
      language === 'fin'
        ? 'muutt. 69 §:ää sekä väliaikaisesti 93 §:ää sekä 127 f §'
        : 'ändrar 69 § delvis och även temporärt 93 § delvis och även 127 f §',
    );
    expect(notes.get('1086/2014')).toMatch(/^(?:muutt\.|ändrar) 58, 64, 93/u);
    expect(notes.get('1194/2023')).toMatch(/^(?:muutt\.|ändrar) 93, 125/u);
    await expectProvisionMatches('1535/1992', language, [
      [
        '93',
        [
          ['873/2026', 'amended'],
          ['76/2026', 'amended'],
          ['1479/2025', 'amended'],
          ['1477/2025', 'amended'],
          ['1194/2023', 'amended'],
          ['426/2022', 'amended'],
          ['1086/2014', 'amended'],
          ['1208/2009', 'amended'],
          ['468/2000', 'amended'],
        ],
        2,
      ],
      ['69', [['873/2026', 'amended']], 2],
      ['127g', [['1013/2022', 'added']], 2],
      ['9a', [['1194/2023', 'added']], 2],
      ['116b', [['229/1999', 'added']], 1],
      ['4:93', [], 2],
    ]);
  },
);

it.each(['fin', 'swe'] as const)(
  'keeps %s chapterless mentions uncertain when the section number is in two chapters',
  async (language) => {
    chapteredFixture(
      '1501/1993',
      language,
      ['1:3', '1:3a', '14:149a', '14a:149a'],
      [
        ['1161/2004', 'muutt. 149 a §:ää', 'ändrar 149 a § delvis'],
        ['515/2015', 'muutt. 3 ja 149 a §:ää', 'ändrar 3 och 149 a § delvis'],
        [
          '448/2024',
          'kum. 14 a luku; muutt. 3 ja 216 § sekä 123, 131, 137 ja 173 §:ää; lis. 3 a § ja 14 luku',
          'upphäv. 14 a kap.; ändrar 3 och 216 § och även 123, 131, 137 och 173 § delvis; fogas till 3 a § och 14 kap.',
        ],
      ],
    );
    await expectProvisionMatches('1501/1993', language, [
      ['14:149a', [['448/2024', 'added']], 2],
      ['14a:149a', [['448/2024', 'repealed']], 2],
      [
        '3',
        [
          ['448/2024', 'amended'],
          ['515/2015', 'amended'],
        ],
        0,
      ],
      ['3a', [['448/2024', 'added']], 0],
    ]);
    const ambiguous = await runToolContract(filawListAmendments, {
      statute: '1501/1993',
      provision: '149 a §',
      language,
    });
    expect(ambiguous.isError).toBe(true);
    expect(ambiguous.structuredContent).toMatchObject({
      error: { data: { reason: 'ambiguous_amendment_provision' } },
    });
  },
);

it.each([
  (size: number) => `muutt. 1 ${'§1 x'.repeat(size / 4)}\n§`,
  (size: number) => `muutt. 1${'  \r\n'.repeat(size / 4)}§`,
  (size: number) => `ändrar 1 a${'  　'.repeat(size / 3)}kap.`,
])(
  'editorial-note scoping stays linear in note length (case %#)',
  (make) =>
    expectLinearScan(make, (note) => editorialScope(note, { chapter: '9', section: '58' }, '9')),
  0,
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

it('reuses one work-keyed version catalog across fin and swe while returning each language its own labels', async () => {
  const work = '/akn/fi/act/statute-consolidated/2001/215';
  const finUri = (label: string) => `${work}/fin@${label}`;
  const sweUri = (label: string) => `${work}/swe@${label}`;
  let currentSwe = '20240011';
  const catalogRequests: string[] = [];
  const firstPage = Array.from({ length: 10 }, (_, index) => ({
    akn_uri: finUri(`2024${String(index + 1).padStart(4, '0')}`),
  }));
  const doc = (uri: string) =>
    new Response(
      expression(
        uri,
        '<preface><p><docTitle>Kaksikielinen laki</docTitle></p></preface><body><section eId="sec_1"><num>1 §</num><content><p>Teksti.</p></content></section></body>',
        {
          meta: `<proprietary xmlns:finlex="http://data.finlex.fi/schema/finlex"><finlex:amendedBy>
            <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2024/12"/><finlex:inForce><finlex:dateEntryIntoForce date="2024-01-01"/></finlex:inForce></finlex:statuteReference>
            <finlex:statuteReference><finlex:ref href="/akn/fi/act/statute/2024/11"/><finlex:inForce><finlex:dateEntryIntoForce date="2024-01-01"/></finlex:inForce></finlex:statuteReference>
          </finlex:amendedBy></proprietary>`,
        },
      ),
    );
  http = stubFinlex([
    { match: base + finUri('latest'), respond: () => doc(finUri('20240011')) },
    { match: base + finUri('20240011'), respond: () => doc(finUri('20240011')) },
    { match: base + sweUri('latest'), respond: () => doc(sweUri(currentSwe)) },
    { match: base + sweUri('20240011'), respond: () => doc(sweUri('20240011')) },
    { match: base + sweUri('20240012'), respond: () => doc(sweUri('20240012')) },
    {
      match: /\/statute-consolidated\/list\?/,
      respond: (request) => {
        const query = new URL(request.url).searchParams;
        const langAndVersion = query.get('langAndVersion');
        if (langAndVersion) {
          return Response.json([
            {
              akn_uri: langAndVersion.startsWith('swe@') ? sweUri(currentSwe) : finUri('20240011'),
            },
          ]);
        }
        const cursor = query.get('lastSeen');
        catalogRequests.push(cursor ?? '');
        if (!cursor) return Response.json(firstPage);
        return Response.json([
          { akn_uri: finUri('20230001') },
          { akn_uri: finUri('20240011') },
          { akn_uri: sweUri('20230002') },
          { akn_uri: sweUri(currentSwe) },
        ]);
      },
    },
    {
      match: /\/statute-consolidated\?/,
      respond: (request) => {
        const langAndVersion = new URL(request.url).searchParams.get('langAndVersion');
        return doc(langAndVersion?.startsWith('swe@') ? sweUri(currentSwe) : finUri('20240011'));
      },
    },
    { match: /\/statute\/list\?/, respond: () => Response.json([]) },
  ]);

  const finRun = await runToolContract(filawListAmendments, {
    statute: 'Kaksikielinen laki',
    language: 'fin',
  });
  expectTextParity(finRun);
  expect(finRun.structuredContent).toMatchObject({ first_served_version: '20230001' });
  expect(catalogRequests).toHaveLength(2);

  const sweRun = await runToolContract(filawListAmendments, {
    statute: 'Kaksikielinen laki',
    language: 'swe',
  });
  expectTextParity(sweRun);
  expect(sweRun.structuredContent).toMatchObject({ first_served_version: '20230002' });
  // Cross-language read on the same work reuses the cached catalog with zero extra list calls.
  expect(catalogRequests).toHaveLength(2);

  // Publishing a newer Swedish expression invalidates and reloads immediately.
  currentSwe = '20240012';
  const sweRefreshed = await runToolContract(filawListAmendments, {
    statute: 'Kaksikielinen laki',
    language: 'swe',
  });
  expectTextParity(sweRefreshed);
  expect(sweRefreshed.structuredContent).toMatchObject({
    first_served_version: '20230002',
    rows: [
      expect.objectContaining({ act: '12/2024', served_version: '20240012' }),
      expect.objectContaining({ act: '11/2024' }),
    ],
  });
  expect(catalogRequests).toHaveLength(4);
});
