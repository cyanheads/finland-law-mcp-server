/** @fileoverview Temporal evidence regressions through the provision tool contract. */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, expect, it } from 'vitest';
import { filawGetProvision } from '@/mcp-server/tools/definitions/filaw-get-provision.tool.js';
import { filawGetStatute } from '@/mcp-server/tools/definitions/filaw-get-statute.tool.js';
import { base, expectTextParity, expression, stubFinlex } from './document-fixtures.js';

const earliest = '20230001';
const intervening = '20240010';
const latest = '20240011';
const section = 'chp_1__sec_1';
const moment = `${section}__subsec_1`;
const item = `${moment}__para_1`;
const terms = { earlier: 'Earlier heading.', adopted: 'Adopted heading.' };

let http: ReturnType<typeof stubFinlex> | undefined;
afterEach(() => http?.restore());

function versioned(path: string, label?: string) {
  return label ? `${path}v${label}` : path;
}

function wording(
  text: string,
  {
    sectionLabel,
    momentLabel,
    itemLabel,
    heading,
  }: {
    sectionLabel?: string;
    momentLabel?: string;
    itemLabel?: string;
    heading?: string;
  } = {},
) {
  return `<body><chapter eId="chp_1"><num>1 luku</num>
    <section eId="${versioned(section, sectionLabel)}"><num>1 §</num><heading>${heading ?? terms.earlier}</heading>
      <subsection eId="${versioned(moment, momentLabel)}">
        <paragraph eId="${versioned(item, itemLabel)}"><num>1)</num><content><p>${text}</p></content></paragraph>
      </subsection>
    </section></chapter></body>`;
}

function scenario(
  number: number,
  versions: Record<string, string | undefined>,
  dates: Record<string, string>,
  extraRoutes: Parameters<typeof stubFinlex>[0] = [],
  language: 'fin' | 'swe' = 'fin',
) {
  const work = `/akn/fi/act/statute-consolidated/2001/${number}`;
  const uri = (label: string) => `${work}/${language}@${label}`;
  const counterpart = language === 'fin' ? 'swe' : 'fin';
  const expressionAt = (label: string, body: string) =>
    new Response(
      expression(uri(label), body, {
        meta: `<proprietary xmlns:finlex="http://data.finlex.fi/schema/finlex">
      <finlex:inForce><finlex:dateEntryIntoForce date="2001-01-01"/></finlex:inForce>
      <finlex:amendedBy>${Object.entries(dates)
        .map(
          ([key, date]) => `<finlex:statuteReference>
        <finlex:ref href="/akn/fi/act/statute/${key.slice(0, 4)}/${Number(key.slice(4))}"/>
        <finlex:inForce><finlex:dateEntryIntoForce date="${date}"/></finlex:inForce>
      </finlex:statuteReference>`,
        )
        .join('')}</finlex:amendedBy>
      </proprietary>`,
      }),
    );
  const adopted = versions[latest];
  if (!adopted) throw new Error('Fixture requires a latest expression.');
  http = stubFinlex([
    { match: base + uri('latest'), respond: expressionAt(latest, adopted) },
    { match: `${base}${work}/${counterpart}@latest`, respond: new Response(null, { status: 404 }) },
    {
      match: `${base}${work}/${counterpart}@${latest}`,
      respond: new Response(null, { status: 404 }),
    },
    {
      match: /\/statute-consolidated\/list\?/,
      respond: Response.json(Object.keys(versions).map((label) => ({ akn_uri: uri(label) }))),
    },
    { match: /\/statute-foreign-language-translation\/list\?/, respond: Response.json([]) },
    {
      match: `${base}/akn/fi/act/statute/2001/${number}/fin@`,
      respond: new Response(null, { status: 404 }),
    },
    { match: /\/main\.pdf$/, respond: new Response(null, { status: 404 }) },
    ...Object.entries(versions).map(([label, body]) => ({
      match: base + uri(label),
      respond: body ? expressionAt(label, body) : new Response(null, { status: 404 }),
    })),
    ...extraRoutes,
  ]);
  return { statute: `${number}/2001`, uri };
}

it('combines an older parent with an independently effective nested child', async () => {
  const { statute, uri } = scenario(
    191,
    {
      [earliest]: wording('Older item.'),
      [latest]: wording('Effective item.', {
        sectionLabel: intervening,
        itemLabel: latest,
        heading: terms.adopted,
      }),
    },
    { [earliest]: '2023-01-01', [intervening]: '2026-01-01', [latest]: '2025-01-01' },
  );
  const run = await runToolContract(filawGetProvision, {
    statute,
    asof: '2025-06-01',
    provisions: ['1:1', '1:1'],
  });
  expectTextParity(run);
  const results = filawGetProvision.output.parse(run.structuredContent).provisions;
  expect(results?.[0]).toMatchObject({
    status: 'not_yet_in_force',
    in_force_wording: expect.stringMatching(/Earlier heading\.[\s\S]*Effective item\./),
    evidence: expect.arrayContaining([
      expect.objectContaining({ path: item, expression_uri: uri(latest), label: latest }),
    ]),
  });
  expect(results?.[0]?.in_force_wording).not.toContain('Older item.');
  expect(results?.[1]).toEqual(results?.[0]);
  expect(http?.calls.filter(({ request }) => request.url === base + uri(earliest))).toHaveLength(1);
});

it('compares visible reference wording while retaining the returned destinations', async () => {
  const { statute } = scenario(
    197,
    {
      [earliest]: wording('Read <ref href="/akn/fi/act/statute/2023/380">section 3</ref>.'),
      [latest]: wording(
        'Read <ref href="/akn/fi/act/statute-consolidated/2023/380#sec_3">section 3</ref>.',
      ),
    },
    { [earliest]: '2023-01-01', [latest]: '2026-01-01' },
  );
  const run = await runToolContract(filawGetProvision, {
    statute,
    asof: '2025-01-01',
    provisions: ['1:1'],
  });
  expectTextParity(run);
  expect(run.structuredContent).toMatchObject({
    provisions: [
      {
        status: 'found',
        in_force_wording: expect.stringContaining('statute-consolidated/2023/380#sec_3'),
      },
    ],
  });
});

it('leaves an unmarked structural change unresolved when the visible wording is identical', async () => {
  const { statute } = scenario(
    204,
    { [earliest]: wording('Same wording.'), [latest]: wording('<span>Same wording.</span>') },
    { [earliest]: '2023-01-01', [latest]: '2026-01-01' },
  );
  const run = await runToolContract(filawGetProvision, {
    statute,
    asof: '2025-01-01',
    provisions: ['1:1'],
  });
  expectTextParity(run);
  expect(run.structuredContent).toMatchObject({
    provisions: [
      {
        status: 'unresolved',
        unresolved: expect.arrayContaining([
          expect.objectContaining({ reason: 'missing_commencement' }),
        ]),
      },
    ],
  });
});

it.each([
  [198, '2 luvun 1 §', 'found', 'fin'],
  [199, '1 luvun 1 §', 'unresolved', 'fin'],
  [200, '2–4 luvun määräykset', 'unresolved', 'fin'],
  [203, '2 luvun 1 § ja kilpailulain 3 luvun 2 §', 'unresolved', 'fin'],
  [205, '2 luvun 1 §', 'found', 'swe'],
] as const)(
  'checks the scope of an enacted competing amendment for %s',
  async (number, repealed, status, language) => {
    const amendment = `2022${String(number).padStart(4, '0')}`;
    const act = `/akn/fi/act/statute/2022/${number}/fin@`;
    const { statute } = scenario(
      number,
      {
        [earliest]: wording('Earlier wording.'),
        [latest]: wording('Effective wording.', { sectionLabel: latest }),
      },
      { [earliest]: '2023-01-01', [amendment]: '2025-06-01', [latest]: '2025-01-01' },
      [
        {
          match: base + act,
          respond: new Response(
            expression(
              act,
              `<preamble><formula name="enactingClause"><blockContainer><block name="repeals"><i>kumotaan</i> ${repealed}, sekä</block></blockContainer><blockContainer><block name="substitutions"><i>muutetaan</i> 3 luvun 1 § seuraavasti:</block></blockContainer></formula></preamble>
        <body><hcontainer name="statuteProvisionsWrapper"><chapter><num>3 luku</num><section><num>1 §</num><content><p>Other wording.</p></content></section></chapter></hcontainer></body>`,
            ),
          ),
        },
      ],
      language,
    );
    const run = await runToolContract(filawGetProvision, {
      statute,
      language,
      asof: '2025-07-01',
      provisions: ['1:1', '1:1'],
    });
    expectTextParity(run);
    const expected =
      status === 'found'
        ? { status, in_force_wording: expect.stringContaining('Effective wording.') }
        : { status, unresolved: [{ path: section, reason: 'conflicting_effect' }] };
    expect(run.structuredContent).toMatchObject({ provisions: [expected, expected] });
    expect(http?.calls.filter(({ request }) => request.url === base + act)).toHaveLength(1);
  },
);

it.each([400, 403, 404, 422, 429, 500, 'bot-check', 'malformed', 'wrong-language'] as const)(
  'preserves the unresolved result when optional enacted scope returns %s',
  async (failure) => {
    const number =
      (typeof failure === 'number'
        ? failure
        : { 'bot-check': 601, malformed: 602, 'wrong-language': 603 }[failure]) + 1000;
    const amendment = `2022${String(number).padStart(4, '0')}`;
    const act = `/akn/fi/act/statute/2022/${number}/fin@`;
    const { statute } = scenario(
      number,
      {
        [earliest]: wording('Earlier wording.'),
        [latest]: wording('Effective wording.', { sectionLabel: latest }),
      },
      { [earliest]: '2023-01-01', [amendment]: '2025-06-01', [latest]: '2025-01-01' },
      [
        {
          match: base + act,
          respond: () =>
            typeof failure === 'number'
              ? new Response(null, { status: failure })
              : new Response(
                  failure === 'bot-check'
                    ? '<html>Verification required</html>'
                    : failure === 'malformed'
                      ? '<not-a-document>'
                      : expression(act.replace('/fin@', '/swe@'), '<body/>'),
                ),
        },
      ],
    );
    const result = await runToolContract(filawGetProvision, {
      statute,
      asof: '2025-07-01',
      provisions: ['1:1', '1:1'],
    });
    expectTextParity(result);
    const expected = {
      status: 'unresolved',
      unresolved: [{ path: section, reason: 'conflicting_effect' }],
    };
    expect(result.structuredContent).toMatchObject({ provisions: [expected, expected] });
  },
);

it('resolves side-by-side snapshot versions through provisions and chapter wording', async () => {
  const variants = [
    wording('Adopted item.', { sectionLabel: latest, momentLabel: latest, itemLabel: latest }),
    wording('Current item.', {
      sectionLabel: earliest,
      momentLabel: earliest,
      itemLabel: earliest,
    }).replace(
      '</subsection>',
      `<paragraph eId="${moment}__para_2v${earliest}"><num>2)</num><content><p>Old second item.</p></content></paragraph></subsection>`,
    ),
  ]
    .map((body) => /<section[\s\S]+<\/section>/.exec(body)?.[0])
    .join('');
  const { statute } = scenario(
    201,
    {
      [earliest]: wording('Current item.', { sectionLabel: earliest }),
      [latest]: `<body><chapter eId="chp_1"><num>1 luku</num>${variants}</chapter></body>`,
    },
    { [earliest]: '2023-01-01', [latest]: '2026-01-01' },
  );
  for (const [asof, expected, pending] of [
    ['2025-12-31', 'Current item.', [latest]],
    ['2026-01-01', 'Adopted item.', undefined],
  ] as const) {
    const run = await runToolContract(filawGetProvision, {
      statute,
      asof,
      provisions: [
        '1:1',
        { chapter: '1', section: '1', subsection: 1, item: 1 },
        { chapter: '1', section: '1', subsection: 1, item: 2 },
      ],
    });
    expectTextParity(run);
    const results = filawGetProvision.output.parse(run.structuredContent).provisions;
    for (const result of results?.slice(0, 2) ?? []) {
      expect(result).toMatchObject({
        status: 'found',
        in_force_wording: expect.stringContaining(expected),
      });
      expect(result.snapshot_variants?.map(({ label }) => label)).toEqual(pending);
    }
    expect(results?.[2]).toMatchObject(
      pending
        ? { status: 'found', in_force_wording: expect.stringContaining('Old second item.') }
        : { status: 'not_found' },
    );
    const chapter = await runToolContract(filawGetStatute, { statute, asof, part: '1' });
    expectTextParity(chapter);
    const rows = filawGetStatute.output.parse(chapter.structuredContent).chapters;
    expect(rows?.[0]?.wording).toContain(expected);
    expect(rows?.[0]?.sections).toHaveLength(1);
  }
  const exact = await runToolContract(filawGetProvision, {
    statute,
    version: latest,
    provisions: ['1:1'],
  });
  expectTextParity(exact);
  expect(exact.structuredContent).toMatchObject({
    provisions: [
      {
        status: 'found',
        snapshot_variants: [
          { label: latest, wording: expect.stringContaining('Adopted item.') },
          { label: earliest, wording: expect.stringContaining('Current item.') },
        ],
      },
    ],
  });
});

it.each([
  [192, '2025-06-01'],
  [196, '2026-06-01'],
] as const)('leaves changed unmarked wording unresolved for %s on %s', async (number, asof) => {
  const { statute } = scenario(
    number,
    {
      [earliest]: wording('Earlier wording.'),
      [latest]: wording('Changed wording.'),
    },
    { [earliest]: '2023-01-01', [latest]: '2026-01-01' },
  );
  const run = await runToolContract(filawGetProvision, {
    statute,
    asof,
    provisions: ['1:1'],
  });
  expectTextParity(run);
  expect(run.structuredContent).toMatchObject({
    provisions: [
      {
        status: 'unresolved',
        unresolved: expect.arrayContaining([
          expect.objectContaining({
            path: expect.stringContaining(item),
            reason: 'missing_commencement',
          }),
        ]),
      },
    ],
  });
});

it('leaves identical paths with conflicting version markers unresolved', async () => {
  const first = wording('Current wording.', { sectionLabel: earliest });
  const collision = `<section eId="${section}v${latest}" finlex:originalVersion="@${earliest}" xmlns:finlex="http://data.finlex.fi/schema/finlex"><num>1 §</num><content>Other wording.</content></section>`;
  const { statute } = scenario(
    206,
    { [earliest]: first, [latest]: first.replace('</chapter>', `${collision}</chapter>`) },
    { [earliest]: '2023-01-01', [latest]: '2026-01-01' },
  );
  const run = await runToolContract(filawGetProvision, {
    statute,
    asof: '2025-01-01',
    provisions: ['1:1'],
  });
  expectTextParity(run);
  expect(run.structuredContent).toMatchObject({
    provisions: [
      {
        status: 'unresolved',
        unresolved: [{ path: section, reason: 'ambiguous_element_identity' }],
      },
    ],
  });
});

it('preserves source order when interleaved section paths cannot be grouped', async () => {
  const second = 'chp_1__sec_2';
  const body = `<body><chapter eId="chp_1"><num>1 luku</num>
    <section eId="${section}"><num>1 §</num><content>First wording.</content></section>
    <section eId="${second}"><num>2 §</num><content>Second wording.</content></section>
    <section eId="${section}"><num>1 §</num><content>Unresolved collision.</content></section>
  </chapter></body>`;
  const { statute } = scenario(207, { [latest]: body }, { [latest]: '2026-01-01' });
  const result = await runToolContract(filawGetStatute, { statute, version: latest });
  expectTextParity(result);
  const rows = filawGetStatute.output.parse(result.structuredContent).chapters?.[0]?.sections;
  expect(rows?.map(({ path }) => path)).toEqual([section, second, section]);
});

it('preserves conflict evidence when a listed competing expression cannot be retrieved', async () => {
  const { statute, uri } = scenario(
    193,
    {
      [earliest]: wording('Earlier wording.'),
      [intervening]: undefined,
      [latest]: wording('Adopted wording.', { sectionLabel: latest }),
    },
    { [earliest]: '2023-01-01', [intervening]: '2025-06-01', [latest]: '2025-01-01' },
  );
  const run = await runToolContract(filawGetProvision, {
    statute,
    asof: '2025-07-01',
    provisions: ['1:1'],
  });
  expectTextParity(run);
  expect(run.structuredContent).toMatchObject({
    provisions: [
      {
        status: 'unresolved',
        unresolved: [{ path: section, reason: 'conflicting_effect' }],
        evidence: expect.arrayContaining([
          expect.objectContaining({ label: intervening, expression_uri: uri(intervening) }),
        ]),
      },
    ],
  });
});

it('does not infer a common floor over independently dated grandchildren', async () => {
  const { statute } = scenario(
    194,
    {
      [earliest]: wording('Earlier nested wording.', {
        sectionLabel: earliest,
        itemLabel: '20090001',
      }),
      [latest]: wording('Earlier nested wording.', { sectionLabel: latest, itemLabel: '20090001' }),
    },
    { '20090001': '2010-01-01', [earliest]: '2023-01-01', [latest]: '2026-01-01' },
  );
  const run = await runToolContract(filawGetProvision, {
    statute,
    asof: '2020-01-01',
    provisions: [{ chapter: '1', section: '1', subsection: 1, item: 1 }],
  });
  expectTextParity(run);
  expect(run.structuredContent).toMatchObject({
    provisions: [
      { status: 'found', in_force_wording: expect.stringContaining('Earlier nested wording.') },
    ],
  });
});

it('does not certify unmarked wording before the first served interval', async () => {
  const { statute } = scenario(
    195,
    { [earliest]: wording('Same wording.'), [latest]: wording('Same wording.') },
    { [earliest]: '2023-01-01', [latest]: '2026-01-01' },
  );
  const run = await runToolContract(filawGetProvision, {
    statute,
    asof: '2005-01-01',
    provisions: ['1:1'],
  });
  expectTextParity(run);
  expect(run.structuredContent).toMatchObject({
    first_served_version: earliest,
    provisions: [
      {
        status: 'unresolved',
        unresolved: expect.arrayContaining([
          expect.objectContaining({ reason: 'missing_predecessor' }),
        ]),
      },
    ],
  });
});

it('reports typed recovery with the evidence for a verified shared coverage floor', async () => {
  const { statute, uri } = scenario(
    290,
    {
      [earliest]: wording('Earliest wording.', { sectionLabel: earliest }),
      [latest]: wording('Latest wording.', { sectionLabel: latest }),
    },
    { [earliest]: '2023-01-01', [latest]: '2026-01-01' },
  );
  const result = await runToolContract(filawGetProvision, {
    statute,
    asof: '2005-01-01',
    provisions: ['1:1'],
  });
  expect(result).toMatchObject({
    isError: true,
    structuredContent: {
      error: {
        code: JsonRpcErrorCode.ValidationError,
        data: {
          reason: 'before_earliest_served_wording',
          first_served_version: earliest,
          evidence: { effective_from: '2023-01-01', expression_uri: uri(earliest) },
          recovery: { hint: expect.stringContaining('later asof date') },
        },
      },
    },
  });
  expect(JSON.stringify(result.content)).toContain('later asof date');
});
